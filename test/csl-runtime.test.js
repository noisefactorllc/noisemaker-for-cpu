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

// Width 1 is the narrowest hole and the easiest to miss: the scalar helpers
// short-circuit on `width === 1` and never reach the pool, so nothing legitimately
// allocates a Float32Array(1). Accepting it left `indices[1]` at NaN after the
// first call, so a later `alloc(1)` handed back the same aliased slot.
test('CSL alloc rejects the unpooled scalar width and leaves no partial counter', () => {
  const runtime = new CslRuntime()
  for (const width of [1, '1', true]) {
    assert.throws(() => runtime.alloc(width), {
      name: 'RangeError',
      message: /must be an integer from 2 to 4/,
    }, `width ${String(width)}`)
  }
  assert.equal(runtime.indices[1], undefined, 'a rejected width must not create a counter')
})

// `alloc` used to index the pool table with the requested width and post-increment
// a counter that only exists for the canonical widths 2/3/4. Any other width read
// `undefined++`, stored NaN as the counter and threw a bare property-access
// TypeError; the NaN counter then aliased every later temporary of that width.
test('CSL alloc rejects a width outside the pooled 2-4 range without poisoning counters', () => {
  const runtime = new CslRuntime()
  for (const width of [0, 5, 8, -2, 2.5, NaN, '3', null, undefined]) {
    assert.throws(() => runtime.alloc(width), {
      name: 'RangeError',
      message: /integer from 2 to 4/,
    }, `width ${String(width)}`)
  }
  // A rejected request leaves the counters untouched at integer values, so the
  // pool keeps handing out fresh, distinct slots and rewinds once per pixel.
  const first = runtime.alloc(2)
  first.set([1, 2])
  assert.deepEqual([...runtime.alloc(2)], [0, 0], 'each vec2 request gets its own slot')
  assert.equal(runtime.indices[2], 2, 'the counter must stay an integer after a rejected width')
  assert.deepEqual([...runtime.alloc(3)], [0, 0, 0])
  runtime.beginPixel()
  assert.equal(runtime.alloc(2), first, 'beginPixel rewinds the counters so the pool is reused')
  assert.deepEqual([...runtime.alloc(4)], [0, 0, 0, 0])
})

// A texel write past the end of the target is dropped by a typed array and a
// negative index becomes a named property, so an out-of-range vector index used
// to read and write nothing at all while the kernel kept returning a color.
test('CSL assignIndex rejects a target that cannot hold the index and keeps in-range writes', () => {
  const runtime = new CslRuntime()
  const target = new Float32Array(4)
  for (const index of [4, -1, 2.5, NaN, '1']) {
    assert.throws(() => runtime.assignIndex(target, index, 1), {
      name: 'RangeError',
      message: /assignIndex index must be an integer/,
    }, `index ${String(index)}`)
  }
  assert.deepEqual([...target], [0, 0, 0, 0], 'a rejected index must not write')
  assert.equal(runtime.assignIndex(target, 3, 0.5), 0.5)
  assert.deepEqual([...target], [0, 0, 0, 0.5])
  assert.throws(() => runtime.assignIndex(null, 0, 1), {
    name: 'TypeError',
    message: /assignIndex needs a vector target/,
  })
  assert.throws(() => runtime.assignIndex({ length: 2 }, 0, 1), {
    name: 'TypeError',
    message: /assignIndex needs a vector target/,
  })
})

// Integer division by zero has no int result. `4 / 0` used to yield Infinity,
// which `float(int)` then handed back to the kernel as an infinite channel.
test('CSL intDivide rejects a zero divisor and keeps truncation toward zero', () => {
  const runtime = new CslRuntime()
  assert.throws(() => runtime.intDivide(4, 0), {
    name: 'RangeError',
    message: /division by zero/,
  })
  assert.throws(() => runtime.intDivide(0, -0), {
    name: 'RangeError',
    message: /division by zero/,
  })
  assert.equal(runtime.intDivide(9, -4), -2)
  assert.equal(runtime.intDivide(-9, -4), 2)
  assert.equal(runtime.intDivide(7, 2), 3)
})
