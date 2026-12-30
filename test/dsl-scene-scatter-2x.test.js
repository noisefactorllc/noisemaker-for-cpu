import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'

// CPU 2.x DSL W26 Phase 2 scene-composition grammar: two *different* `scatter`
// spellings that must coexist in one program without either shadowing the other.
//
//   * 2D filter member call  - `gradient().scatter(radius: 2)`  -> filter/scatter
//   * scene-composition head - `scene(scatter(layout: "cloud", count: 3, ...))`
//   * keyword argument name  - `iterate(scatter: 3, ...)`
//
// Step 1 covers parsing/tokenizing only, because `scene`/`iterate`/`mesh` are
// Phase 2 grammar with no catalog effect yet (they must parse, then be rejected
// at compile time with S001 rather than mis-binding to filter/scatter). Step 2
// covers the 2D filter form end to end through compileDsl.

const registry = createDefaultRegistry()

const filterScatter = registry.list().find((effect) => effect.id === 'filter/scatter')

const SCATTER_FILTER = 'gradient().scatter(radius: 2).write(o1)'

const SCENE_SCATTER = 'scene(scatter(layout: "cloud", count: 3, ' +
  'mesh("box").material(surface(o1)))).write(o0)'

const ITERATE_SCATTER = 'iterate(scatter: 3, scene(scatter(layout: "cloud", count: 3, ' +
  'mesh("box")))).write(o0)'

const COEXIST = `search synth, filter\n\n${SCATTER_FILTER}\n\n${SCENE_SCATTER}\n\n${ITERATE_SCATTER}\n`

// Drop source locations so an AST assertion reads as structure only.
const shape = (node) => Array.isArray(node)
  ? node.map(shape)
  : node && typeof node === 'object'
    ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'loc').map(([key, value]) => [key, shape(value)]))
    : node

const parseOne = (source) => parseDsl(`${source}\n`).chains[0]

// Compile a single chain under an explicit search header (e.g. 'search synth'),
// so a namespace-scoped S001 is observable without repeating the program text.
const parseAndCompile = (header, chain) =>
  compileDsl(`${header}\n${chain}.write(o0)\nrender(o0)\n`, registry)

test('`scatter` is a plain identifier in all three written positions', () => {
  const tokens = tokenizeDsl(COEXIST).filter((token) => token.type !== 'eof')
  const scatterTokens = tokens.filter((token) => token.lexeme === 'scatter')
  // filter member call, scene head, iterate keyword-arg name, nested scene head
  assert.equal(scatterTokens.length, 4)
  assert.ok(scatterTokens.every((token) => token.type === 'identifier'))
  // Neither `scene` nor `iterate` is reserved either - they are effect names.
  for (const name of ['scene', 'iterate', 'mesh', 'material', 'surface']) {
    assert.ok(tokens.some((token) => token.type === 'identifier' && token.lexeme === name), name)
  }
  // Balanced nesting across the whole program, no dangling delimiter.
  for (const [open, close] of [['(', ')'], ['[', ']']]) {
    assert.equal(tokens.filter((token) => token.lexeme === open).length,
      tokens.filter((token) => token.lexeme === close).length, open)
  }
})

test('the whole program parses into three separate chains, no bindings', () => {
  const ast = parseDsl(COEXIST)
  assert.equal(ast.bindings.length, 0)
  assert.equal(ast.chains.length, 3)
  assert.deepEqual(ast.chains.map((chain) => chain.calls.map((call) => call.name).join(' ')), [
    'gradient scatter write',
    'scene write',
    'iterate write',
  ])
  // Each chain terminates in its own output surface.
  assert.deepEqual(ast.chains.map((chain) => shape(chain.calls.at(-1).args[0].value)),
    [{ kind: 'surface', name: 'o1' }, { kind: 'surface', name: 'o0' }, { kind: 'surface', name: 'o0' }])
})

test('the 2D filter member scatter keeps radius as a keyword argument', () => {
  const chain = parseOne(SCATTER_FILTER)
  const scatter = chain.calls[1]
  assert.equal(scatter.kind, 'Call')
  assert.equal(scatter.name, 'scatter')
  assert.equal(scatter.argMode, 'named')
  assert.deepEqual(shape(scatter.args), [{ name: 'radius', value: 2 }])
  // The call is a member of the gradient chain, not a chain of its own.
  assert.equal(chain.calls[0].name, 'gradient')
  assert.deepEqual(shape(chain.calls[0].args), [])
})

test('scene(scatter(...)) parses scatter as a mixed-mode head inside a Chain argument', () => {
  const scene = parseOne(SCENE_SCATTER).calls[0]
  assert.equal(scene.name, 'scene')
  assert.equal(scene.argMode, 'positional')
  assert.equal(scene.args.length, 1)
  assert.equal(scene.args[0].name, null)

  const inner = shape(scene.args[0].value)
  assert.equal(inner.kind, 'Chain')
  assert.deepEqual(inner.calls.map((call) => [call.name, call.argMode]), [['scatter', 'mixed']])

  const scatter = inner.calls[0]
  assert.deepEqual(scatter.args.map((arg) => [arg.name, typeof arg.value]), [
    ['layout', 'string'], ['count', 'number'], [null, 'object'],
  ])
  // The layout string stays verbatim - it is data, not a layout keyword.
  assert.equal(scatter.args[0].value, 'cloud')
  assert.equal(scatter.args[1].value, 3)
})

test('the scene scatter body nests mesh(...).material(surface(o1)) verbatim', () => {
  const scene = parseOne(SCENE_SCATTER).calls[0]
  const body = shape(scene.args[0].value.calls[0].args[2].value)
  assert.equal(body.kind, 'Chain')
  assert.deepEqual(body.calls.map((call) => [call.name, call.argMode]),
    [['mesh', 'positional'], ['material', 'positional']])
  assert.deepEqual(body.calls[0].args, [{ name: null, value: 'box' }])
  // surface(o1) is a surface reference node, not resolved to the o1 chain here.
  assert.deepEqual(shape(body.calls[1].args[0].value), {
    kind: 'Chain',
    calls: [{ kind: 'Call', name: 'surface', argMode: 'positional',
      args: [{ name: null, value: { kind: 'surface', name: 'o1' } }] }],
  })
})

test('iterate(scatter: 3, ...) binds `scatter` as the loop keyword, not a call', () => {
  const iterate = parseOne(ITERATE_SCATTER).calls[0]
  assert.equal(iterate.name, 'iterate')
  assert.equal(iterate.argMode, 'mixed')
  assert.deepEqual(iterate.args.map((arg) => arg.name), ['scatter', null])
  assert.equal(iterate.args[0].value, 3)
  // The loop body is the nested scene call, whose own scatter is a Chain head.
  const body = shape(iterate.args[1].value)
  assert.deepEqual(body.calls.map((call) => call.name), ['scene'])
  const nested = body.calls[0].args[0].value
  assert.equal(nested.kind, 'Chain')
  assert.deepEqual(nested.calls.map((call) => [call.name, call.argMode]), [['scatter', 'mixed']])
})

test('a scatter member call may be chained after another scatter, in filter and scene form', () => {
  const filterChain = parseOne('gradient().scatter(radius: 2).scatter(seed: 9).write(o1)')
  assert.deepEqual(filterChain.calls.map((call) => call.name), ['gradient', 'scatter', 'scatter', 'write'])
  assert.deepEqual(filterChain.calls.slice(1, 3).map((call) => shape(call.args)), [
    [{ name: 'radius', value: 2 }], [{ name: 'seed', value: 9 }],
  ])
  const sceneChain = parseOne('scene(scatter(layout: "grid").scatter(radius: 2)).write(o0)')
  const inner = shape(sceneChain.calls[0].args[0].value)
  assert.deepEqual(inner.calls.map((call) => [call.name, call.argMode]),
    [['scatter', 'named'], ['scatter', 'named']])
})

test('a stray `scatter(...)` chain head resolves to filter/scatter, never the scene spelling', () => {
  const chain = parseOne('scatter(layout: "cloud", count: 3).write(o0)')
  assert.deepEqual(chain.calls.map((call) => [call.name, call.argMode]),
    [['scatter', 'named'], ['write', 'positional']])
  // With filter in scope the bare head binds to filter/scatter and fails the
  // generator rule (S005) - it is *not* accepted as a scene-composition head.
  assert.throws(() => compileDsl(`search synth, filter\nscatter(layout: "cloud", count: 3).write(o0)\nrender(o0)\n`, registry),
    (error) => {
      assert.ok(error instanceof DslError, String(error))
      assert.equal(error.code, 'S005')
      assert.match(error.message, /filter\/scatter requires an input/)
      return true
    })
  // Without filter in scope the same head is an unknown effect instead.
  assert.throws(() => parseAndCompile('search synth', 'scatter(layout: "cloud", count: 3)'),
    (error) => {
      assert.equal(error.code, 'S001')
      assert.match(error.message, /Unknown effect "scatter"/)
      return true
    })
  for (const head of ['scene(scatter(layout: "cloud"))', 'iterate(scatter: 3, mesh("box"))', 'mesh("box")']) {
    assert.throws(() => parseAndCompile('search synth', head), (error) => {
      assert.equal(error.code, 'S001', head)
      assert.match(error.message, new RegExp(`Unknown effect "${head.split('(')[0]}"`), head)
      return true
    })
  }
})

test('the 2D filter .scatter() still compiles to filter/scatter with radius 2', () => {
  assert.equal(filterScatter?.namespace, 'filter')
  assert.ok(filterScatter.params.radius, 'filter/scatter exposes a radius parameter')
  const program = compileDsl(`search synth, filter\n${SCATTER_FILTER}\nrender(o1)\n`, registry)
  assert.equal(program.renderSurface, 'o1')
  const effects = program.chains[0].steps.filter((step) => step.kind === 'effect')
  assert.deepEqual(effects.map((step) => step.definition.id), ['synth/gradient', 'filter/scatter'])
  assert.equal(effects[1].params.radius, 2)
  // Unspecified scatter parameters resolve to catalog defaults, not undefined.
  assert.equal(effects[1].params.seed, filterScatter.params.seed.default)
})

test('chained 2D scatter member calls compile to two independent filter steps', () => {
  const program = compileDsl(`search synth, filter\ngradient().scatter(radius: 2).scatter(radius: 4).write(o1)\nrender(o1)\n`, registry)
  const effects = program.chains[0].steps.filter((step) => step.kind === 'effect')
  assert.deepEqual(effects.map((step) => step.definition.id), ['synth/gradient', 'filter/scatter', 'filter/scatter'])
  assert.deepEqual(effects.slice(1).map((step) => step.params.radius), [2, 4])
})

test('filter .scatter() without an upstream generator is S005, not a parse error', () => {
  assert.throws(() => compileDsl('search synth, filter\nscatter(radius: 2).write(o1)\nrender(o1)\n', registry),
    (error) => {
      assert.equal(error.code, 'S005')
      assert.match(error.message, /filter\/scatter requires an input/)
      return true
    })
})

test('an argument-less scatter is argMode null, and `scatter` is not a reserved keyword', () => {
  // argMode records what was written: no arguments at all stays `null`, distinct
  // from `'mixed'`/`'named'`. A bare `scatter()` head still resolves to the 2D
  // filter, so the scene spelling adds no reserved word to the lexer.
  const chain = parseOne('scene(scatter()).write(o0)')
  assert.equal(chain.calls[0].args[0].value.calls[0].argMode, null)
  assert.equal(parseOne('gradient().scatter().write(o1)').calls[1].argMode, null)
  // `scatter` as a keyword name is per-effect, not global: filter/blur rejects it.
  assert.throws(() => compileDsl('search synth, filter\ngradient().blur(scatter: 2).write(o1)\nrender(o1)\n', registry),
    (error) => {
      assert.equal(error.code, 'S001')
      assert.match(error.message, /Unknown parameter "scatter" for filter\/blur/)
      return true
    })
})

test('truncated scene/scatter nesting is a located parse error, not a crash', () => {
  for (const source of [
    'scene(scatter(layout: "cloud"',
    'scene(scatter(layout: "cloud", count: 3, mesh("box").material(surface(o1))',
    'iterate(scatter: 3, scene(scatter(layout: "cloud")',
  ]) {
    assert.throws(() => parseDsl(source), (error) => {
      assert.ok(error instanceof DslError, `${source}: ${error?.message}`)
      assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, source)
      return true
    })
  }
})
