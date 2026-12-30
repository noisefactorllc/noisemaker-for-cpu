import test from 'node:test'
import assert from 'node:assert/strict'

import { renderToCanvas, renderToCanvasAsync } from '../src/browser/canvas.js'

const SOURCE = 'search synth\nsolid(color: #f80).write(o0)\nrender(o0)'

function createHost(width = 0, height = 0) {
  const presented = []
  const context = {
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) } },
    putImageData(image, x, y) { presented.push({ image, x, y }) },
  }
  return { presented, canvas: { width, height, getContext: () => context } }
}

function stubRenderer(frame) {
  const calls = []
  const make = frame ?? ((options) => ({
    width: options.width,
    height: options.height,
    toRgba8: () => new Uint8ClampedArray(options.width * options.height * 4),
  }))
  return {
    calls,
    render(source, options) { calls.push({ method: 'render', source, options }); return make(options) },
    async renderAsync(source, options) { calls.push({ method: 'renderAsync', source, options }); return make(options) },
  }
}

test('renderToCanvas derives the extent from the canvas host without mutating caller options', () => {
  const { presented, canvas } = createHost(3, 2)
  const renderer = stubRenderer()
  const options = { seed: 7 }
  const result = renderToCanvas(canvas, SOURCE, { ...options, renderer })

  assert.deepEqual([renderer.calls[0].options.width, renderer.calls[0].options.height], [3, 2])
  assert.deepEqual(options, { seed: 7 })
  assert.equal(renderer.calls[0].source, SOURCE)
  assert.deepEqual([canvas.width, canvas.height], [3, 2])
  assert.equal(presented.length, 1)
  assert.equal(presented[0].image.data.length, 3 * 2 * 4)
  assert.deepEqual([result.width, result.height], [3, 2])
})

test('canvas adapters prefer an explicit options extent over the host extent', async () => {
  const sync = createHost(3, 2)
  const syncRenderer = stubRenderer()
  renderToCanvas(sync.canvas, SOURCE, { width: 1, height: 1, renderer: syncRenderer })
  assert.deepEqual([syncRenderer.calls[0].options.width, syncRenderer.calls[0].options.height], [1, 1])
  assert.deepEqual([sync.canvas.width, sync.canvas.height], [1, 1])

  const asyncHost = createHost(3, 2)
  const asyncRenderer = stubRenderer()
  await renderToCanvasAsync(asyncHost.canvas, SOURCE, { width: 2, height: 1, renderer: asyncRenderer })
  assert.deepEqual([asyncRenderer.calls[0].options.width, asyncRenderer.calls[0].options.height], [2, 1])
  assert.equal(asyncHost.presented[0].image.data.length, 2 * 1 * 4)
})

test('canvas adapters reject a null or non-object options argument by name', async () => {
  const { canvas } = createHost(2, 1)
  for (const bad of [null, 'options', 42, true]) {
    assert.throws(() => renderToCanvas(canvas, SOURCE, bad), {
      name: 'TypeError',
      message: /options must be an object/,
    })
    await assert.rejects(renderToCanvasAsync(canvas, SOURCE, bad), {
      name: 'TypeError',
      message: /options must be an object/,
    })
  }
})

test('canvas adapters reject a renderer that lacks the method they call', async () => {
  const { presented, canvas } = createHost(2, 1)
  assert.throws(() => renderToCanvas(canvas, SOURCE, { renderer: { renderAsync() {} } }), {
    name: 'TypeError',
    message: /renderer must provide render\(\)/,
  })
  await assert.rejects(renderToCanvasAsync(canvas, SOURCE, { renderer: { render() {} } }), {
    name: 'TypeError',
    message: /renderer must provide renderAsync\(\)/,
  })
  assert.equal(presented.length, 0)
})

test('renderToCanvas rejects a promise-returning render instead of presenting a pending frame', () => {
  const { presented, canvas } = createHost(2, 1)
  const renderer = {
    render: async (source, options) => ({ width: options.width, height: options.height, toRgba8: () => new Uint8ClampedArray(8) }),
  }
  assert.throws(() => renderToCanvas(canvas, SOURCE, { renderer }), {
    name: 'TypeError',
    message: /renderToCanvasAsync/,
  })
  assert.equal(presented.length, 0)
})

test('renderToCanvasAsync awaits the async path and presents the resolved frame', async () => {
  const { presented, canvas } = createHost()
  const renderer = stubRenderer()
  const result = await renderToCanvasAsync(canvas, SOURCE, { width: 2, height: 1, renderer, seed: 3 })

  assert.deepEqual(renderer.calls.map((call) => call.method), ['renderAsync'])
  assert.equal(renderer.calls[0].options.seed, 3)
  assert.equal(presented.length, 1)
  assert.deepEqual([result.width, result.height], [2, 1])
})

test('canvas adapters reject a non-positive or fractional extent before trailing a render', async () => {
  const { presented, canvas } = createHost(4, 4)
  const renderer = stubRenderer()
  for (const bad of [0, -2, 2.5, '3', NaN, Infinity]) {
    for (const key of ['width', 'height']) {
      const options = { renderer, [key]: bad }
      assert.throws(() => renderToCanvas(canvas, SOURCE, options), {
        name: 'RangeError',
        message: new RegExp(`${key} must be a positive integer`),
      })
      await assert.rejects(renderToCanvasAsync(canvas, SOURCE, options), {
        name: 'RangeError',
        message: new RegExp(`${key} must be a positive integer`),
      })
    }
  }
  assert.equal(renderer.calls.length, 0)
  assert.equal(presented.length, 0)
})

test('canvas adapters reject an invalid host extent rather than falling back to 512', () => {
  const renderer = stubRenderer()
  for (const bad of [0, -1, 1.5, '64']) {
    assert.throws(() => renderToCanvas(createHost(bad, 4).canvas, SOURCE, { renderer }), {
      name: 'RangeError',
      message: /width must be a positive integer/,
    })
    assert.throws(() => renderToCanvas(createHost(4, bad).canvas, SOURCE, { renderer }), {
      name: 'RangeError',
      message: /height must be a positive integer/,
    })
  }
  assert.equal(renderer.calls.length, 0)
})

test('canvas adapters name the renderer when it yields no frame', async () => {
  const { presented, canvas } = createHost(2, 1)
  for (const empty of [null, undefined, {}, { width: 2, height: 1 }]) {
    assert.throws(() => renderToCanvas(canvas, SOURCE, { renderer: stubRenderer(() => empty) }), {
      name: 'TypeError',
      message: /renderer\.render\(\) must return a RenderResult-compatible frame/,
    })
    await assert.rejects(renderToCanvasAsync(canvas, SOURCE, { renderer: stubRenderer(() => empty) }), {
      name: 'TypeError',
      message: /renderer\.renderAsync\(\) must return a RenderResult-compatible frame/,
    })
  }
  assert.equal(presented.length, 0)
})

test('renderToCanvasAsync propagates a rejected render and presents nothing', async () => {
  const { presented, canvas } = createHost(2, 1)
  const renderer = { async renderAsync() { throw new Error('boom') } }
  await assert.rejects(renderToCanvasAsync(canvas, SOURCE, { renderer }), /boom/)
  assert.equal(presented.length, 0)
})

test('canvas adapters reject a non-positive or fractional tileRows before any render work', async () => {
  const { presented, canvas } = createHost(2, 1)
  for (const bad of [0, -1, 1.5, '2', NaN]) {
    assert.throws(() => renderToCanvas(canvas, SOURCE, { tileRows: bad }), {
      name: 'RangeError',
      message: /tileRows must be a positive integer/,
    })
    await assert.rejects(renderToCanvasAsync(canvas, SOURCE, { tileRows: bad }), {
      name: 'RangeError',
      message: /tileRows must be a positive integer/,
    })
    // A source the compiler would reject proves the tileRows check runs first: the
    // default renderer would otherwise fail on the DSL before ever reaching pass-runner.
    assert.throws(() => renderToCanvas(canvas, 'solid(color: #f80).write(o0)', { tileRows: bad }), {
      name: 'RangeError',
      message: /tileRows must be a positive integer/,
    })
  }
  assert.equal(presented.length, 0)
})

test('canvas adapters leave tileRows semantics to a caller-supplied renderer', async () => {
  const { presented, canvas } = createHost(2, 1)
  const renderer = stubRenderer()
  renderToCanvas(canvas, SOURCE, { renderer, tileRows: 0 })
  await renderToCanvasAsync(canvas, SOURCE, { renderer, tileRows: 0 })

  assert.deepEqual(renderer.calls.map((call) => call.options.tileRows), [0, 0])
  assert.equal(presented.length, 2)
})

test('renderToCanvas presents a real renderer frame at the host extent, default options included', async () => {
  const { presented, canvas } = createHost(2, 1)
  const result = renderToCanvas(canvas, SOURCE)

  assert.deepEqual([result.width, result.height], [2, 1])
  assert.deepEqual([canvas.width, canvas.height], [2, 1])
  assert.deepEqual([...presented[0].image.data], [255, 136, 0, 255, 255, 136, 0, 255])
})

test('renderToCanvasAsync presents a real renderer frame and honours tileRows', async () => {
  const { presented, canvas } = createHost(3, 2)
  const result = await renderToCanvasAsync(canvas, SOURCE, { tileRows: 1 })

  assert.deepEqual([result.width, result.height], [3, 2])
  assert.equal(presented.length, 1)
  assert.equal(presented[0].image.data.length, 3 * 2 * 4)
})

test('renderToCanvas lets a real renderer error surface without presenting', () => {
  const { presented, canvas } = createHost(2, 1)
  assert.throws(() => renderToCanvas(canvas, 'solid(color: #f80).write(o0)\nrender(o0)'), {
    name: 'DslError',
    message: /Missing required search directive/,
  })
  assert.equal(presented.length, 0)
})

test('canvas adapters treat an explicit null tileRows as unset, like the renderer default', async () => {
  const { presented, canvas } = createHost(2, 1)
  for (const tileRows of [null, undefined]) {
    const result = renderToCanvas(canvas, SOURCE, { tileRows })
    assert.deepEqual([result.width, result.height], [2, 1])
    const asyncResult = await renderToCanvasAsync(canvas, SOURCE, { tileRows })
    assert.deepEqual([asyncResult.width, asyncResult.height], [2, 1])
  }
  assert.equal(presented.length, 4)
})

test('canvas adapters reject a non-nullish falsy renderer instead of quietly defaulting', async () => {
  const { presented, canvas } = createHost(2, 1)
  for (const renderer of [0, '', false, NaN]) {
    assert.throws(() => renderToCanvas(canvas, SOURCE, { renderer }), {
      name: 'TypeError',
      message: /renderer must provide render\(\)/,
    })
    await assert.rejects(renderToCanvasAsync(canvas, SOURCE, { renderer }), {
      name: 'TypeError',
      message: /renderer must provide renderAsync\(\)/,
    })
  }
  assert.equal(presented.length, 0)
})

test('canvas adapters default the renderer only when it is absent or null', () => {
  const { presented, canvas } = createHost(2, 1)
  const absent = renderToCanvas(canvas, SOURCE)
  const explicitNull = renderToCanvas(canvas, SOURCE, { renderer: null })
  assert.deepEqual([absent.width, explicitNull.width], [2, 2])
  assert.equal(presented.length, 2)
})

test('canvas adapters reject a frame without a usable extent, not just a missing toRgba8', async () => {
  const { presented, canvas } = createHost(2, 1)
  const frames = [
    { toRgba8() {} },
    { toRgba8() {}, width: 2 },
    { toRgba8() {}, width: 0, height: 1 },
    { toRgba8() {}, width: 2, height: 1.5 },
    { toRgba8() {}, width: '2', height: '1' },
  ]
  for (const frame of frames) {
    assert.throws(() => renderToCanvas(canvas, SOURCE, { renderer: stubRenderer(() => frame) }), {
      name: 'TypeError',
      message: /renderer\.render\(\) must return a RenderResult-compatible frame/,
    })
    await assert.rejects(renderToCanvasAsync(canvas, SOURCE, { renderer: stubRenderer(() => frame) }), {
      name: 'TypeError',
      message: /renderer\.renderAsync\(\) must return a RenderResult-compatible frame/,
    })
  }
  assert.equal(presented.length, 0)
})

test('renderToCanvas leaves the refused promise handled', async () => {
  const { presented, canvas } = createHost(2, 1)
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const renderer = { async render() { throw new Error('late boom') } }
    assert.throws(() => renderToCanvas(canvas, SOURCE, { renderer }), {
      name: 'TypeError',
      message: /renderToCanvasAsync/,
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.deepEqual(unhandled, [])
    assert.equal(presented.length, 0)
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('canvas adapters reject a host without getContext before reading options', async () => {
  assert.throws(() => renderToCanvas(null, SOURCE, null), {
    name: 'TypeError',
    message: /getContext\(\)/,
  })
  await assert.rejects(renderToCanvasAsync({ width: 2, height: 1 }, SOURCE), {
    name: 'TypeError',
    message: /getContext\(\)/,
  })
})
