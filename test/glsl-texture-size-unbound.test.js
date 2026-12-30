import assert from 'node:assert/strict'
import test from 'node:test'

import { GlslCpuRuntime, bindGlslKernel } from '../src/csl/glsl-runtime.js'

// Upstream's backends bind their default texture for a declared sampler that a
// pass lists no input for; the CPU runtime reads that binding as transparent
// black. `textureSize` is part of the same sampler contract: generated kernels
// divide fragCoord by `textureSize(sampler, 0)`, so it must report the default
// texture's size rather than throw a property-access TypeError.
test('an unbound sampler also reports a usable size', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.25, 0.75]) })
  assert.deepEqual([...runtime.stdlib.textureSize(undefined, 0)], [1, 1])
  assert.deepEqual([...runtime.stdlib.textureSize(null, 0)], [1, 1])
  assert.deepEqual([...runtime.stdlib.textureSize(undefined)], [1, 1])
})

test('a non-Surface textureSize binding still fails', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0.25, 0.75]) })
  assert.throws(() => runtime.stdlib.textureSize({ width: 2, height: 2 }, 0), TypeError)
})

test('textureSize keeps a kernel normalisation finite instead of throwing', () => {
  const factory = ($bindings, runtime) => (context, out) => {
    runtime.beginPixel(context)
    const { texture, textureSize, vec2 } = runtime.stdlib
    const size = textureSize(context.sampler, 0)
    const coord = vec2.divideMetal([], new Float32Array([context.fragCoord[0], context.fragCoord[1]]), size)
    out.set(texture(context.sampler, coord))
  }
  const kernel = bindGlslKernel(factory, {})
  const out = new Float32Array(4)
  const resolution = new Float32Array([4, 4])
  for (const [x, y] of [[0, 0], [3, 0], [0, 3], [3, 3]]) {
    const context = {
      fragCoord: new Float32Array([x + 0.5, y + 0.5]),
      uv: new Float32Array([(x + 0.5) / 4, (y + 0.5) / 4]),
      resolution,
    }
    kernel(context, out)
    assert.deepEqual([...out], [0, 0, 0, 0], `pixel ${x},${y} must read transparent black`)
    for (const component of out) assert.ok(Number.isFinite(component))
  }
})

test('a rejected textureSize binding does not consume a pooled slot', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0, 0]) })
  const before = runtime.stdlib.textureSize(undefined, 0)
  assert.throws(() => runtime.stdlib.textureSize({ width: 2, height: 2 }, 0), TypeError)
  const after = runtime.stdlib.textureSize(undefined, 0)
  assert.deepEqual([...after], [1, 1])
  // A validation failure must roll back the same pool slot the caller would
  // have taken, so the next successful read in this pixel is unaffected.
  assert.equal(runtime.indices[2], 2)
  assert.notEqual(before, after)
})

test('textureSize reports the bound surface dimensions on every lane', () => {
  const runtime = new GlslCpuRuntime()
  runtime.beginPixel({ fragCoord: new Float32Array([0.5, 0.5]), uv: new Float32Array([0, 0]) })
  const surface = { width: 3, height: 5, data: new Float32Array(60) }
  assert.deepEqual([...runtime.stdlib.textureSize(surface, 0)], [3, 5])
  // The size vector comes from the pixel pool, so a second read must not alias
  // the first within the same pixel.
  const first = runtime.stdlib.textureSize(surface, 0)
  const second = runtime.stdlib.textureSize(undefined, 0)
  assert.notEqual(first, second)
  assert.deepEqual([...first], [3, 5])
})
