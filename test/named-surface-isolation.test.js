// GAP: named intermediate surfaces. `write(tex0)` stores the current image under
// an authored name, `read(tex0)` (or `read(tex: tex0)`) starts a chain from it.
// Distinct names stay isolated from each other and from the o0..o7 outputs, a
// read resolves the surface that was written, and an unused named write leaves
// the active output passes byte-identical.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()
const HEADER = 'search synth, synth3d, filter, mixer, render\nseed 3\n'

function compile(body) {
  return compileDsl(HEADER + body, registry)
}

const renderer = new CpuRenderer({ registry, kernels, kernelFactories })

function render(body) {
  return Array.from(renderer.render(HEADER + body, { width: 6, height: 5, seed: 2 }).toRgba8())
}

const pixels = (body) => JSON.stringify(render(body))

const WRITE_NAMED = (name) => `noise(seed: 3).write(${name})`

test('write(tex0)/read(tex0) compile to a named write step and a named read step', () => {
  const plan = compile('noise(seed: 3).write(tex0)\nread(tex0).write(o0)')
  assert.deepEqual(plan.chains.map((chain) => chain.steps.map((step) => [step.kind, step.surface ?? null])), [
    [['effect', null], ['write', 'tex0']],
    [['read', 'tex0'], ['write', 'o0']],
  ])
  assert.equal(plan.renderSurface, 'o0')
})

test('the named read keyword form and the named-argument form agree', () => {
  const positional = compile('noise(seed: 3).write(tex0)\nread(tex0).write(o0)')
  const named = compile('noise(seed: 3).write(tex0)\nread(surface: tex0).write(o0)')
  const shape = (plan) => plan.chains.map((chain) => chain.steps.map((step) => [step.kind, step.surface ?? null]))
  assert.deepEqual(shape(named), shape(positional))
  assert.equal(named.renderSurface, positional.renderSurface)
})

test('a named surface read renders the written chain, not a later output', () => {
  const viaName = render('noise(seed: 3).write(tex0)\nread(tex0).write(o0)')
  const direct = render('noise(seed: 3).write(o0)')
  assert.deepEqual(viaName, direct)
})

test('tex0 and tex1 stay isolated from each other', () => {
  const twoNames = render('noise(seed: 3).write(tex0)\nnoise(seed: 7).invert().write(tex1)\nread(tex0).write(o0)\nread(tex1).write(o1)')
  assert.deepEqual(twoNames, render('noise(seed: 3).write(o0)\nnoise(seed: 7).invert().write(o1)'))
})

test('a named surface stays isolated from output surfaces o0..o7', () => {
  const named = render('noise(seed: 3).write(tex0)\nnoise(seed: 9).invert().write(o0)\nread(tex0).write(o1)\nrender(o1)')
  assert.deepEqual(named, render('noise(seed: 3).write(o1)\nnoise(seed: 9).invert().write(o0)\nrender(o1)'))
  const viaO7 = render('noise(seed: 3).write(o7)\nnoise(seed: 4).write(tex0)\nnoise(seed: 5).write(tex1)\nread(o7).write(o0)')
  assert.deepEqual(viaO7, render('noise(seed: 3).write(o0)'))
})

test('the same chain can write a named surface and an output without collision', () => {
  assert.deepEqual(render('noise(seed: 3).write(tex0).write(o0)'), render('noise(seed: 3).write(o0)'))
  const snapshot = render('noise(seed: 3).write(tex0).invert().write(o0)\nread(tex0).write(o1)\nrender(o1)')
  assert.deepEqual(snapshot, render('noise(seed: 3).write(o1)'))
})

test('rewriting a name replaces the surface it holds', () => {
  const rewritten = render('noise(seed: 3).write(tex0)\nnoise(seed: 7).invert().write(tex0)\nread(tex0).write(o0)')
  assert.deepEqual(rewritten, render('noise(seed: 7).invert().write(o0)'))
})

test('a named surface can be read twice and by a surface parameter', () => {
  const twice = render('noise(seed: 3).write(tex0)\nread(tex0).write(o1)\nread(tex0).write(o0)')
  assert.deepEqual(twice, render('noise(seed: 3).write(o0)'))
  const asParameter = render('noise(seed: 3).write(tex0)\nnoise(seed: 1).blendMode(blendTex: read(tex0)).write(o0)')
  const control = render('noise(seed: 3).write(o2)\nnoise(seed: 1).blendMode(blendTex: read(o2)).write(o0)')
  assert.deepEqual(asParameter, control)
})

test('unused named writes do not corrupt the active output pass', () => {
  assert.deepEqual(render('noise(seed: 3).write(tex0)\nnoise(seed: 3).write(o0)'), render('noise(seed: 3).write(o0)'))
  const unused = render('noise(seed: 4).write(tex0)\nnoise(seed: 5).write(tex1)\nnoise(seed: 3).write(o0)')
  assert.deepEqual(unused, render('noise(seed: 3).write(o0)'))
})

test('named surfaces rejected: outputs past o7 and non-surface arguments', () => {
  assert.throws(() => compile('noise().write(o8)'), /o0 through o7/)
  assert.throws(() => compile('noise().write(5)'), /write\(surface\) requires a current image/)
  assert.throws(() => compile('noise(seed: 3).write(state)\nread(state).write(o0)'), /write\(surface\)/)
})

test('an unwritten name is not silently aliased onto an output surface', () => {
  assert.throws(() => render('noise(seed: 3).write(tex0)\nread(tex1).write(o0)'), /Surface tex1 has not been written/)
})

test('compile-only named program still reports its own render surface', () => {
  assert.equal(compile('noise(seed: 3).write(tex0)').renderSurface, 'tex0')
})
