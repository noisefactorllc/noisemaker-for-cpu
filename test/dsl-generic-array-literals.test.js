import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter, mixer') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function stepParam(compiled, effectId, parameter) {
  return compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === effectId).params[parameter]
}

// GAP-092 regression matrix verified against pinned noisemaker authority
// 5596e69fd6e3b9014e9df0f8674e10e70c332e11 and 2.x 0d4e22aad8f6700078c85d677b703c0518cd0a2b
// (shaders/src/lang/validator.js ArrayLiteral handling).

for (const [label, body, effectId, callName, parameter, expected, warningCount, search = 'synth, filter, mixer', nonFinite] of [
  // Scalar float, int, seed, boolean, member, palette, string, volume, geometry
  ['float [1] on noise.scaleX', 'noise(scaleX: [1]).write(o0)', 'synth/noise', 'noise', 'scaleX', [1], 0, 'synth'],
  ['float [] on noise.scaleX', 'noise(scaleX: []).write(o0)', 'synth/noise', 'noise', 'scaleX', [], 0, 'synth'],
  ['float [1, 2, 3] on noise.scaleX', 'noise(scaleX: [1, 2, 3]).write(o0)', 'synth/noise', 'noise', 'scaleX', [1, 2, 3], 0, 'synth'],
  ['float mixed [true, item, "raw", 5, 6] on noise.scaleX', 'let item = 2\nnoise(scaleX: [true, item, "raw", 5, 6]).write(o0)', 'synth/noise', 'noise', 'scaleX', [0, 0, 0, 5, 6], 3, 'synth'],
  ['float direct non-finite [1 / 0, -1 / 0, 0 / 0, -0] on noise.scaleX', 'noise(scaleX: [1 / 0, -1 / 0, 0 / 0, -0]).write(o0)', 'synth/noise', 'noise', 'scaleX', [Infinity, -Infinity, NaN, -0], 0, 'synth'],
  ['float let [1 / 0, -0] on noise.scaleX', 'let a = [1 / 0, -0]\nnoise(scaleX: a).write(o0)', 'synth/noise', 'noise', 'scaleX', [null, -0], 0, 'synth'],
  ['float pick [1, 2] on noise.scaleX', 'noise(scaleX: pick(75, [1, 2])).write(o0)', 'synth/noise', 'noise', 'scaleX', [1, 2], 0, 'synth'],
  ['float pick [1 / 0, -0] on noise.scaleX', 'noise(scaleX: pick(75, [1 / 0, -0])).write(o0)', 'synth/noise', 'noise', 'scaleX', [Infinity, -0], 0, 'synth'],
  ['float let pick [1 / 0, -0] on noise.scaleX', 'let a = pick([1 / 0, -0], 75)\nnoise(scaleX: a).write(o0)', 'synth/noise', 'noise', 'scaleX', [null, -0], 0, 'synth'],
  ['float out-of-range [-10, 9999] on noise.scaleX (unclamped)', 'noise(scaleX: [-10, 9999]).write(o0)', 'synth/noise', 'noise', 'scaleX', [-10, 9999], 0, 'synth'],
  ['float part body [x, 1 / 0, -0] on noise.scaleX', 'part p {\n  let x = 2\n  noise(scaleX: [x, 1 / 0, -0])\n}\nuse(p, x: 5).write(o0)', 'synth/noise', 'noise', 'scaleX', [0, Infinity, -0], 1, 'synth'],
  ['float part default let [1 / 0, -0] on noise.scaleX', 'part p {\n  let a = [1 / 0, -0]\n  noise(scaleX: a)\n}\nuse(p).write(o0)', 'synth/noise', 'noise', 'scaleX', [null, -0], 0, 'synth'],
  ['float part override [1 / 0] on noise.scaleX', 'part p {\n  let s = 10\n  noise(scaleX: s)\n}\nuse(p, s: [1 / 0]).write(o0)', 'synth/noise', 'noise', 'scaleX', [null], 0, 'synth'],
  ['float let partial [1 / 0] on noise.scaleX', 'let n = noise(scaleX: [1 / 0])\nn().write(o0)', 'synth/noise', 'noise', 'scaleX', [null], 0, 'synth'],
  ['float let partial call-site override [2 / 0] on noise.scaleX', 'let n = noise(scaleX: [1 / 0])\nn(scaleX: [2 / 0]).write(o0)', 'synth/noise', 'noise', 'scaleX', [Infinity], 0, 'synth'],
  ['int [] on noise.octaves', 'noise(octaves: []).write(o0)', 'synth/noise', 'noise', 'octaves', [], 0, 'synth'],
  ['int [1, 2] on noise.octaves', 'noise(octaves: [1, 2]).write(o0)', 'synth/noise', 'noise', 'octaves', [1, 2], 0, 'synth'],
  ['int out-of-range [999, -5] on noise.octaves (unclamped)', 'noise(octaves: [999, -5]).write(o0)', 'synth/noise', 'noise', 'octaves', [999, -5], 0, 'synth'],
  ['int mixed [true, item, "raw", 5, 6] on noise.octaves', 'let item = 2\nnoise(octaves: [true, item, "raw", 5, 6]).write(o0)', 'synth/noise', 'noise', 'octaves', [0, 0, 0, 5, 6], 3, 'synth'],
  ['int let [1 / 0] on noise.octaves', 'let a = [1 / 0]\nnoise(octaves: a).write(o0)', 'synth/noise', 'noise', 'octaves', [null], 0, 'synth'],
  ['int seed [1] on noise.seed', 'noise(seed: [1]).write(o0)', 'synth/noise', 'noise', 'seed', [1], 0, 'synth'],
  ['int let seed [1] on noise.seed', 'let a = [1]\nnoise(seed: a).write(o0)', 'synth/noise', 'noise', 'seed', [1], 0, 'synth'],
  ['bool [1] on noise.ridges', 'noise(ridges: [1]).write(o0)', 'synth/noise', 'noise', 'ridges', [1], 0, 'synth'],
  ['bool [] on noise.ridges', 'noise(ridges: []).write(o0)', 'synth/noise', 'noise', 'ridges', [], 0, 'synth'],
  ['bool mixed [true, item, "raw", 5, 6] on noise.ridges', 'let item = 2\nnoise(ridges: [true, item, "raw", 5, 6]).write(o0)', 'synth/noise', 'noise', 'ridges', [0, 0, 0, 5, 6], 3, 'synth'],
  ['bool let [1 / 0] on noise.ridges', 'let a = [1 / 0]\nnoise(ridges: a).write(o0)', 'synth/noise', 'noise', 'ridges', [null], 0, 'synth'],
  ['member [1, true] on channel.channel', 'noise().channel(channel: [1, true]).write(o0)', 'filter/channel', 'channel', 'channel', [1, 0], 1, 'synth, filter'],
  ['member let [1 / 0] on channel.channel', 'let values = [1 / 0]\nnoise().channel(channel: values).write(o0)', 'filter/channel', 'channel', 'channel', [null], 0, 'synth, filter'],
  ['member takes precedence over a same-named array let', 'let a = [1 / 0]\nnoise().channel(channel: a).write(o0)', 'filter/channel', 'channel', 'channel', 3, 0, 'synth, filter'],
  ['palette [1, true] on cellNoise.palette', 'cellNoise(palette: [1, true]).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'palette', [1, 0], 1, 'classicNoisedeck\nshaders 1'],
  ['string [1, true] on text.text', 'noise().text(text: [1, true]).write(o0)', 'filter/text', 'text', 'text', [1, 0], 1, 'synth, filter'],
  ['string with choices [1] on text.justify', 'noise().text(justify: [1]).write(o0)', 'filter/text', 'text', 'justify', [1], 0, 'synth, filter'],
  ['volume [1] on cellularAutomata3d.seedVol', 'cellularAutomata3d(seedVol: [1]).render3d().write(o0)', 'synth3d/cellularAutomata3d', 'cellularAutomata3d', 'seedVol', [1], 0, 'synth3d, render'],
  ['volume let [1 / 0] on cellularAutomata3d.seedVol', 'let a = [1 / 0]\ncellularAutomata3d(seedVol: a).render3d().write(o0)', 'synth3d/cellularAutomata3d', 'cellularAutomata3d', 'seedVol', [null], 0, 'synth3d, render'],
  ['geometry [true, "x"] on cellularAutomata3d.seedGeo', 'cellularAutomata3d(seedGeo: [true, "x"]).render3d().write(o0)', 'synth3d/cellularAutomata3d', 'cellularAutomata3d', 'seedGeo', [0, 0], 2, 'synth3d, render'],

  // Mismatched-length vec2, vec3, vec4, color, mat3
  ['vec2 [] on media.imageSize', 'media(imageSize: []).write(o0)', 'synth/media', 'media', 'imageSize', [], 0, 'synth'],
  ['vec2 [1] on media.imageSize', 'media(imageSize: [1]).write(o0)', 'synth/media', 'media', 'imageSize', [1], 0, 'synth'],
  ['vec2 [1, 2, 3] on media.imageSize', 'media(imageSize: [1, 2, 3]).write(o0)', 'synth/media', 'media', 'imageSize', [1, 2, 3], 0, 'synth'],
  ['vec2 mixed [true, item, "raw", 5, 6] on media.imageSize', 'let item = 2\nmedia(imageSize: [true, item, "raw", 5, 6]).write(o0)', 'synth/media', 'media', 'imageSize', [0, 0, 0, 5, 6], 3, 'synth'],
  ['vec2 let [1 / 0] on media.imageSize', 'let a = [1 / 0]\nmedia(imageSize: a).write(o0)', 'synth/media', 'media', 'imageSize', [1024, 1024], 1, 'synth', 'null'],
  ['vec3 [] on cellNoise.paletteOffset', 'cellNoise(paletteOffset: []).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [], 0, 'classicNoisedeck\nshaders 1'],
  ['vec3 [1, 2] on cellNoise.paletteOffset', 'cellNoise(paletteOffset: [1, 2]).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [1, 2], 0, 'classicNoisedeck\nshaders 1'],
  ['vec3 [1, 2, 3, 4] on cellNoise.paletteOffset', 'cellNoise(paletteOffset: [1, 2, 3, 4]).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [1, 2, 3, 4], 0, 'classicNoisedeck\nshaders 1'],
  ['vec3 mixed [true, item, "raw", 5, 6] on cellNoise.paletteOffset', 'let item = 2\ncellNoise(paletteOffset: [true, item, "raw", 5, 6]).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [0, 0, 0, 5, 6], 3, 'classicNoisedeck\nshaders 1'],
  ['vec3 let [1 / 0] on cellNoise.paletteOffset', 'let a = [1 / 0]\ncellNoise(paletteOffset: a).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [null], 0, 'classicNoisedeck\nshaders 1'],
  ['vec4 [] on remap.zone0_bounds', 'remap(zone0_bounds: []).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [], 0, 'synth'],
  ['vec4 [1, 2] on remap.zone0_bounds', 'remap(zone0_bounds: [1, 2]).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [1, 2], 0, 'synth'],
  ['vec4 [1, 2, 3, 4, 5] on remap.zone0_bounds', 'remap(zone0_bounds: [1, 2, 3, 4, 5]).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [1, 2, 3, 4, 5], 0, 'synth'],
  ['vec4 mixed [true, item, "raw", 5, 6] on remap.zone0_bounds', 'let item = 2\nremap(zone0_bounds: [true, item, "raw", 5, 6]).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 0, 5, 6], 3, 'synth'],
  ['vec4 let [1 / 0] on remap.zone0_bounds', 'let a = [1 / 0]\nremap(zone0_bounds: a).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [0, 0, 1, 1], 1, 'synth', 'null'],
  ['color [] on solid.color', 'solid(color: []).write(o0)', 'synth/solid', 'solid', 'color', [], 0, 'synth'],
  ['color [1, 2] on solid.color', 'solid(color: [1, 2]).write(o0)', 'synth/solid', 'solid', 'color', [1, 2], 0, 'synth'],
  ['color [1, 2, 3, 4, 5] on solid.color', 'solid(color: [1, 2, 3, 4, 5]).write(o0)', 'synth/solid', 'solid', 'color', [1, 2, 3, 4, 5], 0, 'synth'],
  ['color positional [1, 2] on solid', 'solid([1, 2]).write(o0)', 'synth/solid', 'solid', 'color', [1, 2], 0, 'synth'],
  ['color mixed [true, item, "raw", 5, 6] on solid.color', 'let item = 2\nsolid(color: [true, item, "raw", 5, 6]).write(o0)', 'synth/solid', 'solid', 'color', [0, 0, 0, 5, 6], 3, 'synth'],
  ['color let [1 / 0, 2] on solid.color', 'let a = [1 / 0, 2]\nsolid(color: a).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5], 1, 'synth', 'null'],
  ['color direct [1 / 0, 2] on solid.color', 'solid(color: [1 / 0, 2]).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5], 1, 'synth', 'Infinity'],
  ['mat3 [] on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: []).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d', 'cubeBasis', [], 0, 'synth3d, render'],
  ['mat3 [1, 2] on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2]).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d', 'cubeBasis', [1, 2], 0, 'synth3d, render'],
  ['mat3 10-element array on renderCubemap3d.cubeBasis', 'cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d', 'cubeBasis', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0, 'synth3d, render'],
  ['mat3 mixed [true, item, "raw", 5, 6] on renderCubemap3d.cubeBasis', 'let item = 2\ncellularAutomata3d().renderCubemap3d(cubeBasis: [true, item, "raw", 5, 6]).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d', 'cubeBasis', [0, 0, 0, 5, 6], 3, 'synth3d, render'],
  ['mat3 let [1 / 0] on renderCubemap3d.cubeBasis', 'let a = [1 / 0]\ncellularAutomata3d().renderCubemap3d(cubeBasis: a).write(o0)', 'render/renderCubemap3d', 'renderCubemap3d', 'cubeBasis', [1, 0, 0, 0, 1, 0, 0, 0, 1], 1, 'synth3d, render', 'null'],
]) {
  test(`GAP-092 array literal (${label}) matches pinned authority`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(
      compiled.diagnostics,
      Array.from({ length: warningCount }, () => ({
        code: 'S002',
        severity: 'warning',
        message: nonFinite === undefined
          ? `Array element must be a number for '${parameter}' in ${callName}()`
          : `Argument out of range for '${parameter}' in ${callName}() (got ${nonFinite}, requires a finite number)`,
      })),
    )
  })
}

test('GAP-092 inline chain clone history, repeated let uses, and controls remain intact', () => {
  const letChainFloat = compileProgram(
    'let c = noise(scaleX: [1 / 0])\nnoise().blendMode(blendTex: c).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    letChainFloat.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'synth/noise',
    ).params.scaleX,
    [null],
  )
  assert.deepEqual(letChainFloat.diagnostics, [])

  const directChainFloat = compileProgram(
    'noise().blendMode(blendTex: noise(scaleX: [1 / 0])).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    directChainFloat.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'synth/noise',
    ).params.scaleX,
    [Infinity],
  )
  assert.deepEqual(directChainFloat.diagnostics, [])

  const repeatedLet = compileProgram(
    'let a = [1 / 0, true]\nnoise(scaleX: a).write(o0)\nnoise(scaleX: a).write(o1)',
    'synth',
  )
  assert.deepEqual(repeatedLet.chains[0].steps[0].params.scaleX, [null, 0])
  assert.deepEqual(repeatedLet.chains[1].steps[0].params.scaleX, [null, 0])
  assert.deepEqual(
    repeatedLet.diagnostics,
    Array.from({ length: 2 }, () => ({
      code: 'S002',
      severity: 'warning',
      message: "Array element must be a number for 'scaleX' in noise()",
    })),
  )

  // Pending forward-let S003 inside scalar/mismatched array literal stays S003
  assert.throws(
    () => compileProgram('noise(scaleX: [1, zzz]).write(o0)\nlet zzz = 2', 'synth'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )

  // Bound effect/chain identifiers inside scalar/mismatched array literals stay
  // identifiers (coerced to 0 with S002) without compiling extraneous inline chains.
  const effectIdentArray = compileProgram(
    'let c = noise(scaleX: 10)\nnoise(scaleX: [c, 2]).write(o0)',
    'synth',
  )
  assert.deepEqual(stepParam(effectIdentArray, 'synth/noise', 'scaleX'), [0, 2])
  assert.equal(effectIdentArray.chains[0].steps[0].inlineChains?.length ?? 0, 0)
  assert.deepEqual(effectIdentArray.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'scaleX' in noise()" },
  ])

  const readChainIdentArray = compileProgram(
    'noise().write(o1)\nlet c = read(o1).invert()\nnoise(scaleX: [c, 2]).write(o0)',
    'synth, filter',
  )
  assert.deepEqual(readChainIdentArray.chains[1].steps[0].params.scaleX, [0, 2])
  assert.equal(readChainIdentArray.chains[1].steps[0].inlineChains?.length ?? 0, 0)
  assert.deepEqual(readChainIdentArray.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'scaleX' in noise()" },
  ])

  // Unselected pick branch does not emit S002
  const unselected = compileProgram('noise(scaleX: pick([true], 75)).write(o0)', 'synth')
  assert.equal(stepParam(unselected, 'synth/noise', 'scaleX'), 75)
  assert.deepEqual(unselected.diagnostics, [])

  // Out-of-order array arguments still emit S002 warnings in definition parameter order
  const ordered = compileProgram('noise(scaleX: [true], octaves: [false]).write(o0)', 'synth')
  assert.deepEqual(stepParam(ordered, 'synth/noise', 'scaleX'), [0])
  assert.deepEqual(stepParam(ordered, 'synth/noise', 'octaves'), [0])
  assert.deepEqual(ordered.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'octaves' in noise()" },
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'scaleX' in noise()" },
  ])

  // Trailing comma, line comment and blank lines before `]` are all allowed and
  // contribute no element: only the authored 1 survives, with no diagnostic.
  const commented = compileProgram('noise(scaleX: [1, // c\n]).write(o0)', 'synth')
  assert.deepEqual(stepParam(commented, 'synth/noise', 'scaleX'), [1])
  assert.deepEqual(commented.diagnostics, [])
  const blankLines = compileProgram('noise(scaleX: [\n\t1,\n\n]).write(o0)', 'synth')
  assert.deepEqual(stepParam(blankLines, 'synth/noise', 'scaleX'), [1])
  assert.deepEqual(blankLines.diagnostics, [])

  // An authored -0 element keeps its sign with no diagnostic; a stacked unary
  // sign still folds to the plain number.
  const negativeZero = compileProgram('noise(scaleX: [-0]).write(o0)', 'synth')
  assert.ok(Object.is(stepParam(negativeZero, 'synth/noise', 'scaleX')[0], -0))
  assert.deepEqual(negativeZero.diagnostics, [])
  for (const [arg, expected] of [['[+1]', [1]], ['[--1]', [1]], ['[- 1]', [-1]]]) {
    const folded = compileProgram(`noise(scaleX: ${arg}).write(o0)`, 'synth')
    assert.deepEqual(stepParam(folded, 'synth/noise', 'scaleX'), expected, arg)
    assert.deepEqual(folded.diagnostics, [], arg)
  }

  // An empty array literal on a fixed-width vector parameter reaches the plan
  // as an empty array with no diagnostic; only the direct JavaScript API
  // rejects it for arity (asserted below with /must be a vec2/).
  const emptyVec2 = compileProgram('media(imageSize: []).write(o0)', 'synth')
  assert.deepEqual(stepParam(emptyVec2, 'synth/media', 'imageSize'), [])
  assert.deepEqual(emptyVec2.diagnostics, [])

  // A nested array literal is not an authored Number: the outer slot reports
  // one S002 per nested array and substitutes 0, and an inner bool element is
  // never reported because the inner array is not flattened.
  const nested = compileProgram('noise(scaleX: [[1], [2, true]]).write(o0)', 'synth')
  assert.deepEqual(stepParam(nested, 'synth/noise', 'scaleX'), [0, 0])
  assert.deepEqual(nested.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'scaleX' in noise()" },
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'scaleX' in noise()" },
  ])

  // An empty slot between commas, a leading comma and an object literal inside
  // an array stay located parse errors: no plan is produced at all.
  for (const [literal, at] of [['[1,,2]', '3:18'], ['[,1]', '3:16'], ['[{a: 1}]', '3:16']]) {
    assert.throws(
      () => compileProgram(`noise(scaleX: ${literal}).write(o0)`, 'synth'),
      (error) => error.code === undefined && error.message === `<dsl>:${at}: Expected DSL value`,
      literal,
    )
  }
  // `1e3` is not a number token in this grammar, so the array keeps its `]`
  // owed closer (P002) at end of input.
  assert.throws(
    () => compileProgram('noise(scaleX: [1e3]).write(o0)', 'synth'),
    (error) => error.code === 'P002' && error.message === '<dsl>:3:17: Expected "]"',
  )
  assert.throws(
    () => compileProgram('noise(scaleX: [1, 2).write(o0)', 'synth'),
    (error) => error.code === 'P001' && error.message === '<dsl>:3:20: Expected "]"',
  )

  // Unknown parameter passed an array literal still fails with S001 (not S002)
  assert.throws(
    () => compileProgram('noise(bogus: [true]).write(o0)', 'synth'),
    (error) => error.code === 'S001' && /Unknown parameter "bogus"/.test(error.message),
  )

  // Direct JavaScript API validation rejects malformed arrays across all parameter types
  const noise = registry.resolve('noise', ['synth'])
  for (const invalid of [[], [1], [1, 2], [Infinity], [null]]) {
    assert.throws(() => noise.normalizeArguments([{ name: 'scaleX', value: invalid }]), /must be a finite number/)
    assert.throws(() => noise.normalizeArguments([{ name: 'octaves', value: invalid }]), /must be an integer/)
    assert.throws(() => noise.normalizeArguments([{ name: 'ridges', value: invalid }]), /must be boolean/)
  }
  const channel = registry.resolve('channel', ['filter'])
  assert.throws(() => channel.normalizeArguments([{ name: 'channel', value: [1] }]), /must be an enum value/)
  const cellNoise = compileProgram('cellNoise().write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].definition
  assert.throws(() => cellNoise.normalizeArguments([{ name: 'palette', value: [1] }]), /must be an enum value/)
  assert.throws(() => cellNoise.normalizeArguments([{ name: 'paletteOffset', value: [1, 2] }]), /must be a vec3/)
  assert.throws(() => cellNoise.normalizeArguments([{ name: 'paletteOffset', value: [1, 2, 3, 4] }]), /must be a vec3/)
  const text = registry.resolve('text', ['filter'])
  assert.throws(() => text.normalizeArguments([{ name: 'text', value: [1] }]), /must be a string/)
  assert.throws(() => text.normalizeArguments([{ name: 'justify', value: [1] }]), /must be a string/)
  const ca3d = registry.resolve('cellularAutomata3d', ['synth3d'])
  assert.throws(() => ca3d.normalizeArguments([{ name: 'seedVol', value: [1] }]), /must be a volume reference/)
  assert.throws(() => ca3d.normalizeArguments([{ name: 'seedGeo', value: [1] }]), /must be a geometry reference/)
  // Null volume and geometry references stay a direct-API rejection; only DSL
  // compilation (dslNullUnset) may pass the upstream explicit-unset null.
  assert.throws(() => ca3d.normalizeArguments([{ name: 'seedVol', value: null }]), /must be a volume reference/)
  assert.throws(() => ca3d.normalizeArguments([{ name: 'seedGeo', value: null }]), /must be a geometry reference/)
  assert.equal(ca3d.normalizeArguments([{ name: 'seedVol', value: null }], { dslNullUnset: true }).seedVol, null)
  assert.equal(ca3d.normalizeArguments([{ name: 'seedGeo', value: null }], { dslNullUnset: true }).seedGeo, null)
  const media = registry.resolve('media', ['synth'])
  for (const invalid of [[], [1], [1, 2, 3]]) {
    assert.throws(() => media.normalizeArguments([{ name: 'imageSize', value: invalid }]), /must be a vec2/)
  }
  const remap = registry.resolve('remap', ['synth'])
  for (const invalid of [[], [1, 2], [1, 2, 3, 4, 5]]) {
    assert.throws(() => remap.normalizeArguments([{ name: 'zone0_bounds', value: invalid }]), /must be a vec4/)
  }
  const solid = registry.resolve('solid', ['synth'])
  for (const invalid of [[], [1, 2], [1, 2, 3, 4, 5]]) {
    assert.throws(() => solid.normalizeArguments([{ name: 'color', value: invalid }]), /must be an RGB or RGBA color/)
  }
  const cubemap = registry.resolve('renderCubemap3d', ['render'])
  for (const invalid of [[], [1, 2], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]]) {
    assert.throws(() => cubemap.normalizeArguments([{ name: 'cubeBasis', value: invalid }]), /must be a mat3/)
  }

  // Positive controls: matching-length vector/color/mat3 array literals and scalar values stay intact
  const vec2Match = compileProgram('media(imageSize: [1, 2]).write(o0)', 'synth')
  assert.deepEqual(stepParam(vec2Match, 'synth/media', 'imageSize'), [1, 2])
  assert.deepEqual(vec2Match.diagnostics, [])
  const colorMatch = compileProgram('solid(color: [1, 0, 0]).write(o0)', 'synth')
  assert.deepEqual(stepParam(colorMatch, 'synth/solid', 'color'), [1, 0, 0])
  assert.deepEqual(colorMatch.diagnostics, [])
  const mat3Match = compileProgram('cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 0, 0, 0, 1, 0, 0, 0, 1]).write(o0)', 'synth3d, render')
  assert.deepEqual(stepParam(mat3Match, 'render/renderCubemap3d', 'cubeBasis'), [1, 0, 0, 0, 1, 0, 0, 0, 1])
  assert.deepEqual(mat3Match.diagnostics, [])
})
