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

// GAP-077 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, effectId, parameter, expected, search = 'synth, filter'] of [
  ['direct true on osc2d.oscType', 'osc2d(oscType: true).write(o0)', 'synth/osc2d', 'oscType', 1],
  ['direct false on osc2d.oscType', 'osc2d(oscType: false).write(o0)', 'synth/osc2d', 'oscType', 0],
  ['chance(0.5) on osc2d.oscType', 'osc2d(oscType: chance(0.5)).write(o0)', 'synth/osc2d', 'oscType', 1],
  ['let-bound true on osc2d.oscType', 'let b = true\nosc2d(oscType: b).write(o0)', 'synth/osc2d', 'oscType', 1],
  [
    'part use override true on osc2d.oscType',
    'part p {\n  let k = sine\n  osc2d(oscType: k)\n}\nuse(p, k: true).write(o0)',
    'synth/osc2d',
    'oscType',
    1,
  ],
  ['pick selects true on osc2d.oscType', 'osc2d(oscType: pick(true, false)).write(o0)', 'synth/osc2d', 'oscType', 1],
  ['unary plus true on osc2d.oscType', 'osc2d(oscType: +true).write(o0)', 'synth/osc2d', 'oscType', 1],
  ['direct true on channel.channel', 'noise().channel(channel: true).write(o0)', 'filter/channel', 'channel', 1],
  ['direct false on channel.channel', 'noise().channel(channel: false).write(o0)', 'filter/channel', 'channel', 0],
  ['direct true on palette.index', 'noise().palette(index: true).write(o0)', 'filter/palette', 'index', 1],
  [
    'direct true on palette3d.index',
    'noise3d(volumeSize: 8).palette3d(index: true).render3d().write(o0)',
    'filter3d/palette3d',
    'index',
    1,
    'synth3d, filter3d, render',
  ],
]) {
  test(`GAP-077 member boolean coercion (${label}) resolves with no diagnostics`, () => {
    const compiled = compileProgram(body, search)
    assert.equal(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

for (const [label, body, effectId, parameter, expected, search = 'synth, filter'] of [
  ['direct 1.5 on osc2d.oscType', 'osc2d(oscType: 1.5).write(o0)', 'synth/osc2d', 'oscType', 1.5],
  ['rand(0, 5) on osc2d.oscType', 'osc2d(oscType: rand(0, 5)).write(o0)', 'synth/osc2d', 'oscType', 0.4865589737892151],
  ['let-bound 1.5 on osc2d.oscType', 'let x = 1.5\nosc2d(oscType: x).write(o0)', 'synth/osc2d', 'oscType', 1.5],
  [
    'part use override 1.5 on osc2d.oscType',
    'part p {\n  let k = sine\n  osc2d(oscType: k)\n}\nuse(p, k: 1.5).write(o0)',
    'synth/osc2d',
    'oscType',
    1.5,
  ],
  ['direct 1.5 on channel.channel', 'noise().channel(channel: 1.5).write(o0)', 'filter/channel', 'channel', 1.5],
  ['direct 1.5 on palette.index', 'noise().palette(index: 1.5).write(o0)', 'filter/palette', 'index', 1.5],
  [
    'direct 1.5 on palette3d.index',
    'noise3d(volumeSize: 8).palette3d(index: 1.5).render3d().write(o0)',
    'filter3d/palette3d',
    'index',
    1.5,
    'synth3d, filter3d, render',
  ],
  ['direct 1.5 on classicNoisedeck/noise.palette', 'noise(palette: 1.5).write(o0)', 'classicNoisedeck/noise', 'palette', 1.5, 'classicNoisedeck\nshaders 1'],
]) {
  test(`GAP-077 member/palette fractional number (${label}) resolves with no diagnostics`, () => {
    const compiled = compileProgram(body, search)
    const actual = stepParam(compiled, effectId, parameter)
    assert.ok(Math.abs(actual - expected) < 1e-12, `expected ${expected}, got ${actual}`)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

for (const [label, body, effectId, parameter, expected, search = 'synth, filter'] of [
  ['cross-enum channel.r on osc2d.oscType', 'osc2d(oscType: channel.r).write(o0)', 'synth/osc2d', 'oscType', 0],
  ['cross-enum channel.b on osc2d.oscType', 'osc2d(oscType: channel.b).write(o0)', 'synth/osc2d', 'oscType', 2],
  ['cross-enum palette.brushedMetal on osc2d.oscType', 'osc2d(oscType: palette.brushedMetal).write(o0)', 'synth/osc2d', 'oscType', 7],
  ['registered effect choice synth.noise.type.simplex on osc2d.oscType', 'osc2d(oscType: synth.noise.type.simplex).write(o0)', 'synth/osc2d', 'oscType', 10],
  ['let-bound channel.b on osc2d.oscType', 'let e = channel.b\nosc2d(oscType: e).write(o0)', 'synth/osc2d', 'oscType', 2],
  [
    'part use override channel.b on osc2d.oscType',
    'part p {\n  let k = sine\n  osc2d(oscType: k)\n}\nuse(p, k: channel.b).write(o0)',
    'synth/osc2d',
    'oscType',
    2,
  ],
  ['pick selects channel.b on osc2d.oscType', 'osc2d(oscType: pick(channel.b, sine)).write(o0)', 'synth/osc2d', 'oscType', 2],
  ['unary plus channel.b on osc2d.oscType', 'osc2d(oscType: +channel.b).write(o0)', 'synth/osc2d', 'oscType', 2],
  ['unknown dotted foo.bar falls back on osc2d.oscType', 'osc2d(oscType: foo.bar).write(o0)', 'synth/osc2d', 'oscType', 0],
  ['unknown leaf oscType.zzz falls back on osc2d.oscType', 'osc2d(oscType: oscType.zzz).write(o0)', 'synth/osc2d', 'oscType', 0],
  ['let-bound foo.bar falls back on osc2d.oscType', 'let e = foo.bar\nosc2d(oscType: e).write(o0)', 'synth/osc2d', 'oscType', 0],
  [
    'part use override foo.bar falls back on osc2d.oscType',
    'part p {\n  let k = sine\n  osc2d(oscType: k)\n}\nuse(p, k: foo.bar).write(o0)',
    'synth/osc2d',
    'oscType',
    0,
  ],
  ['pick selects foo.bar fallback on osc2d.oscType', 'osc2d(oscType: pick(foo.bar, square)).write(o0)', 'synth/osc2d', 'oscType', 0],
  ['unary plus foo.bar falls back on osc2d.oscType', 'osc2d(oscType: +foo.bar).write(o0)', 'synth/osc2d', 'oscType', 0],
  ['cross-enum oscType.square on channel.channel', 'noise().channel(channel: oscType.square).write(o0)', 'filter/channel', 'channel', 4],
  ['unknown dotted foo.bar falls back on channel.channel', 'noise().channel(channel: foo.bar).write(o0)', 'filter/channel', 'channel', 0],
  ['unknown leaf channel.zzz falls back on channel.channel', 'noise().channel(channel: channel.zzz).write(o0)', 'filter/channel', 'channel', 0],
  ['cross-enum channel.b on palette.index', 'noise().palette(index: channel.b).write(o0)', 'filter/palette', 'index', 2],
  ['unknown dotted foo.bar falls back on palette.index', 'noise().palette(index: foo.bar).write(o0)', 'filter/palette', 'index', 7],
  ['unknown leaf palette.zzz falls back on palette.index', 'noise().palette(index: palette.zzz).write(o0)', 'filter/palette', 'index', 7],
  [
    'cross-enum channel.b on palette3d.index',
    'noise3d(volumeSize: 8).palette3d(index: channel.b).render3d().write(o0)',
    'filter3d/palette3d',
    'index',
    2,
    'synth3d, filter3d, render',
  ],
  [
    'unknown dotted foo.bar falls back on palette3d.index',
    'noise3d(volumeSize: 8).palette3d(index: foo.bar).render3d().write(o0)',
    'filter3d/palette3d',
    'index',
    7,
    'synth3d, filter3d, render',
  ],
]) {
  test(`GAP-077 member dotted path (${label}) resolves with no diagnostics`, () => {
    const compiled = compileProgram(body, search)
    assert.equal(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

test('GAP-077 controls: valid member forms, S001 string literals, S003 pending lets, and strict JS API remain intact', () => {
  assert.equal(stepParam(compileProgram('osc2d(oscType: sine).write(o0)'), 'synth/osc2d', 'oscType'), 0)
  assert.equal(stepParam(compileProgram('osc2d(oscType: oscKind.square).write(o0)'), 'synth/osc2d', 'oscType'), 4)
  assert.equal(stepParam(compileProgram('osc2d(oscType: 2).write(o0)'), 'synth/osc2d', 'oscType'), 2)
  assert.equal(stepParam(compileProgram('osc2d(oscType: -1).write(o0)'), 'synth/osc2d', 'oscType'), -1)
  assert.throws(
    () => compileProgram('osc2d(oscType: "sine").write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for member/enum parameter 'oscType'"),
  )
  assert.throws(
    () => compileProgram('noise(palette: "none").write(o0)', 'classicNoisedeck\nshaders 1'),
    (error) => error.code === 'S001' && error.message.endsWith(': String literal not allowed for numeric parameter \'palette\' - strings are only valid for type: "string" parameters'),
  )
  assert.throws(
    () => compileProgram('osc2d(oscType: zzz).write(o0)\nlet zzz = 1'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  const osc2d = registry.resolve('osc2d', ['synth'])
  assert.throws(() => osc2d.normalizeArguments([{ name: 'oscType', value: 1.5 }]), /must be an enum value/)
  assert.throws(() => osc2d.normalizeArguments([{ name: 'oscType', value: true }]), /must be an enum value/)
  assert.throws(() => osc2d.normalizeArguments([{ name: 'oscType', value: 'foo.bar' }]), /must be one of/)
  const classicNoise = compileProgram('noise().write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].definition
  assert.throws(() => classicNoise.normalizeArguments([{ name: 'palette', value: 1.5 }]), /must be an enum value/)
})

// Swizzle and spelling boundaries: a member path resolves one exact leaf name
// and nothing else. A multi-character swizzle (rg/rgba), a re-swizzled leaf
// (channel.b.r), an uppercased leaf (channel.R, palette.AFTERIMAGE) and a
// snake_case spelling (oscType.sawtooth_inv) are all misses, so the parameter
// keeps its whole-value default silently rather than taking a neighbouring
// number. filter/palette defaults to palette.brushedMetal (7) and
// synth/osc2d to oscType.sine (0).
for (const [label, body, effectId, parameter, expected] of [
  ['single-letter swizzle channel.r resolves', 'noise().palette(index: channel.r).write(o0)', 'filter/palette', 'index', 0],
  ['two-letter swizzle channel.rg', 'noise().palette(index: channel.rg).write(o0)', 'filter/palette', 'index', 7],
  ['four-letter swizzle channel.rgba', 'noise().palette(index: channel.rgba).write(o0)', 'filter/palette', 'index', 7],
  ['re-swizzled leaf channel.b.r', 'noise().palette(index: channel.b.r).write(o0)', 'filter/palette', 'index', 7],
  ['uppercase leaf channel.R', 'noise().palette(index: channel.R).write(o0)', 'filter/palette', 'index', 7],
  ['uppercase leaf palette.AFTERIMAGE', 'noise().palette(index: palette.AFTERIMAGE).write(o0)', 'filter/palette', 'index', 7],
  ['camelCase leaf palette.afterimage resolves', 'noise().palette(index: palette.afterimage).write(o0)', 'filter/palette', 'index', 3],
  ['camelCase leaf oscType.sawtoothInv resolves', 'osc2d(oscType: oscType.sawtoothInv).write(o0)', 'synth/osc2d', 'oscType', 3],
  ['snake_case leaf oscType.sawtooth_inv', 'osc2d(oscType: oscType.sawtooth_inv).write(o0)', 'synth/osc2d', 'oscType', 0],
  ['over-deep leaf oscType.sawtoothInv.v', 'osc2d(oscType: oscType.sawtoothInv.v).write(o0)', 'synth/osc2d', 'oscType', 0],
]) {
  test(`GAP-077 swizzle/spelling boundary (${label}) takes the default only on an exact leaf`, () => {
    const compiled = compileProgram(body)
    assert.equal(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

// The same unruly path is a warning-free fallback on filter/palette but a hard
// S001 elsewhere: classicNoisedeck/noise rejects an unresolvable member rather
// than silently taking its default, so the two paths cannot share an oracle.
test('GAP-077 unruly member path falls back on filter/palette but throws S001 on classic palette', () => {
  const fallback = compileProgram('noise().palette(index: channel.rg).write(o0)')
  assert.equal(stepParam(fallback, 'filter/palette', 'index'), 7)
  assert.deepEqual(fallback.diagnostics, [])

  assert.throws(
    () => compileProgram('noise(palette: channel.rg).write(o0)', 'classicNoisedeck\nshaders 1'),
    (error) => error.code === 'S001' && error.message.endsWith("Cannot resolve enum value for 'palette': 'channel.rg'"),
  )
})

// Segment-count boundary: only a whole-value alias resolves a dotted path.
// A dotted path whose head is a let-bound table alias stops resolving and the
// parameter takes its default silently, while extra segments past a resolving
// leaf also resolve to nothing.
for (const [label, body, effectId, parameter, expected, search = 'synth, filter'] of [
  [
    'three-segment palette.brushedMetal.x on palette.index',
    'noise().palette(index: palette.brushedMetal.x).write(o0)',
    'filter/palette', 'index', 7,
  ],
  [
    'unary plus three-segment palette.brushedMetal.x on palette.index',
    'noise().palette(index: +palette.brushedMetal.x).write(o0)',
    'filter/palette', 'index', 7,
  ],
  [
    'let-bound three-segment palette.brushedMetal.x on palette.index',
    'let e = palette.brushedMetal.x\nnoise().palette(index: e).write(o0)',
    'filter/palette', 'index', 7,
  ],
  [
    'unknown three-segment head a.b.c on palette.index',
    'noise().palette(index: a.b.c).write(o0)',
    'filter/palette', 'index', 7,
  ],
  [
    'unknown eight-segment path on palette.index',
    'noise().palette(index: a.b.c.d.e.f.g.h).write(o0)',
    'filter/palette', 'index', 7,
  ],
  [
    'alias-head two-segment k.b on palette.index',
    'let k = channel\nnoise().palette(index: k.b).write(o0)',
    'filter/palette', 'index', 7,
  ],
  [
    'alias-head two-segment k.b on osc2d.oscType',
    'let k = channel\nosc2d(oscType: k.b).write(o0)',
    'synth/osc2d', 'oscType', 0,
  ],
]) {
  test(`GAP-077 member path boundary (${label}) falls back to the default with no diagnostics`, () => {
    const compiled = compileProgram(body, search)
    assert.equal(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

test('GAP-077 member path boundary: chained whole-value aliases and pick() keep resolving', () => {
  const chained = compileProgram('let k2 = channel.b\nlet k = k2\nosc2d(oscType: k).write(o0)')
  assert.equal(stepParam(chained, 'synth/osc2d', 'oscType'), 2)
  assert.deepEqual(chained.diagnostics, [])

  // pick() chooses a branch per seed, so only a branch whose two alternatives
  // resolve to the same value is seed-independent.
  const picked = compileProgram('noise().palette(index: pick(2, channel.b)).write(o0)')
  assert.equal(stepParam(picked, 'filter/palette', 'index'), 2)
  assert.deepEqual(picked.diagnostics, [])

  const aliasHead = compileProgram('let k = palette\nosc2d(oscType: k.brushedMetal).write(o0)')
  assert.equal(stepParam(aliasHead, 'synth/osc2d', 'oscType'), 0)
  assert.deepEqual(aliasHead.diagnostics, [])
})

// pick() is a seeded 1-of-N choice, not a left-to-right pick: a 3-segment path
// that resolves to nothing in one branch therefore surfaces only on the seeds
// that select it, and the whole-value default appears on the others. Both
// outcomes stay silent, which is what makes a cross-seed sweep the only honest
// oracle for a pick whose alternatives differ.
test('GAP-077 member path boundary: pick() alternatives that resolve differently vary only by seed', () => {
  const sweep = (body) => {
    const seen = new Set()
    for (let seed = 0; seed < 24; seed += 1) {
      const compiled = compileDsl(`search synth, filter\nseed ${seed}\n${body}\nrender(o0)`, registry)
      assert.deepEqual(compiled.diagnostics, [])
      seen.add(JSON.stringify(stepParam(compiled, 'filter/palette', 'index')))
    }
    return seen
  }

  // 2 vs 7: the resolvable branch and the palette default, no third outcome.
  assert.deepEqual(sweep('noise().palette(index: pick(2, foo.bar)).write(o0)'), new Set(['2', '7']))
  assert.deepEqual(sweep('noise().palette(index: pick(foo.bar, 2)).write(o0)'), new Set(['7', '2']))
  // A 3-segment alternative never leaks a partial value: it is either the whole
  // default or its sibling's number.
  assert.deepEqual(sweep('noise().palette(index: pick(2, palette.brushedMetal.x)).write(o0)'), new Set(['2', '7']))
  // Both branches resolve to the same number, so every seed agrees.
  assert.deepEqual(sweep('noise().palette(index: pick(channel.b, 2)).write(o0)'), new Set(['2']))
})

// A member path walks at most the enum table it names. One extra segment past a
// resolving leaf is already a miss, and every deeper spelling stays a miss
// rather than reaching for a nested table.
for (const [label, body, expected] of [
  ['4-segment palette.brushedMetal.x.y', 'noise().palette(index: palette.brushedMetal.x.y).write(o0)', 7],
  ['6-segment palette.brushedMetal.a.b.c.d', 'noise().palette(index: palette.brushedMetal.a.b.c.d).write(o0)', 7],
  ['8-segment palette.brushedMetal.a.b.c.d.e.f', 'noise().palette(index: palette.brushedMetal.a.b.c.d.e.f).write(o0)', 7],
  ['3-segment scalar leaf channel.b.x', 'noise().palette(index: channel.b.x).write(o0)', 7],
  ['alias of a 3-segment miss re-extended (e.x)', 'let e = palette.brushedMetal.x\nnoise().palette(index: e.x).write(o0)', 7],
  ['alias to a whole enum table, then one segment (k.zzz)', 'let k = channel\nnoise().palette(index: k.zzz).write(o0)', 7],
]) {
  test(`GAP-077 member path depth (${label}) stops at the table and takes the default`, () => {
    const compiled = compileProgram(body)
    assert.equal(stepParam(compiled, 'filter/palette', 'index'), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

test('GAP-077 member path boundary: a malformed dotted path is a parse error, not a silent default', () => {
  // Verified against src/dsl/parser.js: parseValuePrimary throws a code-less
  // DslError for a broken member chain (lines ~1230/1236) while consume(')')
  // reports the numeric segment as the owed-closer P002 (~line 172). Either way
  // the path dies at parse time rather than quietly taking a default.
  for (const [label, path, code, message] of [
    ['trailing dot palette.brushedMetal.', 'palette.brushedMetal.', undefined, /Expected enum member/],
    ['leading dot .brushedMetal', '.brushedMetal', undefined, /Expected DSL value/],
    ['double dot palette..x', 'palette..x', undefined, /Expected enum member/],
    ['numeric segment palette.afterimage.0', 'palette.afterimage.0', 'P002', /Expected "\)"/],
  ]) {
    assert.throws(
      () => compileProgram(`noise().palette(index: ${path}).write(o0)`),
      (error) => error.name === 'DslError' && error.code === code && message.test(error.message),
      label,
    )
  }
  // A bare table name is not a member, so it keeps the unknown-value S003.
  assert.throws(
    () => compileProgram('noise().palette(index: palette).write(o0)'),
    (error) => error.name === 'DslError' && error.code === 'S003' && /Unknown value 'palette' for 'index'/.test(error.message),
  )
})

// Member-path boundaries not covered above: prototype-named tails must not
// resolve through the choices table, a numeric alias re-extended with a tail
// must not become a member, and single-letter swizzles are ordinary path
// segments. Expectations were read off the compiler before being asserted.
for (const tail of ['constructor', 'hasOwnProperty', 'toString', 'valueOf', '__proto__']) {
  test(`GAP-077 member path palette.${tail} does not resolve a prototype key`, () => {
    const compiled = compileProgram(`noise().palette(index: palette.${tail}).write(o0)`)
    assert.deepEqual(compiled.diagnostics, [])
    assert.equal(stepParam(compiled, 'filter/palette', 'index'), 7, 'falls back to the brushedMetal default')
    assert.notEqual(stepParam(compiled, 'filter/palette', 'index'), undefined)
  })
}

test('GAP-077 member path over a numeric let alias keeps the fallback', () => {
  const viaNumber = compileProgram('let k = 2\nnoise().palette(index: k.r).write(o0)')
  assert.deepEqual(viaNumber.diagnostics, [])
  assert.equal(stepParam(viaNumber, 'filter/palette', 'index'), 7)
  // The unresolvable tail aborts the whole path, so the earlier segment's
  // numeric value alone must not leak through either.
  const viaNested = compileProgram('let k = channel\nnoise().palette(index: k.b).write(o0)')
  assert.equal(stepParam(viaNested, 'filter/palette', 'index'), 7)
})

test('GAP-077 single-letter swizzles resolve as channel segments and cross tables', () => {
  const expected = [
    ['channel.g', 'filter/palette', 'index', 1],
    ['channel.a', 'filter/palette', 'index', 3],
    ['channel.a', 'filter/channel', 'channel', 3],
    ['channel.g', 'filter/channel', 'channel', 1],
  ]
  for (const [path, effectId, parameter, value] of expected) {
    const body = effectId === 'filter/palette'
      ? `noise().palette(index: ${path}).write(o0)`
      : `noise().channel(channel: ${path}).write(o0)`
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, [], path)
    assert.equal(stepParam(compiled, effectId, parameter), value, path)
  }
  // A prefix of a swizzle is not a segment: `channel.xy` aborts and falls back.
  const partial = compileProgram('noise().palette(index: channel.xy).write(o0)')
  assert.equal(stepParam(partial, 'filter/palette', 'index'), 7)
})

test('GAP-077 member chance() and randColor() are automation, not enum paths', () => {
  const direct = compileProgram('noise().palette(index: chance(0.5)).write(o0)')
  assert.deepEqual(direct.diagnostics, [])
  assert.ok([0, 1].includes(stepParam(direct, 'filter/palette', 'index')))
  const viaLet = compileProgram('let c = chance(0.5)\nnoise().palette(index: c).write(o0)')
  assert.ok([0, 1].includes(stepParam(viaLet, 'filter/palette', 'index')))
  const picked = compileProgram('noise().palette(index: pick(2, chance(0.5))).write(o0)')
  assert.equal(stepParam(picked, 'filter/palette', 'index'), 2)
  const color = compileProgram('noise().palette(index: randColor()).write(o0)')
  assert.equal(stepParam(color, 'filter/palette', 'index'), 7, 'a color value is not a member')
})

// Boundaries left open above: case folding applies to the leaf only, a
// whitespace-adjacent dot is still a path, a whole-table alias resolves a
// member the same way the bare table does, a registered nested table (not the
// palette) has its own depth limit, and a multi-letter swizzle never shrinks
// to a single-letter table key.
test('GAP-077 member path case folding applies to the leaf, never the head', () => {
  // Lowercase-correct head with a wrong-case leaf falls back...
  assert.equal(stepParam(compileProgram('noise().palette(index: palette.AFTERIMAGE).write(o0)'), 'filter/palette', 'index'), 7)
  // ...and an uppercase head with a correct leaf is a miss too, even though the
  // leaf alone would match channel's table.
  const upperHead = compileProgram('noise().palette(index: Channel.r).write(o0)')
  assert.equal(stepParam(upperHead, 'filter/palette', 'index'), 7)
  assert.deepEqual(upperHead.diagnostics, [])
  // The mixed-case table name resolves once the head is spelled exactly.
  const mixed = compileProgram('noise().palette(index: palette.afterImage).write(o0)')
  assert.equal(stepParam(mixed, 'filter/palette', 'index'), 7)
})

test('GAP-077 member path keeps a whitespace-adjacent dot as one path', () => {
  const spaced = compileProgram('noise().palette(index: palette . afterimage).write(o0)')
  assert.equal(stepParam(spaced, 'filter/palette', 'index'), 3)
  assert.deepEqual(spaced.diagnostics, [])
  const tabbed = compileProgram('noise().palette(index: channel\t.b).write(o0)')
  assert.equal(stepParam(tabbed, 'filter/palette', 'index'), 2)
})

test('GAP-077 member path through a whole-table alias never resolves a member', () => {
  // A let-bound table alias is a whole value, not a path head: `k.afterimage`
  // and `k.a` both miss even though `palette.afterimage` and `channel.a`
  // resolve, so the alias keeps the parameter default silently.
  for (const [body, expected] of [
    ['let k = palette\nnoise().palette(index: k.afterimage).write(o0)', 7],
    ['let k = palette\nnoise().palette(index: k.brushedMetal).write(o0)', 7],
    ['let k = channel\nnoise().palette(index: k.a).write(o0)', 7],
  ]) {
    const compiled = compileProgram(body)
    assert.equal(stepParam(compiled, 'filter/palette', 'index'), expected, body)
    assert.deepEqual(compiled.diagnostics, [], body)
  }
})

test('GAP-077 registered nested enum table resolves at three segments and stops there', () => {
  // synth.noise.type.simplex reads the registered nested table (simplex is 10,
  // a value oscType's own choices never list), so this path crosses tables the
  // way channel.b crosses into palette. One segment past the leaf is a miss.
  const hit = compileProgram('osc2d(oscType: synth.noise.type.simplex).write(o0)')
  assert.equal(stepParam(hit, 'synth/osc2d', 'oscType'), 10)
  assert.deepEqual(hit.diagnostics, [])

  for (const path of ['synth.noise.type', 'synth.noise.type.simplex.x', 'synth.noise.type.SIMPLEX', 'synth.noise.type.worley']) {
    const compiled = compileProgram(`osc2d(oscType: ${path}).write(o0)`)
    assert.equal(stepParam(compiled, 'synth/osc2d', 'oscType'), 0, path)
    assert.deepEqual(compiled.diagnostics, [], path)
  }
})

test('GAP-077 multi-letter swizzles never shrink to a one-letter table key', () => {
  for (const path of ['channel.rgb', 'channel.rgba', 'channel.rgba.r', 'channel.bb', 'channel.r0']) {
    const compiled = compileProgram(`noise().palette(index: ${path}).write(o0)`)
    assert.equal(stepParam(compiled, 'filter/palette', 'index'), 7, path)
    assert.deepEqual(compiled.diagnostics, [], path)
  }
  // pick() over an unresolvable swizzle and a resolvable one is seed-dependent
  // between the resolvable number and the default, nothing in between.
  const seen = new Set()
  for (let seed = 0; seed < 24; seed += 1) {
    const compiled = compileDsl(`search synth, filter\nseed ${seed}\nnoise().palette(index: pick(channel.rg, channel.b)).write(o0)\nrender(o0)`, registry)
    assert.deepEqual(compiled.diagnostics, [])
    seen.add(JSON.stringify(stepParam(compiled, 'filter/palette', 'index')))
  }
  assert.deepEqual(seen, new Set(['2', '7']))
})

// Boundary: an alias keeps the segments it was given, so re-extending one is
// still a miss. A whole-value let of a dotted hit clones the number and must not
// be re-walked as a path, and unary plus is stripped any number of times.
for (const [label, body, expected] of [
  ['alias of a swizzle re-extended (k.x)', 'let k = channel.r\nnoise().palette(index: k.x).write(o0)', 7],
  ['alias of a dotted miss re-extended (k.y)', 'let k = foo.bar\nnoise().palette(index: k.y).write(o0)', 7],
  ['alias of a table leaf alone resolves', 'let k = palette.afterimage\nnoise().palette(index: k).write(o0)', 3],
  ['alias of a swizzle alone resolves', 'let k = channel.b\nnoise().palette(index: k).write(o0)', 2],
  ['double unary plus path still resolves', 'noise().palette(index: ++channel.g).write(o0)', 1],
  ['unary plus multi-letter swizzle still misses', 'noise().palette(index: +channel.rg).write(o0)', 7],
  ['pick of two misses is the default', 'noise().palette(index: pick(foo.bar, baz.qux)).write(o0)', 7],
]) {
  test(`GAP-077 alias and unary boundary (${label})`, () => {
    const compiled = compileProgram(body)
    assert.equal(stepParam(compiled, 'filter/palette', 'index'), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

// A let that shadows an enum table name wins the head lookup, so the path is no
// longer a table walk at all and falls back silently on filter/palette.
test('GAP-077 member path boundary: a local binding shadows the enum table head', () => {
  for (const body of [
    'let channel = 2\nnoise().palette(index: channel.b).write(o0)',
    'let palette = [1]\nnoise().palette(index: palette.afterimage).write(o0)',
  ]) {
    const compiled = compileProgram(body)
    assert.equal(stepParam(compiled, 'filter/palette', 'index'), 7)
    assert.deepEqual(compiled.diagnostics, [])
  }
  // Without the shadow the same spelling resolves, so the fallback is the
  // shadow's doing and not a spelling miss.
  const plain = compileProgram('noise().palette(index: channel.b).write(o0)')
  assert.equal(stepParam(plain, 'filter/palette', 'index'), 2)
})

// Boundary: the same path on an effect that has no filter/palette footing takes
// the target's own default, and a dotted path on an element id dies at parse
// time instead of becoming a member.
test('GAP-077 member path boundary: cross-table miss takes the target default', () => {
  const cross = compileProgram('osc2d(oscType: channel.b).write(o0)')
  assert.equal(stepParam(cross, 'synth/osc2d', 'oscType'), 2)
  assert.deepEqual(cross.diagnostics, [])

  assert.throws(
    () => compileProgram('noise().palette(index: o0.r).write(o0)'),
    (error) => error.name === 'DslError' && error.code === 'P002' && /Expected "\)"/.test(error.message),
  )
})

// pick() over a let-bound miss keeps the default on every seed; a pick whose two
// alternatives resolve to different numbers is seed-varied, so it is only
// asserted here for the both-miss case which must never vary.
test('GAP-077 member path boundary: pick() over aliased misses never varies by seed', () => {
  const seen = new Set()
  for (let seed = 0; seed < 8; seed += 1) {
    const compiled = compileDsl(
      `search synth, filter\nseed ${seed}\nlet k = palette.brushedMetal.x\nnoise().palette(index: pick(k, baz.qux)).write(o0)\nrender(o0)`,
      registry,
    )
    assert.deepEqual(compiled.diagnostics, [])
    seen.add(stepParam(compiled, 'filter/palette', 'index'))
  }
  assert.deepEqual(seen, new Set([7]))
})
