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

// GAP-084 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, effectId, callName, parameter, expected, warningCount, search = 'synth, filter, mixer'] of [
  // mixer/blendMode.blendTex — direct, let, pick across numeric, boolean, and empty arrays
  ['direct [1, 2] on blendMode.blendTex', 'noise().blendMode(blendTex: [1, 2]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [1, 2], 0, 'synth, mixer'],
  ['direct [true, false] on blendMode.blendTex', 'noise().blendMode(blendTex: [true, false]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0, 0], 2, 'synth, mixer'],
  ['direct [] on blendMode.blendTex', 'noise().blendMode(blendTex: []).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [], 0, 'synth, mixer'],
  ['let [1, 2] on blendMode.blendTex', 'let a = [1, 2]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [1, 2], 0, 'synth, mixer'],
  ['let [true, false] on blendMode.blendTex', 'let a = [true, false]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0, 0], 2, 'synth, mixer'],
  ['let [] on blendMode.blendTex', 'let a = []\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [], 0, 'synth, mixer'],
  ['pick [1, 2] on blendMode.blendTex', 'noise().blendMode(blendTex: pick([1, 2], o0)).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [1, 2], 0, 'synth, mixer'],
  ['pick [true, false] on blendMode.blendTex', 'noise().blendMode(blendTex: pick([true, false], o0)).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0, 0], 2, 'synth, mixer'],
  ['pick [] on blendMode.blendTex', 'noise().blendMode(blendTex: pick([], o0)).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [], 0, 'synth, mixer'],

  // filter/lighting.heightTex — direct, let, pick across numeric, boolean, and empty arrays
  ['direct [1, 2] on lighting.heightTex', 'noise().lighting(heightTex: [1, 2]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [1, 2], 0, 'synth, filter'],
  ['direct [true, false] on lighting.heightTex', 'noise().lighting(heightTex: [true, false]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [0, 0], 2, 'synth, filter'],
  ['direct [] on lighting.heightTex', 'noise().lighting(heightTex: []).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [], 0, 'synth, filter'],
  ['let [1, 2] on lighting.heightTex', 'let a = [1, 2]\nnoise().lighting(heightTex: a).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [1, 2], 0, 'synth, filter'],
  ['let [true, false] on lighting.heightTex', 'let a = [true, false]\nnoise().lighting(heightTex: a).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [0, 0], 2, 'synth, filter'],
  ['let [] on lighting.heightTex', 'let a = []\nnoise().lighting(heightTex: a).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [], 0, 'synth, filter'],
  ['pick [1, 2] on lighting.heightTex', 'noise().lighting(heightTex: pick([1, 2], o0)).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [1, 2], 0, 'synth, filter'],
  ['pick [true, false] on lighting.heightTex', 'noise().lighting(heightTex: pick([true, false], o0)).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [0, 0], 2, 'synth, filter'],
  ['pick [] on lighting.heightTex', 'noise().lighting(heightTex: pick([], o0)).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [], 0, 'synth, filter'],

  // Additional forms: part/use overrides, unary +, arithmetic, mixed non-numbers, positional, parallax
  [
    'part use override [1, 2] on blendMode.blendTex',
    'part p {\n  let t = o0\n  blendMode(blendTex: t)\n}\nnoise().use(p, t: [1, 2]).write(o0)',
    'mixer/blendMode',
    'blendMode',
    'blendTex',
    [1, 2],
    0,
    'synth, mixer',
  ],
  [
    'part use override [true, false] on blendMode.blendTex',
    'part p {\n  let t = o0\n  blendMode(blendTex: t)\n}\nnoise().use(p, t: [true, false]).write(o0)',
    'mixer/blendMode',
    'blendMode',
    'blendTex',
    [0, 0],
    2,
    'synth, mixer',
  ],
  [
    'part use override [] on blendMode.blendTex',
    'part p {\n  let t = o0\n  blendMode(blendTex: t)\n}\nnoise().use(p, t: []).write(o0)',
    'mixer/blendMode',
    'blendMode',
    'blendTex',
    [],
    0,
    'synth, mixer',
  ],
  ['unary +[1, 2] on blendMode.blendTex', 'noise().blendMode(blendTex: +[1, 2]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [1, 2], 0, 'synth, mixer'],
  ['unary +[true, false] on blendMode.blendTex', 'noise().blendMode(blendTex: +[true, false]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0, 0], 2, 'synth, mixer'],
  ['negative and float elements [-1, 2.5] on blendMode.blendTex', 'noise().blendMode(blendTex: [-1, 2.5]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [-1, 2.5], 0, 'synth, mixer'],
  ['arithmetic elements [1 + 2, 3 * 4] on blendMode.blendTex', 'noise().blendMode(blendTex: [1 + 2, 3 * 4]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [3, 12], 0, 'synth, mixer'],
  [
    'mixed non-number elements on blendMode.blendTex',
    'noise().blendMode(blendTex: [1, true, "x", zzz, #ff0000, o0, vec2(1, 2), [3]]).write(o0)',
    'mixer/blendMode',
    'blendMode',
    'blendTex',
    [1, 0, 0, 0, 0, 0, 0, 0],
    7,
    'synth, mixer',
  ],
  ['positional [1, 2] on blendMode', 'noise().blendMode([1, 2]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [1, 2], 0, 'synth, mixer'],
  ['direct [1, 2] on parallax.heightTex', 'noise().parallax(heightTex: [1, 2]).write(o0)', 'filter/parallax', 'parallax', 'heightTex', [1, 2], 0, 'synth, filter'],

  // Non-finite numeric elements and -0 on mixer/blendMode.blendTex (direct, pick, let, part/use, unary +)
  ['direct [1 / 0] on blendMode.blendTex', 'noise().blendMode(blendTex: [1 / 0]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity], 0, 'synth, mixer'],
  ['direct [-1 / 0] on blendMode.blendTex', 'noise().blendMode(blendTex: [-1 / 0]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [-Infinity], 0, 'synth, mixer'],
  ['direct [0 / 0] on blendMode.blendTex', 'noise().blendMode(blendTex: [0 / 0]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [NaN], 0, 'synth, mixer'],
  ['direct [-(1 / 0), +(1 / 0), -0] on blendMode.blendTex', 'noise().blendMode(blendTex: [-(1 / 0), +(1 / 0), -0]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [-Infinity, Infinity, -0], 0, 'synth, mixer'],
  ['direct mixed [1 / 0, true] on blendMode.blendTex', 'noise().blendMode(blendTex: [1 / 0, true]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity, 0], 1, 'synth, mixer'],
  ['direct mixed [0 / 0, false] on blendMode.blendTex', 'noise().blendMode(blendTex: [0 / 0, false]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [NaN, 0], 1, 'synth, mixer'],
  ['direct mixed [-1 / 0, "x"] on blendMode.blendTex', 'noise().blendMode(blendTex: [-1 / 0, "x"]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [-Infinity, 0], 1, 'synth, mixer'],
  ['unary +[1 / 0] on blendMode.blendTex', 'noise().blendMode(blendTex: +[1 / 0]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity], 0, 'synth, mixer'],
  ['pick [1 / 0] on blendMode.blendTex', 'noise().blendMode(blendTex: pick([1 / 0], o0)).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity], 0, 'synth, mixer'],
  ['pick [-1 / 0] on blendMode.blendTex', 'noise().blendMode(blendTex: pick([-1 / 0], o0)).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [-Infinity], 0, 'synth, mixer'],
  ['pick [0 / 0] on blendMode.blendTex', 'noise().blendMode(blendTex: pick([0 / 0], o0)).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [NaN], 0, 'synth, mixer'],
  ['pick mixed [1 / 0, true] on blendMode.blendTex', 'noise().blendMode(blendTex: pick([1 / 0, true], o0)).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity, 0], 1, 'synth, mixer'],
  ['element pick [pick(1 / 0, 1 / 0)] on blendMode.blendTex', 'noise().blendMode(blendTex: [pick(1 / 0, 1 / 0)]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity], 0, 'synth, mixer'],
  ['part body direct [1 / 0] on blendMode.blendTex', 'part p {\n  blendMode(blendTex: [1 / 0])\n}\nnoise().use(p).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity], 0, 'synth, mixer'],
  ['let [1 / 0] on blendMode.blendTex', 'let a = [1 / 0]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['let [-1 / 0] on blendMode.blendTex', 'let a = [-1 / 0]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['let [0 / 0] on blendMode.blendTex', 'let a = [0 / 0]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['let [1 / 0, -1 / 0, 0 / 0, -0] on blendMode.blendTex', 'let a = [1 / 0, -1 / 0, 0 / 0, -0]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null, null, null, -0], 0, 'synth, mixer'],
  ['let mixed [1 / 0, true] on blendMode.blendTex', 'let a = [1 / 0, true]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null, 0], 1, 'synth, mixer'],
  ['chained let alias [1 / 0] on blendMode.blendTex', 'let a = [1 / 0]\nlet b = a\nnoise().blendMode(blendTex: b).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['unary +let [1 / 0] on blendMode.blendTex', 'let a = [1 / 0]\nnoise().blendMode(blendTex: +a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['pick selecting let [1 / 0] over direct [2 / 0]', 'let a = [1 / 0]\nnoise().blendMode(blendTex: pick(a, [2 / 0])).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['pick selecting direct [2 / 0] over let [1 / 0]', 'let a = [1 / 0]\nnoise().blendMode(blendTex: pick([2 / 0], a)).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity], 0, 'synth, mixer'],
  ['let holding pick([1 / 0], [1 / 0]) on blendMode.blendTex', 'let a = pick([1 / 0], [1 / 0])\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['let holding [pick(1 / 0, 1 / 0)] on blendMode.blendTex', 'let a = [pick(1 / 0, 1 / 0)]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['part let default [1 / 0] on blendMode.blendTex', 'part p {\n  let t = [1 / 0]\n  blendMode(blendTex: t)\n}\nnoise().use(p).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['part use override [1 / 0] on blendMode.blendTex', 'part p {\n  let t = o0\n  blendMode(blendTex: t)\n}\nnoise().use(p, t: [1 / 0]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],

  // Non-finite numeric elements and -0 on filter/lighting.heightTex (direct, pick, let)
  ['direct [1 / 0] on lighting.heightTex', 'noise().lighting(heightTex: [1 / 0]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [Infinity], 0, 'synth, filter'],
  ['direct [-1 / 0] on lighting.heightTex', 'noise().lighting(heightTex: [-1 / 0]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [-Infinity], 0, 'synth, filter'],
  ['direct [0 / 0] on lighting.heightTex', 'noise().lighting(heightTex: [0 / 0]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [NaN], 0, 'synth, filter'],
  ['direct [-0] on lighting.heightTex', 'noise().lighting(heightTex: [-0]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [-0], 0, 'synth, filter'],
  ['direct mixed [1 / 0, true] on lighting.heightTex', 'noise().lighting(heightTex: [1 / 0, true]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [Infinity, 0], 1, 'synth, filter'],
  ['pick [1 / 0] on lighting.heightTex', 'noise().lighting(heightTex: pick([1 / 0], o0)).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [Infinity], 0, 'synth, filter'],
  ['pick [-1 / 0] on lighting.heightTex', 'noise().lighting(heightTex: pick([-1 / 0], o0)).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [-Infinity], 0, 'synth, filter'],
  ['pick [0 / 0] on lighting.heightTex', 'noise().lighting(heightTex: pick([0 / 0], o0)).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [NaN], 0, 'synth, filter'],
  ['let [1 / 0] on lighting.heightTex', 'let a = [1 / 0]\nnoise().lighting(heightTex: a).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [null], 0, 'synth, filter'],
  ['let [-1 / 0] on lighting.heightTex', 'let a = [-1 / 0]\nnoise().lighting(heightTex: a).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [null], 0, 'synth, filter'],
  ['let [0 / 0] on lighting.heightTex', 'let a = [0 / 0]\nnoise().lighting(heightTex: a).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [null], 0, 'synth, filter'],
  ['let [-0] on lighting.heightTex', 'let a = [-0]\nnoise().lighting(heightTex: a).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [-0], 0, 'synth, filter'],
  ['let mixed [1 / 0, true] on lighting.heightTex', 'let a = [1 / 0, true]\nnoise().lighting(heightTex: a).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [null, 0], 1, 'synth, filter'],

  // Authored element node kind preservation: scalar let identifiers inside surface arrays are Ident, not Number
  ['scalar let [x] on blendMode.blendTex', 'let x = 2\nnoise().blendMode(blendTex: [x]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['non-finite scalar let [x] on blendMode.blendTex', 'let x = 1 / 0\nnoise().blendMode(blendTex: [x]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['mixed authored number and scalar let [1, x, 3] on blendMode.blendTex', 'let x = 2\nnoise().blendMode(blendTex: [1, x, 3]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [1, 0, 3], 1, 'synth, mixer'],
  ['let-bound array of scalar let [x] on blendMode.blendTex', 'let x = 2\nlet a = [x]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['pick selecting scalar let [pick(x, x)] on blendMode.blendTex', 'let x = 2\nnoise().blendMode(blendTex: [pick(x, x)]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['pick selecting authored number [pick(x, 5)] on blendMode.blendTex', 'let x = 2\nnoise().blendMode(blendTex: [pick(x, 5)]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [5], 0, 'synth, mixer'],
  ['pick selecting scalar let [pick(5, x)] on blendMode.blendTex', 'let x = 2\nnoise().blendMode(blendTex: [pick(5, x)]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['unary +scalar let [+x] on blendMode.blendTex', 'let x = 2\nnoise().blendMode(blendTex: [+x]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['part let scalar [x] on blendMode.blendTex', 'part p {\n  let x = 2\n  blendMode(blendTex: [x])\n}\nnoise().use(p).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['part override scalar [x] on blendMode.blendTex', 'part p {\n  let x = 1\n  blendMode(blendTex: [x])\n}\nnoise().use(p, x: 2).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['part override array of scalar let [x] on blendMode.blendTex', 'let x = 2\npart p {\n  let t = o0\n  blendMode(blendTex: t)\n}\nnoise().use(p, t: [x]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
  ['random arithmetic [1 + rand(0, 0), -rand(0, 0), 1 / rand(0, 0)] on blendMode.blendTex', 'noise().blendMode(blendTex: [1 + rand(0, 0), -rand(0, 0), 1 / rand(0, 0)]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [1, -0, Infinity], 0, 'synth, mixer'],
  ['let random arithmetic [1 / rand(0, 0)] on blendMode.blendTex', 'let a = [1 / rand(0, 0)]\nnoise().blendMode(blendTex: a).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['scalar let [x] on lighting.heightTex', 'let x = 2\nnoise().lighting(heightTex: [x]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [0], 1, 'synth, filter'],
  ['non-finite scalar let [x] on lighting.heightTex', 'let x = 1 / 0\nnoise().lighting(heightTex: [x]).write(o0)', 'filter/lighting', 'lighting', 'heightTex', [0], 1, 'synth, filter'],

  // Clone provenance through let-held partial effects and call-site overrides
  ['let partial blendMode(blendTex: [1 / 0]) clones to [null]', 'let b = blendMode(blendTex: [1 / 0])\nnoise().b().write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['aliased let partial blendMode(blendTex: [1 / 0]) clones to [null]', 'let b = blendMode(blendTex: [1 / 0])\nlet b2 = b\nnoise().b2().write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [null], 0, 'synth, mixer'],
  ['let partial overridden at call site with direct [2 / 0] stays [Infinity]', 'let b = blendMode(blendTex: [1 / 0])\nnoise().b(blendTex: [2 / 0]).write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [Infinity], 0, 'synth, mixer'],
  ['let partial blendMode(blendTex: [x]) preserves Ident S002', 'let x = 2\nlet b = blendMode(blendTex: [x])\nnoise().b().write(o0)', 'mixer/blendMode', 'blendMode', 'blendTex', [0], 1, 'synth, mixer'],
]) {
  test(`GAP-084 surface array literal (${label}) matches authority`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(
      compiled.diagnostics,
      Array.from({ length: warningCount }, () => ({
        code: 'S002',
        severity: 'warning',
        message: `Array element must be a number for '${parameter}' in ${callName}()`,
      })),
    )
  })
}

test('GAP-084 repeated let uses, definition-order warnings, and deprecated surface aliases', () => {
  const repeated = compileProgram(
    'let a = [true, false]\nnoise().blendMode(blendTex: a).write(o0)\nnoise().blendMode(blendTex: a).write(o1)',
    'synth, mixer',
  )
  assert.deepEqual(repeated.chains[0].steps[1].params.blendTex, [0, 0])
  assert.deepEqual(repeated.chains[1].steps[1].params.blendTex, [0, 0])
  assert.deepEqual(
    repeated.diagnostics,
    Array.from({ length: 4 }, () => ({
      code: 'S002',
      severity: 'warning',
      message: "Array element must be a number for 'blendTex' in blendMode()",
    })),
  )

  const repeatedNonFinite = compileProgram(
    'let a = [1 / 0, true]\nnoise().blendMode(blendTex: a).write(o0)\nnoise().blendMode(blendTex: a).write(o1)',
    'synth, mixer',
  )
  assert.deepEqual(repeatedNonFinite.chains[0].steps[1].params.blendTex, [null, 0])
  assert.deepEqual(repeatedNonFinite.chains[1].steps[1].params.blendTex, [null, 0])
  assert.deepEqual(
    repeatedNonFinite.diagnostics,
    Array.from({ length: 2 }, () => ({
      code: 'S002',
      severity: 'warning',
      message: "Array element must be a number for 'blendTex' in blendMode()",
    })),
  )

  const repeatedScalarIdent = compileProgram(
    'let x = 2\nlet a = [x]\nnoise().blendMode(blendTex: a).write(o0)\nnoise().blendMode(blendTex: a).write(o1)',
    'synth, mixer',
  )
  assert.deepEqual(repeatedScalarIdent.chains[0].steps[1].params.blendTex, [0])
  assert.deepEqual(repeatedScalarIdent.chains[1].steps[1].params.blendTex, [0])
  assert.deepEqual(
    repeatedScalarIdent.diagnostics,
    Array.from({ length: 2 }, () => ({
      code: 'S002',
      severity: 'warning',
      message: "Array element must be a number for 'blendTex' in blendMode()",
    })),
  )

  const ordered = compileProgram('noise().alphaMask(baseTex: [true], blendTex: [false]).write(o0)', 'synth, mixer')
  assert.deepEqual(stepParam(ordered, 'mixer/alphaMask', 'blendTex'), [0])
  assert.deepEqual(stepParam(ordered, 'mixer/alphaMask', 'baseTex'), [0])
  assert.deepEqual(ordered.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'blendTex' in alphaMask()" },
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'baseTex' in alphaMask()" },
  ])

  const aliased = compileProgram('noise().dla(fieldTex: [true, false]).write(o0)', 'synth, points')
  assert.deepEqual(stepParam(aliased, 'points/dla', 'heightTex'), [0, 0])
  assert.equal(aliased.diagnostics.some((entry) => entry.code === 'S007'), true)
  assert.deepEqual(
    aliased.diagnostics.filter((entry) => entry.code === 'S002'),
    [
      { code: 'S002', severity: 'warning', message: "Array element must be a number for 'heightTex' in dla()" },
      { code: 'S002', severity: 'warning', message: "Array element must be a number for 'heightTex' in dla()" },
    ],
  )
})

test('GAP-084 nested and adjacent array literals warn once per outer element', () => {
  // A nested literal is one element: it collapses to 0 and warns once, not once
  // per inner element. An empty nested literal is still an element, so it warns.
  const single = compileProgram('noise().blendMode(blendTex: [[1]]).write(o0)', 'synth, mixer')
  assert.deepEqual(stepParam(single, 'mixer/blendMode', 'blendTex'), [0])
  assert.deepEqual(single.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'blendTex' in blendMode()" },
  ])

  const pair = compileProgram('noise().blendMode(blendTex: [[], [1]]).write(o0)', 'synth, mixer')
  assert.deepEqual(stepParam(pair, 'mixer/blendMode', 'blendTex'), [0, 0])
  assert.deepEqual(
    pair.diagnostics,
    Array.from({ length: 2 }, () => ({
      code: 'S002',
      severity: 'warning',
      message: "Array element must be a number for 'blendTex' in blendMode()",
    })),
  )

  // Two literal branches of one pick: the chosen branch is compiled once, so a
  // boolean element yields exactly one warning.
  const picked = compileProgram('noise().blendMode(blendTex: pick([true], [false])).write(o0)', 'synth, mixer')
  assert.deepEqual(stepParam(picked, 'mixer/blendMode', 'blendTex'), [0])
  assert.deepEqual(picked.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'blendTex' in blendMode()" },
  ])

  // -0 survives a direct literal with no warning (Object.is keeps the sign).
  const negativeZero = compileProgram('noise().blendMode(blendTex: [-0]).write(o0)', 'synth, mixer')
  assert.equal(Object.is(stepParam(negativeZero, 'mixer/blendMode', 'blendTex')[0], -0), true)
  assert.deepEqual(negativeZero.diagnostics, [])

  // The same count holds through a let binding: cloning the array does not walk
  // the nested literal again, so the outer element still warns exactly once.
  const cloned = compileProgram('let a = [[1], 2]\nnoise().blendMode(blendTex: a).write(o0)', 'synth, mixer')
  assert.deepEqual(stepParam(cloned, 'mixer/blendMode', 'blendTex'), [0, 2])
  assert.deepEqual(cloned.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'blendTex' in blendMode()" },
  ])
})

test('GAP-084 controls: valid surfaces, color fallbacks, non-array rejections, and strict JS API remain intact', () => {
  // Valid surface references and unselected pick branches
  const directRef = compileProgram('noise().blendMode(blendTex: read(o1)).write(o0)', 'synth, mixer')
  assert.equal(stepParam(directRef, 'mixer/blendMode', 'blendTex').name, 'o1')
  assert.deepEqual(directRef.diagnostics, [])

  const lightingRef = compileProgram('noise().lighting(heightTex: read(o1)).write(o0)', 'synth, filter')
  assert.equal(stepParam(lightingRef, 'filter/lighting', 'heightTex').name, 'o1')
  assert.deepEqual(lightingRef.diagnostics, [])

  const unselectedBlend = compileProgram('noise().blendMode(blendTex: pick(o0, [true, false])).write(o0)', 'synth, mixer')
  assert.equal(stepParam(unselectedBlend, 'mixer/blendMode', 'blendTex').name, 'o0')
  assert.deepEqual(unselectedBlend.diagnostics, [])

  const unselectedLighting = compileProgram('noise().lighting(heightTex: pick(o0, [true, false])).write(o0)', 'synth, filter')
  assert.equal(stepParam(unselectedLighting, 'filter/lighting', 'heightTex').name, 'o0')
  assert.deepEqual(unselectedLighting.diagnostics, [])

  // Hex color literals stay color fallbacks (including inside cloned inline chains)
  const hexDirect = compileProgram('noise().blendMode(blendTex: #ff0000).write(o0)', 'synth, mixer')
  assert.equal(stepParam(hexDirect, 'mixer/blendMode', 'blendTex'), null)
  assert.deepEqual(hexDirect.diagnostics, [])

  const hexInlineChain = compileProgram(
    'let c = noise().blendMode(blendTex: #ff0000)\nnoise().blendMode(blendTex: c).write(o0)',
    'synth, mixer',
  )
  const innerBlend = hexInlineChain.chains[0].steps[1].inlineChains[0].chain.steps.find(
    (step) => step.definition?.id === 'mixer/blendMode',
  )
  assert.equal(innerBlend.params.blendTex, null)
  assert.deepEqual(hexInlineChain.diagnostics, [])

  // Clone history and authored element kinds inside inline chains (direct vs let-held vs part override)
  const directInlineNonFinite = compileProgram(
    'noise().blendMode(blendTex: noise().blendMode(blendTex: [1 / 0, -1 / 0, 0 / 0, -0])).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    directInlineNonFinite.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'mixer/blendMode',
    ).params.blendTex,
    [Infinity, -Infinity, NaN, -0],
  )
  assert.deepEqual(directInlineNonFinite.diagnostics, [])

  const letInlineNonFinite = compileProgram(
    'let c = noise().blendMode(blendTex: [1 / 0, -1 / 0, 0 / 0, -0])\nnoise().blendMode(blendTex: c).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    letInlineNonFinite.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'mixer/blendMode',
    ).params.blendTex,
    [null, null, null, -0],
  )
  assert.deepEqual(letInlineNonFinite.diagnostics, [])

  const letInlineAliased = compileProgram(
    'let c = noise().blendMode(blendTex: [1 / 0])\nlet d = c\nnoise().blendMode(blendTex: d).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    letInlineAliased.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'mixer/blendMode',
    ).params.blendTex,
    [null],
  )
  assert.deepEqual(letInlineAliased.diagnostics, [])

  const letInlineLighting = compileProgram(
    'let c = noise().lighting(heightTex: [1 / 0])\nnoise().blendMode(blendTex: c).write(o0)',
    'synth, filter, mixer',
  )
  assert.deepEqual(
    letInlineLighting.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'filter/lighting',
    ).params.heightTex,
    [null],
  )
  assert.deepEqual(letInlineLighting.diagnostics, [])

  const letInlineIdent = compileProgram(
    'let x = 2\nlet c = noise().blendMode(blendTex: [x])\nnoise().blendMode(blendTex: c).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    letInlineIdent.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'mixer/blendMode',
    ).params.blendTex,
    [0],
  )
  assert.deepEqual(letInlineIdent.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'blendTex' in blendMode()" },
  ])

  const partOverrideInline = compileProgram(
    'part p {\n  let c = o0\n  blendMode(blendTex: c)\n}\nnoise().use(p, c: noise().blendMode(blendTex: [1 / 0])).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    partOverrideInline.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'mixer/blendMode',
    ).params.blendTex,
    [null],
  )
  assert.deepEqual(partOverrideInline.diagnostics, [])

  const letPickInline = compileProgram(
    'let c = pick(noise().blendMode(blendTex: [1 / 0]), noise().blendMode(blendTex: [1 / 0]))\nnoise().blendMode(blendTex: c).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    letPickInline.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'mixer/blendMode',
    ).params.blendTex,
    [null],
  )
  assert.deepEqual(letPickInline.diagnostics, [])

  const directPartInline = compileProgram(
    'part p {\n  blendMode(blendTex: noise().blendMode(blendTex: [1 / 0]))\n}\nnoise().use(p).write(o0)',
    'synth, mixer',
  )
  assert.deepEqual(
    directPartInline.chains[0].steps[1].inlineChains[0].chain.steps.find(
      (step) => step.definition?.id === 'mixer/blendMode',
    ).params.blendTex,
    [Infinity],
  )
  assert.deepEqual(directPartInline.diagnostics, [])

  // Non-array errors and pending forward-let errors remain unchanged
  assert.throws(
    () => compileProgram('noise().blendMode(blendTex: "o0").write(o0)', 'synth, mixer'),
    (error) => error.code === 'S001' && error.message.endsWith(": String literal not allowed for surface parameter 'blendTex'"),
  )
  assert.throws(
    () => compileProgram('noise().blendMode(blendTex: [1, zzz]).write(o0)\nlet zzz = 2', 'synth, mixer'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  assert.throws(() => compileProgram('noise().blendMode(blendTex: vec2(1, 2)).write(o0)', 'synth, mixer'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(blendTex: vec3(1, 2, 3)).write(o0)', 'synth, mixer'), /must be a surface reference/)
  assert.throws(() => compileProgram('noise().blendMode(blendTex: osc(sine)).write(o0)', 'synth, mixer'), /must be a surface reference/)

  // Strict JavaScript API validation still rejects array arguments on surface parameters
  const blendMode = registry.resolve('blendMode', ['mixer'])
  for (const invalid of [[1, 2], [true, false], [], [Infinity], [-Infinity], [NaN], [null]]) {
    assert.throws(() => blendMode.normalizeArguments([{ name: 'blendTex', value: invalid }]), /must be a surface reference/)
  }

  const lighting = registry.resolve('lighting', ['filter'])
  for (const invalid of [[1, 2], [true, false], [], [Infinity], [-Infinity], [NaN], [null]]) {
    assert.throws(() => lighting.normalizeArguments([{ name: 'heightTex', value: invalid }]), /must be a surface reference/)
  }

  // GAP-091 controls: a non-finite element in a matching array literal falls back
  // to the registered default with the offending component reported.
  const vec2NonFinite = compileProgram('media(imageSize: [1 / 0, 2]).write(o0)', 'synth')
  assert.deepEqual(stepParam(vec2NonFinite, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(vec2NonFinite.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'imageSize' in media() (got Infinity, requires a finite number)" },
  ])
  const colorNonFinite = compileProgram('solid(color: [1 / 0, 0.5, 0]).write(o0)', 'synth')
  assert.deepEqual(stepParam(colorNonFinite, 'synth/solid', 'color'), [0.5, 0.5, 0.5])
  assert.deepEqual(colorNonFinite.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'color' in solid() (got Infinity, requires a finite number)" },
  ])
})
