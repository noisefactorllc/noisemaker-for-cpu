// Output-surface range contract for the CPU 2.x DSL: the only valid output
// surface names are o0..o7, and an out-of-range oN is a located L004 in every
// position it can appear (render target, read source, write target), while
// dotted member segments (`foo.o8`, `foo.o99`) stay member access and the
// non-output reference families (s99, vol99, geo99, xyz99, vel99, rgba99,
// mesh99) stay plain identifiers. Range enforcement lives in parseSurface
// (src/dsl/parser.js); the lexer classifies on shape alone.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()
const BAD = ['o8', 'o9', 'o10', 'o12', 'o99']

const failure = (run, label) => {
  try {
    run()
  } catch (error) {
    assert.equal(error.name, 'DslError', label)
    return error
  }
  throw new Error(`expected a DslError for: ${label}`)
}

const assertLocated = (error, code, line, column, label) => {
  assert.equal(error.code, code, `${label}: code`)
  assert.equal(error.line, line, `${label}: line`)
  assert.equal(error.column, column, `${label}: column`)
  assert.match(error.message, /Surface reference must be o0 through o7/, `${label}: message`)
}

const stepsOf = (plan) => plan.chains.flatMap((chain) => chain.steps)
  .filter((step) => step.kind === 'read' || step.kind === 'write')
  .map((step) => `${step.kind}:${step.surface}`)

test('o0 and o7 boundaries and every o0..o7 compile in read/write/render', () => {
  // Canonical contract snippet: the extreme valid surfaces compile together.
  const plan = compileDsl('search synth\nread(o0).write(o7)\nrender(o7)', registry)
  assert.equal(plan.renderSurface, 'o7')
  assert.deepEqual(stepsOf(plan), ['read:o0', 'write:o7'])

  for (let index = 0; index <= 7; index += 1) {
    const surface = `o${index}`
    assert.doesNotThrow(
      () => parseDsl(`search synth\nread(o0).write(${surface})\nrender(${surface})`),
      `parse ${surface}`,
    )
    const each = compileDsl(
      `search synth\nsolid(color: #f00).write(${surface})\nread(${surface}).write(o0)\nrender(${surface})`,
      registry,
    )
    assert.equal(each.renderSurface, surface, `render ${surface}`)
    assert.deepEqual(stepsOf(each), [`write:${surface}`, `read:${surface}`, 'write:o0'], surface)
  }
})

test('render target outside o0..o7 is a located L004 on the surface', () => {
  for (const surface of BAD) {
    const source = `search synth\nrender(${surface})`
    const error = failure(() => parseDsl(source), source)
    assertLocated(error, 'L004', 2, 8, surface)
    failure(() => compileDsl(source, registry), `compile ${surface}`)
  }
})

test('read source outside o0..o7 is a located L004 on the surface', () => {
  for (const surface of BAD) {
    const source = `search synth\nread(${surface}).write(o0)`
    const error = failure(() => parseDsl(source), source)
    assertLocated(error, 'L004', 2, 6, surface)
    failure(() => compileDsl(source, registry), `compile ${surface}`)
  }
})

test('write target outside o0..o7 is a located L004 on the surface', () => {
  for (const surface of BAD) {
    const source = `search synth\nread(o0).write(${surface})`
    const error = failure(() => parseDsl(source), source)
    assertLocated(error, 'L004', 2, 16, surface)
    failure(() => compileDsl(source, registry), `compile ${surface}`)
  }
})

test('output-shaped member segments stay member access, never a surface', () => {
  for (const member of ['o0', 'o7', 'o8', 'o99']) {
    const tokens = tokenizeDsl(`foo.${member}`)
    assert.deepEqual(tokens.map(({ type, lexeme }) => [type, lexeme]), [
      ['identifier', 'foo'],
      ['punctuation', '.'],
      ['surface', member],
      ['eof', ''],
    ], `foo.${member} token stream`)

    const source = `search synth\nsolid(1).write(foo.${member})`
    const program = parseDsl(source)
    const argument = program.chains[0].calls[1].args[0].value
    assert.equal(argument.kind, 'identifier', member)
    assert.equal(argument.name, `foo.${member}`, member)
    assert.deepEqual(argument.loc && [argument.loc.line, argument.loc.column], [2, 16], member)
  }
})

test('non-output reference families keep identifier token behavior', () => {
  for (const word of ['s99', 'vol99', 'geo99', 'xyz99', 'vel99', 'rgba99', 'mesh99']) {
    assert.deepEqual(
      tokenizeDsl(word).map(({ type, lexeme }) => [type, lexeme]),
      [['identifier', word], ['eof', '']],
      word,
    )
    assert.equal(tokenizeDsl(word)[0].type, 'identifier', `${word} is not a surface`)
  }
})
