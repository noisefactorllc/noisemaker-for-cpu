import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const compile = (body) => compileDsl(`search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`, registry)

function firstParams(body) {
  const compiled = compile(body)
  assert.deepEqual(compiled.diagnostics, [], body)
  return compiled.chains[0].steps[0].params
}

// Constant arithmetic folds in the parser, so the value position only shows the
// result; a deferred expression keeps the tree and shows where each operator bound.
function shape(node) {
  if (Array.isArray(node)) return node.map(shape)
  if (node && typeof node === 'object' && node.kind === 'binary') return [node.operator, shape(node.left), shape(node.right)]
  if (node && typeof node === 'object' && node.kind === 'unary') return [`unary ${node.operator}`, shape(node.argument)]
  return node
}

function deferred(expression, param = 'rotation', effect = 'media') {
  const value = firstParams(`let f = () => ${expression}\n${effect}(${param}: f).write(o0)`)[param]
  assert.equal(value.type, 'StateParameter', expression)
  return shape(value.expression)
}

function assertParseError(body, pattern) {
  assert.throws(
    () => compile(body),
    (error) => {
      assert.equal(error.constructor.name, 'DslError', body)
      assert.match(error.message, pattern, body)
      return true
    },
    body,
  )
}

test('value-position arithmetic binds * and / before + and -', () => {
  for (const [expression, expected] of [
    ['1 + 2 * 3', 7],
    ['2 * 3 + 4 / 2 - 1', 7],
    ['2 + 3 * 4 - 6 / 2', 11],
    ['-2 * 3 + 4', -2],
    ['-3 * -2 + -1', 5],
    ['36 / (2 * 3) + 1', 7],
  ]) {
    assert.equal(firstParams(`media(rotation: ${expression}).write(o0)`).rotation, expected, expression)
  }
})

test('parentheses override the default binding in the value position', () => {
  for (const [expression, expected] of [
    ['(1 + 2) * 3', 9],
    ['2 * (3 + 4)', 14],
    ['(2 + 3) * (4 - 1)', 15],
    ['((2)) + ((-3)) * (((4)))', -10],
    ['(1 + (2 * (3 - (4 / 2))))', 3],
    ['((8 - 3))', 5],
  ]) {
    assert.equal(firstParams(`media(rotation: ${expression}).write(o0)`).rotation, expected, expression)
  }
})

test('equal-precedence arithmetic associates left, both folded and deferred', () => {
  assert.equal(firstParams('media(rotation: 10 - 2 - 3).write(o0)').rotation, 5)
  assert.equal(firstParams('media(rotation: 8 / 2 / 2).write(o0)').rotation, 2)
  assert.deepEqual(deferred('2 - 3 + 4'), ['+', ['-', 2, 3], 4])
  assert.deepEqual(deferred('8 / 2 * 3'), ['*', ['/', 8, 2], 3])
  assert.deepEqual(deferred('10 % 4 % 3'), ['%', ['%', 10, 4], 3])
})

test('deferred expressions keep the full precedence tree', () => {
  assert.deepEqual(deferred('1 + 2 * 3'), ['+', 1, ['*', 2, 3]])
  assert.deepEqual(deferred('2 * 3 + 4 / 2 - 1'), ['-', ['+', ['*', 2, 3], ['/', 4, 2]], 1])
  assert.deepEqual(deferred('1 + 2 * 3 % 4'), ['+', 1, ['%', ['*', 2, 3], 4]])
  assert.deepEqual(deferred('1 + 1 * 2 > 3'), ['>', ['+', 1, ['*', 1, 2]], 3])
  assert.deepEqual(deferred('1 > 0'), ['>', 1, 0])
  assert.deepEqual(deferred('1 < 2 < 3'), ['<', ['<', 1, 2], 3])
  assert.deepEqual(deferred('(2 + 3) * 4'), ['*', ['+', 2, 3], 4])
  assert.deepEqual(deferred('(1 + 2) * (3 - 1)'), ['*', ['+', 1, 2], ['-', 3, 1]])
})

test('chained unary operators fold from the innermost sign outward', () => {
  for (const [expression, expected] of [
    ['--1', 1],
    ['-+1', -1],
    ['---1', -1],
    ['+-+0.5', -0.5],
    ['-+--3', -3],
    ['--(-+3)', -3],
    ['-(-(-2))', -2],
    ['-(-(-(-2)))', 2],
  ]) {
    assert.equal(firstParams(`media(rotation: ${expression}).write(o0)`).rotation, expected, expression)
  }
})

test('chained unary operators nest above the binary operators in a deferred tree', () => {
  assert.deepEqual(deferred('-+--3 * 2'), ['*', ['unary -', ['unary +', ['unary -', ['unary -', 3]]]], 2])
  assert.deepEqual(deferred('-0.5 * 2 + 1'), ['+', ['*', ['unary -', 0.5], 2], 1])
  assert.deepEqual(deferred('-2 * (3 + 4)'), ['*', ['unary -', 2], ['+', 3, 4]])
  assert.deepEqual(deferred('1 - -2 * 3'), ['-', 1, ['*', ['unary -', 2], 3]])
  assert.deepEqual(deferred('--(2 + 3) * -1'), ['*', ['unary -', ['unary -', ['+', 2, 3]]], ['unary -', 1]])
})

test('boolean negation is a literal or a comparison; a leading ! is a located lexical error', () => {
  assert.equal(firstParams('noise(wrap: true).write(o0)').wrap, true)
  assert.deepEqual(deferred('1 > 0', 'wrap', 'noise'), ['>', 1, 0])
  assertParseError('media(rotation: !true).write(o0)', /Unexpected character "!"/)
  assertParseError('media(rotation: !0).write(o0)', /Unexpected character "!"/)
  assertParseError('let f = () => !true\nnoise(wrap: f).write(o0)', /Unexpected character "!"/)
})

test('nested grouping reaches call arguments at every depth', () => {
  assert.deepEqual(firstParams('media(imageSize: vec2((1 + 1) * 2, (3 - 1) * (2 + 1))).write(o0)').imageSize, [4, 6])
  assert.deepEqual(firstParams('media(imageSize: vec2(((1 + 2)), ((3) - (1)))).write(o0)').imageSize, [3, 2])
  assert.equal(firstParams('media(rotation: (((1 + 2) * 3) - ((4 - 1) / 3))).write(o0)').rotation, 8)

  const nested = compile(
    'channelCombine(rTex: media(rotation: ((1 + 2) * 3), imageSize: vec2(((4) / 2), (--2))), ' +
    'gTex: noise(scaleX: (-(-2)) * ((3 - 1)))).write(o0)',
  )
  assert.deepEqual(nested.diagnostics, [])
  const [rTex, gTex] = nested.chains[0].steps[0].inlineChains
  assert.equal(rTex.surface, 'inline:0')
  assert.equal(rTex.chain.steps[0].params.rotation, 9)
  assert.deepEqual(rTex.chain.steps[0].params.imageSize, [2, 2])
  assert.equal(gTex.surface, 'inline:1')
  assert.equal(gTex.chain.steps[0].params.scaleX, 4)
})

test('% folds to a number in the value position while comparison operators stay outside it', () => {
  assert.equal(firstParams('media(rotation: 7 % 3).write(o0)').rotation, 1)
  for (const operator of ['<', '>', '<=', '>=', '==']) {
    assertParseError(`media(rotation: 1 ${operator} 2).write(o0)`, /Expected "\)"/)
  }
  // `!=` is refused by the lexer, before the parser can reach a comparison.
  assertParseError('media(rotation: 1 != 2).write(o0)', /Unexpected character "!"/)
})

test('malformed grouping and unary terminate as located errors, not crashes', () => {
  for (const body of [
    'media(rotation: ()).write(o0)',
    'media(rotation: -()).write(o0)',
    'media(rotation: ((1 + 2) * 3).write(o0)',
    'media(rotation: (1)(2)).write(o0)',
  ]) {
    assertParseError(body, /^<[\w.]+>:\d+:\d+: /)
  }
})
