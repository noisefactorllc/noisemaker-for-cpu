import assert from 'node:assert/strict'
import test from 'node:test'

import { parseDsl } from '../src/dsl/parser.js'

// Live canonical 2.x (shaders/src/lang/parser.js:829-860): `migration <revision>`
// is a header directive, accepted once, after `search` and before every
// statement. Every rejection below is P013 with a fixed message.

const parseError = (source) => {
  try {
    parseDsl(source)
  } catch (error) {
    return error
  }
  assert.fail(`expected a P013 parse error for:\n${source}`)
}

const REVISION = 'The migration revision must be a whole number from 1 to 4294967295'

test('valid revisions 1..4294967295 parse to their numeric value', () => {
  for (const [revision, value] of [['1', 1], ['42', 42], ['4294967295', 4294967295]]) {
    const ast = parseDsl(`search synth\nmigration ${revision}\nnoise().write(o0)`)
    assert.equal(ast.migration.value, value, revision)
    assert.deepEqual({ line: ast.migration.loc.line, column: ast.migration.loc.column }, { line: 2, column: 1 }, revision)
  }
})

test('trailing semicolons and comments between keyword and revision are accepted', () => {
  const semi = parseDsl('search synth\nmigration 3;;;\nnoise().write(o0)')
  assert.equal(semi.migration.value, 3)
  const lineComment = parseDsl('search synth\nmigration // revision two\n2\nnoise().write(o0)')
  assert.equal(lineComment.migration.value, 2)
  const blockComment = parseDsl('search synth\nmigration /* revision */ 7\nnoise().write(o0)')
  assert.equal(blockComment.migration.value, 7)
  // Separators between directives do not push `migration` past its header slot.
  const mixed = parseDsl('search synth;\n;\nmigration 4;\ngamut p3;\nseed 9;\nnoise().write(o0)')
  assert.equal(mixed.migration.value, 4)
  assert.equal(mixed.gamut.value, 'p3')
  assert.equal(mixed.seed.value, 9)
})

test('migration followed by ( or . is an ordinary identifier, not a directive', () => {
  const call = parseDsl('search synth\nmigration().write(o0)')
  assert.equal(call.migration, null)
  assert.equal(call.chains.length, 1)

  const commentedCall = parseDsl('search synth\nmigration /* still a call */ ().write(o0)')
  assert.equal(commentedCall.migration, null)
  assert.equal(commentedCall.chains.length, 1)

  const binding = parseDsl('search synth\nlet migration = 4\nnoise(scaleX: migration).write(o0)')
  assert.equal(binding.migration, null)

  // `migration.foo()` is a chain on the identifier, so the diagnostic is not P013.
  const dotted = parseError('search synth\nmigration.foo().write(o0)')
  assert.notEqual(dotted.code, 'P013')
  assert.deepEqual({ line: dotted.line, column: dotted.column }, { line: 2, column: 10 })
})

test('duplicate migration is reported first, before any other guard', () => {
  const duplicate = 'Only one migration directive is allowed per program'
  for (const source of [
    'search synth\nmigration 1\nmigration 1\nnoise().write(o0)',
    // Guard 1 outranks guard 4: the second revision is also invalid.
    'search synth\nmigration 1\nmigration 0\nnoise().write(o0)',
    'search synth\nmigration 1\nmigration one\nnoise().write(o0)',
    // Guard 1 outranks guard 2: a body statement also precedes the duplicate.
    'search synth\nmigration 1\nnoise().write(o0)\nmigration 2',
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P013', source)
    assert.equal(error.message, `<dsl>:${error.line}:${error.column}: ${duplicate}`, source)
  }
  const error = parseError('search synth\nmigration 1\nnoise().write(o0)\nmigration 2')
  assert.deepEqual({ line: error.line, column: error.column }, { line: 4, column: 1 })
  const sameLine = parseError('search synth\nmigration 1;migration 2;')
  assert.deepEqual({ line: sameLine.line, column: sameLine.column }, { line: 2, column: 13 })
})

test('a migration after a body statement is reported before the missing search', () => {
  const late = "'migration' directive must appear before other statements"
  for (const source of [
    'search synth\nnoise().write(o0)\nmigration 1',
    'search synth\nlet a = 1\nmigration 1\nnoise().write(o0)',
    'search synth\npart edge {\n  .bloom()\n}\nmigration 1',
    'search synth\ncamera(fov: 30)\nmigration 1\nnoise().write(o0)',
    'search synth\nrender(o0)\nmigration 1',
    // Guard 2 outranks guard 3 when no search exists either.
    'noise().write(o0)\nmigration 1',
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P013', source)
    assert.equal(error.message, `<dsl>:${error.line}:${error.column}: ${late}`, source)
  }
  const error = parseError('search synth\nnoise().write(o0)\nmigration 1')
  assert.deepEqual({ line: error.line, column: error.column }, { line: 3, column: 1 })
})

test('a migration before the search directive is P013 even with an invalid revision', () => {
  const early = "'migration' directive must follow the search directive"
  for (const source of [
    'migration 1\nsearch synth\nnoise().write(o0)',
    'migration 0\nsearch synth\nnoise().write(o0)',
    'migration\nsearch synth\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P013', source)
    assert.equal(error.message, `<dsl>:1:1: ${early}`, source)
  }
})

test('invalid revisions are P013 located at the value token', () => {
  for (const [source, line, column] of [
    ['search synth\nmigration 0\nnoise().write(o0)', 2, 11],
    ['search synth\nmigration -1\nnoise().write(o0)', 2, 11],
    ['search synth\nmigration 4294967296\nnoise().write(o0)', 2, 11],
    ['search synth\nmigration 1.5\nnoise().write(o0)', 2, 11],
    ['search synth\nmigration one\nnoise().write(o0)', 2, 11],
    ['search synth\nmigration /* c */ 0\nnoise().write(o0)', 2, 19],
    // A missing revision is reported where the next token (here `noise`) sits.
    ['search synth\nmigration\nnoise().write(o0)', 3, 1],
    ['search synth\nmigration', 2, 10],
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P013', source)
    assert.equal(error.message, `<dsl>:${line}:${column}: ${REVISION}`, source)
  }
})

test('a malformed revision keeps its leftover tail instead of truncating', () => {
  const error = parseError('search synth\nmigration 1.;\nnoise().write(o0)')
  assert.equal(error.code, 'P013')
  assert.equal(error.message, "<dsl>:2:12: Unexpected token '.' in migration directive")
})

test('diagnostics are deterministic for the same program', () => {
  const source = 'search synth\nmigration 1\nmigration 0\nnoise().write(o0)'
  const first = parseError(source)
  const second = parseError(source)
  assert.equal(second.message, first.message)
  assert.deepEqual({ line: second.line, column: second.column }, { line: first.line, column: first.column })
})
