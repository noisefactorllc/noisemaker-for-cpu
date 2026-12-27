import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

function blend(lets, argument) {
  const compiled = compileDsl(`search synth, mixer
seed 7
${lets}
noise().blendMode(blendTex: ${argument}).write(o0)
render(o0)`, registry)
  const [outer, mixer] = compiled.chains[0].steps
  assert.equal(mixer.definition.id, 'mixer/blendMode')
  assert.equal(mixer.inlineChains.length, 1)
  const [texture] = mixer.inlineChains[0].chain.steps
  return { outer, texture }
}

test('a saved texture call uses the current partial and its seed', () => {
  const { outer, texture } = blend('let d = noise()\nlet noise = d()', 'd()')
  assert.deepEqual([outer.definition.id, texture.definition.id], ['synth/noise', 'synth/noise'])
  assert.deepEqual([outer.params.seed, texture.params.seed], [21, 21])
})

test('a saved texture keeps its arguments when the callee changes', () => {
  const { outer, texture } = blend('let c = perlin(octaves: 3)\nlet perlin = noise()', 'c()')
  assert.equal(texture.definition.id, 'synth/noise')
  assert.deepEqual([outer.params.seed, texture.params.seed, texture.params.octaves], [22, 58, 3])
})

test('a bare texture reference also uses the rebound partial', () => {
  const { outer, texture } = blend('let n = noise()\nlet noise = perlin()', 'n')
  assert.deepEqual([outer.definition.id, texture.definition.id], ['synth/perlin', 'synth/perlin'])
  assert.deepEqual([outer.params.seed, texture.params.seed], [82, 82])
})
