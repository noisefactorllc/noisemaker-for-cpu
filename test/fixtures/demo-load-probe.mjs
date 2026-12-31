/**
 * Load-time probe for examples/browser/demo.js under a minimal stub DOM.
 *
 * The demo module runs `init()` at import time, so a scoping/typing mistake in
 * its wiring only shows up when the module is actually evaluated — a text-only
 * check (or `node --check`) cannot see it. This probe evaluates the module for
 * real, records the option lists the demo hands to its two `effect-select`
 * pickers, waits for the first render to settle, and exits 0 only if nothing
 * threw and the render reported success. The settled outcome is printed as one
 * `demo-probe: {...}` JSON line so tests can assert on what the page really did.
 *
 * Usage: node test/fixtures/demo-load-probe.mjs   (exit 0 = ok, 1 = failed)
 */
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const SETTLE_TIMEOUT_MS = 90000

/** Minimal classList backed by a Set, so `rendering`/`error` states are observable. */
class ClassList {
  constructor() { this._set = new Set() }
  add(...names) { for (const n of names) this._set.add(n) }
  remove(...names) { for (const n of names) this._set.delete(n) }
  contains(name) { return this._set.has(name) }
  toggle(name, force) {
    const on = force === undefined ? !this._set.has(name) : Boolean(force)
    if (on) this._set.add(name)
    else this._set.delete(name)
    return on
  }
}

class El {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase()
    this.children = []
    this.attributes = new Map()
    this.dataset = {}
    this.style = { setProperty() {}, removeProperty() {} }
    this.classList = new ClassList()
    // Own data property shadows subclass accessors (e.g. EffectSelect's `value`
    // setter, which needs internal state the base constructor has not built).
    Object.defineProperty(this, 'value', { value: '', writable: true, enumerable: true, configurable: true })
    this.textContent = ''
    this.type = ''
    this.id = ''
  }
  setAttribute(n, v) { this.attributes.set(n, String(v)) }
  getAttribute(n) { return this.attributes.has(n) ? this.attributes.get(n) : null }
  hasAttribute(n) { return this.attributes.has(n) }
  removeAttribute(n) { this.attributes.delete(n) }
  appendChild(c) {
    this.children.push(c)
    if (typeof c.connectedCallback === 'function') c.connectedCallback()
    return c
  }
  append(...cs) { for (const c of cs) this.appendChild(c) }
  remove() {}
  querySelector() { return new El('div') }
  querySelectorAll() { return [] }
  closest() { return null }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return true }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() { return false }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 } }
  set innerHTML(v) { this._html = v; this.children = [] }
  get innerHTML() { return this._html ?? '' }
}

// Every `effect-select` instance has setEffects wrapped so the probe can record
// which option list the demo actually offered, keyed by the DOM id it came from.
const pickerOptions = {}
const defs = new Map()
globalThis.HTMLElement = El
globalThis.customElements = {
  define: (n, c) => {
    if (n === 'effect-select' && typeof c.prototype.setEffects === 'function') {
      const original = c.prototype.setEffects
      c.prototype.setEffects = function (options) {
        const key = this.__probeId ?? this.getAttribute('aria-label') ?? `anonymous-${Object.keys(pickerOptions).length}`
        pickerOptions[key] = Array.isArray(options) ? options.map((o) => `${o.namespace}/${o.name}`) : null
        return original.call(this, options)
      }
    }
    defs.set(n, c)
  },
  get: (n) => defs.get(n),
  whenDefined: async () => El,
}
globalThis.window = { innerHeight: 640, addEventListener() {} }
globalThis.innerHeight = 640
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(0), 0)
globalThis.CSS = { escape: (s) => s }
globalThis.Event = class { constructor(t) { this.type = t } }
globalThis.devicePixelRatio = 1

const makeCanvas = () => {
  const el = new El('canvas')
  el.width = 0
  el.height = 0
  el.getContext = () => ({
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {},
    drawImage() {},
    clearRect() {},
    getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
  })
  return el
}

const makeNode = (tag) => {
  const Custom = defs.get(tag)
  if (Custom) return new Custom()
  if (tag === 'canvas') return makeCanvas()
  return new El(tag)
}
const tagForId = (id) => (id === 'add-effect' ? 'effect-select' : id === 'canvas' ? 'canvas' : 'div')

// Memoise by id: demo.js keeps the element it looked up, so the probe must read
// the same instance to see the status text / error banner the render wrote.
const byId = new Map()
const elementById = (id) => {
  if (!byId.has(id)) {
    const el = makeNode(tagForId(id))
    el.__probeId = id
    el.id = id
    byId.set(id, el)
  }
  return byId.get(id)
}

globalThis.document = {
  head: new El('head'),
  body: new El('body'),
  documentElement: new El('html'),
  createElement: makeNode,
  createElementNS: (_, t) => new El(t),
  getElementById: elementById,
  querySelector: () => new El('div'),
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
}

let failure = null
process.on('unhandledRejection', (e) => { failure = failure ?? e })

const status = () => elementById('status').textContent
const banner = () => elementById('errorBanner').textContent
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// A 256x256 CPU render takes seconds; wait for it to finish rather than for a
// fixed delay, because runRender() swallows a render-time throw into the error
// banner instead of rejecting.
async function settle() {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (banner()) return
    if (/\d+ passes/.test(status())) return
    await sleep(50)
  }
}

try {
  await import(join(root, 'examples/browser/demo.js'))
  await settle()
} catch (err) {
  failure = err
}

const report = {
  pickers: pickerOptions,
  status: status(),
  error: banner(),
}

if (failure) {
  const first = String(failure && failure.stack ? failure.stack.split('\n').slice(0, 3).join(' | ') : failure)
  console.log(`demo-load-failed: ${first}`)
  console.log(`demo-probe: ${JSON.stringify(report)}`)
  process.exit(1)
}
if (report.error) {
  console.log(`demo-load-failed: render error banner: ${report.error}`)
  console.log(`demo-probe: ${JSON.stringify(report)}`)
  process.exit(1)
}
if (!/\d+ passes/.test(report.status)) {
  console.log(`demo-load-failed: no render status after ${SETTLE_TIMEOUT_MS} ms`)
  console.log(`demo-probe: ${JSON.stringify(report)}`)
  process.exit(1)
}
console.log(`demo-probe: ${JSON.stringify(report)}`)
console.log('demo-load-ok')
process.exit(0)
