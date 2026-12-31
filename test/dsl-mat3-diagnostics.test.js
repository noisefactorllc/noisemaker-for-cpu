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

// Shape is not gated for array literals: the pinned authority walks elements
// positionally, so a nested row replaces that one slot with 0 instead of
// collapsing the whole matrix to the identity default.
test('GAP-083 mat3 nested row arrays warn per row and zero those slots only', () => {
  const compiled = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [[1, 2, 3], [4, 5, 6], [7, 8, 9]]).write(o0)')
  assert.deepEqual(stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis'), [0, 0, 0])
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemap3d()' },
    { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemap3d()' },
    { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemap3d()' },
  ])
})

test('GAP-083 mat3 bad element keeps preceding numbers and zeroes only its own slot', () => {
  const tail = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, 3, 4, 5, 6, 7, 8, true]).write(o0)')
  assert.deepEqual(stepParam(tail, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 3, 4, 5, 6, 7, 8, 0])
  assert.deepEqual(tail.diagnostics, [
    { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemap3d()' },
  ])

  const viaLet = compileProgram('let m = [1, 2, 3, 4, 5, 6, 7, 8, vec2(1, 2)]\ncellularAutomata3d().renderCubemap3d(cubeBasis: m).write(o0)')
  assert.deepEqual(stepParam(viaLet, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 3, 4, 5, 6, 7, 8, 0])
  assert.equal(viaLet.diagnostics.length, 1)

  const allBool = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [true, false, true, false, true, false, true, false, true]).write(o0)')
  assert.deepEqual(stepParam(allBool, 'render/renderCubemap3d', 'cubeBasis'), [0, 0, 0, 0, 0, 0, 0, 0, 0])
  assert.equal(allBool.diagnostics.length, 9)
  assert.ok(allBool.diagnostics.every((entry) => entry.code === 'S002' && entry.severity === 'warning'))
})

test('GAP-083 mat3 over-long array literals pass through verbatim and keep -0', () => {
  const long = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).write(o0)')
  assert.deepEqual(stepParam(long, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  assert.deepEqual(long.diagnostics, [])

  const longSurface = compileProgram('cellularAutomata3d().renderCubemapSurface(cubeBasis: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).write(o0)')
  assert.deepEqual(stepParam(longSurface, 'render/renderCubemapSurface', 'cubeBasis'), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  assert.deepEqual(longSurface.diagnostics, [])

  // The source literal must spell `-0` itself: `[-0].join(', ')` renders "0",
  // which would assert nothing. mat3 components are not canonicalized, so the
  // sign of a negative zero survives direct, let-bound and pick() paths.
  const direct = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [-0, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)')
  assert.ok(Object.is(stepParam(direct, 'render/renderCubemap3d', 'cubeBasis')[0], -0))
  assert.deepEqual(stepParam(direct, 'render/renderCubemap3d', 'cubeBasis').slice(1), [0, 0, 0, 1, 0, 0, 0, 1])
  assert.deepEqual(direct.diagnostics, [])

  const letBound = compileProgram('let m = [-0, 0, 0, 0, 1, 0, 0, 0, 1]\ncellularAutomata3d().renderCubemap3d(cubeBasis: m).write(o0)')
  assert.ok(Object.is(stepParam(letBound, 'render/renderCubemap3d', 'cubeBasis')[0], -0))
  assert.deepEqual(letBound.diagnostics, [])
})

// A dotted path that resolves to a non-numeric enum leaf is an error, unlike a
// path that does not resolve at all (which falls back with S002).
for (const [label, path] of [
  ['two-segment channel.r.x', 'channel.r.x'],
  ['two-segment palette.brushedMetal.x', 'palette.brushedMetal.x'],
  ['four-segment a.b.c.d', 'a.b.c.d'],
]) {
  test(`GAP-083 mat3 non-numeric or over-deep enum path (${label}) reports S001`, () => {
    assert.throws(
      () => compileProgram(`cellularAutomata3d().renderCubemap3d(cubeBasis: ${path}).write(o0)`),
      (error) => error.code === 'S001' && error.message.endsWith(`: Cannot resolve enum value for 'cubeBasis': '${path}'`),
    )
  })
}

test('GAP-083 mat3 let-bound scalar and enum values still reject as non-mat3', () => {
  assert.throws(() => compileProgram('let n = 5\ncellularAutomata3d().renderCubemap3d(cubeBasis: n).write(o0)'), /must be a mat3/)
  assert.throws(() => compileProgram('let n = channel.b\ncellularAutomata3d().renderCubemap3d(cubeBasis: n).write(o0)'), /must be a mat3/)
  assert.throws(() => compileProgram('let n = 5\ncellularAutomata3d().renderCubemapSurface(cubeBasis: n).write(o0)'), /must be a mat3/)
})

// An empty array literal is walked as one with nothing to walk: the parameter
// keeps the empty array rather than falling back to the identity default, and
// there is no per-element warning to emit.
test('GAP-083 mat3 empty array literal keeps [] with no diagnostics', () => {
  const compiled = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: []).write(o0)')
  assert.deepEqual(stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis'), [])
  assert.deepEqual(compiled.diagnostics, [])

  // The first slot of a surface render is a 2-wide array, so [] passes there too.
  const surface = compileProgram('cellularAutomata3d().renderCubemapSurface(cubeBasis: []).write(o0)')
  assert.deepEqual(stepParam(surface, 'render/renderCubemapSurface', 'cubeBasis'), [])
  assert.deepEqual(surface.diagnostics, [])
})

// Every non-Number element is treated alike, whatever its own kind: a quoted
// string, a hex colour, a bare identifier, a dotted path and a vec2 all zero
// their own slot and warn once, leaving the neighbouring numbers untouched.
for (const [label, element] of [
  ['quoted string', '"x"'],
  ['numeric string', '"0"'],
  ['six-digit hex', '#ff0000'],
  ['bare identifier', 'zzz'],
  ['dotted path', 'foo.bar'],
  ['null literal', 'null'],
  ['vec2 call', 'vec2(1, 2)'],
]) {
  test(`GAP-083 mat3 non-number element (${label}) zeroes only its slot with one S002`, () => {
    const compiled = compileProgram(`cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, ${element}, 4, 5, 6, 7, 8, 9]).write(o0)`)
    assert.deepEqual(stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 0, 4, 5, 6, 7, 8, 9])
    assert.deepEqual(compiled.diagnostics, [
      { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemap3d()' },
    ])
  })
}

// An authored non-finite element is a finite-check failure rather than a
// non-number: the whole tuple falls back to the identity default with one S002
// naming the value, while a non-finite element reached through a cloned let
// array warns per element and keeps the first slot as null.
test('GAP-083 mat3 non-finite elements differ by authoring path', () => {
  const authored = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1 / 0, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)')
  assert.deepEqual(stepParam(authored, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.deepEqual(authored.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got Infinity, requires a finite number)",
  }])

  const nan = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [0 / 0, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)')
  assert.deepEqual(stepParam(nan, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.equal(nan.diagnostics.length, 1)
  assert.ok(nan.diagnostics[0].message.endsWith('(got NaN, requires a finite number)'))

  const cloned = compileProgram('let m = [1 / 0, 0, 0, 0, 1, 0, 0, 0, 1]\ncellularAutomata3d().renderCubemap3d(cubeBasis: m).write(o0)')
  assert.deepEqual(stepParam(cloned, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.deepEqual(cloned.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got null, requires a finite number)",
  }])
})

// A nested row collapses that one slot to 0 on a surface render too, and a
// single nine-wide row leaves a one-element matrix rather than padding it.
test('GAP-083 mat3 nested rows warn per row on renderCubemapSurface as well', () => {
  const surface = compileProgram('cellularAutomata3d().renderCubemapSurface(cubeBasis: [[1, 2, 3], [4, 5, 6]]).write(o0)')
  assert.deepEqual(stepParam(surface, 'render/renderCubemapSurface', 'cubeBasis'), [0, 0])
  assert.deepEqual(surface.diagnostics, [
    { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemapSurface()' },
    { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemapSurface()' },
  ])

  const single = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [[1, 2, 3, 4, 5, 6, 7, 8, 9]]).write(o0)')
  assert.deepEqual(stepParam(single, 'render/renderCubemap3d', 'cubeBasis'), [0])
  assert.deepEqual(single.diagnostics, [
    { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemap3d()' },
  ])

  const unary = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: +[[1, 2, 3]]).write(o0)')
  assert.deepEqual(stepParam(unary, 'render/renderCubemap3d', 'cubeBasis'), [0])
  assert.equal(unary.diagnostics.length, 1)
})

// pick() of two array literals copies the chosen array verbatim, so every seed
// yields one of the two inputs and neither is flattened into a single slot.
// Both seeds matter: under seed 3 pick() takes its second argument, choosing
// [9, 8, ...] would assert a set of one and pass even if both inputs were ever
// dropped. Seeds 0 and 3 together exercise both branches.
test('GAP-083 mat3 pick() of two array literals yields one input verbatim on either seed', () => {
  const body = 'cellularAutomata3d().renderCubemap3d(cubeBasis: pick([1, 2, 3, 4, 5, 6, 7, 8, 9], [9, 8, 7, 6, 5, 4, 3, 2, 1])).write(o0)'
  const seen = new Set()
  for (let seed = 0; seed < 24; seed += 1) {
    const compiled = compileDsl(`search synth3d, render\nseed ${seed}\n${body}\nrender(o0)`, registry)
    assert.deepEqual(compiled.diagnostics, [])
    seen.add(JSON.stringify(stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis')))
  }
  assert.deepEqual(seen, new Set(['[1,2,3,4,5,6,7,8,9]', '[9,8,7,6,5,4,3,2,1]']))
  // A pick whose seed is a scalar and whose chosen branch is a number is not a
  // mat3 at all, whichever branch the seed selects.
  for (const seed of [0, 3]) {
    assert.throws(
      () => compileDsl(`search synth3d, render\nseed ${seed}\ncellularAutomata3d().renderCubemap3d(cubeBasis: pick([1, 2, 3, 4, 5, 6, 7, 8, 9], 5)).write(o0)\nrender(o0)`, registry),
      /must be a mat3/,
    )
  }
})

// The JS API is stricter than the DSL literal path: it gates on shape, so a
// wrong length, a nested row, an empty array and a non-numeric slot all throw
// where the DSL only warns or passes through.
test('GAP-083 mat3 JS API rejects every wrong-shape cubeBasis', () => {
  const cubemap = registry.resolve('renderCubemap3d', ['render'])
  for (const value of [
    [],
    [1, 0, 0, 0, 1, 0, 0, 0],
    [1, 0, 0, 0, 1, 0, 0, 0, 1, 2],
    [[1, 2, 3], [4, 5, 6], [7, 8, 9]],
    [1, 0, 0, 0, 1, 0, 0, 0, true],
  ]) {
    assert.throws(() => cubemap.normalizeArguments([{ name: 'cubeBasis', value }]), /must be a mat3/)
  }
  assert.deepEqual(
    cubemap.normalizeArguments([{ name: 'cubeBasis', value: IDENTITY_MAT3 }]).cubeBasis,
    IDENTITY_MAT3,
  )
})

// Boundaries the matrix above leaves open: automation calls named in the
// compiler's mat3 fallback branch (line 825 of src/dsl/compiler.js), aliases of
// identity elements, and shape-fallback precedence when a let-bound slot is a
// number, not an array. Every expectation was read off the compiler before it
// was written; the surface variant is pinned alongside the volume one.
for (const [label, value, callName] of [
  ['sine() automation call', 'sine(0.5)', 'renderCubemap3d'],
  ['osc() automation call', 'osc(sine, 0.5)', 'renderCubemap3d'],
  ['randColor() automation call', 'randColor()', 'renderCubemap3d'],
  ['sine() automation call on the surface render', 'sine(0.5)', 'renderCubemapSurface'],
]) {
  test(`GAP-083 mat3 automation value (${label}) warns once and takes the identity default`, () => {
    const compiled = compileProgram(`cellularAutomata3d().${callName}(cubeBasis: ${value}).write(o0)`)
    assert.deepEqual(stepParam(compiled, `render/${callName}`, 'cubeBasis'), IDENTITY_MAT3)
    assert.deepEqual(compiled.diagnostics, [
      { code: 'S002', severity: 'warning', message: `Argument out of range for 'cubeBasis' in ${callName}()` },
    ])
  })
}

test('GAP-083 mat3 let-bound automation value warns once and takes the identity default', () => {
  const compiled = compileProgram('let a = sine(0.5)\ncellularAutomata3d().renderCubemap3d(cubeBasis: a).write(o0)')
  assert.deepEqual(stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemap3d()" },
  ])
})

test('GAP-083 mat3 inline let alias of identity elements is not an automation fallback', () => {
  const body = 'cellularAutomata3d().renderCubemap3d(cubeBasis: [-0, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)'
  const compiled = compileProgram(body)
  assert.deepEqual(compiled.diagnostics, [])
  const cubeBasis = stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis')
  assert.ok(Object.is(cubeBasis[0], -0), 'authored -0 survives the mat3 literal path')
  assert.deepEqual(cubeBasis.slice(1), [0, 0, 0, 1, 0, 0, 0, 1])
})

test('GAP-083 mat3 automation precedence beats a well-shaped literal on either side', () => {
  // A 9-element literal resolves to a plain array, which the literal branch
  // keeps verbatim: automation fallback must not reach into it.
  const literal = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)')
  assert.deepEqual(literal.diagnostics, [])
  assert.deepEqual(stepParam(literal, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  // The untyped scalar branch is shape-gated in the JS API instead, so the two
  // paths stay distinguished: the literal passes, the raw scalar throws.
  assert.throws(
    () => registry.resolve('renderCubemap3d', ['render']).normalizeArguments([{ name: 'cubeBasis', value: 7 }]),
    /must be a mat3/,
  )
})

// Shape boundaries the matrix above leaves open: a JS-API hole (a length-9
// array with an elided slot) is a null component that the DSL-only tuple gate
// lets through, a pick() element resolves to a number instead of warning, and
// a state parameter or empty nested array in an element zeroes only its slot.
test('GAP-083 mat3 sparse JS-API hole is a null slot, not a shape failure', () => {
  const cubemap = registry.resolve('renderCubemap3d', ['render'])
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, 0, 0, 0, 1, 0, 0, 0, ,]
  assert.equal(sparse.length, 9)
  // Array#some and Array#map both skip elided slots, so the hole survives the
  // gate and the clone: the result is length 9 with no own property at 8.
  const normalized = cubemap.normalizeArguments([{ name: 'cubeBasis', value: sparse }]).cubeBasis
  assert.equal(normalized.length, 9)
  assert.equal(8 in normalized, false)
  assert.deepEqual([...normalized.slice(0, 8)], [1, 0, 0, 0, 1, 0, 0, 0])
  // An explicit undefined in the same slot is a non-number and still throws,
  // so the hole is admitted by elision rather than by any missing value.
  assert.throws(
    () => cubemap.normalizeArguments([{ name: 'cubeBasis', value: [1, 0, 0, 0, 1, 0, 0, 0, undefined] }]),
    /must be a mat3/,
  )
})

test('GAP-083 mat3 pick() element resolves to a number without a warning', () => {
  const compiled = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, pick(4, 4), 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.deepEqual(stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 4, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(compiled.diagnostics, [])
})

test('GAP-083 mat3 state-parameter and empty-nested-row elements zero one slot each', () => {
  const state = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, s0, 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.deepEqual(stepParam(state, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 0, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(state.diagnostics, [
    { code: 'S002', severity: 'warning', message: 'Array element must be a number for \'cubeBasis\' in renderCubemap3d()' },
  ])

  const empty = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [[], 1, 2, 3, 4, 5, 6, 7, 8]).write(o0)')
  assert.deepEqual(stepParam(empty, 'render/renderCubemap3d', 'cubeBasis'), [0, 1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(empty.diagnostics.length, 1)
})

test('GAP-083 mat3 member leaf is a scalar and throws "must be a mat3"', () => {
  for (const leaf of ['channel.r', 'palette.brushedMetal', 'channel.b']) {
    assert.throws(
      () => compileProgram(`cellularAutomata3d().renderCubemap3d(cubeBasis: ${leaf}).write(o0)`),
      (error) => error.name === 'DslError' && error.code === undefined && /must be a mat3/.test(error.message),
      leaf,
    )
  }
})

test('GAP-083 mat3 boolean element costs one warning, a non-finite one two', () => {
  const mixed = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, true, 1 / 0, 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.deepEqual(stepParam(mixed, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.deepEqual(mixed.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'cubeBasis' in renderCubemap3d()" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got Infinity, requires a finite number)" },
  ])
})

// Boundary: a non-finite element is not an "authored number". Direct and
// let-bound both stop at the finite gate, but the message differs: a direct
// literal still carries Infinity, while a let clone normalized it to null.
test('GAP-083 mat3 non-finite element reports the finite gate, not the element warning', () => {
  const direct = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, 3 / 0, 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.deepEqual(stepParam(direct, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.deepEqual(direct.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got Infinity, requires a finite number)" },
  ])

  const viaLet = compileProgram('let m = [1, 2, 3 / 0, 4, 5, 6, 7, 8, 9]\ncellularAutomata3d().renderCubemap3d(cubeBasis: m).write(o0)')
  assert.deepEqual(stepParam(viaLet, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.deepEqual(viaLet.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got null, requires a finite number)" },
  ])

  // A part override reaches the same gate with the same null normalization.
  const viaPart = compileProgram('part p {\n  let m = [1, 0, 0, 0, 1, 0, 0, 0, 1]\n  renderCubemap3d(cubeBasis: m)\n}\ncellularAutomata3d().use(p, m: [1 / 0, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)')
  assert.deepEqual(stepParam(viaPart, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.equal(viaPart.diagnostics.length, 1)
  assert.match(viaPart.diagnostics[0].message, /\(got null, requires a finite number\)$/)
})

// Boundary: which elements are "authored numbers" is tracked per index, so a
// bound identifier or an automation call inside the literal is warned and
// zeroed on its own slot even when its numeric value is perfectly finite.
test('GAP-083 mat3 bound or automated elements zero only their own slot', () => {
  const boundNumber = compileProgram('let n = 5\ncellularAutomata3d().renderCubemap3d(cubeBasis: [1, n, 3, 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.deepEqual(stepParam(boundNumber, 'render/renderCubemap3d', 'cubeBasis'), [1, 0, 3, 4, 5, 6, 7, 8, 9])
  assert.equal(boundNumber.diagnostics.length, 1)

  const boundString = compileProgram('let s = "x"\ncellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, s, 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.deepEqual(stepParam(boundString, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 0, 4, 5, 6, 7, 8, 9])
  assert.equal(boundString.diagnostics.length, 1)

  const boundArray = compileProgram('let k = [1, 2]\ncellularAutomata3d().renderCubemap3d(cubeBasis: [k, 2, 3, 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.deepEqual(stepParam(boundArray, 'render/renderCubemap3d', 'cubeBasis'), [0, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.equal(boundArray.diagnostics.length, 1)

  const automated = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, chance(0.5), 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.deepEqual(stepParam(automated, 'render/renderCubemap3d', 'cubeBasis'), [1, 2, 0, 4, 5, 6, 7, 8, 9])
  assert.equal(automated.diagnostics.length, 1)

  const surface = compileProgram('cellularAutomata3d().renderCubemapSurface(cubeBasis: [1, 2, 3, 4, 5, 6, 7, 8, read(o0)]).write(o0)')
  assert.deepEqual(stepParam(surface, 'render/renderCubemapSurface', 'cubeBasis'), [1, 2, 3, 4, 5, 6, 7, 8, 0])
  assert.equal(surface.diagnostics.length, 1)
})

// Boundary: -0 is preserved in its own slot at any index, direct or cloned.
// Only the non-finite branch of the clone normalizes.
test('GAP-083 mat3 negative zero survives in place, direct and let-bound', () => {
  const middle = compileProgram('let m = [1, -0, 3, 4, 5, 6, 7, 8, 9]\ncellularAutomata3d().renderCubemap3d(cubeBasis: m).write(o0)')
  assert.deepEqual(stepParam(middle, 'render/renderCubemap3d', 'cubeBasis'), [1, -0, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(middle.diagnostics, [])
  assert.ok(Object.is(stepParam(middle, 'render/renderCubemap3d', 'cubeBasis')[1], -0))

  const directMiddle = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, -0, 3, 4, 5, 6, 7, 8, 9]).write(o0)')
  assert.ok(Object.is(stepParam(directMiddle, 'render/renderCubemap3d', 'cubeBasis')[1], -0))
  assert.deepEqual(directMiddle.diagnostics, [])
  // Unary plus over a let-bound matrix keeps the clone's -0 in slot 0.
  const plussed = compileProgram('let m = [-0, 0, 0, 0, 1, 0, 0, 0, 1]\ncellularAutomata3d().renderCubemap3d(cubeBasis: +m).write(o0)')
  assert.ok(Object.is(stepParam(plussed, 'render/renderCubemap3d', 'cubeBasis')[0], -0))
  assert.deepEqual(plussed.diagnostics, [])
  // Unary minus is not accepted before a literal or a let-bound matrix.
  for (const body of [
    'cellularAutomata3d().renderCubemap3d(cubeBasis: -[1, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)',
    'let m = [1, 0, 0, 0, 1, 0, 0, 0, 1]\ncellularAutomata3d().renderCubemap3d(cubeBasis: -m).write(o0)',
  ]) {
    assert.throws(() => compileProgram(body), /Expected number/)
  }
})

// Finiteness and counting bounds the matrix above leaves open: a mat3 literal
// only warns about a non-finite slot (it does not fall back to the whole
// identity), and each such slot is reported once, in source order.
test('GAP-083 mat3 non-finite slots warn per slot in source order', () => {
  const compiled = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [0 / 0, 1 / 0, -1 / 0, 0, 1, 0, 0, 0, 1]).write(o0)')
  assert.deepEqual(compiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got NaN, requires a finite number)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got Infinity, requires a finite number)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got -Infinity, requires a finite number)" },
  ])
  // Unlike the automation fallback, one bad slot does not replace the matrix.
  assert.deepEqual(stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  // The surface variant reports identically, so the two paths stay in step.
  const surface = compileProgram('cellularAutomata3d().renderCubemapSurface(cubeBasis: [1 / 0, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)')
  assert.deepEqual(surface.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemapSurface() (got Infinity, requires a finite number)" },
  ])
})

// A short literal keeps every slot it has; a longer one keeps its length, and a
// non-finite slot is still read and reported wherever it sits -- a 10th element
// included -- so the finiteness walk is not bounded by the nine matrix slots.
test('GAP-083 mat3 over-long and short literals keep the finiteness gate', () => {
  const short = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [0, 0, -1 / 0]).write(o0)')
  assert.deepEqual(stepParam(short, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.equal(short.diagnostics.length, 1)
  const long = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 0, 0, 0, 1, 0, 0, 0, 1, 2, 1 / 0]).write(o0)')
  assert.deepEqual(stepParam(long, 'render/renderCubemap3d', 'cubeBasis'), IDENTITY_MAT3)
  assert.deepEqual(long.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'cubeBasis' in renderCubemap3d() (got Infinity, requires a finite number)" },
  ])
  // A finite over-long literal is accepted silently and kept at its own length.
  const finite = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 0, 0, 0, 1, 0, 0, 0, 1, 2]).write(o0)')
  assert.deepEqual(finite.diagnostics, [])
  assert.deepEqual(stepParam(finite, 'render/renderCubemap3d', 'cubeBasis'), [...IDENTITY_MAT3, 2])
})

// An unknown parameter whose name collides with an Object.prototype member must
// still be reported as unknown, on the parameter's own column.
test('GAP-083 mat3 prototype-named parameter is reported as unknown', () => {
  for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.throws(
      () => compileProgram(`cellularAutomata3d().renderCubemap3d(${name}: 1).write(o0)`),
      (error) => error.code === 'S001' && error.message.endsWith(`: Unknown parameter "${name}" for render/renderCubemap3d; accepted: volumeSize, filtering, threshold, invert, cubeBasis, bgColor, bgAlpha`),
      name,
    )
  }
})
