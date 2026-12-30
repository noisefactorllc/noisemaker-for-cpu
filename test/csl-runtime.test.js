import test from 'node:test'
import assert from 'node:assert/strict'

import { CslRuntime } from '../src/csl/runtime.js'

test('CSL hot helpers avoid per-operation closure and argument-array allocation', () => {
  for (const name of ['unary', 'binary', 'componentWise']) {
    assert.doesNotMatch(CslRuntime.prototype[name].toString(), /=>/, `${name} must not create a local closure`)
  }
  assert.doesNotMatch(CslRuntime.prototype.construct.toString(), /\[a, b, c, d\]/, 'construct must not create an argument array')
})

test('CSL runtime helpers hold their boundary semantics', () => {
  const runtime = new CslRuntime()

  // Integer division truncates toward zero and never returns -0.
  assert.equal(runtime.intDivide(-7, 2), -3)
  assert.equal(runtime.intDivide(7, 2), 3)
  assert.equal(runtime.intDivide(-6, 3), -2)
  assert.ok(!Object.is(runtime.intDivide(-1, 2), -0))

  // Splat and packed constructors, and single-component swizzles returning a scalar.
  assert.deepEqual([...runtime.construct(3, 0.5)], [0.5, 0.5, 0.5])
  assert.deepEqual([...runtime.construct(3, [1, 2], 3)], [1, 2, 3])
  assert.equal(runtime.swizzle([1, 2, 3, 4], 'w'), 4)
  assert.deepEqual([...runtime.swizzle([1, 2, 3, 4], 'bgr')], [3, 2, 1])

  // normalize of a zero vector stays finite.
  assert.deepEqual([...runtime.normalize([0, 0], 2)], [0, 0])

  // Vector/scalar broadcasting, and lexicographic/scalar comparisons returning booleans.
  assert.deepEqual([...runtime.binary('+', [1, 2, 3], 10, 3)], [11, 12, 13])
  assert.equal(runtime.binary('>', 2, 1, 1), true)
  assert.equal(runtime.binary('<', 2, 1, 1), false)

  // copy returns independent storage, so mutation of one does not touch the source.
  const source = runtime.alloc(3)
  source.set([1, 2, 3])
  const copy = runtime.copy(source, 3)
  copy[0] = 9
  assert.equal(source[0], 1)
  assert.deepEqual([...copy], [9, 2, 3])
})
