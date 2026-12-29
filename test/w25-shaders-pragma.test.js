import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import {
  SHADERS_PRAGMA_PATTERN,
  extractShadersPragma,
  isLegacy1xEdition,
  parseShadersPragma,
  resolveLegacyEdition,
} from '../src/dsl/shaders-pragma.js'
import { createDefaultRegistry, kernelFactories } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import {
  BUNDLED_LEGACY_1X_EDITIONS,
  BUNDLED_LEGACY_1X_RELEASES,
  defaultLegacyShadersProvider,
} from '../src/effects/legacy-1x.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = createDefaultRegistry()
const CLI_PATH = resolve('bin/noisemaker-cpu.js')

function createLegacy1xEdition(resolvedVersion, colorRgb) {
  const legacyRegistry = new EffectRegistry()
  legacyRegistry.register(new EffectDefinition({
    namespace: 'synth',
    func: 'noise',
    kind: 'generator',
    params: {
      scaleX: { type: 'float', default: 75, min: 1, max: 100, uniform: 'scaleX' },
      legacyFlag: { type: 'int', default: 1, min: 0, max: 4, uniform: 'legacyFlag' },
      seed: { type: 'int', default: 1, min: 1, max: 100, uniform: 'seed' },
    },
    paramAliases: { legacyScale: 'scaleX' },
    passes: [{ name: 'main', program: 'noise', outputs: { fragColor: 'outputTex' } }],
  }))
  const legacyFactories = new Map([
    ['synth/noise:noise', () => (_ctx, out) => {
      out[0] = colorRgb[0]
      out[1] = colorRgb[1]
      out[2] = colorRgb[2]
      out[3] = 1
    }],
  ])
  return {
    resolvedVersion,
    registry: legacyRegistry,
    kernelFactories: legacyFactories,
  }
}

test('shaders pragma parses 1, 1.0, and 1.0.353 with exact precision and any header order', () => {
  assert.equal(SHADERS_PRAGMA_PATTERN.test('1'), true)
  assert.equal(SHADERS_PRAGMA_PATTERN.test('1.0'), true)
  assert.equal(SHADERS_PRAGMA_PATTERN.test('1.0.353'), true)
  assert.equal(SHADERS_PRAGMA_PATTERN.test('2.0'), false)

  const v2Noise = registry.get('synth', 'noise')
  for (const [version, precision] of [['1', 'major'], ['1.0', 'minor'], ['1.0.353', 'patch'], ['1.5', 'minor'], ['1.5.48', 'patch']]) {
    const parsed = parseShadersPragma(version)
    assert.deepEqual(parsed, { version, precision, pathSegment: `/${version}/` })
    const src = `search synth\nshaders ${version}\nnoise().write(o0)\nrender(o0)`
    const ast = parseDsl(src)
    assert.equal(ast.shaders?.value, version)
    assert.equal(extractShadersPragma(src), version)
    const plan = compileDsl(src, registry)
    assert.equal(plan.shaders, version)
    assert.equal(plan.shadersEdition?.precision, precision)
    assert.equal(plan.shadersEdition?.requestedVersion, version)
    assert.equal(plan.shadersEdition?.resolvedVersion, BUNDLED_LEGACY_1X_RELEASES[version])
    assert.equal(isLegacy1xEdition(plan), true)
    // Registry isolation: compiled step definition comes from the isolated 1.x edition, never 2.x registry
    assert.notEqual(plan.chains[0].steps[0].definition, v2Noise)
  }

  // Syntactically valid but unbundled 1.x patch pins parse cleanly and fail closed at compile time
  assert.deepEqual(parseShadersPragma('1.5.12'), { version: '1.5.12', precision: 'patch', pathSegment: '/1.5.12/' })
  assert.throws(
    () => compileDsl('search synth\nshaders 1.5.12\nnoise().write(o0)\nrender(o0)', registry),
    (err) => err?.code === 'S001' && /No 1\.x shader edition available/.test(err.message),
  )

  // Plain 2.x program has shaders: null
  const plain = compileDsl('search synth\nnoise().write(o0)\nrender(o0)', registry)
  assert.equal(plain.shaders, null)
  assert.equal(isLegacy1xEdition(plain), false)

  // Any ordering with migration, gamut, and seed
  const headers = ['shaders 1.0.353', 'migration 2', 'gamut p3', 'seed 7']
  for (const order of [
    [0, 1, 2, 3],
    [3, 2, 1, 0],
    [1, 0, 3, 2],
    [2, 3, 0, 1],
  ]) {
    const src = `search synth\n${order.map((i) => headers[i]).join('\n')}\nnoise().write(o0)\nrender(o0)`
    const plan = compileDsl(src, registry)
    assert.equal(plan.shaders, '1.0.353')
    assert.equal(plan.migration, 2)
    assert.equal(plan.gamut, 'p3')
  }
})

test('invalid, duplicate, misplaced, split, leading-zero, 4-part, or non-1.x shaders directives fail with P014 and locations', () => {
  const cases = [
    ['search synth\nshaders 1\nshaders 1\nnoise().write(o0)', /Only one shaders directive/, 3, 1],
    ['search synth\nnoise().write(o0)\nshaders 1', /must appear before other statements/, 3, 1],
    ['search synth\nlet a = 1\nshaders 1\nnoise().write(o0)', /must appear before other statements/, 3, 1],
    ['search synth\npart p {\n  .blur()\n}\nshaders 1\nnoise().write(o0)', /must appear before other statements/, 5, 1],
    ['search synth\ncamera(fov: 30)\nshaders 1\nnoise().write(o0)', /must appear before other statements/, 3, 1],
    ['search synth\nrender(o0)\nshaders 1', /must appear before other statements/, 3, 1],
    ['shaders 1\nsearch synth\nnoise().write(o0)', /must follow the search directive/, 1, 1],
    ['search synth\nshaders 1.0 .353\nnoise().write(o0)', /Unexpected token/, 2, 13],
    ['search synth\nshaders 1.0.353.1\nnoise().write(o0)', /must be a 1\.x version/, 2, 9],
    ['search synth\nshaders 1.00\nnoise().write(o0)', /must be a 1\.x version/, 2, 9],
    ['search synth\nshaders 1.0.01\nnoise().write(o0)', /must be a 1\.x version/, 2, 9],
    ['search synth\nshaders 01\nnoise().write(o0)', /must be a 1\.x version/, 2, 9],
    ['search synth\nshaders 2\nnoise().write(o0)', /must be a 1\.x version/, 2, 9],
    ['search synth\nshaders 2.0\nnoise().write(o0)', /must be a 1\.x version/, 2, 9],
    ['search synth\nshaders 0.9\nnoise().write(o0)', /must be a 1\.x version/, 2, 9],
    ['search synth\nshaders 1 foo\nnoise().write(o0)', /Unexpected token/, 2, 11],
    ['search synth\nshaders one\nnoise().write(o0)', /must be a 1\.x version/, 2, 9],
    ['search synth\nshaders\nnoise().write(o0)', /must be a 1\.x version/, 3, 1],
  ]
  for (const [src, pattern, line, column] of cases) {
    assert.throws(
      () => parseDsl(src),
      (err) => err?.code === 'P014' && pattern.test(err.message) && err.line === line && err.column === column,
      `expected P014 at ${line}:${column} for:\n${src}`,
    )
  }

  assert.throws(() => parseShadersPragma('2.0'), /Invalid shaders pragma version/)
  assert.throws(() => parseShadersPragma('1.0.01'), /Invalid shaders pragma version/)
})

test('shaders stays an ordinary identifier or call name, and comments may precede the directive', () => {
  const named = compileDsl('search synth\nlet shaders = 4\nnoise(scaleX: shaders).write(o0)\nrender(o0)', registry)
  assert.equal(named.shaders, null)
  assert.equal(named.chains[0].steps[0].params.scaleX, 4)

  const commented = compileDsl('search synth\n// pinned to 1.x\nshaders 1.0.353\nnoise().write(o0)\nrender(o0)', registry)
  assert.equal(commented.shaders, '1.0.353')
})

test('shaders directive tolerates CRLF, tabs, trailing separators and comments, but rejects trailing junk and split versions', () => {
  for (const src of [
    'search synth\r\nshaders 1.0.353\r\nnoise().write(o0)',
    'search synth\nshaders\t1.0.353\nnoise().write(o0)',
    'search synth\nshaders  1.0.353\nnoise().write(o0)',
    'search synth\nshaders 1.0.353\t\nnoise().write(o0)',
    'search synth\nshaders 1.0.353 // pin\nnoise().write(o0)',
    'search synth\nshaders 1.0.353 ;\nnoise().write(o0)',
  ]) {
    assert.equal(parseDsl(src).shaders?.value, '1.0.353', `expected 1.0.353 for ${JSON.stringify(src)}`)
  }

  // A terminator (or several) is optional and repeated separators still let a
  // later header be read, so `shaders 1;;seed 7` keeps both directives.
  assert.equal(parseDsl('search synth\nshaders 1;\nnoise().write(o0)').shaders?.value, '1')
  assert.equal(parseDsl('search synth\nshaders 1;;\nnoise().write(o0)').shaders?.value, '1')
  const ordered = parseDsl('search synth\nshaders 1;;seed 7\ngamut p3\nnoise().write(o0)')
  assert.equal(ordered.shaders.value, '1')
  assert.equal(ordered.seed.value, 7)
  assert.equal(ordered.gamut.value, 'p3')

  // Trailing junk after a valid version, and a second directive separated by a
  // terminator, still fail with P014 at the offending column.
  for (const [src, column] of [
    ['search synth\nshaders 1.0.353e5\nnoise().write(o0)', 16],
    ['search synth\nshaders 1.0.353.\nnoise().write(o0)', 16],
    ['search synth\nshaders 1;shaders 1\nnoise().write(o0)', 11],
  ]) {
    assert.throws(
      () => parseDsl(src),
      (err) => err?.code === 'P014' && err.column === column,
      `expected P014 at column ${column} for ${JSON.stringify(src)}`,
    )
  }

  // A lone CR is a line ending for the directive, exactly as it is for `seed`,
  // `gamut`, and `migration`: 2.x source may use CR as its only line ending, so
  // the trailing-token check reads the raw gap between tokens instead of
  // comparing LF-driven line numbers. A CR inside a block comment is absorbed
  // whole (it does not end the directive), while a statement after the CR is a
  // following statement, not trailing junk.
  for (const [src, version] of [
    ['search synth\rshaders 1.0.353\rnoise().write(o0)', '1.0.353'],
    ['search synth\rshaders 1\rnoise().write(o0)', '1'],
    ['search synth\rshaders 1.0\rnoise().write(o0)', '1.0'],
    ['search synth\rshaders 1.0.353 // pin\rnoise().write(o0)', '1.0.353'],
    ['search synth\rshaders 1;seed 7\rnoise().write(o0)', '1'],
    ['search synth\rshaders 1 /* a\rb */\rnoise().write(o0)', '1'],
    ['search synth\nshaders 1.0.353\r\nnoise().write(o0)', '1.0.353'],
  ]) {
    assert.equal(parseDsl(src).shaders?.value, version, `expected ${version} for ${JSON.stringify(src)}`)
  }
  // The same directive still rejects trailing junk on the version's own line and
  // a split version, in a CR-only program (line 1 throughout, columns are LF-only
  // counting on that one line).
  for (const [src, column] of [
    ['search synth\rshaders 1 noise().write(o0)', 24],
    ['search synth\rshaders 1.0 .353\rnoise().write(o0)', 26],
    ['search synth\rshaders 2.0\rnoise().write(o0)', 22],
  ]) {
    assert.throws(
      () => parseDsl(src),
      (err) => err?.code === 'P014' && err.line === 1 && err.column === column,
      `expected P014 at 1:${column} for ${JSON.stringify(src)}`,
    )
  }

  // A block comment after the version is not a trailing token; a `//` comment
  // and any number of `;` terminators are consumed too, and the directive may
  // end the program (eof) with no trailing newline.
  assert.equal(parseDsl('search synth\nshaders 1.0.353 /* pin */\nnoise().write(o0)').shaders?.value, '1.0.353')
  assert.equal(parseDsl('search synth\nshaders 1.0.353;;;\nnoise().write(o0)').shaders?.value, '1.0.353')
  assert.equal(parseDsl('search synth\nshaders 1.0.353').shaders?.value, '1.0.353')

  // A version split across lines is not a directive error but a general parse
  // failure on the following line, so it never silently becomes a version.
  assert.throws(
    () => parseDsl('search synth\nshaders 1\n.0\nnoise().write(o0)'),
    (err) => err instanceof SyntaxError && err.line === 3,
  )

  // A version split by a same-line space is rejected at the separator, never
  // concatenated, and a negative or leading-zero part fails the version regex.
  for (const [src, column] of [
    ['search synth\nshaders 1 .0\nnoise().write(o0)', 11],
    ['search synth\nshaders 1.0 .353\nnoise().write(o0)', 13],
  ]) {
    assert.throws(
      () => parseDsl(src),
      (err) => err?.code === 'P014' && /Unexpected token/.test(err.message) && err.column === column,
      `expected space-split rejection at column ${column} for ${JSON.stringify(src)}`,
    )
  }
  assert.throws(
    () => parseDsl('search synth\nshaders -1.0\nnoise().write(o0)'),
    (err) => err?.code === 'P014' && /must be a 1\.x version/.test(err.message) && err.line === 2 && err.column === 9,
  )
})

test('isolated 1.x editions compile, draw, and render without mutating 2.x registries and fail closed when missing', () => {
  const v1Floating = createLegacy1xEdition('1.5.9', [0.25, 0.5, 0.75])
  const v1Pinned = createLegacy1xEdition('1.0.353', [0.75, 0.25, 0.5])
  const provider = {
    '1': v1Floating,
    '1.0.353': v1Pinned,
  }

  // resolveLegacyEdition distinguishes floating major/minor vs exact patch and preserves resolvedVersion
  const resolvedFloating = resolveLegacyEdition('1', provider)
  assert.equal(resolvedFloating.precision, 'major')
  assert.equal(resolvedFloating.requestedVersion, '1')
  assert.equal(resolvedFloating.resolvedVersion, '1.5.9')

  const resolvedPinned = resolveLegacyEdition('1.0.353', provider)
  assert.equal(resolvedPinned.precision, 'patch')
  assert.equal(resolvedPinned.requestedVersion, '1.0.353')
  assert.equal(resolvedPinned.resolvedVersion, '1.0.353')

  // Missing 1.x edition fails closed when provider is absent, empty, or omits the requested version
  assert.throws(
    () => compileDsl('search synth\nshaders 1\nnoise().write(o0)\nrender(o0)', registry, { legacyShadersProvider: null }),
    (err) => err?.code === 'S001' && /shaders 1/.test(err.message),
  )
  assert.throws(
    () => compileDsl('search synth\nshaders 1.0\nnoise().write(o0)\nrender(o0)', registry, { legacyShadersProvider: provider }),
    /1\.0/,
  )
  const rendererWithoutLegacy = new CpuRenderer({ registry, kernelFactories, legacyShadersProvider: null })
  assert.throws(
    () => rendererWithoutLegacy.render('search synth\nshaders 1\nnoise().write(o0)\nrender(o0)', { width: 4, height: 4 }),
    /shaders 1/,
  )
  const defaultRenderer = new CpuRenderer({ registry, kernelFactories })
  assert.throws(
    () => defaultRenderer.render('search synth\nshaders 1\nnoise().write(o0)\nrender(o0)', { width: 4, height: 4, legacyShadersProvider: null }),
    /shaders 1/,
  )
  assert.throws(
    () => defaultRenderer.render('search synth\nshaders 1.99.999\nnoise().write(o0)\nrender(o0)', { width: 4, height: 4 }),
    /shaders 1\.99\.999/,
  )

  // Rendering with isolated custom provider renders 1.x pixels for all three precisions and keeps 2.x untouched
  const v1Minor = createLegacy1xEdition('1.0.353', [0.5, 0.75, 0.25])
  const fullProvider = { ...provider, '1.0': v1Minor }
  const v2NoiseBefore = registry.get('synth', 'noise')
  const renderer = new CpuRenderer({ registry, kernelFactories, legacyShadersProvider: fullProvider })

  const r1 = renderer.render('search synth\nshaders 1\nseed 7\nnoise(legacyScale: 12).write(o0)\nrender(o0)', { width: 2, height: 2 })
  const rgba1 = r1.toRgba8()
  assert.equal(rgba1[0], 64)
  assert.equal(rgba1[1], 128)
  assert.equal(rgba1[2], 191)
  assert.equal(rgba1[3], 255)
  assert.equal(r1.shaders, '1')
  assert.deepEqual(r1.shadersEdition, { requestedVersion: '1', resolvedVersion: '1.5.9', precision: 'major' })

  const rMinor = renderer.render('search synth\nshaders 1.0\nnoise().write(o0)\nrender(o0)', { width: 2, height: 2 })
  const rgbaMinor = rMinor.toRgba8()
  assert.equal(rgbaMinor[0], 128)
  assert.equal(rgbaMinor[1], 191)
  assert.equal(rgbaMinor[2], 64)
  assert.equal(rMinor.shaders, '1.0')
  assert.deepEqual(rMinor.shadersEdition, { requestedVersion: '1.0', resolvedVersion: '1.0.353', precision: 'minor' })

  const rPinned = renderer.render('search synth\nshaders 1.0.353\nnoise().write(o0)\nrender(o0)', { width: 2, height: 2 })
  const rgbaPinned = rPinned.toRgba8()
  assert.equal(rgbaPinned[0], 191)
  assert.equal(rgbaPinned[1], 64)
  assert.equal(rgbaPinned[2], 128)
  assert.equal(rPinned.shaders, '1.0.353')
  assert.deepEqual(rPinned.shadersEdition, { requestedVersion: '1.0.353', resolvedVersion: '1.0.353', precision: 'patch' })

  // 2.x registry still rejects 1.x-only legacyFlag and legacyScale
  assert.equal(registry.get('synth', 'noise'), v2NoiseBefore)
  assert.throws(
    () => compileDsl('search synth\nnoise(legacyFlag: 2).write(o0)\nrender(o0)', registry),
    /Unknown parameter/,
  )
})

test('bundled 1.x shader editions are immutable, independent of rolling generated files, and distinguish 1, 1.0, and 1.0.353', async () => {
  // Immutable source isolation: neither legacy-1x.js nor src/effects/legacy-1x/* may import rolling generated/ files
  for (const relPath of [
    'src/effects/legacy-1x.js',
    'src/effects/legacy-1x/catalog.js',
    'src/effects/legacy-1x/editions.js',
    'src/effects/legacy-1x/kernels.js',
    'src/effects/adapters/palette-core.js',
    'src/effects/adapters/bit-effects-core.js',
  ]) {
    const srcText = readFileSync(resolve(relPath), 'utf8')
    assert.doesNotMatch(srcText, /['"].*generated\//, `${relPath} must not import rolling src/effects/generated/`)
  }

  // Distinct pinned upstream 1.x commits and source-manifest digests for each resolved release
  const expectedEditions = {
    '1': { version: '1.5.48', precision: 'major', revision: '8fe30fe6729f520fbb06951d0df7c2b86c2583c2' },
    '1.0': { version: '1.0.359', precision: 'minor', revision: 'bd38cd7f91caab0914711022da72b24526640a16' },
    '1.0.353': { version: '1.0.353', precision: 'patch', revision: '7c1ec2270057f89981b336aebad505fad351bc63' },
  }
  const edMajor = resolveLegacyEdition('1', defaultLegacyShadersProvider)
  const edMinor = resolveLegacyEdition('1.0', defaultLegacyShadersProvider)
  const edPatch = resolveLegacyEdition('1.0.353', defaultLegacyShadersProvider)
  assert.equal(edMajor.resolvedVersion, '1.5.48')
  assert.equal(edMinor.resolvedVersion, '1.0.359')
  assert.equal(edPatch.resolvedVersion, '1.0.353')
  assert.equal(edMajor.revision, expectedEditions['1'].revision)
  assert.equal(edMinor.revision, expectedEditions['1.0'].revision)
  assert.equal(edPatch.revision, expectedEditions['1.0.353'].revision)
  assert.equal(new Set([edMajor.sourceManifestDigest, edMinor.sourceManifestDigest, edPatch.sourceManifestDigest]).size, 3)

  // Edition-specific definition & kernel identity differences:
  // 1) 1.0.359 vs 1.5.48: render/render3d drops analyticalGeo input in 1.5.48, and renderLandscape3d differs across all three
  const render3dMinor = edMinor.registry.get('render', 'render3d')
  const render3dMajor = edMajor.registry.get('render', 'render3d')
  assert.equal(render3dMinor.passes[0].inputs.analyticalGeo, 'inputGeo')
  assert.equal(render3dMajor.passes[0].inputs.analyticalGeo, undefined)
  assert.equal(
    new Set([
      BUNDLED_LEGACY_1X_EDITIONS['1.5.48'].kernels['render/renderLandscape3d:landscape'],
      BUNDLED_LEGACY_1X_EDITIONS['1.0.359'].kernels['render/renderLandscape3d:landscape'],
      BUNDLED_LEGACY_1X_EDITIONS['1.0.353'].kernels['render/renderLandscape3d:landscape'],
    ]).size,
    3,
    'renderLandscape3d kernel must be distinct across 1.5.48, 1.0.359, and 1.0.353',
  )
  assert.notEqual(
    BUNDLED_LEGACY_1X_EDITIONS['1.0.359'].kernels['synth3d/heightmap3d:precompute'],
    BUNDLED_LEGACY_1X_EDITIONS['1.0.353'].kernels['synth3d/heightmap3d:precompute'],
    'heightmap3d precompute kernel must differ between 1.0.359 and 1.0.353',
  )

  const renderer = new CpuRenderer({ registry, kernelFactories })
  const v2Noise = registry.get('synth', 'noise')

  // 2) Behavioral render differentiation between shaders 1.0 (1.0.359 aspect-preserving terrainSpan)
  //    and shaders 1.0.353 (square footprint stretch) on a non-square 16x8 frame
  const terrainBody = [
    'search synth, synth3d, render',
    '__PRAGMA__',
    'gradient(type: linear).write(o1)',
    'heightmap3d(heightTex: read(o1), tex: read(o1), volumeSize: 16).renderLandscape3d().write(o0)',
    'render(o0)',
  ].join('\n')
  const terrainMinor = renderer.render(terrainBody.replace('__PRAGMA__', 'shaders 1.0'), { width: 16, height: 8 }).toRgba8()
  const terrainPatch = renderer.render(terrainBody.replace('__PRAGMA__', 'shaders 1.0.353'), { width: 16, height: 8 }).toRgba8()
  assert.notDeepEqual(terrainMinor, terrainPatch, 'shaders 1.0 (1.0.359) and shaders 1.0.353 must render distinct heightmap3d pixels on a non-square frame')

  // 3) Real bundled rendering fixtures for all three precisions (1, 1.0, 1.0.353) via CpuRenderer (sync/async) and CLI
  const tempDir = mkdtempSync(join(tmpdir(), 'nm-cpu-shaders-pragma-'))
  try {
    for (const [version, expected] of Object.entries(expectedEditions)) {
      const edition = resolveLegacyEdition(version, defaultLegacyShadersProvider)
      assert.ok(edition, `bundled edition must exist for ${version}`)
      assert.notEqual(edition.registry.get('synth', 'noise'), v2Noise)

      const dsl = `search synth\nshaders ${version}\nseed 7\nnoise(scaleX: 50, scaleY: 50).write(o0)\nrender(o0)\n`
      const syncResult = renderer.render(dsl, { width: 8, height: 8 })
      assert.equal(syncResult.shaders, version)
      assert.deepEqual(syncResult.shadersEdition, {
        requestedVersion: version,
        resolvedVersion: expected.version,
        precision: expected.precision,
      })
      const syncBytes = syncResult.toRgba8()
      assert.equal(syncBytes.length, 8 * 8 * 4)
      assert.ok(new Set(syncBytes).size > 4, `expected non-trivial noise render for shaders ${version}`)

      const asyncResult = await renderer.renderAsync(dsl, { width: 8, height: 8, scheduler: async () => {} })
      assert.deepEqual(asyncResult.toRgba8(), syncBytes)
      assert.deepEqual(asyncResult.shadersEdition, syncResult.shadersEdition)

      const dslPath = join(tempDir, `fixture-${version}.dsl`)
      const outPath = join(tempDir, `fixture-${version}.png`)
      writeFileSync(dslPath, dsl, 'utf8')
      execFileSync(process.execPath, [CLI_PATH, 'render', dslPath, '--width', '8', '--height', '8', '--output', outPath], {
        stdio: 'pipe',
      })
      const png = readFileSync(outPath)
      assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})
