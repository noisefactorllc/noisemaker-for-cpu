import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter, mixer') {
  const source = `search ${search}\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function collectSteps(chains) {
  const out = []
  const visit = (steps) => {
    for (const step of steps) {
      for (const inline of step.inlineChains ?? []) visit(inline.chain.steps)
      if (step.kind === 'effect') out.push(step)
    }
  }
  for (const chain of chains) visit(chain.steps)
  return out
}

function stepParam(compiled, effectId, parameter, occurrence = 0) {
  const matches = collectSteps(compiled.chains).filter((step) => step.definition?.id === effectId)
  assert.ok(matches[occurrence], `expected ${effectId} occurrence ${occurrence}`)
  return matches[occurrence].params[parameter]
}

// GAP-090 regression matrix matching pinned Noisemaker authority
// 5596e69fd6e3b9014e9df0f8674e10e70c332e11 (and current 2.x) validator.js
// clamp/clone behavior for float and int DSL parameters.

for (const [label, body, effectId, parameter, expected, expectedDiags, search = 'synth, filter, mixer', occurrence = 0] of [
  // Direct inline non-finite scalars on positive-min float (synth/noise.scaleX [1, 100])
  [
    'inline 1 / 0 on positive-min float scaleX',
    'noise(scaleX: 1 / 0).write(o0)',
    'synth/noise',
    'scaleX',
    100,
    ["Argument out of range for 'scaleX' in noise() (got Infinity, clamped to 100)"],
    'synth',
  ],
  [
    'inline -1 / 0 on positive-min float scaleX',
    'noise(scaleX: -1 / 0).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got -Infinity, clamped to 1)"],
    'synth',
  ],
  [
    'inline 0 / 0 on positive-min float scaleX',
    'noise(scaleX: 0 / 0).write(o0)',
    'synth/noise',
    'scaleX',
    NaN,
    ["Argument out of range for 'scaleX' in noise() (got NaN, clamped to NaN)"],
    'synth',
  ],
  [
    'inline +(1 / 0) on positive-min float scaleX',
    'noise(scaleX: +(1 / 0)).write(o0)',
    'synth/noise',
    'scaleX',
    100,
    ["Argument out of range for 'scaleX' in noise() (got Infinity, clamped to 100)"],
    'synth',
  ],
  [
    'inline -(1 / 0) on positive-min float scaleX',
    'noise(scaleX: -(1 / 0)).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got -Infinity, clamped to 1)"],
    'synth',
  ],

  // Direct inline non-finite scalars on positive-min int (synth/noise.octaves [1, 8])
  [
    'inline 1 / 0 on positive-min int octaves',
    'noise(octaves: 1 / 0).write(o0)',
    'synth/noise',
    'octaves',
    8,
    ["Argument out of range for 'octaves' in noise() (got Infinity, clamped to 8)"],
    'synth',
  ],
  [
    'inline -1 / 0 on positive-min int octaves',
    'noise(octaves: -1 / 0).write(o0)',
    'synth/noise',
    'octaves',
    1,
    ["Argument out of range for 'octaves' in noise() (got -Infinity, clamped to 1)"],
    'synth',
  ],
  [
    'inline 0 / 0 on positive-min int octaves',
    'noise(octaves: 0 / 0).write(o0)',
    'synth/noise',
    'octaves',
    NaN,
    ["Argument out of range for 'octaves' in noise() (got NaN, clamped to NaN)"],
    'synth',
  ],

  // Direct inline non-finite scalars on negative-min int (synth/noise.speed [-100, 100])
  [
    'inline 1 / 0 on negative-min int speed',
    'noise(speed: 1 / 0).write(o0)',
    'synth/noise',
    'speed',
    100,
    ["Argument out of range for 'speed' in noise() (got Infinity, clamped to 100)"],
    'synth',
  ],
  [
    'inline -1 / 0 on negative-min int speed',
    'noise(speed: -1 / 0).write(o0)',
    'synth/noise',
    'speed',
    -100,
    ["Argument out of range for 'speed' in noise() (got -Infinity, clamped to -100)"],
    'synth',
  ],
  [
    'inline 0 / 0 on negative-min int speed',
    'noise(speed: 0 / 0).write(o0)',
    'synth/noise',
    'speed',
    NaN,
    ["Argument out of range for 'speed' in noise() (got NaN, clamped to NaN)"],
    'synth',
  ],

  // Direct inline non-finite scalars on zero-min float (filter/adjust.brightness [0, 10])
  [
    'inline 1 / 0 on zero-min float brightness',
    'noise().adjust(brightness: 1 / 0).write(o0)',
    'filter/adjust',
    'brightness',
    10,
    ["Argument out of range for 'brightness' in adjust() (got Infinity, clamped to 10)"],
    'synth, filter',
  ],
  [
    'inline -1 / 0 on zero-min float brightness',
    'noise().adjust(brightness: -1 / 0).write(o0)',
    'filter/adjust',
    'brightness',
    0,
    ["Argument out of range for 'brightness' in adjust() (got -Infinity, clamped to 0)"],
    'synth, filter',
  ],
  [
    'inline 0 / 0 on zero-min float brightness',
    'noise().adjust(brightness: 0 / 0).write(o0)',
    'filter/adjust',
    'brightness',
    NaN,
    ["Argument out of range for 'brightness' in adjust() (got NaN, clamped to NaN)"],
    'synth, filter',
  ],

  // Direct inline non-finite scalars on unbounded float (filter/historicPalette.rotation) and int (filter/adjust.mode)
  [
    'inline 1 / 0 on unbounded float rotation',
    'noise().historicPalette(rotation: 1 / 0).write(o0)',
    'filter/historicPalette',
    'rotation',
    Infinity,
    [],
    'synth, filter',
  ],
  [
    'inline -1 / 0 on unbounded float rotation',
    'noise().historicPalette(rotation: -1 / 0).write(o0)',
    'filter/historicPalette',
    'rotation',
    -Infinity,
    [],
    'synth, filter',
  ],
  [
    'inline 0 / 0 on unbounded float rotation',
    'noise().historicPalette(rotation: 0 / 0).write(o0)',
    'filter/historicPalette',
    'rotation',
    NaN,
    ["Argument out of range for 'rotation' in historicPalette() (got NaN, clamped to NaN)"],
    'synth, filter',
  ],
  [
    'inline 1 / 0 on unbounded int mode',
    'noise().adjust(mode: 1 / 0).write(o0)',
    'filter/adjust',
    'mode',
    Infinity,
    [],
    'synth, filter',
  ],
  [
    'inline 0 / 0 on unbounded int mode',
    'noise().adjust(mode: 0 / 0).write(o0)',
    'filter/adjust',
    'mode',
    NaN,
    ["Argument out of range for 'mode' in adjust() (got NaN, clamped to NaN)"],
    'synth, filter',
  ],

  // Negative zero inline vs let-cloned
  [
    'inline -0 on negative-min int speed stays -0',
    'noise(speed: -0).write(o0)',
    'synth/noise',
    'speed',
    -0,
    [],
    'synth',
  ],
  [
    'inline -0 on positive-min float scaleX clamps to 1',
    'noise(scaleX: -0).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got 0, clamped to 1)"],
    'synth',
  ],
  [
    'let -0 on negative-min int speed becomes +0',
    'let s = -0\nnoise(speed: s).write(o0)',
    'synth/noise',
    'speed',
    0,
    [],
    'synth',
  ],

  // let-bound non-finite scalars: JSON clone converts Infinity/-Infinity/NaN -> null before clamp
  [
    'let 1 / 0 on positive-min float scaleX clamps null to 1',
    'let s = 1 / 0\nnoise(scaleX: s).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let -1 / 0 on positive-min float scaleX clamps null to 1',
    'let s = -1 / 0\nnoise(scaleX: s).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let 0 / 0 on positive-min float scaleX clamps null to 1',
    'let s = 0 / 0\nnoise(scaleX: s).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let 1 / 0 on positive-min int octaves clamps null to 1',
    'let s = 1 / 0\nnoise(octaves: s).write(o0)',
    'synth/noise',
    'octaves',
    1,
    ["Argument out of range for 'octaves' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let -1 / 0 on positive-min int octaves clamps null to 1',
    'let s = -1 / 0\nnoise(octaves: s).write(o0)',
    'synth/noise',
    'octaves',
    1,
    ["Argument out of range for 'octaves' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let 0 / 0 on positive-min int octaves clamps null to 1',
    'let s = 0 / 0\nnoise(octaves: s).write(o0)',
    'synth/noise',
    'octaves',
    1,
    ["Argument out of range for 'octaves' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'chained let alias 1 / 0 on scaleX clamps null to 1',
    'let s = 1 / 0\nlet t = s\nnoise(scaleX: t).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'unary +let 1 / 0 on scaleX clamps null to 1',
    'let s = 1 / 0\nnoise(scaleX: +s).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let 1 / 0 on negative-min int speed keeps null without diagnostic',
    'let s = 1 / 0\nnoise(speed: s).write(o0)',
    'synth/noise',
    'speed',
    null,
    [],
    'synth',
  ],
  [
    'let 0 / 0 on negative-min int speed keeps null without diagnostic',
    'let s = 0 / 0\nnoise(speed: s).write(o0)',
    'synth/noise',
    'speed',
    null,
    [],
    'synth',
  ],
  [
    'let 1 / 0 on zero-min float brightness keeps null without diagnostic',
    'let s = 1 / 0\nnoise().adjust(brightness: s).write(o0)',
    'filter/adjust',
    'brightness',
    null,
    [],
    'synth, filter',
  ],
  [
    'let 1 / 0 on unbounded float rotation keeps null without diagnostic',
    'let s = 1 / 0\nnoise().historicPalette(rotation: s).write(o0)',
    'filter/historicPalette',
    'rotation',
    null,
    [],
    'synth, filter',
  ],
  [
    'let 1 / 0 on unbounded int mode keeps null without diagnostic',
    'let s = 1 / 0\nnoise().adjust(mode: s).write(o0)',
    'filter/adjust',
    'mode',
    null,
    [],
    'synth, filter',
  ],

  // let-bound partials, chained partials, inline overrides, and let-bound chains
  [
    'let partial scaleX: 1 / 0 clamps null to 1',
    'let n = noise(scaleX: 1 / 0)\nn().write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let partial scaleX: 0 / 0 clamps null to 1',
    'let n = noise(scaleX: 0 / 0)\nn().write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let partial speed: 1 / 0 keeps null without diagnostic',
    'let n = noise(speed: 1 / 0)\nn().write(o0)',
    'synth/noise',
    'speed',
    null,
    [],
    'synth',
  ],
  [
    'let partial speed: -0 converts to +0',
    'let n = noise(speed: -0)\nn().write(o0)',
    'synth/noise',
    'speed',
    0,
    [],
    'synth',
  ],
  [
    'let partial overridden inline with -1 / 0 keeps inline -Infinity clamp',
    'let n = noise(scaleX: 1 / 0)\nn(scaleX: -1 / 0).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got -Infinity, clamped to 1)"],
    'synth',
  ],
  [
    'let partial overridden inline with 0 / 0 keeps inline NaN clamp',
    'let n = noise(scaleX: 1 / 0)\nn(scaleX: 0 / 0).write(o0)',
    'synth/noise',
    'scaleX',
    NaN,
    ["Argument out of range for 'scaleX' in noise() (got NaN, clamped to NaN)"],
    'synth',
  ],
  [
    'let positional partial merged with keyword override preserves let-cloned positional arg',
    'let n = noise(10, 1 / 0)\nn(scaleX: 50).write(o0)',
    'synth/noise',
    'octaves',
    1,
    ["Argument out of range for 'octaves' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let chain passed as inline texture clones scaleX: 1 / 0 to null -> 1',
    'let c = noise(scaleX: 1 / 0).blur()\nnoise().blendMode(tex: c).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth, filter, mixer',
    1,
  ],
  [
    'let chain passed as inline texture clones speed: 1 / 0 to null without diagnostic',
    'let c = noise(speed: 1 / 0).blur()\nnoise().blendMode(tex: c).write(o0)',
    'synth/noise',
    'speed',
    null,
    [],
    'synth, filter, mixer',
    1,
  ],

  // 2.x pick() and part/use forms
  [
    'pick inline 1 / 0 clamps to 100',
    'seed 3\nnoise(scaleX: pick(1 / 0, 1 / 0)).write(o0)',
    'synth/noise',
    'scaleX',
    100,
    ["Argument out of range for 'scaleX' in noise() (got Infinity, clamped to 100)"],
    'synth',
  ],
  [
    'pick inline 0 / 0 keeps NaN with S002',
    'seed 3\nnoise(scaleX: pick(0 / 0, 0 / 0)).write(o0)',
    'synth/noise',
    'scaleX',
    NaN,
    ["Argument out of range for 'scaleX' in noise() (got NaN, clamped to NaN)"],
    'synth',
  ],
  [
    'pick selecting let 1 / 0 clamps null to 1',
    'seed 3\nlet s = 1 / 0\nnoise(scaleX: pick(s, s)).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'let holding pick(1 / 0, 1 / 0) clamps null to 1',
    'seed 3\nlet p = pick(1 / 0, 1 / 0)\nnoise(scaleX: p).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'part body direct 1 / 0 clamps Infinity to 100',
    'part p {\n  noise(scaleX: 1 / 0)\n}\nuse(p).write(o0)',
    'synth/noise',
    'scaleX',
    100,
    ["Argument out of range for 'scaleX' in noise() (got Infinity, clamped to 100)"],
    'synth',
  ],
  [
    'part let default 1 / 0 clamps null to 1',
    'part p {\n  let x = 1 / 0\n  noise(scaleX: x)\n}\nuse(p).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],
  [
    'part use override 1 / 0 clamps null to 1',
    'part p {\n  let x = 2\n  noise(scaleX: x)\n}\nuse(p, x: 1 / 0).write(o0)',
    'synth/noise',
    'scaleX',
    1,
    ["Argument out of range for 'scaleX' in noise() (got null, clamped to 1)"],
    'synth',
  ],

  // Finite DSL controls
  [
    'finite float control 2.5 on scaleX passes without diagnostics',
    'noise(scaleX: 2.5).write(o0)',
    'synth/noise',
    'scaleX',
    2.5,
    [],
    'synth',
  ],
  [
    'finite fractional int control 2.5 on octaves passes without diagnostics in DSL',
    'noise(octaves: 2.5).write(o0)',
    'synth/noise',
    'octaves',
    2.5,
    [],
    'synth',
  ],
]) {
  test(label, () => {
    const compiled = compileProgram(body, search)
    const actual = stepParam(compiled, effectId, parameter, occurrence)
    assert.ok(Object.is(actual, expected), `expected ${Object.is(expected, -0) ? '-0' : String(expected)}, got ${Object.is(actual, -0) ? '-0' : String(actual)}`)
    assert.equal(compiled.diagnostics.length, expectedDiags.length)
    compiled.diagnostics.forEach((diag, index) => {
      assert.equal(diag.code, 'S002')
      assert.equal(diag.severity, 'warning')
      assert.equal(diag.message, expectedDiags[index])
    })
  })
}

test('direct JavaScript normalizeArguments rejects non-finite, null, and fractional int values', () => {
  const noiseDef = registry.resolve('noise', ['synth'])
  const historicDef = registry.resolve('historicPalette', ['filter'])

  for (const badFloat of [Infinity, -Infinity, NaN, null]) {
    assert.throws(() => noiseDef.normalizeArguments([{ name: 'scaleX', value: badFloat }]), TypeError)
    assert.throws(() => historicDef.normalizeArguments([{ name: 'rotation', value: badFloat }]), TypeError)
  }
  for (const badInt of [Infinity, -Infinity, NaN, null, 2.5]) {
    assert.throws(() => noiseDef.normalizeArguments([{ name: 'octaves', value: badInt }]), TypeError)
    assert.throws(() => noiseDef.normalizeArguments([{ name: 'speed', value: badInt }]), TypeError)
  }
})
