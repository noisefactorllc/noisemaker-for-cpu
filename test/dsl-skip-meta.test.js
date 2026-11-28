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

  const skippedMixer = compileProgram('noise().blendMode(tex: solid(), _skip: true).write(o0)')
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

test('GAP-089 controls: _skip: false and read _skip remain intact', () => {
  const compiled = compileProgram('noise().write(o1)\nread(o1, _skip: true).invert(_skip: false).write(o0)')
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(compiled.chains[1].steps[0]._skip, true)
  assert.equal(compiled.chains[1].steps[1]._skip, undefined)
})
