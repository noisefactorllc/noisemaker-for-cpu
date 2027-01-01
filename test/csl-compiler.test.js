import test from 'node:test'
import assert from 'node:assert/strict'

import { compileCsl, clearCslCache, CSL_CACHE_ENTRY_LIMIT } from '../src/csl/compiler.js'
import { generateKernelSource } from '../src/csl/codegen.js'
import { parseCsl } from '../src/csl/parser.js'
import { checkCsl } from '../src/csl/types.js'
import { CslError } from '../src/csl/error.js'

function context(overrides = {}) {
  return {
    uv: new Float32Array([0.25, 0.75]),
    fragCoord: new Float32Array([0.5, 0.5]),
    resolution: new Float32Array([1, 1]),
    time: 0,
    seed: 1,
    uniforms: {},
    textures: {},
    ...overrides,
  }
}

function run(source, overrides = {}, options = {}) {
  const compiled = compileCsl(source, options)
  const out = new Float32Array(4)
  compiled.runPixel(context(overrides), out)
  return [...out]
}

test('CSL compiler broadcasts vector arithmetic and constructs the entry color', () => {
  const output = run(`
    uniform vec3 color = vec3(0.8, 0.4, 0.2);
    uniform float alpha = 0.5;
    vec4 main() { return vec4(color * alpha, alpha); }
  `)

  assert.deepEqual(output, [Math.fround(0.4), Math.fround(0.2), Math.fround(0.1), 0.5])
})

test('CSL compiler handles functions, loops, branches, ternaries, and swizzle assignment', () => {
  const output = run(`
    float accumulate(float value) {
      for (int i = 0; i < 3; i++) { value += 0.2; }
      return value;
    }
    vec4 main() {
      vec4 color = vec4(0.1, 0.2, 0.3, 1.0);
      color.rgb = color.bgr;
      float value = accumulate(color.r);
      if (value > 0.8) { color.g *= 2.0; }
      color.b = value > 0.5 ? value : 0.0;
      return color;
    }
  `)

  assert.ok(Math.abs(output[0] - 0.3) < 1e-6)
  assert.ok(Math.abs(output[1] - 0.4) < 1e-6)
  assert.ok(Math.abs(output[2] - 0.9) < 1e-6)
  assert.equal(output[3], 1)
})

test('CSL compiler supports GLSL scalar and vector built-ins', () => {
  const output = run(`
    vec4 main() {
      vec3 a = mix(vec3(0.0), vec3(1.0, 0.5, 0.25), 0.5);
      float d = dot(a, vec3(1.0));
      return vec4(clamp(a, 0.0, 1.0), smoothstep(0.0, 2.0, d));
    }
  `)

  assert.deepEqual(output.slice(0, 3), [0.5, 0.25, 0.125])
  assert.ok(Math.abs(output[3] - 0.40673828125) < 1e-7)
})

test('CSL compiler applies uniform overrides and caches compiled source', () => {
  clearCslCache()
  const source = 'uniform float amount = 0.25; vec4 main() { return vec4(amount); }'
  const first = compileCsl(source)
  const second = compileCsl(source)
  const out = new Float32Array(4)
  first.runPixel(context({ uniforms: { amount: 0.75 } }), out)

  assert.equal(first, second)
  assert.deepEqual([...out], [0.75, 0.75, 0.75, 0.75])
  assert.match(first.generatedSource, /function runPixel/)
})

test('CSL compiler rejects unknown names and invalid return types before code generation', () => {
  assert.throws(() => compileCsl('vec4 main() { return globalThis; }', { sourceName: 'escape.csl' }), /escape\.csl:1:22: Unknown identifier "globalThis"/)
  assert.throws(() => compileCsl('float main() { return 1.0; }'), /main must return vec4/)
})

test('CSL compiler rejects writes through immutable l-values', () => {
  assert.throws(
    () => compileCsl('uniform vec3 color; vec4 main() { color.r = 0.0; return vec4(color, 1.0); }'),
    /Cannot assign to constant "color"/,
  )
  assert.throws(
    () => compileCsl('const vec3 color = vec3(1.0); vec4 main() { color[0] = 0.0; return vec4(color, 1.0); }'),
    /Cannot assign to constant "color"/,
  )
  assert.throws(
    () => compileCsl('vec4 main() { uv.x = 0.0; return vec4(uv, 0.0, 1.0); }'),
    /Cannot assign to constant "uv"/,
  )
  assert.throws(
    () => compileCsl('uniform float amount; vec4 main() { amount++; return vec4(amount); }'),
    /Cannot assign to constant "amount"/,
  )
  assert.throws(
    () => compileCsl('vec4 main() { vec2 value = vec2(0.0); value.xx = vec2(1.0); return vec4(value, 0.0, 1.0); }'),
    /Cannot assign to swizzle with repeated components "xx"/,
  )
})

test('CSL compiler requires every non-void function path to return a value', () => {
  assert.throws(
    () => compileCsl('float helper(bool enabled) { if (enabled) return 1.0; } vec4 main() { return vec4(helper(false)); }'),
    /Function "helper" must return float on every path/,
  )
  assert.throws(
    () => compileCsl('vec4 main() { if (uv.x > 0.5) return vec4(1.0); }'),
    /Function "main" must return vec4 on every path/,
  )
})

test('CSL generated loops stop at the configured safety limit', () => {
  const compiled = compileCsl('vec4 main() { for (int i = 0; i < 100; i++) { } return vec4(1.0); }', { maxLoopIterations: 8 })
  assert.throws(() => compiled.runPixel(context(), new Float32Array(4)), /CSL loop iteration limit exceeded/)
})

test('CSL compiler validates loop limits before emitting JavaScript', () => {
  delete globalThis.__cslOptionInjection
  const injection = '0) { globalThis.__cslOptionInjection = 123 } if (false'
  assert.throws(
    () => compileCsl('vec4 main() { for (int i = 0; i < 1; i++) { } return vec4(1.0); }', { maxLoopIterations: injection }),
    /maxLoopIterations must be a positive safe integer no greater than/,
  )
  assert.equal(globalThis.__cslOptionInjection, undefined)
  assert.throws(() => compileCsl('vec4 main() { return vec4(1.0); }', { maxLoopIterations: 0 }), /positive safe integer/)
  assert.throws(() => compileCsl('vec4 main() { return vec4(1.0); }', { maxLoopIterations: 1.5 }), /positive safe integer/)
  const ast = checkCsl(parseCsl('vec4 main() { for (int i = 0; i < 1; i++) { } return vec4(1.0); }'))
  assert.throws(() => generateKernelSource(ast, { maxLoopIterations: injection }), /positive safe integer/)
})

test('CSL integer division truncates toward zero', () => {
  assert.deepEqual(run('vec4 main() { int positive = 5 / 2; int negative = -5 / 2; positive /= 2; return vec4(float(positive), float(negative), 0.0, 1.0); }'), [1, -2, 0, 1])
})

test('CSL generated loop guard admits exactly the limit and resets per pixel', () => {
  clearCslCache()
  const exact = compileCsl('vec4 main() { for (int i = 0; i < 8; i++) { } return vec4(1.0); }', { maxLoopIterations: 8 })
  assert.deepEqual([...(() => { const out = new Float32Array(4); exact.runPixel(context(), out); return out })()], [1, 1, 1, 1])

  // The guard counts iterations, not loop entries: one past the limit trips it.
  const over = compileCsl('vec4 main() { for (int i = 0; i < 9; i++) { } return vec4(1.0); }', { maxLoopIterations: 8 })
  assert.throws(() => over.runPixel(context(), new Float32Array(4)), /CSL loop iteration limit exceeded \(8\)/)

  // Nested loops share one counter, so inner iterations are budgeted too.
  const nested = compileCsl('vec4 main() { for (int i = 0; i < 4; i++) { for (int j = 0; j < 4; j++) { } } return vec4(1.0); }', { maxLoopIterations: 8 })
  assert.throws(() => nested.runPixel(context(), new Float32Array(4)), /CSL loop iteration limit exceeded/)

  // The counter is per-call: a kernel that fits the budget stays runnable.
  for (let pass = 0; pass < 3; pass += 1) exact.runPixel(context(), new Float32Array(4))
})

test('CSL compiler rejects non-finite and out-of-range loop limits', () => {
  const source = 'vec4 main() { return vec4(1.0); }'
  assert.throws(() => compileCsl(source, { maxLoopIterations: Number.NaN }), /positive safe integer/)
  assert.throws(() => compileCsl(source, { maxLoopIterations: Number.POSITIVE_INFINITY }), /positive safe integer/)
  assert.throws(() => compileCsl(source, { maxLoopIterations: 10_000_001 }), /no greater than 10000000/)
  // The documented ceiling itself is accepted.
  assert.ok(compileCsl(source, { maxLoopIterations: 10_000_000 }).runPixel)
})

test('CSL compile cache keys on loop limit and source name, not source text alone', () => {
  clearCslCache()
  const source = 'uniform float k = 1.0; vec4 main() { for (int i = 0; i < 16; i++) { } return vec4(k); }'
  const defaulted = compileCsl(source)
  const limited = compileCsl(source, { maxLoopIterations: 8 })
  assert.notEqual(limited, defaulted)
  // 16 iterations fit the default 4096 budget but not the tightened one, so the
  // two entries must stay distinct instead of sharing the first compile.
  assert.deepEqual([...(() => { const out = new Float32Array(4); defaulted.runPixel(context(), out); return out })()], [1, 1, 1, 1])
  assert.throws(() => limited.runPixel(context(), new Float32Array(4)), /CSL loop iteration limit exceeded \(8\)/)
  assert.equal(compileCsl(source), defaulted)

  const one = compileCsl(source, { sourceName: 'one.csl' })
  const two = compileCsl(source, { sourceName: 'two.csl' })
  assert.notEqual(one, two)
  assert.deepEqual([one.sourceName, two.sourceName], ['one.csl', 'two.csl'])
})

test('CSL compiler bounds the compile cache and evicts the least recently used entry', () => {
  clearCslCache()
  const source = (index) => `uniform float k = ${index}.0; vec4 main() { return vec4(k); }`
  const first = compileCsl(source(0))
  const second = compileCsl(source(1))
  for (let index = 2; index < CSL_CACHE_ENTRY_LIMIT; index += 1) compileCsl(source(index))

  // A repeat compile of the oldest resident entry refreshes it in place.
  assert.equal(compileCsl(source(0)), first)

  // Filling the cache past its limit evicts `source(1)` (now the least recently
  // used entry) and keeps the refreshed `source(0)` resident.
  compileCsl(source(CSL_CACHE_ENTRY_LIMIT))
  assert.equal(compileCsl(source(0)), first)
  assert.notEqual(compileCsl(source(1)), second)
})

test('clearCslCache releases every cached compilation', () => {
  const source = 'vec4 main() { return vec4(0.5); }'
  const first = compileCsl(source)
  clearCslCache()
  assert.notEqual(compileCsl(source), first)
})

// A plain vector assignment bound the target to the source's pooled temporary,
// so `a = b; a.x = 5.0` wrote through to `b` while `vec2 a = b` (which copies)
// did not. A uniform read is a host Float32Array, so the write also reached the
// caller's buffer and made one pixel's render depend on the last one.
test('CSL compiler keeps vector assignment by value, like declaration', () => {
  assert.deepEqual(
    run(`vec4 main() { vec2 a = vec2(1.0, 2.0); vec2 b = vec2(3.0, 4.0); a = b; a.x = 5.0; return vec4(a.x, a.y, b.x, b.y); }`),
    [5, 4, 3, 4],
  )
  assert.deepEqual(
    run(`vec4 main() { vec2 a = vec2(1.0, 2.0); vec2 b = vec2(3.0, 4.0); a = b; b.y = 9.0; return vec4(a.x, a.y, b.x, b.y); }`),
    [3, 4, 3, 9],
  )
  // Assignment to a scalar target still shares nothing, and stays unboxed.
  assert.deepEqual(
    run(`vec4 main() { float a = 1.0; float b = 2.0; a = b; a += 3.0; return vec4(a, b, 0.0, 1.0); }`),
    [5, 2, 0, 1],
  )
})

test('CSL compiler never writes through a uniform into the host buffer', () => {
  for (const body of ['vec4 v = tint; v.y = 9.0; return tint;', 'vec4 v = vec4(0.0); v = tint; v.y = 9.0; return tint;']) {
    const tint = new Float32Array([1, 2, 3, 4])
    assert.deepEqual(run(`uniform vec4 tint; vec4 main() { ${body} }`, { uniforms: { tint } }), [1, 2, 3, 4], body)
    assert.deepEqual([...tint], [1, 2, 3, 4], `${body} must not mutate the caller's Float32Array`)
  }
})

// Globals used to be emitted uniforms-first, so a uniform default reading a
// constant declared above it was rejected as a forward reference, and a
// constant reading a later uniform got a raw ReferenceError at render time.
test('CSL compiler orders global defaults by source position, not by kind', () => {
  assert.deepEqual(
    run(`const float base = 3.0; uniform float amt = base * 2.0; vec4 main() { return vec4(amt); }`),
    [6, 6, 6, 6],
  )
  assert.deepEqual(
    run(`const float base = 3.0; uniform float amt = base * 2.0; vec4 main() { return vec4(amt); }`, { uniforms: { amt: 7 } }),
    [7, 7, 7, 7],
  )
  assert.deepEqual(
    run(`uniform float amt = 3.0; const float scaled = amt * 2.0; vec4 main() { return vec4(scaled); }`),
    [6, 6, 6, 6],
  )
})

// The read can hide behind a call, which `checkCsl` only walked when it ran: the
// kernel then threw a bare `ReferenceError: Cannot access '$c3_k' before
// initialization` instead of a located compile diagnostic.
test('CSL compiler reports a forward global read reached through a function', () => {
  const cases = [
    ['const float a = b;\nconst float b = 2.0;\nvec4 main() { return vec4(a); }', 'a', 'b'],
    ['float g() { return k; }\nuniform float a = g();\nconst float k = 2.0;\nvec4 main() { return vec4(a); }', 'a', 'k'],
    ['float g() { return x; }\nconst float x = g() + 1.0;\nvec4 main() { return vec4(x); }', 'x', 'x'],
  ]
  for (const [source, declared, referenced] of cases) {
    assert.throws(
      () => compileCsl(source),
      (error) => error instanceof CslError
        && new RegExp(`Cannot initialize (uniform|constant) "${declared}" with forward reference "${referenced}"`).test(error.message)
        && Number.isInteger(error.line),
      source,
    )
  }
  // A read of a global declared above the default stays legal through a call.
  assert.deepEqual(
    run(`const float k = 2.0; float g() { return k; } uniform float a = g(); vec4 main() { return vec4(a); }`),
    [2, 2, 2, 2],
  )
})

// The forward-reference walk matched identifiers by spelling, so a builtin callee
// that a later global happens to share a name with was read as a forward read and
// rejected. GLSL resolves the call against the builtin, so these must compile and
// still evaluate the builtin for the earlier default.
test('CSL compiler accepts a builtin call shadowed by a later global', () => {
  assert.deepEqual(
    run(`uniform float amt = abs(-2.0); uniform float abs = 1.0; vec4 main() { return vec4(amt); }`),
    [2, 2, 2, 2],
  )
  assert.deepEqual(
    run(`const float amt = min(3.0, 7.0); const float min = 1.0; vec4 main() { return vec4(amt); }`),
    [3, 3, 3, 3],
  )
  assert.deepEqual(
    run(`uniform float amt = length(vec2(3.0, 4.0)); uniform float length = 1.0; vec4 main() { return vec4(amt); }`),
    [5, 5, 5, 5],
  )
  // Only the callee spelling is exempt; a real read of the later global still fails.
  assert.throws(
    () => compileCsl(`uniform float amt = 1.0 + abs; uniform float abs = 1.0; vec4 main() { return vec4(amt); }`),
    (error) => error instanceof CslError
      && /Cannot initialize uniform "amt" with forward reference "abs"/.test(error.message),
  )
})

// The same name can be both a builtin and an unused user function. The call is
// resolved against the builtin while typing (`callKind` is `builtin`, no
// signature), so walking the callee by spelling made the default inherit the
// unused function's body and reject a global it never reads. The user-call
// control keeps the genuine transitive rejection and the legal earlier read.
test('CSL compiler resolves a callee to the builtin, not a same-named user function', () => {
  assert.deepEqual(
    run(`float abs() { return late; }
      uniform float amt = abs(-2.0);
      const float late = 9.0;
      vec4 main() { return vec4(amt); }`),
    [2, 2, 2, 2],
  )
  // Also legal: a same-named user function whose body reads an earlier global.
  // The default's call is still the builtin (`abs(-2.0)` is 2, not 9), so the
  // dependency walk must not attribute the body's read to this default either.
  assert.deepEqual(
    run(`const float late = 9.0;
      float abs() { return late; }
      uniform float amt = abs(-2.0);
      vec4 main() { return vec4(amt); }`),
    [2, 2, 2, 2],
  )
  // Control: a real user call into a body that reads a later global still fails.
  assert.throws(
    () => compileCsl(`float peek() { return late; }
      uniform float amt = peek();
      const float late = 9.0;
      vec4 main() { return vec4(amt); }`),
    (error) => error instanceof CslError
      && /Cannot initialize uniform "amt" with forward reference "late" reached through "peek"/.test(error.message)
      && error.line === 2,
  )
  // Control: the diagnostic must name the call that actually reaches the read,
  // even when a same-named builtin is in play elsewhere in the default.
  assert.throws(
    () => compileCsl(`float peek() { return late; }
      uniform float amt = abs(-2.0) + peek();
      const float late = 9.0;
      vec4 main() { return vec4(amt); }`),
    (error) => error instanceof CslError
      && /forward reference "late" reached through "peek"/.test(error.message),
  )
})

// One compiled kernel is reused for every pixel, so a mutation that escaped into
// a pooled temporary or the host uniform made render N depend on render N-1.
test('CSL re-rendering the same kernel is byte-identical and leaves uniforms intact', () => {
  const compiled = compileCsl(`uniform vec4 tint; vec4 main() { vec4 v = tint; v.y = 9.0; v = vec4(v.x, v.y, 0.0, 1.0); return v; }`)
  const tint = new Float32Array([1, 2, 3, 4])
  const frames = []
  for (let index = 0; index < 3; index += 1) {
    const out = new Float32Array(4)
    compiled.runPixel(context({ uniforms: { tint } }), out)
    frames.push([...out])
  }
  assert.deepEqual(frames[0], [1, 9, 0, 1])
  assert.deepEqual(frames[1], frames[0])
  assert.deepEqual(frames[2], frames[0])
  assert.deepEqual([...tint], [1, 2, 3, 4])
})
