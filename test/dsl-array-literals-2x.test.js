import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// CPU 2.x DSL array literals: empty, single, multi, nested and trailing-comma
// forms bind as authored, and a truncated `[1, 2` or a stray `]` is a located
// parse error -- never a hang and never a non-DslError crash.

const registry = createDefaultRegistry()

// The value a `let` binding holds, read from the AST so type checking of the
// parameter cannot rewrite the literal.
const bound = (literal) => parseDsl(`let a = ${literal}\n`).bindings[0].value

// `run` defaults to the parser; a diagnostic that only a compiled program can
// raise passes compileDsl instead, and gets the same located-error assertions.
function rejection(source, run = (text) => parseDsl(text)) {
  const started = Date.now()
  try {
    run(source)
  } catch (error) {
    assert.ok(Date.now() - started < 2000, `${source} took too long`)
    assert.ok(error instanceof DslError, `${source}: ${error?.name}: ${error?.message}`)
    assert.ok(error instanceof SyntaxError, source)
    assert.ok(!(error instanceof TypeError) && !(error instanceof RangeError), source)
    assert.equal(error.name, 'DslError', source)
    assert.equal(error.sourceName, '<dsl>', source)
    assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, source)
    return error
  }
  return assert.fail(`expected ${source} to fail`)
}

test('empty, single and multi-element array literals bind as authored', () => {
  assert.deepEqual(bound('[]'), [])
  assert.deepEqual(bound('[1]'), [1])
  assert.deepEqual(bound('[1, 2, 3]'), [1, 2, 3])
  assert.deepEqual(bound('[  ]'), [])
  assert.deepEqual(bound('[\n\n]'), [])
  assert.deepEqual(bound('[1, 2, 3]'), bound('[1,\n  2,\n  3,\n]'))
})

test('nested array literals keep their shape', () => {
  assert.deepEqual(bound('[[1, 2], [3, 4]]'), [[1, 2], [3, 4]])
  assert.deepEqual(bound('[[], []]'), [[], []])
  assert.deepEqual(bound('[1, [2, 3], 4]'), [1, [2, 3], 4])
  assert.deepEqual(bound('[[1, [2]], [3, [4, [5]]]]'), [[1, [2]], [3, [4, [5]]]])
})

test('a trailing comma before ] is accepted at every nesting level', () => {
  for (const [withComma, plain] of [
    ['[1,]', '[1]'],
    ['[1, 2,]', '[1, 2]'],
    ['[[1, 2], [3, 4],]', '[[1, 2], [3, 4]]'],
    ['[[1, 2,], [3, 4,],]', '[[1, 2], [3, 4]]'],
    ['[[],]', '[[]]'],
    ['[1, [2, [3,],],]', '[1, [2, [3]]]'],
  ]) {
    assert.deepEqual(bound(withComma), bound(plain), withComma)
  }
})

test('array literals reach a parameter with their elements intact', () => {
  const scaleX = (body) => compileDsl(`search synth\nseed 3\n${body}\nrender(o0)`, registry)
    .chains[0].steps[0].params.scaleX
  assert.deepEqual(scaleX('noise(scaleX: []).write(o0)'), [])
  assert.deepEqual(scaleX('noise(scaleX: [1]).write(o0)'), [1])
  assert.deepEqual(scaleX('noise(scaleX: [1, 2, 3]).write(o0)'), [1, 2, 3])
  assert.deepEqual(scaleX('noise(scaleX: [1, 2,]).write(o0)'), [1, 2])
  assert.deepEqual(scaleX('let a = [4, 5]\nnoise(scaleX: a).write(o0)'), [4, 5])
})

test('argument expressions, strings, hex colors and unary operators bind as elements', () => {
  assert.deepEqual(bound('[#ff0000]'), [[1, 0, 0]])
  assert.deepEqual(bound('[#ff0000, #00ff00]'), [[1, 0, 0], [0, 1, 0]])
  assert.deepEqual(bound('["a", "b"]'), ['a', 'b'])
  assert.deepEqual(bound('[-1, +2]'), [-1, 2])
  assert.deepEqual(bound('[1 + 2, 3 * 4]'), [3, 12])
  assert.deepEqual(bound('[(1 + 2) * 3]'), [9])
  assert.deepEqual(bound('[Math.PI]'), [Math.PI])
  assert.deepEqual(bound('[1, [#f00, "c"], -2 * 3]'), [1, [[1, 0, 0], 'c'], -6])
})

test('comments before elements and before the closing ] do not break parsing', () => {
  assert.deepEqual(bound('[/* c */ 1, 2]'), [1, 2])
  assert.deepEqual(bound('[1, /* mid */ 2]'), [1, 2])
  assert.deepEqual(bound('[1, 2 /* tail */]'), [1, 2])
  assert.deepEqual(bound('[1,\n// line\n2]'), [1, 2])
  assert.deepEqual(bound('[1,\n// before closer\n]'), [1])
  assert.deepEqual(bound('[ /*a*/ 1, \n 2 /*b*/ \n // c\n ]'), [1, 2])
  assert.deepEqual(bound('[1, // tail\n 2]'), [1, 2])
})

test('an empty slot between commas is a located parse error', () => {
  for (const [literal, column] of [['[,]', 10], ['[,1]', 10], ['[1,,2]', 12], ['[1,,]', 12]]) {
    const error = rejection(`let a = ${literal}`)
    assert.equal(error.line, 1, literal)
    assert.equal(error.column, column, literal)
    assert.match(error.message, /: Expected DSL value$/, literal)
  }
  // A comment does not fill the slot either: the value diagnostic stays put.
  const afterComment = rejection('let a = [/* c */ ,]')
  assert.equal(afterComment.code, undefined)
  assert.equal(afterComment.line, 1)
  assert.equal(afterComment.column, 18)
  assert.equal(afterComment.message, '<dsl>:1:18: Expected DSL value')
})

test('an unclosed array literal is a located parse error at end of input', () => {
  for (const [source, line, column] of [
    ['let a = [1, 2', 1, 14],
    ['let a = [', 1, 10],
    ['let a = [1\n', 2, 1],
    ['let a = [[1, 2]', 1, 16],
  ]) {
    const error = rejection(source)
    assert.equal(error.line, line, source)
    assert.equal(error.column, column, source)
    assert.match(error.message, /(?:: Expected "\]"|: Expected DSL value)$/, source)
  }
  // P002 is the owed-closer code (no closer written); P001 is the mismatched
  // closer code. `[` left open with elements owes its `]` and reports P002 where
  // it was expected; the same rule the other delimiter suites pin.
  const owed = `Expected ${JSON.stringify(']')}`
  for (const [source, at] of [
    ['let a = [1, 2', '1:14'],
    ['let a = [[1, 2]', '1:16'],
    ['let a = [1' + '\n', '2:1'],
  ]) {
    const error = rejection(source)
    assert.equal(error.code, 'P002', source)
    assert.equal(error.message, `<dsl>:${at}: ${owed}`, source)
  }
  // `[` with nothing in it stops at the missing value, before any closer is owed.
  const empty = rejection('let a = [')
  assert.equal(empty.code, undefined)
  assert.equal(empty.message, '<dsl>:1:10: Expected DSL value')
  // A mismatched closer is P001: a paren where the `]` was owed.
  const mismatched = rejection('let a = [1)')
  assert.equal(mismatched.code, 'P001')
  assert.equal(mismatched.message, `<dsl>:1:11: ${owed}`)
})

test('a stray closing bracket is a located parse error', () => {
  for (const [source, line, column] of [
    [']', 1, 1],
    [']\nlet a = 1', 1, 1],
    ['let a = []\n]', 2, 1],
    ['let a = [1, 2]]', 1, 15],
  ]) {
    const error = rejection(source)
    assert.equal(error.line, line, source)
    assert.equal(error.column, column, source)
  }
  // An array literal that is closed one bracket too early stops at the extra ']'.
  const stray = rejection('let a = [1, 2]]')
  assert.equal(stray.code, 'P001')
  assert.equal(stray.message, '<dsl>:1:15: Expected effect or IO function name')
  // A ']' where a value is required keeps the value diagnostic.
  assert.equal(rejection('search synth\nnoise(scaleX: ]).write(o0)').message, '<dsl>:2:15: Expected DSL value')
})

test('malformed array literals terminate as located parse errors', () => {
  for (const source of [
    'let a = [', 'let a = [1,', 'let a = [1', 'let a = [[1, 2]', 'let a = [1 2]',
    'let a = [1;2]', 'let a = [1,2,3', 'let a = [,', 'let a = [[', 'let a = [[1,',
  ]) {
    const started = Date.now()
    let error = null
    try {
      parseDsl(source)
    } catch (thrown) {
      error = thrown
    }
    assert.ok(error, `${source} was accepted`)
    assert.ok(Date.now() - started < 2000, `${source} took too long`)
    assert.ok(error instanceof DslError, `${source}: ${error?.name}: ${error?.message}`)
    assert.ok(!(error instanceof TypeError) && !(error instanceof RangeError), source)
  }
})

// CRLF and blank-line layout inside the brackets never changes the values.
test('CRLF line endings and blank lines inside a literal bind like LF', () => {
  assert.deepEqual(bound('[1,\r\n2,\r\n]'), [1, 2])
  assert.deepEqual(bound('[\r\n]'), [])
  assert.deepEqual(bound('[1,\r\n2]'), bound('[1,\n2]'))
})

// A `return` and a unary plus take the same literal the `let` path does.
test('array literals survive a return statement and a unary plus', () => {
  const returned = parseDsl('part p {\n  return [1, 2,]\n}\n').parts[0].body[0].value
  assert.deepEqual(returned, [1, 2])
  assert.deepEqual(bound('+[1]'), [1])
  assert.deepEqual(bound('+[]'), [])
  assert.deepEqual(bound('[1, +[2]]'), [1, [2]])
})

// A stray close bracket, an adjacent literal and an unclosed string/comment are
// all located DslErrors, and the unterminated-comment/string codes stay L003/L002.
test('unterminated strings and comments inside a literal keep their lexer codes', () => {
  const string = rejection('let a = ["x]')
  assert.equal(string.code, 'L002')
  assert.equal(string.message, '<dsl>:1:10: Unterminated string')
  const comment = rejection('let a = [1 /* x')
  assert.equal(comment.code, 'L003')
  assert.equal(comment.message, '<dsl>:1:12: Unterminated block comment')
  // The second literal is reported where it starts: one column past the first
  // literal's `]`.
  assert.equal(rejection('let a = [] []').message, '<dsl>:1:12: Expected effect or IO function name')
  assert.equal(rejection('let a = [1] [2]').message, '<dsl>:1:13: Expected effect or IO function name')
})

// An element that is not a number is zeroed with one S002 per slot, including
// when the same let is read by two chains. A non-finite number is not such an
// element: it passes as a number without a warning.
test('non-numeric elements warn per slot while numeric edge values pass', () => {
  const compiled = compileDsl(
    'search synth\nseed 3\nlet a = [1, "a"]\nnoise(scaleX: a).write(o0)\nnoise(scaleX: a).write(o1)\nrender(o0)',
    registry,
  )
  assert.deepEqual(compiled.chains.map((chain) => chain.steps[0].params.scaleX), [[1, 0], [1, 0]])
  assert.deepEqual(compiled.diagnostics.map((diagnostic) => diagnostic.code), ['S002', 'S002'])
  assert.deepEqual(
    compiled.diagnostics[0].message,
    "Array element must be a number for 'scaleX' in noise()",
  )
  // A boolean and a string in one literal each warn; the numbers between them
  // survive.
  const mixed = compileDsl(
    'search synth\nseed 3\nnoise(scaleX: [1, true, "2", 3]).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(mixed.chains[0].steps[0].params.scaleX, [1, 0, 0, 3])
  assert.deepEqual(mixed.diagnostics.map((diagnostic) => diagnostic.code), ['S002', 'S002'])
  // A non-finite number is still a number, so it never warns. Authored inline
  // it reaches the parameter as authored; cloned through a let it is nulled.
  const inlineNonFinite = compileDsl(
    'search synth\nseed 3\nnoise(scaleX: [1 / 0, -1 / 0, 0 / 0]).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(
    inlineNonFinite.chains[0].steps[0].params.scaleX.map((value) => String(value)),
    ['Infinity', '-Infinity', 'NaN'],
  )
  assert.deepEqual(inlineNonFinite.diagnostics, [])
  const letNonFinite = compileDsl(
    'search synth\nseed 3\nlet a = [1 / 0, -1 / 0, 0 / 0]\nnoise(scaleX: a).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(letNonFinite.chains[0].steps[0].params.scaleX, [null, null, null])
  assert.deepEqual(letNonFinite.diagnostics, [])
  // A negative zero stays a number and keeps its sign, inline and through a let.
  for (const body of ['noise(scaleX: [-0]).write(o0)', 'let a = [-0]\nnoise(scaleX: a).write(o0)']) {
    const negativeZero = compileDsl(`search synth\nseed 3\n${body}\nrender(o0)`, registry)
    assert.ok(Object.is(negativeZero.chains[0].steps[0].params.scaleX[0], -0), body)
  }
})

// A literal nested one level too deep is rejected, and a self-referential let
// naming itself inside a nested literal is a cycle, not a hang. The cycle is
// raised when the let is compiled, not when the declaration is parsed.
test('nested literal self-reference and depth overflow stay located errors', () => {
  const cycle = rejection(
    'search synth\nseed 3\nlet a = [[a]]\nnoise(scaleX: a).write(o0)\nrender(o0)',
    (text) => compileDsl(text, registry),
  )
  assert.equal(cycle.code, 'S001')
  assert.equal(cycle.line, 3)
  assert.equal(cycle.column, 11)
  // The declaration alone still parses: the cycle needs the read to resolve.
  assert.doesNotThrow(() => parseDsl('let a = [[a]]\n'))
  // One level of identifier is taken as an authored element and zeroed, so only
  // the nested form closes the cycle.
  const shallow = compileDsl('search synth\nseed 3\nlet a = [a]\nnoise(scaleX: a).write(o0)\nrender(o0)', registry)
  assert.deepEqual(shallow.chains[0].steps[0].params.scaleX, [0])
  assert.deepEqual(shallow.diagnostics.map((diagnostic) => diagnostic.code), ['S002'])
  // 512 nested brackets parse; the 513th is rejected where it is opened.
  assert.doesNotThrow(() => parseDsl(`let a = ${'['.repeat(512)}${']'.repeat(512)}`))
  const deep = rejection(`let a = ${'['.repeat(513)}${']'.repeat(513)}`)
  assert.equal(deep.code, undefined)
  assert.equal(deep.line, 1)
  assert.equal(deep.column, 521)
  assert.equal(deep.message, '<dsl>:1:521: Nesting exceeds the maximum depth of 512')
})
