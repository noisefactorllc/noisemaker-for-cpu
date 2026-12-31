// Shared program camera contract ported from upstream shaders/src/scene/camera-contract.js.
import { degToRad, lookAtMatrix, mat4, orthographicMatrix, perspectiveMatrix } from './camera-math.js'

export const WORLD = Object.freeze({
  handedness: 'right',
  right: Object.freeze([1, 0, 0]),
  up: Object.freeze([0, 1, 0]),
  towardViewer: Object.freeze([0, 0, 1]),
  topSeenFromAbove: Object.freeze([0, 0, -1]),
  unitVolume: Object.freeze([-1, 1]),
})

export const ANGLES = Object.freeze({
  unit: 'degrees',
  positive: 'right-hand',
  eulerOrder: Object.freeze(['x', 'y', 'z']),
})

export const IMAGE = Object.freeze({
  origin: 'bottom-left',
  x: 'right',
  y: 'up',
  range: Object.freeze([0, 1]),
})

export const IMAGE_COORD_GLSL = `vec2 nmImageCoord(vec2 fragCoord, vec2 tileOffset, vec2 fullResolution) {
    return (fragCoord + tileOffset) / fullResolution;
}`

export const IMAGE_COORD_WGSL = `fn nmImageCoord(fragCoord: vec2<f32>, tileOffset: vec2<f32>, fullResolution: vec2<f32>) -> vec2<f32> {
    return (fragCoord + tileOffset) / fullResolution;
}`

function field(type, value, min, max) {
  return Object.freeze({
    type,
    default: Array.isArray(value) ? Object.freeze(value) : value,
    range: Object.freeze([min, max]),
  })
}

export const CAMERA_FIELDS = Object.freeze({
  pos: field('vec3', [0, 0, 5], -100, 100),
  target: field('vec3', [0, 0, 0], -100, 100),
  up: field('vec3', [0, 1, 0], -1, 1),
  fov: field('float', 60, 1, 179),
  height: field('float', 2, 0.01, 100),
  near: field('float', 0.1, 0.0001, 10000),
  far: field('float', 1000, 0.0001, 10000),
})

export function defaultProgramCamera() {
  const camera = {}
  for (const [name, spec] of Object.entries(CAMERA_FIELDS)) {
    camera[name] = spec.type === 'vec3' ? [...spec.default] : spec.default
  }
  return camera
}

export function hasFiniteProjection(fov) {
  // A positive-but-subnormal fov (e.g. 1e-37) narrows tan(fov/2) below the
  // float32 floor, so `1/tan` overflows to Infinity and every projection
  // matrix — plus the inverse view-projection — comes out non-finite.
  return Number.isFinite(Math.fround(1 / Math.tan(degToRad(fov) * 0.5)))
}

// The CPU view builds `viewProjection = projection * view` in float32 and then
// inverts it. For a near that is small relative to far (e.g. near 1e-10, far
// 1000) the float32 `(far + near) / (near - far)` term rounds to exactly -1
// and the perspective matrix collapses to a singular one: `mat4.invert`
// returns null and ViewContext silently fills `inverseViewProjection` with
// zeros, leaving every world-space reconstruction at the origin. Testing
// `near + far > far` instead is unsound in both directions - it accepts
// near 1e-10/far 1000, which is singular, and rejects near 0.0001/far 1e4,
// which inverts cleanly.
//
// Probe the matrix the renderer actually inverts: `projection * view` built
// from the camera's own pos/target/up. Inverting the projection alone is not
// equivalent - for near 1e-7/far 100 the float32 projection inverts cleanly
// while `projection * view` at the default eye does not, so a projection-only
// probe waved through a camera whose inverse view-projection is all zeros.
//
// Aspect is part of the probe, not a constant: `latch` divides by
// `width / height`, so the float32 `f / aspect` term and the whole elimination
// differ from one frame size to the next. Probing aspect 1 alone misses
// cameras that invert at 1:1 but collapse at 16:9 - fov 85.55845792844967,
// near 2.02437119674791e-8, far 524.9215674171114, pos [-52.1, 13.7, 88.2]
// inverts at 1:1 and yields sixteen zeros at 16:9 - and accepting those
// re-opens the exact zeroed-inverse upload this guard exists to close. Sweep a
// fixed set spanning the aspect ratios `latch` can see; it is not a per-frame
// check (the renderer re-latches at the real size), it is a bound that refuses
// a camera whose inverse is fragile enough to depend on the frame aspect.
const PROBE_ASPECTS = Object.freeze([1 / 4, 9 / 16, 1, 16 / 9, 4])
const VIEW_PROBE = new Float32Array(16)
const VIEW_PROJECTION_PROBE = new Float32Array(16)
const VIEW_PROJECTION_INVERSE = new Float32Array(16)

function probeProjection(out, camera, aspect, orthographic) {
  if (orthographic) {
    orthographicMatrix(out, camera.height, aspect, camera.near, camera.far)
  } else {
    perspectiveMatrix(out, camera.fov, aspect, camera.near, camera.far)
  }
  return out
}

export function preservesInverseViewProjection(camera) {
  // ViewContext always latches both projection sets and inverts both the
  // perspective and the orthographic view-projection; `writeGlobals` picks one.
  lookAtMatrix(VIEW_PROBE, camera.pos, camera.target, camera.up)
  if (!VIEW_PROBE.every(Number.isFinite)) return false
  for (const aspect of PROBE_ASPECTS) {
    for (const orthographic of [false, true]) {
      const projection = probeProjection(VIEW_PROJECTION_PROBE, camera, aspect, orthographic)
      if (!projection.every(Number.isFinite)) return false
      mat4.multiply(VIEW_PROJECTION_PROBE, projection, VIEW_PROBE)
      if (!VIEW_PROJECTION_PROBE.every(Number.isFinite)) return false
      if (!mat4.invert(VIEW_PROJECTION_INVERSE, VIEW_PROJECTION_PROBE)) return false
      if (!VIEW_PROJECTION_INVERSE.every(Number.isFinite)) return false
    }
  }
  return true
}

export function validateProgramCamera(camera) {
  if (camera === null || typeof camera !== 'object' || Array.isArray(camera)) {
    throw new TypeError('camera must be an object')
  }
  for (const name of Object.keys(camera)) {
    if (!Object.hasOwn(CAMERA_FIELDS, name)) throw new TypeError(`camera has no field '${name}'`)
  }
  for (const [name, spec] of Object.entries(CAMERA_FIELDS)) {
    const value = camera[name]
    if (spec.type === 'vec3') {
      const valid = value != null && typeof value === 'object' && value.length === 3 &&
        [0, 1, 2].every((i) => typeof value[i] === 'number' && Number.isFinite(value[i]))
      if (!valid) throw new TypeError(`camera.${name} must be three finite numbers`)
    } else if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`camera.${name} must be a finite number`)
    }
  }
  if ([0, 1, 2].every((i) => Math.fround(camera.pos[i]) === Math.fround(camera.target[i]))) {
    throw new RangeError('camera.pos must not equal camera.target')
  }
  if (!(camera.fov > 0 && camera.fov <= 179)) {
    throw new RangeError(`camera.fov must be greater than 0 and at most 179 degrees (got ${camera.fov})`)
  }
  // A positive-but-subnormal fov (e.g. 1e-37) narrows tan(fov/2) below the
  // float32 floor, so `1/tan` overflows to Infinity and every projection
  // matrix — plus the inverse view-projection — comes out non-finite.
  if (!hasFiniteProjection(camera.fov)) {
    throw new RangeError(`camera.fov must be large enough for a finite projection (got ${camera.fov})`)
  }
  if (!(camera.height > 0)) {
    throw new RangeError(`camera.height must be greater than 0 (got ${camera.height})`)
  }
  if (!(camera.near > 0)) {
    throw new RangeError(`camera.near must be greater than 0 (got ${camera.near})`)
  }
  if (!(camera.far > camera.near)) {
    throw new RangeError(`camera.far must be greater than camera.near (got ${camera.far})`)
  }
  // VIEW_GLOBALS are uploaded as float32 (viewNear/viewFar/viewTanHalfFov/…),
  // so a finite double above the float32 range (e.g. far 1e308) would narrow to
  // Infinity and the kernel would refuse the frame with a TypeError instead of
  // the camera being refused up front with ERR_CAMERA_REFUSED. Reject any field
  // that does not survive the narrowing at this boundary. This runs before the
  // invertibility probe, whose float32 matrix would otherwise report the same
  // field as a singular near/far pair and mask the specific reason.
  for (const [name, spec] of Object.entries(CAMERA_FIELDS)) {
    const narrow = (value) => Number.isFinite(Math.fround(value))
    const finite32 = spec.type === 'vec3' ? camera[name].every(narrow) : narrow(camera[name])
    if (!finite32) {
      throw new RangeError(`camera.${name} must fit in a float32 (got ${camera[name]})`)
    }
  }
  // `near` so small relative to `far` that the float32 projection collapses to
  // a singular matrix leaves the inverse view-projection zeroed out; the CPU
  // path would then silently upload sixteen zeros instead of refusing the
  // frame.
  if (!preservesInverseViewProjection(camera)) {
    throw new RangeError(`camera.near is too small relative to camera.far for an invertible view-projection (got near ${camera.near}, far ${camera.far})`)
  }
  return camera
}

function applyCameraFields(camera, fields) {
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new TypeError('camera fields must be an object')
  }
  const next = { ...camera._state }
  for (const [name, value] of Object.entries(fields)) {
    if (!Object.hasOwn(CAMERA_FIELDS, name)) throw new TypeError(`camera has no field '${name}'`)
    next[name] = CAMERA_FIELDS[name].type === 'vec3' && value != null && typeof value === 'object'
      ? Array.from(value)
      : value
  }
  camera._state = validateProgramCamera(next)
}

export class ProgramCamera {
  constructor(fields) {
    this._state = defaultProgramCamera()
    Object.defineProperty(this, '_written', { value: new Set(), enumerable: false })
    Object.seal(this)
    if (fields !== undefined) this.set(fields)
  }

  set(fields) {
    applyCameraFields(this, fields)
    for (const name of Object.keys(fields)) this._written.add(name)
    return this
  }

  toJSON() {
    const out = {}
    for (const name of Object.keys(CAMERA_FIELDS)) out[name] = this[name]
    return out
  }
}

export function commitProgramCamera(camera, fields) {
  applyCameraFields(camera, fields)
  return camera
}

export function programCameraWrites(camera) {
  return camera._written
}

export function clearProgramCameraWrites(camera) {
  camera._written.clear()
}

for (const [name, spec] of Object.entries(CAMERA_FIELDS)) {
  Object.defineProperty(ProgramCamera.prototype, name, {
    get() {
      const value = this._state[name]
      return spec.type === 'vec3' ? Object.freeze([...value]) : value
    },
    set(value) {
      this.set({ [name]: value })
    },
    enumerable: true,
    configurable: false,
  })
}

export function programCameraState(camera) {
  return camera._state
}

export function viewMatrix(out, camera) {
  return lookAtMatrix(out, camera.pos, camera.target, camera.up)
}

export function toWebGPUClip(m) {
  for (let column = 0; column < 4; column += 1) {
    const i = column * 4
    m[i + 1] = -m[i + 1]
    m[i + 2] = (m[i + 2] + m[i + 3]) * 0.5
  }
  return m
}

export function projectionMatrix(out, camera, output, { projection = 'perspective', backend = 'webgl2' } = {}) {
  if (!(output?.width > 0 && output?.height > 0)) {
    throw new RangeError('the output must have a positive width and height')
  }
  const aspect = output.width / output.height
  if (projection === 'perspective') {
    perspectiveMatrix(out, camera.fov, aspect, camera.near, camera.far)
  } else if (projection === 'orthographic') {
    orthographicMatrix(out, camera.height, aspect, camera.near, camera.far)
  } else {
    throw new RangeError(`unknown projection '${projection}'`)
  }
  if (backend === 'webgpu') {
    toWebGPUClip(out)
  } else if (backend !== 'webgl2') {
    throw new RangeError(`unknown backend '${backend}'`)
  }
  return out
}
