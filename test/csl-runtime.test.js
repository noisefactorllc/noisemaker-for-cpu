import test from 'node:test'
import assert from 'node:assert/strict'

import { CslRuntime } from '../src/csl/runtime.js'
import { compileCsl } from '../src/csl/compiler.js'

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

function kernelContext(time, uniforms = {}) {
  return {
    uv: new Float32Array([0.1 * time, 0.7]),
    fragCoord: new Float32Array([time, time]),
    resolution: new Float32Array([2, 3]),
    time,
    seed: time,
    uniforms,
    textures: {},
  }
}

function runInput(compiled, time, uniforms) {
  const out = new Float32Array(4)
  compiled.runPixel(kernelContext(time, uniforms), out)
  return [...out]
}

// One compiled program is reused for every pixel of a frame and every frame of a
// render, so its temporaries are recycled between calls. Every output channel must
// match a program compiled and run in isolation for the same input, and an earlier
// result must not drift when a later pixel runs with different inputs. The inputs
// include the boundaries where a stale pool slot or a leaked uniform mutation would
// first show: NaN, Infinity, -0.5 and a non-finite product.
test('CSL compiled program is deterministic across repeated runs and leaves earlier results intact', () => {
  const source = `
    uniform float amt = 0.5;
    uniform vec4 tint = vec4(1.0);
    const float base = 2.0;
    vec2 scale(vec2 p) { return p * base + amt; }
    vec4 main() {
      vec2 p = vec2(time, amt);
      float scaled = scale(p).x;
      vec2 q = scaled > 0.0 ? p : vec2(0.0);
      vec4 c = vec4(0.0);
      c = tint;
      c.rgb = c.bgr * q.x;
      float acc = 0.0;
      for (int i = 0; i < 3; i++) { acc += q.y; }
      return vec4(c.r, acc, c.b, 1.0);
    }`
  const inputs = [
    [0.25, { amt: 0.25, tint: new Float32Array([1, 2, 3, 4]) }],
    [Number.NaN, { amt: 0.5, tint: new Float32Array([1, 2, 3, 4]) }],
    [Number.POSITIVE_INFINITY, { amt: 0.5, tint: new Float32Array([1, 2, 3, 4]) }],
    [-0.5, { amt: -1, tint: new Float32Array([0, 0, 0, 0]) }],
    [1e12, { amt: 1, tint: new Float32Array([4, 3, 2, 1]) }],
  ]

  const compiled = compileCsl(source, { sourceName: 'repeated' })
  // The first result is written to a buffer that is *kept* and re-read after the
  // later runs, so a run that reused and clobbered that slot would be caught even
  // if every fresh-buffer comparison happened to agree.
  const firstOut = new Float32Array(4)
  compiled.runPixel(kernelContext(inputs[0][0], inputs[0][1]), firstOut)
  const first = [...firstOut]
  const shared = [first, ...inputs.slice(1).map(([time, uniforms]) => runInput(compiled, time, uniforms))]

  for (const [index, [time, uniforms]] of inputs.entries()) {
    const isolated = compileCsl(source, { sourceName: `isolated-${index}` })
    assert.deepEqual(shared[index], runInput(isolated, time, uniforms), `run ${index} must match an isolated execution`)
  }

  const hostTint = new Float32Array([1, 2, 3, 4])
  runInput(compiled, 0.75, { amt: 3, tint: hostTint })
  assert.deepEqual([...hostTint], [1, 2, 3, 4], 'a repeated run must not write through the host uniform buffer')

  assert.deepEqual([...firstOut], first, 'later runs must not overwrite the retained first output buffer')
  assert.deepEqual(runInput(compiled, ...inputs[0]), first, 'the first input must reproduce its original result')
  assert.deepEqual(runInput(compiled, ...inputs[3]), shared[3], 'a middle input must reproduce its result after a replay')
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
