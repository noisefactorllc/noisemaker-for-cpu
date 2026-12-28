import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// The 2.x call contract (upstream parseCall `allowMixed = true`): positional
// arguments fill the parameters no keyword claimed, in declaration order, and a
// keyword keeps its slot wherever it is written. `noise` declares
// type, octaves, scaleX, scaleY, seed, ...; `posterize` declares
// levels, gamma, antialias; `invert` declares mode.

const registry = createDefaultRegistry()

function compile(call, search = 'synth, filter, mixer') {
  return compileDsl(`search ${search}\n${call}.write(o0)\nrender(o0)\n`, registry)
}

function effectParams(call, search) {
  return compile(call, search).chains[0].steps.filter((step) => step.kind === 'effect')[0].params
}

function errorOf(call, search) {
  try {
    compile(call, search)
  } catch (error) {
    return error
  }
  assert.fail(`${call} did not throw`)
}

test('positionals bind sequentially to the remaining unbound parameters', () => {
  const step = compile('noise(2, octaves: 6, 3)').chains[0].steps[0]
  assert.equal(step.params.type, 2)
  assert.equal(step.params.octaves, 6)
  assert.equal(step.params.scaleX, 3, 'the second positional skips the claimed octaves slot')
  assert.equal(step.params.scaleY, 75, 'no later slot is filled')
  assert.deepEqual([...step.explicitParams], ['type', 'octaves', 'scaleX'])
})

test('keyword placement does not change where positionals bind', () => {
  const head = effectParams('noise(octaves: 6, 2, 3)')
  assert.equal(head.type, 2)
  assert.equal(head.octaves, 6)
  assert.equal(head.scaleX, 3)
  // A keyword written before any positional still claims only its own slot.
  const sol = effectParams('solid(alpha: 0.25, #ff0000)', 'synth')
  assert.deepEqual(sol.color, [1, 0, 0])
  assert.equal(sol.alpha, 0.25)
})

test('a keyword wins its slot and displaces a conflicting positional', () => {
  const first = effectParams('noise(5, type: 9)')
  assert.equal(first.type, 9, 'the keyword overrides the slot it names')
  assert.equal(first.octaves, 5, 'the positional takes the next unbound slot')
  assert.equal(first.scaleX, 75)
  const last = effectParams('noise(type: 9, 5)')
  assert.equal(last.type, 9)
  assert.equal(last.octaves, 5)
})

test('a repeated keyword keeps its last value and consumes one slot', () => {
  const params = effectParams('noise(2, seed: 3, seed: 7, 4)')
  assert.equal(params.seed, 7)
  assert.equal(params.type, 2)
  assert.equal(params.octaves, 4, 'the duplicate keyword still claims only seed')
})

test('mixed binding works after a dot, including mid-list keywords', () => {
  const a = compile('noise(seed: 1).posterize(4, gamma: 2)').chains[0].steps[1].params
  assert.deepEqual(a, { levels: 4, gamma: 2, antialias: true })
  const b = compile('noise(seed: 1).posterize(gamma: 2, 4)').chains[0].steps[1].params
  assert.deepEqual(b, { levels: 4, gamma: 2, antialias: true })
  const c = compile('noise(seed: 1).posterize(4, gamma: 2, antialias: false)')
    .chains[0].steps[1].params
  assert.deepEqual(c, { levels: 4, gamma: 2, antialias: false })
  const threshold = compile('noise(seed: 1).threshold(0.2, sharpness: 0.9)').chains[0].steps[1].params
  assert.deepEqual(threshold, { level: 0.2, sharpness: 0.9 })
})

test('a claimed keyword stays claimed inside a partial call site', () => {
  const params = effectParams('let a = noise(1, seed: 2)\na(3, octaves: 5)')
  assert.equal(params.type, 1, 'the saved positional keeps the first slot')
  assert.equal(params.octaves, 5)
  assert.equal(params.scaleX, 3, 'the call-site positional fills the next free slot')
  assert.equal(params.seed, 2)
})

test('unknown parameter keywords are rejected at the head and after a dot', () => {
  const head = errorOf('noise(1, nope: 3)')
  assert.equal(head.code, 'S001')
  assert.match(head.message, /Unknown parameter "nope" for synth\/noise/)
  assert.match(head.message, /accepted: type, octaves/)
  const tail = errorOf('noise(seed: 1).posterize(nope: 3)')
  assert.equal(tail.code, 'S001')
  assert.match(tail.message, /Unknown parameter "nope" for filter\/posterize/)
})

test('a positional beyond the parameter list is refused, mixed or not', () => {
  const plain = errorOf('noise(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14)')
  assert.equal(plain.code, 'S009')
  assert.match(plain.message, /Too many positional arguments for noise\(\): 'noise' takes 13/)
  const mixed = errorOf('noise(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, seed: 4)')
  assert.equal(mixed.code, 'S009', 'a keyword cannot make room for a surplus positional')
  const single = errorOf('noise(seed: 1).invert(0, mode: 1)')
  assert.equal(single.code, 'S009')
  assert.match(single.message, /takes 1/)
})

test('non-vacuity: binding order is observable and defaults are not mistaken for bindings', () => {
  const pure = effectParams('noise(3, 5)')
  assert.equal(pure.type, 3)
  assert.equal(pure.octaves, 5, 'plain positionals bind starting at the first slot')
  assert.equal(pure.scaleX, 75, 'the third slot stays at its default')
  // One positional before a claimed octaves slot must not reach scaleY.
  const shifted = effectParams('noise(3, octaves: 5)')
  assert.equal(shifted.octaves, 5)
  assert.equal(shifted.scaleX, 75)
  assert.equal(shifted.scaleY, 75, 'a claimed slot does not shift the cursor past one free slot')
  const two = effectParams('noise(type: 3, 6, 9)')
  assert.equal(two.type, 3)
  assert.equal(two.octaves, 6)
  assert.equal(two.scaleX, 9, 'the second positional lands two slots in, not on the claimed slot')
})
