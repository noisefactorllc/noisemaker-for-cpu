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

const clamp01 = (v) => Math.min(1, Math.max(0, v))
const apply3 = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])

// Reference premultiplied Display P3 canvas presentation matching upstream presentDisplayP3.
function presentDisplayP3([r, g, b, a], { clampToSrgb = true } = {}) {
  const alpha = clamp01(a)
  const first = clampToSrgb ? clamp01 : (c) => c
  if (alpha <= 0) {
    const shown = apply3(SRGB_TO_DISPLAY_P3, [r, g, b].map((c) => decodeSrgb(first(c)))).map((c) => clamp01(encodeSrgb(c)))
    return [...shown, 0]
  }
  const straight = [r, g, b].map((c) => first(c) / alpha)
  const p3 = apply3(SRGB_TO_DISPLAY_P3, straight.map(decodeSrgb)).map(encodeSrgb)
  return [...p3.map((c) => clamp01(c * alpha)), alpha]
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
  close(exportDisplayP3([1, 0, 0, 1]), [0.9175, 0.2003, 0.1386, 1], 5e-4, 'red')
  close(exportDisplayP3([0, 1, 0, 1]), [0.4587, 0.9853, 0.2983, 1], 5e-4, 'green')
  close(exportDisplayP3([0, 0, 1, 1]), [0, 0, 0.9596, 1], 5e-4, 'blue')
  close(exportDisplayP3([1, 1, 1, 1]), [1, 1, 1, 1], 1e-6, 'white')
  close(exportDisplayP3([0, 0, 0, 1]), [0, 0, 0, 1], 0, 'black')

  for (let r = 0; r <= 1; r += 0.25) {
    for (let g = 0; g <= 1; g += 0.25) {
      for (let b = 0; b <= 1; b += 0.25) {
        const p3 = exportDisplayP3([r, g, b, 1])
        close(displayP3ToSrgb(p3.slice(0, 3)), [r, g, b], 1e-5, `(${r}, ${g}, ${b})`)
        assert.equal(p3[3], 1)
      }
    }
  }
})

test('exportDisplayP3 reads premultiplied surface pixels and aligns Display P3 frame export with canvas presentation', () => {
  const p3Red = displayP3ToSrgb([1, 0, 0])
  const orange = displayP3ToSrgb([0.8, 0.4, 0.2])

  for (const alphaMode of ['straight', 'opaque', 'premultiplied']) {
    close(exportDisplayP3([1, 0, 0, 1], { alphaMode }), [0.9175, 0.2003, 0.1386, 1], 1e-4, `sRGB red (${alphaMode})`)
    close(exportDisplayP3([...p3Red, 1], { alphaMode }), [0.9175, 0.2003, 0.1386, 1], 1e-4, `P3 red clamped (${alphaMode})`)
    close(exportDisplayP3([...p3Red, 1], { clampToSrgb: false, alphaMode }), [1, 0, 0, 1], 1e-4, `P3 red declared (${alphaMode})`)
    close(exportDisplayP3([...orange, 1], { alphaMode }), [0.8, 0.4, 0.2, 1], 1e-6, `orange (${alphaMode})`)
    close(exportDisplayP3([...orange, 1], { clampToSrgb: false, alphaMode }), [0.8, 0.4, 0.2, 1], 1e-6, `orange declared (${alphaMode})`)
    for (const channel of exportDisplayP3([2, -1, 0.5, 1], { clampToSrgb: false, alphaMode })) {
      assert.ok(channel >= 0 && channel <= 1)
    }
  }

  // Translucent pixel: premultiplied and opaque match canvas presentation (opaque composited over black).
  const translucent = [0.5, 0.25, 0.125, 0.5]
  const presented = presentDisplayP3(translucent)
  close(exportDisplayP3(translucent, { alphaMode: 'premultiplied' }), presented, 0, 'premultiplied matches present')
  close(exportDisplayP3(translucent, { alphaMode: 'opaque' }), [...presented.slice(0, 3), 1], 0, 'opaque matches canvas over black')
  close(
    exportDisplayP3(translucent, { alphaMode: 'straight' }),
    [...presented.slice(0, 3).map((c) => c / presented[3]), presented[3]],
    1e-12,
    'straight recovers unpremultiplied canvas color',
  )

  // Translucent declared P3 red: premultiplied surface holds P3_RED * 0.5.
  const p3RedHalf = [...p3Red.map((c) => c * 0.5), 0.5]
  const p3RedPresented = presentDisplayP3(p3RedHalf, { clampToSrgb: false })
  close(exportDisplayP3(p3RedHalf, { clampToSrgb: false, alphaMode: 'straight' }), [1, 0, 0, 0.5], 1e-4, 'P3 red half straight')
  close(exportDisplayP3(p3RedHalf, { clampToSrgb: false, alphaMode: 'premultiplied' }), p3RedPresented, 0, 'P3 red half premultiplied')
  close(exportDisplayP3(p3RedHalf, { clampToSrgb: false, alphaMode: 'opaque' }), [...p3RedPresented.slice(0, 3), 1], 0, 'P3 red half opaque')

  // Extended translucent color: premultiplied and opaque multiply by alpha before the final [0, 1] clamp.
  const extendedHalf = [...displayP3ToSrgb([1.4, 0.1, 0.2]).map((c) => c * 0.5), 0.5]
  const extendedPresented = presentDisplayP3(extendedHalf, { clampToSrgb: false })
  close(extendedPresented, [0.7, 0.05, 0.1, 0.5], 1e-6, 'extended present reference')
  close(exportDisplayP3(extendedHalf, { clampToSrgb: false, alphaMode: 'premultiplied' }), extendedPresented, 0, 'extended premultiplied matches present')
  close(exportDisplayP3(extendedHalf, { clampToSrgb: false, alphaMode: 'opaque' }), [...extendedPresented.slice(0, 3), 1], 0, 'extended opaque matches canvas over black')
  close(exportDisplayP3(extendedHalf, { clampToSrgb: false, alphaMode: 'straight' }), [1, 0.1, 0.2, 0.5], 1e-6, 'extended straight clamps to [0, 1]')

  // Super-luminous clamped surface pixel (premultiplied RGB > alpha): premultiplied and opaque match presentDisplayP3.
  const superLuminous = [0.75, 0, 0, 0.5]
  const superPresented = presentDisplayP3(superLuminous)
  close(exportDisplayP3(superLuminous, { alphaMode: 'premultiplied' }), superPresented, 0, 'super-luminous premultiplied')
  close(exportDisplayP3(superLuminous, { alphaMode: 'opaque' }), [...superPresented.slice(0, 3), 1], 0, 'super-luminous opaque')

  // Zero and negative alpha preserve converted hidden RGB without division, and opaque forces alpha to 1.
  const zeroAlpha = [0.25, 0.125, 0.0625, 0]
  const zeroPresented = presentDisplayP3(zeroAlpha)
  close(exportDisplayP3(zeroAlpha, { alphaMode: 'straight' }), zeroPresented, 0, 'alpha 0 straight')
  close(exportDisplayP3(zeroAlpha, { alphaMode: 'premultiplied' }), zeroPresented, 0, 'alpha 0 premultiplied')
  close(exportDisplayP3(zeroAlpha, { alphaMode: 'opaque' }), [...zeroPresented.slice(0, 3), 1], 0, 'alpha 0 opaque')
  for (const alphaMode of ['straight', 'premultiplied', 'opaque']) {
    close(exportDisplayP3([0.25, 0.125, 0.0625, -0.25], { alphaMode }), exportDisplayP3(zeroAlpha, { alphaMode }), 0, `negative alpha (${alphaMode})`)
  }
  close(exportDisplayP3([0.5, 0.25, 0.125, 1.5], { alphaMode: 'premultiplied' }), presentDisplayP3([0.5, 0.25, 0.125, 1]), 0, 'alpha clamps to 1')

  assert.throws(() => exportDisplayP3([0.5, 0.5, 0.5, 1], { alphaMode: 'invalid' }), TypeError)
})

test('exportDisplayP3 treats a truncated pixel as transparent black instead of leaking NaN', () => {
  // A short surface pixel (missing or partial alpha) must stay inside the documented 0 to 1 contract.
  for (const pixel of [[], [0.5], [0.5, 0.25], [0.5, 0.25, 0.125]]) {
    for (const alphaMode of ['straight', 'opaque', 'premultiplied']) {
      const out = exportDisplayP3(pixel, { alphaMode })
      assert.equal(out.length, 4)
      for (const channel of out) {
        assert.ok(Number.isFinite(channel), `${alphaMode} ${JSON.stringify(pixel)} produced ${channel}`)
        assert.ok(channel >= 0 && channel <= 1, `${alphaMode} ${JSON.stringify(pixel)} produced ${channel}`)
      }
      assert.equal(out[3], alphaMode === 'opaque' ? 1 : 0)
    }
  }
})

test('premultiplied export equals canvas presentation across a premultiplied grid and non-finite input stays finite', () => {
  // Sweep super-luminous (RGB > alpha), extinguished (alpha <= 0), and out-of-gamut pixels in both
  // gamut declarations. The premultiplied/opaque export must reproduce canvas presentation exactly.
  for (const clampToSrgb of [true, false]) {
    for (let alpha = -1; alpha <= 2; alpha += 0.5) {
      for (let r = -0.5; r <= 2; r += 0.5) {
        for (let g = -0.5; g <= 2; g += 0.5) {
          for (let b = -0.5; b <= 2; b += 0.5) {
            const pixel = [r, g, b, alpha]
            const presented = presentDisplayP3(pixel, { clampToSrgb })
            close(exportDisplayP3(pixel, { clampToSrgb, alphaMode: 'premultiplied' }), presented, 1e-12, `premultiplied ${pixel}`)
            close(exportDisplayP3(pixel, { clampToSrgb, alphaMode: 'opaque' }), [...presented.slice(0, 3), 1], 1e-12, `opaque ${pixel}`)
            for (const alphaMode of ['straight', 'opaque', 'premultiplied']) {
              for (const channel of exportDisplayP3(pixel, { clampToSrgb, alphaMode })) {
                assert.ok(Number.isFinite(channel), `${alphaMode} ${pixel} produced ${channel}`)
                assert.ok(channel >= 0 && channel <= 1, `${alphaMode} ${pixel} produced ${channel}`)
              }
            }
          }
        }
      }
    }
  }

  // Non-finite surface pixels (NaN, +/-Infinity) must stay finite and in range rather than leaking NaN.
  // The declared-gamut path is included because a zero matrix coefficient times an infinite channel
  // is 0 * Infinity, which would otherwise poison every channel of the pixel.
  for (const clampToSrgb of [true, false]) {
    for (const pixel of [[NaN, 0, 0, 1], [Infinity, 0, 0, 1], [-Infinity, 0.5, 0.5, 1], [0, 0, 0, NaN], [1, 1, 1, Infinity], [1, 1, 1, -Infinity], [Infinity, -Infinity, 0, 0], [Infinity, -Infinity, 0, 1], [-Infinity, Infinity, 0.5, 0.5]]) {
      for (const alphaMode of ['straight', 'opaque', 'premultiplied']) {
        for (const channel of exportDisplayP3(pixel, { clampToSrgb, alphaMode })) {
          assert.ok(Number.isFinite(channel), `${alphaMode} ${pixel} clampToSrgb ${clampToSrgb} produced ${channel}`)
          assert.ok(channel >= 0 && channel <= 1, `${alphaMode} ${pixel} clampToSrgb ${clampToSrgb} produced ${channel}`)
        }
      }
    }
  }
})

test('CpuFrameExportAdapter labels colorSpace and converts premultiplied display-p3 frames across alpha modes and gamut p3', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const p3Red = displayP3ToSrgb([1, 0, 0])
  const p3RedHalf = p3Red.map((c) => c * 0.5)

  // sRGB export stays byte-identical and carries colorSpace: 'srgb'.
  const srgbQueue = renderer.createFrameExportQueue({ slots: 2 })
  srgbQueue.configure({ width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 60 })
  let srgbFrame
  srgbQueue.enqueue(floatResult(1, 1, [1, 0, 0, 0.5]), 0, (frame) => { srgbFrame = { colorSpace: frame.colorSpace, data: [...frame.data] } })
  srgbQueue.poll()
  srgbQueue.close()
  assert.deepEqual(srgbFrame, { colorSpace: 'srgb', data: [255, 0, 0, 128] })

  // display-p3 export reads premultiplied surface pixels and converts across alpha modes and gamut declarations.
  const exportP3 = (result, alphaMode) => {
    const queue = renderer.createFrameExportQueue({ slots: 2 })
    queue.configure({ width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'display-p3', alphaMode, fps: 60 })
    let out
    queue.enqueue(result, 0, (frame) => { out = { colorSpace: frame.colorSpace, data: [...frame.data] } })
    queue.poll()
    queue.close()
    return out
  }

  const clampedOpaque = exportP3(floatResult(1, 1, [...p3Red, 1], { gamut: null }), 'straight')
  assert.equal(clampedOpaque.colorSpace, 'display-p3')
  assert.deepEqual(clampedOpaque.data, [234, 51, 35, 255])

  const declaredStraight = exportP3(floatResult(1, 1, [...p3RedHalf, 0.5], { gamut: 'p3' }), 'straight')
  assert.equal(declaredStraight.colorSpace, 'display-p3')
  assert.deepEqual(declaredStraight.data, [255, 0, 0, 128])

  const declaredOpaque = exportP3(floatResult(1, 1, [...p3RedHalf, 0.5], { gamut: 'p3' }), 'opaque')
  assert.deepEqual(declaredOpaque.data, [127, 0, 0, 255])

  const declaredOpaqueFourTenths = exportP3(floatResult(1, 1, [...p3Red.map((c) => c * 0.4), 0.4], { gamut: 'p3' }), 'opaque')
  assert.deepEqual(declaredOpaqueFourTenths.data, [102, 0, 0, 255])

  const declaredPremul = exportP3(floatResult(1, 1, [...p3Red.map((c) => c * 0.4), 0.4], { gamut: 'p3' }), 'premultiplied')
  assert.deepEqual(declaredPremul.data, [102, 0, 0, 102])

  // Extended translucent color multiplies by alpha before clamping in premultiplied and opaque modes.
  const extendedHalf = [...displayP3ToSrgb([1.4, 0.1, 0.2]).map((c) => c * 0.5), 0.5]
  assert.deepEqual(exportP3(floatResult(1, 1, extendedHalf, { gamut: 'p3' }), 'premultiplied').data, [178, 13, 25, 128])
  assert.deepEqual(exportP3(floatResult(1, 1, extendedHalf, { gamut: 'p3' }), 'opaque').data, [178, 13, 25, 255])
  assert.deepEqual(exportP3(floatResult(1, 1, extendedHalf, { gamut: 'p3' }), 'straight').data, [255, 26, 51, 128])

  // Zero-alpha surface pixel converts stored RGB without division and forces alpha 255 in opaque mode.
  const zeroStored = [0.25, 0.125, 0.0625, 0]
  const zeroExpected = exportDisplayP3(zeroStored, { alphaMode: 'straight' }).map((c) => Math.round(c * 255))
  assert.deepEqual(exportP3(floatResult(1, 1, zeroStored, { gamut: null }), 'straight').data, zeroExpected)
  assert.deepEqual(exportP3(floatResult(1, 1, zeroStored, { gamut: null }), 'premultiplied').data, zeroExpected)
  assert.deepEqual(exportP3(floatResult(1, 1, zeroStored, { gamut: null }), 'opaque').data, [...zeroExpected.slice(0, 3), 255])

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
