import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'

// CPU 2.x DSL W26 Phase 1 scene-composition grammar: nested scene/camera/fog/
// replicate/iterate calls, hsl()/colorMix()/map()/snoise() value calls, the
// dot-property iterator access (`i.index`, `i.count`, `i.pos`) inside
// arithmetic, and real scalar division (`1 / 4 == 0.25`).

const registry = createDefaultRegistry()

const SCENE = 'scene(camera(projection: "orthographic", height: 4), ' +
  'fog(mode: "linear", near: 2, far: 12, color: hsl(h: 0.5, s: 0.8, l: 0.55)), ' +
  'replicate(copies: 4, translation: [1, 0, 0], mesh("box")), ' +
  'iterate(i: 4, mesh("sphere", pos: [1.7 * cos(i.index / i.count), 0, 0])' +
  '.material(solid(color: colorMix([1, 0, 0], [0, 0, 1], 0.5, "hsl")))), ' +
  'mesh("grid", width: 2, height: 2, segX: 4, segY: 4)).write(o0)'

// Drop source locations so an AST assertion reads as structure only.
const shape = (node) => Array.isArray(node)
  ? node.map(shape)
  : node && typeof node === 'object'
    ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'loc').map(([key, value]) => [key, shape(value)]))
    : node

const bound = (literal) => parseDsl(`let a = ${literal}\n`).bindings[0].value

const firstCall = (source) => {
  const chain = parseDsl(`${source}\n`).chains[0]
  const call = chain.calls[0]
  return { call, chain }
}

test('scene composition lexes nested calls, keyword arguments and dot properties', () => {
  const tokens = tokenizeDsl(SCENE).filter((token) => token.type !== 'eof')
  assert.equal(tokens.filter((token) => token.lexeme === 'scene').length, 1)
  assert.equal(tokens.filter((token) => token.lexeme === '(').length,
    tokens.filter((token) => token.lexeme === ')').length)
  assert.deepEqual(
    tokens.filter((token) => token.type === 'identifier').map((token) => token.lexeme),
    ['scene', 'camera', 'projection', 'height', 'fog', 'mode', 'near', 'far', 'color', 'hsl', 'h',
      's', 'l', 'replicate', 'copies', 'translation', 'mesh', 'iterate', 'i', 'mesh', 'pos', 'cos',
      'i', 'index', 'i', 'count', 'material', 'solid', 'color', 'colorMix', 'mesh', 'width',
      'height', 'segX', 'segY'],
  )
  // `write` is a reserved keyword and `o0` a surface, not plain identifiers.
  assert.deepEqual(tokens.slice(-5).map((token) => [token.type, token.lexeme]), [
    ['punctuation', '.'], ['keyword', 'write'], ['punctuation', '('], ['surface', 'o0'], ['punctuation', ')'],
  ])
  // The dotted property is three tokens (`i`, `.`, `index`), not one name.
  const dotted = tokens.findIndex((token, index) => token.lexeme === 'index' && tokens[index - 1].lexeme === '.')
  assert.ok(dotted > 0)
  assert.equal(tokens[dotted - 2].lexeme, 'i')
  assert.equal(tokens.filter((token) => token.lexeme === '/').length, 1)
  assert.equal(tokens.find((token) => token.lexeme === '/').type, 'operator')
})

test('scene parses every nested sibling in order and ends in write(o0)', () => {
  const { call, chain } = firstCall(SCENE)
  assert.equal(call.kind, 'Call')
  assert.equal(call.name, 'scene')
  assert.equal(call.argMode, 'positional')
  assert.deepEqual(call.args.map((arg) => arg.value.calls[0].name),
    ['camera', 'fog', 'replicate', 'iterate', 'mesh'])
  assert.equal(chain.calls.at(-1).name, 'write')
  assert.deepEqual(shape(chain.calls.at(-1).args[0].value), { kind: 'surface', name: 'o0' })
})

test('camera and fog keep their keyword arguments as authored', () => {
  const { call } = firstCall(SCENE)
  const camera = call.args[0].value.calls[0]
  assert.deepEqual(shape(camera.args.map((arg) => [arg.name, arg.value])), [
    ['projection', 'orthographic'], ['height', 4],
  ])
  const fog = call.args[1].value.calls[0]
  assert.deepEqual(shape(fog.args.map((arg) => [arg.name, arg.value])), [
    ['mode', 'linear'], ['near', 2], ['far', 12],
    ['color', { kind: 'Chain', calls: [{ kind: 'Call', name: 'hsl', argMode: 'named',
      args: [{ name: 'h', value: 0.5 }, { name: 's', value: 0.8 }, { name: 'l', value: 0.55 }] }] }],
  ])
})

test('replicate nests a mesh and iterate nests a material chain', () => {
  const { call } = firstCall(SCENE)
  const replicate = call.args[2].value.calls[0]
  assert.deepEqual(shape(replicate.args.map((arg) => [arg.name, arg.value])), [
    ['copies', 4], ['translation', [1, 0, 0]],
    [null, { kind: 'Chain', calls: [{ kind: 'Call', name: 'mesh', argMode: 'positional',
      args: [{ name: null, value: 'box' }] }] }],
  ])
  const iterate = call.args[3].value.calls[0]
  assert.deepEqual(shape(iterate.args.map((arg) => [arg.name])), [['i'], [null]])
  const body = iterate.args[1].value.calls
  assert.deepEqual(body.map((entry) => entry.name), ['mesh', 'material'])
  const material = body[1].args[0].value.calls[0]
  assert.equal(material.name, 'solid')
  const colorMix = material.args[0].value.calls[0]
  assert.equal(colorMix.name, 'colorMix')
  assert.deepEqual(shape(colorMix.args.map((arg) => arg.value)), [[1, 0, 0], [0, 0, 1], 0.5, 'hsl'])
})

test('iterate position keeps a deferred expression over i.index and i.count', () => {
  const { call } = firstCall(SCENE)
  const pos = call.args[3].value.calls[0].args[1].value.calls[0].args[1].value
  assert.deepEqual(shape(pos), [{
    kind: 'binary', operator: '*', left: 1.7,
    right: { kind: 'Chain', calls: [{ kind: 'Call', name: 'cos', argMode: 'positional',
      args: [{ name: null, value: { kind: 'binary', operator: '/',
        left: { kind: 'identifier', name: 'i.index' },
        right: { kind: 'identifier', name: 'i.count' } } }] }] },
  }, 0, 0])
})

test('map, snoise and hsl value calls parse with positional and keyword arguments', () => {
  assert.deepEqual(shape(bound('map(0.5, [0, 1], [0, 10])')), {
    kind: 'Call', name: 'map', argMode: 'positional',
    args: [{ name: null, value: 0.5 }, { name: null, value: [0, 1] }, { name: null, value: [0, 10] }],
  })
  assert.deepEqual(shape(bound('snoise(1, 2, 3, seed: 7)')), {
    kind: 'Call', name: 'snoise', argMode: 'mixed',
    args: [{ name: null, value: 1 }, { name: null, value: 2 }, { name: null, value: 3 },
      { name: 'seed', value: 7 }],
  })
  assert.deepEqual(shape(bound('hsl(h: 0.5, s: 0.8, l: 0.55)')), {
    kind: 'Call', name: 'hsl', argMode: 'named',
    args: [{ name: 'h', value: 0.5 }, { name: 's', value: 0.8 }, { name: 'l', value: 0.55 }],
  })
})

test('dot-property access binds as a dotted identifier', () => {
  for (const property of ['i.index', 'i.pos', 'i.count']) {
    assert.deepEqual(shape(bound(property)), { kind: 'identifier', name: property })
  }
  assert.deepEqual(shape(bound('i.index + 1')), {
    kind: 'binary', operator: '+', left: { kind: 'identifier', name: 'i.index' }, right: 1,
  })
})

test('real scalar division folds to 0.25', () => {
  assert.equal(bound('1 / 4'), 0.25)
  assert.equal(bound('1 / 4'), 1 / 4)
  assert.equal(bound('3 / 4'), 0.75)
  assert.equal(bound('1 / 4 * 8'), 2)
  assert.equal(bound('(1 + 3) / 8'), 0.5)
  // A member reference keeps its operation instead of folding against it.
  assert.deepEqual(shape(bound('1 / i.count')), {
    kind: 'binary', operator: '/', left: 1, right: { kind: 'identifier', name: 'i.count' },
  })
})

test('scene composition parses without NM_REFERENCE_ROOT and stays a Chain', () => {
  const saved = process.env.NM_REFERENCE_ROOT
  delete process.env.NM_REFERENCE_ROOT
  try {
    const ast = parseDsl(`${SCENE}\n`)
    assert.equal(ast.chains.length, 1)
    assert.equal(ast.chains[0].kind, 'Chain')
    assert.equal(ast.bindings.length, 0)
  } finally {
    if (saved !== undefined) process.env.NM_REFERENCE_ROOT = saved
  }
})

test('a truncated scene call is a located parse error, not a crash', () => {
  for (const source of ['scene(camera(projection: "orthographic"', 'scene(iterate(i: 4, mesh("sphere", pos: [1.7 * cos(i.index / i.count)',
    'scene(mesh("grid", segX: 4)'].slice(0, 2)) {
    assert.throws(() => parseDsl(source), (error) => {
      assert.ok(error instanceof DslError, `${source}: ${error?.message}`)
      assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, source)
      return true
    })
  }
})

test('a let-named arithmetic operand still compiles as before', () => {
  assert.equal(compileDsl('search synth\nnoise(scaleX: 2 + 1).write(o0)\nrender(o0)', registry)
    .chains[0].steps[0].params.scaleX, 3)
  assert.throws(() => compileDsl('search synth\nlet n = 2\nnoise(scaleX: n + 1).write(o0)\nrender(o0)', registry),
    /Expected number/)
})
