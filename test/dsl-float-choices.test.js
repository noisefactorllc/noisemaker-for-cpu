import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, effectCatalog, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

// GAP-038. A float parameter can declare inline choices. At the pinned
// authority the five `rotation` parameters below are type float with
// none: 0, fwd: 1 and back: -1. The authority validator resolves a bare
// identifier against inline choices, and its unparser writes the choice name.

const cli = resolve('bin/noisemaker-cpu.js')
const SIZE = 8
const TIME = 0.25
const SEED = 1

// Each program sets `rotation` on one of the five effects. `%` is replaced
// with the rotation value. The 2D base programs are the parity default
// fixtures. The volume program uses a small volume whose three rotations
// render three different frames.
const PROGRAMS = {
  'filter/palette': 'search filter, synth\nnoise(seed: 1, ridges: true).palette(rotation: %).write(o0)\nrender(o0)\n',
  'filter/historicPalette': 'search filter, synth\nnoise(seed: 1, ridges: true, colorMode: mono).historicPalette(rotation: %).write(o0)\nrender(o0)\n',
  'filter/tetraColorArray': 'search filter, synth\nnoise(seed: 1).tetraColorArray(smoothness: 0, rotation: %).write(o0)\nrender(o0)\n',
  'filter/tetraCosine': 'search filter, synth\nnoise(seed: 1).tetraCosine(rotation: %).write(o0)\nrender(o0)\n',
  'filter3d/palette3d': 'search synth3d, filter3d, render\nnoise3d(seed: 3, volumeSize: 8).palette3d(rotation: %).render3d().write(o0)\nrender(o0)\n',
}

function floatChoiceParams() {
  const found = []
  for (const definition of effectCatalog) {
    for (const [name, param] of Object.entries(definition.params)) {
      if (param.type === 'float' && param.choices) found.push({ id: definition.id, name, choices: param.choices })
    }
  }
  return found
}

function cases() {
  const out = []
  for (const { id, name, choices } of floatChoiceParams()) {
    for (const [choice, value] of Object.entries(choices)) {
      if (value === null) continue
      out.push({ id, name, choice, value, source: PROGRAMS[id].replace('%', choice), numeric: PROGRAMS[id].replace('%', String(value)) })
    }
  }
  return out
}

function renderer() {
  return new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
}

function renderBytes(source) {
  return Buffer.from(renderer().render(source, { width: SIZE, height: SIZE, time: TIME, seed: SEED }).toRgba8())
}

test('the catalog declares exactly the 15 float choice names of the five rotation parameters', () => {
  const params = floatChoiceParams()
  assert.deepEqual(params.map(({ id, name }) => `${id}.${name}`).sort(), Object.keys(PROGRAMS).map((id) => `${id}.rotation`).sort())
  assert.equal(cases().length, 15)
  for (const { choices } of params) assert.deepEqual(choices, { none: 0, fwd: 1, back: -1 })
})

test('every float choice name compiles to its numeric choice value', () => {
  const registry = createDefaultRegistry()
  for (const { id, name, choice, value, source } of cases()) {
    const plan = compileDsl(source, registry)
    const step = plan.chains[0].steps.find((entry) => entry.definition?.id === id)
    assert.equal(step.params[name], value, `${id} ${name}: ${choice}`)
  }
})

test('every float choice name renders the same RGBA bytes as its numeric value through the ESM API', () => {
  const frames = new Map()
  for (const { id, choice, source, numeric } of cases()) {
    const bytes = renderBytes(source)
    assert.deepEqual(bytes, renderBytes(numeric), `${id} rotation: ${choice}`)
    frames.set(`${id} ${choice}`, bytes.toString('hex'))
  }
  // The three choices of each effect render three different frames, so the
  // comparison above observes the resolved choice value.
  for (const id of Object.keys(PROGRAMS)) {
    const distinct = new Set(['none', 'fwd', 'back'].map((choice) => frames.get(`${id} ${choice}`)))
    assert.equal(distinct.size, 3, id)
  }
})

test('the CLI renders every float choice name to the same PNG as its numeric value', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-choices-'))
  try {
    for (const [index, { id, choice, source, numeric }] of cases().entries()) {
      const named = join(dir, `${index}-named.png`)
      const number = join(dir, `${index}-number.png`)
      const args = ['render', '-', '--width', String(SIZE), '--height', String(SIZE), '--time', String(TIME), '--seed', String(SEED), '--output']
      const first = spawnSync(process.execPath, [cli, ...args, named], { encoding: 'utf8', input: source })
      const second = spawnSync(process.execPath, [cli, ...args, number], { encoding: 'utf8', input: numeric })
      assert.equal(first.status, 0, `${id} rotation: ${choice}: ${first.stderr}`)
      assert.equal(second.status, 0, `${id} rotation: ${numeric}: ${second.stderr}`)
      assert.deepEqual(await readFile(named), await readFile(number), `${id} rotation: ${choice}`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('an unknown float choice reports S003 with the unresolved name', () => {
  const registry = createDefaultRegistry()
  for (const id of Object.keys(PROGRAMS)) {
    assert.throws(() => compileDsl(PROGRAMS[id].replace('%', 'wobble'), registry),
      { code: 'S003', message: /: Unknown value 'wobble' for 'rotation'\. Valid values: none, fwd, back$/ }, id)
  }
})

test('a parenthesized float choice name resolves to its numeric value for every rotation parameter', () => {
  const registry = createDefaultRegistry()
  for (const { id, name, choice, value } of cases()) {
    const plan = compileDsl(PROGRAMS[id].replace('%', `(${choice})`), registry)
    const step = plan.chains[0].steps.find((entry) => entry.definition?.id === id)
    assert.equal(step.params[name], value, `${id} ${name}: (${choice})`)
    assert.deepEqual(plan.diagnostics, [], `${id} ${name}: (${choice})`)
  }
})

test('a quoted float choice name is rejected with S001 for every rotation parameter', () => {
  const registry = createDefaultRegistry()
  for (const id of Object.keys(PROGRAMS)) {
    assert.throws(() => compileDsl(PROGRAMS[id].replace('%', '"fwd"'), registry), {
      code: 'S001',
      message: /: String literal not allowed for numeric parameter 'rotation' - strings are only valid for type: "string" parameters$/,
    }, id)
  }
})

test('float choice names are case sensitive', () => {
  const registry = createDefaultRegistry()
  for (const id of Object.keys(PROGRAMS)) {
    assert.throws(() => compileDsl(PROGRAMS[id].replace('%', 'FWD'), registry), {
      code: 'S003',
      message: /: Unknown value 'FWD' for 'rotation'\. Valid values: none, fwd, back$/,
    }, id)
  }
})

test('an authored -0.0 keeps its sign with no diagnostic and renders as the none choice', () => {
  const registry = createDefaultRegistry()
  const seen = new Set()
  for (const { id, name } of cases()) {
    if (seen.has(id)) continue
    seen.add(id)
    const plan = compileDsl(PROGRAMS[id].replace('%', '-0.0'), registry)
    const step = plan.chains[0].steps.find((entry) => entry.definition?.id === id)
    assert.ok(Object.is(step.params[name], -0), `${id} ${name} keeps negative zero`)
    assert.deepEqual(plan.diagnostics, [], id)
  }
  assert.deepEqual(
    renderBytes(PROGRAMS['filter/palette'].replace('%', '-0.0')),
    renderBytes(PROGRAMS['filter/palette'].replace('%', 'none')),
  )
})

test('a non-finite authored float choice value falls back to the default with S002', () => {
  const registry = createDefaultRegistry()
  const plan = compileDsl(PROGRAMS['filter/palette'].replace('%', '1 / 0'), registry)
  const step = plan.chains[0].steps.find((entry) => entry.definition?.id === 'filter/palette')
  assert.equal(step.params.rotation, 0)
  assert.deepEqual(plan.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'rotation' in palette() (got Infinity, requires a finite number)" },
  ])
})

// `bitEffects.rotation` is bounded to -180..180 but declares no choices, so it
// is the fixture for range handling alone; the choice fixtures below use the
// five `rotation` parameters that do declare { none, fwd, back }.
test('a bounded float parameter clamps a scalar but passes an array literal through untouched', () => {
  const registry = createDefaultRegistry()
  const definition = effectCatalog.find((entry) => entry.id === 'classicNoisedeck/bitEffects')
  assert.equal(Object.hasOwn(definition.params.rotation, 'choices'), false)
  const source = (arg) => `search classicNoisedeck, synth\nseed 1\nnoise(seed: 1).bitEffects(rotation: ${arg}).write(o0)\nrender(o0)\n`
  const scalar = compileDsl(source('181'), registry)
  const scalarStep = scalar.chains[0].steps.find((entry) => entry.definition?.id === 'classicNoisedeck/bitEffects')
  assert.equal(scalarStep.params.rotation, 180)
  assert.deepEqual(scalar.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'rotation' in bitEffects() (got 181, clamped to 180)" },
  ])
  // Upstream handles ArrayLiteral before the range check, so a one-element
  // array on a bounded float keeps its authored value and warns nothing.
  for (const [arg, expected] of [['[181]', [181]], ['[-500, 500]', [-500, 500]]]) {
    const plan = compileDsl(source(arg), registry)
    const step = plan.chains[0].steps.find((entry) => entry.definition?.id === 'classicNoisedeck/bitEffects')
    assert.deepEqual(step.params.rotation, expected, arg)
    assert.deepEqual(plan.diagnostics, [], arg)
  }
})

test('a bounded float parameter clamps an out-of-range value with S002', () => {
  const registry = createDefaultRegistry()
  const source = 'search classicNoisedeck, synth\nseed 1\nnoise(seed: 1).bitEffects(rotation: 181).write(o0)\nrender(o0)\n'
  const plan = compileDsl(source, registry)
  const step = plan.chains[0].steps.find((entry) => entry.definition?.id === 'classicNoisedeck/bitEffects')
  assert.equal(step.params.rotation, 180)
  assert.deepEqual(plan.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'rotation' in bitEffects() (got 181, clamped to 180)" },
  ])
})

// `rotation` on bitEffects is bounded to -180..180, so the low end clamps the
// same way the high end does, and the message carries the authored value.
test('a bounded float parameter clamps a negative out-of-range value with S002', () => {
  const registry = createDefaultRegistry()
  const source = (arg) => `search classicNoisedeck, synth\nseed 1\nnoise(seed: 1).bitEffects(rotation: ${arg}).write(o0)\nrender(o0)\n`
  const plan = compileDsl(source('-181'), registry)
  const step = plan.chains[0].steps.find((entry) => entry.definition?.id === 'classicNoisedeck/bitEffects')
  assert.equal(step.params.rotation, -180)
  assert.deepEqual(plan.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'rotation' in bitEffects() (got -181, clamped to -180)" },
  ])
  // In range in both directions stays untouched.
  for (const [arg, expected] of [['-180', -180], ['0', 0], ['180', 180]]) {
    const inRange = compileDsl(source(arg), registry)
    const inRangeStep = inRange.chains[0].steps.find((entry) => entry.definition?.id === 'classicNoisedeck/bitEffects')
    assert.equal(inRangeStep.params.rotation, expected, arg)
    assert.deepEqual(inRange.diagnostics, [], arg)
  }
  // A fractional value past the bound reports the authored number, not a rounded one.
  const fractional = compileDsl(source('180.5'), registry)
  assert.equal(fractional.chains[0].steps.find((entry) => entry.definition?.id === 'classicNoisedeck/bitEffects').params.rotation, 180)
  assert.deepEqual(fractional.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'rotation' in bitEffects() (got 180.5, clamped to 180)" },
  ])
})

// `bitEffects.rotation` is bounded but declares no choices, so it cannot show
// whether the ArrayLiteral branch skips choice resolution. These parameters do
// declare { none: 0, fwd: 1, back: -1 }, so a bare `fwd` resolves to 1 while
// `[fwd]` stays a non-number element: 0 plus one S002. Each effect is checked
// so a future catalog change cannot make the matrix vacuous again.
function choiceFixture(id) {
  const definition = effectCatalog.find((entry) => entry.id === id)
  assert.deepEqual(definition.params.rotation.choices, { none: 0, fwd: 1, back: -1 }, id)
  return (arg) => PROGRAMS[id].replace('%', arg)
}

test('an array literal on a choice float parameter never resolves a choice name', () => {
  const registry = createDefaultRegistry()
  for (const id of Object.keys(PROGRAMS)) {
    const source = choiceFixture(id)
    const call = id.slice(id.indexOf('/') + 1)
    const rotationOf = (plan) => plan.chains[0].steps.find((entry) => entry.definition?.id === id).params.rotation
    const warning = { code: 'S002', severity: 'warning', message: `Array element must be a number for 'rotation' in ${call}()` }

    // Control: the same names resolve as scalars, so [x] failing means the
    // array branch skipped resolution rather than the names being unknown.
    const scalar = compileDsl(source('fwd'), registry)
    assert.equal(rotationOf(scalar), 1, `${id} fwd`)
    assert.deepEqual(scalar.diagnostics, [], `${id} fwd`)

    for (const choice of ['fwd', 'none', 'back']) {
      const plan = compileDsl(source(`[${choice}]`), registry)
      assert.deepEqual(rotationOf(plan), [0], `${id} [${choice}]`)
      assert.deepEqual(plan.diagnostics, [warning], `${id} [${choice}]`)
    }

    // One S002 per name, in authored order, numbers untouched beside them.
    const mixed = compileDsl(source('[fwd, 1]'), registry)
    assert.deepEqual(rotationOf(mixed), [0, 1], `${id} [fwd, 1]`)
    assert.deepEqual(mixed.diagnostics, [warning], `${id} [fwd, 1]`)
    const both = compileDsl(source('[1, back]'), registry)
    assert.deepEqual(rotationOf(both), [1, 0], `${id} [1, back]`)
    assert.deepEqual(both.diagnostics, [warning], `${id} [1, back]`)

    // A `let` binding reaches the same branch with the same verdict.
    const [searchLine, ...rest] = PROGRAMS[id].split('\n')
    const bound = compileDsl([searchLine, 'let r = [fwd]', ...rest].join('\n').replace('%', 'r'), registry)
    assert.deepEqual(rotationOf(bound), [0], `${id} let [fwd]`)
    assert.deepEqual(bound.diagnostics, [warning], `${id} let [fwd]`)

    // Authored numbers on the same parameter are untouched, and -0 keeps its sign.
    const numeric = compileDsl(source('[1, -1, -0]'), registry)
    const values = rotationOf(numeric)
    assert.deepEqual(values, [1, -1, -0], `${id} numeric`)
    assert.ok(Object.is(values[2], -0), `${id} keeps negative zero`)
    assert.deepEqual(numeric.diagnostics, [], `${id} numeric`)
  }
})

// On the same choice float parameter, only a signed or arithmetic element is
// refused: the literal-level check runs before any choice table is consulted,
// so `-fwd` and `fwd + 1` die as non-numbers while `(fwd)`, `+fwd` and `fwd,`
// reach the plan as one S002 element of 0. An empty literal yields no element
// and no diagnostic.
test('an array literal on a choice float parameter refuses a signed or arithmetic name', () => {
  const registry = createDefaultRegistry()
  const source = (arg) => PROGRAMS['filter/tetraCosine'].replace('%', arg)
  const rotationOf = (plan) => plan.chains[0].steps.find((entry) => entry.definition?.id === 'filter/tetraCosine').params.rotation
  const warning = { code: 'S002', severity: 'warning', message: "Array element must be a number for 'rotation' in tetraCosine()" }

  const empty = compileDsl(source('[]'), registry)
  assert.deepEqual(rotationOf(empty), [])
  assert.deepEqual(empty.diagnostics, [])

  for (const literal of ['[(fwd)]', '[+fwd]', '[fwd,]']) {
    const plan = compileDsl(source(literal), registry)
    assert.deepEqual(rotationOf(plan), [0], literal)
    assert.deepEqual(plan.diagnostics, [warning], literal)
  }

  for (const [literal, message] of [['[-fwd]', '<dsl>:2:40: Expected number'], ['[fwd + 1]', '<dsl>:2:39: Expected number']]) {
    assert.throws(
      () => compileDsl(source(literal), registry),
      (error) => error.code === undefined && error.message === message,
      literal,
    )
  }

  // A stacked unary sign on a plain number still folds elementwise, while an
  // exponent form is not a number token here, so the literal keeps its owed `]`.
  const folded = compileDsl(source('[--1]'), registry)
  assert.deepEqual(rotationOf(folded), [1])
  assert.deepEqual(folded.diagnostics, [])
  assert.throws(
    () => compileDsl(source('[1e3]'), registry),
    (error) => error.code === 'P002' && error.message === '<dsl>:2:40: Expected "]"',
  )
})

test('a non-finite array element on a choice float parameter stays an authored number', () => {
  const registry = createDefaultRegistry()
  const source = choiceFixture('filter/tetraCosine')
  const rotationOf = (plan) => plan.chains[0].steps.find((entry) => entry.definition?.id === 'filter/tetraCosine').params.rotation
  // Array elements bypass the finite check the scalar branch applies, so a
  // direct 1 / 0 survives as Infinity while the same value through `let`
  // normalizes to null - both with no diagnostic.
  for (const [arg, expected] of [['[1 / 0]', [Infinity]], ['[0 / 0]', [NaN]], ['[-0]', [-0]]]) {
    const plan = compileDsl(source(arg), registry)
    const values = rotationOf(plan)
    assert.equal(values.length, 1, arg)
    if (Number.isNaN(expected[0])) assert.ok(Number.isNaN(values[0]), arg)
    else assert.ok(Object.is(values[0], expected[0]), arg)
    assert.deepEqual(plan.diagnostics, [], arg)
  }
  const bound = compileDsl('search filter, synth\nseed 1\nlet r = [1 / 0]\nnoise(seed: 1).tetraCosine(rotation: r).write(o0)\nrender(o0)\n', registry)
  assert.deepEqual(rotationOf(bound), [null])
  assert.deepEqual(bound.diagnostics, [])
})

test('the pinned authority compiler accepts and rejects the same float choice programs when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const { id, choice, source, numeric } of cases()) {
    assert.equal(reference.compile(source).accepted, true, `${id} rotation: ${choice}`)
    assert.equal(reference.compile(numeric).accepted, true, `${id} numeric`)
  }
  for (const id of Object.keys(PROGRAMS)) {
    assert.equal(reference.compile(PROGRAMS[id].replace('%', 'wobble')).accepted, false, `${id} rotation: wobble`)
  }
})
