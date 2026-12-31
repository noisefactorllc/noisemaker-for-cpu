// A chain held by a let is a texture source, not an output: `a` stores
// `noise().blur()` but nothing is written until a chain says so. Calling the
// let (`a()`) is S001 in the 2.x port; a bare generator statement with no
// write is S006.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

const program = (tail) => `search synth, filter, mixer
seed 7
let a = noise().blur()
${tail}
render(o0)`

const compile = (tail) => {
  const draws = []
  const compiled = compileDsl(program(tail), registry, { onDraw: (draw) => draws.push(draw.key) })
  const seeds = compiled.chains.map((chain) =>
    chain.steps.filter((step) => step.kind === 'effect' && 'seed' in step.params).map((step) => step.params.seed))
  const surfaces = compiled.chains.map((chain) =>
    chain.steps.filter((step) => step.kind === 'write').map((step) => step.surface))
  return { compiled, seeds, surfaces, draws }
}

test('the written chain draws one noise seed 22 and stores the texture', () => {
  const { seeds, surfaces, draws } = compile('noise().write(o0)')
  assert.deepEqual(seeds, [[22]])
  assert.deepEqual(surfaces, [['o0']])
  assert.deepEqual(draws, ['synth.noise@noise_2/seed/inherit'])
})

test('a chain used as a texture is not written to the output', () => {
  const { compiled, seeds, surfaces, draws } = compile('noise().blendMode(blendTex: a).write(o0)')
  // The output chain is the written noise only; the stored chain stays a texture.
  assert.deepEqual(seeds, [[22]])
  assert.deepEqual(surfaces, [['o0']])
  const blend = compiled.chains[0].steps.find((step) => step.definition?.id === 'mixer/blendMode')
  const [texture] = blend.inlineChains
  assert.deepEqual(texture.chain.steps.map((step) => step.definition.id), ['synth/noise', 'filter/blur'])
  assert.deepEqual(texture.chain.steps.map((step) => step.params.seed), [96, undefined])
  // The stored noise is drawn once, under `a`'s own key.
  assert.deepEqual(draws, ['synth.noise@noise_2/seed/inherit', 'let:a/synth.noise@noise_1/seed/inherit'])
})

test('a stored chain used twice draws once per use under its own key', () => {
  const { seeds, draws } = compile('noise().blendMode(blendTex: a).blendMode(blendTex: a).write(o0)')
  // The written noise is 22; both uses read the stored noise 96, uncounted.
  assert.deepEqual(seeds, [[22]])
  assert.deepEqual(draws, ['synth.noise@noise_2/seed/inherit',
    'let:a/synth.noise@noise_1/seed/inherit', 'let:a/synth.noise@noise_1/seed/inherit'])
})

test('a call of a chain let is S001, a bare generator statement is S006', () => {
  assert.throws(() => compile('a().write(o0)'), (error) => {
    assert.equal(error.code, 'S001', error.message)
    assert.match(error.message, /Binding "a" is not callable/)
    return true
  })
  assert.throws(() => compile('noise().blur()'), (error) => {
    assert.equal(error.code, 'S006', error.message)
    assert.match(error.message, /Generator chain must end with write\(oN\)/)
    return true
  })
})

// A generator chain that ends anywhere but a write is S006, whether it is a
// rebinding to a bare effect, a chain spanning lines, an if/maybe block, or a
// skipped starter: the terminal step is what decides, not how it was written.
test('a bare generator chain at a top-level statement is S006', () => {
  for (const body of ['noise()', 'noise().blur()', 'noise()\n.blur()', 'noise() // trailing',
    'let n = noise\nn()', 'noise(_skip: true)']) {
    assert.throws(() => compileDsl(`search synth, filter, mixer\nseed 7\n${body}\nrender(o0)`, registry),
      (error) => error.code === 'S006' && /Generator chain must end with write\(oN\)/.test(error.message), body)
  }
})

test('a generator chain that reaches a write is not S006', () => {
  for (const body of ['noise().write(o0)', 'noise()\n.blur()\n.write(o0)', 'let n = noise\nn().write(o0)',
    'noise(_skip: true).write(o0)', 'noise().write(o0).write(o1)']) {
    assert.doesNotThrow(() => compileDsl(`search synth, filter, mixer\nseed 7\n${body}\nrender(o0)`, registry), body)
  }
})

// A let of a generator is a declaration, not a chain: it takes no write of its
// own, so it is never S006. Only the statement that uses it is.
test('a let that holds a generator chain is not S006', () => {
  for (const body of ['let a = noise()', 'let a = noise().blur()',
    'let a = noise()\nlet b = a\nlet c = b', 'let a = noise(_skip: true)']) {
    assert.doesNotThrow(() => compileDsl(`search synth, filter, mixer\nseed 7\n${body}\nrender(o0)`, registry), body)
  }
  // Using a single-effect let at a statement is what needs the write; a chain
  // let stays S001 when called, as it does anywhere else.
  assert.throws(() => compileDsl(`search synth, filter, mixer\nseed 7\nlet a = noise()\na()\nrender(o0)`, registry),
    (error) => error.code === 'S006')
  assert.throws(() => compileDsl(`search synth, filter, mixer\nseed 7\nlet a = noise().blur()\na()\nrender(o0)`, registry),
    (error) => error.code === 'S001')
})

// A saved generator call copied with its own arguments (`let c = a()` then
// `let d = c(octaves: 2)`) is a declaration too, and the write that follows it
// is what closes the chain.
test('a copied generator call is a declaration, not an S006 chain', () => {
  const body = 'let a = noise().noise()\nlet c = a()\nlet a = noise\nlet d = c(octaves: 2)\nd().write(o0)'
  assert.doesNotThrow(() => compileDsl(`search synth, filter, mixer\nseed 7\n${body}\nrender(o0)`, registry))
  assert.throws(() => compileDsl(`search synth, filter, mixer\nseed 7\n${body}\nd()\nrender(o0)`, registry),
    (error) => error.code === 'S006')
})

test('a generator chain inside an if or maybe block without a write is S006', () => {
  for (const body of ['if (1) {\nnoise()\n}', 'maybe (1) {\nnoise()\n}',
    'if (1) {\nnoise().write(o0)\n} else {\nnoise()\n}']) {
    assert.throws(() => compileDsl(`search synth, filter, mixer\nseed 7\n${body}\nrender(o0)`, registry),
      (error) => error.code === 'S006', body)
  }
})

// The declaration rule holds wherever the copy is written, not only at a top
// level statement: a copy inside an if, a maybe or a part is still a
// declaration and needs no write of its own, while calling it there without a
// write is S006 exactly as calling a let of the effect directly is.
test('a copied generator call is a declaration inside a block or a part', () => {
  const head = 'let a = noise().noise()\nlet c = a()\nlet a = noise\n'
  const run = (body) => compileDsl(`search synth, filter, mixer\nseed 7\n${body}\nrender(o0)`, registry)
  for (const body of [`${head}if (1) {\nlet d = c(octaves: 2)\n}`,
    `${head}maybe (1) {\nlet d = c(octaves: 2)\n}`,
    `${head}part p {\nlet d = c(octaves: 2)\n}\nuse(p)`,
    `${head}part p {\nlet d = c(octaves: 2)\nd().write(o0)\n}\nuse(p)`]) {
    assert.doesNotThrow(() => run(body), body)
  }
  // The statement call is what needs the write, in a block or beside one.
  for (const body of [`${head}let d = c(octaves: 2)\nd()`,
    `${head}if (1) {\nlet d = c(octaves: 2)\nd()\n}`]) {
    assert.throws(() => run(body), (error) => error.code === 'S006', body)
  }
})
