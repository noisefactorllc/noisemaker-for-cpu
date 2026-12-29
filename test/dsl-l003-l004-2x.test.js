// L003 (unterminated block comment) and L004 (out-of-range output reference)
// in the CPU 2.x DSL lexer/parser, mirroring canonical noisemaker 2.x
// shaders/src/lang/lexer.js: `/* ... */` advances line/column across newlines,
// an unclosed `/*` reports L003 at its opener with the span running to EOF, and
// `o0`..`o7` alone are output references while `o8`+ raises L004 unless the
// reference continues an identifier or follows a `.` member dot.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'

const lexemes = (source) => tokenizeDsl(source).map((token) => `${token.type}:${token.lexeme}`)

const caught = (source) => {
  try {
    parseDsl(source)
  } catch (error) {
    return error
  }
  return assert.fail(`expected a diagnostic for ${JSON.stringify(source)}`)
}

// A relative position (line, column) must agree with the source index, so the
// check does not lean on the lexer's own counters.
const positionAt = (source, index) => {
  const before = source.slice(0, index)
  return [before.split('\n').length, index - before.lastIndexOf('\n')]
}

test('L003 spans from the opening /* to EOF, at the opener', () => {
  for (const source of [
    '/*',
    '/* tail text',
    '1 /* open',
    'x\n  /* a\nbb',
    'search synth\nnoise()\n  /* open\n more *',
    '/* c *',
  ]) {
    const error = caught(source)
    const openerIndex = source.indexOf('/*')
    const [line, column] = positionAt(source, openerIndex)
    const label = JSON.stringify(source)
    assert.equal(error.name, 'DslError', label)
    assert.ok(error instanceof SyntaxError, label)
    assert.equal(error.code, 'L003', label)
    assert.equal(error.line, line, label)
    assert.equal(error.column, column, label)
    assert.equal(error.message, `<dsl>:${line}:${column}: Unterminated block comment`, label)
    assert.equal(source.slice(openerIndex, openerIndex + 2), '/*', `${label}: opener`)
    // Nothing was emitted: the throw replaces the token stream.
    assert.throws(() => tokenizeDsl(source), (inner) => inner.code === 'L003', label)
  }
})

test('a closed block comment advances line and column over its newlines', () => {
  const source = '/* one\ntwo\nthree */ solid().write(o0)\nrender(o0)'
  const tokens = tokenizeDsl(source).filter((token) => token.type !== 'eof')
  for (const token of tokens) {
    assert.deepEqual([token.line, token.column], positionAt(source, token.index), token.lexeme)
  }
  const solid = tokens[0]
  assert.deepEqual([solid.lexeme, solid.line, solid.column], ['solid', 3, 10])

  // A comment that ends on the same line it opened leaves the column shifted by
  // its width, and one spanning a blank line keeps the count.
  assert.deepEqual(lexemes('/* a\n\nb */ let x = 1'), ['keyword:let', 'identifier:x', 'punctuation:=', 'number:1', 'eof:'])
  assert.deepEqual(lexemes('a /*\n*/ b'), ['identifier:a', 'identifier:b', 'eof:'])
})

test('only a real, unclosed /* is L003', () => {
  // `/*` inside a line comment or a string is ordinary text.
  assert.deepEqual(lexemes('// /*\nnoise()'), ['identifier:noise', 'punctuation:(', 'punctuation:)', 'eof:'])
  assert.deepEqual(lexemes('let s = "/*"'), ['keyword:let', 'identifier:s', 'punctuation:=', 'string:/*', 'eof:'])
  // A later `*/` closes an earlier opener; `/*/` alone is still unterminated.
  assert.deepEqual(lexemes('/* /* */ noise()'), ['identifier:noise', 'punctuation:(', 'punctuation:)', 'eof:'])
  assert.equal(caught('/*/').code, 'L003')
  assert.equal(caught('x /* a */\ny /* b').code, 'L003')
})

test('o0..o7 lex as output references, o8+ lex as references too', () => {
  for (let index = 0; index <= 7; index += 1) {
    assert.deepEqual(lexemes(`o${index}`), [`surface:o${index}`, 'eof:'], `o${index}`)
  }
  for (const word of ['o8', 'o9', 'o10', 'o99', 'o08']) {
    assert.deepEqual(lexemes(word), [`surface:${word}`, 'eof:'], word)
  }
})

test('out-of-range references raise L004 at the reference', () => {
  for (const [word, column] of [['o8', 15], ['o9', 15], ['o10', 15], ['o99', 15]]) {
    const source = `search synth\nsolid().write(${word})`
    const error = caught(source)
    assert.equal(error.code, 'L004', word)
    assert.deepEqual([error.line, error.column], [2, column], `${word}: ${error.message}`)
    assert.equal(error.message, `<dsl>:2:${column}: Surface reference must be o0 through o7`, word)
  }
  // Value positions other than a write() target still report the reference.
  for (const [source, line, column] of [
    ['search synth\nlet p = o8', 2, 9],
    ['search synth\nlet p = [o0, o10]', 2, 14],
    ['search synth\nnoise(o8: 1)', 2, 7],
    ['search synth\nlet p = o0\nlet q = o99', 3, 9],
  ]) {
    const error = caught(source)
    assert.equal(error.code, 'L004', source)
    assert.deepEqual([error.line, error.column], [line, column], `${source}: ${error.message}`)
  }
  // Padded in-range references stay in range; only the value is out of range.
  assert.doesNotThrow(() => parseDsl('search synth\nlet p = o00\nsolid().write(o07)'))
  assert.equal(caught('search synth\nsolid().write(o08)').code, 'L004')
})

test('identifier-continuing names and member segments never raise L004', () => {
  for (const word of ['o8x', 'o10_foo', 'o8_custom', 'o99_']) {
    assert.deepEqual(lexemes(word), [`identifier:${word}`, 'eof:'], word)
    assert.doesNotThrow(() => parseDsl(`search synth\nlet p = ${word}`), word)
  }
  // A member dot keeps the reference a member name, comments between the dot
  // and the name included.
  for (const source of [
    'search synth\nlet p = noise.o8',
    'search synth\nlet p = noise./*c*/o8',
    'search synth\nlet p = noise . /*c*/ o8',
    'search synth\nnoise().blendMode(blendTex: noise.o10)',
    'search synth\nlet p = noise. /*x\ny*/ o8',
    'search synth\nlet p = noise.//c\no8',
    'search synth\nlet p = noise\n. o8',
    'search synth\nsolid().write(noise.o8)',
    'search synth\nsolid().write(/*c*/noise.o8)',
    'search synth\nlet p = noise.o8\nlet q = noise.o9\nsolid().write(o0)',
  ]) {
    assert.doesNotThrow(() => {
      const ast = parseDsl(source)
      assert.equal(JSON.stringify(ast).includes('L004'), false, source)
    }, source)
  }
  // Without the dot the same reference is out of range again, so the member
  // case is not vacuous.
  const detached = caught('search synth\nnoise(scaleX: /*c*/ o8)')
  assert.equal(detached.code, 'L004')
  assert.deepEqual([detached.line, detached.column], [2, 21], detached.message)
})

test('L003 wins over L004 when the comment swallows the reference', () => {
  const error = caught('search synth\nsolid().write(/* o8')
  assert.equal(error.code, 'L003')
  assert.deepEqual([error.line, error.column], [2, 15])
})
