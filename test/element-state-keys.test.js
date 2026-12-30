// Element state keying by `_id:`, part `use` path scoping, S010 duplicate
// position fallback, and per-element media texture IDs.
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CpuRenderer,
  ELEMENT_IDENTITY,
  Surface,
  compileDsl,
  createDefaultRegistry,
  elementIdentity,
  elementStateKey,
  kernelFactories,
  kernels,
} from '../src/index.js'

const registry = createDefaultRegistry()
const compile = (body) => compileDsl(`search synth, filter, mixer\n${body}`, registry)

test('elementStateKey and ELEMENT_IDENTITY follow the upstream key format', () => {
  assert.equal(elementStateKey('pond', 'synth.reactionDiffusion'), 'id_pond@synth.reactionDiffusion')
  assert.equal(elementIdentity({ _id: 'pond' }), 'pond')
  assert.equal(elementIdentity({ _id: 'pond', idScope: 'left/inner' }), 'left/inner/pond')
  const re = new RegExp(`^${ELEMENT_IDENTITY}$`)
  assert.equal(re.test('pond'), true)
  assert.equal(re.test("left'/inner/pond_2"), true)
  assert.equal(re.test('9bad'), false)
  assert.equal(re.test(''), false)
})

test('keyed elements populate plan.elementKeys and stepStateKeys, and unkeyed programs omit elementKeys', () => {
  const plain = compile('noise().invert().write(o0)\nrender(o0)')
  assert.equal('elementKeys' in plain, false)
  assert.deepEqual(plain.stepStateKeys, {
    0: { op: 'synth.noise', key: 'node_0' },
    1: { op: 'filter.invert', key: 'node_1' },
  })

  const keyed = compile('noise(_id: "base").invert(_id: "flip").write(o0)\nrender(o0)')
  assert.deepEqual(keyed.elementKeys, {
    base: { op: 'synth.noise', key: 'id_base@synth.noise' },
    flip: { op: 'filter.invert', key: 'id_flip@filter.invert' },
  })
  assert.equal(keyed.chains[0].steps[0].stateKey, 'id_base@synth.noise')
  assert.equal(keyed.chains[0].steps[1].stateKey, 'id_flip@filter.invert')
  assert.deepEqual(keyed.stepStateKeys, {
    0: { op: 'synth.noise', key: 'id_base@synth.noise' },
    1: { op: 'filter.invert', key: 'id_flip@filter.invert' },
  })
})

test('elements inside a part key by their enclosing use path', () => {
  const plan = compile(`part layer {
  noise(_id: "rd").write(o0)
}
use(layer, _id: "left")
use(layer, _id: "right")
render(o0)`)

  assert.deepEqual(plan.elementKeys, {
    'left/rd': { op: 'synth.noise', key: 'id_left/rd@synth.noise' },
    'right/rd': { op: 'synth.noise', key: 'id_right/rd@synth.noise' },
  })
  assert.equal(plan.chains[0].steps[0].idScope, 'left')
  assert.equal(plan.chains[0].steps[0].stateKey, 'id_left/rd@synth.noise')
  assert.equal(plan.chains[1].steps[0].idScope, 'right')
  assert.equal(plan.chains[1].steps[0].stateKey, 'id_right/rd@synth.noise')
})

test('an S010 duplicate _id keeps a positional key while the first element keeps the _id key', () => {
  const plan = compile('noise(_id: "dup").write(o1)\nnoise(_id: "dup").write(o0)\nrender(o0)')
  assert.equal(plan.diagnostics.some((d) => d.code === 'S010'), true)
  assert.equal(plan.chains[0].steps[0].stateKey, 'id_dup@synth.noise')
  assert.equal(plan.chains[1].steps[0].stateKey, undefined)
  assert.equal(plan.chains[1].steps[0].idDuplicate, true)
  assert.deepEqual(plan.elementKeys, {
    dup: { op: 'synth.noise', key: 'id_dup@synth.noise' },
  })
  assert.deepEqual(plan.stepStateKeys, {
    0: { op: 'synth.noise', key: 'id_dup@synth.noise' },
    2: { op: 'synth.noise', key: 'node_2' },
  })
})

test('keyed media elements keep their texture id across edits and resolve distinct external textures', () => {
  const sourceA = 'search synth, filter\nmedia(_id: "photo", imageSize: vec2(1, 1)).write(o0)\nrender(o0)'
  const sourceB = 'search synth, filter\nnoise().write(o1)\nmedia(_id: "photo", imageSize: vec2(1, 1)).write(o0)\nrender(o0)'
  const planA = compileDsl(sourceA, registry)
  const planB = compileDsl(sourceB, registry)

  assert.equal(planA.elementKeys.photo.mediaTextureId, 'id_photo@synth.media_imageTex')
  assert.equal(planB.elementKeys.photo.mediaTextureId, 'id_photo@synth.media_imageTex')
  assert.equal(planA.mediaSteps[0].textureId, 'id_photo@synth.media_imageTex')
  assert.equal(planB.mediaSteps[0].textureId, 'id_photo@synth.media_imageTex')

  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const red = Surface.fromRgba8(1, 1, new Uint8Array([255, 0, 0, 255]))
  const blue = Surface.fromRgba8(1, 1, new Uint8Array([0, 0, 255, 255]))
  const externalTextures = {
    'id_photo@synth.media_imageTex': red,
    imageTex: blue,
  }
  assert.deepEqual([...renderer.render(sourceA, { width: 1, height: 1, externalTextures }).toRgba8()], [255, 0, 0, 255])
  assert.deepEqual([...renderer.render(sourceB, { width: 1, height: 1, externalTextures }).toRgba8()], [255, 0, 0, 255])

  // Without a keyed entry, renderer falls back cleanly to shared imageTex.
  assert.deepEqual([...renderer.render(sourceA, { width: 1, height: 1, externalTextures: { imageTex: blue } }).toRgba8()], [0, 0, 255, 255])
})

// A keyed media element inside a part takes one texture id per use instance, so
// two instances of the same part resolve two different external textures.
test('keyed media inside part instances keeps a distinct texture id per use', () => {
  const source = 'search synth, filter\npart layer {\n  media(_id: "photo", imageSize: vec2(1, 1)).write(o0)\n}\nuse(layer, _id: "left")\nuse(layer, _id: "right")\nrender(o0)'
  const plan = compileDsl(source, registry)
  assert.deepEqual(Object.keys(plan.elementKeys), ['left/photo', 'right/photo'])
  assert.deepEqual(plan.mediaSteps.map(({ textureId }) => textureId),
    ['id_left/photo@synth.media_imageTex', 'id_right/photo@synth.media_imageTex'])

  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const red = Surface.fromRgba8(1, 1, new Uint8Array([255, 0, 0, 255]))
  const blue = Surface.fromRgba8(1, 1, new Uint8Array([0, 0, 255, 255]))
  const externalTextures = {
    'id_left/photo@synth.media_imageTex': red,
    'id_right/photo@synth.media_imageTex': blue,
  }
  const options = { width: 1, height: 1, externalTextures }
  // The last chain writes o0, so the right instance's texture is the visible one.
  assert.deepEqual([...renderer.render(source, options).toRgba8()], [0, 0, 255, 255])
  const swapped = { ...options, externalTextures: { ...externalTextures, 'id_right/photo@synth.media_imageTex': red } }
  assert.deepEqual([...renderer.render(source, swapped).toRgba8()], [255, 0, 0, 255])
})

test('positional media bindings count surface reads and writes in upstream step order', async () => {
  const source = 'search synth, filter\nnoise().write(o1)\nread(o1).invert().write(o2)\nmedia(imageSize: vec2(1, 1)).write(o0)\nrender(o0)'
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const externalTextures = {
    imageTex_step_5: Surface.fromRgba8(1, 1, new Uint8Array([255, 0, 0, 255])),
    imageTex: Surface.fromRgba8(1, 1, new Uint8Array([0, 0, 255, 255])),
  }
  const options = { width: 1, height: 1, externalTextures }
  assert.deepEqual([...renderer.render(source, options).toRgba8()], [255, 0, 0, 255])
  assert.deepEqual([...(await renderer.renderAsync(source, options)).toRgba8()], [255, 0, 0, 255])
  assert.equal(compileDsl(source, registry).mediaSteps[0].textureId, 'imageTex_step_5')
})

// GAP-085 boundary: a duplicate `_id:` on a media element (the S010 loser) must
// not borrow the winner's texture id. It falls back to its positional
// `imageTex_step_<n>` slot, so the two elements still read two textures.
test('a duplicate media _id keeps its positional texture id apart from the winner', () => {
  const source = 'search synth, filter\nmedia(_id: "p", imageSize: vec2(1, 1)).write(o1)\nmedia(_id: "p", imageSize: vec2(1, 1)).write(o0)\nrender(o0)'
  const plan = compileDsl(source, registry)
  assert.deepEqual(plan.diagnostics.map(({ code }) => code), ['S010'])
  assert.deepEqual(Object.keys(plan.elementKeys), ['p'])
  assert.equal(plan.elementKeys.p.mediaTextureId, 'id_p@synth.media_imageTex')
  assert.deepEqual(plan.mediaSteps.map(({ textureId }) => textureId),
    ['id_p@synth.media_imageTex', 'imageTex_step_2'])
  assert.equal(plan.mediaSteps[1].stateKey, undefined)
  assert.deepEqual(plan.chains[1].steps[0].idDuplicate, true)

  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const red = Surface.fromRgba8(1, 1, new Uint8Array([255, 0, 0, 255]))
  const blue = Surface.fromRgba8(1, 1, new Uint8Array([0, 0, 255, 255]))
  const options = {
    width: 1,
    height: 1,
    externalTextures: { 'id_p@synth.media_imageTex': red, imageTex_step_2: blue },
  }
  // The duplicate wins o0, so swapping its positional slot changes the output
  // while the keyed slot stays untouched.
  assert.deepEqual([...renderer.render(source, options).toRgba8()], [0, 0, 255, 255])
  const swapped = { ...options, externalTextures: { 'id_p@synth.media_imageTex': blue, imageTex_step_2: red } }
  assert.deepEqual([...renderer.render(source, swapped).toRgba8()], [255, 0, 0, 255])
})

test('a keyed feedback element keeps its key when another output is inserted before it', () => {
  const before = compile('noise().feedback(_id: "hero").write(o0)\nrender(o0)')
  const after = compile('noise().write(o1)\nnoise().feedback(_id: "hero").write(o0)\nrender(o0)')

  const heroKey = before.elementKeys.hero.key
  assert.equal(heroKey, 'id_hero@filter.feedback')
  assert.equal(after.elementKeys.hero.key, heroKey)
  assert.equal(Object.values(after.stepStateKeys).find((step) => step.key === heroKey).op, 'filter.feedback')
  assert.equal(after.stepStateKeys[0].key, 'node_0')
  assert.notEqual(heroKey, after.stepStateKeys[0].key)
})
