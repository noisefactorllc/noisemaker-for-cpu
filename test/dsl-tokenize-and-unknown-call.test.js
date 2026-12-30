import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { compileDsl } from '../src/dsl/compiler.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter, mixer') {
  return compileDsl(`search ${search}\nseed 3\n${body}\nrender(o0)`, registry)
}

function stepParam(compiled, effectId, parameter) {
  return compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === effectId).params[parameter]
}

test('DSL tokenizer keeps quoted string escape sequences literal', () => {
  assert.equal(tokenizeDsl('"a\\nb"')[0].value, 'a\\nb')
  assert.equal(tokenizeDsl('"\\u00e9"')[0].value, '\\u00e9')
  assert.equal(tokenizeDsl('"a\\tb"')[0].value, 'a\\tb')
  assert.equal(tokenizeDsl('"a\\"b"')[0].value, 'a\\"b')
  assert.equal(tokenizeDsl('"a\\\\b"')[0].value, 'a\\\\b')
  assert.equal(tokenizeDsl('"a\\\\"')[0].value, 'a\\\\')
  assert.equal(tokenizeDsl("'a\\nb'")[0].value, 'a\\nb')
  assert.equal(tokenizeDsl('"a\\\nb"')[0].value, 'a\\\nb')
  assert.throws(() => tokenizeDsl('"a\\'), /Unterminated string/)

  const newlineLiteral = compileProgram('noise().text(text: "a\\nb").write(o0)')
  assert.equal(stepParam(newlineLiteral, 'filter/text', 'text'), 'a\\nb')
  const unicodeLiteral = compileProgram('noise().text(text: "\\u00e9").write(o0)')
  assert.equal(stepParam(unicodeLiteral, 'filter/text', 'text'), '\\u00e9')
})

test('DSL tokenizer refuses exponent notation and trailing-dot number literals', () => {
  assert.deepEqual(
    tokenizeDsl('1e1').map((token) => `${token.type}:${token.lexeme}`),
    ['number:1', 'identifier:e1', 'eof:'],
  )
  assert.deepEqual(
    tokenizeDsl('.5e+1').map((token) => `${token.type}:${token.lexeme}`),
    ['number:.5', 'identifier:e', 'operator:+', 'number:1', 'eof:'],
  )
  assert.deepEqual(
    tokenizeDsl('1.').map((token) => `${token.type}:${token.lexeme}`),
    ['number:1', 'punctuation:.', 'eof:'],
  )
  assert.deepEqual(
    tokenizeDsl('1.e2').map((token) => `${token.type}:${token.lexeme}`),
    ['number:1', 'punctuation:.', 'identifier:e2', 'eof:'],
  )

  for (const literal of ['1e1', '.5e+1', '1.', '1.e2']) {
    assert.throws(() => compileProgram(`noise(scaleX: ${literal}).write(o0)`), literal)
  }

  // Two number literals never merge across a dot, a sign or a second dot: the
  // scanner stops at the first character that cannot continue the literal.
  assert.deepEqual(
    tokenizeDsl('1.2.3').map((token) => `${token.type}:${token.lexeme}`),
    ['number:1.2', 'number:.3', 'eof:'],
  )
  assert.deepEqual(
    tokenizeDsl('.5.5').map((token) => `${token.type}:${token.lexeme}`),
    ['number:.5', 'number:.5', 'eof:'],
  )
  assert.deepEqual(
    tokenizeDsl('1..2').map((token) => `${token.type}:${token.lexeme}`),
    ['number:1', 'punctuation:.', 'number:.2', 'eof:'],
  )
  assert.deepEqual(
    tokenizeDsl('1_0').map((token) => `${token.type}:${token.lexeme}`),
    ['number:1', 'identifier:_0', 'eof:'],
  )
  // A sign is always its own operator token, so `-.5` is a sign plus a literal.
  assert.deepEqual(
    tokenizeDsl('-.5').map((token) => `${token.type}:${token.lexeme}`),
    ['operator:-', 'number:.5', 'eof:'],
  )

  for (const [literal, expected] of [['0.5', 0.5], ['.5', 0.5], ['0.25', 0.25]]) {
    const compiled = compileProgram(`solid(alpha: ${literal}).write(o0)`)
    assert.equal(stepParam(compiled, 'synth/solid', 'alpha'), expected)
    assert.deepEqual(compiled.diagnostics, [])
  }
  for (const [literal, expected] of [['1.5', 1.5], ['42', 42]]) {
    const compiled = compileProgram(`noise(scaleX: ${literal}).write(o0)`)
    assert.equal(stepParam(compiled, 'synth/noise', 'scaleX'), expected)
    assert.deepEqual(compiled.diagnostics, [])
  }
})

test('unknown value calls warn with S002 and fall back to defaults instead of halting', () => {
  const solidDefault = stepParam(compileProgram('solid().write(o0)'), 'synth/solid', 'color')
  const noiseDefaults = compileProgram('noise().write(o0)').chains[0].steps[0].params
  const lightingDefault = stepParam(compileProgram('noise().lighting().write(o0)'), 'filter/lighting', 'lightDirection')
  const remapDefault = stepParam(compileProgram('remap().write(o0)'), 'synth/remap', 'zone0_bounds')

  for (const [label, body, effectId, callName, parameter, expected] of [
    ['color: hsv(1, 2, 3)', 'solid(color: hsv(1, 2, 3)).write(o0)', 'synth/solid', 'solid', 'color', solidDefault],
    ['int choices type: random()', 'noise(type: random()).write(o0)', 'synth/noise', 'noise', 'type', noiseDefaults.type],
    ['float scaleX: random()', 'noise(scaleX: random()).write(o0)', 'synth/noise', 'noise', 'scaleX', noiseDefaults.scaleX],
    ['int seed: random()', 'noise(seed: random()).write(o0)', 'synth/noise', 'noise', 'seed', 1],
    ['boolean ridges: random()', 'noise(ridges: random()).write(o0)', 'synth/noise', 'noise', 'ridges', noiseDefaults.ridges],
    ['vec3 lightDirection: random()', 'noise().lighting(lightDirection: random()).write(o0)', 'filter/lighting', 'lighting', 'lightDirection', lightingDefault],
    ['vec4 zone0_bounds: random()', 'remap(zone0_bounds: random()).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', remapDefault],
    ['let-bound hsv(1, 2, 3) on color', 'let c = hsv(1, 2, 3)\nsolid(color: c).write(o0)', 'synth/solid', 'solid', 'color', solidDefault],
    ['let-bound random() on float', 'let x = random()\nnoise(scaleX: x).write(o0)', 'synth/noise', 'noise', 'scaleX', noiseDefaults.scaleX],
    ['let-bound pick(#ff0000, hsv(1, 2, 3)) on color', 'let c = pick(#ff0000, hsv(1, 2, 3))\nsolid(color: c).write(o0)', 'synth/solid', 'solid', 'color', solidDefault],
  ]) {
    const compiled = compileProgram(body)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected, label)
    assert.deepEqual(compiled.diagnostics, [
      {
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in ${callName}()`,
      },
    ], label)
  }

  const arrayCall = compileProgram('solid(color: [random(), 1, 0]).write(o0)')
  assert.deepEqual(stepParam(arrayCall, 'synth/solid', 'color'), [0, 1, 0])
  assert.deepEqual(arrayCall.diagnostics, [
    {
      code: 'S002',
      severity: 'warning',
      message: "Array element must be a number for 'color' in solid()",
    },
  ])

  const vecCall = compileProgram('solid(color: vec3(random(), 0, 0)).write(o0)')
  assert.deepEqual(stepParam(vecCall, 'synth/solid', 'color'), [0, 0, 0])
  assert.deepEqual(vecCall.diagnostics, [
    {
      code: 'S002',
      severity: 'warning',
      message: "Argument out of range for 'color' in solid()",
    },
  ])

  const oscTypeCall = compileProgram('noise(scaleX: osc(type: random())).write(o0)')
  assert.equal(stepParam(oscTypeCall, 'synth/noise', 'scaleX').oscType, 0)
  assert.deepEqual(oscTypeCall.diagnostics, [
    {
      code: 'S002',
      severity: 'warning',
      message: "osc() type must resolve to a supported enum value: 'random'",
    },
  ])

  // Controls: string, enum member, and surface parameters still reject calls with S001.
  assert.throws(
    () => compileProgram('noise().text(text: random()).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String parameter 'text' requires a quoted string literal, got Call"),
  )
  assert.throws(
    () => compileProgram('noise().palette(index: random()).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": Invalid enum value for 'index' in palette()"),
  )
  assert.throws(
    () => compileProgram('noise().blendMode(blendTex: hsv(1, 2, 3)).write(o0)'),
    (error) => error.code === 'S001' && /Unknown effect "hsv"/.test(error.message),
  )

  // Surface parameters picking among effect chains still compile the chosen inline chain.
  const pickedSurface = compileProgram('noise().blendMode(blendTex: pick(noise(), cell())).write(o0)')
  assert.equal(stepParam(pickedSurface, 'mixer/blendMode', 'blendTex').kind, 'surface')
  assert.deepEqual(pickedSurface.diagnostics, [])

  // Non-surface parameters picking among unknown calls still emit S002 and fall back to default.
  const pickedUnknown = compileProgram('solid(color: pick(hsv(1, 1, 1), rgb(1, 0, 0))).write(o0)')
  assert.deepEqual(stepParam(pickedUnknown, 'synth/solid', 'color'), [0.5, 0.5, 0.5])
  assert.deepEqual(pickedUnknown.diagnostics, [
    {
      code: 'S002',
      severity: 'warning',
      message: "Argument out of range for 'color' in solid()",
    },
  ])

  // An unknown call nested inside an array argument warns once per element that
  // could not be coerced, so the count follows the nesting depth.
  const nestedUnknown = compileProgram('solid(color: [random(), [random()]]).write(o0)')
  assert.deepEqual(stepParam(nestedUnknown, 'synth/solid', 'color'), [0, 0])
  assert.deepEqual(
    nestedUnknown.diagnostics.map((item) => `${item.code}:${item.message}`),
    [
      "S002:Array element must be a number for 'color' in solid()",
      "S002:Array element must be a number for 'color' in solid()",
    ],
  )

  // A unary plus leaves the deferred call alone (`+random()` stays a deferred
  // value and falls back exactly like `random()`), while a unary minus needs a
  // number and rejects the call instead of folding it.
  const plusCall = compileProgram('media(rotation: +random()).write(o0)')
  const mediaRotationDefault = stepParam(compileProgram('media().write(o0)'), 'synth/media', 'rotation')
  assert.equal(stepParam(plusCall, 'synth/media', 'rotation'), mediaRotationDefault)
  assert.deepEqual(plusCall.diagnostics.map((item) => item.code), ['S002'])
  assert.throws(
    () => compileProgram('media(rotation: -random()).write(o0)'),
    (error) => error.constructor.name === 'DslError' && /Expected number/.test(error.message),
  )
  // The operand decides which random call folds. `rand()` resolves at compile
  // time even under a sign (so `-rand(0, 0)` folds to -0, sign preserved),
  // while `chance()` under the sign is not a fold and the sign itself is
  // refused at its own column.
  assert.ok(Object.is(stepParam(compileProgram('media(rotation: -rand(0, 0)).write(o0)'), 'synth/media', 'rotation'), -0))
  const signedChance = (body) => {
    try {
      compileProgram(body)
    } catch (error) {
      return error
    }
    return assert.fail(`${body} must not compile`)
  }
  const chanceMinus = signedChance('media(rotation: -chance(0.5)).write(o0)')
  assert.equal(chanceMinus.code, 'S012')
  assert.equal(chanceMinus.line, 3)
  // `-chance` starts at column 17, one left of the call name at 18.
  assert.equal(chanceMinus.column, 17)
  const plusChance = compileProgram('media(rotation: +chance(0.5)).write(o0)')
  assert.ok([0, 1].includes(stepParam(plusChance, 'synth/media', 'rotation')))
  assert.deepEqual(plusChance.diagnostics, [])
  // An array element keeps the sign's value when the element itself resolves.
  const signedArray = compileProgram('solid(color: [chance(0.5), 1, 0]).write(o0)')
  assert.deepEqual(stepParam(signedArray, 'synth/solid', 'color'), [0, 1, 0])
  assert.deepEqual(signedArray.diagnostics.map((item) => item.code), ['S002'])
})

test('tokenizeDsl matches the pinned upstream lexer on escapes and number forms when NM_REFERENCE_ROOT is set', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const { lex } = await import(pathToFileURL(resolve(process.env.NM_REFERENCE_ROOT, 'shaders', 'src', 'lang', 'lexer.js')).href)
  for (const literal of ['"a\\nb"', '"\\u00e9"', '"a\\tb"', '"a\\"b"', '"a\\\\b"', "'a\\nb'", '"a\\\nb"']) {
    const refToken = lex(literal)[0]
    const cpuToken = tokenizeDsl(literal)[0]
    assert.equal(cpuToken.value, refToken.lexeme, literal)
  }
  for (const snippet of ['1e1', '.5e+1', '1.', '1.e2', '0.5', '.5', '1.5']) {
    const refLexemes = lex(snippet).filter((t) => t.type !== 'EOF').map((t) => t.lexeme)
    const cpuLexemes = tokenizeDsl(snippet).filter((t) => t.type !== 'eof').map((t) => t.lexeme)
    assert.deepEqual(cpuLexemes, refLexemes, snippet)
  }
})
