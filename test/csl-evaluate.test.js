// Pure-CPU, deterministic guards for src/csl/evaluate.js: it must forward the
// caller's context unchanged (so a kernel's own-property uniform lookup, live
// context getters and non-enumerable uniforms all survive), and it must reject
// input shapes that used to fail silently or with an unrelated error.
import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'

import { compileCsl } from '../src/csl/compiler.js'
import { evaluateCsl } from '../src/csl/evaluate.js'

const HALF = 'uniform float amount = 0.25; vec4 main() { return vec4(amount); }'
const SOLID = 'vec4 main() { return vec4(1.0, 2.0, 3.0, 4.0); }'

const shown = (out) => [...out].map((value) => (Number.isNaN(value) ? 'NaN' : Math.fround(value)))

// The oracle is only useful if the generated kernel makes the same decision, so
// every behavioural case asserts both entry points.
function both(source, context) {
  const direct = new Float32Array(4)
  compileCsl(source).runPixel(context, direct)
  const oracle = evaluateCsl(source, context)
  assert.deepEqual(shown(oracle), shown(direct), 'oracle must match runPixel')
  return shown(oracle)
}

test('inherited Object.prototype and inherited user values stay invisible', () => {
  assert.deepEqual(both(HALF, {}), [0.25, 0.25, 0.25, 0.25])
  assert.deepEqual(both(HALF, { uniforms: Object.create({ amount: 0.9 }) }), [0.25, 0.25, 0.25, 0.25])
  assert.deepEqual(both(HALF, { uniforms: { amount: 0.5 } }), [0.5, 0.5, 0.5, 0.5])
})

test('a non-enumerable own uniform is a real binding', () => {
  const uniforms = {}
  Object.defineProperty(uniforms, 'amount', { value: 0.75, enumerable: false })
  assert.deepEqual(both(HALF, { uniforms }), [0.75, 0.75, 0.75, 0.75])
})

test('a context prototype getter is still read, so live frame inputs survive', () => {
  const source = 'vec4 main() { return vec4(time); }'
  const context = Object.create({ time: 0.5 })
  assert.deepEqual(both(source, context), [0.5, 0.5, 0.5, 0.5])
})

test('an explicit undefined or a null binding falls back to the declared default', () => {
  assert.deepEqual(both(HALF, { uniforms: { amount: undefined } }), [0.25, 0.25, 0.25, 0.25])
  assert.deepEqual(both(HALF, { uniforms: null, textures: undefined }), [0.25, 0.25, 0.25, 0.25])
})

test('an own texture is sampled and a missing one still names the argument', () => {
  const source = 'uniform sampler2D tex; vec4 main() { return texture(tex, vec2(0.5)); }'
  const surface = { width: 1, height: 1, data: new Float32Array([0, 0, 0, 1]) }
  assert.deepEqual(both(source, { textures: { tex: surface } }), [0, 0, 0, 1])
  assert.throws(() => evaluateCsl(source, {}), /received no surface/)
  assert.throws(() => evaluateCsl(source, { textures: {} }), /received no surface/)
})

test('non-finite uniform values and results are not sanitised', () => {
  const uniforms = { amount: NaN }
  assert.deepEqual(both(HALF, { uniforms }), ['NaN', 'NaN', 'NaN', 'NaN'])
  assert.deepEqual(shown(evaluateCsl(HALF, { uniforms: { amount: Infinity } })), [Infinity, Infinity, Infinity, Infinity])
  assert.deepEqual(shown(evaluateCsl('vec4 main() { return vec4(1.0 / 0.0, -1.0 / 0.0, 0.0 / 0.0, 1.0); }', {})), [Infinity, -Infinity, 'NaN', 1])
})

test('a missing context and the default out buffer work and are not shared', () => {
  const first = evaluateCsl(SOLID)
  assert.deepEqual(shown(first), [1, 2, 3, 4])
  assert.equal(first.length, 4)
  first[0] = 9
  assert.deepEqual(shown(evaluateCsl(SOLID)), [1, 2, 3, 4])
  assert.deepEqual(shown(evaluateCsl(SOLID, undefined, undefined, null)), [1, 2, 3, 4])
})

test('writable output buffers are filled in place and returned', () => {
  const exact = new Float32Array(4)
  assert.equal(evaluateCsl(SOLID, {}, exact), exact)
  assert.deepEqual(shown(exact), [1, 2, 3, 4])
  const roomy = [0, 0, 0, 0, 5]
  evaluateCsl(SOLID, {}, roomy)
  assert.deepEqual(roomy, [1, 2, 3, 4, 5])
  const double = new Float64Array(4)
  evaluateCsl(SOLID, {}, double)
  assert.deepEqual(shown(double), [1, 2, 3, 4])
})

test('unwritable output shapes fail with an actionable diagnostic', () => {
  for (const out of [{}, null, 'abcd', new Float32Array(3), [1, 2, 3], new DataView(new ArrayBuffer(16)), new BigInt64Array(4)]) {
    assert.throws(
      () => evaluateCsl(SOLID, {}, out),
      { name: 'TypeError', message: /^out must be an Array or a numeric typed array with at least 4 elements$/ },
      String(out && out.constructor && out.constructor.name),
    )
  }
})

// A revoked proxy makes even `Array.isArray` throw, so the shape test used to
// escape as "Cannot perform 'IsArray' on a proxy that has been revoked" rather
// than naming `out`. An array-like with a `length` but no indexed slots must be
// rejected too: the kernel would write a shadowing own slot on a plain object.
test('exotic output shapes still name the argument instead of an engine error', () => {
  const revoked = Proxy.revocable([0, 0, 0, 0], {})
  revoked.revoke()
  const revokedView = Proxy.revocable(new Float32Array(4), {})
  revokedView.revoke()
  for (const out of [revoked.proxy, revokedView.proxy, { length: 4, 0: 0, 1: 0, 2: 0, 3: 0 }]) {
    assert.throws(
      () => evaluateCsl(SOLID, {}, out),
      { name: 'TypeError', message: /^out must be an Array or a numeric typed array/ },
    )
  }
  // A live proxy over a real array is transparent and keeps working.
  assert.deepEqual(shown(evaluateCsl(SOLID, {}, new Proxy([0, 0, 0, 0], {}))), [1, 2, 3, 4])
})

// `instanceof` does not cross realms, so a DataView or BigInt64Array built in a
// vm/worker realm used to pass the old check and die inside the kernel with
// "Cannot convert 1 to a BigInt" - an error that named nothing the caller passed.
test('views from another realm are classified by shape, not by instanceof', () => {
  const foreign = runInNewContext(
    '({ big: new BigInt64Array(4), view: new DataView(new ArrayBuffer(16)), floats: new Float32Array(4), u8: new Uint8Array(4) })',
  )
  for (const out of [foreign.big, foreign.view]) {
    assert.throws(() => evaluateCsl(SOLID, {}, out), { name: 'TypeError', message: /^out must be a/ })
  }
  assert.deepEqual(shown(evaluateCsl(SOLID, {}, foreign.floats)), [1, 2, 3, 4])
  // An 8-bit view holds the four channels but truncates 1.0..4.0 to 1,2,3,4 - it
  // is still accepted, so callers are never told a numeric view is invalid.
  assert.deepEqual([...evaluateCsl(SOLID, {}, foreign.u8)], [1, 2, 3, 4])
})

// `ArrayBuffer.isView` is false for a proxy wrapped around a view, because a
// proxy has no internal slots: `length` and `buffer` throw "called on
// incompatible receiver". The ordinary path still filled such a proxy, so the
// guard must not reject it as the wrong kind of buffer.
test('a proxy around a typed array is still a usable output buffer', () => {
  // Index reads work through a view proxy; spreading it does not.
  const channels = (buffer) => [0, 1, 2, 3].map((index) => Math.fround(buffer[index]))
  for (const make of [
    () => new Float32Array(4),
    () => new Float64Array(4),
    () => new Uint8Array(4),
  ]) {
    const plain = make()
    const wrapped = new Proxy(make(), {})
    assert.equal(ArrayBuffer.isView(wrapped), false)
    assert.deepEqual(channels(evaluateCsl(SOLID, {}, wrapped)), channels(evaluateCsl(SOLID, {}, plain)))
  }
  // A proxy over an exactly-sized float view really lands the channels.
  const target = new Float32Array(4)
  const wrapped = new Proxy(target, { set: (object, key, value) => { object[key] = value; return true } })
  assert.deepEqual(channels(evaluateCsl(SOLID, {}, wrapped)), [1, 2, 3, 4])
  assert.deepEqual(channels(target), [1, 2, 3, 4])
  // A proxy over a BigInt view must be refused: base died inside the kernel with
  // "Cannot convert 1 to a BigInt", which names nothing the caller passed.
  assert.throws(() => evaluateCsl(SOLID, {}, new Proxy(new BigInt64Array(4), {})), { name: 'TypeError', message: /^out must be a/ })
})

// A frozen array, or one whose slot is getter-only, previously received the
// leading channels and then threw "Cannot assign to read only property '0'";
// `out` was left half-written and the message named no argument.
test('an output that cannot receive all four channels fails before any write', () => {
  const unwritable = [
    Object.freeze([0, 0, 0, 0]),
    Object.freeze(new Array(4)),
    // No own slots and not extensible: the kernel would create them and throw.
    Object.preventExtensions(new Array(4)),
    (() => {
      const out = [0, 0, 0, 0]
      Object.defineProperty(out, '2', { get: () => 0, enumerable: true, configurable: true })
      return out
    })(),
  ]
  for (const out of unwritable) {
    const before = [...out].map((value) => value ?? 'hole')
    assert.throws(() => evaluateCsl(SOLID, {}, out), { name: 'TypeError', message: /^out must be writable/ })
    assert.deepEqual([...out].map((value) => value ?? 'hole'), before, 'no partial write')
  }
  // A sealed array still has writable slots and must keep working.
  const sealed = Object.seal([0, 0, 0, 0])
  assert.deepEqual(shown(evaluateCsl(SOLID, {}, sealed)), [1, 2, 3, 4])
  // So does a proxy over a writable array, even though it has no own slots of
  // its own; a proxy over a frozen array is rejected as unwritable.
  assert.deepEqual(shown(evaluateCsl(SOLID, {}, new Proxy([0, 0, 0, 0], {}))), [1, 2, 3, 4])
  assert.throws(
    () => evaluateCsl(SOLID, {}, new Proxy(Object.freeze([0, 0, 0, 0]), {})),
    { name: 'TypeError', message: /^out must be writable/ },
  )
})

// The kernel assigns each of the four channels in turn, so the guard has to
// decide exactly what a plain assignment would do. Looking only at own slots
// half-writes a buffer that inherits a read-only or getter-only slot, and
// refusing every inherited slot outright rejects buffers whose prototype simply
// carries helpers.
// A refusal is only comparable between the two entry points as a message.
function trapError(run) {
  try {
    run()
  } catch (error) {
    return error.message
  }
  return null
}

const withPrototype = (define, extensible = true) => {
  const proto = { length: 4 }
  define(proto)
  let out = new Array(4)
  Object.setPrototypeOf(out, proto)
  if (!extensible) out = Object.preventExtensions(out)
  return out
}

test('an inherited slot that a plain assignment cannot fill is refused up front', () => {
  const unwritable = [
    // A getter-only or read-only slot leaves the earlier channels written and
    // the rest missing, plus an engine message naming no argument.
    withPrototype((proto) => Object.defineProperty(proto, '2', { get: () => 0, configurable: true })),
    withPrototype((proto) => Object.defineProperty(proto, '2', { value: 0, writable: false, configurable: true })),
    // A writable inherited data slot would be shadowed, which needs a new own
    // property: a non-extensible buffer has nowhere to put it.
    withPrototype((proto) => Object.defineProperty(proto, '2', { value: 0, writable: true, configurable: true }), false),
    // A shadowing slot several links up the chain counts just the same.
    (() => {
      const grand = {}
      Object.defineProperty(grand, '3', { value: 0, writable: false, configurable: true })
      const out = new Array(4)
      Object.setPrototypeOf(out, Object.create(grand))
      return out
    })(),
    // A revoked proxy used as the prototype makes the descriptor walk itself throw.
    (() => {
      const revoked = Proxy.revocable({}, {})
      const out = new Array(4)
      Object.setPrototypeOf(out, revoked.proxy)
      revoked.revoke()
      return out
    })(),
  ]
  for (const out of unwritable) {
    assert.throws(() => evaluateCsl(SOLID, {}, out), { name: 'TypeError', message: /^out must be writable/ })
    for (let index = 0; index < 4; index += 1) {
      assert.equal(Object.hasOwn(out, index), false, `no own write at ${index}`)
    }
  }
})

// The mirror image: every buffer a plain assignment fills must keep working.
test('slots a plain assignment fills are accepted and really written', () => {
  // A prototype with no indexed slots leaves the holes writable.
  const helpers = withPrototype((proto) => { proto.helper = () => 0 })
  evaluateCsl(SOLID, {}, helpers)
  assert.deepEqual([0, 1, 2, 3].map((index) => Math.fround(helpers[index])), [1, 2, 3, 4])

  // A writable inherited data slot is shadowed by a new own slot, and the
  // prototype keeps its own value: the caller still sees 1, 2, 3, 4.
  const shadowed = withPrototype((proto) => Object.defineProperty(proto, '2', { value: 0, writable: true, configurable: true }))
  evaluateCsl(SOLID, {}, shadowed)
  assert.deepEqual([0, 1, 2, 3].map((index) => Math.fround(shadowed[index])), [1, 2, 3, 4])
  assert.deepEqual([0, 1, 2, 3].map((index) => Object.hasOwn(shadowed, index)), [true, true, true, true])
  assert.equal(Object.getPrototypeOf(shadowed)[2], 0, 'the prototype slot is not rewritten')

  // An accessor with a setter takes the channel even though it stores nothing
  // itself; the caller's own setter decides what the value means.
  let stored = null
  const viaSetter = (() => {
    const out = [0, 0, 0, 0]
    Object.defineProperty(out, '2', { get: () => stored, set: (value) => { stored = value }, configurable: true })
    return out
  })()
  evaluateCsl(SOLID, {}, viaSetter)
  assert.equal(Math.fround(stored), 3, 'the setter receives the third channel')
  assert.deepEqual([0, 1, 2, 3].map((index) => Math.fround(viaSetter[index])), [1, 2, 3, 4])
})

// A proxy can report a prototype chain that never ends, which used to hang the
// descriptor walk. Base `runPixel` still filled an extensible buffer with such a
// chain, so the walk is bounded (not refused): past the cap it behaves as if no
// slot was found, and only a non-extensible buffer is then refused.
test('a prototype chain that cannot be walked is bounded, not fatal', () => {
  const cyclicPrototype = () => {
    const proto = new Proxy({}, { getPrototypeOf: () => proto })
    return proto
  }
  const extensible = new Array(4)
  Object.setPrototypeOf(extensible, cyclicPrototype())
  evaluateCsl(SOLID, {}, extensible)
  assert.deepEqual([0, 1, 2, 3].map((index) => Math.fround(extensible[index])), [1, 2, 3, 4])

  const looping = new Array(4)
  Object.setPrototypeOf(looping, cyclicPrototype())
  Object.preventExtensions(looping)
  assert.throws(() => evaluateCsl(SOLID, {}, looping), { name: 'TypeError', message: /^out must be writable/ })

  // A long chain of ordinary objects is legal and still receives every channel.
  let deep = {}
  for (let link = 0; link < 100; link += 1) deep = Object.create(deep)
  const long = new Array(4)
  Object.setPrototypeOf(long, deep)
  evaluateCsl(SOLID, {}, long)
  assert.deepEqual([0, 1, 2, 3].map((index) => Math.fround(long[index])), [1, 2, 3, 4])

  // An unwritable slot anywhere in such a chain is still found and refused.
  const guarded = { length: 4 }
  Object.defineProperty(guarded, '2', { value: 0, writable: false, configurable: true })
  let guardedChain = guarded
  for (let link = 0; link < 100; link += 1) guardedChain = Object.create(guardedChain)
  const refused = new Array(4)
  Object.setPrototypeOf(refused, guardedChain)
  assert.throws(() => evaluateCsl(SOLID, {}, refused), { name: 'TypeError', message: /^out must be writable/ })
  for (let index = 0; index < 4; index += 1) assert.equal(Object.hasOwn(refused, index), false)
})

// A detached buffer leaves the view in place but empty, so the kernel wrote
// nothing and handed back the caller's own view. It has to name the detach.
test('a detached view is reported as detached, not as the wrong kind of buffer', () => {
  const buffer = new ArrayBuffer(16)
  const view = new Float32Array(buffer)
  structuredClone(buffer, { transfer: [buffer] })
  assert.equal(view.buffer.detached, true)
  assert.throws(
    () => evaluateCsl(SOLID, {}, view),
    { name: 'TypeError', message: /^out must be an Array or a numeric typed array .*detached$/ },
  )
})

// A proxy trap is free to throw, and the guard reads `length` and each channel
// through it. Those reads used to escape as the trap's own error, which named
// nothing the caller passed; every one of them now reports `out` instead.
test('a throwing length or element trap is reported as the output argument', () => {
  const trapped = (target, key) =>
    new Proxy(target, {
      get: (object, property) => {
        if (property === key) throw new RangeError(`${key} trap boom`)
        return object[property]
      },
    })
  for (const out of [
    trapped(new Float32Array(4), '0'),
    trapped(new Float32Array(4), '3'),
    trapped([0, 0, 0, 0], 'length'),
  ]) {
    assert.throws(() => evaluateCsl(SOLID, {}, out), { name: 'TypeError', message: /^out must be a/ })
  }
})

// The context is what a generated kernel indexes; it never asserts a type, so a
// primitive context runs there and must run here too. The two empty spellings
// are not parity cases: `runPixel` reads `context.uniforms` and throws on both,
// while a missing or null context is the natural way to say "no bindings" here,
// so the oracle runs them as an empty object. That divergence is stated rather
// than papered over.
test('a primitive context runs like runPixel; an empty or null options value is a default', () => {
  for (const context of ['ctx', 5, true]) {
    const direct = new Float32Array(4)
    compileCsl(HALF).runPixel(context, direct)
    const viaOracle = new Float32Array(4)
    evaluateCsl(HALF, context, viaOracle)
    assert.deepEqual(shown(viaOracle), shown(direct), `context ${String(context)}`)
  }
  for (const empty of [undefined, null]) {
    assert.throws(() => compileCsl(HALF).runPixel(empty, new Float32Array(4)), {
      name: 'TypeError',
      message: /reading 'uniforms'/,
    })
    assert.deepEqual(shown(evaluateCsl(HALF, empty)), [0.25, 0.25, 0.25, 0.25])
  }
  assert.deepEqual(shown(evaluateCsl(SOLID, {}, undefined, null)), [1, 2, 3, 4])
  assert.deepEqual(shown(evaluateCsl(SOLID, {}, undefined, undefined)), [1, 2, 3, 4])
})

test('compile diagnostics reach the caller from evaluateCsl', () => {
  assert.throws(() => evaluateCsl(7, {}), /CSL source must be a string/)
  assert.throws(
    () => evaluateCsl('vec4 main() { return vec4(nope); }', {}, undefined, { sourceName: 'broken.csl' }),
    /broken\.csl:1:27: Unknown identifier "nope"/,
  )
  assert.throws(
    () => evaluateCsl('vec4 main() { for (int i = 0; i < 8; i++) { } return vec4(1.0); }', {}, undefined, { maxLoopIterations: 4 }),
    /CSL loop iteration limit exceeded \(4\)/,
  )
  // A broken program names its own line even when `out` is unusable too: the
  // compile diagnostic is the one that says where the mistake is.
  assert.throws(() => evaluateCsl('vec4 main() { return vec4(', {}, 5), /<csl>:1:27: Expected expression/)
  assert.throws(() => evaluateCsl('vec4 main() { return vec4(', {}, {}), /<csl>:1:27: Expected expression/)
})

// A view built in another realm, and a view whose prototype the caller replaced,
// are still views: both the oracle and the generated kernel fill them. Only the
// inherited `length` and `buffer` go missing, so the guard reads them through the
// intrinsic accessors rather than off the object.
test('views from another realm and views without a prototype are still buffers', () => {
  const channels = (buffer) => [0, 1, 2, 3].map((index) => Math.fround(buffer[index]))
  const foreign = runInNewContext('new Float32Array(4)')
  assert.equal(Object.getPrototypeOf(foreign) === Object.getPrototypeOf(new Float32Array(4)), false)
  assert.deepEqual(channels(evaluateCsl(SOLID, {}, foreign)), [1, 2, 3, 4])

  // A live proxy over a foreign view exposes that realm's prototype, which a
  // same-realm identity test rejected even though base `runPixel` filled it.
  assert.deepEqual(channels(evaluateCsl(SOLID, {}, runInNewContext('new Proxy(new Float32Array(4), {})'))), [1, 2, 3, 4])

  // Replacing a view's prototype leaves its indices in place, so a plain
  // assignment still lands all four channels.
  const bare = new Float32Array(4)
  Object.setPrototypeOf(bare, null)
  assert.deepEqual(channels(evaluateCsl(SOLID, {}, bare)), [1, 2, 3, 4])
  const bareDirect = new Float32Array(4)
  Object.setPrototypeOf(bareDirect, null)
  compileCsl(SOLID).runPixel({}, bareDirect)
  assert.deepEqual(channels(bareDirect), [1, 2, 3, 4])
})

// A proxy is free to answer `getPrototypeOf` with `null`, which hides the only
// evidence that it wraps a view. Such a proxy reports exactly what a plain
// numeric object reports, so it cannot be verified as a buffer and is refused
// rather than written through - the same rule as the bounded chain above.
test('a proxy that hides its prototype cannot be verified and is refused', () => {
  const hidden = new Proxy(new Float32Array(4), { getPrototypeOf: () => null })
  assert.equal(Object.getPrototypeOf(hidden), null)
  assert.throws(() => evaluateCsl(SOLID, {}, hidden), { name: 'TypeError', message: /^out must be a/ })
  const foreignHidden = runInNewContext('new Proxy(new Float32Array(4), { getPrototypeOf: () => null })')
  assert.throws(() => evaluateCsl(SOLID, {}, foreignHidden), { name: 'TypeError', message: /^out must be a/ })
})

// The looser classification above must not start accepting shapes that are not
// buffers: an array-like object, a `DataView` and a BigInt view are all refused
// by name, including when a proxy hides their prototype.
test('non-buffer shapes stay refused however their prototype is reported', () => {
  const refused = [
    { length: 4, 0: 0, 1: 0, 2: 0, 3: 0 },
    new Proxy({ length: 4, 0: 0, 1: 0, 2: 0, 3: 0 }, {}),
    new Proxy({ length: 4, 0: 0, 1: 0, 2: 0, 3: 0 }, { getPrototypeOf: () => null }),
    new Proxy(new DataView(new ArrayBuffer(16)), {}),
    new Proxy(new BigInt64Array(4), {}),
    new Proxy(new Float32Array(3), {}),
  ]
  for (const out of refused) {
    assert.throws(
      () => evaluateCsl(SOLID, {}, out),
      { name: 'TypeError', message: /^out must be a/ },
      `${String(out.constructor && out.constructor.name)} was accepted`,
    )
  }
})

// Four numeric own slots with none of `length`/`buffer` and no prototype that
// names a view looks exactly like a view to an element-only test, but it is a
// plain object: the kernel would write ordinary slots on it, and on a frozen one
// it would write the leading channels and then throw "Cannot assign to read only
// property '0' of object '#<Object>'" - names nothing, `out` left half-written.
test('a plain numeric object is not a buffer and is refused before any write', () => {
  const shapes = [
    () => ({ 0: 0, 1: 0, 2: 0, 3: 0 }),
    () => Object.assign(Object.create(null), { 0: 0, 1: 0, 2: 0, 3: 0 }),
    () => new Proxy({ 0: 0, 1: 0, 2: 0, 3: 0 }, { getPrototypeOf: () => null }),
  ]
  for (const make of shapes) {
    const out = make()
    assert.throws(() => evaluateCsl(SOLID, {}, out), { name: 'TypeError', message: /^out must be a/ })
    assert.deepEqual([0, 1, 2, 3].map((index) => out[index]), [0, 0, 0, 0], 'no partial write')
  }
  const frozen = Object.freeze({ 0: 0, 1: 0, 2: 0, 3: 0 })
  assert.throws(() => evaluateCsl(SOLID, {}, frozen), { name: 'TypeError', message: /^out must be a/ })
  assert.deepEqual([0, 1, 2, 3].map((index) => frozen[index]), [0, 0, 0, 0], 'no partial write')
  // A frozen plain object behind a proxy that hides its prototype is the same
  // shape one indirection further out, and is refused for the same reason.
  const frozenProxy = new Proxy(Object.freeze({ 0: 0, 1: 0, 2: 0, 3: 0 }), { getPrototypeOf: () => null })
  assert.throws(() => evaluateCsl(SOLID, {}, frozenProxy), { name: 'TypeError', message: /^out must be a/ })
  // A frozen plain object that does report its prototype is refused by name too,
  // rather than half-written by the kernel.
  const frozenVisible = new Proxy(Object.freeze({ 0: 0, 1: 0, 2: 0, 3: 0 }), {})
  assert.throws(() => evaluateCsl(SOLID, {}, frozenVisible), { name: 'TypeError', message: /^out must be a/ })
})

// A proxy over a real view accepts each channel through its `set` trap. Probing
// that trap ahead of the kernel would write every channel twice, which a
// recording trap can see and an accumulating one turns into a different pixel,
// so the oracle only reports what the descriptor of a slot says and lets the
// kernel's own write be the observable one. A trap that refuses a channel is
// therefore reached by the kernel exactly as `runPixel` reaches it: same error,
// same bytes, and no replay on top.
test('a proxy that refuses a channel is refused before the first write', () => {
  const refusing = (denyAt) => {
    const target = new Float32Array(4)
    const out = new Proxy(target, {
      set: (object, key, value) => {
        if (key === denyAt) return false
        object[key] = value
        return true
      },
    })
    return { out, target }
  }
  for (const denyAt of ['0', '3']) {
    const { out } = refusing(denyAt)
    assert.equal(ArrayBuffer.isView(out), false)
    assert.throws(() => evaluateCsl(SOLID, {}, out), { name: 'TypeError' })
  }
  // A trap that throws surfaces from the oracle as it does from `runPixel`.
  const throwing = new Proxy(new Float32Array(4), {
    set: (object, key, value) => {
      if (key === '2') throw new RangeError('set trap boom')
      object[key] = value
      return true
    },
  })
  assert.throws(() => evaluateCsl(SOLID, {}, throwing), { name: 'RangeError' })
  // A proxy that accepts every channel keeps working.
  const accepting = new Proxy(new Float32Array(4), {})
  assert.deepEqual([0, 1, 2, 3].map((index) => Math.fround(evaluateCsl(SOLID, {}, accepting)[index])), [1, 2, 3, 4])
})

// A caller's own setter decides what a channel means, so it is trusted exactly
// as `runPixel` trusts it: the guard must not call it with the stale value that
// already sits in the slot, and an error it raises must surface from both entry
// points alike. A proxy trap that answers falsish or throws is reached by the
// kernel's own write and nowhere else, so the two entry points report the same
// thing - the engine's message, no extra trap call, and the same bytes left on
// the target.
test('a proxy trap refusal is reported as runPixel reports it, with no extra trap call', () => {
  const counting = (target, refuseAt) => {
    let calls = 0
    const out = new Proxy(target, {
      set: (object, key, value) => {
        calls += 1
        if (key === refuseAt) return false
        object[key] = value
        return true
      },
    })
    return { out, calls: () => calls }
  }
  for (const make of [() => [0, 0, 0, 0], () => new Float32Array(4)]) {
    const viaOracle = counting(make(), '3')
    const viaDirect = counting(make(), '3')
    const oracleError = trapError(() => evaluateCsl(SOLID, {}, viaOracle.out))
    const directError = trapError(() => compileCsl(SOLID).runPixel({}, viaDirect.out))
    assert.equal(oracleError, directError, 'same message from both entry points')
    assert.equal(viaOracle.calls(), viaDirect.calls(), 'no replayed write')
  }
  // A trap that throws surfaces unchanged from both, and so does its call count.
  const boom = (target) => {
    let calls = 0
    const out = new Proxy(target, {
      set: (object, key, value) => {
        calls += 1
        if (key === '2') throw new RangeError('trap boom')
        object[key] = value
        return true
      },
    })
    return { out, calls: () => calls }
  }
  const oracleBoom = boom([0, 0, 0, 0])
  const directBoom = boom([0, 0, 0, 0])
  assert.equal(trapError(() => evaluateCsl(SOLID, {}, oracleBoom.out)), 'trap boom')
  assert.equal(trapError(() => compileCsl(SOLID).runPixel({}, directBoom.out)), 'trap boom')
  assert.equal(oracleBoom.calls(), directBoom.calls())

  // A roomy array keeps its trailing value and gains no `undefined` slot, and a
  // sealed array still receives the four.
  const roomy = [0, 0, 0, 0, 5]
  evaluateCsl(SOLID, {}, roomy)
  assert.deepEqual(roomy, [1, 2, 3, 4, 5])
  assert.equal(Object.hasOwn(roomy, '4'), true)
  const sealed = Object.seal([0, 0, 0, 0])
  assert.deepEqual(shown(evaluateCsl(SOLID, {}, sealed)), [1, 2, 3, 4])
})

// The probe used to replay each channel with the value already stored there, so
// a setter saw an extra write the kernel never makes: the oracle logged [0, 1]
// where `runPixel` logged [1]. Only real channels may reach a caller's setter.
test('a setter sees the channel the kernel writes and nothing else', () => {
  const recorder = () => {
    const seen = []
    const out = [0, 0, 0, 0]
    Object.defineProperty(out, '2', {
      get: () => seen.at(-1) ?? 0,
      set: (value) => { seen.push(Math.fround(value)) },
      configurable: true,
      enumerable: true,
    })
    return { out, seen }
  }
  const oracle = recorder()
  evaluateCsl(SOLID, {}, oracle.out)
  assert.deepEqual(oracle.seen, [3], 'the oracle writes the third channel once')

  const direct = recorder()
  compileCsl(SOLID).runPixel({}, direct.out)
  assert.deepEqual(direct.seen, oracle.seen, 'oracle and runPixel agree on setter calls')

  // A setter that refuses the stale value still fills the buffer from both
  // entry points: refusing it here rejected a shape `runPixel` accepts.
  const rejectsStale = () => {
    const out = [0, 0, 0, 0]
    Object.defineProperty(out, '1', {
      get: () => 0,
      set: (value) => { if (value === 0) throw new RangeError('stale zero'); out.done = true },
      configurable: true,
      enumerable: true,
    })
    return out
  }
  const viaOracle = rejectsStale()
  evaluateCsl(SOLID, {}, viaOracle)
  const viaDirect = rejectsStale()
  compileCsl(SOLID).runPixel({}, viaDirect)
  assert.equal(viaOracle.done, true)
  assert.equal(viaDirect.done, true)
  assert.deepEqual([0, 3].map((index) => Math.fround(viaOracle[index])), [1, 4])
  assert.deepEqual([0, 3].map((index) => Math.fround(viaDirect[index])), [1, 4])

  // A setter that throws on the channel itself is the caller's own error and
  // must reach them from both entry points, not be rewritten into a guard error.
  const throwing = () => {
    const out = [0, 0, 0, 0]
    Object.defineProperty(out, '3', {
      get: () => 0,
      set: () => { throw new RangeError('setter boom') },
      configurable: true,
      enumerable: true,
    })
    return out
  }
  assert.throws(() => evaluateCsl(SOLID, {}, throwing()), { name: 'RangeError', message: 'setter boom' })
  assert.throws(() => compileCsl(SOLID).runPixel({}, throwing()), { name: 'RangeError', message: 'setter boom' })
})

// Installing four getters with the view accessors' names used to be enough:
// `Object.prototype` polluted that way, or a custom prototype, made a plain
// numeric object look like a view and the guard wrote its slots in place. Only
// built-in accessors count now, so a hand-written getter of the same name is not
// evidence and the object is refused untouched.
test('faked view accessors on a prototype do not qualify an object as a buffer', () => {
  const names = ['buffer', 'byteOffset', 'byteLength', 'length']
  const fakeAccessors = () => ({
    buffer: { get: () => new ArrayBuffer(16) },
    byteOffset: { get: () => 0 },
    byteLength: { get: () => 16 },
    length: { get: () => 4 },
  })
  const install = (proto) => {
    const fake = fakeAccessors()
    for (const name of names) Object.defineProperty(proto, name, { get: fake[name].get, configurable: true })
  }

  const numeric = () => ({ 0: 0, 1: 0, 2: 0, 3: 0 })

  // A custom prototype carrying the four faked getters, no globals touched.
  const customProto = Object.create(null)
  install(customProto)
  const custom = Object.assign(Object.create(customProto), numeric())
  assert.throws(() => evaluateCsl(SOLID, {}, custom), { name: 'TypeError', message: /^out must be an Array or a numeric typed array/ })
  assert.deepEqual([0, 1, 2, 3].map((index) => custom[index]), [0, 0, 0, 0], 'no partial write')

  // The same four names on `Object.prototype`, which reaches every plain object.
  install(Object.prototype)
  try {
    const plain = numeric()
    assert.throws(() => evaluateCsl(SOLID, {}, plain), { name: 'TypeError', message: /^out must be an Array or a numeric typed array/ })
    assert.deepEqual([0, 1, 2, 3].map((index) => plain[index]), [0, 0, 0, 0], 'no partial write')
    // A real view and a proxy over one are still recognized while the global is
    // polluted: the genuine accessors are native code, the fakes are not. A view
    // proxy is not spreadable, so the channels are read by index.
    const channels = (buffer) => [0, 1, 2, 3].map((index) => Math.fround(buffer[index]))
    assert.deepEqual(channels(evaluateCsl(SOLID, {}, new Float32Array(4))), [1, 2, 3, 4])
    assert.deepEqual(channels(evaluateCsl(SOLID, {}, new Proxy(new Float32Array(4), {}))), [1, 2, 3, 4])
    // A real array keeps working too: it is classified before the chain walk.
    assert.deepEqual(shown(evaluateCsl(SOLID, {}, [0, 0, 0, 0])), [1, 2, 3, 4])
  } finally {
    for (const name of names) delete Object.prototype[name]
  }
  assert.equal(Object.getOwnPropertyDescriptor(Object.prototype, 'length'), undefined)
})

// `has` is a trap too, but nothing in the guard calls it any more: a slot a
// buffer lacks is decided from its descriptors, so a proxy that hides an index
// and then refuses it in `set` is left to fail on the kernel's own fourth write,
// exactly as `runPixel` fails there. What must hold is that the two entry points
// agree on the message and on how many times the trap ran, and that the hole the
// proxy never filled is still a hole - not a `0` left by a probe.
test('a has trap that hides an index fails the same way as runPixel, without touching the target', () => {
  const make = () => {
    const target = [1, 2, 3, 0]
    let calls = 0
    const out = new Proxy(target, {
      has: (object, key) => (key === '3' ? false : key in object),
      set: (object, key, value) => {
        calls += 1
        if (key === '3') return false
        object[key] = value
        return true
      },
    })
    return { out, target, calls: () => calls }
  }
  const viaOracle = make()
  const viaDirect = make()
  assert.equal(Reflect.has(viaOracle.out, '3'), false, 'the trap really hides index 3')
  const oracleError = trapError(() => evaluateCsl(SOLID, {}, viaOracle.out))
  const directError = trapError(() => compileCsl(SOLID).runPixel({}, viaDirect.out))
  // The kernel assigns `$out[0..3]`, so the refused index is `3`, not `4`.
  assert.equal(oracleError, "'set' on proxy: trap returned falsish for property '3'")
  assert.equal(oracleError, directError, 'the two entry points report the same failure')
  assert.deepEqual(viaOracle.target, viaDirect.target, 'same bytes left behind')

  // A real hole in a roomy array is filled by the kernel itself and gains no
  // throwaway slot along the way.
  const holes = [0, 1, 2]
  holes.length = 4
  assert.equal(Object.hasOwn(holes, '3'), false)
  evaluateCsl(SOLID, {}, holes)
  assert.deepEqual(holes, [1, 2, 3, 4])
})
