import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// Escaped quotes and backslashes inside string arguments, and the diagnostic
// for an unterminated string literal, on the 2.x CPU DSL lexer.

const cli = resolve('bin/noisemaker-cpu.js')

const program = (body) => `search synth, filter\nseed 3\n${body}\nrender(o0)\n`

const textParam = (source) => compileDsl(source, createDefaultRegistry())
  .chains.flatMap((chain) => chain.steps)
  .find((step) => step.definition?.id === 'filter/text').params.text

const unterminated = (fn) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  return assert.fail('expected an unterminated string diagnostic')
}

test('escaped quotes and backslashes stay a single string argument with raw content', () => {
  assert.equal(tokenizeDsl('"a\\"b"').find((token) => token.type === 'string').value, 'a\\"b')
  assert.equal(tokenizeDsl('"a\\\\b"').find((token) => token.type === 'string').value, 'a\\\\b')
  assert.equal(tokenizeDsl("'it\\'s'").find((token) => token.type === 'string').value, "it\\'s")
  assert.equal(tokenizeDsl('"C:\\\\dir\\\\"').find((token) => token.type === 'string').value, 'C:\\\\dir\\\\')
  assert.equal(tokenizeDsl('"a\\"b\\"c"').find((token) => token.type === 'string').value, 'a\\"b\\"c')
  // An escaped quote never closes the literal, so the tokens after it line up.
  assert.deepEqual(tokenizeDsl('"a\\"b" x').map((token) => [token.type, token.line, token.column]), [
    ['string', 1, 1], ['identifier', 1, 8], ['eof', 1, 9],
  ])
})

test('escaped quote and trailing escaped backslash compile as text parameters', () => {
  assert.equal(textParam(program('noise(seed: 1).text(text: "a\\"b").write(o0)')), 'a\\"b')
  assert.equal(textParam(program('noise(seed: 1).text(text: "back\\\\").write(o0)')), 'back\\\\')
  assert.equal(textParam(program('let s = "a\\"b"\nnoise(seed: 1).text(text: s).write(o0)')), 'a\\"b')
  assert.equal(textParam(program('noise(seed: 1).text(text: "two \\"quotes\\" here").write(o0)')), 'two \\"quotes\\" here')
})

test('triple-quoted strings keep raw content and still close on escaped-looking text', () => {
  assert.equal(tokenizeDsl('"""a\\"b"""').find((token) => token.type === 'string').value, 'a\\"b')
  assert.equal(tokenizeDsl('"""a\\\\"""').find((token) => token.type === 'string').value, 'a\\\\')
  assert.equal(tokenizeDsl('"""line1\nline2""" x').find((token) => token.type === 'identifier').line, 2)
})

test('unterminated string at EOF reports the opening quote line and column', () => {
  for (const [source, line, column] of [
    ['"open', 1, 1],
    ["'open", 1, 1],
    ['"a\\"', 1, 1],
    ['"a\\', 1, 1],
    ['seed 3 "open', 1, 8],
  ]) {
    const error = unterminated(() => tokenizeDsl(source))
    assert.equal(error.name, 'DslError', source)
    assert.ok(error instanceof SyntaxError, source)
    assert.equal(error.message, `<dsl>:${line}:${column}: Unterminated string`, source)
    assert.equal(error.line, line, source)
    assert.equal(error.column, column, source)
  }
})

test('unterminated string at an unescaped newline reports the quote position, not a crash', () => {
  for (const [source, line, column] of [
    ['"open\n.then()"', 1, 1],
    ['search synth\nnoise().text(text: "open\n).write(o0)\n', 2, 20],
    ["'a\nb'", 1, 1],
    ['a\n\n"open\n', 3, 1],
  ]) {
    const error = unterminated(() => tokenizeDsl(source))
    assert.equal(error.name, 'DslError', source)
    assert.equal(error.message, `<dsl>:${line}:${column}: Unterminated string`, source)
    assert.equal(error.line, line, source)
    assert.equal(error.column, column, source)
  }
  // A newline escape keeps the literal open, so the line count advances and the
  // next token is reported on the continued line.
  assert.deepEqual(tokenizeDsl('"a\\\nb" x').map((token) => [token.type, token.line]), [
    ['string', 1], ['identifier', 2], ['eof', 2],
  ])
})

test('line and column of an unterminated string stay accurate after a multi-line literal', () => {
  const error = unterminated(() => tokenizeDsl('"""one\ntwo""" "open'))
  assert.equal(error.message, '<dsl>:2:8: Unterminated string')
  assert.equal(error.line, 2)
  assert.equal(error.column, 8)
})

test('compileDsl surfaces the lexer diagnostic with the program line and column', () => {
  const source = program('noise(seed: 1).text(text: "open\n).write(o0)')
  const error = unterminated(() => compileDsl(source, createDefaultRegistry()))
  assert.equal(error.name, 'DslError')
  assert.equal(error.message, '<dsl>:3:27: Unterminated string')
  assert.equal(error.line, 3)
  assert.equal(error.column, 27)
})

test('every truncation of an escaped-string program diagnoses with a valid location', () => {
  const base = 'search synth\nnoise(seed: 1).text(text: "a\\"b\\\\c").write(o0)\nrender(o0)\n'
  for (let end = 0; end <= base.length; end += 1) {
    const source = base.slice(0, end)
    try {
      tokenizeDsl(source)
    } catch (error) {
      assert.ok(error instanceof SyntaxError, JSON.stringify(source))
      assert.match(error.message, /^<[^>]+>:\d+:\d+: /, JSON.stringify(source))
      assert.ok(Number.isInteger(error.line) && error.line >= 1, JSON.stringify(source))
      assert.ok(Number.isInteger(error.column) && error.column >= 1, JSON.stringify(source))
    }
  }
})

test('the CLI reports an unterminated string once and exits 1 without a stack trace', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsl-string-'))
  try {
    const file = join(dir, 'open.dsl')
    await writeFile(file, program('noise(seed: 1).text(text: "open\n).write(o0)'))
    const run = spawnSync(process.execPath, [cli, 'render', file, '--width', '8', '--height', '8', '--filename', join(dir, 'o.png')], { encoding: 'utf8' })
    assert.equal(run.status, 1)
    assert.equal(run.stderr.trim(), 'noisemaker-cpu: <dsl>:3:27: Unterminated string')
    assert.equal(run.stderr.includes('    at '), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// --- Escape-parity coverage added for the string-escape card -----------------
// Canonical noisemaker 2.x (shaders/src/lang/lexer.js) keeps a quoted string's
// escapes raw: `\n` is stored as backslash + 'n', not as U+000A. The shaders
// submodule is empty in this checkout, so the contract is pinned against this
// repo's own end-to-end evidence (test/dsl-grammar-forms.test.js maps
// `"""Hello\nWorld"""` to `"Hello\\nWorld"`) and against src/dsl/tokenize.js.
// The assertions below therefore check the exact canonical characters - the
// backslash plus the escaped letter - rather than C-style decoded controls.

const codePoints = (text) => Array.from(text, (char) => `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`)

test('standard escapes decode to the exact canonical escape pair', () => {
  const cases = [
    [String.raw`"a\nb"`, String.raw`a\nb`, ['U+0061', 'U+005C', 'U+006E', 'U+0062']],
    [String.raw`"a\tb"`, String.raw`a\tb`, ['U+0061', 'U+005C', 'U+0074', 'U+0062']],
    [String.raw`"a\rb"`, String.raw`a\rb`, ['U+0061', 'U+005C', 'U+0072', 'U+0062']],
    [String.raw`"a\\b"`, String.raw`a\\b`, ['U+0061', 'U+005C', 'U+005C', 'U+0062']],
    [String.raw`"a\"b"`, String.raw`a\"b`, ['U+0061', 'U+005C', 'U+0022', 'U+0062']],
    [String.raw`"a\'b"`, String.raw`a\'b`, ['U+0061', 'U+005C', 'U+0027', 'U+0062']],
    [String.raw`'a\'b'`, String.raw`a\'b`, ['U+0061', 'U+005C', 'U+0027', 'U+0062']],
    [String.raw`'a\"b'`, String.raw`a\"b`, ['U+0061', 'U+005C', 'U+0022', 'U+0062']],
  ]
  for (const [source, expected, points] of cases) {
    const value = tokenizeDsl(source).find((token) => token.type === 'string').value
    assert.equal(value, expected, source)
    assert.deepEqual(codePoints(value), points, source)
    // No escape is folded into a control character.
    assert.equal(/[\u0000-\u001f]/.test(value), false, source)
  }
  // The compiled effect parameter carries the same characters, unchanged.
  assert.equal(textParam(program(String.raw`noise(seed: 1).text(text: "a\nb\tc\rd\\e\"f\'g").write(o0)`)), String.raw`a\nb\tc\rd\\e\"f\'g`)
})

test('an escaped backslash before the closing quote terminates the literal cleanly', () => {
  // `"foo\\"` ends in one logical backslash: the quote closes, and the next
  // token starts right after it.
  assert.deepEqual(
    tokenizeDsl(String.raw`"foo\\" x`).map(({ type, value, line, column }) => [type, value, line, column]),
    [['string', String.raw`foo\\`, 1, 1], ['identifier', undefined, 1, 9], ['eof', undefined, 1, 10]],
  )
  // An odd backslash run escapes its quote, so the later quote closes instead.
  assert.deepEqual(
    tokenizeDsl(String.raw`"foo\"bar" tail`).map(({ type, value, column }) => [type, value, column]),
    [['string', String.raw`foo\"bar`, 1], ['identifier', undefined, 12], ['eof', undefined, 16]],
  )
  assert.equal(textParam(program(String.raw`noise(seed: 1).text(text: "back\\").write(o0)`)), String.raw`back\\`)
})

test('non-ASCII and astral literals survive with accurate token positions', () => {
  // BMP text (é, →) plus an escape, carried through the compiler untouched.
  assert.equal(textParam(program(String.raw`noise(seed: 1).text(text: "héllo→\t").write(o0)`)), String.raw`héllo→\t`)
  assert.deepEqual(
    tokenizeDsl('"héllo→" x').map(({ type, value, line, column }) => [type, value, line, column]),
    [['string', 'héllo→', 1, 1], ['identifier', undefined, 1, 10], ['eof', undefined, 1, 11]],
  )
  // An astral character is two UTF-16 code units, exactly like the lexer's
  // column counter, so the identifier after it starts at column 8.
  assert.deepEqual(
    tokenizeDsl('"a😀b" x').map(({ type, value, line, column }) => [type, value, line, column]),
    [['string', 'a😀b', 1, 1], ['identifier', undefined, 1, 8], ['eof', undefined, 1, 9]],
  )
  assert.deepEqual(codePoints(tokenizeDsl('"a😀b"').find((token) => token.type === 'string').value), ['U+0061', 'U+1F600', 'U+0062'])
  assert.equal(tokenizeDsl('"héllo→"').find((token) => token.type === 'string').value, 'héllo→')
})

test('an escaped CRLF continues the literal over both characters and counts one line', () => {
  // `\` + CRLF keeps the literal open; the CR is kept raw and only the LF
  // advances the line, so the next token resumes at the column after the quote.
  assert.deepEqual(
    tokenizeDsl('"a\\\r\nb" x').map(({ type, value, line, column }) => [type, value, line, column]),
    [['string', 'a\\\r\nb', 1, 1], ['identifier', undefined, 2, 4], ['eof', undefined, 2, 5]],
  )
  assert.deepEqual(
    tokenizeDsl('"a\\\r\n" x').map(({ type, line, column }) => [type, line, column]),
    [['string', 1, 1], ['identifier', 2, 3], ['eof', 2, 4]],
  )
  // A lone CR is an escape target like any other character and does not end the line.
  assert.equal(tokenizeDsl('"a\\\rb"').find((token) => token.type === 'string').value, 'a\\\rb')
})

test('a bare CR inside a single-quoted literal diagnoses L002 at the opening quote', () => {
  for (const [source, message] of [
    ['"a\rb"', '<dsl>:1:1: Unterminated string'],
    ['"a\r\nb"', '<dsl>:1:1: Unterminated string'],
    ['seed 3 "a\rb"', '<dsl>:1:8: Unterminated string'],
  ]) {
    const error = unterminated(() => tokenizeDsl(source))
    assert.equal(error.code, 'L002', JSON.stringify(source))
    assert.equal(error.message, message, JSON.stringify(source))
    assert.ok(error.line >= 1 && error.column >= 1, JSON.stringify(source))
  }
  // A triple-quoted literal is the exception: it keeps CR and CRLF raw and
  // advances lines on the LF only.
  const triple = tokenizeDsl('"""a\r\nb""" x')
  assert.equal(triple.find((token) => token.type === 'string').value, 'a\r\nb')
  assert.deepEqual(triple.map(({ type, line, column }) => [type, line, column]), [
    ['string', 1, 1], ['identifier', 2, 6], ['eof', 2, 7],
  ])
})

test('a trailing backslash before EOF is a clean L002, not a crash', () => {
  for (const [source, line, column] of [
    ["\"abc\\", 1, 1],
    ["'abc\\", 1, 1],
    ["seed 3 \"abc\\", 1, 8],
  ]) {
    const error = unterminated(() => tokenizeDsl(source))
    assert.equal(error.name, 'DslError', source)
    assert.ok(error instanceof SyntaxError, source)
    assert.equal(error.code, 'L002', source)
    assert.equal(error.message, `<dsl>:${line}:${column}: Unterminated string`, source)
    assert.equal(error.line, line, source)
    assert.equal(error.column, column, source)
  }
  const compiled = unterminated(() => compileDsl(program('noise(seed: 1).text(text: "abc' + String.fromCharCode(92)), createDefaultRegistry()))
  assert.equal(compiled.message, '<dsl>:3:27: Unterminated string')
})
