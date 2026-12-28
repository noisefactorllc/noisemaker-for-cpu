import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const program = (body, search = 'synth, filter') => `search ${search}\n${body}\nrender(o0)`
const firstStep = (body, search) => compileDsl(program(body, search), registry).chains[0].steps[0]
const tokens = (source) => tokenizeDsl(source).map((token) => `${token.type}:${token.lexeme}@${token.line}:${token.column}`)

// A hex byte is that byte over 255, unrounded: 0x80/255, not 0x80 >> 8.
const byte = (value) => Number.parseInt(value, 16) / 255

function locatedError(fn) {
  try {
    fn()
  } catch (error) {
    assert.equal(error.name, 'DslError')
    return error
  }
  assert.fail('expected a DslError')
}

// --- 1. valid #RGB / #RRGGBB / #RRGGBBAA -----------------------------------

test('valid hex colors tokenize with accurate start line/column', () => {
  assert.deepEqual(tokens('#abc'), ['color:#abc@1:1', 'eof:@1:5'])
  assert.deepEqual(tokens('#AbC'), ['color:#AbC@1:1', 'eof:@1:5'])
  assert.deepEqual(tokens('#a1B2c3'), ['color:#a1B2c3@1:1', 'eof:@1:8'])
  assert.deepEqual(tokens('#AABBCCDD'), ['color:#AABBCCDD@1:1', 'eof:@1:10'])
  // Indented on its own line, after an identifier: column counts the spaces.
  assert.deepEqual(tokens('a\n  #FFF'), ['identifier:a@1:1', 'color:#FFF@2:3', 'eof:@2:7'])

  // Inside a prepared program: line 3, column 11 (past `  let c = `).
  const located = tokenizeDsl('search synth, filter\n// c\n  let c = #A1b2C3\nsolid(color: c).write(o0)\nrender(o0)')
    .filter((token) => token.type === 'color')
  assert.deepEqual(located.map((token) => [token.lexeme, token.line, token.column]), [['#A1b2C3', 3, 11]])
})

test('valid hex colors parse to exact byte-over-255 values', () => {
  const colorOf = (literal) => parseDsl(`let c = ${literal}`).bindings[0].value

  assert.deepEqual([...colorOf('#f00')], [1, 0, 0])
  assert.deepEqual([...colorOf('#0f8')], [0, 1, byte('88')])
  assert.deepEqual([...colorOf('#abc')], [byte('aa'), byte('bb'), byte('cc')])
  assert.deepEqual([...colorOf('#a1b2c3')], [byte('a1'), byte('b2'), byte('c3')])
  // Uppercase and lowercase hex are the same color.
  assert.deepEqual([...colorOf('#A1B2C3')], [...colorOf('#a1b2c3')])
  assert.deepEqual([...colorOf('#FF000080')], [1, 0, 0, byte('80')])
  assert.deepEqual([...colorOf('#AbCdEf12')], [byte('ab'), byte('cd'), byte('ef'), byte('12')])
  assert.equal(colorOf('#f00').length, 3)
  assert.equal(colorOf('#FF000080').length, 4)
  assert.equal(colorOf('#f00').kind, 'color')

  // Through a chain parameter, with no rounding to 8-bit steps.
  assert.deepEqual(firstStep('solid(color: #abc).write(o0)').params.color, [byte('aa'), byte('bb'), byte('cc')])
  assert.deepEqual(firstStep('solid(color: #AABBCCDD).write(o0)').params.color, [byte('aa'), byte('bb'), byte('cc'), byte('dd')])
  assert.deepEqual(firstStep('solid(color: #FF000080).write(o0)').params.color, [1, 0, 0, byte('80')])
  assert.deepEqual(firstStep('remap(zone0_bounds: #ff0000ff).write(o0)').params.zone0_bounds, [1, 0, 0, 1])
})

// --- 2. malformed hex ------------------------------------------------------

// Upstream's lexer only accepts `#` plus exactly 3, 6, or 8 hex digits not
// followed by an identifier character. Every other form leaves the `#` as a
// stray character, so the diagnostic is L001 at the literal's start.
const MALFORMED_HEX = ['#', '#1', '#12', '#1234', '#12345', '#1234567', '#123456789', '#ggg', '#123g', '#123456z', '#123_']

test('malformed hex lengths and non-hex characters throw a located L001', () => {
  for (const literal of MALFORMED_HEX) {
    const error = locatedError(() => tokenizeDsl(literal, { sourceName: 'bad.dsl' }))
    assert.equal(error.code, 'L001', literal)
    assert.equal(error.sourceName, 'bad.dsl', literal)
    assert.equal(error.line, 1, literal)
    assert.equal(error.column, 1, literal)
    assert.equal(error.message, `bad.dsl:1:1: Unexpected character "#"`, literal)

    // Same rejection in a program, reported where the literal starts.
    const inProgram = locatedError(() => parseDsl(program(`solid(color: ${literal}).write(o0)`)))
    assert.equal(inProgram.line, 2, literal)
    assert.equal(inProgram.column, 14, literal)
    assert.match(inProgram.message, /^<\.?dsl>:2:14: Unexpected character "#"$/, literal)

    const compiled = locatedError(() => compileDsl(program(`solid(color: ${literal}).write(o0)`), registry))
    assert.equal(compiled.code, 'L001', literal)
    assert.equal(compiled.column, 14, literal)
  }
})

test('an unseparated non-hex suffix rejects the whole literal instead of truncating', () => {
  const error = locatedError(() => compileDsl(program('solid(color: #abcxyz).write(o0)'), registry))
  assert.equal(error.code, 'L001')
  assert.equal(error.line, 2)
  assert.equal(error.column, 14)
  assert.match(error.message, /Unexpected character "#"$/)
})

test('malformed hex is rejected before any color value escapes', () => {
  for (const literal of ['#12345', '#1234567', '#ggg']) {
    assert.throws(() => parseDsl(program(`solid(color: ${literal}).write(o0)`)), (error) => error.name === 'DslError' && error.line === 2)
  }
})

// --- 3. vec2 / vec3 / vec4 literals ----------------------------------------

test('vec2/vec3/vec4 parse with exact values, floats, negatives, and -0', () => {
  const vectorOf = (literal) => parseDsl(`let v = ${literal}`).bindings[0].value

  const v2 = vectorOf('vec2(-1.5, 0.0000001)')
  assert.equal(v2.kind, 'vector')
  assert.equal(v2.width, 2)
  assert.deepEqual(v2.values, [-1.5, 1e-7])

  const v3 = vectorOf('vec3(0.1, 0.2, 0.3)')
  assert.equal(v3.width, 3)
  assert.deepEqual(v3.values, [0.1, 0.2, 0.3])

  const v4 = vectorOf('vec4(-0.0, 1.5, 2.25, 3.75)')
  assert.equal(v4.width, 4)
  assert.deepEqual(v4.values.slice(1), [1.5, 2.25, 3.75])
  assert.equal(Object.is(v4.values[0], -0), true, 'a signed zero literal stays signed zero')
})

test('vector parameters keep component values exactly, with no 8-bit truncation', () => {
  assert.deepEqual(firstStep('media(imageSize: vec2(-1.5, 2.25)).write(o0)', 'synth').params.imageSize, [-1.5, 2.25])
  assert.deepEqual(firstStep('media(imageSize: vec2(0.0000001, 128.0000001)).write(o0)', 'synth').params.imageSize, [1e-7, 128.0000001])
  assert.deepEqual(firstStep('solid(color: vec3(0.1, 0.2, 0.3)).write(o0)').params.color, [0.1, 0.2, 0.3])
  assert.deepEqual(firstStep('solid(color: vec3(-1.5, 2.25, 0.125)).write(o0)').params.color, [-1.5, 2.25, 0.125])
  const signedZero = firstStep('remap(zone0_bounds: vec4(-0.0, 0.0000001, 1.9999999999, 3)).write(o0)').params.zone0_bounds
  assert.deepEqual(signedZero.slice(1), [1e-7, 1.9999999999, 3])
  assert.equal(Object.is(signedZero[0], -0), true, 'vec4 keeps the signed zero component')
  assert.deepEqual(
    firstStep('remap(zone0_bounds: vec4(1.5, 2.25, 3.75, 0.25)).write(o0)').params.zone0_bounds,
    [1.5, 2.25, 3.75, 0.25],
  )
  assert.deepEqual(
    firstStep('cellNoise(paletteOffset: vec3(-0.25, 0.0000001, 2.5)).write(o0)', 'classicNoisedeck\nshaders 1').params.paletteOffset,
    [-0.25, 1e-7, 2.5],
  )

  // A value that an 8-bit quantisation would flatten to 0 stays non-zero.
  const tiny = firstStep('media(imageSize: vec2(0.0000001, 2)).write(o0)', 'synth').params.imageSize
  assert.notEqual(tiny[0], 0)
  assert.notEqual(tiny[0], Math.round(1e-7 * 255) / 255)
  assert.ok(tiny.every((value) => Number.isFinite(value)))
})

// The 2.x grammar has no exponent form (src/dsl/number-format.js expands
// exponential output to plain decimal for the same reason). A scientific
// vector component is refused at the stray exponent instead of folding to NaN,
// and its plain-decimal equivalent keeps the exact value.
test('scientific notation in a vector literal is refused at the stray exponent', () => {
  for (const [literal, column] of [
    ['solid(color: vec3(1e-3, 2, 3)).write(o0)', 20],
    ['solid(color: vec3(2.5e+2, 2, 3)).write(o0)', 22],
    ['solid(color: vec2(1E3, 2)).write(o0)', 20],
  ]) {
    const error = locatedError(() => compileDsl(program(literal), registry))
    assert.equal(error.line, 2, literal)
    assert.equal(error.column, column, literal)
    assert.match(error.message, /Expected "\)"$/, literal)
  }

  // Plain decimal forms carry the same numbers without loss.
  assert.deepEqual(firstStep('media(imageSize: vec2(0.001, 250)).write(o0)', 'synth').params.imageSize, [0.001, 250])
  assert.deepEqual(
    firstStep('remap(zone0_bounds: vec4(0.0000001, 2, 1000, 0.5)).write(o0)').params.zone0_bounds,
    [1e-7, 2, 1000, 0.5],
  )
})

test('malformed vector calls fail cleanly with a located DslError', () => {
  for (const [literal, column] of [
    ['solid(color: vec3(1 2, 3)).write(o0)', 21],
    ['solid(color: vec3(1, 2, 3).write(o0)', 27],
    ['solid(color: vec2(1, 2).write(o0)', 24],
  ]) {
    const error = locatedError(() => compileDsl(program(literal), registry))
    assert.equal(error.name, 'DslError', literal)
    assert.equal(error.line, 2, literal)
    assert.equal(error.column, column, literal)
    assert.match(error.message, /^<\.?dsl>:2:\d+: Expected "\)"$/, literal)
  }
  assert.deepEqual(tokens('vec3(1 2)'), ['identifier:vec3@1:1', 'punctuation:(@1:5', 'number:1@1:6', 'number:2@1:8', 'punctuation:)@1:9', 'eof:@1:10'])
})

// Wrong arity is a semantic diagnostic, not a syntax error: the call parses,
// one S002 warning is emitted, and the parameter keeps its declared default
// (never NaN, never a truncated component list).
test('wrong-arity vector calls parse, warn once with S002, and fall back intact', () => {
  const defaults = {
    color: firstStep('solid().write(o0)').params.color,
    imageSize: firstStep('media().write(o0)', 'synth').params.imageSize,
  }
  assert.deepEqual(defaults.color, [0.5, 0.5, 0.5])
  assert.equal(defaults.imageSize.length, 2)

  for (const [literal, parameter, fallback] of [
    ['solid(color: vec2(1, 2, 3)).write(o0)', 'color', defaults.color],
    ['solid(color: vec3(1, 2)).write(o0)', 'color', defaults.color],
    ['solid(color: vec3(1, 2, 3, 4)).write(o0)', 'color', defaults.color],
    ['solid(color: vec4(1, 2, 3)).write(o0)', 'color', defaults.color],
    ['solid(color: vec3()).write(o0)', 'color', defaults.color],
    ['media(imageSize: vec2(1)).write(o0)', 'imageSize', defaults.imageSize],
  ]) {
    const compiled = compileDsl(program(literal, parameter === 'imageSize' ? 'synth' : 'synth, filter'), registry)
    assert.deepEqual(compiled.chains[0].steps[0].params[parameter], fallback, literal)
    assert.deepEqual(compiled.diagnostics, [
      { code: 'S002', severity: 'warning', message: `Argument out of range for '${parameter}' in ${literal.split('(')[0]}()` },
    ], literal)
  }
})
