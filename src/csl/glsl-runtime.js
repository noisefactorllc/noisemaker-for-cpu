import { sampleBilinear, sampleNearestTexelBottomLeft } from '../runtime/sampler.js'
import { metalDivide } from './metal-division.js'

const F32 = Math.fround
const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const TWO_OVER_PI = 2 / Math.PI
const HALF_PI = Math.PI / 2
const TWO_OVER_PI_HI = F32(TWO_OVER_PI)
const TWO_OVER_PI_LO = F32(TWO_OVER_PI - TWO_OVER_PI_HI)
const TWO_OVER_PI_LO2 = F32((TWO_OVER_PI - TWO_OVER_PI_HI) - TWO_OVER_PI_LO)
const UQ0_23_SCALE = 8388608
const SIN_PT2_BIAS = 2 ** -26
const fmaBuf = new Float32Array(1)
const fmaBits = new Uint32Array(fmaBuf.buffer)

// Exactly rounded float32 fused multiply-add of float32 operands.
function fma32(a, b, c) {
  const product = a * b
  const sum = product + c
  const back = sum - product
  const error = (product - (sum - back)) + (c - back)
  const rounded = F32(sum)
  if (error === 0 || rounded === sum) return rounded
  const towardSum = sum > rounded ? 1 : -1
  let neighbor
  if (rounded === 0) {
    fmaBits[0] = 1
    neighbor = towardSum * fmaBuf[0]
  } else {
    fmaBuf[0] = rounded
    fmaBits[0] += (rounded > 0) === (towardSum > 0) ? 1 : -1
    neighbor = fmaBuf[0]
  }
  if ((rounded + neighbor) / 2 !== sum) return rounded
  return error > 0 ? Math.max(rounded, neighbor) : Math.min(rounded, neighbor)
}

// Apple M4 Metal sin/cos lowering: multi-term float32 FMA quarter-turn
// reduction `x * (2 / pi) - q` followed by the hardware `sin_pt_2` product
// `y * P(y)` with UQ0.23 input truncation and accumulator bias.
function metalSinPt2Unrounded(y) {
  if (y === 0) return 0
  const yq = Math.floor(y * UQ0_23_SCALE) / UQ0_23_SCALE
  const quotient = yq === 0 ? HALF_PI : Math.sin(yq * HALF_PI) / yq
  return y * F32(quotient - SIN_PT2_BIAS)
}

function metalSinPt2Product(y) {
  return F32(metalSinPt2Unrounded(y))
}

function metalReduceQuarterTurn(value) {
  const x = F32(value)
  const q = Math.round(x * TWO_OVER_PI)
  const t = Math.abs(q) <= UQ0_23_SCALE
    ? fma32(x, TWO_OVER_PI_LO2, fma32(x, TWO_OVER_PI_LO, fma32(x, TWO_OVER_PI_HI, -q)))
    : F32(x * TWO_OVER_PI - q)
  return { q, t }
}

// The lowering consumes float32 operands only. Canonicalize on entry so the
// result (including sin's signed zero) cannot depend on the float64 tail of the
// input: `metalSin(-1e-46)` rounds to a float32 -0 operand, not to +0.
function metalQuarterTurnSin(value) {
  const x = F32(value)
  if (!Number.isFinite(x)) return Number.NaN
  if (x === 0) return x
  const { q, t } = metalReduceQuarterTurn(x)
  const quad = ((q % 4) + 4) % 4
  const ys = Math.abs(t)
  let mag
  let neg
  if (quad & 1) {
    mag = metalSinPt2Product(F32(1 - ys))
    neg = quad === 3
  } else {
    mag = metalSinPt2Product(ys)
    neg = (quad === 2) !== (t < 0 || Object.is(t, -0))
  }
  return neg ? -mag : mag
}

function metalCosProduct(value) {
  const x = F32(value)
  if (!Number.isFinite(x)) return Number.NaN
  if (x === 0) return 1
  const { q, t } = metalReduceQuarterTurn(x)
  const quad = ((q % 4) + 4) % 4
  const ys = Math.abs(t)
  let mag
  let neg
  if (quad & 1) {
    mag = metalSinPt2Unrounded(ys)
    neg = (quad === 1) !== (t < 0 || Object.is(t, -0))
  } else {
    mag = metalSinPt2Unrounded(F32(1 - ys))
    neg = quad === 2
  }
  return neg ? -mag : mag
}

function metalQuarterTurnCos(value) {
  return F32(metalCosProduct(value))
}

// Metal fuses the final cosine product into the subtraction in (1 - cos(x)) / 2.
function metalCosineWeight(value) {
  return F32(0.5 - 0.5 * metalCosProduct(value))
}

// Column-major 2x2 rotation matrix multiply matching Metal's FMA schedule:
// `fma(c, vx, f32(s * vy))` and `fma(c, vy, f32((-s) * vx))`.
function metalRotateMat2Vec2(matrix, uv) {
  const vx = F32(uv[0])
  const vy = F32(uv[1])
  // Snapshot every matrix component before writing the destination. The matrix
  // is read-only, so a destination that shares storage with it (a pooled buffer
  // reused as both) must still see the original coefficients, not the ones the
  // first assignment just overwrote.
  const m0 = F32(matrix[0])
  const m1 = F32(matrix[1])
  const m2 = F32(matrix[2])
  const m3 = F32(matrix[3])
  uv[0] = fma32(m0, vx, F32(m2 * vy))
  uv[1] = fma32(m3, vy, F32(m1 * vx))
  return uv
}

function isVector(value) {
  return ArrayBuffer.isView(value) || Array.isArray(value)
}

function component(value, index) {
  return isVector(value) ? value[index] : value
}

export function glslMod(x, y) {
  return x - y * Math.floor(x / y)
}

export function uint32(value) {
  return value >>> 0
}

export function pcg3d(value, out = [0, 0, 0]) {
  out[0] = value[0] >>> 0
  out[1] = value[1] >>> 0
  out[2] = value[2] >>> 0
  out[0] = (Math.imul(out[0], 1664525) + 1013904223) >>> 0
  out[1] = (Math.imul(out[1], 1664525) + 1013904223) >>> 0
  out[2] = (Math.imul(out[2], 1664525) + 1013904223) >>> 0
  out[0] = (out[0] + Math.imul(out[1], out[2])) >>> 0
  out[1] = (out[1] + Math.imul(out[2], out[0])) >>> 0
  out[2] = (out[2] + Math.imul(out[0], out[1])) >>> 0
  out[0] = (out[0] ^ (out[0] >>> 16)) >>> 0
  out[1] = (out[1] ^ (out[1] >>> 16)) >>> 0
  out[2] = (out[2] ^ (out[2] >>> 16)) >>> 0
  out[0] = (out[0] + Math.imul(out[1], out[2])) >>> 0
  out[1] = (out[1] + Math.imul(out[2], out[0])) >>> 0
  out[2] = (out[2] + Math.imul(out[0], out[1])) >>> 0
  return out
}

export function hashUint32(value) {
  let result = value >>> 0
  result = (result ^ (result >>> 16)) >>> 0
  result = Math.imul(result, 0x7feb352d) >>> 0
  result = (result ^ (result >>> 15)) >>> 0
  result = Math.imul(result, 0x846ca68b) >>> 0
  result = (result ^ (result >>> 16)) >>> 0
  return result
}

// `uint hash_uint(uint seed)` from the pinned authority's agent GLSL
// (render/pointsEmit init, the points/* agents, filter3d/flow3d): an LCG-seeded
// state mixed by an xor-shift-multiply finalizer. filter/texture uses the same
// `hash_uint` name for the murmur-style finalizer above (filter/spookyTicker
// names it `hash_mix`), so the transpiler routes by body, not name.
export function hashUintLcg(value) {
  const state = (Math.imul(value >>> 0, 747796405) + 2891336453) >>> 0
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0
  return ((word >>> 22) ^ word) >>> 0
}

// W25 F1 shared bit-exact 32-bit unsigned integer hash, random, and lattice
// helpers matching noisemaker/shaders/shared/hash.glsl bit for bit.
export function nmHashU32(u) {
  return hashUintLcg(u)
}

export function nmHashUvec2(v) {
  return nmHashU32(((v[0] >>> 0) ^ nmHashU32(v[1])) >>> 0)
}

export function nmHashUvec3(v) {
  return nmHashU32(((v[0] >>> 0) ^ nmHashU32(((v[1] >>> 0) ^ nmHashU32(v[2])) >>> 0)) >>> 0)
}

export function nmHashUvec4(v) {
  return nmHashU32(((v[0] >>> 0) ^ nmHashU32(((v[1] >>> 0) ^ nmHashU32(((v[2] >>> 0) ^ nmHashU32(v[3])) >>> 0)) >>> 0)) >>> 0)
}

export function nmPcg3d(v, out = [0, 0, 0]) {
  return pcg3d(v, out)
}

export function nmHashToUnorm(h) {
  return F32(((h >>> 0) >>> 8) * (1.0 / 16777216.0))
}

export function nmSeedU32(seed) {
  return (seed | 0) >>> 0
}

export function nmRandU32(seed, index) {
  return nmHashU32(((seed >>> 0) ^ nmHashU32(index)) >>> 0)
}

export function nmRandF32(seed, index) {
  return nmHashToUnorm(nmRandU32(seed, index))
}

export function nmLatticeI32(x) {
  return Math.floor(x) | 0
}

export function nmLatticeIvec2(p, out = [0, 0]) {
  out[0] = Math.floor(p[0]) | 0
  out[1] = Math.floor(p[1]) | 0
  return out
}

export function nmLatticeIvec3(p, out = [0, 0, 0]) {
  out[0] = Math.floor(p[0]) | 0
  out[1] = Math.floor(p[1]) | 0
  out[2] = Math.floor(p[2]) | 0
  return out
}

export function nmCellHash2(cell, seed) {
  return nmHashU32(((cell[0] >>> 0) ^ nmHashU32(((cell[1] >>> 0) ^ nmHashU32(seed)) >>> 0)) >>> 0)
}

export function nmCellHash3(cell, seed) {
  return nmHashU32(((cell[0] >>> 0) ^ nmHashU32(((cell[1] >>> 0) ^ nmHashU32(((cell[2] >>> 0) ^ nmHashU32(seed)) >>> 0)) >>> 0)) >>> 0)
}

function halfToFloat(value) {
  const sign = (value & 0x8000) ? -1 : 1
  const exponent = (value >>> 10) & 0x1f
  const fraction = value & 0x3ff
  if (exponent === 0) return sign * Math.pow(2, -14) * (fraction / 1024)
  if (exponent === 0x1f) return fraction ? Number.NaN : sign * Number.POSITIVE_INFINITY
  return sign * Math.pow(2, exponent - 15) * (1 + fraction / 1024)
}

function floatToHalf(value) {
  if (Number.isNaN(value)) return 0x7e00
  if (value === Number.POSITIVE_INFINITY) return 0x7c00
  if (value === Number.NEGATIVE_INFINITY) return 0xfc00
  const bits = new Uint32Array(new Float32Array([value]).buffer)[0]
  const sign = (bits >>> 16) & 0x8000
  let exponent = ((bits >>> 23) & 0xff) - 127 + 15
  let fraction = bits & 0x7fffff
  if (exponent <= 0) {
    if (exponent < -10) return sign
    fraction = (fraction | 0x800000) >>> (1 - exponent)
    return sign | ((fraction + 0x1000) >>> 13)
  }
  if (exponent >= 31) return sign | 0x7c00
  fraction += 0x1000
  if (fraction & 0x800000) {
    fraction = 0
    exponent += 1
    if (exponent >= 31) return sign | 0x7c00
  }
  return sign | (exponent << 10) | (fraction >>> 13)
}

export class GlslCpuRuntime {
  constructor() {
    this.pools = Array.from({ length: 17 }, () => [])
    this.indices = new Uint32Array(17)
    this.unsignedPools = Array.from({ length: 5 }, () => [])
    this.unsignedIndices = new Uint32Array(5)
    this.signedPools = Array.from({ length: 5 }, () => [])
    this.signedIndices = new Uint32Array(5)
    this.unsignedBaseIndices = null
    this.signedBaseIndices = null
    this.fragCoord = new Float32Array(4)
    this.varyings = {
      vUv: new Float32Array(2),
      v_texCoord: new Float32Array(2),
      vColor: new Float32Array(4),
    }
    this.bitsBuffer = new ArrayBuffer(4)
    this.bitsFloat = new Float32Array(this.bitsBuffer)
    this.bitsUint = new Uint32Array(this.bitsBuffer)
    this.inverseWidth = 1
    this.inverseHeight = 1
    this.derivativeMode = 'approximate'
    this.derivativeIndex = 0
    this.derivativeRecords = null
    this.derivativeValues = null
    const runtime = this
    this.PooledFloat32Array = function PooledFloat32Array(initializer) {
      const length = typeof initializer === 'number' ? initializer : initializer.length
      const out = runtime.alloc(length)
      if (typeof initializer === 'number') out.fill(0)
      else if (Array.isArray(initializer) && length <= 4) {
        for (let index = 0; index < length; index += 1) out[index] = initializer[index]
      } else out.set(initializer)
      return out
    }
    this.stdlib = this.#createStdlib()
    // GLSL float division by a run-time divisor, as the Metal authority
    // compiles it (metal-division.js). The kernel generator emits these calls.
    this.fdiv = metalDivide
    this.fma32 = fma32
    this.metalSin = metalQuarterTurnSin
    this.metalCos = metalQuarterTurnCos
    this.metalCosineWeight = metalCosineWeight
    this.metalRotateMat2Vec2 = metalRotateMat2Vec2
  }

  alloc(length) {
    // The counter table is sized for the canonical vector/matrix widths, but
    // GLSL array parameters (`$runtime.copy` of a `float[N]` uniform) and
    // element-wise helpers on their results can request any length. Growing it
    // on demand keeps every length on its own pool; indexing past the end of a
    // Uint32Array used to yield `undefined`, so `indices[length]++` stayed NaN
    // and every allocation of that length aliased the same buffer, leaking
    // values between temporaries within one pixel and across pixels.
    if (length >= this.indices.length) {
      const grown = new Uint32Array(Math.max(length + 1, this.indices.length * 2))
      grown.set(this.indices)
      this.indices = grown
    }
    const pool = this.pools[length] ?? (this.pools[length] = [])
    const index = this.indices[length]++
    return (pool[index] ??= new Float32Array(length))
  }

  copy(value) {
    // GLSL array parameters can contain vectors; retain their shape and value semantics.
    if (Array.isArray(value) && isVector(value[0])) return value.map(row => this.copy(row))
    const out = this.alloc(value.length)
    out.set(value)
    return out
  }

  beginPixel(context) {
    this.indices.fill(0)
    if (!this.unsignedBaseIndices) this.unsignedBaseIndices = this.unsignedIndices.slice()
    if (!this.signedBaseIndices) this.signedBaseIndices = this.signedIndices.slice()
    this.unsignedIndices.set(this.unsignedBaseIndices)
    this.signedIndices.set(this.signedBaseIndices)
    this.derivativeIndex = 0
    const fragCoord = context.fragCoord
    this.fragCoord[0] = fragCoord[0]
    this.fragCoord[1] = fragCoord[1]
    this.fragCoord[2] = fragCoord[2] ?? 0
    this.fragCoord[3] = fragCoord[3] ?? 1
    const uv = context.uv
    this.inverseWidth = 1 / (context.resolution?.[0] ?? 1)
    this.inverseHeight = 1 / (context.resolution?.[1] ?? 1)
    this.varyings.vUv[0] = uv[0]
    this.varyings.vUv[1] = uv[1]
    this.varyings.v_texCoord[0] = uv[0]
    this.varyings.v_texCoord[1] = uv[1]
    const color = context.varyings?.vColor
    if (color) this.varyings.vColor.set(color)
  }

  writeColor(color, out) {
    out[0] = F32(color[0])
    out[1] = F32(color[1])
    out[2] = F32(color[2])
    out[3] = F32(color[3])
    return out
  }

  #unary(value, operation) {
    if (!isVector(value)) return F32(operation(value))
    const out = this.alloc(value.length)
    for (let index = 0; index < value.length; index += 1) out[index] = F32(operation(value[index]))
    return out
  }

  #binary(left, right, operation) {
    if (!isVector(left) && !isVector(right)) return F32(operation(left, right))
    const length = isVector(left) ? left.length : right.length
    const out = this.alloc(length)
    for (let index = 0; index < length; index += 1) out[index] = F32(operation(component(left, index), component(right, index)))
    return out
  }

  #ternary(a, b, c, operation) {
    if (!isVector(a) && !isVector(b) && !isVector(c)) return F32(operation(a, b, c))
    const length = isVector(a) ? a.length : isVector(b) ? b.length : c.length
    const out = this.alloc(length)
    for (let index = 0; index < length; index += 1) {
      out[index] = F32(operation(component(a, index), component(b, index), component(c, index)))
    }
    return out
  }

  #relational(left, right, operation) {
    if (!isVector(left) && !isVector(right)) return operation(left, right)
    const length = isVector(left) ? left.length : right.length
    const out = this.alloc(length)
    for (let index = 0; index < length; index += 1) out[index] = operation(component(left, index), component(right, index)) ? 1 : 0
    return out
  }

  // A sampler binding that the pass lists no input for reads transparent
  // black, as upstream's backends bind their default texture for a declared
  // sampler outside pass.inputs (upstream be8ed4cd). A non-Surface binding
  // that does exist stays an error.
  #transparentBlack() {
    return this.alloc(4).fill(0)
  }

  #texture(surface, coord) {
    if (surface == null) return this.#transparentBlack()
    if (!surface?.data) throw new TypeError('GLSL texture sampler must be a Surface')
    if (surface.filter === 'linear') return sampleBilinear(surface, coord[0], 1 - coord[1], this.alloc(4))
    return sampleNearestTexelBottomLeft(surface, coord[0], coord[1], this.alloc(4))
  }

  #texelFetch(surface, coord) {
    if (surface == null) return this.#transparentBlack()
    if (!surface?.data) throw new TypeError('GLSL texelFetch sampler must be a Surface')
    const x = Math.min(Math.max(coord[0] | 0, 0), surface.width - 1)
    const shaderY = Math.min(Math.max(coord[1] | 0, 0), surface.height - 1)
    const y = surface.height - 1 - shaderY
    const offset = (y * surface.width + x) * 4
    const out = this.alloc(4)
    out[0] = surface.data[offset]
    out[1] = surface.data[offset + 1]
    out[2] = surface.data[offset + 2]
    out[3] = surface.data[offset + 3]
    return out
  }

  #createStdlib() {
    const unary = (operation) => (value) => this.#unary(value, operation)
    const binary = (operation) => (left, right) => this.#binary(left, right, operation)
    const ternary = (operation) => (a, b, c) => this.#ternary(a, b, c, operation)
    const relational = (operation) => (left, right) => this.#relational(left, right, operation)
    const add = binary((a, b) => a + b)
    const subtract = binary((a, b) => a - b)
    const multiply = binary((a, b) => a * b)
    const divide = binary((a, b) => a / b)
    const mod = binary(glslMod)
    const min = binary(Math.min)
    const max = binary(Math.max)
    const clamp = ternary((x, low, high) => Math.min(Math.max(x, low), high))
    const mix = ternary((x, y, amount) => x * (1 - amount) + y * amount)
    const vectorType = Object.freeze({
      add(out, left, right) {
        for (let index = 0; index < left.length; index += 1) out[index] = F32(left[index] + right[index])
        return out
      },
      subtract(out, left, right) {
        for (let index = 0; index < left.length; index += 1) out[index] = F32(left[index] - right[index])
        return out
      },
      multiply(out, left, right) {
        for (let index = 0; index < left.length; index += 1) out[index] = F32(left[index] * right[index])
        return out
      },
      divide(out, left, right) {
        for (let index = 0; index < left.length; index += 1) out[index] = F32(left[index] / right[index])
        return out
      },
      divideMetal(out, left, right) {
        for (let index = 0; index < left.length; index += 1) out[index] = F32(metalDivide(left[index], right[index]))
        return out
      },
      xor(out, left, right) {
        for (let index = 0; index < left.length; index += 1) out[index] = (left[index] ^ right[index]) >>> 0
        return out
      },
      // Unsigned right shift (`v >> 16u` on uvecN): logical shift on the full
      // uint32 range, matching GPU semantics. Signed-vector shifts do not occur
      // in any pinned canonical program; `xor` above sets the same >>> 0
      // precedent for integer-vector ops that must not round to float32.
      rshift(out, left, right) {
        for (let index = 0; index < left.length; index += 1) out[index] = (left[index] >>> component(right, index)) >>> 0
        return out
      },
      // Unsigned left shift (`v << 12u` on uvecN): logical shift on the full
      // uint32 range, matching GPU semantics.
      lshift(out, left, right) {
        for (let index = 0; index < left.length; index += 1) out[index] = (left[index] << component(right, index)) >>> 0
        return out
      },
    })

    const dot = (left, right) => {
      // GPU backends (ANGLE/Metal) fold a dot product into a fused-multiply-add
      // chain with one rounding per term; emulate that provenance exactly by
      // rounding each accumulated term to f32 (f64 products of f32 values are
      // exact, so the f64 add keeps the single final rounding of an fma).
      let sum = 0
      for (let index = 0; index < left.length; index += 1) sum = F32(left[index] * right[index] + sum)
      return sum
    }
    const cross = (left, right) => {
      const out = this.alloc(3)
      out[0] = F32(left[1] * right[2] - left[2] * right[1])
      out[1] = F32(left[2] * right[0] - left[0] * right[2])
      out[2] = F32(left[0] * right[1] - left[1] * right[0])
      return out
    }
    const length = (value) => F32(Math.sqrt(dot(value, value)))
    const normalize = (value) => {
      const magnitude = length(value)
      const out = this.alloc(value.length)
      if (magnitude === 0) {
        out.fill(0)
      } else {
        for (let index = 0; index < value.length; index += 1) out[index] = F32(value[index] / magnitude)
      }
      return out
    }
    const matrixMult = (left, right) => {
      if (left.length !== right.length) {
        const matrix = left.length > right.length ? left : right
        const vector = left.length > right.length ? right : left
        const dimension = vector.length
        const out = this.alloc(dimension)
        for (let row = 0; row < dimension; row += 1) {
          let sum = 0
          for (let column = 0; column < dimension; column += 1) {
            const matrixValue = left.length > right.length
              ? matrix[column * dimension + row]
              : matrix[row * dimension + column]
            sum += matrixValue * vector[column]
          }
          out[row] = F32(sum)
        }
        return out
      }
      const dimension = left.length === 16 ? 4 : left.length === 9 ? 3 : 2
      const out = this.alloc(left.length)
      for (let column = 0; column < dimension; column += 1) {
        for (let row = 0; row < dimension; row += 1) {
          let sum = 0
          for (let inner = 0; inner < dimension; inner += 1) {
            sum += left[inner * dimension + row] * right[column * dimension + inner]
          }
          out[column * dimension + row] = F32(sum)
        }
      }
      return out
    }

    const ivec2 = (a, b) => this.#integerVector(2, false, a, b)
    const ivec3 = (a, b, c) => this.#integerVector(3, false, a, b, c)
    const ivec4 = (a, b, c, d) => this.#integerVector(4, false, a, b, c, d)
    Object.assign(ivec2, vectorType)
    Object.assign(ivec3, vectorType)
    Object.assign(ivec4, vectorType)

    return Object.freeze({
      bool: (value) => Boolean(value),
      int: (value) => value | 0,
      uint: (value) => value >>> 0,
      umul: (left, right) => Math.imul(left, right) >>> 0,
      hashUint: hashUint32,
      hashUintLcg: hashUintLcg,
      float: (value) => F32(value),
      vec2: vectorType,
      vec3: vectorType,
      vec4: vectorType,
      uvec2: (a, b) => this.#integerVector(2, true, a, b),
      uvec3: (a, b, c) => this.#integerVector(3, true, a, b, c),
      uvec4: (a, b, c, d) => this.#integerVector(4, true, a, b, c, d),
      ivec2,
      ivec3,
      ivec4,
      radians: unary((value) => value * DEG_TO_RAD),
      degrees: unary((value) => value * RAD_TO_DEG),
      sin: unary(Math.sin),
      cos: unary(Math.cos),
      tan: unary(Math.tan),
      asin: unary(Math.asin),
      acos: unary(Math.acos),
      atan: (y, x) => x === undefined ? unary(Math.atan)(y) : binary(Math.atan2)(y, x),
      pow: binary(Math.pow),
      exp: unary(Math.exp),
      log: unary(Math.log),
      log2: unary(Math.log2),
      exp2: unary((value) => Math.pow(2, value)),
      sqrt: unary(Math.sqrt),
      inversesqrt: unary((value) => 1 / Math.sqrt(value)),
      abs: unary(Math.abs),
      sign: unary(Math.sign),
      floor: unary(Math.floor),
      ceil: unary(Math.ceil),
      round: unary(Math.round),
      fract: unary((value) => value - Math.floor(value)),
      sinh: unary(Math.sinh),
      cosh: unary(Math.cosh),
      asinh: unary(Math.asinh),
      tanh: unary(Math.tanh),
      isnan: unary((value) => Number.isNaN(value) ? 1 : 0),
      mod,
      min,
      max,
      clamp,
      mix,
      step: binary((edge, value) => value < edge ? 0 : 1),
      smoothstep: ternary((edge0, edge1, value) => {
        const amount = Math.min(Math.max((value - edge0) / (edge1 - edge0), 0), 1)
        return amount * amount * (3 - 2 * amount)
      }),
      length,
      distance: (left, right) => length(subtract(left, right)),
      dot,
      cross,
      normalize,
      reflect: (incident, normal) => subtract(incident, multiply(normal, 2 * dot(normal, incident))),
      refract: (incident, normal, eta) => {
        const product = dot(normal, incident)
        const k = 1 - eta * eta * (1 - product * product)
        if (k < 0) {
          const out = this.alloc(incident.length)
          out.fill(0)
          return out
        }
        return subtract(multiply(incident, eta), multiply(normal, eta * product + Math.sqrt(k)))
      },
      lessThan: relational((a, b) => a < b),
      lessThanEqual: relational((a, b) => a <= b),
      greaterThan: relational((a, b) => a > b),
      greaterThanEqual: relational((a, b) => a >= b),
      equal: relational((a, b) => a === b),
      notEqual: relational((a, b) => a !== b),
      // A scalar bool is already folded (`all(b) == b`, `any(b) == b`); the
      // kernel generator emits `all(equal(a, b))` for a scalar `==` as well, so
      // a vacuous `true` here would invert that branch.
      any: (value) => {
        if (!isVector(value)) return Boolean(value)
        for (let index = 0; index < value.length; index += 1) if (value[index]) return true
        return false
      },
      all: (value) => {
        if (!isVector(value)) return Boolean(value)
        for (let index = 0; index < value.length; index += 1) if (!value[index]) return false
        return true
      },
      add,
      subtract,
      multiply,
      divide,
      matrixMult,
      texture: (surface, coord) => this.#texture(surface, coord),
      textureLod: (surface, coord) => this.#texture(surface, coord),
      // Same unbound-sampler contract as `texture`/`texelFetch`: a declared
      // sampler with no pass input resolves to the backends' default texture,
      // which is the 1x1 transparent black `#transparentBlack` reads. Reporting
      // that size keeps `coord / textureSize(sampler, 0)` finite instead of
      // throwing a bare property-access TypeError from generated code.
      textureSize: (surface, lod) => {
        // Validate before pooling so a rejected binding does not consume a slot.
        if (surface != null && !surface.data) throw new TypeError('GLSL textureSize sampler must be a Surface')
        const out = this.alloc(2)
        out[0] = surface == null ? 1 : surface.width
        out[1] = surface == null ? 1 : surface.height
        return out
      },
      texelFetch: (surface, coord) => this.#texelFetch(surface, coord),
      dFdx: (value) => this.#derivative(value, 'x'),
      dFdy: (value) => this.#derivative(value, 'y'),
      fwidth: (value) => this.#derivative(value, 'width'),
      floatBitsToUint: (value) => {
        this.bitsFloat[0] = value
        return this.bitsUint[0]
      },
      uintBitsToFloat: (value) => {
        this.bitsUint[0] = value
        return this.bitsFloat[0]
      },
      packHalf2x16: (value) => uint32(floatToHalf(value[0]) | (floatToHalf(value[1]) << 16)),
      unpackHalf2x16: (value) => {
        const out = this.alloc(2)
        out[0] = halfToFloat(value & 0xffff)
        out[1] = halfToFloat((value >>> 16) & 0xffff)
        return out
      },
      pcg3d: (value) => pcg3d(value, this.#allocInteger(3, true)),
      nm_hash_u32: nmHashU32,
      nm_hash_uvec2: nmHashUvec2,
      nm_hash_uvec3: nmHashUvec3,
      nm_hash_uvec4: nmHashUvec4,
      nm_pcg3d: (value) => nmPcg3d(value, this.#allocInteger(3, true)),
      nm_hash_to_unorm: nmHashToUnorm,
      nm_seed_u32: nmSeedU32,
      nm_rand_u32: nmRandU32,
      nm_rand_f32: nmRandF32,
      nm_lattice_i32: nmLatticeI32,
      nm_lattice_ivec2: (value) => nmLatticeIvec2(value, this.#allocInteger(2, false)),
      nm_lattice_ivec3: (value) => nmLatticeIvec3(value, this.#allocInteger(3, false)),
      nm_cell_hash2: nmCellHash2,
      nm_cell_hash3: nmCellHash3,
    })
  }

  #allocInteger(width, unsigned) {
    const pools = unsigned ? this.unsignedPools : this.signedPools
    const indices = unsigned ? this.unsignedIndices : this.signedIndices
    const index = indices[width]++
    return (pools[width][index] ??= unsigned ? new Array(width).fill(0) : new Int32Array(width))
  }

  #integerVector(width, unsigned, a, b, c, d) {
    const out = this.#allocInteger(width, unsigned)
    // Generated kernels commonly cast a single full-width float or signed
    // vector. Convert its components without walking the argument slots.
    if (b === undefined && c === undefined && d === undefined &&
        (a instanceof Float32Array || a instanceof Int32Array) && a.length === width) {
      if (unsigned) {
        for (let index = 0; index < width; index += 1) out[index] = a[index] >>> 0
      } else {
        for (let index = 0; index < width; index += 1) out[index] = a[index] | 0
      }
      return out
    }

    // GLSL vector constructor: a single scalar argument broadcasts; otherwise
    // the arguments' components fill left to right, so `uvec3(uvec2 v, uint s)`
    // is (v.x, v.y, s) — scatterJitter (upstream 7aa54b54) hashes exactly that
    // shape, and treating the leading vector as one slot silently zeroed it.
    // Hash kernels construct integer vectors per pixel, so this fills `out`
    // without allocating temporary arrays.
    const count = (a !== undefined) + (b !== undefined) + (c !== undefined) + (d !== undefined)
    const first = a !== undefined ? a : b !== undefined ? b : c !== undefined ? c : d
    if (count <= 1 && !isVector(first)) {
      const value = unsigned ? (first ?? 0) >>> 0 : (first ?? 0) | 0
      for (let index = 0; index < width; index += 1) out[index] = value
      return out
    }
    let index = 0
    for (let slot = 0; slot < 4 && index < width; slot += 1) {
      const arg = slot === 0 ? a : slot === 1 ? b : slot === 2 ? c : d
      if (arg === undefined) continue
      if (isVector(arg)) {
        for (let item = 0; item < arg.length && index < width; item += 1, index += 1) {
          const value = arg[item]
          out[index] = unsigned ? (value ?? 0) >>> 0 : (value ?? 0) | 0
        }
      } else {
        out[index] = unsigned ? arg >>> 0 : arg | 0
        index += 1
      }
    }
    for (; index < width; index += 1) out[index] = 0
    return out
  }

  #derivative(value, kind) {
    const index = this.derivativeIndex++
    if (this.derivativeMode === 'record') {
      this.derivativeRecords[index] = isVector(value) ? Array.from(value) : value
      if (!isVector(value)) return 0
      const out = this.alloc(value.length)
      out.fill(0)
      return out
    }
    if (this.derivativeMode === 'replay') {
      const derivatives = this.derivativeValues[index]
      if (derivatives !== undefined) {
        const selected = kind === 'x' ? derivatives.x : kind === 'y' ? derivatives.y : derivatives.width
        if (!isVector(selected)) return F32(selected)
        const out = this.alloc(selected.length)
        out.set(selected)
        return out
      }
    }
    if (!isVector(value)) return F32(kind === 'x' ? this.inverseWidth : kind === 'y' ? this.inverseHeight : this.inverseWidth + this.inverseHeight)
    const out = this.alloc(value.length)
    out.fill(0)
    if (kind !== 'y' && out.length > 0) out[0] = F32(this.inverseWidth)
    if (kind !== 'x' && out.length > 1) out[1] = F32(this.inverseHeight)
    else if (kind === 'y' && out.length > 0) out[0] = F32(this.inverseHeight)
    return out
  }

  wrapDerivatives(kernel) {
    const cache = new Map()
    const temporary = new Float32Array(4)
    const probe = (context, x, y) => {
      const fragCoord = new Float32Array([x, y])
      const resolution = context.resolution
      const probeContext = {
        ...context,
        fragCoord,
        uv: new Float32Array([x / resolution[0], y / resolution[1]]),
      }
      this.derivativeMode = 'record'
      this.derivativeRecords = []
      kernel(probeContext, temporary)
      return this.derivativeRecords
    }
    return (context, out) => {
      const pixelX = Math.floor(context.fragCoord[0] - 0.5)
      const pixelY = Math.floor(context.fragCoord[1] - 0.5)
      const quadX = pixelX >> 1
      const quadY = pixelY >> 1
      const key = `${quadX}:${quadY}`
      let lanes = cache.get(key)
      if (!lanes) {
        const x0 = quadX * 2 + 0.5
        const y0 = quadY * 2 + 0.5
        lanes = [probe(context, x0, y0), probe(context, x0 + 1, y0), probe(context, x0, y0 + 1), probe(context, x0 + 1, y0 + 1)]
        cache.set(key, lanes)
      }
      const xParity = pixelX & 1
      const yParity = pixelY & 1
      const left = lanes[yParity * 2]
      const right = lanes[yParity * 2 + 1]
      const bottom = lanes[xParity]
      const top = lanes[xParity + 2]
      const count = Math.max(left.length, right.length, bottom.length, top.length)
      this.derivativeValues = Array.from({ length: count }, (_, index) => {
        const fallback = 0
        const leftValue = left[index] ?? fallback
        const rightValue = right[index] ?? leftValue
        const bottomValue = bottom[index] ?? fallback
        const topValue = top[index] ?? bottomValue
        if (!isVector(leftValue) && !isVector(rightValue) && !isVector(bottomValue) && !isVector(topValue)) {
          const x = rightValue - leftValue
          const y = topValue - bottomValue
          return { x, y, width: Math.abs(x) + Math.abs(y) }
        }
        const width = Math.max(leftValue.length ?? 0, rightValue.length ?? 0, bottomValue.length ?? 0, topValue.length ?? 0)
        const x = new Float32Array(width)
        const y = new Float32Array(width)
        const footprint = new Float32Array(width)
        for (let componentIndex = 0; componentIndex < width; componentIndex += 1) {
          x[componentIndex] = component(rightValue, componentIndex) - component(leftValue, componentIndex)
          y[componentIndex] = component(topValue, componentIndex) - component(bottomValue, componentIndex)
          footprint[componentIndex] = Math.abs(x[componentIndex]) + Math.abs(y[componentIndex])
        }
        return { x, y, width: footprint }
      })
      this.derivativeMode = 'replay'
      try {
        kernel(context, out)
      } finally {
        this.derivativeMode = 'approximate'
        this.derivativeRecords = null
        this.derivativeValues = null
        const lastX = pixelX === context.resolution[0] - 1
        const firstYInTraversal = pixelY === 0
        if ((xParity === 1 || lastX) && (yParity === 0 || firstYInTraversal)) cache.delete(key)
      }
    }
  }
}

export function bindGlslKernel(factory, bindings) {
  if (typeof factory !== 'function') throw new TypeError('GLSL kernel factory must be a function')
  const runtime = new GlslCpuRuntime()
  let kernel = factory(Object.freeze({ ...bindings }), runtime)
  if (typeof kernel !== 'function') throw new TypeError('GLSL kernel factory must return a pixel kernel')
  if (factory.usesDerivatives) kernel = runtime.wrapDerivatives(kernel)
  return kernel
}
