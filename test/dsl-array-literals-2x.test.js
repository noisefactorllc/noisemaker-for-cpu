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

function rejection(source) {
  const started = Date.now()
  try {
    parseDsl(source)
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

test('an empty slot between commas is a located parse error', () => {
  for (const [literal, column] of [['[,]', 10], ['[,1]', 10], ['[1,,2]', 12], ['[1,,]', 12]]) {
    const error = rejection(`let a = ${literal}`)
    assert.equal(error.line, 1, literal)
    assert.equal(error.column, column, literal)
    assert.match(error.message, /: Expected DSL value$/, literal)
  }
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
  assert.equal(rejection('let a = [1, 2]]').message, '<dsl>:1:15: Expected effect or IO function name')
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
