import test from 'node:test'
import assert from 'node:assert/strict'

import { Surface } from '../src/runtime/surface.js'
import { sampleBilinear, sampleNearest } from '../src/runtime/sampler.js'
import { BufferPool } from '../src/runtime/buffer-pool.js'
import { blendPassOutput, runPass } from '../src/runtime/pass-runner.js'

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
