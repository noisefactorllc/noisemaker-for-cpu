import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { canonicalKernelFactories } from '../src/effects/generated/canonical-kernels.js'
import { findComponentWrites, stageVectorComponentWrites } from '../scripts/upstream/vector-writes.js'

const kernelsSource = () => readFile(new URL('../src/effects/generated/canonical-kernels.js', import.meta.url), 'utf8')

// Evaluate a transpiled body that defines `run`, with Float32Array vectors and a
// float32 dot like the canonical runtime.
function evaluate(body, ...args) {
  const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0)
  return new Function('dot', `${body}\nreturn run;`)(dot)(...args)
}

test('a whole-vector read after a component write is staged', () => {
  // GLSL: p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  const source = 'function run (p) {\n\t(p[0] = dot(p, new Float32Array([127.1, 311.7])), p[1] = dot(p, new Float32Array([269.5, 183.3])), p);\n\treturn p;\n}'
  const staged = stageVectorComponentWrites(source)
  assert.notEqual(staged, source)
  const input = () => new Float32Array([1, 14.7])
  const [x, y] = input()
  const a = new Float32Array([127.1, 311.7])
  const b = new Float32Array([269.5, 183.3])
  const expected = new Float32Array([x * a[0] + y * a[1], x * b[0] + y * b[1]])
  assert.deepEqual(evaluate(staged, input()), expected)
  // The unstaged form reads the rewritten p[0] in the second dot product.
  assert.notDeepEqual(evaluate(source, input()), expected)
  assert.deepEqual(findComponentWrites(staged).filter((write) => write.hazard), [])
})

test('compound vector assignments read the original components', () => {
  const source = 'function run (p) { return (p[0] += p[1] * 2, p[1] += p[0] * 3, p); }'
  assert.equal(findComponentWrites(source, { compound: true })[0].hazard, true)
  const staged = stageVectorComponentWrites(source, { compound: true })
  assert.deepEqual(evaluate(staged, new Float32Array([2, 5])), new Float32Array([12, 11]))
  assert.deepEqual(findComponentWrites(staged, { compound: true }).filter(write => write.hazard), [])
})

test('a read of an earlier written component is staged', () => {
  // GLSL: p = vec2(p.x - k * p.y, -k * p.x - p.y) / 2.0;
  const source = 'function run (p, k) {\n\t(p[0] = (p[0] - k * p[1]) / 2, p[1] = (-k * p[0] - p[1]) / 2, p);\n\treturn p;\n}'
  const staged = stageVectorComponentWrites(source)
  const result = evaluate(staged, new Float32Array([3, 5]), 2)
  assert.deepEqual(result, new Float32Array([(3 - 2 * 5) / 2, (-2 * 3 - 5) / 2]))
})

test('a swizzle that reverses components reads the pre-write vector', () => {
  // GLSL: v.xy = v.yx; Both components read the original vector, so a naive
  // sequential write yields [y, y] instead of [y, x].
  const source = 'function run (v) { return (v[0] = v[1], v[1] = v[0], v); }'
  const staged = stageVectorComponentWrites(source)
  assert.notEqual(staged, source)
  assert.deepEqual(evaluate(staged, new Float32Array([1, 2, 3])), new Float32Array([2, 1, 3]))
  // The unstaged order loses v[0]'s original value.
  assert.deepEqual(evaluate(source, new Float32Array([1, 2, 3])), new Float32Array([2, 2, 3]))
  assert.deepEqual(findComponentWrites(staged).filter((write) => write.hazard), [])

  // A three-component rotation: v.xyz = v.zxy.
  const rotate = 'function run (c) { return (c[0] = c[2], c[1] = c[1], c[2] = c[0], c); }'
  assert.deepEqual(evaluate(stageVectorComponentWrites(rotate), new Float32Array([1, 2, 3])), new Float32Array([3, 2, 1]))
})

test('component-wise writes that read only their own component stay unchanged', () => {
  for (const source of [
    '(color[0] = color[0] * lev, color[1] = color[1] * lev, color[2] = color[2] * lev, color);',
    '(st[0] = st[0] * 2 - fullResolution[0] / fullResolution[1], st[1] = st[1] * 2 - 1, st);',
    '(q[0] = (q[0] ^ (q[0] >>> 16)) >>> 0, q[1] = (q[1] ^ (q[1] >>> 16)) >>> 0, q);',
    '(n[0] = -n[0], n[1] = -n[1], n[2] = -n[2], n);',
    '(a[0] = b[1], a[1] = b[0], a);',
  ]) assert.equal(stageVectorComponentWrites(source), source)
})

test('staging declares one temporary per staged component and keeps the expression value', () => {
  const staged = stageVectorComponentWrites('var x = (v[0] = v[1], v[1] = v[0], v);')
  assert.match(staged, /^var cpu_vector_write_0_0, cpu_vector_write_0_1;\n/)
  const v = new Float32Array([1, 2])
  const x = new Function('v', `${staged}\nreturn x;`)(v)
  assert.equal(x, v)
  assert.deepEqual(v, new Float32Array([2, 1]))
})

test('a nested write of the target inside a component expression keeps source order', () => {
  // GLSL: a = vec2((a.y = 7.0, a.y + 1.0), a.x * 2.0);
  // Both arguments are evaluated, nested side effect included, before the vector
  // assignment: a.y = 7.0 while a.x is read, then a = vec2(8.0, 2.0).
  const source = 'function run (a) { return (a[0] = (a[1] = 7, a[1] + 1), a[1] = a[0] * 2, a); }'
  const expected = new Float32Array([8, 2])
  const staged = stageVectorComponentWrites(source)
  assert.notEqual(staged, source)
  assert.deepEqual(evaluate(staged, new Float32Array([1, 2])), expected)
  assert.deepEqual(findComponentWrites(staged).filter((write) => write.hazard), [])
  // The emitted order reads the assignment's own a[0] = 8.0, so a.y becomes 16.0.
  assert.deepEqual(evaluate(source, new Float32Array([1, 2])), new Float32Array([8, 16]))

  const plus = 'function run (a) { return (a[0] = (a[1] = 7, a[1] + 1), a[1] = a[0] + 5, a); }'
  assert.deepEqual(evaluate(stageVectorComponentWrites(plus), new Float32Array([1, 2])), new Float32Array([8, 6]))
})

test('a nested write in a trailing component expression does not leak into the assignment', () => {
  // GLSL: a = vec2(9.0, (a.x = 3.0, a.x + 1.0));
  // The nested write happens while the argument is evaluated, then the whole
  // vector assignment replaces it: a.x is 9.0 and a.y is 4.0.
  const last = 'function run (a) { return (a[0] = 9, a[1] = (a[0] = 3, a[0] + 1), a); }'
  const staged = stageVectorComponentWrites(last)
  assert.deepEqual(evaluate(staged, new Float32Array([1, 2])), new Float32Array([9, 4]))
  assert.deepEqual(findComponentWrites(staged).filter((write) => write.hazard), [])
  // Emitted order applies the nested write last, so it must be staged.
  assert.deepEqual(evaluate(last, new Float32Array([1, 2])), new Float32Array([3, 4]))

  // GLSL: a = vec2(a.y * 2.0, (a.x = 5.0, a.x + 1.0)); both reads use the
  // original a, and the assignment wins over the nested write of a.x.
  const mixed = 'function run (a) { return (a[0] = a[1] * 2, a[1] = (a[0] = 5, a[0] + 1), a); }'
  const mixedStaged = stageVectorComponentWrites(mixed)
  assert.deepEqual(evaluate(mixedStaged, new Float32Array([1, 2])), new Float32Array([4, 6]))
  assert.deepEqual(findComponentWrites(mixedStaged).filter((write) => write.hazard), [])
})

test('a ternary component expression reads the pre-write components', () => {
  // GLSL: a = vec2(c ? a.y : 0.0, a.x + 5.0); both components read the original a.
  const source = 'function run (a, c) { return (a[0] = c ? a[1] : 0, a[1] = a[0] + 5, a); }'
  const staged = stageVectorComponentWrites(source)
  assert.notEqual(staged, source)
  assert.deepEqual(evaluate(staged, new Float32Array([1, 2]), true), new Float32Array([2, 6]))
  assert.deepEqual(evaluate(staged, new Float32Array([1, 2]), false), new Float32Array([0, 6]))
  assert.notDeepEqual(evaluate(source, new Float32Array([1, 2]), true), new Float32Array([2, 6]))
  assert.deepEqual(findComponentWrites(staged).filter((write) => write.hazard), [])
})

test('staging does not touch a ternary whole-vector reduce assignment', () => {
  // transpiler output for `v = c ? a : b;` must survive staging unchanged.
  const source = 'function run (v, c, a, b) { return (c ? a : b).reduce((res,el,i)=>(res[i] = el, res), v); }'
  assert.equal(stageVectorComponentWrites(source), source)
})

test('a reserved temporary prefix in the input is refused', () => {
  assert.throws(() => stageVectorComponentWrites('var cpu_vector_write_0_0 = 1;'), /reserved/)
})

// No committed kernel may read a vector after writing one of its components.
test('no compiled kernel reads a vector after an in-place component write', async () => {
  const source = await kernelsSource()
  const writes = findComponentWrites(source)
  assert.equal(writes.length, 1493, 'expected the complete corpus of in-place vector writes')
  assert.deepEqual(writes.filter((write) => write.hazard).map((write) => source.slice(write.index, write.end)), [])
  const staged = Object.entries(canonicalKernelFactories).flatMap(([key, factory]) =>
    Array.from(factory.toString().matchAll(/cpu_vector_write_\d+_0 = /g), () => key))
  assert.deepEqual(staged, [
    'filter/edge:edge', 'filter/scatter:scatterJitter', 'mixer/shapeMask:shapeMask', 'synth/mandelbrot:mandelbrot',
    'tiles/cairoFan:tileCairoFan', 'tiles/columnarTide:tileColumnarTide', 'tiles/dragonflyGlass:tileDragonflyGlass',
    'tiles/kiteQuartet:tileKiteQuartet', 'tiles/kiteQuartet:tileKiteQuartet', 'tiles/kiteQuartet:tileKiteQuartet',
    'tiles/pinwheelSplit:tilePinwheelSplit', 'tiles/saltPans:tileSaltPans', 'tiles/stippleWaves:tileStippleWaves',
    'vj/chromaticHarp:vjChromaticHarp', 'vj/clearInterval:vjClearInterval', 'vj/departureBoard:vjDepartureBoard',
    'vj/dreamRay:vjDreamRay', 'vj/foldingGem:vjFoldingGem', 'vj/foldingGem:vjFoldingGem', 'vj/foldingGem:vjFoldingGem',
    'vj/horizonBloom:vjHorizonBloom', 'vj/jellyShepherd:vjJellyShepherd', 'vj/lastMeridian:vjLastMeridian',
    'vj/solarFloe:vjSolarFloe', 'vj/squidChoir:vjSquidChoir', 'vj/trinaryRising:vjTrinaryRising',
    'vj/vanishingCity:vjVanishingCity', 'vj/veiledGiant:vjVeiledGiant',
  ])
  for (const [key, factory] of Object.entries(canonicalKernelFactories)) {
    if (!/^(tiles|vj)\//.test(key)) continue
    assert.deepEqual(findComponentWrites(factory.toString(), { compound: true }).filter((write) => write.hazard), [], key)
  }
})

// Non-default programs captured from the Apple M4/Metal WebGL2 authority. Each
// one reaches a staged write that the default fixtures never reach: edge's
// luminance center sample, shapeMask's triangle fold, and mandelbrot's distance
// derivative. Before staging they differed by up to 255 at the same capture.
test('staged vector-write paths match the M4 authority', async () => {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/authority/vector-writes-m4.json', import.meta.url), 'utf8'))
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  assert.deepEqual(Object.keys(fixture.cases), ['edge-channel-luminance', 'shapeMask-triangle', 'mandelbrot-outputMode-distance'])
  // The two noise inputs changed in 2.x. Retain the original captures on their
  // edition and verify the current inputs against independent WebGL2 readbacks
  // from 74aae7c5dd3a641a74131651a82104897d57e2dc on Apple M4.
  const current = {
    'edge-channel-luminance': 'a995343a5104a6f4683e130116a271cc214003ff8dae05d5ea09334466677dd9',
    'shapeMask-triangle': 'd5056f86d94a030e1de037525d186281d1aae80fe03deb4ad8f653446b0996b3',
  }
  for (const [name, { program, rgba8, rgba8Sha256 }] of Object.entries(fixture.cases)) {
    assert.equal(createHash('sha256').update(Uint8Array.from(rgba8)).digest('hex'), rgba8Sha256, name)
    const options = { width: 8, height: 8, time: 0.25, seed: 1 }
    if (current[name]) {
      const bytes = renderer.render(program.replace('tex: read', 'blendTex: read'), options).toRgba8()
      assert.equal(createHash('sha256').update(bytes).digest('hex'), current[name], name)
    }
    const original = current[name] ? program.replace('\n', '\nshaders 1\n') : program
    const actual = renderer.render(original, options).toRgba8()
    let maxError = 0
    for (let index = 0; index < rgba8.length; index += 1) maxError = Math.max(maxError, Math.abs(actual[index] - rgba8[index]))
    assert.ok(maxError <= 2, `${name}: max error ${maxError} exceeds the ±2 contract`)
  }
})
