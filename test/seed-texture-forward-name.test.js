import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

function compile(body) {
  const compiled = compileDsl(`search synth, mixer
seed 7
let c = d()
${body}.write(o0)
render(o0)`, registry)
  const [outer, mixer] = compiled.chains[0].steps
  const texture = mixer?.inlineChains?.[0]?.chain.steps[0]
  return { outer, texture }
}

test('a forward call resolves the later bare effect only as a texture', () => {
  for (const argument of ['c', 'c()']) {
    const { outer, texture } = compile(`let d = solid
noise().blendMode(blendTex: ${argument})`)
    assert.equal(outer.params.seed, 8)
    assert.equal(texture.definition.id, 'synth/solid')
  }
  assert.throws(() => compile('let d = solid\nc()'), { code: 'S001' })
})

test('a forward texture uses the saved occurrence for a bare effect and the current one for a partial', () => {
  for (const [callee, seeds] of [['noise', [8, 13]], ['noise()', [22, 50]]]) {
    const { outer, texture } = compile(`let d = ${callee}
noise().blendMode(blendTex: c())`)
    assert.equal(texture.definition.id, 'synth/noise')
    assert.deepEqual([outer.params.seed, texture.params.seed], seeds)
  }
})

test('a forward declaration counts even when unused or replaced', () => {
  assert.equal(compile('noise()').outer.params.seed, 8)
  assert.equal(compile('let c = noise()\nc()').outer.params.seed, 53)
  const { outer, texture } = compile('let c = noise()\nnoise().blendMode(blendTex: c())')
  assert.deepEqual([outer.params.seed, texture.params.seed], [22, 53])
})

test('a saved callee leading back to its binding leaves the unknown effect unresolved', () => {
  assert.throws(() => compile(`let perlin = noise()
let d = solid()
let d = d()
let solid = c()
noise().blendMode(blendTex: solid)`), { code: 'S001' })
})
