import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { GlslCpuRuntime } from '../src/csl/glsl-runtime.js'
import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'

const kernelsSource = () => readFile(new URL('../src/effects/generated/canonical-kernels.js', import.meta.url), 'utf8')

// GLSL `vecN == vecN` is one bool (every component equal) and `!=` is one bool
// (any component differs). A component-wise array is always truthy in
// JavaScript, so a compiled kernel must never branch on one.
test('no compiled kernel branches on a component-wise vector comparison', async () => {
  // Elements may index (`color2[0] == 0`), so a `]` only ends the literal before `)`.
  const arrayConditions = (await kernelsSource()).match(/(?:\(new \$runtime\.PooledFloat32Array\(\[(?:[^\]]|\](?!\)))*?[=!]= (?:[^\]]|\](?!\)))*\]\)\) \?|if \(new \$runtime\.PooledFloat32Array\(\[(?:[^\]]|\](?!\)))*?[=!]= )/g) ?? []
  assert.deepEqual(arrayConditions, [])
})

// GLSL ES 3.0 component-wise builtins (round, trunc, tanh, ...) must be typed
// like floor: an untyped `s * round(v)` multiplies a number by an array (NaN).
test('no compiled kernel multiplies a scalar by an untyped vector builtin', async () => {
  const scalarTimesArray = (await kernelsSource()).match(/\b[A-Za-z_$][\w$]* \* \((?:round|roundEven|trunc|tanh|sinh|cosh)\(new /g) ?? []
  assert.deepEqual(scalarTimesArray, [])
})

// Non-default programs captured from the Apple M4/Metal WebGL2 authority. Each
// one exercises a branch the default fixtures never reach: lensDistortion's
// tint, coalesce's color burn and dodge, and colorLab's Bayer dither (vector
// equality, alone and combined with ||), and shapes3d's domain repetition
// (vector round).
test('non-default vector-comparison and round paths match the M4 authority', async () => {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/authority/nondefault-m4.json', import.meta.url), 'utf8'))
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  for (const [name, { program, rgba8 }] of Object.entries(fixture.cases)) {
    const source = name.startsWith('coalesce-') ? program.replace('\n', '\nshaders 1\n') : program
    const actual = renderer.render(source, { width: 8, height: 8, time: 0.25, seed: 1 }).toRgba8()
    let maxError = 0
    for (let index = 0; index < rgba8.length; index += 1) maxError = Math.max(maxError, Math.abs(actual[index] - rgba8[index]))
    assert.ok(maxError <= 2, `${name}: max error ${maxError} exceeds the ±2 contract`)
  }
})

// IEEE semantics at the component level: NaN is unequal to itself and -0
// compares equal to 0. `all`/`any` then fold the component-wise result, so
// NaN reaches a branch as `false` and signed zero does not split an equality.
test('component-wise equal/notEqual follow IEEE NaN and signed-zero rules', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0, 0]) })
  const stdlib = runtime.stdlib
  const vec = (values) => new Float32Array(values)

  assert.deepEqual([...stdlib.equal(vec([NaN, 0, 1]), vec([NaN, 0, 1]))], [0, 1, 1])
  assert.deepEqual([...stdlib.notEqual(vec([NaN]), vec([NaN]))], [1])
  assert.equal(stdlib.all(stdlib.equal(vec([0, 0]), vec([NaN, 0]))), false)
  assert.equal(stdlib.any(stdlib.notEqual(vec([0, 0]), vec([NaN, 0]))), true)

  assert.deepEqual([...stdlib.equal(vec([-0, 1]), vec([0, 1]))], [1, 1])
  assert.deepEqual([...stdlib.notEqual(vec([-0]), vec([0]))], [0])
  assert.equal(stdlib.all(stdlib.equal(vec([-0, -0]), vec([0, 0]))), true)

  assert.equal(stdlib.all(vec([])), true)
  assert.equal(stdlib.any(vec([])), false)
  assert.deepEqual([...stdlib.equal(vec([Infinity]), vec([Infinity]))], [1])
})

// A scalar operand broadcasts across the vector, and the fold-result vector is
// an allocation the caller can read back as 0/1 floats.
test('vector equality broadcasts a scalar operand across components', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0, 0]) })
  const stdlib = runtime.stdlib
  assert.deepEqual([...stdlib.equal(1, new Float32Array([1, 2]))], [1, 0])
  assert.deepEqual([...stdlib.equal(new Float32Array([1, 2]), 2)], [0, 1])
})

// `all`/`any` are the GLSL bool folds: `all(b) == b` and `any(b) == b` for a
// single bool. Returning `true` for `all(false)` inverts a compiled branch,
// because the kernel generator emits `all(equal(...))` for a scalar `==` too.
test('all and any fold a scalar bool identity rather than vacuously', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0, 0]) })
  const stdlib = runtime.stdlib

  assert.equal(stdlib.all(false), false)
  assert.equal(stdlib.any(false), false)
  assert.equal(stdlib.all(true), true)
  assert.equal(stdlib.any(true), true)

  // A scalar comparison yields a bool, so its fold must agree with it.
  assert.equal(stdlib.all(stdlib.equal(1, 2)), false)
  assert.equal(stdlib.all(stdlib.equal(1, 1)), true)
  assert.equal(stdlib.any(stdlib.notEqual(1, 2)), true)
  assert.equal(stdlib.any(stdlib.notEqual(1, 1)), false)
})

// Contract invariants tying the component-wise operators to their folds.
test('component-wise equality is the complement of notEqual under all/any', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0, 0]) })
  const stdlib = runtime.stdlib
  const pairs = [
    [[NaN, 1, -0, Infinity], [NaN, 1, 0, Infinity]],
    [[0, 0, 0, 0], [0, 1, 0, -0]],
    [[-Infinity, NaN, 2, 3], [Infinity, NaN, 2, 4]],
  ]
  for (const [left, right] of pairs) {
    const a = new Float32Array(left)
    const b = new Float32Array(right)
    const equal = stdlib.equal(a, b)
    const notEqual = stdlib.notEqual(a, b)
    assert.deepEqual([...notEqual], [...equal].map((flag) => 1 - flag))
    for (const flag of equal) assert.ok(flag === 0 || flag === 1)
    assert.equal(stdlib.all(equal), !stdlib.any(notEqual))
    assert.equal(stdlib.any(notEqual), !stdlib.all(equal))
  }
})

// Two folds of the same width in one pixel must not share a pooled buffer, and
// writing through one must not corrupt the other.
test('component-wise results of equal width do not alias within a pixel', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0, 0]) })
  const stdlib = runtime.stdlib
  const first = stdlib.equal(new Float32Array([1, 2]), new Float32Array([1, 3]))
  const second = stdlib.equal(new Float32Array([4, 5]), new Float32Array([4, 5]))
  assert.notEqual(first.buffer, second.buffer)
  assert.deepEqual([...first], [1, 0])
  assert.deepEqual([...second], [1, 1])
  first[0] = 1
  assert.deepEqual([...second], [1, 1])
})
