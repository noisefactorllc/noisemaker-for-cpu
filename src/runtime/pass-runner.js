function resolveBlendFactor(factor) {
  const name = typeof factor === 'string' ? factor.toLowerCase().replace(/_/g, '-') : factor
  switch (name) {
    case 0: case 'zero': return () => 0
    case 0x0300: case 'src-color': case 'src': return src => src
    case 0x0301: case 'one-minus-src-color': case 'one-minus-src': return src => 1 - src
    case 0x0302: case 'src-alpha': return (src, dst, srcAlpha) => srcAlpha
    case 0x0303: case 'one-minus-src-alpha': return (src, dst, srcAlpha) => 1 - srcAlpha
    case 0x0304: case 'dst-alpha': return (src, dst, srcAlpha, dstAlpha) => dstAlpha
    case 0x0305: case 'one-minus-dst-alpha': return (src, dst, srcAlpha, dstAlpha) => 1 - dstAlpha
    case 0x0306: case 'dst-color': case 'dst': return (src, dst) => dst
    case 0x0307: case 'one-minus-dst-color': case 'one-minus-dst': return (src, dst) => 1 - dst
    default: return () => 1
  }
}

const EMPTY_SPAN = Object.freeze({ colStart: 0, colEnd: 0, rowStart: 0, rowEnd: 0 })

// Resolve a viewport box to the integer texel span a GL viewport would
// rasterize: origins round down and reaches round up, so a fractional box
// covers every texel it touches and never lands between texels. A non-finite
// box covers nothing, and so does a zero-area box: rounding must never grow an
// empty rectangle into a texel. Rows are measured from the top of the surface,
// so the box is flipped exactly as `runPass` flips it.
export function viewportSpan(viewport, width, height) {
  for (const edge of [viewport.x, viewport.y, viewport.w, viewport.h]) {
    if (!Number.isFinite(edge)) return EMPTY_SPAN
  }
  if (!(viewport.w > 0) || !(viewport.h > 0)) return EMPTY_SPAN
  const colStart = Math.max(0, Math.floor(viewport.x))
  const colEnd = Math.min(width, Math.ceil(viewport.x + viewport.w))
  const rowStart = Math.max(0, Math.floor(height - viewport.y - viewport.h))
  const rowEnd = Math.min(height, Math.ceil(height - viewport.y))
  return { colStart, colEnd, rowStart, rowEnd }
}

// Canonical passes render into fresh surfaces. Blend the fragment output with
// the previous contents of this attachment before rounding to its format.
// `viewport` restricts blending to the rectangle a GL viewport would rasterize:
// texels outside it keep the destination's existing contents, matching the
// authority's untouched-fragment behavior. Rows are measured from the top of
// the surface, so the box is flipped exactly as `runPass` flips it.
export function blendPassOutput(blend, destination, previous, viewport = null) {
  const [srcFactor, dstFactor] = Array.isArray(blend) ? blend : ['one', 'one']
  const sourceWeight = resolveBlendFactor(srcFactor)
  const destinationWeight = resolveBlendFactor(dstFactor)
  const output = destination.data
  const backdrop = previous?.width === destination.width && previous.height === destination.height ? previous.data : null
  const height = destination.height
  const width = destination.width
  const { rowStart, rowEnd, colStart, colEnd } = viewport
    ? viewportSpan(viewport, width, height)
    : { rowStart: 0, rowEnd: height, colStart: 0, colEnd: width }
  for (let y = rowStart; y < rowEnd; y += 1) {
    for (let x = colStart; x < colEnd; x += 1) {
      const pixel = (y * width + x) * 4
      const srcAlpha = output[pixel + 3]
      const dstAlpha = backdrop?.[pixel + 3] ?? 0
      for (let channel = 0; channel < 4; channel++) {
        const index = pixel + channel
        const src = output[index]
        const dst = backdrop?.[index] ?? 0
        output[index] = src * sourceWeight(src, dst, srcAlpha, dstAlpha) + dst * destinationWeight(src, dst, srcAlpha, dstAlpha)
      }
    }
  }
}

export function runPass(options) {
  const {
    kernel,
    destination,
    uniforms = {},
    textures = {},
    time = 0,
    seed = 1,
    tileRows = 32,
    onTile = null,
    viewport = null,
  } = options

  if (typeof kernel !== 'function') throw new TypeError('kernel must be a function')
  if (!destination?.data) throw new TypeError('destination must be a Surface')
  if (!Number.isInteger(tileRows) || tileRows <= 0) throw new RangeError('tileRows must be a positive integer')

  const start = performance.now()
  const width = destination.width
  const height = destination.height
  const inverseWidth = 1 / width
  const inverseHeight = 1 / height
  const uv = new Float32Array(2)
  const fragCoord = new Float32Array(2)
  const resolution = new Float32Array([width, height])
  const out = new Float32Array(4)
  const context = { uv, fragCoord, resolution, time: Math.fround(time), seed: Math.fround(seed), uniforms, textures }
  const data = destination.data
  let tiles = 0

  const { rowStart, rowEnd, colStart, colEnd } = viewport
    ? viewportSpan(viewport, width, height)
    : { rowStart: 0, rowEnd: height, colStart: 0, colEnd: width }

  for (let yStart = rowStart; yStart < rowEnd; yStart += tileRows) {
    const yEnd = Math.min(yStart + tileRows, rowEnd)
    if (onTile) onTile({ yStart, yEnd })
    tiles += 1
    for (let y = yStart; y < yEnd; y += 1) {
      // Surface rows are stored top-down for Canvas, PNG, and ImageData APIs,
      // while GLSL fragment coordinates have a bottom-left origin.
      const fy = height - y - 0.5
      fragCoord[1] = fy
      uv[1] = fy * inverseHeight
      let destinationIndex = (y * width + colStart) * 4
      for (let x = colStart; x < colEnd; x += 1) {
        const fx = x + 0.5
        fragCoord[0] = fx
        uv[0] = fx * inverseWidth
        kernel(context, out)
        data[destinationIndex] = out[0]
        data[destinationIndex + 1] = out[1]
        data[destinationIndex + 2] = out[2]
        data[destinationIndex + 3] = out[3]
        destinationIndex += 4
      }
    }
  }

  // A viewport can extend past the attachment, leaving the clamped span empty;
  // report that as zero covered texels instead of a negative product.
  return { pixels: Math.max(0, colEnd - colStart) * Math.max(0, rowEnd - rowStart), tiles, elapsedMs: performance.now() - start }
}

export async function runPassAsync(options) {
  const {
    kernel,
    destination,
    uniforms = {},
    textures = {},
    time = 0,
    seed = 1,
    tileRows = 32,
    onTile = null,
    scheduler = () => new Promise((resolve) => setTimeout(resolve, 0)),
    viewport = null,
  } = options

  if (typeof kernel !== 'function') throw new TypeError('kernel must be a function')
  if (!destination?.data) throw new TypeError('destination must be a Surface')
  if (!Number.isInteger(tileRows) || tileRows <= 0) throw new RangeError('tileRows must be a positive integer')
  if (typeof scheduler !== 'function') throw new TypeError('scheduler must be a function')

  const start = performance.now()
  const width = destination.width
  const height = destination.height
  const inverseWidth = 1 / width
  const inverseHeight = 1 / height
  const uv = new Float32Array(2)
  const fragCoord = new Float32Array(2)
  const resolution = new Float32Array([width, height])
  const out = new Float32Array(4)
  const context = { uv, fragCoord, resolution, time: Math.fround(time), seed: Math.fround(seed), uniforms, textures }
  const data = destination.data
  let tiles = 0

  const { rowStart, rowEnd, colStart, colEnd } = viewport
    ? viewportSpan(viewport, width, height)
    : { rowStart: 0, rowEnd: height, colStart: 0, colEnd: width }

  for (let yStart = rowStart; yStart < rowEnd; yStart += tileRows) {
    const yEnd = Math.min(yStart + tileRows, rowEnd)
    if (onTile) onTile({ yStart, yEnd })
    tiles += 1
    for (let y = yStart; y < yEnd; y += 1) {
      const fy = height - y - 0.5
      fragCoord[1] = fy
      uv[1] = fy * inverseHeight
      let destinationIndex = (y * width + colStart) * 4
      for (let x = colStart; x < colEnd; x += 1) {
        const fx = x + 0.5
        fragCoord[0] = fx
        uv[0] = fx * inverseWidth
        kernel(context, out)
        data[destinationIndex] = out[0]
        data[destinationIndex + 1] = out[1]
        data[destinationIndex + 2] = out[2]
        data[destinationIndex + 3] = out[3]
        destinationIndex += 4
      }
    }
    await scheduler()
  }

  // A viewport can extend past the attachment, leaving the clamped span empty;
  // report that as zero covered texels instead of a negative product.
  return { pixels: Math.max(0, colEnd - colStart) * Math.max(0, rowEnd - rowStart), tiles, elapsedMs: performance.now() - start }
}
