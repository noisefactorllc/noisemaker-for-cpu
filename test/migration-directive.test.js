import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl, createDefaultRegistry, parseDsl } from '../src/index.js'

const registry = createDefaultRegistry()
const compile = (source) => compileDsl(source, registry)

function parseError(source) {
  try {
    compile(source)
  } catch (error) {
    return error
  }
  assert.fail(`expected a parse error for:\n${source}`)
}

const EXAMPLE = 'search synth, filter\nmigration 1\n\nnoise(scaleX: 4)\n  .bloom()\n  .write(o0)\n\nrender(o0)'

test('a program with a migration directive compiles with its revision, and one without has null', () => {
  const declared = compile(EXAMPLE)
  assert.equal(declared.migration, 1)
  assert.equal(declared.ast.migration.value, 1)
  assert.equal(compile(EXAMPLE.replace('migration 1', 'migration 12')).migration, 12)
  const plain = compile(EXAMPLE.replace('migration 1\n', ''))
  assert.equal(plain.migration, null)
  assert.equal(plain.ast.migration, null)
})

test('the migration directive may sit in any order with gamut and seed', () => {
  const headers = ['migration 2', 'gamut p3', 'seed 7']
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
  for (const order of orders) {
    const src = `search synth\n${order.map((index) => headers[index]).join('\n')}\nnoise().write(o0)`
    const plan = compile(src)
    assert.equal(plan.migration, 2, src)
    assert.equal(plan.gamut, 'p3', src)
    assert.equal(plan.ast.seed.value, 7, src)
  }
  const semi = compile('search synth;\nmigration 3;\ngamut p3;\nseed 7;\nnoise().write(o0)')
  assert.equal(semi.migration, 3)
  assert.equal(semi.gamut, 'p3')
  assert.equal(semi.ast.seed.value, 7)
})

test('a second migration directive, misplaced directive, or invalid revision is a P013 error with token location', () => {
  for (const [src, message] of [
    ['search synth\nmigration 1\nmigration 1\nnoise().write(o0)', /Only one migration directive/],
    ['search synth\nnoise().write(o0)\nmigration 1', /must appear before other statements/],
    ['search synth\nlet a = 1\nmigration 1\nnoise().write(o0)', /must appear before other statements/],
    ['search synth\npart edge {\n  .bloom()\n}\nmigration 1\nnoise().write(o0)', /must appear before other statements/],
    ['search synth\ncamera(fov: 30)\nmigration 1\nnoise().write(o0)', /must appear before other statements/],
    ['migration 1\nsearch synth\nnoise().write(o0)', /must follow the search directive/],
    ['search synth\nmigration 0\nnoise().write(o0)', /whole number from 1 to 4294967295/],
    ['search synth\nmigration 1.5\nnoise().write(o0)', /whole number from 1 to 4294967295/],
    ['search synth\nmigration -1\nnoise().write(o0)', /whole number from 1 to 4294967295/],
    ['search synth\nmigration 4294967296\nnoise().write(o0)', /whole number from 1 to 4294967295/],
    ['search synth\nmigration one\nnoise().write(o0)', /whole number from 1 to 4294967295/],
    ['search synth\nmigration\nnoise().write(o0)', /whole number from 1 to 4294967295/],
  ]) {
    const error = parseError(src)
    assert.equal(error.code, 'P013', src)
    assert.match(error.message, message, src)
  }

  const dup = parseError('search synth\nmigration 1\nmigration 1\nnoise().write(o0)')
  assert.equal(dup.line, 3)
  assert.equal(dup.column, 1)

  const zero = parseError('search synth\nmigration 0\nnoise().write(o0)')
  assert.equal(zero.line, 2)
  assert.equal(zero.column, 11)
})

test('the revision ends at its own token, so an adjacent tail is not absorbed', () => {
  // The revision must be its own token: a number glued to what follows on the
  // same line is a tail diagnostic, not a revision followed by a statement, and
  // a trailing comma does not open the next statement either.
  const adjacentTail = parseError('search synth\nmigration 1abc\nnoise().write(o0)')
  assert.equal(adjacentTail.code, 'P013')
  assert.match(adjacentTail.message, /Unexpected token 'abc' in migration directive/)
  const trailingComma = parseError('search synth\nmigration 1,\nnoise().write(o0)')
  assert.equal(trailingComma.code, 'P013')
  assert.match(trailingComma.message, /Unexpected token ',' in migration directive/)
  // A comment between the keyword and the number is allowed, a CR-only line
  // ending breaks the line like LF, and the upper bound is inclusive.
  assert.equal(parseDsl('search synth\nmigration /* revision */ 1\nnoise().write(o0)').migration.value, 1)
  assert.equal(parseDsl('search synth\rmigration 1\rnoise().write(o0)').migration.value, 1)
  assert.equal(parseDsl('search synth\nmigration 4294967295\nnoise().write(o0)').migration.value, 4294967295)
})

test('migration stays an ordinary identifier in bindings and calls, and comments may precede it', () => {
  const named = compile('search synth\nlet migration = 4\nnoise(scaleX: migration).write(o0)')
  assert.equal(named.migration, null)
  const commented = compile('search synth\n// migrated by the 2.x engine\nmigration 1\nnoise().write(o0)')
  assert.equal(commented.migration, 1)
  const callAst = parseDsl('search synth\nmigration().write(o0)')
  assert.equal(callAst.migration, null)
  assert.equal(callAst.chains.length, 1)
})

test('unmigrated legacy camera parameters are rejected rather than rewritten by compileDsl', () => {
  assert.throws(
    () => compile('search synth, synth3d, render\nheightmap3d(heightTex: solid(), tex: solid()).renderLandscape3d(rotateX: 0.5).write(o0)'),
    /Unknown parameter "rotateX"/,
  )
  assert.throws(
    () => compile('search synth, points, render\nsolid().pointsEmit().pointsRender(posZ: 10).write(o0)'),
    /Unknown parameter "posZ"/,
  )
  assert.throws(
    () => compile('search synth, points, render\nsolid().pointsEmit().pointsBillboardRender(fieldOfView: 60).write(o0)'),
    /Unknown parameter "fieldOfView"/,
  )
})
