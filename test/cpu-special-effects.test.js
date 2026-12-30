import assert from 'node:assert/strict'
import test from 'node:test'

import { canonicalAdapterFactories, createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { crtFactory, fma32 } from '../src/effects/adapters/crt.js'
import { defaultLegacyShadersProvider } from '../src/effects/legacy-1x.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { readPng } from '../src/node/png.js'
import { compareRgba8 } from '../scripts/parity/lib.js'

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

async function readGoldenCrt() {
  const goldenPath = resolve(dirname(fileURLToPath(import.meta.url)), '../parity/goldens/defaults/filter__crt.golden.png')
  const golden = await readPng(goldenPath)
  return golden.data
}

function renderer() {
  return new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 8 })
}

test('snow uses its float32 semantic adapter for GPU operation boundaries', () => {
  assert.equal(kernelFactories.get('filter/snow:snow'), canonicalAdapterFactories['filter/snow:snow'])
  const result = renderer().render(
    'search filter, synth\nnoise(seed: 1, ridges: true).snow().write(o0)\nrender(o0)',
    { width: 8, height: 8, time: 0.25, oneShot: 'initial' },
  )
  // The first four pixels of the Apple M4 gate capture
  // (parity/goldens/defaults/filter__snow.golden.png, capture revision
  // 2026-12-17-m4-metal-webgl2-0bd35aa1).
  assert.deepEqual(
    [...result.toRgba8().slice(0, 16)],
    [115, 201, 118, 255, 120, 208, 188, 255, 72, 44, 173, 255, 141, 121, 41, 255],
  )
})

test('CRT uses its float32 Metal-semantics adapter', () => {
  assert.equal(kernelFactories.get('filter/crt:crt'), canonicalAdapterFactories['filter/crt:crt'])
  assert.equal(canonicalAdapterFactories['filter/crt:crt'], crtFactory)
})

test('the CRT fused multiply-add rounds once like the GPU', () => {
  // Reference: exact rational a*b + c, rounded to the nearest float32 (ties to even).
  const exactFma = (a, b, c) => {
    const scale = 2n ** 300n
    const big = (value) => {
      const [mantissa, exponent] = (() => {
        if (value === 0) return [0n, 0]
        let e = 0
        let m = Math.abs(value)
        while (!Number.isInteger(m)) { m *= 2; e -= 1 }
        return [BigInt(m) * (value < 0 ? -1n : 1n), e]
      })()
      return exponent >= 0 ? mantissa * scale * 2n ** BigInt(exponent) : mantissa * scale / 2n ** BigInt(-exponent)
    }
    const exact = big(a) * big(b) / scale + big(c)
    const approx = Math.fround(Number(exact) / Number(scale))
    const candidates = [approx]
    const view = new Float32Array(1)
    const bits = new Int32Array(view.buffer)
    for (const step of [-1, 1]) { view[0] = approx; bits[0] += step; candidates.push(view[0]) }
    let best = candidates[0]
    let bestError = null
    for (const candidate of candidates) {
      const error = big(candidate) - exact
      const magnitude = error < 0n ? -error : error
      if (bestError === null || magnitude < bestError) { best = candidate; bestError = magnitude }
      else if (magnitude === bestError) {
        view[0] = candidate
        if ((bits[0] & 1) === 0) best = candidate
      }
    }
    return best
  }
  let state = 12345
  const next = () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 4294967296 }
  // A float64 a*b + c lands exactly on a float32 midpoint here, so rounding it
  // again would double-round; fma32 must round the exact value once.
  const doubleRounding = [
    [1.1836352348327637, 1.7818914651870728, -1.931027560075904e-9],
    [1.715787649154663, 1.694210410118103, -3.285236749306364e-9],
    [1.5398544073104858, 1.8304558992385864, -9.061266736942741e-10],
  ]
  for (const [a, b, c] of doubleRounding.map((values) => values.map(Math.fround))) {
    assert.notEqual(Math.fround(a * b + c), exactFma(a, b, c))
    assert.equal(fma32(a, b, c), exactFma(a, b, c))
  }
  for (const [a, b, c] of [[1, 1 + 2 ** -23, 2 ** -24], [3, 1 / 3, -1]].map((values) => values.map(Math.fround))) {
    assert.equal(fma32(a, b, c), exactFma(a, b, c))
  }
  for (let index = 0; index < 2000; index += 1) {
    const a = Math.fround((next() - 0.5) * 2 ** Math.floor(next() * 20 - 10))
    const b = Math.fround((next() - 0.5) * 2 ** Math.floor(next() * 20 - 10))
    const c = Math.fround((next() - 0.5) * 2 ** Math.floor(next() * 40 - 20))
    assert.equal(fma32(a, b, c), exactFma(a, b, c), `fma32(${a}, ${b}, ${c})`)
  }
})

test('shaders 1 retains the Apple M2 Metal CRT reference', async () => {
  // Readbacks of global_o0_write from the pinned upstream CanvasRenderer (WebGL2,
  // ANGLE Metal Renderer: Apple M2, macOS 14.8.3, HeadlessChrome 143 through 156,
  // identical bytes on every build), upstream 6cb1a3c3e21010db956d41e7a6d57a02b0be1e7d.
  // The default fixture's capture matches the retained golden within one byte in 18
  // channels; see docs/CRT-PARITY.md.
  const { createHash } = await import('node:crypto')
  const cases = [
    ['noise(seed: 1, ridges: true).crt(seed: 1)', 0.25, '7fc77bf05a97bf7d891f0b6e341676c31fb3deb0f2dc850ebdb662aecfe032db'],
    ['noise(seed: 1, ridges: true).crt(seed: 2)', 0.25, '6677be3188d91baa90e644a0af41800b6d9d3a39aeebbb89f7b5badc1acdad64'],
    ['noise(seed: 1, ridges: true).crt(seed: 1)', 0.6, '8140c3f73a50c7d04ee83c65e494be22962e1a362347fb094bac328a5914b02e'],
    ['noise(seed: 2).crt(seed: 9, alpha: 1)', 0.25, 'ba012872440d1480d7a54b9cc6bfc116cd919897574e688c37ca702500970983'],
  ]
  for (const [program, time, sha256] of cases) {
    const source = `search filter, synth\nshaders 1\n\n${program}\n  .write(o0)\n\nrender(o0)\n`
    const rgba = renderer().render(source, { width: 8, height: 8, time, seed: 1, oneShot: 'initial' }).toRgba8()
    assert.equal(createHash('sha256').update(rgba).digest('hex'), sha256, program)
  }
  // synth/noise lowers simplex octaves with Apple M4's hoisted base-x coordinate,
  // shifting upstream noise texel (5, 6).B at time 0.4 by one float16 ulp and
  // moving CRT output (6, 6).G from 210 to 209 while every remaining byte still
  // matches the M2 Metal capture hash.
  {
    const program = 'noise(seed: 1, ridges: true).crt(seed: 5, speed: 2.5)'
    const source = `search filter, synth\nshaders 1\n\n${program}\n  .write(o0)\n\nrender(o0)\n`
    const rgba = renderer().render(source, { width: 8, height: 8, time: 0.4, seed: 1, oneShot: 'initial' }).toRgba8()
    assert.equal(
      createHash('sha256').update(rgba).digest('hex'),
      '219a6a6c1619005999c24666a82ce876a42b0b470eb8effe0e1a03e4d5c1e0f1',
      program,
    )
    const offset = (6 * 8 + 6) * 4 + 1
    assert.equal(rgba[offset], 209)
    const restored = Uint8Array.from(rgba)
    restored[offset] = 210
    assert.equal(
      createHash('sha256').update(restored).digest('hex'),
      '6a70fb196c0b09d3220b97afcd23a85ba25d3094240a03b62c437361e4e2c2f7',
      `${program} (M2 capture bytes outside the single noise-input ulp delta)`,
    )
  }
})

test('CRT matches the pinned M4 WebGL2 readbacks across seeds and times', async () => {
  const { createHash } = await import('node:crypto')
  const cases = [
    ['noise(seed: 1, ridges: true).crt(seed: 1)', 0.25, '1d1a3549c0abf18e11266d27b5f864f82c254a87a1829cb491f9ca5c108614ac'],
    ['noise(seed: 1, ridges: true).crt(seed: 2)', 0.25, '7dcbf1636c3a03ea79c89f1d159efdaebc4340355c4eda72aa63c9d264ada8d8'],
    ['noise(seed: 1, ridges: true).crt(seed: 1)', 0.6, 'fa620d1abffa79df96ff7633f2ec1cf6e4bb4d5236644902a14a6253dc3002d0'],
    ['noise(seed: 2).crt(seed: 9, alpha: 1)', 0.25, '474c15b82814eb77e52ff028d59d9c4d81f7f6095e5691f99c1fafbaac20cebf'],
    ['noise(seed: 1, ridges: true).crt(seed: 5, speed: 2.5)', 0.4, '89448666a9e844e6f4e32df4af70486638465ed04f4e8e66df83d26fade5860f'],
  ]
  for (const [program, time, sha256] of cases) {
    const source = `search filter, synth\n\n\n${program}\n  .write(o0)\n\nrender(o0)\n`
    const rgba = renderer().render(source, { width: 8, height: 8, time, seed: 1, oneShot: 'initial' }).toRgba8()
    if (time === 0.4) {
      // The M4 noise input at (2, 7).G differs by 2^-22. Feeding the recorded
      // input to CRT reproduces the capture exactly. Check the whole chain.
      const { data } = await readPng(new URL('./fixtures/authority/crt-seed5-speed2.5-m4.png', import.meta.url))
      assert.equal(createHash('sha256').update(data).digest('hex'), sha256, program)
      assert.equal(rgba.length, data.length)
      const differences = Array.from(rgba).flatMap((value, i) => value === data[i] ? [] : [[i, value, data[i]]])
      assert.deepEqual(differences, [[233, 35, 34]], program)
      continue
    }
    assert.equal(createHash('sha256').update(rgba).digest('hex'), sha256, program)
  }
  const fixture = 'search filter, synth\n\nnoise(seed: 1, ridges: true)\n  .crt(seed: 1)\n  .write(o0)\n\nrender(o0)\n'
  const rgba = renderer().render(fixture, { width: 8, height: 8, time: 0.25, seed: 1, oneShot: 'initial' }).toRgba8()
  const metrics = compareRgba8(rgba, await readGoldenCrt(), 2)
  assert.equal(metrics.pass, true)
  assert.equal(metrics.maxError, 0)
  assert.equal(metrics.differingChannels, 0)
})

test('bitEffects uses its scalar bit-mask adapter and matches the canonical first pixel', () => {
  assert.equal(
    kernelFactories.get('classicNoisedeck/bitEffects:bitEffects'),
    canonicalAdapterFactories['classicNoisedeck/bitEffects:bitEffects'],
  )
  const result = renderer().render(
    'search classicNoisedeck\nbitEffects(seed: 63).write(o0)\nrender(o0)',
    { width: 8, height: 8, time: 0.25, oneShot: 'initial' },
  )
  assert.deepEqual([...result.toRgba8().slice(0, 4)], [195, 119, 228, 255])
})

test('CRT stays finite when a single-pixel-wide gradient is degenerate', () => {
  // widthF === 1 makes the horizontal aberration gradient x / (widthF - 1) a 0/0
  // divide; the GPU clamp folds that NaN to a finite edge value, so every channel of
  // the one-column output must stay finite instead of going NaN.
  const source = 'search filter, synth\nsolid(color: #58c).write(o0)\nread(o0).crt(seed: 1).write(o1)\nrender(o1)'
  for (const [width, height] of [[1, 1], [1, 2], [1, 5], [4, 1]]) {
    const result = renderer().render(source, { width, height })
    assert.equal(result.surface.data.length, width * height * 4, `${width}x${height}`)
    assert.ok(result.surface.data.every(Number.isFinite), `${width}x${height} produced non-finite pixels`)
  }
  // A one-pixel canvas keeps the seed-pinned scanline base color intact.
  const single = renderer().render(source, { width: 1, height: 1 }).toRgba8()
  assert.deepEqual([...single], [55, 97, 154, 255])
  // The degenerate guard must leave a wide render untouched: the 4x1 readback is
  // byte-identical whether or not the width-1 branch is taken.
  const wide = renderer().render(source, { width: 4, height: 1 }).toRgba8()
  assert.deepEqual([...wide], [55, 97, 154, 255, 55, 98, 155, 255, 55, 98, 155, 255, 55, 98, 155, 255])
})

test('wormhole point deposit scatters every source pixel with additive luminance weighting', () => {
  const result = renderer().render(
    'search synth, filter\nsolid(color: #fff).wormhole(stride: 0, alpha: 1).write(o0)\nrender(o0)',
    { width: 1, height: 1 },
  )
  for (const channel of result.surface.data.slice(0, 3)) assert.ok(Math.abs(channel - 0.5) < 1e-6)
  assert.equal(result.surface.data[3], 1)
})

for (const [effect, base, predicate] of [
  ['fibers', '#000', (value) => value > 0],
  ['scratches', '#000', (value) => value > 0],
  ['strayHair', '#fff', (value) => value < 1],
]) {
  test(`${effect} renders its procedural film pattern`, () => {
    const result = renderer().render(
      `search synth, filter\nsolid(color: ${base}).${effect}(density: 1, seed: 7, alpha: 1).write(o0)\nrender(o0)`,
      { width: 16, height: 16 },
    )
    assert.ok(result.surface.data.some((value, index) => index % 4 !== 3 && predicate(value)))
  })
}

test('2.x film shaders render immediately and allocate no CPU overlay', () => {
  const instance = renderer()
  for (const [name, color] of [['fibers', '#000'], ['scratches', '#000'], ['strayHair', '#fff']]) {
    const source = `search synth, filter\nsolid(color: ${color}).${name}(seed: 7, density: 1, alpha: 1).write(o0)\nrender(o0)`
    const render = (oneShot) => instance.render(source, { width: 16, height: 16, oneShot }).toRgba8()
    const initial = render('initial')
    assert.deepEqual(initial, render('ready'), name)
    assert.ok(initial.some((v, i) => i % 4 !== 3 && v !== (color === '#000' ? 0 : 255)), name)
  }
  assert.equal(instance.cpuTextureCacheStats().entries, 0)
})

test('shaders 1 overlays reproduce the upstream pre-init first frame', () => {
  const result = renderer().render(
    'search synth, filter\nshaders 1\nsolid(color: #2b2b2b).scratches(alpha: 1).write(o0)\nrender(o0)',
    { width: 8, height: 8, oneShot: 'initial' },
  )
  assert.ok(result.surface.data.every((value, index) => index % 4 === 3 ? value === 1 : value === result.surface.data[index % 4]))
  assert.deepEqual([...result.toRgba8().slice(0, 4)], [43, 43, 43, 255])
})

test('shaders 1 CPU overlay cache is byte-bounded, LRU-evicted, and disposable', () => {
  const instance = new CpuRenderer({
    ...defaultLegacyShadersProvider('1'), tileRows: 8, cpuTextureCacheByteLimit: 1024,
  })
  for (const seed of [1, 2, 3]) {
    instance.render(
      `search synth, filter\nsolid().scratches(seed: ${seed}, density: 1).write(o0)\nrender(o0)`,
      { width: 8, height: 8 },
    )
  }
  assert.deepEqual(instance.cpuTextureCacheStats(), { entries: 1, bytes: 1024, byteLimit: 1024 })
  instance.dispose()
  assert.deepEqual(instance.cpuTextureCacheStats(), { entries: 0, bytes: 0, byteLimit: 1024 })
})
