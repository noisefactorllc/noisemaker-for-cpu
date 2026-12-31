import { bindGlslKernel } from './glsl-runtime.js'
import { VIEW_GLOBALS, ViewContext } from '../runtime/view-context.js'

export const GLSL_STDLIB_NAMES = Object.freeze([
  'bool', 'int', 'uint', 'float', 'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'ivec4',
  'radians', 'degrees', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
  'pow', 'exp', 'log', 'log2', 'exp2', 'sqrt', 'inversesqrt', 'abs',
  'sign', 'floor', 'ceil', 'round', 'fract', 'sinh', 'cosh', 'asinh', 'tanh', 'isnan', 'mod', 'min', 'max',
  'clamp', 'mix', 'step', 'smoothstep', 'length', 'distance', 'dot', 'cross',
  'normalize', 'reflect', 'refract', 'lessThan', 'lessThanEqual',
  'greaterThan', 'greaterThanEqual', 'equal', 'notEqual', 'any', 'all',
  'add', 'subtract', 'multiply', 'divide', 'matrixMult', 'texture',
  'textureLod', 'textureSize', 'texelFetch', 'dFdx', 'dFdy', 'fwidth',
  'floatBitsToUint', 'uintBitsToFloat', 'packHalf2x16', 'unpackHalf2x16',
])

function f32(value) {
  return Math.fround(value)
}

const VIEW_COMPONENT_COUNTS = Object.freeze({ mat4: 16, vec3: 3 })

function isComponentVector(value) {
  return ArrayBuffer.isView(value) || Array.isArray(value)
}

// Bindings are uploaded as float32, so a finite double that overflows the
// narrow (`1e39`) becomes an `Infinity` uniform. Validate the narrowed value,
// never the raw one, or the guard above it is decorative.
function f32Component(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const narrowed = Math.fround(value)
  return Number.isFinite(narrowed) ? narrowed : null
}

// A canvas extent must be a positive integer that float32 can still represent
// exactly; `Number.isInteger(1e39)` is true, but it narrows to Infinity and
// would publish `Infinity` into `resolution` and a zero reciprocal.
function isFloat32ExactSize(value) {
  return Number.isInteger(value) && value > 0 && Math.fround(value) === value
}

// A WebGL backend rejects a uniform upload whose shape disagrees with the
// declared GLSL type, but on the CPU a truncated array reaches the kernel as a
// zero-length vector (index reads give `undefined` -> NaN) and a missing scalar
// as a NaN uniform, poisoning every pixel. Enforce the VIEW_GLOBALS contract
// here, reading own properties only so an inherited `viewMatrix` on a polluted
// or proxied object cannot masquerade as a bound camera.
function normalizeViewBindings(raw) {
  const bindings = {}
  for (const [name, type] of Object.entries(VIEW_GLOBALS)) {
    if (raw == null || typeof raw !== 'object' || !Object.hasOwn(raw, name)) {
      throw new TypeError(`canonical GLSL bindings require viewGlobals.${name} (${type})`)
    }
    const value = raw[name]
    const count = VIEW_COMPONENT_COUNTS[type]
    if (count === undefined) {
      const narrowed = f32Component(value)
      if (narrowed === null) {
        throw new TypeError(`canonical GLSL bindings require a finite float32 viewGlobals.${name}, received ${String(value)}`)
      }
      bindings[name] = narrowed
      continue
    }
    if (!isComponentVector(value) || value.length !== count) {
      throw new TypeError(`canonical GLSL bindings require viewGlobals.${name} to have exactly ${count} components`)
    }
    const components = new Float32Array(count)
    for (let index = 0; index < count; index += 1) {
      const narrowed = f32Component(value[index])
      if (narrowed === null) {
        throw new TypeError(`canonical GLSL bindings require a finite float32 viewGlobals.${name}[${index}], received ${String(value[index])}`)
      }
      components[index] = narrowed
    }
    bindings[name] = components
  }
  return bindings
}

// Per-frame scalars are uploaded as float32 like any other uniform, so a
// finite double that overflows the narrow (`1e39`) would publish `Infinity`
// into `time`/`globalTime`/`deltaTime`/`seed` and ghost the pixels.
function f32Uniform(value, name) {
  const narrowed = f32Component(value)
  if (narrowed === null) {
    throw new RangeError(`canonical GLSL bindings require a finite float32 ${name}, received ${String(value)}`)
  }
  return narrowed
}

// `width`/`height` are validated as a positive integer pair below, but
// `fullResolution` and `tileOffset` arrive straight from the caller's render
// options. A short pair used to divide by `undefined` and publish NaN/Infinity
// into `aspect`, `aspectInv`, and `invFullResolution`.
function normalizePair(value, name, { positive = false } = {}) {
  if (!isComponentVector(value) || value.length !== 2) {
    throw new TypeError(`canonical GLSL bindings require ${name} to have exactly two components`)
  }
  const out = new Float32Array(2)
  for (let index = 0; index < 2; index += 1) {
    const component = value[index]
    const narrowed = f32Component(component)
    if (narrowed === null) {
      throw new TypeError(`canonical GLSL bindings require a finite float32 ${name}[${index}], received ${String(component)}`)
    }
    // A zero or negative extent turns `aspect` into 0 or a negative ratio and
    // `aspectInv`/`invFullResolution` into Infinity. This rejects those here;
    // a positive pair whose *quotient* still overflows float32 is caught by
    // `finiteRatio` below, so both guards are needed.
    if (positive && !(narrowed > 0)) {
      throw new RangeError(`canonical GLSL bindings require a positive ${name}[${index}], received ${String(component)}`)
    }
    out[index] = narrowed
  }
  return out
}

// `aspect`, `aspectInv`, and `invFullResolution` are ratios of two float32
// extents, so each can leave the float32 window even when both components are
// finite and positive: `fullResolution = [3.4e38, 1e-38]` publishes
// `aspect = Infinity` and `aspectInv = 0`, and a kernel that divides by either
// yields NaN pixels. So the quotient, not only the components, is validated.
// In the accepted window the zero check is defence in depth: the smallest
// reciprocal of a positive float32 extent is `1 / 3.4e38`, about `2.94e-39`,
// which still narrows to a nonzero subnormal, and an aspect small enough to
// narrow to zero makes its `aspectInv` overflow, which is refused first.
function finiteRatio(numerator, denominator, label) {
  const narrowed = f32(numerator / denominator)
  if (!Number.isFinite(narrowed) || narrowed === 0) {
    throw new RangeError(`canonical GLSL bindings require a float32-representable ${label}, received ${String(numerator / denominator)}`)
  }
  return narrowed
}

function defaultViewBindings(width, height, region) {
  const viewContext = new ViewContext()
  viewContext.latch(width, height, region)
  return normalizeViewBindings(viewContext.writeGlobals({}, 'webgl2'))
}

export function createCanonicalBindings(options) {
  const {
    width,
    height,
    time = 0,
    frame = 0,
    deltaTime = 0,
    seed = 1,
    uniforms = {},
    textures = {},
    tileOffset = null,
    fullResolution = null,
    viewGlobals = null,
  } = options
  if (!isFloat32ExactSize(width) || !isFloat32ExactSize(height)) {
    throw new RangeError('canonical GLSL bindings require positive integer width and height that survive float32 narrowing')
  }

  const resolution = new Float32Array([width, height])
  const hasFullResolution = fullResolution !== null && fullResolution !== undefined
  const hasTileOffset = tileOffset !== null && tileOffset !== undefined
  // The default camera only frames a tiled sub-region when the caller names a
  // tile; a `fullResolution` without a `tileOffset` still frames the viewport,
  // so pass the null through instead of substituting a zero origin.
  const tile = hasTileOffset ? normalizePair(tileOffset, 'tileOffset') : null
  const completeResolution = !hasFullResolution
    ? resolution
    : normalizePair(fullResolution, 'fullResolution', { positive: true })
  // The default camera frames a sub-region only when the caller names both a
  // tile and the full frame it belongs to, matching the pre-existing region
  // contract; a lone `tileOffset` keeps the viewport camera.
  // `resolveTile` treats a typed array as malformed, so hand it plain pairs.
  const region = hasTileOffset && hasFullResolution
    ? {
      offset: [tile[0], tile[1]],
      fullResolution: [completeResolution[0], completeResolution[1]],
    }
    : null
  // Upstream's Pipeline computes these scalar reciprocals on the CPU and
  // uploads them as uniforms instead of dividing in-shader (relaxed-math
  // backends lower a division to an approximate reciprocal multiply). The
  // transpiled kernels read them as plain bindings, so build them the same
  // way: tiling uses the full image's aspect and dimensions, otherwise the
  // render's own.
  const aspectValue = finiteRatio(completeResolution[0], completeResolution[1], 'aspect')
  const aspectInvValue = finiteRatio(completeResolution[1], completeResolution[0], 'aspectInv')
  const inverseFull = new Float32Array([
    finiteRatio(1, completeResolution[0], 'invFullResolution[0]'),
    finiteRatio(1, completeResolution[1], 'invFullResolution[1]'),
  ])
  const resolvedViewGlobals = viewGlobals
    ? normalizeViewBindings(viewGlobals)
    : defaultViewBindings(width, height, region)
  return Object.freeze({
    renderScale: 1,
    speed: 0,
    seed: f32Uniform(seed, 'seed'),
    centerLoX: 0,
    centerLoY: 0,
    // Unbound GLSL uniforms are zero-initialized by WebGL. Effects that expose
    // their own scalar `size` parameter override this entry via `uniforms`.
    size: new Float32Array(4),
    motion: new Float32Array(4),
    ...uniforms,
    ...textures,
    // An effect that authors its own `seed` parameter lands the raw JS double on
    // `uniforms` — the render option is inert for it — so the spreads above
    // replace the narrowed value with a value that never went through
    // `f32Uniform`. Re-narrow whatever `uniforms` supplied. `uniforms` may be
    // null or absent (the spread tolerates both), so the lookup is optional.
    seed: f32Uniform(uniforms?.seed === undefined ? seed : uniforms.seed, 'seed'),
    resolution,
    fullResolution: completeResolution,
    tileOffset: tile ?? new Float32Array(2),
    aspectRatio: aspectValue,
    aspect: aspectValue,
    aspectInv: aspectInvValue,
    invFullResolution: inverseFull,
    time: f32Uniform(time, 'time'),
    globalTime: f32Uniform(time, 'time'),
    deltaTime: f32Uniform(deltaTime, 'deltaTime'),
    frame,
    ...resolvedViewGlobals,
  })
}

export function bindCanonicalKernel(factory, options) {
  return bindGlslKernel(factory, createCanonicalBindings(options))
}
