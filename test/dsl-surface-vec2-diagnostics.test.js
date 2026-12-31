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
  ['unknown bare ident on blendMode.blendTex', 'noise().blendMode(blendTex: zzz).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['unary plus unknown bare ident on blendMode.blendTex', 'noise().blendMode(blendTex: +zzz).write(o0)', 'mixer/blendMode', 'blendTex', null],
  [
    'part use override unknown bare ident on blendMode.blendTex',
    'part p {\n  let t = o0\n  blendMode(blendTex: t)\n}\nnoise().use(p, t: zzz).write(o0)',
    'mixer/blendMode',
    'blendTex',
    null,
  ],
  ['number on blendMode.blendTex', 'noise().blendMode(blendTex: 123).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['unary plus number on blendMode.blendTex', 'noise().blendMode(blendTex: +123).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['rand(0, 1) on blendMode.blendTex', 'noise().blendMode(blendTex: rand(0, 1)).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['let-bound number on blendMode.blendTex', 'let t = 123\nnoise().blendMode(blendTex: t).write(o0)', 'mixer/blendMode', 'blendTex', null],
  [
    'part use override number on blendMode.blendTex',
    'part p {\n  let t = o0\n  blendMode(blendTex: t)\n}\nnoise().use(p, t: 123).write(o0)',
    'mixer/blendMode',
    'blendTex',
    null,
  ],
  ['pick selects number on blendMode.blendTex', 'noise().blendMode(blendTex: pick(123, o0)).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['true on blendMode.blendTex', 'noise().blendMode(blendTex: true).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['false on blendMode.blendTex', 'noise().blendMode(blendTex: false).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['dotted foo.bar on blendMode.blendTex', 'noise().blendMode(blendTex: foo.bar).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['dotted oscKind.tri on blendMode.blendTex', 'noise().blendMode(blendTex: oscKind.tri).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['let-bound dotted foo.bar on blendMode.blendTex', 'let t = foo.bar\nnoise().blendMode(blendTex: t).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['6-digit hex on blendMode.blendTex', 'noise().blendMode(blendTex: #ff0000).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['8-digit hex on blendMode.blendTex', 'noise().blendMode(blendTex: #ff0000ff).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['randColor() on blendMode.blendTex', 'noise().blendMode(blendTex: randColor()).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['let-bound hex on blendMode.blendTex', 'let c = #ff0000\nnoise().blendMode(blendTex: c).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['let-bound randColor() on blendMode.blendTex', 'let c = randColor()\nnoise().blendMode(blendTex: c).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['vol0 on blendMode.blendTex', 'noise().blendMode(blendTex: vol0).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['geo0 on blendMode.blendTex', 'noise().blendMode(blendTex: geo0).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['let-bound vol0 on blendMode.blendTex', 'let v = vol0\nnoise().blendMode(blendTex: v).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['read3d(vol0) on blendMode.blendTex', 'noise().blendMode(blendTex: read3d(vol0)).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['read3d(zzz) on blendMode.blendTex', 'noise().blendMode(blendTex: read3d(zzz)).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['let-bound read3d(vol0) on blendMode.blendTex', 'let r = read3d(vol0)\nnoise().blendMode(blendTex: r).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['bare effect name noise on blendMode.blendTex', 'noise().blendMode(blendTex: noise).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['effect alias on blendMode.blendTex', 'let f = noise\nnoise().blendMode(blendTex: f).write(o0)', 'mixer/blendMode', 'blendTex', null],
  ['unknown bare ident on lighting.heightTex', 'noise().lighting(heightTex: zzz).write(o0)', 'filter/lighting', 'heightTex', { kind: 'input' }, 'synth, filter'],
  ['number on lighting.heightTex', 'noise().lighting(heightTex: 123).write(o0)', 'filter/lighting', 'heightTex', { kind: 'input' }, 'synth, filter'],
  ['boolean on lighting.heightTex', 'noise().lighting(heightTex: true).write(o0)', 'filter/lighting', 'heightTex', { kind: 'input' }, 'synth, filter'],
  ['hex color on lighting.heightTex', 'noise().lighting(heightTex: #ff0000).write(o0)', 'filter/lighting', 'heightTex', { kind: 'input' }, 'synth, filter'],
  ['vol0 on lighting.heightTex', 'noise().lighting(heightTex: vol0).write(o0)', 'filter/lighting', 'heightTex', { kind: 'input' }, 'synth, filter'],
  ['dotted foo.bar on parallax.heightTex', 'noise().parallax(heightTex: foo.bar).write(o0)', 'filter/parallax', 'heightTex', { kind: 'input' }, 'synth, filter'],
  ['number on parallax.heightTex', 'noise().parallax(heightTex: 123).write(o0)', 'filter/parallax', 'heightTex', { kind: 'input' }, 'synth, filter'],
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

test('GAP-079 vec2 per-component S002 keeps component order in a three-element literal', () => {
  // The walk covers every element, so a bad third component still reports after
  // the two before it and the tuple falls back once.
  const compiled = compileProgram('media(imageSize: [1/0, 1, -1/0]).write(o0)', 'synth')
  assert.deepEqual(stepParam(compiled, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(
    compiled.diagnostics.map((diagnostic) => diagnostic.message),
    [
      "Argument out of range for 'imageSize' in media() (got Infinity, requires a finite number)",
      "Argument out of range for 'imageSize' in media() (got -Infinity, requires a finite number)",
    ],
  )
})

test('GAP-079 a cloned tuple of the wrong width is one S002, not a per-component walk', () => {
  // A vec3 bound through a let no longer matches the vec2 parameter, so it takes
  // the non-scalar fallback: one message naming the parameter, no component
  // detail, and the registered default.
  const compiled = compileProgram('let sz = vec3(1/0, 1, -1/0)\nmedia(imageSize: sz).write(o0)', 'synth')
  assert.deepEqual(stepParam(compiled, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'imageSize' in media()" },
  ])
})

test('GAP-079 sibling parameter diagnostics follow definition order, not source order', () => {
  // rotation is declared before imageSize, so its warning precedes the imageSize
  // one even when imageSize is written first.
  for (const body of [
    'media(imageSize: [1/0, 1], rotation: 2/0).write(o0)',
    'media(rotation: 2/0, imageSize: [1/0, 1]).write(o0)',
  ]) {
    const compiled = compileProgram(body, 'synth')
    assert.deepEqual(
      compiled.diagnostics.map((diagnostic) => /for '([^']+)'/.exec(diagnostic.message)[1]),
      ['rotation', 'imageSize'],
      body,
    )
  }
})

test('GAP-079 a -0 vec2 component is finite, so it stays logged and unreported', () => {
  // -0 is finite: it must not trip the S002 gate or fall back, and the authored
  // component is kept as written rather than normalized to +0. A deepEqual
  // against [1, 0] could not say this: it distinguishes the two zeros itself.
  for (const body of ['media(imageSize: [1, -0]).write(o0)', 'let sz = vec2(1, -0)\nmedia(imageSize: sz).write(o0)']) {
    const compiled = compileProgram(body, 'synth')
    const value = stepParam(compiled, 'synth/media', 'imageSize')
    assert.equal(value.length, 2)
    assert.equal(value[0], 1)
    assert.equal(Object.is(value[1], -0), true, body)
    assert.deepEqual(compiled.diagnostics, [])
  }
})

test('GAP-079 controls: valid surface/vec2 args, S001/S003 rejections, non-fallback forms, and strict JS API remain intact', () => {
  assert.equal(stepParam(compileProgram('noise().blendMode(blendTex: o0).write(o0)'), 'mixer/blendMode', 'blendTex').name, 'o0')
  assert.equal(stepParam(compileProgram('noise().blendMode(blendTex: read(o1)).write(o0)'), 'mixer/blendMode', 'blendTex').name, 'o1')
  assert.equal(stepParam(compileProgram('noise().blendMode(blendTex: none).write(o0)'), 'mixer/blendMode', 'blendTex'), null)
  assert.deepEqual(stepParam(compileProgram('noise().lighting(heightTex: inputTex).write(o0)', 'synth, filter'), 'filter/lighting', 'heightTex'), { kind: 'input' })
  assert.deepEqual(stepParam(compileProgram('media(imageSize: vec2(64, 32)).write(o0)', 'synth'), 'synth/media', 'imageSize'), [64, 32])
  assert.deepEqual(stepParam(compileProgram('media(imageSize: [64, 32]).write(o0)', 'synth'), 'synth/media', 'imageSize'), [64, 32])
  assert.deepEqual(stepParam(compileProgram('media(imageSize: pick(#ff0000, vec2(1, 2))).write(o0)', 'synth'), 'synth/media', 'imageSize'), [1, 2])
  assert.deepEqual(stepParam(compileProgram('media(imageSize: pick(zzz, vec2(1, 2))).write(o0)', 'synth'), 'synth/media', 'imageSize'), [1, 2])

  assert.throws(
    () => compileProgram('noise().blendMode(blendTex: "o0").write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for surface parameter 'blendTex'"),
  )
  assert.throws(
    () => compileProgram('noise().blendMode(blendTex: zzz).write(o0)\nlet zzz = o0'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  assert.throws(
    () => compileProgram('let layer = read(o1).invert()\nnoise().blendMode(blendTex: layer).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": Chain for argument 'blendTex' in blendMode() may contain only effect calls"),
  )
  assert.throws(() => compileProgram('noise().blendMode(blendTex: vec2(1, 2)).write(o0)'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(blendTex: vec3(1, 2, 3)).write(o0)'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(blendTex: osc(sine)).write(o0)'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(blendTex: s0).write(o0)'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(blendTex: xyz0).write(o0)'), /must be a surface reference/)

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
  for (const scalar of ['123', 'true', 'false']) {
    const scalarProgram = compileProgram(`media(imageSize: ${scalar}).write(o0)`, 'synth')
    assert.deepEqual(stepParam(scalarProgram, 'synth/media', 'imageSize'), [1024, 1024])
    assert.deepEqual(scalarProgram.diagnostics, [
      { code: 'S002', severity: 'warning', message: "Argument out of range for 'imageSize' in media()" },
    ])
  }

  const blendMode = registry.resolve('blendMode', ['mixer'])
  assert.throws(() => blendMode.normalizeArguments([{ name: 'blendTex', value: 123 }]), /must be a surface reference/)
  const lighting = registry.resolve('lighting', ['filter'])
  assert.throws(() => lighting.normalizeArguments([{ name: 'heightTex', value: 'zzz' }]), /must be a surface reference/)
  const media = registry.resolve('media', ['synth'])
  assert.throws(() => media.normalizeArguments([{ name: 'imageSize', value: [1, 2, 3] }]), /must be a vec2/)
})
