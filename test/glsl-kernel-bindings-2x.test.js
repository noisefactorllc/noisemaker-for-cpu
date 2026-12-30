import assert from 'node:assert/strict'
import test from 'node:test'

import { createCanonicalBindings, bindCanonicalKernel } from '../src/csl/glsl-kernel.js'
import { VIEW_GLOBALS, ViewContext } from '../src/runtime/view-context.js'

// Binding-shape guards for the canonical GLSL kernel: every value a transpiled
// kernel reads must be finite and of the declared GLSL width, otherwise the CPU
// path silently yields NaN pixels where a GPU would refuse the uniform upload.

function viewGlobals() {
  const context = new ViewContext()
  context.latch(8, 4)
  return context.writeGlobals({}, 'webgl2')
}

test('canonical bindings reject non-positive and non-integer sizes', () => {
  for (const value of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => createCanonicalBindings({ width: value, height: 4 }), /positive integer width and height/)
    assert.throws(() => createCanonicalBindings({ width: 4, height: value }), /positive integer width and height/)
  }
})

test('viewGlobals must carry every own VIEW_GLOBALS entry', () => {
  const full = viewGlobals()
  for (const name of Object.keys(VIEW_GLOBALS)) {
    const partial = { ...full }
    delete partial[name]
    assert.throws(
      () => createCanonicalBindings({ width: 8, height: 4, viewGlobals: partial }),
      new RegExp(`viewGlobals\\.${name}`),
      `missing ${name} must be refused`,
    )
  }
  // An inherited property is not a bound uniform, even if the value is valid.
  const inherited = Object.create({ viewMatrix: full.viewMatrix })
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, viewGlobals: inherited }),
    /viewGlobals\.viewMatrix \(mat4\)/,
  )
  assert.throws(() => createCanonicalBindings({ width: 8, height: 4, viewGlobals: 7 }), /viewGlobals\.viewMatrix/)
})

test('viewGlobals vectors must match their declared width and stay finite', () => {
  const full = viewGlobals()
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, viewGlobals: { ...full, viewMatrix: full.viewMatrix.slice(0, 12) } }),
    /viewGlobals\.viewMatrix to have exactly 16 components/,
  )
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, viewGlobals: { ...full, viewPosition: [0, 1] } }),
    /viewGlobals\.viewPosition to have exactly 3 components/,
  )
  const poisoned = Array.from(full.projectionMatrix)
  poisoned[5] = Number.NaN
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, viewGlobals: { ...full, projectionMatrix: poisoned } }),
    /finite float32 viewGlobals\.projectionMatrix\[5\]/,
  )
  for (const name of ['viewNear', 'viewFar', 'viewTanHalfFov', 'viewOrthoHeight']) {
    assert.throws(
      () => createCanonicalBindings({ width: 8, height: 4, viewGlobals: { ...full, [name]: Number.POSITIVE_INFINITY } }),
      new RegExp(`finite float32 viewGlobals\\.${name}`),
    )
  }
  const accepted = createCanonicalBindings({ width: 8, height: 4, viewGlobals: { ...full, viewPosition: [1, 2, 3] } })
  assert.ok(accepted.viewPosition instanceof Float32Array)
  assert.deepEqual([...accepted.viewPosition], [1, 2, 3])
  assert.equal(accepted.viewFar, Math.fround(full.viewFar))
})

test('fullResolution and tileOffset must be finite two-component pairs', () => {
  for (const name of ['fullResolution', 'tileOffset']) {
    for (const bad of [[8], [8, 4, 2], 8, '8x4', [8, Number.NaN], [8, undefined], null ? null : [Number.POSITIVE_INFINITY, 4]]) {
      assert.throws(
        () => createCanonicalBindings({ width: 8, height: 4, [name]: bad }),
        new RegExp(`canonical GLSL bindings require (${name} to have exactly two components|a finite float32 ${name}\\[)`),
        `${name} = ${String(bad)} must be refused`,
      )
    }
  }
  // A zero extent would divide to Infinity in aspectInv/invFullResolution.
  for (const bad of [[0, 4], [8, 0], [-8, 4]]) {
    assert.throws(
      () => createCanonicalBindings({ width: 8, height: 4, fullResolution: bad }),
      /positive fullResolution\[/,
    )
  }
  // Negative tile origins are legal: only the extent must be an extent.
  const offset = createCanonicalBindings({ width: 8, height: 4, tileOffset: [-8, 4] })
  assert.deepEqual([...offset.tileOffset], [-8, 4])
})

test('accepted resolutions publish finite reciprocals and typed tiles', () => {
  const bindings = createCanonicalBindings({
    width: 8,
    height: 4,
    tileOffset: new Float32Array([4, 0]),
    fullResolution: new Float32Array([16, 4]),
  })
  assert.equal(bindings.aspect, 4)
  assert.equal(bindings.aspectInv, 0.25)
  assert.deepEqual([...bindings.invFullResolution], [1 / 16, 1 / 4])
  assert.equal(bindings.resolution.constructor, Float32Array)
  assert.equal(bindings.fullResolution.constructor, Float32Array)
  assert.equal(bindings.tileOffset.constructor, Float32Array)
  for (const value of [bindings.aspect, bindings.aspectRatio, bindings.aspectInv, ...bindings.invFullResolution]) {
    assert.ok(Number.isFinite(value))
  }
})

test('defaults bind a complete camera and a zero tile without NaN', () => {
  const bindings = createCanonicalBindings({ width: 8, height: 4 })
  assert.deepEqual([...bindings.tileOffset], [0, 0])
  assert.equal(bindings.aspect, 2)
  assert.equal(bindings.viewMatrix.length, 16)
  assert.equal(bindings.viewPosition.length, 3)
  assert.ok(Number.isFinite(bindings.viewFar) && Number.isFinite(bindings.viewTanHalfFov))
  for (const value of bindings.viewMatrix) assert.ok(Number.isFinite(value))
})

test('finite doubles that overflow float32 are refused, not published as Infinity', () => {
  const overflow = 1e39 // finite double, Math.fround -> Infinity
  assert.equal(Number.isFinite(overflow), true)
  assert.equal(Number.isFinite(Math.fround(overflow)), false)
  assert.throws(
    () => createCanonicalBindings({ width: overflow, height: 4 }),
    /positive integer width and height/,
  )
  for (const bad of [[overflow, 4], [8, overflow]]) {
    assert.throws(
      () => createCanonicalBindings({ width: 8, height: 4, fullResolution: bad }),
      /finite float32 fullResolution\[/,
    )
  }
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, tileOffset: [overflow, 0] }),
    /finite float32 tileOffset\[0\]/,
  )
  const full = viewGlobals()
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, viewGlobals: { ...full, viewNear: overflow } }),
    /finite float32 viewGlobals\.viewNear/,
  )
  const wide = Array.from(full.viewMatrix)
  wide[0] = overflow
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, viewGlobals: { ...full, viewMatrix: wide } }),
    /finite float32 viewGlobals\.viewMatrix\[0\]/,
  )
  // The boundary itself must still be accepted and stay finite. Bind an
  // explicit camera here so this exercises the guard, not the default camera's
  // own float32 math for absurd aspect ratios.
  const edge = createCanonicalBindings({
    width: 8,
    height: 4,
    fullResolution: [3.4e38, 4],
    viewGlobals: full,
  })
  assert.equal(edge.fullResolution[0], Math.fround(3.4e38))
  assert.deepEqual([...edge.invFullResolution], [Math.fround(1 / 3.4e38), 0.25])
  for (const value of [edge.aspect, edge.aspectInv, ...edge.invFullResolution]) {
    assert.ok(Number.isFinite(value))
  }
})

test('the default camera frames a tile only when the full frame is named too', () => {
  // Regression guard: a lone tile origin, or a full frame without an origin,
  // must keep the viewport camera. Framing `fullResolution` globally collapsed
  // the default projection into the full image and skewed every tiled render
  // that omitted `tileOffset` — a silently wrong image, not a crash.
  const viewport = createCanonicalBindings({ width: 8, height: 4 })
  const withFull = createCanonicalBindings({ width: 8, height: 4, fullResolution: [16, 4] })
  assert.deepEqual([...withFull.projectionMatrix], [...viewport.projectionMatrix])
  const loneTile = createCanonicalBindings({ width: 8, height: 4, tileOffset: [4, 0] })
  assert.deepEqual([...loneTile.projectionMatrix], [...viewport.projectionMatrix])
  // The real tiled case still frames the region, so the tile's NDC is not the
  // viewport's.
  const tiled = createCanonicalBindings({ width: 8, height: 4, tileOffset: [4, 0], fullResolution: [16, 4] })
  assert.notDeepEqual([...tiled.projectionMatrix], [...viewport.projectionMatrix])
  // And the reported globals still describe the full frame, not the sub-region.
  assert.deepEqual([...tiled.fullResolution], [16, 4])
  assert.deepEqual([...tiled.tileOffset], [4, 0])
  assert.equal(tiled.aspect, 4)
})

test('ratio uniforms that overflow or underflow float32 are refused, not published', () => {
  // Both components are finite and positive, so the component guards above
  // accept them, yet the quotients fall outside the float32 window:
  // 3.4e38 / 1e-38 -> Infinity and 1e-38 / 3.4e38 -> 0 (so aspectInv -> Infinity).
  const full = viewGlobals()
  for (const inputs of [{}, { viewGlobals: full }]) {
    // The exact pair from the review probe. An invented camera must not change
    // the verdict: the derived values are refused before either camera is built.
    assert.throws(
      () => createCanonicalBindings({ width: 8, height: 4, fullResolution: [3.4e38, 1e-38], ...inputs }),
      /float32-representable aspect, received 3\.4/,
      `finite positive extents must not publish an infinite aspect (${JSON.stringify(inputs)})`,
    )
  }
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, fullResolution: [1e-38, 3.4e38], viewGlobals: full }),
    /float32-representable aspect, received 2\.9/,
  )
  // An enormous aspect also makes `invFullResolution[0]` underflow to zero.
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, fullResolution: [3.4e38, 1e-38] }),
    /float32-representable aspect/,
  )
  // The ordinary tiled case stays exact.
  const tiled = createCanonicalBindings({ width: 8, height: 4, tileOffset: [4, 0], fullResolution: [16, 4] })
  assert.equal(tiled.aspect, 4)
  assert.equal(tiled.aspectInv, 0.25)
  assert.deepEqual([...tiled.invFullResolution], [0.0625, 0.25])
})

test('no accepted extent pair ever publishes a zero or infinite derived ratio', () => {
  // Sweep both float32 exponent extremes. Every pair either throws or publishes
  // finite nonzero `aspect`, `aspectInv`, and `invFullResolution`; a pair that
  // slipped through would divide to NaN in a kernel. Also pins the smallest
  // reciprocal as a nonzero subnormal, so the zero guard is not load-bearing
  // for accepted inputs.
  let accepted = 0
  for (let widthExp = -45; widthExp <= 38; widthExp += 1) {
    for (let heightExp = -45; heightExp <= 38; heightExp += 1) {
      const pair = [Number(`1e${widthExp}`), Number(`1e${heightExp}`)]
      let bindings
      try {
        bindings = createCanonicalBindings({ width: 8, height: 4, fullResolution: pair })
      } catch (error) {
        assert.ok(error instanceof RangeError || error instanceof TypeError, `${pair} refused with ${error.name}`)
        continue
      }
      accepted += 1
      for (const value of [bindings.aspect, bindings.aspectInv, ...bindings.invFullResolution]) {
        assert.ok(Number.isFinite(value) && value !== 0, `accepted ${pair} published ${value}`)
      }
    }
  }
  assert.equal(accepted, 4447)
  assert.equal(Math.fround(1 / 3.4e38), 2.9411769389805726e-39)
})

test('per-frame scalars that overflow float32 are refused', () => {
  const overflow = 1e39 // finite double, Math.fround -> Infinity
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, time: overflow }),
    /float32 time, received 1e\+39/,
  )
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, deltaTime: overflow }),
    /float32 deltaTime, received 1e\+39/,
  )
  assert.throws(
    () => createCanonicalBindings({ width: 8, height: 4, seed: overflow }),
    /float32 seed, received 1e\+39/,
  )
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => createCanonicalBindings({ width: 8, height: 4, time: bad }), /float32 time/)
  }
  const ok = createCanonicalBindings({ width: 8, height: 4, time: 1.5, deltaTime: 0.25, seed: 7 })
  assert.equal(ok.time, 1.5)
  assert.equal(ok.globalTime, 1.5)
  assert.equal(ok.deltaTime, 0.25)
  assert.equal(ok.seed, 7)
})

test('uniform and texture keys never reach the bindings prototype', () => {
  const uniforms = JSON.parse('{"__proto__":{"polluted":true},"constructor":7}')
  const bindings = createCanonicalBindings({ width: 8, height: 4, uniforms })
  assert.equal(Object.getPrototypeOf(bindings), Object.prototype)
  assert.equal(Object.hasOwn(bindings, '__proto__'), true)
  assert.equal(bindings.polluted, undefined)
  assert.equal(bindings.constructor, 7)
})

test('bindCanonicalKernel still hands a frozen, finite binding set to the factory', () => {
  let seen = null
  const kernel = bindCanonicalKernel((bindings) => {
    seen = bindings
    return (_context, out) => {
      out.set([bindings.aspect, bindings.viewNear, bindings.tileOffset[0], 1])
    }
  }, { width: 8, height: 4, tileOffset: [4, 0], fullResolution: [16, 4] })
  const out = new Float32Array(4)
  kernel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.5, 0.5]) }, out)
  assert.equal(Object.isFrozen(seen), true)
  assert.deepEqual([...out], [4, seen.viewNear, 4, 1])
})
