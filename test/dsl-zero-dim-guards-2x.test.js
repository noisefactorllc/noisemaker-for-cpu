import test from 'node:test'
import assert from 'node:assert/strict'

import { ViewContext } from '../src/runtime/view-context.js'
import { createCanonicalBindings } from '../src/csl/glsl-kernel.js'
import { Surface } from '../src/runtime/surface.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'

// Zero-dimension / non-finite guards: hostile sizes must fail deterministically,
// before a degenerate buffer is allocated or a NaN reaches a projection matrix.

const BAD = [0, -1, -0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]

function renderer() {
  return new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
}

test('render output width/height reject zero, negative, and non-finite sizes', () => {
  const r = renderer()
  for (const value of BAD) {
    assert.throws(() => r.render('missing.effect()', { width: value, height: 16 }), /width must be a positive integer/)
    assert.throws(() => r.render('missing.effect()', { width: 16, height: value }), /height must be a positive integer/)
  }
})

test('Surface rejects zero, negative, and non-finite dimensions', () => {
  for (const value of BAD) {
    assert.throws(() => new Surface(value, 1), /positive integer/)
    assert.throws(() => new Surface(1, value), /positive integer/)
  }
  assert.equal(new Surface(2, 3).data.length, 24)
})

test('ViewContext.latch rejects zero, negative, and non-finite sizes', () => {
  for (const value of BAD) {
    assert.throws(() => new ViewContext().latch(value, 32), /finite positive width/)
    assert.throws(() => new ViewContext().latch(32, value), /finite positive height/)
  }
  const ctx = new ViewContext().latch(64, 32)
  assert.equal(ctx.aspect, 2)
  assert.equal(ctx.matrices('webgl2', 'perspective').projection.every(Number.isFinite), true)
})

test('canonical GLSL bindings reject non-finite image sizes', () => {
  for (const value of BAD) {
    assert.throws(() => createCanonicalBindings({ width: value, height: 4 }), /positive integer/)
    assert.throws(() => createCanonicalBindings({ width: 4, height: value }), /positive integer/)
  }
})

test('volume atlas width rejects zero/negative volumeSize instead of allocating 0x0', () => {
  for (const volumeSize of [0, -1]) {
    const source = `
      search synth3d, render
      noise3d(volumeSize: ${volumeSize}).render3d().write(o0)
      render(o0)
    `
    assert.throws(
      () => renderer().render(source, { width: 4, height: 4 }),
      /texture dimension parameter "volumeSize" must be a finite integer >= 1/,
    )
  }
})

test('volume atlas rejects non-finite volumeSize at compile time', () => {
  const registry = createDefaultRegistry()
  for (const literal of ['1/0', '0/0']) {
    const source = `
      search synth3d, render
      noise3d(volumeSize: ${literal}).render3d().write(o0)
      render(o0)
    `
    assert.throws(() => compileDsl(source, registry), /requires a finite number/)
  }
})

test('a finite positive volumeSize still renders finite pixels', () => {
  const source = `
    search synth3d, render
    noise3d(volumeSize: 8).render3d().write(o0)
    render(o0)
  `
  const out = renderer().render(source, { width: 4, height: 4 })
  assert.equal(out.width, 4)
  assert.equal(out.height, 4)
  assert.equal(out.surface.data.every(Number.isFinite), true)
})
