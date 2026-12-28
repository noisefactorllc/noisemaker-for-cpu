import test from 'node:test'
import assert from 'node:assert/strict'

import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

// `search synth` on line 1 keeps every literal under test on line 2.
const program = (body) => `search synth\n${body}\nrender(o0)`
const lexemes = (source) => tokenizeDsl(source)
  .filter((token) => token.type !== 'eof')
  .map((token) => `${token.type}:${token.lexeme}@${token.line}:${token.column}`)

function diagnostic(body) {
  for (const run of [
    () => parseDsl(program(body)),
    () => compileDsl(program(body), registry),
  ]) {
    try {
      run()
    } catch (error) {
      assert.equal(error.name, 'DslError', body)
      return error
    }
    assert.fail(`expected a diagnostic for ${JSON.stringify(body)}`)
  }
}

test('integer, decimal, and leading-dot literals lex with an exact value', () => {
  for (const [source, lexeme, value] of [
    ['42', '42', 42],
    ['0', '0', 0],
    ['0.5', '0.5', 0.5],
    ['1.5', '1.5', 1.5],
    ['.25', '.25', 0.25],
    ['007', '007', 7],
  ]) {
    const [number] = tokenizeDsl(source)
    assert.equal(number.type, 'number', source)
    // The lexeme is kept verbatim; only the value is normalised.
    assert.equal(number.lexeme, lexeme, source)
    assert.equal(number.value, value, source)
    assert.equal(number.line, 1, source)
    assert.equal(number.column, 1, source)
  }
  assert.deepEqual(lexemes('-1.5'), ['operator:-@1:1', 'number:1.5@1:2'])
})

test('literals carry their exact numeric value through the parser', () => {
  const call = parseDsl(program('noise(scaleX: 0.25, seed: 42, loopOffset: .5).write(o0)'))
    .chains[0].calls[0]
  assert.deepEqual(call.args.map((arg) => [arg.name, arg.value]), [
    ['scaleX', 0.25],
    ['seed', 42],
    ['loopOffset', 0.5],
  ])
  // A leading zero is padding in the source, not octal.
  assert.equal(parseDsl(program('noise(seed: 007).write(o0)')).chains[0].calls[0].args[0].value, 7)

  const compiled = compileDsl(program('solid(alpha: .5).write(o0)'), registry)
  assert.equal(compiled.chains[0].steps[0].params.alpha, 0.5)
  assert.deepEqual(compiled.diagnostics, [])
})

// The 2.x grammar has no exponent production (see formatDslNumber in
// src/dsl/number-format.js, which expands exponential output to plain decimal
// for the same reason), so the pinned upstream lexer ends a literal at its last
// digit. `1e-3` and `2.5E+2` therefore reach the parser as a number plus a
// stray identifier/operator suffix, and are refused there instead of being
// folded to a value. Each diagnostic points at the suffix, never at the digits.
test('scientific notation is refused at the stray exponent instead of parsing', () => {
  assert.deepEqual(lexemes('1e-3'), ['number:1@1:1', 'identifier:e@1:2', 'operator:-@1:3', 'number:3@1:4'])
  assert.deepEqual(lexemes('2.5E+2'), ['number:2.5@1:1', 'identifier:E@1:4', 'operator:+@1:5', 'number:2@1:6'])
  assert.deepEqual(lexemes('1E3'), ['number:1@1:1', 'identifier:E3@1:2'])

  for (const [literal, column] of [['1e-3', 16], ['2.5E+2', 18], ['1E3', 16], ['1.5e-7', 18]]) {
    const error = diagnostic(`noise(scaleX: ${literal}).write(o0)`)
    assert.equal(error.line, 2, literal)
    assert.equal(error.column, column, literal)
    assert.match(error.message, /^<\.?dsl>:2:\d+: /, literal)
  }
  // Nothing is truncated into a numeric value: the digits before the exponent
  // never become the parameter on their own.
  assert.throws(
    () => compileDsl(program('noise(scaleX: 1e-3).write(o0)'), registry),
    (error) => error.name === 'DslError' && error.column === 16,
  )
})

test('malformed numeric literals report a diagnostic instead of crashing', () => {
  // Incomplete exponent, trailing dot, doubled dot, and concatenated tokens.
  for (const [literal, tokens] of [
    ['1e', ['number:1@1:1', 'identifier:e@1:2']],
    ['1E', ['number:1@1:1', 'identifier:E@1:2']],
    ['1e+', ['number:1@1:1', 'identifier:e@1:2', 'operator:+@1:3']],
    ['1e-', ['number:1@1:1', 'identifier:e@1:2', 'operator:-@1:3']],
    ['1.', ['number:1@1:1', 'punctuation:.@1:2']],
    ['1.e2', ['number:1@1:1', 'punctuation:.@1:2', 'identifier:e2@1:3']],
    ['1..2', ['number:1@1:1', 'punctuation:.@1:2', 'number:.2@1:3']],
    ['1.2.3', ['number:1.2@1:1', 'number:.3@1:4']],
    ['.5.5', ['number:.5@1:1', 'number:.5@1:3']],
    ['5..', ['number:5@1:1', 'punctuation:.@1:2', 'punctuation:.@1:3']],
    // Identifier and non-decimal forms lose their tail to a separate token.
    ['1abc', ['number:1@1:1', 'identifier:abc@1:2']],
    ['0x10', ['number:0@1:1', 'identifier:x10@1:2']],
    ['1_000', ['number:1@1:1', 'identifier:_000@1:2']],
    ['5.foo', ['number:5@1:1', 'punctuation:.@1:2', 'identifier:foo@1:3']],
  ]) {
    assert.deepEqual(lexemes(literal), tokens, literal)

    // Each prefix still lexes as a number with the value of its digits only.
    const first = tokenizeDsl(literal)[0]
    assert.equal(first.type, 'number', literal)
    assert.equal(first.value, Number(first.lexeme), literal)

    const error = diagnostic(`noise(scaleX: ${literal}).write(o0)`)
    assert.equal(error.line, 2, literal)
    // The diagnostic is anchored on the token that follows the number: the
    // literal starts at column 15 of `noise(scaleX: <literal>).write(o0)`.
    assert.equal(error.column, 15 + first.lexeme.length, literal)
    assert.match(error.message, /^<\.?dsl>:2:\d+: /, literal)
  }

  // A lone dot is not a number at all; the parser asks for a value.
  assert.deepEqual(lexemes('.'), ['punctuation:.@1:1'])
  const dot = diagnostic('noise(scaleX: .).write(o0)')
  assert.equal(dot.column, 15)
  assert.match(dot.message, /Expected DSL value/)

  // Valid neighbours of the malformed forms still lex and compile cleanly.
  assert.deepEqual(lexemes('1.2'), ['number:1.2@1:1'])
  assert.deepEqual(lexemes('.5'), ['number:.5@1:1'])
  const ok = compileDsl(program('noise(scaleX: 1.5).write(o0)'), registry)
  assert.equal(ok.chains[0].steps[0].params.scaleX, 1.5)
  assert.deepEqual(ok.diagnostics, [])
})
