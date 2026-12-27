import assert from 'node:assert/strict'
import test from 'node:test'

import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'

// filter/lighting declares two surfaces: the chain image (`inputTex`) and the height map
// (`heightTex`, bound to the pass input `heightMap`). Its default is `inputTex`, so an
// omitted argument aliases the same surface as the image; naming another output must
// rebind `heightMap` alone and leave `inputTex` untouched.

const SIZE = 8
const LIGHTING_KEY = 'filter/lighting:lighting'

const program = (heightArgument) => `search synth, filter
seed 3
noise(scaleX: 4, scaleY: 4).write(o1)
solid(color: #202020).write(o2)
noise(scaleX: 8, scaleY: 8).lighting(${heightArgument}).write(o0)
render(o0)`

const o1Program = `search synth
seed 3
noise(scaleX: 4, scaleY: 4).write(o0)
render(o0)`

const o2Program = `search synth
solid(color: #202020).write(o0)
render(o0)`

// Wraps the production lighting kernel so the bindings the pass actually receives can be
// inspected; `record` is filled with copies taken at the pass's first pixel.
function instrumentedFactories(record) {
  const wrapped = new Map(kernelFactories)
  const factory = wrapped.get(LIGHTING_KEY)
  assert.equal(typeof factory, 'function', `${LIGHTING_KEY} must be a production kernel factory`)
  wrapped.set(LIGHTING_KEY, ($bindings, runtime) => {
    const kernel = factory($bindings, runtime)
    return (context, out) => {
      if (record.current && !record.current.heightMap) {
        record.current.heightMap = new Float32Array($bindings.heightMap.data)
        record.current.inputTex = new Float32Array($bindings.inputTex.data)
        record.current.aliased = $bindings.heightMap === $bindings.inputTex
      }
      return kernel(context, out)
    }
  })
  return wrapped
}

function byteDifference(left, right) {
  assert.equal(left.length, right.length, 'surfaces under comparison must share a size')
  let count = 0
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) count += 1
  return count
}

const toBytes = (floats) => Array.from(floats, (value) => Math.round(value * 255))

const distinctShades = (floats) => new Set(Array.from(floats, (value, index) => (index % 4 === 3 ? null : Math.round(value * 255))).filter((value) => value !== null)).size

test('filter/lighting binds heightTex to the pass heightMap without touching inputTex', () => {
  const registry = createDefaultRegistry()
  const definition = registry.list().find((effect) => effect.id === 'filter/lighting')
  assert.equal(definition.params.heightTex.type, 'surface')
  assert.match(JSON.stringify(definition.passes), /"heightMap":"heightTex"/)

  const record = { current: null }
  const renderer = new CpuRenderer({ registry, kernelFactories: instrumentedFactories(record) })
  const run = (heightArgument) => {
    record.current = {}
    const rgba = renderer.render(program(heightArgument), { width: SIZE, height: SIZE }).toRgba8()
    return { rgba, bindings: record.current }
  }

  const o2Bytes = renderer.render(o2Program, { width: SIZE, height: SIZE }).toRgba8()
  const o1Bytes = renderer.render(o1Program, { width: SIZE, height: SIZE }).toRgba8()

  const fromO1 = run('heightTex: read(o1)')
  const fromO2 = run('heightTex: read(o2)')
  const omitted = run('')

  // Nonflat height source: the height map carries o1's varied pixels.
  assert.ok(distinctShades(fromO1.bindings.heightMap) > 1, 'o1 used as the height source must not be flat')
  assert.equal(byteDifference(toBytes(fromO1.bindings.heightMap), o1Bytes), 0,
    'the heightMap binding must be o1\'s pixels')
  assert.equal(fromO1.bindings.aliased, false, 'a named height surface must not alias inputTex')

  // Flat control: the same pass, same image, only the height surface swapped to o2.
  assert.equal(distinctShades(fromO2.bindings.heightMap), 1, 'solid o2 must be a flat height source')
  assert.equal(byteDifference(toBytes(fromO2.bindings.heightMap), o2Bytes), 0,
    'the heightMap binding must be o2\'s pixels')
  assert.equal(fromO2.bindings.aliased, false)

  // Omitted control: the documented default keeps heightMap on the chain image itself.
  assert.equal(omitted.bindings.aliased, true, 'omitting heightTex must leave heightMap on inputTex')
  assert.equal(byteDifference(omitted.bindings.heightMap, omitted.bindings.inputTex), 0)

  // Only the height surface moved; the image input stayed identical across all three runs.
  assert.equal(byteDifference(fromO1.bindings.inputTex, fromO2.bindings.inputTex), 0,
    'changing heightTex must not change inputTex')
  assert.equal(byteDifference(fromO1.bindings.inputTex, omitted.bindings.inputTex), 0)
  assert.equal(byteDifference(fromO1.bindings.heightMap, fromO2.bindings.heightMap), 192,
    'the two height sources must differ in their bytes')

  // The rendered result follows the selected height source.
  assert.ok(byteDifference(fromO1.rgba, fromO2.rgba) > 0, 'o1 and o2 height sources must render differently')
  assert.ok(byteDifference(fromO1.rgba, omitted.rgba) > 0, 'o1 and the omitted default must render differently')
  assert.ok(byteDifference(fromO2.rgba, omitted.rgba) > 0, 'o2 and the omitted default must render differently')
})
