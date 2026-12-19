import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

// GAP-097. The pinned reference compiler (noisemaker, as recorded in the issue
// 74 evidence: REF ridges=true / channel=Infinity / channel=null / index=Infinity
// lines) evaluates a bool parameter from a Number argument with `value !== 0`
// and passes a direct non-finite Number through member/palette validation. Its
// validator clones a `let`-bound value with a structural copy, so a let-bound
// -0, NaN or infinity keeps its exact value (the earlier JSON round trip turned
// -0 into 0 and non-finite values into null). The port matches this and must
// not throw DslError on these arguments either.
//
// The pinned reference then rejected non-finite numeric, color and vector
// arguments: a division-by-zero result reports S002 and the parameter takes its
// declared default (source #543/#533), while the bool and member/palette
// contracts above stay as they were. The port mirrors both revisions.

const registry = () => createDefaultRegistry()

const NON_FINITE = ['1 / 0', '-1 / 0', '0 / 0']
const NUMBER_VALUES = { '1 / 0': Infinity, '-1 / 0': -Infinity, '0 / 0': NaN }

const CASES = [
  { label: 'noise(ridges: V)', template: 'search synth\nnoise(ridges: V).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'ridges', type: 'bool' },
  { label: 'curl(ridges: V)', template: 'search synth, filter\ncurl(ridges: V).write(o0)\nrender(o0)', refOp: 'synth.curl', portId: 'synth/curl', param: 'ridges', type: 'bool' },
  { label: 'channel(channel: V)', template: 'search synth, filter\nnoise().channel(channel: V).write(o0)\nrender(o0)', refOp: 'filter.channel', portId: 'filter/channel', param: 'channel', type: 'member' },
  { label: 'osc2d(oscType: V)', template: 'search synth\nosc2d(oscType: V).write(o0)\nrender(o0)', refOp: 'synth.osc2d', portId: 'synth/osc2d', param: 'oscType', type: 'member' },
  { label: 'palette(index: V)', template: 'search synth, filter\nnoise().palette(index: V).write(o0)\nrender(o0)', refOp: 'filter.palette', portId: 'filter/palette', param: 'index', type: 'palette' },
  { label: 'palette3d(index: V)', template: 'search synth3d, filter3d, render\nnoise3d(seed: 1).palette3d(index: V).render3d().write(o0)\nrender(o0)', refOp: 'filter3d.palette3d', portId: 'filter3d/palette3d', param: 'index', type: 'member' },
]

function casePrograms({ bound, value }) {
  return CASES.map((entry) => {
    const source = bound
      ? `search ${entry.template.split('\n')[0].slice('search '.length)}\nlet x = ${value}\n${entry.template.split('\n').slice(1).join('\n').replace('V', 'x')}`
      : entry.template.replace('V', value)
    return { ...entry, bound, value, source }
  })
}

function allPrograms() {
  return NON_FINITE.flatMap((value) => [false, true].flatMap((bound) => casePrograms({ bound, value })))
}

function portParam(source, portId, param) {
  const plan = compileDsl(source, registry())
  for (const chain of plan.chains) {
    for (const step of chain.steps) {
      if (step.kind === 'effect' && step.definition.id === portId && param in step.params) return step.params[param]
    }
  }
  return undefined
}

function sameValue(left, right) {
  if (typeof left === 'number' && typeof right === 'number') return Object.is(left, right)
  return left === right
}

// A port-registered probe with every numeric parameter shape, mirroring the
// reference's test probe: float, bounded float, int, vec2, vec3, vec4, color.
const PROBE_DEFAULTS = { f: 1, fb: 1, i: 1, v2: [0, 0], v3: [0, 0, 0], v4: [0, 0, 0, 1], col: [1, 1, 1] }

function probeRegistry() {
  const out = createDefaultRegistry()
  out.register(new EffectDefinition({
    namespace: 'synth',
    func: 'finiteprobe',
    kind: 'generator',
    params: {
      f: { type: 'float', default: PROBE_DEFAULTS.f },
      fb: { type: 'float', default: PROBE_DEFAULTS.fb, min: 0, max: 10 },
      df: { type: 'float', default: 2, defaultFrom: 'f' },
      i: { type: 'int', default: PROBE_DEFAULTS.i, min: 0, max: 10 },
      v2: { type: 'vec2', default: PROBE_DEFAULTS.v2 },
      v3: { type: 'vec3', default: PROBE_DEFAULTS.v3 },
      v4: { type: 'vec4', default: PROBE_DEFAULTS.v4 },
      col: { type: 'color', default: PROBE_DEFAULTS.col },
    },
    passes: [{ kernel: 'synth/finiteprobe/main' }],
  }))
  return out
}

function probeStep(source) {
  const plan = compileDsl(source, probeRegistry())
  const step = plan.chains[0].steps.find((entry) => entry.kind === 'effect')
  return { params: step.params, diagnostics: plan.diagnostics }
}

function probeSource(body) {
  return `search synth\n${body}.write(o0)\nrender(o0)`
}

test('numeric parameters fall back to their default on a non-finite result', () => {
  for (const [body, key, expected, label] of [
    ['finiteprobe(f: 1 / 0)', 'f', 1, 'Infinity'],
    ['finiteprobe(f: -1 / 0)', 'f', 1, '-Infinity'],
    ['finiteprobe(f: 0 / 0)', 'f', 1, 'NaN'],
    ['finiteprobe(fb: 0 / 0)', 'fb', 1, 'bounded NaN'],
    ['finiteprobe(i: 1 / 0)', 'i', 1, 'int Infinity'],
    ['noise(scaleX: 1 / 0)', 'scaleX', 75, 'real effect float'],
    ['noise(seed: 1 / 0)', 'seed', 1, 'real effect int'],
  ]) {
    const { params, diagnostics } = probeStep(probeSource(body))
    assert.deepEqual(params[key], expected, body)
    assert.deepEqual(diagnostics.map((entry) => entry.code), ['S002'], body)
    assert.match(diagnostics[0].message, /requires a finite number/, `${body}: ${label}`)
    assert.ok(!diagnostics[0].message.includes('clamped to'), body)
  }
})

test('a let-bound non-finite number falls back to the default and keeps one diagnostic', () => {
  const { params, diagnostics } = probeStep(probeSource('let z = 1 / 0\nfiniteprobe(f: z)'))
  assert.equal(params.f, 1)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].message, "Argument out of range for 'f' in finiteprobe() (got Infinity, requires a finite number)")
})

test('a numeric defaultFrom reads the referenced argument before the declared default', () => {
  const sibling = probeStep(probeSource('finiteprobe(f: 4, df: 1 / 0)'))
  assert.equal(sibling.params.f, 4)
  assert.equal(sibling.params.df, 4)
  assert.deepEqual(sibling.diagnostics.map((entry) => entry.code), ['S002'])
  const alone = probeStep(probeSource('finiteprobe(df: 1 / 0)'))
  assert.equal(alone.params.f, 1)
  assert.equal(alone.params.df, 2)
})

test('vec2 parameters validate their constructor, scalar, string and identifier forms', () => {
  const cases = [
    ['media(imageSize: 5)', [1024, 1024], 1],
    ['media(imageSize: true)', [1024, 1024], 1],
    ['media(imageSize: osc())', [1024, 1024], 1],
    ['media(imageSize: midi(channel: 1))', [1024, 1024], 1],
    ['media(imageSize: audio(band: audioBand.low))', [1024, 1024], 1],
    ['media(imageSize: vec2(1 / 0, 0 / 0))', [1024, 1024], 2],
    ['media(imageSize: vec2(32, 1 / 0))', [1024, 1024], 1],
    ['media(imageSize: vec2(1 / 0, 24))', [1024, 1024], 1],
    ['media(imageSize: vec2("x", 256))', [0, 256], 1],
    ['media(imageSize: vec2(32, 24))', [32, 24], 0],
  ]
  for (const [body, expected, warnings] of cases) {
    const { params, diagnostics } = probeStep(probeSource(body))
    assert.deepEqual(params.imageSize, expected, body)
    assert.equal(diagnostics.length, warnings, body)
    if (warnings > 0) assert.ok(diagnostics.every((entry) => entry.code === 'S002'), body)
    if (body.includes('1 / 0')) assert.ok(diagnostics.every((entry) => entry.message.includes('requires a finite number')), body)
  }
  for (const [body, message] of [
    ['media(imageSize: "bad")', "String literal not allowed for vec2 parameter 'imageSize'"],
    ['media(imageSize: missingVar)', "Variable used before assignment: 'missingVar'"],
  ]) {
    assert.throws(() => probeStep(probeSource(body)), (error) => {
      assert.equal(error.name, 'DslError', body)
      assert.match(error.message, new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), body)
      assert.equal(error.line, 2, body)
      return true
    })
  }
  for (const [body, type] of [
    ['let z = "x"\nmedia(imageSize: z)', 'vec2'],
    ['let z = "x"\nfiniteprobe(v3: z)', 'vec3'],
    ['let z = "x"\nfiniteprobe(col: z)', 'color'],
  ]) {
    assert.throws(() => probeStep(probeSource(body)), (error) => {
      assert.equal(error.code, 'S001', body)
      assert.match(error.message, new RegExp(`String literal not allowed for ${type} parameter`), body)
      return true
    })
  }
})

test('array literals keep their length and a hex color supplies alpha', () => {
  const wide = probeStep(probeSource('finiteprobe(v3: [1, 2])'))
  assert.deepEqual(wide.params.v3, [1, 2])
  assert.deepEqual(wide.diagnostics, [])
  const extra = probeStep(probeSource('finiteprobe(v4: [1, 2, 3, 4, 5])'))
  assert.deepEqual(extra.params.v4, [1, 2, 3, 4, 5])
  for (const [body, key, expected] of [
    ['finiteprobe(v3: #ff000080)', 'v3', [1, 0, 0]],
    ['finiteprobe(v3: #ff0000)', 'v3', [1, 0, 0]],
    ['finiteprobe(v4: #ff0000)', 'v4', [1, 0, 0, 1]],
    ['finiteprobe(v4: #ff000080)', 'v4', [1, 0, 0, 128 / 255]],
  ]) {
    const { params, diagnostics } = probeStep(probeSource(body))
    assert.deepEqual(params[key], expected, body)
    assert.deepEqual(diagnostics, [], body)
  }
  const replaced = probeStep(probeSource('finiteprobe(v3: [1, "x", 3])'))
  assert.deepEqual(replaced.params.v3, [1, 0, 3])
  assert.deepEqual(replaced.diagnostics.map((entry) => entry.code), ['S002'])
})

test('a short or long vector parameter takes the declared width at uniform binding', () => {
  const registry2 = probeRegistry()
  const renderer = new CpuRenderer({ registry: registry2, kernels, kernelFactories })
  const definition = registry2.get('synth', 'finiteprobe')
  const values = { f: 1, fb: 1, df: 2, i: 1, v2: [0, 0], v3: [1, 2], v4: [1, 2, 3, 4, 5], col: [1, 1, 1] }
  const bound = renderer.buildBindings(definition, values, [], null, new Map(), {})
  assert.deepEqual(bound.uniforms.v3, [1, 2, PROBE_DEFAULTS.v3[2]])
  assert.deepEqual(bound.uniforms.v4, [1, 2, 3, 4])
})

test('the compiled vec2 default is a fresh copy of the declared default', () => {
  const first = probeStep(probeSource('media()')).params.imageSize
  const second = probeStep(probeSource('media()')).params.imageSize
  assert.deepEqual(first, [1024, 1024])
  assert.notEqual(first, second, 'separate compiles share the default array')
  const registry2 = createDefaultRegistry()
  const declared = registry2.get('synth', 'media').params.imageSize.default
  assert.notEqual(first, declared, 'compiled default aliases the declared default')
  assert.deepEqual(declared, [1024, 1024])
})

test('vec3, vec4 and color parameters fall back on a non-finite component', () => {
  for (const [body, key, expected] of [
    ['finiteprobe(v2: vec2(1 / 0, 0 / 0))', 'v2', PROBE_DEFAULTS.v2],
    ['finiteprobe(v3: vec3(1 / 0, 0 / 0, 1))', 'v3', PROBE_DEFAULTS.v3],
    ['finiteprobe(v4: vec4(1 / 0, 0 / 0, 1, 1))', 'v4', PROBE_DEFAULTS.v4],
    ['finiteprobe(col: [1 / 0, 0 / 0, 0])', 'col', PROBE_DEFAULTS.col],
    ['finiteprobe(col: vec3(1 / 0, 0 / 0, 0))', 'col', PROBE_DEFAULTS.col],
    ['finiteprobe(col: vec4(1 / 0, 0 / 0, 0, 1))', 'col', PROBE_DEFAULTS.col],
  ]) {
    const { params, diagnostics } = probeStep(probeSource(body))
    assert.deepEqual(params[key], expected, body)
    assert.ok(diagnostics.length >= 1, body)
    assert.ok(diagnostics.every((entry) => entry.code === 'S002'), body)
    assert.ok(diagnostics.every((entry) => entry.message.includes('requires a finite number')), body)
    assert.ok(diagnostics.every((entry) => !entry.message.includes('clamped to NaN')), body)
    assert.notEqual(params[key], PROBE_DEFAULTS[key], `${body}: default must be a copy`)
  }
})

test('bool parameters coerce non-finite Number arguments with value !== 0', () => {
  for (const { label, portId, param, source } of casePrograms({ bound: false, value: '1 / 0' })
    .concat(casePrograms({ bound: true, value: '0 / 0' }))
    .filter((entry) => entry.type === 'bool')) {
    assert.equal(portParam(source, portId, param), true, `${label}: ${source}`)
  }
  assert.equal(portParam('search synth\nnoise(ridges: 0).write(o0)\nrender(o0)', 'synth/noise', 'ridges'), false)
  assert.equal(portParam('search synth\nnoise(ridges: 2).write(o0)\nrender(o0)', 'synth/noise', 'ridges'), true)
})

test('member parameters pass non-finite Numbers through and keep let-bound ones', () => {
  for (const value of NON_FINITE) {
    for (const entry of CASES.filter((item) => item.type === 'member')) {
      const direct = portParam(entry.template.replace('V', value), entry.portId, entry.param)
      assert.ok(Object.is(direct, NUMBER_VALUES[value]), `${entry.label}: ${value}`)
      const boundSource = casePrograms({ bound: true, value }).find((item) => item.portId === entry.portId).source
      assert.ok(Object.is(portParam(boundSource, entry.portId, entry.param), NUMBER_VALUES[value]),
        `${entry.label}: let x = ${value}`)
    }
  }
  const boundZero = portParam(casePrograms({ bound: true, value: '-0' }).find((item) => item.portId === 'filter/channel').source,
    'filter/channel', 'channel')
  assert.ok(Object.is(boundZero, -0))
})

test('palette parameters pass non-finite Numbers through and keep let-bound ones', () => {
  for (const value of NON_FINITE) {
    for (const entry of CASES.filter((item) => item.type === 'palette')) {
      const direct = portParam(entry.template.replace('V', value), entry.portId, entry.param)
      assert.ok(Object.is(direct, NUMBER_VALUES[value]), `${entry.label}: ${value}`)
      const boundSource = casePrograms({ bound: true, value }).find((item) => item.portId === entry.portId).source
      assert.ok(Object.is(portParam(boundSource, entry.portId, entry.param), NUMBER_VALUES[value]),
        `${entry.label}: let x = ${value}`)
    }
  }
  const boundZero = portParam(casePrograms({ bound: true, value: '-0' }).find((item) => item.portId === 'filter/palette').source,
    'filter/palette', 'index')
  assert.ok(Object.is(boundZero, -0))
})

test('compiling non-finite boolean and member arguments emits no diagnostics', () => {
  const warnings = []
  const original = console.warn
  console.warn = (...parts) => warnings.push(parts.join(' '))
  try {
    for (const { source } of allPrograms()) compileDsl(source, registry())
  } finally {
    console.warn = original
  }
  assert.deepEqual(warnings, [])
})

test('the direct JS API still rejects non-finite and null member arguments and numeric booleans', () => {
  const registry = createDefaultRegistry()
  assert.throws(
    () => registry.get('filter', 'channel').normalizeArguments([{ name: 'channel', value: Infinity }]),
    /Parameter "channel" must be an enum value/,
  )
  assert.throws(
    () => registry.get('filter', 'channel').normalizeArguments([{ name: 'channel', value: null }]),
    /Parameter "channel" must be an enum value/,
  )
  assert.throws(
    () => registry.get('synth', 'noise').normalizeArguments([{ name: 'seed', value: 1 }, { name: 'ridges', value: 2 }]),
    /Parameter "ridges" must be boolean/,
  )
  assert.throws(
    () => registry.get('synth', 'noise').normalizeArguments([{ name: 'seed', value: 1 }, { name: 'ridges', value: Infinity }]),
    /Parameter "ridges" must be boolean/,
  )
})

test('runtime rendering handles non-finite and null member and palette values without throwing', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  for (const { source } of allPrograms()) {
    const source3d = source
      .replace('noise3d(seed: 1)', 'noise3d(seed: 1, volumeSize: x16)')
      .replace('palette3d(', 'palette3d(volumeSize: x16, ')
      .replace('render3d()', 'render3d(volumeSize: v16)')
    const result = renderer.render(source3d, { width: 8, height: 8, time: 0.25, seed: 1 })
    assert.equal(result.width, 8, source3d)
    assert.ok(result.surface.data.every(Number.isFinite), source3d)
  }
})

test('the pinned reference compiler resolves the same parameter values when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const { label, refOp, portId, param, source } of allPrograms()) {
    const compiled = reference.compile(source)
    assert.equal(compiled.accepted, true, `${label}: ${source}`)
    const refPlan = (compiled.result?.plans ?? []).flatMap((plan) => plan.chain ?? []).find((entry) => entry.op === refOp)
    assert.ok(refPlan, `${label}: reference plan`)
    const refValue = refPlan.args?.[param]
    const portValue = portParam(source, portId, param)
    assert.ok(sameValue(refValue, portValue), `${label}: reference ${String(refValue)} port ${String(portValue)}`)
  }
})

test('the pinned reference compiler reports the same vector diagnostics when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const body of [
    'media(imageSize: 5)',
    'media(imageSize: true)',
    'media(imageSize: vec2(1 / 0, 0 / 0))',
    'media(imageSize: vec2(32, 1 / 0))',
    'media(imageSize: vec2(1 / 0, 24))',
    'media(imageSize: vec2("x", 256))',
    'media(imageSize: vec2(32, 24))',
    'media(imageSize: time)',
    'media(imageSize: #ff0000)',
    'noise(scaleX: [1 / 0])',
    'noise(scaleX: 1 - 2 / 0)',
    'noise(scaleX: 2 / 0 * 0)',
    'noise(seed: 1 - 2 / 0)',
    'noise(scaleX: ["x"])',
    'noise(seed: [1, 2])',
    'noise().channel(channel: ["x"])',
    'let time = 32\nmedia(imageSize: time)',
    'let x = vec4(1, 2, 3, 4)\nmedia(imageSize: x)',
    'let x = vec2(1, 2)\nnoise().lighting(lightDirection: x)',
    'media(imageSize: [1, "x", 3])',
    'media(imageSize: vec2(1, 2, 3))',
    'noise().lighting(lightDirection: [1, "x"])',
    'noise().lighting(lightDirection: missing)',
    'noise(scaleX: 1 / 0)',
    'solid(color: vec3(1 / 0, 0 / 0, 0))',
    'noise().palette(index: 1 / 0)',
    'noise().channel(channel: 1 / 0)',
  ]) {
    const source = `search synth, synth3d, filter, mixer, render\n${body}.write(o0)\nrender(o0)`
    const compiled = reference.compile(source)
    assert.equal(compiled.accepted, true, body)
    const referenceDiagnostics = (compiled.result?.diagnostics ?? []).map((entry) => `${entry.code}:${entry.message}`)
    const portDiagnostics = compileDsl(source, createDefaultRegistry()).diagnostics
      .map((entry) => `${entry.code}:${entry.message}`)
    assert.deepEqual(portDiagnostics, referenceDiagnostics, body)
  }
})

test('a state name and an unbound name take the vec2 branch rules of the reference compiler when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const [body, accepted] of [['media(imageSize: time)', true], ['media(imageSize: missingVar)', false]]) {
    const source = `search synth, synth3d, filter, mixer, render\n${body}.write(o0)\nrender(o0)`
    const compiled = reference.compile(source)
    assert.equal(compiled.accepted, accepted, body)
    const referenceDiagnostics = (compiled.result?.diagnostics ?? []).map((entry) => `${entry.code}:${entry.message}`)
    let portDiagnostics
    try {
      portDiagnostics = compileDsl(source, createDefaultRegistry()).diagnostics
        .map((entry) => `${entry.code}:${entry.message}`)
    } catch (error) {
      portDiagnostics = [`${error.code}:${error.message.replace(/^<dsl>:\d+:\d+: /, '')}`]
    }
    assert.deepEqual(portDiagnostics, referenceDiagnostics, body)
  }
  // The only exposed alias spelling names a parameter the definition does not
  // accept, and the reference rejects it too.
  const aliased = 'search synth, points\nnoise().flock(fieldTex: 3).write(o0)\nrender(o0)'
  assert.equal(reference.compile(aliased).accepted, false)
  assert.throws(() => compileDsl(aliased, createDefaultRegistry()), /Unknown parameter/)
})

test('arrays, hex colors and names report the reference diagnostic text', () => {
  const messages = (body) => compileDsl(probeSource(body), probeRegistry()).diagnostics.map((entry) => `${entry.code}:${entry.message}`)
  assert.deepEqual(messages('finiteprobe(v3: [1, "x", 3])'), [
    'S002:Array element must be a number for \'v3\' in finiteprobe()',
  ])
  assert.deepEqual(messages('finiteprobe(v3: [1 / 0, 0 / 0, 2])'), [
    'S002:Argument out of range for \'v3\' in finiteprobe() (got Infinity, requires a finite number)',
    'S002:Argument out of range for \'v3\' in finiteprobe() (got NaN, requires a finite number)',
  ])
  const nonFinite = probeStep(probeSource('finiteprobe(v3: [1 / 0, 2, 3])'))
  assert.deepEqual(nonFinite.params.v3, PROBE_DEFAULTS.v3)
  const scalar = compileDsl(
    'search synth, filter\nmedia(imageSize: time).write(o0)\nrender(o0)',
    createDefaultRegistry(),
  )
  assert.deepEqual(scalar.diagnostics.map((entry) => `${entry.code}:${entry.message}`), [
    'S002:Argument out of range for \'imageSize\' in media()',
  ])
})

test('a scalar parameter and a vec2 parameter take the reference array and color forms', () => {
  const stepParams = (source, id) => {
    const compiled = compileDsl(source, createDefaultRegistry())
    return compiled.chains[0].steps.find((step) => step.kind === 'effect' && step.definition.id === id).params
  }
  const base = 'search synth, filter\n'
  assert.deepEqual(stepParams(`${base}noise(scaleX: [1, 2]).write(o0)\nrender(o0)`, 'synth/noise').scaleX, [1, 2])
  assert.deepEqual(stepParams(`${base}noise(scaleX: [1 / 0]).write(o0)\nrender(o0)`, 'synth/noise').scaleX, 75)
  assert.deepEqual(stepParams(`${base}noise(scaleX: ["x"]).write(o0)\nrender(o0)`, 'synth/noise').scaleX, [0])
  assert.deepEqual(stepParams(`${base}media(imageSize: #ff0000).write(o0)\nrender(o0)`, 'synth/media').imageSize, [1024, 1024])
  assert.deepEqual(stepParams(`${base}media(imageSize: #ff000080).write(o0)\nrender(o0)`, 'synth/media').imageSize, [1024, 1024])
  const scalarMessages = (body) => compileDsl(`${base}${body}.write(o0)\nrender(o0)`, createDefaultRegistry())
    .diagnostics.map((entry) => `${entry.code}:${entry.message}`)
  for (const body of ['noise(scaleX: vec3(1, 2, 3))', 'noise(scaleX: #ff0000)', 'noise(scaleX: vec3(1, 2))']) {
    assert.deepEqual(scalarMessages(body), [`S002:Argument out of range for 'scaleX' in noise()`], body)
    assert.equal(stepParams(`${base}${body}.write(o0)\nrender(o0)`, 'synth/noise').scaleX, 75, body)
  }
  assert.deepEqual(scalarMessages('noise(scaleX: 1 - 2 / 0)'), [
    'S002:Argument out of range for \'scaleX\' in noise() (got -Infinity, requires a finite number)',
  ])
  assert.equal(stepParams(`${base}noise(scaleX: 1 - 2 / 0).write(o0)\nrender(o0)`, 'synth/noise').scaleX, 75)
  assert.equal(stepParams(`${base}noise(seed: 1 - 2 / 0).write(o0)\nrender(o0)`, 'synth/noise').seed, 1)
})

test('the pinned reference compiler resolves the same numeric and vector fallbacks when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const { source, refOp, portId, param } of [
    { source: 'search synth\nnoise(scaleX: 1 / 0).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'scaleX' },
    { source: 'search synth\nnoise(seed: 0 / 0).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'seed' },
    { source: 'search synth, filter\nnoise().palette(index: 1 / 0).write(o0)\nrender(o0)', refOp: 'filter.palette', portId: 'filter/palette', param: 'index' },
    { source: 'search synth, filter\nnoise().channel(channel: 1 / 0).write(o0)\nrender(o0)', refOp: 'filter.channel', portId: 'filter/channel', param: 'channel' },
    { source: 'search synth, filter\nmedia(imageSize: 5).write(o0)\nrender(o0)', refOp: 'synth.media', portId: 'synth/media', param: 'imageSize' },
    { source: 'search synth, filter\nmedia(imageSize: vec2(1 / 0, 2)).write(o0)\nrender(o0)', refOp: 'synth.media', portId: 'synth/media', param: 'imageSize' },
    { source: 'search synth, filter\nmedia(imageSize: vec2(32, 1 / 0)).write(o0)\nrender(o0)', refOp: 'synth.media', portId: 'synth/media', param: 'imageSize' },
    { source: 'search synth, filter\nmedia(imageSize: vec2("x", 256)).write(o0)\nrender(o0)', refOp: 'synth.media', portId: 'synth/media', param: 'imageSize' },
    { source: 'search synth, synth3d, filter, mixer, render\nsolid(color: vec3(1 / 0, 0 / 0, 0)).write(o0)\nrender(o0)', refOp: 'synth.solid', portId: 'synth/solid', param: 'color' },
    { source: 'search synth, synth3d, filter, mixer, render\nsolid(color: [1 / 0, 0 / 0, 0]).write(o0)\nrender(o0)', refOp: 'synth.solid', portId: 'synth/solid', param: 'color' },
    { source: 'search synth, filter\nnoise().lighting(lightDirection: #ff0000).write(o0)\nrender(o0)', refOp: 'filter.lighting', portId: 'filter/lighting', param: 'lightDirection' },
    { source: 'search synth, filter\nnoise().lighting(lightDirection: #ff000080).write(o0)\nrender(o0)', refOp: 'filter.lighting', portId: 'filter/lighting', param: 'lightDirection' },
    { source: 'search synth, filter\nnoise().lighting(lightDirection: [1, 2]).write(o0)\nrender(o0)', refOp: 'filter.lighting', portId: 'filter/lighting', param: 'lightDirection' },
    { source: 'search synth, filter\nnoise().lighting(lightDirection: [1, 2, 3, 4, 5]).write(o0)\nrender(o0)', refOp: 'filter.lighting', portId: 'filter/lighting', param: 'lightDirection' },
    { source: 'search synth\nremap(zone0_bounds: #ff000080).write(o0)\nrender(o0)', refOp: 'synth.remap', portId: 'synth/remap', param: 'zone0_bounds' },
    { source: 'search synth\nremap(zone0_bounds: #ff0000).write(o0)\nrender(o0)', refOp: 'synth.remap', portId: 'synth/remap', param: 'zone0_bounds' },
    { source: 'search synth\nremap(zone0_bounds: [1, 2]).write(o0)\nrender(o0)', refOp: 'synth.remap', portId: 'synth/remap', param: 'zone0_bounds' },
    { source: 'search synth, filter\nmedia(imageSize: #ff0000).write(o0)\nrender(o0)', refOp: 'synth.media', portId: 'synth/media', param: 'imageSize' },
    { source: 'search synth\nnoise(scaleX: [1, 2]).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'scaleX' },
    { source: 'search synth\nnoise(scaleX: [1 / 0]).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'scaleX' },
    { source: 'search synth\nnoise(scaleX: ["x"]).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'scaleX' },
    { source: 'search synth\nnoise(seed: [1, 2]).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'seed' },
    { source: 'search synth\nnoise(scaleX: vec3(1, 2, 3)).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'scaleX' },
    { source: 'search synth\nnoise(scaleX: #ff0000).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'scaleX' },
    { source: 'search synth\nnoise(scaleX: 1 - 2 / 0).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'scaleX' },
    { source: 'search synth\nnoise(seed: 1 - 2 / 0).write(o0)\nrender(o0)', refOp: 'synth.noise', portId: 'synth/noise', param: 'seed' },
    { source: 'search synth, filter\nlet x = vec3(1, 2, 3)\nnoise().lighting(lightDirection: x).write(o0)\nrender(o0)', refOp: 'filter.lighting', portId: 'filter/lighting', param: 'lightDirection' },
    { source: 'search synth, filter\nlet x = vec2(1, 2)\nnoise().lighting(lightDirection: x).write(o0)\nrender(o0)', refOp: 'filter.lighting', portId: 'filter/lighting', param: 'lightDirection' },
    { source: 'search synth, filter\nlet x = vec4(1, 2, 3, 4)\nmedia(imageSize: x).write(o0)\nrender(o0)', refOp: 'synth.media', portId: 'synth/media', param: 'imageSize' },
    { source: 'search synth, filter\nlet time = 32\nmedia(imageSize: time).write(o0)\nrender(o0)', refOp: 'synth.media', portId: 'synth/media', param: 'imageSize' },
    { source: 'search synth\nlet x = [1, 2, 3, 4, 5]\nremap(zone0_bounds: x).write(o0)\nrender(o0)', refOp: 'synth.remap', portId: 'synth/remap', param: 'zone0_bounds' },
    { source: 'search synth\nlet x = [1, 2]\nremap(zone0_bounds: x).write(o0)\nrender(o0)', refOp: 'synth.remap', portId: 'synth/remap', param: 'zone0_bounds' },
  ]) {
    const compiled = reference.compile(source)
    assert.equal(compiled.accepted, true, source)
    const refPlan = (compiled.result?.plans ?? []).flatMap((plan) => plan.chain ?? []).find((entry) => entry.op === refOp)
    assert.ok(refPlan, source)
    const refValue = refPlan.args?.[param]
    const portValue = portParam(source, portId, param)
    if (Array.isArray(refValue) || Array.isArray(portValue)) {
      assert.deepEqual(portValue, refValue, `${source}: reference ${String(refValue)} port ${String(portValue)}`)
    } else {
      assert.ok(sameValue(refValue, portValue), `${source}: reference ${String(refValue)} port ${String(portValue)}`)
    }
  }
})
