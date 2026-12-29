// Unary +/- and nested call arguments in the CPU 2.x DSL.
//
// Upstream (noisemaker shaders/src/lang) folds a sign on a scalar at lex/parse
// time and keeps a `unary` node only when the operand is deferred. This port
// does the same in src/dsl/parser.js: parseValueUnary folds, and an `osc(...)`,
// `rand()` or `i.index` operand defers through isDeferred. These tests assert
// the parsed AST and the compiled params, so a sign is checked where it is
// handled instead of through rendered output.
//
// Documented asymmetry (asserted, not fixed): `+` returns its operand untouched
// while `-` calls toNumber. On a scalar, a vector element and a keyword
// argument the two signs agree. On a whole non-scalar argument they differ:
// `+vec2(1, 2)` is dropped silently into media.imageSize and only warns S002 on
// noise.scaleX, while `-vec2(1, 2)` throws `Expected number`. Flipping either
// side would move behaviour relative to upstream, so both directions are pinned.

import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()
const source = (body) => `search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`
const compile = (body) => compileDsl(source(body), registry)
const step = (compiled, index = 0) => compiled.chains[0].steps[index]
const firstArg = (body) => parseDsl(source(body)).chains[0].calls[0].args[0]

test('unary minus folds on scalar literal, vector element, and keyword argument', () => {
  assert.equal(firstArg('media(rotation: -2).write(o0)').value, -2)
  assert.deepEqual(firstArg('media(imageSize: vec2(-1, -0.5)).write(o0)').value.values, [-1, -0.5])
  assert.equal(firstArg('noise(scaleX: -0.25).write(o0)').value, -0.25)
  assert.equal(step(compile('noise(-10, -2).write(o0)')).params.type, -10)
  assert.equal(step(compile('media(rotation: -2).write(o0)')).params.rotation, -2)
})

test('unary plus folds away on scalars, vector elements, and both arg modes', () => {
  // A folded `+` leaves a bare number in the AST, so these fail if the lexer
  // stops splitting `+` or the parser stops accepting it.
  assert.equal(firstArg('media(rotation: +2).write(o0)').value, 2)
  assert.equal(firstArg('media(rotation: + 2).write(o0)').value, 2)
  assert.equal(firstArg('media(offsetX: +-0.5).write(o0)').value, -0.5)
  assert.deepEqual(firstArg('media(imageSize: vec2(+1, +0.5)).write(o0)').value.values, [1, 0.5])
  assert.deepEqual(firstArg('media(imageSize: vec2(+1, +-2)).write(o0)').value.values, [1, -2])

  const positional = step(compile('noise(+10, +2).write(o0)')).params
  assert.equal(positional.type, 10)
  assert.equal(positional.octaves, 2)

  const named = step(compile('media(rotation: +2, offsetX: + -0.5).write(o0)')).params
  assert.equal(named.rotation, 2)
  assert.ok(Object.is(named.offsetX, -0.5))

  const chained = compile('media(rotation: +2).media(rotation: +3, offsetX: +4).write(o0)')
  assert.equal(step(chained, 0).params.rotation, 2)
  assert.equal(step(chained, 1).params.rotation, 3)
  assert.equal(step(chained, 1).params.offsetX, 4)
  assert.deepEqual(chained.diagnostics, [])
})

test('unary signs on supported math and deferred forms', () => {
  // A bare Math call is not a value in this grammar with or without a sign,
  // so the sign is not what fails; both report at the same dot.
  for (const body of ['media(rotation: Math.abs(2)).write(o0)', 'media(rotation: -Math.abs(2)).write(o0)']) {
    assert.throws(
      () => compile(body),
      (error) => error.name === 'DslError' && /Expected "\)"/.test(error.message),
      body,
    )
  }

  // Inside a deferred body the sign is kept as a node around the mathFunction.
  const deferred = step(compile('media(rotation: () => -Math.min(1.5, -2)).write(o0)')).params.rotation
  assert.equal(deferred.expression.kind, 'unary')
  assert.equal(deferred.expression.operator, '-')
  assert.equal(deferred.expression.argument.kind, 'mathFunction')
  assert.equal(deferred.expression.argument.args[1].kind, 'unary')

  const plusDeferred = step(compile('noise(scaleX: () => +Math.abs(-2) * -1).write(o0)')).params.scaleX
  assert.equal(plusDeferred.expression.kind, 'binary')
  assert.equal(plusDeferred.expression.left.kind, 'unary')
  assert.equal(plusDeferred.expression.left.operator, '+')

  // A random call is deferred, but only `-` is kept: parseValueUnary returns the
  // operand unchanged for `+`, so `+rand()` is the bare call while `-rand()` is
  // a unary node. Both compile to a random rotation, so only the AST is pinned.
  const minusRandom = firstArg('media(rotation: -rand()).write(o0)').value
  assert.equal(minusRandom.kind, 'unary')
  assert.equal(minusRandom.operator, '-')
  assert.equal(minusRandom.argument.name, 'rand')
  const plusRandom = firstArg('media(rotation: +rand()).write(o0)').value
  assert.equal(plusRandom.kind, 'Call')
  assert.equal(plusRandom.name, 'rand')
  assert.equal(typeof step(compile('media(rotation: -rand()).write(o0)')).params.rotation, 'number')
})

test('nested call arguments keep grouping and per-call bindings', () => {
  const nested = parseDsl(source(
    'channelCombine(rTex: media(rotation: +2, offsetX: -0.5), gTex: noise(scaleX: -5, scaleY: +5)).write(o0)',
  ))
  const [rTex, gTex] = nested.chains[0].calls[0].args
  assert.equal(rTex.name, 'rTex')
  assert.deepEqual(
    rTex.value.calls[0].args.map((arg) => [arg.name, arg.value]),
    [['rotation', 2], ['offsetX', -0.5]],
  )
  // The sibling chain keeps its own bindings: no rotation/offsetX leaks in.
  assert.deepEqual(
    gTex.value.calls[0].args.map((arg) => [arg.name, arg.value]),
    [['scaleX', -5], ['scaleY', 5]],
  )

  const compiled = compile(
    'channelCombine(rTex: media(rotation: +2, offsetX: -0.5), gTex: noise(speed: -6, octaves: +3)).write(o0)',
  )
  const [rInline, gInline] = step(compiled).inlineChains
  assert.equal(rInline.chain.steps[0].params.rotation, 2)
  assert.ok(Object.is(rInline.chain.steps[0].params.offsetX, -0.5))
  assert.equal(gInline.chain.steps[0].params.speed, -6)
  assert.equal(gInline.chain.steps[0].params.octaves, 3)
  assert.deepEqual(compiled.diagnostics, [])
})

test('nested osc() arguments keep signs, grouping, and the outer vector', () => {
  const outer = firstArg('media(imageSize: vec2(-1, +2), rotation: +3).write(o0)')
  assert.equal(outer.value.kind, 'vector')
  assert.deepEqual(outer.value.values, [-1, 2])

  const osc = firstArg('noise(scaleX: osc(min: +0.25, max: -0.75, speed: -2)).write(o0)').value
  assert.equal(osc.name, 'osc')
  assert.deepEqual(
    osc.args.map((arg) => [arg.name, arg.value]),
    [['min', 0.25], ['max', -0.75], ['speed', -2]],
  )

  const params = step(compile('noise(scaleX: osc(min: 0.25, offset: -2, speed: +3)).write(o0)')).params.scaleX
  assert.equal(params.min, 0.25)
  assert.equal(params.offset, -2)
  assert.equal(params.speed, 3)

  // Precedence is unchanged by the signs.
  assert.equal(step(compile('media(rotation: -1 + 2 * -3).write(o0)')).params.rotation, -7)
  assert.equal(step(compile('media(rotation: -(1 + 2) * -2).write(o0)')).params.rotation, 6)
  assert.equal(step(compile('media(rotation: -(2) + +3).write(o0)')).params.rotation, 1)
})

test('the +/- non-scalar asymmetry is pinned in both directions', () => {
  // Element level: the signs agree and fold.
  assert.deepEqual(step(compile('media(imageSize: vec2(+1, -2)).write(o0)')).params.imageSize, [1, -2])

  const plusVector = compile('media(imageSize: +vec2(1, 2)).write(o0)')
  assert.deepEqual(step(plusVector).params.imageSize, [1, 2])
  assert.deepEqual(plusVector.diagnostics, [])

  // scaleX keeps its default 75; the vector is reported as S002, not applied.
  const plusNamed = compile('noise(scaleX: +vec2(1, 2)).write(o0)')
  assert.equal(step(plusNamed).params.scaleX, 75)
  assert.deepEqual(plusNamed.diagnostics.map((item) => item.code), ['S002'])
  assert.match(plusNamed.diagnostics[0].message, /scaleX/)

  for (const body of [
    'media(imageSize: -vec2(1, 2)).write(o0)',
    'noise(scaleX: -vec2(1, 2)).write(o0)',
    'media(-vec2(1, 2)).write(o0)',
  ]) {
    assert.throws(
      () => compile(body),
      (error) => error.name === 'DslError' && /Expected number/.test(error.message),
      body,
    )
  }

  // A bare state read is not deferred: `+time` folds to the read, `-time` throws.
  assert.equal(step(compile('noise(scaleX: +time).write(o0)')).params.scaleX.name, 'time')
  for (const body of ['noise(scaleX: -time).write(o0)', 'media(rotation: -time).write(o0)']) {
    assert.throws(
      () => compile(body),
      (error) => error.name === 'DslError' && /Expected number/.test(error.message),
      body,
    )
  }
})

test('dangling unary operators report a parser diagnostic at the offending token', () => {
  // [body, code, line:column]. The code is P001 only where the blamed token is
  // a closing delimiter (parser.js attaches P001 for DELIMITER_CLOSERS); at a
  // comma or an operator the error carries the message and column but no code.
  const cases = [
    ['media(rotation: -).write(o0)', 'P001', '3:18'],
    ['media(rotation: +).write(o0)', 'P001', '3:18'],
    ['media(rotation: --).write(o0)', 'P001', '3:19'],
    ['media(imageSize: vec2(-)).write(o0)', 'P001', '3:24'],
    ['media(imageSize: vec2(-1, +)).write(o0)', 'P001', '3:28'],
    ['noise(scaleX: osc(min: -)).write(o0)', 'P001', '3:25'],
    ['noise(scaleX: 2 * -).write(o0)', 'P001', '3:20'],
    ['noise(scaleX: -()).write(o0)', 'P001', '3:17'],
    ['channelCombine(rTex: media(rotation: -), gTex: noise()).write(o0)', 'P001', '3:39'],
    ['media(rotation: - , offsetX: 1).write(o0)', undefined, '3:19'],
    ['media(rotation: - * 2).write(o0)', undefined, '3:19'],
    ['media(imageSize: [-, 1]).write(o0)', undefined, '3:20'],
  ]
  for (const [body, code, at] of cases) {
    assert.throws(
      () => compile(body),
      (error) => {
        assert.equal(error.name, 'DslError', body)
        assert.ok(error instanceof SyntaxError, body)
        assert.ok(error.message.includes(at), `${body}: ${error.message}`)
        assert.equal(error.code, code, body)
        return true
      },
      body,
    )
  }
})

test('tokenizer keeps unary signs out of numeric literals', () => {
  const tokens = (value) => tokenizeDsl(value).map((token) => `${token.type}:${token.lexeme}`)
  assert.deepEqual(tokens('vec2(+1, -+2)'), [
    'identifier:vec2', 'punctuation:(', 'operator:+', 'number:1', 'punctuation:,',
    'operator:-', 'operator:+', 'number:2', 'punctuation:)', 'eof:',
  ])
  assert.deepEqual(tokens('--1'), ['operator:-', 'operator:-', 'number:1', 'eof:'])
  assert.deepEqual(tokens('+1e+3').slice(0, 4), ['operator:+', 'number:1', 'identifier:e', 'operator:+'])
})
