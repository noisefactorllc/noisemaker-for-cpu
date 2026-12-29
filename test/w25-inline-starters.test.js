import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { drawU32, randFrom, randIntFrom } from '../src/dsl/draws.js'
import { createDefaultRegistry, kernelFactories } from '../src/effects/catalog.js'
import { EffectDefinition, isStarterDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = createDefaultRegistry()

function registryWithProbeStarters() {
  const custom = new EffectRegistry()
  for (const effect of registry.list()) custom.register(effect)
  custom.register(new EffectDefinition({
    namespace: 'user',
    func: 'twoInputStarter',
    kind: 'generator',
    starter: true,
    params: {
      firstTex: { type: 'surface', default: 'none', texture: 'firstTex', colorModeUniform: 'firstActive' },
      secondTex: { type: 'surface', default: 'none', texture: 'secondTex', colorModeUniform: 'secondActive' },
    },
    passes: [{ name: 'main', program: 'main', inputs: { firstTex: 'firstTex', secondTex: 'secondTex' }, outputs: { fragColor: 'outputTex' } }],
  }))
  return custom
}

function registryWithAliasedStarter() {
  const custom = registryWithProbeStarters()
  custom.register(new EffectDefinition({
    namespace: 'user',
    func: 'aliasInputStarter',
    kind: 'generator',
    starter: true,
    params: {
      firstTex: { type: 'surface', default: 'none', texture: 'firstTex', colorModeUniform: 'firstActive' },
      secondTex: { type: 'surface', default: 'none', texture: 'secondTex', colorModeUniform: 'secondActive' },
    },
    paramAliases: { first: 'firstTex', second: 'secondTex' },
    passes: [{ name: 'main', program: 'main', inputs: { firstTex: 'firstTex', secondTex: 'secondTex' }, outputs: { fragColor: 'outputTex' } }],
  }))
  return custom
}

test('2.x allows starters inline after upstream steps while shaders 1 rejects them with S005', () => {
  assert.equal(isStarterDefinition(registry.get('synth', 'solid')), true)
  assert.equal(isStarterDefinition(registry.get('synth', 'noise')), true)
  assert.equal(isStarterDefinition(registry.get('filter', 'invert')), false)
  // Private feedback resources (selfTex, feedback) are not incoming pipeline inputs:
  // a mixer without incoming pipeline inputs stays a starter unless starter: false is explicit.
  assert.equal(isStarterDefinition(new EffectDefinition({
    namespace: 'user',
    func: 'selfTexMixer',
    kind: 'mixer',
    passes: [{ name: 'main', program: 'main', inputs: { s: 'selfTex' }, outputs: { fragColor: 'outputTex' } }],
  })), true)
  assert.equal(isStarterDefinition(new EffectDefinition({
    namespace: 'user',
    func: 'feedbackMixer',
    kind: 'mixer',
    passes: [{ name: 'main', program: 'main', inputs: { s: 'feedback' }, outputs: { fragColor: 'outputTex' } }],
  })), true)
  assert.equal(isStarterDefinition(new EffectDefinition({
    namespace: 'user',
    func: 'srcMixer',
    kind: 'mixer',
    passes: [{ name: 'main', program: 'main', inputs: { s: 'src' }, outputs: { fragColor: 'outputTex' } }],
  })), false)
  assert.equal(isStarterDefinition(new EffectDefinition({
    namespace: 'user',
    func: 'explicitNonStarterMixer',
    kind: 'mixer',
    starter: false,
    passes: [{ name: 'main', program: 'main', inputs: { s: 'selfTex' }, outputs: { fragColor: 'outputTex' } }],
  })), false)

  // Mid-chain 2D and 3D starters compile cleanly on 2.x with inlineStarter: true
  const plan2d = compileDsl('search synth\nsolid().noise().write(o0)\nrender(o0)', registry)
  assert.equal(plan2d.chains[0].steps[1].inlineStarter, true)

  const planSub = compileDsl('search synth\nsolid().subchain() { .noise() }.write(o0)\nrender(o0)', registry)
  assert.equal(planSub.chains[0].steps[1].inlineStarter, true)

  const plan3d = compileDsl('search synth, synth3d, render\nnoise3d().noise3d().render3d().write(o0)\nrender(o0)', registry)
  assert.equal(plan3d.chains[0].steps[1].inlineStarter, true)

  // Replacing 3D chain with 2D starter compiles cleanly
  const planReplace = compileDsl('search synth, synth3d\nnoise3d().solid().write(o0)\nrender(o0)', registry)
  assert.equal(planReplace.chains[0].steps[1].inlineStarter, true)

  // Under shaders 1, mid-chain starters still fail with S005
  for (const src of [
    'search synth\nshaders 1\nsolid().noise().write(o0)\nrender(o0)',
    'search synth\nshaders 1.0\nsolid().subchain() { .noise() }.write(o0)\nrender(o0)',
    'search synth, synth3d, render\nshaders 1.0.353\nnoise3d().noise3d().render3d().write(o0)\nrender(o0)',
  ]) {
    assert.throws(() => compileDsl(src, registry), (err) => err?.code === 'S005', src)
  }
})

test('2.x inline starter that replaces a volume reaches later CPU passes without it', () => {
  // solid() starts its own 2D chain, so the upstream x16 volume must not survive it:
  // the volume renderer downstream rejects the chain instead of rendering a stale volume.
  assert.throws(
    () => compileDsl('search synth, synth3d, render\nnoise3d(volumeSize: x16).solid(color: #00ff00).render3d().write(o0)\nrender(o0)', registry),
    (err) => err?.name === 'DslError' &&
      err.line === 2 &&
      err.column === 48 &&
      /volume renderer render\/render3d requires a volume input/.test(err.message),
  )

  // The same replacement through a subchain drops the volume too.
  assert.throws(
    () => compileDsl('search synth, synth3d, render\nnoise3d(volumeSize: x16).subchain() { .solid() }.render3d().write(o0)\nrender(o0)', registry),
    /volume renderer render\/render3d requires a volume input/,
  )

  // Positive control: without the replacing starter the volume chain still compiles and renders.
  const renderer = new CpuRenderer({ registry, kernelFactories })
  const res = renderer.render(
    'search synth, synth3d, render\nnoise3d(volumeSize: x16).render3d().write(o0)\nrender(o0)',
    { width: 4, height: 4 },
  )
  assert.equal(res.width, 4)
  assert.equal(res.height, 4)
})

test('inline starter seeded draw keys use chain occurrence name and inherit seed without e:<op> nesting', () => {
  const draws = []
  const plan = compileDsl(
    'search synth\nseed 11\nsolid().noise(scaleY: rand(1, 10)).write(o0)\nrender(o0)',
    registry,
    { onDraw: (entry) => draws.push(entry) },
  )
  const noiseStep = plan.chains[0].steps[1]
  assert.equal(noiseStep.definition.id, 'synth/noise')
  assert.equal(noiseStep.inlineStarter, true)
  const expectedScaleY = randFrom(drawU32(11, 'synth.noise@noise_1/scaleY'), 1, 10)
  const expectedSeed = randIntFrom(drawU32(11, 'synth.noise@noise_1/seed/inherit'), 1, 100)
  assert.equal(noiseStep.params.scaleY, expectedScaleY)
  assert.equal(noiseStep.params.seed, expectedSeed)
  assert.deepEqual(draws.map((d) => d.key), [
    'synth.noise@noise_1/scaleY',
    'synth.noise@noise_1/seed/inherit',
  ])
})

test('inline starter binds received image to first unset matching surface input and never overrides authored inputs', () => {
  const custom = registryWithProbeStarters()
  const observed = []
  const customFactories = new Map(kernelFactories)
  customFactories.set('user/twoInputStarter:main', (bindings) => {
    observed.push({
      firstActive: bindings.firstActive,
      secondActive: bindings.secondActive,
      firstR: bindings.firstTex.data[0],
      secondR: bindings.secondTex.data[0],
      firstB: bindings.firstTex.data[2],
      secondB: bindings.secondTex.data[2],
    })
    return (_ctx, out) => {
      out[0] = bindings.firstTex.data[0]
      out[1] = bindings.secondTex.data[0]
      out[2] = bindings.firstTex.data[2]
      out[3] = 1
    }
  })

  const renderer = new CpuRenderer({ registry: custom, kernelFactories: customFactories })

  // Case 1: no authored inputs -> upstream red binds firstTex and turns firstActive on; secondTex stays unset (0)
  const res1 = renderer.render(
    'search synth, user\nsolid(color: #ff0000).twoInputStarter().write(o0)\nrender(o0)',
    { width: 2, height: 2 },
  )
  assert.equal(observed[0].firstActive, 1)
  assert.equal(observed[0].secondActive, 0)
  assert.equal(observed[0].firstR, 1)
  assert.equal(res1.toRgba8()[0], 255)
  assert.equal(res1.toRgba8()[1], 0)

  // Case 2: firstTex authored (blue from o1) -> authored firstTex kept, upstream red binds secondTex and turns secondActive on
  const res2 = renderer.render(
    'search synth, user\nsolid(color: #0000ff).write(o1)\nsolid(color: #ff0000).twoInputStarter(firstTex: read(o1)).write(o0)\nrender(o0)',
    { width: 2, height: 2 },
  )
  assert.equal(observed[1].firstActive, 1)
  assert.equal(observed[1].secondActive, 1)
  assert.equal(observed[1].firstB, 1)
  assert.equal(observed[1].secondR, 1)
  assert.equal(res2.toRgba8()[0], 0)
  assert.equal(res2.toRgba8()[1], 255)
  assert.equal(res2.toRgba8()[2], 255)

  // Case 3: starter with no unset surface replaces chain image cleanly (noise3d().solid() clears 3D channels)
  const res3 = renderer.render(
    'search synth, synth3d\nnoise3d(volumeSize: x16).solid(color: #00ff00).write(o0)\nrender(o0)',
    { width: 2, height: 2 },
  )
  assert.deepEqual([...res3.toRgba8().slice(0, 4)], [0, 255, 0, 255])
})

test('inline 3D starter isolates volumeSize from parent chain and binds unset volume/geometry inputs', () => {
  const plan = compileDsl(
    'search synth, synth3d\nnoise3d(_id: "outer", volumeSize: x16).noise3d(_id: "inner", volumeSize: x32).write3d(vol0, geo0)\nsolid().write(o0)\nrender(o0)',
    registry,
  )
  assert.equal(plan.elementKeys.outer.state.volumeSize, 'volumeSize_id_outer@synth3d.noise3d')
  assert.equal(plan.elementKeys.inner.state.volumeSize, 'volumeSize_id_inner@synth3d.noise3d')

  // Runtime render: inner noise3d(volumeSize: x32) writes a 32x1024 volume even though outer produced 16x256
  const renderer = new CpuRenderer({ registry, kernelFactories })
  const res = renderer.render(
    'search synth, synth3d, render\nnoise3d(volumeSize: x16).noise3d(volumeSize: x32).render3d().write(o0)\nrender(o0)',
    { width: 4, height: 4 },
  )
  assert.equal(res.width, 4)
  assert.equal(res.height, 4)
})

test('inline starter authored inputs resolve through deprecated surface aliases', () => {
  const custom = registryWithAliasedStarter()
  const observed = []
  const customFactories = new Map(kernelFactories)
  customFactories.set('user/aliasInputStarter:main', (bindings) => {
    observed.push({
      firstActive: bindings.firstActive,
      secondActive: bindings.secondActive,
      firstB: bindings.firstTex.data[2],
      secondR: bindings.secondTex.data[0],
    })
    return (_ctx, out) => {
      out[0] = bindings.firstTex.data[0]
      out[1] = bindings.secondTex.data[0]
      out[2] = bindings.firstTex.data[2]
      out[3] = 1
    }
  })
  const renderer = new CpuRenderer({ registry: custom, kernelFactories: customFactories })

  // An alias-authored surface counts as authored: firstTex keeps o1 (blue) and the
  // upstream red binds the first still-unset surface, secondTex.
  const res = renderer.render(
    'search synth, user\nsolid(color: #0000ff).write(o1)\nsolid(color: #ff0000).aliasInputStarter(first: read(o1)).write(o0)\nrender(o0)',
    { width: 2, height: 2 },
  )
  assert.equal(observed[0].firstB, 1)
  assert.equal(observed[0].secondR, 1)
  assert.deepEqual([...res.toRgba8().slice(0, 4)], [0, 255, 255, 255])

  // `none` through the alias is still an authored input: nothing is substituted
  // into firstTex and the upstream image binds secondTex instead.
  const plan = compileDsl(
    'search synth, user\nsolid(color: #ff0000).aliasInputStarter(first: none).write(o0)\nrender(o0)',
    custom,
  )
  const step = plan.chains[0].steps[1]
  assert.deepEqual([...step.authoredInputs], ['firstTex'])
  assert.deepEqual([...step.explicitParams], ['firstTex'])
  assert.equal(step.params.firstTex, null)
})

test('a canonical and aliased inline-starter surface supplied together keep the canonical value', () => {
  const custom = registryWithAliasedStarter()
  for (const src of [
    'search synth, user\nsolid(color: #0000ff).write(o1)\nsolid(color: #00ff00).write(o2)\nsolid(color: #ff0000).aliasInputStarter(first: read(o1), firstTex: read(o2)).write(o0)\nrender(o0)',
    'search synth, user\nsolid(color: #0000ff).write(o1)\nsolid(color: #00ff00).write(o2)\nsolid(color: #ff0000).aliasInputStarter(firstTex: read(o2), first: read(o1)).write(o0)\nrender(o0)',
  ]) {
    const plan = compileDsl(src, custom)
    const step = plan.chains[2].steps[1]
    assert.equal(step.params.firstTex.name, 'o2', src)
    assert.deepEqual([...step.authoredInputs], ['firstTex'], src)
    assert.deepEqual([...step.explicitParams], ['firstTex'], src)
    assert.equal(plan.diagnostics.filter((d) => d.code === 'S007').length, 1, src)
  }
})

test('3D inline starters resolve volume and geometry aliases to the canonical slots', () => {
  const plan = (call) => compileDsl(
    `search synth3d, synth, render\nnoise3d(volumeSize: x16).write3d(vol1, geo1)\n` +
    `noise3d(volumeSize: x16, seed: 9).write3d(vol2, geo2)\n` +
    `noise3d(volumeSize: x16).reactionDiffusion3d(${call}).write3d(vol0, geo0).render3d().write(o0)\nrender(o0)`,
    registry,
  )
  const step = (compiled) => compiled.chains.flatMap((c) => c.steps).find((s) => s.definition?.func === 'reactionDiffusion3d')
  const s007 = (compiled) => compiled.diagnostics.filter((d) => d.code === 'S007').length

  // Alias-only call migrates to the canonical volume slot and keeps the starter inline.
  const aliased = plan('source: vol1')
  assert.equal(step(aliased).params.seedVol, 'vol1')
  assert.deepEqual([...step(aliased).explicitParams], ['seedVol'])
  assert.equal(step(aliased).inlineStarter, true)
  assert.equal(s007(aliased), 1)

  // Canonical volume supplied beside the alias wins regardless of order.
  for (const call of ['source: vol1, seedVol: vol2', 'seedVol: vol2, source: vol1']) {
    const canonical = plan(call)
    assert.equal(step(canonical).params.seedVol, 'vol2', call)
    assert.equal(s007(canonical), 1, call)
  }

  // Geometry alias is independent of the volume slot and leaves the volume to the upstream image.
  const geo = plan('geoSource: geo1')
  assert.equal(step(geo).params.seedGeo, 'geo1')
  assert.equal(step(geo).params.seedVol, 'vol0')
  assert.deepEqual([...step(geo).explicitParams], ['seedGeo'])
  assert.equal(s007(geo), 1)
})

test('a repeated canonical surface keyword on an inline starter keeps the last value and drops the earlier chain', () => {
  const custom = registryWithProbeStarters()
  const draws = []
  const plan = compileDsl(
    'search synth, user\nnoise().write(o1)\n' +
    'solid(color: #ff0000).twoInputStarter(firstTex: noise(scaleX: rand(1, 9)), firstTex: read(o1)).write(o0)\nrender(o0)',
    custom,
    { onDraw: (d) => draws.push(d.key) },
  )
  const step = plan.chains[1].steps[1]
  assert.equal(step.params.firstTex.name, 'o1')
  assert.deepEqual([...step.authoredInputs], ['firstTex'])
  assert.equal((step.inlineChains ?? []).length, 0)
  assert.deepEqual(draws.filter((key) => key.startsWith('user.twoInputStarter@')), [])
  assert.equal(plan.diagnostics.filter((d) => d.code === 'S007').length, 0)
})

test('a keyword alias on an inline starter claims its slot so a positional fills the next free one', () => {
  const custom = registryWithAliasedStarter()
  const plan = compileDsl(
    'search synth, user\nsolid(color: #00ff00).write(o1)\nsolid(color: #0000ff).write(o2)\n' +
    'solid(color: #ff0000).aliasInputStarter(read(o1), first: read(o2)).write(o0)\nrender(o0)',
    custom,
  )
  const step = plan.chains[2].steps[1]
  assert.equal(step.params.firstTex.name, 'o2')
  assert.equal(step.params.secondTex.name, 'o1')
  assert.deepEqual([...step.authoredInputs], ['firstTex', 'secondTex'])
  assert.equal(plan.diagnostics.filter((d) => d.code === 'S007').length, 1)
})

test('chained inline starters reset the received image to the nearest upstream starter', () => {
  const custom = registryWithAliasedStarter()
  const observed = []
  const customFactories = new Map(kernelFactories)
  customFactories.set('user/aliasInputStarter:main', (bindings) => {
    observed.push({ firstG: bindings.firstTex.data[1], secondActive: bindings.secondActive })
    return (_ctx, out) => { out[0] = bindings.firstTex.data[0]; out[1] = bindings.firstTex.data[1]; out[2] = 0; out[3] = 1 }
  })
  const renderer = new CpuRenderer({ registry: custom, kernelFactories: customFactories })
  const res = renderer.render(
    'search synth, user\nsolid(color: #ff0000).solid(color: #00ff00).aliasInputStarter().write(o0)\nrender(o0)',
    { width: 2, height: 2 },
  )
  assert.equal(observed[0].firstG, 1)
  assert.equal(observed[0].secondActive, 0)
  assert.deepEqual([...res.toRgba8().slice(0, 4)], [0, 255, 0, 255])
})
