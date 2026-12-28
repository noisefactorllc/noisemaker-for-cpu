// Feedback self-read and cross-surface isolation in the 2.x compiler, expander
// and CPU runtime. The invariants are checked on real compiled chains and on
// rendered pixels, not on plan shape alone:
//   1. `read(o0) ... write(o0)` is a self-read that rebinds only o0, and it
//      accumulates exactly like an explicit o0 -> o2 chain.
//   2. A feedback chain on one output never changes what another output renders,
//      including an output written before the feedback chain (pool reuse).
//   3. Intermediate surfaces (o2..o7 and the hidden inline-argument surfaces the
//      expander creates for `blendTex: noise(...)`) keep their own bindings
//      beside o0/o1 feedback.
import assert from 'node:assert/strict'
import test from 'node:test'

import { CpuRenderer, compileDsl, createDefaultRegistry, kernelFactories, kernels } from '../src/index.js'

const registry = createDefaultRegistry()
const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
const HEADER = 'search synth, filter, mixer, render\nseed 3\n'
const compile = (body) => compileDsl(`${HEADER}${body}`, registry)
const render = (body) => renderer.render(`${HEADER}${body}`, { width: 8, height: 8 })
const hex = (body) => Buffer.from(render(body).toRgba8()).toString('hex')

const outline = (chain) => chain.steps.map((step) => `${step.kind}:${step.surface ?? step.definition.id}`)
const io = (plan) => plan.chains.map((chain) => chain.steps
  .filter((step) => step.kind === 'read' || step.kind === 'write')
  .map((step) => `${step.kind}:${step.surface}`))
const inlineSurfaces = (plan) => plan.chains.flatMap((chain) => chain.steps
  .flatMap((step) => step.inlineChains ?? [])
  .map((inline) => ({ surface: inline.surface, steps: outline(inline.chain) })))

test('a same-chain o0 self-read compiles to a read/write pair on o0 only', () => {
  const plan = compile('noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nnoise(seed: 2).write(o1)\nrender(o1)')
  assert.deepEqual(plan.diagnostics, [])
  assert.deepEqual(io(plan), [['write:o0'], ['read:o0', 'write:o0'], ['write:o1']])
  // The feedback chain is its own chain; the o1 chain holds exactly its own
  // generator and write, so no o0 step was appended to it.
  assert.deepEqual(outline(plan.chains[2]), ['effect:synth/noise', 'write:o1'])
  assert.equal(plan.renderSurface, 'o1')
  assert.equal(plan.chains[1].steps[0].surface, 'o0')
})

test('an o0 self-read accumulates exactly like an explicit two-surface chain', () => {
  const plain = hex('noise(seed: 1).write(o0)\nrender(o0)')
  const self = hex('noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nrender(o0)')
  const manual = hex('noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o2)\nrender(o2)')
  const twice = hex('noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nrender(o0)')
  // Non-vacuous: the blur changes pixels, and the second pass changes them again.
  assert.notEqual(self, plain)
  assert.notEqual(twice, self)
  assert.equal(self, manual, 'writing back to o0 must land the same bytes as writing o2')
  const passes = (body) => render(body).stats.passes
  const base = passes('noise(seed: 1).write(o0)\nrender(o0)')
  // The read/blur/write chain runs real passes, not a skipped step, and the
  // write back to o0 costs no extra pass over writing o2.
  assert.ok(passes('noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nrender(o0)') > base)
  assert.equal(
    passes('noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nrender(o0)'),
    passes('noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o2)\nrender(o2)'),
  )
})

test('an o0 feedback chain never changes the bytes of o1..o7', () => {
  const bundle = Array.from({ length: 8 }, (_, i) => `noise(seed: ${i + 1}).write(o${i})`).join('\n')
  const feedback = `${bundle}\nread(o0).blur(radiusX: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)`
  const solo = Array.from({ length: 8 }, (_, i) => hex(`noise(seed: ${i + 1}).write(o${i})\nrender(o${i})`))
  assert.equal(new Set(solo).size, 8, 'the eight seeds must render eight different images')
  for (let i = 1; i < 8; i += 1) {
    assert.equal(hex(`${feedback}\nrender(o${i})`), solo[i], `o${i} changed beside the o0 feedback chain`)
  }
})

test('an output written before the feedback chain keeps its own surface', () => {
  // o1 is written first, so its surface sits in the table while the two-pass o0
  // feedback chain recycles pooled entries.
  const solo = hex('noise(seed: 2).write(o1)\nrender(o1)')
  const mixed = 'noise(seed: 2).write(o1)\nnoise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nrender(o1)'
  assert.equal(hex(mixed), solo)
  assert.equal(render(mixed).stats.passes, 6)
})

test('intermediate outputs survive o0 and o1 feedback in either order', () => {
  const chain = 'noise(seed: 4).write(o2)\nnoise(seed: 5).write(o3)\nread(o2).blendMode(blendTex: o3, mode: mix).write(o4)'
  const feedback = 'noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nnoise(seed: 2).write(o1)\nread(o1).posterize(levels: 3).write(o1)'
  const solo = hex(`${chain}\nrender(o4)`)
  // Non-vacuous: o4 is neither o2 nor o3's image alone.
  assert.notEqual(solo, hex('noise(seed: 4).write(o2)\nrender(o2)'))
  assert.equal(hex(`${feedback}\n${chain}\nrender(o4)`), solo, 'feedback ahead of the intermediates')
  assert.equal(hex(`${chain}\n${feedback}\nrender(o4)`), solo, 'feedback after the intermediates')
})

test('a hidden inline-argument surface is its own binding beside o0 feedback', () => {
  const plan = compile('noise(seed: 1).write(o0)\nread(o0).blendMode(blendTex: noise(seed: 7), mode: mix).write(o0)\nnoise(seed: 2).write(o1)\nrender(o1)')
  assert.deepEqual(plan.diagnostics, [])
  const inlines = inlineSurfaces(plan)
  assert.equal(inlines.length, 1)
  assert.equal(inlines[0].surface, 'inline:0')
  assert.deepEqual(inlines[0].steps, ['effect:synth/noise'])
  // The inline surface is not an output name, and the feedback chain still
  // reads and writes o0.
  assert.equal(/^o[0-7]$/.test(inlines[0].surface), false)
  assert.deepEqual(io(plan)[1], ['read:o0', 'write:o0'])

  const withFeedback = hex('noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nnoise(seed: 2).blendMode(blendTex: noise(seed: 7), mode: mix).write(o1)\nrender(o1)')
  const without = hex('noise(seed: 1).write(o0)\nnoise(seed: 2).blendMode(blendTex: noise(seed: 7), mode: mix).write(o1)\nrender(o1)')
  assert.equal(withFeedback, without, 'the inline argument surface changed beside o0 feedback')
  assert.notEqual(without, hex('noise(seed: 2).write(o1)\nrender(o1)'), 'the inline argument must affect o1')
})

test('a consumer chain reading o0 before the feedback chain never clobbers o0', () => {
  // `read(o0).invert().write(o1)` sits between the o0 write and the o0
  // read/blur/write feedback chain. o1 holds its own surface, so the feedback
  // pass must still read the untouched o0 and leave o0's bytes alone.
  const feedback = 'noise(seed: 1).write(o0)\nread(o0).blur(radiusX: 1).write(o0)\nrender(o0)'
  const baseline = hex(feedback)
  const consumers = [
    'read(o0).invert().write(o1)',
    'read(o0).invert().write(o2)',
    'read(o0).invert().write(o1)\nread(o0).invert().write(o1)',
    'read(o0).write(o1)\nread(o1).invert().write(o1)',
  ]
  for (const consumer of consumers) {
    const body = `noise(seed: 1).write(o0)\n${consumer}\nread(o0).blur(radiusX: 1).write(o0)\nrender(o0)`
    assert.equal(hex(body), baseline, `consumer clobbered o0: ${consumer.replace(/\n/g, ' / ')}`)
  }
  // Non-vacuous: the feedback pass still runs and still changes o0.
  assert.notEqual(baseline, hex('noise(seed: 1).write(o0)\nrender(o0)'))
})

test('reading an output that no chain wrote fails loudly instead of aliasing', () => {
  // `read(o2)` before any write to o2 is not satisfied by a reused surface.
  assert.throws(
    () => render('read(o2).blur(radiusX: 1).write(o2)\nnoise(seed: 2).write(o2)\nrender(o2)'),
    /Surface o2 has not been written/,
  )
})
