import assert from 'node:assert/strict'
import test from 'node:test'

import { Surface } from '../src/runtime/surface.js'
import { bindCanonicalKernel } from '../src/csl/glsl-kernel.js'
import { GlslCpuRuntime, bindGlslKernel, glslMod, hashUint32, pcg3d, uint32 } from '../src/csl/glsl-runtime.js'
import { canonicalKernelFactories } from '../src/effects/generated/canonical-kernels.js'

test('GLSL scalar semantics preserve signed mod and unsigned overflow', () => {
  assert.equal(glslMod(-1, 3), 2)
  assert.equal(glslMod(7, -3), -2)
  assert.equal(uint32(0xffffffff + 2), 1)
  assert.equal(uint32(-1), 0xffffffff)
  assert.deepEqual(pcg3d([1, 2, 3]), [4204755366, 1223881804, 1500469937])
  assert.equal(hashUint32(0x1234abcd), 737574769)
  assert.equal(new GlslCpuRuntime().stdlib.umul(0xffffffff, 374761393), Math.imul(0xffffffff, 374761393) >>> 0)
  assert.equal(new GlslCpuRuntime().stdlib.float(0xffffffff), 4294967296)
})

test('pooled vector and matrix helpers implement GLSL component operations', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.25, 0.75]) })

  assert.deepEqual([...runtime.stdlib.mod(new Float32Array([-1, 7]), 3)], [2, 1])
  assert.deepEqual([...runtime.stdlib.mix(new Float32Array([0, 2]), new Float32Array([2, 4]), 0.25)], [0.5, 2.5])
  assert.equal(runtime.stdlib.dot(new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6])), 32)
  assert.deepEqual(
    [...runtime.stdlib.cross(new Float32Array([1, 0, 0]), new Float32Array([0, 1, 0]))],
    [0, 0, 1],
  )
  assert.deepEqual([...runtime.stdlib.ivec2(1.9, -2.9)], [1, -2])
  assert.deepEqual(
    [...runtime.stdlib.matrixMult(new Float32Array([1, 0, 0, 1]), new Float32Array([3, 4]))],
    [3, 4],
  )
})

test('pooled float initializers preserve the bits written by Float32Array.set', () => {
  const runtime = new GlslCpuRuntime()
  const context = { fragCoord: [0.5, 0.5], uv: [0.25, 0.75] }
  const nanBits = new DataView(new ArrayBuffer(8))
  const nanWithPayload = (bits) => {
    nanBits.setBigUint64(0, bits)
    return nanBits.getFloat64(0)
  }
  const positiveNaN = nanWithPayload(0x7ff8123456789abcn)
  const negativeNaN = nanWithPayload(0xfff8fedcba987654n)
  const sparse = new Array(4)
  sparse[0] = -0
  sparse[1] = positiveNaN
  sparse[3] = negativeNaN
  const typed = new Float32Array(Uint32Array.of(0x80000000, 0x7fc01234, 0xffc05678, 0x3f800000).buffer)

  for (const initializer of [[], [1 / 3], [-0, positiveNaN], [negativeNaN, 1, 2], sparse, [...sparse, 5], typed]) {
    const expected = new Float32Array(initializer.length)
    expected.set(initializer)
    runtime.beginPixel(context)
    const reused = runtime.alloc(initializer.length)
    reused.fill(17)
    runtime.beginPixel(context)
    const actual = new runtime.PooledFloat32Array(initializer)
    assert.equal(actual, reused)
    assert.deepEqual(new Uint32Array(actual.buffer), new Uint32Array(expected.buffer))
  }
})

test('pooled allocations longer than the counter table stay distinct per length', () => {
  // GLSL array parameters (`float[N]` uniforms) reach `alloc` through
  // `$runtime.copy`, with N outside the 0..16 vector/matrix widths. Indexing
  // past the end of the 17-slot counter table returned `undefined`, so the
  // per-length index stayed NaN and every buffer of that length aliased.
  const runtime = new GlslCpuRuntime()
  const context = { fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.25, 0.75]) }
  for (const length of [17, 18, 20, 24, 39]) {
    runtime.beginPixel(context)
    const first = runtime.alloc(length)
    const second = runtime.alloc(length)
    assert.notEqual(first, second, `length ${length} must not alias within a pixel`)
    first[0] = 7
    assert.equal(second[0], 0, `length ${length} must not leak values between temporaries`)

    const copies = runtime.copy(new Float32Array(Array.from({ length }, (_, index) => index)))
    const other = runtime.copy(new Float32Array(Array.from({ length }, (_, index) => 100 + index)))
    assert.notEqual(copies, other, `length ${length} copies must not alias`)
    assert.equal(copies[0], 0)
    assert.equal(other[0], 100)
    assert.equal(copies[length - 1], length - 1)

    runtime.beginPixel(context)
    assert.equal(runtime.alloc(length), first, `length ${length} must still reuse its pool across pixels`)
  }
})

test('widening the counter table twice keeps the already-widened slots', () => {
  // The first allocation beyond 16 grows the 17-slot table; a later, longer
  // allocation grows it a second time. Replacing the table without copying the
  // counters from the first growth resets every slot between 17 and the new
  // capacity to 0, so the next allocation of that length aliases the buffer
  // still live in the pixel.
  const runtime = new GlslCpuRuntime()
  const context = { fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.25, 0.75]) }
  runtime.beginPixel(context)
  const first = runtime.alloc(20)
  const second = runtime.alloc(20)
  assert.notEqual(first, second)
  assert.ok(runtime.indices.length > 20, 'the first growth must already widen the table')

  runtime.alloc(200)
  assert.ok(runtime.indices.length > 200, 'the second growth must widen the table again')

  const third = runtime.alloc(20)
  assert.notEqual(third, first, 'a counter lost by the second growth aliases the first buffer')
  assert.notEqual(third, second, 'a counter lost by the second growth aliases the second buffer')
  first[0] = 7
  assert.equal(third[0], 0, 'a counter lost by the second growth leaks values between temporaries')

  runtime.beginPixel(context)
  assert.equal(runtime.alloc(20), first, 'length 20 must still reuse its pool across pixels')
  assert.equal(runtime.alloc(20), second)
  assert.equal(runtime.alloc(20), third)
})

test('integer constructors and PCG registers reuse pools across pixels', () => {
  const runtime = new GlslCpuRuntime()
  const context = { fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.5, 0.5]) }
  const factoryBoundConstant = runtime.stdlib.ivec2(41, 42)
  runtime.beginPixel(context)
  const firstUnsigned = runtime.stdlib.uvec3(1, 2, 3)
  const firstSigned = runtime.stdlib.ivec2(-1, 2)
  const firstPcg = runtime.stdlib.pcg3d(firstUnsigned)
  assert.ok(Array.isArray(firstUnsigned))
  assert.ok(firstSigned instanceof Int32Array)
  assert.ok(Array.isArray(firstPcg))
  assert.deepEqual([...factoryBoundConstant], [41, 42])
  assert.notEqual(firstSigned, factoryBoundConstant)
  assert.notEqual(runtime.stdlib.uvec3(4, 5, 6), firstUnsigned)

  runtime.beginPixel(context)
  assert.equal(runtime.stdlib.uvec3(7, 8, 9), firstUnsigned)
  assert.equal(runtime.stdlib.ivec2(3, 4), firstSigned)
  assert.equal(runtime.stdlib.pcg3d(firstUnsigned), firstPcg)
})

test('integer constructors broadcast one scalar and fill components left to right', () => {
  const { ivec2, ivec3, ivec4, uvec2, uvec3, uvec4 } = new GlslCpuRuntime().stdlib
  const floats = new Float32Array([1.5, -2.25, 3000, 65536.7])
  assert.deepEqual([...ivec4(floats)], [1, -2, 3000, 65536])
  assert.deepEqual([...uvec4(floats)], [1, 4294967294, 3000, 65536])
  assert.deepEqual([...uvec3(uvec2(7, 9), 5)], [7, 9, 5])
  assert.deepEqual([...uvec4(uvec2(1, 2), uvec2(3, 4))], [1, 2, 3, 4])
  assert.deepEqual([...ivec3(ivec2(-4, 5))], [-4, 5, 0])
  assert.deepEqual([...ivec2(ivec4(6, 7, 8, 9))], [6, 7])
  assert.deepEqual([...ivec2(3.9)], [3, 3])
  assert.deepEqual([...uvec3(-1)], [4294967295, 4294967295, 4294967295])
  assert.deepEqual([...uvec3()], [0, 0, 0])
})

test('full-width integer vector casts match generic constructors at numeric boundaries', () => {
  const { stdlib } = new GlslCpuRuntime()
  const fixtures = [
    {
      Type: Float32Array,
      values: [NaN, Infinity, -Infinity, 0, -0, 1.9, -2.9, 2147483647, 2147483648, -2147483648, -2147483904],
      signed: [0, 0, 0, 0, 0, 1, -2, -2147483648, -2147483648, -2147483648, 2147483392],
      unsigned: [0, 0, 0, 0, 0, 1, 4294967294, 2147483648, 2147483648, 2147483648, 2147483392],
    },
    {
      Type: Int32Array,
      values: [0, -0, 1, -1, 2147483647, -2147483648],
      signed: [0, 0, 1, -1, 2147483647, -2147483648],
      unsigned: [0, 0, 1, 4294967295, 2147483647, 2147483648],
    },
  ]

  for (const { Type, values, signed, unsigned } of fixtures) {
    for (const width of [2, 3, 4]) {
      for (const [prefix, results] of [['ivec', signed], ['uvec', unsigned]]) {
        const construct = stdlib[`${prefix}${width}`]
        for (let start = 0; start < values.length; start += 1) {
          const indices = Array.from({ length: width }, (_, lane) => (start + lane) % values.length)
          const input = new Type(indices.map((index) => values[index]))
          const expected = indices.map((index) => results[index])
          const backing = new Type([123, ...input, 456])
          for (const vector of [input, backing.subarray(1, width + 1)]) {
            const label = `${prefix}${width} ${Type.name} start=${start} offset=${vector.byteOffset}`
            const actual = construct(vector)
            assert.ok(prefix === 'ivec' ? actual instanceof Int32Array : Array.isArray(actual), label)
            assert.deepEqual([...actual], expected, label)
            assert.deepEqual([...construct([...vector])], expected, `${label} generic array`)
            for (const extra of [0, null]) {
              assert.deepEqual([...construct(vector, extra)], expected, `${label} extra=${extra}`)
            }
          }
        }
      }
    }
  }
})

test('integer vector casts preserve typed array length and extra argument semantics', () => {
  const { stdlib } = new GlslCpuRuntime()
  for (const Type of [Float32Array, Int32Array]) {
    for (const width of [2, 3, 4]) {
      for (const [prefix, converted, tail] of [
        ['ivec', [1, -2, 3, -4, 5], -7],
        ['uvec', [1, 4294967294, 3, 4294967292, 5], 4294967289],
      ]) {
        const construct = stdlib[`${prefix}${width}`]
        for (const length of [0, width - 1, width + 1]) {
          const input = new Type([1, -2, 3, -4, 5].slice(0, length))
          for (const [extra, convertedExtra] of [[undefined, 0], [0, 0], [null, 0], [-7, tail]]) {
            const expected = converted.slice(0, length)
            if (expected.length < width) expected.push(convertedExtra)
            while (expected.length < width) expected.push(0)
            expected.length = width
            const label = `${prefix}${width} ${Type.name} length=${length} extra=${extra}`
            assert.deepEqual([...construct(input, extra)], expected, label)
            assert.deepEqual([...construct([...input], extra)], expected, `${label} generic array`)
          }
        }
      }
    }
  }
})

test('GLSL array parameter copies preserve vector rows and isolate mutations', () => {
  const runtime = new GlslCpuRuntime()
  const palette = [new Float32Array([0, 0, 0]), new Float32Array([1, 0.5, 1])]
  const copied = runtime.copy(palette)
  assert.ok(Array.isArray(copied))
  assert.deepEqual(copied, palette)
  copied[0][0] = 0.75
  copied[1][1] = 0.25
  assert.deepEqual([...palette[0]], [0, 0, 0])
  assert.deepEqual([...palette[1]], [1, 0.5, 1])
  assert.deepEqual([...runtime.copy(new Float32Array([1, 2, 3]))], [1, 2, 3])
})

test('generated kernels lower GLSL decimal literals to float32 constants', () => {
  const source = canonicalKernelFactories['filter/stipple:stipple'].toString()
  assert.match(source, /0\.9700000286102295/)
  assert.doesNotMatch(source, /\[0\.97, 0\.97, 0\.97\]/)
  assert.match(source, /new \$runtime\.PooledFloat32Array\(\[0\.9700000286102295, 0\.9700000286102295, 0\.9700000286102295\]\)/)
})

test('snow hashes the folded cell and the exact float32 phase bits', () => {
  const source = canonicalKernelFactories['filter/snow:snow'].toString()
  assert.match(source, /nm_hash_to_unorm\(nm_pcg3d\(folded\)\[0\]\)/)
  assert.match(source, /var scaled_time = cpu_float\(/)
  assert.match(source, /var z_base = cpu_float\(cos\(angle\) \* speed\)/)
  assert.match(source, /floatBitsToUint\(z_base \+ seed\[2\]\)/)
})

test('texture helpers use canonical nearest surfaces and linear external sampling', () => {
  const surface = new Surface(2, 2, new Float32Array([
    1, 0, 0, 1, 0, 1, 0, 1,
    0, 0, 1, 1, 1, 1, 1, 1,
  ]))
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.25, 0.25]) })

  assert.deepEqual([...runtime.stdlib.textureSize(surface, 0)], [2, 2])
  assert.deepEqual([...runtime.stdlib.texelFetch(surface, new Int32Array([1, 0]), 0)], [1, 1, 1, 1])
  assert.deepEqual([...runtime.stdlib.texture(surface, new Float32Array([0.25, 0.25]))], [0, 0, 1, 1])
  assert.deepEqual([...runtime.stdlib.texture(surface, new Float32Array([0.5, 0.5]))], [0, 1, 0, 1])
  assert.deepEqual([...runtime.stdlib.texture(surface, new Float32Array([0.25, 0.75]))], [1, 0, 0, 1])
  assert.deepEqual(
    [...runtime.stdlib.texture({ ...surface, filter: 'linear' }, new Float32Array([0.5, 0.5]))],
    [0.5, 0.5, 0.5, 1],
  )
})

test('derivative compatibility returns typed finite footprints for vector expressions', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({
    fragCoord: new Float32Array([0.5, 0.5]),
    uv: new Float32Array([0.125, 0.25]),
    resolution: new Float32Array([8, 4]),
  })
  assert.deepEqual([...runtime.stdlib.dFdx(new Float32Array([0.1, 0.2]))], [0.125, 0])
  assert.deepEqual([...runtime.stdlib.dFdy(new Float32Array([0.1, 0.2]))], [0, 0.25])
  assert.deepEqual([...runtime.stdlib.fwidth(new Float32Array([0.1, 0.2]))], [0.125, 0.25])
})

test('factory-bound kernels expose GLSL registers without per-pixel setup closures', () => {
  let factoryCalls = 0
  const factory = ($bindings, runtime) => {
    factoryCalls += 1
    const fragColor = new Float32Array(4)
    return function canonicalKernel(context, out) {
      runtime.beginPixel(context)
      fragColor[0] = runtime.fragCoord[0] / $bindings.resolution[0]
      fragColor[1] = runtime.varyings.vUv[1]
      fragColor[2] = $bindings.gain
      fragColor[3] = 1
      runtime.writeColor(fragColor, out)
    }
  }
  const kernel = bindGlslKernel(factory, { resolution: new Float32Array([4, 2]), gain: 0.75 })
  const out = new Float32Array(4)
  const context = {
    fragCoord: new Float32Array([1.5, 0.5]),
    uv: new Float32Array([0.375, 0.25]),
  }

  kernel(context, out)
  kernel(context, out)

  assert.equal(factoryCalls, 1)
  assert.deepEqual([...out], [0.375, 0.25, 0.75, 1])
  assert.doesNotMatch(kernel.toString(), /=>|\.bind\(|new Function/)
})

test('AOT canonical factories execute transpiled GLSL without runtime evaluation', () => {
  // Reference 0ed489ec made invert premultiplied-alpha-aware: `color.rgb = color.a - color.rgb`
  // (was `1.0 - color.rgb`), so it retains premultiplied coverage instead of assuming alpha 1.
  // For this fixture's [0.2, 0.4, 0.8, 0.5] input that's [0.5-0.2, 0.5-0.4, 0.5-0.8] = [0.3, 0.1, -0.3] -
  // the negative blue channel is expected: this synthetic input isn't a valid premultiplied color
  // (0.8 > 0.5 alpha), it's just exercising the new formula directly.
  const input = new Surface(1, 1, new Float32Array([0.2, 0.4, 0.8, 0.5]))
  const factory = canonicalKernelFactories['filter/invert:inv']
  assert.equal(typeof factory, 'function')
  const kernel = bindCanonicalKernel(factory, {
    width: 1,
    height: 1,
    uniforms: { mode: 0 },
    textures: { inputTex: input },
  })
  const out = new Float32Array(4)

  kernel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.5, 0.5]) }, out)

  assert.deepEqual([...out], [0.30000001192092896, 0.09999999403953552, -0.30000001192092896, 0.5])
  assert.doesNotMatch(factory.toString(), /new Function|eval\s*\(/)
})

test('AOT canonical PCG kernels dispatch to exact uint32 multiplication', () => {
  const factory = canonicalKernelFactories['synth/noise:noise']
  assert.match(factory.toString(), /stdlib\.nm_pcg3d/)
  assert.match(canonicalKernelFactories['classicNoisedeck/bitEffects:bitEffects'].toString(), /stdlib\.pcg3d/)
  assert.doesNotMatch(factory.toString(), /v\[0\] \* 1664525/)
  assert.match(factory.toString(), /PooledFloat32Array/)
  assert.match(canonicalKernelFactories['classicNoisedeck/bitEffects:bitEffects'].toString(), /cpu_float\(prngState\[0\]\)/)
  assert.doesNotMatch(factory.toString(), /\.\.\.arguments/)
})

test('AOT canonical uint hash kernels dispatch to exact uint32 multiplication', () => {
  const factory = canonicalKernelFactories['filter/texture:texture']
  assert.match(factory.toString(), /stdlib\.hashUint/)
  assert.doesNotMatch(factory.toString(), /x \*= 2146121005/)
})

test('AOT canonical murmur finalizers dispatch by body, not by name', () => {
  // filter/spookyTicker declares the finalizer as `uint hash_mix(uint v)`. Its
  // transpiled body used signed `>>`, which corrupts every value at or above 2^31.
  const factory = canonicalKernelFactories['filter/spookyTicker:spookyTicker'].toString()
  assert.match(factory, /function hash_mix \(value\) \{ return \$runtime\.stdlib\.hashUint\(value\); \};/)
  assert.doesNotMatch(factory, /v >> 16/)
})

test('AOT canonical spookyTicker kernel truncates its GLSL int divisions', () => {
  const factory = canonicalKernelFactories['filter/spookyTicker:spookyTicker'].toString()
  for (const division of [
    'var gx = Math.trunc(localX / iScale);',
    'var gy = Math.trunc(localY / iScale);',
    'var cellX = sx >= 0 ? Math.trunc(sx / CELL_W) : Math.trunc((sx - CELL_W + 1) / CELL_W);',
    'var rowIdx = Math.trunc(pyFromBottom / rowStride);',
  ]) assert.ok(factory.includes(division), division)
})

test('AOT canonical LCG hash_uint kernels dispatch to the LCG body, not the murmur finalizer', () => {
  // The pinned GLSL declares two different `hash_uint` bodies under one name.
  // The pointsEmit init / points agents / flow3d agent body is the LCG-seeded
  // mix (747796405u / 2891336453u / 277803737u); mapping it to the murmur-style
  // stdlib.hashUint produced agent sequences the authority bytes never contain.
  const initFactory = canonicalKernelFactories['render/pointsEmit:init']
  assert.match(initFactory.toString(), /stdlib\.hashUintLcg/)
  assert.doesNotMatch(initFactory.toString(), /7feb352d|846ca68b/)
  assert.match(canonicalKernelFactories['points/buddhabrot:agent'].toString(), /stdlib\.hashUintLcg/)
  assert.match(canonicalKernelFactories['filter3d/flow3d:agent'].toString(), /stdlib\.hashUintLcg/)
})

test('AOT matrix self-assignments preserve simultaneous GLSL component reads', () => {
  const factory = canonicalKernelFactories['filter/spinBlur:spinBlur']
  assert.match(factory.toString(), /cpu_matrix_assignment/)
})

test('AOT noise map preserves GPU runtime and constant-folding precision paths', () => {
  const factory = canonicalKernelFactories['synth/noise:noise']
  assert.match(factory.toString(), /return outMin \+ \(outMax - outMin\) \* \(value - inMin\) \/ \(inMax - inMin\)/)
  assert.match(factory.toString(), /var base = 7\.292929649353027/)
})

test('derivative factories replay exact 2x2 quad finite differences', () => {
  const factory = ($bindings, runtime) => (context, out) => {
    runtime.beginPixel(context)
    const value = context.fragCoord[0] * context.fragCoord[0]
    const derivative = runtime.stdlib.dFdx(value)
    out.set([derivative, derivative, derivative, 1])
  }
  factory.usesDerivatives = true
  const kernel = bindGlslKernel(factory, {})
  const out = new Float32Array(4)
  kernel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.125, 0.25]), resolution: new Float32Array([4, 2]) }, out)
  assert.deepEqual([...out], [2, 2, 2, 1])
  kernel({ fragCoord: new Float32Array([2.5, 0.5]), uv: new Float32Array([0.625, 0.25]), resolution: new Float32Array([4, 2]) }, out)
  assert.deepEqual([...out], [6, 6, 6, 1])
})
