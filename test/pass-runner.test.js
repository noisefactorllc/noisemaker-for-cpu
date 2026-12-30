import test from 'node:test'
import assert from 'node:assert/strict'

import { Surface } from '../src/runtime/surface.js'
import { sampleBilinear, sampleNearest } from '../src/runtime/sampler.js'
import { BufferPool } from '../src/runtime/buffer-pool.js'
import { blendPassOutput, runPass } from '../src/runtime/pass-runner.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

function corners() {
  const surface = new Surface(2, 2)
  surface.data.set([
    1, 0, 0, 1, 0, 1, 0, 1,
    0, 0, 1, 1, 1, 1, 1, 1,
  ])
  return surface
}

test('samplers use top-left coordinates and clamp to the edge', () => {
  const surface = corners()
  const out = new Float32Array(4)

  sampleNearest(surface, 0, 0, out)
  assert.deepEqual([...out], [1, 0, 0, 1])
  sampleNearest(surface, 1, 1, out)
  assert.deepEqual([...out], [1, 1, 1, 1])
  sampleBilinear(surface, 0.5, 0.5, out)
  assert.deepEqual([...out], [0.5, 0.5, 0.5, 1])
  sampleBilinear(surface, -10, -10, out)
  assert.deepEqual([...out], [1, 0, 0, 1])
})

test('BufferPool reuses same-sized surfaces but not different sizes', () => {
  const pool = new BufferPool()
  const first = pool.acquire(4, 4)
  pool.release(first)
  const reused = pool.acquire(4, 4)
  const different = pool.acquire(2, 4)

  assert.equal(reused, first)
  assert.notEqual(different, first)
  assert.deepEqual(pool.stats(), { allocated: 2, available: 0, inUse: 2 })
})

test('runPass stores top-down rows while exposing bottom-left shader coordinates', () => {
  const destination = new Surface(2, 3)
  const contexts = new Set()
  const seen = []
  const stats = runPass({
    destination,
    tileRows: 2,
    time: 0.25,
    seed: 9,
    onTile: (tile) => seen.push(tile),
    kernel(ctx, out) {
      contexts.add(ctx)
      out[0] = ctx.uv[0]
      out[1] = ctx.uv[1]
      out[2] = ctx.time
      out[3] = 1
    },
  })

  assert.equal(contexts.size, 1)
  assert.deepEqual(seen, [{ yStart: 0, yEnd: 2 }, { yStart: 2, yEnd: 3 }])
  assert.deepEqual([...destination.data.slice(0, 4)], [0.25, Math.fround(5 / 6), 0.25, 1])
  assert.deepEqual([...destination.data.slice(-4)], [0.75, Math.fround(1 / 6), 0.25, 1])
  assert.equal(stats.pixels, 6)
  assert.equal(stats.tiles, 2)
})

test('blendPassOutput confines blending to the viewport and clamps a box past the edge', () => {
  const fill = (surface) => {
    for (let pixel = 0; pixel < surface.data.length; pixel += 4) {
      surface.data[pixel] = 0.5
      surface.data[pixel + 3] = 1
    }
  }
  const at = (surface, x, y) => {
    const base = (y * surface.width + x) * 4
    return [...surface.data.slice(base, base + 4)]
  }

  const previous = new Surface(4, 4)
  fill(previous)
  const destination = new Surface(4, 4)
  fill(destination)
  // Box { x: 0, y: 0, w: 2, h: 2 } covers presented rows 2..3, columns 0..1.
  blendPassOutput(['one', 'one'], destination, previous, { x: 0, y: 0, w: 2, h: 2 })
  assert.deepEqual(at(destination, 0, 3), [1, 0, 0, 2])
  assert.deepEqual(at(destination, 1, 2), [1, 0, 0, 2])
  assert.deepEqual(at(destination, 2, 3), [0.5, 0, 0, 1])
  assert.deepEqual(at(destination, 0, 1), [0.5, 0, 0, 1])

  // A box reaching past the surface clamps to the single texel it still covers.
  const clamped = new Surface(4, 4)
  fill(clamped)
  blendPassOutput(['one', 'one'], clamped, previous, { x: 3, y: 3, w: 16, h: 16 })
  assert.deepEqual(at(clamped, 3, 0), [1, 0, 0, 2])
  assert.deepEqual(at(clamped, 2, 0), [0.5, 0, 0, 1])
  assert.deepEqual(at(clamped, 3, 1), [0.5, 0, 0, 1])

  // No viewport blends the whole surface, as before.
  const whole = new Surface(4, 4)
  fill(whole)
  blendPassOutput(['one', 'one'], whole, previous)
  assert.deepEqual(at(whole, 0, 0), [1, 0, 0, 2])
  assert.deepEqual(at(whole, 3, 3), [1, 0, 0, 2])
})

test('a fractional viewport snaps to whole texels instead of straddling channels', () => {
  // A box starting at x = 0.5 covers texels 0 and 1; writing at a fractional
  // offset would land inside texel 0 and shift the whole row by two channels.
  const destination = new Surface(3, 1)
  const stats = runPass({
    destination,
    tileRows: 1,
    viewport: { x: 0.5, y: 0, w: 1, h: 1 },
    kernel(ctx, out) {
      out[0] = 1
      out[1] = 1
      out[2] = 1
      out[3] = 1
    },
  })

  assert.deepEqual([...destination.data], [1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0])
  assert.equal(stats.pixels, 2, 'the clamped span must count the two texels it covers')

  // The same box writes both covered texels of each row, so a taller fractional
  // box cannot leave a half-covered row behind.
  const tall = new Surface(4, 2)
  const vertical = runPass({
    destination: tall,
    tileRows: 2,
    viewport: { x: 0, y: 0, w: 4, h: 0.5 },
    kernel(ctx, out) {
      out[0] = 1
      out[3] = 1
    },
  })
  assert.equal(vertical.pixels, 4, 'a half-row box covers exactly the bottom row')
  assert.deepEqual([...tall.data.slice(0, 4)], [0, 0, 0, 0], 'the top row stays untouched')
  assert.deepEqual([...tall.data.slice(16, 20)], [1, 0, 0, 1], 'the bottom row is fully written')
})

test('a non-finite viewport covers no texels and reports zero pixels', () => {
  const destination = new Surface(2, 2)
  const seen = []
  const stats = runPass({
    destination,
    viewport: { x: 0, y: 0, w: Number.NaN, h: 1 },
    onTile: (tile) => seen.push(tile),
    kernel() {},
  })

  assert.equal(stats.pixels, 0, 'an unclampable box must not report NaN coverage')
  assert.equal(stats.tiles, 0)
  assert.deepEqual(seen, [])
  assert.deepEqual([...destination.data], new Array(16).fill(0))
})

test('a zero-area viewport covers no texels even when its origin is fractional', () => {
  // Floor/ceil must not inflate an empty rectangle: {x:1.5, y:0.5, w:0, h:0}
  // rounds to texel (1, 1) but is still zero texels wide and tall.
  const destination = new Surface(4, 4)
  let calls = 0
  const stats = runPass({
    destination,
    viewport: { x: 1.5, y: 0.5, w: 0, h: 0 },
    kernel(ctx, out) {
      calls += 1
      out[0] = 1
      out[3] = 1
    },
  })

  assert.equal(calls, 0, 'a zero-area box must not invoke the kernel')
  assert.equal(stats.pixels, 0)
  assert.equal(stats.tiles, 0)
  assert.deepEqual([...destination.data], new Array(64).fill(0))

  // Blending honours the same empty span, so a zero-area box leaves the
  // destination exactly as it was instead of blending a stray texel.
  const blended = new Surface(4, 4)
  blended.clear([0.25, 0.25, 0.25, 1])
  blendPassOutput(['one', 'one'], blended, null, { x: 1.5, y: 0.5, w: 0, h: 0 })
  assert.deepEqual([...blended.data], new Array(64).fill(0.25).flatMap((v, i) => (i % 4 === 3 ? [1] : [v])))
})

test('MRT passes resolve a viewport to the same texel span as runPass', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry() })
  const kernel = (ctx, out) => {
    out[0] = 1
    out[1] = 2
    out[2] = 3
    out[3] = 4
    out[4] = 5
    out[5] = 6
    out[6] = 7
    out[7] = 8
  }
  const viewport = { x: 0.5, y: 0, w: 1, h: 1 }

  const single = new Surface(3, 1)
  const expected = runPass({ destination: single, viewport, kernel })

  const first = new Surface(3, 1)
  const second = new Surface(3, 1)
  const stats = renderer.runCanonicalMrtPass({ kernel, destinations: [first, second], viewport })

  assert.equal(Number.isInteger(stats.pixels), true, 'MRT coverage must stay an integer texel count')
  assert.equal(stats.pixels, expected.pixels, 'MRT and runPass must agree on covered texels')
  assert.equal(stats.tiles, expected.tiles, 'MRT and runPass must agree on tile count')
  assert.deepEqual([...first.data], [1, 2, 3, 4, 1, 2, 3, 4, 0, 0, 0, 0], 'MRT writes whole texels, not channels')
  assert.deepEqual([...second.data], [5, 6, 7, 8, 5, 6, 7, 8, 0, 0, 0, 0], 'each destination gets its own chunk')
  assert.deepEqual([...single.data.slice(0, 8)], [1, 2, 3, 4, 1, 2, 3, 4], 'runPass covers the same texels')

  const emptyFirst = new Surface(3, 1)
  const emptySecond = new Surface(3, 1)
  const empty = renderer.runCanonicalMrtPass({
    kernel,
    destinations: [emptyFirst, emptySecond],
    viewport: { x: 1.5, y: 0, w: 0, h: 0 },
  })
  assert.deepEqual({ pixels: empty.pixels, tiles: empty.tiles }, { pixels: 0, tiles: 0 })
  assert.deepEqual([...emptyFirst.data], new Array(12).fill(0), 'an empty box paints nothing in MRT')
})
