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

// --- Boundary normalization ------------------------------------------------

test('tiling/samplingRadius normalization pins exact zero-radius and radius-combination boundaries', () => {
  const base = {
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    namespace: 'filter',
    func: 'radiusProbe',
    kind: 'filter',
    passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
  }

  // A plain 0 radius is the only exact-tiling radius allowed; the numeric
  // comparison admits -0 and keeps it verbatim, and any nonzero radius fails closed.
  for (const zero of [0, -0]) {
    const def = new EffectDefinition({ ...base, tiling: 'exact', samplingRadius: zero })
    assert.equal(def.samplingRadius == 0, true, 'zero radius compares equal to 0')
    assert.equal(Object.is(def.samplingRadius, zero), true, 'zero radius is stored verbatim')
    assert.equal(def.tilingReason, null)
  }
  for (const nonzero of [1e-9, 1, -1, Number.NaN, Infinity]) {
    assert.throws(
      () => new EffectDefinition({ ...base, tiling: 'exact', samplingRadius: nonzero }),
      /samplingRadius must be 0 or omitted/,
      `exact tiling must reject radius ${nonzero}`,
    )
  }

  // max([px, param]) keeps both arms; a param arm may not exceed the declared max.
  const combined = new EffectDefinition({
    ...base,
    tiling: 'overlap',
    samplingRadius: { max: [{ px: 4 }, { param: 'r', scale: 2, min: 0, max: 8 }] },
    params: { r: { type: 'float', default: 1, min: 0, max: 8 } },
  })
  assert.deepEqual(combined.samplingRadius, { max: [{ px: 4 }, { param: 'r', scale: 2, min: 0, max: 8 }] })

  // Parameters may be declared in `globals` instead of `params`.
  const viaGlobals = new EffectDefinition({
    ...base,
    tiling: 'overlap',
    samplingRadius: { sum: [{ px: 1 }, { param: 'g', add: 2 }] },
    globals: { g: { type: 'float', default: 0 } },
  })
  assert.deepEqual(viaGlobals.samplingRadius, { sum: [{ px: 1 }, { param: 'g', add: 2 }] })

  // A definition may declare BOTH containers (portable shape carries `globals`,
  // runtime shape carries `params`). A radius referencing either one resolves.
  const bothContainers = new EffectDefinition({
    ...base,
    tiling: 'overlap',
    samplingRadius: { max: [{ px: 4 }, { param: 'g' }, { param: 'r', scale: 2 }] },
    params: { r: { type: 'float', default: 1, min: 0, max: 8 } },
    globals: { g: { type: 'int', default: 1, min: 0, max: 4 } },
  })
  assert.deepEqual(bothContainers.samplingRadius, { max: [{ px: 4 }, { param: 'g' }, { param: 'r', scale: 2 }] })
  // A name declared in neither container still fails closed when both are present.
  assert.throws(
    () => new EffectDefinition({
      ...base,
      tiling: 'overlap',
      samplingRadius: { max: [{ px: 4 }, { param: 'missing' }] },
      params: { r: { type: 'float', default: 1 } },
      globals: { g: { type: 'int', default: 1 } },
    }),
    /not declared in globals|not declared/i,
  )

  // Fail-closed boundaries: inverted bounds, unknown param, over-deep nesting.
  const nested = (depth) => {
    let spec = 1
    for (let i = 0; i < depth; i += 1) spec = { sum: [spec] }
    return spec
  }
  assert.doesNotThrow(() => new EffectDefinition({ ...base, tiling: 'overlap', samplingRadius: nested(8) }))
  assert.throws(() => new EffectDefinition({ ...base, tiling: 'overlap', samplingRadius: nested(9) }), /nesting depth/)
  assert.throws(
    () => new EffectDefinition({
      ...base,
      tiling: 'overlap',
      samplingRadius: { param: 'r', min: 9, max: 8 },
      params: { r: { type: 'float', default: 1 } },
    }),
    /min/i,
  )
  assert.throws(
    () => new EffectDefinition({ ...base, tiling: 'overlap', samplingRadius: { prod: [{ param: 'nope' }] }, params: {} }),
    /not declared in globals|not declared/i,
  )
})

test('runtime and record-projection paths agree on which containers declare a radius param', () => {
  const passes = [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }]
  const base = { namespace: 'filter', func: 'parityProbe', kind: 'filter', tiling: 'overlap', passes }
  const both = {
    ...base,
    samplingRadius: { max: [{ px: 4 }, { param: 'r' }, { param: 'g', scale: 2 }] },
    params: { r: { type: 'float', default: 1, min: 0, max: 8 } },
    globals: { g: { type: 'int', default: 1, min: 0, max: 4 } },
  }
  // `new EffectDefinition` accepts the mixed declaration...
  assert.deepEqual(new EffectDefinition(both).samplingRadius, both.samplingRadius)
  // ...and so does the inventory projection that consumes the upstream
  // snapshot; a `param` naming either container must resolve on both paths.
  const record = projectDefinitionRecord('filter/parityProbe', 'filter', 'parityProbe', both, {})
  assert.deepEqual(record.samplingRadius, both.samplingRadius)

  // A name declared in neither container fails closed identically on both paths.
  const missing = {
    ...base,
    samplingRadius: { max: [{ px: 4 }, { param: 'missing' }] },
    params: { r: { type: 'float', default: 1 } },
    globals: { g: { type: 'int', default: 1 } },
  }
  assert.throws(() => new EffectDefinition(missing), /not declared in globals/)
  assert.throws(
    () => projectDefinitionRecord('filter/parityProbe', 'filter', 'parityProbe', missing, {}),
    /not declared in globals/,
  )

  // Globals-only (portable shape) stays accepted by the projection.
  const globalsOnly = {
    ...base,
    samplingRadius: { sum: [{ px: 1 }, { param: 'g', add: 2 }] },
    globals: { g: { type: 'float', default: 0 } },
  }
  assert.deepEqual(
    projectDefinitionRecord('filter/parityProbe', 'filter', 'parityProbe', globalsOnly, {}).samplingRadius,
    globalsOnly.samplingRadius,
  )
})

test('projected records round-trip through new EffectDefinition with every radius param declared', () => {
  const passes = [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }]
  const base = { namespace: 'filter', func: 'roundTrip', kind: 'filter', tiling: 'overlap', passes }
  const cases = [
    // Radius name declared only in the runtime `params` container.
    {
      ...base,
      samplingRadius: { param: 'r', scale: 2 },
      params: { r: { type: 'float', default: 2, min: 0, max: 8 } },
    },
    // Mixed containers: the radius expression names one of each.
    {
      ...base,
      samplingRadius: { max: [{ px: 4 }, { param: 'r' }, { param: 'g', scale: 2 }] },
      params: { r: { type: 'float', default: 1, min: 0, max: 8 } },
      globals: { g: { type: 'int', default: 1, min: 0, max: 4 } },
    },
    // Portable shape: everything in `globals`.
    {
      ...base,
      samplingRadius: { sum: [{ px: 1 }, { param: 'g', add: 2 }] },
      globals: { g: { type: 'float', default: 0 } },
    },
  ]
  for (const definition of cases) {
    const record = projectDefinitionRecord('filter/roundTrip', 'filter', 'roundTrip', definition, {})
    const radiusNames = [...JSON.stringify(record.samplingRadius).matchAll(/"param":"([^"]+)"/g)].map((m) => m[1])
    assert.ok(radiusNames.length > 0, 'the case should exercise at least one param-radius reference')
    for (const name of radiusNames) {
      assert.ok(Object.hasOwn(record.params, name), `record.params must declare radius param '${name}'`)
    }
    // The projection output is itself a valid definition: same radius spec, same params,
    // and no undeclared radius reference.
    const rebuilt = new EffectDefinition(record)
    assert.deepEqual(rebuilt.samplingRadius, definition.samplingRadius)
    // Merged key order: `globals` first, then `params`, with `params` winning a collision.
    const merged = { ...(definition.globals ?? {}), ...(definition.params ?? {}) }
    assert.deepEqual(rebuilt.paramNames, Object.keys(merged))
    assert.deepEqual(Object.keys(rebuilt.params), Object.keys(record.params))
  }
  // A name declared in both containers is projected once, from `params`, matching
  // `declaredRadiusParams` precedence, so the record stays internally consistent.
  const collision = {
    ...base,
    samplingRadius: { param: 'r' },
    params: { r: { type: 'float', default: 3, min: 0, max: 9 } },
    globals: { r: { type: 'int', default: 1 } },
  }
  const collisionRecord = projectDefinitionRecord('filter/roundTrip', 'filter', 'roundTrip', collision, {})
  assert.deepEqual(Object.keys(collisionRecord.params), ['r'])
  assert.equal(collisionRecord.params.r.type, 'float')
  assert.equal(new EffectDefinition(collisionRecord).params.r.default, 3)
})

test('accepted tiling metadata is deep-frozen and tiling "none" requires a reason', () => {
  const localBase = {
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    namespace: 'filter',
    func: 'freezeProbe',
    kind: 'filter',
    passes: [{ name: 'main', program: 'main', outputs: { fragColor: 'outputTex' } }],
  }
  const def = new EffectDefinition({ ...localBase, tiling: 'overlap', samplingRadius: { max: [{ px: 4 }, { sum: [1, { px: 2 }] }] } })
  assert.equal(Object.isFrozen(def), true, 'the definition record is frozen')
  assert.equal(Object.isFrozen(def.samplingRadius), true, 'the radius root is frozen')
  assert.equal(Object.isFrozen(def.samplingRadius.max), true, 'nested radius arrays are frozen')
  assert.equal(Object.isFrozen(def.samplingRadius.max[1].sum[1]), true, 'leaf radius objects are frozen')
  assert.throws(() => { def.samplingRadius.max[0].px = 9 }, TypeError)
  assert.equal(def.samplingRadius.max[0].px, 4)

  // A stateful effect must declare why it cannot tile, and an empty reason is rejected.
  assert.throws(
    () => new EffectDefinition({ ...localBase, tiling: 'none' }),
    /tilingReason must be a non-empty string/,
  )
  assert.throws(
    () => new EffectDefinition({ ...localBase, tiling: 'none', tilingReason: '' }),
    /tilingReason must be a non-empty string/,
  )
  // Whitespace-only reasons trim to empty and must fail closed too.
  assert.throws(
    () => new EffectDefinition({ ...localBase, tiling: 'none', tilingReason: '   \t\n' }),
    /tilingReason must be a non-empty string/,
  )
  const stateful = new EffectDefinition({ ...localBase, tiling: 'none', tilingReason: 'reads previous frame' })
  assert.equal(stateful.tilingReason, 'reads previous frame')
  assert.equal(stateful.samplingRadius, null)
})

test('projectDefinitionRecord is order-stable and never mutates the source definition', () => {
  const definition = {
    format: PORTABLE_FORMAT,
    version: PORTABLE_VERSION,
    namespace: 'synth',
    func: 'orderProbe',
    kind: 'generator',
    tiling: 'exact',
    loopLevel: 'noise',
    includes: ['shared/hash.glsl'],
    globals: {
      b: { type: 'int', default: 2, inheritsSeed: true, cpuOnly: false },
      a: { type: 'float', default: 1, min: 0, max: 4 },
    },
    passes: [{ name: 'main', program: 'main', outputs: { color: 'outputTex', depth: 'depthTex' } }],
  }
  const first = projectDefinitionRecord('synth/orderProbe', 'synth', 'orderProbe', definition, {})
  // Same members, different declaration order above and at the top level below.
  const shuffled = {
    passes: definition.passes,
    globals: { a: definition.globals.a, b: definition.globals.b },
    includes: ['shared/hash.glsl'],
    loopLevel: 'noise',
    tiling: 'exact',
    kind: 'generator',
    func: 'orderProbe',
    namespace: 'synth',
    version: PORTABLE_VERSION,
    format: PORTABLE_FORMAT,
  }
  const second = projectDefinitionRecord('synth/orderProbe', 'synth', 'orderProbe', shuffled, {})
  assert.deepEqual(second, first)
  // Records are not canonicalized: `params` follows the declared `globals` order, so an
  // order-insensitive digest must sort keys rather than rely on JSON.stringify alone.
  assert.deepEqual(Object.keys(first.params), ['b', 'a'])
  assert.deepEqual(Object.keys(second.params), ['a', 'b'])
  const sortKeys = (value) => (value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]))
    : value)
  assert.equal(JSON.stringify(sortKeys(second)), JSON.stringify(sortKeys(first)))
  // Per-field values are identical across both orderings.
  assert.deepEqual(second.params.a, first.params.a)
  assert.deepEqual(second.params.b, first.params.b)
  // Falsy-but-present flags are preserved rather than dropped by a truthiness test.
  assert.equal(first.params.b.inheritsSeed, true)
  assert.equal(first.params.b.cpuOnly, false)
  assert.equal(Object.hasOwn(first.params.b, 'cpuOnly'), true)
  // Projection must not mutate the source definition.
  assert.deepEqual(Object.keys(definition.globals), ['b', 'a'])
  assert.equal(definition.globals.b.default, 2)
  assert.equal(Object.isFrozen(definition.globals.b), false)
})

test('projectParam drops absent fields, keeps explicit falsy ones, and resolves std enum tables', () => {
  const stdEnums = { blend: { add: { value: 1 }, multiply: { value: 2 } } }
  const projected = projectParam({ type: 'enum', enum: 'blend', default: 1, max: undefined, min: 0 }, stdEnums)
  assert.deepEqual(projected, { type: 'enum', default: 1, enum: 'blend', min: 0, choices: { add: 1, multiply: 2 } })
  assert.equal(Object.hasOwn(projected, 'max'), false)

  const explicit = projectParam({ type: 'int', default: 0, cpuOnly: false, inheritsSeed: false, zero: 0 })
  assert.deepEqual(explicit, { type: 'int', default: 0, zero: 0, cpuOnly: false, inheritsSeed: false })

  // An inline choices table wins over the std enum table.
  const inline = projectParam({ type: 'int', enum: 'blend', choices: { solo: 3 } }, stdEnums)
  assert.deepEqual(inline.choices, { solo: 3 })

  // Unknown projection keys are not leaked into the record.
  const narrowed = projectParam({ type: 'int', default: 0, internalScratch: { secret: true } })
  assert.equal(Object.hasOwn(narrowed, 'internalScratch'), false)
})
