// Display P3 color conversion, Display P3 frame export (clamped and gamut p3),
// and exported frame colorSpace metadata.
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CpuFrameExportAdapter,
  CpuRenderer,
  DISPLAY_P3_TO_SRGB,
  RenderResult,
  SRGB_TO_DISPLAY_P3,
  Surface,
  createDefaultRegistry,
  decodeSrgb,
  displayP3ToSrgb,
  encodeSrgb,
  exportDisplayP3,
  kernelFactories,
  kernels,
} from '../src/index.js'

const close = (actual, expected, tolerance, message) => {
  assert.equal(actual.length, expected.length, message)
  actual.forEach((value, index) => {
    assert.ok(
      Math.abs(value - expected[index]) <= tolerance,
      `${message}: [${index}] ${value} is not within ${tolerance} of ${expected[index]}`,
    )
  })
}

function floatResult(width, height, values, metadata = {}) {
  return new RenderResult(new Surface(width, height, new Float32Array(values)), metadata)
}

test('the sRGB-to-Display-P3 matrix maps white to white and its inverse undoes it', () => {
  for (const row of SRGB_TO_DISPLAY_P3) {
    assert.ok(Math.abs(row[0] + row[1] + row[2] - 1) < 1e-6)
  }
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      const product = [0, 1, 2].reduce((sum, k) => sum + SRGB_TO_DISPLAY_P3[i][k] * DISPLAY_P3_TO_SRGB[k][j], 0)
      assert.ok(Math.abs(product - (i === j ? 1 : 0)) < 1e-9)
    }
  }
})

test('extended sRGB curves match reference values and mirror negatives', () => {
  close([0, 0.04045, 0.5, 1].map(decodeSrgb), [0, 0.04045 / 12.92, 0.2140411, 1], 1e-6, 'decode')
  close([0, 0.0031308, 0.2140411, 1].map(encodeSrgb), [0, 0.0031308 * 12.92, 0.5, 1], 1e-6, 'encode')
  assert.equal(decodeSrgb(-0.5), -decodeSrgb(0.5))
  assert.equal(encodeSrgb(-0.25), -encodeSrgb(0.25))
  assert.ok(decodeSrgb(1.5) > 2)
  for (let v = -1.5; v <= 1.5; v += 0.01) {
    assert.ok(Math.abs(encodeSrgb(decodeSrgb(v)) - v) < 1e-9)
  }
})

test('sRGB primaries convert to Display P3 reference values and round-trip cleanly', () => {
  close(exportDisplayP3([1, 0, 0]), [0.9175, 0.2003, 0.1386], 5e-4, 'red')
  close(exportDisplayP3([0, 1, 0]), [0.4587, 0.9853, 0.2983], 5e-4, 'green')
  close(exportDisplayP3([0, 0, 1]), [0, 0, 0.9596], 5e-4, 'blue')
  close(exportDisplayP3([1, 1, 1]), [1, 1, 1], 1e-6, 'white')
  close(exportDisplayP3([0, 0, 0]), [0, 0, 0], 0, 'black')

  for (let r = 0; r <= 1; r += 0.25) {
    for (let g = 0; g <= 1; g += 0.25) {
      for (let b = 0; b <= 1; b += 0.25) {
        const p3 = exportDisplayP3([r, g, b])
        close(displayP3ToSrgb(p3), [r, g, b], 1e-5, `(${r}, ${g}, ${b})`)
      }
    }
  }
})

test('exportDisplayP3 converts straight colors to Display P3 with optional sRGB clamp', () => {
  close(exportDisplayP3([1, 0, 0]), [0.9175, 0.2003, 0.1386], 1e-4, 'sRGB red')
  const p3Red = displayP3ToSrgb([1, 0, 0])
  close(exportDisplayP3(p3Red), [0.9175, 0.2003, 0.1386], 1e-4, 'P3 red clamped')
  close(exportDisplayP3(p3Red, { clampToSrgb: false }), [1, 0, 0], 1e-4, 'P3 red declared')
  const orange = displayP3ToSrgb([0.8, 0.4, 0.2])
  close(exportDisplayP3(orange), [0.8, 0.4, 0.2], 1e-6, 'orange')
  close(exportDisplayP3(orange, { clampToSrgb: false }), [0.8, 0.4, 0.2], 1e-6, 'orange declared')
  for (const channel of exportDisplayP3([2, -1, 0.5], { clampToSrgb: false })) {
    assert.ok(channel >= 0 && channel <= 1)
  }
})

test('CpuFrameExportAdapter labels colorSpace and converts display-p3 frames across alpha modes and gamut p3', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const p3Red = displayP3ToSrgb([1, 0, 0])

  // sRGB export stays unchanged and carries colorSpace: 'srgb'.
  const srgbQueue = renderer.createFrameExportQueue({ slots: 2 })
  srgbQueue.configure({ width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 60 })
  let srgbFrame
  srgbQueue.enqueue(floatResult(1, 1, [1, 0, 0, 0.5]), 0, (frame) => { srgbFrame = { colorSpace: frame.colorSpace, data: [...frame.data] } })
  srgbQueue.poll()
  srgbQueue.close()
  assert.deepEqual(srgbFrame, { colorSpace: 'srgb', data: [255, 0, 0, 128] })

  // display-p3 export converts sRGB red and clamps out-of-sRGB red without gamut p3.
  const exportP3 = (result, alphaMode) => {
    const queue = renderer.createFrameExportQueue({ slots: 2 })
    queue.configure({ width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'display-p3', alphaMode, fps: 60 })
    let out
    queue.enqueue(result, 0, (frame) => { out = { colorSpace: frame.colorSpace, data: [...frame.data] } })
    queue.poll()
    queue.close()
    return out
  }

  const clamped = exportP3(floatResult(1, 1, [...p3Red, 0.5], { gamut: null }), 'straight')
  assert.equal(clamped.colorSpace, 'display-p3')
  assert.deepEqual(clamped.data, [234, 51, 35, 128])

  const declaredStraight = exportP3(floatResult(1, 1, [...p3Red, 0.5], { gamut: 'p3' }), 'straight')
  assert.equal(declaredStraight.colorSpace, 'display-p3')
  assert.deepEqual(declaredStraight.data, [255, 0, 0, 128])

  const declaredOpaque = exportP3(floatResult(1, 1, [...p3Red, 0.5], { gamut: 'p3' }), 'opaque')
  assert.deepEqual(declaredOpaque.data, [255, 0, 0, 255])

  const declaredPremul = exportP3(floatResult(1, 1, [...p3Red, 0.4], { gamut: 'p3' }), 'premultiplied')
  assert.deepEqual(declaredPremul.data, [102, 0, 0, 102])

  // Explicit gamutOf overrides result.gamut frame by frame.
  let activeGamut = null
  const adapter = new CpuFrameExportAdapter({ gamutOf: () => activeGamut })
  const slot = adapter.createSlot(0, { width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'display-p3', alphaMode: 'straight', fps: 60 })
  adapter.begin(slot, floatResult(1, 1, [...p3Red, 1]))
  assert.deepEqual([...adapter.read(slot).data], [234, 51, 35, 255])
  activeGamut = 'p3'
  adapter.begin(slot, floatResult(1, 1, [...p3Red, 1]))
  const wideFrame = adapter.read(slot)
  assert.equal(wideFrame.colorSpace, 'display-p3')
  assert.deepEqual([...wideFrame.data], [255, 0, 0, 255])
  adapter.destroySlot(slot)
})
