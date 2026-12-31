import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

function compile(body, seed = 7) {
  const compiled = compileDsl(`search synth, mixer
seed ${seed}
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

// The forward texture inherits the program seed through the draw context, so
// both ends of the seed range resolve it rather than read as "no seed".
test('a forward texture resolves the seed directive at either end of its range', () => {
  for (const [seed, expected] of [[0, 4], [1, 7], [4294967295, 52]]) {
    const { texture } = compile('let d = noise\nnoise().blendMode(blendTex: c())', seed)
    assert.equal(texture.definition.id, 'synth/noise')
    assert.deepEqual(texture.inheritedSeeds, ['seed'])
    assert.equal(texture.params.seed, expected, `seed ${seed}`)
  }
})

// The texture's seed is the saved occurrence's, which a `_seed:` on the outer
// call does not move: a scope of 0 changes the outer draw (8 to 86), not 13.
test('a zero _seed: scope on the outer call leaves the forward texture seed', () => {
  const { outer, texture } = compile('let d = noise\nnoise(_seed: 0).blendMode(blendTex: c())')
  assert.equal(outer.params.seed, 86)
  assert.equal(texture.params.seed, 13)
})

test('a saved callee leading back to its binding leaves the unknown effect unresolved', () => {
  assert.throws(() => compile(`let perlin = noise()
let d = solid()
let d = d()
let solid = c()
noise().blendMode(blendTex: solid)`), { code: 'S001' })
})
