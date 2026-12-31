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

// GAP-080 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, effectId, callName, parameter, expected, search = 'synth, filter, mixer'] of [
  // boolean
  ['hex on noise.wrap (default true)', 'noise(wrap: #ff0000).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['8-digit hex on noise.wrap', 'noise(wrap: #ff0000ff).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['unary plus hex on noise.wrap', 'noise(wrap: +#ff0000).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['randColor() on noise.wrap', 'noise(wrap: randColor()).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['vec2 on noise.wrap', 'noise(wrap: vec2(1, 2)).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['vec3 on noise.wrap', 'noise(wrap: vec3(1, 2, 3)).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['o0 on noise.wrap', 'noise(wrap: o0).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['s0 on noise.wrap', 'noise(wrap: s0).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['vol0 on noise.wrap', 'noise(wrap: vol0).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['read3d(vol0) on noise.wrap', 'noise(wrap: read3d(vol0)).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['read3d(vol0, geo0) on noise.wrap', 'noise(wrap: read3d(vol0, geo0)).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['pick selects read3d(vol0, geo0) on noise.wrap', 'noise(wrap: pick(read3d(vol0, geo0))).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['let-bound hex on noise.wrap', 'let c = #ff0000\nnoise(wrap: c).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['let-bound vec2 on noise.wrap', 'let v = vec2(1, 2)\nnoise(wrap: v).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  [
    'part use override hex on noise.wrap',
    'part p {\n  let w = false\n  noise(wrap: w)\n}\nuse(p, w: #ff0000).write(o0)',
    'synth/noise',
    'noise',
    'wrap',
    true,
  ],
  ['pick selects hex on noise.wrap', 'noise(wrap: pick(false, #ff0000)).write(o0)', 'synth/noise', 'noise', 'wrap', true],
  ['hex on noise.ridges (default false)', 'noise(ridges: #ff0000).write(o0)', 'synth/noise', 'noise', 'ridges', false],
  // float
  ['hex on float noise.scaleX', 'noise(scaleX: #ff0000).write(o0)', 'synth/noise', 'noise', 'scaleX', 75],
  ['randColor() on float noise.scaleX', 'noise(scaleX: randColor()).write(o0)', 'synth/noise', 'noise', 'scaleX', 75],
  ['vec3 on float noise.scaleX', 'noise(scaleX: vec3(1, 2, 3)).write(o0)', 'synth/noise', 'noise', 'scaleX', 75],
  ['o0 on float noise.scaleX', 'noise(scaleX: o0).write(o0)', 'synth/noise', 'noise', 'scaleX', 75],
  ['s0 on float noise.scaleX', 'noise(scaleX: s0).write(o0)', 'synth/noise', 'noise', 'scaleX', 75],
  ['read3d(vol0) on float noise.scaleX', 'noise(scaleX: read3d(vol0)).write(o0)', 'synth/noise', 'noise', 'scaleX', 75],
  // int (plain & choice-bearing)
  ['hex on int noise.octaves', 'noise(octaves: #ff0000).write(o0)', 'synth/noise', 'noise', 'octaves', 2],
  ['vec2 on int noise.octaves', 'noise(octaves: vec2(1, 2)).write(o0)', 'synth/noise', 'noise', 'octaves', 2],
  ['vol0 on int noise.octaves', 'noise(octaves: vol0).write(o0)', 'synth/noise', 'noise', 'octaves', 2],
  ['let-bound o0 on int noise.octaves', 'let s = o0\nnoise(octaves: s).write(o0)', 'synth/noise', 'noise', 'octaves', 2],
  [
    'part use override hex on int noise.octaves',
    'part p {\n  let o = 4\n  noise(octaves: o)\n}\nuse(p, o: #ff0000).write(o0)',
    'synth/noise',
    'noise',
    'octaves',
    2,
  ],
  ['pick selects hex on int noise.octaves', 'noise(octaves: pick(4, #ff0000)).write(o0)', 'synth/noise', 'noise', 'octaves', 2],
  ['hex on int noise.seed', 'noise(seed: #ff0000).write(o0)', 'synth/noise', 'noise', 'seed', 1],
  ['hex on choice-bearing int noise.colorMode', 'noise(colorMode: #ff0000).write(o0)', 'synth/noise', 'noise', 'colorMode', 1],
  ['vol0 on choice-bearing int blendMode.mode', 'noise().blendMode(mode: vol0).write(o0)', 'mixer/blendMode', 'blendMode', 'mode', 0],
  // palette
  ['hex on palette cellNoise.palette', 'cellNoise(palette: #ff0000).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'palette', 32, 'classicNoisedeck\nshaders 1'],
  ['randColor() on palette cellNoise.palette', 'cellNoise(palette: randColor()).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'palette', 32, 'classicNoisedeck\nshaders 1'],
  ['vec2 on palette cellNoise.palette', 'cellNoise(palette: vec2(1, 2)).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'palette', 32, 'classicNoisedeck\nshaders 1'],
  ['o0 on palette cellNoise.palette', 'cellNoise(palette: o0).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'palette', 32, 'classicNoisedeck\nshaders 1'],
  ['vol0 on palette cellNoise.palette', 'cellNoise(palette: vol0).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'palette', 32, 'classicNoisedeck\nshaders 1'],
  ['read3d(vol0) on palette cellNoise.palette', 'cellNoise(palette: read3d(vol0)).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'palette', 32, 'classicNoisedeck\nshaders 1'],
]) {
  test(`GAP-080 non-scalar fallback (${label}) resolves to default with S002 warning`, () => {
    const compiled = compileProgram(body, search)
    assert.equal(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [
      {
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in ${callName}()`,
      },
    ])
  })
}

for (const [label, body, effectId, parameter, expected, search = 'synth, filter'] of [
  ['hex on member channel.channel', 'noise().channel(channel: #ff0000).write(o0)', 'filter/channel', 'channel', 0],
  ['unary plus hex on member channel.channel', 'noise().channel(channel: +#ff0000).write(o0)', 'filter/channel', 'channel', 0],
  ['randColor() on member channel.channel', 'noise().channel(channel: randColor()).write(o0)', 'filter/channel', 'channel', 0],
  ['vec3 on member channel.channel', 'noise().channel(channel: vec3(1, 2, 3)).write(o0)', 'filter/channel', 'channel', 0],
  ['o0 on member channel.channel', 'noise().channel(channel: o0).write(o0)', 'filter/channel', 'channel', 0],
  ['vol0 on member channel.channel', 'noise().channel(channel: vol0).write(o0)', 'filter/channel', 'channel', 0],
  ['read3d(vol0) on member channel.channel', 'noise().channel(channel: read3d(vol0)).write(o0)', 'filter/channel', 'channel', 0],
  ['read3d(vol0, geo0) on member channel.channel', 'noise().channel(channel: read3d(vol0, geo0)).write(o0)', 'filter/channel', 'channel', 0],
  ['pick selects read3d(vol0, geo0) on member channel.channel', 'noise().channel(channel: pick(read3d(vol0, geo0))).write(o0)', 'filter/channel', 'channel', 0],
  ['read3d(vol0, geo0) on member palette.index', 'noise().palette(index: read3d(vol0, geo0)).write(o0)', 'filter/palette', 'index', 7],
  ['pick selects read3d(vol0, geo0) on member palette.index', 'noise().palette(index: pick(read3d(vol0, geo0))).write(o0)', 'filter/palette', 'index', 7],
  ['let-bound hex on member channel.channel', 'let c = #ff0000\nnoise().channel(channel: c).write(o0)', 'filter/channel', 'channel', 0],
  [
    'part use override hex on member channel.channel',
    'part p {\n  let ch = channel.g\n  channel(channel: ch)\n}\nnoise().use(p, ch: #ff0000).write(o0)',
    'filter/channel',
    'channel',
    0,
  ],
  ['pick selects hex on member channel.channel', 'noise().channel(channel: pick(#ff0000, channel.g)).write(o0)', 'filter/channel', 'channel', 0],
  ['hex on member palette.index', 'noise().palette(index: #ff0000).write(o0)', 'filter/palette', 'index', 7],
  ['vec2 on member palette.index', 'noise().palette(index: vec2(1, 2)).write(o0)', 'filter/palette', 'index', 7],
  ['o0 on member palette.index', 'noise().palette(index: o0).write(o0)', 'filter/palette', 'index', 7],
  ['vol0 on member palette.index', 'noise().palette(index: vol0).write(o0)', 'filter/palette', 'index', 7],
  ['hex on member osc2d.oscType', 'osc2d(oscType: #ff0000).write(o0)', 'synth/osc2d', 'oscType', 0, 'synth'],
]) {
  test(`GAP-080 member non-scalar fallback (${label}) resolves to default with no diagnostics`, () => {
    const compiled = compileProgram(body, search)
    assert.equal(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(compiled.diagnostics, [])
  })
}

test('GAP-080 controls: S001/S003 rejections, array literals, unselected pick branches, and strict JS API remain intact', () => {
  assert.equal(stepParam(compileProgram('noise(wrap: pick(#ff0000, false)).write(o0)', 'synth'), 'synth/noise', 'wrap'), false)
  assert.equal(stepParam(compileProgram('noise().channel(channel: pick(channel.g, #ff0000)).write(o0)', 'synth, filter'), 'filter/channel', 'channel'), 1)

  assert.throws(
    () => compileProgram('noise(wrap: "true").write(o0)', 'synth'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for boolean parameter 'wrap'"),
  )
  assert.throws(
    () => compileProgram('noise(octaves: "2").write(o0)', 'synth'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for numeric parameter 'octaves' - strings are only valid for type: \"string\" parameters"),
  )
  assert.throws(
    () => compileProgram('noise().channel(channel: "r").write(o0)', 'synth, filter'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for member/enum parameter 'channel'"),
  )
  assert.throws(
    () => compileProgram('noise(octaves: zzz).write(o0)', 'synth'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  const wrapArr = compileProgram('noise(wrap: [1, 2]).write(o0)', 'synth')
  assert.deepEqual(stepParam(wrapArr, 'synth/noise', 'wrap'), [1, 2])
  assert.deepEqual(wrapArr.diagnostics, [])
  const octavesArr = compileProgram('noise(octaves: [1, 2]).write(o0)', 'synth')
  assert.deepEqual(stepParam(octavesArr, 'synth/noise', 'octaves'), [1, 2])
  assert.deepEqual(octavesArr.diagnostics, [])
  const channelArr = compileProgram('noise().channel(channel: [1, 2]).write(o0)', 'synth, filter')
  assert.deepEqual(stepParam(channelArr, 'filter/channel', 'channel'), [1, 2])
  assert.deepEqual(channelArr.diagnostics, [])

  const noise = registry.resolve('noise', ['synth'])
  assert.throws(() => noise.normalizeArguments([{ name: 'wrap', value: [1, 0, 0] }]), /must be boolean/)
  assert.throws(() => noise.normalizeArguments([{ name: 'scaleX', value: [1, 0, 0] }]), /must be a finite number/)
  assert.throws(() => noise.normalizeArguments([{ name: 'octaves', value: [1, 2] }]), /must be an integer/)
  const channel = registry.resolve('channel', ['filter'])
  assert.throws(() => channel.normalizeArguments([{ name: 'channel', value: [1, 0, 0] }]), /must be an enum value/)
})
