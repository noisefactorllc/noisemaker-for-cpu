// Inline `/*...*/` block comments in CPU 2.x DSL source must separate adjacent
// tokens instead of merging them, must not nest, must keep line/column accurate
// across their body, and must report an unterminated body as L003 at the opener.
// Each separation case carries a control: without the comment the same halves
// really are one lexeme, so the assertion cannot pass vacuously.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/index.js'

const tokens = (source) => tokenizeDsl(source).filter((token) => token.type !== 'eof')
const shaped = (source) => tokens(source).map((token) => `${token.type}:${token.lexeme}@${token.line}:${token.column}`)

test('a block comment separates adjacent identifiers, numbers and surface refs', () => {
  assert.deepEqual(shaped('a/*c*/b'), ['identifier:a@1:1', 'identifier:b@1:7'])
  assert.deepEqual(shaped('1/*c*/2'), ['number:1@1:1', 'number:2@1:7'])
  assert.deepEqual(shaped('o0/*c*/.write'), [
    'surface:o0@1:1',
    'punctuation:.@1:8',
    'keyword:write@1:9',
  ])

  // Controls: the same source without the comment is a single lexeme (or a
  // number continuing through the dot), so separation is what changed it.
  assert.deepEqual(shaped('ab'), ['identifier:ab@1:1'])
  assert.deepEqual(shaped('12'), ['number:12@1:1'])
  assert.deepEqual(shaped('o0.write'), ['surface:o0@1:1', 'punctuation:.@1:3', 'keyword:write@1:4'])

  // Every token still starts at the character its index points at.
  for (const source of ['a/*c*/b', '1/*c*/2', 'o0/*c*/.write']) {
    for (const token of tokens(source)) {
      assert.equal(source.slice(token.index).startsWith(token.lexeme), true, `${JSON.stringify(source)} ${token.lexeme}`)
    }
  }
})

test('block comments do not nest and close at the first */', () => {
  // The inner `*/` ends the comment; `c` is ordinary source, not comment body.
  const source = '/* a /* b */ c'
  assert.deepEqual(shaped(source), ['identifier:c@1:14'])
  assert.deepEqual(shaped('a/*/*x*/b'), ['identifier:a@1:1', 'identifier:b@1:9'])

  // Control: a nested-looking body with only one terminator runs to EOF.
  assert.throws(() => tokenizeDsl('/* a /* b c'), (error) =>
    error.code === 'L003' && error.line === 1 && error.column === 1)
})

test('a multiline block comment advances the line/column of the next token', () => {
  const source = 'a /* line1\nline2 */ b'
  const [a, b] = tokens(source)
  assert.deepEqual([a.type, a.lexeme], ['identifier', 'a'])
  assert.deepEqual([b.type, b.lexeme, b.line, b.column], ['identifier', 'b', 2, 10])
  // Position and index agree: the token really sits at its reported column.
  assert.equal(source.slice(b.index), 'b')
  assert.equal(source.split('\n')[1].indexOf('*/'), 6)
  assert.equal(source.split('\n')[1].indexOf('b'), 9)

  // Empty body and CR-free bodies behave like whitespace without shifting lines.
  assert.deepEqual(shaped('a/**/b'), ['identifier:a@1:1', 'identifier:b@1:6'])
  assert.deepEqual(shaped('a /* one */ b'), ['identifier:a@1:1', 'identifier:b@1:13'])
})

test('an unterminated block comment is L003 at the opening slash', () => {
  const source = '/* unterminated'
  assert.throws(() => tokenizeDsl(source), (error) => {
    assert.equal(error.name, 'DslError')
    assert.equal(error.code, 'L003')
    assert.equal(error.message, '<dsl>:1:1: Unterminated block comment')
    assert.deepEqual([error.line, error.column], [1, 1])
    return true
  })

  // The location is the opener even when earlier tokens, whitespace or
  // newlines precede it: the comment here closes on line 2, so the second
  // opener on line 3 is the unterminated one. A `*/` split by a newline
  // never closes the body.
  assert.throws(() => tokenizeDsl('a /* x\n*/\nb /* tail'), (error) =>
    error.code === 'L003' && error.line === 3 && error.column === 3)
  assert.throws(() => tokenizeDsl('a /* open *\n/ b'), (error) =>
    error.code === 'L003' && error.line === 1 && error.column === 3)
})
