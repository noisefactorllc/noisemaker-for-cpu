import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// CPU 2.x DSL has no dict/object literal. `{` only opens a block (a part body,
// a maybe body, an if/elif/else body), so `{}` and any `key: value` braces in
// value position are located parse errors rather than a silently empty
// container. Keyed argument lists are the one keyed form, and their duplicate
// keys are settled by the parser and compiler: subchain meta keys warn (P009,
// last value wins), unknown subchain keys warn per occurrence (P008), ordinary
// call arguments keep the last value without a diagnostic.

const registry = createDefaultRegistry()

function rejection(source) {
  const started = Date.now()
  try {
    parseDsl(source)
  } catch (error) {
    assert.ok(Date.now() - started < 2000, `${source} took too long`)
    assert.ok(error instanceof DslError, `${source}: ${error?.name}: ${error?.message}`)
    assert.equal(error.sourceName, '<dsl>', source)
    assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, source)
    return error
  }
  assert.fail(`expected a parse error for ${JSON.stringify(source)}`)
}

const DICT_LITERALS = [
  '{}',
  '{ }',
  '{\n}',
  '{seed: 1}',
  '{seed: 1,}',
  '{a: {b: 1}}',
  '{a: {b: {c: 1}}}',
  '{a: 1, b: 2,}',
  '{"a": 1}',
  '{,}',
  '{a}',
  '{a: []}',
  '{{{}}}',
  '{a: 1} {b: 2}',
]

test('an empty dict literal in a let is a located parse error', () => {
  for (const literal of ['{}', '{ }', '{\n}', '{ /* none */ }']) {
    const error = rejection(`let a = ${literal}\n`)
    assert.equal(error.message, '<dsl>:1:9: Expected DSL value', literal)
    assert.equal(error.line, 1)
    assert.equal(error.column, 9, 'the error points at the opening brace')
  }
})

test('nested and keyed object literals are rejected everywhere a value may go', () => {
  for (const literal of DICT_LITERALS) {
    assert.equal(rejection(`let a = ${literal}\n`).message, '<dsl>:1:9: Expected DSL value', literal)
  }
  // The same literal is rejected at each value position, at that position's
  // column: an effect argument, an argument list, an if condition.
  assert.equal(
    rejection('search synth\nnoise(scaleX: {a: 1}).write(o0)\nrender(o0)\n').message,
    '<dsl>:2:15: Expected DSL value',
  )
  assert.equal(
    rejection('search synth\nnoise(seed: 1, {})\nrender(o0)\n').message,
    '<dsl>:2:16: Expected DSL value',
  )
  assert.equal(
    rejection('search synth\nnoise({}).write(o0)\nrender(o0)\n').message,
    '<dsl>:2:7: Expected DSL value',
  )
  assert.equal(
    rejection('search synth\nnoise().write({})\nrender(o0)\n').message,
    '<dsl>:2:15: Expected DSL value',
  )
  assert.equal(
    rejection('search synth\nif ({a: {b: 1}}) { }\nnoise().write(o0)\nrender(o0)\n').message,
    '<dsl>:2:5: Expected DSL value',
  )
  assert.equal(
    rejection('search synth\npart p { let a = {} }\nnoise().write(o0)\nrender(o0)\n').message,
    '<dsl>:2:18: Expected DSL value',
  )
  // Inside an array literal too, the nested braces are not a value.
  assert.equal(rejection('let a = [1, {a: 1}]').message, '<dsl>:1:13: Expected DSL value')
  assert.equal(rejection('let a = [{}, 2]').message, '<dsl>:1:10: Expected DSL value')
  assert.equal(rejection('let a = [[{a: {b: 1}}]]').message, '<dsl>:1:11: Expected DSL value')
  assert.equal(rejection('let a = [1, {},]').message, '<dsl>:1:13: Expected DSL value')
})

test('the rejection is located on the brace line, and the compiler reports it too', () => {
  const late = rejection('let b = 1\nlet c = 2\nlet a = {}\n')
  assert.equal(late.message, '<dsl>:3:9: Expected DSL value')

  assert.throws(
    () => compileDsl('let a = {}\nsearch synth\nnoise().write(o0)\nrender(o0)\n', registry),
    (error) => error instanceof DslError && error.message === '<dsl>:1:9: Expected DSL value',
  )
  assert.throws(
    () => compileDsl('search synth\nnoise(scaleX: {}).write(o0)\nrender(o0)\n', registry),
    (error) => error instanceof DslError && error.message === '<dsl>:2:15: Expected DSL value',
  )
})

test('a trailing comma is never accepted inside braces; arrays still allow one', () => {
  for (const literal of ['{a: 1,}', '{a: 1, b: 2,}', '{\n  a: 1,\n}']) {
    assert.equal(rejection(`let a = ${literal}\n`).message, '<dsl>:1:9: Expected DSL value', literal)
  }
  assert.deepEqual(parseDsl('let a = [1, 2,]').bindings[0].value, [1, 2])
  assert.deepEqual(parseDsl('let a = [1, 2, ]').bindings[0].value, [1, 2])
})

test('braces still open blocks, so an empty block is not a dict literal', () => {
  const part = parseDsl('search synth\npart p { }\nnoise().write(o0)\nrender(o0)\n')
  assert.equal(part.parts.length, 1)
  assert.deepEqual(part.parts[0].body, [])

  const maybe = parseDsl('search synth\nnoise().maybe(0.5) { }\nrender(o0)\n')
  assert.deepEqual(maybe.chains[0].calls[1].body, [])

  assert.doesNotThrow(() => parseDsl('search synth\nif (1) { ; }\nnoise().write(o0)\nrender(o0)\n'))
})

test('an unclosed brace is reported where the block ends, not swallowed', () => {
  const part = rejection('search synth\npart p {')
  assert.equal(part.message, "<dsl>:2:9: Expect '}'")
  const maybe = rejection('search synth\nnoise().maybe(0.5) {')
  assert.equal(maybe.message, '<dsl>:2:21: Expected "}"')
  assert.equal(rejection('let a = {a: 1\n').message, '<dsl>:1:9: Expected DSL value')
})

test('duplicate subchain meta keys warn P009 and keep the last value', () => {
  const source = 'search synth, filter\nnoise().subchain(name: "a", name: "b") { .invert() }.write(o0)\nrender(o0)'
  const subchain = parseDsl(source).chains[0].calls[1]
  assert.equal(subchain.name, 'b')
  assert.ok(Object.isFrozen(subchain.diagnostics))
  assert.deepEqual(subchain.diagnostics.map((entry) => entry.code), ['P009'])

  const compiled = compileDsl(source, registry)
  assert.deepEqual(
    compiled.diagnostics.map((entry) => `${entry.code}:${entry.severity}:${entry.message}`),
    ["P009:warning:Duplicate subchain argument 'name' at line 2 col 29. The last value wins."],
  )

  const triple = compileDsl(
    'search synth, filter\nnoise().subchain(name: "a", name: "b", name: "c") { .invert() }.write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(triple.diagnostics.map((entry) => entry.code), ['P009', 'P009'])
  assert.equal(parseDsl(
    'search synth, filter\nnoise().subchain(name: "a", name: "b", name: "c") { .invert() }.write(o0)\nrender(o0)',
  ).chains[0].calls[1].name, 'c')

  const both = parseDsl('search synth, filter\nnoise().subchain(id: "a", name: "n", id: "b") { .invert() }.write(o0)\nrender(o0)')
    .chains[0].calls[1]
  assert.deepEqual({ name: both.name, id: both.id }, { name: 'n', id: 'b' })
  assert.deepEqual(both.diagnostics.map((entry) => entry.code), ['P009'])
})

test('one P009 per repeated occurrence, in source order, each at its own column', () => {
  const interleaved = parseDsl(
    'search synth, filter\nnoise().subchain(name: "a", id: "i", id: "j", name: "b") { .invert() }.write(o0)\nrender(o0)',
  ).chains[0].calls[1]
  assert.deepEqual({ name: interleaved.name, id: interleaved.id }, { name: 'b', id: 'j' })
  assert.deepEqual(interleaved.diagnostics.map((entry) => entry.message), [
    "Duplicate subchain argument 'id' at line 2 col 38. The last value wins.",
    "Duplicate subchain argument 'name' at line 2 col 47. The last value wins.",
  ])

  // A key seen four times warns three times: the first occurrence is silent.
  const quadruple = compileDsl(
    'search synth, filter\nnoise().subchain(name: "a", name: "b", name: "c", name: "d") { .invert() }.write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(quadruple.diagnostics.map((entry) => entry.code), ['P009', 'P009', 'P009'])
  assert.equal(parseDsl(
    'search synth, filter\nnoise().subchain(name: "a", name: "b", name: "c", name: "d") { .invert() }.write(o0)\nrender(o0)',
  ).chains[0].calls[1].name, 'd')

  // Warnings are located on the repeated key even when the list wraps.
  const wrapped = parseDsl(
    'search synth, filter\nnoise()\n  .subchain(\n    name: "a",\n    name: "b",\n  ) { .invert() }\n  .write(o0)\nrender(o0)',
  ).chains[0].calls[1]
  assert.deepEqual(wrapped.diagnostics.map((entry) => entry.message), [
    "Duplicate subchain argument 'name' at line 5 col 5. The last value wins.",
  ])
  assert.equal(wrapped.name, 'b')
})

test('a trailing comma in a subchain key list is allowed and does not affect duplicates', () => {
  const compiled = compileDsl(
    'search synth, filter\nnoise().subchain(name: "a", name: "b",) { .invert() }.write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(compiled.diagnostics.map((entry) => entry.code), ['P009'])
  const clean = compileDsl(
    'search synth, filter\nnoise().subchain(name: "a",) { .invert() }.write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(clean.diagnostics, [])
})

test('a repeated unknown subchain key warns P008 per occurrence, never P009', () => {
  const subchain = parseDsl('search synth, filter\nnoise().subchain(x: "1", x: "2",) { .invert() }.write(o0)\nrender(o0)')
    .chains[0].calls[1]
  assert.equal(subchain.name, null)
  assert.deepEqual(subchain.diagnostics.map((entry) => entry.message), [
    "Unknown subchain argument 'x' at line 2 col 18. Valid keys: name, id. The value is discarded.",
    "Unknown subchain argument 'x' at line 2 col 26. Valid keys: name, id. The value is discarded.",
  ])
})

test('duplicate call argument keys keep the last value with no diagnostic', () => {
  const parsed = parseDsl('search synth\nnoise(seed: 1, seed: 2, seed: 3)\nrender(o0)\n')
  const args = parsed.chains[0].calls[0].args
  assert.deepEqual(args.map((arg) => arg.name), ['seed', 'seed', 'seed'], 'the AST keeps each occurrence')
  assert.deepEqual(args.map((arg) => arg.value), [1, 2, 3])
  assert.deepEqual(args.map((arg) => arg.nameLoc.column), [7, 16, 25])

  const once = compileDsl('search synth\nnoise(seed: 3).write(o0)\nrender(o0)\n', registry)
  const duplicated = compileDsl('search synth\nnoise(seed: 1, seed: 2, seed: 3).write(o0)\nrender(o0)\n', registry)
  assert.equal(duplicated.chains[0].steps[0].params.seed, 3, 'the last value wins')
  assert.deepEqual(duplicated.chains[0].steps[0].params, once.chains[0].steps[0].params)
  assert.deepEqual(duplicated.diagnostics, [], 'a repeated keyword is not reported')

  const step = compileDsl(
    'search synth, filter\nnoise(seed: 1)\n  .posterize(levels: 2, levels: 5,).write(o0)\nrender(o0)',
    registry,
  )
  assert.equal(step.chains[0].steps[1].params.levels, 5)
  assert.deepEqual(step.diagnostics, [])

  // A repeated literal wins over the earlier one rather than merging.
  const color = compileDsl('search synth, filter\nsolid(color: #f00, color: #0f0).write(o0)\nrender(o0)\n', registry)
  assert.deepEqual(color.chains[0].steps[0].params.color, [0, 1, 0])
  assert.deepEqual(color.diagnostics, [])
})

test('a repeated _id in an IO call is a located parse error, not a duplicate key', () => {
  assert.equal(
    rejection('search synth\nnoise().write(o0, _id: "a", _id: "b")\nrender(o0)\n').message,
    '<dsl>:2:27: Expected ")"',
  )
  assert.equal(
    rejection('search synth\nread(o0, _id: "a", _id: "b").write(o1)\nrender(o1)\n').message,
    '<dsl>:2:20: Expected ")"',
  )
  // One _id is the accepted form, and it is named in the AST exactly once.
  assert.deepEqual(
    parseDsl('search synth\nnoise().write(o0, _id: "a")\nrender(o0)\n').chains[0].calls[1].args.map((arg) => arg.name),
    [null, '_id'],
  )
  // A comma after the surface or after _id is not taken as a trailing comma.
  assert.equal(
    rejection('search synth\nnoise().write(o0,)\nrender(o0)\n').message,
    '<dsl>:2:17: Expected ")"',
  )
  assert.equal(
    rejection('search synth\nnoise().write(o0, _id: "a",)\nrender(o0)\n').message,
    '<dsl>:2:27: Expected ")"',
  )
})

test('duplicate handling is deterministic across repeated compiles', () => {
  const source = 'search synth, filter\nnoise().subchain(name: "a", name: "b") { .invert() }.write(o0)\nrender(o0)'
  const first = JSON.stringify(compileDsl(source, registry).diagnostics)
  const second = JSON.stringify(compileDsl(source, registry).diagnostics)
  assert.equal(first, second)
  assert.equal(parseDsl(source).chains[0].calls[1].name, 'b')
})
