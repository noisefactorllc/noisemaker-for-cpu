import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { computeIterationGroups } from '../src/runtime/iteration.js'

const registry = createDefaultRegistry()
const renderer = new CpuRenderer({ registry, kernels, kernelFactories })

function compileProgram(body, search = 'synth, synth3d, filter, mixer, render') {
  return compileDsl(`search ${search}\nseed 3\n${body}\nrender(o0)`, registry)
}

function renderBytes(body, search = 'synth, filter, mixer, render') {
  return renderer.render(`search ${search}\nseed 3\n${body}\nrender(o0)`, { width: 8, height: 8 })
}

async function renderBytesAsync(body, search = 'synth, filter, mixer, render') {
  return renderer.renderAsync(`search ${search}\nseed 3\n${body}\nrender(o0)`, { width: 8, height: 8 })
}

// GAP-089 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (validator.js:2672-2684 & expander.js:413-419).

test('GAP-089 non-read effects accept _skip: true and coerce non-boolean literals to false', () => {
  const skippedFilter = compileProgram('noise().invert(_skip: true).write(o0)')
  assert.deepEqual(skippedFilter.diagnostics, [])
  assert.equal(skippedFilter.chains[0].steps[1]._skip, true)

  for (const body of [
    'noise().invert(_skip: 1).write(o0)',
    'noise().invert(_skip: "yes").write(o0)',
    'let s = true\nnoise().invert(_skip: s).write(o0)',
    'let s = chance(0.5)\nnoise().invert(_skip: s).write(o0)',
    'noise().invert(_skip: true, _skip: 1).write(o0)',
  ]) {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, [], body)
    assert.equal(compiled.chains[0].steps[1]._skip, undefined, body)
  }

  for (const body of [
    'noise().invert(_skip: false, _skip: true).write(o0)',
    'noise().invert(_skip: 1, _skip: true).write(o0)',
    'noise().invert(1, _skip: true).write(o0)',
  ]) {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, [], body)
    assert.equal(compiled.chains[0].steps[1]._skip, true, body)
  }

  const skippedGen = compileProgram('noise(_skip: true).write(o0)')
  assert.deepEqual(skippedGen.diagnostics, [])
  assert.equal(skippedGen.chains[0].steps[0]._skip, true)

  const skippedMixer = compileProgram('noise().blendMode(blendTex: solid(), _skip: true).write(o0)')
  assert.deepEqual(skippedMixer.diagnostics, [])
  assert.equal(skippedMixer.chains[0].steps[1]._skip, true)
})

test('GAP-089 parts and let-held effects propagate and override _skip', () => {
  const fromPart = compileProgram('part p {\n  .invert(_skip: true)\n}\nnoise().use(p).write(o0)')
  assert.deepEqual(fromPart.diagnostics, [])
  assert.equal(fromPart.chains[0].steps[1]._skip, true)

  const fromLet = compileProgram('let inv = invert(_skip: true)\nnoise().inv().write(o0)')
  assert.deepEqual(fromLet.diagnostics, [])
  assert.equal(fromLet.chains[0].steps[1]._skip, true)

  const letToFalse = compileProgram('let inv = invert(_skip: true)\nnoise().inv(_skip: false).write(o0)')
  assert.equal(letToFalse.chains[0].steps[1]._skip, undefined)

  const letToNonBool = compileProgram('let inv = invert(_skip: true)\nnoise().inv(_skip: 1).write(o0)')
  assert.equal(letToNonBool.chains[0].steps[1]._skip, undefined)

  const letToTrue = compileProgram('let inv = invert(_skip: 1)\nnoise().inv(_skip: true).write(o0)')
  assert.equal(letToTrue.chains[0].steps[1]._skip, true)
})

test('GAP-089 skipped steps keep validation, _id diagnostics, seeded draws, and S013 random rejection', () => {
  assert.throws(
    () => compileProgram('noise().invert(mode: "bad", _skip: true).write(o0)'),
    (error) => error.code === 'S001' && /String literal not allowed/.test(error.message),
  )

  const dupId = compileProgram('noise().invert(_id: "a", _skip: true).invert(_id: "a").write(o0)')
  assert.equal(dupId.diagnostics.length, 1)
  assert.equal(dupId.diagnostics[0].code, 'S010')
  assert.equal(dupId.chains[0].steps[1]._skip, true)

  const skippedDraw = compileProgram('noise().tint(color: randColor(), _skip: true).tint(color: randColor()).write(o0)')
  const unskippedDraw = compileProgram('noise().tint(color: randColor()).tint(color: randColor()).write(o0)')
  assert.deepEqual(skippedDraw.chains[0].steps[2].params.color, unskippedDraw.chains[0].steps[2].params.color)

  assert.throws(
    () => compileProgram('noise().invert(_skip: chance(0.5)).write(o0)'),
    (error) => error.code === 'S013' && /A random call cannot set _skip/.test(error.message),
  )
})

test('GAP-089 runtime skips _skip: true steps in sync and async renders while executing non-boolean _skip', async () => {
  const baselineRed = renderBytes('solid(color: #ff0000).write(o0)')
  const baselineInv = renderBytes('solid(color: #ff0000).invert().write(o0)')

  const skippedFilter = renderBytes('solid(color: #ff0000).invert(_skip: true).write(o0)')
  assert.deepEqual([...skippedFilter.toRgba8()], [...baselineRed.toRgba8()])
  assert.equal(skippedFilter.stats.passes, 1)

  const skippedFilterAsync = await renderBytesAsync('solid(color: #ff0000).invert(_skip: true).write(o0)')
  assert.deepEqual([...skippedFilterAsync.toRgba8()], [...baselineRed.toRgba8()])
  assert.equal(skippedFilterAsync.stats.passes, 1)

  const coercedSkip = renderBytes('solid(color: #ff0000).invert(_skip: 1).write(o0)')
  assert.deepEqual([...coercedSkip.toRgba8()], [...baselineInv.toRgba8()])
  assert.equal(coercedSkip.stats.passes, 2)

  const skippedMixer = renderBytes('solid(color: #ff0000).blendMode(tex: solid(color: #00ff00), mode: 0, mix: 1, _skip: true).write(o0)')
  assert.deepEqual([...skippedMixer.toRgba8()], [...baselineRed.toRgba8()])
  assert.equal(skippedMixer.stats.passes, 1)

  const skippedInlineFilter = renderBytes('solid(color: #ff0000).blendMode(tex: solid(color: #00ff00).invert(_skip: true), mode: 0, mix: 1).write(o0)')
  const plainInlineBlend = renderBytes('solid(color: #ff0000).blendMode(tex: solid(color: #00ff00), mode: 0, mix: 1).write(o0)')
  assert.deepEqual([...skippedInlineFilter.toRgba8()], [...plainInlineBlend.toRgba8()])

  const letSkipped = renderBytes('let inv = invert(_skip: true)\nsolid(color: #ff0000).inv().write(o0)')
  assert.deepEqual([...letSkipped.toRgba8()], [...baselineRed.toRgba8()])
  const letUnskipped = renderBytes('let inv = invert(_skip: true)\nsolid(color: #ff0000).inv(_skip: false).write(o0)')
  assert.deepEqual([...letUnskipped.toRgba8()], [...baselineInv.toRgba8()])
})

test('GAP-089 skipped generators, iterated effects, and loop steps behave as passthroughs', async () => {
  const skippedGen = renderBytes('solid(color: #ff0000, _skip: true).write(o0)')
  assert.equal(skippedGen.stats.passes, 0)
  assert.ok([...skippedGen.toRgba8()].every((v) => v === 0))

  const skippedGenAsync = await renderBytesAsync('solid(color: #ff0000, _skip: true).write(o0)')
  assert.equal(skippedGenAsync.stats.passes, 0)
  assert.ok([...skippedGenAsync.toRgba8()].every((v) => v === 0))

  const preservePrior = renderBytes('solid(color: #00ff00).write(o0)\nsolid(color: #ff0000, _skip: true).write(o0)')
  const baselineGreen = renderBytes('solid(color: #00ff00).write(o0)')
  assert.deepEqual([...preservePrior.toRgba8()], [...baselineGreen.toRgba8()])
  assert.equal(preservePrior.stats.passes, 1)

  const skippedGenThenFilter = renderBytes('solid(color: #ff0000, _skip: true).invert().write(o0)')
  const blankThenFilter = renderBytes('solid(color: #000000, alpha: 0).invert().write(o0)')
  assert.equal(skippedGenThenFilter.stats.passes, 1)
  assert.deepEqual([...skippedGenThenFilter.toRgba8()], [...blankThenFilter.toRgba8()])

  const skippedInlineGen = renderBytes('solid(color: #ff0000).blendMode(tex: solid(color: #00ff00, _skip: true), mode: 0, mix: 1).write(o0)')
  const blankInlineBlend = renderBytes('solid(color: #ff0000).blendMode(tex: solid(color: #000000, alpha: 0), mode: 0, mix: 1).write(o0)')
  assert.deepEqual([...skippedInlineGen.toRgba8()], [...blankInlineBlend.toRgba8()])

  const skippedIteratedPlan = compileProgram('solid(color: #ff0000).feedback(_skip: true).write(o0)')
  const groups = computeIterationGroups(skippedIteratedPlan.chains[0].steps)
  assert.equal(groups.some((group) => group.iterated), false)
  const skippedIterated = renderBytes('solid(color: #ff0000).feedback(_skip: true).write(o0)')
  const baselineRed = renderBytes('solid(color: #ff0000).write(o0)')
  assert.deepEqual([...skippedIterated.toRgba8()], [...baselineRed.toRgba8()])
  assert.equal(skippedIterated.stats.passes, 1)

  const skippedIteratedGen = renderBytes('reactionDiffusion(_skip: true).write(o0)')
  assert.equal(skippedIteratedGen.stats.passes, 0)
  assert.ok([...skippedIteratedGen.toRgba8()].every((v) => v === 0))

  const skippedLoopBody = renderBytes('solid(color: #ff0000).loopBegin(iterationCount: 2).invert(_skip: true).loopEnd().write(o0)')
  const plainLoopBody = renderBytes('solid(color: #ff0000).loopBegin(iterationCount: 2).loopEnd().write(o0)')
  assert.deepEqual([...skippedLoopBody.toRgba8()], [...plainLoopBody.toRgba8()])
})

test('GAP-089 skipped loop markers remove loop iteration ownership in sync and async renders', async () => {
  const observeInvert = () => {
    const calls = []
    const def = registry.list().find((entry) => entry.id === 'filter/invert')
    const key = `filter/invert:${def.passes[0].program}`
    const factory = kernelFactories.get(key)
    const wrapped = Object.assign((bindings, ...args) => {
      calls.push({ frame: bindings.frame, time: bindings.time })
      return factory(bindings, ...args)
    }, factory)
    return {
      calls,
      renderer: new CpuRenderer({ registry, kernels, kernelFactories: new Map([...kernelFactories, [key, wrapped]]) }),
    }
  }

  const expectedInv = renderer.render('search synth, filter, render\nsolid(color: #ff0000).invert().write(o0)\nrender(o0)', { width: 2, height: 2, time: 0.5, frame: 99 })

  for (const method of ['render', 'renderAsync']) {
    for (const [label, body, expectedPasses, checkPixels] of [
      ['both markers skipped', 'solid(color: #ff0000).loopBegin(_skip: true).invert().loopEnd(_skip: true).write(o0)', 2, true],
      ['only loopBegin skipped', 'solid(color: #ff0000).loopBegin(_skip: true).invert().loopEnd().write(o0)', 4, true],
      ['only loopEnd skipped', 'solid(color: #ff0000).loopBegin().invert().loopEnd(_skip: true).write(o0)', 3, false],
    ]) {
      const { calls, renderer: obs } = observeInvert()
      const result = await obs[method](`search synth, filter, render\n${body}\nrender(o0)`, {
        width: 2,
        height: 2,
        time: 0.5,
        frame: 99,
        scheduler: async () => {},
      })
      assert.equal(calls.length, 1, `${method} ${label}: expected 1 invert call, got ${calls.length}`)
      assert.equal(calls[0].frame, 99, `${method} ${label}: frame`)
      assert.equal(calls[0].time, Math.fround(0.5), `${method} ${label}: time`)
      assert.equal(result.stats.passes, expectedPasses, `${method} ${label}: passes`)
      assert.ok(result.surface.data.every(Number.isFinite), `${method} ${label}: finite pixels`)
      if (checkPixels) assert.deepEqual([...result.toRgba8()], [...expectedInv.toRgba8()], `${method} ${label}: pixels`)
    }

    // Control: ordinary unskipped loop still iterates N times at frames 0..N-1.
    const { calls: loopCalls, renderer: loopObs } = observeInvert()
    await loopObs[method]('search synth, filter, render\nsolid(color: #ff0000).loopBegin(iterationCount: 3).invert().loopEnd().write(o0)\nrender(o0)', {
      width: 2,
      height: 2,
      time: 0.5,
      frame: 99,
      scheduler: async () => {},
    })
    assert.deepEqual(loopCalls.map((c) => c.frame), [0, 1, 2], `${method} control loop frames`)
  }

  // Validation preserved even when loop markers carry _skip: true.
  assert.throws(
    () => compileProgram('solid(color: #ff0000).loopBegin(_skip: true).invert().write(o0)'),
    /loopBegin must be closed by loopEnd before write/,
  )
  assert.throws(
    () => compileProgram('solid(color: #ff0000).invert().loopEnd(_skip: true).write(o0)'),
    /loopEnd has no matching loopBegin/,
  )
})

test('GAP-089 skipped typed 3D generators feed blank volume and geometry textures in sync and async renders', async () => {
  for (const method of ['render', 'renderAsync']) {
    const render3dSkipped = await renderer[method](
      'search synth3d, render\nnoise3d(volumeSize: 4, _skip: true).render3d().write(o0)\nrender(o0)',
      { width: 2, height: 2, scheduler: async () => {} },
    )
    assert.equal(render3dSkipped.stats.passes, 1, `${method} render3d skipped generator passes`)
    assert.ok(render3dSkipped.surface.data.every(Number.isFinite), `${method} render3d finite`)

    const landscapeSkipped = await renderer[method](
      'search synth3d, render\nnoise3d(volumeSize: 4, _skip: true).renderLandscape3d().write(o0)\nrender(o0)',
      { width: 2, height: 2, scheduler: async () => {} },
    )
    assert.equal(landscapeSkipped.stats.passes, 1, `${method} renderLandscape3d skipped generator passes`)
    assert.ok(landscapeSkipped.surface.data.every(Number.isFinite), `${method} renderLandscape3d finite`)

    // Control: non-skipped 3D generator + volume filter + render3d preserves non-blank volume rendering.
    const active3d = await renderer[method](
      'search synth3d, render\nnoise3d(volumeSize: 4).render3d().write(o0)\nrender(o0)',
      { width: 2, height: 2, scheduler: async () => {} },
    )
    assert.ok(active3d.stats.passes >= 2, `${method} active 3d passes`)
    assert.ok(active3d.surface.data.every(Number.isFinite), `${method} active 3d finite`)
  }
})

test('GAP-089 skipped effects pass through across 2D and 3D input domains while preserving structural diagnostics', async () => {
  for (const method of ['render', 'renderAsync']) {
    // Skipped 2D filter between a 3D volume generator and 3D renderer passes the volume through unchanged.
    const baselineVol = await renderer[method](
      'search synth, synth3d, filter, render\nnoise3d(volumeSize: 4).render3d().write(o0)\nrender(o0)',
      { width: 4, height: 4, scheduler: async () => {} },
    )
    const skipped2dInVol = await renderer[method](
      'search synth, synth3d, filter, render\nnoise3d(volumeSize: 4).invert(_skip: true).render3d().write(o0)\nrender(o0)',
      { width: 4, height: 4, scheduler: async () => {} },
    )
    assert.deepEqual(skipped2dInVol.toRgba8(), baselineVol.toRgba8(), `${method} skipped 2D filter in volume chain pixels`)
    assert.equal(skipped2dInVol.stats.passes, baselineVol.stats.passes, `${method} skipped 2D filter in volume chain passes`)

    // Skipped 3D renderer and skipped 3D filter in a 2D chain pass the 2D image through unchanged.
    const baseline2d = await renderer[method](
      'search synth, synth3d, filter, filter3d, render\nsolid(color: #ff0000).invert().write(o0)\nrender(o0)',
      { width: 2, height: 2, scheduler: async () => {} },
    )
    const skippedRender3dIn2d = await renderer[method](
      'search synth, synth3d, filter, render\nsolid(color: #ff0000).render3d(_skip: true).invert().write(o0)\nrender(o0)',
      { width: 2, height: 2, scheduler: async () => {} },
    )
    assert.deepEqual(skippedRender3dIn2d.toRgba8(), baseline2d.toRgba8(), `${method} skipped render3d in 2D chain pixels`)
    assert.deepEqual(Array.from(skippedRender3dIn2d.toRgba8().slice(0, 4)), [0, 255, 255, 255], `${method} skipped render3d cyan pixel`)
    assert.equal(skippedRender3dIn2d.stats.passes, baseline2d.stats.passes, `${method} skipped render3d in 2D chain passes`)

    const skippedVolFilterIn2d = await renderer[method](
      'search synth, synth3d, filter, filter3d, render\nsolid(color: #ff0000).flow3d(_skip: true).invert().write(o0)\nrender(o0)',
      { width: 2, height: 2, scheduler: async () => {} },
    )
    assert.deepEqual(skippedVolFilterIn2d.toRgba8(), baseline2d.toRgba8(), `${method} skipped flow3d in 2D chain pixels`)
    assert.equal(skippedVolFilterIn2d.stats.passes, baseline2d.stats.passes, `${method} skipped flow3d in 2D chain passes`)

    // Skipped render3d or skipped loop markers in a volume chain keep the carried volume domain intact.
    const skippedRender3dInVol = await renderer[method](
      'search synth, synth3d, filter, render\nnoise3d(volumeSize: 4).render3d(_skip: true).render3d().write(o0)\nrender(o0)',
      { width: 4, height: 4, scheduler: async () => {} },
    )
    assert.deepEqual(skippedRender3dInVol.toRgba8(), baselineVol.toRgba8(), `${method} skipped render3d before active render3d pixels`)
    assert.equal(skippedRender3dInVol.stats.passes, baselineVol.stats.passes, `${method} skipped render3d before active render3d passes`)

    const skippedLoopInVol = await renderer[method](
      'search synth, synth3d, filter, render\nnoise3d(volumeSize: 4).loopBegin(_skip: true).loopEnd(_skip: true).render3d().write(o0)\nrender(o0)',
      { width: 4, height: 4, scheduler: async () => {} },
    )
    assert.deepEqual(skippedLoopInVol.toRgba8(), baselineVol.toRgba8(), `${method} skipped loop markers in volume chain pixels`)
    assert.equal(skippedLoopInVol.stats.passes, baselineVol.stats.passes, `${method} skipped loop markers in volume chain passes`)
  }

  // Structural S005 diagnostics and unskipped domain checks remain intact.
  const compile3d = (body) => compileDsl(`search synth, synth3d, filter, filter3d, mixer, render\nseed 3\n${body}\nrender(o0)`, registry)
  assert.throws(() => compile3d('shaders 1\nsolid(color: #ff0000).noise3d(_skip: true).write(o0)'), (err) => err.code === 'S005')
  assert.throws(() => compile3d('shaders 1\nnoise3d(volumeSize: 4).solid(_skip: true).render3d().write(o0)'), (err) => err.code === 'S005')
  assert.throws(() => compile3d('invert(_skip: true).write(o0)'), (err) => err.code === 'S005')
  assert.throws(() => compile3d('render3d(_skip: true).write(o0)'), (err) => err.code === 'S005')
  assert.throws(() => compile3d('flow3d(_skip: true).write(o0)'), (err) => err.code === 'S005')
  assert.throws(() => compile3d('noise3d(volumeSize: 4).invert().render3d().write(o0)'), (err) => err.code === 'S005')
  assert.throws(() => compile3d('solid(color: #ff0000).render3d().invert().write(o0)'), /requires a volume input/)
  assert.throws(() => compile3d('solid(color: #ff0000).flow3d().invert().write(o0)'), /requires a volume input/)
  assert.throws(() => compile3d('noise3d(volumeSize: 4).invert(_skip: true, bogus: 1).render3d().write(o0)'), (err) => err.code === 'S001')
  assert.throws(() => compile3d('solid(color: #ff0000).render3d(_skip: true, bogus: 1).invert().write(o0)'), (err) => err.code === 'S001')
})

test('GAP-089 controls: _skip: false and read _skip remain intact', () => {
  const compiled = compileProgram('noise().write(o1)\nread(o1, _skip: true).invert(_skip: false).write(o0)')
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(compiled.chains[1].steps[0]._skip, true)
  assert.equal(compiled.chains[1].steps[1]._skip, undefined)
})
