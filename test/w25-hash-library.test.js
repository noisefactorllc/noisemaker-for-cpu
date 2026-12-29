import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  GlslCpuRuntime,
  nmCellHash2,
  nmCellHash3,
  nmHashToUnorm,
  nmHashU32,
  nmHashUvec2,
  nmHashUvec3,
  nmHashUvec4,
  nmLatticeI32,
  nmLatticeIvec2,
  nmLatticeIvec3,
  nmPcg3d,
  nmRandF32,
  nmRandU32,
  nmSeedU32,
} from '../src/csl/glsl-runtime.js'
import {
  INCLUDE_DIGEST_DOMAIN,
  computeStageIncludeDigest,
  resolvePackageIncludes,
  resolveStageIncludes,
  validateDeclaredIncludes,
} from '../src/csl/shader-includes.js'

// `scripts/upstream/compile-glsl.js` imports the development-only
// `glsl-transpiler` package at module scope. A source checkout that has not run
// `npm install` (or any environment shipping only runtime deps) must still be
// able to verify the hash library itself, so that pairing is resolved lazily
// and only the transpiler-backed cases are skipped when it is absent. Any other
// import failure (syntax error, broken dependency) must surface, not skip.
const transpiler = await import('../scripts/upstream/compile-glsl.js')
  .then((mod) => ({ available: true, mod }))
  .catch((error) => {
    const missing = error?.code === 'ERR_MODULE_NOT_FOUND' && /glsl-transpiler/.test(error.message)
    if (!missing) throw error
    return { available: false, mod: null }
  })
const transpilerSkip = transpiler.available ? false : 'glsl-transpiler is not installed'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/w25-hash-bitexact.json', import.meta.url), 'utf8'))
const HASH_GLSL = `// Shared module shared/hash.glsl. Contains no version directive.

uint nm_hash_u32(uint u) {
    uint state = u * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

uint nm_hash_uvec2(uvec2 v) {
    return nm_hash_u32(v.x ^ nm_hash_u32(v.y));
}

uint nm_hash_uvec3(uvec3 v) {
    return nm_hash_u32(v.x ^ nm_hash_u32(v.y ^ nm_hash_u32(v.z)));
}

uint nm_hash_uvec4(uvec4 v) {
    return nm_hash_u32(v.x ^ nm_hash_u32(v.y ^ nm_hash_u32(v.z ^ nm_hash_u32(v.w))));
}

uvec3 nm_pcg3d(uvec3 v) {
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return v;
}

float nm_hash_to_unorm(uint h) {
    return float(h >> 8u) * (1.0 / 16777216.0);
}

uint nm_seed_u32(int seed) {
    return uint(seed);
}

uint nm_rand_u32(uint seed, uint index) {
    return nm_hash_uvec2(uvec2(seed, index));
}

float nm_rand_f32(uint seed, uint index) {
    return nm_hash_to_unorm(nm_rand_u32(seed, index));
}

int nm_lattice_i32(float x) {
    return int(floor(x));
}

ivec2 nm_lattice_ivec2(vec2 p) {
    return ivec2(floor(p));
}

ivec3 nm_lattice_ivec3(vec3 p) {
    return ivec3(floor(p));
}

uint nm_cell_hash2(ivec2 cell, uint seed) {
    return nm_hash_uvec3(uvec3(uint(cell.x), uint(cell.y), seed));
}

uint nm_cell_hash3(ivec3 cell, uint seed) {
    return nm_hash_uvec4(uvec4(uint(cell.x), uint(cell.y), uint(cell.z), seed));
}
`

function f32Bits(value) {
  const f = new Float32Array([value])
  return new Uint32Array(f.buffer)[0]
}

test('W25 F1 hash/random/lattice JS runtime helpers match hash-bitexact.json bit for bit', () => {
  const runtime = new GlslCpuRuntime()
  const stdlib = runtime.stdlib

  for (const row of fixture.hash_u32) {
    const h = nmHashU32(row.input)
    assert.equal(h, row.output, `nmHashU32(${row.input})`)
    assert.equal(stdlib.nm_hash_u32(row.input), row.output)
    assert.equal(nmHashToUnorm(h), row.unorm, `nmHashToUnorm(${h})`)
    assert.equal(stdlib.nm_hash_to_unorm(h), row.unorm)
  }

  for (const row of fixture.hash_uvec2) {
    assert.equal(nmHashUvec2(row.input), row.output, `nmHashUvec2(${row.input})`)
    assert.equal(stdlib.nm_hash_uvec2(row.input), row.output)
  }

  for (const row of fixture.hash_uvec3) {
    assert.equal(nmHashUvec3(row.input), row.output, `nmHashUvec3(${row.input})`)
    assert.equal(stdlib.nm_hash_uvec3(row.input), row.output)
  }

  for (const row of fixture.hash_uvec4) {
    assert.equal(nmHashUvec4(row.input), row.output, `nmHashUvec4(${row.input})`)
    assert.equal(stdlib.nm_hash_uvec4(row.input), row.output)
  }

  for (const row of fixture.pcg3d) {
    assert.deepEqual([...nmPcg3d(row.input)], row.output, `nmPcg3d(${row.input})`)
    assert.deepEqual([...stdlib.nm_pcg3d(row.input)], row.output)
  }

  for (const row of fixture.cell_hash2) {
    assert.equal(nmCellHash2(row.cell, row.seed), row.output, `nmCellHash2(${row.cell}, ${row.seed})`)
    assert.equal(stdlib.nm_cell_hash2(row.cell, row.seed), row.output)
  }

  for (const row of fixture.cell_hash3) {
    assert.equal(nmCellHash3(row.cell, row.seed), row.output, `nmCellHash3(${row.cell}, ${row.seed})`)
    assert.equal(stdlib.nm_cell_hash3(row.cell, row.seed), row.output)
  }

  for (const row of fixture.lattice_floor2) {
    const cell = [...nmLatticeIvec2(row.coord)]
    assert.deepEqual(cell, row.cell, `nmLatticeIvec2(${row.coord})`)
    assert.deepEqual([...stdlib.nm_lattice_ivec2(row.coord)], row.cell)
    assert.equal(nmCellHash2(cell, row.seed), row.output)
  }

  for (const row of fixture.seed_u32) {
    assert.equal(nmSeedU32(row.input), row.output, `nmSeedU32(${row.input})`)
    assert.equal(stdlib.nm_seed_u32(row.input), row.output)
  }

  for (const row of fixture.rand_u32) {
    assert.equal(nmRandU32(row.seed, row.index), row.output, `nmRandU32(${row.seed}, ${row.index})`)
    assert.equal(stdlib.nm_rand_u32(row.seed, row.index), row.output)
  }

  for (const row of fixture.rand_f32) {
    const v = nmRandF32(row.seed, row.index)
    assert.equal(v, row.output, `nmRandF32(${row.seed}, ${row.index})`)
    assert.equal(f32Bits(v), row.f32_bits, `nmRandF32 f32_bits(${row.seed}, ${row.index})`)
    assert.equal(stdlib.nm_rand_f32(row.seed, row.index), row.output)
  }

  for (const row of fixture.lattice_i32) {
    const v = nmLatticeI32(row.input)
    assert.equal(v, row.output, `nmLatticeI32(${row.input})`)
    assert.equal(v >>> 0, row.u32_bits, `nmLatticeI32 u32_bits(${row.input})`)
    assert.equal(stdlib.nm_lattice_i32(row.input), row.output)
  }

  for (const row of fixture.lattice_ivec3) {
    const cell = [...nmLatticeIvec3(row.coord)]
    assert.deepEqual(cell, row.cell, `nmLatticeIvec3(${row.coord})`)
    assert.deepEqual([...stdlib.nm_lattice_ivec3(row.coord)], row.cell)
    assert.equal(nmCellHash3(cell, row.seed), row.output)
  }
})

test('W25 F1 shader include resolver enforces syntax, declarations, cycles, duplicates, and nm-include-v1 digest', () => {
  assert.equal(INCLUDE_DIGEST_DOMAIN, 'nm-include-v1\0')

  const validStage = '#version 300 es\nprecision highp float;\n#include "shared/hash.glsl"\n// #include "shared/ignored.glsl"\n/* #include "shared/block-ignored.glsl" */\nout vec4 fragColor;\nvoid main() { fragColor = vec4(nm_rand_f32(42u, 7u), 0.0, 0.0, 1.0); }\n'
  const fileMap = new Map([['shared/hash.glsl', HASH_GLSL]])

  const ok = resolveStageIncludes({
    stagePath: 'glsl/test.glsl',
    source: validStage,
    language: 'glsl',
    declaredIncludes: ['shared/hash.glsl'],
    fileMap,
  })
  assert.deepEqual(ok.diagnostics, [])
  assert.deepEqual(ok.reachable, ['shared/hash.glsl'])
  assert.equal(ok.expanded.includes('#include "shared/hash.glsl"'), false)
  assert.equal(ok.expanded.includes('uint nm_hash_u32(uint u)'), true)

  // Digest changes when shared dependency bytes change even if stage bytes stay identical.
  const digestA = computeStageIncludeDigest({
    stagePath: 'glsl/test.glsl',
    sourceBytes: validStage,
    reachableIncludes: ok.reachable,
    fileMap,
  })
  const digestB = computeStageIncludeDigest({
    stagePath: 'glsl/test.glsl',
    sourceBytes: validStage,
    reachableIncludes: ok.reachable,
    fileMap: new Map([['shared/hash.glsl', HASH_GLSL + '// changed\n']]),
  })
  assert.match(digestA, /^[0-9a-f]{64}$/)
  assert.notEqual(digestA, digestB)

  // Undeclared include fails closed.
  const undeclared = resolveStageIncludes({
    stagePath: 'glsl/test.glsl',
    source: validStage,
    language: 'glsl',
    declaredIncludes: [],
    fileMap,
  })
  assert.ok(undeclared.diagnostics.some((d) => d.code === 'undeclared-include'))

  // Cycle fails closed.
  const cyc = resolveStageIncludes({
    stagePath: 'glsl/test.glsl',
    source: '#version 300 es\n#include "shared/a.glsl"\n',
    language: 'glsl',
    declaredIncludes: ['shared/a.glsl', 'shared/b.glsl'],
    fileMap: new Map([
      ['shared/a.glsl', '#include "shared/b.glsl"\n'],
      ['shared/b.glsl', '#include "shared/a.glsl"\n'],
    ]),
  })
  assert.ok(cyc.diagnostics.some((d) => d.code === 'include-cycle'))

  // Diamond duplicate in one stage fails closed.
  const dup = resolveStageIncludes({
    stagePath: 'glsl/test.glsl',
    source: '#version 300 es\n#include "shared/a.glsl"\n#include "shared/b.glsl"\n',
    language: 'glsl',
    declaredIncludes: ['shared/a.glsl', 'shared/b.glsl', 'shared/c.glsl'],
    fileMap: new Map([
      ['shared/a.glsl', '#include "shared/c.glsl"\n'],
      ['shared/b.glsl', '#include "shared/c.glsl"\n'],
      ['shared/c.glsl', 'uint f() { return 1u; }\n'],
    ]),
  })
  assert.ok(dup.diagnostics.some((d) => d.code === 'duplicate-include'))

  // Malformed directive, language mismatch, and forbidden #version in include fail closed.
  const bad = resolveStageIncludes({
    stagePath: 'glsl/test.glsl',
    source: '#version 300 es\n#include <shared/hash.glsl>\n#include "shared/hash.wgsl"\n#include "shared/ver.glsl"\n',
    language: 'glsl',
    declaredIncludes: ['shared/ver.glsl'],
    fileMap: new Map([['shared/ver.glsl', '#version 300 es\n']]),
  })
  assert.ok(bad.diagnostics.some((d) => d.code === 'invalid-include'))
  assert.ok(bad.diagnostics.some((d) => d.code === 'include-language-mismatch'))
  assert.ok(bad.diagnostics.some((d) => d.code === 'forbidden-include-directive'))

  // Unsorted declared includes fail validation.
  const declDiags = []
  validateDeclaredIncludes(['shared/z.glsl', 'shared/a.glsl'], declDiags)
  assert.ok(declDiags.some((d) => d.code === 'unsorted-includes'))

  // Package-level unused include and undeclared shared/ file fail closed.
  const pkg = resolvePackageIncludes({
    stageEntries: [{ stagePath: 'glsl/test.glsl', source: validStage, language: 'glsl' }],
    declaredIncludes: ['shared/hash.glsl', 'shared/unused.glsl'],
    fileMap: new Map([
      ['shared/hash.glsl', HASH_GLSL],
      ['shared/unused.glsl', 'uint unused() { return 0u; }\n'],
      ['shared/extra.glsl', 'uint extra() { return 0u; }\n'],
    ]),
  })
  assert.ok(pkg.diagnostics.some((d) => d.code === 'unused-include'))
  assert.ok(pkg.diagnostics.some((d) => d.code === 'undeclared-shared-file'))
})

test('compile-glsl expands #include "shared/hash.glsl" and produces bit-exact runtime kernel output', { skip: transpilerSkip }, () => {
  const { transpileGlslStage } = transpiler.mod
  const stageSource = `#version 300 es
precision highp float;
precision highp int;
out vec4 fragColor;
#include "shared/hash.glsl"
void main() {
    float r = nm_rand_f32(nm_seed_u32(-1), 0u);
    float g = nm_hash_to_unorm(nm_cell_hash2(nm_lattice_ivec2(vec2(-0.25, 1.75)), 7u));
    float b = nm_hash_to_unorm(nm_pcg3d(uvec3(1u, 2u, 3u)).x);
    float a = nm_hash_to_unorm(nm_cell_hash3(nm_lattice_ivec3(vec3(-0.25, 1.75, -2.0)), 7u));
    fragColor = vec4(r, g, b, a);
}
`
  const fileMap = new Map([['shared/hash.glsl', HASH_GLSL]])
  const compiled = transpileGlslStage({
    effectId: 'test/hashProbe',
    stagePath: 'glsl/hashProbe.glsl',
    source: stageSource,
    declaredIncludes: ['shared/hash.glsl'],
    fileMap,
    runtimeDefines: {},
  })
  assert.match(compiled.includeDigest, /^[0-9a-f]{64}$/)
  assert.deepEqual(compiled.reachableIncludes, ['shared/hash.glsl'])

  const factory = new Function(`return (${compiled.factorySource})`)()
  const runtime = new GlslCpuRuntime()
  const kernel = factory({}, runtime)
  const out = new Float32Array(4)
  kernel({ fragCoord: [0.5, 0.5, 0, 1], uv: [0.5, 0.5], resolution: [1, 1] }, out)

  assert.equal(out[0], nmRandF32(nmSeedU32(-1), 0))
  assert.equal(f32Bits(out[0]), f32Bits(nmRandF32(fixture.seed_u32.find((r) => r.input === -1).output, 0)))
  assert.equal(out[1], nmHashToUnorm(fixture.lattice_floor2.find((r) => r.coord[0] === -0.25).output))
  assert.equal(out[2], nmHashToUnorm(fixture.pcg3d.find((r) => r.input[0] === 1).output[0]))
  assert.equal(out[3], nmHashToUnorm(nmCellHash3(nmLatticeIvec3([-0.25, 1.75, -2.0]), 7)))
})

test('compile-glsl adapts both legacy simplexValue and 2.x simplexRaw/FMA synth/noise shapes', { skip: transpilerSkip }, () => {
  const { transpileGlslStage } = transpiler.mod
  const synthNoise2x = `#version 300 es
precision highp float;
precision highp int;
#include "shared/hash.glsl"
#ifndef NOISE_TYPE
#define NOISE_TYPE 10
#endif
uniform vec2 resolution;
out vec4 fragColor;
#define TAU 6.28318530718
float map(float value, float inMin, float inMax, float outMin, float outMax) {
    return outMin + (outMax - outMin) * (value - inMin) / (inMax - inMin);
}
float periodicFunction(float p) {
    return cos(p * TAU) * 0.5 + 0.5;
}
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }
float simplexRaw(vec2 st, vec2 freq, float s) {
    const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
    vec2 uv = st * freq;
    uv.x += s;
    vec2 i = floor(uv + dot(uv, C.yy));
    vec2 x0 = uv - i + dot(i, C.xx);
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;
    i = mod289(i);
    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0);
    m = m*m; m = m*m;
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;
    m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
    vec3 g;
    g.x = a0.x * x0.x + h.x * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 130.0 * dot(m, g);
}
float simplexValue(vec2 st, vec2 freq, float s, float blend) {
    return periodicFunction(map(simplexRaw(st, freq, s), -1.0, 1.0, 0.0, 1.0) - blend);
}
float value(vec2 st, vec2 freq, float s, float blend) {
    return simplexValue(st, freq, s, blend);
}
vec3 generate_octave(vec2 st, vec2 freq, float s, float blend, float layer) {
    vec3 color = vec3(0.0);
    color.r = value(st, freq, s, blend);
    color.g = value(st, freq, s + 10.0, blend);
    color.b = value(st, freq, s + 20.0, blend);
    return color;
}
void main() {
    vec2 st = gl_FragCoord.xy / resolution;
    fragColor = vec4(generate_octave(st, vec2(4.0), 1.0, 0.0, 0.0), 1.0);
}
`
  const compiled = transpileGlslStage({
    effectId: 'synth/noise',
    stagePath: 'glsl/noise.glsl',
    source: synthNoise2x,
    declaredIncludes: ['shared/hash.glsl'],
    fileMap: new Map([['shared/hash.glsl', HASH_GLSL]]),
    runtimeDefines: { NOISE_TYPE: 'int' },
  })
  assert.equal(compiled.normalized.source.includes('simplexRawWithUvX'), true)
  assert.equal(compiled.normalized.source.includes('simplexValueWithUvX'), true)
  const factory = new Function(`return (${compiled.factorySource})`)()
  const kernel = factory({ NOISE_TYPE: 10, resolution: [4, 4] }, new GlslCpuRuntime())
  const out = new Float32Array(4)
  kernel({ fragCoord: [0.5, 0.5, 0, 1], uv: [0.5, 0.5], resolution: [4, 4] }, out)
  assert.equal(Number.isFinite(out[0]) && out[0] >= 0 && out[0] <= 1, true)
  assert.equal(out[3], 1)
})

// --- Boundary seeds/inputs and determinism --------------------------------

const BOUNDARY_SEEDS = [0, 1, 42, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff, -1, -2147483648]

test('hash_uint is deterministic and uint32-bounded across boundary seeds', () => {
  const seen = new Set()
  for (const seed of BOUNDARY_SEEDS) {
    const first = nmHashU32(seed)
    // Signed and unsigned spellings of one 32-bit word must agree; the pure
    // function is otherwise pinned against an independent reference below.
    assert.equal(first, nmHashU32(seed >>> 0), `uint32 aliasing at ${seed}`)
    assert.equal(first, nmHashU32(seed >>> 0), `repeat call at ${seed}`)
    assert.equal(Number.isInteger(first), true)
    assert.equal(first >= 0 && first < 2 ** 32, true, `uint32 range at ${seed}`)
    seen.add(first)
  }
  // The nine boundary spellings cover seven distinct 32-bit words.
  assert.equal(seen.size, 7, 'boundary seeds map to seven distinct hashes')
  // Signed and unsigned spellings of the same 32-bit seed normalize together.
  assert.equal(nmHashU32(-1), nmHashU32(0xffffffff))
  assert.equal(nmSeedU32(-1), 0xffffffff)
  assert.equal(nmSeedU32(-2147483648), 2147483648)
  assert.equal(nmSeedU32(0x100000000 + 7), 7)
})

test('hash_to_unorm stays in [0, 1) and is float32-exact at both endpoints', () => {
  assert.equal(nmHashToUnorm(0), 0)
  assert.equal(nmHashToUnorm(0xffffffff), 0.9999999403953552)
  assert.equal(nmHashToUnorm(-1), nmHashToUnorm(0xffffffff))
  for (const seed of BOUNDARY_SEEDS) {
    const value = nmHashToUnorm(nmHashU32(seed))
    assert.equal(value >= 0 && value < 1, true, `unorm range at ${seed}`)
    assert.equal(value, Math.fround(value), `float32-exact at ${seed}`)
  }
})

test('cell hashes treat negative cells/seeds as their uint32 aliases', () => {
  assert.equal(nmCellHash2([-1, -1], -1), nmCellHash2([0xffffffff, 0xffffffff], 0xffffffff))
  assert.equal(nmCellHash3([-1, -1, -1], -1), nmCellHash3([0xffffffff, 0xffffffff, 0xffffffff], 0xffffffff))
  assert.equal(nmCellHash2([0, 0], 0), nmHashUvec3([0, 0, 0]))
  assert.equal(nmCellHash3([0, 0, 0], 0), nmHashUvec4([0, 0, 0, 0]))
  // Independent reimplementation of the documented fold, so the check pins the
  // word order rather than merely re-calling the helper with the same inputs.
  const fold2 = (cell, seed) => nmHashU32(((cell[0] >>> 0) ^ nmHashU32(((cell[1] >>> 0) ^ nmHashU32(seed)) >>> 0)) >>> 0)
  const fold3 = (cell, seed) => nmHashU32(((cell[0] >>> 0) ^ nmHashU32(((cell[1] >>> 0)
    ^ nmHashU32(((cell[2] >>> 0) ^ nmHashU32(seed)) >>> 0)) >>> 0)) >>> 0)
  const seen2 = new Set()
  const seen3 = new Set()
  for (const seed of BOUNDARY_SEEDS) {
    assert.equal(nmCellHash2([-1, 2], seed), fold2([-1, 2], seed), `cell2 fold at ${seed}`)
    assert.equal(nmCellHash3([-1, 2, -3], seed), fold3([-1, 2, -3], seed), `cell3 fold at ${seed}`)
    const h2 = nmCellHash2([-1, 2], seed)
    const h3 = nmCellHash3([-1, 2, -3], seed)
    assert.equal(Number.isInteger(h2) && h2 >= 0 && h2 < 2 ** 32, true, `cell2 uint32 at ${seed}`)
    assert.equal(Number.isInteger(h3) && h3 >= 0 && h3 < 2 ** 32, true, `cell3 uint32 at ${seed}`)
    seen2.add(h2)
    seen3.add(h3)
  }
  // Distinctness is the real invariant: signed/unsigned spellings of the same
  // 32-bit seed are one seed, so the nine boundary spellings collapse to seven
  // distinct words, and every remaining pair must differ (no silent aliasing).
  assert.equal(seen2.size, 7, 'cell2 collapses signed/unsigned spellings only')
  assert.equal(seen3.size, 7, 'cell3 collapses signed/unsigned spellings only')
  for (const seed of BOUNDARY_SEEDS) {
    for (const other of BOUNDARY_SEEDS) {
      if (((seed >>> 0) === (other >>> 0)) || seed === other) continue
      assert.notEqual(nmCellHash2([-1, 2], seed), nmCellHash2([-1, 2], other), `cell2 collision ${seed}/${other}`)
      assert.notEqual(nmCellHash3([-1, 2, -3], seed), nmCellHash3([-1, 2, -3], other), `cell3 collision ${seed}/${other}`)
    }
  }
  // Neighbouring cells must not collide into the same word.
  assert.notEqual(nmCellHash2([0, 0], 1), nmCellHash2([1, 0], 1))
  assert.notEqual(nmCellHash2([0, 0], 1), nmCellHash2([0, 0], 2))
  assert.notEqual(nmCellHash3([-1, 2, -3], 7), nmCellHash3([-1, 2, 3], 7))
  assert.notEqual(nmCellHash3([0, 0, 0], 1), nmCellHash3([0, 0, 1], 1))
})

test('uvec hashes wrap negative components and stay order-sensitive', () => {
  assert.equal(nmHashUvec2([-1, 0]), nmHashUvec2([0xffffffff, 0]))
  assert.equal(nmHashUvec3([-1, 0, 0]), nmHashUvec3([0xffffffff, 0, 0]))
  assert.equal(nmHashUvec4([-1, 0, 0, 0]), nmHashUvec4([0xffffffff, 0, 0, 0]))
  assert.notEqual(nmHashUvec2([1, 2]), nmHashUvec2([2, 1]))
  assert.notEqual(nmHashUvec3([1, 2, 3]), nmHashUvec3([3, 2, 1]))
})

test('pcg3d leaves its input untouched and refills a reused out buffer deterministically', () => {
  const input = [1, 2, 3]
  const first = [...nmPcg3d(input)]
  assert.deepEqual(input, [1, 2, 3], 'input must not be mutated')
  const scratch = [0, 0, 0]
  const a = nmPcg3d(input, scratch)
  const aCopy = [...a]
  const b = nmPcg3d(input, scratch)
  assert.equal(a, scratch, 'out argument is returned')
  assert.deepEqual([...b], aCopy)
  assert.notDeepEqual(aCopy, nmPcg3d([3, 2, 1]))
  assert.deepEqual(aCopy, first)
  for (const value of aCopy) assert.equal(value >= 0 && value <= 0xffffffff, true)
})

test('lattice floor normalizes negative zero and floors ties downward', () => {
  assert.equal(Object.is(nmLatticeI32(-0), 0), true)
  assert.equal(nmLatticeI32(-1e-9), -1)
  assert.equal(nmLatticeI32(1 - 1e-9), 0)
  assert.equal(nmLatticeI32(2), 2)
  assert.deepEqual([...nmLatticeIvec2([-0, -1e-9])], [0, -1])
  assert.deepEqual([...nmLatticeIvec3([-0, -1e-9, 2.5])], [0, -1, 2])
  const out = [7, 7, 7]
  assert.equal(nmLatticeIvec3([1.5, 2.5, 3.5], out), out)
  assert.deepEqual(out, [1, 2, 3])
})

test('uvec and rand wrappers reduce exactly as the documented xor-of-hashes chain', () => {
  // nmHashUvec2/3 are pure compositions of nmHashU32; reimplementing the chain
  // pins the associativity that the GLSL helper relies on, across boundary seeds
  // where the high bit flips between signed and unsigned spellings.
  for (const seed of BOUNDARY_SEEDS) {
    const u = seed >>> 0
    const inner2 = (u ^ nmHashU32(u)) >>> 0
    assert.equal(nmHashUvec2([seed, seed]), nmHashU32(inner2), `uvec2 chain at ${seed}`)
    const inner3 = (u ^ nmHashU32(inner2)) >>> 0
    assert.equal(nmHashUvec3([seed, seed, seed]), nmHashU32(inner3), `uvec3 chain at ${seed}`)
    assert.equal(nmRandU32(seed, 7), nmHashU32((u ^ nmHashU32(7)) >>> 0), `rand_u32 chain at ${seed}`)
    const f = nmRandF32(seed, 7)
    assert.equal(f >= 0 && f < 1, true, `rand_f32 range at ${seed}`)
    assert.equal(f, Math.fround(f), `rand_f32 float32-exact at ${seed}`)
  }
})

test('stage include digest ignores ordering/duplicates but not content or stage identity', () => {
  const files = new Map([['shared/a.glsl', 'A'], ['shared/b.glsl', 'B']])
  const digest = (overrides) => computeStageIncludeDigest({
    stagePath: 'glsl/x.glsl',
    sourceBytes: 'src',
    reachableIncludes: ['shared/a.glsl', 'shared/b.glsl'],
    fileMap: files,
    ...overrides,
  })
  const base = digest({})
  assert.equal(digest({ reachableIncludes: ['shared/b.glsl', 'shared/a.glsl'] }), base)
  assert.equal(digest({ reachableIncludes: ['shared/b.glsl', 'shared/a.glsl', 'shared/a.glsl'] }), base)
  assert.equal(digest({ fileMap: new Map([['shared/b.glsl', 'B'], ['shared/a.glsl', 'A']]) }), base)
  assert.notEqual(digest({ fileMap: new Map([['shared/a.glsl', 'A'], ['shared/b.glsl', 'B!']]) }), base)
  // Files absent from reachableIncludes must not perturb the digest.
  assert.equal(digest({ fileMap: new Map([...files, ['shared/c.glsl', 'Z']]) }), base)
  assert.notEqual(digest({ stagePath: 'glsl/y.glsl' }), base)
  assert.notEqual(digest({ sourceBytes: 'src!' }), base)
})

test('stage include digest keeps path and content boundaries distinct', () => {
  // A path/content concatenation without a delimiter would collide:
  // ('shared/a.glsl', 'A') and ('shared/a.gl', 'slA') join to the same bytes.
  const one = (path, contents) => computeStageIncludeDigest({
    stagePath: 'glsl/x.glsl',
    sourceBytes: 'src',
    reachableIncludes: [path],
    fileMap: new Map([[path, contents]]),
  })
  assert.notEqual(one('shared/a.glsl', 'A'), one('shared/a.gl', 'slA'))
  assert.equal(one('shared/a.gl', 'slA'), one('shared/a.gl', 'slA'))
  // A different path with identical bytes is still a different dependency.
  assert.notEqual(one('shared/a.glsl', 'A'), one('shared/Z.glsl', 'A'))
})

test('hash_uint matches an independent 32-bit LCG reference and aliases mod 2^32', () => {
  // Independent BigInt reimplementation of the pinned GLSL body:
  // state = u*747796405u + 2891336453u; w = (state ^ (state >> ((state >> 28) + 4)))
  // * 277803737u; return w ^ (w >> 22u), every step truncated to 32 bits.
  const MASK = 0xffffffffn
  const reference = (u) => {
    const state = ((BigInt(u >>> 0) * 747796405n) + 2891336453n) & MASK
    const shift = BigInt((state >> 28n) + 4n)
    const word = ((((state >> shift) ^ state) & MASK) * 277803737n) & MASK
    return Number(((word >> 22n) ^ word) & MASK)
  }
  for (const seed of BOUNDARY_SEEDS) {
    assert.equal(nmHashU32(seed), reference(seed), `reference match at ${seed}`)
  }
  // Argument spellings that differ by whole 2^32 turns hash identically.
  assert.equal(nmHashU32(2 ** 32), nmHashU32(0))
  assert.equal(nmHashU32(2 ** 32 + 7), nmHashU32(7))
  assert.equal(nmHashU32(Number.NaN), nmHashU32(0))
  assert.equal(nmHashU32(1.5), nmHashU32(1))
  assert.equal(nmCellHash2([2 ** 32, 0], 2 ** 32 + 5), nmCellHash2([0, 0], 5))
  assert.equal(nmRandF32(2 ** 34 + 9, 2 ** 32 + 3), nmRandF32(9, 3))
  assert.deepEqual([...nmPcg3d([2 ** 32, 2 ** 33, 0])], [...nmPcg3d([0, 0, 0])])
  // hash_to_unorm keeps the low 24 bits only, so high-bit aliases agree exactly.
  assert.equal(nmHashToUnorm(2 ** 32), 0)
  assert.equal(nmHashToUnorm(0xffffffff), 0.9999999403953552)
})

test('seed and lattice helpers truncate and wrap the way the GLSL int type does', () => {
  // `uint(seed)` on an int argument is a bit reinterpretation, not a range check;
  // fractional and out-of-range JS numbers reach it through fixtures, so pin the
  // ToInt32-then-uint32 order instead of assuming integer inputs.
  assert.equal(nmSeedU32(1.5), 1)
  assert.equal(nmSeedU32(-0), 0)
  assert.equal(Object.is(nmSeedU32(-0), 0), true, 'nmSeedU32 never returns negative zero')
  assert.equal(nmSeedU32(Number.NaN), 0)
  assert.equal(nmSeedU32(2 ** 32), 0)
  assert.equal(nmSeedU32(-(2 ** 32) - 1), 0xffffffff)
  assert.equal(nmSeedU32(-1.5), 0xffffffff)
  // Math.floor(x) | 0 saturates through ToInt32, so lattices stay 32-bit at extreme
  // coordinates rather than emitting a float that would break uvec hashing.
  assert.equal(nmLatticeI32(2 ** 40 + 0.5), 0)
  assert.equal(nmLatticeI32(2 ** 31 - 1 + 0.5), 2147483647)
  assert.equal(nmLatticeI32(-(2 ** 31) - 0.5), 2147483647, 'wraps to the int32 alias')
  assert.equal(nmLatticeI32(-(2 ** 40) - 0.5), -1)
  for (const coord of [[2 ** 40, -(2 ** 40)], [2 ** 31, -(2 ** 31)], [0.5, -0.5]]) {
    const cell = [...nmLatticeIvec2(coord)]
    assert.equal(cell.every((v) => Number.isInteger(v) && v >= -(2 ** 31) && v < 2 ** 31), true, `ivec2 int32 at ${coord}`)
    // Hashing that lattice must agree with hashing its uint32 alias spelling.
    assert.equal(nmCellHash2(cell, 3), nmCellHash2(cell.map((v) => v >>> 0), 3))
  }
  // A negative index is a uint32 alias, not an error, so rand stays total.
  assert.equal(nmRandU32(5, -1), nmRandU32(5, 0xffffffff))
  assert.equal(nmRandF32(5, -1), nmRandF32(5, 0xffffffff))
})

test('uvec4 wraps negatives, distinguishes component order, and is stable under reuse', () => {
  for (const seed of BOUNDARY_SEEDS) {
    const u = seed >>> 0
    // Independent fold: uvec4 = h(v.x ^ h(v.y ^ h(v.z ^ h(v.w)))).
    const expected = nmHashU32((u ^ nmHashU32((u ^ nmHashU32((u ^ nmHashU32(u)) >>> 0)) >>> 0)) >>> 0)
    assert.equal(nmHashUvec4([seed, seed, seed, seed]), expected, `uvec4 fold at ${seed}`)
  }
  assert.equal(nmHashUvec4([-1, 0, 0, 0]), nmHashUvec4([0xffffffff, 0, 0, 0]))
  assert.notEqual(nmHashUvec4([1, 2, 3, 4]), nmHashUvec4([4, 3, 2, 1]))
  // The fourth component must participate: a truncated 3-component fold would collide.
  assert.notEqual(nmHashUvec4([1, 2, 3, 0]), nmHashUvec4([1, 2, 3, 4]))
  assert.notEqual(nmHashUvec4([1, 2, 3, 4]), nmHashUvec3([1, 2, 3]))
  // Pure: repeated calls and interleaved other hashing cannot change the answer.
  const first = nmHashUvec4([9, 8, 7, 6])
  nmHashUvec4([0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff])
  nmHashU32(12345)
  assert.equal(nmHashUvec4([9, 8, 7, 6]), first)
})

test('pcg3d is a fixed permutation point across boundary vectors and never aliases zero', () => {
  const vectors = [
    [0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1],
    [0xffffffff, 0xffffffff, 0xffffffff], [0x80000000, 0, 0],
    [5, 6, 7], [6, 5, 7],
  ]
  // `[-1,-1,-1]` and `[2**32,2**32+1,2**33]` are uint32 aliases of entries above,
  // so distinctness is checked on the eight canonical spellings and aliasing below.
  const seen = new Set()
  for (const v of vectors) {
    const out = [...nmPcg3d(v)]
    assert.equal(out.every((n) => Number.isInteger(n) && n >= 0 && n < 2 ** 32), true, `pcg3d uint32 at ${v}`)
    // Argument spellings that differ by 2^32 turns are the same uint32 vector.
    assert.deepEqual(out, [...nmPcg3d(v.map((n) => (n % 2 ** 32 + 2 ** 32) % 2 ** 32))], `alias at ${v}`)
    assert.deepEqual(out, [...nmPcg3d(v.map((n) => (n | 0)))], `int32 alias at ${v}`)
    assert.deepEqual(out, [...nmPcg3d(v)], `repeat at ${v}`)
    seen.add(out.join(','))
  }
  assert.equal(seen.size, vectors.length, 'distinct inputs give distinct outputs')
  assert.notDeepEqual([...nmPcg3d([0, 0, 0])], [0, 0, 0], 'zero maps away from zero')
  assert.deepEqual([...nmPcg3d([2 ** 32, 2 ** 32 + 1, 2 ** 33])], [...nmPcg3d([0, 1, 0])])
  assert.deepEqual([...nmPcg3d([-1, -1, -1])], [...nmPcg3d([0xffffffff, 0xffffffff, 0xffffffff])])
  // Component order matters.
  assert.notDeepEqual([...nmPcg3d([1, 2, 3])], [...nmPcg3d([3, 2, 1])])
  // A caller-supplied out buffer is fully overwritten even if pre-filled.
  const out = [9, 9, 9]
  nmPcg3d([1, 2, 3], out)
  assert.deepEqual(out, [...nmPcg3d([1, 2, 3])])
})
