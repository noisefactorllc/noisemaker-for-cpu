export class RenderResult {
  constructor(surface, metadata = {}) {
    if (!surface || typeof surface.toRgba8 !== 'function'
      || !Number.isSafeInteger(surface.width) || surface.width <= 0
      || !Number.isSafeInteger(surface.height) || surface.height <= 0) {
      throw new TypeError('surface must be a Surface-compatible object')
    }

    this.surface = surface
    this.width = surface.width
    this.height = surface.height
    this.elapsedMs = metadata.elapsedMs ?? 0
    this.seed = metadata.seed ?? 1
    this.time = metadata.time ?? 0
    this.gamut = metadata.gamut ?? null
    this.shaders = metadata.shaders ?? null
    this.shadersEdition = metadata.shadersEdition ?? null
    this.stats = Object.freeze({ ...(metadata.stats ?? {}) })
  }

  toRgba8() {
    return this.surface.toRgba8()
  }

  toImageData() {
    if (typeof ImageData !== 'function') {
      throw new Error('ImageData is unavailable in this environment')
    }
    return new ImageData(this.toRgba8(), this.width, this.height)
  }
}
