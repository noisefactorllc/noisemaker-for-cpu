// CPU 2.x DSL W26 Phase 2 scene grammar: the `.deform()` member in all six modes
// (`twist`, `bend`, `taper`, `wave`, `noise`, `heightMap`) pinned to the canonical
// 2.x oracle chains. Only the grammar is asserted: `deform` is an ordinary
// identifier (no effect namespace defines it here), so every case lexes and parses
// without a registry or an NM_REFERENCE_ROOT reference tree. `heightMap: o1` must
// stay a surface node, `seed: 42` a plain number, and `iterate(deform: 3, ...)`
// must keep the binder on the iterate head while the nested chain stays verbatim.
import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'

const TWIST = 'mesh("box").deform(mode: "twist", strength: 0.5)'
const BEND = 'mesh("box").deform(mode: "bend", strength: 0.3, axis: "y")'
const TAPER = 'mesh("plane").deform(mode: "taper", strength: 0.2)'
const WAVE = 'mesh("plane").deform(mode: "wave", strength: 0.2, frequency: 3, phase: 1.5)'
const NOISE = 'mesh("sphere").deform(mode: "noise", strength: 0.15, frequency: 2, seed: 42)'
const HEIGHTMAP = 'mesh("plane").deform(mode: "heightMap", strength: 0.5, frequency: 1, heightMap: o1)'
const MODES = { twist: TWIST, bend: BEND, taper: TAPER, wave: WAVE, noise: NOISE, heightMap: HEIGHTMAP }

// The canonical oracle scene: one mesh per deform mode, all six in one scene().
const SCENE = `scene(${TWIST}, ${BEND}, ${TAPER}, ${WAVE}, ${NOISE}, ${HEIGHTMAP}).write(o0)\n`
const ITERATED = 'iterate(deform: 3, scene(mesh("box").deform(mode: "twist", strength: 0.5))).write(o0)\n'

// Drop source locations so an AST assertion reads as structure only.
const shape = (node) => Array.isArray(node)
  ? node.map(shape)
  : node && typeof node === 'object'
    ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'loc').map(([key, value]) => [key, shape(value)]))
    : node

const chainOf = (source) => parseDsl(`${source}\n`).chains[0]

// Argument list of one call as [name, value] pairs, locations dropped.
const argsOf = (call) => shape(call.args.map((arg) => [arg.name, arg.value]))

// The `.deform()` member of `mesh(...).deform(...)`: the second call of the chain.
const deformOf = (source) => chainOf(source).calls[1]

const deformArgs = (source) => argsOf(deformOf(source))

const parses = (source) => {
  try {
    parseDsl(`${source}\n`)
    return null
  } catch (error) {
    return error
  }
}

test('deform, mode, strength, frequency, phase, seed, axis and heightMap are plain identifiers', () => {
  const tokens = tokenizeDsl(SCENE).filter((token) => token.type !== 'eof')
  // Only the string modes carry a `heightMap` lexeme too, so compare identifier
  // occurrences: each name must lex as an identifier somewhere and never as a
  // keyword.
  for (const name of ['deform', 'mode', 'strength', 'frequency', 'phase', 'seed', 'axis', 'heightMap']) {
    const named = tokens.filter((token) => token.lexeme === name)
    assert.ok(named.length > 0, `${name} must lex`)
    assert.ok(named.some((token) => token.type === 'identifier'), `${name} must lex as an identifier`)
    for (const token of named) assert.notEqual(token.type, 'keyword', `${name} is not reserved`)
  }
  // `seed` is a directive only where a statement could begin, so inside an
  // argument list it stays a keyword-argument name.
  const inside = tokenizeDsl('deform(seed: 42)').filter((token) => token.type !== 'eof')
  assert.deepEqual(inside.map((token) => [token.type, token.lexeme]),
    [['identifier', 'deform'], ['punctuation', '('], ['identifier', 'seed'],
      ['punctuation', ':'], ['number', '42'], ['punctuation', ')']])
  // Mode strings are single string tokens, never identifier runs.
  const mode = tokenizeDsl('deform(mode: "heightMap")')[4]
  assert.deepEqual([mode.type, mode.lexeme, mode.value], ['string', 'heightMap', 'heightMap'])
})

test('all six deform modes parse as a second chain call with named arguments', () => {
  for (const [mode, source] of Object.entries(MODES)) {
    const chain = chainOf(source)
    assert.deepEqual(chain.calls.map((call) => call.name), ['mesh', 'deform'], mode)
    const deform = chain.calls[1]
    assert.equal(deform.argMode, 'named', mode)
    assert.equal(deform.args[0].name, 'mode', mode)
    assert.equal(deform.args[0].value, mode, mode)
    // mesh keeps its positional head argument in every mode.
    const mesh = chain.calls[0]
    assert.equal(mesh.argMode, 'positional', mode)
    assert.deepEqual(shape(mesh.args), [{ name: null, value: source.slice(6, source.indexOf('"', 6)) }], mode)
    // A deform member is also fine as an argument chain, not only at top level.
    const nested = chainOf(`scene(${source})`).calls[0]
    assert.equal(nested.args[0].value.calls[1].name, 'deform', mode)
    assert.equal(nested.args[0].value.calls[1].args[0].value, mode)
  }
})

test('each mode keeps exactly its authored keyword list', () => {
  assert.deepEqual(deformArgs(TWIST), [['mode', 'twist'], ['strength', 0.5]])
  assert.deepEqual(deformArgs(BEND),
    [['mode', 'bend'], ['strength', 0.3], ['axis', 'y']])
  assert.deepEqual(deformArgs(TAPER), [['mode', 'taper'], ['strength', 0.2]])
  assert.deepEqual(deformArgs(WAVE),
    [['mode', 'wave'], ['strength', 0.2], ['frequency', 3], ['phase', 1.5]])
  assert.deepEqual(deformArgs(NOISE),
    [['mode', 'noise'], ['strength', 0.15], ['frequency', 2], ['seed', 42]])
  // Keyword order is preserved as authored, and the count matches what was written.
  for (const source of [TWIST, BEND, TAPER, WAVE, NOISE, HEIGHTMAP]) {
    assert.equal(deformOf(source).args.length,
      source.split(',').length, source)
  }
  assert.deepEqual(deformArgs('mesh("box").deform(strength: 0.5, mode: "twist")'),
    [['strength', 0.5], ['mode', 'twist']])
})

test('heightMap: o1 stays a surface node, not an identifier or a chain', () => {
  const args = deformOf(HEIGHTMAP).args
  assert.deepEqual(args.map((arg) => arg.name), ['mode', 'strength', 'frequency', 'heightMap'])
  const heightMap = args[3].value
  assert.equal(heightMap.kind, 'surface')
  assert.equal(heightMap.name, 'o1')
  // The padded spelling resolves to the same surface index.
  assert.deepEqual(shape(deformOf('mesh("plane").deform(mode: "heightMap", heightMap: o01)').args[1].value),
    { kind: 'surface', name: 'o1' })
  // read(o1) is deferred the same way and keeps its fromRead marker.
  const read = deformOf('mesh("plane").deform(mode: "heightMap", heightMap: read(o1))').args[1].value
  assert.equal(read.kind, 'surface')
  assert.equal(read.fromRead, true)
  // A surface is not required: the mode alone parses, so heightMap may come from
  // the effect default at compile time.
  assert.deepEqual(deformArgs('mesh("plane").deform(mode: "heightMap")'), [['mode', 'heightMap']])
  // Out-of-range surface references are refused at parse time (L004), not later.
  const error = parses('mesh("plane").deform(mode: "heightMap", heightMap: o8)')
  assert.ok(error instanceof DslError)
  assert.equal(error.code, 'L004')
})

test('seed: 42 stays a numeric keyword argument and never becomes a seed directive', () => {
  const program = parseDsl(`${NOISE}\n`)
  assert.equal(program.seed, null)
  assert.equal(program.chains.length, 1)
  assert.deepEqual(deformArgs(NOISE)[3], ['seed', 42])
  assert.equal(typeof deformOf(NOISE).args[3].value, 'number')
  // An explicit directive and a deform `seed:` argument coexist.
  const both = parseDsl('search synth\nseed 7\n\nmesh("sphere").deform(mode: "noise", seed: 42).write(o0)\n')
  assert.equal(both.seed.value, 7)
  assert.equal(both.chains[0].calls[1].args[1].value, 42)
  // seed: 0 is a legal authored value, not treated as absent.
  assert.deepEqual(deformArgs('mesh("box").deform(mode: "noise", seed: 0)'),
    [['mode', 'noise'], ['seed', 0]])
  // A deferred seed stays an identifier for the compiler to resolve.
  assert.deepEqual(shape(deformOf('mesh("box").deform(mode: "noise", seed: i.index)').args[1].value),
    { kind: 'identifier', name: 'i.index' })
})

test('the canonical scene keeps all six deformed meshes in authored order', () => {
  const program = chainOf(SCENE)
  assert.deepEqual(program.calls.map((call) => call.name), ['scene', 'write'])
  const scene = program.calls[0]
  assert.equal(scene.argMode, 'positional')
  assert.equal(scene.args.length, 6)
  assert.deepEqual(scene.args.map((arg) => arg.value.calls[0].name), Array(6).fill('mesh'))
  assert.deepEqual(scene.args.map((arg) => arg.value.calls.length), Array(6).fill(2))
  assert.deepEqual(scene.args.map((arg) => arg.value.calls[1].args[0].value),
    ['twist', 'bend', 'taper', 'wave', 'noise', 'heightMap'])
  assert.deepEqual(argsOf(scene.args[5].value.calls[1]),
    [['mode', 'heightMap'], ['strength', 0.5], ['frequency', 1],
      ['heightMap', { kind: 'surface', name: 'o1' }]])
  assert.deepEqual(shape(program.calls[1].args[0].value), { kind: 'surface', name: 'o0' })
})

test('iterate(deform: 3, ...) keeps the binder on the head and the body verbatim', () => {
  const program = chainOf(ITERATED)
  const iterate = program.calls[0]
  assert.equal(iterate.name, 'iterate')
  assert.equal(iterate.argMode, 'mixed')
  // The binder is a plain numeric keyword argument on the iterate head, and the
  // deform member inside the nested chain carries no binder of its own.
  assert.deepEqual(shape(iterate.args.map((arg) => [arg.name, arg.value])).slice(0, 1), [['deform', 3]])
  assert.equal(iterate.args[0].value, 3)
  const body = iterate.args[1].value
  assert.equal(body.kind, 'Chain')
  const scene = body.calls[0]
  assert.equal(scene.name, 'scene')
  assert.equal(scene.args[0].name, null)
  const mesh = scene.args[0].value
  assert.deepEqual(mesh.calls.map((call) => call.name), ['mesh', 'deform'])
  assert.deepEqual(argsOf(mesh.calls[1]), [['mode', 'twist'], ['strength', 0.5]])
  // Two binders on one iterate head keep both, in order.
  const two = chainOf('iterate(deform: 3, i: 2, scene(mesh("box")))').calls[0]
  assert.deepEqual(shape(two.args.map((arg) => [arg.name])), [['deform'], ['i'], [null]])
  // The binder does not leak into the nested deform: the mode list is unchanged.
  const plain = chainOf('scene(mesh("box").deform(mode: "twist", strength: 0.5))').calls[0]
  assert.deepEqual(shape(mesh.calls[1]), shape(plain.args[0].value.calls[1]))
})

test('spacing, newlines, comments and trailing commas do not change the tree', () => {
  assert.deepEqual(shape(chainOf('mesh("box").deform(mode:"twist",strength:0.5)')),
    shape(chainOf(TWIST)))
  const multiline = 'mesh("box")\n  .deform(mode: "bend",\n    strength: 0.3,\n    axis: "y")'
  assert.deepEqual(shape(chainOf(multiline)), shape(chainOf(BEND)))
  const commented = 'mesh("box").deform(mode /*a*/ : /*b*/ "twist", /*c*/ strength: 0.5)'
  assert.deepEqual(deformArgs(commented), [['mode', 'twist'], ['strength', 0.5]])
  // A trailing comma adds no argument.
  assert.deepEqual(shape(chainOf('mesh("box").deform(mode: "twist", strength: 0.5,)')),
    shape(chainOf(TWIST)))
  // A ragged scene list keeps the same siblings.
  const ragged = `scene(\n  ${TWIST},\n  ${HEIGHTMAP},\n).write(o0)`
  assert.deepEqual(shape(chainOf(ragged)), shape(chainOf(`scene(${TWIST}, ${HEIGHTMAP}).write(o0)`)))
  // Repetition in one chain keeps one deform step per written call.
  const twice = chainOf('mesh("box").deform(mode: "taper", strength: 0.2).deform(mode: "bend", strength: 0.1)')
  assert.deepEqual(twice.calls.map((call) => call.name), ['mesh', 'deform', 'deform'])
  assert.deepEqual(twice.calls.slice(1).map((call) => call.args[0].value), ['taper', 'bend'])
  // Negative and leading-dot strengths are ordinary numbers.
  assert.deepEqual(deformArgs('mesh("box").deform(mode: "twist", strength: -0.5)'),
    [['mode', 'twist'], ['strength', -0.5]])
  assert.equal(deformOf('mesh("box").deform(mode: "twist", strength: .5)').args[1].value, 0.5)
})

test('an empty deform() is legal and a truncated one is a located error', () => {
  const empty = deformOf('mesh("box").deform()')
  assert.deepEqual(empty.args, [])
  // An argument list with no arguments has no mode to report - the same null
  // `argMode` that `blend()` carries (see dsl-scene-phase2-2x.test.js), so the
  // empty list is legal without inventing a positional/named split.
  assert.equal(empty.argMode, null)
  for (const source of [
    'mesh("box").deform(mode: "twist", strength: 0.5',
    'mesh("sphere").deform(mode: "noise", frequency: 2, seed: 42',
    'mesh("plane").deform(mode: "heightMap", heightMap: o1',
    'scene(mesh("box").deform(mode: "twist", strength: 0.5',
  ]) {
    const error = parses(source)
    assert.ok(error instanceof DslError, `${source}: ${error?.message}`)
    assert.equal(error.code, 'P002', source)
    assert.match(error.message, /^<[^>]+>:\d+:\d+: /, source)
  }
  // A trailing dot is a member separator, so `strength: 0.5.` is refused.
  const dotted = parses('mesh("box").deform(mode: "twist", strength: 0.5.)')
  assert.ok(dotted instanceof DslError)
  assert.equal(dotted.code, 'P002')
})

test('deform parsing needs no reference tree and keeps one chain per program', () => {
  const saved = process.env.NM_REFERENCE_ROOT
  delete process.env.NM_REFERENCE_ROOT
  try {
    const ast = parseDsl(SCENE)
    assert.equal(ast.chains.length, 1)
    assert.equal(ast.bindings.length, 0)
    assert.deepEqual(ast.diagnostics ?? [], [])
    assert.equal(ast.search.length, 0)
  } finally {
    if (saved !== undefined) process.env.NM_REFERENCE_ROOT = saved
  }
  // Two deformed statements settle as two chains; a trailing comment is ignored.
  const two = parseDsl(`${TWIST}.write(o0)\n${HEIGHTMAP}.write(o1) // tail\n`)
  assert.equal(two.chains.length, 2)
  assert.deepEqual(two.chains.map((chain) => chain.calls[1].args[0].value), ['twist', 'heightMap'])
})
