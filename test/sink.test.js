import test from 'node:test'
import assert from 'node:assert/strict'

import * as api from '../src/index.js'

function frame(bytes = [255, 128, 0, 255], width = 1, height = 1) {
  const surface = api.Surface.fromRgba8(width, height, new Uint8Array(bytes))
  return new api.RenderResult(surface, { time: 0.25 })
}

test('CanvasSink presents distinct RenderResult rows in top-down order into a Canvas 2D host', () => {
  const presented = {}
  const context = {
    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) }
    },
    putImageData(image, x, y) {
      Object.assign(presented, { image, x, y })
    },
  }
  const canvas = { width: 0, height: 0, getContext: () => context }
  const sink = new api.CanvasSink(canvas)

  sink.configure({ width: 1, height: 2, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 60 })
  assert.equal(sink.submit(frame([255, 128, 0, 255, 0, 64, 255, 255], 1, 2), 1234), true)
  sink.close()
  sink.close()

  assert.equal(canvas.width, 1)
  assert.equal(canvas.height, 2)
  assert.deepEqual([...presented.image.data], [255, 128, 0, 255, 0, 64, 255, 255])
  assert.deepEqual([presented.x, presented.y], [0, 0])
})

test('CanvasSink rejects malformed descriptors and frame extents', () => {
  const context = {
    createImageData(width, height) { return { data: new Uint8ClampedArray(width * height * 4) } },
    putImageData() {},
  }
  const sink = new api.CanvasSink({ width: 0, height: 0, getContext: () => context })

  assert.throws(() => sink.configure({ width: 0, height: 1 }), /width/)
  sink.configure({ width: 1, height: 1 })
  assert.throws(() => sink.submit(new api.RenderResult(new api.Surface(2, 1))), /extent/)
})

test('CanvasSink rejects payloads whose length disagrees with the frame extent', () => {
  const context = {
    createImageData(width, height) { return { data: new Uint8ClampedArray(width * height * 4) } },
    putImageData() {},
  }
  const sink = new api.CanvasSink({ width: 0, height: 0, getContext: () => context })
  sink.configure({ width: 2, height: 1 })

  const frameWith = (bytes) => ({ width: 2, height: 1, toRgba8: () => bytes })
  assert.throws(() => sink.submit(frameWith(new Uint8ClampedArray(4))), /data length 4 does not match/)
  assert.throws(() => sink.submit(frameWith(new Uint8ClampedArray(12))), /data length 12 does not match/)
  assert.throws(() => sink.submit(frameWith(null)), /data length undefined does not match/)
  assert.equal(sink.submit(frameWith(new Uint8ClampedArray(8))), true)
})

test('SinkManager configures a sink added during configure exactly once', () => {
  const configured = []
  const manager = new api.SinkManager()
  const inner = {
    configure(value) { configured.push(['inner', value.width]) },
    submit() { return true },
    close() {},
  }
  const outer = {
    configure(value) {
      configured.push(['outer', value.width])
      manager.add(inner)
    },
    submit() { return true },
    close() {},
  }
  manager.add(outer)
  manager.configure({ width: 7, height: 7 })

  assert.deepEqual(configured, [['outer', 7], ['inner', 7]])
})

test('SinkManager configures current and later sinks with one descriptor', () => {
  const descriptors = []
  const first = { configure(value) { descriptors.push(value) }, submit() { return true }, close() {} }
  const later = { configure(value) { descriptors.push(value) }, submit() { return true }, close() {} }
  const manager = new api.SinkManager()
  const descriptor = { width: 2, height: 3 }

  manager.add(first)
  manager.configure(descriptor)
  manager.add(later)

  assert.deepEqual(descriptors, [descriptor, descriptor])
})

test('SinkManager counts outcomes and isolates sink and reporter failures', () => {
  const reported = []
  let laterCalls = 0
  const accepted = { configure() {}, submit() { return true }, close() {} }
  const dropped = { configure() {}, submit() { return false }, close() {} }
  const failed = { configure() {}, submit() { throw new Error('sink failed') }, close() {} }
  const later = { configure() {}, submit() { laterCalls += 1; return true }, close() {} }
  const manager = new api.SinkManager({
    onError(error, sink) {
      reported.push([error.message, sink])
      throw new Error('reporter failed')
    },
  })

  manager.add(accepted)
  manager.add(dropped)
  manager.add(failed)
  manager.add(later)
  assert.doesNotThrow(() => manager.submit(frame(), 10))

  assert.deepEqual(manager.stats.get(accepted), { accepted: 1, dropped: 0, failed: 0 })
  assert.deepEqual(manager.stats.get(dropped), { accepted: 0, dropped: 1, failed: 0 })
  assert.deepEqual(manager.stats.get(failed), { accepted: 0, dropped: 0, failed: 1 })
  assert.equal(laterCalls, 1)
  assert.deepEqual(reported, [['sink failed', failed]])
})

test('SinkManager removes a sink during submission without skipping later sinks', () => {
  const manager = new api.SinkManager()
  let laterCalls = 0
  let closes = 0
  const selfRemoving = {
    configure() {},
    submit() { manager.remove(selfRemoving); return true },
    close() { closes += 1 },
  }
  const later = { configure() {}, submit() { laterCalls += 1; return true }, close() {} }

  manager.add(selfRemoving)
  manager.add(later)
  manager.submit(frame(), 20)

  assert.equal(closes, 1)
  assert.equal(laterCalls, 1)
  assert.equal(manager.stats.has(selfRemoving), false)
})

test('SinkManager close is terminal, closes every sink once, and reports the first close error', () => {
  const closes = []
  const manager = new api.SinkManager()
  manager.add({ configure() {}, submit() { return true }, close() { closes.push('first'); throw new Error('first close failed') } })
  manager.add({ configure() {}, submit() { return true }, close() { closes.push('second') } })

  assert.throws(() => manager.close(), /first close failed/)
  assert.doesNotThrow(() => manager.close())
  assert.deepEqual(closes, ['first', 'second'])
  assert.throws(() => manager.add({ configure() {}, submit() {}, close() {} }), /closed/)
})

test('SinkManager shouldDeferRender reports sink deferral, handles exceptions, and honors unregister', () => {
  const reported = []
  const manager = new api.SinkManager({
    onError(error, sink) {
      reported.push([error.message, sink])
    },
  })

  let defer = false
  const deferringSink = {
    configure() {},
    submit() { return true },
    close() {},
    deferRender() { return defer },
  }
  const regularSink = {
    configure() {},
    submit() { return true },
    close() {},
  }
  const throwingSink = {
    configure() {},
    submit() { return true },
    close() {},
    deferRender() { throw new Error('defer failed') },
  }

  assert.equal(manager.shouldDeferRender(), false)
  manager.add(regularSink)
  assert.equal(manager.shouldDeferRender(), false)

  const unregister = manager.add(deferringSink)
  assert.equal(manager.shouldDeferRender(), false)

  // Non-boolean truthy values must not trigger deferral (strict boolean true required)
  defer = 1
  assert.equal(manager.shouldDeferRender(), false)
  defer = 'yes'
  assert.equal(manager.shouldDeferRender(), false)

  defer = true
  assert.equal(manager.shouldDeferRender(), true)

  defer = false
  manager.add(throwingSink)
  // Throwing sink does not cause shouldDeferRender to throw or defer; reported via onError
  assert.equal(manager.shouldDeferRender(), false)
  assert.equal(reported.length > 0, true)
  assert.equal(manager.stats.get(throwingSink).failed > 0, true)

  defer = true
  assert.equal(manager.shouldDeferRender(), true)

  unregister()
  assert.equal(manager.shouldDeferRender(), false)

  manager.close()
  assert.equal(manager.shouldDeferRender(), false)
})


test('SinkManager.add rejects registration and closes sink if configure re-entrantly closes manager', () => {
  const manager = new api.SinkManager()
  manager.configure({ width: 16, height: 16 })
  const closeOptions = { backendLost: true }
  const receivedClose = []
  const sink = {
    configure() { manager.close(closeOptions) },
    submit() { return true },
    close(options) { receivedClose.push(options) },
  }

  assert.throws(() => manager.add(sink), /SinkManager is closed/)
  assert.equal(manager.stats.has(sink), false)
  assert.equal(manager._registrations.length, 0)
  assert.deepEqual(receivedClose, [closeOptions])
})

test('SinkManager.add rejects re-entrant duplicate registration during configure', () => {
  const manager = new api.SinkManager()
  manager.configure({ width: 16, height: 16 })
  let innerError = null
  let configureCalls = 0
  const sink = {
    configure() {
      configureCalls += 1
      try {
        manager.add(sink)
      } catch (error) {
        innerError = error
      }
    },
    submit() { return true },
    close() {},
  }

  const remove = manager.add(sink)
  assert.match(innerError?.message || '', /Sink is already registered/)
  assert.equal(configureCalls, 1)
  assert.equal(manager._registrations.length, 1)
  remove()
  assert.equal(manager._registrations.length, 0)
})

test('SinkManager close still closes later sinks when one removes a sibling during close', () => {
  const manager = new api.SinkManager()
  const closed = []
  const later = { configure() {}, submit() { return true }, close() { closed.push('later') } }
  const skipped = { configure() {}, submit() { return true }, close() { closed.push('skipped') } }
  const first = { configure() {}, submit() { return true }, close() { closed.push('first'); manager.remove(skipped) } }
  const last = { configure() {}, submit() { return true }, close() { closed.push('last') } }

  manager.add(first)
  manager.add(skipped)
  manager.add(later)
  manager.add(last)
  manager.close()

  // Removing a sibling closes it immediately; every later sink must still be closed too.
  assert.deepEqual(closed, ['first', 'skipped', 'later', 'last'])
  assert.equal(manager._registrations.length, 0)
  assert.equal(manager.stats.size, 0)
})

test('SinkManager close still closes later sinks when one unregisters a sibling during close', () => {
  const manager = new api.SinkManager()
  const closed = []
  const second = { configure() {}, submit() { return true }, close() { closed.push('second') } }
  const third = { configure() {}, submit() { return true }, close() { closed.push('third') } }
  const first = { configure() {}, submit() { return true }, close() { closed.push('first'); unregister() } }

  manager.add(first)
  const unregister = manager.add(second)
  manager.add(third)
  manager.close()

  // The unregister call closes `second` inline; `third` must still receive its own close.
  assert.deepEqual(closed, ['first', 'second', 'third'])
})

test('SinkManager shouldDeferRender passes original sink to onError when deferRender self-removes and throws', () => {
  const reported = []
  const manager = new api.SinkManager({ onError: (error, sink) => reported.push([error.message, sink]) })
  let remove
  const sink = {
    configure() {},
    submit() { return true },
    close() {},
    deferRender() {
      remove()
      throw new Error('defer failed after remove')
    },
  }
  remove = manager.add(sink)

  assert.equal(manager.shouldDeferRender(), false)
  assert.deepEqual(reported, [['defer failed after remove', sink]])
  assert.equal(manager.stats.has(sink), false)
})
