import assert from 'node:assert/strict'
import test from 'node:test'

import { GlslCpuRuntime } from '../src/csl/glsl-runtime.js'
import { canonicalKernelFactories } from '../src/effects/generated/canonical-kernels.js'

const source = canonicalKernelFactories['synth3d/noise3d:precompute'].toString()
const hashSource = source.match(/^\s*function hash4\s*\(p, k\) \{[\s\S]*?^  \};/m)?.[0]
const pixel = { fragCoord: [0.5, 0.5], uv: [0.5, 0.5] }

function floatBits(value) {
  const bits = new DataView(new ArrayBuffer(4))
  bits.setFloat32(0, value)
  return bits.getUint32(0)
}

function vectorHash(p, k, seed) {
  const seedOffset = Math.fround(seed * Math.fround(0.1))
  const lattice = Float32Array.from(k, (lane) => lane + seedOffset)
  const shifted = Float32Array.from(p, (lane, index) => lane + lattice[index])
  const scaled = Float32Array.from(shifted, (lane) => lane * 1000)
  const words = Uint32Array.from(Int32Array.from(scaled).map((lane) => lane + 65536))
  const input = Array.from(words)
  for (let lane = 0; lane < 4; lane += 1) words[lane] = Math.imul(words[lane], 1664525) + 1013904223
  const mix = () => {
    words[0] += Math.imul(words[1], words[2])
    words[1] += Math.imul(words[2], words[3])
    words[2] += Math.imul(words[3], words[0])
    words[3] += Math.imul(words[0], words[1])
  }
  mix()
  for (let lane = 0; lane < 4; lane += 1) words[lane] ^= words[lane] >>> 16
  mix()
  const value = Math.fround((words[0] ^ words[1] ^ words[2] ^ words[3]) >>> 0) / 4294967296
  return { input, bits: floatBits(value) }
}

function compileHash(seed) {
  assert.ok(hashSource, 'expected the generated Noise3D hash function')
  const runtime = new GlslCpuRuntime()
  const { float, ivec4, uvec4, umul } = runtime.stdlib
  const input = []
  const multiply = (left, right) => {
    if (input.length < 4) input.push(left)
    return umul(left, right)
  }
  const bind = new Function('seed', '$runtime', 'cpu_float', 'cpu_ivec4_vec4',
    'cpu_uvec4_vec4', 'cpu_umul', `${hashSource}\nreturn hash4`)
  const hash = bind(seed, runtime, float, ivec4, uvec4, multiply)
  return (p, k) => {
    input.length = 0
    runtime.beginPixel(pixel)
    return { bits: floatBits(hash(p, k)), input: [...input] }
  }
}

test('generated Noise3D hash preserves quantized uint words and final float bits', () => {
  const nearMill = new Float32Array(Uint32Array.of(0x3a83126e, 0x3a83126f, 0x3a831270, 0xba83126f).buffer)
  const points = [
    [-1, -129, -17, 0],
    nearMill,
    [2147483.5, 2147483.75, -2147483.5, -2147483.75],
    [4294967.5, -4294967.5, 0, -0],
    [NaN, Infinity, -Infinity, -0],
    [1, 7, -23, 3],
  ].map((point) => Float32Array.from(point))
  const offsets = [
    [1, 127.1, 269.5, 419.2],
    [0, 1, 1, 0],
    [0, 0, 0, 0],
    [128.1, 270.5, 420.2, 419.2],
  ].map((offset) => Float32Array.from(offset))
  // 16777216 and 16777219 straddle 2^24, the last float32 integer boundary, so
  // the seed term is exercised on both sides of where float32 spacing grows.
  for (const seed of [0, 1, 3, 42, 16777216, 16777219, 2554438879, 3288234145, 4294967295]) {
    const hash = compileHash(seed)
    for (const p of points) {
      for (const k of offsets) {
        assert.deepEqual(hash(p, k), vectorHash(p, k, seed), `seed=${seed} p=${p} k=${k}`)
      }
    }
  }
})

test('generated Noise3D hash uses scalar locals for the integer mix', () => {
  assert.ok(hashSource, 'expected the generated Noise3D hash function')
  assert.doesNotMatch(hashSource, /PooledFloat32Array|\$runtime\.copy\(|cpu_[iu]vec4|\.map\(/)
})
