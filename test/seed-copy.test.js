// A let that copies an effect (`let b = a`) is the same occurrence as `a`, so
// `b()` re-emits the seed already drawn for `a`. A `let b = a()` instead holds a
// partial call: its own occurrence, so its own inherited seed draw.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()
const noiseDefault = registry.resolve('noise', ['synth']).params.seed.default

const program = (alias, seed) => `search synth
${seed === undefined ? '' : `seed ${seed}\n`}noise().write(o1)
let a = noise()
noise().write(o2)
let b = ${alias}
noise().write(o3)
b().write(o0)
render(o0)`

const compile = (source) => {
  const draws = []
  const compiled = compileDsl(source, registry, { onDraw: (draw) => draws.push(draw) })
  const seeds = compiled.chains.map(
    (chain) => chain.steps.find((step) => step.kind === 'effect' && step.definition.id === 'synth/noise').params.seed,
  )
  return { seeds, draws: draws.map((draw) => draw.key) }
}

test('a copied let reuses the seed its original occurrence drew', () => {
  const { seeds, draws } = compile(program('a', 7))
  assert.deepEqual(seeds, [8, 61, 33, 39])
  assert.deepEqual(draws, [
    'synth.noise@noise_1/seed/inherit',
    'synth.noise@noise_3/seed/inherit',
    'synth.noise@noise_4/seed/inherit',
    'let:a/synth.noise@noise_2/seed/inherit',
  ])
})

test('a partial call in a let is its own occurrence and draws its own seed', () => {
  const { seeds, draws } = compile(program('a()', 7))
  assert.deepEqual(seeds, [8, 61, 33, 85])
  assert.deepEqual(draws, [
    'synth.noise@noise_1/seed/inherit',
    'synth.noise@noise_3/seed/inherit',
    'synth.noise@noise_4/seed/inherit',
    'let:b/synth.noise@noise_2/seed/inherit',
  ])
})

test('neither call style inserts a seed without a seed directive', () => {
  for (const alias of ['a', 'a()']) {
    const { seeds, draws } = compile(program(alias))
    assert.deepEqual(seeds, [noiseDefault, noiseDefault, noiseDefault, noiseDefault], alias)
    assert.deepEqual(draws, [], alias)
  }
})
