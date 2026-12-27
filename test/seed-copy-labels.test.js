// A `let b = a` copy reaches the element `a` names: the `_id:` written in the
// let's value, its state key and its seeded draws. Using the saved element and
// the copy without a new label would put one `_id:` on two elements, so it is
// S011 at that label. A label written where the copy is called names an element
// of its own, with its own key and seed, and a second use of it is S010.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()
const source = (body) => `search synth\nseed 7\n${body}\nrender(o0)`
const effects = (compiled) =>
  compiled.chains.flatMap((chain) => chain.steps.filter((step) => step.kind === 'effect'))

test('a copied call keeps the label, state key and seed the let drew', () => {
  const compiled = compileDsl(source('let a = noise(_id: "k")\nlet b = a\nb().write(o0)'), registry)
  const [copied] = effects(compiled)
  assert.equal(copied._id, 'k')
  assert.equal(copied.stateKey, 'id_k@synth.noise')
  assert.equal(copied.params.seed, 28)
  assert.deepEqual(copied.inheritedSeeds, ['seed'])
  // One element, so nothing is marked a duplicate.
  assert.ok(!copied.idDuplicate)
  assert.deepEqual(compiled.diagnostics, [])
})

test('using the element and its alias without a new label is S011 at k', () => {
  // The report points at the label the let wrote (line 3, column 20), not at
  // the second use, for a repeated direct call and for a copy.
  const atLabel = (error) => error.code === 'S011' &&
    error.message.endsWith('_id: "k" is in a \'let\' value used more than once, so its uses would share one id') &&
    error.line === 3 && error.column === 20
  assert.throws(
    () => compileDsl(source('let a = noise(_id: "k")\na().write(o1)\na().write(o0)'), registry),
    atLabel,
  )
  assert.throws(
    () => compileDsl(source('let a = noise(_id: "k")\nlet b = a\na().write(o1)\nb().write(o0)'), registry),
    atLabel,
  )
})

test('a label written at the copy call site makes a distinct element', () => {
  const compiled = compileDsl(source('let a = noise()\nlet b = a\nb(_id: "z").write(o0)'), registry)
  const [labelled] = effects(compiled)
  assert.equal(labelled._id, 'z')
  assert.equal(labelled.stateKey, 'id_z@synth.noise')
  assert.equal(labelled.params.seed, 54)
  assert.deepEqual(labelled.inheritedSeeds, ['seed'])
  assert.deepEqual(compiled.diagnostics, [])

  // The saved element and the differently labelled copy are two elements.
  const both = compileDsl(source('let a = noise(_id: "k")\nlet b = a\na().write(o1)\nb(_id: "z").write(o0)'), registry)
  assert.deepEqual(
    effects(both).map((step) => [step._id, step.stateKey, step.params.seed]),
    [['k', 'id_k@synth.noise', 28], ['z', 'id_z@synth.noise', 54]],
  )
})

test('the duplicate guard applies to a copied call', () => {
  const compiled = compileDsl(
    source('let a = noise()\nlet b = a\nb(_id: "z").write(o0)\nb(_id: "z").write(o1)'),
    registry,
  )
  const [first, second] = effects(compiled)
  assert.deepEqual([first._id, first.stateKey, first.params.seed, first.idDuplicate ?? false], ['z', 'id_z@synth.noise', 54, false])
  assert.deepEqual([second._id, second.stateKey, second.params.seed, second.idDuplicate], ['z', undefined, 96, true])
  assert.deepEqual(compiled.diagnostics.map((entry) => entry.code), ['S010'])
})
