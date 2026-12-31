import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function stepParam(compiled, effectId, parameter) {
  return compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === effectId).params[parameter]
}

function assertAuthorityS001(body, message, search = 'synth, filter') {
  assert.throws(
    () => compileProgram(body, search),
    (error) => {
      assert.equal(error.code, 'S001', `${body}: expected S001, got ${error.code ?? 'none'} (${error.message})`)
      assert.equal(error.message, `${error.sourceName}:${error.line}:${error.column}: ${message}`, body)
      return true
    },
    body,
  )
}

// GAP-074 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/renderer/canvas.js,
// shaders/src/lang/validator.js).

for (const [label, body, parameter, search = 'synth, filter'] of [
  ['direct quoted hex on solid.color', 'solid(color: "#ff0000").write(o0)', 'color'],
  ['direct quoted word on solid.color', 'solid(color: "red").write(o0)', 'color'],
  ['positional quoted hex on solid.color', 'solid("#ff0000").write(o0)', 'color'],
  ['unary plus quoted hex on solid.color', 'solid(color: +"#ff0000").write(o0)', 'color'],
  ['unary plus quoted word on solid.color', 'solid(color: +"red").write(o0)', 'color'],
  ['let-bound quoted hex on solid.color', 'let c = "#ff0000"\nsolid(color: c).write(o0)', 'color'],
  ['let-bound quoted word on solid.color', 'let c = "red"\nsolid(color: c).write(o0)', 'color'],
  [
    'part use override quoted hex on solid.color',
    'part p {\n  let k = #00ff00\n  solid(color: k)\n}\nuse(p, k: "#ff0000").write(o0)',
    'color',
  ],
  [
    'part use override quoted word on solid.color',
    'part p {\n  let k = #00ff00\n  solid(color: k)\n}\nuse(p, k: "red").write(o0)',
    'color',
  ],
  ['pick selects quoted hex on solid.color', 'solid(color: pick("#ff0000", #00ff00)).write(o0)', 'color'],
  ['pick selects quoted word on solid.color', 'solid(color: pick("red", #00ff00)).write(o0)', 'color'],
  ['direct quoted hex on text.color', 'noise().text(color: "#ff0000").write(o0)', 'color'],
  ['direct quoted hex on media.bgColor', 'media(bgColor: "#ff0000").write(o0)', 'bgColor'],
  ['direct quoted hex on fractal.bgColor', 'fractal(bgColor: "#ff0000").write(o0)', 'bgColor', 'classicNoisedeck'],
  ['direct quoted word on vec4 remap.zone0_bounds', 'remap(zone0_bounds: "x").write(o0)', 'zone0_bounds'],
  ['direct quoted hex8 on vec4 remap.zone0_bounds', 'remap(zone0_bounds: "#ff0000ff").write(o0)', 'zone0_bounds'],
  ['let-bound quoted string on vec4 remap.zone0_bounds', 'let z = "x"\nremap(zone0_bounds: z).write(o0)', 'zone0_bounds'],
  [
    'part use override quoted string on vec4 remap.zone0_bounds',
    'part p {\n  let k = #ff0000ff\n  remap(zone0_bounds: k)\n}\nuse(p, k: "x").write(o0)',
    'zone0_bounds',
  ],
  ['pick selects quoted string on vec4 remap.zone0_bounds', 'remap(zone0_bounds: pick(#ff0000ff, "x")).write(o0)', 'zone0_bounds'],
  ['unary plus quoted string on vec4 remap.zone0_bounds', 'remap(zone0_bounds: +"x").write(o0)', 'zone0_bounds'],
]) {
  test(`GAP-074 color/vec4 parameter (${label}) reports S001`, () => {
    assertAuthorityS001(body, `String literal not allowed for color parameter '${parameter}'`, search)
  })
}

for (const [label, body, parameter, search = 'synth, filter'] of [
  ['direct quoted string on cellNoise.paletteOffset', 'cellNoise(paletteOffset: "x").write(o0)', 'paletteOffset', 'classicNoisedeck\nshaders 1'],
  ['direct quoted hex on cellNoise.paletteOffset', 'cellNoise(paletteOffset: "#ff0000").write(o0)', 'paletteOffset', 'classicNoisedeck\nshaders 1'],
  ['direct quoted string on lighting.lightDirection', 'noise().lighting(lightDirection: "x").write(o0)', 'lightDirection'],
  ['direct quoted string on grade.shadowTint', 'noise().grade(shadowTint: "x").write(o0)', 'shadowTint'],
  ['direct quoted string on celShading.lightDirection', 'noise().celShading(lightDirection: "x").write(o0)', 'lightDirection'],
  ['let-bound quoted string on cellNoise.paletteOffset', 'let v = "x"\ncellNoise(paletteOffset: v).write(o0)', 'paletteOffset', 'classicNoisedeck\nshaders 1'],
  [
    'part use override quoted string on cellNoise.paletteOffset',
    'part p {\n  let k = vec3(1, 0, 0)\n  cellNoise(paletteOffset: k)\n}\nuse(p, k: "x").write(o0)',
    'paletteOffset',
    'classicNoisedeck\nshaders 1',
  ],
  [
    'pick selects quoted string on cellNoise.paletteOffset',
    'cellNoise(paletteOffset: pick(vec3(1, 0, 0), "x")).write(o0)',
    'paletteOffset',
    'classicNoisedeck\nshaders 1',
  ],
  ['unary plus quoted string on cellNoise.paletteOffset', 'cellNoise(paletteOffset: +"x").write(o0)', 'paletteOffset', 'classicNoisedeck\nshaders 1'],
]) {
  test(`GAP-074 vec3 parameter (${label}) reports S001`, () => {
    assertAuthorityS001(body, `String literal not allowed for vec3 parameter '${parameter}'`, search)
  })
}

for (const [label, body, parameter] of [
  ['direct quoted string on media.imageSize', 'media(imageSize: "x").write(o0)', 'imageSize'],
  ['let-bound quoted string on media.imageSize', 'let s = "x"\nmedia(imageSize: s).write(o0)', 'imageSize'],
  [
    'part use override quoted string on media.imageSize',
    'part p {\n  let k = vec2(64, 64)\n  media(imageSize: k)\n}\nuse(p, k: "x").write(o0)',
    'imageSize',
  ],
  ['pick selects quoted string on media.imageSize', 'media(imageSize: pick(vec2(64, 64), "x")).write(o0)', 'imageSize'],
  ['unary plus quoted string on media.imageSize', 'media(imageSize: +"x").write(o0)', 'imageSize'],
]) {
  test(`GAP-074 vec2 parameter (${label}) reports S001`, () => {
    assertAuthorityS001(
      body,
      `String literal not allowed for numeric parameter '${parameter}' - strings are only valid for type: "string" parameters`,
    )
  })
}

test('GAP-074 controls: hex colors, vectors, randColor(), and unselected pick branches remain accepted', () => {
  assert.deepEqual(compileProgram('solid(color: #ff0000).write(o0)').chains[0].steps[0].params.color, [1, 0, 0])
  assert.deepEqual(compileProgram('let c = #ff0000\nsolid(color: c).write(o0)').chains[0].steps[0].params.color, [1, 0, 0])
  assert.deepEqual(
    compileProgram('part p {\n  let k = #00ff00\n  solid(color: k)\n}\nuse(p, k: #ff0000).write(o0)').chains[0].steps[0].params.color,
    [1, 0, 0],
  )
  assert.deepEqual(compileProgram('solid(color: pick(#00ff00, "#ff0000")).write(o0)').chains[0].steps[0].params.color, [0, 1, 0])
  assert.deepEqual(compileProgram('solid(color: [1, 0, 0]).write(o0)').chains[0].steps[0].params.color, [1, 0, 0])
  assert.deepEqual(compileProgram('solid(color: vec3(1, 0, 0)).write(o0)').chains[0].steps[0].params.color, [1, 0, 0])
  assert.deepEqual(compileProgram('solid(color: vec4(1, 0, 0, 1)).write(o0)').chains[0].steps[0].params.color, [1, 0, 0, 1])
  assert.equal(compileProgram('solid(color: randColor()).write(o0)').chains[0].steps[0].params.color.length, 4)
  assert.deepEqual(compileProgram('cellNoise(paletteOffset: #ff0000).write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].params.paletteOffset, [1, 0, 0])
  assert.deepEqual(compileProgram('cellNoise(paletteOffset: vec3(1, 0, 0)).write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].params.paletteOffset, [1, 0, 0])
  assert.deepEqual(
    compileProgram('cellNoise(paletteOffset: pick("x", vec3(1, 0, 0))).write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].params.paletteOffset,
    [1, 0, 0],
  )
  assert.deepEqual(compileProgram('remap(zone0_bounds: #ff0000ff).write(o0)').chains[0].steps[0].params.zone0_bounds, [1, 0, 0, 1])
  assert.deepEqual(compileProgram('remap(zone0_bounds: vec4(0, 0, 1, 1)).write(o0)').chains[0].steps[0].params.zone0_bounds, [0, 0, 1, 1])
  assert.deepEqual(compileProgram('remap(zone0_bounds: pick("x", #ff0000ff)).write(o0)').chains[0].steps[0].params.zone0_bounds, [1, 0, 0, 1])
  assert.deepEqual(compileProgram('media(imageSize: vec2(64, 64)).write(o0)').chains[0].steps[0].params.imageSize, [64, 64])
  assert.deepEqual(compileProgram('media(imageSize: pick("x", vec2(64, 64))).write(o0)').chains[0].steps[0].params.imageSize, [64, 64])
})

// Hex widths: #RGB and #RRGGBB expand to 3 components, #RRGGBBAA keeps alpha.
// Every other '#<hex>' length is not a color token at all (L001 at the '#'),
// including 4- and 7-digit forms and a run followed by an identifier char.
test('hex color literals accept only 3, 6, or 8 digits and expand by width', () => {
  const color = (body) => compileProgram(body).chains[0].steps[0].params.color
  assert.deepEqual(color('solid(color: #f00).write(o0)'), [1, 0, 0])
  assert.deepEqual(color('solid(color: #F0A).write(o0)'), [1, 0, 2 / 3])
  assert.deepEqual(color('solid(color: #aabbcc).write(o0)'), [0xaa / 255, 0xbb / 255, 0xcc / 255])
  assert.deepEqual(color('solid(color: #11223344).write(o0)'), [0x11 / 255, 0x22 / 255, 0x33 / 255, 0x44 / 255])
  assert.deepEqual(color('solid(color: #00000000).write(o0)'), [0, 0, 0, 0])
  assert.deepEqual(compileProgram('remap(zone0_bounds: #abc).write(o0)').chains[0].steps[0].params.zone0_bounds, [0xaa / 255, 0xbb / 255, 0xcc / 255, 1])
  assert.deepEqual(compileProgram('cellNoise(paletteOffset: #11223344).write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].params.paletteOffset, [0x11 / 255, 0x22 / 255, 0x33 / 255])
  for (const literal of ['#ff', '#abcd', '#ff000', '#ff0000f', '#ff0000fff', '#f00z']) {
    assert.throws(
      () => compileProgram(`solid(color: ${literal}).write(o0)`),
      (error) => error.code === 'L001' && error.message.endsWith(': Unexpected character "#"'),
      literal,
    )
  }
})

// A vector constructor whose arity does not match, or whose component is not a
// number, warns S002 once and falls back to the registered default.
for (const [label, body, effectId, parameter, expected, search = 'synth, filter'] of [
  ['vec2 with one component on media.imageSize', 'media(imageSize: vec2(7)).write(o0)', 'synth/media', 'imageSize', [1024, 1024]],
  ['vec2 with three components on media.imageSize', 'media(imageSize: vec2(1, 2, 3)).write(o0)', 'synth/media', 'imageSize', [1024, 1024]],
  ['empty vec2 on media.imageSize', 'media(imageSize: vec2()).write(o0)', 'synth/media', 'imageSize', [1024, 1024]],
  ['vec3 on media.imageSize', 'media(imageSize: vec3(1, 2, 3)).write(o0)', 'synth/media', 'imageSize', [1024, 1024]],
  ['vec4 with three components on remap.zone0_bounds', 'remap(zone0_bounds: vec4(0, 0, 1)).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 1, 1]],
  ['empty vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4()).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 1, 1]],
  ['vec3 with four components on solid.color', 'solid(color: vec3(1, 2, 3, 4)).write(o0)', 'synth/solid', 'color', [0.5, 0.5, 0.5]],
  ['vec4 with three components on solid.color', 'solid(color: vec4(1, 0, 0)).write(o0)', 'synth/solid', 'color', [0.5, 0.5, 0.5]],
  ['vec2 on text.color', 'noise().text(color: vec2(1, 2)).write(o0)', 'filter/text', 'color', [1, 1, 1]],
  ['vec3 with two components on grade.shadowTint', 'noise().grade(shadowTint: vec3(1, 2)).write(o0)', 'filter/grade', 'shadowTint', [0.5, 0.5, 0.5]],
  ['vec3 with two components on cellNoise.paletteOffset', 'cellNoise(paletteOffset: vec3(1, 2)).write(o0)', 'classicNoisedeck/cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
]) {
  test(`vector arity diagnostics (${label}) warns S002 and resolves to the default`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics.map(({ code, severity }) => ({ code, severity })), [{ code: 'S002', severity: 'warning' }])
  })
}

// A non-numeric component inside a correctly-sized vecN (null keyword, bool, hex,
// quoted string, dotted identifier) zeroes only that component: one S002 per
// offending component naming the effect, the slot count is preserved and the
// parameter is not replaced by its default. A non-finite number (or a non-finite
// scalar routed through a `let`, which clones to null) instead reports each
// offending component with its value and then falls back to the registered
// default once for the whole tuple - see dsl-vector-defaults.test.js and
// dsl-vector-array-elements.test.js GAP-091. Wrong arity also replaces the whole
// parameter (covered above).

for (const [label, body, effectId, parameter, expected, warnings, callName, detail = '', search = 'synth, filter'] of [
  ['null component in vec2 on media.imageSize', 'media(imageSize: vec2(null, 8)).write(o0)', 'synth/media', 'imageSize', [0, 8], 1, 'media'],
  ['boolean component in vec2 on media.imageSize', 'media(imageSize: vec2(true, 8)).write(o0)', 'synth/media', 'imageSize', [0, 8], 1, 'media'],
  ['numeric then null in vec2 on media.imageSize', 'media(imageSize: vec2(8, null)).write(o0)', 'synth/media', 'imageSize', [8, 0], 1, 'media'],
  ['boolean component in vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4(false, 0, 0, 1)).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 0, 1], 1, 'remap'],
  ['null component in vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4(0, null, 0, 1)).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 0, 1], 1, 'remap'],
  ['two non-numeric components in vec3 on cellNoise.paletteOffset', 'cellNoise(paletteOffset: vec3(true, 1, null)).write(o0)', 'classicNoisedeck/cellNoise', 'paletteOffset', [0, 1, 0], 2, 'cellNoise', '', 'classicNoisedeck\nshaders 1'],
  ['hex component in vec2 on media.imageSize', 'media(imageSize: vec2(#abc, 1)).write(o0)', 'synth/media', 'imageSize', [0, 1], 1, 'media'],
  ['quoted component in vec3 on cellNoise.paletteOffset', 'cellNoise(paletteOffset: vec3("x", 0, 0)).write(o0)', 'classicNoisedeck/cellNoise', 'paletteOffset', [0, 0, 0], 1, 'cellNoise', '', 'classicNoisedeck\nshaders 1'],
  ['dotted component in vec3 on grade.shadowTint', 'noise().grade(shadowTint: vec3(foo.bar, 0, 0)).write(o0)', 'filter/grade', 'shadowTint', [0, 0, 0], 1, 'grade'],
  ['infinite component in vec3 on grade.shadowTint', 'noise().grade(shadowTint: vec3(1, 2, 1/0)).write(o0)', 'filter/grade', 'shadowTint', [0.5, 0.5, 0.5], 1, 'grade', ' (got Infinity, requires a finite number)'],
  ['NaN component in vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4(0, 0, 1, 0/0)).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 1, 1], 1, 'remap', ' (got NaN, requires a finite number)'],
  // A color parameter whose registered default is a hex string is still one
  // fallback: the constructor reports once, not once per fallback branch.
  ['infinite component in vec4 on text.color', 'noise().text(color: vec4(1, 2, 1/0, 1)).write(o0)', 'filter/text', 'color', [1, 1, 1], 1, 'text'],
  ['NaN component in vec3 on text.color', 'noise().text(color: vec3(0/0, 0, 0)).write(o0)', 'filter/text', 'color', [1, 1, 1], 1, 'text'],
]) {
  test(`non-numeric vector component (${label}) warns once per offending component`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.equal(stepParam(compiled, effectId, parameter).length, expected.length)
    assert.deepEqual(
      compiled.diagnostics,
      Array.from({ length: warnings }, () => ({
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in ${callName}()${detail}`,
      })),
    )
  })
}

// GAP-074 element coercion and warning order. A wrong-width constructor
// replaces the whole parameter with its registered default, while a bad
// component inside a correctly sized constructor only zeroes that slot.
// Expectations are pinned to this checkout's compiler (src/dsl/compiler.js);
// no upstream source is vendored here, so none is cited.
for (const [label, body, effectId, parameter, expected, warnings, callName, detail = '', search = 'synth, filter'] of [
  ['quoted component in vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4("x", 0, 0, 1)).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 0, 1], 1, 'remap'],
  ['nested vec2 component in vec2 on media.imageSize', 'media(imageSize: vec2(vec2(1, 2), 3)).write(o0)', 'synth/media', 'imageSize', [0, 3], 1, 'media'],
  ['two NaN components in vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4(0, 0, 0 / 0, 0 / 0)).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 1, 1], 2, 'remap', ' (got NaN, requires a finite number)'],
]) {
  test(`GAP-074 element coercion (${label}) reports one S002 per bad component`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(
      compiled.diagnostics,
      Array.from({ length: warnings }, () => ({
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in ${callName}()${detail}`,
      })),
    )
  })
}

test('GAP-074 warning order follows parameter definition order, not authored order', () => {
  const compiled = compileProgram('media(imageSize: vec2(0 / 0, 8), bgColor: 123).write(o0)')
  assert.deepEqual(stepParam(compiled, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(stepParam(compiled, 'synth/media', 'bgColor'), [0, 0, 0])
  assert.deepEqual(compiled.diagnostics.map((entry) => entry.message), [
    "Argument out of range for 'bgColor' in media()",
    "Argument out of range for 'imageSize' in media() (got NaN, requires a finite number)",
  ])
})
