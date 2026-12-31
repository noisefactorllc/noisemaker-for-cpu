import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { createDefaultRegistry, CpuRenderer, kernels, kernelFactories, compileDsl } from '../src/index.js'
import { buildDsl, pickerEntries, RETIRED_EFFECTS } from '../examples/browser/pipeline.js'

test('a representative demo pipeline renders finite, non-blank RGBA bytes', () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const state = {
    generator: { id: 'synth/noise', values: { scaleX: 18, scaleY: 12, ridges: true, type: 'sine' } },
    filters: [{ id: 'filter/posterize', values: { levels: 8 }, skipped: false }],
  }
  const dsl = buildDsl(state, registry)
  const result = renderer.render(dsl, { width: 32, height: 32, seed: 11, time: 0 })
  const bytes = result.toRgba8()
  assert.equal(bytes.length, 32 * 32 * 4)
  assert.equal(bytes.every((b) => Number.isFinite(b)), true)
  assert.equal(
    bytes.some((b) => b !== 0),
    true,
  ) // not a blank frame
})

test('rendering is deterministic, seed-sensitive, and alpha is fully opaque', () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const dsl = buildDsl({ generator: { id: 'synth/noise', values: {} }, filters: [] }, registry)
  const first = renderer.render(dsl, { width: 8, height: 8, seed: 11, time: 0 }).toRgba8()
  const again = renderer.render(dsl, { width: 8, height: 8, seed: 11, time: 0 }).toRgba8()
  const reseeded = renderer.render(dsl, { width: 8, height: 8, seed: 12, time: 0 }).toRgba8()
  assert.deepEqual([...again], [...first]) // same inputs -> same bytes
  assert.ok(reseeded.some((v, i) => v !== first[i])) // the seed reaches the kernel
  assert.equal(first.every((v, i) => i % 4 !== 3 || v === 255), true) // opaque alpha
})

test('non-positive or fractional dimensions are rejected; 1x1 is exactly 4 bytes', () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const dsl = buildDsl({ generator: { id: 'synth/solid', values: {} }, filters: [] }, registry)
  for (const size of [{ width: 0, height: 4 }, { width: 4, height: 0 }, { width: -3, height: 4 }, { width: 4.5, height: 4 }]) {
    assert.throws(() => renderer.render(dsl, { ...size, seed: 1, time: 0 }), /positive integer/)
  }
  assert.equal(renderer.render(dsl, { width: 1, height: 1, seed: 1, time: 0 }).toRgba8().length, 4)
})

test('out-of-range color channels clamp instead of wrapping', () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const dsl = buildDsl({ generator: { id: 'synth/solid', values: { color: [2, -1, 0.5] } }, filters: [] }, registry)
  assert.deepEqual([...renderer.render(dsl, { width: 1, height: 1, seed: 1, time: 0 }).toRgba8()], [255, 0, 128, 255])
})

test('every effect the demo picker offers compiles against the real registry', () => {
  const registry = createDefaultRegistry()
  // The offered set is demo.js's own decision, so read it from pickerEntries()
  // rather than re-deriving it here: a mirror would pass even if demo.js stopped
  // filtering by domain. Domain filtering is what keeps a volume-only
  // synth3d/filter3d entry out of a picker that drives one 2-D image.
  const { generators, filters } = pickerEntries(registry)
  assert.ok(generators.length > 0 && filters.length > 0)

  for (const def of [...generators, ...filters]) {
    assert.equal(def.domain, 'image', `${def.id} is not image-domain`)
    assert.equal(RETIRED_EFFECTS.includes(def.id), false, `${def.id} is retired`)
  }
  // The registry really does hold volume-domain entries, so the domain rule is
  // exercised rather than vacuously true. (The retired 1.x filter ids are not
  // in this registry at all, so RETIRED_EFFECTS is a belt-and-braces guard.)
  assert.ok(registry.list().some((d) => d.domain !== 'image' && d.kind === 'generator'))
  assert.ok(registry.list().some((d) => d.domain !== 'image' && d.kind === 'filter'))

  for (const def of generators) {
    const dsl = buildDsl({ generator: { id: def.id, values: {} }, filters: [] }, registry)
    assert.doesNotThrow(() => compileDsl(dsl, registry), `generator ${def.id}`)
  }
  for (const def of filters) {
    const dsl = buildDsl(
      { generator: { id: 'synth/solid', values: {} }, filters: [{ id: def.id, values: {} }] },
      registry,
    )
    assert.doesNotThrow(() => compileDsl(dsl, registry), `filter ${def.id}`)
  }
})

test('a non-image generator or filter is refused by the compiled program, which is why the picker excludes it', () => {
  const registry = createDefaultRegistry()
  const volumeGenerator = registry.list().find((d) => d.kind === 'generator' && d.domain !== 'image')
  const volumeFilter = registry.list().find((d) => d.kind === 'filter' && d.domain !== 'image')
  assert.ok(volumeGenerator && volumeFilter, 'registry must still ship volume-domain entries')
  assert.throws(
    () => compileDsl(buildDsl({ generator: { id: volumeGenerator.id, values: {} }, filters: [] }, registry), registry),
    /requires a (current image|volume input)/,
  )
  assert.throws(
    () =>
      compileDsl(
        buildDsl({ generator: { id: 'synth/solid', values: {} }, filters: [{ id: volumeFilter.id, values: {} }] }, registry),
        registry,
      ),
    /requires a (current image|volume input)/,
  )
})

// ---------- stub DOM ----------
// demo.js runs init() at import time, so a scoping/typing mistake in its wiring
// (an unexported helper, a renamed import) throws only when the module is
// evaluated -- `node --check` and text-only assertions cannot see it. The demo
// is therefore evaluated for real, in this process, against the minimal stub
// DOM below. Evaluating in-process (rather than in a spawned helper script)
// keeps the check self-contained in this file, so no extra fixture has to ship
// alongside it. Each effect-select records the option list demo.js handed it.

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

class StubClassList {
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

class StubElement {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase()
    this.children = []
    this.attributes = new Map()
    this.dataset = {}
    this.style = { setProperty() {}, removeProperty() {} }
    this.classList = new StubClassList()
    // An own data property shadows subclass accessors such as EffectSelect's
    // `value` setter, which reads internal state the base constructor has not
    // built yet.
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
  replaceChildren(...cs) { this.children = cs }
  querySelector() { return new StubElement('div') }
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

/** Install the stub DOM globals; returns the live element map and recorded pickers. */
function installStubDom() {
  const pickers = {}
  const classes = new Map()
  const byId = new Map()

  const stubCanvas = () => {
    const el = new StubElement('canvas')
    el.getContext = () => ({
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
      drawImage() {},
      clearRect() {},
      getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    })
    return el
  }
  const create = (tag) => {
    const Ctor = classes.get(String(tag))
    if (Ctor) return new Ctor()
    return String(tag) === 'canvas' ? stubCanvas() : new StubElement(tag)
  }
  const byElementId = (id) => {
    if (!byId.has(id)) {
      const el = create(id === 'add-effect' ? 'effect-select' : id === 'canvas' ? 'canvas' : 'div')
      el.id = id
      byId.set(id, el)
    }
    return byId.get(id)
  }

  globalThis.HTMLElement = StubElement
  globalThis.customElements = {
    define(name, ctor) {
      // Record what each picker is offered, keyed by its aria-label / id.
      if (typeof ctor.prototype?.setEffects === 'function') {
        const original = ctor.prototype.setEffects
        ctor.prototype.setEffects = function (options) {
          const key = this.getAttribute('aria-label') ?? this.id
          pickers[key] = Array.isArray(options) ? options.map((o) => `${o.namespace}/${o.name}`) : null
          return original.call(this, options)
        }
      }
      classes.set(name, ctor)
    },
    get: (name) => classes.get(name),
    whenDefined: async () => StubElement,
  }
  globalThis.window = { innerHeight: 640, innerWidth: 640, addEventListener() {} }
  globalThis.innerHeight = 640
  globalThis.innerWidth = 640
  globalThis.devicePixelRatio = 1
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(0), 0)
  globalThis.CSS = { escape: (s) => s }
  globalThis.document = {
    head: new StubElement('head'),
    body: new StubElement('body'),
    documentElement: new StubElement('html'),
    createElement: create,
    createElementNS: (_, tag) => new StubElement(tag),
    getElementById: byElementId,
    querySelector: () => new StubElement('div'),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  }
  return { pickers, byId, byElementId }
}

test('the demo page loads, offers exactly the image-domain pickers, and completes its first render', async () => {
  // demo.js runs init() at import time, so a scoping mistake in its wiring (an
  // unexported helper, a renamed import) throws only when the module is
  // evaluated -- `node --check` and text-only checks cannot see it. The probe
  // also records the option lists demo.js actually hands to each picker and
  // waits for the 256x256 render to settle, because runRender() converts a
  // render-time throw into an error banner instead of a rejection.
  const { pickers, byElementId } = installStubDom()
  const status = () => byElementId('status').textContent
  const banner = () => byElementId('errorBanner').textContent

  await import(join(REPO_ROOT, 'examples/browser/demo.js'))

  // The first render is asynchronous (tile scheduler); wait for it to settle.
  const deadline = Date.now() + 90000
  while (Date.now() < deadline && !banner() && !/\d+ passes/.test(status())) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }

  const report = { status: status(), error: banner(), pickers }
  assert.equal(report.error, '', 'the render must not raise an error banner')
  assert.match(report.status, /\d+ passes/)

  // Observed picker contents must equal pickerEntries()' answer for both
  // pickers: this is what fails if demo.js stops filtering by domain.
  const registry = createDefaultRegistry()
  const expected = pickerEntries(registry)
  const ids = (list) => list.map((d) => d.id).sort()
  assert.deepEqual(Object.keys(report.pickers).sort(), ['add-effect', 'generator effect'])
  assert.deepEqual([...report.pickers['add-effect']].sort(), ids(expected.filters))
  assert.deepEqual([...report.pickers['generator effect']].sort(), ids(expected.generators))
  assert.equal(report.pickers['generator effect'].includes('synth/noise'), true)

  // Independent oracle: resolve each observed id through the registry and check
  // its real domain/kind. This still fails if demo.js offers a volume entry,
  // even if pickerEntries() itself were changed to match the regression.
  for (const [picker, list] of Object.entries(report.pickers)) {
    for (const id of list) {
      const def = registry.get(id.split('/')[0], id.split('/').slice(1).join('/'))
      assert.ok(def, `${picker} offered unknown effect ${id}`)
      assert.equal(def.domain, 'image', `${picker} offered non-image ${id} (${def.domain})`)
      assert.equal(def.kind, picker === 'add-effect' ? 'filter' : 'generator', `${picker} offered ${id} of kind ${def.kind}`)
      assert.equal(RETIRED_EFFECTS.includes(id), false, `${picker} offered retired ${id}`)
    }
  }
})

test('a solid generator renders the requested color', () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const state = {
    generator: { id: 'synth/solid', values: { color: [1, 0, 0] } },
    filters: [],
  }
  const dsl = buildDsl(state, registry)
  const result = renderer.render(dsl, { width: 8, height: 8, seed: 1, time: 0 })
  const bytes = result.toRgba8()
  // top-left pixel should be red-ish
  assert.ok(bytes[0] > 200, `expected red channel high, got ${bytes[0]}`)
  assert.ok(bytes[1] < 60, `expected green channel low, got ${bytes[1]}`)
  assert.ok(bytes[2] < 60, `expected blue channel low, got ${bytes[2]}`)
})
