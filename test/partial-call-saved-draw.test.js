// GAP-064: a saved partial call (`let c = a()`, where `a` held a chain) used as
// a `blendTex:` argument must stay bound to the producer it saved, even after
// `a` is rebound. The mixer's inline chain is the saved `a` draw, keyed under
// `let:c/...` -- the same element the direct `let t = c` control draws -- rather
// than a re-declaration under the rebound name.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

const program = (body) => `search synth, mixer
seed 7
${body}
render(o0)`

const rebind = 'let a = noise().noise()\nlet c = a()\nlet a = noise\n'

function compile(body) {
  const draws = []
  const compiled = compileDsl(program(body), registry, { onDraw: (draw) => draws.push(draw.key) })
  const steps = compiled.chains[0].steps
  const mixers = steps.filter((step) => step.definition?.id === 'mixer/blendMode')
  const entries = mixers.flatMap((step) => step.inlineChains ?? [])
  const inline = entries.flatMap((entry) => entry.chain.steps
    .filter((step) => step.kind === 'effect')
    .map((step) => ({ id: step.definition.id, seed: step.params.seed, octaves: step.params.octaves })))
  const surfaces = entries.map((entry) => entry.surface)
  const topNoise = steps
    .filter((step) => step.kind === 'effect' && step.definition.id === 'synth/noise')
    .map((step) => step.params.seed)
  return { compiled, draws, steps, mixers, inline, surfaces, topNoise }
}

test('GAP-064 a saved partial call passed as blendTex stays bound after rebinding a', () => {
  const saved = compile(`${rebind}let d = blendMode(blendTex: c)\nsolid().d().write(o0)`)
  assert.deepEqual(saved.compiled.diagnostics, [])
  assert.equal(saved.compiled.chains.length, 1)
  assert.deepEqual(saved.inline, [{ id: 'synth/noise', seed: 32, octaves: 2 }])
  assert.deepEqual(saved.draws, ['let:c/synth.noise@a_1/seed/inherit'])
  // The blender itself is not a noise element: the saved draw is the only noise.
  assert.deepEqual(saved.topNoise, [])
})

test('GAP-064 matches the direct `let t = c` control', () => {
  const direct = compile(`${rebind}let d = blendMode(blendTex: c)\nsolid().d().write(o0)`)
  const control = compile(`${rebind}let t = c\nlet d = blendMode(blendTex: t)\nsolid().d().write(o0)`)
  assert.deepEqual(control.compiled.diagnostics, [])
  assert.deepEqual(control.inline, [{ id: 'synth/noise', seed: 32, octaves: 2 }])
  assert.deepEqual(control.draws, ['let:c/synth.noise@a_1/seed/inherit'])
  // Same plan: mixer argument, inline chain steps and draws agree.
  assert.deepEqual(control.surfaces, direct.surfaces)
  assert.deepEqual(control.inline, direct.inline)
  assert.deepEqual(control.draws, direct.draws)
})

test('GAP-064 calling the saved partial as blendTex resolves the same element', () => {
  const direct = compile(`${rebind}let d = blendMode(blendTex: c)\nsolid().d().write(o0)`)
  const called = compile(`${rebind}let d = blendMode(blendTex: c())\nsolid().d().write(o0)`)
  assert.deepEqual(called.compiled.diagnostics, [])
  assert.deepEqual(called.inline, [{ id: 'synth/noise', seed: 32, octaves: 2 }])
  assert.deepEqual(called.inline, direct.inline)
  assert.deepEqual(called.draws, direct.draws)
})

test('GAP-064 a rebind that takes a call is a different producer', () => {
  // Control: rebinding `a` with a call re-declares `a`, so the argument draws a
  // fresh occurrence rather than the saved one.
  const rebound = compile('let a = noise().noise()\nlet c = a()\nlet a = noise()\nlet d = blendMode(blendTex: c)\nsolid().d().write(o0)')
  assert.deepEqual(rebound.compiled.diagnostics, [])
  assert.deepEqual(rebound.inline, [{ id: 'synth/noise', seed: 58, octaves: 2 }])
  assert.deepEqual(rebound.draws, ['let:a#2/synth.noise@noise_3/seed/inherit'])
})

test('GAP-064 the saved producer keeps its own arguments after rebinding a', () => {
  const { compiled, inline, draws } = compile('let a = noise().noise()\nlet c = a(octaves: 4)\nlet a = noise\nlet d = blendMode(blendTex: c)\nsolid().d().write(o0)')
  assert.deepEqual(compiled.diagnostics, [])
  assert.deepEqual(inline, [{ id: 'synth/noise', seed: 32, octaves: 4 }])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('GAP-064 a saved producer with a rebind chain still draws once per use', () => {
  const { compiled, inline, draws } = compile(`${rebind}let d = blendMode(blendTex: c)\nlet e = blendMode(blendTex: c)\nsolid().d().e().write(o0)`)
  assert.deepEqual(compiled.diagnostics, [])
  assert.deepEqual(inline, [
    { id: 'synth/noise', seed: 32, octaves: 2 },
    { id: 'synth/noise', seed: 32, octaves: 2 },
  ])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit', 'let:c/synth.noise@a_1/seed/inherit'])
})

test('GAP-064 the mixer keeps the bound surface argument', () => {
  const { mixers, inline } = compile(`${rebind}let d = blendMode(blendTex: c, mode: add)\nsolid().d().write(o0)`)
  const [mixer] = mixers
  assert.equal(mixer.params.blendTex.kind, 'surface')
  assert.equal(mixer.params.blendTex.name, mixer.inlineChains[0].surface)
  assert.equal(mixer.params.mode, 0)
  assert.deepEqual(inline, [{ id: 'synth/noise', seed: 32, octaves: 2 }])
})
