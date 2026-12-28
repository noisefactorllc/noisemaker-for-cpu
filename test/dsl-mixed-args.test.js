import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// CPU 2.x mixed-argument binding, checked against the upstream contract
// (parseCall `allowMixed = true`, then the validator's slot fill):
//   1. a keyword claims its own parameter wherever it is written;
//   2. positionals fill the remaining parameters left to right, in declared
//      order, so a claimed slot is skipped rather than shifted past;
//   3. a keyword written twice binds its last value and still claims one slot;
//   4. the same rules apply after a dot, in a partial call site, and in osc().
// Nothing here is asserted from memory: every expected value below is the
// clamped/defaulted value the compiler reports for the equivalent single-slot
// call, so a regression that shifts the cursor or lets an earlier duplicate win
// changes the observed params.

const registry = createDefaultRegistry()

function plan(body, search = 'synth, filter, mixer') {
  return compileDsl(`search ${search}\nseed 1\n${body}.write(o0)\nrender(o0)\n`, registry)
}

const effects = (body, search) => plan(body, search).chains[0].steps.filter((step) => step.kind === 'effect')
const lastParams = (body, search) => effects(body, search).pop().params

test('positionals fill the slots no keyword claimed, in declaration order', () => {
  // palette declares index, rotation, offset, repeat, alpha.
  const free = lastParams('noise(seed: 1).palette(2, 3)')
  assert.equal(free.index, 2)
  assert.equal(free.rotation, 3)
  assert.equal(free.offset, 0, 'the third slot keeps its default')

  // Claiming offset first: the two positionals take index and rotation,
  // never offset and repeat.
  const claimed = lastParams('noise(seed: 1).palette(2, offset: 5, 3)')
  assert.equal(claimed.index, 2)
  assert.equal(claimed.rotation, 3)
  assert.equal(claimed.offset, 5, 'the keyword keeps the slot it names')
  assert.equal(claimed.repeat, 1)
})

test('a keyword displaces the positional that would have landed on it', () => {
  for (const body of ['noise(seed: 1).palette(2, index: 3)', 'noise(seed: 1).palette(index: 3, 2)']) {
    const params = lastParams(body)
    assert.equal(params.index, 3, `${body}: the keyword wins its slot`)
    assert.equal(params.rotation, 2, `${body}: the positional takes the next free slot`)
  }
})

test('a duplicate keyword binds its last value and still claims one slot', () => {
  for (const body of [
    'noise(seed: 1).palette(2, index: 3, index: 4)',
    'noise(seed: 1).palette(index: 3, 2, index: 4)',
    'noise(seed: 1).palette(index: 3, index: 4, 2)',
  ]) {
    const params = lastParams(body)
    assert.equal(params.index, 4, `${body}: the last index wins`)
    assert.equal(params.rotation, 2, `${body}: both duplicates claim only index`)
    assert.equal(params.offset, 0)
  }
  // Two positionals with a duplicated keyword between them: the keyword still
  // consumes one slot, so the positionals land on index and rotation.
  const spread = lastParams('noise(seed: 1).palette(2, offset: 4, offset: 6, 3)')
  assert.equal(spread.index, 2)
  assert.equal(spread.rotation, 3)
  assert.equal(spread.offset, 6)
})

test('the sequential rule holds for a call written at the head of a chain', () => {
  // noise declares type, octaves, scaleX, ...
  const head = effects('noise(2, octaves: 6, 3)')[0].params
  assert.equal(head.type, 2)
  assert.equal(head.octaves, 6)
  assert.equal(head.scaleX, 3)
  assert.equal(head.scaleY, 75)
})

test('a colour positional and a repeated keyword bind positionally, last-wins', () => {
  const params = lastParams('noise(seed: 1).solid(alpha: 0.25, #ff0000, alpha: 0.5)')
  assert.deepEqual(params.color, [1, 0, 0], 'the splat takes the free colour slot')
  assert.equal(params.alpha, 0.5, 'the duplicate keyword keeps its last value')
})

test('a partial call site merges under the same positional cursor and last-wins rule', () => {
  // The saved call already claimed type and seed.
  const site = lastParams('let p = noise(2, seed: 3)\np(seed: 5, 3)')
  assert.equal(site.type, 2, 'the saved positional keeps the first slot')
  assert.equal(site.octaves, 3, 'the call-site positional fills the next free slot')
  assert.equal(site.seed, 5, 'the call-site keyword overrides the saved one')

  const dupSite = lastParams('let p = noise(2, seed: 3)\np(seed: 3, seed: 5)')
  assert.equal(dupSite.seed, 5, 'a duplicate at the call site keeps its last value')

  const dupSaved = lastParams('let p = noise(2, seed: 5, seed: 3)\np(4)')
  assert.equal(dupSaved.seed, 3, 'a duplicate in the saved call kept its last value')
  assert.equal(dupSaved.octaves, 4)
})

test('osc() fills its own slot order after keywords, and drops surplus positionals', () => {
  const oscOf = (args) => lastParams(`noise(seed: 1).adjust(mode: 1, osc(${args}))`).rotation
  // osc() slots are type, min, max, speed, offset, seed. The leading oscKind
  // member makes the call an oscillator; the positional after it fills the
  // first free slot, so a claimed max leaves min for the positional.
  const claimed = oscOf('sine, max: 0.9, 0.5')
  assert.equal(claimed.type, 'Oscillator')
  assert.equal(claimed.oscType, 0)
  assert.equal(claimed.min, 0.5, 'the positional skips the slot the keyword claimed')
  assert.equal(claimed.max, 0.9, 'the keyword keeps the slot it names')
  assert.equal(claimed.speed, 1, 'a claim does not push the cursor two slots forward')

  assert.equal(oscOf('sine, min: 0.5, 0.9').max, 0.9, 'the positional takes the slot after a claimed min')
  assert.equal(oscOf('sine, min: 0.5, 0.9').min, 0.5)
  assert.equal(oscOf('sine, 0.5, 0.9').min, 0.5, 'positionals alone fill min then max')
  assert.equal(oscOf('sine, 0.5, 0.9').max, 0.9)

  // A duplicate osc() keyword keeps its last value and claims one slot.
  const dup = oscOf('sine, min: 0.2, min: 0.9')
  assert.equal(dup.min, 0.9, 'the last min wins')
  assert.equal(dup.max, 1)

  // Past the sixth slot, extra positionals bind nothing and raise nothing.
  const long = oscOf('sine, 0.2, 0.8, 2, 0.1, 3, 99')
  assert.equal(long.type, 'Oscillator')
  assert.deepEqual([long.min, long.max, long.speed, long.offset, long.seed], [0.2, 0.8, 2, 0.1, 3])
})

test('osc() without a type keyword or oscKind first is not an oscillator (2.x contract)', () => {
  // Upstream transformOscInvocation only treats a call as an oscillator when a
  // type keyword is present, the first positional is an oscKind member, or the
  // call is empty. A numeric-first osc(1, 0, 1) therefore binds nothing and the
  // slot keeps its default with an out-of-range warning, even though 1, 0, 1
  // would otherwise fill type, min, max. Pinned by test/dsl-osc-automation.
  const params = lastParams('noise(seed: 1).adjust(mode: 1, osc(1, 0, 1))')
  assert.equal(typeof params.rotation, 'number')
  assert.notEqual(typeof params.rotation, 'object', 'a numeric-first osc() is not compiled as an Oscillator')
  const plan = compileDsl('search synth, filter, mixer\nseed 1\nnoise(seed: 1).adjust(mode: 1, osc(1, 0, 1)).write(o0)\nrender(o0)\n', registry)
  assert.ok(plan.diagnostics.some((d) => d.code === 'S002'), 'the slot falls back with S002')

  // With an explicit type keyword the same numbers do bind, so the gate is on
  // the leading argument, not on numeric positionals in general.
  const typed = lastParams('noise(seed: 1).adjust(mode: 1, osc(type: 0, 0.5, 0.9))').rotation
  assert.equal(typed.type, 'Oscillator')
  assert.equal(typed.min, 0.5)
  assert.equal(typed.max, 0.9)
})

test('non-vacuity: a shifted cursor is observable, not masked by defaults', () => {
  // If the cursor wrongly skipped a claimed slot, 3 would land on offset.
  const params = lastParams('noise(seed: 1).palette(2, rotation: 0, 3)')
  assert.equal(params.index, 2)
  assert.equal(params.offset, 3, 'the positional skips rotation, the slot the keyword claimed')
  assert.equal(params.repeat, 1, 'a claim does not push the cursor two slots forward')
})
