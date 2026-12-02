import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

const registry = createDefaultRegistry()

function noiseStep(source) {
  return compileDsl(`search synth\n${source}.write(o0)\nrender(o0)`, registry).chains[0].steps[0]
}

test('trailing commas keep array components and named or positional call arguments', () => {
  for (const call of [
    'solid(color: [1, 0.25, 0.5,])',
    'solid(color: [1, 0.25, 0.5,],)',
    'solid([1, 0.25, 0.5,],)',
    'solid(color: [/* red */ 1, 0.25, 0.5, /* end */], /* end */)',
  ]) {
    const source = `search synth\n${call}.write(o0)\nrender(o0)`
    const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
    assert.deepEqual([...renderer.render(source, { width: 1, height: 1 }).toRgba8()], [255, 64, 128, 255], call)
  }
  assert.equal(noiseStep('noise(3,)').params.type, 3)
  assert.equal(noiseStep('noise(scaleX: 12,)').params.scaleX, 12)
})

test('trailing commas do not admit missing argument or array elements', () => {
  for (const call of ['solid([1,,0])', 'solid([,1,0])', 'solid([1,0,,])', 'noise(,)', 'noise(12,,)', 'noise(scaleX: ,)']) {
    assert.throws(() => compileDsl(`search synth\n${call}.write(o0)\nrender(o0)`, registry), /Expected DSL value/, call)
  }
})

test('trailing commas in vector calls preserve every component', () => {
  for (const [namespace, call, parameter, want] of [
    ['synth', 'media(imageSize: vec2(32, 24,))', 'imageSize', [32, 24]],
    ['classicNoisedeck', 'noise(paletteOffset: vec3(0.1, 0.2, 0.3,))', 'paletteOffset', [0.1, 0.2, 0.3]],
    ['synth', 'remap(zone0_bounds: vec4(0, 0.2, 0.5, 1,))', 'zone0_bounds', [0, 0.2, 0.5, 1]],
  ]) {
    const plan = compileDsl(`search ${namespace}\n${call}.write(o0)\nrender(o0)`, registry)
    assert.deepEqual(plan.chains[0].steps[0].params[parameter], want)
  }
})

test('let merges bind positionals by their original index and keywords override their own slot', () => {
  for (const [source, want] of [
    ['let tuned = noise(seed: 7)\ntuned(3, 4)', [3, 4, 7]],
    ['let tuned = noise(3, 4)\ntuned(seed: 7)', [3, 4, 7]],
    ['let tuned = noise(type: 11)\ntuned(3, 4)', [11, 4, 1]],
    ['let tuned = noise(3, 4)\ntuned(type: 11)', [11, 4, 1]],
    ['let tuned = noise(seed: 7)\nlet alias = tuned\nalias(3, 4)', [3, 4, 7]],
  ]) {
    const step = noiseStep(source)
    assert.deepEqual([step.params.type, step.params.octaves, step.params.seed], want, source)
    assert.deepEqual([...step.explicitParams].sort(), source.includes('type: 11') ? ['octaves', 'type'] : ['octaves', 'seed', 'type'])
  }
})

test('stable calls accept mixed positional and named arguments and still reject object literals', () => {
  for (const call of ['noise(12, seed: 7)', 'noise(seed: 7, 12)']) {
    const step = noiseStep(call)
    assert.equal(step.params.type, 12, call)
    assert.equal(step.params.seed, 7, call)
    assert.equal(step.params.scaleX, 75, call)
  }
  assert.throws(() => noiseStep('noise({seed: 7})'), /Expected DSL value|Unexpected character/)
})

test('excess positional arguments warn without rejecting the stable call', (t) => {
  const warnings = []
  t.mock.method(console, 'warn', (message) => warnings.push(message))
  for (const call of ['solid(#ff0000, 1, 99)', 'let red = solid(#ff0000)\nred(1, 99)']) {
    const source = `search synth\n${call}.write(o0)\nrender(o0)`
    const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
    assert.deepEqual([...renderer.render(source, { width: 1, height: 1 }).toRgba8()], [255, 0, 0, 255])
  }
  assert.deepEqual(warnings, [
    "Too many positional arguments for solid(): 'solid' takes 2",
    "Too many positional arguments for solid(): 'solid' takes 2",
  ])
})

test('ignored positional arguments are discarded before evaluating values or compiling chains', (t) => {
  t.mock.method(console, 'warn', () => {})
  for (const unused of ['bogus()', 'noise()']) {
    const source = `search synth\nsolid(#ff0000, 1, ${unused}).write(o0)\nrender(o0)`
    const step = compileDsl(source, registry).chains[0].steps[0]
    assert.deepEqual(step.params, { color: [1, 0, 0], alpha: 1 })
    assert.equal(step.inlineChains, undefined)

    const merged = noiseStep(`let tuned = noise(type: 3)\ntuned(${unused}, 4)`)
    assert.equal(merged.params.type, 3)
    assert.equal(merged.params.octaves, 4)
    assert.equal(merged.inlineChains, undefined)
  }
})

test('ordinary calls accept mixed positional and named arguments and bind positionals to unclaimed slots', (t) => {
  const compile = (body) => compileDsl(`search synth, filter, mixer\n${body}\nrender(o0)`, registry)

  // Positional before named and named before positional on an ordinary generator.
  for (const body of ['noise(10, scaleY: 20).write(o0)', 'noise(scaleY: 20, 10).write(o0)']) {
    const step = compile(body).chains[0].steps[0]
    assert.equal(step.params.type, 10, body)
    assert.equal(step.params.scaleY, 20, body)
    assert.equal(step.params.scaleX, 75, body)
  }

  // Mixer calls with an inline chain positional before or after a named argument.
  for (const body of [
    'solid().blendMode(noise(), mix: 0.5).write(o0)',
    'solid().blendMode(mix: 0.5, noise()).write(o0)',
  ]) {
    const step = compile(body).chains[0].steps[1]
    assert.equal(step.definition.id, 'mixer/blendMode', body)
    assert.equal(step.params.mix, 0.5, body)
    assert.equal(step.params.tex.kind, 'surface', body)
    assert.equal(step.inlineChains.length, 1, body)
    assert.equal(step.inlineChains[0].chain.steps[0].definition.id, 'synth/noise', body)
  }

  // Keywords claim their own slots; positionals shift left-to-right into unclaimed slots.
  const shifted = compile('noise(type: 10, 4).write(o0)').chains[0].steps[0]
  assert.equal(shifted.params.type, 10)
  assert.equal(shifted.params.octaves, 4)
  assert.equal(shifted.params.scaleX, 75)

  const interleaved = compile('noise(10, octaves: 4, 25).write(o0)').chains[0].steps[0]
  assert.equal(interleaved.params.type, 10)
  assert.equal(interleaved.params.octaves, 4)
  assert.equal(interleaved.params.scaleX, 25)
  assert.equal(interleaved.params.scaleY, 75)

  // Duplicate keywords in a mixed call let the last keyword win without consuming extra positional slots.
  const dupKw = compile('noise(type: 1, type: 2, 4).write(o0)').chains[0].steps[0]
  assert.equal(dupKw.params.type, 2)
  assert.equal(dupKw.params.octaves, 4)

  // Mixed osc() fills unclaimed slots left to right.
  const oscMixed = compile('noise(scaleX: osc(oscKind.tri, speed: 3, 0.2)).write(o0)').chains[0].steps[0].params.scaleX
  assert.equal(oscMixed.type, 'Oscillator')
  assert.equal(oscMixed.oscType, 1)
  assert.equal(oscMixed.min, 0.2)
  assert.equal(oscMixed.max, 1)
  assert.equal(oscMixed.speed, 3)

  // Partials written mixed at the call or definition site shift positionals; non-mixed merges keep index binding.
  const partialCallMixed = compile('let p = noise(type: 10)\np(4, seed: 7).write(o0)').chains[0].steps[0]
  assert.equal(partialCallMixed.params.type, 10)
  assert.equal(partialCallMixed.params.octaves, 4)
  assert.equal(partialCallMixed.params.seed, 7)

  const partialDefMixed = compile('let p = noise(type: 10, 4)\np(seed: 7).write(o0)').chains[0].steps[0]
  assert.equal(partialDefMixed.params.type, 10)
  assert.equal(partialDefMixed.params.octaves, 4)
  assert.equal(partialDefMixed.params.seed, 7)

  // Excess positionals in mixed calls warn and are discarded before evaluation or inline-chain compilation.
  const warnings = []
  t.mock.method(console, 'warn', (message) => warnings.push(message))
  for (const body of [
    'solid(#ff0000, alpha: 0.5, 0.7).write(o0)',
    'solid(#ff0000, alpha: 0.5, bogus()).write(o0)',
  ]) {
    const step = compile(body).chains[0].steps[0]
    assert.deepEqual(step.params, { color: [1, 0, 0], alpha: 0.5 }, body)
    assert.equal(step.inlineChains, undefined, body)
  }
  assert.deepEqual(warnings, [
    "Too many positional arguments for solid(): 'solid' takes 2",
    "Too many positional arguments for solid(): 'solid' takes 2",
  ])

  // Unknown named parameters in mixed calls are still refused.
  assert.throws(() => compile('noise(10, bogus: 1).write(o0)'), /Unknown parameter "bogus"/)
})

test('mixed-argument calls match the pinned authority compiler when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async (t) => {
  t.mock.method(console, 'warn', () => {})
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  const cases = [
    ['solid().blendMode(noise(), mix: 0.5).write(o0)', 1, ['mode', 'mix']],
    ['solid().blendMode(mix: 0.5, noise()).write(o0)', 1, ['mode', 'mix']],
    ['noise(10, scaleY: 20).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['noise(scaleY: 20, 10).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['noise(type: 10, 4).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['noise(10, octaves: 4, 25).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['noise(1, _id: "n").write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['noise(_id: "n", 1).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['let p = noise(type: 10)\np(4, seed: 7).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['let p = noise(type: 10, 4)\np(seed: 7).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['let p = noise(type: 10)\np(4).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['let p = noise(4, _id: "n")\np(type: 5).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
    ['solid(#ff0000, alpha: 0.5, 0.7).write(o0)', 0, ['alpha']],
    ['solid(#ff0000, alpha: 0.5, bogus()).write(o0)', 0, ['alpha']],
    ['noise(type: 1, type: 2, 4).write(o0)', 0, ['type', 'octaves', 'scaleX', 'scaleY', 'seed']],
  ]
  for (const [body, stepIndex, keys] of cases) {
    const source = `search synth, filter, mixer\n${body}\nrender(o0)`
    const refOutcome = reference.compile(source)
    assert.equal(refOutcome.accepted, true, `reference should accept: ${body}`)
    const portStep = compileDsl(source, registry).chains[0].steps[stepIndex]
    const refOp = portStep.definition.id.replace('/', '.')
    const refStep = refOutcome.result.plans[0].chain.find((step) => step.op === refOp)
    assert.ok(refStep, `reference missing op ${refOp} for ${body}`)
    for (const key of keys) {
      assert.deepEqual(portStep.params[key], refStep.args[key], `${body} param ${key}`)
    }
    if (refStep.args._id !== undefined) {
      assert.equal(portStep._id, refStep.args._id, `${body} _id`)
    }
  }
  const rejected = 'search synth, filter, mixer\nnoise(10, bogus: 1).write(o0)\nrender(o0)'
  assert.equal(reference.compile(rejected).accepted, false)
  assert.throws(() => compileDsl(rejected, registry), /Unknown parameter "bogus"/)

  const oscSource = 'search synth\nnoise(scaleX: osc(oscKind.tri, speed: 3, 0.2)).write(o0)\nrender(o0)'
  const oscRefOutcome = reference.compile(oscSource)
  assert.equal(oscRefOutcome.accepted, true)
  const oscRef = oscRefOutcome.result.plans[0].chain[0].args.scaleX
  const oscPort = compileDsl(oscSource, registry).chains[0].steps[0].params.scaleX
  for (const field of ['type', 'oscType', 'min', 'max', 'speed', 'offset', 'seed']) {
    assert.equal(oscPort[field], oscRef[field], `osc field ${field}`)
  }
})
