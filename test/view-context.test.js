import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ANGLES,
  CAMERA_FIELDS,
  IMAGE,
  IMAGE_COORD_GLSL,
  IMAGE_COORD_WGSL,
  ProgramCamera,
  WORLD,
  clearProgramCameraWrites,
  commitProgramCamera,
  defaultProgramCamera,
  programCameraState,
  programCameraWrites,
  projectionMatrix,
  validateProgramCamera,
  viewMatrix,
} from '../src/runtime/camera-contract.js'
import { mat4, viewUp } from '../src/runtime/camera-math.js'
import { VIEW_GLOBALS, ViewContext, resolveTile } from '../src/runtime/view-context.js'

function assertCloseArray(actual, expected, tolerance = 1e-5, label = 'array') {
  assert.equal(actual.length, expected.length, `${label} length`)
  for (let i = 0; i < expected.length; i += 1) {
    assert.ok(
      Number.isFinite(actual[i]) && Math.abs(actual[i] - expected[i]) <= tolerance,
      `${label}[${i}]: expected ${expected[i]}, got ${actual[i]}`,
    )
  }
}

test('camera-contract exposes right-handed world/angle/image constants and defaults', () => {
  assert.equal(WORLD.handedness, 'right')
  assert.deepEqual(WORLD.up, [0, 1, 0])
  assert.deepEqual(WORLD.towardViewer, [0, 0, 1])
  assert.equal(ANGLES.unit, 'degrees')
  assert.equal(IMAGE.origin, 'bottom-left')
  assert.match(IMAGE_COORD_GLSL, /nmImageCoord/)
  assert.match(IMAGE_COORD_WGSL, /nmImageCoord/)

  const defaults = defaultProgramCamera()
  assert.deepEqual(defaults, {
    pos: [0, 0, 5],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fov: 60,
    height: 2,
    near: 0.1,
    far: 1000,
  })
  assert.deepEqual(Object.keys(CAMERA_FIELDS), ['pos', 'target', 'up', 'fov', 'height', 'near', 'far'])
})

test('ProgramCamera validates whole updates atomically and separates host writes from runtime commits', () => {
  const cam = new ProgramCamera()
  assert.deepEqual(cam.pos, [0, 0, 5])
  assert.equal(cam.fov, 60)

  // Invalid whole update leaves prior state untouched.
  assert.throws(() => cam.set({ pos: [0, 0, 0] }), RangeError)
  assert.deepEqual(cam.pos, [0, 0, 5])
  assert.equal(programCameraWrites(cam).size, 0)

  // Valid simultaneous pos+target update succeeds and records host writes.
  cam.set({ pos: [1, 2, 3], target: [1, 2, 0] })
  assert.deepEqual(cam.pos, [1, 2, 3])
  assert.deepEqual(cam.target, [1, 2, 0])
  assert.deepEqual([...programCameraWrites(cam)], ['pos', 'target'])

  clearProgramCameraWrites(cam)
  assert.equal(programCameraWrites(cam).size, 0)

  // Runtime commit updates state without marking host writes.
  commitProgramCamera(cam, { fov: 45 })
  assert.equal(cam.fov, 45)
  assert.equal(programCameraState(cam).fov, 45)
  assert.equal(programCameraWrites(cam).size, 0)

  // Unknown field and sealed object reject cleanly.
  assert.throws(() => cam.set({ nope: 1 }), TypeError)
  assert.throws(() => validateProgramCamera({ ...defaultProgramCamera(), near: 10, far: 10 }), RangeError)
  assert.throws(() => validateProgramCamera({ ...defaultProgramCamera(), fov: 180 }), RangeError)
})

test('viewUp falls back cleanly when looking straight along up or with zero up', () => {
  const out = new Float32Array(3)
  viewUp(out, [0, 5, 0], [0, 0, 0], [0, 1, 0])
  assertCloseArray(out, [0, 0, -1], 1e-6, 'looking straight down along +Y up')

  viewUp(out, [0, -5, 0], [0, 0, 0], [0, 1, 0])
  assertCloseArray(out, [0, 0, 1], 1e-6, 'looking straight up along +Y up')

  viewUp(out, [0, 0, 5], [0, 0, 0], [0, 0, 0])
  assertCloseArray(out, [0, 1, 0], 1e-6, 'zero up defaults to +Y')

  viewUp(out, [0, 0, 5], [0, 0, 0], [0, 0, 1])
  assertCloseArray(out, [0, 1, 0], 1e-6, 'view parallel to +Z up falls back to +Y')
})

test('ViewContext computes perspective and orthographic matrices for webgl2 and webgpu with pixelToWorld round-trips', () => {
  assert.deepEqual(Object.keys(VIEW_GLOBALS), [
    'viewMatrix',
    'projectionMatrix',
    'inverseViewProjection',
    'viewPosition',
    'viewNear',
    'viewFar',
    'viewTanHalfFov',
    'viewOrthoHeight',
  ])

  const cam = new ProgramCamera({ pos: [2, 3, 7], target: [0, 0.5, 0], fov: 50, height: 4, near: 0.2, far: 200 })
  const ctx = new ViewContext(cam)
  ctx.latch(640, 360)

  const expectedView = viewMatrix(mat4.create(), cam)
  assertCloseArray(ctx.viewMatrix, expectedView, 1e-6, 'viewMatrix')

  for (const backend of ['webgl2', 'webgpu']) {
    for (const projection of ['perspective', 'orthographic']) {
      const expectedProj = projectionMatrix(mat4.create(), cam, { width: 640, height: 360 }, { backend, projection })
      const set = ctx.matrices(backend, projection)
      assertCloseArray(set.projection, expectedProj, 1e-6, `${backend}/${projection} projection`)

      // Project target to clip space, convert to pixel + depth, and round-trip through pixelToWorld.
      const viewPt = ctx.worldToView(new Float32Array(3), cam.target)
      const clipPt = ctx.viewToClip(new Float32Array(4), viewPt, { backend, projection })
      const ndcX = clipPt[0] / clipPt[3]
      const ndcY = clipPt[1] / clipPt[3]
      const ndcZ = clipPt[2] / clipPt[3]
      const imageY = backend === 'webgpu' ? -ndcY : ndcY
      const px = (ndcX + 1) * 0.5 * 640
      const py = (imageY + 1) * 0.5 * 360
      const depth = backend === 'webgpu' ? ndcZ : (ndcZ + 1) * 0.5
      const backWorld = ctx.pixelToWorld(new Float32Array(3), px, py, depth, { backend, projection })
      assertCloseArray(backWorld, cam.target, 1e-4, `${backend}/${projection} pixelToWorld`)
    }
  }

  // Tile sub-frustum and tile orthographic agree with the full-image camera at tile pixels.
  const full = new ViewContext(cam).latch(200, 100)
  const region = { offset: [50, 20], fullResolution: [200, 100], renderScale: 2 }
  assert.deepEqual(resolveTile(region, 100, 50), { x: 50, y: 20, width: 100, height: 50, fullWidth: 200, fullHeight: 100 })
  assert.equal(resolveTile({ offset: [0, 0], fullResolution: [200, 100] }, 200, 100), null)

  const tiled = new ViewContext(cam).latch(100, 50, region)
  assert.equal(tiled.aspect, 2)
  assert.equal(tiled.renderScale, 2)
  for (const backend of ['webgl2', 'webgpu']) {
    for (const projection of ['perspective', 'orthographic']) {
      const fullWorld = full.pixelToWorld(new Float32Array(3), 80, 35, 0.5, { backend, projection })
      const tileWorld = tiled.pixelToWorld(new Float32Array(3), 80, 35, 0.5, { backend, projection })
      assertCloseArray(tileWorld, fullWorld, 1e-4, `tile vs full ${backend}/${projection}`)
    }
  }

  // writeGlobals reuses arrays and writes every VIEW_GLOBALS entry.
  const globals = {}
  ctx.writeGlobals(globals, 'webgl2')
  assert.deepEqual(Object.keys(globals), Object.keys(VIEW_GLOBALS))
  assertCloseArray(globals.viewPosition, [2, 3, 7], 1e-6, 'globals.viewPosition')
  assert.equal(globals.viewNear, 0.2)
  assert.equal(globals.viewFar, 200)
  assert.equal(globals.viewOrthoHeight, 4)
})
