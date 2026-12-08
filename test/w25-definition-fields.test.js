import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { isSeedParam } from '../src/dsl/random.js'
import { EffectDefinition, PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { loadDefinitionFromDirectory, projectDefinitionRecord, projectParam } from '../scripts/upstream/inventory.js'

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
    samplingRadius: { max: [{ px: 8, renderScale: true }, { param: 'mode', scale: 2, min: 0, max: 16 }] },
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
  assert.deepEqual(record.samplingRadius, { max: [{ px: 8, renderScale: true }, { param: 'mode', scale: 2, min: 0, max: 16 }] })
  assert.equal(record.loopLevel, 'exact')
  assert.deepEqual(record.includes, ['shared/hash.glsl'])
  assert.deepEqual(record.cooperatingGroups, [{ group: 'loop', role: 'reader', resources: { global_accum: 'read' } }])
  assert.equal(record.params.seedAlt.inheritsSeed, true)
  assert.deepEqual(record.params.mode.displayOrder, ['b', 'a'])
  assert.equal(record.params.blendTex.unset, 'black')
  assert.equal(record.params.blendTex.ui.category, 'input')
  assert.equal(record.passes.length, 1)
  assert.equal(record.passes[0].name, 'main')

  const noneRecord = projectDefinitionRecord('filter/stateful', 'filter', 'stateful', {
    ...rawDef,
    func: 'stateful',
    tiling: 'none',
    tilingReason: 'reads previous frame history',
    samplingRadius: undefined,
    loopLevel: 'noise',
  }, {})
  assert.equal(noneRecord.tiling, 'none')
  assert.equal(noneRecord.tilingReason, 'reads previous frame history')
  assert.equal(noneRecord.loopLevel, 'noise')
})

test('loadDefinitionFromDirectory merges sibling definition.json package metadata when definition.js omits includes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nm-cpu-inv-'))
  try {
    const dir = join(root, 'synth', 'hashNoise')
    mkdirSync(dir, { recursive: true })
    // Simulate runtime Effect instance from definition.js which omits package-only includes/format/version
    writeFileSync(join(dir, 'definition.js'), [
      'export default {',
      '  name: "Hash Noise",',
      '  namespace: "synth",',
      '  func: "hashNoise",',
      '  tiling: "exact",',
      '  loopLevel: "noise",',
      '  globals: {},',
      '  passes: [{ name: "main", program: "main", inputs: {}, outputs: { fragColor: "outputTex" } }],',
      '}',
    ].join('\n'))
    writeFileSync(join(dir, 'definition.json'), JSON.stringify({
      format: PORTABLE_FORMAT,
      version: PORTABLE_VERSION,
      includes: ['shared/hash.glsl', 'shared/hash.wgsl'],
    }))
    const loaded = await loadDefinitionFromDirectory(root, 'synth', 'hashNoise')
    assert.equal(loaded.format, PORTABLE_FORMAT)
    assert.equal(loaded.version, PORTABLE_VERSION)
    assert.deepEqual(loaded.includes, ['shared/hash.glsl', 'shared/hash.wgsl'])
    const rec = projectDefinitionRecord('synth/hashNoise', 'synth', 'hashNoise', loaded, {})
    assert.deepEqual(rec.includes, ['shared/hash.glsl', 'shared/hash.wgsl'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('EffectDefinition retains metadata and enforces Portable format/version and tiling-spec declarations fail-closed', () => {
  const validV2 = new EffectDefinition({
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    namespace: 'filter',
    func: 'v2Probe',
    kind: 'filter',
    tiling: 'exact',
    samplingRadius: 0,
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
  assert.equal(validV2.tilingReason, null)
  assert.equal(validV2.samplingRadius, 0)
  assert.equal(validV2.loopLevel, 'exact')
  assert.deepEqual(validV2.includes, ['shared/hash.glsl'])
  assert.equal(validV2.passes.length, 1)
  assert.equal(validV2.passes[0].name, 'render')

  const validOverlap = new EffectDefinition({
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    namespace: 'filter',
    func: 'v2Overlap',
    kind: 'filter',
    tiling: 'overlap',
    samplingRadius: { sum: [{ px: 2 }, { prod: [{ param: 'r', scale: 1.5, min: 0, max: 16 }, { px: 1 }] }] },
    loopLevel: 'noise',
    params: { r: { type: 'float', default: 2 } },
    passes: { render: { program: 'main', inputs: { inputTex: 'inputTex' }, outputs: { fragColor: 'outputTex' } } },
  })
  assert.equal(validOverlap.tiling, 'overlap')
  assert.equal(validOverlap.loopLevel, 'noise')

  const validNone = new EffectDefinition({
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    namespace: 'filter',
    func: 'v2None',
    kind: 'filter',
    tiling: 'none',
    tilingReason: 'reads previous frame state',
    passes: [{ name: 'main', program: 'main' }],
  })
  assert.equal(validNone.tiling, 'none')
  assert.equal(validNone.tilingReason, 'reads previous frame state')

  for (const badExtra of [
    { tiling: 'seamless' },
    { tiling: 'overlap' },
    { tiling: 'overlap', samplingRadius: 1, tilingReason: 'forbidden' },
    { tiling: 'overlap', samplingRadius: -1 },
    { tiling: 'overlap', samplingRadius: {} },
    { tiling: 'overlap', samplingRadius: { param: 'missing' }, params: { r: { type: 'float', default: 1 } } },
    { tiling: 'overlap', samplingRadius: { max: [] } },
    { tiling: 'exact', samplingRadius: 2 },
    { tiling: 'exact', tilingReason: 'forbidden' },
    { tiling: 'none' },
    { tiling: 'none', tilingReason: 'stateful', samplingRadius: 1 },
    { samplingRadius: 1 },
    { loopLevel: 'frame' },
  ]) {
    assert.throws(
      () => new EffectDefinition({
        format: PORTABLE_FORMAT,
        version: PORTABLE_VERSION,
        namespace: 'filter',
        func: 'badTiling',
        kind: 'filter',
        passes: [{ name: 'main', program: 'main' }],
        ...badExtra,
      }),
      TypeError,
    )
  }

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
