// The gamut directive: a program on the 2.x line may declare `gamut p3` after
// `search` and before the first statement (before or after `seed`), letting
// wide-gamut colors pass through media decode, rendering, and Display P3 output.
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CpuRenderer,
  Surface,
  compileDsl,
  createDefaultRegistry,
  displayP3ToSrgb,
  kernelFactories,
  kernels,
  parseDsl,
} from '../src/index.js'

const registry = createDefaultRegistry()
const compile = (source) => compileDsl(source, registry)

function parseError(source) {
  try {
    compile(source)
  } catch (error) {
    return error
  }
  assert.fail(`expected a parse error for:\n${source}`)
}

const EXAMPLE = 'search synth, filter\ngamut p3\n\nnoise(scaleX: 4)\n  .bloom()\n  .write(o0)\n\nrender(o0)'

test('a program with gamut p3 compiles with its gamut, and one without has null', () => {
  const declared = compile(EXAMPLE)
  assert.equal(declared.gamut, 'p3')
  assert.equal(declared.ast.gamut.value, 'p3')
  const plain = compile(EXAMPLE.replace('gamut p3\n', ''))
  assert.equal(plain.gamut, null)
  assert.equal(plain.ast.gamut, null)
})

test('the gamut directive may sit before or after the seed directive', () => {
  for (const source of [
    'search synth\ngamut p3\nseed 7\nnoise().write(o0)',
    'search synth\nseed 7\ngamut p3\nnoise().write(o0)',
    'search synth\ngamut p3;\nseed 7;\nnoise().write(o0)',
  ]) {
    const plan = compile(source)
    assert.equal(plan.gamut, 'p3', source)
    assert.equal(plan.ast.seed.value, 7, source)
  }
})

test('a second gamut directive, a misplaced one, or another value is a P012 error with its token location', () => {
  for (const [source, message] of [
    ['search synth\ngamut p3\ngamut p3\nnoise().write(o0)', /Only one gamut directive/],
    ['search synth\nnoise().write(o0)\ngamut p3', /must appear before other statements/],
    ['gamut p3\nsearch synth\nnoise().write(o0)', /must follow the search directive/],
    ['search synth\ngamut rec2020\nnoise().write(o0)', /The gamut must be p3/],
    ['search synth\ngamut\nnoise().write(o0)', /The gamut must be p3/],
  ]) {
    const error = parseError(source)
    assert.equal(error.name, 'DslError', source)
    assert.equal(error.code, 'P012', source)
    assert.match(error.message, message, source)
  }

  const dup = parseError('search synth\ngamut p3\ngamut p3\nnoise().write(o0)')
  assert.deepEqual({ line: dup.line, column: dup.column }, { line: 3, column: 1 })

  const badValue = parseError('search synth\ngamut rec2020\nnoise().write(o0)')
  assert.deepEqual({ line: badValue.line, column: badValue.column }, { line: 2, column: 7 })

  const afterPart = parseError('search synth\npart edge {\n  .bloom()\n}\ngamut p3\nnoise().write(o0)')
  assert.equal(afterPart.code, 'P012')
  assert.match(afterPart.message, /must appear before other statements/)

  const seedAfterPart = parseError('search synth\npart edge {\n  .bloom()\n}\nseed 7\nnoise().write(o0)')
  assert.equal(seedAfterPart.code, 'P011')
  assert.match(seedAfterPart.message, /must appear before other statements/)
})

test('gamut stays an ordinary identifier in bindings and calls, and comments may precede the directive', () => {
  const named = compile('search synth\nlet gamut = 4\nnoise(scaleX: gamut).write(o0)')
  assert.equal(named.gamut, null)
  assert.equal(named.chains[0].steps[0].params.scaleX, 4)

  const commented = compile('search synth\n// colors may leave sRGB\ngamut p3\nnoise().write(o0)')
  assert.equal(commented.gamut, 'p3')

  assert.throws(
    () => compile('search synth\ngamut().write(o0)'),
    (error) => error.name === 'DslError' && error.code !== 'P012',
  )
  assert.equal(parseDsl('search synth\ngamut().write(o0)').gamut, null)
})

test('RenderResult carries the compiled gamut and Display P3 media decodes to extended sRGB under gamut p3', () => {
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const p3Surface = new Surface(1, 1, new Float32Array([1, 0, 0, 1]))
  const p3Media = { width: 1, height: 1, data: p3Surface.data, colorSpace: 'display-p3' }

  const p3Result = renderer.render(
    'search synth\ngamut p3\nmedia(imageSize: vec2(1, 1)).write(o0)\nrender(o0)',
    { width: 1, height: 1, externalTextures: { imageTex: p3Media } },
  )
  assert.equal(p3Result.gamut, 'p3')
  const expected = displayP3ToSrgb([1, 0, 0])
  assert.ok(p3Result.surface.data[0] > 1, 'P3 red stays outside sRGB after decode')
  assert.ok(p3Result.surface.data[1] < 0, 'P3 red keeps negative extended-sRGB green')
  assert.ok(p3Result.surface.data[2] < 0, 'P3 red keeps negative extended-sRGB blue')
  for (let c = 0; c < 3; c += 1) {
    assert.ok(Math.abs(p3Result.surface.data[c] - expected[c]) < 1e-3, `channel ${c}`)
  }
  assert.equal(p3Result.surface.data[3], 1)

  // End-to-end round-trip: Display P3 media under gamut p3 exports back as pure Display P3 red.
  const queue = renderer.createFrameExportQueue({ slots: 2 })
  queue.configure({ width: 1, height: 1, format: 'rgba8unorm', colorSpace: 'display-p3', alphaMode: 'straight', fps: 60 })
  let roundTripped
  queue.enqueue(p3Result, 0, (frame) => { roundTripped = [...frame.data] })
  queue.poll()
  queue.close()
  assert.deepEqual(roundTripped, [255, 0, 0, 255])

  // Without gamut p3, media values stay in their sRGB representation.
  const srgbResult = renderer.render(
    'search synth\nmedia(imageSize: vec2(1, 1)).write(o0)\nrender(o0)',
    { width: 1, height: 1, externalTextures: { imageTex: p3Media } },
  )
  assert.equal(srgbResult.gamut, null)
  assert.deepEqual([...srgbResult.surface.data], [1, 0, 0, 1])
  // Caller's input buffer was not mutated.
  assert.deepEqual([...p3Surface.data], [1, 0, 0, 1])
})
