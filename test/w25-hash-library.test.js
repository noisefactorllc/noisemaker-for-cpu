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
import { transpileGlslStage } from '../scripts/upstream/compile-glsl.js'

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

test('compile-glsl expands #include "shared/hash.glsl" and produces bit-exact runtime kernel output', () => {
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

test('compile-glsl adapts both legacy simplexValue and 2.x simplexRaw/FMA synth/noise shapes', () => {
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
