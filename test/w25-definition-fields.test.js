import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { isSeedParam } from '../src/dsl/random.js'
import { EffectDefinition, PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { projectDefinitionRecord, projectParam } from '../scripts/upstream/inventory.js'

test('inventory projection retains W25 F1/F3/F5/F7/F8/F12 and inheritsSeed definition fields', () => {
  const param = projectParam({
    type: 'surface',
    default: 'none',
    colorModeUniform: 'hasBlend',
    unset: 'black',
    displayOrder: ['normal', 'multiply'],
    inheritsSeed: true,
    ui: { label: 'blend map', category: 'input', control: 'surface' },
  }, {})
  assert.equal(param.unset, 'black')
  assert.deepEqual(param.displayOrder, ['normal', 'multiply'])
  assert.equal(param.inheritsSeed, true)
  assert.deepEqual(param.ui, { label: 'blend map', category: 'input', control: 'surface' })

  const rawDef = {
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    name: 'Probe',
    namespace: 'filter',
    func: 'probe',
    starter: false,
    description: 'W25 probe',
    tags: ['test'],
    tiling: 'overlap',
    tilingReason: '3x3 neighborhood kernel',
    samplingRadius: { max: 8 },
    loopLevel: 'exact',
    includes: ['shared/hash.glsl'],
    cooperatingGroups: [{ group: 'loop', role: 'reader', resources: { global_accum: 'read' } }],
    globals: {
      seedAlt: { type: 'int', default: 1, min: 0, max: 100, inheritsSeed: true, uniform: 'seedAlt' },
      mode: { type: 'int', default: 0, choices: { a: 0, b: 1 }, displayOrder: ['b', 'a'], uniform: 'mode' },
      blendTex: { type: 'surface', default: 'none', unset: 'black', colorModeUniform: 'hasBlend', ui: { category: 'input', control: 'surface' } },
    },
    passes: {
      main: { program: 'main', inputs: { inputTex: 'inputTex', tex: 'blendTex' }, outputs: { fragColor: 'outputTex' } },
    },
  }
  const record = projectDefinitionRecord('filter/probe', 'filter', 'probe', rawDef, {})
  assert.equal(record.tiling, 'overlap')
  assert.equal(record.tilingReason, '3x3 neighborhood kernel')
  assert.deepEqual(record.samplingRadius, { max: 8 })
  assert.equal(record.loopLevel, 'exact')
  assert.deepEqual(record.includes, ['shared/hash.glsl'])
  assert.deepEqual(record.cooperatingGroups, [{ group: 'loop', role: 'reader', resources: { global_accum: 'read' } }])
  assert.equal(record.params.seedAlt.inheritsSeed, true)
  assert.deepEqual(record.params.mode.displayOrder, ['b', 'a'])
  assert.equal(record.params.blendTex.unset, 'black')
  assert.equal(record.params.blendTex.ui.category, 'input')
  assert.equal(record.passes.length, 1)
  assert.equal(record.passes[0].name, 'main')
})

test('EffectDefinition retains W25 fields and refuses unsupported Portable format/version fail-closed', () => {
  const validV2 = new EffectDefinition({
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    namespace: 'filter',
    func: 'v2Probe',
    kind: 'filter',
    tiling: 'exact',
    tilingReason: 'pointwise',
    samplingRadius: { max: 0 },
    loopLevel: 'exact',
    includes: ['shared/hash.glsl'],
    params: {
      customSeed: { type: 'int', default: 1, min: 0, max: 100, inheritsSeed: true },
    },
    passes: {
      render: { program: 'main', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } },
    },
  })
  assert.equal(validV2.tiling, 'exact')
  assert.equal(validV2.tilingReason, 'pointwise')
  assert.deepEqual(validV2.samplingRadius, { max: 0 })
  assert.equal(validV2.loopLevel, 'exact')
  assert.deepEqual(validV2.includes, ['shared/hash.glsl'])
  assert.equal(validV2.passes.length, 1)
  assert.equal(validV2.passes[0].name, 'render')

  // Future/unsupported version fails closed
  assert.throws(
    () => new EffectDefinition({
      format: PORTABLE_FORMAT,
      version: 3,
      namespace: 'filter',
      func: 'future',
      kind: 'filter',
      passes: [{ name: 'main', program: 'main' }],
    }),
    /version/i,
  )

  // Missing version on declared portable format fails closed
  assert.throws(
    () => new EffectDefinition({
      format: PORTABLE_FORMAT,
      namespace: 'filter',
      func: 'missingVer',
      kind: 'filter',
      passes: [{ name: 'main', program: 'main' }],
    }),
    /version/i,
  )

  // Unknown format fails closed
  assert.throws(
    () => new EffectDefinition({
      format: 'noisemaker-future-format',
      version: 2,
      namespace: 'filter',
      func: 'badFmt',
      kind: 'filter',
      passes: [{ name: 'main', program: 'main' }],
    }),
    /format/i,
  )
})

test('inheritsSeed is read dynamically from definition metadata without applying 2.x overlays to shaders 1 editions', () => {
  const dynamicDef = new EffectDefinition({
    namespace: 'synth',
    func: 'seeded',
    kind: 'generator',
    params: {
      customSeed: { type: 'int', default: 1, min: 1, max: 100, inheritsSeed: true },
      plainInt: { type: 'int', default: 1, min: 1, max: 100 },
    },
    passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
  })
  assert.equal(isSeedParam(dynamicDef, 'customSeed'), true)
  assert.equal(isSeedParam(dynamicDef, 'plainInt'), false)

  const reg = new EffectRegistry()
  reg.register(dynamicDef)
  const draws = []
  const compiled = compileDsl('search synth\nseed 7\nseeded().write(o0)\nrender(o0)', reg, { onDraw: (d) => draws.push(d) })
  assert.deepEqual(draws.map((d) => d.key), ['synth.seeded@seeded_1/customSeed/inherit'])
  assert.ok(compiled.chains[0].steps[0].params.customSeed >= 1 && compiled.chains[0].steps[0].params.customSeed <= 100)

  // Under shaders 1*, absent inheritsSeed on a 1.x matrixSeed does NOT apply the 2.x overlay
  const legacyLife = new EffectDefinition({
    namespace: 'points',
    func: 'life',
    kind: 'generator',
    params: {
      matrixSeed: { type: 'int', default: 0, min: 0, max: 100 },
    },
    passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
  })
  assert.equal(isSeedParam(legacyLife, 'matrixSeed', { legacy1x: true }), false)
  assert.equal(isSeedParam(legacyLife, 'matrixSeed', { legacy1x: false }), true)
})
