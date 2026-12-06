// Shared program camera contract ported from upstream shaders/src/scene/camera-contract.js.
import { lookAtMatrix, orthographicMatrix, perspectiveMatrix } from './camera-math.js'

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
  if (!(camera.height > 0)) {
    throw new RangeError(`camera.height must be greater than 0 (got ${camera.height})`)
  }
  if (!(camera.near > 0)) {
    throw new RangeError(`camera.near must be greater than 0 (got ${camera.near})`)
  }
  if (!(camera.far > camera.near)) {
    throw new RangeError(`camera.far must be greater than camera.near (got ${camera.far})`)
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
