import assert from 'node:assert/strict'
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
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = createDefaultRegistry()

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

  for (const [version, precision] of [['1', 'major'], ['1.0', 'minor'], ['1.0.353', 'patch'], ['1.5', 'minor'], ['1.5.12', 'patch']]) {
    const parsed = parseShadersPragma(version)
    assert.deepEqual(parsed, { version, precision, pathSegment: `/${version}/` })
    const src = `search synth\nshaders ${version}\nnoise().write(o0)\nrender(o0)`
    const ast = parseDsl(src)
    assert.equal(ast.shaders?.value, version)
    assert.equal(extractShadersPragma(src), version)
    const plan = compileDsl(src, registry)
    assert.equal(plan.shaders, version)
    assert.equal(isLegacy1xEdition(plan), true)
  }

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

  // Missing 1.x edition fails closed when provider is given or when rendering
  assert.throws(
    () => compileDsl('search synth\nshaders 1.0\nnoise().write(o0)\nrender(o0)', registry, { legacyShadersProvider: provider }),
    /1\.0/,
  )
  const rendererWithoutLegacy = new CpuRenderer({ registry, kernelFactories })
  assert.throws(
    () => rendererWithoutLegacy.render('search synth\nshaders 1\nnoise().write(o0)\nrender(o0)', { width: 4, height: 4 }),
    /shaders 1/,
  )

  // Rendering with isolated provider renders 1.x pixels and keeps 2.x registry completely untouched
  const v2NoiseBefore = registry.get('synth', 'noise')
  const renderer = new CpuRenderer({ registry, kernelFactories, legacyShadersProvider: provider })

  const r1 = renderer.render('search synth\nshaders 1\nseed 7\nnoise(legacyScale: 12).write(o0)\nrender(o0)', { width: 2, height: 2 })
  const rgba1 = r1.toRgba8()
  assert.equal(rgba1[0], 64)
  assert.equal(rgba1[1], 128)
  assert.equal(rgba1[2], 191)
  assert.equal(rgba1[3], 255)
  assert.equal(r1.shaders, '1')
  assert.deepEqual(r1.shadersEdition, { requestedVersion: '1', resolvedVersion: '1.5.9', precision: 'major' })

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
