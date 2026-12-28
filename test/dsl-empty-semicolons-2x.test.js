// CPU 2.x DSL: empty/whitespace-only/comment-only/semicolon-only programs must
// fail with the missing-search P004 diagnostic instead of crashing, `;` must be
// interchangeable with a newline as a statement separator, and a `;` inside a
// string literal must stay literal text.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl, createDefaultRegistry, parseDsl, tokenizeDsl } from '../src/index.js'

const registry = createDefaultRegistry()

const BASE = ['search synth', 'noise(scaleX: 2).write(o0)', 'render(o0)']
const NEWLINES = BASE.join('\n')

// Positions differ between spellings, so compare only program meaning.
const bare = (value) => JSON.parse(JSON.stringify(value, (key, item) => (key === 'loc' ? undefined : item)))
const astOf = (source) => JSON.stringify(bare(parseDsl(source)))
const irOf = (source) => JSON.stringify(bare(compileDsl(source, registry)))

const stringsOf = (source) => tokenizeDsl(source).filter((token) => token.type === 'string').map((token) => token.lexeme)

function assertMissingSearch(source) {
  assert.deepEqual(parseDsl(source).search, [], JSON.stringify(source))
  assert.throws(
    () => compileDsl(source, registry),
    (error) => {
      assert.equal(error.code, 'P004')
      assert.match(error.message, /Missing required search directive/)
      return true
    },
    JSON.stringify(source),
  )
}

test('empty and whitespace-only programs fail with P004', () => {
  for (const source of ['', ' ', '\n', '\t\r\n  \n', '\n\n\n', '\u00a0']) {
    assertMissingSearch(source)
  }
})

test('comment-only and semicolon-only programs fail with P004', () => {
  for (const source of ['// nothing\n', '/* block */', ';', ';;;', ' ; ; \n', ';\n\n;;\n']) {
    assertMissingSearch(source)
  }
})

test('leading semicolons before search parse like the plain form', () => {
  for (const source of [';;' + NEWLINES, ' ; ; ' + NEWLINES, ';\nsearch synth\nnoise(scaleX: 2).write(o0)\nrender(o0);\n']) {
    assert.equal(astOf(source), astOf(NEWLINES), JSON.stringify(source))
    assert.equal(irOf(source), irOf(NEWLINES), JSON.stringify(source))
  }
})

test('repeated and one-line semicolons between directives parse like newlines', () => {
  const variants = [
    BASE.join(';'),
    BASE.join(';;;'),
    'search synth;;;noise(scaleX: 2).write(o0);;;render(o0)',
    ';\nsearch synth;\nnoise(scaleX: 2).write(o0);\nrender(o0);\n',
  ]
  for (const source of variants) {
    assert.equal(astOf(source), astOf(NEWLINES), JSON.stringify(source))
    assert.equal(irOf(source), irOf(NEWLINES), JSON.stringify(source))
  }
})

test('trailing semicolons after render(o0) parse like a single newline', () => {
  for (const source of [NEWLINES + '\n', NEWLINES + ';', NEWLINES + ';;;\n', NEWLINES + ' ; ; ']) {
    assert.equal(astOf(source), astOf(NEWLINES), JSON.stringify(source))
    assert.equal(irOf(source), irOf(NEWLINES), JSON.stringify(source))
  }
})

test('a leading semicolon still rejects a repeated search directive', () => {
  assert.throws(
    () => parseDsl(';search synth\nsearch synth\nnoise(scaleX: 2).write(o0)'),
    (error) => {
      assert.equal(error.code, 'P004')
      assert.match(error.message, /Only one search directive/)
      return true
    },
  )
})

test('semicolons inside string literals stay literal text', () => {
  const quoted = 'search synth\nnoise(name: "a;b").write(o0)'
  const doubleQuoted = 'search synth\nnoise("x;;y").write(o0)'
  assert.deepEqual(stringsOf(quoted), ['a;b'])
  assert.deepEqual(stringsOf(doubleQuoted), ['x;;y'])
  // The literal `;` never acts as a separator, so the program still has one chain.
  assert.equal(parseDsl(quoted).chains.length, 1)
  assert.equal(parseDsl('search synth\nnoise(name: "tail;").write(o0);').chains[0].calls.length, 2)
})
