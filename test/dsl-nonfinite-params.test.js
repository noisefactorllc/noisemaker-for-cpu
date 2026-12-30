import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

// GAP-097. The pinned reference compiler (noisemaker, as recorded in the issue
// 74 evidence: REF ridges=true / channel=Infinity / channel=null / index=Infinity
// lines) evaluates a bool parameter from a Number argument with `value !== 0`,
// passes a direct non-finite Number through member/palette validation, and
// resolves a `let`-bound non-finite Number to its JSON-serialized form (null,
// with -0 becoming 0). The port matched float/int handling this way and must
// not throw DslError on these arguments either.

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

test('bool parameters coerce non-finite Number arguments with value !== 0', () => {
  for (const { label, portId, param, source } of casePrograms({ bound: false, value: '1 / 0' })
    .concat(casePrograms({ bound: true, value: '0 / 0' }))
    .filter((entry) => entry.type === 'bool')) {
    assert.equal(portParam(source, portId, param), true, `${label}: ${source}`)
  }
  assert.equal(portParam('search synth\nnoise(ridges: 0).write(o0)\nrender(o0)', 'synth/noise', 'ridges'), false)
  assert.equal(portParam('search synth\nnoise(ridges: 2).write(o0)\nrender(o0)', 'synth/noise', 'ridges'), true)
})

test('member parameters pass non-finite Numbers through and JSON-clone let-bound ones', () => {
  for (const value of NON_FINITE) {
    for (const entry of CASES.filter((item) => item.type === 'member')) {
      const direct = portParam(entry.template.replace('V', value), entry.portId, entry.param)
      assert.ok(Object.is(direct, NUMBER_VALUES[value]), `${entry.label}: ${value}`)
      const boundSource = casePrograms({ bound: true, value }).find((item) => item.portId === entry.portId).source
      assert.equal(portParam(boundSource, entry.portId, entry.param), null, `${entry.label}: let x = ${value}`)
    }
  }
  const boundZero = portParam(casePrograms({ bound: true, value: '-0' }).find((item) => item.portId === 'filter/channel').source,
    'filter/channel', 'channel')
  assert.ok(Object.is(boundZero, -0))
})

test('palette parameters pass non-finite Numbers through and JSON-clone let-bound ones', () => {
  for (const value of NON_FINITE) {
    for (const entry of CASES.filter((item) => item.type === 'palette')) {
      const direct = portParam(entry.template.replace('V', value), entry.portId, entry.param)
      assert.ok(Object.is(direct, NUMBER_VALUES[value]), `${entry.label}: ${value}`)
      const boundSource = casePrograms({ bound: true, value }).find((item) => item.portId === entry.portId).source
      assert.equal(portParam(boundSource, entry.portId, entry.param), null, `${entry.label}: let x = ${value}`)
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
  const compiled = []
  try {
    for (const { source } of allPrograms()) compiled.push(compileDsl(source, registry()))
  } finally {
    console.warn = original
  }
  assert.equal(compiled.length, 36)
  // The plan's diagnostics are the contract surface, not just console output.
  for (const plan of compiled) assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(warnings, [])
})

test('float parameters fall back to the default with one S002 per argument', () => {
  const floatProgram = (args) => `search synth\nnoise(${args}).write(o0)\nrender(o0)`
  const plan = compileDsl(floatProgram('scaleX: 1 / 0'), registry())
  const step = plan.chains.flatMap((chain) => chain.steps).find((item) => item.definition?.id === 'synth/noise')
  assert.equal(step.params.scaleX, 75)
  assert.deepEqual(plan.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'scaleX' in noise() (got Infinity, requires a finite number)",
  }])

  // A let-cloned non-finite Number reaches the same warning, reported as null.
  const bound = compileDsl('search synth\nlet x = 0 / 0\nnoise(scaleY: x).write(o0)\nrender(o0)', registry())
  assert.deepEqual(bound.diagnostics.map((entry) => entry.message),
    ["Argument out of range for 'scaleY' in noise() (got null, requires a finite number)"])

  // Two non-finite arguments warn once each, in argument order.
  const two = compileDsl(floatProgram('scaleX: 1 / 0, scaleY: -1 / 0'), registry())
  assert.deepEqual(two.diagnostics.map((entry) => entry.message), [
    "Argument out of range for 'scaleX' in noise() (got Infinity, requires a finite number)",
    "Argument out of range for 'scaleY' in noise() (got -Infinity, requires a finite number)",
  ])
})

test('int parameters reject non-finite arguments with a located S016', () => {
  const cases = [
    { source: 'search synth\nnoise(octaves: 1 / 0).write(o0)\nrender(o0)', line: 2, column: 16, got: 'Infinity' },
    { source: 'search synth\nnoise(octaves: 0 / 0).write(o0)\nrender(o0)', line: 2, column: 16, got: 'NaN' },
    { source: 'search synth\n  noise(octaves: -1 / 0).write(o0)\nrender(o0)', line: 2, column: 18, got: '-Infinity' },
    // A let-cloned value is JSON-normalized to null before the int check.
    { source: 'search synth\nlet x = 1 / 0\nnoise(octaves: x).write(o0)\nrender(o0)', line: 3, column: 16, got: 'null' },
  ]
  for (const { source, line, column, got } of cases) {
    assert.throws(
      () => compileDsl(source, registry()),
      (error) => {
        assert.equal(error.code, 'S016', source)
        assert.equal(error.line, line, source)
        assert.equal(error.column, column, source)
        assert.equal(
          error.message,
          `<dsl>:${line}:${column}: Integer parameter 'octaves' in noise() requires a finite number (got ${got})`,
          source,
        )
        return true
      },
    )
  }
})

test('the diagnostic record shape stays frozen and location-free', () => {
  const plan = compileDsl('search synth\nnoise(scaleX: 1 / 0).write(o0)\nrender(o0)', registry())
  const [entry] = plan.diagnostics
  assert.deepEqual(Object.keys(entry).sort(), ['code', 'message', 'severity'])
  assert.ok(Object.isFrozen(entry))
  assert.ok(Object.isFrozen(plan.diagnostics))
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
