import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter, mixer') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function stepParam(compiled, effectId, parameter) {
  return compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === effectId).params[parameter]
}

// GAP-079 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, effectId, parameter, expected, search = 'synth, filter, mixer'] of [
  ['unknown bare ident on blendMode.tex', 'noise().blendMode(tex: zzz).write(o0)', 'mixer/blendMode', 'tex', null],
  ['unary plus unknown bare ident on blendMode.tex', 'noise().blendMode(tex: +zzz).write(o0)', 'mixer/blendMode', 'tex', null],
  [
    'part use override unknown bare ident on blendMode.tex',
    'part p {\n  let t = o0\n  blendMode(tex: t)\n}\nnoise().use(p, t: zzz).write(o0)',
    'mixer/blendMode',
    'tex',
    null,
  ],
  ['number on blendMode.tex', 'noise().blendMode(tex: 123).write(o0)', 'mixer/blendMode', 'tex', null],
  ['unary plus number on blendMode.tex', 'noise().blendMode(tex: +123).write(o0)', 'mixer/blendMode', 'tex', null],
  ['rand(0, 1) on blendMode.tex', 'noise().blendMode(tex: rand(0, 1)).write(o0)', 'mixer/blendMode', 'tex', null],
  ['let-bound number on blendMode.tex', 'let t = 123\nnoise().blendMode(tex: t).write(o0)', 'mixer/blendMode', 'tex', null],
  [
    'part use override number on blendMode.tex',
    'part p {\n  let t = o0\n  blendMode(tex: t)\n}\nnoise().use(p, t: 123).write(o0)',
    'mixer/blendMode',
    'tex',
    null,
  ],
  ['pick selects number on blendMode.tex', 'noise().blendMode(tex: pick(123, o0)).write(o0)', 'mixer/blendMode', 'tex', null],
  ['true on blendMode.tex', 'noise().blendMode(tex: true).write(o0)', 'mixer/blendMode', 'tex', null],
  ['false on blendMode.tex', 'noise().blendMode(tex: false).write(o0)', 'mixer/blendMode', 'tex', null],
  ['dotted foo.bar on blendMode.tex', 'noise().blendMode(tex: foo.bar).write(o0)', 'mixer/blendMode', 'tex', null],
  ['dotted oscKind.tri on blendMode.tex', 'noise().blendMode(tex: oscKind.tri).write(o0)', 'mixer/blendMode', 'tex', null],
  ['let-bound dotted foo.bar on blendMode.tex', 'let t = foo.bar\nnoise().blendMode(tex: t).write(o0)', 'mixer/blendMode', 'tex', null],
  ['6-digit hex on blendMode.tex', 'noise().blendMode(tex: #ff0000).write(o0)', 'mixer/blendMode', 'tex', null],
  ['8-digit hex on blendMode.tex', 'noise().blendMode(tex: #ff0000ff).write(o0)', 'mixer/blendMode', 'tex', null],
  ['randColor() on blendMode.tex', 'noise().blendMode(tex: randColor()).write(o0)', 'mixer/blendMode', 'tex', null],
  ['let-bound hex on blendMode.tex', 'let c = #ff0000\nnoise().blendMode(tex: c).write(o0)', 'mixer/blendMode', 'tex', null],
  ['let-bound randColor() on blendMode.tex', 'let c = randColor()\nnoise().blendMode(tex: c).write(o0)', 'mixer/blendMode', 'tex', null],
  ['vol0 on blendMode.tex', 'noise().blendMode(tex: vol0).write(o0)', 'mixer/blendMode', 'tex', null],
  ['geo0 on blendMode.tex', 'noise().blendMode(tex: geo0).write(o0)', 'mixer/blendMode', 'tex', null],
  ['let-bound vol0 on blendMode.tex', 'let v = vol0\nnoise().blendMode(tex: v).write(o0)', 'mixer/blendMode', 'tex', null],
  ['read3d(vol0) on blendMode.tex', 'noise().blendMode(tex: read3d(vol0)).write(o0)', 'mixer/blendMode', 'tex', null],
  ['read3d(zzz) on blendMode.tex', 'noise().blendMode(tex: read3d(zzz)).write(o0)', 'mixer/blendMode', 'tex', null],
  ['let-bound read3d(vol0) on blendMode.tex', 'let r = read3d(vol0)\nnoise().blendMode(tex: r).write(o0)', 'mixer/blendMode', 'tex', null],
  ['bare effect name noise on blendMode.tex', 'noise().blendMode(tex: noise).write(o0)', 'mixer/blendMode', 'tex', null],
  ['effect alias on blendMode.tex', 'let f = noise\nnoise().blendMode(tex: f).write(o0)', 'mixer/blendMode', 'tex', null],
  ['unknown bare ident on lighting.heightMap', 'noise().lighting(heightMap: zzz).write(o0)', 'filter/lighting', 'heightMap', { kind: 'input' }, 'synth, filter'],
  ['number on lighting.heightMap', 'noise().lighting(heightMap: 123).write(o0)', 'filter/lighting', 'heightMap', { kind: 'input' }, 'synth, filter'],
  ['boolean on lighting.heightMap', 'noise().lighting(heightMap: true).write(o0)', 'filter/lighting', 'heightMap', { kind: 'input' }, 'synth, filter'],
  ['hex color on lighting.heightMap', 'noise().lighting(heightMap: #ff0000).write(o0)', 'filter/lighting', 'heightMap', { kind: 'input' }, 'synth, filter'],
  ['vol0 on lighting.heightMap', 'noise().lighting(heightMap: vol0).write(o0)', 'filter/lighting', 'heightMap', { kind: 'input' }, 'synth, filter'],
  ['dotted foo.bar on parallax.heightMap', 'noise().parallax(heightMap: foo.bar).write(o0)', 'filter/parallax', 'heightMap', { kind: 'input' }, 'synth, filter'],
  ['number on parallax.heightMap', 'noise().parallax(heightMap: 123).write(o0)', 'filter/parallax', 'heightMap', { kind: 'input' }, 'synth, filter'],
]) {
  test(`GAP-079 surface default fallback (${label}) resolves to default with no diagnostics`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

for (const [label, body, missingName] of [
  ['direct unknown bare ident on media.imageSize', 'media(imageSize: zzz).write(o0)', 'zzz'],
  ['unary plus unknown bare ident on media.imageSize', 'media(imageSize: +zzz).write(o0)', 'zzz'],
  ['bare effect name on media.imageSize', 'media(imageSize: noise).write(o0)', 'noise'],
  [
    'part use override unknown bare ident on media.imageSize',
    'part p {\n  let sz = vec2(64, 64)\n  media(imageSize: sz)\n}\nuse(p, sz: zzz).write(o0)',
    'zzz',
  ],
  ['pick selects unknown bare ident on media.imageSize', 'media(imageSize: pick(vec2(1, 2), zzz)).write(o0)', 'zzz'],
]) {
  test(`GAP-079 vec2 bare identifier (${label}) reports S003`, () => {
    assert.throws(
      () => compileProgram(body, 'synth'),
      (error) => error.code === 'S003' && error.message.endsWith(`: Variable used before assignment: '${missingName}'`),
    )
  })
}

for (const [label, body, pathName] of [
  ['direct unresolved dotted path on media.imageSize', 'media(imageSize: foo.bar).write(o0)', 'foo.bar'],
  ['unary plus unresolved dotted path on media.imageSize', 'media(imageSize: +foo.bar).write(o0)', 'foo.bar'],
  ['let-bound unresolved dotted path on media.imageSize', 'let sz = foo.bar\nmedia(imageSize: sz).write(o0)', 'foo.bar'],
  [
    'part use override unresolved dotted path on media.imageSize',
    'part p {\n  let sz = vec2(64, 64)\n  media(imageSize: sz)\n}\nuse(p, sz: foo.bar).write(o0)',
    'foo.bar',
  ],
  ['pick selects unresolved dotted path on media.imageSize', 'media(imageSize: pick(vec2(1, 2), foo.bar)).write(o0)', 'foo.bar'],
]) {
  test(`GAP-079 vec2 unresolved dotted path (${label}) reports S001`, () => {
    assert.throws(
      () => compileProgram(body, 'synth'),
      (error) => error.code === 'S001' && error.message.endsWith(`: Cannot resolve enum value for 'imageSize': '${pathName}'`),
    )
  })
}

for (const [label, body] of [
  ['6-digit hex on media.imageSize', 'media(imageSize: #ff0000).write(o0)'],
  ['8-digit hex on media.imageSize', 'media(imageSize: #ff0000ff).write(o0)'],
  ['unary plus hex on media.imageSize', 'media(imageSize: +#ff0000).write(o0)'],
  ['randColor() on media.imageSize', 'media(imageSize: randColor()).write(o0)'],
  ['vec3 on media.imageSize', 'media(imageSize: vec3(1, 2, 3)).write(o0)'],
  ['vec4 on media.imageSize', 'media(imageSize: vec4(1, 2, 3, 4)).write(o0)'],
  ['surface ref o0 on media.imageSize', 'media(imageSize: o0).write(o0)'],
  ['source ref s0 on media.imageSize', 'media(imageSize: s0).write(o0)'],
  ['volume ref vol0 on media.imageSize', 'media(imageSize: vol0).write(o0)'],
  ['geometry ref geo0 on media.imageSize', 'media(imageSize: geo0).write(o0)'],
  ['read3d(vol0) on media.imageSize', 'media(imageSize: read3d(vol0)).write(o0)'],
  ['read3d(zzz) on media.imageSize', 'media(imageSize: read3d(zzz)).write(o0)'],
  ['let-bound hex on media.imageSize', 'let c = #ff0000\nmedia(imageSize: c).write(o0)'],
  ['let-bound vec3 on media.imageSize', 'let v = vec3(1, 2, 3)\nmedia(imageSize: v).write(o0)'],
  ['let-bound o0 on media.imageSize', 'let s = o0\nmedia(imageSize: s).write(o0)'],
  [
    'part use override hex on media.imageSize',
    'part p {\n  let sz = vec2(64, 64)\n  media(imageSize: sz)\n}\nuse(p, sz: #ff0000).write(o0)',
  ],
  ['pick selects hex on media.imageSize', 'media(imageSize: pick(vec2(1, 2), #ff0000)).write(o0)'],
]) {
  test(`GAP-079 vec2 invalid non-scalar fallback (${label}) resolves to default with S002 warning`, () => {
    const compiled = compileProgram(body, 'synth')
    assert.deepEqual(stepParam(compiled, 'synth/media', 'imageSize'), [1024, 1024])
    assert.deepEqual(compiled.diagnostics, [
      {
        code: 'S002',
        severity: 'warning',
        message: "Argument out of range for 'imageSize' in media()",
      },
    ])
  })
}

test('GAP-079 controls: valid surface/vec2 args, S001/S003 rejections, non-fallback forms, and strict JS API remain intact', () => {
  assert.equal(stepParam(compileProgram('noise().blendMode(tex: o0).write(o0)'), 'mixer/blendMode', 'tex').name, 'o0')
  assert.equal(stepParam(compileProgram('noise().blendMode(tex: read(o1)).write(o0)'), 'mixer/blendMode', 'tex').name, 'o1')
  assert.equal(stepParam(compileProgram('noise().blendMode(tex: none).write(o0)'), 'mixer/blendMode', 'tex'), null)
  assert.deepEqual(stepParam(compileProgram('noise().lighting(heightMap: inputTex).write(o0)', 'synth, filter'), 'filter/lighting', 'heightMap'), { kind: 'input' })
  assert.deepEqual(stepParam(compileProgram('media(imageSize: vec2(64, 32)).write(o0)', 'synth'), 'synth/media', 'imageSize'), [64, 32])
  assert.deepEqual(stepParam(compileProgram('media(imageSize: [64, 32]).write(o0)', 'synth'), 'synth/media', 'imageSize'), [64, 32])
  assert.deepEqual(stepParam(compileProgram('media(imageSize: pick(#ff0000, vec2(1, 2))).write(o0)', 'synth'), 'synth/media', 'imageSize'), [1, 2])
  assert.deepEqual(stepParam(compileProgram('media(imageSize: pick(zzz, vec2(1, 2))).write(o0)', 'synth'), 'synth/media', 'imageSize'), [1, 2])

  assert.throws(
    () => compileProgram('noise().blendMode(tex: "o0").write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for surface parameter 'tex'"),
  )
  assert.throws(
    () => compileProgram('noise().blendMode(tex: zzz).write(o0)\nlet zzz = o0'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  assert.throws(
    () => compileProgram('let layer = read(o1).invert()\nnoise().blendMode(tex: layer).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": Chain for argument 'tex' in blendMode() may contain only effect calls"),
  )
  assert.throws(() => compileProgram('noise().blendMode(tex: vec2(1, 2)).write(o0)'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(tex: vec3(1, 2, 3)).write(o0)'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(tex: osc(sine)).write(o0)'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(tex: s0).write(o0)'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(tex: xyz0).write(o0)'), /must be a surface reference/)

  assert.throws(
    () => compileProgram('media(imageSize: "1024").write(o0)', 'synth'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for numeric parameter 'imageSize' - strings are only valid for type: \"string\" parameters"),
  )
  assert.throws(
    () => compileProgram('media(imageSize: zzz).write(o0)\nlet zzz = vec2(1, 2)', 'synth'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  const longVec2 = compileProgram('media(imageSize: [1, 2, 3]).write(o0)', 'synth')
  assert.deepEqual(stepParam(longVec2, 'synth/media', 'imageSize'), [1, 2, 3])
  assert.deepEqual(longVec2.diagnostics, [])
  assert.throws(() => compileProgram('media(imageSize: 123).write(o0)', 'synth'), /must be a vec2/)
  assert.throws(() => compileProgram('media(imageSize: true).write(o0)', 'synth'), /must be a vec2/)

  const blendMode = registry.resolve('blendMode', ['mixer'])
  assert.throws(() => blendMode.normalizeArguments([{ name: 'tex', value: 123 }]), /must be a surface reference/)
  const lighting = registry.resolve('lighting', ['filter'])
  assert.throws(() => lighting.normalizeArguments([{ name: 'heightMap', value: 'zzz' }]), /must be a surface reference/)
  const media = registry.resolve('media', ['synth'])
  assert.throws(() => media.normalizeArguments([{ name: 'imageSize', value: [1, 2, 3] }]), /must be a vec2/)
})
