import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

// 2.x expander/compiler contract: a surface target is either o0..o7 or one of the
// named surfaces the runtime pre-seeds. Names that only exist on
// Object.prototype (`toString`, `constructor`, `kind`) and malformed
// references (`o8`, `o08`) are never targets, so they can neither bind a
// feedback/global surface nor escape as an uncaught non-DSL error.

const HEADER = 'search synth, synth3d, filter, mixer, render\nseed 3\n'

function compile(body) {
  return compileDsl(HEADER + body, createDefaultRegistry())
}

function render(body) {
  return new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
    .render(HEADER + body, { width: 2, height: 2, seed: 3 })
}

function ioSteps(plan) {
  return plan.chains
    .flatMap((chain) => chain.steps)
    .filter((step) => ['read', 'write', 'read3d', 'write3d'].includes(step.kind))
    .map((step) => `${step.kind}:${step.surface ?? step.volume}`)
}

function dslError(body) {
  try {
    compile(body)
  } catch (error) {
    return error
  }
  return null
}

test('valid o0..o7 targets still compile and bind unchanged', () => {
  const plan = compile('solid(color: #ff0000).write(o1)\nread(o1).invert().write(o0)\nrender(o0)')
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(ioSteps(plan), ['write:o1', 'read:o1', 'write:o0'])
  assert.equal(plan.renderSurface, 'o0')
  for (let index = 0; index <= 7; index += 1) {
    assert.deepEqual(ioSteps(compile(`solid(color: #ff0000).write(o${index})\nrender(o${index})`)),
      [`write:o${index}`])
  }
})

test('valid o0..o7 targets still render', () => {
  const rgba = [...render('solid(color: #ff0000).write(o1)\nread(o1).invert().write(o0)\nrender(o0)').toRgba8()]
  assert.deepEqual(rgba.slice(0, 4), [0, 255, 255, 255])
})

test('named surfaces remain intact', () => {
  const named = compile('noise3d(seed: 1, volumeSize: x16).write3d(vol0, geo0)\n'
    + 'read3d(vol0, geo0).render3d().write(o0)\nrender(o0)')
  assert.deepEqual(ioSteps(named), ['write3d:vol0', 'read3d:vol0', 'write:o0'])
  const last = compile('solid(color: #ff00ff).write(o5)\nrender(o5)')
  assert.equal(last.renderSurface, 'o5')
})

test('none stays a valid write3d and read3d slot', () => {
  const body = 'noise3d(seed: 1, volumeSize: x16).write3d(vol0, none)\n'
    + 'read3d(vol0, none).render3d().write(o0)\nrender(o0)'
  const plan = compile(body)
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(plan.chains.flatMap((chain) => chain.steps)
    .filter((step) => ['read3d', 'write3d'].includes(step.kind))
    .map((step) => `${step.kind}:${step.volume}/${step.geometry}`),
  ['write3d:vol0/none', 'read3d:vol0/none'])
  const rgba = [...render(body).toRgba8()]
  assert.equal(rgba.length, 16)
  assert.equal(rgba[3], 255)
  // The volume slot takes none too: nothing is stored, and the plan says so.
  const both = compile('noise3d(seed: 1, volumeSize: x16).write3d(none, geo0)\n'
    + 'read3d(vol0, geo0).render3d().write(o0)\nrender(o0)')
  assert.equal(both.chains.flatMap((chain) => chain.steps)
    .find((step) => step.kind === 'write3d').volume, 'none')
})

test('let-named surface targets still bind', () => {
  const plan = compile('let v = vol0\n'
    + 'noise3d(seed: 1, volumeSize: x16).write3d(v, geo0)\n'
    + 'read3d(v, geo0).render3d().write(o0)\nrender(o0)')
  assert.deepEqual(plan.chains.flatMap((chain) => chain.steps)
    .filter((step) => ['read3d', 'write3d'].includes(step.kind))
    .map((step) => `${step.kind}:${step.volume}/${step.geometry}`),
  ['write3d:v/geo0', 'read3d:v/geo0'])
})

test('inherited Object.prototype names are not surface targets', () => {
  for (const name of ['toString', 'constructor', 'kind']) {
    // write/read reject a non-surface reference with a DslError, not a crash.
    for (const body of [
      `solid(color: #ff0000).write(${name})\nrender(o0)`,
      `read(${name}).invert().write(o0)\nrender(o0)`,
      `solid(color: #ff0000).write(o0)\nrender(${name})`,
    ]) {
      const error = dslError(body)
      assert.ok(error, `${body} must be rejected`)
      assert.equal(error.name, 'DslError', `${body} -> ${error.name}: ${error.message}`)
    }
  }
})

test('inherited names never bind a volume or geometry target', () => {
  for (const name of ['toString', 'constructor', 'kind', '__proto__', 'valueOf']) {
    for (const body of [
      `read3d(${name}, geo0).render3d().write(o0)\nrender(o0)`,
      `read3d(vol0, ${name}).render3d().write(o0)\nrender(o0)`,
      `noise3d(seed: 1, volumeSize: x16).write3d(${name}, geo0)\nrender(o0)`,
      `noise3d(seed: 1, volumeSize: x16).write3d(vol0, ${name})\nrender(o0)`,
    ]) {
      const error = dslError(body)
      assert.ok(error, `${body} must be rejected`)
      assert.equal(error.name, 'DslError', `${body} -> ${error.name}: ${error.message}`)
      assert.ok(error.message.includes(`'${name}'`), `${body} -> ${error.message}`)
    }
    // Rendering the same sources never reaches the runtime: compile rejects first.
    let thrown = null
    try {
      render(`read3d(${name}, geo0).render3d().write(o0)\nrender(o0)`)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.name, 'DslError')
  }
  // No plan anywhere carries a prototype-key volume.
  const plan = dslError('read3d(toString, geo0).render3d().write(o0)\nrender(o0)')
  assert.ok(plan)
})

test('malformed surface targets stay compile errors', () => {
  for (const name of ['o8', 'o08', 'o-1', 'o99']) {
    const error = dslError(`solid(color: #ff0000).write(${name})\nrender(o0)`)
    assert.ok(error, `write(${name}) must be rejected`)
    assert.equal(error.name, 'DslError')
    const target = dslError(`solid(color: #ff0000).write(o0)\nrender(${name})`)
    assert.ok(target, `render(${name}) must be rejected`)
    assert.equal(target.name, 'DslError')
  }
})

test('no prototype-key target throws an uncaught non-DSL error at render time', () => {
  for (const body of [
    'solid(color: #ff0000).write(o0)\nrender(constructor)',
    'read(toString).invert().write(o0)\nrender(o0)',
    'solid(color: #ff0000).write(toString)\nrender(o0)',
  ]) {
    let thrown = null
    try {
      render(body)
    } catch (error) {
      thrown = error
    }
    assert.ok(thrown, `${body} must not render`)
    assert.equal(thrown.name, 'DslError', `${body} -> ${thrown.name}: ${thrown.message}`)
  }
})
