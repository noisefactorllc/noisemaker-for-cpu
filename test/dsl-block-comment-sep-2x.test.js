// A single-line /*...*/ block comment must act as whitespace on CPU 2.x: the
// lexemes on either side stay separate tokens, never gluing into one name, and
// the following token keeps an accurate line/column.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl, createDefaultRegistry, tokenizeDsl } from '../src/index.js'

const registry = createDefaultRegistry()
const tokens = (source) => tokenizeDsl(source).filter((token) => token.type !== 'eof')
const lexemes = (source) => tokens(source).map((token) => token.lexeme)
const errorOf = (source) => {
  try {
    compileDsl(source, registry)
  } catch (error) {
    return error
  }
  assert.fail(`expected ${JSON.stringify(source)} to be rejected`)
}

test('a block comment separates adjacent words', () => {
  assert.deepEqual(lexemes('search/*c*/synth'), ['search', 'synth'])
  assert.deepEqual(lexemes('let/*c*/x=noise()'), ['let', 'x', '=', 'noise', '(', ')'])
  assert.deepEqual(lexemes('noise(scale:/*c*/2)'), ['noise', '(', 'scale', ':', '2', ')'])

  // Control: without the comment those halves really are one lexeme, so the
  // separation above is not vacuous.
  assert.deepEqual(lexemes('searchsynth'), ['searchsynth'])
  assert.deepEqual(lexemes('letx=noise()'), ['letx', '=', 'noise', '(', ')'])
})

test('line and column of later tokens stay consistent with the source index', () => {
  const source = 'search/*c*/synth\nlet/*c*/x=noise(scale:/*c*/2)'
  for (const token of tokens(source)) {
    const before = source.slice(0, token.index)
    assert.equal(token.line, before.split('\n').length, `${token.lexeme} line`)
    assert.equal(token.column, token.index - before.lastIndexOf('\n'), `${token.lexeme} column`)
    assert.equal(source.slice(token.index).startsWith(token.lexeme), true, `${token.lexeme} at index`)
  }
  const [, synth] = tokens('search/*c*/synth')
  assert.deepEqual([synth.line, synth.column], [1, 12])
})

test('a commented line parses and compiles the same as the spaced line', () => {
  const source = (gap) => [
    `search${gap}synth,${gap}filter`,
    `let${gap}x=noise(scaleX:${gap}2)`,
    `noise()${gap}.bloom()${gap}.write(o0)`,
    `render(o0)`,
  ].join('\n')
  const compiled = (gap) => compileDsl(source(gap), registry)
  // The commented source is longer, so absolute indexes and columns differ;
  // drop positions and check the shapes plus the line numbers, which a
  // single-line comment must not shift.
  const withoutPosition = (value) => {
    if (Array.isArray(value)) return value.map(withoutPosition)
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value)
        .filter(([key]) => key !== 'index' && key !== 'loc')
        .map(([key, inner]) => [key, withoutPosition(inner)]))
    }
    return value
  }
  const lines = (value, out = []) => {
    if (Array.isArray(value)) value.forEach((inner) => lines(inner, out))
    else if (value && typeof value === 'object') {
      if (typeof value.loc?.line === 'number') out.push(value.loc.line)
      Object.values(value).forEach((inner) => lines(inner, out))
    }
    return out
  }

  const spaced = compiled(' ')
  const commented = compiled('/*c*/')
  assert.deepEqual(commented.diagnostics, spaced.diagnostics)
  assert.deepEqual(withoutPosition(commented.ast), withoutPosition(spaced.ast))
  assert.deepEqual(lines(commented.ast), lines(spaced.ast))
  assert.deepEqual(commented.stepStateKeys, spaced.stepStateKeys)
  assert.deepEqual(
    commented.chains.flatMap((chain) => chain.steps).map((step) => step.op ?? step.name),
    spaced.chains.flatMap((chain) => chain.steps).map((step) => step.op ?? step.name),
  )
})

test('an empty or multi-line block comment is still a separator', () => {
  // `/**/` and `/***/` are the shortest forms: the closer shares its `*` with
  // the opener's tail, so a naive scanner misses it and glues the halves.
  assert.deepEqual(lexemes('a/**/b'), ['a', 'b'])
  assert.deepEqual(lexemes('a/***/b'), ['a', 'b'])
  assert.deepEqual(lexemes('ab'), ['ab'])

  // A separator that spans lines must still keep both words apart and leave the
  // token after it on the line its own characters are on.
  assert.deepEqual(lexemes('search/*a\nb\nc*/synth'), ['search', 'synth'])
  const [, synth] = tokens('search/*a\nb\nc*/synth')
  assert.deepEqual([synth.line, synth.column, synth.index], [3, 4, 15])

  // A source that holds nothing but a comment has no lexemes, and a leading
  // comment does not fold itself onto the end of the token stream.
  assert.deepEqual(tokens('/**/'), [])
  assert.deepEqual(Object.hasOwn(tokenizeDsl('/**/').at(-1), 'commentBefore'), false)
})

test('a block comment inside a literal or a line comment is plain text', () => {
  assert.deepEqual(lexemes('let x = "a/*b*/c"'), ['let', 'x', '=', 'a/*b*/c'])
  assert.deepEqual(tokens('""" /*c*/ """').map((token) => token.value), [' /*c*/ '])
  // The line comment wins: its `//` runs to the newline, so the block opener
  // inside it never opens a comment that the next line would close.
  assert.deepEqual(lexemes('a//*c*/b\nc'), ['a', 'c'])
})

test('an unterminated block comment is reported where it opened', () => {
  // L003 marks the opening `/*`, the way L002 marks an unterminated string —
  // not the end of input and not the line the source stopped on.
  for (const [source, column] of [['a/*', 2], ['a/*x', 2], ['a/*\n\n', 2], ['/*/ x', 1]]) {
    const error = errorOf(source)
    assert.equal(error.code, 'L003', source)
    assert.deepEqual([error.line, error.column], [1, column], source)
  }
})

test('a comment marks the token it precedes, and only that token', () => {
  const marked = (source) => tokens(source).map((token) => Object.hasOwn(token, 'commentBefore'))
  assert.deepEqual(marked('a/*c*/b'), [false, true])
  assert.deepEqual(marked('a/**/b'), [false, true])
  assert.deepEqual(marked('a/*x*/ /*y*/b'), [false, true])
  // A trailing comment attaches to nothing, so the token stream ends clean and
  // the source stays compilable.
  assert.deepEqual(marked('render(o0)/*c*/'), [false, false, false, false])
  assert.deepEqual(compileDsl('search/*c*/synth\nlet/*c*/x=1\nrender(o0)', registry).diagnostics, [])
})

test('a block comment does not open, close, or empty an arrow body', () => {
  // The body scan ends at the first top-level `,`; a comma inside a comment is
  // not one, so the body keeps running to the real comma.
  const comma = 'f(() => 1/*,*/,2)'
  assert.equal(tokenizeDsl(comma).find((token) => token.lexeme === '=>').bodyEnd, comma.lastIndexOf(','))
  // Same for a `)` or `,` that a multi-line comment hides from the scan.
  assert.deepEqual(lexemes('f(() => /*)*/1)'), ['f', '(', '(', ')', '=>', '1', ')'])
  assert.deepEqual(lexemes('f(() => 1/*\n,*/+2)'), ['f', '(', '(', ')', '=>', '1', '+', '2', ')'])
  // A comment is not a body: it leaves nothing for the scalar function to hold.
  assert.equal(errorOf('() => /*c*/').code, 'L001')
})

test('a comment before the binding name is accepted, before the others is not', () => {
  assert.deepEqual(compileDsl('search synth\nlet/*c*/x=1\nrender(o0)', registry).diagnostics, [])
  for (const source of ['search synth\nlet x/*c*/=1\nrender(o0)', 'search synth\nlet x=/*c*/1\nrender(o0)']) {
    assert.equal(errorOf(source).code, 'P001', source)
  }
})

test('tokenizing the same commented source twice gives the same tokens', () => {
  const source = 'search/*c*/synth\nlet/*c*/x=noise(scale:/*c*/2)\nrender(o0)'
  assert.equal(JSON.stringify(tokenizeDsl(source)), JSON.stringify(tokenizeDsl(source)))
})
