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
