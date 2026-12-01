import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'

// GAP-097. The pinned reference compiler (noisemaker, as recorded in the issue
// 74 evidence: REF ridges=true / channel=Infinity / channel=null / index=Infinity
// lines) evaluates a bool parameter from a Number argument with `value !== 0`,
// passes a direct non-finite Number through member/palette validation, and
// resolves a `let`-bound non-finite Number to its JSON-serialized form (null,
// with -0 becoming 0). The port matched float/int handling this way and must
// not throw DslError on these arguments either.

const registry = () => createDefaultRegistry()

const paramOf = (source, key) => {
  const plan = compileDsl(source, registry())
  for (const chain of plan.chains) {
    for (const step of chain.steps) {
      if (step.kind === 'effect' && key in step.params) return { id: step.definition.id, value: step.params[key] }
    }
  }
  return null
}

test('bool parameters coerce non-finite Number arguments with value !== 0', () => {
  for (const value of ['1 / 0', '-1 / 0', '0 / 0']) {
    const direct = paramOf(`search synth\nnoise(ridges: ${value}).write(o0)\nrender(o0)`, 'ridges')
    assert.equal(direct.value, true, `ridges: ${value}`)
    const bound = paramOf(`search synth\nlet x = ${value}\nnoise(ridges: x).write(o0)\nrender(o0)`, 'ridges')
    assert.equal(bound.value, true, `ridges: let x = ${value}`)
  }
  assert.equal(paramOf('search synth\nnoise(ridges: 0).write(o0)\nrender(o0)', 'ridges').value, false)
  assert.equal(paramOf('search synth\nnoise(ridges: 2).write(o0)\nrender(o0)', 'ridges').value, true)
  assert.equal(paramOf('search synth, filter\ncurl(ridges: 1 / 0).write(o0)\nrender(o0)', 'ridges').value, true)
  assert.equal(paramOf('search synth, filter\ncurl(ridges: 0 / 0).write(o0)\nrender(o0)', 'ridges').value, true)
})

test('member parameters pass non-finite Numbers through and JSON-clone let-bound ones', () => {
  const values = { '1 / 0': Infinity, '-1 / 0': -Infinity, '0 / 0': NaN }
  for (const [source, expected] of Object.entries(values)) {
    const direct = paramOf(`search synth, filter\nnoise().channel(channel: ${source}).write(o0)\nrender(o0)`, 'channel')
    assert.ok(Object.is(direct.value, expected), `channel: ${source}`)
    const bound = paramOf(`search synth, filter\nlet x = ${source}\nnoise().channel(channel: x).write(o0)\nrender(o0)`, 'channel')
    assert.equal(bound.value, null, `channel: let x = ${source}`)
  }
  const boundZero = paramOf('search synth, filter\nlet x = -0\nnoise().channel(channel: x).write(o0)\nrender(o0)', 'channel')
  assert.equal(boundZero.value, 0)
  assert.ok(!Object.is(boundZero.value, -0))
  const oscDirect = paramOf('search synth\nosc2d(oscType: 1 / 0).write(o0)\nrender(o0)', 'oscType')
  assert.ok(Object.is(oscDirect.value, Infinity))
  const oscBound = paramOf('search synth\nlet x = 1 / 0\nosc2d(oscType: x).write(o0)\nrender(o0)', 'oscType')
  assert.equal(oscBound.value, null)
})

test('palette parameters pass non-finite Numbers through and JSON-clone let-bound ones', () => {
  const direct = paramOf('search synth, filter\nnoise().palette(index: 1 / 0).write(o0)\nrender(o0)', 'index')
  assert.ok(Object.is(direct.value, Infinity))
  const nan = paramOf('search synth, filter\nnoise().palette(index: 0 / 0).write(o0)\nrender(o0)', 'index')
  assert.ok(Object.is(nan.value, NaN))
  const bound = paramOf('search synth, filter\nlet x = 1 / 0\nnoise().palette(index: x).write(o0)\nrender(o0)', 'index')
  assert.equal(bound.value, null)
  const boundZero = paramOf('search synth, filter\nlet x = -0\nnoise().palette(index: x).write(o0)\nrender(o0)', 'index')
  assert.equal(boundZero.value, 0)
  for (const value of ['1 / 0', '0 / 0']) {
    const direct3d = paramOf(
      `search synth3d, filter3d, render\nnoise3d(seed: 1).palette3d(index: ${value}).render3d().write(o0)\nrender(o0)`, 'index')
    const bound3d = paramOf(
      `search synth3d, filter3d, render\nlet x = ${value}\nnoise3d(seed: 1).palette3d(index: x).render3d().write(o0)\nrender(o0)`, 'index')
    assert.ok([direct3d, bound3d].every((entry) => entry.id === 'filter3d/palette3d'))
    assert.equal(bound3d.value, null, `palette3d: let x = ${value}`)
  }
})

test('compiling non-finite boolean and member arguments emits no diagnostics', () => {
  const warnings = []
  const original = console.warn
  console.warn = (...parts) => warnings.push(parts.join(' '))
  try {
    for (const source of [
      'search synth\nnoise(ridges: 1 / 0).write(o0)\nrender(o0)',
      'search synth\nlet x = 0 / 0\nnoise(ridges: x).write(o0)\nrender(o0)',
      'search synth, filter\ncurl(ridges: 1 / 0).write(o0)\nrender(o0)',
      'search synth, filter\nnoise().channel(channel: 1 / 0).write(o0)\nrender(o0)',
      'search synth, filter\nlet x = 1 / 0\nnoise().channel(channel: x).write(o0)\nrender(o0)',
      'search synth\nosc2d(oscType: 1 / 0).write(o0)\nrender(o0)',
      'search synth, filter\nnoise().palette(index: 1 / 0).write(o0)\nrender(o0)',
      'search synth3d, filter3d, render\nnoise3d(seed: 1).palette3d(index: 1 / 0).render3d().write(o0)\nrender(o0)',
    ]) compileDsl(source, registry())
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
  for (const source of [
    'search synth\nnoise(ridges: 1 / 0).write(o0)\nrender(o0)',
    'search synth, filter\nnoise().channel(channel: 1 / 0).write(o0)\nrender(o0)',
    'search synth, filter\nlet x = 1 / 0\nnoise().channel(channel: x).write(o0)\nrender(o0)',
    'search synth\nosc2d(oscType: 1 / 0).write(o0)\nrender(o0)',
    'search synth, filter\nnoise().palette(index: 1 / 0).write(o0)\nrender(o0)',
    'search synth, filter\nlet x = 0 / 0\nnoise().palette(index: x).write(o0)\nrender(o0)',
    'search synth3d, filter3d, render\nnoise3d(seed: 1, volumeSize: x16).palette3d(volumeSize: x16, index: 1 / 0).render3d(volumeSize: v16).write(o0)\nrender(o0)',
    'search synth3d, filter3d, render\nlet x = 1 / 0\nnoise3d(seed: 1, volumeSize: x16).palette3d(volumeSize: x16, index: x).render3d(volumeSize: v16).write(o0)\nrender(o0)',
  ]) {
    const result = renderer.render(source, { width: 8, height: 8, time: 0.25, seed: 1 })
    assert.equal(result.width, 8, source)
    assert.ok(result.surface.data.every(Number.isFinite), source)
  }
})
