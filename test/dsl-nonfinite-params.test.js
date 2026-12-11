import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

// GAP-097. The pinned reference compiler (noisemaker, as recorded in the issue
// 74 evidence: REF ridges=true / channel=Infinity / channel=null / index=Infinity
// lines) evaluates a bool parameter from a Number argument with `value !== 0`
// and passes a direct non-finite Number through member/palette validation. Its
// validator clones a `let`-bound value with a structural copy, so a let-bound
// -0, NaN or infinity keeps its exact value (the earlier JSON round trip turned
// -0 into 0 and non-finite values into null). The port matches this and must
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
