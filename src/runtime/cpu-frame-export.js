import { exportDisplayP3 } from './display-p3-conversion.js'

const ALPHA_MODES = new Set(['straight', 'opaque', 'premultiplied'])

function byteFromFloat(value) {
  if (!Number.isFinite(value) || value <= 0) return 0
  if (value >= 1) return 255
  return Math.round(value * 255)
}

function validateDescriptor(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') throw new TypeError('Frame export descriptor must be an object')
  if (!Number.isSafeInteger(descriptor.width) || descriptor.width <= 0) throw new RangeError('Frame export width must be a positive integer')
  if (!Number.isSafeInteger(descriptor.height) || descriptor.height <= 0) throw new RangeError('Frame export height must be a positive integer')
  if (descriptor.format !== 'rgba8unorm') throw new TypeError("CPU frame export format must be 'rgba8unorm'")
  if (descriptor.colorSpace !== 'srgb' && descriptor.colorSpace !== 'display-p3') {
    throw new TypeError("CPU frame export colorSpace must be 'srgb' or 'display-p3'")
  }
  if (!ALPHA_MODES.has(descriptor.alphaMode)) {
    throw new TypeError("CPU frame export alphaMode must be 'opaque', 'straight', or 'premultiplied'")
  }
  if (!Number.isFinite(descriptor.fps) || descriptor.fps <= 0) throw new RangeError('Frame export fps must be finite and positive')
  const byteLength = descriptor.width * descriptor.height * 4
  if (!Number.isSafeInteger(byteLength)) throw new RangeError('Frame export dimensions are too large')
  return byteLength
}

export class CpuFrameExportAdapter {
  constructor(options = {}) {
    this._gamutOf = typeof options.gamutOf === 'function' ? options.gamutOf : null
  }

  createSlot(index, descriptor) {
    const byteLength = validateDescriptor(descriptor)
    const data = new Uint8Array(byteLength)
    return {
      index,
      width: descriptor.width,
      height: descriptor.height,
      colorSpace: descriptor.colorSpace,
      alphaMode: descriptor.alphaMode,
      data,
      frame: { width: descriptor.width, height: descriptor.height, rowStride: descriptor.width * 4, data, colorSpace: descriptor.colorSpace },
      ready: false,
      destroyed: false,
    }
  }

  begin(slot, result) {
    this._assertUsable(slot)
    if (slot.ready) throw new Error('CPU frame export slot is already pending')
    if (!result || !(result.surface?.data instanceof Float32Array) || !Number.isInteger(result.width) || !Number.isInteger(result.height)) {
      throw new TypeError('CPU frame export requires a RenderResult-compatible frame')
    }
    if (result.width !== slot.width || result.height !== slot.height) {
      throw new Error(`CPU frame export source extent ${result.width}x${result.height} does not match configured extent ${slot.width}x${slot.height}`)
    }
    const source = result.surface.data
    const data = slot.data
    const alphaMode = slot.alphaMode
    if (slot.colorSpace === 'display-p3') {
      const gamut = this._gamutOf ? this._gamutOf(result) : (result.gamut ?? null)
      const clampToSrgb = gamut !== 'p3'
      for (let index = 0; index < source.length; index += 4) {
        const [r, g, b] = exportDisplayP3([source[index], source[index + 1], source[index + 2]], { clampToSrgb })
        const alpha = source[index + 3]
        if (alphaMode === 'premultiplied') {
          data[index] = byteFromFloat(r * alpha)
          data[index + 1] = byteFromFloat(g * alpha)
          data[index + 2] = byteFromFloat(b * alpha)
          data[index + 3] = byteFromFloat(alpha)
        } else if (alphaMode === 'opaque') {
          data[index] = byteFromFloat(r)
          data[index + 1] = byteFromFloat(g)
          data[index + 2] = byteFromFloat(b)
          data[index + 3] = 255
        } else {
          data[index] = byteFromFloat(r)
          data[index + 1] = byteFromFloat(g)
          data[index + 2] = byteFromFloat(b)
          data[index + 3] = byteFromFloat(alpha)
        }
      }
    } else if (alphaMode === 'premultiplied') {
      for (let index = 0; index < source.length; index += 4) {
        const alpha = source[index + 3]
        data[index] = byteFromFloat(source[index] * alpha)
        data[index + 1] = byteFromFloat(source[index + 1] * alpha)
        data[index + 2] = byteFromFloat(source[index + 2] * alpha)
        data[index + 3] = byteFromFloat(alpha)
      }
    } else if (alphaMode === 'opaque') {
      for (let index = 0; index < source.length; index += 4) {
        data[index] = byteFromFloat(source[index])
        data[index + 1] = byteFromFloat(source[index + 1])
        data[index + 2] = byteFromFloat(source[index + 2])
        data[index + 3] = 255
      }
    } else {
      // straight mode (guaranteed by validateDescriptor in createSlot)
      for (let index = 0; index < source.length; index += 4) {
        data[index] = byteFromFloat(source[index])
        data[index + 1] = byteFromFloat(source[index + 1])
        data[index + 2] = byteFromFloat(source[index + 2])
        data[index + 3] = byteFromFloat(source[index + 3])
      }
    }
    slot.ready = true
  }

  poll(slot) {
    this._assertUsable(slot)
    return slot.ready
  }

  read(slot) {
    this._assertUsable(slot)
    if (!slot.ready) throw new Error('CPU frame export slot is not ready')
    slot.ready = false
    return slot.frame
  }

  destroySlot(slot) {
    if (!slot || slot.destroyed) return
    slot.destroyed = true
    slot.ready = false
  }

  _assertUsable(slot) {
    if (!slot || slot.destroyed) throw new Error('CPU frame export slot is not usable')
  }
}
