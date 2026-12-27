import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// A call saved by a let before a bare rebind (`let a = noise`) must still be
// usable as a texture argument afterwards: the copy resolves against the
// callee in force where it is written, keeping the saved occurrence, the
// saved options and the let key it was saved under.
const registry = await createDefaultRegistry()

function program(body) {
  return `search synth, mixer\nseed 7\nlet a = noise().noise()\n${body}\nrender(o0)`
}

function compile(source) {
  const draws = []
  const compiled = compileDsl(source, registry, { onDraw: (draw) => draws.push(draw.key) })
  return { compiled, draws }
}

// Every effect step of every chain, inline chains included, in program order.
function effects(compiled) {
  const out = []
  const visit = (chain) => {
    for (const step of chain.steps) {
      if (step.definition) out.push({ name: `${step.definition.namespace}.${step.definition.func}`, seed: step.params?.seed, octaves: step.params?.octaves })
      for (const inline of step.inlineChains ?? []) visit(inline.chain)
    }
  }
  for (const chain of compiled.chains) visit(chain)
  return out
}

const held = (source) => {
  const { compiled, draws } = compile(source)
  const all = effects(compiled)
  // The held texture is the only noise/perlin inside an inline chain.
  const textures = compiled.chains.flatMap((chain) => chain.steps.flatMap((step) =>
    (step.inlineChains ?? []).map((inline) => inline.chain.steps.filter((inner) => inner.definition))))
  return { all, textures: textures.flat(), draws }
}

test('a saved call of a bare-rebound name is a texture argument, not an unknown effect', () => {
  const { all, textures, draws } = held(program('let c = a()\nlet a = noise\nnoise().blendMode(blendTex: c).write(o0)'))
  assert.deepEqual(all.map((entry) => entry.name), ['synth.noise', 'mixer.blendMode', 'synth.noise'])
  assert.equal(all[0].seed, 61)
  assert.equal(textures.length, 1)
  assert.equal(textures[0].definition.func, 'noise')
  assert.equal(textures[0].params.seed, 32)
  assert.ok(draws.includes('let:c/synth.noise@a_1/seed/inherit'), draws.join(','))
})

test('a call of the saved let (c()) resolves the same way', () => {
  const { all, textures } = held(program('let c = a()\nlet a = noise\nnoise().blendMode(blendTex: c()).write(o0)'))
  assert.deepEqual(all.map((entry) => entry.name), ['synth.noise', 'mixer.blendMode', 'synth.noise'])
  assert.equal(all[0].seed, 61)
  assert.equal(textures[0].params.seed, 32)
})

test('the rebind decides the effect the saved call draws', () => {
  const { all, textures } = held(program('let c = a()\nlet a = perlin\nnoise().blendMode(blendTex: c).write(o0)'))
  assert.deepEqual(all.map((entry) => entry.name), ['synth.noise', 'mixer.blendMode', 'synth.perlin'])
  assert.equal(all[0].seed, 61)
  assert.equal(textures[0].params.seed, 43)
})

test('options saved with the call are kept', () => {
  const { all, textures } = held(program('let c = a(octaves: 3)\nlet a = noise\nnoise().blendMode(blendTex: c).write(o0)'))
  assert.equal(all[0].seed, 61)
  assert.equal(textures[0].params.seed, 32)
  assert.equal(textures[0].params.octaves, 3)
})

test('a rebind to a partial resolves the saved call as well', () => {
  const { all, textures } = held(program('let c = a()\nlet a = noise()\nnoise().blendMode(blendTex: c).write(o0)'))
  assert.equal(textures.length, 1)
  assert.equal(textures[0].definition.func, 'noise')
  assert.deepEqual([all[0].seed, textures[0].params.seed].sort((x, y) => x - y), [33, 58])
})

test('a saved call of a chain let is still refused', () => {
  assert.throws(() => compile(program('let c = a()\nnoise().blendMode(blendTex: c).write(o0)')), (error) => error.code === 'S001' && /Unknown effect "a"/.test(error.message))
})

test('calling a saved call whose callee is a chain let is still refused', () => {
  assert.throws(() => compile(program('let c = a()\nlet a = noise\nc().write(o0)')), (error) => error.code === 'S001' && /Unknown effect "a"/.test(error.message))
})

test('a rebind after a real element still copies the element', () => {
  const source = 'search synth, mixer\nseed 7\nlet a = noise()\nlet c = a()\nlet a = perlin\nnoise().blendMode(blendTex: c).write(o0)\nrender(o0)'
  const { compiled } = compile(source)
  const all = effects(compiled)
  assert.deepEqual(all.map((entry) => entry.name), ['synth.noise', 'mixer.blendMode', 'synth.noise'])
  assert.equal(all[0].seed, 22)
  assert.equal(all[2].seed, 83)
})
