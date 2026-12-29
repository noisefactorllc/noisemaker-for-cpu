// Numeric literal boundaries in the 2.x DSL lexer, mirroring the canonical
// lexer (noisemaker-2.x shaders/src/lang/lexer.js) exactly:
//   - integers, leading-zero integers, decimals and leading-dot decimals are one
//     NUMBER token;
//   - a '.' with no following digit is never absorbed, so `12.` is NUMBER + DOT;
//   - a second '.' that is followed by a digit starts a *new* NUMBER, so `1.2.3`
//     is NUMBER(`1.2`) + NUMBER(`.3`);
//   - scientific notation, hex prefixes and numeric underscores are not in the
//     number grammar, so the exponent/prefix/suffix is lexed as an identifier
//     (or split further on '-').
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'

const shape = (source) => tokenizeDsl(source).map(({ type, lexeme }) => [type, lexeme])

// [lexeme, line, column, value] for every non-eof token, to pin exact positions.
const positions = (source) =>
  tokenizeDsl(source)
    .filter((token) => token.type !== 'eof')
    .map(({ type, lexeme, line, column, value }) => [type, lexeme, line, column, value])

test('integers, leading-zero integers and decimals are single NUMBER tokens', () => {
  assert.deepEqual(shape('0'), [['number', '0'], ['eof', '']])
  assert.deepEqual(shape('42'), [['number', '42'], ['eof', '']])
  assert.deepEqual(shape('00'), [['number', '00'], ['eof', '']])
  assert.deepEqual(shape('007'), [['number', '007'], ['eof', '']])
  assert.deepEqual(shape('3.14'), [['number', '3.14'], ['eof', '']])
  assert.deepEqual(shape('.5'), [['number', '.5'], ['eof', '']])
})

test('leading-zero forms keep their spelling but carry their numeric value', () => {
  assert.deepEqual(positions('007'), [['number', '007', 1, 1, 7]])
  assert.deepEqual(positions('00'), [['number', '00', 1, 1, 0]])
  // Adjacent numbers only split on whitespace, never on a leading zero.
  assert.deepEqual(shape('007 00'), [['number', '007'], ['number', '00'], ['eof', '']])
})

test('leading-dot decimals keep an accurate line/column', () => {
  assert.deepEqual(positions('\n  .5'), [['number', '.5', 2, 3, 0.5]])
  // A '.' directly after an identifier still starts a number at its own column.
  assert.deepEqual(positions('a.5'), [
    ['identifier', 'a', 1, 1, undefined],
    ['number', '.5', 1, 2, 0.5],
  ])
})

test('a trailing dot without a following digit splits into NUMBER + DOT', () => {
  assert.deepEqual(shape('12.'), [['number', '12'], ['punctuation', '.'], ['eof', '']])
  assert.deepEqual(shape('0.'), [['number', '0'], ['punctuation', '.'], ['eof', '']])
  assert.deepEqual(positions('12.'), [
    ['number', '12', 1, 1, 12],
    ['punctuation', '.', 1, 3, undefined],
  ])
  // ... and the dot belongs to whatever chain follows, not to the number.
  assert.deepEqual(positions('render b 12.'), [
    ['keyword', 'render', 1, 1, undefined],
    ['identifier', 'b', 1, 8, undefined],
    ['number', '12', 1, 10, 12],
    ['punctuation', '.', 1, 12, undefined],
  ])
})

test('chained dots split into NUMBER + NUMBER, with a trailing DOT if written', () => {
  assert.deepEqual(shape('1.2.3'), [['number', '1.2'], ['number', '.3'], ['eof', '']])
  assert.deepEqual(positions('1.2.3'), [
    ['number', '1.2', 1, 1, 1.2],
    ['number', '.3', 1, 4, 0.3],
  ])
  assert.deepEqual(shape('1.2.3.'), [
    ['number', '1.2'], ['number', '.3'], ['punctuation', '.'], ['eof', ''],
  ])
  assert.deepEqual(positions('5.'), [
    ['number', '5', 1, 1, 5],
    ['punctuation', '.', 1, 2, undefined],
  ])
  // A doubled dot lexes as NUMBER + DOT + NUMBER, not as one number.
  assert.deepEqual(shape('1..3'), [['number', '1'], ['punctuation', '.'], ['number', '.3'], ['eof', '']])
})

test('scientific notation is not a number: the exponent becomes an identifier', () => {
  assert.deepEqual(shape('1e5'), [['number', '1'], ['identifier', 'e5'], ['eof', '']])
  assert.deepEqual(positions('1e5'), [
    ['number', '1', 1, 1, 1],
    ['identifier', 'e5', 1, 2, undefined],
  ])
  // Uppercase exponent plus a signed exponent digit run splits further on '-'.
  assert.deepEqual(shape('1E-3'), [
    ['number', '1'], ['identifier', 'E'], ['operator', '-'], ['number', '3'], ['eof', ''],
  ])
  assert.deepEqual(positions('1E-3'), [
    ['number', '1', 1, 1, 1],
    ['identifier', 'E', 1, 2, undefined],
    ['operator', '-', 1, 3, undefined],
    ['number', '3', 1, 4, 3],
  ])
  // A decimal mantissa still stops at the 'e'.
  assert.deepEqual(shape('2.5e10'), [['number', '2.5'], ['identifier', 'e10'], ['eof', '']])
})

test('hex prefixes and numeric underscores are not part of the number grammar', () => {
  assert.deepEqual(shape('0x10'), [['number', '0'], ['identifier', 'x10'], ['eof', '']])
  assert.deepEqual(positions('0x10'), [
    ['number', '0', 1, 1, 0],
    ['identifier', 'x10', 1, 2, undefined],
  ])
  assert.deepEqual(shape('1_000'), [['number', '1'], ['identifier', '_000'], ['eof', '']])
  assert.deepEqual(positions('1_000'), [
    ['number', '1', 1, 1, 1],
    ['identifier', '_000', 1, 2, undefined],
  ])
  // `0b101` / `0o7` behave the same way: only the leading `0` is a number.
  assert.deepEqual(shape('0b101'), [['number', '0'], ['identifier', 'b101'], ['eof', '']])
})

test('every split lexeme reproduces the source and EOF sits past the last token', () => {
  const sources = ['0', '42', '00', '007', '3.14', '.5', '12.', '0.', '1.2.3', '1.2.3.', '1e5', '1E-3', '0x10', '1_000']
  for (const source of sources) {
    const tokens = tokenizeDsl(source)
    assert.equal(tokens.map((token) => token.lexeme).join(''), source, source)
    const eof = tokens.at(-1)
    assert.equal(eof.type, 'eof', source)
    assert.equal(eof.line, 1, source)
    assert.equal(eof.column, source.length + 1, source)
    // A NUMBER lexeme always matches the canonical number grammar.
    for (const token of tokens) {
      if (token.type === 'number') assert.match(token.lexeme, /^(\d+(\.\d+)?|\.\d+)$/, source)
    }
  }
})

test('numeric boundaries survive inside a statement instead of merging tokens', () => {
  assert.deepEqual(shape('let a = .5\nrender b 12.'), [
    ['keyword', 'let'], ['identifier', 'a'], ['punctuation', '='], ['number', '.5'],
    ['keyword', 'render'], ['identifier', 'b'], ['number', '12'], ['punctuation', '.'],
    ['eof', ''],
  ])
})
