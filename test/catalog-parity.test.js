import assert from 'node:assert/strict'
import test from 'node:test'

import { effectCatalog } from '../src/effects/catalog.js'
import { EffectDefinition, PORTABLE_FORMAT, PORTABLE_VERSION, isStarterDefinition } from '../src/effects/definition.js'
import { eligibleEffectIds, effectRecords } from '../src/effects/generated/upstream-snapshot.js'

test('runtime catalog is the exact wave F canonical inventory', () => {
  assert.deepEqual(effectCatalog.map((effect) => effect.id), eligibleEffectIds)
  // The reactive effects are imported with the catalog and graded through host-fed
  // external-input fixtures (the parity closure contract counts them as expected cases).
  assert.deepEqual(effectCatalog.filter((effect) => ['synth/scope', 'synth/spectrum', 'synth/roll', 'render/meshLoader', 'render/meshRender'].includes(effect.id)).map((effect) => effect.id).sort(), ['render/meshLoader', 'render/meshRender', 'synth/roll', 'synth/scope', 'synth/spectrum'])
})

test('runtime definitions preserve canonical metadata and pass schemas', () => {
  const catalog = new Map(effectCatalog.map((effect) => [effect.id, effect]))
  const records = new Map(effectRecords.map((effect) => [effect.id, effect]))

  for (const id of ['filter/adjust', 'filter/bloom', 'filter/normalize', 'filter/text', 'synth/media', 'mixer/blendMode']) {
    const definition = catalog.get(id)
    const record = records.get(id)
    assert.equal(definition.name, record.name)
    assert.deepEqual(definition.passes, record.passes)
    assert.deepEqual(definition.textures, record.textures)
    assert.equal(definition.externalTexture, record.externalTexture)
  }

  // The sampled ids above act as a readable probe; the whole inventory must hold the same
  // contract so a regenerated snapshot cannot drift for the 397 effects the sample omits.
  // `params` carries each effect's full schema (types, bounds, choices, defines), so it is
  // compared whole rather than field by field.
  // `undefined` and `null` are compared as equal here: records omit absent fields, definitions
  // expose them as null, and both mean "not set" for these metadata fields.
  const normalize = (value) => (value === undefined ? null : value)
  let compared = 0
  for (const definition of effectCatalog) {
    const record = records.get(definition.id)
    for (const field of ['name', 'kind', 'passes', 'textures', 'externalTexture', 'domain', 'outputTex3d', 'outputGeo', 'loopRole', 'params']) {
      assert.deepEqual(normalize(definition[field]), normalize(record[field]), `${definition.id} field ${field}`)
    }
    compared += 1
  }
  // Guards against an empty or truncated catalog quietly satisfying the loop above.
  assert.equal(compared, eligibleEffectIds.length, 'every catalog entry was compared')
  assert.equal(effectCatalog.length, effectRecords.length, 'catalog and snapshot record counts agree')

  const volumeNoise = catalog.get('synth3d/noise3d')
  assert.equal(volumeNoise.domain, 'volume-generator')
  assert.equal(volumeNoise.outputTex3d, 'volumeCache')
  assert.equal(volumeNoise.outputGeo, 'geoBuffer')
  const palette3d = catalog.get('filter3d/palette3d')
  assert.equal(palette3d.domain, 'volume-filter')
  assert.equal(palette3d.outputGeo, 'inputGeo')
  const render3d = catalog.get('render/render3d')
  assert.equal(render3d.domain, 'volume-renderer')
  assert.equal(render3d.outputTex3d, 'inputTex3d')
  assert.equal(catalog.get('render/loopBegin').loopRole, 'begin')
  assert.equal(catalog.get('render/loopEnd').loopRole, 'end')
})

test('runtime definitions deeply freeze shared catalog metadata', () => {
  const noise = effectCatalog.find((effect) => effect.id === 'synth/noise')
  const gradient = effectCatalog.find((effect) => effect.id === 'synth/gradient')
  const blend = effectCatalog.find((effect) => effect.id === 'mixer/blendMode')
  assert.ok(Object.isFrozen(gradient.params.color1.default))
  assert.ok(Object.isFrozen(noise.params.type.choices))
  assert.ok(Object.isFrozen(blend.passes[0].inputs))
  assert.throws(() => { gradient.params.color1.default[0] = 99 }, TypeError)
  assert.throws(() => { blend.passes[0].inputs.tex = 'corrupt' }, TypeError)
})

test('paramAliases is frozen and only ever names real parameters', () => {
  // `paramAliases` is rewritten at compile time (compiler.js resolves an alias
  // to a canonical parameter name), so a mutable map on a shared catalog
  // definition lets any caller retarget a later compile in place. Every other
  // metadata object the catalog exposes is frozen by EffectDefinition; this map
  // must hold the same contract, and each target must name a declared param.
  const withAliases = effectCatalog.filter((effect) => effect.paramAliases !== null)
  assert.equal(withAliases.length, 31, 'the catalog still declares its alias maps')
  for (const definition of withAliases) {
    assert.ok(Object.isFrozen(definition.paramAliases), `${definition.id} paramAliases is frozen`)
    for (const [from, to] of Object.entries(definition.paramAliases)) {
      assert.equal(typeof to, 'string', `${definition.id} alias ${from} names a string`)
      assert.ok(Object.hasOwn(definition.params, to), `${definition.id} alias ${from} targets a real parameter`)
    }
  }
  const lighting = effectCatalog.find((effect) => effect.id === 'filter/lighting')
  assert.equal(lighting.paramAliases.heightMap, 'heightTex')
  assert.throws(() => { lighting.paramAliases.heightMap = 'corrupt' }, TypeError)
  assert.equal(lighting.paramAliases.heightMap, 'heightTex')
  // The alias still resolves, and the rejected rewrite did not leak into it.
  assert.deepEqual(
    lighting.normalizeArguments([{ name: 'heightMap', value: 'inputTex' }]),
    lighting.normalizeArguments([{ name: 'heightTex', value: 'inputTex' }]),
  )
})

test('every deprecated alias resolves to its canonical parameter for the default value', () => {
  // The alias map is only correct if the migration is visible at the point of
  // use, not just at the point of declaration: for each declared alias, the
  // value produced by naming the old name must equal the value produced by
  // naming the new one. A table entry pointing at the wrong parameter, or an
  // alias whose target is shadowed by the same key, is caught here even though
  // the target exists. Alias keys must also be own keys only — an alias named
  // after an Object.prototype member would otherwise never match.
  const prototypeNames = new Set(Object.getOwnPropertyNames(Object.prototype))
  let resolved = 0
  for (const definition of effectCatalog) {
    if (!definition.paramAliases) continue
    for (const [from, to] of Object.entries(definition.paramAliases)) {
      assert.equal(prototypeNames.has(from), false, `${definition.id} alias ${from} is not an inherited name`)
      assert.equal(Object.hasOwn(definition.params, from), false, `${definition.id} alias ${from} does not shadow a declared param`)
      const canonical = definition.params[to]
      assert.ok(canonical && 'default' in canonical, `${definition.id} alias ${from} targets a parameter with a default`)
      const viaAlias = definition.normalizeArguments([{ name: from, value: canonical.default }])
      const viaCanonical = definition.normalizeArguments([{ name: to, value: canonical.default }])
      assert.deepEqual(viaAlias, viaCanonical, `${definition.id} alias ${from} -> ${to} matches the canonical value`)
      resolved++
    }
  }
  assert.equal(resolved, 48, 'every declared alias was exercised')
})

test('an alias yields to a canonical argument regardless of source order', () => {
  // Upstream's resolveParamAliases keeps the canonical value when both names are
  // supplied; the first value is a hover/alias name and the second is a
  // correction, so accepting the alias would silently discard an explicit value.
  // The compare must be order-independent: an alias appearing *after* the
  // canonical name is the case a naive last-wins loop gets wrong.
  const definition = effectCatalog.find((effect) => effect.paramAliases?.heightMap === 'heightTex')
  assert.ok(definition, 'a definition still declares an alias')
  const canonicalOnly = definition.normalizeArguments([{ name: 'heightTex', value: 'inputTex' }])
  const aliased = definition.normalizeArguments([{ name: 'heightMap', value: 'inputTex' }])
  assert.deepEqual(canonicalOnly, aliased, 'the alias alone produces the canonical binding')
  for (const args of [
    [{ name: 'heightTex', value: 'inputTex' }, { name: 'heightMap', value: 'none' }],
    [{ name: 'heightMap', value: 'none' }, { name: 'heightTex', value: 'inputTex' }],
  ]) {
    // 'none' resolves to a distinct binding (null), so a last-wins loop that
    // accepted the alias would be observable here rather than masked.
    const resolved = definition.normalizeArguments(args)
    assert.deepEqual(resolved, canonicalOnly, 'the canonical value wins in both orders')
    assert.equal(Object.hasOwn(resolved, 'heightMap'), false, 'the alias is consumed, not kept')
  }
})

test('the derived starter verdict tolerates every passes shape instead of throwing', () => {
  // `isStarterDefinition` is the derivation behind `starter`, applied to
  // definitions that arrive from hosts and portable files, so a malformed or
  // map-shaped `passes` must yield a verdict, not a TypeError out of
  // `passes.some`. Both shapes below threw before the fix.
  const portable = (passes, textures = {}) => new EffectDefinition({
    format: PORTABLE_FORMAT, version: PORTABLE_VERSION, namespace: 'a', func: 'b',
    kind: 'mixer', passes, textures, params: {},
  })
  // Portable v2 passes are a name-keyed map, and the derived verdict must agree
  // with the one EffectDefinition computed for the same spec.
  const free = portable({ main: { inputs: { tex: 'inputTex' } } })
  assert.equal(free.starter, false)
  assert.equal(isStarterDefinition({ ...free, starter: undefined }), free.starter)
  const fedByPipeline = portable({ main: { inputs: { a: 'global_missing' } } })
  assert.equal(fedByPipeline.starter, false, 'an undeclared global_ input is a pipeline input')
  assert.equal(isStarterDefinition({ ...fedByPipeline, starter: undefined }), false)
  const declared = portable({ main: { inputs: { a: 'global_missing' } } }, { global_missing: {} })
  assert.equal(declared.starter, true, 'a declared global_ texture is not a pipeline input')
  assert.equal(isStarterDefinition({ ...declared, starter: undefined }), true)
  // A raw map without the portable format tag, a null pass, and a non-object
  // `passes` all resolve without throwing.
  assert.equal(isStarterDefinition({ kind: 'mixer', passes: { main: { inputs: {} } } }), true)
  assert.equal(isStarterDefinition({ kind: 'mixer', passes: [null] }), true)
  assert.equal(isStarterDefinition({ kind: 'mixer', passes: 7 }), true)
  assert.equal(isStarterDefinition({ kind: 'mixer', passes: undefined }), true)
})

test('canonical aliases, member enums, strings, booleans, and hex colors normalize without schema drift', () => {
  const catalog = new Map(effectCatalog.map((effect) => [effect.id, effect]))
  const noise = catalog.get('synth/noise').normalizeArguments([
    { name: 'type', value: 'simplex' },
  ])
  assert.equal(noise.type, 10)
  assert.equal(noise.wrap, true)

  const channel = catalog.get('filter/channel').normalizeArguments([
    { name: 'channel', value: 'channel.a' },
  ])
  assert.equal(channel.channel, 3)

  const text = catalog.get('filter/text').normalizeArguments([
    { name: 'font', value: 'font.monospace' },
    { name: 'matteColor', value: '#336699' },
  ])
  assert.equal(text.font, 'monospace')
  assert.deepEqual(text.matteColor, [0.2, 0.4, 0.6])

  const lighting = catalog.get('filter/lighting').normalizeArguments([])
  assert.deepEqual(lighting.heightTex, { kind: 'input' })

  const landscape = catalog.get('render/renderLandscape3d')
  assert.equal(landscape.params.filtering.type, 'int')
  assert.equal(landscape.params.filtering.default, 1)
  assert.equal(landscape.params.filtering.define, 'FILTERING')
  assert.deepEqual(landscape.params.filtering.choices, { isosurface: 0, voxel: 1 })
  const landscapeDefault = landscape.normalizeArguments([])
  assert.equal(landscapeDefault.filtering, 1)
  const landscapeIso = landscape.normalizeArguments([{ name: 'filtering', value: 'filtering.isosurface' }])
  assert.equal(landscapeIso.filtering, 0)
})

test('every numeric default normalizes inside its declared bounds and choices', () => {
  // Guards the whole inventory, not just the sampled definitions: a regenerated snapshot that
  // moved a default outside [min, max] or off its enum would otherwise pass all other tests.
  let checked = 0
  for (const definition of effectCatalog) {
    const normalized = definition.normalizeArguments([])
    for (const [name, param] of Object.entries(definition.params ?? {})) {
      if (param.type !== 'int' && param.type !== 'float') continue
      const value = normalized[name]
      assert.ok(Number.isFinite(value), `${definition.id}.${name} default ${value}`)
      if (param.min !== undefined) assert.ok(value >= param.min, `${definition.id}.${name} ${value} < min ${param.min}`)
      if (param.max !== undefined) assert.ok(value <= param.max, `${definition.id}.${name} ${value} > max ${param.max}`)
      if (param.choices && typeof param.choices === 'object') {
        assert.ok(Object.values(param.choices).includes(value), `${definition.id}.${name} ${value} outside choices`)
      }
      checked += 1
    }
  }
  assert.ok(checked > 2000, `expected to check the numeric inventory, got ${checked}`)
})

test('input-free classic programs are generators, including fractal', () => {
  const fractal = effectCatalog.find((effect) => effect.id === 'classicNoisedeck/fractal')
  assert.equal(fractal.kind, 'generator')
})

test('volume, geometry, and mat3 defaults normalize through runtime definitions', () => {
  const catalog = new Map(effectCatalog.map((effect) => [effect.id, effect]))
  const cellular = catalog.get('synth3d/cellularAutomata3d').normalizeArguments([])
  assert.equal(cellular.seedVol, 'vol0')
  assert.equal(cellular.seedGeo, 'geo0')
  const cubemap = catalog.get('render/renderCubemap3d').normalizeArguments([])
  assert.deepEqual(cubemap.cubeBasis, [1, 0, 0, 0, 1, 0, 0, 0, 1])
})
