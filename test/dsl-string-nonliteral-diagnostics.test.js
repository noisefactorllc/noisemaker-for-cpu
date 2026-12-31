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

// GAP-082 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, param, kind] of [
  ['hex color on text.text', 'noise().text(text: #ff0000).write(o0)', 'text', 'Color'],
  ['unary plus hex color on text.text', 'noise().text(text: +#ff0000).write(o0)', 'text', 'Color'],
  ['randColor() on text.text', 'noise().text(text: randColor()).write(o0)', 'text', 'Color'],
  ['let-bound hex color on text.text', 'let c = #ff0000\nnoise().text(text: c).write(o0)', 'text', 'Color'],
  ['part use override hex color on text.text', 'part p {\n  let t = "hi"\n  text(text: t)\n}\nnoise().use(p, t: #ff0000).write(o0)', 'text', 'Color'],
  ['pick selects hex color on text.text', 'noise().text(text: pick(#ff0000, "hi")).write(o0)', 'text', 'Color'],
  ['vec2 on text.text', 'noise().text(text: vec2(1, 2)).write(o0)', 'text', 'Call'],
  ['vec3 on text.text', 'noise().text(text: vec3(1, 2, 3)).write(o0)', 'text', 'Call'],
  ['vec4 on text.text', 'noise().text(text: vec4(1, 2, 3, 4)).write(o0)', 'text', 'Call'],
  ['malformed vec2(1, true) on text.text', 'noise().text(text: vec2(1, true)).write(o0)', 'text', 'Call'],
  ['short vec3(1, 2) on text.text', 'noise().text(text: vec3(1, 2)).write(o0)', 'text', 'Call'],
  ['short vec4(1, 2, 3) on text.text', 'noise().text(text: vec4(1, 2, 3)).write(o0)', 'text', 'Call'],
  ['empty vec2() on text.text', 'noise().text(text: vec2()).write(o0)', 'text', 'Call'],
  ['unary plus malformed vec2(1, true) on text.text', 'noise().text(text: +vec2(1, true)).write(o0)', 'text', 'Call'],
  ['let-bound malformed vec2(1, true) on text.text', 'let v = vec2(1, true)\nnoise().text(text: v).write(o0)', 'text', 'Call'],
  ['part use override short vec3(1, 2) on text.text', 'part p {\n  let t = "hi"\n  text(text: t)\n}\nnoise().use(p, t: vec3(1, 2)).write(o0)', 'text', 'Call'],
  ['pick selects empty vec2() on text.text', 'noise().text(text: pick(vec2(), "hi")).write(o0)', 'text', 'Call'],
  ['unary plus vec2 on text.text', 'noise().text(text: +vec2(1, 2)).write(o0)', 'text', 'Call'],
  ['part use override vec2 on text.text', 'part p {\n  let t = "hi"\n  text(text: t)\n}\nnoise().use(p, t: vec2(1, 2)).write(o0)', 'text', 'Call'],
  ['pick selects vec2 on text.text', 'noise().text(text: pick(vec2(1, 2), "hi")).write(o0)', 'text', 'Call'],
  ['o0 on text.text', 'noise().text(text: o0).write(o0)', 'text', 'OutputRef'],
  ['unary plus o0 on text.text', 'noise().text(text: +o0).write(o0)', 'text', 'OutputRef'],
  ['let-bound o0 on text.text', 'let s = o0\nnoise().text(text: s).write(o0)', 'text', 'OutputRef'],
  ['part use override o0 on text.text', 'part p {\n  let t = "hi"\n  text(text: t)\n}\nnoise().use(p, t: o0).write(o0)', 'text', 'OutputRef'],
  ['pick selects o0 on text.text', 'noise().text(text: pick(o0, "hi")).write(o0)', 'text', 'OutputRef'],
  ['read(o1) on text.text', 'noise().text(text: read(o1)).write(o0)', 'text', 'Read'],
  ['unary plus read(o1) on text.text', 'noise().text(text: +read(o1)).write(o0)', 'text', 'Read'],
  ['let-bound read(o1) on text.text', 'let s = read(o1)\nnoise().text(text: s).write(o0)', 'text', 'Read'],
  ['part use override read(o1) on text.text', 'part p {\n  let t = "hi"\n  text(text: t)\n}\nnoise().use(p, t: read(o1)).write(o0)', 'text', 'Read'],
  ['pick selects read(o1) on text.text', 'noise().text(text: pick(read(o1), "hi")).write(o0)', 'text', 'Read'],
  ['s0 on text.text', 'noise().text(text: s0).write(o0)', 'text', 'SourceRef'],
  ['vol0 on text.text', 'noise().text(text: vol0).write(o0)', 'text', 'VolRef'],
  ['unary plus vol0 on text.text', 'noise().text(text: +vol0).write(o0)', 'text', 'VolRef'],
  ['let-bound vol0 on text.text', 'let v = vol0\nnoise().text(text: v).write(o0)', 'text', 'VolRef'],
  ['part use override vol0 on text.text', 'part p {\n  let t = "hi"\n  text(text: t)\n}\nnoise().use(p, t: vol0).write(o0)', 'text', 'VolRef'],
  ['pick selects vol0 on text.text', 'noise().text(text: pick(vol0, "hi")).write(o0)', 'text', 'VolRef'],
  ['geo0 on text.text', 'noise().text(text: geo0).write(o0)', 'text', 'GeoRef'],
  ['xyz0 on text.text', 'noise().text(text: xyz0).write(o0)', 'text', 'XyzRef'],
  ['vel0 on text.text', 'noise().text(text: vel0).write(o0)', 'text', 'VelRef'],
  ['rgba0 on text.text', 'noise().text(text: rgba0).write(o0)', 'text', 'RgbaRef'],
  ['mesh0 on text.text', 'noise().text(text: mesh0).write(o0)', 'text', 'MeshRef'],
  ['osc() on text.text', 'noise().text(text: osc()).write(o0)', 'text', 'Oscillator'],
  ['unary plus osc() on text.text', 'noise().text(text: +osc()).write(o0)', 'text', 'Oscillator'],
  ['let-bound osc() on text.text', 'let o = osc()\nnoise().text(text: o).write(o0)', 'text', 'Oscillator'],
  ['osc(sine) on text.text', 'noise().text(text: osc(sine)).write(o0)', 'text', 'Oscillator'],
  ['osc(type: sine) on text.text', 'noise().text(text: osc(type: sine)).write(o0)', 'text', 'Oscillator'],
  ['osc(freq: 1) on text.text', 'noise().text(text: osc(freq: 1)).write(o0)', 'text', 'Call'],
  ['multi-digit rgba12 on text.text', 'noise().text(text: rgba12).write(o0)', 'text', 'RgbaRef'],
  ['multi-digit mesh10 on text.text', 'noise().text(text: mesh10).write(o0)', 'text', 'MeshRef'],
  ['read3d(vol0, geo0) on text.text', 'noise().text(text: read3d(vol0, geo0)).write(o0)', 'text', 'Read3D'],
  ['read3d(vol0) on text.text', 'noise().text(text: read3d(vol0)).write(o0)', 'text', 'Read3D'],
  ['read3d(geo0) on text.text', 'noise().text(text: read3d(geo0)).write(o0)', 'text', 'Read3D'],
  ['read3d(zzz) on text.text', 'noise().text(text: read3d(zzz)).write(o0)', 'text', 'Read3D'],
  ['unary plus read3d(vol0) on text.text', 'noise().text(text: +read3d(vol0)).write(o0)', 'text', 'Read3D'],
  ['let-bound read3d(vol0) on text.text', 'let r = read3d(vol0)\nnoise().text(text: r).write(o0)', 'text', 'Read3D'],
  ['part use override read3d(vol0) on text.text', 'part p {\n  let t = "hi"\n  text(text: t)\n}\nnoise().use(p, t: read3d(vol0)).write(o0)', 'text', 'Read3D'],
  ['pick selects read3d(vol0) on text.text', 'noise().text(text: pick(read3d(vol0), "hi")).write(o0)', 'text', 'Read3D'],
  ['hex color on choice-bearing text.justify', 'noise().text(justify: #ff0000).write(o0)', 'justify', 'Color'],
  ['malformed vec2(1, true) on choice-bearing text.justify', 'noise().text(justify: vec2(1, true)).write(o0)', 'justify', 'Call'],
  ['o0 on choice-bearing text.justify', 'noise().text(justify: o0).write(o0)', 'justify', 'OutputRef'],
  ['vol0 on choice-bearing text.justify', 'noise().text(justify: vol0).write(o0)', 'justify', 'VolRef'],
  ['read3d(vol0) on choice-bearing text.justify', 'noise().text(justify: read3d(vol0)).write(o0)', 'justify', 'Read3D'],
  ['vol0 on unconstrained text.style', 'noise().text(style: vol0).write(o0)', 'style', 'VolRef'],
  ['xyz0 on unconstrained text.style', 'noise().text(style: xyz0).write(o0)', 'style', 'XyzRef'],
  ['multi-digit mesh10 on unconstrained text.style', 'noise().text(style: mesh10).write(o0)', 'style', 'MeshRef'],
  ['o1 on unconstrained text.style', 'noise().text(style: o1).write(o0)', 'style', 'OutputRef'],
  ['read(o1) on unconstrained text.style', 'noise().text(style: read(o1)).write(o0)', 'style', 'Read'],
  ['read3d(vol0) on unconstrained text.style', 'noise().text(style: read3d(vol0)).write(o0)', 'style', 'Read3D'],
  ['pick selects hex color on unconstrained text.style', 'noise().text(style: pick("a", #ff0000)).write(o0)', 'style', 'Color'],
  ['pick selects number on unconstrained text.style', 'noise().text(style: pick("a", 1)).write(o0)', 'style', 'Number'],
  ['pick selects number on choice-bearing text.justify', 'noise().text(justify: pick("a", 1)).write(o0)', 'justify', 'Number'],
]) {
  test(`GAP-082 string AST kind (${label}) reports S001 got ${kind}`, () => {
    assertAuthorityS001(body, `String parameter '${param}' requires a quoted string literal, got ${kind}`)
  })
}

test('GAP-082 controls: quoted strings, valid bare choices, Ident/Member/Number/Boolean S001, read(o1) surface use, and strict JS API remain intact', () => {
  assert.equal(compileProgram('noise().text(text: pick("hi", #ff0000)).write(o0)').chains[0].steps[1].params.text, 'hi')
  assert.equal(compileProgram('noise().text(justify: center).write(o0)').chains[0].steps[1].params.justify, 'center')
  assert.doesNotThrow(() => compileProgram('let s = read(o1)\nnoise().blendMode(tex: s).write(o0)', 'synth, mixer'))
  assert.doesNotThrow(() => compileProgram('noise().blendMode(tex: read(o1)).write(o0)', 'synth, mixer'))
  assertAuthorityS001('noise().text(text: zzz).write(o0)', "String parameter 'text' requires a quoted string literal, got Ident")
  assertAuthorityS001('noise().text(justify: zzz).write(o0)', "Unknown value 'zzz' for 'justify'. Valid values: left, center, right")
  assert.throws(
    () => compileProgram('noise().text(text: zzz).write(o0)\nlet zzz = "hi"'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  const text = registry.resolve('text', ['filter'])
  assert.throws(() => text.normalizeArguments([{ name: 'text', value: [1, 0, 0] }]), /must be a string/)
})
