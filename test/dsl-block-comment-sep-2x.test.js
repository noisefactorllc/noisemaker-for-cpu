// A single-line /*...*/ block comment must act as whitespace on CPU 2.x: the
// lexemes on either side stay separate tokens, never gluing into one name, and
// the following token keeps an accurate line/column.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl, createDefaultRegistry, tokenizeDsl } from '../src/index.js'

const registry = createDefaultRegistry()
const tokens = (source) => tokenizeDsl(source).filter((token) => token.type !== 'eof')
const lexemes = (source) => tokens(source).map((token) => token.lexeme)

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
