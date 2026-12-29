// W14: a labelled feedback key is pinned to its `_id:` label, so inserting a
// step (blur(), or a whole `noise().write(o1)` output) ahead of it must not
// move the key, while an unlabelled feedback keeps tracking its node index,
// and a second label keeps an independent state key of its own.
import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl, createDefaultRegistry } from '../src/index.js'

const registry = createDefaultRegistry()
const compile = (body) => compileDsl(`search synth, filter, mixer\n${body}`, registry)

const feedbackSteps = (plan) => Object.entries(plan.stepStateKeys)
  .filter(([, step]) => step.op === 'filter.feedback')
  .map(([index, step]) => [index, step.key])

test('a labelled feedback _id key survives blur() or write() reorder while unlabelled feedback shifts', () => {
  const labelledBase = compile('noise().feedback(_id: "hero").write(o0)\nrender(o0)')
  const unlabelledBase = compile('noise().feedback().write(o0)\nrender(o0)')
  assert.deepEqual(labelledBase.diagnostics, [])
  assert.equal(labelledBase.elementKeys.hero.key, 'id_hero@filter.feedback')
  assert.deepEqual(feedbackSteps(labelledBase), [['1', 'id_hero@filter.feedback']])
  assert.deepEqual(feedbackSteps(unlabelledBase), [['1', 'node_1']])
  assert.equal('elementKeys' in unlabelledBase, false)

  // blur() inserted ahead of the feedback step.
  const blurLabelled = compile('noise().blur().write(o1)\nnoise().feedback(_id: "hero").write(o0)\nrender(o0)')
  const blurUnlabelled = compile('noise().blur().write(o1)\nnoise().feedback().write(o0)\nrender(o0)')
  assert.deepEqual(blurLabelled.diagnostics, [])
  assert.deepEqual(blurUnlabelled.diagnostics, [])
  assert.equal(blurLabelled.elementKeys.hero.key, 'id_hero@filter.feedback')
  assert.deepEqual(feedbackSteps(blurLabelled), [['4', 'id_hero@filter.feedback']])
  assert.deepEqual(feedbackSteps(blurUnlabelled), [['4', 'node_4']])
  assert.equal(blurLabelled.stepStateKeys[4].key, blurLabelled.elementKeys.hero.key)
  assert.notEqual(blurUnlabelled.stepStateKeys[4].key, blurLabelled.stepStateKeys[4].key)
  assert.equal('elementKeys' in blurUnlabelled, false)

  // noise().write(o1) inserted ahead of the feedback step.
  const writeLabelled = compile('noise().write(o1)\nnoise().feedback(_id: "hero").write(o0)\nrender(o0)')
  const writeUnlabelled = compile('noise().write(o1)\nnoise().feedback().write(o0)\nrender(o0)')
  assert.deepEqual(writeLabelled.diagnostics, [])
  assert.deepEqual(writeUnlabelled.diagnostics, [])
  assert.equal(writeLabelled.elementKeys.hero.key, 'id_hero@filter.feedback')
  assert.deepEqual(feedbackSteps(writeLabelled), [['3', 'id_hero@filter.feedback']])
  assert.deepEqual(feedbackSteps(writeUnlabelled), [['3', 'node_3']])
})

test('a second labelled feedback keeps its own independent state key', () => {
  const twoLabels = compile('noise().blur().write(o1)\nnoise().feedback(_id: "hero").write(o0)\nnoise().feedback(_id: "sky").write(o2)\nrender(o0)')
  assert.deepEqual(twoLabels.diagnostics, [])
  assert.deepEqual(feedbackSteps(twoLabels), [['4', 'id_hero@filter.feedback'], ['7', 'id_sky@filter.feedback']])
  assert.equal(twoLabels.elementKeys.hero.key, 'id_hero@filter.feedback')
  assert.equal(twoLabels.elementKeys.sky.key, 'id_sky@filter.feedback')
  assert.notEqual(twoLabels.elementKeys.hero.key, twoLabels.elementKeys.sky.key)
  assert.equal(twoLabels.stepStateKeys[4].key, 'id_hero@filter.feedback')
  assert.equal(twoLabels.stepStateKeys[7].key, 'id_sky@filter.feedback')

  // The two labels stay distinct even when only the second is reordered.
  const swapped = compile('noise().feedback(_id: "hero").write(o0)\nnoise().blur().write(o1)\nnoise().feedback(_id: "sky").write(o2)\nrender(o0)')
  assert.deepEqual(swapped.diagnostics, [])
  assert.equal(swapped.elementKeys.hero.key, 'id_hero@filter.feedback')
  assert.equal(swapped.elementKeys.sky.key, 'id_sky@filter.feedback')
  assert.deepEqual(feedbackSteps(swapped), [['1', 'id_hero@filter.feedback'], ['7', 'id_sky@filter.feedback']])
  assert.equal(swapped.stepStateKeys[1].key, 'id_hero@filter.feedback')
  assert.equal(swapped.stepStateKeys[7].key, 'id_sky@filter.feedback')
})

// A labelled feedback key depends on its `_id:` alone: it survives several
// inserted elements at once, and a `_skip: true` label still owns the key its
// element would take (the flag suppresses the step, not its identity).
test('a labelled feedback keeps its key under multi-step reorder and while skipped', () => {
  const shifted = compile('noise().invert().blur().write(o1)\nnoise().feedback(_id: "hero").write(o0)\nrender(o0)')
  assert.deepEqual(shifted.diagnostics, [])
  assert.equal(shifted.elementKeys.hero.key, 'id_hero@filter.feedback')
  assert.deepEqual(feedbackSteps(shifted), [['5', 'id_hero@filter.feedback']])
  assert.equal(shifted.stepStateKeys[5].key, shifted.elementKeys.hero.key)

  const skipped = compile('noise().blur().write(o1)\nnoise().feedback(_id: "hero", _skip: true).write(o0)\nrender(o0)')
  assert.deepEqual(skipped.diagnostics, [])
  assert.equal(skipped.elementKeys.hero.key, 'id_hero@filter.feedback')
  assert.deepEqual(feedbackSteps(skipped), [['4', 'id_hero@filter.feedback']])
  assert.equal(skipped.stepStateKeys[4].key, skipped.elementKeys.hero.key)
})

// A labelled feedback inside a part takes each use's scope, so two instances
// never share one feedback state key (they would otherwise read one buffer).
test('a part-scoped feedback label keys each use instance apart', () => {
  const plan = compile('part p {\n  noise().feedback(_id: "hero").write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")\nrender(o0)')
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(Object.keys(plan.elementKeys), ['u1/hero', 'u2/hero'])
  assert.deepEqual(feedbackSteps(plan), [['1', 'id_u1/hero@filter.feedback'], ['4', 'id_u2/hero@filter.feedback']])
  assert.notEqual(plan.elementKeys['u1/hero'].key, plan.elementKeys['u2/hero'].key)
})
