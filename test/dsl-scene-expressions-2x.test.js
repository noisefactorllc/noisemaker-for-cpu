// CPU 2.x DSL W26 D25.4 / W13-W14: real scalar division and nested
// iterate()/replicate() binder expressions in scene composition.
//
// Division is a real quotient, not an integer one: `1 / 4` folds to 0.25 and
// `-3 / 2` to -1.5. A zero divisor folds to a non-finite value that the
// compiler reports as a parameter warning instead of crashing the program.
//
// A dotted name (`i.index`, `i.pos`, `i.count`) is a member reference, so an
// operation over one stays a deferred Binary node in the parsed scene instead
// of being folded; the binder (`i:`) is a keyword argument carrying the copy
// count, and `time` stays a bare identifier.

import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

// Locations are positions in the authored source, not part of the shape under
// test, so every AST comparison goes through this reader.
const bare = (value) => JSON.parse(JSON.stringify(value, (key, item) => (key === 'loc' ? undefined : item)))
const ref = (name) => ({ kind: 'identifier', name })

// A let binding's authored value, read from the AST so no parameter type can
// clamp or coerce the folded number.
const bound = (literal) => bare(parseDsl(`let a = ${literal}\n`).bindings[0].value)

// A float parameter (classicNoisedeck `distortion` spans -100..100, so no
// authored value is clamped).
const floatArg = (literal) => compileDsl(
  `search synth, classicNoisedeck\nsolid().lensDistortion(distortion: ${literal}).write(o0)\nrender(o0)`,
  registry,
)

// scene(<chain>) takes one positional argument holding the nested chain.
const scene = (body) => bare(parseDsl(`scene(${body}).write(o0)\n`).chains[0].calls[0]).args[0].value
const call = (chain, index = 0) => chain.calls[index]

test('real scalar division of integer operands folds to the exact quotient', () => {
  assert.equal(bound('1 / 4'), 0.25)
  assert.equal(bound('1 / 4'), 1 / 4)
  assert.equal(bound('3 / 4'), 0.75)
  assert.equal(bound('1 / 4 * 8'), 2)
  assert.equal(bound('(1 + 3) / 8'), 0.5)
})

test('a negative quotient keeps its sign', () => {
  assert.equal(bound('-3 / 2'), -1.5)
  assert.equal(bound('3 / -2'), -1.5)
  assert.equal(bound('-3 / -2'), 1.5)
})

test('a zero divisor never crashes the program: the parameter warns and defaults', () => {
  for (const literal of ['1 / 0', '-1 / 0', '0 / 0']) {
    const compiled = floatArg(literal)
    assert.equal(compiled.chains[0].steps[1].params.distortion, 0)
    assert.equal(compiled.diagnostics.length, 1)
    const [warning] = compiled.diagnostics
    assert.equal(warning.code, 'S002')
    assert.equal(warning.severity, 'warning')
    assert.match(warning.message, /requires a finite number/)
  }
  // A member reference keeps its operation instead of folding against it.
  assert.deepEqual(bound('1 / i.count'), { kind: 'binary', operator: '/', left: 1, right: ref('i.count') })
})

test('a dotted binder member is three tokens and one identifier name', () => {
  const tokens = tokenizeDsl('i.index / i.count').filter((token) => token.type !== 'eof')
  assert.deepEqual(tokens.map((token) => `${token.type}:${token.lexeme}`), [
    'identifier:i', 'punctuation:.', 'identifier:index', 'operator:/',
    'identifier:i', 'punctuation:.', 'identifier:count',
  ])
  assert.deepEqual(bound('i.pos.x'), ref('i.pos.x'))
})

test('iterate() nests a replicate() body and keeps the binder count', () => {
  const outer = call(scene('iterate(i: 4, replicate(copies: 3, mesh("box")))'))
  assert.equal(outer.name, 'iterate')
  assert.deepEqual(outer.args.map((arg) => arg.name), ['i', null])
  assert.equal(outer.args[0].value, 4)
  const inner = call(outer.args[1].value)
  assert.equal(inner.name, 'replicate')
  assert.deepEqual(inner.args.map((arg) => arg.name), ['copies', null])
  assert.equal(inner.args[0].value, 3)
  const mesh = call(inner.args[1].value)
  assert.equal(mesh.name, 'mesh')
  assert.deepEqual(mesh.args.map((arg) => [arg.name, arg.value]), [[null, 'box']])
})

test('replicate() nests an iterate() body and keeps both counts', () => {
  const outer = call(scene('replicate(copies: 3, iterate(i: 4, mesh("box")))'))
  assert.equal(outer.name, 'replicate')
  assert.deepEqual(outer.args.map((arg) => arg.name), ['copies', null])
  assert.equal(outer.args[0].value, 3)
  const inner = call(outer.args[1].value)
  assert.equal(inner.name, 'iterate')
  assert.deepEqual(inner.args.map((arg) => arg.name), ['i', null])
  assert.equal(inner.args[0].value, 4)
  assert.equal(inner.args[1].value.calls[0].name, 'mesh')
})

test('a nested iterate/replicate body keeps every binder member as a reference', () => {
  const outer = call(scene('replicate(copies: 3, iterate(i: 4, mesh("box", pos: [i.pos, i.index, i.count])))'))
  const inner = call(outer.args[1].value)
  const pos = call(inner.args[1].value).args[1]
  assert.equal(pos.name, 'pos')
  assert.deepEqual(pos.value, ['i.pos', 'i.index', 'i.count'].map(ref))
})

test('arithmetic over binder members stays deferred through the nesting', () => {
  const outer = call(scene('iterate(i: 4, replicate(copies: 3, mesh("box", pos: [i.index / i.count, 0, time])))'))
  const replicate = call(outer.args[1].value)
  const pos = call(replicate.args[1].value).args[1].value
  assert.deepEqual(pos[0], { kind: 'binary', operator: '/', left: ref('i.index'), right: ref('i.count') })
  assert.equal(pos[1], 0)
  assert.deepEqual(pos[2], ref('time'))
})

test('a unary minus on a binder member defers instead of folding', () => {
  const iterate = call(scene('iterate(i: 4, mesh("box", pos: [-i.index / i.count, 0, 0]))'))
  const pos = call(iterate.args[1].value).args[1].value
  assert.deepEqual(pos[0], {
    kind: 'binary', operator: '/',
    left: { kind: 'unary', operator: '-', argument: ref('i.index') },
    right: ref('i.count'),
  })
})

test('the nested scene parses without a reference root or populated submodules', () => {
  const saved = process.env.NM_REFERENCE_ROOT
  delete process.env.NM_REFERENCE_ROOT
  try {
    const outer = call(scene('replicate(copies: 3, iterate(i: 4, mesh("box", pos: [i.pos, i.count])))'))
    assert.equal(outer.kind, 'Call')
    assert.equal(outer.name, 'replicate')
    assert.equal(call(outer.args[1].value).name, 'iterate')
  } finally {
    if (saved !== undefined) process.env.NM_REFERENCE_ROOT = saved
  }
})
