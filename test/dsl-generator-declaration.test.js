// A chain held by a let is a texture source, not an output: `a` stores
// `noise().blur()` but nothing is written until a chain says so. Calling the
// let (`a()`) is S001 in the 2.x port; a bare generator statement with no
// write is S006.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

const program = (tail) => `search synth, filter, mixer
seed 7
let a = noise().blur()
${tail}
render(o0)`

const compile = (tail) => {
  const draws = []
  const compiled = compileDsl(program(tail), registry, { onDraw: (draw) => draws.push(draw.key) })
  const seeds = compiled.chains.map((chain) =>
    chain.steps.filter((step) => step.kind === 'effect' && 'seed' in step.params).map((step) => step.params.seed))
  const surfaces = compiled.chains.map((chain) =>
    chain.steps.filter((step) => step.kind === 'write').map((step) => step.surface))
  return { compiled, seeds, surfaces, draws }
}

test('the written chain draws one noise seed 22 and stores the texture', () => {
  const { seeds, surfaces, draws } = compile('noise().write(o0)')
  assert.deepEqual(seeds, [[22]])
  assert.deepEqual(surfaces, [['o0']])
  assert.deepEqual(draws, ['synth.noise@noise_2/seed/inherit'])
})

test('a chain used as a texture is not written to the output', () => {
  const { compiled, seeds, surfaces, draws } = compile('noise().blendMode(blendTex: a).write(o0)')
  // The output chain is the written noise only; the stored chain stays a texture.
  assert.deepEqual(seeds, [[22]])
  assert.deepEqual(surfaces, [['o0']])
  const blend = compiled.chains[0].steps.find((step) => step.definition?.id === 'mixer/blendMode')
  const [texture] = blend.inlineChains
  assert.deepEqual(texture.chain.steps.map((step) => step.definition.id), ['synth/noise', 'filter/blur'])
  assert.deepEqual(texture.chain.steps.map((step) => step.params.seed), [96, undefined])
  // The stored noise is drawn once, under `a`'s own key.
  assert.deepEqual(draws, ['synth.noise@noise_2/seed/inherit', 'let:a/synth.noise@noise_1/seed/inherit'])
})

test('a stored chain used twice draws once per use under its own key', () => {
  const { seeds, draws } = compile('noise().blendMode(blendTex: a).blendMode(blendTex: a).write(o0)')
  // The written noise is 22; both uses read the stored noise 96, uncounted.
  assert.deepEqual(seeds, [[22]])
  assert.deepEqual(draws, ['synth.noise@noise_2/seed/inherit',
    'let:a/synth.noise@noise_1/seed/inherit', 'let:a/synth.noise@noise_1/seed/inherit'])
})

test('a call of a chain let is S001, a bare generator statement is S006', () => {
  assert.throws(() => compile('a().write(o0)'), (error) => {
    assert.equal(error.code, 'S001', error.message)
    assert.match(error.message, /Binding "a" is not callable/)
    return true
  })
  assert.throws(() => compile('noise().blur()'), (error) => {
    assert.equal(error.code, 'S006', error.message)
    assert.match(error.message, /Generator chain must end with write\(oN\)/)
    return true
  })
})
