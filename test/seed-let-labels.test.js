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

test("calling the let with its own label draws under the let's key with '", () => {
  const compiled = compileDsl(dsl('let a = noise(_id: "k")\na(_id: "k").write(o0)'), registry)
  const [held] = effects(compiled)
  assert.deepEqual([held.params.seed], [87])
  assert.equal(held._id, 'k')
  assert.deepEqual(held.inheritedSeeds, ['seed'])
})
