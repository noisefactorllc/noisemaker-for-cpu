import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth3d, render') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function assertAuthorityS001(body, message, search = 'synth3d, render') {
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

// GAP-075 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

const VOL_TAIL = '\nread3d(vol0, geo0).render3d().write(o0)'

for (const [label, body, parameter, search] of [
  ['direct quoted "none" on blendMode.blendTex', 'noise().blendMode(blendTex: "none").write(o0)', 'blendTex', 'synth, mixer'],
  ['direct quoted "inputTex" on blendMode.blendTex', 'noise().blendMode(blendTex: "inputTex").write(o0)', 'blendTex', 'synth, mixer'],
  ['direct quoted "o1" on blendMode.blendTex', 'noise().write(o1)\nnoise().blendMode(blendTex: "o1").write(o0)', 'blendTex', 'synth, mixer'],
  ['direct quoted "inputTex" on lighting.heightTex', 'noise().lighting(heightTex: "inputTex").write(o0)', 'heightTex', 'synth, filter'],
  ['direct quoted "none" on cellNoise.tex', 'cellNoise(tex: "none").write(o0)', 'tex', 'classicNoisedeck\nshaders 1'],
  ['let-bound quoted "none" on blendMode.blendTex', 'let t = "none"\nnoise().blendMode(blendTex: t).write(o0)', 'blendTex', 'synth, mixer'],
  [
    'part use override quoted "none" on blendMode.blendTex',
    'noise().write(o1)\npart p {\n  let k = o1\n  noise().blendMode(blendTex: k)\n}\nuse(p, k: "none").write(o0)',
    'blendTex',
    'synth, mixer',
  ],
  [
    'part use override quoted "o1" on blendMode.blendTex',
    'noise().write(o1)\npart p {\n  let k = o1\n  noise().blendMode(blendTex: k)\n}\nuse(p, k: "o1").write(o0)',
    'blendTex',
    'synth, mixer',
  ],
  ['pick selects quoted "none" on blendMode.blendTex', 'noise().blendMode(blendTex: pick("none", none)).write(o0)', 'blendTex', 'synth, mixer'],
  ['unary plus quoted "none" on blendMode.blendTex', 'noise().blendMode(blendTex: +"none").write(o0)', 'blendTex', 'synth, mixer'],
  ['unary plus quoted "inputTex" on lighting.heightTex', 'noise().lighting(heightTex: +"inputTex").write(o0)', 'heightTex', 'synth, filter'],
]) {
  test(`GAP-075 surface parameter (${label}) reports S001`, () => {
    assertAuthorityS001(body, `String literal not allowed for surface parameter '${parameter}'`, search)
  })
}

for (const [label, body, parameter] of [
  ['direct quoted "vol0" on cellularAutomata3d.seedVol', `cellularAutomata3d(seedVol: "vol0").write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
  ['direct quoted "none" on cellularAutomata3d.seedVol', `cellularAutomata3d(seedVol: "none").write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
  ['direct quoted "vol0" on reactionDiffusion3d.seedVol', `reactionDiffusion3d(seedVol: "vol0").write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
  ['let-bound quoted "vol0" on source', `let s = "vol0"\ncellularAutomata3d(seedVol: s).write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
  [
    'part use override quoted "vol0" on source',
    `part p {\n  let k = vol0\n  cellularAutomata3d(seedVol: k).write3d(vol0, geo0)\n}\nuse(p, k: "vol0")${VOL_TAIL}`,
    'seedVol',
  ],
  ['pick selects quoted "vol0" on source', `cellularAutomata3d(seedVol: pick(vol0, "vol0")).write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
  ['unary plus quoted "vol0" on source', `cellularAutomata3d(seedVol: +"vol0").write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
]) {
  test(`GAP-075 volume string literal (${label}) reports S001`, () => {
    assertAuthorityS001(body, `String literal not allowed for volume parameter '${parameter}'`)
  })
}

for (const [label, body, parameter] of [
  ['direct quoted "geo0" on cellularAutomata3d.seedGeo', `cellularAutomata3d(seedGeo: "geo0").write3d(vol0, geo0)${VOL_TAIL}`, 'seedGeo'],
  ['direct quoted "none" on cellularAutomata3d.seedGeo', `cellularAutomata3d(seedGeo: "none").write3d(vol0, geo0)${VOL_TAIL}`, 'seedGeo'],
  ['direct quoted "geo0" on reactionDiffusion3d.seedGeo', `reactionDiffusion3d(seedGeo: "geo0").write3d(vol0, geo0)${VOL_TAIL}`, 'seedGeo'],
  ['let-bound quoted "geo0" on seedGeo', `let g = "geo0"\ncellularAutomata3d(seedGeo: g).write3d(vol0, geo0)${VOL_TAIL}`, 'seedGeo'],
  [
    'part use override quoted "geo0" on seedGeo',
    `part p {\n  let k = geo0\n  cellularAutomata3d(seedGeo: k).write3d(vol0, geo0)\n}\nuse(p, k: "geo0")${VOL_TAIL}`,
    'seedGeo',
  ],
  ['pick selects quoted "geo0" on seedGeo', `cellularAutomata3d(seedGeo: pick(geo0, "geo0")).write3d(vol0, geo0)${VOL_TAIL}`, 'seedGeo'],
  ['unary plus quoted "geo0" on seedGeo', `cellularAutomata3d(seedGeo: +"geo0").write3d(vol0, geo0)${VOL_TAIL}`, 'seedGeo'],
]) {
  test(`GAP-075 geometry string literal (${label}) reports S001`, () => {
    assertAuthorityS001(body, `String literal not allowed for geometry parameter '${parameter}'`)
  })
}

for (const [label, body, message] of [
  [
    'direct zzz on volume source',
    `cellularAutomata3d(seedVol: zzz).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' for 'seedVol' - expected vol0-vol7 or none",
  ],
  [
    'direct time on volume source',
    `cellularAutomata3d(seedVol: time).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'time' for 'seedVol' - expected vol0-vol7 or none",
  ],
  [
    'direct vol on volume source',
    `cellularAutomata3d(seedVol: vol).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'vol' for 'seedVol' - expected vol0-vol7 or none",
  ],
  [
    'direct zzz on reactionDiffusion3d.seedVol',
    `reactionDiffusion3d(seedVol: zzz).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' for 'seedVol' - expected vol0-vol7 or none",
  ],
  [
    'part use override zzz on volume source',
    `part p {\n  let k = vol0\n  cellularAutomata3d(seedVol: k).write3d(vol0, geo0)\n}\nuse(p, k: zzz)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' for 'seedVol' - expected vol0-vol7 or none",
  ],
  [
    'pick selects zzz on volume source',
    `cellularAutomata3d(seedVol: pick(vol0, zzz)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' for 'seedVol' - expected vol0-vol7 or none",
  ],
  [
    'direct zzz on geometry seedGeo',
    `cellularAutomata3d(seedGeo: zzz).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'zzz' for 'seedGeo' - expected geo0-geo7 or none",
  ],
  [
    'direct time on geometry seedGeo',
    `cellularAutomata3d(seedGeo: time).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'time' for 'seedGeo' - expected geo0-geo7 or none",
  ],
  [
    'direct geo on geometry seedGeo',
    `cellularAutomata3d(seedGeo: geo).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'geo' for 'seedGeo' - expected geo0-geo7 or none",
  ],
  [
    'part use override zzz on geometry seedGeo',
    `part p {\n  let k = geo0\n  cellularAutomata3d(seedGeo: k).write3d(vol0, geo0)\n}\nuse(p, k: zzz)${VOL_TAIL}`,
    "Invalid geometry reference 'zzz' for 'seedGeo' - expected geo0-geo7 or none",
  ],
  [
    'pick selects zzz on geometry seedGeo',
    `cellularAutomata3d(seedGeo: pick(geo0, zzz)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'zzz' for 'seedGeo' - expected geo0-geo7 or none",
  ],
]) {
  test(`GAP-075 invalid bare volume/geometry reference (${label}) reports S001`, () => {
    assertAuthorityS001(body, message)
  })
}

for (const [label, body, message] of [
  [
    'direct read3d(zzz) on volume source',
    `cellularAutomata3d(seedVol: read3d(zzz)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'direct read3d(vol8) on volume source',
    `cellularAutomata3d(seedVol: read3d(vol8)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'vol8' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'direct read3d(none) on volume source',
    `cellularAutomata3d(seedVol: read3d(none)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'none' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'direct read3d(geo0) on volume source',
    `cellularAutomata3d(seedVol: read3d(geo0)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'geo0' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'let-bound read3d(zzz) on volume source',
    `let s = read3d(zzz)\ncellularAutomata3d(seedVol: s).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'chained let read3d(zzz) on volume source',
    `let a = read3d(zzz)\nlet b = a\ncellularAutomata3d(seedVol: b).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'part use override read3d(none) on volume source',
    `part p {\n  let k = vol0\n  cellularAutomata3d(seedVol: k).write3d(vol0, geo0)\n}\nuse(p, k: read3d(none))${VOL_TAIL}`,
    "Invalid volume reference 'none' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'pick selects read3d(zzz) on volume source',
    `cellularAutomata3d(seedVol: pick(vol0, read3d(zzz))).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'unary plus read3d(zzz) on volume source',
    `cellularAutomata3d(seedVol: +read3d(zzz)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'zzz' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'direct read3d(zzz) on geometry seedGeo',
    `cellularAutomata3d(seedGeo: read3d(zzz)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'zzz' in read3d() for 'seedGeo' - expected geo0-geo7",
  ],
  [
    'direct read3d(geo8) on geometry seedGeo',
    `cellularAutomata3d(seedGeo: read3d(geo8)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'geo8' in read3d() for 'seedGeo' - expected geo0-geo7",
  ],
  [
    'direct read3d(none) on geometry seedGeo',
    `cellularAutomata3d(seedGeo: read3d(none)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'none' in read3d() for 'seedGeo' - expected geo0-geo7",
  ],
  [
    'direct read3d(vol0) on geometry seedGeo',
    `cellularAutomata3d(seedGeo: read3d(vol0)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'vol0' in read3d() for 'seedGeo' - expected geo0-geo7",
  ],
  [
    'bound name read3d(x) on volume source keeps literal argument',
    `let x = vol0\ncellularAutomata3d(seedVol: read3d(x)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'x' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'bound name read3d(x) on geometry seedGeo keeps literal argument',
    `let x = geo0\ncellularAutomata3d(seedGeo: read3d(x)).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'x' in read3d() for 'seedGeo' - expected geo0-geo7",
  ],
  [
    'let-bound read3d(x) with bound x on volume source keeps literal argument',
    `let x = vol0\nlet r = read3d(x)\ncellularAutomata3d(seedVol: r).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'x' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'let-bound read3d(x) with bound x on geometry seedGeo keeps literal argument',
    `let x = geo0\nlet r = read3d(x)\ncellularAutomata3d(seedGeo: r).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid geometry reference 'x' in read3d() for 'seedGeo' - expected geo0-geo7",
  ],
  [
    'part use override read3d(x) with bound x on volume source keeps literal argument',
    `let x = vol0\npart p {\n  let k = vol0\n  cellularAutomata3d(seedVol: k).write3d(vol0, geo0)\n}\nuse(p, k: read3d(x))${VOL_TAIL}`,
    "Invalid volume reference 'x' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'pick selects read3d(x) with bound x on volume source keeps literal argument',
    `let x = vol0\ncellularAutomata3d(seedVol: pick(vol0, read3d(x))).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'x' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'self-named let x = read3d(x) on volume source keeps literal argument',
    `let x = read3d(x)\ncellularAutomata3d(seedVol: x).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'x' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
  [
    'let-bound read3d(noise) effect name on volume source keeps literal argument',
    `let r = read3d(noise)\ncellularAutomata3d(seedVol: r).write3d(vol0, geo0)${VOL_TAIL}`,
    "Invalid volume reference 'noise' in read3d() for 'seedVol' - expected vol0-vol7",
  ],
]) {
  test(`GAP-075 invalid read3d() volume/geometry reference (${label}) reports S001`, () => {
    assertAuthorityS001(body, message)
  })
}

for (const [label, body, search, check] of [
  [
    'let-bound vol0 on cellularAutomata3d.seedVol',
    `let k = vol0\ncellularAutomata3d(seedVol: k).write3d(vol0, geo0)${VOL_TAIL}`,
    'synth3d, render',
    (compiled) => assert.equal(compiled.chains[0].steps[0].params.seedVol, 'vol0'),
  ],
  [
    'let-bound geo0 on cellularAutomata3d.seedGeo',
    `let k = geo0\ncellularAutomata3d(seedGeo: k).write3d(vol0, geo0)${VOL_TAIL}`,
    'synth3d, render',
    (compiled) => assert.equal(compiled.chains[0].steps[0].params.seedGeo, 'geo0'),
  ],
  [
    'part default vol0 overridden to vol1',
    `part p {\n  let k = vol0\n  cellularAutomata3d(seedVol: k).write3d(vol0, geo0)\n}\nuse(p, k: vol1)${VOL_TAIL}`,
    'synth3d, render',
    (compiled) => assert.equal(compiled.chains[0].steps[0].params.seedVol, 'vol1'),
  ],
  [
    'part default geo0 overridden to geo1',
    `part p {\n  let k = geo0\n  cellularAutomata3d(seedGeo: k).write3d(vol0, geo0)\n}\nuse(p, k: geo1)${VOL_TAIL}`,
    'synth3d, render',
    (compiled) => assert.equal(compiled.chains[0].steps[0].params.seedGeo, 'geo1'),
  ],
  [
    'unused reference-token and read3d let bindings',
    'let v = vol0\nlet g = geo0\nlet r = s0\nlet x = xyz0\nlet u = read3d(zzz)\nnoise().write(o0)',
    'synth, filter',
    (compiled) => assert.equal(compiled.chains.length, 1),
  ],
]) {
  test(`GAP-075 reference let binding (${label}) is accepted`, () => {
    const compiled = compileProgram(body, search)
    check(compiled)
  })
}

// A two-argument read3d(vol0, geo0) in a value position nulls a volume or a
// geometry parameter. That outcome has to survive the value passing through
// pick() (the only branch is taken) and through a let holding such a pick: a
// pick option's meta is copied onto the whole call, so a lost read3dHasGeo
// leaked the reference string into the slot instead of null.
for (const [label, body, parameter] of [
  ['pick of a two-argument read3d on seedVol', `cellularAutomata3d(seedVol: pick(read3d(vol1, geo1))).write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
  ['pick of a two-argument read3d on seedGeo', `cellularAutomata3d(seedGeo: pick(read3d(geo1, geo1))).write3d(vol0, geo0)${VOL_TAIL}`, 'seedGeo'],
  ['let-bound pick of a two-argument read3d on seedVol', `let r = pick(read3d(vol1, geo1))\ncellularAutomata3d(seedVol: r).write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
  ['nested pick of a two-argument read3d on seedVol', `cellularAutomata3d(seedVol: pick(pick(read3d(vol1, geo1)))).write3d(vol0, geo0)${VOL_TAIL}`, 'seedVol'],
]) {
  test(`GAP-075 picked two-argument read3d value nulls ${parameter} (${label})`, () => {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, [], body)
    assert.equal(compiled.chains[0].steps[0].params[parameter], null, body)
  })
}

test('GAP-075 controls: a picked one-argument read3d keeps its reference and a void read3d is still S001', () => {
  assert.equal(compileProgram(`cellularAutomata3d(seedVol: pick(read3d(vol1))).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedVol, 'vol1')
  assert.equal(compileProgram(`cellularAutomata3d(seedVol: pick("vol0", read3d(vol2))).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedVol, 'vol2')
  for (const body of [
    `cellularAutomata3d(seedVol: pick(read3d(zzz))).write3d(vol0, geo0)${VOL_TAIL}`,
    `cellularAutomata3d(seedVol: read3d(zzz)).write3d(vol0, geo0)${VOL_TAIL}`,
  ]) {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S001' && error.message.endsWith(": Invalid volume reference 'zzz' in read3d() for 'seedVol' - expected vol0-vol7"),
      body,
    )
  }
})

// A `read()/read3d()` passed as a value is not a chain element, so its `_id:`
// is rejected with S001 where a surface, volume or geometry parameter takes the
// value (upstream rejectValueId). pick() stands for the option it chose, so the
// rejection has to survive the wrapping and a let holding the pick; the column
// is the `_id:` value, which only pick() moves.
for (const [label, body, line, column] of [
  ['direct read3d(vol0, geo0, _id:) on seedVol', 'cellularAutomata3d(seedVol: read3d(vol0, geo0, _id: "bad")).write3d(vol0, geo0)' + VOL_TAIL, 3, 53],
  ['pick of read3d(vol0, geo0, _id:) on seedVol', 'cellularAutomata3d(seedVol: pick(read3d(vol0, geo0, _id: "bad"))).write3d(vol0, geo0)' + VOL_TAIL, 3, 58],
  ['let-bound pick of read3d(vol0, geo0, _id:) on seedVol', 'let r = pick(read3d(vol0, geo0, _id: "bad"))\ncellularAutomata3d(seedVol: r).write3d(vol0, geo0)' + VOL_TAIL, 3, 38],
  ['direct read3d(geo0, _id:) on seedGeo', 'cellularAutomata3d(seedGeo: read3d(geo0, _id: "bad")).write3d(vol0, geo0)' + VOL_TAIL, 3, 47],
  ['pick of read3d(geo0, _id:) on seedGeo', 'cellularAutomata3d(seedGeo: pick(read3d(geo0, _id: "bad"))).write3d(vol0, geo0)' + VOL_TAIL, 3, 52],
  ['nested pick of read3d(vol0, geo0, _id:) on seedVol', 'cellularAutomata3d(seedVol: pick(pick(read3d(vol0, geo0, _id: "bad")))).write3d(vol0, geo0)' + VOL_TAIL, 3, 63],
]) {
  test(`GAP-094 a value _id: stays S001 through pick() and lets (${label})`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => {
        assert.equal(error.code, 'S001', body)
        assert.equal(error.line, line, body)
        assert.equal(error.column, column, body)
        assert.ok(error.message.endsWith(": _id: names a chain element, and a 'read()' or 'read3d()' passed as a value is not one"), error.message)
        return true
      },
      body,
    )
  })
}

// GAP-094 rejects the value `_id:` only where a surface, volume or geometry
// parameter takes the value; a non-reference parameter keeps its own fallback,
// so pick() must not widen that either. Both readings are compared against the
// same program without the `_id:` to prove the warning and the fallback are the
// plain read3d() ones, not a new outcome.
for (const [label, withId, withoutId] of [
  [
    'pick of read3d(vol0, geo0, _id:) on an int parameter',
    'noise(seed: pick(read3d(vol0, geo0, _id: "bad"))).write(o0)',
    'noise(seed: pick(read3d(vol0, geo0))).write(o0)',
  ],
  [
    'let-bound read3d(vol0, geo0, _id:) on an int parameter',
    'let r = read3d(vol0, geo0, _id: "bad")\nnoise(seed: r).write(o0)',
    'let r = read3d(vol0, geo0)\nnoise(seed: r).write(o0)',
  ],
]) {
  test(`GAP-094 a value _id: keeps its fallback on a non-reference parameter (${label})`, () => {
    const marked = compileProgram(withId, 'synth')
    const plain = compileProgram(withoutId, 'synth')
    assert.deepEqual(marked.diagnostics, plain.diagnostics, withId)
    assert.deepEqual(marked.diagnostics.map((entry) => entry.code), ['S002'], withId)
    assert.equal(marked.chains[0].steps[0].params.seed, plain.chains[0].steps[0].params.seed, withId)
  })
}

test('GAP-075 controls: valid surface/volume/geometry references, unselected pick branches, and S003 let rules remain intact', () => {
  const texO1 = compileProgram('noise().write(o1)\nnoise().blendMode(blendTex: o1).write(o0)', 'synth, mixer').chains[1].steps[1].params.blendTex
  assert.equal(texO1.kind, 'surface')
  assert.equal(texO1.name, 'o1')
  assert.equal(compileProgram('noise().blendMode(blendTex: none).write(o0)', 'synth, mixer').chains[0].steps[1].params.blendTex, null)
  assert.deepEqual(
    compileProgram('noise().lighting(heightTex: inputTex).write(o0)', 'synth, filter').chains[0].steps[1].params.heightTex,
    { kind: 'input' },
  )
  assert.equal(compileProgram('noise().blendMode(blendTex: pick(none, "none")).write(o0)', 'synth, mixer').chains[0].steps[1].params.blendTex, null)
  assert.equal(compileProgram(`cellularAutomata3d(seedVol: vol0).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedVol, 'vol0')
  assert.equal(compileProgram(`cellularAutomata3d(seedVol: vol7).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedVol, 'vol7')
  assert.equal(compileProgram(`cellularAutomata3d(seedVol: none).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedVol, 'none')
  assert.equal(compileProgram(`cellularAutomata3d(seedVol: read3d(vol0)).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedVol, 'vol0')
  assert.equal(compileProgram(`cellularAutomata3d(seedVol: pick("vol0", vol0)).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedVol, 'vol0')
  assert.equal(compileProgram(`cellularAutomata3d(seedGeo: geo0).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedGeo, 'geo0')
  assert.equal(compileProgram(`cellularAutomata3d(seedGeo: geo7).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedGeo, 'geo7')
  assert.equal(compileProgram(`cellularAutomata3d(seedGeo: none).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedGeo, 'none')
  assert.equal(compileProgram(`cellularAutomata3d(seedGeo: read3d(geo0)).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedGeo, 'geo0')
  assert.equal(compileProgram(`cellularAutomata3d(seedGeo: pick("geo0", geo0)).write3d(vol0, geo0)${VOL_TAIL}`).chains[0].steps[0].params.seedGeo, 'geo0')
  assert.throws(
    () => compileProgram('let k = zzz\nnoise().write(o0)', 'synth, filter'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  assert.throws(
    () => compileProgram('let k = none\nnoise().write(o0)', 'synth, filter'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'none'"),
  )
})
