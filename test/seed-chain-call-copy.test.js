// A saved chain call (`let c = a()`, where `a` holds an effect chain) is a
// partial with no element of its own. Copying it (`let d = c`) declares the
// call it held: still one let of `d`, counted where written, so later `let a`
// declarations take the next index for `a` and draw the next seed.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

const compile = (source) => {
  const draws = []
  const compiled = compileDsl(source, registry, { onDraw: (draw) => draws.push(draw.key) })
  const effects = compiled.chains.flatMap((chain) => chain.steps.filter((step) => step.kind === 'effect'))
  const seeds = effects.filter((step) => step.definition.id === 'synth/noise').map((step) => step.params.seed)
  return { effects, seeds, draws }
}

test('a copy of a saved chain call keeps its let count', () => {
  const { effects, seeds, draws } = compile(`search synth
seed 7
let a = noise().noise()
let c = a()
let a = noise()
let d = c
d().write(o0)
render(o0)`)
  assert.equal(effects.length, 1)
  assert.deepEqual(seeds, [60])
  assert.deepEqual(draws, ['let:d/synth.noise@noise_3/seed/inherit'])
})

test('a copy of a saved chain call with an argument chain', () => {
  // `let c = a()` counts `a#1`, `let a = noise().noise()` counts `a#2`,
  // `let a = noise()` counts `a#3`, and `let d = c` re-declares the call.
  const { effects, seeds, draws } = compile(`search synth, mixer
seed 7
let a = noise().blendMode(blendTex: noise())
let c = a()
let a = noise().noise()
let a = noise()
let d = c
d().write(o0)
render(o0)`)
  assert.equal(effects.length, 1)
  assert.deepEqual(seeds, [3])
  assert.deepEqual(draws, ['let:d/synth.noise@noise_5/seed/inherit'])
})

test('a saved chain call is still not a chain where one is required', () => {
  assert.throws(() => compile(`search synth, mixer
seed 7
let a = noise().noise()
let c = a()
noise().blendMode(blendTex: c).write(o0)
render(o0)`), (error) => error.code === 'S001')
})
