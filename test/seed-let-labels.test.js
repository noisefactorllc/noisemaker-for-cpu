// Seed inheritance when a let's label for an element is also a program-level
// label. The let's element draws under the let's key, so it inherits a seed
// drawn from `let:a/synth.noise@k`; the program element at the same `_id:`
// draws under `synth.noise@k` and inherits separately. Calling the let with its
// own `_id:` again takes the `'` suffix, as upstream's letKeyName does, so the
// element draws under `let:a/synth.noise@k'`.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

// The effect elements of the first chain, in plan order.
function effects(compiled) {
  return compiled.chains[0].steps.filter((step) => step.kind === 'effect')
}

const dsl = (body) => `search synth\nseed 7\n${body}`

test('a let label and a program label draw their seeds apart', () => {
  const compiled = compileDsl(dsl('let a = noise(_id: "k")\na().noise(_id: "k").write(o0)'), registry)
  const [held, program] = effects(compiled)
  assert.deepEqual([held.params.seed, program.params.seed], [28, 77])
  // Reserving the two names draws two seeds; a shared name would collapse them.
  assert.notEqual(held.params.seed, program.params.seed)
  // Both labels are the `_id:` written, so the seeds come from the keys alone.
  assert.deepEqual([held._id, program._id], ['k', 'k'])
  assert.deepEqual(held.inheritedSeeds, ['seed'])
  assert.deepEqual(program.inheritedSeeds, ['seed'])
})

test('binding a partial to another keeps its identity and inherited seed', () => {
  // `b` is `a`'s element at `q`, so it draws where `a` would have drawn `q`.
  const nested = compileDsl(dsl('let a = noise()\nlet b = a(_id: "q")\nb().write(o0)'), registry)
  const [held] = effects(nested)
  assert.equal(held._id, 'q')
  assert.equal(held.stateKey, 'id_q@synth.noise')
  assert.deepEqual([held.params.seed], [88])
  assert.deepEqual(held.inheritedSeeds, ['seed'])
  // Bound without an `_id:`, the element has no identity and no state key.
  const plain = compileDsl(dsl('let a = noise()\nlet b = a()\nb().write(o0)'), registry)
  const [unheld] = effects(plain)
  assert.equal(unheld._id, undefined)
  assert.equal(unheld.stateKey, undefined)
  assert.deepEqual([unheld.params.seed], [22])
  assert.deepEqual(unheld.inheritedSeeds, ['seed'])
})

test("calling the let with its own label draws under the let's key with '", () => {
  const compiled = compileDsl(dsl('let a = noise(_id: "k")\na(_id: "k").write(o0)'), registry)
  const [held] = effects(compiled)
  assert.deepEqual([held.params.seed], [87])
  assert.equal(held._id, 'k')
  assert.deepEqual(held.inheritedSeeds, ['seed'])
})
