import assert from 'node:assert/strict'
import test from 'node:test'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const failure = (run, source) => {
  try {
    run(source)
  } catch (error) {
    assert.equal(error.name, 'DslError', source)
    return error
  }
  throw new Error(`expected a DslError for: ${JSON.stringify(source)}`)
}
const parseFailure = (source) => failure(parseDsl, source)
const compileFailure = (source) => failure((code) => compileDsl(code, registry), source)

test('duplicate search directive rejects with P004', () => {
  for (const source of [
    'search synth\nsearch synth\nnoise().write(o0)',
    'search synth\nsearch noise\nnoise().write(o0)',
    'search synth;\nsearch noise;\nnoise().write(o0)',
  ]) {
    const error = parseFailure(source)
    assert.equal(error.code, 'P004', source)
    assert.equal(error.line, 2, source)
    assert.equal(error.column, 1, source)
  }
})

test('search after body statements or missing search rejects with P004', () => {
  for (const source of [
    'noise().write(o0)\nsearch synth',
    'search synth\nnoise().write(o0)\nsearch synth',
    'search synth\nlet a = 1\nsearch noise\nnoise(a).write(o0)',
    'search synth\nseed 1\nsearch noise',
    'render(o0)\nsearch synth\nnoise().write(o0)',
  ]) {
    assert.equal(parseFailure(source).code, 'P004', source)
  }

  // The parser accepts a statement-only program; the compiler owns the
  // missing-directive rejection and must report the same code.
  const missing = compileFailure('noise().write(o0)')
  assert.equal(missing.code, 'P004')
  assert.match(missing.message, /Missing required search directive/)
})

test('duplicate seed, seed before search, and seed after body all reject with P011', () => {
  for (const [source, message, line] of [
    ['search synth\nseed 1\nseed 2\nnoise().write(o0)', /Only one seed directive/, 3],
    ['search synth\nseed 7;\nseed 7;\nnoise().write(o0)', /Only one seed directive/, 3],
    ['seed 1\nnoise().write(o0)', /must follow the search directive/, 1],
    ['search synth\nnoise().write(o0)\nseed 2', /must appear before other statements/, 3],
    ['search synth\nseed 1\nlet a = 1\nseed 1', /Only one seed directive/, 4],
    ['search synth\nlet a = 1\nseed 1', /must appear before other statements/, 3],
  ]) {
    const error = parseFailure(source)
    assert.equal(error.code, 'P011', source)
    assert.match(error.message, message, source)
    assert.equal(error.line, line, source)
    assert.equal(error.column, 1, source)
  }
})

test('duplicate render() directive rejects with P005', () => {
  for (const source of [
    'search synth\nrender(o0)\nrender(o1)',
    'search synth\nrender(o0); render(o0)',
    'search synth\nnoise().write(o0)\nrender(o0)\nrender(o1)',
  ]) {
    const error = parseFailure(source)
    assert.equal(error.code, 'P005', source)
    assert.match(error.message, /Program may only declare one render surface/, source)
  }
  const located = parseFailure('search synth\nnoise().write(o0)\nrender(o0)\nrender(o1)')
  assert.equal(located.line, 4)
  assert.equal(located.column, 1)
  assert.throws(
    () => compileDsl('search synth\nrender(o0)\nrender(o1)', registry),
    (error) => error.code === 'P005',
  )
})

test('a valid single-leading search, seed, and render(o0) program compiles cleanly', () => {
  for (const [source, seed] of [
    ['search synth\nseed 1\nnoise().write(o0)\nrender(o0)', 1],
    ['search synth\nseed 0\nrender(o0)\nnoise().write(o0)', 0],
  ]) {
    const plan = compileDsl(source, registry)
    assert.equal(plan.renderSurface, 'o0', source)
    assert.deepEqual(plan.search, ['synth'], source)
    assert.equal(plan.ast.seed.value, seed, source)
    assert.deepEqual(plan.diagnostics, [], source)
  }
})
