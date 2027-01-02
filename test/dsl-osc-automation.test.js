import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { compileCsl } from '../src/csl/compiler.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { evaluateAutomation, isAutomationValue, resolveAutomationUniform } from '../src/runtime/automation.js'

function invalidTypeMessage(label) {
  const base = 'osc() type must resolve to a supported enum value'
  if (!label) return base
  const choices = ['linear', 'zzz'].includes(label)
    ? '. Valid values: sine, tri, saw, sawInv, square, noise, noise1d, noise2d' : ''
  return `${base}: '${label}'${choices}`
}

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// The fixture's expected values were captured from the pinned upstream tree's own
// automation evaluator (Pipeline.prototype.resolveUniformValue) at the recorded
// sourceRevision; the env-gated test below re-proves them against a live tree.
const fixture = JSON.parse(await readFile(new URL('./fixtures/osc-automation-golden.json', import.meta.url), 'utf8'))

function portValue(config, time, spec) {
  return resolveAutomationUniform(JSON.parse(JSON.stringify(config)), time, spec === undefined ? undefined : JSON.parse(JSON.stringify(spec)))
}

test('osc automation evaluation matches the upstream oracle captured at the pinned revision', () => {
  assert.equal(fixture.cases.length > 0, true)
  for (const { label, time, specIndex, config, expected } of fixture.cases) {
    const spec = [undefined, { min: 0, max: 1 }, { min: -2, max: 3 }, { type: 'int' }, { type: 'int', min: 1, max: 5 }][specIndex]
    assert.equal(portValue(config, time, spec), expected, `${label} t=${time} spec=${specIndex}`)
  }
})

test('every noise2d (kind 6) case from the upstream range is covered', () => {
  const labels = new Set(fixture.cases.filter((entry) => entry.config.oscType === 6).map((entry) => entry.label))
  for (const suffix of ['defaults', 'range', 'speed2.5', 'offset0.3', 'seed42', 'fm-speed', 'nested-min', 'negative-speed']) {
    assert.equal(labels.has(`kind6-${suffix}`), true, `missing kind6-${suffix}`)
  }
})

test('osc automation re-proves against the live pinned upstream tree when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const upstream = await import(pathToFileURL(resolve(process.env.NM_REFERENCE_ROOT, 'shaders', 'src', 'runtime', 'pipeline.js')).href)
  const resolveUniformValue = upstream.Pipeline.prototype.resolveUniformValue
  for (const { config, time, specIndex } of fixture.cases) {
    const spec = [undefined, { min: 0, max: 1 }, { min: -2, max: 3 }, { type: 'int' }, { type: 'int', min: 1, max: 5 }][specIndex]
    const expected = resolveUniformValue.call({ externalState: null }, JSON.parse(JSON.stringify(config)), time, spec === undefined ? undefined : JSON.parse(JSON.stringify(spec)))
    assert.equal(portValue(config, time, spec), expected, `live oracle mismatch t=${time} spec=${specIndex}`)
  }
})

test('evaluateAutomation keeps the 0..1 oscillator contract and depth guard', () => {
  const sine = { type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
  assert.ok(Math.abs(evaluateAutomation(sine, 0.25) - 0.5) < 1e-12)
  assert.equal(evaluateAutomation(sine, 0), 0)
  assert.ok(Math.abs(evaluateAutomation(sine, 1)) < 1e-12)
  assert.equal(isAutomationValue(sine), true)
  assert.equal(isAutomationValue({ type: 'Midi' }), false)
  assert.equal(isAutomationValue({ type: 'Audio' }), false)
  assert.equal(isAutomationValue({ type: 'Surface' }), false)
  // Depth > 8 collapses nested fields to the range-scaled zero, as upstream's
  // evaluator does; the top-level oscillator still evaluates deterministically.
  let deep = sine
  for (let i = 0; i < 10; i++) deep = { type: 'Oscillator', oscType: 0, min: deep, max: 1, speed: 1, offset: 0, seed: 1 }
  const deepValue = evaluateAutomation(deep, 0.5)
  assert.ok(Number.isFinite(deepValue) && deepValue >= 0 && deepValue <= 1)
})

// Every oscillator kind is a loop: its value depends only on time modulo the
// period implied by `speed`, and the closed-form/quadrature integrals that
// resolve a modulated rate must not drift away from the peak-to-peak window
// across the whole upstream kind range. Both properties are what let a render
// seek to any frame and stay byte-stable, so they are pinned here rather than
// left to the sampled oracle.
test('every oscillator kind stays inside its declared window and loops on its period', () => {
  for (let oscType = 0; oscType <= 6; oscType++) {
    for (const speed of [1, 2, -1, 0.5]) {
      const config = { type: 'Oscillator', oscType, min: 0, max: 1, speed, offset: 0, seed: 1 }
      // Kinds 0..5 are waves at `speed` cycles per unit time. Kind 6 (noise2d)
      // wraps speed *inside* the loop, so its period is 1 regardless of speed --
      // sampling it at 1/|speed| is exactly the seek that must not drift.
      const period = oscType === 6 ? 1 : Math.abs(1 / speed)
      for (const time of [0, 0.13, 0.5, 0.77]) {
        assert.ok(Number.isFinite(evaluateAutomation(config, time)), `kind ${oscType} finite at ${time}`)
        assert.ok(
          Math.abs(evaluateAutomation(config, time) - evaluateAutomation(config, time + period)) < 1e-9,
          `kind ${oscType} speed ${speed} repeats after period ${period} at time ${time}`,
        )
      }
    }
    // A non-unit window and an offset must scale and shift the same 0..1 wave
    // without leaving it: the value is a map of the raw oscillator, not a clamp.
    for (const seed of [1, 16, 9999]) {
      for (const time of [0, 0.25, 0.5, 0.999999, 1]) {
        const value = evaluateAutomation(
          { type: 'Oscillator', oscType, min: -2, max: 3, speed: 2.5, offset: 0.3, seed }, time)
        assert.ok(value >= -2 - 1e-12 && value <= 3 + 1e-12, `kind ${oscType} seed ${seed} inside -2..3 at ${time}`)
      }
    }
  }
})

// The depth guard collapses a nest that is too deep or self-referential to the
// range floor, so an unresolvable graph still yields a value the consumer's
// window admits instead of NaN or a number outside it. A cycle reaches the
// same floor because the stack guard refuses to re-enter the same config.
test('a self-referential or over-deep graph collapses to the range floor', () => {
  const oscill = (extra) => ({ type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1, ...extra })
  const cyclic = oscill({})
  cyclic.speed = cyclic
  assert.equal(evaluateAutomation(cyclic, 0.5, { min: 0.25, max: 0.75 }), 0.25)
  let deep = oscill({})
  for (let i = 0; i < 9; i++) deep = oscill({ speed: deep })
  const value = evaluateAutomation(deep, 0.5, { min: 0.25, max: 0.75 })
  assert.ok(Number.isFinite(value) && value >= 0.25 && value <= 0.75, `deep value ${value} stays in the window`)
})

// A rate modulator pinned to a constant rate must reproduce the literal-rate
// closed form: `osc(speed: osc(kind, 0.525, 0.525))` resolves the inner value to
// unit 0.525, which the speed window maps back to exactly 1. The quadrature path
// therefore has to agree with the closed form it is a generalization of, to
// within quadrature error (observably 5.7e-15), across every exactly-integrable
// kind, rate and offset. The depth guard's own boundary is pinned too: depth 8
// still evaluates, depth 9 collapses to the range floor.
test('a constant rate modulator reproduces the literal-rate closed form', () => {
  const osc = (extra) => ({ type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1, ...extra })
  // Inverse of AUTOMATION_FIELD_RANGES.oscillatorSpeed (-20..20).
  const unitFor = (rate) => (rate + 20) / 40
  let worst = 0
  for (const kind of [0, 1, 2, 3, 4]) {
    for (const rate of [1, 2, -3, 0.5, 7.25]) {
      for (const offset of [0, 0.3]) {
        const viaLiteral = osc({ oscType: kind, speed: rate, offset })
        const viaModulator = osc({ oscType: kind, offset, speed: osc({ oscType: 2, min: unitFor(rate), max: unitFor(rate) }) })
        for (const time of [0, 0.09, 0.25, 0.5, 0.77, 1]) {
          worst = Math.max(worst, Math.abs(evaluateAutomation(viaModulator, time) - evaluateAutomation(viaLiteral, time)))
        }
      }
    }
  }
  assert.ok(worst < 1e-12, `constant-rate modulation tracks the closed form (worst drift ${worst})`)
  // The depth guard admits depth 8 and collapses depth 9 to the range floor.
  const window = { min: 0.25, max: 0.75 }
  assert.notEqual(evaluateAutomation(osc({}), 0.5, window, 8), 0.25)
  assert.equal(evaluateAutomation(osc({}), 0.5, window, 9), 0.25)
})

// An integer uniform is exact by contract: a value that cannot be represented
// exactly in 32-bit float range is refused, never rounded into a neighbouring
// integer. The boundary is |n| < 2^24 in both directions, ties round toward
// +Infinity, and the resolved value is clamped to the consumer's own window.
test('int automation refuses the precision boundary and rounds exactly inside it', () => {
  const at = (value) => resolveAutomationUniform(
    { type: 'Oscillator', oscType: 0, min: value, max: value, speed: 1, offset: 0, seed: 1 }, 0.25, { type: 'int' })
  assert.throws(() => at(2 ** 24), RangeError, 'the limit itself is out of precision')
  assert.throws(() => at(-(2 ** 24)), RangeError, 'the negative limit is out of precision')
  assert.throws(() => at(2 ** 24 - 0.4), RangeError, 'a value rounding onto the limit is refused too')
  assert.equal(at(2 ** 24 - 1), 2 ** 24 - 1)
  // Ties round toward +Infinity, and -0 is canonicalized to +0 so the uniform
  // never carries a negative zero into a shader comparison.
  assert.equal(at(2.5), 3)
  assert.equal(at(-1.5), -1)
  const zero = resolveAutomationUniform(
    { type: 'Oscillator', oscType: 0, min: -0.4, max: -0.4, speed: 1, offset: 0, seed: 1 }, 0.25, { type: 'int' })
  assert.equal(Object.is(zero, -0), false)
  const clamped = resolveAutomationUniform(
    { type: 'Oscillator', oscType: 0, min: 300, max: 300, speed: 1, offset: 0, seed: 1 }, 0.25, { type: 'int', min: 0, max: 255 })
  assert.equal(clamped, 255)
})

// A non-finite frame time cannot produce an exact integer, so the integer path
// reports it instead of binding NaN (or a rounded guess) to the uniform. The
// renderer already rejects a non-finite `time`; this pins the module contract
// the renderer relies on when it is used directly.
test('a non-finite time is refused for an integer uniform rather than bound as NaN', () => {
  const config = { type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }
  for (const time of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => resolveAutomationUniform(config, time, { type: 'int' }), RangeError, `int at time ${time}`)
  }
})

function automationFixture() {
  const definitions = [
    new EffectDefinition({
      namespace: 'synth', func: 'solid', kind: 'generator',
      params: { color: { type: 'color', default: [0.5, 0.5, 0.5] }, alpha: { type: 'float', default: 1 } },
      passes: [{ kernel: 'solid' }],
    }),
    new EffectDefinition({
      namespace: 'filter', func: 'lift', kind: 'filter',
      params: { amount: { type: 'float', default: 0.1, min: 0, max: 1 } },
      passes: [{ kernel: 'lift' }],
    }),
    new EffectDefinition({
      namespace: 'filter', func: 'step', kind: 'filter',
      params: { mode: { type: 'int', default: 0, choices: { off: 0, on: 1 } } },
      passes: [{ kernel: 'step' }],
    }),
  ]
  const registry = new EffectRegistry(definitions)
  const kernels = new Map([
    ['solid', compileCsl('uniform vec3 color; uniform float alpha; vec4 main() { return vec4(color * alpha, alpha); }')],
    ['lift', compileCsl('uniform sampler2D inputTex; uniform float amount; vec4 main() { vec4 c = texture(inputTex, uv); return vec4(c.rgb + amount, c.a); }')],
    ['step', compileCsl('uniform sampler2D inputTex; uniform int mode; vec4 main() { vec4 c = texture(inputTex, uv); return vec4(vec3(float(mode) * 0.25) + c.rgb * 0.5, 1.0); }')],
  ])
  return new CpuRenderer({ registry, kernels, tileRows: 2 })
}

test('an osc() parameter renders byte-identically to its resolved numeric value', () => {
  const renderer = automationFixture()
  const time = 0.25
  const animated = renderer.render('search synth, filter\nsolid().lift(amount: osc(type: sine, min: 0.1, max: 0.4)).write(o0)\nrender(o0)', { width: 3, height: 2, time })
  const expectedValue = evaluateAutomation(
    { type: 'Oscillator', oscType: 0, min: 0.1, max: 0.4, speed: 1, offset: 0, seed: 1 }, time)
  const numeric = renderer.render(`search synth, filter\nsolid().lift(amount: ${expectedValue}).write(o0)\nrender(o0)`, { width: 3, height: 2, time })
  assert.deepEqual(animated.toRgba8(), numeric.toRgba8())
})

test('an osc() value survives compile unchanged and animates across time', () => {
  const renderer = automationFixture()
  const source = 'search synth, filter\nsolid().lift(amount: osc(type: tri)).write(o0)\nrender(o0)'
  const early = renderer.render(source, { width: 2, height: 1, time: 0.1 })
  const mid = renderer.render(source, { width: 2, height: 1, time: 0.5 })
  assert.notDeepEqual(early.toRgba8(), mid.toRgba8())
})

test('int choices params round the resolved automation value (conditional selector contract)', () => {
  const renderer = automationFixture()
  // The conditional int selector receives Math.round of the resolved automation
  // value (upstream resolveUniformValue's spec.type === 'int' contract); a
  // fractional value leaking into the integer uniform would render differently.
  const time = 0.25
  const raw = evaluateAutomation({ type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1 }, time)
  const result = renderer.render('search synth, filter\nsolid().step(mode: osc(type: sine)).write(o0)\nrender(o0)', { width: 2, height: 1, time })
  const numeric = renderer.render(`search synth, filter\nsolid().step(mode: ${Math.round(raw)}).write(o0)\nrender(o0)`, { width: 2, height: 1, time })
  assert.deepEqual(result.toRgba8(), numeric.toRgba8())
  // And the rounded selection is observable: mode 0 and mode 1 render differently.
  assert.notDeepEqual(
    renderer.render('search synth, filter\nsolid().step(mode: 0).write(o0)\nrender(o0)', { width: 2, height: 1, time }).toRgba8(),
    renderer.render('search synth, filter\nsolid().step(mode: 1).write(o0)\nrender(o0)', { width: 2, height: 1, time }).toRgba8())
})

test('osc() compile errors and fallbacks mirror the upstream contract', () => {
  const renderer = automationFixture()
  const pixels = (source) => renderer.render(source, { width: 1, height: 1 }).toRgba8()
  // An osc() whose first positional is not an oscKind member is not an oscillator
  // upstream: the parameter takes its default.
  const liftDefault = pixels('search synth, filter\nsolid().lift().write(o0)\nrender(o0)')
  assert.deepEqual(pixels('search synth, filter\nsolid().lift(amount: osc(wobble)).write(o0)\nrender(o0)'), liftDefault)
  assert.deepEqual(pixels('search synth, filter\nsolid().lift(amount: osc(7)).write(o0)\nrender(o0)'), liftDefault)
  assert.throws(() => renderer.render('search synth, filter\nsolid().lift(amount: osc(type: sine, phase: 1)).write(o0)\nrender(o0)', { width: 1, height: 1 }), /unknown parameter 'phase'/)
  assert.throws(() => renderer.render('search synth, filter\nsolid().lift(amount: osc(type: sine, min: [1, 2])).write(o0)\nrender(o0)', { width: 1, height: 1 }), /min must be a number/)
  assert.deepEqual(pixels('search synth\nsolid(color: osc(sine)).write(o0)\nrender(o0)'), pixels('search synth\nsolid().write(o0)\nrender(o0)'))
})

test('osc() nesting beyond the upstream depth limit is rejected at compile time', () => {
  const renderer = automationFixture()
  let nested = 'osc(type: sine)'
  for (let i = 0; i < 9; i++) nested = `osc(type: sine, min: ${nested})`
  assert.throws(
    () => renderer.render(`search synth, filter\nsolid().lift(amount: ${nested}).write(o0)\nrender(o0)`, { width: 1, height: 1 }),
    /Automation nesting exceeds the maximum depth of 8/,
  )
})

test('a binding can hold an osc() value for reuse across steps', () => {
  const renderer = automationFixture()
  const time = 0.25
  const bound = renderer.render('search synth, filter\nlet wobble = osc(type: sine, min: 0.1, max: 0.4)\nsolid().lift(amount: wobble).write(o0)\nrender(o0)', { width: 3, height: 2, time })
  const expectedValue = evaluateAutomation(
    { type: 'Oscillator', oscType: 0, min: 0.1, max: 0.4, speed: 1, offset: 0, seed: 1 }, time)
  const numeric = renderer.render(`search synth, filter\nsolid().lift(amount: ${expectedValue}).write(o0)\nrender(o0)`, { width: 3, height: 2, time })
  assert.deepEqual(bound.toRgba8(), numeric.toRgba8())
})

test('osc() resolves oscType.* enum paths directly and via let, and drops excess positionals', async () => {
  const { compileDsl } = await import('../src/dsl/compiler.js')
  const { createDefaultRegistry } = await import('../src/effects/catalog.js')
  const registry = createDefaultRegistry()

  const expectedTypes = [
    ['sine', 0],
    ['linear', 1],
    ['sawtooth', 2],
    ['sawtoothInv', 3],
    ['square', 4],
    ['noise1d', 5],
    ['noise2d', 6],
  ]
  for (const [name, kind] of expectedTypes) {
    const direct = compileDsl(`search synth\nnoise(scaleX: osc(type: oscType.${name}, min: 0.2, max: 0.8)).write(o0)\nrender(o0)`, registry)
    assert.equal(direct.chains[0].steps[0].params.scaleX.oscType, kind, `direct oscType.${name}`)
    assert.deepEqual(direct.diagnostics, [], `direct oscType.${name} diagnostics`)

    const viaLet = compileDsl(`search synth\nlet k = oscType.${name}\nnoise(scaleX: osc(type: k)).write(o0)\nrender(o0)`, registry)
    assert.equal(viaLet.chains[0].steps[0].params.scaleX.oscType, kind, `let oscType.${name}`)
    assert.deepEqual(viaLet.diagnostics, [], `let oscType.${name} diagnostics`)

    const chainedLet = compileDsl(`search synth\nlet k1 = oscType.${name}\nlet k2 = k1\nnoise(scaleX: osc(type: k2)).write(o0)\nrender(o0)`, registry)
    assert.equal(chainedLet.chains[0].steps[0].params.scaleX.oscType, kind, `chained let oscType.${name}`)
    assert.deepEqual(chainedLet.diagnostics, [], `chained let oscType.${name} diagnostics`)
  }

  // An unknown oscType member and a bare oscType-only name fall back to oscType 0 with S002
  for (const [type, label] of [['oscType.bogus', 'oscType.bogus'], ['linear', 'linear']]) {
    const fallback = compileDsl(`search synth\nnoise(scaleX: osc(type: ${type})).write(o0)\nrender(o0)`, registry)
    assert.equal(fallback.chains[0].steps[0].params.scaleX.oscType, 0, type)
    assert.deepEqual(fallback.diagnostics, [{ code: 'S002', severity: 'warning', message: invalidTypeMessage(label) }], type)
  }

  const bare = compileDsl('search synth\nnoise(scaleX: osc(sine, 0, 1, 1, 0, 1, 999)).write(o0)\nrender(o0)', registry)
  assert.equal(bare.chains[0].steps[0].params.scaleX.oscType, 0)
  assert.deepEqual(bare.diagnostics, [])

  const dropped = compileDsl('search synth\nnoise(scaleX: osc(sine, 0, 1, 1, 0, 1, speed: 2)).write(o0)\nrender(o0)', registry)
  assert.equal(dropped.chains[0].steps[0].params.scaleX.speed, 2)
  assert.equal(dropped.chains[0].steps[0].params.scaleX.offset, 1)
  assert.equal(dropped.chains[0].steps[0].params.scaleX.seed, 0)
  assert.deepEqual(dropped.diagnostics, [])

  const exactMixed = compileDsl('search synth\nnoise(scaleX: osc(type: oscType.linear, 0.2, 0.8, 2, 0.1, 7)).write(o0)\nrender(o0)', registry)
  assert.equal(exactMixed.chains[0].steps[0].params.scaleX.oscType, 1)
  assert.equal(exactMixed.chains[0].steps[0].params.scaleX.seed, 7)
  assert.deepEqual(exactMixed.diagnostics, [])
})

test('osc() follows the authority for excess positionals, calls that are not oscillators and unresolved types', async () => {
  const { compileDsl } = await import('../src/dsl/compiler.js')
  const { createDefaultRegistry } = await import('../src/effects/catalog.js')
  const registry = createDefaultRegistry()
  const compile = (body) => compileDsl(`search synth, filter, mixer\n${body}\nrender(o0)`, registry)
  const param = (program, func, name) => program.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.func === func).params[name]
  const oscillator = (value) => {
    const { type, oscType, min, max, speed, offset, seed } = value
    return { type, oscType, min, max, speed, offset, seed }
  }
  const osc = (fields = {}) => ({ type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1, ...fields })
  const outOfRange = (name, func) => ({ code: 'S002', severity: 'warning', message: `Argument out of range for '${name}' in ${func}()` })
  const unresolvedType = (label) => ({
    code: 'S002',
    severity: 'warning',
    message: invalidTypeMessage(label),
  })

  // The authority's parser fills the six slots and drops every further positional, with no diagnostic.
  for (const [call, fields] of [
    ['osc(oscKind.sine, 0, 1, 1, 0, 1, 999)', {}],
    ['osc(sine, 0, 1, 1, 0, 1, 999)', {}],
    ['osc(tri)', { oscType: 1 }],
    ['osc(oscKind.sine, 0, 1, 1, 0, 1, 999, 5)', {}],
    ['osc(oscKind.sine, 0, 1, 1, 0, 1, unknownVar)', {}],
    ['osc(type: oscKind.sine, 0, 1, 1, 0, 1, 999)', {}],
    ['osc(type: oscType.linear, 0, 1, 1, 0, 1, 7)', { oscType: 1 }],
    ['osc(oscKind.tri, 0.2, 0.8, 2, 0.1, 3, 99)', { oscType: 1, min: 0.2, max: 0.8, speed: 2, offset: 0.1, seed: 3 }],
    ['osc(sine, 0, 1, 1, 0, 1, speed: 2)', { speed: 2, offset: 1, seed: 0 }],
  ]) {
    const program = compile(`noise(scaleX: ${call}).write(o0)`)
    assert.deepEqual(oscillator(param(program, 'noise', 'scaleX')), osc(fields), call)
    assert.deepEqual(program.diagnostics, [], call)
  }

  // An osc() call with no type keyword, no oscKind member first, and keywords other than
  // the oscillator's own is not an oscillator: the parameter takes its default with S002.
  const defaults = compile('noise().write(o0)')
  for (const body of [
    'noise(scaleX: osc(wobble, 0, 1, 1, 0, 1, 999)).write(o0)',
    'noise(scaleX: osc(wobble, 0, 1, 1, 0, 1)).write(o0)',
    'noise(scaleX: osc(oscType.linear, 2, 8)).write(o0)',
    'noise(scaleX: osc(wobble)).write(o0)',
    'noise(scaleX: osc(1, 0, 1)).write(o0)',
    'noise(scaleX: osc(wobble, foo: 1)).write(o0)',
    'noise(scaleX: osc(wobble, unknownVar)).write(o0)',
    'let k = oscKind.sine\nnoise(scaleX: osc(k, 0, 1)).write(o0)',
    'let o = osc(wobble, 0, 1)\nnoise(scaleX: o).write(o0)',
  ]) {
    const program = compile(body)
    assert.equal(param(program, 'noise', 'scaleX'), param(defaults, 'noise', 'scaleX'), body)
    assert.deepEqual(program.diagnostics, [outOfRange('scaleX', 'noise')], body)
  }

  for (const [body, func, name, fallback] of [
    ['noise(octaves: osc(wobble, 0, 1)).write(o0)', 'noise', 'octaves', defaults],
    ['noise(seed: osc(wobble, 0, 1)).write(o0)', 'noise', 'seed', defaults],
    ['noise(wrap: osc(wobble)).write(o0)', 'noise', 'wrap', defaults],
    ['noise(colorMode: osc(wobble)).write(o0)', 'noise', 'colorMode', defaults],
    ['solid(color: osc(wobble)).write(o0)', 'solid', 'color', compile('solid().write(o0)')],
    ['noise().tint(color: osc(wobble)).write(o0)', 'tint', 'color', compile('noise().tint().write(o0)')],
    ['media(imageSize: osc(wobble)).write(o0)', 'media', 'imageSize', compile('media().write(o0)')],
  ]) {
    const program = compile(body)
    assert.deepEqual(param(program, func, name), param(fallback, func, name), body)
    assert.deepEqual(program.diagnostics, [outOfRange(name, func)], body)
  }

  // The current enum rejects an oscillator. Edition 1 kept the default.
  assert.throws(
    () => compile('noise().palette(index: osc(sine)).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": Invalid enum value for 'index' in palette()"),
  )
  const paletteFallback = compile('shaders 1\nnoise().palette(index: osc(sine)).write(o0)')
  assert.equal(param(paletteFallback, 'palette', 'index'), param(compile('shaders 1\nnoise().palette().write(o0)'), 'palette', 'index'))
  assert.deepEqual(paletteFallback.diagnostics, [])
  assert.throws(() => compile('noise().text(text: osc(sine)).write(o0)'),
    { code: 'S001', message: /requires a quoted string literal, got Oscillator$/ })
  assert.throws(() => compile('noise(scaleX: osc(sine, foo: 1)).write(o0)'), /unknown parameter 'foo'/)
  assert.equal(param(compile('let o = osc(tri)\nnoise(scaleX: o).write(o0)'), 'noise', 'scaleX').oscType, 1)
  assert.throws(
    () => compile('noise().text(text: osc(wobble)).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String parameter 'text' requires a quoted string literal, got Call"),
  )

  // Diagnostics follow parameter definition order regardless of argument write order.
  const orderedA = compile('noise(scaleX: osc(wobble, 0, 1), octaves: osc(wobble)).write(o0)')
  const orderedB = compile('noise(octaves: osc(wobble), scaleX: osc(wobble, 0, 1)).write(o0)')
  assert.deepEqual(orderedA.diagnostics, [outOfRange('octaves', 'noise'), outOfRange('scaleX', 'noise')])
  assert.deepEqual(orderedB.diagnostics, [outOfRange('octaves', 'noise'), outOfRange('scaleX', 'noise')])

  for (const [call, fields] of [['osc(sine, min: 0.2)', { min: 0.2 }], ['osc(min: 0.2)', { min: 0.2 }], ['osc()', {}]]) {
    const program = compile(`noise(scaleX: ${call}).write(o0)`)
    assert.deepEqual(oscillator(param(program, 'noise', 'scaleX')), osc(fields), call)
    assert.deepEqual(program.diagnostics, [], call)
  }

  // A type that names no kind from 0 to 6 falls back to 0 with S002.
  for (const [type, label] of [
    ['oscType.nope', 'oscType.nope'],
    ['oscKind.nope', 'oscKind.nope'],
    ['foo.bar', 'foo.bar'],
    ['oscKind.sine.x', 'oscKind.sine.x'],
    ['zzz', 'zzz'],
    ['linear', 'linear'],
    ['9', '9'],
    ['2.5', '2.5'],
    ['-1', '-1'],
    ['true', 'true'],
    ['false', '[Boolean]'],
    ['midiMode.polyPressure', 'midiMode.polyPressure'],
    ['1 + 9', '10'],
    ['[1, 2]', '[ArrayLiteral]'],
    ['vec3(1, 2, 3)', 'vec3'],
    ['#ff0000', '1,0,0,1'],
    ['osc(type: sine)', '[Oscillator]'],
    ['osc(wobble)', null],
  ]) {
    const program = compile(`noise(scaleX: osc(type: ${type})).write(o0)`)
    assert.deepEqual(oscillator(param(program, 'noise', 'scaleX')), osc(), type)
    assert.deepEqual(program.diagnostics, [unresolvedType(label)], type)
  }

  const letOscType = compile('let o = osc(type: sine)\nnoise(scaleX: osc(type: o)).write(o0)')
  assert.deepEqual(oscillator(param(letOscType, 'noise', 'scaleX')), osc())
  assert.deepEqual(letOscType.diagnostics, [unresolvedType('[Oscillator]')])

  const positionalNope = compile('noise(scaleX: osc(oscKind.nope, 0, 1)).write(o0)')
  assert.deepEqual(oscillator(param(positionalNope, 'noise', 'scaleX')), osc())
  assert.deepEqual(positionalNope.diagnostics, [unresolvedType('oscKind.nope')])

  for (const [type, oscType] of [
    ['synth.noise.colorMode.rgb', 1],
    ['palette.fiveG', 2],
    ['tri', 1],
    ['sine', 0],
    ['0', 0],
  ]) {
    const program = compile(`noise(scaleX: osc(type: ${type})).write(o0)`)
    assert.deepEqual(oscillator(param(program, 'noise', 'scaleX')), osc({ oscType }), type)
    assert.deepEqual(program.diagnostics, [], type)
  }

  assert.throws(
    () => compile('noise(scaleX: osc(type: "sine")).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for osc() type: 'sine'"),
  )
  assert.throws(
    () => compile('let s = "sine"\nnoise(scaleX: osc(type: s)).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for osc() type: 'sine'"),
  )
  assert.throws(
    () => compile('noise(scaleX: osc(type: "")).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for osc() type: '[String]'"),
  )
  for (const body of [
    'noise(scaleX: osc(type: "type")).write(o0)',
    'noise(scaleX: osc(type: "String")).write(o0)',
    'noise(scaleX: osc(type: "literal")).write(o0)',
    'let s = "type"\nnoise(scaleX: osc(type: s)).write(o0)',
  ]) {
    assert.throws(
      () => compile(body),
      (error) => error.code === 'S001' && error.message.endsWith(': String literal not allowed for osc() type'),
      body,
    )
  }
  assert.throws(
    () => compile('noise(scaleX: osc(oscKind.sine, foo: 1)).write(o0)'),
    /unknown parameter 'foo'/,
  )
})


test('osc() preserves 2.x seeded draw counts and pick() fallback for excess positionals, non-oscillators and unresolved types', async () => {
  const { compileDsl } = await import('../src/dsl/compiler.js')
  const { createDefaultRegistry } = await import('../src/effects/catalog.js')
  const registry = createDefaultRegistry()
  const compile = (body, onDraw) => compileDsl(`search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`, registry, onDraw ? { onDraw } : {})
  const drawCount = (body) => {
    let count = 0
    compile(body, () => { count += 1 })
    return count
  }
  const param = (program, func, name) => program.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.func === func).params[name]
  const oscillator = (value) => {
    const { type, oscType, min, max, speed, offset, seed } = value
    return { type, oscType, min, max, speed, offset, seed }
  }
  const osc = (fields = {}) => ({ type: 'Oscillator', oscType: 0, min: 0, max: 1, speed: 1, offset: 0, seed: 1, ...fields })
  const outOfRange = (name, func) => ({ code: 'S002', severity: 'warning', message: `Argument out of range for '${name}' in ${func}()` })
  const unresolvedType = (label) => ({ code: 'S002', severity: 'warning', message: invalidTypeMessage(label) })

  // The authority's parser fills the six slots and drops every further positional, with no diagnostic.
  for (const [call, fields] of [
    ['osc(oscKind.sine, 0, 1, 1, 0, 1, 999)', {}],
    ['osc(sine, 0, 1, 1, 0, 1, 999)', {}],
    ['osc(tri)', { oscType: 1 }],
    ['osc(oscKind.sine, 0, 1, 1, 0, 1, 999, 5)', {}],
    ['osc(type: oscKind.sine, 0, 1, 1, 0, 1, 999)', {}],
    ['osc(type: oscType.linear, 0, 1, 1, 0, 1, 7)', { oscType: 1 }],
    ['osc(oscKind.tri, 0.2, 0.8, 2, 0.1, 3, 99)', { oscType: 1, min: 0.2, max: 0.8, speed: 2, offset: 0.1, seed: 3 }],
    ['osc(sine, 0, 1, 1, 0, 1, speed: 2)', { speed: 2, offset: 1, seed: 0 }],
  ]) {
    const program = compile(`noise(scaleX: ${call}).write(o0)`)
    assert.deepEqual(oscillator(param(program, 'noise', 'scaleX')), osc(fields), call)
    assert.deepEqual(program.diagnostics, [], call)
  }
  assert.equal(
    drawCount('noise(scaleX: osc(oscKind.sine, 0, 1, 1, 0, 1, rand(0, 1))).write(o0)'),
    drawCount('noise(scaleX: osc(oscKind.sine, 0, 1, 1, 0, 1)).write(o0)'),
  )

  // An osc() call with no type keyword, no oscKind member first, and keywords other than
  // the oscillator's own is not an oscillator: the parameter takes its default with S002.
  const defaults = compile('noise().write(o0)')
  for (const body of [
    'noise(scaleX: osc(wobble, 0, 1, 1, 0, 1, 999)).write(o0)',
    'noise(scaleX: osc(wobble, 0, 1, 1, 0, 1)).write(o0)',
    'noise(scaleX: osc(oscType.linear, 2, 8)).write(o0)',
    'noise(scaleX: osc(wobble)).write(o0)',
    'noise(scaleX: osc(1, 0, 1)).write(o0)',
    'noise(scaleX: osc(wobble, foo: 1)).write(o0)',
    'noise(scaleX: osc(wobble, rand(0, 1))).write(o0)',
    'let k = oscKind.sine\nnoise(scaleX: osc(k, 0, 1)).write(o0)',
    'let o = osc(wobble, 0, 1)\nnoise(scaleX: o).write(o0)',
  ]) {
    const program = compile(body)
    assert.equal(param(program, 'noise', 'scaleX'), param(defaults, 'noise', 'scaleX'), body)
    assert.deepEqual(program.diagnostics, [outOfRange('scaleX', 'noise')], body)
  }
  assert.equal(drawCount('noise(scaleX: osc(wobble, rand(0, 1))).write(o0)'), drawCount('noise(scaleX: osc(wobble)).write(o0)'))
  assert.equal(drawCount('noise(scaleX: osc(sine, rand(0, 1))).write(o0)'), 1 + drawCount('noise(scaleX: osc(tri)).write(o0)'))
  for (const [body, func, name, fallback] of [
    ['noise(octaves: osc(wobble, 0, 1)).write(o0)', 'noise', 'octaves', defaults],
    // The declared default, not the seed drawn when seed is left out.
    ['noise(seed: osc(wobble, 0, 1)).write(o0)', 'noise', 'seed', { chains: [{ steps: [{ definition: { func: 'noise' }, params: { seed: 1 } }] }] }],
    ['noise(wrap: osc(wobble)).write(o0)', 'noise', 'wrap', defaults],
    ['solid(color: osc(wobble)).write(o0)', 'solid', 'color', compile('solid().write(o0)')],
    ['noise().tint(color: osc(wobble)).write(o0)', 'tint', 'color', compile('noise().tint().write(o0)')],
    ['media(imageSize: osc(wobble)).write(o0)', 'media', 'imageSize', compile('media().write(o0)')],
  ]) {
    const program = compile(body)
    assert.deepEqual(param(program, func, name), param(fallback, func, name), body)
    assert.deepEqual(program.diagnostics, [outOfRange(name, func)], body)
  }
  for (const [call, fields] of [['osc(sine, min: 0.2)', { min: 0.2 }], ['osc(min: 0.2)', { min: 0.2 }], ['osc()', {}]]) {
    const program = compile(`noise(scaleX: ${call}).write(o0)`)
    assert.deepEqual(oscillator(param(program, 'noise', 'scaleX')), osc(fields), call)
    assert.deepEqual(program.diagnostics, [], call)
  }

  // A type that names no kind from 0 to 6 falls back to 0 with S002.
  for (const [type, label] of [
    ['oscType.nope', 'oscType.nope'],
    ['oscKind.nope', 'oscKind.nope'],
    ['foo.bar', 'foo.bar'],
    ['oscKind.sine.x', 'oscKind.sine.x'],
    ['zzz', 'zzz'],
    ['linear', 'linear'],
    ['9', '9'],
    ['2.5', '2.5'],
    ['-1', '-1'],
    ['true', 'true'],
    ['false', '[Boolean]'],
    ['midiMode.polyPressure', 'midiMode.polyPressure'],
    ['1 + 9', '10'],
    ['pick(oscType.nope, oscType.linear)', 'oscType.nope'],
  ]) {
    const program = compile(`noise(scaleX: osc(type: ${type})).write(o0)`)
    assert.deepEqual(oscillator(param(program, 'noise', 'scaleX')), osc(), type)
    assert.deepEqual(program.diagnostics, [unresolvedType(label)], type)
  }
  const positionalNope = compile('noise(scaleX: osc(oscKind.nope, 0, 1)).write(o0)')
  assert.deepEqual(oscillator(param(positionalNope, 'noise', 'scaleX')), osc())
  assert.deepEqual(positionalNope.diagnostics, [unresolvedType('oscKind.nope')])
  for (const [type, oscType] of [['synth.noise.colorMode.rgb', 1], ['tri', 1], ['sine', 0]]) {
    const program = compile(`noise(scaleX: osc(type: ${type})).write(o0)`)
    assert.deepEqual(oscillator(param(program, 'noise', 'scaleX')), osc({ oscType }), type)
    assert.deepEqual(program.diagnostics, [], type)
  }
  assert.throws(
    () => compile('noise(scaleX: osc(type: "sine")).write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for osc() type: 'sine'"),
  )
})

test('osc() compilation matches the pinned upstream compiler when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const { compileDsl } = await import('../src/dsl/compiler.js')
  const { createDefaultRegistry } = await import('../src/effects/catalog.js')
  const { loadReferenceCompiler } = await import('../scripts/upstream/reference-compiler.js')
  const registry = createDefaultRegistry()
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)

  const stripAst = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    if (value.type !== 'Oscillator') return value
    const { type, oscType, min, max, speed, offset, seed } = value
    return { type, oscType, min, max, speed, offset, seed }
  }

  const cases = [
    ['noise(scaleX: osc(type: oscType.sine, min: 0.2, max: 0.8)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscType.linear, min: 0.2, max: 0.8)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscType.sawtooth)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscType.sawtoothInv)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscType.square)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscType.noise1d)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscType.noise2d)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['let k = oscType.linear\nnoise(scaleX: osc(type: k)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(oscKind.sine, 0, 1, 1, 0, 1, 999)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(oscKind.sine, 0, 1, 1, 0, 1, 999, 5)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(oscKind.sine, 0, 1, 1, 0, 1, unknownVar)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscType.linear, 0.2, 0.8, 2, 0.1, 7)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(oscKind.tri, 0.2, 0.8, 2, 0.1, 3, 99)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(sine, 0, 1, 1, 0, 1, speed: 2)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(sine, 0, 1, 1, 0, 1, 999)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(sine, 0, 1, 1, 0, 1)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(oscType.linear, 2, 8)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(tri)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(1, 0, 1)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(sine, foo: 1)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['let k = oscKind.sine\nnoise(scaleX: osc(k, 0, 1)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['let o = osc(sine, 0, 1)\nnoise(scaleX: o).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(octaves: osc(sine, 0, 1)).write(o0)', 'synth.noise', 'noise', 'octaves'],
    ['noise(seed: osc(sine, 0, 1)).write(o0)', 'synth.noise', 'noise', 'seed'],
    ['noise(wrap: osc(sine)).write(o0)', 'synth.noise', 'noise', 'wrap'],
    ['noise(colorMode: osc(sine)).write(o0)', 'synth.noise', 'noise', 'colorMode'],
    ['solid(color: osc(sine)).write(o0)', 'synth.solid', 'solid', 'color'],
    ['noise().tint(color: osc(sine)).write(o0)', 'filter.tint', 'tint', 'color'],
    ['media(imageSize: osc(sine)).write(o0)', 'synth.media', 'media', 'imageSize'],
    ['noise().palette(index: osc(sine)).write(o0)', 'filter.palette', 'palette', 'index'],
    ['noise(scaleX: osc(sine, 0, 1), octaves: osc(sine)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(sine, min: 0.2)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(min: 0.2)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc()).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscType.nope)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: oscKind.nope)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: linear)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: 9)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: 2.5)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: -1)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: true)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: false)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: midiMode.polyPressure)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: 1 + 9)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: [1, 2])).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: vec3(1, 2, 3))).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: #ff0000)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: osc(type: sine))).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['let o = osc(type: sine)\nnoise(scaleX: osc(type: o)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: osc(sine))).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(oscKind.nope, 0, 1)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: synth.noise.colorMode.rgb)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: palette.fiveG)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: -0)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: 0 / 0)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: 1 / 0)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise(scaleX: osc(type: "sine")).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['let s = "sine"\nnoise(scaleX: osc(type: s)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['let e = "oscType.sine"\nnoise(scaleX: osc(type: e)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
    ['noise().text(text: osc(sine)).write(o0)', 'filter.text', 'text', 'text'],
    ['noise(scaleX: osc(oscKind.sine, foo: 1)).write(o0)', 'synth.noise', 'noise', 'scaleX'],
  ]

  for (const [body, op, func, name] of cases) {
    const source = `search synth, filter, mixer\n${body}\nrender(o0)`
    const refOutcome = reference.compile(source)
    if (!refOutcome.accepted) {
      assert.throws(() => compileDsl(source, registry), Error, `expected rejection: ${body}`)
      continue
    }
    const refStep = refOutcome.result.plans.flatMap((plan) => plan.chain).find((step) => step.op === op)
    const refDiags = (refOutcome.result.diagnostics ?? []).map(({ code, severity, message }) => ({ code, severity, message }))
    const portProgram = compileDsl(source, registry)
    const portStep = portProgram.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.func === func)
    assert.deepEqual(stripAst(portStep.params[name]), stripAst(refStep.args[name]), `value mismatch: ${body}`)
    assert.deepEqual(portProgram.diagnostics, refDiags, `diagnostics mismatch: ${body}`)
  }

  for (const literal of ['type', 'String', 'literal', '', 'sine']) {
    const source = `search synth\nnoise(scaleX: osc(type: ${JSON.stringify(literal)})).write(o0)\nrender(o0)`
    const refOutcome = reference.compile(source)
    assert.equal(refOutcome.accepted, false, `reference should reject ${JSON.stringify(literal)}`)
    const refDiag = (refOutcome.result?.diagnostics ?? []).find((d) => d.code === 'S001')
    assert.ok(refDiag, `reference S001 missing for ${JSON.stringify(literal)}`)
    assert.throws(
      () => compileDsl(source, registry),
      (error) => error.code === 'S001' && error.message.endsWith(`: ${refDiag.message}`),
      `S001 message mismatch for ${JSON.stringify(literal)}`,
    )
  }
})
