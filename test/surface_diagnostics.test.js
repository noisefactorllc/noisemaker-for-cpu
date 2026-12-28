import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

// 2.x surface contract: `read(oN)` of a named surface that no chain wrote is a
// runtime diagnostic ("Surface oN has not been written"), and a repeat `write(oN)`
// is legal — the surface ends up holding the last write in chain order.

const HEADER = 'search synth, synth3d, filter, mixer, render\nseed 3\n'

function registry() {
  return createDefaultRegistry()
}

function compile(body) {
  return compileDsl(HEADER + body, registry())
}

function renderer() {
  return new CpuRenderer({ registry: registry(), kernels, kernelFactories })
}

function render(body, options = {}) {
  return renderer().render(HEADER + body, { width: 2, height: 2, seed: 3, ...options })
}

// Every pixel must be the one colour; returns that colour.
function color(result) {
  const rgba = [...result.toRgba8()]
  const first = rgba.slice(0, 4)
  for (let i = 4; i < rgba.length; i += 4) assert.deepEqual(rgba.slice(i, i + 4), first)
  return first
}

function ioSteps(plan) {
  return plan.chains
    .flatMap((chain) => chain.steps)
    .filter((step) => ['read', 'write', 'read3d', 'write3d'].includes(step.kind))
    .map((step) => `${step.kind}:${step.surface ?? step.volume}`)
}

test('a read of an unwritten named surface compiles without diagnostics', () => {
  const plan = compile('read(o5).invert().write(o0)\nrender(o0)')
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(ioSteps(plan), ['read:o5', 'write:o0'])
})

test('a read of an unwritten surface fails at render time with the 2.x message', () => {
  assert.throws(
    () => render('read(o5).invert().write(o0)\nrender(o0)'),
    /^Error: Surface o5 has not been written$/,
  )
  // Same diagnostic whatever position the read fills.
  assert.throws(
    () => render('noise().blendMode(blendTex: read(o5)).write(o0)\nrender(o0)'),
    /^Error: Surface o5 has not been written$/,
  )
  assert.throws(
    () => render('let s = read(o5)\nnoise().blendMode(blendTex: s).write(o0)\nrender(o0)'),
    /^Error: Surface o5 has not been written$/,
  )
  // A read that precedes the write of the same name is not a feedback read.
  assert.throws(
    () => render('read(o1).invert().write(o0)\nsolid(color: #00ff00).write(o1)\nrender(o0)'),
    /^Error: Surface o1 has not been written$/,
  )
  assert.throws(
    () => render('read(o2).write(o0)\nrender(o0)\nsolid(color: #00ff00).write(o2)'),
    /^Error: Surface o2 has not been written$/,
  )
  // Unwritten render target reports the same shape.
  assert.throws(
    () => render('solid(color: #ff0000).write(o0)\nrender(o2)'),
    /^Error: Surface o2 has not been written$/,
  )
  // Volumes: read3d of an unstored bundle reports the volume name.
  assert.throws(
    () => render('read3d(vol5, geo5).render3d().write(o0)\nrender(o0)'),
    /^Error: Surface vol5 has not been written$/,
  )
})

test('reading back a surface written by an earlier chain is valid feedback', () => {
  const result = render('solid(color: #ff0000).write(o1)\nread(o1).invert().write(o0)\nrender(o0)')
  // invert() of pure red is pure cyan; the read pulled the real o1 contents.
  assert.deepEqual(color(result), [0, 255, 255, 255])
  assert.equal(result.stats.passes, 2)

  // Chained feedback through a named surface, three chains deep.
  const looped = render(
    'solid(color: #ff0000).write(o1)\n'
    + 'read(o1).invert().write(o1)\n'
    + 'read(o1).write(o0)\nrender(o0)',
  )
  assert.deepEqual(color(looped), [0, 255, 255, 255])
})

test('read(o0) written in the same chain reads the live surface', () => {
  const result = render('solid(color: #ff0000).write(o0)\nread(o0).invert().write(o0)\nrender(o0)')
  assert.deepEqual(color(result), [0, 255, 255, 255])
  assert.equal(result.stats.passes, 2)
})

test('duplicate write(o0) across chains compiles and keeps the last write', () => {
  const plan = compile('solid(color: #ff0000).write(o0)\nsolid(color: #0000ff).write(o0)\nrender(o0)')
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(ioSteps(plan), ['write:o0', 'write:o0'])

  const result = render('solid(color: #ff0000).write(o0)\nsolid(color: #0000ff).write(o0)\nrender(o0)')
  assert.deepEqual(color(result), [0, 0, 255, 255])
  assert.equal(result.stats.passes, 2)
})

test('duplicate write(o0) with an interleaved surface keeps chain order', () => {
  const result = render(
    'solid(color: #ff0000).write(o0)\n'
    + 'solid(color: #0000ff).write(o1)\n'
    + 'solid(color: #00ff00).write(o0)\n'
    + 'render(o0)',
  )
  assert.deepEqual(color(result), [0, 255, 0, 255])
  assert.equal(result.stats.passes, 3)
})

test('a repeated write(o0) inside one chain is accepted and overdraws', () => {
  const plan = compile('solid(color: #0000ff).write(o0).write(o0)\nrender(o0)')
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(ioSteps(plan), ['write:o0', 'write:o0'])

  const result = render('solid(color: #0000ff).write(o0).write(o0)\nrender(o0)')
  assert.deepEqual(color(result), [0, 0, 255, 255])
  assert.equal(result.stats.passes, 1)
})

test('duplicate writes and unwritten reads are deterministic across renders', () => {
  const body = 'solid(color: #ff0000).write(o0)\nread(o0).invert().write(o0)\n'
    + 'solid(color: #102030).write(o0)\nrender(o0)'
  const first = [...render(body).toRgba8()]
  const second = [...render(body).toRgba8()]
  assert.deepEqual(first, second)

  const message = () => {
    try {
      render('read(o6).invert().write(o0)\nrender(o0)')
      return null
    } catch (error) {
      return error.message
    }
  }
  assert.equal(message(), message())
  assert.equal(message(), 'Surface o6 has not been written')
})

test('a skipped write does not count as writing a duplicate target', () => {
  const body = 'solid(color: #ff0000).write(o0)\nsolid(color: #0000ff, _skip: true).write(o0)\nrender(o0)'
  const plan = compile(body)
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(ioSteps(plan), ['write:o0', 'write:o0'])
  // _skip drops the second chain's passes, so the kept colour is the first write.
  const result = render(body)
  assert.deepEqual(color(result), [255, 0, 0, 255])
  assert.equal(result.stats.passes, 1)
})

test('_skip on an unwritten read keeps the compile diagnostic and still throws', () => {
  const body = 'read(o5, _skip: true).invert().write(o0)\nrender(o0)'
  const plan = compile(body)
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(ioSteps(plan), ['read:o5', 'write:o0'])
  assert.throws(
    () => render(body),
    /^Error: Surface o5 has not been written$/,
  )
})

test('a reused renderer does not leak surfaces between programs', () => {
  const shared = renderer()
  const written = 'solid(color: #ff0000).write(o3)\nread(o3).write(o0)\nrender(o0)'
  assert.deepEqual(color(shared.render(HEADER + written, { width: 2, height: 2, seed: 3 })), [255, 0, 0, 255])
  // The same surface name is unwritten in the next program, so it must throw
  // rather than reuse o3 from the previous render.
  assert.throws(
    () => shared.render(HEADER + 'read(o3).invert().write(o0)\nrender(o0)', { width: 2, height: 2, seed: 3 }),
    /^Error: Surface o3 has not been written$/,
  )
})

test('duplicate volume writes compile with matching read3d and no diagnostics', () => {
  const plan = compile(
    'noise3d().write3d(vol0, geo0)\nnoise3d().write3d(vol0, geo0)\n'
    + 'read3d(vol0, geo0).render3d().write(o0)\nrender(o0)',
  )
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(ioSteps(plan), ['write3d:vol0', 'write3d:vol0', 'read3d:vol0', 'write:o0'])
})

test('out-of-range and non-reference surface arguments stay compile errors', () => {
  assert.throws(() => compile('solid().write(o8)\nrender(o8)'), /Surface reference must be o0 through o7/)
  assert.throws(() => compile('read(o8).write(o0)\nrender(o0)'), /Surface reference must be o0 through o7/)
  assert.throws(() => compile('solid().write(buf)\nrender(o0)'), /write\(surface\) requires a current image/)
  assert.throws(() => compile('read(buf).invert().write(o0)\nrender(o0)'), /read\(surface\) must begin a chain/)
  assert.throws(() => compile('solid().write(o0)\nrender(buf)'), /Expected surface reference/)
})
