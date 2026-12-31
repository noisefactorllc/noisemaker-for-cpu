import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = createDefaultRegistry()

function compileProgram(body) {
  const source = `search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

// All ten GAP-068 issue programs, plus out-of-range fractional ints and controls,
// verified against noisemaker 2.x at 9a33fc9c3166a80b11c34afa7aa770c02480948e.
for (const [label, body, stepIndex, parameter, expected, warning] of [
  ['octaves: false (boolean out of range)', 'noise(octaves: false).write(o0)', 0, 'octaves', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
  ['octaves: true (boolean in range)', 'noise(octaves: true).write(o0)', 0, 'octaves', 1, null],
  ['scaleX: true (boolean float in range)', 'noise(scaleX: true).write(o0)', 0, 'scaleX', 1, null],
  ['tint alpha: false (boolean float in range)', 'noise().tint(alpha: false).write(o0)', 1, 'alpha', 0, null],
  ['scaleX: oscKind.sine (enum out of range)', 'noise(scaleX: oscKind.sine).write(o0)', 0, 'scaleX', 1, "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)"],
  ['octaves: oscKind.tri (enum in range)', 'noise(octaves: oscKind.tri).write(o0)', 0, 'octaves', 1, null],
  ['octaves: midiMode.polyPressure (enum out of range)', 'noise(octaves: midiMode.polyPressure).write(o0)', 0, 'octaves', 8, "Argument out of range for 'octaves' in noise() (got 10, clamped to 8)"],
  ['scaleX: synth.noise.colorMode.rgb (registered enum in range)', 'noise(scaleX: synth.noise.colorMode.rgb).write(o0)', 0, 'scaleX', 1, null],
  ['octaves: 3.5 (fractional int in range rounds)', 'noise(octaves: 3.5).write(o0)', 0, 'octaves', 4, null],
  ['seed: 2.5 (fractional int in range rounds)', 'noise(seed: 2.5).write(o0)', 0, 'seed', 3, null],
  ['octaves: 0.5 (fractional int rounds into range)', 'noise(octaves: 0.5).write(o0)', 0, 'octaves', 1, null],
  ['octaves: 10.5 (fractional int above max rounds before clamp)', 'noise(octaves: 10.5).write(o0)', 0, 'octaves', 8, "Argument out of range for 'octaves' in noise() (got 11, clamped to 8)"],
  ['octaves: -1.5 (negative fractional int below min rounds before clamp)', 'noise(octaves: -1.5).write(o0)', 0, 'octaves', 1, "Argument out of range for 'octaves' in noise() (got -1, clamped to 1)"],
  ['control octaves: 3', 'noise(octaves: 3).write(o0)', 0, 'octaves', 3, null],
  ['control scaleX: 1.5', 'noise(scaleX: 1.5).write(o0)', 0, 'scaleX', 1.5, null],
  ['control wrap: true', 'noise(wrap: true).write(o0)', 0, 'wrap', true, null],
]) {
  test(`GAP-068: ${label} matches the authority value and S002 diagnostic`, () => {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[stepIndex].params[parameter], expected)
    assert.deepEqual(compiled.diagnostics, warning ? [{
      code: 'S002',
      severity: 'warning',
      message: warning,
    }] : [])
  })
}

test('GAP-068: booleans, member paths, and fractional ints work through bindings, pick, unary +, and standard enums', () => {
  for (const [body, parameter, expected, warning] of [
    ['let b = false\nnoise(octaves: b).write(o0)', 'octaves', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
    ['let k = oscKind.sine\nnoise(scaleX: k).write(o0)', 'scaleX', 1, "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)"],
    ['let n = synth.noise\nnoise(scaleX: n.colorMode.rgb).write(o0)', 'scaleX', 1, null],
    ['let a = oscKind.sine\nlet b = pick(a, oscKind.tri)\nnoise(scaleX: b).write(o0)', 'scaleX', 1, "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)"],
    ['noise(octaves: pick(false, true)).write(o0)', 'octaves', 1, null],
    ['noise(scaleX: pick(oscKind.sine, oscKind.tri)).write(o0)', 'scaleX', 1, null],
    ['noise(octaves: +true).write(o0)', 'octaves', 1, null],
    ['noise(octaves: +oscKind.tri).write(o0)', 'octaves', 1, null],
    ['noise(scaleX: palette.afterimage).write(o0)', 'scaleX', 3, null],
    ['noise(scaleX: audioBand.raw).write(o0)', 'scaleX', 4, null],
    ['noise(scaleX: channel.a).write(o0)', 'scaleX', 3, null],
    ['noise(scaleX: color.hsv).write(o0)', 'scaleX', 2, null],
    ['noise(scaleX: oscType.square).write(o0)', 'scaleX', 4, null],
    ['noise(10, oscKind.sine).write(o0)', 'octaves', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
    ['noise(octaves: false, octaves: 3).write(o0)', 'octaves', 3, null],
  ]) {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[0].params[parameter], expected, body)
    assert.deepEqual(compiled.diagnostics, warning ? [{
      code: 'S002',
      severity: 'warning',
      message: warning,
    }] : [], body)
  }

  const ordered = compileProgram('noise(seed: false, octaves: midiMode.polyPressure, scaleX: oscKind.sine).write(o0)')
  assert.deepEqual(ordered.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'octaves' in noise() (got 10, clamped to 8)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'seed' in noise() (got 0, clamped to 1)" },
  ])
})

test('GAP-068: quoted strings and unresolvable member paths remain refused for numeric parameters', () => {
  for (const body of [
    'noise(scaleX: "oscKind.sine").write(o0)',
    'noise(scaleX: "true").write(o0)',
    'noise(octaves: "3").write(o0)',
    'let s = "oscKind.sine"\nnoise(scaleX: s).write(o0)',
    'let s = "oscKind.sine"\nlet p = pick(s, "oscKind.tri")\nnoise(scaleX: p).write(o0)',
    'noise(scaleX: oscKind.nope).write(o0)',
    'noise(scaleX: foo.bar).write(o0)',
    'noise(scaleX: filter.palette.index.afterimage).write(o0)',
    'let m = midiMode\nnoise(octaves: m.polyPressure).write(o0)',
  ]) {
    assert.throws(() => compileProgram(body), body)
  }
})

test('GAP-068: direct EffectDefinition.normalizeArguments validation remains unchanged', () => {
  const definition = registry.resolve('noise', ['synth'])
  assert.throws(() => definition.normalizeArguments([{ name: 'octaves', value: false }]), /must be an integer/)
  assert.throws(() => definition.normalizeArguments([{ name: 'octaves', value: 3.5 }]), /must be an integer/)
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: true }]), /must be a finite number/)
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: 'oscKind.sine' }]), /must be a finite number/)
  assert.throws(() => definition.normalizeArguments([{ name: 'scaleX', value: 0 }]), /must be at least 1/)
})

test('int parameters reject NaN and Infinity fail-closed with S016', () => {
  for (const expression of ['0 / 0', '1 / 0', '-1 / 0', '5 % 0']) {
    assert.throws(
      () => compileProgram(`noise(octaves: ${expression}).write(o0)`),
      (err) => err?.code === 'S016' && /requires a finite number/.test(err.message),
      expression,
    )
  }
  // A let-bound non-finite value is unset before admission and reports `null`.
  for (const expression of ['0 / 0', '1 / 0']) {
    assert.throws(
      () => compileProgram(`let n = ${expression}\nnoise(octaves: n).write(o0)`),
      (err) => err?.code === 'S016' && /\(got null\)/.test(err.message),
      expression,
    )
  }
  // The same non-finite inputs on a float parameter warn and fall back to the default.
  for (const [expression, got] of [['0 / 0', 'NaN'], ['1 / 0', 'Infinity'], ['-1 / 0', '-Infinity']]) {
    const compiled = compileProgram(`noise(scaleX: ${expression}).write(o0)`)
    assert.equal(compiled.chains[0].steps[0].params.scaleX, 75, expression)
    assert.deepEqual(compiled.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: `Argument out of range for 'scaleX' in noise() (got ${got}, requires a finite number)`,
    }], expression)
  }
})

test('int parameters reject 2^24 and admit 2^24 - 1 before clamping', () => {
  for (const expression of ['16777216', '-16777216', '2 * 8388608', '16777215.5']) {
    assert.throws(
      () => compileProgram(`noise(octaves: ${expression}).write(o0)`),
      (err) => err?.code === 'S016' && /must round to an exact integer within/.test(err.message),
      expression,
    )
  }
  const below = compileProgram('noise(octaves: 16777215).write(o0)')
  assert.equal(below.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(below.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got 16777215, clamped to 8)",
  }])
})

test('negative zero is canonicalized for int parameters and preserved for float parameters', () => {
  for (const body of ['noise(octaves: -0).write(o0)', 'let n = -0\nnoise(octaves: n).write(o0)']) {
    const compiled = compileProgram(body)
    const value = compiled.chains[0].steps[0].params.octaves
    assert.equal(Object.is(value, -0), false, body)
    assert.equal(value, 1, body)
    assert.deepEqual(compiled.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)",
    }], body)
  }
  // filter/blur.radiusX is [0, 50]: a rounded -0 lands on the in-range edge as +0.
  const blur = compileProgram('noise().blur(radiusX: -0.5).write(o0)')
  assert.equal(Object.is(blur.chains[0].steps[1].params.radiusX, -0), false)
  assert.equal(blur.chains[0].steps[1].params.radiusX, 0)
  assert.deepEqual(blur.diagnostics, [])
  // Float parameters keep the sign of a negative zero carried through a binding.
  for (const [body, got] of [
    ['noise().tint(alpha: -0).write(o0)', '-0'],
    ['let a = -0\nnoise().tint(alpha: a).write(o0)', '-0'],
    ['let a = 0 * -1\nnoise().tint(alpha: a).write(o0)', '-0'],
  ]) {
    const compiled = compileProgram(body)
    const value = compiled.chains[0].steps[1].params.alpha
    assert.equal(Object.is(value, -0), true, `${body} (${got})`)
    assert.deepEqual(compiled.diagnostics, [], body)
  }
})

// A random call draws first and the drawn value is then coerced like a literal:
// an int rounds, then clamps, and the S002 message reports the rounded value it
// clamped, not the drawn float.
test('random calls drawn into int and float parameters clamp and warn after drawing', () => {
  const inRange = compileProgram('noise(octaves: rand(0, 20)).write(o0)')
  assert.equal(inRange.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(inRange.diagnostics, [])

  const aboveMax = compileProgram('noise(octaves: rand(20, 21)).write(o0)')
  assert.equal(aboveMax.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(aboveMax.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got 20, clamped to 8)",
  }])

  // 0.2..0.3 rounds to 0, which is below the min of 1.
  const belowMin = compileProgram('noise(octaves: rand(0.2, 0.3)).write(o0)')
  assert.equal(belowMin.chains[0].steps[0].params.octaves, 1)
  assert.deepEqual(belowMin.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)",
  }])

  const negative = compileProgram('noise(octaves: randInt(-5, -1)).write(o0)')
  assert.equal(negative.chains[0].steps[0].params.octaves, 1)
  assert.deepEqual(negative.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise() (got -1, clamped to 1)",
  }])

  // A float parameter keeps the drawn value in the message, unrounded. The drawn
  // float is a function of the seed and of this key path, so assert the message
  // shape (an unrounded, non-integer draw) rather than one pinned decimal, and
  // check a second seed draws a different value so the assertion cannot pass on a
  // hardcoded constant.
  const drawnFrom = (seed) => {
    const compiled = compileDsl(`search synth, filter, mixer\nseed ${seed}\nnoise(scaleX: rand(0, 500)).write(o0)\nrender(o0)`, registry)
    assert.equal(compiled.chains[0].steps[0].params.scaleX, 100, `seed ${seed}`)
    const [warning] = compiled.diagnostics
    assert.equal(warning.code, 'S002', `seed ${seed}`)
    const matched = /^Argument out of range for 'scaleX' in noise\(\) \(got (-?[\d.]+), clamped to 100\)$/.exec(warning.message)
    assert.ok(matched, warning.message)
    const drawn = Number(matched[1])
    assert.ok(Number.isFinite(drawn) && drawn > 100 && drawn <= 500, `unexpected draw ${matched[1]}`)
    assert.notEqual(drawn, Math.round(drawn), 'a float draw in the message must not be pre-rounded')
    return drawn
  }
  assert.notEqual(drawnFrom(3), drawnFrom(5), 'two seeds must draw different values')
})

// A non-finite literal on a scalar numeric parameter is replaced by the
// registered default with a warning. An array literal is handled before the
// parameter-type checks, so a directly authored element keeps its non-finite
// value with no warning, while the same element cloned through a let is
// normalized to null, as the authority's clone does (see the GAP-092 matrix).
//
// Known gap, deliberately pinned rather than fixed: because the array element
// is never coerced, `octaves: [1 / 0]` reaches the CPU renderer as Infinity and
// the kernel's fbm loop (`octave < octaves`) never terminates, so a render
// exhausts the heap (observed: FATAL ERROR ... JavaScript heap out of memory at
// 2x2). That is the pinned authority's value, so this port keeps it; the
// compiler-level invariants below are all this test asserts, and no rendering of
// the Infinity case is attempted here. `octaves: [0 / 0]` is benign: NaN
// compares false against the same loop bound, so the loop body never runs.
test('non-finite values are defaulted on a scalar and normalized inside an int array', () => {
  for (const [body, got, fallback, step] of [
    ['noise(scaleX: 0 / 0).write(o0)', 'NaN', 75, 0],
    ['noise(scaleX: 1 / 0).write(o0)', 'Infinity', 75, 0],
    ['noise().tint(alpha: 0 / 0).write(o0)', 'NaN', 0.5, 1],
  ]) {
    const parameter = step === 0 ? 'scaleX' : 'alpha'
    const call = step === 0 ? 'noise' : 'tint'
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[step].params[parameter], fallback, body)
    assert.deepEqual(compiled.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: `Argument out of range for '${parameter}' in ${call}() (got ${got}, requires a finite number)`,
    }], body)
  }
  // A directly authored non-finite element is passed through unchanged.
  for (const [body, expected] of [
    ['noise(octaves: [0 / 0]).write(o0)', NaN],
    ['noise(octaves: [1 / 0]).write(o0)', Infinity],
  ]) {
    const compiled = compileProgram(body)
    const value = compiled.chains[0].steps[0].params.octaves
    assert.equal(value.length, 1, body)
    assert.equal(value[0], expected, body)
    assert.deepEqual(compiled.diagnostics, [], body)
  }
  // The same element cloned through a let becomes null, still without a warning.
  for (const body of ['let a = [0 / 0]\nnoise(octaves: a).write(o0)', 'let a = [1 / 0]\nnoise(octaves: a).write(o0)']) {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.chains[0].steps[0].params.octaves, [null], body)
    assert.deepEqual(compiled.diagnostics, [], body)
  }
})

// An array literal on a scalar int parameter is passed through unchanged: it is
// not rounded, not clamped and not diagnosed.
test('array literals on a scalar int parameter bypass rounding and clamping', () => {
  for (const [body, expected] of [
    ['noise(octaves: [1, 2]).write(o0)', [1, 2]],
    ['noise(octaves: [3]).write(o0)', [3]],
    // A fractional element that an equivalent scalar would round stays intact.
    ['noise(octaves: [2.5]).write(o0)', [2.5]],
  ]) {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.chains[0].steps[0].params.octaves, expected, body)
    assert.deepEqual(compiled.diagnostics, [], body)
  }
})

// The pass-through above is observable at render time, so pin what it does
// rather than leaving it to prose. `octaves` is an int uniform but the array
// element is bound without coercion, so the value reaches the kernel unchanged:
// the fbm loop bound is that same element. Infinity therefore leaves the loop
// with no reachable exit, which is the pinned authority's behaviour and not
// fixed here.
//
// Scope note: the assertions below stop at one kernel invocation, because a
// full CpuRenderer.render() of `noise(octaves: [1 / 0])` is not assertable in
// process. Observed with a 2x2 render and seed 3 (`node --max-old-space-size=256`
// over a script calling CpuRenderer.render): the process dies with
// "FATAL ERROR: Ineffective mark-compacts near heap limit ... JavaScript heap
// out of memory" plus a core dump, never reaching the loop guard. The same 2x2
// render of `[0/0]`, `[3]` and `[2.5]` returns a finite surface, and the let
// clone `[1 / 0]` renders the zero-octave surface. Re-measured at 1x1 as well:
// exit code 134 (SIGABRT) after 3.2-4.0 s at --max-old-space-size 96 and 128,
// with no core file left in the checkout.
//
// The guard asserted below is NOT the guard the render path would hit: it lives
// in the generated legacy kernel `kernels.get('synth/noise/main')` (kernels.js,
// `$fn2_fbm`), whereas CpuRenderer resolves the canonical factory
// `synth/noise:noise` (canonical-kernels.js), whose `multires` walks
// `for (var i = 1; i <= oct; i++)` with no iteration counter at all. Bound as an
// array, `oct` coerces to Infinity there, so the loop never returns and the heap
// grows instead of throwing. Both implementations are pinned upstream, so the
// OOM is a known gap carried over from the authority, not something this port
// introduces or fixes; only the compiler-level invariants above are asserted.
// The two benign siblings are rendered at 2x2 to show they terminate: NaN
// compares false against the bound so the loop body never runs, and a `let`
// clone has already been normalized to null, which the kernel reads as 0.
test('a non-finite array element reaches the kernel uncoerced, and its benign siblings render', () => {
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const octavesUniforms = (body) => {
    const step = compileProgram(body).chains[0].steps[0]
    const { uniforms } = renderer.buildBindings(
      step.definition,
      step.params,
      [],
      null,
      new Map(),
      { width: 1, height: 1, time: 0, seed: 1, externalTextures: {} },
    )
    assert.equal(uniforms.octaves.length, 1, body)
    return uniforms
  }
  const octavesUniform = (body) => octavesUniforms(body).octaves[0]

  // The compiled value and the kernel uniform agree: no rounding, no clamping.
  assert.equal(Object.is(octavesUniform('noise(octaves: [1 / 0]).write(o0)'), Infinity), true)
  assert.equal(Number.isNaN(octavesUniform('noise(octaves: [0 / 0]).write(o0)')), true)
  assert.equal(octavesUniform('noise(octaves: [3]).write(o0)'), 3)

  // What that uncoerced Infinity does once it reaches the kernel: `fbm` counts
  // `octave < $u5_octaves`, so an infinite bound never ends the loop and the
  // kernel's own per-pixel guard aborts it. Asserting the guard keeps the pinned
  // consequence of the pass-through executable instead of leaving it as prose.
  const noiseKernel = kernels.get('synth/noise/main')
  const callNoiseKernel = (uniforms) => noiseKernel(
    {
      uniforms,
      textures: {},
      uv: new Float32Array([0.5, 0.5]),
      time: 0,
      resolution: [1, 1],
      fullResolution: [1, 1],
      tileOffset: [0, 0],
    },
    new Float32Array(4),
  )
  assert.throws(
    () => callNoiseKernel(octavesUniforms('noise(octaves: [1 / 0]).write(o0)')),
    /CSL loop iteration limit exceeded \(4096\)/,
  )
  // The NaN and integer bounds pass the same guard and return a finite colour.
  for (const body of ['noise(octaves: [0 / 0]).write(o0)', 'noise(octaves: [3]).write(o0)']) {
    const out = callNoiseKernel(octavesUniforms(body))
    assert.equal(out.every(Number.isFinite), true, body)
  }

  const renderAllFinite = (body) => {
    const result = renderer.render(`search synth\n${body}\nrender(o0)`, { width: 2, height: 2, time: 0, seed: 3 })
    assert.equal(result.surface.data.every(Number.isFinite), true, body)
    return Array.from(result.surface.data)
  }
  const nanSurface = renderAllFinite('noise(octaves: [0 / 0]).write(o0)')
  // NaN never satisfies the loop bound, so the surface is a flat, non-NaN colour.
  assert.equal(nanSurface[0], nanSurface[1])
  assert.equal(nanSurface[1], nanSurface[2])
  assert.equal(nanSurface[3], 1)
  // A let clone is normalized to null before binding, so it renders the same
  // zero-octave surface the NaN case produces.
  const cloned = renderAllFinite('let a = [1 / 0]\nnoise(octaves: a).write(o0)')
  assert.equal(cloned[0], nanSurface[0])
  assert.equal(cloned[1], nanSurface[1])
  // A real octave count is a different surface, so the equalities above are not
  // an artefact of every render returning one constant colour.
  assert.notEqual(renderAllFinite('noise(octaves: [3]).write(o0)')[0], nanSurface[0])
})

// The int boundary: a fraction is rounded half-up first, then clamped, and the
// warning fires on the rounded value leaving the range, not on the clamped result.
// 8.4 rounds to 8 (in range, quiet) and 8.5 rounds to 9 (clamped, warned), so the
// tie is where the warning starts at the top. At the bottom the min is 1: 0.5
// rounds to 1, exactly the min, and is quiet, while anything below the tie rounds
// to 0 and is warned "got 0, clamped to 1" even though the stored value (1) is in
// range. Math.round(-0.5) is -0, which is canonicalized to 0 and warned the same way.
test('an int parameter warns only when the rounded value leaves the range', () => {
  for (const [body, value, warning] of [
    ['noise(octaves: 8.4).write(o0)', 8, null],
    ['noise(octaves: 8.5).write(o0)', 8, "Argument out of range for 'octaves' in noise() (got 9, clamped to 8)"],
    ['noise(octaves: 0.5).write(o0)', 1, null],
    ['noise(octaves: 0.4999999).write(o0)', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
    ['noise(octaves: 0.4).write(o0)', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
    ['noise(octaves: -0.4).write(o0)', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
    ['noise(octaves: -0.5).write(o0)', 1, "Argument out of range for 'octaves' in noise() (got 0, clamped to 1)"],
  ]) {
    const compiled = compileProgram(body)
    assert.equal(compiled.chains[0].steps[0].params.octaves, value, body)
    assert.deepEqual(compiled.diagnostics, warning ? [{
      code: 'S002',
      severity: 'warning',
      message: warning,
    }] : [], body)
  }
})

// A colour literal is not a scalar, so an int parameter falls back to its
// default with the generic S002 message that carries no drawn value.
test('a colour literal on an int parameter falls back to the default', () => {
  const compiled = compileProgram('noise(octaves: #ff0000).write(o0)')
  assert.equal(compiled.chains[0].steps[0].params.octaves, 2)
  assert.deepEqual(compiled.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'octaves' in noise()",
  }])
})

// Warnings raised inside a chain argument are ordered by the consuming
// effect's parameter order, ahead of the consumer's own later parameters.
test('warnings from a chain argument are ordered by the consumer parameter order', () => {
  const compiled = compileProgram('noise().blendMode(blendTex: noise(octaves: 100), mode: noise()).write(o0)')
  assert.deepEqual(compiled.diagnostics.map((diagnostic) => diagnostic.message), [
    "Argument out of range for 'octaves' in noise() (got 100, clamped to 8)",
    "Argument out of range for 'mode' in blendMode()",
  ])
})
