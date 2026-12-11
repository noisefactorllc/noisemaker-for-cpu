import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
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
