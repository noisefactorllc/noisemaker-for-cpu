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

test('a copy of a copy reuses the label once, so a second use is S011', () => {
  // `let c = b` copies the same saved element again: the label the let wrote is
  // still one `_id:`, reported at that label as it is for a single copy.
  assert.throws(
    () => compileDsl(source('let a = noise(_id: "k")\nlet b = a\nlet c = b\nb().write(o1)\nc().write(o0)'), registry),
    (error) => error.code === 'S011' && error.line === 3 && error.column === 20,
  )
})

test('a copy in a part keeps its defined label once per instance', () => {
  // The copy keeps the label `a` wrote, so each part instance owns it: one
  // element per instance, no duplicate, and no S011 across instances.
  const compiled = compileDsl(
    source('part p {\n  let a = noise(_id: "k")\n  let b = a\n  b().write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")'),
    registry,
  )
  assert.deepEqual(
    effects(compiled).map((step) => [step._id, step.stateKey, step.params.seed]),
    [['k', 'id_u1/k@synth.noise', 38], ['k', 'id_u2/k@synth.noise', 87]],
  )
  assert.deepEqual(compiled.diagnostics, [])
})

test('a copy keeps the seed it drew when its source is redeclared', () => {
  // `let b = a` captures `a`'s element where the copy is written: the seed the
  // let drew (28 at `_id: "k"`) stays with the copy after `let a` is written
  // again, so the later `b()` does not take `a#2`'s seed.
  const before = compileDsl(source('let a = noise(_id: "k")\nlet b = a\nb().write(o0)'), registry)
  const [captured] = effects(before)
  assert.deepEqual([captured._id, captured.stateKey, captured.params.seed], ['k', 'id_k@synth.noise', 28])

  const after = compileDsl(
    source('let a = noise(_id: "k")\nlet b = a\nlet a = noise(_id: "g")\nb().write(o0)'),
    registry,
  )
  const [later] = effects(after)
  assert.deepEqual([later._id, later.stateKey, later.params.seed], ['k', 'id_k@synth.noise', 28])
  assert.deepEqual(after.diagnostics, [])

  // Control: a label written at the copy call site is drawn where the copy is
  // used, so it keeps 54 before the redeclaration and after it.
  const labelled = (body) => compileDsl(source(body), registry)
  const [controlBefore] = effects(labelled('let a = noise(_id: "k")\nlet b = a\nb(_id: "z").write(o0)'))
  const [controlAfter] = effects(labelled('let a = noise(_id: "k")\nlet b = a\nlet a = noise(_id: "g")\nb(_id: "z").write(o0)'))
  assert.deepEqual([controlBefore._id, controlBefore.params.seed], ['z', 54])
  assert.deepEqual([controlAfter._id, controlAfter.params.seed], ['z', 54])
})

test('a label written in the copy\'s own value survives its source\'s redeclaration', () => {
  // `let b = a(_id: "z")` is a copy that names its element where the copy is
  // written, so the element belongs to `b`'s key and keeps its own seed. The
  // captured value is read on its own first, then the same program with
  // `let a` written again, so each number is asserted separately rather than
  // through a before/after pair that could hide a shared value.
  const withCopy = 'let a = noise(_id: "k")\nlet b = a(_id: "z")\nb().write(o0)'
  const reassigned = 'let a = noise(_id: "k")\nlet b = a(_id: "z")\nlet a = noise(_id: "g")\nb().write(o0)'

  const drawn = (body) => compileDsl(source(body), registry)

  const captured = drawn(withCopy)
  const [beforeCopy] = effects(captured)
  assert.deepEqual([beforeCopy._id, beforeCopy.stateKey], ['z', 'id_z@synth.noise'])
  assert.equal(beforeCopy.params.seed, 78)
  assert.deepEqual(beforeCopy.inheritedSeeds, ['seed'])
  assert.ok(!beforeCopy.idDuplicate)
  assert.deepEqual(captured.diagnostics, [])

  const later = drawn(reassigned)
  const [afterCopy] = effects(later)
  assert.deepEqual([afterCopy._id, afterCopy.stateKey], ['z', 'id_z@synth.noise'])
  // The copy keeps the seed it drew, not `a#2`'s seed for `_id: "g"` (55).
  assert.equal(afterCopy.params.seed, 78)
  assert.deepEqual(afterCopy.inheritedSeeds, ['seed'])
  assert.ok(!afterCopy.idDuplicate)
  assert.deepEqual(later.diagnostics, [])

  // Control: a label of its own, written where the copy is called, is drawn
  // there and is independent of the source's seed both before and after the
  // redeclaration.
  const [controlBefore] = effects(drawn('let a = noise(_id: "k")\nlet b = a(_id: "z")\nb(_id: "y").write(o0)'))
  const [controlAfter] = effects(drawn('let a = noise(_id: "k")\nlet b = a(_id: "z")\nlet a = noise(_id: "g")\nb(_id: "y").write(o0)'))
  assert.deepEqual([controlBefore._id, controlBefore.params.seed], ['y', 37])
  assert.deepEqual([controlAfter._id, controlAfter.params.seed], ['y', 37])
  assert.notEqual(controlBefore.params.seed, beforeCopy.params.seed)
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
