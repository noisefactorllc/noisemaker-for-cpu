import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

// Newlines are whitespace in the 2.x DSL: a chain may be broken before a '.',
// after a '.', and inside an argument list, and it still compiles to the same
// steps as the single-line chain. A newline on its own never joins two
// statements into one chain.

const registry = createDefaultRegistry()
const HEAD = 'search synth, filter, mixer\n'
const TAIL = 'render(o0)\n'
const SIZE = 8
const TIME = 0.25

// Locations legitimately differ between the two spellings, so the compiled
// plan is compared with every location removed.
function plan(source) {
  return JSON.parse(JSON.stringify(compileDsl(source, registry), (key, value) =>
    ['loc', 'sourceName', 'index', 'line', 'column', 'nameLoc'].includes(key) ? undefined : value))
}

function renderBytes(source) {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  return Buffer.from(renderer.render(source, { width: SIZE, height: SIZE, time: TIME, seed: 1 }).toRgba8())
}

const PROGRAMS = (body) => HEAD + body + '\n' + TAIL

// Each pair is [single-line chain, the same chain broken across newlines].
const CHAINS = [
  ['newline before each dot',
    'noise(seed: 1).blur().write(o0)',
    'noise(seed: 1)\n  .blur()\n  .write(o0)'],
  ['newline after each dot',
    'noise(seed: 1).blur().write(o0)',
    'noise(seed: 1).\n  blur().\n  write(o0)'],
  ['newline inside the argument list',
    'noise(seed: 1).blur().write(o0)',
    'noise(\n  seed: 1\n).blur().write(o0)'],
  ['newlines before dots and inside an argument list',
    'noise(seed: 1).blur().blendMode(blendTex: noise(seed: 2), mode: screen).write(o0)',
    'noise(\n  seed: 1\n)\n  .blur()\n  .blendMode(\n    blendTex: noise(seed: 2),\n    mode: screen\n  )\n  .write(o0)'],
  ['newline inside an inline chain argument',
    'noise(seed: 1).blendMode(blendTex: solid(color: #ff0000).invert(), mode: screen).write(o0)',
    'noise(seed: 1)\n  .blendMode(\n    blendTex: solid(color: #ff0000)\n      .invert(),\n    mode: screen\n  )\n  .write(o0)'],
  ['tabs, spaces and blank lines between elements',
    'noise(seed: 1).blur().write(o0)',
    'noise(seed: 1)\n\n\t.blur()   \n\n\t.write(o0)'],
  ['newlines around a maybe tail',
    'noise(seed: 1).maybe(1) { .blur() }.write(o0)',
    'noise(seed: 1)\n  .maybe(1) {\n    .blur()\n  }\n  .write(o0)'],
  ['newlines around a subchain block',
    'noise(seed: 1).subchain(name: "s") { .blur() }.write(o0)',
    'noise(seed: 1)\n  .subchain(name: "s") {\n    .blur()\n  }\n  .write(o0)'],
]

for (const [label, single, multiline] of CHAINS) {
  test(`a chain with ${label} compiles to the same plan as the single-line chain`, () => {
    assert.deepEqual(plan(PROGRAMS(multiline)), plan(PROGRAMS(single)), label)
  })
}

test('a multiline chain renders the same pixels as the single-line chain', () => {
  for (const [label, single, multiline] of CHAINS.slice(0, 5)) {
    assert.deepEqual(renderBytes(PROGRAMS(multiline)), renderBytes(PROGRAMS(single)), label)
  }
})

test('the multiline chains keep their call order and their single write()', () => {
  const compiled = compileDsl(PROGRAMS('noise(\n  seed: 1\n)\n  .blur()\n  .write(o0)'), registry)
  assert.equal(compiled.chains.length, 1)
  assert.deepEqual(
    compiled.chains[0].steps.map((step) => step.definition?.id ?? step.kind),
    ['synth/noise', 'filter/blur', 'write'],
  )
  assert.deepEqual(compiled.chains[0].steps.at(-1).surface, 'o0')
  assert.deepEqual(compiled.renderSurface, 'o0')
})

test('two statements separated by a newline stay two chains', () => {
  const compiled = compileDsl(HEAD + 'noise(seed: 1).blur().write(o0)\nnoise(seed: 2).invert().write(o1)\n' + TAIL, registry)
  assert.equal(compiled.chains.length, 2)
  assert.deepEqual(
    compiled.chains.map((chain) => chain.steps.map((step) => step.definition?.id ?? `${step.kind}:${step.surface}`)),
    [
      ['synth/noise', 'filter/blur', 'write:o0'],
      ['synth/noise', 'filter/invert', 'write:o1'],
    ],
  )
})

test('a statement chain does not absorb the following render directive', () => {
  const compiled = compileDsl('search synth\nnoise(seed: 1).write(o0)\nrender(o0)\n', registry)
  assert.equal(compiled.chains.length, 1)
  assert.deepEqual(compiled.chains[0].steps.map((step) => step.definition?.id ?? `write:${step.surface}`), ['synth/noise', 'write:o0'])
  assert.equal(compiled.renderSurface, 'o0')
})

test('a newline before a dot continues the chain rather than starting a statement', () => {
  // write() must end a chain, so a newline-led dot after it continues that same
  // chain and is diagnosed as a generator chain that lost its final write().
  assert.throws(
    () => compileDsl('search synth, filter\nnoise(seed: 1).write(o0)\n  .blur()\nrender(o0)\n', registry),
    /Generator chain must end with write\(oN\)/,
  )
})

test('CRLF line endings compile a multiline chain the same way as LF', () => {
  const lf = PROGRAMS('noise(seed: 1)\n  .blur()\n  .write(o0)')
  const crlf = PROGRAMS('noise(seed: 1).blur().write(o0)').replace(/\n/g, '\r\n')
  assert.deepEqual(plan(lf.replace(/\n/g, '\r\n')), plan(crlf))
})

// Comments are whitespace to the tokenizer, so a comment written between two
// steps of a newline-split chain must not end the chain and must not shift a
// later call: one chain plan, identical to the single-line spelling.
const SINGLE = 'noise(seed: 1).blur().write(o0)'

const COMMENTS = [
  ['a line comment before a newline-led dot',
    'noise(seed: 1)\n  // mid\n  .blur()\n  .write(o0)'],
  ['a block comment before a newline-led dot',
    'noise(seed: 1)\n  /* block */\n  .blur()\n  .write(o0)'],
  ['line and block comments alternating between every step',
    'noise(seed: 1)\n  // mid\n  .blur()\n  /* block */\n  .write(o0)'],
  ['a comment trailing a newline-led dot',
    'noise(seed: 1).\n  // mid\n  blur().\n  write(o0)'],
  ['a comment between a trailing dot and its call',
    'noise(seed: 1).\n  /* block */\n  blur().write(o0)'],
  ['an inline comment after a call',
    'noise(seed: 1) // mid\n  .blur() /* block */ .write(o0)'],
]

for (const [label, multiline] of COMMENTS) {
  test(`a chain with ${label} stays one chain`, () => {
    assert.deepEqual(plan(PROGRAMS(multiline)), plan(PROGRAMS(SINGLE)), label)
    assert.equal(compileDsl(PROGRAMS(multiline), registry).chains.length, 1, label)
  })
}

// A multiline argument list combined with multiline chaining keeps every call
// on the line it is actually written on: the calls are found by name order, and
// the reported lines pin the tokenizer's newline accounting (not just the AST
// shape, which is location-free in `plan`).
test('multiline arguments plus multiline chaining keep accurate LF line numbers', () => {
  const source = 'noise(seed: 1,\n  2)\n  .blur(\n    radiusX: 1\n  )\n  .write(o0)'
  const calls = parseDsl(source).chains[0].calls
  assert.deepEqual(calls.map((call) => call.name ?? call.kind), ['noise', 'blur', 'write'])
  assert.deepEqual(calls.map((call) => [call.loc.line, call.loc.column]), [[1, 1], [3, 4], [6, 4]])
})

test('multiline arguments plus multiline chaining keep accurate CRLF line numbers', () => {
  const lf = 'noise(seed: 1,\n  2)\n  .blur(\n    radiusX: 1\n  )\n  .write(o0)'
  const crlf = lf.replace(/\n/g, '\r\n')
  const calls = parseDsl(crlf).chains[0].calls
  assert.deepEqual(calls.map((call) => call.name ?? call.kind), ['noise', 'blur', 'write'])
  // A CRLF pair advances the line once, so CRLF reports the same lines as LF...
  assert.deepEqual(calls.map((call) => call.loc.line), parseDsl(lf).chains[0].calls.map((call) => call.loc.line))
  // ...and the columns match too: `\r` is consumed with its `\n`, not counted.
  assert.deepEqual(calls.map((call) => call.loc.column), parseDsl(lf).chains[0].calls.map((call) => call.loc.column))
  assert.deepEqual(plan(PROGRAMS(crlf)), plan(PROGRAMS(lf)))
})
