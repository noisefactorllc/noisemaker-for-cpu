import assert from 'node:assert/strict'
import test from 'node:test'

import { CpuRenderer, Surface, compileDsl, createDefaultRegistry, kernelFactories, kernels } from '../src/index.js'
import { bindCanonicalKernel } from '../src/csl/glsl-kernel.js'
import { pointsBillboardRenderDepositAdapter } from '../src/effects/cpu/billboard-deposit.js'
import { ViewContext } from '../src/runtime/view-context.js'

const registry = createDefaultRegistry()

function makeRenderer() {
  return new CpuRenderer({ registry, kernels, kernelFactories })
}

test('GAP-121: points/heightGrid agent pass quantizes halfway diffuse values to rgba8 round-half-up (128/255)', () => {
  const factory = kernelFactories.get('points/heightGrid:agent')
  assert.equal(typeof factory, 'function')

  const diffuseTex = new Surface(4, 4)
  diffuseTex.clear([0, 0, 0.5, 0.5])
  const heightTex = new Surface(4, 4)
  heightTex.clear([0.25, 0.25, 0.25, 1])
  const xyzTex = new Surface(4, 4)
  const velTex = new Surface(4, 4)
  velTex.clear([0, 0, 0, 1])

  const outXYZ = new Surface(4, 4)
  const outVel = new Surface(4, 4)
  const outRGBA = new Surface(4, 4)

  const renderer = makeRenderer()
  const kernel = bindCanonicalKernel(factory, {
    width: 4,
    height: 4,
    uniforms: { gridScale: 80, heightScale: 10, heightOffset: 0 },
    textures: { xyzTex, velTex, heightTex, diffuseTex },
  })
  const outputsByName = { outXYZ, outVel, outRGBA }
  const surfaceList = factory.outputNames.map((name) => outputsByName[name])
  renderer.runCanonicalMrtPass({
    kernel,
    destinations: surfaceList,
    uniforms: { gridScale: 80, heightScale: 10, heightOffset: 0 },
    textures: { xyzTex, velTex, heightTex, diffuseTex },
    time: 0,
    seed: 1,
  })

  const expectedHalfByte = 128 / 255
  for (let i = 0; i < outRGBA.data.length; i += 4) {
    assert.equal(outRGBA.data[i], 0)
    assert.equal(outRGBA.data[i + 1], 0)
    assert.ok(Math.abs(outRGBA.data[i + 2] - expectedHalfByte) < 1e-6,
      `expected blue quantized to 128/255 (${expectedHalfByte}), got ${outRGBA.data[i + 2]}`)
    assert.ok(Math.abs(outRGBA.data[i + 3] - expectedHalfByte) < 1e-6,
      `expected alpha quantized to 128/255 (${expectedHalfByte}), got ${outRGBA.data[i + 3]}`)
    assert.equal(Math.floor(outRGBA.data[i + 2] * 255), 128, 'quantized 128/255 must survive truncating unorm8 conversion')
    assert.equal(Math.floor(outRGBA.data[i + 3] * 255), 128, 'quantized 128/255 must survive truncating unorm8 conversion')
  }
})

test('renderLandscape3d reads the program camera in both voxel and isosurface modes and converts degree rotation without mutating params', () => {
  const renderer = makeRenderer()
  const baseBody = (filtering) => `
heightmap3d(heightTex: testPattern(pattern: gradient), tex: testPattern(pattern: colorBars), volumeSize: x16, heightScale: 0.6, baseHeight: 0.1)
  .renderLandscape3d(filtering: ${filtering}, viewMode: perspective, rotation: vec3(35.5, 28.6, 0), translation: vec3(0, 0.3, 0), zoom: 0.8, bgAlpha: 0)
  .write(o0)
render(o0)`

  for (const filtering of ['voxel', 'isosurface']) {
    const nearCam = renderer.render(
      `search synth, synth3d, render\ncamera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n${baseBody(filtering)}`,
      { width: 48, height: 40, seed: 1, time: 0 },
    )
    const wideCam = renderer.render(
      `search synth, synth3d, render\ncamera(pos: [0, 0, 4], target: [0, 0, 0], up: [0, 1, 0], fov: 90, height: 2)\n${baseBody(filtering)}`,
      { width: 48, height: 40, seed: 1, time: 0 },
    )
    const nearRgba = nearCam.toRgba8()
    const wideRgba = wideCam.toRgba8()
    assert.ok(nearCam.surface.data.every((v) => Number.isFinite(v)), `${filtering}: finite pixels`)
    const litNear = nearRgba.filter((_, i) => i % 4 === 3 && nearRgba[i] > 0).length
    const litWide = wideRgba.filter((_, i) => i % 4 === 3 && wideRgba[i] > 0).length
    assert.ok(litNear > litWide && litWide > 0, `${filtering}: farther wider camera must shrink terrain (${litNear} vs ${litWide})`)
  }

  // Degree rotation conversion runs on a copy and never mutates params or baseUniforms.
  const plan = compileDsl(`search synth, synth3d, render\ncamera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n${baseBody('isosurface')}`, registry)
  const landscapeStep = plan.chains[0].steps.find((s) => s.definition.id === 'render/renderLandscape3d')
  const before = structuredClone(landscapeStep.params.rotation)
  const converted = renderer.passUniforms(landscapeStep.definition.passes[0], landscapeStep.params, { rotation: landscapeStep.params.rotation }, 'render/renderLandscape3d')
  assert.deepEqual(landscapeStep.params.rotation, before, 'step params rotation must remain in degrees')
  assert.ok(Math.abs(converted.rotation[0] - (35.5 * Math.PI) / 180) < 1e-12)
  assert.ok(Math.abs(converted.rotation[1] - (28.6 * Math.PI) / 180) < 1e-12)
  const untouched = renderer.passUniforms({}, { rotation: [90, 0, 0] }, { rotation: [90, 0, 0] }, 'filter/rotate')
  assert.deepEqual(untouched.rotation, [90, 0, 0], 'non-camera effects must not have rotation converted')
})

test('pointsRender and pointsBillboardRender respond to program camera position, fov, and depth sort order', async () => {
  const renderer = makeRenderer()
  const pointsBody = `
testPattern(pattern: gradient).write(o1)
testPattern(pattern: colorBars).write(o2)
solid().pointsEmit(stateSize: x64, iterationCount: 1).heightGrid(heightTex: read(o1), diffuseTex: read(o2), gridScale: 64, heightScale: 18)
  .pointsRender(viewMode: perspective, rotation: vec3(31.512679, 0, 0), translation: vec3(0, -0.25, 0.3), zoom: 0.8, density: 100, intensity: 0, inputIntensity: 0, matteOpacity: 0)
  .write(o0)
render(o0)`

  const pClose = Buffer.from(renderer.render(
    `search synth, points, render\ncamera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n${pointsBody}`,
    { width: 64, height: 64, seed: 1, time: 0 },
  ).toRgba8())
  const pFar = Buffer.from(renderer.render(
    `search synth, points, render\ncamera(pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)\n${pointsBody}`,
    { width: 64, height: 64, seed: 1, time: 0 },
  ).toRgba8())
  assert.notDeepEqual(pClose, pFar, 'moving program camera must move pointsRender perspective deposits')

  // Sync and async render must agree byte-for-byte on migrated billboard alpha-sorted rendering.
  const billboardDsl = `search synth, points, render
migration 1
camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
testPattern(pattern: gradient).write(o1)
testPattern(pattern: colorBars).write(o2)
solid().pointsEmit(stateSize: x64, iterationCount: 1).heightGrid(heightTex: read(o1), diffuseTex: read(o2), gridScale: 64, heightScale: 20)
  .pointsBillboardRender(blendMode: alpha, depositOpacity: 100, viewMode: perspective, shapeMode: circle, rotation: vec3(35, 25, 0), translation: vec3(0, -0.2, 0.2), zoom: 0.8, pointSize: 4, density: 100, intensity: 0, inputIntensity: 0)
  .write(o0)
render(o0)`

  const bSync = Buffer.from(renderer.render(billboardDsl, { width: 48, height: 48, seed: 1, time: 0 }).toRgba8())
  const bAsync = Buffer.from((await renderer.renderAsync(billboardDsl, { width: 48, height: 48, seed: 1, time: 0 })).toRgba8())
  assert.deepEqual(bSync, bAsync, 'sync and async billboard renders must match identically')

  // Viewing from opposite Z flips depthKeys order for overlapping alpha billboards.
  const bBack = Buffer.from(renderer.render(
    billboardDsl.replace('pos: [0, 0, 2]', 'pos: [0, 0, -2]'),
    { width: 48, height: 48, seed: 1, time: 0 },
  ).toRgba8())
  assert.notDeepEqual(bSync, bBack, 'moving program camera to opposite side must change alpha-sorted billboard render')
})

test('pointsBillboardRender uses fullResolution for pixelToNdc on quarter-res defocus targets', () => {
  const xyzTex = new Surface(1, 1)
  xyzTex.data.set([0, 0, 0, 1]) // world origin -> depth 2 under camera at z=2
  const rgbaTex = new Surface(1, 1)
  rgbaTex.data.set([1, 1, 1, 1])
  const spriteMeanTex = new Surface(5, 5)
  spriteMeanTex.data.fill(1)

  const viewContext = new ViewContext()
  viewContext.camera.set({ pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2 })
  viewContext.latch(64, 64, null)
  const viewGlobals = viewContext.writeGlobals({}, 'webgl2')

  const quarterDest = new Surface(16, 16)
  const fullBindings = {
    fullResolution: [64, 64],
    resolution: [16, 16],
    tileOffset: [0, 0],
    aspect: 1,
    viewGlobals,
  }
  const resQuarter = pointsBillboardRenderDepositAdapter({
    pass: { name: 'deposit_defocus', program: 'deposit', blend: true },
    uniforms: {
      density: 100,
      viewMode: 2,
      blendMode: 0,
      blurLayer: 1,
      shapeMode: 1,
      depositOpacity: 100,
      pointSize: 4,
      sizeVariation: 0,
      rotationVar: 0,
      seed: 0,
      rotation: [0, 0, 0],
      translation: [0, 0, 0],
      zoom: 1,
      aperture: 12,
      focalDistance: 0.5,
    },
    bindings: fullBindings,
    inputs: { xyzTex, rgbaTex, spriteTex: new Surface(1, 1), spriteMeanTex },
    destination: quarterDest,
  })
  // Without fullResolution, pixelToNdc = 2/16 would bloat the quad 4x across all 256 pixels;
  // with fullResolution = [64, 64], the blurred footprint covers a compact center region.
  assert.ok(resQuarter.pixels > 0 && resQuarter.pixels < 120,
    `quarter-res defocus footprint must scale against fullResolution, covered ${resQuarter.pixels} pixels`)
})

// Defocus deposits are split into a sharp layer and a blur layer whose per-particle weights are
// complementary (1 - w and w). A focal distance must therefore hand a particle off from one layer
// to the other without ever leaving both empty, or the particle silently disappears at that depth.
function defocusLayerEnergy({ focalDistance, blurLayer, aperture = 8, blendMode = 0 }) {
  const xyzTex = new Surface(1, 1)
  xyzTex.data.set([0, 0, 0, 1]) // world origin -> depth 2 under the camera at z=2
  const rgbaTex = new Surface(1, 1)
  rgbaTex.data.set([1, 1, 1, 1])
  const spriteMeanTex = new Surface(5, 5)
  spriteMeanTex.data.fill(1)
  const destination = new Surface(16, 16)
  const { pixels } = pointsBillboardRenderDepositAdapter({
    pass: { name: 'deposit_defocus', program: 'deposit', blend: true },
    uniforms: {
      density: 100,
      viewMode: 2,
      blendMode,
      blurLayer,
      shapeMode: 1,
      depositOpacity: 100,
      pointSize: 4,
      sizeVariation: 0,
      rotationVar: 0,
      seed: 0,
      rotation: [0, 0, 0],
      translation: [0, 0, 0],
      zoom: 1,
      aperture,
      focalDistance,
    },
    inputs: { xyzTex, rgbaTex, spriteTex: new Surface(1, 1), spriteMeanTex },
    destination,
  })
  let energy = 0
  for (let i = 3; i < destination.data.length; i += 4) energy += destination.data[i]
  return { pixels, energy }
}

test('pointsBillboardRender hands particles between the defocus layers without dropping them', () => {
  // Sweep from in front of the focus plane, through it, and behind it.
  for (const focalDistance of [4, 3, 2, 1, 0.5, 0, -2]) {
    const sharp = defocusLayerEnergy({ focalDistance, blurLayer: 0 })
    const blur = defocusLayerEnergy({ focalDistance, blurLayer: 1 })
    assert.ok(sharp.energy >= 0 && blur.energy >= 0, `focal ${focalDistance}: layer energy must stay non-negative`)
    assert.ok(
      sharp.energy + blur.energy > 0,
      `focal ${focalDistance}: a particle inside the frame must draw in at least one defocus layer`,
    )
    assert.ok(
      Math.max(sharp.pixels, blur.pixels) <= sharp.pixels + blur.pixels,
      `focal ${focalDistance}: layers must partition coverage, never cancel it`,
    )
  }

  // Far from the focus plane the wide blur footprint fully replaces the sharp one ...
  const deepSharp = defocusLayerEnergy({ focalDistance: 0, blurLayer: 0 })
  const deepBlur = defocusLayerEnergy({ focalDistance: 0, blurLayer: 1 })
  assert.equal(deepSharp.pixels, 0, 'the sharp layer must be fully suppressed at maximum defocus')
  assert.ok(deepBlur.pixels > 0 && deepBlur.pixels <= 16 * 16, 'the blur layer must cover the frame at maximum defocus')
  assert.ok(deepBlur.pixels > defocusLayerEnergy({ focalDistance: 2, blurLayer: 1 }).pixels,
    'a defocused particle must spread wider than an in-focus one')

  // ... and near the focus plane the blur layer draws nothing, so focus stays crisp.
  const nearBlur = defocusLayerEnergy({ focalDistance: 3, blurLayer: 1 })
  const nearSharp = defocusLayerEnergy({ focalDistance: 3, blurLayer: 0 })
  assert.equal(nearBlur.pixels, 0, 'the blur layer must stay empty near the focus plane')
  assert.ok(nearSharp.pixels > 0, 'the sharp layer must draw near the focus plane')

  // Both layers stay off when their pass conditions are not met (aperture 0, or a non-additive blend).
  assert.deepEqual(defocusLayerEnergy({ focalDistance: 0, blurLayer: 1, aperture: 0 }), { pixels: 0, energy: 0 })
  assert.deepEqual(defocusLayerEnergy({ focalDistance: 0, blurLayer: 1, blendMode: 1 }), { pixels: 0, energy: 0 })
  // The sharp layer is not gated the same way: it still draws with no aperture.
  assert.ok(defocusLayerEnergy({ focalDistance: 3, blurLayer: 0, aperture: 0 }).pixels > 0)
})
