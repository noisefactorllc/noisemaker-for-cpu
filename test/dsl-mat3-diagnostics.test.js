import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth3d, render') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function stepParam(compiled, effectId, parameter) {
  return compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === effectId).params[parameter]
}

const IDENTITY_MAT3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

// GAP-083 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body] of [
  ['direct quoted string on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: "x").write(o0)'],
  ['unary plus quoted string on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: +"x").write(o0)'],
  ['let-bound quoted string on renderCubemap3d.cubeBasis', 'let m = "x"\ncellularAutomata3d().renderCubemap3d(cubeBasis: m).write(o0)'],
  [
    'part use override quoted string on renderCubemap3d.cubeBasis',
    'part p {\n  let m = [1, 0, 0, 0, 1, 0, 0, 0, 1]\n  renderCubemap3d(cubeBasis: m)\n}\ncellularAutomata3d().use(p, m: "x").write(o0)',
  ],
  ['pick selects quoted string on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: pick([1, 0, 0, 0, 1, 0, 0, 0, 1], "x")).write(o0)'],
  ['direct quoted string on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: "x").write(o0)'],
]) {
  test(`GAP-083 mat3 string literal (${label}) reports S001`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S001' && error.message.endsWith(': String literal not allowed for numeric parameter \'cubeBasis\' - strings are only valid for type: "string" parameters'),
    )
  })
}

for (const [label, body, missingName] of [
  ['direct unknown bare ident on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: zzz).write(o0)', 'zzz'],
  ['unary plus unknown bare ident on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: +zzz).write(o0)', 'zzz'],
  [
    'part use override unknown bare ident on renderCubemap3d.cubeBasis',
    'part p {\n  let m = [1, 0, 0, 0, 1, 0, 0, 0, 1]\n  renderCubemap3d(cubeBasis: m)\n}\ncellularAutomata3d().use(p, m: zzz).write(o0)',
    'zzz',
  ],
  ['pick selects unknown bare ident on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: pick([1, 0, 0, 0, 1, 0, 0, 0, 1], zzz)).write(o0)', 'zzz'],
  ['direct unknown bare ident on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: zzz).write(o0)', 'zzz'],
]) {
  test(`GAP-083 mat3 bare identifier (${label}) reports S003`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S003' && error.message.endsWith(`: Variable used before assignment: '${missingName}'`),
    )
  })
}

for (const [label, body, pathName] of [
  ['direct unresolved dotted path on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: foo.bar).write(o0)', 'foo.bar'],
  ['unary plus unresolved dotted path on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: +foo.bar).write(o0)', 'foo.bar'],
  ['let-bound unresolved dotted path on renderCubemap3d.cubeBasis', 'let m = foo.bar\ncellularAutomata3d().renderCubemap3d(cubeBasis: m).write(o0)', 'foo.bar'],
  [
    'part use override unresolved dotted path on renderCubemap3d.cubeBasis',
    'part p {\n  let m = [1, 0, 0, 0, 1, 0, 0, 0, 1]\n  renderCubemap3d(cubeBasis: m)\n}\ncellularAutomata3d().use(p, m: foo.bar).write(o0)',
    'foo.bar',
  ],
  ['pick selects unresolved dotted path on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: pick([1, 0, 0, 0, 1, 0, 0, 0, 1], foo.bar)).write(o0)', 'foo.bar'],
  ['direct unresolved dotted path on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: foo.bar).write(o0)', 'foo.bar'],
]) {
  test(`GAP-083 mat3 unresolved dotted path (${label}) reports S001`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S001' && error.message.endsWith(`: Cannot resolve enum value for 'cubeBasis': '${pathName}'`),
    )
  })
}

for (const [label, body, effectId, callName] of [
  ['6-digit hex on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: #ff0000).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['unary plus hex on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: +#ff0000).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['randColor() on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: randColor()).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['vec2 on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: vec2(1, 2)).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['vec3 on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: vec3(1, 2, 3)).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['vec4 on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: vec4(1, 2, 3, 4)).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['malformed vec2(1, true) on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: vec2(1, true)).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['short vec3(1, 2) on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: vec3(1, 2)).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['short vec4(1, 2, 3) on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: vec4(1, 2, 3)).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['empty vec2() on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: vec2()).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['let-bound malformed vec2(1, true) on renderCubemap3d.cubeBasis', 'let v = vec2(1, true)\ncellularAutomata3d().renderCubemap3d(cubeBasis: v).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['pick selects malformed vec2(1, true) on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: pick([1, 0, 0, 0, 1, 0, 0, 0, 1], vec2(1, true))).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['o0 on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: o0).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['s0 on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: s0).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['vol0 on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: vol0).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['geo0 on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: geo0).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['read3d(vol0) on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: read3d(vol0)).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['let-bound hex on renderCubemap3d.cubeBasis', 'let c = #ff0000\ncellularAutomata3d().renderCubemap3d(cubeBasis: c).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  [
    'part use override hex on renderCubemap3d.cubeBasis',
    'part p {\n  let m = [1, 0, 0, 0, 1, 0, 0, 0, 1]\n  renderCubemap3d(cubeBasis: m)\n}\ncellularAutomata3d().use(p, m: #ff0000).write(o0)',
    'render/renderCubemap3d',
    'renderCubemap3d',
  ],
  ['pick selects hex on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: pick([1, 0, 0, 0, 1, 0, 0, 0, 1], #ff0000)).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d'],
  ['6-digit hex on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: #ff0000).write(o0)', 'render/renderCubemapSurface', 'renderCubemapSurface'],
  ['vec3 on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: vec3(1, 2, 3)).write(o0)', 'render/renderCubemapSurface', 'renderCubemapSurface'],
  ['malformed vec2(1, true) on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: vec2(1, true)).write(o0)', 'render/renderCubemapSurface', 'renderCubemapSurface'],
  ['short vec3(1, 2) on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: vec3(1, 2)).write(o0)', 'render/renderCubemapSurface', 'renderCubemapSurface'],
  ['short vec4(1, 2, 3) on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: vec4(1, 2, 3)).write(o0)', 'render/renderCubemapSurface', 'renderCubemapSurface'],
  ['empty vec2() on renderCubemapSurface.cubeBasis', 'cellularAutomata3d().renderCubemapSurface(cubeBasis: vec2()).write(o0)', 'render/renderCubemapSurface', 'renderCubemapSurface'],
]) {
  test(`GAP-083 mat3 non-scalar fallback (${label}) resolves to identity with S002 warning`, () => {
    const compiled = compileProgram(body)
    assert.deepEqual(stepParam(compiled, effectId, 'cubeBasis'), IDENTITY_MAT3)
    assert.deepEqual(compiled.diagnostics, [
      {
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for 'cubeBasis' in ${callName}()`,
      },
    ])
  })
}

test('GAP-083 controls: valid 9-element array, pending let S003, wrong-length array and scalar rejections, and strict JS API remain intact', () => {
  const valid = [0, 1, 0, -1, 0, 0, 0, 0, 1]
  assert.deepEqual(stepParam(compileProgram(`cellularAutomata3d().renderCubemap3d(cubeBasis: [${valid.join(', ')}]).write(o0)`), 'render/renderCubemap3d', 'cubeBasis'), valid)
  assert.throws(
    () => compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: zzz).write(o0)\nlet zzz = [1, 0, 0, 0, 1, 0, 0, 0, 1]'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  const shortMat3 = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, 3]).write(o0)')
  assert.deepEqual(stepParam(shortMat3, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 3])
  assert.deepEqual(shortMat3.diagnostics, [])
  assert.throws(() => compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: 123).write(o0)'), /must be a mat3/)
  assert.throws(() => compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: true).write(o0)'), /must be a mat3/)

  const cubemap = registry.resolve('renderCubemap3d', ['render'])
  assert.throws(() => cubemap.normalizeArguments([{ name: 'cubeBasis', value: [1, 0, 0] }]), /must be a mat3/)
})
