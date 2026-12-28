import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'

// CPU 2.x DSL W26 Phase 1: the canonical scene() siblings `camera(projection:
// "orthographic", height: 4)` and `fog(mode: ..., near: ..., far: ...)` must
// lex and parse as nested calls. Only the grammar is asserted here; the
// compiler needs no reference tree (NM_REFERENCE_ROOT) to reach this AST.

const SCENE = 'scene(camera(projection: "orthographic", height: 4), ' +
  'fog(mode: "linear", near: 2, far: 12, color: hsl(h: 0.5, s: 0.8, l: 0.55)), ' +
  'mesh("box")).write(o0)\n'

// Drop source locations so an AST assertion reads as structure only.
const shape = (node) => Array.isArray(node)
  ? node.map(shape)
  : node && typeof node === 'object'
    ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'loc').map(([key, value]) => [key, shape(value)]))
    : node

const sceneCall = (source = SCENE) => parseDsl(source).chains[0].calls[0]

const fogArgs = (source) => {
  const fog = sceneCall(source).args.find((arg) => arg.value.calls[0].name === 'fog')
  return shape(fog.value.calls[0].args.map((arg) => [arg.name, arg.value]))
}

const parses = (source) => {
  try {
    parseDsl(`${source}\n`)
    return null
  } catch (error) {
    return error
  }
}

test('canonical fog and camera lex as identifiers, strings and punctuation', () => {
  const tokens = tokenizeDsl(SCENE).filter((token) => token.type !== 'eof')
  const lexemes = tokens.map((token) => token.lexeme)
  for (const name of ['scene', 'camera', 'projection', 'height', 'fog', 'mode', 'near', 'far', 'color']) {
    assert.ok(lexemes.includes(name), `${name} must lex`)
  }
  // `fog` and `camera` are ordinary identifiers, not reserved words.
  for (const token of tokens.filter((item) => item.lexeme === 'fog' || item.lexeme === 'camera')) {
    assert.equal(token.type, 'identifier')
  }
  // A quoted mode is one string token, so `exp2` never splits into a name.
  const mode = tokenizeDsl('fog(mode: "exp2")').filter((token) => token.type !== 'eof')
  assert.deepEqual(mode.slice(2, 6).map((token) => [token.type, token.lexeme]), [
    ['identifier', 'mode'], ['punctuation', ':'], ['string', 'exp2'], ['punctuation', ')'],
  ])
  assert.equal(mode[4].value, 'exp2')
  for (const pair of [['(', ')'], ['{', '}'], ['[', ']']]) {
    assert.equal(lexemes.filter((item) => item === pair[0]).length,
      lexemes.filter((item) => item === pair[1]).length, `${pair[0]}${pair[1]} must balance`)
  }
})

test('camera(projection: "orthographic", height: 4) parses inside scene', () => {
  const scene = sceneCall()
  assert.equal(scene.name, 'scene')
  assert.equal(scene.argMode, 'positional')
  const camera = scene.args[0].value.calls[0]
  assert.equal(camera.name, 'camera')
  assert.equal(camera.argMode, 'named')
  assert.deepEqual(shape(camera.args.map((arg) => [arg.name, arg.value])), [
    ['projection', 'orthographic'], ['height', 4],
  ])
  // Keyword order is the authored order, and `projection` stays a string.
  assert.equal(typeof camera.args[0].value, 'string')
  assert.equal(camera.args[1].value, 4)
})

test('every canonical fog mode string survives parsing verbatim', () => {
  for (const mode of ['linear', 'exp', 'exp2', 'none', 'off']) {
    assert.deepEqual(fogArgs(`scene(fog(mode: "${mode}"), mesh("box"))`), [['mode', mode]])
  }
})

test('fog keeps near/far numbers and its color forms', () => {
  assert.deepEqual(fogArgs('scene(fog(mode: "linear", near: 2, far: 12), mesh("box"))'), [
    ['mode', 'linear'], ['near', 2], ['far', 12],
  ])
  // A negative near is a negative number literal, not a call argument error.
  assert.deepEqual(fogArgs('scene(fog(mode: "linear", near: -2, far: -1), mesh("box"))'), [
    ['mode', 'linear'], ['near', -2], ['far', -1],
  ])
  // vec3 color, hex string, and an rgba() chain all parse at this layer.
  assert.deepEqual(fogArgs('scene(fog(mode: "off", color: [1, 0.5, 0]), mesh("box"))'), [
    ['mode', 'off'], ['color', [1, 0.5, 0]],
  ])
  assert.deepEqual(fogArgs('scene(fog(mode: "off", color: "#ff8000"), mesh("box"))'), [
    ['mode', 'off'], ['color', '#ff8000'],
  ])
  assert.deepEqual(fogArgs('scene(fog(mode: "exp", color: rgba(1, 0, 0, 0.5)), mesh("box"))'), [
    ['mode', 'exp'],
    ['color', { kind: 'Chain', calls: [{ kind: 'Call', name: 'rgba', argMode: 'positional',
      args: [{ name: null, value: 1 }, { name: null, value: 0 }, { name: null, value: 0 },
        { name: null, value: 0.5 }] }] }],
  ])
})

test('the full canonical scene keeps camera, fog and mesh as ordered siblings', () => {
  const scene = sceneCall()
  assert.deepEqual(scene.args.map((arg) => arg.value.calls[0].name), ['camera', 'fog', 'mesh'])
  assert.deepEqual(fogArgs(), [
    ['mode', 'linear'], ['near', 2], ['far', 12],
    ['color', { kind: 'Chain', calls: [{ kind: 'Call', name: 'hsl', argMode: 'named',
      args: [{ name: 'h', value: 0.5 }, { name: 's', value: 0.8 }, { name: 'l', value: 0.55 }] }] }],
  ])
})

test('a bare identifier projection value is kept for the later check', () => {
  const camera = sceneCall('scene(camera(projection: orthographic, height: 4), mesh("box"))\n')
    .args[0].value.calls[0]
  assert.deepEqual(shape(camera.args.map((arg) => arg.value)),
    [{ kind: 'identifier', name: 'orthographic' }, 4])
})

test('duplicate and unknown fog keywords stay in the AST, last one not merged', () => {
  assert.deepEqual(fogArgs('scene(fog(mode: "linear", near: 2, near: 3, far: 12), mesh("box"))'), [
    ['mode', 'linear'], ['near', 2], ['near', 3], ['far', 12],
  ])
  assert.deepEqual(fogArgs('scene(fog(mode: "linear", density: 0.25), mesh("box"))'), [
    ['mode', 'linear'], ['density', 0.25],
  ])
})

test('malformed fog and camera calls are located DslErrors, not crashes', () => {
  // A trailing comma inside the nested call is tolerated here, and the AST is
  // unchanged from the same call without it.
  assert.equal(parses('scene(fog(mode: "linear", near: 2,), mesh("box"))'), null)
  assert.deepEqual(fogArgs('scene(fog(mode: "linear", near: 2,), mesh("box"))'), [
    ['mode', 'linear'], ['near', 2],
  ])
  const cases = [
    'scene(camera(projection: "orthographic", height: 4), fog(mode: "linear"',
    'scene(fog(mode: "linear", near: ), mesh("box"))',
    'scene(fog(mode: "linear" near: 2), mesh("box"))',
    'scene(camera(projection: "orthographic", height: 4), mesh("box"))).write(o0)',
    'scene(fog(mode: "linear), mesh("box"))',
  ]
  for (const source of cases) {
    const error = parses(source)
    assert.ok(error instanceof DslError, `${source} must be a DslError`)
    assert.equal(typeof error.line, 'number')
    assert.equal(typeof error.column, 'number')
  }
})
