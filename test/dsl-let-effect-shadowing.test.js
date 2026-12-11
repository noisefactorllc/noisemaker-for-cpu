import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter') {
  return compileDsl(`search ${search}\n${body}\nrender(o0)`, registry)
}

function stepIds(compiled) {
  return compiled.chains.flatMap((chain) => chain.steps.map((step) => step.definition?.id ?? step.kind))
}

function stepParam(compiled, effectId, parameter) {
  return compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === effectId).params[parameter]
}

test('GAP-096 starter effect shadowed by scalar value let stays callable and substitutes value in args', () => {
  const compiled = compileProgram('let noise = 5\nnoise(scaleX: noise).write(o0)', 'synth')
  assert.deepEqual(stepIds(compiled), ['synth/noise', 'write'])
  assert.equal(stepParam(compiled, 'synth/noise', 'scaleX'), 5)
  assert.deepEqual(compiled.diagnostics, [])
})

test('GAP-096 filter effect shadowed by scalar value let stays callable and substitutes value in args', () => {
  const compiled = compileProgram('let invert = 2\nnoise(scaleX: invert).invert().write(o0)', 'synth, filter')
  assert.deepEqual(stepIds(compiled), ['synth/noise', 'filter/invert', 'write'])
  assert.equal(stepParam(compiled, 'synth/noise', 'scaleX'), 2)
  assert.deepEqual(compiled.diagnostics, [])
})

for (const [label, rhs] of [
  ['array', '[1, 2]'],
  ['hex color', '#ff0000'],
  ['string', '"hello"'],
  ['boolean', 'true'],
  ['surface ref', 'o0'],
]) {
  test(`GAP-096 starter effect shadowed by ${label} value let stays callable`, () => {
    const compiled = compileProgram(`let noise = ${rhs}\nnoise().write(o0)`, 'synth')
    assert.deepEqual(stepIds(compiled), ['synth/noise', 'write'])
    assert.deepEqual(compiled.diagnostics, [])
  })
}

test('GAP-096 inline chain call and let-bound chain stay callable when shadowed by value let', () => {
  const inline = compileProgram('let noise = 5\nnoise().blendMode(blendTex: noise(scaleX: noise)).write(o0)', 'synth, mixer')
  assert.deepEqual(stepIds(inline), ['synth/noise', 'mixer/blendMode', 'write'])
  const blendStep = inline.chains[0].steps[1]
  assert.equal(blendStep.inlineChains.length, 1)
  assert.equal(blendStep.inlineChains[0].chain.steps[0].definition.id, 'synth/noise')
  assert.equal(blendStep.inlineChains[0].chain.steps[0].params.scaleX, 5)
  assert.deepEqual(inline.diagnostics, [])

  const fromLetChain = compileProgram(
    'let noise = 5\nlet c = noise(scaleX: noise).invert()\nnoise().blendMode(blendTex: c).write(o0)',
    'synth, filter, mixer',
  )
  const blendFromLet = fromLetChain.chains[0].steps[1]
  assert.equal(blendFromLet.inlineChains.length, 1)
  assert.equal(blendFromLet.inlineChains[0].chain.steps[0].definition.id, 'synth/noise')
  assert.equal(blendFromLet.inlineChains[0].chain.steps[0].params.scaleX, 5)
  assert.equal(blendFromLet.inlineChains[0].chain.steps[1].definition.id, 'filter/invert')
  assert.deepEqual(fromLetChain.diagnostics, [])
})

test('GAP-096 built-in read and read3d shadowed by value let stay callable', () => {
  const withRead = compileDsl(
    'search synth\nlet read = 5\nnoise(scaleX: read).write(o0)\nread(o0).write(o1)\nrender(o1)',
    registry,
  )
  assert.equal(stepParam(withRead, 'synth/noise', 'scaleX'), 5)
  assert.deepEqual(withRead.chains[1].steps.map((step) => step.kind), ['read', 'write'])
  assert.deepEqual(withRead.diagnostics, [])

  const withRead3d = compileDsl(
    'search synth, synth3d, render\nlet read3d = 5\nnoise3d(seed: read3d).write3d(vol0, geo0)\nread3d(vol0, geo0).render3d().write(o0)\nrender(o0)',
    registry,
  )
  assert.equal(stepParam(withRead3d, 'synth3d/noise3d', 'seed'), 5)
  assert.equal(withRead3d.chains[1].steps[0].kind, 'read3d')
  assert.deepEqual(withRead3d.diagnostics, [])
})

test('GAP-096 value let re-shadowing a partial let restores direct effect call while substituting value', () => {
  const compiled = compileProgram(
    'let noise = noise(scaleX: 20)\nlet noise = 5\nnoise(scaleX: noise).write(o0)',
    'synth',
  )
  assert.deepEqual(stepIds(compiled), ['synth/noise', 'write'])
  assert.equal(stepParam(compiled, 'synth/noise', 'scaleX'), 5)
  assert.deepEqual(compiled.diagnostics, [])
})

test('GAP-096 part-scoped value lets and random value lets sharing effect names keep effects callable', () => {
  const partStarter = compileProgram(
    'part p {\n  let noise = 5\n  noise(scaleX: noise)\n}\nuse(p).write(o0)',
    'synth',
  )
  assert.equal(stepParam(partStarter, 'synth/noise', 'scaleX'), 5)
  assert.deepEqual(partStarter.diagnostics, [])

  const partFilter = compileProgram(
    'part p {\n  let invert = 5\n  invert()\n}\nnoise().use(p).write(o0)',
    'synth, filter',
  )
  assert.deepEqual(stepIds(partFilter), ['synth/noise', 'filter/invert', 'write'])
  assert.deepEqual(partFilter.diagnostics, [])

  const pickedValue = compileProgram(
    'seed 3\nlet noise = pick(5, 10)\nnoise(scaleX: noise).write(o0)',
    'synth',
  )
  assert.equal(stepParam(pickedValue, 'synth/noise', 'scaleX'), 5)
  assert.deepEqual(pickedValue.diagnostics, [])

  const copied = compileProgram(
    'let noise = 5\nlet n = noise\nnoise(scaleX: n).write(o0)',
    'synth',
  )
  assert.equal(stepParam(copied, 'synth/noise', 'scaleX'), 5)
  assert.deepEqual(copied.diagnostics, [])

  const pickedScalarOverChain = compileProgram(
    'seed 3\nlet noise = pick(5, solid().invert())\nnoise().write(o0)',
    'synth, filter',
  )
  assert.deepEqual(stepIds(pickedScalarOverChain), ['synth/noise', 'write'])
  assert.deepEqual(pickedScalarOverChain.diagnostics, [])

  const pickedSingleEffect = compileProgram(
    'seed 3\nlet noise = pick(solid(), 5)\nnoise().write(o0)',
    'synth, filter',
  )
  assert.deepEqual(stepIds(pickedSingleEffect), ['synth/solid', 'write'])
  assert.deepEqual(pickedSingleEffect.diagnostics, [])

  assert.throws(
    () => compileProgram('seed 3\nlet noise = pick(solid().invert(), 5)\nnoise().write(o0)', 'synth, filter'),
    /Binding "noise" is not callable/,
  )
})

test('GAP-096 controls preserve callable partial and alias lets and reject non-effect bindings', () => {
  const partialNamed = compileProgram('let a = noise(scaleX: 20)\na().write(o0)', 'synth')
  assert.equal(stepParam(partialNamed, 'synth/noise', 'scaleX'), 20)

  const selfPartial = compileProgram('let noise = noise(scaleX: 20)\nnoise().write(o0)', 'synth')
  assert.equal(stepParam(selfPartial, 'synth/noise', 'scaleX'), 20)

  const alias = compileProgram('let myNoise = noise\nmyNoise(scaleX: 20).write(o0)', 'synth')
  assert.equal(stepParam(alias, 'synth/noise', 'scaleX'), 20)

  const aliasShadow = compileProgram('let noise = solid\nnoise(color: #ff0000).write(o0)', 'synth')
  assert.deepEqual(stepIds(aliasShadow), ['synth/solid', 'write'])
  assert.deepEqual(stepParam(aliasShadow, 'synth/solid', 'color'), [1, 0, 0])

  const aliasBeforeValue = compileProgram(
    'let alias = noise\nlet noise = 5\nalias(scaleX: noise).write(o0)',
    'synth',
  )
  assert.equal(stepParam(aliasBeforeValue, 'synth/noise', 'scaleX'), 5)

  assert.throws(
    () => compileProgram('let a = 5\na().write(o0)', 'synth'),
    /Binding "a" is not callable/,
  )
  assert.throws(
    () => compileProgram('let noise = 5\nnoise().write(o0)', 'filter'),
    /Binding "noise" is not callable/,
  )
  assert.throws(
    () => compileProgram('let c = noise().invert()\nc().write(o0)', 'synth, filter'),
    /Binding "c" is not callable/,
  )
  assert.throws(
    () => compileProgram('let noise = 5\nlet a = noise\na().write(o0)', 'synth'),
    /Binding "a" is not callable/,
  )

  const explicitNs = compileProgram('let noise = 5\nfrom(synth, noise(scaleX: noise)).write(o0)', 'filter')
  assert.deepEqual(stepIds(explicitNs), ['synth/noise', 'write'])
  assert.equal(stepParam(explicitNs, 'synth/noise', 'scaleX'), 5)
  assert.deepEqual(explicitNs.diagnostics, [])

  assert.throws(
    () => compileProgram('let noise = 5\nfrom(filter, noise()).write(o0)', 'synth'),
    /Binding "noise" is not callable/,
  )
})

test('GAP-096 pinned authority matches acceptance and rejection across shadowed effect cases', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  const programs = [
    ['search synth\nlet noise = 5\nnoise(scaleX: noise).write(o0)\nrender(o0)', true],
    ['search synth, filter\nlet invert = 2\nnoise(scaleX: invert).invert().write(o0)\nrender(o0)', true],
    ['search synth\nlet noise = [1, 2]\nnoise().write(o0)\nrender(o0)', true],
    ['search synth\nlet noise = #ff0000\nnoise().write(o0)\nrender(o0)', true],
    ['search synth\nlet noise = "hello"\nnoise().write(o0)\nrender(o0)', true],
    ['search synth\nlet noise = true\nnoise().write(o0)\nrender(o0)', true],
    ['search synth, mixer\nlet noise = 5\nnoise().blendMode(blendTex: noise(scaleX: noise)).write(o0)\nrender(o0)', true],
    ['search synth\nlet read = 5\nnoise(scaleX: read).write(o0)\nread(o0).write(o1)\nrender(o1)', true],
    ['search synth, synth3d, render\nlet read3d = 5\nnoise3d(seed: read3d).write3d(vol0, geo0)\nread3d(vol0, geo0).render3d().write(o0)\nrender(o0)', true],
    ['search synth\nlet noise = noise(scaleX: 20)\nlet noise = 5\nnoise(scaleX: noise).write(o0)\nrender(o0)', true],
    ['search synth\nlet alias = noise\nlet noise = 5\nalias(scaleX: noise).write(o0)\nrender(o0)', true],
    ['search synth\nlet a = 5\na().write(o0)\nrender(o0)', false],
    ['search filter\nlet noise = 5\nnoise().write(o0)\nrender(o0)', false],
    ['search synth, filter\nlet c = noise().invert()\nc().write(o0)\nrender(o0)', false],
  ]

  for (const [source, expectedAccepted] of programs) {
    const refOutcome = reference.compile(source)
    assert.equal(refOutcome.accepted, expectedAccepted, `pinned authority expectation for:\n${source}`)
    let cpuAccepted = true
    try {
      compileDsl(source, registry)
    } catch {
      cpuAccepted = false
    }
    assert.equal(cpuAccepted, refOutcome.accepted, `CPU mismatch vs pinned authority for:\n${source}`)
  }
})
