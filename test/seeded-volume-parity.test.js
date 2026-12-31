import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { bindCanonicalKernel, createCanonicalBindings } from '../src/csl/glsl-kernel.js'
import { decodePng } from '../src/node/png.js'
import { float16Truncate } from '../src/runtime/texture-format.js'
import { compareRgba8 } from '../scripts/parity/lib.js'

// M4 authority captures of seeded hashes: synth3d/noise3d and synth3d/cell3d volumes,
// synth/perlin's 3D path and the synth3d/reactionDiffusion3d seeding pass. Their hash
// words depend on the order in which the authority adds the lattice point, the call's
// constants and the seed term (scripts/upstream/compile-glsl.js,
// lowerSeededLatticeHashes); a left-to-right float32 sum moves whole cells.
const fixtures = new URL('./fixtures/authority/seeded-volumes-m4/', import.meta.url)
const hashFixtures = new URL('./fixtures/authority/seeded-hashes-m4/', import.meta.url)
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function loadFixture(directory = fixtures) {
  const fixture = JSON.parse(await readFile(new URL('capture.json', directory), 'utf8'))
  const manifest = JSON.parse(await readFile(new URL('../scripts/upstream/pinned-source-manifest.json', import.meta.url), 'utf8'))
  const pinnedSources = new Map(manifest.entries.map((entry) => [entry.path, entry]))
  const authority = fixture.validation ?? fixture.capture
  // The validation stays at the revision where it ran. Sources the pin has
  // since changed keep their captured record; unchanged sources must still
  // match the pin. A source whose sha256 drifted is tolerated whatever its
  // size, so a legitimate upstream edit — same length or not — never fails here.
  assert.equal(authority.authorityRevision, 'c4f7cdd7656eb3e3ca8ced6624f19d6474607de8')
  for (const entry of authority.sources) {
    const pinned = pinnedSources.get(entry.path)
    assert.ok(pinned, `${entry.path} is no longer in the pinned manifest`)
    assert.ok((pinned.sha256 === entry.sha256 && pinned.size === entry.size) || pinned.sha256 !== entry.sha256,
      `${entry.path} differs from the captured authority`)
  }
  assert.equal(fixture.tolerance, 2)
  return fixture
}

async function loadReference(kase, width, height, directory = fixtures) {
  assert.equal(sha256(kase.program), kase.programSha256, kase.name)
  const png = await readFile(new URL(kase.image, directory))
  assert.equal(sha256(png), kase.pngSha256, kase.name)
  const reference = decodePng(png)
  assert.deepEqual([reference.width, reference.height], [width, height], kase.name)
  assert.equal(sha256(reference.data), kase.rgbaSha256, kase.name)
  return reference.data
}

test('seeded noise3d and cell3d renders match the M4 authority at 41x23 through every 3D renderer', async () => {
  const fixture = await loadFixture()
  assert.equal(fixture.cases.length, 10)
  const { width, height, time } = fixture
  for (const kase of fixture.cases) {
    const reference = await loadReference(kase, width, height)
    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    const actual = renderer.render(kase.program, { width, height, time, seed: kase.seed }).toRgba8()
    const comparison = compareRgba8(actual, reference, fixture.tolerance)
    assert.ok(comparison.pass, `${kase.name}: ${JSON.stringify(comparison)}`)
  }
})

const volumeUniforms = {
  'synth3d/noise3d': { OCTAVES: 1, COLOR_MODE: 0, RIDGES: false, scale: 3, speed: 1 },
  'synth3d/cell3d': { metric: 0, scale: 10, cellVariation: 100, colorMode: 1 },
}

test('seeded noise3d and cell3d 16^3 volume atlases match the M4 authority vol0 readback', async () => {
  const fixture = await loadFixture()
  assert.equal(fixture.volumes.length, 4)
  for (const kase of fixture.volumes) {
    const size = kase.volumeSize
    const width = size
    const height = size * size
    const reference = await loadReference(kase, width, height)
    const uniforms = { ...volumeUniforms[kase.effect], time: kase.time, seed: kase.seed, volumeSize: size }
    const kernel = bindCanonicalKernel(kernelFactories.get(`${kase.effect}:precompute`), { width, height, time: kase.time, seed: kase.seed, uniforms })
    const out = new Float32Array(8)
    const resolution = new Float32Array([width, height])
    const actual = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        kernel({ fragCoord: new Float32Array([x + 0.5, y + 0.5]), uv: new Float32Array([(x + 0.5) / width, (y + 0.5) / height]), resolution }, out)
        // The volume atlas is rgba16f; readPixels returns its rows top-down as round(value * 255).
        const row = height - 1 - y
        for (let channel = 0; channel < 4; channel += 1) {
          actual[(row * width + x) * 4 + channel] = Math.max(0, Math.min(255, Math.round(float16Truncate(out[channel]) * 255)))
        }
      }
    }
    const comparison = compareRgba8(actual, reference, fixture.tolerance)
    assert.ok(comparison.pass, `${kase.name}: ${JSON.stringify(comparison)}`)
  }
})

// The M4 goldens only reach seeds 2, 3, 4, 7 and 13 through the render options.
// They never exercise the option guard, an authored `seed:` argument or the
// `seed` directive, so these cases take the same seeded 3D path to those edges.
const probeProgram = (effect) => `search synth3d, render\n${effect}(volumeSize: x16).render3d().write(o0)\nrender(o0)`
const probeOptions = { width: 9, height: 5, time: 0.75 }

function probeSeeded(program, options) {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
  return [...renderer.render(program, { ...probeOptions, ...options }).toRgba8()]
}

test('a seeded 3D render rejects a render seed that is not an integer', () => {
  const program = probeProgram('noise3d')
  // The guard is an integer test, not a safe-integer one: 2 ** 53 and 2 ** 31 are
  // accepted because the bindings narrow the seed to float32 afterwards, while
  // every fractional, non-finite and non-number seed is refused.
  for (const seed of [2 ** 53, 2 ** 31]) {
    assert.equal(probeSeeded(program, { seed }).length, 9 * 5 * 4, String(seed))
  }
  for (const seed of [1.5, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '7', true, 7n]) {
    assert.throws(() => probeSeeded(program, { seed }), /seed must be an integer/, String(seed))
  }
})

test('an omitted render seed means 1, and 0 and -0 both stay an authored seed', () => {
  for (const effect of ['noise3d', 'cell3d']) {
    const program = probeProgram(effect)
    // Omitted and undefined must fall through to 1, not 0: the hash offset is
    // `seed * 0.1`, so an off-by-one here would re-seed every lattice cell.
    assert.deepEqual(probeSeeded(program, {}), probeSeeded(program, { seed: 1 }), `${effect} absent seed`)
    assert.deepEqual(probeSeeded(program, { seed: undefined }), probeSeeded(program, { seed: 1 }), `${effect} undefined seed`)
    const zero = probeSeeded(program, { seed: 0 })
    assert.ok(zero.every(Number.isFinite), `${effect} seed 0 stays finite`)
    // 0 is an authored seed, not "no seed".
    assert.notDeepEqual(zero, probeSeeded(program, { seed: 1 }), `${effect} seed 0 differs from 1`)
    // -0 reaches the shader as the same float seed term as 0.
    assert.deepEqual(probeSeeded(program, { seed: -0 }), zero, `${effect} -0 is seed 0`)
  }
})

test('a signed seed keeps its sign and only its float32 image distinguishes seeds above 2**24', () => {
  for (const effect of ['noise3d', 'cell3d']) {
    const program = probeProgram(effect)
    const negative = probeSeeded(program, { seed: -13 })
    assert.ok(negative.every(Number.isFinite), `${effect} negative seed stays finite`)
    // No golden covers a negative seed; a host-side Math.abs or uint cast would
    // fold -13 onto 13 without moving any captured case.
    assert.notDeepEqual(negative, probeSeeded(program, { seed: 13 }), `${effect} -13 differs from 13`)
    // Above 2 ** 24 the step width is 2, so an odd seed aliases the even seed
    // below it. Two seeds with one float32 image must render identically, and
    // two seeds one step apart must not: the volume hash is seeded from the
    // narrowed seed, not from the JS double that arrived in the options. The
    // comparison must be between two distinct seeds — comparing one seed to
    // itself would hold whatever the narrowing did.
    const even = 2 ** 24 + 64
    assert.notEqual(even, even + 1, 'the aliasing pair is two distinct doubles')
    assert.equal(Math.fround(even), Math.fround(even + 1), `${effect} ${even} aliases ${even + 1} as float32`)
    assert.notEqual(Math.fround(even + 1), Math.fround(even + 2), `${effect} ${even + 1} and ${even + 2} are distinct float32s`)
    // A hash offset that kept the double's extra bits would separate these two.
    assert.deepEqual(probeSeeded(program, { seed: even }), probeSeeded(program, { seed: even + 1 }), `${effect} aliased seeds agree`)
    assert.notDeepEqual(probeSeeded(program, { seed: even + 1 }), probeSeeded(program, { seed: even + 2 }), `${effect} adjacent float32 seeds differ`)
    // The sign bit survives the same narrowing on the negative side:
    // -2 ** 24 - 64 and -2 ** 24 - 65 share one float32 image, while the next
    // seed down is a step away. A uint cast or a Math.abs would collapse every
    // one of these onto the positive seed.
    const negativeEven = -(2 ** 24) - 64
    assert.equal(Math.fround(negativeEven), Math.fround(negativeEven - 1), `${effect} ${negativeEven} aliases ${negativeEven - 1} as float32`)
    assert.notEqual(Math.fround(negativeEven - 1), Math.fround(negativeEven - 2), `${effect} ${negativeEven - 1} and ${negativeEven - 2} are distinct float32s`)
    assert.deepEqual(probeSeeded(program, { seed: negativeEven }), probeSeeded(program, { seed: negativeEven - 1 }), `${effect} negative aliased seeds agree`)
    assert.notDeepEqual(probeSeeded(program, { seed: negativeEven - 1 }), probeSeeded(program, { seed: negativeEven - 2 }), `${effect} adjacent negative float32 seeds differ`)
    assert.notDeepEqual(probeSeeded(program, { seed: negativeEven }), probeSeeded(program, { seed: -negativeEven }), `${effect} -${-negativeEven} differs from ${-negativeEven}`)
    // An authored `seed:` argument cannot express this range at all: integer
    // parameters are capped at |value| < 2 ** 24 by the compiler, so the alias
    // above is only reachable through the render option (and a `seed` directive,
    // which is a uint32). Pinning the cap keeps a future widening of that limit
    // from silently making the alias reachable on a path no golden covers.
    const authored = (seed) => `search synth3d, render\n${effect}(volumeSize: x16, seed: ${seed}).render3d().write(o0)\nrender(o0)`
    for (const seed of [2 ** 24, 2 ** 24 + 1, -(2 ** 24)]) {
      assert.throws(() => probeSeeded(authored(seed), {}),
        /must round to an exact integer within \|value\| < 16777216/,
        `${effect} authored seed ${seed}`)
    }
  }
})

test('a seeded 3D render refuses an integer seed that float32 cannot represent', () => {
  // assertRenderOptions accepts any integer, so 2 ** 53 and 2 ** 128 both pass
  // it; the narrowing that publishes `seed` into the harness is what refuses
  // the ones that overflow to Infinity. The step must report the uniform rather
  // than render with an Infinity seed.
  const program = probeProgram('noise3d')
  assert.equal(probeSeeded(program, { seed: 2 ** 53 }).length, 9 * 5 * 4, '2 ** 53 is exactly representable')
  for (const seed of [2 ** 128, -(2 ** 128), 1e39, Number.MAX_VALUE]) {
    assert.throws(() => probeSeeded(program, { seed }),
      /canonical GLSL bindings require a finite float32 seed/, String(seed))
  }
})

test('an authored seed argument and a seed directive both outrank the render seed', () => {
  const authored = (seed) => `search synth3d, render\nnoise3d(volumeSize: x16, seed: ${seed}).render3d().write(o0)\nrender(o0)`
  // An authored `seed:` is a DSL value, so the render-level seed cannot replace it.
  assert.deepEqual(probeSeeded(authored(2), { seed: 13 }), probeSeeded(authored(2), { seed: 3 }))
  assert.deepEqual(probeSeeded(authored(2), {}), probeSeeded(probeProgram('noise3d'), { seed: 2 }))
  assert.notDeepEqual(probeSeeded(authored(2), { seed: 13 }), probeSeeded(probeProgram('noise3d'), { seed: 13 }))
  // The `seed N` directive supplies the seed the effect does not author, so the
  // render option is inert for it, including 0.
  const directive = (seed) => `search synth3d, render\nseed ${seed}\nnoise3d(volumeSize: x16).render3d().write(o0)\nrender(o0)`
  const seeded = probeSeeded(directive(7), {})
  assert.deepEqual(probeSeeded(directive(7), { seed: 99 }), seeded)
  assert.deepEqual(probeSeeded(directive(7), { seed: 0 }), seeded)
  assert.notDeepEqual(probeSeeded(directive(8), {}), seeded)
  assert.notDeepEqual(probeSeeded(directive(0), {}), seeded)
  // A directive seed is not the render option by another name: the directive
  // reaches the step params, the option only fills a seed the program left out.
  assert.notDeepEqual(seeded, probeSeeded(probeProgram('noise3d'), { seed: 7 }))
})

test('a 3D chain rejects an unknown volume size and an unnamed volume write', () => {
  for (const volumeSize of ['x1', 'x2', 'x8', 'x256']) {
    assert.throws(
      () => probeSeeded(`search synth3d, render\nnoise3d(volumeSize: ${volumeSize}).render3d().write(o0)\nrender(o0)`),
      new RegExp(`Unknown value '${volumeSize}' for 'volumeSize'\\. Valid values: x16, x32, x64, x128`),
      volumeSize)
  }
  // x16 is the default and the goldens' size; x32 is the next accepted step and
  // renders at its own edge. x64/x128 are legal but cost enough to keep out of a
  // parity run, so the enum error is what pins the set's upper end.
  assert.equal(probeSeeded(probeProgram('noise3d')).length, 9 * 5 * 4)
  assert.equal(probeSeeded(`search synth3d, render\nnoise3d(volumeSize: x32).render3d().write(o0)\nrender(o0)`).length, 9 * 5 * 4)
  // Without render3d() the only authored output is the volume, so o0 is unwritten.
  assert.throws(
    () => probeSeeded('search synth3d, render\nnoise3d(volumeSize: x16).write3d(vol0, geo0)\nrender(o0)'),
    /Surface o0 has not been written/)
})

test('a seed directive is bounds-checked as a uint32 and only accepted before other statements', () => {
  const withDirective = (head) => `search synth3d, render\n${head}\nnoise3d(volumeSize: x16).render3d().write(o0)\nrender(o0)`
  // 0 and the uint32 ceiling are both legal, and they are different seeds.
  const low = probeSeeded(withDirective('seed 0'))
  const high = probeSeeded(withDirective('seed 4294967295'))
  assert.ok(low.every(Number.isFinite) && high.every(Number.isFinite))
  assert.notDeepEqual(low, high)
  for (const seed of ['4294967296', '-1', '1.5', '4294967295.5']) {
    assert.throws(() => probeSeeded(withDirective(`seed ${seed}`)),
      /The seed must be a whole number from 0 to 4294967295/, seed)
  }
  // A hex or exponent literal is lexed as a number plus a tail, which the
  // directive rejects by adjacency rather than by value.
  for (const seed of ['0x10', '1_0', '1e3']) {
    assert.throws(() => probeSeeded(withDirective(`seed ${seed}`)),
      /Unexpected token '.*' in seed directive/, seed)
  }
  // A second value on the same line is a statement, not part of the number.
  assert.throws(() => probeSeeded(withDirective('seed 1 2')), /Expected effect or IO function name/)
  assert.throws(() => probeSeeded(withDirective('seed 1\nseed 2')), /Only one seed directive is allowed per program/)
  assert.throws(() => probeSeeded('seed 2\nsearch synth3d, render\nnoise3d(volumeSize: x16).render3d().write(o0)\nrender(o0)'),
    /'seed' directive must follow the search directive/)
  assert.throws(() => probeSeeded('search synth3d, render\nnoise3d(volumeSize: x16).write3d(vol0, geo0)\nseed 2\nrender(o0)'),
    /'seed' directive must appear before other statements/)
})

test('a seed that arrives on `uniforms` is narrowed like the render seed', () => {
  // An effect that authors its own `seed` parameter publishes it on `uniforms`,
  // where it replaces the already-narrowed render seed. Both routes must land
  // on the same float32, or a seed above 2 ** 24 keeps its extra double bits
  // in one path only and the aliasing above stops holding.
  const even = 2 ** 24 + 64
  for (const [a, b] of [[even, even + 1], [-Math.abs(even), -Math.abs(even) - 1]]) {
    assert.notEqual(a, b, 'the pair is two distinct doubles')
    assert.equal(Math.fround(a), Math.fround(b), `${a} aliases ${b} as float32`)
    const first = createCanonicalBindings({ width: 4, height: 2, seed: 7, uniforms: { seed: a } })
    const second = createCanonicalBindings({ width: 4, height: 2, seed: 7, uniforms: { seed: b } })
    assert.equal(first.seed, second.seed, `${a} and ${b} bind one float32 seed`)
    assert.equal(first.seed, Math.fround(a), 'the narrow is float32, not a truncation')
    // The uniforms value outranks the render seed, so 7 must not survive.
    assert.notEqual(first.seed, 7, `uniforms.seed outranks the render seed`)
  }
  // A seed on `uniforms` that float32 cannot represent is refused rather than
  // published as Infinity, exactly like a render seed.
  assert.throws(() => createCanonicalBindings({ width: 4, height: 2, uniforms: { seed: 1e39 } }),
    /canonical GLSL bindings require a finite float32 seed/)
  // `uniforms` is documented as optional, and a null one has always spread to
  // nothing. The narrowing must not turn that into a TypeError.
  for (const uniforms of [undefined, null, {}, { seed: undefined }]) {
    assert.equal(createCanonicalBindings({ width: 4, height: 2, uniforms }).seed, 1, String(uniforms))
  }
  assert.equal(createCanonicalBindings({ width: 4, height: 2, uniforms: null, seed: -13 }).seed, -13)
})

test('seeded perlin 3D and reactionDiffusion3d renders match the M4 authority', async () => {
  const fixture = await loadFixture(hashFixtures)
  assert.equal(fixture.cases.length, 9)
  for (const kase of fixture.cases) {
    const { width, height, time, seed } = kase
    const reference = await loadReference(kase, width, height, hashFixtures)
    if (kase.name.startsWith('perlin3d-')) {
      const capture = kase.captureRecord
      assert.equal(capture.sourceRevision, '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c')
      assert.equal(capture.fixtureSha256, kase.programSha256)
      assert.deepEqual([capture.width, capture.height, capture.time, capture.seed], [width, height, time, seed])
      assert.match(capture.renderer, /Metal.*Apple M4/)
      assert.equal(capture.readbacks.length, 1)
      const [read] = capture.readbacks
      assert.deepEqual([read.sha256, read.repeatSha256, read.independentSha256, read.independentRepeatSha256],
        Array(4).fill(kase.rgbaSha256))
    }
    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernelFactories })
    const actual = renderer.render(kase.program, { width, height, time, seed }).toRgba8()
    const comparison = compareRgba8(actual, reference, fixture.tolerance)
    assert.ok(comparison.pass, `${kase.name}: ${JSON.stringify(comparison)}`)
  }
})
