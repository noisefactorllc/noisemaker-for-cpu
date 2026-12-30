// A saved call `let c = a()`, where `a` held a chain, is a partial with no
// element of its own. A later bare rebind of `a` must not hand the copy of `c`
// a new occurrence: `let d = c` reuses `c`'s unresolved callee draw, keyed
// `let:c/<op>@a_1/seed/inherit`.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

const program = (body) => `search synth, mixer
seed 7
${body}
render(o0)`

function compile(body) {
  const draws = []
  const compiled = compileDsl(program(body), registry, { onDraw: (draw) => draws.push(draw.key) })
  const noiseSeeds = compiled.chains.map((chain) => chain.steps
    .filter((step) => step.kind === 'effect' && step.definition.id === 'synth/noise')
    .map((step) => step.params.seed))
  const inlineSeeds = compiled.chains.map((chain) => chain.steps.flatMap((step) => (step.inlineChains ?? [])
    .flatMap((inline) => inline.chain.steps
      .filter((inner) => inner.definition?.id === 'synth/noise')
      .map((inner) => inner.params.seed))))
  return { compiled, draws, noiseSeeds, inlineSeeds }
}

const rebind = 'let a = noise().noise()\nlet c = a()\nlet a = noise\n'

test('a copy of a saved call reuses the unresolved callee draw', () => {
  const { noiseSeeds, draws } = compile(`${rebind}let d = c\nd().write(o0)`)
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('a copy of a copy draws the same seed', () => {
  const { noiseSeeds, draws } = compile(`${rebind}let d = c\nlet e = d\ne().write(o0)`)
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

// Nested saved calls: `c` is a copy of `a`'s saved call, so `d` reuses the
// draw `c` stamped, and the outer let's own key names it.
test('seed 7: a copy of a copy of a saved call renders 7', () => {
  const body = `let b = noise().noise()
let a = b()
let c = a()
let b = noise
let d = c
d().write(o0)`
  const { noiseSeeds } = compile(body)
  assert.deepEqual(noiseSeeds, [[7]])
})

test('seed 7: a saved call of a saved call renders 25', () => {
  const body = `let a = noise().noise()
let c = a()
let d = c()
let a = noise
let e = d
e().write(o0)`
  const { noiseSeeds } = compile(body)
  assert.deepEqual(noiseSeeds, [[25]])
})

test('seed 7: a labelled nested saved call renders 93', () => {
  const body = `let b = noise().noise()
let a = b()
let c = a(_id: "q")
let b = noise
let d = c
d().write(o0)`
  const { noiseSeeds } = compile(body)
  assert.deepEqual(noiseSeeds, [[93]])
})

// Card cases: the same seed-7 programs, written one after the other.
test('seed 7: a copy of a saved call renders 93, not 32', () => {
  const body = `let a = noise().noise()
let c = a(_id: "q")
let a = noise
let d = c
d().write(o0)`
  const { noiseSeeds, draws } = compile(body)
  assert.deepEqual(noiseSeeds, [[93]])
  // The stamp the card prescribes takes the written `_id:` first.
  assert.deepEqual(draws, ['let:c/synth.noise@q/seed/inherit'])
})

test('seed 7: a copy of a copy renders 32, not 65', () => {
  const body = `let a = noise().noise()
let c = a()
let d = c
let a = noise
let e = d
e().write(o0)`
  const { noiseSeeds, draws } = compile(body)
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('two copies writing different surfaces draw once each', () => {
  const body = `let a = noise().noise()
let c = a()
let a = noise
let d = c
let f = c
d().write(o0)
f().write(o1)`
  const { compiled, noiseSeeds, draws } = compile(body)
  assert.equal(compiled.chains.length, 2)
  assert.deepEqual(noiseSeeds, [[32], [32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit', 'let:c/synth.noise@a_1/seed/inherit'])
})

test('a saved call with its own argument reuses the callee draw', () => {
  const { noiseSeeds, draws } = compile('let a = noise().noise()\nlet c = a(octaves: 3)\nlet a = noise\nlet d = c\nd().write(o0)')
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('a copy passed as a texture argument keeps the callee draw', () => {
  const { noiseSeeds, inlineSeeds, draws } = compile(`${rebind}let d = c\nnoise().blendMode(blendTex: d).write(o0)`)
  assert.deepEqual(noiseSeeds, [[61]])
  assert.deepEqual(inlineSeeds, [[32]])
  assert.deepEqual(draws, ['synth.noise@noise_3/seed/inherit', 'let:c/synth.noise@a_1/seed/inherit'])
})

// The saved call is looked up again where the copy is written, so a rebind to
// a different generator draws that generator's element, still under the
// occurrence `a` stamped when the call was saved.
test('a copy follows a rebind to a different generator', () => {
  const { draws } = compile(`${rebind.replace('let a = noise\n', 'let a = cell\n')}let d = c\nd().write(o0)`)
  assert.deepEqual(draws, ['let:c/synth.cell@a_1/seed/inherit'])
})

// A copy of a copy takes its arguments from the copy it was written from, so
// its inline chain is the copy's, not the saved call's, and the let that holds
// it names the draw.
test('a copy of a copy passed as a texture argument keeps the copy\'s arguments', () => {
  const { noiseSeeds, inlineSeeds, draws } = compile(`${rebind}let d = c\nlet e = d(octaves: 2)\nnoise().blendMode(blendTex: e).write(o0)`)
  assert.deepEqual(noiseSeeds, [[61]])
  assert.deepEqual(inlineSeeds, [[52]])
  assert.deepEqual(draws, ['synth.noise@noise_3/seed/inherit', 'let:e/synth.noise@a_1/seed/inherit'])
})

// A rebind through another name still reaches the generator, and the copy keeps
// the occurrence stamped when the call was saved, so the draw key is unchanged.
test('a copy follows a rebind through an alias of the generator', () => {
  const { noiseSeeds, draws } = compile(`${rebind.replace('let a = noise\n', 'let b = noise\nlet a = b\n')}let d = c\nd().write(o0)`)
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('controls keep their own declaration paths', () => {
  // Rebinding with a call still takes a fresh occurrence.
  assert.deepEqual(compile('let a = noise().noise()\nlet c = a()\nlet a = noise()\nlet d = c\nd().write(o0)').noiseSeeds, [[60]])
  // The original let draws its own call.
  assert.deepEqual(compile('let a = noise()\nlet c = a()\nlet a = noise\nlet d = c\nd().write(o0)').noiseSeeds, [[83]])
  // A call of a bare effect rebind is the let's declared element.
  assert.deepEqual(compile('let a = noise\nlet d = a()\nd().write(o0)').noiseSeeds, [[50]])
  // A plain copy of an effect let keeps that effect's draw.
  assert.deepEqual(compile('let a = noise\nlet d = a\nd().write(o0)').noiseSeeds, [[8]])
})

test('calling the saved call or a copy of it stays S001', () => {
  for (const body of [`${rebind}c().write(o0)`, `${rebind}let d = c()\nd().write(o0)`]) {
    assert.throws(() => compile(body), (error) => error.code === 'S001')
  }
})

test('a labelled saved call counts once and copying a saved call takes no occurrence', () => {
  for (const first of ['a(_id: "q")', 'a()']) {
    for (const copy of ['', 'let x = b']) {
      const { noiseSeeds, draws } = compile(`let a = noise().noise()
let b = ${first}
${copy}
let c = a()
let a = noise
let d = c
d().write(o0)`)
      assert.deepEqual(noiseSeeds, [[66]])
      assert.deepEqual(draws, ['let:c/synth.noise@a_2/seed/inherit'])
    }
  }
})
