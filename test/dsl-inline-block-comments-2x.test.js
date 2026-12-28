// Inline /* ... */ comments must behave like whitespace in CPU 2.x source:
// they separate neighbouring lexemes without merging them, they may sit in
// every position whitespace may sit, they close at the first `*/`, and a stray
// `*/` fails the same way a stray `*` `/` pair does.
import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError, compileDsl, createDefaultRegistry, tokenizeDsl } from '../src/index.js'

const registry = createDefaultRegistry()
const lexemes = (source) => tokenizeDsl(source)
  .filter((token) => token.type !== 'eof')
  .map((token) => token.lexeme)
const errorOf = (source) => {
  try {
    compileDsl(source, registry)
    return null
  } catch (error) {
    return error
  }
}
// Absolute indexes and columns legitimately move when a comment is inserted;
// everything else in the compiled result must not.
const shape = (value) => JSON.stringify(value, (key, inner) =>
  key === 'index' || key === 'loc' || key === 'column' || key === 'line' ? undefined : inner)

test('inline block comments keep adjacent lexemes as separate tokens', () => {
  assert.deepEqual(lexemes('search/*c*/synth'), ['search', 'synth'])
  assert.deepEqual(lexemes('let/*c*/a/*c*/=/*c*/1'), ['let', 'a', '=', '1'])
  assert.deepEqual(lexemes('noise(/*c*/scaleX/*c*/:/*c*/2/*c*/)'), ['noise', '(', 'scaleX', ':', '2', ')'])
  assert.deepEqual(lexemes('1/*c*/+/*c*/2'), ['1', '+', '2'])
  assert.deepEqual(lexemes('search/*c*/synth/*c*/,/*c*/filter'), ['search', 'synth', ',', 'filter'])
  // Numbers must not fuse, and a fraction must not become a member access.
  assert.deepEqual(lexemes('2/*c*/3'), ['2', '3'])
  assert.deepEqual(lexemes('12/*c*/.5'), ['12', '.5'])

  // Control: untouched, the same halves really are single lexemes.
  assert.deepEqual(lexemes('searchsynth'), ['searchsynth'])
  assert.deepEqual(lexemes('leta=1'), ['leta', '=', '1'])
  assert.deepEqual(lexemes('23'), ['23'])
  assert.deepEqual(lexemes('12.5'), ['12.5'])

  // A comment is trivia, not text: it never appears inside a string token.
  assert.deepEqual(lexemes('"x/*c*/y"'), ['x/*c*/y'])
  assert.deepEqual(lexemes("'a/*c*/b'"), ['a/*c*/b'])
})

test('comment bodies are inert and empty comments are still separators', () => {
  // Quotes, stars, and slashes inside the body are not source tokens.
  assert.deepEqual(lexemes('1 /* " */ 2'), ['1', '2'])
  assert.deepEqual(lexemes('1 /* * / */ 2'), ['1', '2'])
  assert.deepEqual(lexemes("noise(/* don't */2)"), ['noise', '(', '2', ')'])
  // An empty comment separates exactly like a non-empty one.
  assert.deepEqual(lexemes('/**/1'), ['1'])
  assert.deepEqual(lexemes('1/**/'), ['1'])
  assert.deepEqual(lexemes('a/**/b'), ['a', 'b'])

  // A body may span lines; the token after it keeps an accurate position.
  const source = '1 /* a\nb */ 2'
  const [, two] = tokenizeDsl(source).filter((token) => token.type !== 'eof')
  assert.deepEqual([two.line, two.column], [2, 6])
  assert.equal(source.slice(two.index), '2')
})

test('a comment is legal before a keyword argument colon and around chain dots', () => {
  assert.deepEqual(lexemes('noise(scaleX/*c*/: 2)'), ['noise', '(', 'scaleX', ':', '2', ')'])
  assert.deepEqual(lexemes('noise()/*c*/./*c*/write(o0)'), ['noise', '(', ')', '.', 'write', '(', 'o0', ')'])

  const program = (gap) => [
    `search${gap}synth,${gap}filter`,
    `noise(scaleX${gap}:${gap}2)${gap}.${gap}bloom()${gap}.${gap}write(o0)`,
    `render(o0)`,
  ].join('\n')
  const spaced = compileDsl(program(' '), registry)
  const commented = compileDsl(program('/*c*/'), registry)

  assert.deepEqual(commented.diagnostics, spaced.diagnostics)
  assert.equal(shape(commented), shape(spaced))
  // Something actually compiled, so the equality above is not empty.
  assert.ok(spaced.chains.flatMap((chain) => chain.steps).length > 0)
  assert.deepEqual(
    commented.chains.flatMap((chain) => chain.steps).map((step) => step.op ?? step.name),
    spaced.chains.flatMap((chain) => chain.steps).map((step) => step.op ?? step.name),
  )
})

test('block comments are not nested and close at the first */', () => {
  const source = 'noise/* a /* b */scaleX/2'
  assert.deepEqual(lexemes('/* a /* b */ 1'), ['1'])
  // The outer comment ended at the first `*/`; the rest is ordinary source.
  const tokens = tokenizeDsl(source).filter((token) => token.type !== 'eof')
  assert.deepEqual(tokens.map((token) => token.lexeme), ['noise', 'scaleX', '/', '2'])
  assert.equal(source.slice(tokens[1].index), 'scaleX/2')
  assert.equal(tokenizeDsl('/* x */ /* y */').length, 1)
  // `/*/` never closes an empty comment: the inner `*/` at index 1 is what ends
  // the body, and `/* /* */` reaches the same first `*/`.
  assert.deepEqual(lexemes('/*/x*/ 1'), ['1'])
  assert.deepEqual(lexemes('/* /* */ 1'), ['1'])
})

test('a stray */ fails deterministically instead of being swallowed', () => {
  const stray = errorOf('*/ 1')
  assert.ok(stray instanceof DslError)
  assert.equal(stray.name, 'DslError')
  assert.match(stray.message, /^<[^>]+>:\d+:\d+: Expected effect or IO function name$/)
  // Same source, same error: nothing depends on prior lexer state.
  assert.equal(errorOf('*/ 1').message, stray.message)
  // The failure is a compile-time error at the same line and column each time.
  assert.deepEqual([errorOf('*/ 1').line, errorOf('*/ 1').column], [stray.line, stray.column])

  // Outside a comment it is just an operator and punctuation pair, and inside
  // a line it reaches the parser as a syntax error.
  assert.deepEqual(lexemes('1 */ 2'), ['1', '*', '/', '2'])
  assert.ok(errorOf('let a = 1 */') instanceof DslError)
  // A stray `*/` between any two lexemes is still a plain `*` `/` pair, never
  // accepted as a comment terminator.
  assert.deepEqual(lexemes('a*/b'), ['a', '*', '/', 'b'])
  assert.ok(errorOf('search */ synth') instanceof DslError)

  // An unterminated open comment is a lexer error with a location.
  assert.throws(() => tokenizeDsl('1 /* open'), (error) =>
    error instanceof DslError && /Unterminated block comment/.test(error.message) &&
    error.line === 1 && error.column === 3)
})
