import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// CPU 2.x DSL W26 Phase 1 D25.4 signal expressions, as canonical 2.x source
// writes them: a live signal is an arithmetic operand inside a signal builder
// (`map(x, inMin, inMax, outMin, outMax, clamp:)`, `snoise(x, y, z, seed: N)`)
// without an `expr()` wrapper. `map(time / 4, ...)`, `map(i / 4, ...,
// clamp: true)` and `snoise(time, frame / 60, seed / 255, seed: 42)` must parse;
// a `let` name is still not a signal (`n / 2` stays `Expected number`), and the
// rule does not leak outside a signal builder.

// Drop source locations so an AST assertion reads as structure only.
const shape = (node) => Array.isArray(node)
  ? node.map(shape)
  : node && typeof node === 'object'
    ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'loc').map(([key, value]) => [key, shape(value)]))
    : node

// `map(...)` at the head of a statement is the statement's own first call, so
// the builder under test is `chains[0].calls[0]`.
const signalCall = (source) => shape(parseDsl(`${source}\n`).chains[0].calls[0])

const refused = (source) => assert.throws(() => parseDsl(`${source}\n`), (error) => {
  assert.ok(error instanceof DslError, `not a DslError: ${error?.message}`)
  assert.match(error.message, /: Expected number$/)
  assert.match(error.message, /^<[^>]+>:\d+:\d+: /)
  return true
})

test('map() takes a bare state signal as an arithmetic operand', () => {
  assert.deepEqual(signalCall('map(time, 0, 1, -2, 2)'), {
    kind: 'Call',
    name: 'map',
    argMode: 'positional',
    args: [
      { name: null, value: { kind: 'identifier', name: 'time' } },
      { name: null, value: 0 },
      { name: null, value: 1 },
      { name: null, value: -2 },
      { name: null, value: 2 },
    ],
  })
})

test('map() parses division over the scene iterator with a named clamp argument', () => {
  const call = signalCall('map(i / 4, 0, 1, 0.2, 1.0, clamp: true)')
  assert.equal(call.name, 'map')
  assert.equal(call.argMode, 'mixed')
  assert.deepEqual(call.args.map((arg) => arg.name), [null, null, null, null, null, 'clamp'])
  assert.deepEqual(call.args[0].value, {
    kind: 'binary', operator: '/', left: { kind: 'identifier', name: 'i' }, right: 4,
  })
  assert.deepEqual(call.args.slice(1, 5).map((arg) => arg.value), [0, 1, 0.2, 1])
  assert.equal(call.args[5].value, true)
})

test('snoise() parses three positional expressions and a named seed', () => {
  const call = signalCall('snoise(time, frame / 60, seed / 255, seed: 42)')
  assert.equal(call.name, 'snoise')
  assert.equal(call.argMode, 'mixed')
  assert.deepEqual(call.args.map((arg) => arg.name), [null, null, null, 'seed'])
  assert.deepEqual(call.args[0].value, { kind: 'identifier', name: 'time' })
  assert.deepEqual(call.args[1].value, {
    kind: 'binary', operator: '/', left: { kind: 'identifier', name: 'frame' }, right: 60,
  })
  assert.deepEqual(call.args[2].value, {
    kind: 'binary', operator: '/', left: { kind: 'identifier', name: 'seed' }, right: 255,
  })
  assert.equal(call.args[3].value, 42)
})

test('a live signal inside a call, vector or nested builder stays unfolded', () => {
  // `cos(time)` is an unresolved call over a signal, so `/ 2` over it is kept.
  assert.deepEqual(shape(parseDsl('map(cos(time) / 2, 0, 1)\n').chains[0].calls[0].args[0].value), {
    kind: 'binary',
    operator: '/',
    left: { kind: 'Chain', calls: [{ kind: 'Call', name: 'cos', argMode: 'positional',
      args: [{ name: null, value: { kind: 'identifier', name: 'time' } }] }] },
    right: 2,
  })
  // A nested signal builder is itself a signal operand.
  const nested = signalCall('map(map(time, 0, 1, 0, 2) / 2, 0, 1)').args[0].value
  assert.equal(nested.kind, 'binary')
  assert.equal(nested.operator, '/')
  assert.equal(nested.left.kind, 'Chain')
  assert.equal(nested.right, 2)
  // A vector of signals is not a foldable constant vector.
  const vector = signalCall('map([time, 0] / 2, 0, 1)').args[0].value
  assert.equal(vector.kind, 'binary')
  assert.deepEqual(vector.right, 2)
})

test('a unary sign over a signal keeps the operation', () => {
  const call = signalCall('map(-i / 2, -1, 1)')
  assert.deepEqual(call.args[0].value, {
    kind: 'binary',
    operator: '/',
    left: { kind: 'unary', operator: '-', argument: { kind: 'identifier', name: 'i' } },
    right: 2,
  })
})

test('a let that shadows a signal name stays refused inside a signal builder', () => {
  // The failure the rule must not introduce: a `let` name is never a signal,
  // even when it reuses a state or iterator name, at any scope and any depth.
  refused('let n = 4\nmap(n / 2, 0, 1)')
  refused('let a = 2\nmap(a / 2, 0, 1)')
  refused('let i = 4\nmap(i / 2, 0, 1)')
  refused('let time = 2\nmap(time / 2, 0, 1)')
  refused('let seed = 2\nsnoise(seed / 2, 0, 0, seed: 1)')
  refused('part ring {\n  let k = 2\n  noise(scaleX: map(k / 2, 0, 1))\n}\nuse(ring).write(o0)')
})

test('a let keeps shadowing a signal name whatever its statement order', () => {
  // The shadow is program-wide (collectLetNames), so a `let` written after the
  // builder shadows the name just as one written before it does.
  refused('map(a / 2, 0, 1)\nlet a = 2')
  refused('map(i / 2, 0, 1)\nlet i = 4')
  refused('snoise(seed / 2, 0, 0, seed: 1)\nlet seed = 2')
  // A part-body `let` shadows too, at any depth and in either direction.
  refused('part ring {\n  let k = 2\n}\nmap(k / 2, 0, 1)\nuse(ring).write(o0)')
})

test('bare index and count are not signals, and the rule stays inside a builder', () => {
  // Only the dotted `i.index`/`i.count` members exist; no bare state of either name.
  refused('map(index / 4, 0, 1)')
  refused('map(count / 4, 0, 1)')
  // Outside a signal builder the operand rule is unchanged.
  refused('noise(scaleX: time / 2).write(o0)')
  refused('let x = time / 2\nnoise(scaleX: x).write(o0)')
  refused('noise(scaleX: time / 2)\nmap(time, 0, 1).write(o0)')
})

test('a part-body signal builder parses like the top-level form', () => {
  const part = parseDsl('part ring {\n  let p = map(time / 4, 0, 1)\n  noise(scaleX: p)\n}\nuse(ring).write(o0)\n')
  const binding = part.parts[0].body.find((node) => node.kind === 'Binding')
  assert.equal(binding.name, 'p')
  const value = shape(binding.value)
  // A part-body let keeps the bare call, as a top-level `let` does.
  assert.deepEqual(value, {
    kind: 'Call',
    name: 'map',
    argMode: 'positional',
    args: [
      { name: null, value: { kind: 'binary', operator: '/', left: { kind: 'identifier', name: 'time' }, right: 4 } },
      { name: null, value: 0 },
      { name: null, value: 1 },
    ],
  })
  // The same source written at the top level parses to the same value.
  assert.deepEqual(value, shape(parseDsl('let p = map(time / 4, 0, 1)\n').bindings[0].value))
})
