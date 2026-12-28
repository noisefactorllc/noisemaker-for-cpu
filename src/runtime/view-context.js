// Shared camera view context ported from upstream shaders/src/renderer/view-context.js.
import { ProgramCamera, programCameraState, toWebGPUClip } from './camera-contract.js'
import {
  degToRad,
  lookAtMatrix,
  mat4,
  orthographicMatrix,
  perspectiveMatrix,
  tileFrustumMatrix,
  tileOrthographicMatrix,
} from './camera-math.js'

export const VIEW_GLOBALS = Object.freeze({
  viewMatrix: 'mat4',
  projectionMatrix: 'mat4',
  inverseViewProjection: 'mat4',
  viewPosition: 'vec3',
  viewNear: 'float',
  viewFar: 'float',
  viewTanHalfFov: 'float',
  viewOrthoHeight: 'float',
})

const BACKENDS = ['webgl2', 'webgpu']
const PROJECTIONS = ['perspective', 'orthographic']

export function resolveTile(region, width, height) {
  if (!region) return null
  const { offset, fullResolution } = region
  if (!Array.isArray(offset) || offset.length !== 2) return null
  if (!Array.isArray(fullResolution) || fullResolution.length !== 2) return null
  const [x, y] = offset
  const [fullWidth, fullHeight] = fullResolution
  for (const value of [x, y, fullWidth, fullHeight]) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
  }
  if (fullWidth <= 0 || fullHeight <= 0) return null
  if (x === 0 && y === 0 && fullWidth === width && fullHeight === height) return null
  return { x, y, width, height, fullWidth, fullHeight }
}

function matrixSet() {
  return {
    projection: mat4.create(),
    viewProjection: mat4.create(),
    inverseViewProjection: mat4.create(),
  }
}

function copyInto(out, values, length) {
  for (let i = 0; i < length; i += 1) out[i] = values[i]
  return out
}

export class ViewContext {
  constructor(camera = new ProgramCamera()) {
    this.camera = camera
    this.width = 1
    this.height = 1
    this.aspect = 1
    this.tileRegion = null
    this.tile = null
    this.renderScale = 1
    this.position = [0, 0, 5]
    this.target = [0, 0, 0]
    this.up = [0, 1, 0]
    this.fov = 60
    this.orthoHeight = 2
    this.near = 0.1
    this.far = 1000
    this.tanHalfFov = Math.tan(degToRad(this.fov) * 0.5)
    this.viewMatrix = mat4.create()
    this._sets = {}
    for (const backend of BACKENDS) {
      this._sets[backend] = {}
      for (const projection of PROJECTIONS) this._sets[backend][projection] = matrixSet()
    }
    this._clip = new Float32Array(4)
    this.held = false
  }

  hold() {
    this.held = true
    return this
  }

  release() {
    this.held = false
    return this
  }

  copyFrom(view) {
    this.camera = view.camera
    this.width = view.width
    this.height = view.height
    this.aspect = view.aspect
    this.tileRegion = view.tileRegion
    this.tile = view.tile
    this.renderScale = view.renderScale
    copyInto(this.position, view.position, 3)
    copyInto(this.target, view.target, 3)
    copyInto(this.up, view.up, 3)
    this.fov = view.fov
    this.orthoHeight = view.orthoHeight
    this.near = view.near
    this.far = view.far
    this.tanHalfFov = view.tanHalfFov
    copyInto(this.viewMatrix, view.viewMatrix, 16)
    for (const backend of BACKENDS) {
      for (const projection of PROJECTIONS) {
        const out = this._sets[backend][projection]
        const from = view._sets[backend][projection]
        copyInto(out.projection, from.projection, 16)
        copyInto(out.viewProjection, from.viewProjection, 16)
        copyInto(out.inverseViewProjection, from.inverseViewProjection, 16)
      }
    }
    return this
  }

  latch(width, height, tileRegion = null, camera = this.camera) {
    // A zero, negative, or non-finite size would make `aspect` NaN/Infinity and
    // silently poison every projection matrix, so reject it at the boundary.
    for (const [name, value] of [['width', width], ['height', height]]) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new TypeError(`ViewContext.latch requires a finite positive ${name}, received ${String(value)}`)
      }
    }
    this.camera = camera
    const state = programCameraState(camera)
    this.width = width
    this.height = height
    this.tileRegion = tileRegion
    this.renderScale = tileRegion?.renderScale ?? 1
    const tile = resolveTile(tileRegion, width, height)
    this.tile = tile
    this.aspect = tile ? tile.fullWidth / tile.fullHeight : width / height
    copyInto(this.position, state.pos, 3)
    copyInto(this.target, state.target, 3)
    copyInto(this.up, state.up, 3)
    this.fov = state.fov
    this.orthoHeight = state.height
    this.near = state.near
    this.far = state.far
    this.tanHalfFov = Math.tan(degToRad(state.fov) * 0.5)

    lookAtMatrix(this.viewMatrix, state.pos, state.target, state.up)
    const gl = this._sets.webgl2
    if (tile) {
      tileFrustumMatrix(gl.perspective.projection, state.fov, state.near, state.far, tile)
      tileOrthographicMatrix(gl.orthographic.projection, state.height, state.near, state.far, tile)
    } else {
      perspectiveMatrix(gl.perspective.projection, state.fov, width / height, state.near, state.far)
      orthographicMatrix(gl.orthographic.projection, state.height, width / height, state.near, state.far)
    }
    for (const projection of PROJECTIONS) {
      toWebGPUClip(copyInto(this._sets.webgpu[projection].projection, gl[projection].projection, 16))
      for (const backend of BACKENDS) {
        const set = this._sets[backend][projection]
        mat4.multiply(set.viewProjection, set.projection, this.viewMatrix)
        if (!mat4.invert(set.inverseViewProjection, set.viewProjection)) set.inverseViewProjection.fill(0)
      }
    }
    return this
  }

  matrices(backend = 'webgl2', projection = 'perspective') {
    const set = this._sets[backend]?.[projection]
    if (!set) throw new RangeError(`no view matrices for backend '${backend}' and projection '${projection}'`)
    return set
  }

  worldToView(out, point) {
    const m = this.viewMatrix
    const x = point[0]
    const y = point[1]
    const z = point[2]
    out[0] = m[0] * x + m[4] * y + m[8] * z + m[12]
    out[1] = m[1] * x + m[5] * y + m[9] * z + m[13]
    out[2] = m[2] * x + m[6] * y + m[10] * z + m[14]
    return out
  }

  viewToClip(out, point, { backend = 'webgl2', projection = 'perspective' } = {}) {
    const m = this.matrices(backend, projection).projection
    const x = point[0]
    const y = point[1]
    const z = point[2]
    for (let row = 0; row < 4; row += 1) {
      out[row] = m[row] * x + m[4 + row] * y + m[8 + row] * z + m[12 + row]
    }
    return out
  }

  pixelToWorld(out, x, y, depth, { backend = 'webgl2', projection = 'perspective' } = {}) {
    const m = this.matrices(backend, projection).inverseViewProjection
    const tile = this.tile
    const left = tile ? tile.x : 0
    const bottom = tile ? tile.y : 0
    const width = tile ? tile.width : this.width
    const height = tile ? tile.height : this.height
    const ndcX = 2 * (x - left) / width - 1
    const imageY = 2 * (y - bottom) / height - 1
    const ndcY = backend === 'webgpu' ? -imageY : imageY
    const ndcZ = backend === 'webgpu' ? depth : 2 * depth - 1
    const clip = this._clip
    for (let row = 0; row < 4; row += 1) {
      clip[row] = m[row] * ndcX + m[4 + row] * ndcY + m[8 + row] * ndcZ + m[12 + row]
    }
    out[0] = clip[0] / clip[3]
    out[1] = clip[1] / clip[3]
    out[2] = clip[2] / clip[3]
    return out
  }

  writeGlobals(globals, backend) {
    const set = this.matrices(backend, 'perspective')
    if (!Array.isArray(globals.viewMatrix)) globals.viewMatrix = new Array(16).fill(0)
    if (!Array.isArray(globals.projectionMatrix)) globals.projectionMatrix = new Array(16).fill(0)
    if (!Array.isArray(globals.inverseViewProjection)) globals.inverseViewProjection = new Array(16).fill(0)
    if (!Array.isArray(globals.viewPosition)) globals.viewPosition = [0, 0, 0]
    copyInto(globals.viewMatrix, this.viewMatrix, 16)
    copyInto(globals.projectionMatrix, set.projection, 16)
    copyInto(globals.inverseViewProjection, set.inverseViewProjection, 16)
    copyInto(globals.viewPosition, this.position, 3)
    globals.viewNear = this.near
    globals.viewFar = this.far
    globals.viewTanHalfFov = this.tanHalfFov
    globals.viewOrthoHeight = this.orthoHeight
    return globals
  }
}
