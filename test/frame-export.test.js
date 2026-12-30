import test from 'node:test'
import assert from 'node:assert/strict'

import * as api from '../src/index.js'

class FakeAdapter {
  constructor() {
    this.slots = []
    this.destroyError = null
  }

  createSlot(index, descriptor) {
    const slot = { index, descriptor, pending: false, ready: false, value: null, destroys: 0 }
    this.slots.push(slot)
    return slot
  }

  begin(slot, value) {
    slot.pending = true
    slot.ready = false
    slot.value = value
  }

  poll(slot) {
    return slot.ready
  }

  read(slot) {
    slot.pending = false
    return slot.value
  }

  destroySlot(slot) {
    slot.destroys += 1
    if (this.destroyError === slot.index) throw new Error(`destroy ${slot.index} failed`)
  }
}

function result(bytes) {
  return new api.RenderResult(api.Surface.fromRgba8(1, 1, new Uint8Array(bytes)))
}

function floatResult(width, height, values) {
  return new api.RenderResult(new api.Surface(width, height, new Float32Array(values)))
}

function exportBytes(renderer, frame, alphaMode) {
  const queue = renderer.createFrameExportQueue({ slots: 2 })
  let bytes
  queue.configure({ width: frame.width, height: frame.height, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode, fps: 60 })
  assert.equal(queue.enqueue(frame, 42, (exported) => { bytes = [...exported.data] }), true)
  queue.poll()
  queue.close()
  return bytes
}

test('FrameExportQueue validates adapters and enforces a bounded slot count', () => {
  assert.throws(() => new api.FrameExportQueue({}), /adapter/)
  assert.throws(() => new api.FrameExportQueue(new FakeAdapter(), { slots: 1 }), /2 through 8/)
  assert.throws(() => new api.FrameExportQueue(new FakeAdapter(), { slots: 9 }), /2 through 8/)
  assert.doesNotThrow(() => new api.FrameExportQueue(new FakeAdapter(), { slots: 2 }))
})

test('FrameExportQueue drops overflow, preserves callback context, and reuses completed slots', () => {
  const adapter = new FakeAdapter()
  const queue = new api.FrameExportQueue(adapter, { slots: 2 })
  const completed = []
  const context = { sequence: 7 }
  queue.configure({ width: 1, height: 1 })

  assert.equal(queue.enqueue('one', 10, (frame, timestamp, value) => completed.push([frame, timestamp, value]), context), true)
  assert.equal(queue.enqueue('two', 20, () => {}), true)
  assert.equal(queue.enqueue('overflow', 30, () => {}), false)
  adapter.slots[0].ready = true
  queue.poll()

  assert.deepEqual(completed, [['one', 10, context]])
  assert.equal(queue.enqueue('replacement', 40, () => {}), true)
  assert.deepEqual(queue.stats, { accepted: 3, dropped: 1, completed: 1, failed: 0 })
})

test('FrameExportQueue isolates callback failures and remains reusable', () => {
  const errors = []
  const adapter = new FakeAdapter()
  const queue = new api.FrameExportQueue(adapter, { slots: 2, onError(error) { errors.push(error.message) } })
  queue.configure({ width: 1, height: 1 })
  queue.enqueue('one', 10, () => { throw new Error('callback failed') })
  adapter.slots[0].ready = true

  queue.poll()

  assert.deepEqual(errors, ['callback failed'])
  assert.equal(queue.available, true)
  assert.deepEqual(queue.stats, { accepted: 1, dropped: 0, completed: 0, failed: 1 })
})

test('FrameExportQueue closes every slot once and becomes terminal after a destroy error', () => {
  const adapter = new FakeAdapter()
  const queue = new api.FrameExportQueue(adapter, { slots: 2 })
  queue.configure({ width: 1, height: 1 })
  adapter.destroyError = 0

  assert.throws(() => queue.close(), /destroy 0 failed/)
  assert.deepEqual(adapter.slots.map((slot) => slot.destroys), [1, 1])
  assert.doesNotThrow(() => queue.close())
  assert.equal(queue.available, false)
  assert.equal(queue.enqueue('late', 0, () => {}), false)
})

test('CpuRenderer frame export copies distinct rows in top-down order into reusable frames', () => {
  const renderer = new api.CpuRenderer({ registry: api.createDefaultRegistry(), kernels: api.kernels, kernelFactories: api.kernelFactories })
  const queue = renderer.createFrameExportQueue({ slots: 2 })
  const frames = []
  queue.configure({ width: 1, height: 2, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 60 })
  const first = floatResult(1, 2, [1, 0, 0.5, 1, 0, 0.25, 1, 1])

  assert.equal(queue.enqueue(first, 42, (frame) => frames.push([...frame.data])), true)
  first.surface.clear([0, 1, 0, 1])
  queue.poll()

  assert.deepEqual(frames, [[255, 0, 128, 255, 0, 64, 255, 255]])
  assert.deepEqual(queue.stats, { accepted: 1, dropped: 0, completed: 1, failed: 0 })
  queue.close()
})

test('CpuRenderer frame export applies straight and opaque alpha modes without reordering rows', () => {
  const renderer = new api.CpuRenderer({ registry: api.createDefaultRegistry(), kernels: api.kernels, kernelFactories: api.kernelFactories })
  const frame = floatResult(1, 2, [2, 0.002, 0.5, 0.25, -1, 0.5, 1.5, 0.5])

  assert.deepEqual(exportBytes(renderer, frame, 'straight'), [255, 1, 128, 64, 0, 128, 255, 128])
  assert.deepEqual(exportBytes(renderer, frame, 'opaque'), [255, 1, 128, 255, 0, 128, 255, 255])
})

test('CpuRenderer frame export premultiplies float RGB before its single RGBA8 conversion', () => {
  const renderer = new api.CpuRenderer({ registry: api.createDefaultRegistry(), kernels: api.kernels, kernelFactories: api.kernelFactories })
  const frame = floatResult(1, 2, [2, 0.002, 0.5, 0.25, -1, 0.5, 1.5, 0.5])

  assert.deepEqual(exportBytes(renderer, frame, 'premultiplied'), [128, 0, 32, 64, 0, 64, 191, 128])
})

test('CpuRenderer frame export rejects a result whose extent differs from its descriptor', () => {
  const renderer = new api.CpuRenderer({ registry: api.createDefaultRegistry(), kernels: api.kernels, kernelFactories: api.kernelFactories })
  const errors = []
  const queue = renderer.createFrameExportQueue({ slots: 2, onError(error) { errors.push(error.message) } })
  queue.configure({ width: 2, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 60 })

  assert.equal(queue.enqueue(result([0, 0, 0, 255]), 0, () => {}), false)
  assert.match(errors[0], /extent 1x1 does not match configured extent 2x1/)
  assert.deepEqual(queue.stats, { accepted: 0, dropped: 0, completed: 0, failed: 1 })
})

test('CpuFrameExportAdapter directly handles createSlot, begin, poll, read, and destroySlot across alpha modes', () => {
  const adapter = new api.CpuFrameExportAdapter()
  const slot = adapter.createSlot(0, { width: 2, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 30 })
  assert.equal(slot.index, 0)
  assert.equal(slot.ready, false)
  assert.equal(adapter.poll(slot), false)

  const frame = floatResult(2, 1, [0.5, 0.2, 0.8, 1, 0, 1, 0, 0.5])
  adapter.begin(slot, frame)
  assert.equal(adapter.poll(slot), true)

  const readFrame = adapter.read(slot)
  assert.equal(readFrame.width, 2)
  assert.equal(readFrame.height, 1)
  assert.deepEqual([...readFrame.data], [128, 51, 204, 255, 0, 255, 0, 128])
  assert.equal(adapter.poll(slot), false)

  const opaqueSlot = adapter.createSlot(1, { width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'opaque', fps: 30 })
  adapter.begin(opaqueSlot, floatResult(1, 1, [0.25, 0.5, 0.75, 0.1]))
  assert.deepEqual([...adapter.read(opaqueSlot).data], [64, 128, 191, 255])

  const premulSlot = adapter.createSlot(2, { width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'premultiplied', fps: 30 })
  adapter.begin(premulSlot, floatResult(1, 1, [0.5, 1, 0.25, 0.5]))
  assert.deepEqual([...adapter.read(premulSlot).data], [64, 128, 32, 128])

  adapter.destroySlot(slot)
  assert.throws(() => adapter.begin(slot, frame), /not usable/)
  assert.throws(() => adapter.poll(slot), /not usable/)
  assert.throws(() => adapter.read(slot), /not usable/)
})

test('CpuFrameExportAdapter rejects a source whose data length cannot fill its reusable slot', () => {
  const adapter = new api.CpuFrameExportAdapter()
  const slot = adapter.createSlot(0, { width: 2, height: 1, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'straight', fps: 60 })
  adapter.begin(slot, floatResult(2, 1, [1, 1, 1, 1, 1, 1, 1, 1]))
  assert.deepEqual([...adapter.read(slot).data], [255, 255, 255, 255, 255, 255, 255, 255])

  // A short surface would leave the previous frame's tail bytes in the reused buffer, so it is rejected
  // instead of exporting a frame that mixes two renders.
  assert.throws(
    () => adapter.begin(slot, { width: 2, height: 1, surface: { data: new Float32Array([0, 0, 0, 1]) } }),
    /source data length 4 does not match the configured extent 8/,
  )
  // An oversized surface is rejected too rather than being silently truncated to the configured extent.
  assert.throws(
    () => adapter.begin(slot, { width: 2, height: 1, surface: { data: new Float32Array(12).fill(1) } }),
    /source data length 12 does not match the configured extent 8/,
  )
  assert.equal(adapter.poll(slot), false)

  // A rejected frame leaves the slot not ready, and the next good frame still fills every byte.
  adapter.begin(slot, floatResult(2, 1, [0, 0.5, 1, 1, 1, 0, 0, 1]))
  assert.deepEqual([...adapter.read(slot).data], [0, 128, 255, 255, 255, 0, 0, 255])
})

test('FrameExportQueue handles re-entrant close during configure while preserving backendLost semantics', () => {
  const events = []
  let queue
  const adapter = {
    createSlot(index) {
      events.push(['create', index])
      queue.close()
      return { index }
    },
    begin() {},
    poll() { return false },
    read() { return null },
    destroySlot(slot) { events.push(['destroy', slot.index]) },
  }
  queue = new api.FrameExportQueue(adapter, { slots: 2 })
  queue.configure({ width: 4, height: 4 })
  assert.deepEqual(events, [['create', 0], ['destroy', 0]])
  assert.equal(queue.adapter, null)
  assert.equal(queue.available, false)

  const lostEvents = []
  let lostQueue
  const lostAdapter = {
    createSlot(index) {
      lostEvents.push(['create', index])
      if (index === 1) lostQueue.close({ backendLost: true })
      return { index }
    },
    begin() {},
    poll() { return false },
    read() { return null },
    destroySlot(slot) { lostEvents.push(['destroy', slot.index]) },
  }
  lostQueue = new api.FrameExportQueue(lostAdapter, { slots: 2 })
  lostQueue.configure({ width: 4, height: 4 })
  assert.deepEqual(lostEvents, [['create', 0], ['create', 1]])
  assert.equal(lostQueue.adapter, null)
  assert.equal(lostQueue.available, false)

  const reconfEvents = []
  let reconfQueue
  const reconfAdapter = {
    createSlot(index, descriptor) {
      reconfEvents.push(['create', index, descriptor.width])
      return { index }
    },
    begin() {},
    poll() { return false },
    read() { return null },
    destroySlot(slot) {
      reconfEvents.push(['destroy', slot.index])
      reconfQueue.close()
    },
  }
  reconfQueue = new api.FrameExportQueue(reconfAdapter, { slots: 2 })
  reconfQueue.configure({ width: 4, height: 4 })
  reconfQueue.configure({ width: 8, height: 8 })
  assert.deepEqual(reconfEvents, [
    ['create', 0, 4],
    ['create', 1, 4],
    ['destroy', 0],
    ['destroy', 1],
  ])
  assert.equal(reconfQueue.adapter, null)
  assert.equal(reconfQueue.available, false)
})

test('FrameExportQueue handles re-entrant close during enqueue and poll', () => {
  const errors = []
  let queue
  const adapter = {
    createSlot(index) { return { index } },
    begin() { queue.close() },
    poll() { return false },
    read() { return null },
    destroySlot() {},
  }
  queue = new api.FrameExportQueue(adapter, { slots: 2, onError(err) { errors.push(err) } })
  queue.configure({ width: 4, height: 4 })
  assert.equal(queue.enqueue('f', 1, () => {}), false)
  assert.deepEqual(queue.stats, { accepted: 0, dropped: 0, completed: 0, failed: 0 })
  assert.deepEqual(errors, [])

  const throwingErrors = []
  let throwingQueue
  const throwingAdapter = {
    createSlot(index) { return { index } },
    begin() {
      throwingQueue.close()
      throw new Error('begin after close')
    },
    poll() { return false },
    read() { return null },
    destroySlot() {},
  }
  throwingQueue = new api.FrameExportQueue(throwingAdapter, { slots: 2, onError(err) { throwingErrors.push(err) } })
  throwingQueue.configure({ width: 4, height: 4 })
  assert.equal(throwingQueue.enqueue('f', 2, () => {}), false)
  assert.deepEqual(throwingQueue.stats, { accepted: 0, dropped: 0, completed: 0, failed: 0 })
  assert.deepEqual(throwingErrors, [])

  const pollErrors = []
  let reads = 0
  let pollQueue
  const pollAdapter = {
    createSlot(index) { return { index } },
    begin() {},
    poll() { pollQueue.close(); return true },
    read() { reads += 1; return 'frame' },
    destroySlot() {},
  }
  pollQueue = new api.FrameExportQueue(pollAdapter, { slots: 2, onError(err) { pollErrors.push(err) } })
  pollQueue.configure({ width: 4, height: 4 })
  assert.equal(pollQueue.enqueue('f', 1, () => {}), true)
  pollQueue.poll()
  assert.equal(reads, 0)
  assert.deepEqual(pollErrors, [])
  assert.deepEqual(pollQueue.stats, { accepted: 1, dropped: 0, completed: 0, failed: 0 })

  const readErrors = []
  const delivered = []
  let readQueue
  const readAdapter = {
    createSlot(index) { return { index } },
    begin() {},
    poll() { return true },
    read() { readQueue.close(); return 'frame' },
    destroySlot() {},
  }
  readQueue = new api.FrameExportQueue(readAdapter, { slots: 2, onError(err) { readErrors.push(err) } })
  readQueue.configure({ width: 4, height: 4 })
  assert.equal(readQueue.enqueue('f', 1, (frame) => delivered.push(frame)), true)
  readQueue.poll()
  assert.deepEqual(delivered, [])
  assert.deepEqual(readErrors, [])
  assert.deepEqual(readQueue.stats, { accepted: 1, dropped: 0, completed: 0, failed: 0 })

  const cbAdapter = new FakeAdapter()
  const cbQueue = new api.FrameExportQueue(cbAdapter, { slots: 2 })
  const cbDelivered = []
  cbQueue.configure({ width: 4, height: 4 })
  cbQueue.enqueue('first', 1, (frame) => {
    cbDelivered.push(frame)
    cbQueue.close()
  })
  cbQueue.enqueue('second', 2, (frame) => cbDelivered.push(frame))
  cbAdapter.slots[0].ready = true
  cbAdapter.slots[1].ready = true
  cbQueue.poll()
  assert.deepEqual(cbDelivered, ['first'])
  assert.deepEqual(cbQueue.stats, { accepted: 2, dropped: 0, completed: 1, failed: 0 })

  for (const backendLost of [false, true]) {
    const raiseErrors = []
    const raiseAdapter = new FakeAdapter()
    const raiseQueue = new api.FrameExportQueue(raiseAdapter, { slots: 2, onError(err) { raiseErrors.push(err) } })
    raiseQueue.configure({ width: 4, height: 4 })
    raiseQueue.enqueue('first', 1, () => {
      raiseQueue.close({ backendLost })
      throw new Error('callback failed after close')
    })
    raiseQueue.enqueue('second', 2, () => {})
    raiseAdapter.slots[0].ready = true
    raiseAdapter.slots[1].ready = true
    raiseQueue.poll()
    assert.deepEqual(raiseErrors, [])
    assert.deepEqual(raiseQueue.stats, { accepted: 2, dropped: 0, completed: 0, failed: 0 })
  }
})

