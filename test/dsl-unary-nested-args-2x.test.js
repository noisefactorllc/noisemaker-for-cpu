import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body) {
  return compileDsl(`search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`, registry)
}

// media() takes a signed float rotation, so a sign survives instead of clamping.
function rotation(compiled) {
  return compiled.chains[0].steps[0].params.rotation
}

function imageSize(compiled) {
  return compiled.chains[0].steps[0].params.imageSize
}

test('unary minus and plus fold on numeric arguments without diagnostics', () => {
  for (const [literal, expected] of [
    ['-0.5', -0.5],
    ['+2.0', 2.0],
    ['--1', 1],
    ['+-+0.5', -0.5],
    ['-(-0.5)', 0.5],
    ['- 0.5', -0.5],
    ['-.5', -0.5],
    ['+ -1', -1],
    ['---1', -1],
    ['(((-1)))', -1],
    ['-((((-1))))', 1],
    ['-0.001', -0.001],
  ]) {
    const compiled = compileProgram(`media(rotation: ${literal}).write(o0)`)
    assert.equal(rotation(compiled), expected, literal)
    assert.deepEqual(compiled.diagnostics, [], literal)
  }
})

test('unary signs combine with binary arithmetic on constants', () => {
  for (const [expression, expected] of [
    ['-(1 + 2)', -3],
    ['2 - -1', 3],
    ['1--1', 2],
    ['-1 + -2', -3],
    ['-0.5 * 2', -1],
    ['2 - -1 * 2', 4],
    ['-0.5 - -0.25', -0.25],
    ['(-1) + (+2)', 1],
    ['-(2) * -1', 2],
  ]) {
    const compiled = compileProgram(`media(rotation: ${expression}).write(o0)`)
    assert.equal(rotation(compiled), expected, expression)
    assert.deepEqual(compiled.diagnostics, [], expression)
  }
})

test('vector arguments keep negative and positive component signs', () => {
  for (const [args, expected] of [
    ['-1, -0.5', [-1, -0.5]],
    ['+1, +0.5', [1, 0.5]],
    ['--1, -(-0.5)', [1, 0.5]],
    ['-(-1), -(+0.5)', [1, -0.5]],
    ['((-1)), (-0.5)', [-1, -0.5]],
    ['2 - -1, -0.5', [3, -0.5]],
    ['- 0.5, -  0.25', [-0.5, -0.25]],
    ['+2.0, -0.001', [2, -0.001]],
  ]) {
    const compiled = compileProgram(`media(imageSize: vec2(${args})).write(o0)`)
    assert.deepEqual(imageSize(compiled), expected, args)
    assert.deepEqual(compiled.diagnostics, [], args)
  }
})

test('signed arguments nest inside parenthesized expressions, arrays, and bindings', () => {
  const divided = compileProgram('media(rotation: (2 - -1)).write(o0)')
  assert.equal(rotation(divided), 3)

  const array = compileProgram('media(rotation: [(-1), +(-0.5)]).write(o0)')
  assert.deepEqual(rotation(array), [-1, -0.5])
  assert.deepEqual(array.diagnostics, [])

  const bound = compileProgram('let v = vec2(-1, -0.5)\nmedia(imageSize: v).write(o0)')
  assert.deepEqual(imageSize(bound), [-1, -0.5])
  assert.deepEqual(bound.diagnostics, [])

  const newline = compileProgram('media(rotation: -\n0.5).write(o0)')
  assert.equal(rotation(newline), -0.5)

  for (const [body, expected] of [['-'.repeat(40) + '1', 1], ['('.repeat(40) + '-1' + ')'.repeat(40), -1]]) {
    assert.equal(rotation(compileProgram(`media(rotation: ${body}).write(o0)`)), expected, body)
  }
})

test('signed arguments survive nested call arguments and chained steps', () => {
  const nested = compileProgram(
    'channelCombine(rTex: media(imageSize: vec2(-1, -0.5), rotation: --1), gTex: noise(speed: -0.5)).write(o0)',
  )
  assert.deepEqual(nested.diagnostics, [])
  const [rTex, gTex] = nested.chains[0].steps[0].inlineChains
  assert.equal(rTex.surface, 'inline:0')
  assert.deepEqual(rTex.chain.steps[0].params.imageSize, [-1, -0.5])
  assert.equal(rTex.chain.steps[0].params.rotation, 1)
  assert.equal(gTex.surface, 'inline:1')

  const chain = compileProgram('noise(speed: -1).media(rotation: -0.5, offsetX: +2.0).write(o0)')
  assert.deepEqual(chain.diagnostics, [])
  assert.equal(chain.chains[0].steps[0].params.speed, -1)
  assert.equal(chain.chains[0].steps[1].params.rotation, -0.5)
  assert.equal(chain.chains[0].steps[1].params.offsetX, 2)
})

test('tokenizer splits signed and exponent-looking literals instead of merging them', () => {
  const types = (source) => tokenizeDsl(source).map((token) => `${token.type}:${token.lexeme}`)
  assert.deepEqual(types('-1e-3'), [
    'operator:-', 'number:1', 'identifier:e', 'operator:-', 'number:3', 'eof:',
  ])
  assert.deepEqual(types('vec2(-1, -0.5)'), [
    'identifier:vec2', 'punctuation:(', 'operator:-', 'number:1', 'punctuation:,',
    'operator:-', 'number:0.5', 'punctuation:)', 'eof:',
  ])
  assert.deepEqual(types('--1'), ['operator:-', 'operator:-', 'number:1', 'eof:'])

  // Exponent notation is outside the grammar (see dsl-tokenize-and-unknown-call),
  // so `-1e-3` is a diagnostic, never a crash; `-0.001` is the plain equivalent.
  for (const literal of ['1e-3', '-1e-3', '+1e-3']) {
    assert.throws(
      () => compileProgram(`media(rotation: ${literal}).write(o0)`),
      (error) => error.constructor.name === 'DslError',
      literal,
    )
  }
  assert.equal(rotation(compileProgram('media(rotation: -0.001).write(o0)')), -0.001)
})

test('malformed unary and nested arguments fail with a DSL diagnostic, not a crash', () => {
  for (const body of [
    'media(rotation: -).write(o0)',
    'media(rotation: +).write(o0)',
    'media(rotation: --).write(o0)',
    'media(rotation: -(1, 2)).write(o0)',
    'media(rotation: -*2).write(o0)',
    'media(rotation: -1e-3).write(o0)',
    'media(imageSize: vec2(-)).write(o0)',
    'media(imageSize: vec2(-1,, -0.5)).write(o0)',
    'let x = -0.5\nmedia(rotation: -x).write(o0)',
  ]) {
    assert.throws(
      () => compileProgram(body),
      (error) => error.constructor.name === 'DslError',
      body,
    )
  }
})
