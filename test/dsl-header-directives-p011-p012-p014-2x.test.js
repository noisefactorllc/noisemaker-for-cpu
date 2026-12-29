// Header directives of the 2.x DSL: `seed` (P011), `gamut` (P012), and
// `shaders` (P014), checked against the canonical noisemaker 2.x parser
// (shaders/src/lang/parser.js at 569f3f93dc): accepted values, the exact
// diagnostic message, and where a duplicate or a late directive is reported.
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function parseError(source) {
  try {
    parseDsl(source)
  } catch (error) {
    return error
  }
  throw new Error(`expected a DslError for: ${JSON.stringify(source)}`)
}

// Each case is [source, code, exact message, line, column]; column is the
// diagnostic target, so a bad value reports the value token, not the keyword.
function assertDiagnostics(cases) {
  for (const [source, code, message, line, column] of cases) {
    const error = parseError(source)
    assert.equal(error.name, 'DslError', source)
    assert.equal(error.code, code, source)
    // The message is exact: prefix the located header the error adds.
    assert.equal(error.message, `<dsl>:${line}:${column}: ${message}`, source)
    assert.equal(error.line, line, source)
    assert.equal(error.column, column, source)
  }
}

test('seed accepts 0, 42, and 4294967295 as whole-number u32 values', () => {
  for (const [source, expected] of [
    ['search synth\nseed 0\nnoise().write(o0)', 0],
    ['search synth\nseed 42\nnoise().write(o0)', 42],
    ['search synth\nseed 4294967295\nnoise().write(o0)', 4294967295],
  ]) {
    const ast = parseDsl(source)
    assert.deepEqual({ value: ast.seed.value }, { value: expected }, source)
    assert.equal(ast.seed.loc.line, 2, source)
    assert.equal(ast.seed.loc.column, 1, source)
  }
})

test('seed rejects negative, out-of-range, and fractional values with P011 at the value', () => {
  assertDiagnostics([
    ['search synth\nseed -1\nnoise().write(o0)', 'P011', 'The seed must be a whole number from 0 to 4294967295', 2, 6],
    ['search synth\nseed 4294967296\nnoise().write(o0)', 'P011', 'The seed must be a whole number from 0 to 4294967295', 2, 6],
    ['search synth\nseed 1.5\nnoise().write(o0)', 'P011', 'The seed must be a whole number from 0 to 4294967295', 2, 6],
  ])
})

test('a second seed directive and a seed after a chain statement both fail with P011', () => {
  assertDiagnostics([
    ['search synth\nseed 1\nseed 2\nnoise().write(o0)', 'P011', 'Only one seed directive is allowed per program', 3, 1],
    ['search synth\nnoise().write(o0)\nseed 1', 'P011', "'seed' directive must appear before other statements", 3, 1],
  ])
})

test('gamut accepts p3 only and reports P012 at the value otherwise', () => {
  const ast = parseDsl('search synth\ngamut p3\nnoise().write(o0)')
  assert.equal(ast.gamut.value, 'p3')
  assert.equal(ast.gamut.loc.line, 2)
  assert.equal(ast.gamut.loc.column, 1)

  assertDiagnostics([
    ['search synth\ngamut srgb\nnoise().write(o0)', 'P012', 'The gamut must be p3', 2, 7],
    ['search synth\ngamut bad\nnoise().write(o0)', 'P012', 'The gamut must be p3', 2, 7],
    ['search synth\ngamut p3\ngamut p3\nnoise().write(o0)', 'P012', 'Only one gamut directive is allowed per program', 3, 1],
  ])
})

test('shaders accepts 1, 1.0, and 1.0.353 with exact version text', () => {
  for (const version of ['1', '1.0', '1.0.353']) {
    const ast = parseDsl(`search synth\nshaders ${version}\nnoise().write(o0)`)
    assert.equal(ast.shaders.value, version)
    assert.equal(ast.shaders.loc.line, 2)
    assert.equal(ast.shaders.loc.column, 1)
  }
})

test('a non-1.x shaders version and a duplicate shaders directive fail with P014', () => {
  assertDiagnostics([
    ['search synth\nshaders 2\nnoise().write(o0)', 'P014', "The shaders version '2' must be a 1.x version", 2, 9],
    ['search synth\nshaders 1\nshaders 1.0\nnoise().write(o0)', 'P014', 'Only one shaders directive is allowed per program', 3, 1],
  ])
})

// A bare directive has no value token to point at, so the canonical text is
// kept but the position is not pinned to one token here.
test('a directive with no value reports the same diagnostic text', () => {
  for (const [source, code, message] of [
    ['search synth\nseed\nnoise().write(o0)', 'P011', 'The seed must be a whole number from 0 to 4294967295'],
    ['search synth\ngamut\nnoise().write(o0)', 'P012', 'The gamut must be p3'],
    ['search synth\nshaders\nnoise().write(o0)', 'P014', 'The shaders version must be a 1.x version'],
  ]) {
    const error = parseError(source)
    assert.equal(error.code, code, source)
    assert.equal(error.message, `<dsl>:${error.line}:${error.column}: ${message}`, source)
  }
})

test('all three header directives compile together in any order after search', () => {
  for (const source of [
    'search synth\nshaders 1.0.353\ngamut p3\nseed 7\nnoise().write(o0)\nrender(o0)',
    'search synth\nseed 7\ngamut p3\nshaders 1.0.353\nnoise().write(o0)\nrender(o0)',
  ]) {
    const plan = compileDsl(source, registry)
    assert.equal(plan.shaders, '1.0.353', source)
    assert.equal(plan.gamut, 'p3', source)
    assert.equal(plan.ast.seed.value, 7, source)
  }
})
