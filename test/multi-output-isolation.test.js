// Multi-output isolation on 2.x: o0..o7 are independent surfaces, and a saved
// chain binding that is never used must add no chain, run no pass, and never
// replace the image a written output holds. A chain held by a let is a texture
// source (`blendTex: c`), not a callable; `c()` is S001.
import assert from 'node:assert/strict'
import test from 'node:test'

import { compileDsl, createDefaultRegistry, kernelFactories, kernels, CpuRenderer } from '../src/index.js'

const registry = createDefaultRegistry()
const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
const SEARCH = 'search synth, synth3d, mixer, filter, render'
const OUTPUTS = ['o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7']

function program(body) {
  const source = `${SEARCH}\nseed 3\n${body}`
  return /\nrender\(o\d\)/.test(source) ? source : `${source}\nrender(o0)`
}

async function render(body, method = 'render') {
  const result = await renderer[method](program(body), { width: 4, height: 4 })
  return { hex: Buffer.from(result.toRgba8()).toString('hex'), passes: result.stats.passes }
}

const writtenSurfaces = (body) => {
  const plan = compileDsl(program(body), registry)
  assert.deepEqual(plan.diagnostics, [])
  return plan.chains.flatMap((chain) => chain.steps.filter((step) => step.kind === 'write').map((step) => step.surface))
}

test('each of o0..o7 renders the same alone as it does beside the other seven', async () => {
  const together = OUTPUTS.map((surface, index) => `noise(seed: ${index + 7}).write(${surface})`).join('\n')
  assert.deepEqual(writtenSurfaces(together), OUTPUTS)
  const distinct = new Set()
  for (const [index, surface] of OUTPUTS.entries()) {
    const solo = await render(`noise(seed: ${index + 7}).write(${surface})\nrender(${surface})`)
    const shared = await render(`${together}\nrender(${surface})`)
    assert.equal(shared.hex, solo.hex, `${surface} differs when the other outputs are written`)
    distinct.add(solo.hex)
  }
  // Eight different seeds give eight different images, so the loop above is
  // not comparing identical pixels.
  assert.equal(distinct.size, 8)
})

test('writing one output leaves the other written output untouched', async () => {
  const body = 'noise(seed: 1).write(o0)\nsolid(color: #ff0000).write(o1)'
  assert.deepEqual(writtenSurfaces(body), ['o0', 'o1'])
  const o0 = await render(`${body}\nrender(o0)`)
  const o1 = await render(`${body}\nrender(o1)`)
  assert.equal(o0.hex, (await render('noise(seed: 1).write(o0)')).hex)
  assert.equal(o1.hex, (await render('solid(color: #ff0000).write(o1)\nrender(o1)')).hex)
  assert.notEqual(o0.hex, o1.hex)

  // Rewriting a shared surface (one chain writing o0 and o1) keeps the copy
  // that o1 already holds.
  const aliased = 'noise(seed: 1).write(o0).write(o1)\nnoise(seed: 2).write(o0)'
  const keptO1 = await render(`${aliased}\nrender(o1)`)
  assert.equal(keptO1.hex, (await render('noise(seed: 1).write(o0)')).hex)
  assert.notEqual(keptO1.hex, (await render('noise(seed: 2).write(o0)')).hex)
})

test('an unused saved chain binding adds no chain or pass and does not clobber a written output', async () => {
  const base = 'noise(seed: 5).write(o0)\nnoise(seed: 6).write(o1)'
  const unused = `let c = noise(seed: 9).blur(radiusX: 1)\n${base}`
  assert.deepEqual(writtenSurfaces(unused), ['o0', 'o1'])
  assert.deepEqual(writtenSurfaces(unused), writtenSurfaces(base))
  assert.equal(compileDsl(program(unused), registry).chains.length, 2)
  assert.equal(compileDsl(program(base), registry).chains.length, 2)

  for (const surface of ['o0', 'o1']) {
    const expected = await render(`${base}\nrender(${surface})`)
    for (const method of ['render', 'renderAsync']) {
      const actual = await render(`${unused}\nrender(${surface})`, method)
      assert.equal(actual.hex, expected.hex, `${surface} changed with an unused saved binding (${method})`)
      assert.equal(actual.passes, expected.passes, `pass count changed (${method})`)
    }
  }

  // The comparison above is sensitive: the binding's own chain, if it were
  // written, would give o0 different pixels.
  assert.notEqual((await render('noise(seed: 9).blur(radiusX: 1).write(o0)')).hex, (await render('noise(seed: 5).write(o0)')).hex)
})

test('an unused saved chain reaches no pass even when it reads a written output', async () => {
  const body = 'let t = read(o0).blendMode(blendTex: noise(seed: 9))\nnoise(seed: 1).write(o0)\nnoise(seed: 2).write(o0)'
  assert.deepEqual(writtenSurfaces(body), ['o0', 'o0'])
  assert.equal(compileDsl(program(body), registry).chains.length, 2)
  const expected = await render('noise(seed: 1).write(o0)\nnoise(seed: 2).write(o0)')
  const actual = await render(body)
  assert.equal(actual.hex, expected.hex)
  assert.equal(actual.passes, expected.passes)

  // Five unused bindings in a row also add nothing.
  const five = ['a', 'b', 'c', 'd', 'e'].map((name, index) => `let ${name} = noise(seed: ${40 + index}).blur(radiusX: 1)`).join('\n')
  const withFive = await render(`${five}\nnoise(seed: 5).write(o0)`)
  const sole = await render('noise(seed: 5).write(o0)')
  assert.equal(withFive.hex, sole.hex)
  assert.equal(withFive.passes, sole.passes)
})

test('a saved chain used as a texture by one output leaves the other output alone', async () => {
  const body = 'let c = noise(seed: 9)\nnoise(seed: 5).blendMode(blendTex: c).write(o0)\nnoise(seed: 8).write(o1)'
  assert.deepEqual(writtenSurfaces(body), ['o0', 'o1'])
  assert.equal(compileDsl(program(body), registry).chains.length, 2)
  assert.equal(
    (await render(`${body}\nrender(o0)`)).hex,
    (await render('noise(seed: 5).blendMode(blendTex: noise(seed: 9)).write(o0)')).hex,
  )
  const o1 = await render(`${body}\nrender(o1)`)
  assert.equal(o1.hex, (await render('noise(seed: 8).write(o1)\nrender(o1)')).hex)
  assert.notEqual(o1.hex, (await render('noise(seed: 8).blendMode(blendTex: noise(seed: 9)).write(o1)\nrender(o1)')).hex)

  // renderAsync agrees with render on both surfaces.
  assert.equal((await render(`${body}\nrender(o1)`, 'renderAsync')).hex, o1.hex)
})
