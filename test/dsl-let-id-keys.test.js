// Distinct `_id:` labels on let-bound effect chains keep distinct element state
// keys, and one let-bound labelled effect invoked twice is refused (S011).
import test from 'node:test'
import assert from 'node:assert/strict'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { elementStateKey } from '../src/index.js'

const registry = createDefaultRegistry()
const header = 'search synth, filter, points, render\n'
const compile = (body) => compileDsl(header + body, registry)

const labels = (steps) => steps.filter((step) => step._id !== undefined).map((step) => step._id)

test('let-bound feedback chains with distinct _id labels keep distinct state keys', () => {
  const plan = compile(`let wet = feedback(_id: "fb_wet")
let dry = feedback(_id: "fb_dry", mix: 1 / 2)
noise(seed: 3).wet().write(o0)
noise(seed: 5).dry().write(o1)`)

  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(labels(plan.chains[0].steps), ['fb_wet'])
  assert.deepEqual(labels(plan.chains[1].steps), ['fb_dry'])

  const wet = plan.chains[0].steps[1]
  const dry = plan.chains[1].steps[1]
  assert.equal(wet._id, 'fb_wet')
  assert.equal(dry._id, 'fb_dry')
  assert.equal(wet.stateKey, elementStateKey('fb_wet', 'filter.feedback'))
  assert.equal(dry.stateKey, elementStateKey('fb_dry', 'filter.feedback'))
  assert.equal(wet.stateKey, 'id_fb_wet@filter.feedback')
  assert.equal(dry.stateKey, 'id_fb_dry@filter.feedback')
  assert.notEqual(wet.stateKey, dry.stateKey)
  assert.equal(wet.idDuplicate, undefined)
  assert.equal(dry.idDuplicate, undefined)

  // The distinct keys reach the runtime's per-step scope with the same labels.
  assert.equal(plan.stepStateKeys[wet.stepIndex].key, wet.stateKey)
  assert.equal(plan.stepStateKeys[dry.stepIndex].key, dry.stateKey)

  assert.deepEqual(Object.keys(plan.elementKeys), ['fb_wet', 'fb_dry'])
  assert.equal(plan.elementKeys.fb_wet.op, 'filter.feedback')
  assert.equal(plan.elementKeys.fb_wet.key, wet.stateKey)
  assert.equal(plan.elementKeys.fb_dry.op, 'filter.feedback')
  assert.equal(plan.elementKeys.fb_dry.key, dry.stateKey)
})

test('let-bound pointsEmit chains with distinct _id labels never share agent state', () => {
  const plan = compile(`let first = pointsEmit(_id: "emit_first", stateSize: x64)
let second = pointsEmit(_id: "emit_second", stateSize: x64)
noise(seed: 3).first().pointsRender().write(o0)
noise(seed: 5).second().pointsRender().write(o1)`)

  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(plan.chains.map(({ steps }) => labels(steps)), [['emit_first'], ['emit_second']])

  const first = plan.chains[0].steps.find((step) => step._id === 'emit_first')
  const second = plan.chains[1].steps.find((step) => step._id === 'emit_second')
  assert.equal(`${first.definition.namespace}.${first.definition.func}`, 'render.pointsEmit')
  assert.equal(`${second.definition.namespace}.${second.definition.func}`, 'render.pointsEmit')
  assert.equal(first.stateKey, 'id_emit_first@render.pointsEmit')
  assert.equal(second.stateKey, 'id_emit_second@render.pointsEmit')
  assert.notEqual(first.stateKey, second.stateKey)

  const owned = (plan, id) => plan.elementKeys[id].state
  assert.deepEqual(owned(plan, 'emit_first'), {
    global_xyz: 'global_xyz_id_emit_first@render.pointsEmit',
    global_vel: 'global_vel_id_emit_first@render.pointsEmit',
    global_rgba: 'global_rgba_id_emit_first@render.pointsEmit',
  })
  assert.deepEqual(owned(plan, 'emit_second'), {
    global_xyz: 'global_xyz_id_emit_second@render.pointsEmit',
    global_vel: 'global_vel_id_emit_second@render.pointsEmit',
    global_rgba: 'global_rgba_id_emit_second@render.pointsEmit',
  })
  for (const name of ['global_xyz', 'global_vel', 'global_rgba']) {
    assert.notEqual(owned(plan, 'emit_first')[name], owned(plan, 'emit_second')[name], name)
  }
  for (const step of plan.chains.flatMap(({ steps }) => steps)) {
    if (step._id !== undefined) assert.equal(step.idDuplicate, undefined, step._id)
  }
})

test('an unlabelled let-bound effect keeps positional keys, so labels stay unique against it', () => {
  const plan = compile('let plain = feedback()\nnoise(seed: 3).plain().feedback(_id: "fb_labelled").write(o0)')
  assert.deepEqual(plan.diagnostics, [])
  assert.equal(plan.chains[0].steps[1].stateKey, undefined)
  assert.equal(plan.chains[0].steps[2]._id, 'fb_labelled')
  assert.equal(plan.chains[0].steps[2].stateKey, 'id_fb_labelled@filter.feedback')
  assert.notEqual(plan.chains[0].steps[2].stateKey, plan.stepStateKeys[1].key)
})

test('one let-bound labelled effect invoked twice is refused with S011 at the let id', () => {
  for (const [binding, calls] of [
    ['let f = feedback(_id: "fb")', ['noise(seed: 3).f().write(o0)', 'noise(seed: 5).f().write(o1)']],
    ['let e = pointsEmit(_id: "emit", stateSize: x64)', ['noise(seed: 3).e().write(o0)', 'noise(seed: 5).e().write(o1)']],
  ]) {
    assert.throws(() => compile([binding, ...calls].join('\n')), (error) => {
      assert.equal(error.name, 'DslError')
      assert.equal(error.code, 'S011')
      assert.match(error.message, /_id: "(fb|emit)" is in a 'let' value used more than once, so its uses would share one id/)
      // S011 reports the original `_id:` value in the let, not the second use.
      assert.equal(error.line, 2)
      assert.equal(error.column, binding.search(/_id: "/) + 6)
      return true
    }, binding)
  }
})

// A second element claiming a settled duplicate `_id:` (S010) keeps its
// positional key and must not add or overwrite an `elementKeys` entry: the
// first occurrence owns the label, and the duplicate is a different instance
// drawing under a different state key. The first occurrence keeps its params.
test('a duplicate _id falls back to its positional key and claims no element entry', () => {
  const plan = compile(`noise(seed: 1).feedback(_id: "a", mix: 1 / 4).write(o0)
noise(seed: 2).feedback(_id: "a").write(o1)`)

  assert.deepEqual(plan.diagnostics.map(({ code }) => code), ['S010'])
  const [first, second] = plan.chains.map(({ steps }) => steps[1])
  assert.equal(first._id, 'a')
  assert.equal(first.idDuplicate, undefined)
  assert.equal(first.stateKey, 'id_a@filter.feedback')
  assert.equal(first.params.mix, 0.25)

  assert.equal(second._id, 'a')
  assert.equal(second.idDuplicate, true)
  // The duplicate falls back to the key every unlabelled step of its position
  // would take, rather than sharing the labelled key of the first occurrence.
  assert.equal(second.stateKey, undefined)
  assert.notEqual(plan.stepStateKeys[second.stepIndex].key, first.stateKey)
  assert.equal(plan.stepStateKeys[second.stepIndex].key, `node_${second.stepIndex}`)
  assert.equal(plan.stepStateKeys[second.stepIndex].op, 'filter.feedback')

  // One entry, owned by the first occurrence, and no leaked `'`-primed copy.
  assert.deepEqual(Object.keys(plan.elementKeys), ['a'])
  assert.deepEqual(plan.elementKeys.a, { op: 'filter.feedback', key: 'id_a@filter.feedback' })
})

// `_id:` values are letter-initial names, so they can collide with names
// inherited from `Object.prototype` but never with the `__proto__` accessor.
// Each must still be an own key with its own record, and building `elementKeys`
// must not mutate the map's prototype.
test('_id values that shadow Object.prototype members stay own keys', () => {
  for (const id of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype']) {
    const plan = compile(`noise(seed: 1).feedback(_id: "${id}").write(o0)`)
    assert.deepEqual(plan.diagnostics, [], id)
    assert.deepEqual(Object.keys(plan.elementKeys), [id], id)
    assert.equal(Object.hasOwn(plan.elementKeys, id), true, id)
    assert.deepEqual(plan.elementKeys[id], { op: 'filter.feedback', key: `id_${id}@filter.feedback` }, id)
    assert.equal(plan.chains[0].steps[1].stateKey, `id_${id}@filter.feedback`, id)
    assert.equal(Object.getPrototypeOf(plan.elementKeys), Object.prototype, id)
  }

  // `__proto__` is rejected by the `_id:` literal rule before any key is built.
  assert.throws(
    () => compile(`noise(seed: 1).feedback(_id: "__proto__").write(o0)`),
    (error) => error.code === 'S001' && error.message.includes('_id:'),
  )
})

// Inside parts an `_id:` joins its enclosing `use` key names outermost first, so
// nested uses keep separate instances even for the same let-scoped label.
test('a nested part _id identity joins every enclosing use key name in order', () => {
  const plan = compile(`part inner {
  let f = feedback(_id: "a")
  noise(seed: 1).f()
}
part outer {
  use(inner, _id: "in1")
}
use(outer, _id: "out1").write(o1)`)
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(Object.keys(plan.elementKeys), ['out1/in1/a'])
  assert.deepEqual(plan.elementKeys['out1/in1/a'], {
    op: 'filter.feedback',
    key: 'id_out1/in1/a@filter.feedback',
  })
  const labelled = plan.chains.flatMap(({ steps }) => steps).filter((step) => step._id !== undefined)
  assert.deepEqual(labelled.map((step) => [step.idScope, step._id]), [['out1/in1', 'a']])
  assert.equal(plan.stepStateKeys[labelled[0].stepIndex].key, 'id_out1/in1/a@filter.feedback')
})

test('the same let-bound labelled effect invoked once still compiles to its labelled key', () => {
  const plan = compile('let f = feedback(_id: "fb_once")\nnoise(seed: 3).f().write(o0)')
  assert.deepEqual(plan.diagnostics, [])
  assert.equal(plan.chains[0].steps[1].stateKey, 'id_fb_once@filter.feedback')
  assert.deepEqual(plan.elementKeys, { fb_once: { op: 'filter.feedback', key: 'id_fb_once@filter.feedback' } })
})
