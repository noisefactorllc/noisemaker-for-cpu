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

// A plain copy of an earlier partial (`let b = a`) clones a's call, inline
// argument chains included. Those chains were counted where `a` was written, so
// the copy's uses must reach the same one element and not count it again.
const COPY_HEADER = `search synth, mixer, filter\nseed 7\nlet a = blendMode(blendTex: noise())\n`

function compileSource(text) {
  const draws = []
  const compiled = compileDsl(text, registry, { onDraw: (draw) => draws.push(draw) })
  const steps = compiled.chains[0].steps
  return {
    outer: steps.filter((step) => step.definition?.id === 'synth/noise').map((step) => step.params.seed),
    inline: steps.flatMap((step) => step.inlineChains ?? []).map(({ chain }) => chain.steps.map((step) => step.params.seed)),
    draws,
  }
}

test('a plain copy of a partial counts its inline argument chain once', () => {
  // The control: using a directly.
  const direct = compileSource(`${COPY_HEADER}noise().a().noise().write(o0)\nrender(o0)`)
  assert.deepEqual(direct.outer, [22, 61], 'direct .a()')
  assert.deepEqual(direct.inline, [[61]], 'direct .a()')

  const copied = compileSource(`${COPY_HEADER}let b = a\nnoise().b().noise().write(o0)\nrender(o0)`)
  assert.deepEqual(copied.outer, [22, 61], 'copy .b()')
  assert.deepEqual(copied.inline, [[61]], 'copy .b()')
  // The copy reaches a's one element, drawn under a's key.
  assert.deepEqual(copied.draws, direct.draws, 'copy .b()')

  // Each use of the copy draws that element again, and the copy is not counted
  // twice: the last noise keeps the seed the control gave it.
  const twice = compileSource(`${COPY_HEADER}let b = a\nnoise().b().b().noise().write(o0)\nrender(o0)`)
  assert.deepEqual(twice.outer, [22, 61], 'copy .b().b()')
  assert.deepEqual(twice.inline, [[61], [61]], 'copy .b().b()')
  const letDraws = twice.draws.filter((draw) => draw.key.startsWith('let:a/'))
  assert.deepEqual(
    letDraws,
    Array(2).fill(direct.draws.find((draw) => draw.key.startsWith('let:a/'))),
    'copy .b().b()',
  )
})

// A copy of a copy (`let c = b`) clones the same call again. Neither copy may
// count the argument chain, so a use of `c` reaches a's one element exactly as
// a use of `a` does, and the surrounding seeds stay where they were.
test('a copy of a copy counts its inline argument chain once', () => {
  const direct = compileSource(`${COPY_HEADER}noise().a().noise().write(o0)\nrender(o0)`)
  const twoCopies = compileSource(`${COPY_HEADER}let b = a\nlet c = b\nnoise().c().noise().write(o0)\nrender(o0)`)
  assert.deepEqual(twoCopies.outer, direct.outer)
  assert.deepEqual(twoCopies.inline, direct.inline)
  assert.deepEqual(twoCopies.draws, direct.draws)
})

// A call-site argument written on the copy still overrides a's, and it does not
// count the cloned argument again.
test('a copy of a partial keeps call-site overrides', () => {
  const copied = compileSource(`${COPY_HEADER}let b = a\nnoise().b(mix: 0.5).noise().write(o0)\nrender(o0)`)
  assert.deepEqual(copied.outer, [22, 61])
  assert.deepEqual(copied.inline, [[61]])
  assert.deepEqual(copied.draws, compileSource(`${COPY_HEADER}noise().a().noise().write(o0)\nrender(o0)`).draws)
})

