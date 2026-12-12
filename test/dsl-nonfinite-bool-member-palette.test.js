import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter, mixer') {
  const source = `search ${search}\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function collectSteps(chains) {
  const out = []
  const visit = (steps) => {
    for (const step of steps) {
      for (const inline of step.inlineChains ?? []) visit(inline.chain.steps)
      if (step.kind === 'effect') out.push(step)
    }
  }
  for (const chain of chains) visit(chain.steps)
  return out
}

function stepParam(compiled, effectId, parameter, occurrence = 0) {
  const matches = collectSteps(compiled.chains).filter((step) => step.definition?.id === effectId)
  assert.ok(matches[occurrence], `expected ${effectId} occurrence ${occurrence}`)
  return matches[occurrence].params[parameter]
}

function formatVal(value) {
  return Object.is(value, -0) ? '-0' : String(value)
}

const CASES = [
  // Boolean parameters: synth/noise.ridges and synth/curl.ridges
  ['noise.ridges direct 1 / 0', 'noise(ridges: 1 / 0).write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['noise.ridges direct -1 / 0', 'noise(ridges: -1 / 0).write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['noise.ridges direct 0 / 0', 'noise(ridges: 0 / 0).write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['noise.ridges direct 0', 'noise(ridges: 0).write(o0)', 'synth/noise', 'ridges', false, [], 'synth'],
  ['noise.ridges direct -0', 'noise(ridges: -0).write(o0)', 'synth/noise', 'ridges', false, [], 'synth'],
  ['noise.ridges direct 1.5', 'noise(ridges: 1.5).write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['noise.ridges let 1 / 0', 'let x = 1 / 0\nnoise(ridges: x).write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['noise.ridges let -1 / 0', 'let x = -1 / 0\nnoise(ridges: x).write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['noise.ridges let 0 / 0', 'let x = 0 / 0\nnoise(ridges: x).write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['noise.ridges let -0', 'let x = -0\nnoise(ridges: x).write(o0)', 'synth/noise', 'ridges', false, [], 'synth'],
  ['noise.ridges partial-let 1 / 0', 'let n = noise(ridges: 1 / 0)\nn().write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['noise.ridges part override 0 / 0', 'part p {\n  let x = 0\n  noise(ridges: x)\n}\nuse(p, x: 0 / 0).write(o0)', 'synth/noise', 'ridges', true, [], 'synth'],
  ['curl.ridges direct 1 / 0', 'curl(ridges: 1 / 0).write(o0)', 'synth/curl', 'ridges', true, [], 'synth'],
  ['curl.ridges direct -1 / 0', 'curl(ridges: -1 / 0).write(o0)', 'synth/curl', 'ridges', true, [], 'synth'],
  ['curl.ridges direct 0 / 0', 'curl(ridges: 0 / 0).write(o0)', 'synth/curl', 'ridges', true, [], 'synth'],
  ['curl.ridges let 1 / 0', 'let x = 1 / 0\ncurl(ridges: x).write(o0)', 'synth/curl', 'ridges', true, [], 'synth'],
  ['curl.ridges let 0 / 0', 'let x = 0 / 0\ncurl(ridges: x).write(o0)', 'synth/curl', 'ridges', true, [], 'synth'],
  ['curl.ridges let -0', 'let x = -0\ncurl(ridges: x).write(o0)', 'synth/curl', 'ridges', false, [], 'synth'],

  // Member parameters: filter/channel.channel, synth/osc2d.oscType, filter/palette.index, filter3d/palette3d.index
  ['channel.channel direct 1 / 0', 'noise().channel(channel: 1 / 0).write(o0)', 'filter/channel', 'channel', Infinity, [], 'synth, filter'],
  ['channel.channel direct -1 / 0', 'noise().channel(channel: -1 / 0).write(o0)', 'filter/channel', 'channel', -Infinity, [], 'synth, filter'],
  ['channel.channel direct 0 / 0', 'noise().channel(channel: 0 / 0).write(o0)', 'filter/channel', 'channel', NaN, [], 'synth, filter'],
  ['channel.channel direct -0', 'noise().channel(channel: -0).write(o0)', 'filter/channel', 'channel', -0, [], 'synth, filter'],
  ['channel.channel direct 1.5', 'noise().channel(channel: 1.5).write(o0)', 'filter/channel', 'channel', 1.5, [], 'synth, filter'],
  ['channel.channel let 1 / 0', 'let x = 1 / 0\nnoise().channel(channel: x).write(o0)', 'filter/channel', 'channel', null, [], 'synth, filter'],
  ['channel.channel let -1 / 0', 'let x = -1 / 0\nnoise().channel(channel: x).write(o0)', 'filter/channel', 'channel', null, [], 'synth, filter'],
  ['channel.channel let 0 / 0', 'let x = 0 / 0\nnoise().channel(channel: x).write(o0)', 'filter/channel', 'channel', null, [], 'synth, filter'],
  ['channel.channel let -0', 'let x = -0\nnoise().channel(channel: x).write(o0)', 'filter/channel', 'channel', -0, [], 'synth, filter'],
  ['channel.channel partial-let 1 / 0', 'let ch = channel(channel: 1 / 0)\nnoise().ch().write(o0)', 'filter/channel', 'channel', null, [], 'synth, filter'],
  ['channel.channel chain-let 1 / 0', 'let c = noise().channel(channel: 1 / 0)\nnoise().blendMode(blendTex: c).write(o0)', 'filter/channel', 'channel', null, [], 'synth, filter, mixer'],
  ['channel.channel part override 0 / 0', 'part p {\n  let x = 1\n  noise().channel(channel: x)\n}\nuse(p, x: 0 / 0).write(o0)', 'filter/channel', 'channel', null, [], 'synth, filter'],

  ['blur.radiusX direct -0', 'noise().blur(radiusX: -0).write(o0)', 'filter/blur', 'radiusX', 0, [], 'synth, filter'],
  ['blur.radiusX let -0', 'let x = -0\nnoise().blur(radiusX: x).write(o0)', 'filter/blur', 'radiusX', 0, [], 'synth, filter'],

  ['osc2d.oscType direct 1 / 0', 'osc2d(oscType: 1 / 0).write(o0)', 'synth/osc2d', 'oscType', Infinity, [], 'synth'],
  ['osc2d.oscType direct -1 / 0', 'osc2d(oscType: -1 / 0).write(o0)', 'synth/osc2d', 'oscType', -Infinity, [], 'synth'],
  ['osc2d.oscType direct 0 / 0', 'osc2d(oscType: 0 / 0).write(o0)', 'synth/osc2d', 'oscType', NaN, [], 'synth'],
  ['osc2d.oscType direct -0', 'osc2d(oscType: -0).write(o0)', 'synth/osc2d', 'oscType', -0, [], 'synth'],
  ['osc2d.oscType let 1 / 0', 'let x = 1 / 0\nosc2d(oscType: x).write(o0)', 'synth/osc2d', 'oscType', null, [], 'synth'],
  ['osc2d.oscType let 0 / 0', 'let x = 0 / 0\nosc2d(oscType: x).write(o0)', 'synth/osc2d', 'oscType', null, [], 'synth'],
  ['osc2d.oscType let -0', 'let x = -0\nosc2d(oscType: x).write(o0)', 'synth/osc2d', 'oscType', -0, [], 'synth'],

  ['palette.index direct 1 / 0', 'noise().palette(index: 1 / 0).write(o0)', 'filter/palette', 'index', Infinity, [], 'synth, filter'],
  ['palette.index direct -1 / 0', 'noise().palette(index: -1 / 0).write(o0)', 'filter/palette', 'index', -Infinity, [], 'synth, filter'],
  ['palette.index direct 0 / 0', 'noise().palette(index: 0 / 0).write(o0)', 'filter/palette', 'index', NaN, [], 'synth, filter'],
  ['palette.index direct -0', 'noise().palette(index: -0).write(o0)', 'filter/palette', 'index', -0, [], 'synth, filter'],
  ['palette.index let 1 / 0', 'let x = 1 / 0\nnoise().palette(index: x).write(o0)', 'filter/palette', 'index', null, [], 'synth, filter'],
  ['palette.index let 0 / 0', 'let x = 0 / 0\nnoise().palette(index: x).write(o0)', 'filter/palette', 'index', null, [], 'synth, filter'],
  ['palette.index let -0', 'let x = -0\nnoise().palette(index: x).write(o0)', 'filter/palette', 'index', -0, [], 'synth, filter'],

  ['palette3d.index direct 1 / 0', 'noise3d(volumeSize: 8).palette3d(index: 1 / 0).render3d().write(o0)', 'filter3d/palette3d', 'index', Infinity, [], 'synth3d, filter3d, render'],
  ['palette3d.index direct -1 / 0', 'noise3d(volumeSize: 8).palette3d(index: -1 / 0).render3d().write(o0)', 'filter3d/palette3d', 'index', -Infinity, [], 'synth3d, filter3d, render'],
  ['palette3d.index direct 0 / 0', 'noise3d(volumeSize: 8).palette3d(index: 0 / 0).render3d().write(o0)', 'filter3d/palette3d', 'index', NaN, [], 'synth3d, filter3d, render'],
  ['palette3d.index let 1 / 0', 'let x = 1 / 0\nnoise3d(volumeSize: 8).palette3d(index: x).render3d().write(o0)', 'filter3d/palette3d', 'index', null, [], 'synth3d, filter3d, render'],
  ['palette3d.index let 0 / 0', 'let x = 0 / 0\nnoise3d(volumeSize: 8).palette3d(index: x).render3d().write(o0)', 'filter3d/palette3d', 'index', null, [], 'synth3d, filter3d, render'],
  ['palette3d.index let -0', 'let x = -0\nnoise3d(volumeSize: 8).palette3d(index: x).render3d().write(o0)', 'filter3d/palette3d', 'index', -0, [], 'synth3d, filter3d, render'],

  // Palette-typed parameters: classicNoisedeck/fractal.palette and classicNoisedeck/cellNoise.palette
  ['fractal.palette direct 1 / 0', 'fractal(palette: 1 / 0).write(o0)', 'classicNoisedeck/fractal', 'palette', 12, ["Argument out of range for 'palette' in fractal() (got Infinity, requires a finite number)"], 'classicNoisedeck'],
  ['fractal.palette direct -1 / 0', 'fractal(palette: -1 / 0).write(o0)', 'classicNoisedeck/fractal', 'palette', 12, ["Argument out of range for 'palette' in fractal() (got -Infinity, requires a finite number)"], 'classicNoisedeck'],
  [
    'fractal.palette direct 0 / 0',
    'fractal(palette: 0 / 0).write(o0)',
    'classicNoisedeck/fractal',
    'palette',
    12,
    ["Argument out of range for 'palette' in fractal() (got NaN, requires a finite number)"],
    'classicNoisedeck',
  ],
  ['fractal.palette direct -0', 'fractal(palette: -0).write(o0)', 'classicNoisedeck/fractal', 'palette', -0, [], 'classicNoisedeck'],
  ['fractal.palette let 1 / 0', 'let x = 1 / 0\nfractal(palette: x).write(o0)', 'classicNoisedeck/fractal', 'palette', 12, ["Argument out of range for 'palette' in fractal() (got null, requires a finite number)"], 'classicNoisedeck'],
  ['fractal.palette let 0 / 0', 'let x = 0 / 0\nfractal(palette: x).write(o0)', 'classicNoisedeck/fractal', 'palette', 12, ["Argument out of range for 'palette' in fractal() (got null, requires a finite number)"], 'classicNoisedeck'],
  ['fractal.palette let -0', 'let x = -0\nfractal(palette: x).write(o0)', 'classicNoisedeck/fractal', 'palette', -0, [], 'classicNoisedeck'],
  ['cellNoise.palette direct -1 / 0', 'cellNoise(palette: -1 / 0).write(o0)', 'classicNoisedeck/cellNoise', 'palette', -Infinity, [], 'classicNoisedeck\nshaders 1'],
  ['cellNoise.palette let 0 / 0', 'let x = 0 / 0\ncellNoise(palette: x).write(o0)', 'classicNoisedeck/cellNoise', 'palette', null, [], 'classicNoisedeck\nshaders 1'],
]

for (const [label, body, effectId, parameter, expected, expectedDiags, search] of CASES) {
  test(label, () => {
    const compiled = compileProgram(body, search)
    const actual = stepParam(compiled, effectId, parameter)
    assert.ok(
      Object.is(actual, expected),
      `expected ${formatVal(expected)}, got ${formatVal(actual)}`,
    )
    assert.equal(compiled.diagnostics.length, expectedDiags.length)
    compiled.diagnostics.forEach((diag, index) => {
      assert.equal(diag.code, 'S002')
      assert.equal(diag.severity, 'warning')
      assert.equal(diag.message, expectedDiags[index])
    })
  })
}

test('direct JavaScript normalizeArguments still rejects non-finite, null, and fractional member/palette/boolean values', () => {
  const noiseDef = registry.resolve('noise', ['synth'])
  const channelDef = registry.resolve('channel', ['filter'])
  const paletteDef = registry.resolve('palette', ['filter'])
  const fractalDef = registry.resolve('fractal', ['classicNoisedeck'])

  for (const badBool of [Infinity, -Infinity, NaN, null, 1, 0]) {
    assert.throws(() => noiseDef.normalizeArguments([{ name: 'ridges', value: badBool }]), TypeError)
  }
  for (const badEnum of [Infinity, -Infinity, NaN, null, 1.5]) {
    assert.throws(() => channelDef.normalizeArguments([{ name: 'channel', value: badEnum }]), TypeError)
    assert.throws(() => paletteDef.normalizeArguments([{ name: 'index', value: badEnum }]), TypeError)
    assert.throws(() => fractalDef.normalizeArguments([{ name: 'palette', value: badEnum }]), TypeError)
  }
})

test('CpuRenderer renders non-finite and null bool, member, and palette programs safely with finite pixels', () => {
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories, tileRows: 2 })
  const renderCases = [
    ['synth', 'noise(ridges: 1 / 0).write(o0)'],
    ['synth', 'let x = 0 / 0\nnoise(ridges: x).write(o0)'],
    ['synth', 'curl(ridges: 0 / 0).write(o0)'],
    ['synth, filter', 'noise().channel(channel: 1 / 0).write(o0)'],
    ['synth, filter', 'noise().channel(channel: 0 / 0).write(o0)'],
    ['synth, filter', 'let x = 1 / 0\nnoise().channel(channel: x).write(o0)'],
    ['synth', 'osc2d(oscType: 1 / 0).write(o0)'],
    ['synth', 'let x = 0 / 0\nosc2d(oscType: x).write(o0)'],
    ['synth, filter', 'noise().palette(index: 1 / 0).write(o0)'],
    ['synth, filter', 'noise().palette(index: 0 / 0).write(o0)'],
    ['synth, filter', 'let x = 1 / 0\nnoise().palette(index: x).write(o0)'],
    ['synth3d, filter3d, render', 'noise3d(volumeSize: 8).palette3d(index: 1 / 0).render3d().write(o0)'],
    ['synth3d, filter3d, render', 'let x = 0 / 0\nnoise3d(volumeSize: 8).palette3d(index: x).render3d().write(o0)'],
    ['classicNoisedeck', 'fractal(palette: 1 / 0).write(o0)'],
    ['classicNoisedeck', 'fractal(palette: 0 / 0).write(o0)'],
    ['classicNoisedeck', 'let x = 1 / 0\nfractal(palette: x).write(o0)'],
    ['classicNoisedeck\nshaders 1', 'cellNoise(palette: -1 / 0).write(o0)'],
    ['classicNoisedeck\nshaders 1', 'let x = 0 / 0\ncellNoise(palette: x).write(o0)'],
  ]

  for (const [search, body] of renderCases) {
    const source = `search ${search}\n${body}\nrender(o0)`
    const result = renderer.render(source, { width: 4, height: 4, time: 0.25, seed: 1 })
    assert.ok(result.surface, `expected rendered surface for ${body}`)
    for (let i = 0; i < result.surface.data.length; i += 1) {
      assert.ok(Number.isFinite(result.surface.data[i]), `non-finite channel at ${i} for ${body}`)
    }
  }
})

test('pinned authority compiler matches all bool, member, and palette non-finite cases when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const [label, body, effectId, parameter, expected, expectedDiags, search] of CASES) {
    if (body.includes('part ') || body.includes('let c = ')) continue
    const source = `search ${search}\n${body}\nrender(o0)`
    // The reference compiler loads the current catalog only. Keep the
    // legacy assertions above and verify the current edition rejects the name.
    if (effectId === 'classicNoisedeck/cellNoise') {
      const current = source.replace('shaders 1\n', '')
      const rejected = reference.compile(current)
      assert.equal(rejected.accepted, false)
      assert.equal(rejected.errors[0], "Unknown effect: 'cellNoise'")
      assert.throws(() => compileDsl(current, registry), /Unknown effect.*cellNoise/)
      continue
    }
    const refRes = reference.compile(source)
    assert.equal(refRes.accepted, true, `reference should accept ${label}`)
    const steps = (refRes.result?.plans ?? []).flatMap((plan) => plan.chain)
    const step = steps.find((item) => item.args && Object.hasOwn(item.args, parameter))
    assert.ok(step, `reference step with ${parameter} for ${label}`)
    const raw = step.args[parameter]
    const refVal = raw && typeof raw === 'object' && '_varRef' in raw ? raw.value : raw
    assert.ok(
      Object.is(refVal, expected),
      `${label}: reference=${formatVal(refVal)} expected=${formatVal(expected)}`,
    )
    const refDiags = (refRes.result?.diagnostics ?? []).map((diag) => diag.message)
    assert.deepEqual(refDiags, expectedDiags, `${label} diagnostics`)
  }
})
