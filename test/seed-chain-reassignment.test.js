// `let b = a()` (and `let b = a(seed: 5)`, `let b = a(_id: "q")`), where `a`
// holds an effect chain, is counted once as a let of `b` where it is written,
// exactly as the plain copy `let b = a` is, so a later `let b = ...` takes the
// next index for `b` and draws the next seed. No chain is copied for the call:
// the let keeps the call, so a use where a chain is not accepted is still
// unknown (S001) as it was before.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

const program = (copy) => `search synth
seed 7
let a = noise().noise()
${copy}
let b = noise()
b().write(o0)
render(o0)`

const compile = (source) => {
  const draws = []
  const compiled = compileDsl(source, registry, { onDraw: (draw) => draws.push(draw.key) })
  const seeds = compiled.chains.map(
    (chain) => chain.steps.find((step) => step.kind === 'effect' && step.definition.id === 'synth/noise').params.seed,
  )
  return { seeds, draws }
}

test('each call of a chain let takes the next index for the declared name', () => {
  // Two copies, then the redeclaration: `let:b`, `let:b#2`, `let:b#3`, and the
  // redeclared element is still the third noise() written, `noise_3`.
  const { seeds, draws } = compile(program('let b = a()\nlet b = a(seed: 5)'))
  assert.deepEqual(seeds, [33])
  assert.deepEqual(draws, ['let:b#3/synth.noise@noise_3/seed/inherit'])
})

test('a call of a let holding a chain is counted as the redeclared let', () => {
  // `let b = a()` is `let:b`, so the later `let b = noise()` is `let:b#2`, and
  // its element is the third noise() written, `noise_3`.
  for (const copy of ['let b = a', 'let b = a()', 'let b = a(seed: 5)', 'let b = a(_id: "q")']) {
    const { seeds, draws } = compile(program(copy))
    assert.deepEqual(seeds, [82], copy)
    assert.deepEqual(draws, ['let:b#2/synth.noise@noise_3/seed/inherit'], copy)
  }
})

test('without the copy the redeclaration keeps the first index', () => {
  const { seeds, draws } = compile(program(''))
  assert.deepEqual(seeds, [2])
  assert.deepEqual(draws, ['let:b/synth.noise@noise_3/seed/inherit'])
})

test('a call of a call counts each written let', () => {
  // `let c = a()` (1), `let b = c()` (1), `let b = c()` (2), `let b = noise()` (3).
  const { seeds, draws } = compile(`search synth
seed 7
let a = noise().noise()
let c = a()
let b = c()
let b = c()
let b = noise()
b().write(o0)
render(o0)`)
  assert.deepEqual(seeds, [33])
  assert.deepEqual(draws, ['let:b#3/synth.noise@noise_3/seed/inherit'])
})

test('a call is not a chain where a chain is required', () => {
  const source = (copy, name) => `search synth, mixer
seed 7
let a = noise().noise()
${copy}
noise().blendMode(blendTex: ${name}).write(o0)
render(o0)`
  // The plain copy still substitutes `a`'s chain, under `a`'s own keys.
  const plain = compile(source('let b = a', 'b'))
  assert.deepEqual(plain.draws, [
    'synth.noise@noise_3/seed/inherit',
    'let:a/synth.noise@noise_1/seed/inherit',
    'let:a/synth.noise@noise_2/seed/inherit',
  ])
  // A call names no chain, so it is still an unknown effect there.
  for (const copy of ['let b = a()', 'let b = a(seed: 5)']) {
    assert.throws(() => compile(source(copy, 'b')), (error) => error.code === 'S001', copy)
  }
})
