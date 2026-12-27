// A call saved in a let keeps the callee it resolved where it was written,
// even when that callee's name is also an effect: `let c = solid()` calls the
// builtin solid, and `c()` with no copy stays builtin solid. A copy
// (`let d = c`) looks the callee's name up again where the copy is written, so
// a name that now holds a partial is used as that partial, and the seed
// follows the occurrence the copy re-declares.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

const compile = (source) => {
  const draws = []
  const compiled = compileDsl(source, registry, { onDraw: (draw) => draws.push(draw.key) })
  const steps = compiled.chains.flatMap((chain) => chain.steps)
  const effects = steps.filter((step) => step.kind === 'effect')
  return { effects, steps, draws }
}

const ids = (effects) => effects.map((step) => step.definition.id)
const seeds = (effects) => effects.filter((step) => step.definition.id === 'synth/noise').map((step) => step.params.seed)
const inlineEffects = (step) => (step.inlineChains ?? []).flatMap((inline) =>
  inline.chain.steps.filter((inner) => inner.kind === 'effect'))

test('a copied call uses the partial rebound at the copy site', () => {
  // `let c = solid()` counts `solid#1` (builtin), `let solid = noise()`
  // counts `solid#2`, and `let d = c` looks `solid` up again: it now holds a
  // partial, so the copy draws that element under `d` at `noise_1`.
  const { effects, draws } = compile(`search synth, mixer
seed 7
let c = solid()
let solid = noise()
let d = c
d().write(o0)
render(o0)`)
  assert.deepEqual(ids(effects), ['synth/noise'])
  assert.deepEqual(seeds(effects), [50])
  assert.deepEqual(draws, ['let:d/synth.noise@noise_1/seed/inherit'])
})

test('a copy after a chain let takes the next occurrence seed', () => {
  // `let solid = noise().noise()` counts `solid#1` and `noise#1`, so `let c =
  // solid()` is builtin solid at `solid#2`. Then `let solid = noise()` holds a
  // partial, so the copy `let d = c` is that noise: the same call seeds 60,
  // not 50, at `noise_3`.
  const { effects, draws } = compile(`search synth, mixer
seed 7
let solid = noise().noise()
let c = solid()
let solid = noise()
let d = c
d().write(o0)
render(o0)`)
  assert.deepEqual(ids(effects), ['synth/noise'])
  assert.deepEqual(seeds(effects), [60])
  assert.deepEqual(draws, ['let:d/synth.noise@noise_3/seed/inherit'])
})

test('a direct solid() where solid names a chain is builtin solid', () => {
  const { effects, draws } = compile(`search synth, mixer
seed 7
let solid = noise().noise()
solid().write(o0)
render(o0)`)
  assert.deepEqual(ids(effects), ['synth/solid'])
  assert.deepEqual(draws, [])
})

test('a chain let keeps its name to the effect it also names', () => {
  // The chain's own elements still compile where the chain is declared.
  const { effects, draws } = compile(`search synth, mixer
seed 7
let solid = noise().noise()
noise().blendMode(blendTex: solid).write(o0)
render(o0)`)
  assert.deepEqual(ids(effects), ['synth/noise', 'mixer/blendMode'])
  assert.deepEqual(seeds(effects), [61])
})

test('a call with no copy is solid too', () => {
  // `let c = solid()` saved builtin solid, and without a copy `c()` is that
  // same builtin element, not the `solid` name the later let rebound.
  const { effects, draws } = compile(`search synth, mixer
seed 7
let c = solid()
let solid = noise()
c().write(o0)
render(o0)`)
  assert.deepEqual(ids(effects), ['synth/solid'])
  assert.deepEqual(draws, [])
})

test('a rebind to another effect leaves a captured argument alone', () => {
  // The blendMode argument captured at `let a` is the first `c`, a noise, and
  // `let c = perlin()` cannot reach into it: only the outer call is a step of
  // this chain, and the texture lives in its inline chain at seed 83.
  const { effects, steps } = compile(`search synth, mixer
seed 7
let c = noise()
let a = blendMode(blendTex: c())
let c = perlin()
noise().a().write(o0)
render(o0)`)
  assert.deepEqual(ids(effects), ['synth/noise', 'mixer/blendMode'])
  assert.deepEqual(seeds(effects), [22])
  const nested = inlineEffects(steps[1])
  assert.deepEqual(ids(nested), ['synth/noise'])
  assert.deepEqual(seeds(nested), [83])
  assert.deepEqual(effects.filter((step) => step.definition.namespace === 'synth' &&
    step.definition.func === 'perlin'), [])
})

test('an unknown name is still S001', () => {
  assert.throws(() => compile(`search synth, mixer
a().write(o0)
render(o0)`), (error) => error.code === 'S001')
})

test('a captured texture follows the rebound builtin but keeps the captured call', () => {
  for (const [later, seed] of [['', 22], ['let c = noise()', 61]]) {
    const { effects, steps } = compile(`search synth, mixer
seed 7
let c = solid()
let solid = noise()
let a = blendMode(blendTex: c())
${later}
noise().a().write(o0)
render(o0)`)
    assert.deepEqual(ids(effects), ['synth/noise', 'mixer/blendMode'])
    assert.deepEqual(seeds(effects), [seed])
    const nested = inlineEffects(steps[1])
    assert.deepEqual(ids(nested), ['synth/noise'])
    assert.deepEqual(seeds(nested), [42])
  }
})

test('a copy of a binding that shadows its own effect draws under the copy name', () => {
  for (const [binding, seed] of [
    ['let noise = noise()', 50],
    ['let c = noise()\nlet noise = c()', 50],
    ['let c = noise()\nlet noise = c', 50],
    ['let noise = noise(_id: "q")', 83],
  ]) {
    const { effects } = compile(`search synth, mixer
seed 7
${binding}
let d = noise
d().write(o0)
render(o0)`)
    assert.deepEqual(ids(effects), ['synth/noise'])
    assert.deepEqual(seeds(effects), [seed], binding)
  }
})

test('the original and a further copy keep their respective draws and options', () => {
  for (const [name, seed] of [['noise', 21], ['d', 50], ['e', 20]]) {
    const { effects } = compile(`search synth, mixer
seed 7
let noise = noise(octaves: 3)
let d = noise
let e = d
${name}().write(o0)
render(o0)`)
    assert.deepEqual(seeds(effects), [seed], name)
    assert.equal(effects[0].params.octaves, 3)
  }
})
