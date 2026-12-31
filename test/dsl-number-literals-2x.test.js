import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { coerceDiscreteInt, coerceEvaluatedDiscreteInt } from '../src/dsl/discrete-int.js'

const registry = createDefaultRegistry()

const program = (body) => `search synth, filter\n${body}\nrender(o0)`
const tokens = (source) => tokenizeDsl(source).map((token) => `${token.type}:${token.lexeme}@${token.line}:${token.column}`)
const params = (body) => compileDsl(program(body), registry).chains[0].steps[0].params
const solid = (body) => compileDsl(program(body), registry).chains[0].steps[0]

function rejection(source) {
  try {
    compileDsl(program(source), registry)
  } catch (error) {
    return error
  }
  assert.fail(`expected a diagnostic for ${JSON.stringify(source)}`)
}

test('decimal, leading-dot, and negative literals keep their exact value', () => {
  assert.deepEqual(tokens('0.5'), ['number:0.5@1:1', 'eof:@1:4'])
  assert.deepEqual(tokens('.25'), ['number:.25@1:1', 'eof:@1:4'])
  assert.deepEqual(tokens('-1.5'), ['operator:-@1:1', 'number:1.5@1:2', 'eof:@1:5'])
  assert.deepEqual(tokens('1e-3'), ['number:1@1:1', 'identifier:e@1:2', 'operator:-@1:3', 'number:3@1:4', 'eof:@1:5'])

  assert.equal(solid('solid(alpha: 0.25).write(o0)').params.alpha, 0.25)
  assert.equal(solid('solid(alpha: .5).write(o0)').params.alpha, 0.5)
  assert.deepEqual(solid('solid(color: vec3(-0.25, 0.5, 1.5)).write(o0)').params.color, [-0.25, 0.5, 1.5])
  assert.deepEqual(compileDsl(program('solid(alpha: 0.25).write(o0)'), registry).diagnostics, [])
})

test('negative literals fold through arithmetic without a stray sign token', () => {
  assert.deepEqual(params('solid(color: vec3(10 - 2.5, -2 + 2.5, 0.5)).write(o0)').color, [7.5, 0.5, 0.5])
  assert.deepEqual(params('solid(color: vec3(-0.25 * 2, 0.5, 1.5)).write(o0)').color, [-0.5, 0.5, 1.5])
  assert.equal(params('noise(hueRotation: -2 + 2.5).write(o0)').hueRotation, 0.5)
  assert.equal(params('noise(loopOffset: 10 - 2.5).write(o0)').loopOffset, 8)
  // A failed sign fold would surface as NaN; these scalars clamp to their range.
  assert.equal(solid('solid(alpha: 2).write(o0)').params.alpha, 1)
  assert.equal(solid('solid(alpha: -1).write(o0)').params.alpha, 0)
})

// The 2.x grammar has no exponent form: `formatDslNumber` in
// src/dsl/number-format.js expands exponential output to plain decimal for the
// same reason. The lexer ends the literal at its last digit, so a scientific
// literal reaches the parser as a number plus a stray `e` suffix, reported at
// the suffix's column rather than folded to NaN.
test('scientific-notation literals are refused at the stray exponent, never folded to NaN', () => {
  for (const [literal, column] of [['1e-3', 16], ['2.5e+2', 18], ['1E3', 16], ['0.5e0', 18], ['1.5e-7', 18]]) {
    assert.equal(Number.isNaN(Number(literal)), false, `${literal} is valid JavaScript but not DSL`)
    const error = rejection(`noise(scaleX: ${literal}).write(o0)`)
    assert.equal(error.name, 'DslError', literal)
    assert.equal(error.sourceName, '<dsl>', literal)
    assert.equal(error.line, 2, literal)
    assert.equal(error.column, column, literal)
    assert.match(error.message, /^<\.?dsl>:2:\d+: /, literal)
  }
  assert.equal(rejection('solid(alpha: 1e-3).write(o0)').column, 15)
  assert.equal(rejection('noise(seed: 1e-3).write(o0)').column, 14)
})

// `1.2.3` and `.5.5` cut into two adjacent number tokens: the parser reports
// the leftover token where it starts, so no fragment ever reaches an effect.
test('malformed numeric literals report the offending column, not a silent cut', () => {
  for (const [literal, column] of [['1e', 16], ['1e+', 16], ['1e-', 16], ['1.2.3', 18], ['.5.5', 17]]) {
    const error = rejection(`noise(scaleX: ${literal}).write(o0)`)
    assert.equal(error.name, 'DslError', literal)
    assert.equal(error.line, 2, literal)
    assert.equal(error.column, column, literal)
    assert.match(error.message, /Expected "\)"/, literal)
  }
  assert.deepEqual(tokens('1.2.3'), ['number:1.2@1:1', 'number:.3@1:4', 'eof:@1:6'])
  assert.deepEqual(tokens('.5.5'), ['number:.5@1:1', 'number:.5@1:3', 'eof:@1:5'])
  assert.deepEqual(tokens('1e'), ['number:1@1:1', 'identifier:e@1:2', 'eof:@1:3'])
  assert.equal(params('noise(scaleX: 1.2).write(o0)').scaleX, 1.2)
})

// Upstream's lexer requires a digit immediately after `.`, so a trailing dot
// ends the literal. `12.` is NUMBER("12") + DOT, not a float, and `12.foo` is
// that dot opening a chain rather than a fractional literal.
test('a trailing dot is not absorbed into the number token', () => {
  assert.deepEqual(tokens('12.'), ['number:12@1:1', 'punctuation:.@1:3', 'eof:@1:4'])
  assert.deepEqual(tokens('12.foo'), ['number:12@1:1', 'punctuation:.@1:3', 'identifier:foo@1:4', 'eof:@1:7'])
  assert.deepEqual(tokens('0.'), ['number:0@1:1', 'punctuation:.@1:2', 'eof:@1:3'])
  assert.equal(tokenizeDsl('12.')[0].value, 12)

  // In expression position the leftover DOT is refused where it starts.
  for (const [source, column] of [['noise(scaleX: 12.).write(o0)', 17], ['noise(scaleX: 12.foo).write(o0)', 17], ['solid(alpha: 12.).write(o0)', 16]]) {
    const error = rejection(source)
    assert.equal(error.code, 'P002', source)
    assert.equal(error.line, 2, source)
    assert.equal(error.column, column, source)
    assert.match(error.message, /Expected "\)"/, source)
  }
})

// Leading-dot floats and integer literals keep their offset and float value on a
// later line, so a multi-line program reports the literal where it is written.
test('leading-dot and integer literals keep line and column offsets', () => {
  assert.deepEqual(tokens('a\n  .25'), ['identifier:a@1:1', 'number:.25@2:3', 'eof:@2:6'])
  assert.deepEqual(tokens('a\n  42'), ['identifier:a@1:1', 'number:42@2:3', 'eof:@2:5'])
  const located = tokenizeDsl('a\n .5').filter((token) => token.type === 'number')
  assert.deepEqual(located.map((token) => [token.lexeme, token.value, token.line, token.column]), [['.5', 0.5, 2, 2]])
  assert.equal(solid('solid(alpha: .25).write(o0)').params.alpha, 0.25)
})

// No exponent suffix exists in the 2.x grammar, so `1e5` is a number plus the
// identifier `e5` even when no sign follows it.
test('a bare exponent suffix splits into a number and an identifier', () => {
  assert.deepEqual(tokens('1e5'), ['number:1@1:1', 'identifier:e5@1:2', 'eof:@1:4'])
  assert.deepEqual(tokens('1.5e-3'), ['number:1.5@1:1', 'identifier:e@1:4', 'operator:-@1:5', 'number:3@1:6', 'eof:@1:7'])
  for (const [source, column] of [['noise(scaleX: 1e5).write(o0)', 16], ['noise(scaleX: 1.5e-3).write(o0)', 18]]) {
    const error = rejection(source)
    assert.equal(error.code, 'P002', source)
    assert.equal(error.line, 2, source)
    assert.equal(error.column, column, source)
  }
})

// A malformed directive value must be reported at the tail's own column, not
// where a later statement happens to start, and it must not be truncated into
// an accepted seed/migration.
test('a malformed directive number is rejected at its tail column', () => {
  for (const [source, directive, code, literalColumn] of [
    ['seed 1e', 'seed', 'P011', 7],
    ['seed 1e-3', 'seed', 'P011', 7],
    ['seed 1.e', 'seed', 'P011', 7],
    ['migration 2e', 'migration', 'P013', 12],
    ['migration 2e1', 'migration', 'P013', 12],
  ]) {
    const error = rejection(source)
    assert.equal(error.name, 'DslError', source)
    assert.equal(error.code, code, source)
    assert.equal(error.line, 2, source)
    assert.equal(error.column, literalColumn, source)
    assert.equal(error.message, `<dsl>:2:${literalColumn}: Unexpected token '${error.message.split("'")[1]}' in ${directive} directive`, source)
  }

  // No truncation: the digits never become a seed or revision on their own.
  assert.throws(() => parseDsl('search synth\nseed 1noise().write(o0)'), (error) => error.code === 'P011' && error.column === 7)
  assert.throws(() => parseDsl('search synth\nmigration 2e1\nnoise().write(o0)'), (error) => error.code === 'P013' && error.column === 12)

  // Well-formed directives, including a same-line `;`, still parse.
  const plan = compileDsl('search synth\nseed 7; migration 2; gamut p3\nnoise().write(o0)', registry)
  assert.equal(plan.ast.seed.value, 7)
  assert.equal(plan.migration, 2)
  assert.equal(plan.gamut, 'p3')
  assert.equal(parseDsl('search synth\nseed 4294967295\nnoise().write(o0)').seed.value, 4294967295)
})

// The directive windows are inclusive uint32 bounds: `seed 0` and
// `seed 4294967295` are the smallest and largest accepted values, one past
// either end is P011/P013 rather than a truncated or wrapped number.
test('seed and migration admit the inclusive uint32 boundary only', () => {
  const directive = (line) => parseDsl(`search synth\n${line}\nnoise().write(o0)`)

  assert.equal(directive('seed 0').seed.value, 0)
  assert.equal(directive('seed 4294967295').seed.value, 4294967295)
  assert.equal(directive('migration 1').migration.value, 1)
  assert.equal(directive('migration 4294967295').migration.value, 4294967295)
  // Leading zeros are still digits, so the lexeme carries the whole value.
  assert.equal(directive('seed 0004294967295').seed.value, 4294967295)

  for (const [line, code] of [
    ['seed 4294967296', 'P011'],
    ['seed -1', 'P011'],
    ['seed 1.5', 'P011'],
    ['migration 0', 'P013'],
    ['migration 4294967296', 'P013'],
  ]) {
    assert.throws(() => directive(line), (error) => error.code === code, line)
  }
})

// The integer coercion of a number literal sits on the same closed 2^24 window:
// the largest admissible raw value survives, the next half-integer past it is
// S016 rather than a silently snapped NaN, and a missing/`null` bounds object
// declares no window instead of throwing a TypeError out of destructuring.
test('integer coercion bounds the literal at 2^24 and tolerates a null window', () => {
  assert.deepEqual(coerceDiscreteInt(16777215, {}), { ok: true, rounded: 16777215, value: 16777215, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(16777215.5), { ok: false, reason: 'out-of-precision' })
  assert.deepEqual(coerceDiscreteInt(-16777215.4), { ok: true, rounded: -16777215, value: -16777215, outOfRange: false })
  assert.deepEqual(coerceDiscreteInt(-16777215.6), { ok: false, reason: 'out-of-precision' })
  for (const bounds of [undefined, null, 0, 'x', [], () => ({})]) {
    assert.deepEqual(coerceDiscreteInt(3, bounds), { ok: true, rounded: 3, value: 3, outOfRange: false })
    assert.deepEqual(coerceEvaluatedDiscreteInt(3, bounds), { ok: true, rounded: 3, value: 3, outOfRange: false })
  }
  // Halfway values round toward +Infinity on both paths, and -0 is canonicalized.
  assert.equal(coerceDiscreteInt(-2.5).value, -2)
  assert.equal(coerceDiscreteInt(-0).value, 0)
  assert.equal(coerceEvaluatedDiscreteInt(-0.4, { min: -0 }).value, 0)
  // A raw value diverges only toward its own side of the window.
  assert.deepEqual(coerceDiscreteInt(1000, { min: 5, max: 1 }),
    { ok: true, rounded: 1000, value: 1, outOfRange: true })
  assert.deepEqual(coerceDiscreteInt(-1000, { min: 5, max: 1 }),
    { ok: true, rounded: -1000, value: 1, outOfRange: true })
  // The declared-argument path rejects before clamping: an out-of-precision
  // literal never becomes a clamp target, even with an admissible window.
  assert.deepEqual(coerceDiscreteInt(1e9, { min: 0, max: 8 }), { ok: false, reason: 'out-of-precision' })
})
