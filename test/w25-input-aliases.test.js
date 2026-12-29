import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { MIGRATION_ENTRIES, MIGRATION_REVISION, drawKeyEffectName, drawKeyParamName } from '../src/dsl/migration-entries.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { ALIAS_EOL_DATE, EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'

const registry = createDefaultRegistry()

function createRenamedSurfaceRegistry() {
  const custom = new EffectRegistry()
  for (const effect of registry.list()) {
    if (['mixer/blendMode', 'mixer/coalesce', 'filter/lighting'].includes(effect.id)) continue
    custom.register(effect)
  }
  custom.register(new EffectDefinition({
    namespace: 'mixer',
    func: 'blendMode',
    kind: 'mixer',
    params: {
      blendTex: { type: 'surface', default: 'none', unset: 'black', ui: { category: 'input', control: 'surface' } },
      secondTex: { type: 'surface', default: 'none', unset: 'black', ui: { category: 'input', control: 'surface' } },
      mix: { type: 'float', default: 50, min: 0, max: 100, uniform: 'mixAmt' },
    },
    paramAliases: { tex: 'blendTex' },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex', tex: 'blendTex', secondTex: 'secondTex' }, outputs: { fragColor: 'outputTex' } }],
  }))
  custom.register(new EffectDefinition({
    namespace: 'mixer',
    func: 'coalesce',
    kind: 'mixer',
    params: {
      blendTex: { type: 'surface', default: 'none', unset: 'black', ui: { category: 'input', control: 'surface' } },
      mix: { type: 'float', default: 50, min: 0, max: 100, uniform: 'mixAmt' },
    },
    paramAliases: { tex: 'blendTex' },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex', tex: 'blendTex' }, outputs: { fragColor: 'outputTex' } }],
  }))
  custom.register(new EffectDefinition({
    namespace: 'filter',
    func: 'lighting',
    kind: 'filter',
    params: {
      heightTex: { type: 'surface', default: 'none', unset: 'chain', colorModeUniform: 'hasHeight', ui: { category: 'input', control: 'surface' } },
    },
    paramAliases: { heightMap: 'heightTex' },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex', heightTex: 'heightTex' }, outputs: { fragColor: 'outputTex' } }],
  }))
  return custom
}

test('MIGRATION_ENTRIES and drawKey helpers match upstream F7 rename chains and ALIAS_EOL_DATE', () => {
  assert.equal(ALIAS_EOL_DATE, '2028-06-01')
  assert.equal(MIGRATION_REVISION, 10)
  assert.deepEqual(MIGRATION_ENTRIES.at(-1), { revision: 10, kind: 'rule', name: 'bareEnumMembers' })
  assert.equal(MIGRATION_ENTRIES.filter((e) => e.kind === 'renameParam').length, 48)
  assert.equal(drawKeyEffectName('mixer.coalesce'), 'classicNoisedeck.coalesce')
  assert.equal(drawKeyParamName('mixer.coalesce', 'blendTex'), 'tex')
  assert.equal(drawKeyParamName('mixer.blendMode', 'blendTex'), 'tex')
  assert.equal(drawKeyParamName('mixer.mashup', 'layer0Tex'), 'layer0_tex')
  assert.equal(drawKeyParamName('filter.lighting', 'heightTex'), 'heightMap')
  assert.equal(drawKeyParamName('synth3d.cellularAutomata3d', 'seedVol'), 'source')
  assert.equal(drawKeyParamName('synth3d.cellularAutomata3d', 'seedGeo'), 'geoSource')
})

test('renamed input aliases and canonical migrated names produce identical draw keys and values', () => {
  const custom = createRenamedSurfaceRegistry()

  const aliasedDraws = []
  const aliased = compileDsl(
    'search synth, mixer\nseed 42\nnoise(scaleX: rand(1, 50)).blendMode(tex: noise(scaleX: rand(1, 50))).write(o0)\nrender(o0)',
    custom,
    { onDraw: (d) => aliasedDraws.push(d) },
  )
  const canonicalDraws = []
  const canonical = compileDsl(
    'search synth, mixer\nseed 42\nnoise(scaleX: rand(1, 50)).blendMode(blendTex: noise(scaleX: rand(1, 50))).write(o0)\nrender(o0)',
    custom,
    { onDraw: (d) => canonicalDraws.push(d) },
  )

  assert.equal(aliased.diagnostics.some((d) => d.code === 'S007' && d.message.includes('2028-06-01')), true)
  assert.equal(canonical.diagnostics.some((d) => d.code === 'S007'), false)
  assert.deepEqual(canonicalDraws, aliasedDraws)
  assert.ok(canonicalDraws.some((d) => d.key === 'mixer.blendMode@blendMode_1/tex/e:synth.noise/scaleX'))

  // Combined moved effect (classicNoisedeck.coalesce -> mixer.coalesce) + renamed surface param (tex -> blendTex)
  const coalesceDraws = []
  compileDsl(
    'search synth, mixer\nseed 42\nnoise().coalesce(blendTex: noise(scaleX: rand(1, 50))).write(o0)\nrender(o0)',
    custom,
    { onDraw: (d) => coalesceDraws.push(d) },
  )
  assert.ok(coalesceDraws.some((d) => d.key === 'classicNoisedeck.coalesce@coalesce_1/tex/e:synth.noise/scaleX'))

  // Canonical name wins when both alias and canonical are passed, while S007 still warns
  const both = compileDsl(
    'search synth, filter\nseed 7\nnoise().write(o1)\nsolid().write(o2)\nnoise().lighting(heightMap: read(o1), heightTex: read(o2)).write(o0)\nrender(o0)',
    custom,
  )
  assert.equal(both.diagnostics.some((d) => d.code === 'S007'), true)
  const lightingStep = both.chains[2].steps[1]
  assert.equal(lightingStep.params.heightTex.name, 'o2')
})

test('a migrated split step uses the original element and parameter draw keys', () => {
  const draws = []
  const source = `search classicNoisedeck
migration 9
seed 4
from(synth, noise(scaleX: rand(3,76), colorMode: hsv, _drawOp: "classicNoisedeck.noise"))
  .from(filter, refract(amount: rand(2,5), _drawOp: "classicNoisedeck.noise"))
  .write(o0)
render(o0)`
  compileDsl(source, registry, { onDraw: (draw) => draws.push(draw.key) })
  assert.deepEqual(draws, [
    'classicNoisedeck.noise@noise_1/xScale',
    'classicNoisedeck.noise@noise_1/seed/inherit',
    'classicNoisedeck.noise@noise_1/refractAmt',
  ])
  assert.throws(() => compileDsl(source.replace('classicNoisedeck.noise', 'synth.perlin'), registry), /not a recorded migration origin/)
  assert.throws(() => compileDsl(source.replace('"classicNoisedeck.noise"', 'rand(1,2)'), registry), { code: 'S013' })
})

test('a mixed call resolves the alias to its canonical slot and a canonical winner drops the aliased chain', () => {
  const custom = createRenamedSurfaceRegistry()

  // A canonical or aliased keyword claims its surface slot first, so the
  // positional argument fills the next slot the keywords left free instead of
  // spilling past the last parameter.
  for (const [call, aliased] of [['tex: read(o2)', true], ['blendTex: read(o2)', false]]) {
    const src = `search synth, mixer\nnoise().write(o1)\nsolid().write(o2)\nnoise().blendMode(read(o1), ${call}).write(o0)\nrender(o0)`
    const plan = compileDsl(src, custom)
    const step = plan.chains[2].steps[1]
    assert.equal(step.params.blendTex.name, 'o2', call)
    assert.equal(step.params.secondTex.name, 'o1', call)
    assert.equal(step.params.mix, 50, call)
    assert.deepEqual([...step.explicitParams], ['blendTex', 'secondTex'], call)
    assert.equal(plan.diagnostics.filter((d) => d.code === 'S002').length, 0, call)
    assert.equal(plan.diagnostics.filter((d) => d.code === 'S007').length, aliased ? 1 : 0, call)
  }

  // When both names carry inline chains, only the canonical chain is compiled
  // and drawn; the overridden alias chain draws nothing.
  for (const src of [
    'search synth, mixer\nseed 5\nnoise().blendMode(tex: noise(scaleX: rand(1, 50)), blendTex: noise(scaleY: rand(2, 60))).write(o0)\nrender(o0)',
    'search synth, mixer\nseed 5\nnoise().blendMode(blendTex: noise(scaleY: rand(2, 60)), tex: noise(scaleX: rand(1, 50))).write(o0)\nrender(o0)',
  ]) {
    const draws = []
    const plan = compileDsl(src, custom, { onDraw: (d) => draws.push(d.key) })
    const step = plan.chains[0].steps[1]
    assert.equal(step.inlineChains.length, 1, src)
    assert.equal(step.params.blendTex.name, 'inline:0', src)
    assert.deepEqual(
      draws.filter((key) => key.startsWith('mixer.blendMode@blendMode_1/')),
      ['mixer.blendMode@blendMode_1/tex/e:synth.noise/scaleY', 'mixer.blendMode@blendMode_1/tex/e:synth.noise/seed/inherit'],
      src,
    )
    assert.equal(plan.diagnostics.filter((d) => d.code === 'S007').length, 1, src)
  }
})

function createTwoSurfaceMixerRegistry() {
  const custom = new EffectRegistry()
  for (const effect of registry.list()) custom.register(effect)
  custom.register(new EffectDefinition({
    namespace: 'user',
    func: 'twoSurf',
    kind: 'mixer',
    params: {
      firstTex: { type: 'surface', default: 'none', unset: 'black' },
      secondTex: { type: 'surface', default: 'none', unset: 'black' },
      mix: { type: 'float', default: 50, min: 0, max: 100, uniform: 'mixAmt' },
    },
    paramAliases: { first: 'firstTex', second: 'secondTex' },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex', firstTex: 'firstTex', secondTex: 'secondTex' }, outputs: { fragColor: 'outputTex' } }],
  }))
  return custom
}

test('a repeated alias keyword never outranks the canonical surface slot', () => {
  const custom = createTwoSurfaceMixerRegistry()
  const base = 'search synth, user\nsolid(color: #0000ff).write(o1)\nsolid(color: #00ff00).write(o2)\nsolid(color: #ffffff).write(o3)\n'
  const plan = compileDsl(base + 'noise().twoSurf(first: read(o1), first: read(o2), firstTex: read(o3)).write(o0)\nrender(o0)', custom)
  const step = plan.chains[3].steps[1]
  assert.equal(step.params.firstTex.name, 'o3')
  // The alias resolves to firstTex, so it cannot also fill secondTex.
  assert.equal(step.params.secondTex, null)
  assert.deepEqual([...step.explicitParams], ['firstTex'])
  assert.equal(plan.diagnostics.filter((d) => d.code === 'S007').length, 1)
  assert.equal(plan.diagnostics.filter((d) => d.code === 'S009').length, 0)
})

test('an aliased none still claims its surface slot so a positional fills the next one', () => {
  const custom = createTwoSurfaceMixerRegistry()
  const base = 'search synth, user\nsolid(color: #0000ff).write(o1)\n'
  const firstNone = compileDsl(base + 'noise().twoSurf(first: none, read(o1)).write(o0)\nrender(o0)', custom)
  const stepA = firstNone.chains[1].steps[1]
  assert.equal(stepA.params.firstTex, null)
  assert.equal(stepA.params.secondTex.name, 'o1')
  assert.deepEqual([...stepA.explicitParams], ['firstTex', 'secondTex'])
  assert.equal(firstNone.diagnostics.filter((d) => d.code === 'S007').length, 1)

  const secondNone = compileDsl(base + 'noise().twoSurf(second: none, read(o1)).write(o0)\nrender(o0)', custom)
  const stepB = secondNone.chains[1].steps[1]
  assert.equal(stepB.params.firstTex.name, 'o1')
  assert.equal(stepB.params.secondTex, null)
  assert.deepEqual([...stepB.explicitParams], ['firstTex', 'secondTex'])
})

test('both aliases resolve independently and each raises S007', () => {
  const custom = createTwoSurfaceMixerRegistry()
  const base = 'search synth, user\nsolid(color: #0000ff).write(o1)\nsolid(color: #00ff00).write(o2)\n'
  const plan = compileDsl(base + 'noise().twoSurf(first: read(o1), second: read(o2)).write(o0)\nrender(o0)', custom)
  const step = plan.chains[2].steps[1]
  assert.equal(step.params.firstTex.name, 'o1')
  assert.equal(step.params.secondTex.name, 'o2')
  assert.deepEqual([...step.explicitParams], ['firstTex', 'secondTex'])
  assert.equal(plan.diagnostics.filter((d) => d.code === 'S007').length, 2)
})
