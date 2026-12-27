import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// A nested texture argument written inside a let that a later let rebinds must
// resolve to the binding in force where the argument was written (the first
// `noise()`), not to the rebinding that shadows it.
const shadowing = `search synth, mixer
seed 7
let c = noise()
let c = blendMode(blendTex: c())
noise().c().noise().write(o0)
render(o0)`

// The same program with the second let named `d`, which nothing shadows.
const distinct = `search synth, mixer
seed 7
let c = noise()
let d = blendMode(blendTex: c())
noise().d().noise().write(o0)
render(o0)`

const registry = await createDefaultRegistry()

function compile(source) {
  const draws = []
  const compiled = compileDsl(source, registry, { onDraw: (draw) => draws.push(draw.key) })
  return { compiled, draws }
}

function outline(compiled) {
  return compiled.chains.map((chain) => {
    const steps = chain.steps.map((step) => ({
      kind: step.kind,
      effect: step.definition ? `${step.definition.namespace}.${step.definition.func}` : null,
      seed: step.params?.seed,
      inline: (step.inlineChains ?? []).map((inline) => ({
        steps: inline.chain.steps.map((inner) => ({
          effect: `${inner.definition?.namespace}.${inner.definition?.func}`,
          seed: inner.params?.seed,
        })),
      })),
    }))
    return steps
  })
}

test('a nested texture argument keeps the let in force where it was written', () => {
  const { compiled, draws } = compile(shadowing)
  assert.equal(compiled.chains.length, 1)
  const steps = compiled.chains[0].steps

  assert.deepEqual(steps.map((step) => [step.kind, step.definition?.namespace ?? null, step.definition?.func ?? null]), [
    ['effect', 'synth', 'noise'],
    ['effect', 'mixer', 'blendMode'],
    ['effect', 'synth', 'noise'],
    ['write', null, null],
  ])

  // The shadowing let's nested texture is a separate element under the first
  // let's key, so it is the first noise and not the blendMode that shadows it.
  const nested = steps[1].inlineChains ?? []
  assert.equal(nested.length, 1)
  assert.deepEqual(nested[0].chain.steps.map((step) => `${step.definition.namespace}.${step.definition.func}`),
    ['synth.noise'])
  assert.equal(draws[1], 'let:c/synth.noise@noise_1/seed/inherit')
  assert.match(draws[1], /^let:c\//)

  // Outer seeds come from the same draws as the program naming the second let
  // `d`, so shadowing the name does not shift what the outer calls receive.
  const { compiled: other, draws: otherDraws } = compile(distinct)
  assert.deepEqual(outline(compiled), outline(other))
  assert.deepEqual(draws, otherDraws)
  assert.deepEqual(outline(compiled)[0].map((step) => step.seed), [22, undefined, 61, undefined])
  assert.deepEqual(steps[1].inlineChains[0].chain.steps.map((step) => step.params.seed), [83])
})

test('the distinct-name program names the same bindings', () => {
  const { compiled, draws } = compile(distinct)
  const steps = compiled.chains[0].steps
  assert.deepEqual(draws, [
    'synth.noise@noise_2/seed/inherit',
    'let:c/synth.noise@noise_1/seed/inherit',
    'synth.noise@noise_3/seed/inherit',
  ])
  assert.deepEqual(steps.map((step) => step.params?.seed), [22, undefined, 61, undefined])
  assert.equal(steps[1].inlineChains[0].chain.steps[0].params.seed, 83)
})
