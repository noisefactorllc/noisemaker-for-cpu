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
