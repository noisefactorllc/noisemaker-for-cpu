const EMPTY_DESCRIPTOR = Object.freeze({})

function normalizeDescriptor(descriptor) {
  return descriptor === undefined ? EMPTY_DESCRIPTOR : descriptor
}

function validateSink(sink) {
  if (!sink || typeof sink.configure !== 'function' || typeof sink.submit !== 'function' || typeof sink.close !== 'function') {
    throw new TypeError('Sink must implement configure, submit, and close')
  }
}

function validateCanvasDescriptor(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') throw new TypeError('Canvas sink descriptor must be an object')
  if (!Number.isSafeInteger(descriptor.width) || descriptor.width <= 0) throw new RangeError('Canvas sink width must be a positive integer')
  if (!Number.isSafeInteger(descriptor.height) || descriptor.height <= 0) throw new RangeError('Canvas sink height must be a positive integer')
}

export class CanvasSink {
  constructor(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') throw new TypeError('canvas must provide getContext()')
    this.canvas = canvas
    this.descriptor = EMPTY_DESCRIPTOR
    this.closed = false
    this.configured = false
  }

  configure(descriptor) {
    if (this.closed) return
    validateCanvasDescriptor(descriptor)
    this.descriptor = descriptor
    this.canvas.width = descriptor.width
    this.canvas.height = descriptor.height
    this.configured = true
  }

  submit(result) {
    if (this.closed) return false
    if (!this.configured) throw new Error('CanvasSink must be configured before submission')
    if (!result || typeof result.toRgba8 !== 'function' || !Number.isInteger(result.width) || !Number.isInteger(result.height)) {
      throw new TypeError('CanvasSink requires a RenderResult-compatible frame')
    }
    if (result.width !== this.descriptor.width || result.height !== this.descriptor.height) {
      throw new Error(`CanvasSink frame extent ${result.width}x${result.height} does not match configured extent ${this.descriptor.width}x${this.descriptor.height}`)
    }
    const context = this.canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D context is unavailable')
    const image = context.createImageData(result.width, result.height)
    const rgba = result.toRgba8()
    const expected = result.width * result.height * 4
    // `TypedArray#set` would silently leave the tail zeroed for a short payload and throw an
    // opaque "offset is out of bounds" RangeError for a long one, presenting a frame that mixes
    // two renders either way.
    if (!rgba || typeof rgba.length !== 'number' || rgba.length !== expected) {
      throw new TypeError(`CanvasSink frame data length ${rgba?.length} does not match the configured extent ${expected}`)
    }
    image.data.set(rgba)
    context.putImageData(image, 0, 0)
    return true
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.canvas = null
  }
}

export class SinkManager {
  constructor({ onError } = {}) {
    this._onError = onError
    this._registrations = []
    this._registrationsBySink = new Map()
    this._pendingAdds = new Set()
    this._stats = new Map()
    this._descriptor = EMPTY_DESCRIPTOR
    this._configured = false
    this._closed = false
    this._closeOptions = undefined
    this._iterationDepth = 0
    this._hasTombstones = false
  }

  get stats() {
    return this._stats
  }

  add(sink) {
    if (this._closed) throw new Error('SinkManager is closed')
    validateSink(sink)
    if (this._registrationsBySink.has(sink) || this._pendingAdds.has(sink)) {
      throw new Error('Sink is already registered')
    }
    if (this._configured) {
      this._pendingAdds.add(sink)
      try {
        sink.configure(this._descriptor)
      } finally {
        this._pendingAdds.delete(sink)
      }
      if (this._closed) {
        try {
          sink.close(this._closeOptions)
        } catch {
          // Preserve the closed-manager error.
        }
        throw new Error('SinkManager is closed')
      }
    }

    const registration = { sink, stats: { accepted: 0, dropped: 0, failed: 0 }, active: true }
    this._registrations.push(registration)
    this._registrationsBySink.set(sink, registration)
    this._stats.set(sink, registration.stats)

    let removed = false
    return () => {
      if (removed) return
      removed = true
      this._removeRegistration(registration)
    }
  }

  remove(sink) {
    this._removeRegistration(this._registrationsBySink.get(sink))
  }

  _removeRegistration(registration) {
    if (!registration || !registration.active) return
    const sink = registration.sink
    registration.active = false
    this._hasTombstones = true
    if (this._registrationsBySink.get(sink) === registration) {
      this._registrationsBySink.delete(sink)
      this._stats.delete(sink)
    }
    registration.sink = null
    try {
      sink.close()
    } finally {
      if (this._iterationDepth === 0) this._compactRegistrations()
    }
  }

  _compactRegistrations() {
    if (!this._hasTombstones) return
    let writeIndex = 0
    for (let readIndex = 0; readIndex < this._registrations.length; readIndex += 1) {
      const registration = this._registrations[readIndex]
      if (registration.active) {
        this._registrations[writeIndex] = registration
        writeIndex += 1
      }
    }
    this._registrations.length = writeIndex
    this._hasTombstones = false
  }

  configure(descriptor) {
    if (this._closed) return
    this._descriptor = normalizeDescriptor(descriptor)
    this._configured = true
    this._iterationDepth += 1
    // Snapshot the registration list: a sink that registers another sink from its own
    // configure() would otherwise be reached again by this live-array walk and receive the
    // same descriptor twice (add() already configured it).
    try {
      for (const registration of this._registrations.slice()) {
        if (!registration.active) continue
        const sink = registration.sink
        try {
          sink.configure(this._descriptor)
        } catch (error) {
          registration.stats.failed += 1
          this._report(error, sink)
        }
      }
    } finally {
      this._iterationDepth -= 1
      if (this._iterationDepth === 0) this._compactRegistrations()
    }
  }

  /**
   * Report whether any active sink asks the renderer to skip drawing the
   * next frame, for example while its encoder works through a backlog.
   * Sinks opt in with an optional deferRender() method. A throwing sink is
   * counted as failed, reported, and does not defer rendering.
   * @returns {boolean}
   */
  shouldDeferRender() {
    if (this._closed) return false

    this._iterationDepth += 1
    try {
      for (const registration of this._registrations) {
        if (!registration.active) continue
        const sink = registration.sink
        if (typeof sink.deferRender !== 'function') continue
        try {
          if (sink.deferRender() === true) return true
        } catch (error) {
          registration.stats.failed += 1
          this._report(error, sink)
        }
      }
      return false
    } finally {
      this._iterationDepth -= 1
      if (this._iterationDepth === 0) this._compactRegistrations()
    }
  }

  submit(frame, timestamp) {
    if (this._closed) return
    this._iterationDepth += 1
    try {
      for (const registration of this._registrations) {
        if (!registration.active) continue
        const sink = registration.sink
        let result
        try {
          result = sink.submit(frame, timestamp)
        } catch (error) {
          registration.stats.failed += 1
          this._report(error, sink)
          continue
        }
        if (result === true) registration.stats.accepted += 1
        else if (result === false) registration.stats.dropped += 1
      }
    } finally {
      this._iterationDepth -= 1
      if (this._iterationDepth === 0) this._compactRegistrations()
    }
  }

  close(options) {
    if (this._closed) return
    this._closed = true
    this._closeOptions = options
    let firstError
    // Snapshot the registrations: close() runs at iteration depth 0, so a sink that removes a
    // sibling from its own close() compacts the live array mid-walk and the next sink would be
    // skipped without ever being closed.
    for (const registration of this._registrations.slice()) {
      if (!registration.active) continue
      const sink = registration.sink
      registration.active = false
      registration.sink = null
      try {
        sink.close(options)
      } catch (error) {
        if (!firstError) firstError = error
      }
    }
    this._registrations.length = 0
    this._registrationsBySink.clear()
    this._stats.clear()
    this._hasTombstones = false
    if (firstError) throw firstError
  }

  _report(error, sink) {
    if (typeof this._onError !== 'function') return
    try {
      this._onError(error, sink)
    } catch {
      // Sink error reporters are isolated from rendering.
    }
  }
}
