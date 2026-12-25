import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { CpuRenderer, createDefaultRegistry, kernelFactories, kernels } from '../src/index.js'
import { copyAliasedVectorDeclarations, findUnparenthesizedTernaryReduces, transpile } from '../scripts/upstream/compile-glsl.js'

const kernelsSource = () => readFile(new URL('../src/effects/generated/canonical-kernels.js', import.meta.url), 'utf8')

function compileHelper(glslSource, functionName) {
  const js = transpile(glslSource)
  const fn = new Function(`${js}\nreturn ${functionName};`)()
  return { js, fn }
}

test('transpile parenthesizes ternary vector assignments so every branch writes target', () => {
  const simple = compileHelper(`
    vec3 pick(bool c, vec3 a, vec3 b) {
      vec3 outV = vec3(9.0);
      outV = c ? a : b;
      return outV;
    }
  `, 'pick')
  assert.deepEqual(findUnparenthesizedTernaryReduces(simple.js), [])
  assert.deepEqual([...simple.fn(true, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [1, 2, 3])
  assert.deepEqual([...simple.fn(false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [4, 5, 6])

  const chained = compileHelper(`
    vec3 pick3(bool c1, bool c2, vec3 a, vec3 b, vec3 d) {
      vec3 outV = vec3(9.0);
      outV = c1 ? a : c2 ? b : d;
      return outV;
    }
  `, 'pick3')
  assert.deepEqual(findUnparenthesizedTernaryReduces(chained.js), [])
  assert.deepEqual([...chained.fn(true, false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]), new Float32Array([7, 8, 9]))], [1, 2, 3])
  assert.deepEqual([...chained.fn(false, true, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]), new Float32Array([7, 8, 9]))], [4, 5, 6])
  assert.deepEqual([...chained.fn(false, false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]), new Float32Array([7, 8, 9]))], [7, 8, 9])

  const compound = compileHelper(`
    vec3 addPick(bool c, vec3 a, vec3 b) {
      vec3 outV = vec3(1.0, 2.0, 3.0);
      outV += c ? a : b;
      return outV;
    }
  `, 'addPick')
  assert.deepEqual(findUnparenthesizedTernaryReduces(compound.js), [])
  assert.deepEqual([...compound.fn(true, new Float32Array([10, 20, 30]), new Float32Array([1, 1, 1]))], [11, 22, 33])
  assert.deepEqual([...compound.fn(false, new Float32Array([10, 20, 30]), new Float32Array([1, 1, 1]))], [2, 3, 4])

  const indexed = compileHelper(`
    vec4 pickSlot(bool c, vec4 a, vec4 b) {
      vec4 slots[2];
      slots[1] = vec4(9.0);
      slots[1] = c ? a : b;
      return slots[1];
    }
  `, 'pickSlot')
  assert.deepEqual(findUnparenthesizedTernaryReduces(indexed.js), [])
  assert.deepEqual([...indexed.fn(true, new Float32Array([1, 2, 3, 4]), new Float32Array([5, 6, 7, 8]))], [1, 2, 3, 4])
  assert.deepEqual([...indexed.fn(false, new Float32Array([1, 2, 3, 4]), new Float32Array([5, 6, 7, 8]))], [5, 6, 7, 8])

  const grouped = compileHelper(`
    vec3 pickGrouped(bool c, vec3 a, vec3 b) {
      vec3 outV = vec3(9.0);
      outV = (c ? a : b);
      return outV;
    }
  `, 'pickGrouped')
  assert.deepEqual(findUnparenthesizedTernaryReduces(grouped.js), [])
  assert.doesNotMatch(grouped.js, /\(\(c \? a : b\)\)\.reduce/)
  assert.deepEqual([...grouped.fn(true, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [1, 2, 3])
  assert.deepEqual([...grouped.fn(false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [4, 5, 6])

  const nestedInCtor = compileHelper(`
    vec4 packPick(bool c, vec3 a, vec3 b) {
      vec4 outV = vec4(9.0);
      outV = vec4(c ? a : b, 1.0);
      return outV;
    }
  `, 'packPick')
  assert.deepEqual(findUnparenthesizedTernaryReduces(nestedInCtor.js), [])
  assert.deepEqual([...nestedInCtor.fn(true, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [1, 2, 3, 1])
  assert.deepEqual([...nestedInCtor.fn(false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [4, 5, 6, 1])
})

test('no compiled canonical kernel contains an unparenthesized ternary .reduce assignment', async () => {
  assert.equal(
    findUnparenthesizedTernaryReduces('(s[3] < 0.5) ? cur : s.reduce((res,el,i)=>(res[i] = el, res), slots[1]);').length,
    1,
  )
  assert.equal(
    findUnparenthesizedTernaryReduces('result = cond ? a : b.reduce((res,el,i)=>(res[i] = el, res), result);').length,
    1,
  )
  assert.deepEqual(
    findUnparenthesizedTernaryReduces('new Float32Array([...cond ? a : b, 1]).reduce((res,el,i)=>(res[i] = el, res), out);'),
    [],
  )
  assert.deepEqual(findUnparenthesizedTernaryReduces(await kernelsSource()), [])
})

test('filter/temporalAberration falls back to live frame during frames 1 through 5 ramp-in', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const base = renderer.render(
    'search synth, filter\ntestPattern(pattern: uvMap).posterize(levels: 2, antialias: false).write(o0)\nrender(o0)',
    { width: 64, height: 64, seed: 1, time: 0 },
  ).toRgba8()
  assert.deepEqual([...base.slice(0, 4)], [0, 255, 0, 255])
  assert.deepEqual([...base.slice(63 * 4, 64 * 4)], [255, 255, 0, 255])

  for (const iterationCount of [1, 2, 3, 4, 5]) {
    const dsl = `search synth, filter\ntestPattern(pattern: uvMap).posterize(levels: 2, antialias: false).temporalAberration(iterationCount: ${iterationCount}).write(o0)\nrender(o0)`
    const actual = renderer.render(dsl, { width: 64, height: 64, seed: 1, time: 0 }).toRgba8()
    assert.deepEqual([...actual.slice(0, 4)], [0, 255, 0, 255], `iterationCount=${iterationCount} top-left`)
    assert.deepEqual([...actual.slice(63 * 4, 64 * 4)], [255, 255, 0, 255], `iterationCount=${iterationCount} top-right`)
    assert.deepEqual(actual, base, `iterationCount=${iterationCount} stationary ramp-in frame`)
  }
})

test('points/flow samples an active diffuseTex map instead of dropping the true branch', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const withDiffuse = [
    'search synth, render, points',
    'solid(color: #0000ff).write(o0)',
    'solid(color: #ff0000).write(o1)',
    'read(o0).pointsEmit(stateSize: 64).flow(diffuseTex: o1, iterationCount: 3).pointsRender(viewMode: ortho).write(o2)',
    'render(o2)',
  ].join('\n')
  const withoutDiffuse = [
    'search synth, render, points',
    'solid(color: #0000ff).write(o0)',
    'read(o0).pointsEmit(stateSize: 64).flow(iterationCount: 3).pointsRender(viewMode: ortho).write(o2)',
    'render(o2)',
  ].join('\n')

  const summarize = (rgba) => {
    let maxR = 0
    let maxB = 0
    let redPixels = 0
    let bluePixels = 0
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] > maxR) maxR = rgba[i]
      if (rgba[i + 2] > maxB) maxB = rgba[i + 2]
      if (rgba[i] > 100 && rgba[i + 2] < 50) redPixels += 1
      if (rgba[i + 2] > 100 && rgba[i] < 50) bluePixels += 1
    }
    return { maxR, maxB, redPixels, bluePixels }
  }

  const active = summarize(renderer.render(withDiffuse, { width: 32, height: 32, seed: 1, time: 0 }).toRgba8())
  assert.equal(active.maxR, 255)
  assert.ok(active.redPixels > 500, `expected red pixels from active diffuseTex, got ${active.redPixels}`)
  assert.equal(active.bluePixels, 0)

  const inactive = summarize(renderer.render(withoutDiffuse, { width: 32, height: 32, seed: 1, time: 0 }).toRgba8())
  assert.equal(inactive.maxB, 255)
  assert.ok(inactive.bluePixels > 500, `expected blue pixels without diffuseTex, got ${inactive.bluePixels}`)
  assert.equal(inactive.redPixels, 0)
})

test('copyAliasedVectorDeclarations copies vector identifiers returned from ternary branches', () => {
  const compileWithCopy = (glslSource, functionName) => {
    const js = copyAliasedVectorDeclarations(transpile(glslSource))
    const runtime = { copy: (v) => new Float32Array(v) }
    const fn = new Function('$runtime', `${js}\nreturn ${functionName};`)(runtime)
    return { js, fn }
  }

  const single = compileWithCopy(`
    vec4 mutateSelected(bool takeA, vec4 a, vec4 b) {
      vec4 cur = takeA ? a : b;
      cur = vec4(9.0, 8.0, 7.0, 6.0);
      return b;
    }
  `, 'mutateSelected')
  const a1 = new Float32Array([1, 0, 0, 1])
  const b1 = new Float32Array([0, 1, 0, 1])
  assert.deepEqual([...single.fn(false, a1, b1)], [0, 1, 0, 1])

  const nested = compileWithCopy(`
    vec4 mutateNested(bool c1, bool c2, vec4 a, vec4 b, vec4 d) {
      vec4 cur = c1 ? a : c2 ? b : d;
      cur = vec4(9.0, 8.0, 7.0, 6.0);
      return c2 ? b : d;
    }
  `, 'mutateNested')
  assert.deepEqual(
    [...nested.fn(false, true, new Float32Array([1, 0, 0, 1]), new Float32Array([0, 1, 0, 1]), new Float32Array([0, 0, 1, 1]))],
    [0, 1, 0, 1],
  )
  assert.deepEqual(
    [...nested.fn(false, false, new Float32Array([1, 0, 0, 1]), new Float32Array([0, 1, 0, 1]), new Float32Array([0, 0, 1, 1]))],
    [0, 0, 1, 1],
  )
})

test('mixer/mashup keeps unwired fallback bands equal to baseTex instead of mutating controlColor', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })

  // Pure green baseTex has luminance 0.587, which with layers=4 (default) and
  // smoothness=0 selects band 2 (boundaries at 0.25, 0.5, 0.75). With only
  // layer1Tex wired to red, band 0 and band 2 are unwired and must fall back
  // to baseTex (green) rather than inheriting band 1's mutated red color.
  const unwiredBand2 = [
    'search synth, mixer',
    'solid(color: #00ff00).write(o0)',
    'solid(color: #ff0000).write(o1)',
    'mashup(baseTex: read(o0), layer1Tex: read(o1), smoothness: 0).write(o2)',
    'render(o2)',
  ].join('\n')
  const unwiredRgba = renderer.render(unwiredBand2, { width: 2, height: 2, seed: 1, time: 0 }).toRgba8()
  assert.deepEqual([...unwiredRgba.slice(0, 4)], [0, 255, 0, 255])

  // Control: with layers=3 (boundaries at 1/3, 2/3), green luminance 0.587
  // selects wired band 1 (layer1Tex = red).
  const wiredBand1 = [
    'search synth, mixer',
    'solid(color: #00ff00).write(o0)',
    'solid(color: #ff0000).write(o1)',
    'mashup(baseTex: read(o0), layer1Tex: read(o1), layers: 3, smoothness: 0).write(o2)',
    'render(o2)',
  ].join('\n')
  const wiredRgba = renderer.render(wiredBand1, { width: 2, height: 2, seed: 1, time: 0 }).toRgba8()
  assert.deepEqual([...wiredRgba.slice(0, 4)], [255, 0, 0, 255])
})
