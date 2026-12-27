// A plain copy `let d = a` is counted as a let of `d` where it is written, so a
// later `let d = ...` takes the next index for `d`; the copy itself keeps `a`'s
// key, so `d()` re-emits the seed `a` drew.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()
const noiseDefault = registry.resolve('noise', ['synth']).params.seed.default

const program = (withCopy) => `search synth
seed 7
let a = noise()
${withCopy ? 'let d = a\n' : ''}let d = noise()
d().write(o0)
render(o0)`

const compile = (source) => {
  const draws = []
  const compiled = compileDsl(source, registry, { onDraw: (draw) => draws.push(draw.key) })
  const seeds = compiled.chains.map(
    (chain) => chain.steps.find((step) => step.kind === 'effect' && step.definition.id === 'synth/noise').params.seed,
  )
  return { seeds, draws: draws.map((key) => key) }
}

test('a redeclaration after a plain copy takes its own let index', () => {
  // `let d = a` is `let:d`, so the later `let d = noise()` is `let:d#2`, and
  // its element is the second noise() written, `noise_2`.
  const { seeds, draws } = compile(program(true))
  assert.deepEqual(seeds, [47])
  assert.deepEqual(draws, ['let:d#2/synth.noise@noise_2/seed/inherit'])
})

test('without the copy the declaration keeps the first index', () => {
  const { seeds, draws } = compile(program(false))
  assert.deepEqual(seeds, [71])
  assert.deepEqual(draws, ['let:d/synth.noise@noise_2/seed/inherit'])
})

test('a following declaration stays independent of the copy name', () => {
  // The copy alone draws under `a`'s key, not its own name.
  const alone = compile(`search synth
seed 7
let a = noise()
let d = a
d().write(o0)
render(o0)`)
  assert.deepEqual(alone.draws, ['let:a/synth.noise@noise_1/seed/inherit'])
  assert.equal(alone.seeds[0], 96)
})

test('no seed directive leaves every seed at its default', () => {
  const source = program(true).replace('seed 7\n', '')
  const { seeds, draws } = compile(source)
  assert.deepEqual(seeds, [noiseDefault])
  assert.deepEqual(draws, [])
})
