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

// GAP-078 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, effectId, parameter, expected, search = 'synth, filter'] of [
  ['8-digit hex on vec3 cellNoise.paletteOffset', 'cellNoise(paletteOffset: #ff0000ff).write(o0)', 'classicNoisedeck/cellNoise', 'paletteOffset', [1, 0, 0], 'classicNoisedeck\nshaders 1'],
  [
    'randColor() on vec3 cellNoise.paletteOffset',
    'cellNoise(paletteOffset: randColor()).write(o0)',
    'classicNoisedeck/cellNoise',
    'paletteOffset',
    [0.043137254901960784, 0.023529411764705882, 0.01568627450980392],
    'classicNoisedeck\nshaders 1',
  ],
  ['6-digit hex on vec4 remap.zone0_bounds', 'remap(zone0_bounds: #ff0000).write(o0)', 'synth/remap', 'zone0_bounds', [1, 0, 0, 1]],
  ['3-digit hex on vec4 remap.zone0_bounds', 'remap(zone0_bounds: #abc).write(o0)', 'synth/remap', 'zone0_bounds', [0xaa / 255, 0xbb / 255, 0xcc / 255, 1]],
  ['3-digit hex on vec3 cellNoise.paletteOffset', 'cellNoise(paletteOffset: #abc).write(o0)', 'classicNoisedeck/cellNoise', 'paletteOffset', [0xaa / 255, 0xbb / 255, 0xcc / 255], 'classicNoisedeck\nshaders 1'],
  ['3-digit hex on solid.color', 'solid(color: #abc).write(o0)', 'synth/solid', 'color', [0xaa / 255, 0xbb / 255, 0xcc / 255]],
  ['3-digit hex on text.color', 'noise().text(color: #abc).write(o0)', 'filter/text', 'color', [0xaa / 255, 0xbb / 255, 0xcc / 255]],
  ['zero-alpha 8-digit hex on vec4 remap.zone0_bounds', 'remap(zone0_bounds: #ff000000).write(o0)', 'synth/remap', 'zone0_bounds', [1, 0, 0, 0]],
  ['8-digit hex on media.bgColor keeps alpha', 'media(bgColor: #ff000080).write(o0)', 'synth/media', 'bgColor', [1, 0, 0, 0x80 / 255]],
  ['8-digit hex on vec3 grade.shadowTint drops alpha', 'noise().grade(shadowTint: #ff000080).write(o0)', 'filter/grade', 'shadowTint', [1, 0, 0]],
  ['let-bound 8-digit hex on vec3 cellNoise.paletteOffset', 'let c = #ff0000ff\ncellNoise(paletteOffset: c).write(o0)', 'classicNoisedeck/cellNoise', 'paletteOffset', [1, 0, 0], 'classicNoisedeck\nshaders 1'],
  ['let-bound 6-digit hex on vec4 remap.zone0_bounds', 'let c = #ff0000\nremap(zone0_bounds: c).write(o0)', 'synth/remap', 'zone0_bounds', [1, 0, 0, 1]],
  [
    'part use override 6-digit hex on vec4 remap.zone0_bounds',
    'part p {\n  let k = vec4(0, 0, 1, 1)\n  remap(zone0_bounds: k)\n}\nuse(p, k: #ff0000).write(o0)',
    'synth/remap',
    'zone0_bounds',
    [1, 0, 0, 1],
  ],
]) {
  test(`GAP-078 color width adaptation (${label}) accepts with no diagnostics`, () => {
    const compiled = compileProgram(body, search)
    const actual = stepParam(compiled, effectId, parameter)
    assert.equal(actual.length, expected.length)
    expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) < 1e-12, `${label}[${index}]`))
    assert.deepEqual(compiled.diagnostics, [])
  })
}

for (const [label, body, effectId, parameter, expected, search = 'synth, filter'] of [
  ['unknown bare ident on solid.color', 'solid(color: zzz).write(o0)', 'synth/solid', 'color', [0.5, 0.5, 0.5]],
  ['unknown bare ident on cellNoise.paletteOffset', 'cellNoise(paletteOffset: zzz).write(o0)', 'classicNoisedeck/cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
  ['unknown bare ident on remap.zone0_bounds', 'remap(zone0_bounds: zzz).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 1, 1]],
]) {
  test(`GAP-078 bare identifier fallback (${label}) resolves to default with no diagnostics`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

for (const [label, body, effectId, callName, parameter, expected, search = 'synth, filter'] of [
  ['number on solid.color', 'solid(color: 123).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  ['true on solid.color', 'solid(color: true).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  ['false on solid.color', 'solid(color: false).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  ['dotted foo.bar on solid.color', 'solid(color: foo.bar).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  ['dotted oscKind.tri on solid.color', 'solid(color: oscKind.tri).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  ['vec2 on solid.color', 'solid(color: vec2(1, 2)).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  ['let-bound number on solid.color', 'let c = 123\nsolid(color: c).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  [
    'part use override number on solid.color',
    'part p {\n  let k = #ff0000\n  solid(color: k)\n}\nuse(p, k: 123).write(o0)',
    'synth/solid',
    'solid',
    'color',
    [0.5, 0.5, 0.5],
  ],
  ['pick selects number on solid.color', 'solid(color: pick(123, #ff0000)).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  ['unary plus number on solid.color', 'solid(color: +123).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5]],
  ['number on text.color', 'noise().text(color: 123).write(o0)', 'filter/text', 'text', 'color', [1, 1, 1]],
  ['number on fractal.bgColor', 'fractal(bgColor: 123).write(o0)', 'classicNoisedeck/fractal', 'fractal', 'bgColor', [0, 0, 0], 'classicNoisedeck'],
  ['number on vec3 cellNoise.paletteOffset', 'cellNoise(paletteOffset: 123).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
  ['bool on vec3 cellNoise.paletteOffset', 'cellNoise(paletteOffset: true).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
  ['dotted foo.bar on vec3 cellNoise.paletteOffset', 'cellNoise(paletteOffset: foo.bar).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
  ['vec2 on vec3 cellNoise.paletteOffset', 'cellNoise(paletteOffset: vec2(1, 2)).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
  ['vec4 on vec3 cellNoise.paletteOffset', 'cellNoise(paletteOffset: vec4(1, 0, 0, 1)).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
  ['let-bound number on vec3 cellNoise.paletteOffset', 'let v = 123\ncellNoise(paletteOffset: v).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
  [
    'part use override number on vec3 cellNoise.paletteOffset',
    'part p {\n  let k = vec3(1, 0, 0)\n  cellNoise(paletteOffset: k)\n}\nuse(p, k: 123).write(o0)',
    'classicNoisedeck/cellNoise',
    'cellNoise',
    'paletteOffset',
    [0.5, 0.5, 0.5],
    'classicNoisedeck\nshaders 1',
  ],
  ['number on vec3 lighting.lightDirection', 'noise().lighting(lightDirection: 123).write(o0)', 'filter/lighting', 'lighting', 'lightDirection', [0.5, 0.5, 1]],
  ['number on vec3 grade.shadowTint', 'noise().grade(shadowTint: 123).write(o0)', 'filter/grade', 'grade', 'shadowTint', [0.5, 0.5, 0.5]],
  ['number on vec4 remap.zone0_bounds', 'remap(zone0_bounds: 123).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 1, 1]],
  ['bool on vec4 remap.zone0_bounds', 'remap(zone0_bounds: true).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 1, 1]],
  ['dotted foo.bar on vec4 remap.zone0_bounds', 'remap(zone0_bounds: foo.bar).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 1, 1]],
  ['vec2 on vec4 remap.zone0_bounds', 'remap(zone0_bounds: vec2(1, 2)).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 1, 1]],
  ['empty vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4()).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 1, 1]],
  ['short vec4 on remap.zone0_bounds', 'remap(zone0_bounds: vec4(0, 0, 1)).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 1, 1]],
  ['short vec2 on media.imageSize', 'media(imageSize: vec2(7)).write(o0)', 'synth/media', 'media', 'imageSize', [1024, 1024]],
  ['long vec2 on media.imageSize', 'media(imageSize: vec2(1, 2, 3)).write(o0)', 'synth/media', 'media', 'imageSize', [1024, 1024]],
  ['vec3 on media.imageSize', 'media(imageSize: vec3(1, 2, 3)).write(o0)', 'synth/media', 'media', 'imageSize', [1024, 1024]],
  ['8-digit hex on media.imageSize', 'media(imageSize: #ff0000ff).write(o0)', 'synth/media', 'media', 'imageSize', [1024, 1024]],
  ['vec2 on media.bgColor', 'media(bgColor: vec2(1, 2)).write(o0)', 'synth/media', 'media', 'bgColor', [0, 0, 0]],
  ['vec3 with four components on media.bgColor', 'media(bgColor: vec3(1, 2, 3, 4)).write(o0)', 'synth/media', 'media', 'bgColor', [0, 0, 0]],
  ['empty vec2 on media.imageSize', 'media(imageSize: vec2()).write(o0)', 'synth/media', 'media', 'imageSize', [1024, 1024]],
  ['vec4 on media.imageSize', 'media(imageSize: vec4(1, 2, 3, 4)).write(o0)', 'synth/media', 'media', 'imageSize', [1024, 1024]],
  ['short vec3 on grade.shadowTint', 'noise().grade(shadowTint: vec3(1, 2)).write(o0)', 'filter/grade', 'grade', 'shadowTint', [0.5, 0.5, 0.5]],
  ['empty vec3 on grade.shadowTint', 'noise().grade(shadowTint: vec3()).write(o0)', 'filter/grade', 'grade', 'shadowTint', [0.5, 0.5, 0.5]],
  ['vec4 on vec3 cellNoise.paletteOffset', 'cellNoise(paletteOffset: vec4(1, 2, 3, 4)).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0.5, 0.5, 0.5], 'classicNoisedeck\nshaders 1'],
  ['vec3 with two components on grade.shadowTint', 'noise().grade(shadowTint: vec3(1, 2)).write(o0)', 'filter/grade', 'grade', 'shadowTint', [0.5, 0.5, 0.5]],
  ['quoted component in vec3 on cellNoise.paletteOffset', 'cellNoise(paletteOffset: vec3("x", 0, 0)).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0, 0, 0], 'classicNoisedeck\nshaders 1'],
  ['dotted component in vec3 on grade.shadowTint', 'noise().grade(shadowTint: vec3(foo.bar, 0, 0)).write(o0)', 'filter/grade', 'grade', 'shadowTint', [0, 0, 0]],
  ['let-bound number on vec4 remap.zone0_bounds', 'let z = 123\nremap(zone0_bounds: z).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 1, 1]],
  [
    'part use override number on vec4 remap.zone0_bounds',
    'part p {\n  let k = vec4(0, 0, 1, 1)\n  remap(zone0_bounds: k)\n}\nuse(p, k: 123).write(o0)',
    'synth/remap',
    'remap',
    'zone0_bounds',
    [0, 0, 1, 1],
  ],
]) {
  test(`GAP-078 invalid non-string fallback (${label}) resolves to default with S002 warning`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [
      {
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in ${callName}()`,
      },
    ])
  })
}

test('GAP-078 controls: valid hex/vector/randColor, S001 string literals, S003 pending lets, the osc() call fallback, and strict JS API remain intact', () => {
  assert.deepEqual(stepParam(compileProgram('solid(color: #ff0000ff).write(o0)'), 'synth/solid', 'color'), [1, 0, 0, 1])
  assert.deepEqual(stepParam(compileProgram('solid(color: pick(#ff0000, 123)).write(o0)'), 'synth/solid', 'color'), [1, 0, 0])
  assert.equal(stepParam(compileProgram('remap(zone0_bounds: randColor()).write(o0)'), 'synth/remap', 'zone0_bounds').length, 4)
  assert.throws(
    () => compileProgram('solid(color: "#ff0000").write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for color parameter 'color'"),
  )
  assert.throws(
    () => compileProgram('solid(color: zzz).write(o0)\nlet zzz = #ff0000'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  const oscCall = compileProgram('solid(color: osc(sine)).write(o0)')
  assert.deepEqual(stepParam(oscCall, 'synth/solid', 'color'), stepParam(compileProgram('solid().write(o0)'), 'synth/solid', 'color'))
  assert.deepEqual(oscCall.diagnostics, [{ code: 'S002', severity: 'warning', message: "Argument out of range for 'color' in solid()" }])
  const solid = registry.resolve('solid', ['synth'])
  assert.throws(() => solid.normalizeArguments([{ name: 'color', value: 123 }]), /must be an RGB or RGBA color/)
  const cellNoise = compileProgram('cellNoise().write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].definition
  assert.throws(() => cellNoise.normalizeArguments([{ name: 'paletteOffset', value: 123 }]), /must be a vec3/)
  const remap = registry.resolve('remap', ['synth'])
  assert.throws(() => remap.normalizeArguments([{ name: 'zone0_bounds', value: 123 }]), /must be a vec4/)
})

// Non-finite components: once the fallback has fired for a color constructor,
// that constructor reports once for the whole tuple (no value detail), whether
// or not the registered default is itself a tuple; a numeric vector or array
// literal reports one per offending component with its value. Every case falls
// back to the registered default exactly once. Expected text and values come
// from this checkout's compiler; no upstream tree is vendored here.
const NAN_GOT = ' (got NaN, requires a finite number)'
const INF_GOT = ' (got Infinity, requires a finite number)'
const NULL_GOT = ' (got null, requires a finite number)'

for (const [label, body, effectId, parameter, expected, details, search = 'synth, filter'] of [
  ['inline NaN on vec2 media.imageSize', 'media(imageSize: vec2(0 / 0, 8)).write(o0)', 'synth/media', 'imageSize', [1024, 1024], [NAN_GOT]],
  ['cloned Infinity on vec2 media.imageSize', 'let size = vec2(1 / 0, 8)\nmedia(imageSize: size).write(o0)', 'synth/media', 'imageSize', [1024, 1024], [NULL_GOT]],
  ['inline NaN on vec4 remap.zone0_bounds', 'remap(zone0_bounds: vec4(0, 0, 0 / 0, 1)).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 1, 1], [NAN_GOT]],
  ['inline Infinity in array literal on vec4 remap.zone0_bounds', 'remap(zone0_bounds: [0, 0, 1 / 0, 1]).write(o0)', 'synth/remap', 'zone0_bounds', [0, 0, 1, 1], [INF_GOT]],
  ['inline NaN in array literal on color solid.color includes the value', 'solid(color: [1, 0 / 0, 0]).write(o0)', 'synth/solid', 'color', [0.5, 0.5, 0.5], [NAN_GOT]],
  ['vec4 NaN on color media.bgColor reports without a value', 'media(bgColor: vec4(1, 0 / 0, 0, 1)).write(o0)', 'synth/media', 'bgColor', [0, 0, 0], ['']],
]) {
  test(`GAP-078 non-finite component (${label}) falls back to the default`, () => {
    const callName = effectId.split('/')[1]
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, details.map((detail) => ({
      code: 'S002',
      severity: 'warning',
      message: `Argument out of range for '${parameter}' in ${callName}()${detail}`,
    })))
  })
}

test('GAP-078 non-finite components report once per color tuple but once per vec component', () => {
  const messages = (body) => compileProgram(body).diagnostics.map((entry) => entry.message)
  assert.deepEqual(messages('solid(color: vec3(0 / 0, 0, 1 / 0)).write(o0)'), [
    "Argument out of range for 'color' in solid()",
  ])
  // text.color's registered default is the string '#ffffff', so this case guards
  // against the fallback being reported by a second branch after substitution.
  assert.deepEqual(messages('noise().text(color: vec3(0 / 0, 0, 1 / 0)).write(o0)'), [
    "Argument out of range for 'color' in text()",
  ])
  assert.deepEqual(messages('noise().text(color: vec4(1 / 0, 1 / 0, 0, 1)).write(o0)'), [
    "Argument out of range for 'color' in text()",
  ])
  assert.deepEqual(messages('media(imageSize: vec2(0 / 0, 1 / 0)).write(o0)'), [
    `Argument out of range for 'imageSize' in media()${NAN_GOT}`,
    `Argument out of range for 'imageSize' in media()${INF_GOT}`,
  ])
})

test('GAP-078 array literals keep the authored length at the compiler boundary', () => {
  // Array literals are not length-gated by the compiler, so the authored tuple
  // reaches the step as written. This is the pinned behaviour of the sibling
  // array-literal suites; the effect validator still rejects such a tuple, so
  // the tests only pin what the compiler emits.
  const compiled = compileProgram('media(imageSize: [1, 2, 3]).write(o0)')
  assert.deepEqual(stepParam(compiled, 'synth/media', 'imageSize'), [1, 2, 3])
  assert.deepEqual(compiled.diagnostics, [])
  const media = registry.resolve('media', ['synth'])
  assert.throws(() => media.normalizeArguments([{ name: 'imageSize', value: [1, 2, 3] }]), /must be a vec2/)
})
