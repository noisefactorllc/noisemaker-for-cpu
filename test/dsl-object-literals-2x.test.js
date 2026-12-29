import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// CPU 2.x braces are block braces only: a part body, a maybe body, an
// if/elif/else body. There is no object/dict literal, so `{}`, `name: value`
// properties, nesting, a trailing comma and duplicate or prototype-named keys
// are all refused at the opening brace before any property is read. Refusing at
// the brace is what keeps a nested or duplicate-key literal from being silently
// accepted as an empty value, and it is why no `__proto__`/`constructor` key in
// a literal can ever reach a stored object. The only keyed form is a call or
// subchain argument list, which stores its keys as own properties: a repeated
// key keeps the last value, and a prototype-named key is an unknown parameter,
// never a prototype hit.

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

// A self-closing brace in value position is a dict literal the grammar lacks:
// it is reported at the brace and carries no delimiter code, because no closer
// was ever owed (a mismatched closer is P001, an unclosed one stops here too).
function assertDictRefused(source, at, label = source) {
  const error = rejection(source)
  assert.equal(error.message, `<dsl>:${at}: Expected DSL value`, label)
  assert.equal(error.code, undefined, `${label} must not claim a delimiter code`)
  return error
}

const LITERALS = [
  '{}',
  '{ }',
  '{\n}',
  '{a: 1}',
  '{a: 1,}',
  '{a: {b: 1}}',
  '{a: {b: {c: 1}}}',
  '{a: 1, b: 2,}',
  '{"a": 1}',
  '{ "a": 1, }',
  '{,}',
  '{a}',
  '{a: }',
  '{: 1}',
  '{a: []}',
  '{a: [1, 2],}',
  '{{{}}}',
  '{{}}',
  '{a: 1}}',
  '{a: 1, a: 2}',
  '{__proto__: 1}',
  '{constructor: 1}',
  '{toString: 1}',
  '{a: 1} {b: 2}',
]

test('empty, nested, trailing-comma and duplicate-key object literals are all refused', () => {
  for (const literal of LITERALS) {
    assertDictRefused(`let a = ${literal}\n`, '1:9', literal)
  }
})

test('a refused literal never stores a property, so prototype keys stay inert', () => {
  const before = Object.getOwnPropertyNames(Object.prototype).length
  for (const literal of ['{__proto__: {polluted: 1}}', '{constructor: 1}', '{toString: 2}']) {
    assertDictRefused(`let a = ${literal}\n`, '1:9', literal)
  }
  assert.equal(({}).polluted, undefined, 'no literal reached the prototype chain')
  assert.equal(Object.getOwnPropertyNames(Object.prototype).length, before)
  assert.equal(Object.getPrototypeOf({}), Object.prototype)
})

test('the same literal is refused at every value position, at that brace', () => {
  const header = 'search synth, filter\n'
  const cases = [
    ['noise(scaleX: {a: 1}).write(o0)', '2:15'],
    ['noise(seed: 1, {}).write(o0)', '2:16'],
    ['noise({}).write(o0)', '2:7'],
    ['noise().write({})', '2:15'],
    ['noise().write(o0, _id: {a: 1})', '2:24'],
    ['vec3({a: 1}, 0, 0).write(o0)', '2:6'],
    ['read({}).write(o1)', '2:6'],
    ['noise().write(o0)\nif ({a: 1}) { }', '3:5'],
    ['noise().write(o0)\npart p { let a = {a: 1} }', '3:18'],
    ['noise({a: 1}).write(o0)\nnoise().write(o0)', '2:7'],
  ]
  for (const [body, at] of cases) {
    const source = `${header}${body}\nrender(o0)\n`
    assertDictRefused(source, at, body.replace(/\n/g, '\\n'))
    // The compiler reaches the same diagnostic, unchanged.
    assert.throws(
      () => compileDsl(source, registry),
      (error) => error instanceof DslError && error.message === `<dsl>:${at}: Expected DSL value`,
      body,
    )
  }
  // Inside an array literal the braces are not a nested value either.
  assertDictRefused('let a = [1, {a: 1}]\n', '1:13')
  assertDictRefused('let a = [{}, 2]\n', '1:10')
  assertDictRefused('let a = [[{a: {b: 1}}]]\n', '1:11')
})

test('only a closer that does not match the open brace is P001', () => {
  // A `]` closing an open `{` is P001 where the brace was owed its `}`.
  const mismatched = rejection('let a = {a: 1]}\n')
  assert.equal(mismatched.message, '<dsl>:1:14: Expected "}"')
  assert.equal(mismatched.code, 'P001')

  const argument = rejection('search synth\nnoise(cfg: { a: 1 ).write(o0))')
  assert.equal(argument.message, '<dsl>:2:19: Expected "}"')
  assert.equal(argument.code, 'P001')

  // An unclosed brace in value position is refused at the brace, not at EOF:
  // it never reports a delimiter code, unlike `(`/`[`, which report P002 at the
  // owed closer. Pinned so the difference stays deliberate.
  for (const source of ['let a = {a: 1\n', 'let a = {\n', 'let a = {a: {b: 1\n', 'let a = {"a": 1\n']) {
    assertDictRefused(source, '1:9', source.trim())
  }
  // Control: an array left open at EOF does report P002 at the owed closer.
  const unclosedArray = rejection('let a = [1\n')
  assert.equal(unclosedArray.code, 'P002')
  assert.equal(unclosedArray.message, '<dsl>:2:1: Expected "]"')
  // With a brace inside, the brace is still the first refusal.
  assertDictRefused('let a = [1, {a: 1\n', '1:13')
})

test('duplicate keys survive only in the keyed argument list, last value wins', () => {
  const parsed = parseDsl('search synth\nnoise(seed: 1, seed: 2, seed: 3)\nrender(o0)\n')
  const args = parsed.chains[0].calls[0].args
  assert.deepEqual(args.map((arg) => arg.name), ['seed', 'seed', 'seed'], 'the AST keeps each occurrence')
  assert.deepEqual(args.map((arg) => arg.value), [1, 2, 3])
  assert.deepEqual(args.map((arg) => arg.nameLoc.column), [7, 16, 25])

  const duplicated = compileDsl('search synth\nnoise(seed: 1, seed: 2, seed: 3).write(o0)\nrender(o0)\n', registry)
  assert.equal(duplicated.chains[0].steps[0].params.seed, 3)
  assert.deepEqual(duplicated.diagnostics, [], 'a repeated keyword is not a diagnostic')

  // Trailing commas are an array/argument-list form, never a property-list one.
  assert.deepEqual(parseDsl('let a = [1, 2,]').bindings[0].value, [1, 2])
  assert.equal(parseDsl('search synth\nnoise(seed: 3,).write(o0)\nrender(o0)\n')
    .chains[0].calls[0].args[0].value, 3)
  assertDictRefused('let a = {a: 1,}\n', '1:9')
})

test('prototype-named argument keys are unknown parameters, not inherited members', () => {
  const before = Object.getOwnPropertyNames(Object.prototype).length
  for (const key of ['__proto__', 'constructor', 'toString']) {
    assert.throws(
      () => compileDsl(`search synth\nnoise(${key}: 1).write(o0)\nrender(o0)\n`, registry),
      (error) => error instanceof DslError &&
        error.code === 'S001' &&
        error.message.startsWith('<dsl>:2:1: Unknown parameter "' + key),
      key,
    )
  }
  // The declared parameters still bind, and nothing leaked onto the prototype.
  assert.equal(compileDsl('search synth\nnoise(seed: 9).write(o0)\nrender(o0)\n', registry)
    .chains[0].steps[0].params.seed, 9)
  assert.equal(Object.getOwnPropertyNames(Object.prototype).length, before)
  assert.equal(({}).seed, undefined)
})

test('braces still open blocks, so an empty block is not an empty literal', () => {
  const part = parseDsl('search synth\npart p { }\nnoise().write(o0)\nrender(o0)\n')
  assert.equal(part.parts.length, 1)
  assert.deepEqual(part.parts[0].body, [])

  const maybe = parseDsl('search synth\nnoise().maybe(0.5) { }\nrender(o0)\n')
  assert.deepEqual(maybe.chains[0].calls[1].body, [])

  assert.doesNotThrow(() => parseDsl('search synth\nif (1) { ; }\nnoise().write(o0)\nrender(o0)\n'))
  // A block body is refused as a value only where a value is required.
  assert.equal(rejection('search synth\npart p {').message, "<dsl>:2:9: Expect '}'")
})
