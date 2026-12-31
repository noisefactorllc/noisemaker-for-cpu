import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { elementIdentity } from '../src/runtime/element-state-keys.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, synth3d, filter, mixer, render') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function s010(id) {
  return {
    code: 'S010',
    severity: 'warning',
    message: `Duplicate _id: "${id}": another element, compiled before this one, keeps it`,
  }
}

function s014(message) {
  return {
    code: 'S014',
    severity: 'warning',
    message,
  }
}

// GAP-085 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, expected] of [
  ['duplicate _id across two chains', 'noise(_id: "a").write(o0)\nnoise(_id: "a").write(o1)', [s010('a')]],
  ['duplicate _id in the same chain', 'noise(_id: "a").blur(_id: "a").write(o0)', [s010('a')]],
  ['duplicate _id on write steps', 'noise(_id: "n").write(o1, _id: "w")\nread(_id: "r", tex: o1).invert(_id: "i").write(o0, _id: "w")', [s010('w')]],
  ['duplicate _id across effect and read', 'noise(_id: "a").write(o1)\nread(o1, _id: "a").write(o0)', [s010('a')]],
  ['duplicate _id on write3d steps', 'noise3d().write3d(vol0, geo0, _id: "w").write3d(vol1, geo1, _id: "w").render3d().write(o0)', [s010('w')]],
  ['duplicate _id across effect and read3d', 'noise3d(_id: "a").write3d(vol0, geo0)\nread3d(vol0, geo0, _id: "a").render3d().write(o0)', [s010('a')]],
  ['duplicate _id across outer and inline chain', 'noise(_id: "a").blendMode(blendTex: noise(_id: "a")).write(o0)', [s010('a')]],
  ['duplicate _id inside subchain', 'noise(_id: "a").subchain(id: "s") { .invert(_id: "a") }.write(o0)', [s010('a')]],
  ['duplicate _id on three elements emits two warnings', 'noise(_id: "a").write(o0)\nnoise(_id: "a").write(o1)\nnoise(_id: "a").write(o2)', [s010('a'), s010('a')]],
  ['duplicate _id on partial call sites', 'let n = noise()\nn(_id: "a").write(o0)\nn(_id: "a").write(o1)', [s010('a')]],
  ['duplicate _id inside one part use', 'part p {\n  noise(_id: "a").invert(_id: "a")\n}\nuse(p, _id: "u1").write(o0)', [s010('a')]],
  ['duplicate _id inside nested part use same scope', 'part inner {\n  noise(_id: "a").invert(_id: "a")\n}\npart outer {\n  use(inner, _id: "in1")\n}\nuse(outer, _id: "out1").write(o0)', [s010('a')]],
  ['duplicate _id with taken maybe(1) block', 'maybe(1) {\n  noise(_id: "a").write(o0)\n}\nnoise(_id: "a").write(o1)', [s010('a')]],
  ['duplicate _id with taken maybe(1) tail', 'noise(_id: "a").maybe(1) { .invert(_id: "a") }.write(o0)', [s010('a')]],
  ['duplicate _id across if/else branches', 'if (true) {\n  noise(_id: "a").write(o0)\n} else {\n  noise(_id: "a").write(o1)\n}', [s010('a')]],
  ['multi-id S010 ordering follows first-occurrence group order', 'noise(_id: "b").write(o0)\nnoise(_id: "a").write(o1)\nnoise(_id: "a").write(o2)\nnoise(_id: "b").write(o3)', [s010('b'), s010('a')]],
  ['S014 compile-time warning precedes settled S010 warning', 'noise(_id: "a").write(o0)\nnoise(_id: "a").write(o1)\nnoise().write(o2)\nnoise(_id: "noise_3").write(o3)', [s014("'noise_3' is another element's _id:, so this element draws as 'noise_3''"), s010('a')]],
]) {
  test(`GAP-085 S010 (${label})`, () => {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, expected)
  })
}

for (const [label, body, expected] of [
  ['occurrence collides with later _id', 'noise().write(o0)\nnoise(_id: "noise_1").write(o1)', [s014("'noise_1' is another element's _id:, so this element draws as 'noise_1''")]],
  ['occurrence collides with earlier _id', 'noise(_id: "noise_2").write(o0)\nnoise().write(o1)', [s014("'noise_2' is another element's _id:, so this element draws as 'noise_2''")]],
  ['occurrence collides with earlier given name', 'noise(_id: "noise_1").write(o0)\nnoise().write(o1)\nnoise(_id: "noise_2").write(o2)', [s014("'noise_2' is another element's _id:, so this element draws as 'noise_2''")]],
  ['partial explicit _id collides with body occurrence', 'let n = noise(_id: "noise_2")\nnoise().write(o0)\nn().write(o1)', [s014("'noise_2' is another element's _id:, so this element draws as 'noise_2''")]],
  ['use occurrence collides with later use _id', 'part p {\n  noise()\n}\nuse(p).write(o0)\nuse(p, _id: "use_1").write(o1)', [s014("'use_1' is another element's _id:, so this element draws as 'use_1''")]],
  ['occurrence collides with _id inside untaken maybe(0)', 'maybe(0) {\n  noise(_id: "noise_2").write(o0)\n}\nnoise().write(o1)', [s014("'noise_2' is another element's _id:, so this element draws as 'noise_2''")]],
  ['let call-site _id collides with let own name', 'let n = noise()\nn(_id: "noise_1").write(o0)', [s014("'noise_1' is the let's own name for an element, so this element draws as 'noise_1''")]],
  ['let call-site S014 deduplicates across repeated part uses', 'part p {\n  let n = noise()\n  n(_id: "noise_1").write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")', [s014("'noise_1' is the let's own name for an element, so this element draws as 'noise_1''")]],
  ['part use override chain internal _id collision emits S014', 'part p {\n  let x = 1\n  solid().blendMode(blendTex: x).write(o0)\n}\nuse(p, _id: "u1", x: noise().invert(_id: "noise_1"))', [s014("'noise_1' is another element's _id: in this let, so this element draws as 'noise_1''")]],
  ['nested part use override chain S014 deduplicates across repeated outer uses', 'part p {\n  let x = 1\n  .blendMode(blendTex: x)\n}\npart q {\n  .use(p, _id: "u1", x: noise().invert(_id: "noise_1"))\n}\nsolid().use(q, _id: "q1").write(o0)\nsolid().use(q, _id: "q2").write(o1)', [s014("'noise_1' is another element's _id: in this let, so this element draws as 'noise_1''")]],
]) {
  test(`GAP-085 S014 (${label})`, () => {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, expected)
  })
}

for (const [label, body, expectedId] of [
  ['direct let partial _id reused', 'let n = noise(_id: "a")\nn().write(o0)\nn().write(o1)', 'a'],
  ['nested inline chain _id in let partial reused', 'let n = blendMode(blendTex: noise(_id: "x"))\nsolid().n(_id: "p").write(o0)\nsolid().n(_id: "q").write(o1)', 'x'],
  ['chained let partial _id reused', 'let a = noise(_id: "x")\nlet b = a()\nb().write(o0)\na().write(o1)', 'x'],
  ['pick let value _id reused', 'let v = pick(noise(_id: "x"), noise(_id: "y"))\nsolid().blendMode(blendTex: v).write(o0)\nsolid().blendMode(blendTex: v).write(o1)', 'x'],
  ['outer let _id reused across two part uses', 'let n = noise(_id: "a")\npart p {\n  n().write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")', 'a'],
]) {
  test(`GAP-085 S011 (${label})`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S011' && error.message.endsWith(`: _id: "${expectedId}" is in a 'let' value used more than once, so its uses would share one id`),
    )
  })
}

for (const [label, body, expectedSuffix] of [
  ['numeric _id on effect', 'noise(_id: 5).write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['digit-leading _id on effect', 'noise(_id: "9bad").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['hyphenated _id on effect', 'noise(_id: "a-b").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['underscore-leading _id on effect', 'noise(_id: "_a").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['empty _id on effect', 'noise(_id: "").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['numeric _id on use()', 'part p {\n  noise()\n}\nuse(p, _id: 5).write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['digit-leading _id on use()', 'part p {\n  noise()\n}\nuse(p, _id: "9bad").write(o0)', ": _id: takes a string literal of letters, digits and '_' that starts with a letter"],
  ['_id inside part without use _id', 'part p {\n  noise(_id: "a")\n}\nuse(p).write(o0)', ": an _id: inside a part needs an _id: on every use of that part: 'noise'"],
  ['_id inside nested part without outer use _id', 'part inner {\n  noise(_id: "a")\n}\npart outer {\n  use(inner, _id: "in1")\n}\nuse(outer).write(o0)', ": an _id: inside a part needs an _id: on every use of that part: 'noise'"],
]) {
  test(`GAP-085 S001 (${label})`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => error.code === 'S001' && error.message.endsWith(expectedSuffix),
    )
  })
}

// GAP-094: `_id:` on a read() or read3d() passed as a parameter value names a
// chain element, and such a read is not one (noisemaker 2.x
// 31f2f5e5acb2210da6c80ce2c068bebb9fd7296a, rejectValueId). The rejection is
// S001, once per value use, directly, through a let (single and repeated),
// inside a part (its body and a use override), and for invalid `_id:` values.
const VALUE_ID_SUFFIX = "_id: names a chain element, and a 'read()' or 'read3d()' passed as a value is not one"

function assertValueIdRejected(body, search = 'synth, synth3d, filter, mixer, render') {
  assert.throws(
    () => compileProgram(body, search),
    (error) => error.code === 'S001' && error.message.endsWith(`: ${VALUE_ID_SUFFIX}`),
    body,
  )
}

for (const [label, body] of [
  ['direct read', 'noise().blendMode(blendTex: read(o0, _id: "bad")).write(o0)'],
  ['direct read with skip metadata', 'noise().blendMode(blendTex: read(o0, _skip: true, _id: "bad")).write(o0)'],
  ['invalid direct read _id', 'noise().blendMode(blendTex: read(o0, _id: "1bad")).write(o0)'],
  ['direct one-argument read3d volume', 'noise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedVol: read3d(vol0, _id: "bad")).render3d().write(o0)'],
  ['invalid direct one-argument read3d _id', 'noise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedVol: read3d(vol0, _id: "1bad")).render3d().write(o0)'],
  ['direct one-argument read3d geometry', 'noise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedGeo: read3d(geo0, _id: "bad")).render3d().write(o0)'],
  ['direct two-argument read3d', 'noise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedVol: read3d(vol0, geo0, _id: "bad")).render3d().write(o0)'],
  ['invalid direct two-argument read3d _id', 'noise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedVol: read3d(vol0, geo0, _id: "1bad")).render3d().write(o0)'],
  ['let-bound two-argument read3d used once', 'let r = read3d(vol0, geo0, _id: "bad")\nnoise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedVol: r).render3d().write(o0)'],
  ['let-bound two-argument read3d used twice', 'let r = read3d(vol0, geo0, _id: "bad")\nnoise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedVol: r).render3d().write(o0)\ncellularAutomata3d(seedVol: r).render3d().write(o1)'],
  ['part-scoped two-argument read3d', 'part p {\n  let r = read3d(vol0, geo0, _id: "bad");\n  .cellularAutomata3d(seedVol: r).render3d()\n}\nnoise3d().write3d(vol0, geo0)\ncellularAutomata3d().use(p).render3d().write(o0)'],
  ['part override two-argument read3d value', 'part p {\n  let v = vol0\n  cellularAutomata3d(seedVol: v).render3d()\n}\nlet r = read3d(vol0, geo0, _id: "bad")\nnoise3d().write3d(vol0, geo0)\ncellularAutomata3d().use(p, v: r).render3d().write(o0)'],
  ['let-bound read used once', 'let r = read(o0, _id: "bad")\nnoise().blendMode(blendTex: r).write(o0)'],
  ['let-bound read used twice', 'let r = read(o0, _id: "bad")\nnoise().blendMode(blendTex: r).write(o0)\nnoise().blendMode(blendTex: r).write(o1)'],
  ['let-bound read3d used once', 'let v = read3d(vol0, _id: "bad")\nnoise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedVol: v).render3d().write(o0)'],
  ['part-scoped read', 'part p {\n  .blendMode(blendTex: read(o0, _id: "bad"))\n}\nnoise().use(p).write(o0)'],
  ['part-scoped let-bound read', 'part p {\n  let r = read(o0, _id: "bad");\n  .blendMode(blendTex: r)\n}\nnoise().use(p).write(o0)'],
  ['part override read value', 'part p {\n  let t = o0\n  .blendMode(blendTex: t)\n}\nlet r = read(o0, _id: "bad")\nnoise().use(p, t: r).write(o0)'],
  ['part override read3d value', 'part p {\n  let v = vol0\n  cellularAutomata3d(seedVol: v).render3d()\n}\nlet r = read3d(vol0, _id: "bad")\nnoise3d().write3d(vol0, geo0)\ncellularAutomata3d().use(p, v: r).render3d().write(o0)'],
]) {
  test(`GAP-094 value-position _id rejected with S001 (${label})`, () => {
    assertValueIdRejected(body)
  })
}

test('GAP-094 a let-bound read _id used as a chain element keeps its element id and reuse is S011, not S001', () => {
  assert.throws(
    () => compileProgram('let r = read(o0, _id: "bad")\nr().invert().write(o0)\nr().write(o1)'),
    (error) => error.code === 'S011',
  )
})

test('GAP-094 _id stays valid on chain-starter read and read3d elements', () => {
  const plan = compileProgram('read(o0, _id: "ok").blendMode(mix: 0.5).write(o0)')
  assert.equal(plan.chains[0].steps[0]._id, 'ok')
  const volumePlan = compileProgram('noise3d().write3d(vol0, geo0)\nread3d(vol0, geo0, _id: "ok").render3d().write(o0)')
  assert.equal(volumePlan.chains[1].steps[0]._id, 'ok')
})

test('GAP-094 value-position reads without _id and an unused let read stay accepted', () => {
  assert.deepEqual(compileProgram('noise().blendMode(blendTex: read(o0, _skip: true)).write(o0)').diagnostics, [])
  assert.deepEqual(compileProgram('let r = read(o0, _id: "bad")\nnoise().write(o0)').diagnostics, [])
})

// A two-argument read3d(vol0, geo0) in a value position is a Read3D value
// node without `_id:` too (noisemaker 2.x 31f2f5e5 validator param branches):
// it leaves a volume or geometry parameter null, and a surface parameter at its
// default, instead of failing as a non-effect chain.
for (const [label, body, param, expected] of [
  ['direct volume parameter', 'noise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedVol: read3d(vol0, geo0)).render3d().write(o0)', 'seedVol', null],
  ['let-bound volume parameter', 'noise3d().write3d(vol0, geo0)\nlet r = read3d(vol0, geo0)\ncellularAutomata3d(seedVol: r).render3d().write(o0)', 'seedVol', null],
  ['direct geometry parameter', 'noise3d().write3d(vol0, geo0)\ncellularAutomata3d(seedGeo: read3d(vol0, geo0)).render3d().write(o0)', 'seedGeo', null],
  ['let-bound geometry parameter', 'noise3d().write3d(vol0, geo0)\nlet r = read3d(vol0, geo0)\ncellularAutomata3d(seedGeo: r).render3d().write(o0)', 'seedGeo', null],
]) {
  test(`GAP-094 two-argument read3d value without _id nulls the ${param} (${label})`, () => {
    const { diagnostics, chains } = compileProgram(body)
    assert.deepEqual(diagnostics, [], body)
    assert.equal(chains.at(-1).steps.find((step) => step.kind === 'effect').params[param], expected)
  })
}

test('GAP-094 a two-argument read3d value without _id keeps the surface default and unused lets accepted', () => {
  const { diagnostics, chains } = compileProgram('noise3d().write3d(vol0, geo0)\nnoise().blendMode(blendTex: read3d(vol0, geo0)).write(o0)')
  assert.deepEqual(diagnostics, [])
  assert.equal(chains.at(-1).steps.find((step) => step.kind === 'effect' && step.definition?.func === 'blendMode').params.blendTex, null)
  assert.deepEqual(compileProgram('noise3d().write3d(vol0, geo0)\nlet r = read3d(vol0, geo0)\ncellularAutomata3d().render3d().write(o0)').diagnostics, [])
})

test('GAP-094 a part override with a two-argument read3d value without _id nulls the parameter', () => {
  const { diagnostics, chains } = compileProgram('part p {\n  let v = vol0\n  cellularAutomata3d(seedVol: v).render3d()\n}\nnoise3d().write3d(vol0, geo0)\ncellularAutomata3d().use(p, v: read3d(vol0, geo0)).render3d().write(o0)')
  assert.deepEqual(diagnostics, [])
  assert.equal(chains.at(-1).steps.filter((step) => step.kind === 'effect' && step.definition?.func === 'cellularAutomata3d').at(-1).params.seedVol, null)
})

test('GAP-094 a value read with _id on a scalar parameter keeps the S002 fallback', () => {
  const compiled = compileProgram('noise(scaleX: read(o0, _id: "bad")).write(o0)')
  assert.deepEqual(compiled.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'scaleX' in noise()",
  }])
})

test('GAP-085 S011 part-local let _id does not leak across separate part uses', () => {
  const compiled = compileProgram('part p {\n  let n = noise(_id: "a")\n  n().write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")')
  assert.deepEqual(compiled.diagnostics, [])
})

test('GAP-085 a repeated _id: argument keeps the last value and S010 follows it', () => {
  const compiled = compileProgram('noise(_id: "a", _id: "b").write(o0)\nnoise(_id: "a").write(o1)')
  assert.deepEqual(compiled.diagnostics, [])
  assert.deepEqual(compiled.chains.map((chain) => chain.steps[0]._id), ['b', 'a'])
})

test('GAP-085 a repeated identical _id: argument still counts twice for S010', () => {
  const compiled = compileProgram('noise(_id: "a", _id: "a").write(o0)\nnoise(_id: "a").write(o1)')
  assert.deepEqual(compiled.diagnostics, [s010('a')])
  assert.equal(compiled.chains[1].steps[0].idDuplicate, true)
})

test('GAP-085 S010 in an untaken if branch flags the element compiled before it', () => {
  const compiled = compileProgram('if (false) {\n  noise(_id: "a").write(o0)\n}\nnoise(_id: "a").write(o1)')
  assert.deepEqual(compiled.diagnostics, [s010('a')])
  assert.equal(compiled.chains[0].steps[0].idDuplicate, true)
})

test('GAP-085 S011 counts a let _id used again in an untaken maybe(0) block', () => {
  assert.throws(
    () => compileProgram('let n = noise(_id: "a")\nmaybe(0) {\n  n().write(o0)\n}\nn().write(o1)'),
    (error) => error.code === 'S011' && error.message.endsWith(': _id: "a" is in a \'let\' value used more than once, so its uses would share one id'),
  )
})

test('GAP-085 a let _id reached once only, inside an untaken maybe(0), stays accepted', () => {
  const compiled = compileProgram('let n = noise(_id: "a")\nmaybe(0) {\n  n().write(o0)\n}\nnoise().write(o1)')
  assert.deepEqual(compiled.diagnostics, [])
})

test('GAP-085 controls: distinct scopes, untaken maybe branches, and unique _id values produce no diagnostics', () => {
  for (const body of [
    'noise(_id: "a").write(o1, _id: "w1")\nread(o1, _id: "r1").invert(_id: "b").write(o0, _id: "w2")',
    'maybe(0) {\n  noise(_id: "a").write(o0)\n}\nnoise(_id: "a").write(o1)',
    'noise(_id: "a").maybe(0) { .invert(_id: "a") }.write(o0)',
    'part p {\n  noise(_id: "a")\n}\nuse(p, _id: "u1").write(o0)\nuse(p, _id: "u2").write(o1)',
    'part p {\n  noise(_id: "a")\n}\nnoise(_id: "a").write(o0)\nuse(p, _id: "u1").write(o1)',
    'part p {\n  noise(_id: "a")\n}\nuse(p, _id: "u1").write(o0)\nuse(p, _id: "u1").write(o1)',
    'part inner {\n  noise(_id: "a")\n}\npart outer {\n  use(inner, _id: "in1")\n}\nuse(outer, _id: "out1").write(o0)\nuse(outer, _id: "out2").write(o1)',
  ]) {
    assert.deepEqual(compileProgram(body).diagnostics, [], body)
  }
})

// An `_id:` on an I/O step inside a part body stays per instance and raises no
// S010 across uses, while the same duplication at top level does warn.
test('GAP-085 I/O step ids inside a part body raise no cross-instance S010', () => {
  const inPart = compileProgram('part p {\n  noise().write(o1, _id: "w")\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")')
  assert.deepEqual(inPart.diagnostics, [])
  assert.deepEqual(inPart.chains.map(({ steps }) => steps[1]._id), ['w', 'w'])
  assert.deepEqual(inPart.chains.map(({ steps }) => steps[1].idDuplicate ?? false), [false, false])

  const topLevel = compileProgram('noise().write(o1, _id: "w")\nnoise().write(o2, _id: "w")')
  assert.deepEqual(topLevel.diagnostics, [s010('w')])
  assert.equal(topLevel.chains[1].steps[1].idDuplicate, true)
})

// GAP-085 boundary: an `_id:` authored only inside an untaken `maybe(0)` block
// never compiles, so it claims no identity and collides with nothing — while the
// same id in a taken `maybe(1)` block does collide with a later element.
for (const [label, body, expected] of [
  ['untaken block id does not collide with a later element', 'maybe(0) {\n  noise(_id: "a").write(o0)\n}\nnoise(_id: "a").write(o1)', []],
  ['untaken block dedupes its own repeated ids', 'maybe(0) {\n  noise(_id: "a").write(o0)\n  noise(_id: "a").write(o1)\n}\nnoise().write(o2)', []],
  ['untaken block id still loses to an earlier taken element', 'noise(_id: "a").write(o0)\nmaybe(0) {\n  noise(_id: "a").write(o1)\n}\nnoise(_id: "a").write(o2)', [s010('a')]],
  ['taken block collides with a later element', 'maybe(1) {\n  noise(_id: "a").write(o0)\n}\nnoise(_id: "a").write(o1)', [s010('a')]],
]) {
  test(`GAP-085 S010 untaken branch (${label})`, () => {
    assert.deepEqual(compileProgram(body).diagnostics, expected)
  })
}

// GAP-085 boundary: a part-body `_id:` collision reports once per use instance,
// one warning each, in instance order — not one deduplicated warning.
test('GAP-085 S010 inside a part body reports once per use instance', () => {
  const compiled = compileProgram('part p {\n  noise(_id: "a").invert(_id: "a")\n}\nuse(p, _id: "u1").write(o0)\nuse(p, _id: "u2").write(o1)')
  assert.deepEqual(compiled.diagnostics, [s010('a'), s010('a')])
  assert.deepEqual(compiled.chains.map(({ steps }) => steps.map(step => step.idScope)), [['u1', 'u1', undefined], ['u2', 'u2', undefined]])
})

// GAP-085 boundary: a skipped (`_skip: true`) element still claims its `_id:`,
// so a later element with that id is the duplicate loser.
test('GAP-085 S010 a skipped element still keeps its id against a later one', () => {
  const compiled = compileProgram('noise(_id: "a", _skip: true).write(o0)\nnoise(_id: "a").write(o1)')
  assert.deepEqual(compiled.diagnostics, [s010('a')])
  assert.deepEqual(compiled.chains.map(({ steps }) => steps[0].idDuplicate), [undefined, true])
})

// GAP-085 boundary: a `subchain(id:)` scope is not part of an element's
// instance identity — only enclosing `use` key names are — so the same
// `_id:` inside two `subchain(id:)` blocks of separate chains collides (one
// S010 on the later element) and both keep the bare `_id:` as their identity.
test('GAP-085 S010 collides inside a subchain scope repeated across chains', () => {
  const compiled = compileProgram(
    'noise().subchain(id: "s") { .invert(_id: "x") }.write(o0)\n'
    + 'noise().subchain(id: "s") { .invert(_id: "x") }.write(o1)',
  )
  assert.deepEqual(compiled.diagnostics, [s010('x')])
  assert.deepEqual(
    compiled.chains.map(({ steps }) => steps.filter((step) => step._id === 'x').map((step) => step.idDuplicate ?? false)),
    [[false], [true]],
  )
  assert.deepEqual(
    compiled.chains.map(({ steps }) => steps.filter((step) => step._id === 'x').map((step) => elementIdentity(step))),
    [['x'], ['x']],
  )
})

// GAP-085 boundary: `idScope` joins `use` key names only, so two different
// parts under one use key that both hold one `_id:` do not collide: each
// carries `<useKey>/<id>` and keys its own state.
test('GAP-085 one _id: in two different parts under one use key stays distinct', () => {
  const compiled = compileProgram(
    'part a {\n  noise(_id: "x")\n}\n'
    + 'part b {\n  invert(_id: "x")\n}\n'
    + 'use(a, _id: "u").use(b, _id: "u").write(o0)',
  )
  assert.deepEqual(compiled.diagnostics, [])
  assert.deepEqual(
    compiled.chains.flatMap(({ steps }) => steps.filter((step) => step._id === 'x').map((step) => elementIdentity(step))),
    ['u/x', 'use_2/x'],
  )
})

// GAP-085 boundary: an element `_id:` that equals its own `use` key still
// nests, giving `u/u` rather than colliding with the use key name.
test('GAP-085 an element _id: equal to its use key still nests', () => {
  const compiled = compileProgram('part p {\n  noise(_id: "u")\n}\nuse(p, _id: "u").write(o0)')
  assert.deepEqual(compiled.diagnostics, [])
  assert.deepEqual(
    compiled.chains.map(({ steps }) => elementIdentity(steps.find((step) => step._id === 'u'))),
    ['u/u'],
  )
})

// GAP-085 boundary: an element id inside a part is per instance — distinct
// `use` keys keep distinct identities with no S010, and a repeated use key is
// itself de-duplicated so the second instance never claims the first's identity.
test('GAP-085 part element identities stay distinct per use and per repeated use id', () => {
  const part = 'part p {\n  noise(_id: "e")\n}\n'
  const distinct = compileProgram(`${part}use(p, _id: "u1").write(o0)\nuse(p, _id: "u2").write(o1)`)
  assert.deepEqual(distinct.diagnostics, [])
  assert.deepEqual(
    distinct.chains.map(({ steps }) => elementIdentity(steps.find((step) => step._id === 'e'))),
    ['u1/e', 'u2/e'],
  )

  const repeated = compileProgram(`${part}use(p, _id: "u").write(o0)\nuse(p, _id: "u").write(o1)`)
  assert.deepEqual(repeated.diagnostics, [])
  assert.deepEqual(
    repeated.chains.map(({ steps }) => elementIdentity(steps.find((step) => step._id === 'e'))),
    ['u/e', 'use_2/e'],
  )
})
