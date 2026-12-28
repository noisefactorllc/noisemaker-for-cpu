// CPU 2.x DSL comments at the edges of a statement: `//` and `/*...*/` written
// inside a multi-line argument list must act as whitespace between arguments,
// and a trailing `//` with no newline at end of input must not swallow the
// program, invent a token, or move end-of-input past the real source length.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl, createDefaultRegistry, parseDsl, tokenizeDsl } from '../src/index.js'

const registry = createDefaultRegistry()
const LIVE = (source) => tokenizeDsl(source).filter((token) => token.type !== 'eof')
const eofOf = (source) => tokenizeDsl(source).at(-1)

// `noise(...)` is the first statement of every source below, so its keyword
// arguments are what a comment either preserves or corrupts.
const argsOf = (source) => parseDsl(source).chains[0].calls[0].args
// Positions differ between the commented and plain sources, so compare only
// what the argument list means: the name/value pairs in order.
const shape = (args) => args.map((arg) => [arg.name, arg.value])

const PLAIN = 'search synth\nnoise(scaleX: 2, scaleY: 3, octaves: 4).write(o0)'

test('line comments inside a multi-line argument list are whitespace', () => {
  const commented = [
    'search synth',
    'noise( // open, nothing after the paren',
    '  scaleX: 2, // first',
    '  scaleY: 3, // second',
    '  octaves: 4, // last, then a trailing comma',
    '  // before the close paren',
    ').write(o0)',
    'render(o0)',
  ].join('\n')

  assert.deepEqual(shape(argsOf(commented)), shape(argsOf(PLAIN)))
  // The comments sit between tokens, so no lexeme holds comment text.
  for (const token of LIVE(commented)) {
    assert.ok(!token.lexeme.includes('//'), token.lexeme)
    assert.ok(!['first', 'second', 'open', 'nothing'].includes(token.lexeme), token.lexeme)
  }
  // Each argument name was reached across a comment.
  for (const name of ['scaleX', 'scaleY', 'octaves']) {
    const token = LIVE(commented).find((candidate) => candidate.lexeme === name)
    assert.equal(Object.hasOwn(token, 'commentBefore'), true, name)
  }
})

test('block comments inside a multi-line argument list are whitespace', () => {
  const commented = [
    'search synth',
    'noise(/* before the name */ scaleX: 2,',
    '  scaleY: /* one line */ 3,',
    '  octaves: /* spans',
    '     lines */ 4 /* before the close paren */).write(o0)',
    'render(o0)',
  ].join('\n')

  assert.deepEqual(shape(argsOf(commented)), shape(argsOf(PLAIN)))
  const commentedBlock = LIVE(commented)
  assert.equal(commentedBlock.find((token) => token.lexeme === '3').line, 3)
  assert.equal(commentedBlock.find((token) => token.lexeme === '4').line, 5)
  // A block comment legally spans lines, so tokens after it keep real positions:
  // the close paren's column is its distance from the last newline in the source.
  const close = commentedBlock.find((token) => token.lexeme === ')')
  const before = commented.slice(0, commented.indexOf(').write'))
  assert.deepEqual(
    [close.line, close.column],
    [before.split('\n').length, before.length - before.lastIndexOf('\n')],
  )
  assert.equal(Object.hasOwn(close, 'commentBefore'), true)
})

test('a comment inside an argument list compiles to the same parameters', () => {
  const withComments = [
    'search synth',
    'noise(',
    '  scaleX: 2, // x',
    '  scaleY: /* y */ 3,',
    '  octaves: 4, // o',
    ').write(o0)',
    'render(o0)',
  ].join('\n')
  const params = (source) => compileDsl(source, registry).chains[0].steps[0].params
  assert.deepEqual(params(withComments), params(PLAIN))
  assert.deepEqual(params(withComments).octaves, 4)
})

test('a comment keeps lexemes separate inside an argument list', () => {
  // No comment text leaks into a lexeme and no two neighbours fuse: the value
  // either side of the comment stays its own token, which is why the malformed
  // list below is rejected rather than read as one argument.
  assert.deepEqual(
    LIVE('noise(scaleX: 2/*c*/3)').map((token) => token.lexeme),
    ['noise', '(', 'scaleX', ':', '2', '3', ')'],
  )
  assert.deepEqual(
    LIVE('noise(sca/*c*/leX: 2)').map((token) => token.lexeme),
    ['noise', '(', 'sca', 'leX', ':', '2', ')'],
  )
  // The control: those same halves with a space instead of a comment lex the
  // same way, so the separation above is the comment acting as whitespace.
  assert.deepEqual(
    LIVE('noise(sca leX: 2)').map((token) => token.lexeme),
    LIVE('noise(sca/*c*/leX: 2)').map((token) => token.lexeme),
  )
  for (const source of [
    'search synth\nnoise(sca/*c*/leX: 2).write(o0)',
    'search synth\nnoise(scaleX: 2/*c*/3).write(o0)',
  ]) {
    assert.throws(() => parseDsl(source), { name: 'DslError' }, source)
  }
})

test('a trailing line comment before EOF without a newline ends the program', () => {
  const body = 'search synth\nnoise().write(o0)\nrender(o0)'
  const noNewline = `${body} // trailing comment`
  const withNewline = `${noNewline}\n`

  const ast = parseDsl(noNewline)
  assert.equal(ast.render.kind, 'surface')
  assert.equal(ast.render.name, 'o0')
  assert.deepEqual(ast.chains.length, 1)

  // Nothing after the comment becomes a token, and end-of-input sits exactly at
  // the end of the source instead of past it or inside the comment.
  const live = LIVE(noNewline)
  assert.equal(live.at(-1).lexeme, ')')
  assert.equal(live.at(-1).line, 3)
  assert.ok(!live.some((token) => token.lexeme === 'trailing'), 'comment text tokenized')
  const eof = eofOf(noNewline)
  assert.equal(eof.type, 'eof')
  assert.equal(eof.index, noNewline.length)
  assert.equal(eof.line, 3)
  assert.equal(eof.column, noNewline.length - noNewline.lastIndexOf('\n'))

  // The same program with a closing newline parses to the same statement shape.
  assert.deepEqual(parseDsl(withNewline).chains, parseDsl(noNewline).chains)
  assert.deepEqual(parseDsl(withNewline).render, parseDsl(noNewline).render)
})

test('a trailing line comment after other statements keeps their values', () => {
  const binding = parseDsl('search synth\nlet x = 2 // tail, no newline').bindings[0]
  assert.equal(binding.value, 2)
  assert.equal(binding.name, 'x')

  const args = argsOf('search synth\nnoise(scaleX: 7) // tail, no newline')
  assert.equal(args[0].name, 'scaleX')
  assert.equal(args[0].value, 7)

  // A lone `// line` with no newline at all is a program with no statements.
  const empty = parseDsl('search synth\n// nothing follows')
  assert.deepEqual(empty.chains, [])

  // A `\r` alone also ends the line comment, so it cannot swallow the rest.
  const cr = parseDsl('search synth\nnoise().write(o0)\nrender(o0) // tail\r')
  assert.equal(cr.render.name, 'o0')
})

test('a block comment at EOF without a newline is allowed, unterminated is not', () => {
  const closed = parseDsl('search synth\nnoise().write(o0)\nrender(o0) /* tail */')
  assert.equal(closed.render.name, 'o0')
  assert.equal(eofOf('search synth\nnoise().write(o0)\nrender(o0) /* tail */').index,
    'search synth\nnoise().write(o0)\nrender(o0) /* tail */'.length)

  for (const source of [
    'search synth\nnoise().write(o0)\nrender(o0) /* tail',
    'search synth\nnoise(scaleX: 2 /* tail',
  ]) {
    assert.throws(() => parseDsl(source), (error) => {
      assert.equal(error.name, 'DslError', source)
      assert.match(error.message, /: Unterminated block comment$/, source)
      return true
    })
  }
})

test('a comment at EOF does not hide a truncated argument list', () => {
  // A value still owed after `scaleX:` is reported as a missing value.
  assert.throws(() => parseDsl('search synth\nnoise(scaleX: 2, // tail'), (error) => {
    assert.equal(error.name, 'DslError')
    assert.match(error.message, /^<[^>]+>:\d+:\d+: Expected DSL value$/)
    return true
  })
  // A value written before the comment leaves only the close paren owed.
  assert.throws(() => parseDsl('search synth\nnoise(scaleX: 2 // tail'), (error) => {
    assert.equal(error.name, 'DslError')
    assert.equal(error.message, '<dsl>:2:24: Expected ")"')
    return true
  })
})
