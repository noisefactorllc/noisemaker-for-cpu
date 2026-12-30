// CPU 2.x DSL W26 Phase 2 scene grammar: transparency (`.blend(mode: "alpha"|
// "add", opacity)`) and the non-solid siblings `billboard`, `sprite`, `line`,
// `ribbon` plus the `.wireframe(width: ...)` chain member, pinned to the
// canonical 2.x oracle chains. Only the grammar is asserted: `blend`,
// `billboard`, `sprite`, `line`, `ribbon` and `wireframe` are ordinary
// identifiers (no effect namespace defines them here), so every case is lexed
// and parsed without a registry or an NM_REFERENCE_ROOT reference tree.
import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'

const BLENDED = 'mesh("sphere").material(solid(color: [1, 0.5, 0.2])' +
  '.blend(mode: "alpha", opacity: 0.5))'
const WIREFRAMED = 'mesh("box").wireframe(width: 1.5)'
const BILLBOARD = 'billboard(width: 0.5, height: 0.5)'
const SPRITE = 'sprite(size: 0.3)'
const LINE = 'line(points: [[0,0,0],[1,1,0]], width: 2)'
const RIBBON = 'ribbon(points: [[0,0,0],[1,0,0],[2,1,0]], width: 0.2)'
const SCENE = `scene(${BLENDED}, ${BILLBOARD}, ${SPRITE}, ${LINE}, ${RIBBON}, ${WIREFRAMED})` +
  '.write(o0)\n'

// Drop source locations so an AST assertion reads as structure only.
const shape = (node) => Array.isArray(node)
  ? node.map(shape)
  : node && typeof node === 'object'
    ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'loc').map(([key, value]) => [key, shape(value)]))
    : node

const chainOf = (source) => parseDsl(`${source}\n`).chains[0]

const onlyCall = (source) => chainOf(source).calls[0]

// Argument list of one call as [name, value] pairs, locations dropped.
const argsOf = (call) => shape(call.args.map((arg) => [arg.name, arg.value]))

const parses = (source) => {
  try {
    parseDsl(`${source}\n`)
    return null
  } catch (error) {
    return error
  }
}

test('blend, billboard, sprite, line, ribbon and wireframe are plain identifiers', () => {
  const tokens = tokenizeDsl(SCENE).filter((token) => token.type !== 'eof')
  for (const name of ['blend', 'billboard', 'sprite', 'line', 'ribbon', 'wireframe', 'points', 'opacity']) {
    const found = tokens.filter((token) => token.lexeme === name)
    assert.ok(found.length > 0, `${name} must lex`)
    for (const token of found) assert.equal(token.type, 'identifier', `${name} is not reserved`)
  }
  // Delimiters balance and every `.` is its own punctuation token.
  for (const [open, close] of [['(', ')'], ['[', ']']]) {
    assert.equal(tokens.filter((token) => token.lexeme === open).length,
      tokens.filter((token) => token.lexeme === close).length, `${open}${close} must balance`)
  }
  // Four member separators: mesh.material, solid.blend, mesh.wireframe, scene.write.
  assert.equal(tokens.filter((token) => token.lexeme === '.').length, 4)
  // The quoted blend mode is one string token, never an identifier run.
  const mode = tokenizeDsl('blend(mode: "alpha")')[4]
  assert.deepEqual([mode.type, mode.lexeme, mode.value], ['string', 'alpha', 'alpha'])
})

test('blend is the second call of a chain nested in the material argument', () => {
  const chain = chainOf(BLENDED)
  assert.deepEqual(chain.calls.map((call) => call.name), ['mesh', 'material'])
  const material = chain.calls[1]
  assert.equal(material.argMode, 'positional')
  const path = material.args[0].value
  assert.equal(path.kind, 'Chain')
  assert.deepEqual(path.calls.map((call) => call.name), ['solid', 'blend'])
  const blend = path.calls[1]
  assert.equal(blend.argMode, 'named')
  assert.deepEqual(argsOf(blend), [['mode', 'alpha'], ['opacity', 0.5]])
  assert.deepEqual(argsOf(path.calls[0]), [['color', [1, 0.5, 0.2]]])
})

test('the add blend mode parses the same way as alpha', () => {
  const blend = chainOf('solid(color: [1, 0.5, 0.2]).blend(mode: "add", opacity: 1)').calls[1]
  assert.deepEqual(argsOf(blend), [['mode', 'add'], ['opacity', 1]])
  // Keyword order is preserved as authored, and an empty blend list is legal.
  const swapped = onlyCall('blend(opacity: 0.25, mode: "add")')
  assert.deepEqual(argsOf(swapped), [['opacity', 0.25], ['mode', 'add']])
  assert.deepEqual(onlyCall('blend()').args, [])
})

test('billboard and sprite keep their keyword arguments and split two calls', () => {
  assert.deepEqual(argsOf(onlyCall(BILLBOARD)), [['width', 0.5], ['height', 0.5]])
  assert.deepEqual(argsOf(onlyCall(SPRITE)), [['size', 0.3]])
  // `billboard(...)` and `sprite(...)` side by side are two sibling calls.
  const siblings = chainOf(`scene(${BILLBOARD}, ${SPRITE})`)
  assert.deepEqual(siblings.calls[0].args.map((arg) => arg.value.calls[0].name),
    ['billboard', 'sprite'])
})

test('line and ribbon carry nested point arrays as three numbers per point', () => {
  const line = onlyCall(LINE)
  assert.deepEqual(argsOf(line), [['points', [[0, 0, 0], [1, 1, 0]]], ['width', 2]])
  const ribbon = onlyCall(RIBBON)
  assert.deepEqual(argsOf(ribbon),
    [['points', [[0, 0, 0], [1, 0, 0], [2, 1, 0]]], ['width', 0.2]])
  // Three points are three separate array values, not one flattened list.
  assert.equal(ribbon.args[0].value.length, 3)
  assert.ok(ribbon.args[0].value.every((point) => point.length === 3))
  // A single point per row is enough to keep the shape; extra components stay.
  assert.deepEqual(argsOf(onlyCall('line(points: [[0,0,0,1]], width: 2)')),
    [['points', [[0, 0, 0, 1]]], ['width', 2]])
  assert.deepEqual(argsOf(onlyCall('line(points: [], width: 2)')), [['points', []], ['width', 2]])
})

test('wireframe extends the mesh chain instead of nesting inside it', () => {
  const chain = chainOf(WIREFRAMED)
  assert.deepEqual(chain.calls.map((call) => call.name), ['mesh', 'wireframe'])
  assert.equal(chain.calls[0].argMode, 'positional')
  assert.deepEqual(argsOf(chain.calls[1]), [['width', 1.5]])
  // Inside scene() it stays one chain, so scene sees a single argument.
  const scene = onlyCall(`scene(${WIREFRAMED})`)
  assert.equal(scene.args.length, 1)
  assert.deepEqual(scene.args[0].value.calls.map((call) => call.name), ['mesh', 'wireframe'])
  // `wireframe()` with no width is accepted as an empty list.
  assert.deepEqual(chainOf('mesh("box").wireframe()').calls[1].args, [])
})

test('the canonical scene keeps all six Phase 2 siblings in authored order', () => {
  const program = chainOf(SCENE)
  assert.deepEqual(program.calls.map((call) => call.name), ['scene', 'write'])
  const scene = program.calls[0]
  assert.equal(scene.argMode, 'positional')
  assert.equal(scene.args.length, 6)
  assert.deepEqual(scene.args.map((arg) => arg.value.calls[0].name),
    ['mesh', 'billboard', 'sprite', 'line', 'ribbon', 'mesh'])
  assert.deepEqual(scene.args.map((arg) => arg.value.calls.length), [2, 1, 1, 1, 1, 2])
  // Only the first and last siblings open a chain; the middle four are leaves.
  const blend = scene.args[0].value.calls[1].args[0].value.calls[1]
  assert.deepEqual(argsOf(blend), [['mode', 'alpha'], ['opacity', 0.5]])
  assert.deepEqual(argsOf(scene.args[5].value.calls[1]), [['width', 1.5]])
  assert.deepEqual(shape(program.calls[1].args[0].value), { kind: 'surface', name: 'o0' })
})

test('spacing, trailing commas, newlines and comments do not change the tree', () => {
  const compact = 'line(points:[[0,0,0],[1,1,0]],width:2)'
  assert.deepEqual(shape(chainOf(compact)), shape(chainOf(LINE)))
  const ragged = `scene(
    ${BILLBOARD},
    ${LINE},
  ).write(o0)`
  assert.equal(parseDsl(`${ragged}\n`).chains.length, 1)
  assert.equal(onlyCall(ragged).args.length, 2)
  const commented = 'blend(mode /*a*/ : /*b*/ "alpha", /*c*/ opacity: 0.5)'
  assert.deepEqual(argsOf(onlyCall(commented)), [['mode', 'alpha'], ['opacity', 0.5]])
  // A trailing comma in the scene list adds no sibling.
  assert.deepEqual(shape(onlyCall(`scene(${BILLBOARD},)`)), shape(onlyCall(`scene(${BILLBOARD})`)))
  const dotted = 'mesh("box")\n  .wireframe(width: 1.5)\n'
  assert.deepEqual(parseDsl(dotted).chains[0].calls.map((call) => call.name), ['mesh', 'wireframe'])
})

test('deferred members inside points and widths stay expressions', () => {
  const ribbon = onlyCall('ribbon(points: [[0,0,0],[1,0,i.pos],[2,1,0]], width: 0.2)')
  assert.deepEqual(shape(ribbon.args[0].value[1][2]), { kind: 'identifier', name: 'i.pos' })
  const scaled = onlyCall('line(points: [[0,0,0],[1,1,0]], width: 2 * 1.5)')
  assert.equal(scaled.args[1].value, 3)
  const deferred = onlyCall('billboard(width: i.index, height: i.count)')
  assert.deepEqual(shape(deferred.args.map((arg) => arg.value)),
    [{ kind: 'identifier', name: 'i.index' }, { kind: 'identifier', name: 'i.count' }])
})

test('a truncated Phase 2 chain is a located parse error, not a crash', () => {
  for (const source of [
    `scene(${LINE}`,
    `scene(${BILLBOARD}`,
    `scene(${RIBBON}`,
    `scene(mesh("box").wireframe(width: 1.5`,
    'mesh("sphere").material(solid(color: [1, 0.5, 0.2]).blend(mode: "alpha", opacity: 0.5',
    'line(points: [[0,0,0],[1,1,0]], width: 2',
  ]) {
    const error = parses(source)
    assert.ok(error instanceof DslError, `${source}: ${error?.message}`)
    assert.equal(error.code, 'P002', source)
    assert.match(error.message, /^<[^>]+>:\d+:\d+: /, source)
  }
  // An unclosed point row is blamed on the `]` that was owed, not on `)`.
  const row = parses('line(points: [[0,0,0], width: 2)')
  assert.ok(row instanceof DslError)
  assert.equal(row.code, 'P002')
  assert.match(row.message, /Expected "\]"$/)
  assert.equal(row.column, 29)
})

test('a trailing dot is a member separator, so `width: 2.` is refused', () => {
  const error = parses(`line(points: [[0,0,0],[1,1,0]], width: 2.)`)
  assert.ok(error instanceof DslError)
  assert.equal(error.code, 'P002')
  assert.equal(error.line, 1)
  assert.equal(error.column, 41)
  // The leading-dot form is the supported spelling of the same value.
  const leading = onlyCall('ribbon(points: [[0,0,0]], width: .2)')
  assert.deepEqual(onlyCall('line(points: [[0,0,0]], width: .2)').args[1].value, 0.2)
  assert.equal(leading.args[1].value, 0.2)
  assert.equal(onlyCall('line(points: [[0,0,0]], width: 0.50)').args[1].value, 0.5)
})

test('Phase 2 parsing needs no reference tree and keeps one chain per program', () => {
  const saved = process.env.NM_REFERENCE_ROOT
  delete process.env.NM_REFERENCE_ROOT
  try {
    const ast = parseDsl(SCENE)
    assert.equal(ast.chains.length, 1)
    assert.equal(ast.chains[0].kind, 'Chain')
    assert.equal(ast.bindings.length, 0)
    assert.deepEqual(ast.diagnostics ?? [], [])
  } finally {
    if (saved !== undefined) process.env.NM_REFERENCE_ROOT = saved
  }
  // Two scene statements settle as two chains; a trailing comment is ignored.
  const two = parseDsl(`scene(${BILLBOARD}).write(o0)\nscene(${SPRITE}).write(o1) // tail\n`)
  assert.equal(two.chains.length, 2)
  assert.deepEqual(two.chains.map((chain) => chain.calls[0].args[0].value.calls[0].name),
    ['billboard', 'sprite'])
})
