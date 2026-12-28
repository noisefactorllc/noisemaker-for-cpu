import assert from 'node:assert/strict'
import test from 'node:test'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()
const parseError = (source) => {
  try {
    parseDsl(source)
  } catch (error) {
    return error
  }
  throw new Error(`expected a DslError for: ${JSON.stringify(source)}`)
}
const compileError = (source) => {
  try {
    compileDsl(source, registry)
  } catch (error) {
    return error
  }
  throw new Error(`expected a DslError for: ${JSON.stringify(source)}`)
}

test('a second search directive is a located parse error, not a silent merge', () => {
  for (const source of [
    'search synth\nsearch synth\nnoise().write(o0)',
    'search synth\nsearch noise\nnoise().write(o0)',
    'search synth;\nsearch noise;\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.name, 'DslError', source)
    assert.match(error.message, /Only one search directive is allowed per program|'search' directive must appear before other statements/, source)
  }

  const error = parseError('search synth\nsearch noise\nnoise().write(o0)')
  assert.deepEqual({ line: error.line, column: error.column }, { line: 2, column: 1 })
  // Deterministic: the same program reports the same diagnostic twice.
  const again = parseError('search synth\nsearch noise\nnoise().write(o0)')
  assert.equal(again.message, error.message)
  assert.deepEqual({ line: again.line, column: again.column }, { line: 2, column: 1 })
})

test('search must precede every other statement, so a late search is a parse error', () => {
  for (const source of [
    'noise().write(o0)\nsearch synth',
    'search synth\nnoise().write(o0)\nsearch synth',
    'search synth\nlet a = 1\nsearch noise\nnoise(a).write(o0)',
    'search synth\nseed 1\nsearch noise',
    'search synth\nrender(o0)\nsearch synth',
    'render(o0)\nsearch synth\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.name, 'DslError', source)
    assert.match(error.message, /Only one search directive is allowed per program|'search' directive must appear before other statements/, source)
  }

  const late = parseError('search synth\nnoise().write(o0)\nsearch synth')
  assert.deepEqual({ line: late.line, column: late.column }, { line: 3, column: 1 })
})

test('a repeated namespace inside one search list is kept in order and changes no resolution', () => {
  const duplicated = compileDsl('search synth, synth\nnoise().write(o0)\nrender(o0)', registry)
  const single = compileDsl('search synth\nnoise().write(o0)\nrender(o0)', registry)

  assert.deepEqual(duplicated.search, ['synth', 'synth'])
  assert.deepEqual(single.search, ['synth'])
  assert.equal(duplicated.renderSurface, 'o0')
  assert.equal(duplicated.renderSurface, single.renderSurface)
  assert.equal(duplicated.chains.length, single.chains.length)
  assert.deepEqual(
    duplicated.chains[0].steps.map((step) => step.kind === 'effect' ? step.definition.id : step.kind),
    single.chains[0].steps.map((step) => step.kind === 'effect' ? step.definition.id : step.kind),
  )
  assert.deepEqual(duplicated.chains[0].steps[0].params, single.chains[0].steps[0].params)

  // A duplicate of the keyword that also owns a namespace is still a directive error.
  const error = parseError('search synth, render\nsearch render\nperlin().pointsEmit().write(o0)')
  assert.match(error.message, /Only one search directive is allowed per program|'search' directive must appear before other statements/)
})

test('a second seed directive is a P011 error and the first seed stays in force', () => {
  for (const source of [
    'search synth\nseed 1\nseed 2\nnoise().write(o0)',
    'search synth\nseed 1;\nseed 1;\nnoise().write(o0)',
    'search synth\nseed 0\nseed 0\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P011', source)
    assert.match(error.message, /Only one seed directive is allowed per program/, source)
  }

  // The first seed is what a program without the duplicate compiles with.
  const kept = parseDsl('search synth\nseed 7\nnoise().write(o0)')
  assert.equal(kept.seed.value, 7)
  const duplicate = parseError('search synth\nseed 7\nseed 3\nnoise().write(o0)')
  assert.deepEqual({ line: duplicate.line, column: duplicate.column }, { line: 3, column: 1 })
})

test('a seed directive after any statement is a P011 error rather than a re-scope', () => {
  for (const source of [
    'search synth\nnoise().write(o0)\nseed 2',
    'search synth\nrender(o0)\nseed 1',
    'search synth\nlet a = 1\nseed 2\nnoise().write(o0)',
    'search synth\ngamut p3\nseed 1\nseed 2\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P011', source)
    assert.match(error.message, /(must appear before other statements|Only one seed directive)/, source)
  }
})

test('directives other than search and seed are rejected after a chain with their own codes', () => {
  for (const [source, code, message] of [
    ['search synth\nnoise().write(o0)\nshaders 1', 'P014', /must appear before other statements/],
    ['search synth\nnoise().write(o0)\ngamut p3', 'P012', /must appear before other statements/],
    ['search synth\nnoise().write(o0)\nmigration 2', 'P013', /must appear before other statements/],
    ['search synth\nnoise().write(o0)\nseed 2', 'P011', /must appear before other statements/],
  ]) {
    const error = parseError(source)
    assert.equal(error.code, code, source)
    assert.match(error.message, message, source)
  }
})

test('directives before the search directive are rejected, not hoisted', () => {
  for (const [source, code] of [
    ['seed 3\nnoise().write(o0)', 'P011'],
    ['shaders 1\nsearch synth\nnoise().write(o0)', 'P014'],
    ['gamut p3\nsearch synth\nnoise().write(o0)', 'P012'],
    ['migration 2\nsearch synth\nnoise().write(o0)', 'P013'],
  ]) {
    const error = parseError(source)
    assert.equal(error.code, code, source)
    assert.match(error.message, /must follow the search directive/, source)
  }
})

test('a second render call is one located error and never switches the target', () => {
  for (const source of [
    'search synth\nrender(o0)\nrender(o1)',
    'search synth\nrender(o0); render(o1)',
    'search synth\nnoise().write(o0)\nrender(o0)\nrender(o1)',
    'search synth\npart p {\n  .blur()\n}\nrender(o0)\nrender(o1)',
  ]) {
    const error = parseError(source)
    assert.equal(error.name, 'DslError', source)
    assert.match(error.message, /Program may only declare one render surface/, source)
  }

  const late = parseError('search synth\nnoise().write(o0)\nrender(o0)\nrender(o1)')
  assert.deepEqual({ line: late.line, column: late.column }, { line: 4, column: 1 })
  assert.throws(() => compileDsl('search synth\nnoise().write(o0)\nrender(o0)\nrender(o1)', registry),
    /Program may only declare one render surface/)

  // A single render still compiles, before or after the chain it targets.
  for (const source of [
    'search synth\nrender(o0)\nnoise().write(o0)',
    'search synth\nnoise().write(o0)\nrender(o0)',
  ]) {
    const plan = compileDsl(source, registry)
    assert.equal(plan.renderSurface, 'o0', source)
    assert.equal(plan.ast.render.name, 'o0', source)
  }
})

test('a seed directive after a part block or a camera statement is P011, not a re-scope', () => {
  for (const source of [
    'search synth\npart p {\n  .blur()\n}\nseed 1\nnoise().write(o0)',
    'search synth\ncamera(fov: 30)\nseed 1\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P011', source)
    assert.match(error.message, /'seed' directive must appear before other statements/, source)
    assert.deepEqual({ line: error.line, column: error.column }, { line: source.split('\n').indexOf('seed 1') + 1, column: 1 }, source)
  }
})

test('every duplicate-directive program fails identically through parse and compile', () => {
  const programs = [
    'search synth\nsearch noise\nnoise().write(o0)',
    'search synth\nseed 1\nseed 2\nnoise().write(o0)',
    'search synth\nrender(o0)\nrender(o1)\nnoise().write(o0)',
    'search synth\nnoise().write(o0)\nsearch synth',
  ]
  for (const source of programs) {
    const parsed = parseError(source)
    const compiled = compileError(source)
    assert.equal(compiled.name, 'DslError', source)
    assert.equal(compiled.message, parsed.message, source)
    assert.deepEqual({ line: compiled.line, column: compiled.column }, { line: parsed.line, column: parsed.column }, source)
    // Nothing half-built escapes: no plan is returned for any of these programs.
    assert.equal(compiled.code, parsed.code, source)
  }
})

test('duplicate directives never crash and their diagnostics are stable across repeats', () => {
  const programs = [
    'search synth\nsearch synth\nnoise().write(o0)',
    'search synth\nseed 1\nseed 1\nnoise().write(o0)',
    'search synth\nrender(o0)\nrender(o0)',
    'search synth\nnoise().write(o0)\nseed 1',
    'search synth\nnoise().write(o0)\ngamut p3',
  ]
  for (const source of programs) {
    const first = parseError(source)
    const second = parseError(source)
    assert.equal(first.name, 'DslError', source)
    assert.equal(second.message, first.message, source)
    assert.deepEqual({ line: second.line, column: second.column }, { line: first.line, column: first.column })
    assert.ok(first.line >= 1 && first.column >= 1, source)
  }

  // Rendering a compiled program twice is unaffected by directive handling.
  const plan = compileDsl('search synth, synth\nseed 5\nnoise().write(o0)\nrender(o0)', registry)
  assert.deepEqual(plan.search, ['synth', 'synth'])
  assert.equal(plan.ast.seed.value, 5)
  assert.equal(plan.renderSurface, 'o0')
})
