// CPU 2.x parity guard for noisemaker 2.x runtime/expander volume/geometry copy
// (f20e9567): a write3d/read3d volume copy must keep its own atlas dimensions and
// contents when the source name is later overwritten — including at the same atlas
// size, where the source's recycled surface could clobber the copy — and distinct
// volume names must never alias one buffer.
import assert from 'node:assert/strict'
import test from 'node:test'

import { createDefaultRegistry, kernelFactories, CpuRenderer } from '../src/index.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'

const SEARCH = 'search synth3d, render'

// The runtime requires a volume atlas of `size` x `size ** 2`, and MRT destinations
// must share dimensions, so the geometry atlas matches the volume atlas shape.
const atlas = () => ({
  width: { param: 'volumeSize', default: 4 },
  height: { param: 'volumeSize', power: 2, default: 16 },
  format: 'rgba16f',
})

function fixture() {
  const registry = new EffectRegistry()
  for (const effect of createDefaultRegistry().list()) registry.register(effect)
  registry.register(new EffectDefinition({
    namespace: 'synth3d', func: 'tagSeed', kind: 'generator', domain: 'volume-generator',
    params: {
      volumeSize: { type: 'int', default: 4, uniform: 'volumeSize' },
      tag: { type: 'float', default: 0, min: 0, max: 1, uniform: 'tag' },
    },
    textures: { volumeCache: atlas(), geoBuffer: atlas() },
    passes: [{
      name: 'seed', program: 'seed', drawBuffers: 2,
      viewport: { width: atlas().width, height: atlas().height },
      inputs: {}, outputs: { color: 'volumeCache', geoOut: 'geoBuffer' },
    }],
    outputTex3d: 'volumeCache', outputGeo: 'geoBuffer',
  }))
  // Reports the bound volume/geometry atlas size plus sampled tags in the output pixels.
  registry.register(new EffectDefinition({
    namespace: 'render', func: 'probe', kind: 'filter', domain: 'volume-renderer',
    params: { volumeSize: { type: 'int', default: 4, uniform: 'volumeSize' } },
    textures: {},
    passes: [{
      name: 'render', program: 'render',
      inputs: { volumeCache: 'inputTex3d', analyticalGeo: 'inputGeo' },
      outputs: { fragColor: 'outputTex' },
    }],
    outputTex3d: 'inputTex3d', outputGeo: 'inputGeo',
  }))
  const factories = new Map(kernelFactories)
  factories.set('synth3d/tagSeed:seed', ($bindings, runtime) => (context, out) => {
    runtime.beginPixel(context)
    out[0] = $bindings.tag; out[1] = 0; out[2] = 0; out[3] = 1
    out[4] = 0; out[5] = $bindings.tag; out[6] = 0; out[7] = 1
  })
  // The MRT path allocates one destination per `factory.outputNames` entry.
  factories.get('synth3d/tagSeed:seed').outputNames = ['color', 'geoOut']
  // The probe writes one RGBA per pixel: pixel (0, 0) reports the volume, pixel
  // (1, 0) reports the geometry (width, height, tag, 0).
  factories.set('render/probe:render', ($bindings, runtime) => (context, out) => {
    runtime.beginPixel(context)
    const volume = $bindings.volumeCache
    const geometry = $bindings.analyticalGeo
    const sample = (surface) => (surface ? runtime.stdlib.texture(surface, [0.3, 0.3]) : null)
    if (Math.round(context.fragCoord[0] - 0.5) === 0) {
      const color = sample(volume)
      out[0] = color ? color[0] : -1
      out[1] = volume ? volume.width : -1
      out[2] = volume ? volume.height : -1
      out[3] = 0
    } else {
      const color = sample(geometry)
      out[0] = geometry ? geometry.width : -1
      out[1] = geometry ? geometry.height : -1
      out[2] = color ? color[1] : -1
      out[3] = 0
    }
  })
  return new CpuRenderer({ registry, kernelFactories: factories, tileRows: 2 })
}

// Floats 0..7 of the 2x2 probe output: volume tag/w/h at 0..2, geometry w/h/tag at 4..6.
const read = (renderer, body) => [...renderer.render(`${SEARCH}\n${body}\nrender(o0)`, { width: 2, height: 2 }).surface.data]
const render = (renderer, body) => {
  const data = read(renderer, body)
  return [data[0], data[1], data[2], data[4], data[5], data[6]]
}
// Same program through the async scheduler: insertion order differs there, so the
// pool must still refuse to recycle a still-named copy.
const renderAsync = async (renderer, body) => {
  const result = await renderer.renderAsync(`${SEARCH}\n${body}\nrender(o0)`, { width: 2, height: 2 })
  const data = [...result.surface.data]
  return [data[0], data[1], data[2], data[4], data[5], data[6]]
}
const assertVolume = (out, tag, size) => {
  assert.ok(Math.abs(out[0] - tag) < 0.002, `copied volume tag: ${out[0]}`)
  assert.equal(out[1], size, 'copied volume atlas width')
  assert.equal(out[2], size ** 2, 'copied volume atlas height')
}
const assertGeometry = (out, tag, size) => {
  assert.equal(out[3], size, 'copied geometry atlas width')
  assert.equal(out[4], size ** 2, 'copied geometry atlas height')
  assert.ok(Math.abs(out[5] - tag) < 0.002, `copied geometry tag: ${out[5]}`)
}

test('an aliased copy is not recycled when its source name is overwritten at the same size', () => {
  const renderer = fixture()
  const out = render(renderer, [
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    // vol1/geo1 become the very surfaces vol0/geo0 name: both names now alias them.
    'read3d(vol0, geo0).write3d(vol1, geo1)',
    // Overwriting vol0 must not release the still-named copy back into the 4x16
    // bucket, or the next same-size write recycles and clobbers it.
    'tagSeed(volumeSize: 4, tag: 0.9).write3d(vol0, geo0)',
    'tagSeed(volumeSize: 4, tag: 0.95).write3d(vol2, geo2)',
    'read3d(vol1, geo1).probe(volumeSize: 4).write(o0)',
  ].join('\n'))
  assertVolume(out, 0.2, 4)
  assertGeometry(out, 0.2, 4)
  // Non-vacuity: the overwrite did land, on the source name only.
  const source = render(renderer, [
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    'read3d(vol0, geo0).write3d(vol1, geo1)',
    'tagSeed(volumeSize: 4, tag: 0.9).write3d(vol0, geo0)',
    'tagSeed(volumeSize: 4, tag: 0.95).write3d(vol2, geo2)',
    'read3d(vol0, geo0).probe(volumeSize: 4).write(o0)',
  ].join('\n'))
  assertVolume(source, 0.9, 4)
})

test('the aliased-copy hazard also holds on the async path', async () => {
  const out = await renderAsync(fixture(), [
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    'read3d(vol0, geo0).write3d(vol1, geo1)',
    'tagSeed(volumeSize: 4, tag: 0.9).write3d(vol0, geo0)',
    'tagSeed(volumeSize: 4, tag: 0.95).write3d(vol2, geo2)',
    'read3d(vol1, geo1).probe(volumeSize: 4).write(o0)',
  ].join('\n'))
  assertVolume(out, 0.2, 4)
  assertGeometry(out, 0.2, 4)
})

test('a same-size source overwrite after a plain copy keeps the copy contents', () => {
  const renderer = fixture()
  const out = render(renderer, [
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    'read3d(vol0, geo0).probe(volumeSize: 4).write3d(vol1, geo1)',
    // Probed volumes are copied (not aliased), so the same-size overwrite below
    // cannot reach the copy's surface.
    'tagSeed(volumeSize: 4, tag: 0.9).write3d(vol0, geo0)',
    'read3d(vol1, geo1).probe(volumeSize: 4).write(o0)',
  ].join('\n'))
  assertVolume(out, 0.2, 4)
  assertGeometry(out, 0.2, 4)
})

test('a copy keeps its atlas size after the source is overwritten at a different size', () => {
  const renderer = fixture()
  const out = render(renderer, [
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    'read3d(vol0, geo0).probe(volumeSize: 4).write3d(vol1, geo1)',
    'tagSeed(volumeSize: 8, tag: 0.6).write3d(vol0, geo0)',
    'read3d(vol1, geo1).probe(volumeSize: 4).write(o0)',
  ].join('\n'))
  assertVolume(out, 0.2, 4)
  assertGeometry(out, 0.2, 4)
})

test('a copy keeps its atlas size when the source is overwritten smaller', () => {
  const renderer = fixture()
  const out = render(renderer, [
    'tagSeed(volumeSize: 8, tag: 0.7).write3d(vol0, geo0)',
    'read3d(vol0, geo0).probe(volumeSize: 8).write3d(vol1, geo1)',
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    'read3d(vol1, geo1).probe(volumeSize: 8).write(o0)',
  ].join('\n'))
  assertVolume(out, 0.7, 8)
  assertGeometry(out, 0.7, 8)
})

test('the overwritten source itself reads back at the new size', () => {
  const renderer = fixture()
  const out = render(renderer, [
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    'tagSeed(volumeSize: 8, tag: 0.6).write3d(vol0, geo0)',
    'read3d(vol0, geo0).probe(volumeSize: 8).write(o0)',
  ].join('\n'))
  assertVolume(out, 0.6, 8)
  assertGeometry(out, 0.6, 8)
})

test('distinct volume/geometry names stay isolated across sizes', () => {
  const renderer = fixture()
  const out = render(renderer, [
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    'tagSeed(volumeSize: 8, tag: 0.6).write3d(vol1, geo1)',
    'read3d(vol0, geo0).probe(volumeSize: 4).write(o0)',
  ].join('\n'))
  assertVolume(out, 0.2, 4)
  assertGeometry(out, 0.2, 4)
  const other = render(renderer, [
    'tagSeed(volumeSize: 4, tag: 0.2).write3d(vol0, geo0)',
    'tagSeed(volumeSize: 8, tag: 0.6).write3d(vol1, geo1)',
    'read3d(vol1, geo1).probe(volumeSize: 8).write(o0)',
  ].join('\n'))
  assertVolume(other, 0.6, 8)
  assertGeometry(other, 0.6, 8)
})
