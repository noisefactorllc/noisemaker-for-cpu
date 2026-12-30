// `scene()`, `echo(...)` and its `iterate(echo: N, ...)` binder in CPU 2.x,
// pinned to the canonical 2.x scene-composition oracle (bcc623f2588b
// shaders/src scene echo.js). The CPU 2.x DSL has no scene/echo/iterate effect
// of its own (compileDsl refuses them as unknown effects), so this pins the
// *parser* contract those scene programs are written against: the prologue
// `search render` resolves, the grammar accepts the oracle cleanly, and it
// preserves every argument name, order and value verbatim — including scene
// children as positional chain arguments and the `echo` binder as a named
// argument of `iterate`.
import test from 'node:test'
import assert from 'node:assert/strict'

import { parseDsl, DslError } from '../src/index.js'

// The 2.x prologue. `render` is a lexer keyword, but `searchNamespace`
// (src/dsl/parser.js) is the one place it is accepted as a namespace name, so
// `search render` parses with search === ['render'].
function program(body) {
  return `search render\nseed 3\n${body}\n`
}

function callsOf(body) {
  return parseDsl(program(body)).chains[0].calls
}

// [name, value] pairs in source order, `null` for a positional argument.
function argsOf(body) {
  return callsOf(body)[0].args.map((arg) => [arg.name, arg.value])
}

function closeTo(actual, expected, message) {
  assert.equal(typeof actual, 'number', message)
  assert.ok(Math.abs(actual - expected) < 1e-12, `${message}: ${actual} != ${expected}`)
}

const ECHO_FULL = 'echo(copies: 6, step: 0.05, boundary: "wrap", order: "oldestFirst", curve: "easeOut", opacity: [1, 0.1], scale: [1, 0.5], mesh("sphere"))'
const ECHO_SHORT = 'echo(copies: 4, span: 0.2, boundary: "clamp", mesh("box"))'

test('the `search render` prologue parses and names render as a namespace', () => {
  const ast = parseDsl('search render\nseed 3\n')
  assert.deepEqual(ast.search, ['render'])
  assert.equal(ast.seed.value, 3)
  // A keyword namespace is only legal in the search list: as a statement head
  // `render` stays the render directive, not an effect call.
  assert.deepEqual(parseDsl('search synth, render\nseed 3\n').search, ['synth', 'render'])
})

test('echo(copies/step/boundary/order/curve/opacity/scale/mesh) parses with every slot preserved', () => {
  const call = callsOf(ECHO_FULL)[0]
  assert.equal(call.kind, 'Call')
  assert.equal(call.name, 'echo')
  assert.deepEqual(call.args.map((arg) => arg.name), [
    'copies', 'step', 'boundary', 'order', 'curve', 'opacity', 'scale', null,
  ])
  const byName = new Map(call.args.filter((arg) => arg.name !== null).map((arg) => [arg.name, arg.value]))
  assert.equal(byName.get('copies'), 6)
  closeTo(byName.get('step'), 0.05, 'step')
  assert.equal(byName.get('boundary'), 'wrap')
  assert.equal(byName.get('order'), 'oldestFirst')
  assert.equal(byName.get('curve'), 'easeOut')
  assert.deepEqual(byName.get('opacity'), [1, 0.1])
  assert.deepEqual(byName.get('scale'), [1, 0.5])
})

test('the mesh argument is a trailing chain, not a keyword, and keeps its effect name', () => {
  const mesh = argsOf(ECHO_FULL)[7]
  assert.equal(mesh[0], null)
  assert.equal(mesh[1].kind, 'Chain')
  assert.equal(mesh[1].calls.length, 1)
  assert.equal(mesh[1].calls[0].name, 'mesh')
  assert.equal(mesh[1].calls[0].args[0].value, 'sphere')
})

test('echo(copies: 4, span: 0.2, boundary: "clamp", mesh("box")) parses', () => {
  const args = argsOf(ECHO_SHORT)
  assert.deepEqual(args.map(([name]) => name), ['copies', 'span', 'boundary', null])
  assert.equal(args[0][1], 4)
  closeTo(args[1][1], 0.2, 'span')
  assert.equal(args[2][1], 'clamp')
  assert.equal(args[3][1].calls[0].name, 'mesh')
  assert.equal(args[3][1].calls[0].args[0].value, 'box')
})

test('scene(echo, echo, iterate(echo: 3, ...)) parses with children in source order', () => {
  const call = callsOf(`scene(${ECHO_FULL}, ${ECHO_SHORT}, iterate(echo: 3, copies: 2, mesh("box")))`)[0]
  assert.equal(call.name, 'scene')
  // Scene children are positional chain arguments, in the order they were written.
  assert.deepEqual(call.args.map((arg) => arg.name), [null, null, null])
  const children = call.args.map((arg) => arg.value.calls[0])
  assert.deepEqual(children.map((child) => child.name), ['echo', 'echo', 'iterate'])
  // The first child is the full oracle, all eight slots intact.
  assert.deepEqual(children[0].args.map((arg) => arg.name), [
    'copies', 'step', 'boundary', 'order', 'curve', 'opacity', 'scale', null,
  ])
  assert.deepEqual(children[0].args.find((arg) => arg.name === 'opacity').value, [1, 0.1])
  assert.equal(children[0].args[7].value.calls[0].name, 'mesh')
  // The second child keeps its own shorter surface.
  assert.deepEqual(children[1].args.map((arg) => arg.name), ['copies', 'span', 'boundary', null])
  assert.equal(children[1].args[1].value, 0.2)
  // The third child keeps `echo` as the binder of iterate, not renamed to `copies`.
  assert.deepEqual(children[2].args.map((arg) => arg.name), ['echo', 'copies', null])
  assert.equal(children[2].args[0].value, 3)
  assert.equal(children[2].args[1].value, 2)
})

test('iterate(echo: 3, ...) keeps the echo binder as a named argument', () => {
  const call = callsOf('iterate(echo: 3, copies: 2, step: 0.05)')[0]
  assert.equal(call.name, 'iterate')
  assert.deepEqual(call.args.map((arg) => arg.name), ['echo', 'copies', 'step'])
  const binder = call.args[0]
  assert.equal(binder.value, 3)
  assert.equal(typeof binder.value, 'number')
  // The binder is `echo`, not `copies`: nothing rewrote it to the counted slot.
  assert.equal(call.args.filter((arg) => arg.name === 'copies')[0].value, 2)
})

test('a mesh chain may sit between keywords and later keywords keep their slots', () => {
  const args = argsOf('echo(copies: 6, mesh("sphere"), step: 0.05, boundary: "wrap")')
  assert.deepEqual(args.map(([name]) => name), ['copies', null, 'step', 'boundary'])
  assert.equal(args[0][1], 6)
  assert.equal(args[1][1].calls[0].name, 'mesh')
  closeTo(args[2][1], 0.05, 'step after the mesh chain')
  assert.equal(args[3][1], 'wrap')
})

test('iterate(echo: 3, ...) with the whole echo surface keeps the binder first', () => {
  const call = callsOf('iterate(echo: 3, copies: 2, step: 0.05, boundary: "wrap", opacity: [1, 0.1], mesh("box"))')[0]
  assert.deepEqual(call.args.map((arg) => arg.name), ['echo', 'copies', 'step', 'boundary', 'opacity', null])
  assert.deepEqual(call.args[4].value, [1, 0.1])
  assert.equal(call.args[5].value.calls[0].name, 'mesh')
})

test('iterate(echo: 3) inside a part body binds in that part', () => {
  const parts = parseDsl(program('part ring {\n  iterate(echo: 3, copies: 2)\n}\nuse(ring)')).parts
  assert.equal(parts.length, 1)
  const statement = parts[0].body[0]
  const call = statement.kind === 'Chain' ? statement.calls[0] : statement
  assert.equal(call.name, 'iterate')
  assert.deepEqual(call.args.map((arg) => [arg.name, arg.value]), [['echo', 3], ['copies', 2]])
})

test('echo() as a chain tail keeps the receiver and the binder order', () => {
  const calls = callsOf('noise(ridge).echo(copies: 3, span: 0.1)')
  assert.deepEqual(calls.map((call) => call.name), ['noise', 'echo'])
  assert.deepEqual(calls[1].args.map((arg) => arg.name), ['copies', 'span'])
})

test('inside a comment, echo is not a call; the closer still parses', () => {
  const args = argsOf('echo(/*a*/ copies: /*b*/ 6, boundary: "wrap")')
  assert.deepEqual(args[0], ['copies', 6])
  assert.deepEqual(args[1], ['boundary', 'wrap'])
})

test('an unclosed echo argument list is refused where the closer was owed', () => {
  assert.throws(
    () => parseDsl(program('echo(copies: 6, step: 0.05')),
    (error) => error instanceof DslError && error.code === 'P002' && /Expected "\)"/.test(error.message),
  )
})
