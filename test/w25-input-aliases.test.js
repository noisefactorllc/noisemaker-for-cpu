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
      mix: { type: 'float', default: 50, min: 0, max: 100, uniform: 'mixAmt' },
    },
    paramAliases: { tex: 'blendTex' },
    passes: [{ name: 'main', program: 'main', inputs: { inputTex: 'inputTex', tex: 'blendTex' }, outputs: { fragColor: 'outputTex' } }],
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
