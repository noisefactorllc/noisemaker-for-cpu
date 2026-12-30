import { createDefaultRegistry, kernelFactories, kernels } from '../effects/catalog.js'
import { CpuRenderer } from '../runtime/renderer.js'
import { CanvasSink } from '../runtime/sink.js'

function present(canvas, result) {
  const sink = new CanvasSink(canvas)
  sink.configure({
    width: result.width,
    height: result.height,
    format: 'rgba8unorm',
    colorSpace: 'srgb',
    alphaMode: 'straight',
    fps: 60,
  })
  sink.submit(result)
  sink.close()
}

// An explicit `null` options argument used to fall through to the `= {}` default and
// then throw an unrelated "Cannot read properties of null (reading 'width')".
function resolveOptions(canvas, options, method) {
  if (!canvas || typeof canvas.getContext !== 'function') throw new TypeError('canvas must provide getContext()')
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('options must be an object')
  const width = resolveExtent(options.width ?? canvas.width ?? 512, 'width')
  const height = resolveExtent(options.height ?? canvas.height ?? 512, 'height')
  let renderer = options.renderer
  if (renderer === undefined || renderer === null) {
    // `pass-runner` rejects a bad tileRows, but only after earlier effects in the chain have
    // already run. Checking here refuses the option before any render work starts. A
    // caller-supplied renderer keeps its own tileRows semantics.
    // `null` is what `CpuRenderer` already treats as "use the default", so only a real
    // value is validated here.
    if (options.tileRows != null) resolveExtent(options.tileRows, 'tileRows')
    renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: options.tileRows })
  }
  if (!renderer || typeof renderer[method] !== 'function') throw new TypeError(`renderer must provide ${method}()`)
  return { options, width, height, renderer }
}

// `CanvasSink.configure` rejects a bad extent, but only after the renderer has already
// produced a full frame. Checking it here fails before any render work is done and names
// the offending field rather than the sink.
function resolveExtent(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`)
  return value
}

// `present` reads `result.width` before `CanvasSink.submit` can reject, so an empty frame
// surfaced as "Cannot read properties of null (reading 'width')" instead of naming the renderer.
// The extent is checked too: without it the sink field names leak out of the adapter instead.
function requireFrame(result, method) {
  if (!result || typeof result.toRgba8 !== 'function') {
    throw new TypeError(`renderer.${method}() must return a RenderResult-compatible frame`)
  }
  if (!Number.isSafeInteger(result.width) || result.width <= 0
    || !Number.isSafeInteger(result.height) || result.height <= 0) {
    throw new TypeError(`renderer.${method}() must return a RenderResult-compatible frame`)
  }
  return result
}

export function renderToCanvas(canvas, source, options = {}) {
  const resolved = resolveOptions(canvas, options, 'render')
  const result = resolved.renderer.render(source, { ...resolved.options, width: resolved.width, height: resolved.height })
  // `CanvasSink.submit` would reject a Promise with "requires a RenderResult-compatible frame";
  // reported here instead so the async/sync mix-up names the fix. The rejected promise is
  // marked as handled so refusing it here does not surface as a stray unhandled rejection.
  if (result && typeof result.then === 'function') {
    Promise.resolve(result).catch(() => {})
    throw new TypeError('renderToCanvas() received a Promise; use renderToCanvasAsync() for async renderers')
  }
  present(canvas, requireFrame(result, 'render'))
  return result
}

export async function renderToCanvasAsync(canvas, source, options = {}) {
  const resolved = resolveOptions(canvas, options, 'renderAsync')
  const result = await resolved.renderer.renderAsync(source, { ...resolved.options, width: resolved.width, height: resolved.height })
  present(canvas, requireFrame(result, 'renderAsync'))
  return result
}
