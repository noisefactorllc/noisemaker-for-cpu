// The production path is generated JavaScript. This intentionally tiny oracle
// compiles without using the shared cache so tests can compare independent runs.
import { compileCsl, clearCslCache } from './compiler.js'

const PIXEL_COMPONENTS = 4
const OUT_MESSAGE = `out must be an Array or a numeric typed array with at least ${PIXEL_COMPONENTS} elements`
const WRITE_MESSAGE = `out must be writable at indices 0 through ${PIXEL_COMPONENTS - 1}`

// Ordinary prototype chains always end, so only a proxy can report a chain that
// loops or keeps producing fresh links; both would spin forever in the walk
// below. Reaching the bound means the chain cannot be inspected, which is
// refused rather than guessed at.
const MAX_PROTOTYPE_DEPTH = 1000

const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayLength = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, 'length').get
const typedArrayBuffer = Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, 'buffer').get
const VIEW_SLOTS = ['buffer', 'byteOffset', 'byteLength', 'length']
// A prototype names a typed array when it owns the four accessors every typed
// array carries as built-in code. Identity with this realm's prototype cannot be
// required, because a view built in a vm context or a worker exposes that
// realm's prototype. Ownership alone is not evidence either: four getters with
// those names on `Object.prototype` made a plain numeric object look like a view
// and got its slots written. Only native code cannot be forged from JavaScript.
const NATIVE_CODE = /\{\s*\[native code\]\s*\}/
const functionSource = Function.prototype.toString

function invalidOut() {
  throw new TypeError(OUT_MESSAGE)
}

function writableFailure() {
  throw new TypeError(WRITE_MESSAGE)
}

// `ArrayBuffer.prototype.detached` is newer than the oldest supported Node, so
// the fallback constructs a zero-length view over the same buffer, which only a
// detached buffer refuses. The buffer is read through the intrinsic accessor
// because a view whose prototype the caller replaced with `null` has no `buffer`
// to look up, and the accessor brand-checks its receiver anyway.
function isDetached(view) {
  const buffer = typedArrayBuffer.call(view)
  if (typeof buffer.detached === 'boolean') return buffer.detached
  try {
    new Uint8Array(buffer, 0, 0)
    return false
  } catch {
    return true
  }
}

function isNativeAccessor(descriptor, slot) {
  if (descriptor === undefined || typeof descriptor.get !== 'function') return false
  return descriptor.get.name === `get ${slot}` && NATIVE_CODE.test(functionSource.call(descriptor.get))
}

function namesView(proto) {
  for (const slot of VIEW_SLOTS) {
    if (!isNativeAccessor(Object.getOwnPropertyDescriptor(proto, slot), slot)) return false
  }
  return true
}

// A proxy wrapped around a view carries no internal slots, so `ArrayBuffer.isView`
// reports false for it and every accessor read throws. The chain still names the
// view, and element reads still work through the proxy, which is enough to
// classify it. There is deliberately no element-shape fallback: a plain object
// with four numeric slots reports the same numbers and the same descriptors, so
// it cannot be told apart and is refused instead of written.
function proxiesView(out) {
  let proto = Object.getPrototypeOf(out)
  let depth = 0
  while (proto !== null && depth <= MAX_PROTOTYPE_DEPTH) {
    if (namesView(proto)) return true
    proto = Object.getPrototypeOf(proto)
    depth += 1
  }
  return false
}

// The kernel assigns each channel in turn, so a slot only has to accept a plain
// assignment. An accessor with a setter takes the channel and is trusted with
// it, a writable data property takes it in place, an inherited one is shadowed
// by a new own property, and a hole is filled whenever the buffer is extensible.
// What must not happen is a throw or a silently dropped channel after earlier
// channels have already landed. Nothing here writes: the descriptors decide, so
// the kernel's assignment stays the only one a caller can observe - a probe that
// wrote a slot would double-count a proxy's `set` trap and turn an accumulating
// trap into a different pixel than `runPixel` returns.
function slotReceivesWrite(out, index) {
  const seen = new Set()
  let object = out
  let depth = 0
  while (object !== null) {
    if (depth > MAX_PROTOTYPE_DEPTH || seen.has(object)) return Object.isExtensible(out)
    seen.add(object)
    const descriptor = Object.getOwnPropertyDescriptor(object, index)
    if (descriptor !== undefined) {
      if (!('value' in descriptor)) return descriptor.set !== undefined
      return descriptor.writable && (depth === 0 || Object.isExtensible(out))
    }
    object = Object.getPrototypeOf(object)
    depth += 1
  }
  return Object.isExtensible(out)
}

// A frozen array, a getter-only slot, or a sealed buffer with a hole let the
// kernel write the leading channels and die on the first one it cannot keep,
// leaving `out` half-filled and the error naming no argument. Every slot is
// checked before a single channel is written.
function checkedBuffer(out) {
  for (let index = 0; index < PIXEL_COMPONENTS; index += 1) {
    let writable = false
    try {
      writable = slotReceivesWrite(out, index)
    } catch {
      writable = false
    }
    if (!writable) writableFailure()
  }
  return out
}

// Only an array or a float/integer view can receive the four channels. A plain
// object used to accept the write silently, and a short buffer dropped the
// trailing channels.
function pixelBuffer(out) {
  // `Array.isArray` and `ArrayBuffer.isView` throw on a revoked proxy, whose
  // handler is gone; the engine message then named nothing the caller passed.
  let isArray = false
  try {
    isArray = Array.isArray(out)
  } catch {
    invalidOut()
  }
  let isView = false
  try {
    isView = ArrayBuffer.isView(out)
  } catch {
    invalidOut()
  }
  if (isArray) {
    // `length` is a trap on a proxy and a trap may throw.
    let length = 0
    try {
      length = out.length
    } catch {
      invalidOut()
    }
    if (!(length >= PIXEL_COMPONENTS)) invalidOut()
    return checkedBuffer(out)
  }
  if (isView) {
    // The intrinsic accessor brand-checks its receiver, so a `DataView` - a view
    // with no typed-array slots - is refused here instead of leaking "called on
    // incompatible receiver" out of the detach probe.
    let length = 0
    try {
      length = typedArrayLength.call(out)
    } catch {
      invalidOut()
    }
    // A view keeps its shape when its buffer is detached, shrinking to zero
    // length: the kernel would then write into nothing and hand back an empty
    // view. Name the detach instead of reporting the length.
    if (isDetached(out)) throw new TypeError(`${OUT_MESSAGE}; its ArrayBuffer is detached`)
    if (!(length >= PIXEL_COMPONENTS)) invalidOut()
    // A BigInt view reports `0n`, which the kernel cannot widen to a number.
    if (typeof out[0] !== 'number') invalidOut()
    return out
  }
  let isViewProxy = false
  try {
    isViewProxy = proxiesView(out)
  } catch {
    invalidOut()
  }
  if (!isViewProxy) invalidOut()
  // Element reads run the proxy's `get` trap, which may throw (reported against
  // `out`), and they are the only way to separate a view proxy from a proxy over
  // a BigInt view or a detached one. Reads observe nothing the caller did not
  // already publish; the write check below is descriptor-only for the same
  // reason.
  for (let index = 0; index < PIXEL_COMPONENTS; index += 1) {
    let element
    try {
      element = out[index]
    } catch {
      invalidOut()
    }
    if (typeof element !== 'number') invalidOut()
  }
  return checkedBuffer(out)
}

// A null context is the natural spelling of "no bindings"; the kernel reads
// `context.uniforms` on its first uniform, so the two empty spellings become the
// empty object `runPixel` accepts. Everything else is forwarded unchanged:
// copying would drop prototype getters (a live `time`) and non-enumerable own
// properties, and rejecting a primitive would refuse a call the kernel runs.
function pixelContext(context) {
  return context === undefined || context === null ? {} : context
}

export function evaluateCsl(source, context, out = new Float32Array(PIXEL_COMPONENTS), options = {}) {
  // The source is compiled before the buffer is inspected: a broken program used
  // to report the `out` TypeError instead of the parse diagnostic that names the
  // line, which is the more useful of the two errors.
  clearCslCache()
  const resolvedOptions = options === undefined || options === null ? {} : options
  return compileCsl(source, resolvedOptions).runPixel(pixelContext(context), pixelBuffer(out))
}
