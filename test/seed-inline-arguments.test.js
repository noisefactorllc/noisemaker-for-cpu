// A let's partial holds an inline argument chain (`blendTex: noise()`). That
// chain is an element of the let, so it is counted once where the let is
// written (compiler.js compileInlineChain: `count` defaults to whether the
// chain is already a let chain). Calling the partial again reuses the counted
// element: the surrounding elements keep their occurrence numbers and inherited
// seeds, and each call draws the one let element's seed again.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()
const HEADER = 'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: noise())\n'
const source = (calls) => `${HEADER}noise()${'.c()'.repeat(calls)}.noise().write(o0)`

// The enclosing elements' keys, and so their inherited seeds, are the same
// whatever the number of calls: the outer generators are occurrence 2 and 3.
const NESTED_KEY = 'let:c/mixer.blendMode@blendMode_1/tex/e:synth.noise/seed/inherit'
const LAST_OUTER_KEY = 'synth.noise@noise_3/seed/inherit'

function compile(calls) {
  const draws = []
  const compiled = compileDsl(source(calls), registry, { onDraw: (draw) => draws.push(draw) })
  return { steps: compiled.chains[0].steps, draws }
}

test('a repeated partial counts its inline argument chain once', () => {
  const seen = new Map()
  for (const calls of [1, 2, 3]) {
    const { steps, draws } = compile(calls)
    const label = `${calls} call(s)`
    assert.deepEqual(
      steps.map((step) => (step.kind === 'effect' ? step.definition.id : step.kind)),
      ['synth/noise', ...Array(calls).fill('mixer/blendMode'), 'synth/noise', 'write'],
      label,
    )

    // The chain is compiled for each call site, but every copy is the let's one
    // element: one step, seeded by the let's inherited seed.
    const inline = steps.flatMap((step) => step.inlineChains ?? [])
    assert.equal(inline.length, calls, label)
    for (const { chain } of inline) {
      assert.equal(chain.steps.length, 1, label)
      assert.equal(chain.steps[0].definition.id, 'synth/noise', label)
      assert.equal(chain.steps[0].params.seed, 60, label)
    }

    // Each call reaches the let's one argument element instead of a fresh one,
    // so no call advances the element occurrence numbering.
    const letDraws = draws.filter((draw) => draw.key.startsWith('let:c/'))
    assert.deepEqual(letDraws.map((draw) => [draw.key, draw.u]), Array(calls).fill([NESTED_KEY, 114058559]), label)

    const outer = steps.filter((step) => step.definition?.id === 'synth/noise')
    assert.deepEqual(outer.map((step) => step.params.seed), [22, 61], label)
    assert.deepEqual(
      draws.filter((draw) => !draw.key.startsWith('let:c/')).map((draw) => draw.key),
      ['synth.noise@noise_2/seed/inherit', LAST_OUTER_KEY],
      label,
    )
    seen.set(calls, JSON.stringify([
      outer.map((step) => step.params.seed),
      [...new Set(inline.map(({ chain }) => `${chain.steps[0].definition.id}:${chain.steps[0].params.seed}`))],
      [...new Set(letDraws.map((draw) => `${draw.key}:${draw.u}`))],
    ]))
  }

  // Two and three calls compile the same seeds and reach the same let draw as
  // one call: a compiler that recounted the argument per call would shift the
  // outer occurrence numbers and so their inherited seeds.
  for (const calls of [2, 3]) assert.equal(seen.get(calls), seen.get(1), `${calls} call(s)`)
})
