import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'

// CPU 2.x DSL W26 Phase 1 colour expressions inside scene(…): the named colour
// constructor `hsl(h: 0.5, s: 0.8, l: 0.55)` and the positional mix
// `colorMix([1, 0, 0], [0, 0, 1], 0.5, "hsl")` with a linear/srgb/hsl space
// string. Only lexing and parsing are asserted; no reference tree is needed.

const SCENE = 'scene(camera(projection: "orthographic", height: 4), ' +
  'fog(mode: "linear", near: 2, far: 12, color: hsl(h: 0.5, s: 0.8, l: 0.55)), ' +
  'mesh("box").material(solid(color: colorMix([1, 0, 0], [0, 0, 1], 0.5, "hsl")))).write(o0)\n'

const SPACES = ['linear', 'srgb', 'hsl']

// Drop source locations so an AST assertion reads as structure only.
const shape = (node) => Array.isArray(node)
  ? node.map(shape)
  : node && typeof node === 'object'
    ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'loc').map(([key, value]) => [key, shape(value)]))
    : node

const bound = (literal) => parseDsl(`let a = ${literal}\n`).bindings[0].value

const sceneCall = (source = SCENE) => parseDsl(source).chains[0].calls[0]

const siblings = (source) => sceneCall(source).args.map((arg) => arg.value.calls[0])

// Each positional scene(...) argument is a Chain of one or more calls.
const argChain = (index, source) => sceneCall(source).args[index].value

const named = (call, name) => shape(call.args.find((arg) => arg.name === name).value)

const fogScene = (color) => `scene(fog(mode: "linear", color: ${color}), mesh("box"))\n`

const fogColor = (color) => named(argChain(0, fogScene(color)).calls[0], 'color')

// mesh("box").material(solid(color: …)) is a Chain of [mesh, material].
const materialColor = (color) => named(
  argChain(0, `scene(mesh("box").material(solid(color: ${color})))\n`).calls[1].args[0].value.calls[0],
  'color')

const HSL = { kind: 'Chain', calls: [{ kind: 'Call', name: 'hsl', argMode: 'named',
  args: [{ name: 'h', value: 0.5 }, { name: 's', value: 0.8 }, { name: 'l', value: 0.55 }] }] }

const MIX = (space) => ({ kind: 'Chain', calls: [{ kind: 'Call', name: 'colorMix', argMode: 'positional',
  args: [{ name: null, value: [1, 0, 0] }, { name: null, value: [0, 0, 1] },
    { name: null, value: 0.5 }, { name: null, value: space }] }] })

const parses = (source) => {
  try {
    parseDsl(`${source}\n`)
    return null
  } catch (error) {
    return error
  }
}

test('hsl() and colorMix() lex as one identifier, punctuation and number/string tokens', () => {
  const hsl = tokenizeDsl('hsl(h: 0.5, s: 0.8, l: 0.55)').filter((token) => token.type !== 'eof')
  assert.deepEqual(hsl.map((token) => [token.type, token.lexeme]), [
    ['identifier', 'hsl'], ['punctuation', '('], ['identifier', 'h'], ['punctuation', ':'],
    ['number', '0.5'], ['punctuation', ','], ['identifier', 's'], ['punctuation', ':'],
    ['number', '0.8'], ['punctuation', ','], ['identifier', 'l'], ['punctuation', ':'],
    ['number', '0.55'], ['punctuation', ')'],
  ])
  // camelCase stays one identifier; the space is one string, never a name.
  const mix = tokenizeDsl('colorMix([1, 0, 0], [0, 0, 1], 0.5, "hsl")').filter((token) => token.type !== 'eof')
  assert.equal(mix[0].lexeme, 'colorMix')
  assert.equal(mix[0].type, 'identifier')
  assert.equal(mix.filter((token) => token.type === 'number').length, 7)
  assert.deepEqual(mix.filter((token) => token.type === 'string').map((token) => token.value), ['hsl'])
  // Inside the canonical scene the two names are identifiers, `h`/`s`/`l` too.
  const tokens = tokenizeDsl(SCENE).filter((token) => token.type !== 'eof')
  const identifiers = tokens.filter((token) => token.type === 'identifier').map((token) => token.lexeme)
  for (const name of ['hsl', 'colorMix', 'h', 's', 'l']) {
    assert.equal(identifiers.includes(name), true, name)
  }
  assert.equal(tokens.filter((token) => token.lexeme === '(').length,
    tokens.filter((token) => token.lexeme === ')').length)
})

test('canonical hsl(h:, s:, l:) parses as a named call inside scene', () => {
  assert.deepEqual(shape(bound('hsl(h: 0.5, s: 0.8, l: 0.55)')), { kind: 'Call', name: 'hsl', argMode: 'named',
    args: [{ name: 'h', value: 0.5 }, { name: 's', value: 0.8 }, { name: 'l', value: 0.55 }] })
  assert.deepEqual(fogColor('hsl(h: 0.5, s: 0.8, l: 0.55)'), HSL)
  assert.deepEqual(materialColor('hsl(h: 0.5, s: 0.8, l: 0.55)'), HSL)
  // Whitespace around the keywords and values is not significant.
  assert.deepEqual(fogColor('hsl( h : 0.5 , s : 0.8 , l : 0.55 )'), HSL)
  assert.deepEqual(fogColor('hsl(h:0.5,s:0.8,l:0.55)'), HSL)
  assert.deepEqual(fogColor('hsl(h: .5, s: 0.8, l: 0.55)'), HSL)
})

test('hsl() keeps the authored keyword order and negative/hex forms', () => {
  const ordered = fogColor('hsl(l: 0.55, h: 0.5, s: 0.8)')
  assert.deepEqual(ordered.calls[0].args.map((arg) => arg.name), ['l', 'h', 's'])
  const negative = fogColor('hsl(h: -0.25, s: 1, l: 0)')
  assert.deepEqual(negative.calls[0].args.map((arg) => arg.value), [-0.25, 1, 0])
  // The nested call is a Chain of one call, so a trailing modifier still chains.
  assert.deepEqual(fogColor('hsl(h: 0.5, s: 0.8, l: 0.55).rgb()').calls.map((call) => call.name), ['hsl', 'rgb'])
})

test('colorMix(a, b, t, "linear"/"srgb"/"hsl") parses positionally in every space', () => {
  for (const space of SPACES) {
    assert.deepEqual(fogColor(`colorMix([1, 0, 0], [0, 0, 1], 0.5, "${space}")`), MIX(space))
    assert.deepEqual(materialColor(`colorMix([1, 0, 0], [0, 0, 1], 0.5, "${space}")`), MIX(space))
  }
  // Tight spacing and single quotes are the same four positional arguments.
  assert.deepEqual(fogColor('colorMix([1,0,0],[0,0,1],0.5,"hsl")'), MIX('hsl'))
  assert.deepEqual(fogColor("colorMix([1, 0, 0], [0, 0, 1], 0.5, 'hsl')"), MIX('hsl'))
  // Extra or missing arguments are a grammar question, not a lexer one: the
  // call still parses with what was authored.
  const bare = fogColor('colorMix([1, 0, 0], [0, 0, 1], 0.5, hsl)')
  assert.deepEqual(shape(bare.calls[0].args.at(-1).value), { kind: 'identifier', name: 'hsl' })
  assert.equal(fogColor('colorMix([1, 0, 0], [0, 0, 1], 0.5, "hsl",)').calls[0].args.length, 4)
})

test('colours nest: hsl() inside colorMix(), hex and vec3 arguments', () => {
  const nested = fogColor('colorMix(hsl(h: 0.5, s: 0.8, l: 0.55), [0, 0, 1], 0.5, "hsl")')
  assert.deepEqual(shape(nested.calls[0].args[0].value), HSL)
  const hex = fogColor('colorMix(#ff0000, #0000ff, 0.5, "hsl")')
  assert.deepEqual(shape(hex.calls[0].args.slice(0, 2).map((arg) => arg.value)), [[1, 0, 0], [0, 0, 1]])
  const vec = fogColor('colorMix(vec3(1, 0, 0), vec3(0, 0, 1), 0.5, "hsl")')
  assert.deepEqual(shape(vec.calls[0].args[0].value), { kind: 'vector', width: 3, values: [1, 0, 0] })
})

test('the canonical scene keeps hsl() in fog and colorMix() in the material in order', () => {
  const calls = siblings()
  assert.deepEqual(calls.map((call) => call.name), ['camera', 'fog', 'mesh'])
  assert.deepEqual(shape(calls[1].args.at(-1)), { name: 'color', value: HSL })
  const meshChain = sceneCall().args[2].value.calls
  assert.deepEqual(meshChain.map((call) => call.name), ['mesh', 'material'])
  const solid = meshChain[1].args[0].value.calls[0]
  assert.equal(solid.name, 'solid')
  assert.deepEqual(shape(solid.args[0]), { name: 'color', value: MIX('hsl') })
})

test('colour expressions parse without NM_REFERENCE_ROOT', () => {
  const saved = process.env.NM_REFERENCE_ROOT
  delete process.env.NM_REFERENCE_ROOT
  try {
    const ast = parseDsl(SCENE)
    assert.equal(ast.chains.length, 1)
    assert.equal(ast.chains[0].kind, 'Chain')
    assert.equal(ast.bindings.length, 0)
  } finally {
    if (saved !== undefined) process.env.NM_REFERENCE_ROOT = saved
  }
})

test('malformed colour expressions are located DslErrors, not crashes', () => {
  for (const color of ['hsl(h: 0.5 s: 0.8, l: 0.55)', 'hsl(h 0.5, s: 0.8, l: 0.55)',
    'hsl(h: 0.5, s: 0.8, l: 0.55', 'colorMix([1, 0, 0], [0, 0, 1], 0.5, "hsl"',
    'colorMix([1, 0, 0], [0, 0, "hsl")']) {
    const error = parses(`scene(fog(color: ${color}), mesh("box"))`)
    assert.ok(error instanceof DslError, `${color}: ${error?.message}`)
    assert.equal(typeof error.line, 'number')
    assert.equal(typeof error.column, 'number')
    assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, color)
  }
  // A trailing comma before the closer is tolerated, as in every nested call.
  assert.equal(parses('scene(fog(color: hsl(h: 0.5, s: 0.8, l: 0.55,)), mesh("box"))'), null)
  assert.deepEqual(fogColor('hsl(h: 0.5, s: 0.8, l: 0.55,)'), HSL)
})
