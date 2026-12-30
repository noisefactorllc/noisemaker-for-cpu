import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'

// CPU 2.x DSL W26 Phase 2: the stateful scene signals of the canonical
// stateful-signals oracle (interp, smooth, inertia, pulse, hold, counter,
// integrate, select), each keyed by `_id:`, inside scene() and as keyword
// values, alongside the 2D filter `.smooth()` chain usage. Both spellings use
// the same name `smooth`, so the two must not shadow or reject each other.

const registry = createDefaultRegistry()

const SIGNALS = ['interp', 'smooth', 'inertia', 'pulse', 'hold', 'counter', 'integrate', 'select']

const signal = (name) => `${name}(_id: "${name}Id", value: 0.5)`

const shape = (node) => Array.isArray(node)
  ? node.map(shape)
  : node && typeof node === 'object'
    ? Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'loc').map(([key, value]) => [key, shape(value)]))
    : node

const ast = (source) => parseDsl(`${source}\n`)

const errorOf = (source) => {
  try { ast(source) } catch (error) { return error }
  return assert.fail(`expected a rejection: ${source}`)
}

// The Phase 2 scene: every stateful signal as a sibling argument value, and a
// 2D `.smooth()` chain on the same program.
const SCENE = 'scene(' +
  `camera(projection: "orthographic", height: ${signal('interp')}), ` +
  `fog(mode: "linear", near: ${signal('inertia')}, far: 12, color: #808080), ` +
  `replicate(copies: 4, mesh("box", pos: [${signal('pulse')}, ${signal('counter')}, ${signal('integrate')}])), ` +
  `iterate(i: 4, mesh("sphere", width: ${signal('select')}, height: ${signal('hold')})` +
  `.material(solid(color: ${signal('smooth')}))), ` +
  'mesh("grid", width: 2, height: 2)).write(o0)\n' +
  'noise(seed: 1).smooth(_id: "chainSmooth", type: 0, strength: 0.25).write(o1)\nrender(o0)'

test('every Phase 2 signal name is an ordinary identifier, `_id` included', () => {
  const identifiers = tokenizeDsl(SCENE)
    .filter((token) => token.type === 'identifier')
    .map((token) => token.lexeme)
  for (const name of SIGNALS) assert.ok(identifiers.includes(name), name)
  // One token per signal inside scene(...), plus `smooth` again as the 2D
  // filter member call: nine in all, so `smooth` is spelled once per meaning
  // and neither position reserves the word. `_id` is a keyword name, not a
  // reserved word, so it tokenizes as an identifier and cannot break a call.
  assert.equal(identifiers.filter((name) => SIGNALS.includes(name)).length, 9)
  assert.equal(identifiers.filter((name) => name === '_id').length, 9)
})

test('each signal parses as a call keeping its `_id` keyword argument', () => {
  for (const name of SIGNALS) {
    const value = ast(`let v = ${signal(name)}`).bindings[0].value
    assert.equal(value.kind, 'Call', name)
    assert.equal(value.name, name)
    assert.deepEqual(value.args.map((arg) => [arg.name, arg.value]), [
      ['_id', `${name}Id`], ['value', 0.5],
    ], name)
  }
})

test('all eight signals nest inside scene() siblings without conflict', () => {
  const call = ast(SCENE).chains[0].calls[0]
  assert.equal(call.name, 'scene')
  assert.deepEqual(
    call.args.map((arg) => arg.value.calls[0].name),
    ['camera', 'fog', 'replicate', 'iterate', 'mesh'],
  )
  const names = []
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!node || typeof node !== 'object') return
    if (node.kind === 'Call') {
      if (SIGNALS.includes(node.name)) names.push(node.name)
      node.args.forEach((arg) => walk(arg.value))
    } else if (node.kind === 'Chain') node.calls.forEach(walk)
    else if (node.kind === 'vector') node.values.forEach(walk)
  }
  // Each scene(...) argument is a Chain, so the walker starts at the arg values.
  call.args.forEach((arg) => walk(arg.value))
  assert.deepEqual([...names].sort(), [...SIGNALS].sort())
})

test('a signal may sit in a keyword value beside an arithmetic literal', () => {
  const chain = ast(`noise(seed: 1).smooth(strength: ${signal('hold')}).write(o0)`).chains[0]
  const smooth = chain.calls[1]
  assert.equal(smooth.name, 'smooth')
  assert.equal(smooth.argMode, 'named')
  // A call written in a keyword value parses as a one-call Chain argument
  // (upstream `Expr ::= Chain`), so its head is `value.calls[0]`.
  assert.deepEqual(shape(smooth.args.map((arg) => [arg.name, arg.value.calls.map((call) => call.name)])),
    [['strength', ['hold']]])
  assert.deepEqual(shape(smooth.args[0].value.calls[0].args.map((arg) => [arg.name, arg.value])),
    [['_id', 'holdId'], ['value', 0.5]])
  // A literal keyword value stays a literal, not a Chain.
  const literal = ast('noise(seed: 1).smooth(strength: 0.25).write(o0)').chains[0].calls[1]
  assert.equal(literal.args[0].value, 0.25)
})

test('the 2D `.smooth()` chain compiles while signals stay in the same program', () => {
  const program = compileDsl(
    'search synth, filter\n' +
    'let held = hold(_id: "held", value: 0.5)\n' +
    'noise(seed: 1).smooth(_id: "s1", type: 0, strength: 0.25)' +
    '.smooth(_id: "s2", type: 1, strength: 0.75).write(o0)\nrender(o0)',
    registry,
  )
  const steps = program.chains[0].steps
  const smooths = steps.filter((step) => step.definition?.id === 'filter/smooth')
  assert.equal(smooths.length, 2)
  assert.deepEqual(smooths.map((step) => step.params.strength), [0.25, 0.75])
  assert.equal(program.diagnostics.filter((entry) => entry.severity === 'error').length, 0)
})

test('a signal in a smooth() keyword compiles without an error diagnostic', () => {
  const program = compileDsl(
    'search synth, filter\nnoise(seed: 1).smooth(_id: "s", strength: hold(_id: "h", value: 0.5)).write(o0)\nrender(o0)',
    registry,
  )
  assert.equal(program.chains[0].steps.filter((step) => step.definition?.id === 'filter/smooth').length, 1)
  assert.deepEqual(program.diagnostics.filter((entry) => entry.severity === 'error'), [])
})

test('a signal in a numeric filter keyword warns S002 but never breaks the chain', () => {
  // A stateful signal is a runtime value, so a numeric filter parameter cannot
  // fold it: the step keeps the catalog default and the compiler reports the
  // same S002 a literal would, as a warning. The chain itself stays intact -
  // the signal is not mistaken for a nested effect step or an unknown name.
  const compile = (value) => compileDsl(
    `search synth, filter\nnoise(seed: 1).smooth(strength: ${value}).write(o0)\nrender(o0)`, registry)
  const program = compile('hold(_id: "h", value: 0.5)')
  assert.deepEqual(program.chains[0].steps.map((step) => step.kind), ['effect', 'effect', 'write'])
  assert.deepEqual(program.chains[0].steps.filter((step) => step.kind === 'effect')
    .map((step) => step.definition.id), ['synth/noise', 'filter/smooth'])
  assert.deepEqual(program.diagnostics.filter((entry) => entry.severity === 'error'), [])
  const signalDiagnostics = program.diagnostics.map((entry) => entry.code)
  // The literal 1.5 is out of [0, 1] for the same reason the signal is: one
  // S002 either way, so the signal adds no diagnostic of its own.
  const literalDiagnostics = compile('1.5').diagnostics.map((entry) => entry.code)
  assert.deepEqual(signalDiagnostics, literalDiagnostics)
  assert.deepEqual(literalDiagnostics, ['S002'])
})

test('repeated `_id` values settle on the last one, as every keyword does', () => {
  const value = ast('let v = interp(_id: "a", _id: "b", value: 0.5)').bindings[0].value
  assert.deepEqual(shape(value.args.map((arg) => [arg.name, arg.value])),
    [['_id', 'a'], ['_id', 'b'], ['value', 0.5]])
})

test('bare `smooth` in a chain binds the 2D filter step, never the signal', () => {
  // `search filter` resolves `smooth` to filter/smooth: the chain form is a
  // filter member call, so a textless one is rejected for lacking an input
  // (S005) rather than for being an unknown or signal-only name.
  assert.throws(
    () => compileDsl('search filter\nsmooth(_id: "s", strength: 0.5).write(o0)\nrender(o0)', registry),
    (error) => error instanceof DslError && error.code === 'S005' &&
      /filter filter\/smooth requires an input/.test(error.message),
  )
  // Outside the filter namespace the same text is simply an unknown effect.
  assert.throws(
    () => compileDsl('search synth\nsmooth(_id: "s", strength: 0.5).write(o0)\nrender(o0)', registry),
    (error) => error instanceof DslError && /Unknown effect "smooth"/.test(error.message),
  )
})

test('signal argument positions reject a non-value the same way any call does', () => {
  // A comparison is not a value in the CPU 2.x grammar, for a signal and for a
  // random call alike: the rejection is the shared one, not a signal-specific
  // one. Both report at the effect name that starts the chain, which is why the
  // two columns differ (`interp` begins at 1:38, `rand` at 1:16).
  const signalError = errorOf(`let v = interp(_id: "i", value: 0.5) > 1`)
  assert.ok(signalError instanceof DslError)
  assert.match(signalError.message, /^\<[^>]+\>:\d+:\d+: Expected effect or IO function name$/)
  const randomError = errorOf('let v = rand() > 1')
  assert.ok(randomError instanceof DslError)
  // Same message and same code, only the located column differs.
  assert.equal(randomError.message.replace(/^\<[^>]+\>:\d+:\d+: /, ''), signalError.message.replace(/^\<[^>]+\>:\d+:\d+: /, ''))
  assert.equal(randomError.code, signalError.code)
  // `smooth(_id: ...)` written as a value cannot take a chain tail either.
  const tailError = errorOf('let v = hold(_id: "h", value: 1).value')
  assert.ok(tailError instanceof DslError)
  assert.match(tailError.message, /Expected "\("/)
})

test('a signal is an ordinary call operand, not a foldable literal', () => {
  // `isDeferred` (parser) keeps arithmetic deferred only for a random call, a
  // member reference, or a deferred node, so a signal call in an arithmetic
  // operand is rejected exactly as `vec2(1, 2)` is, at the operator's value
  // position. A random call in the same spot parses. This is the shared
  // constant-fold boundary, not a signal-specific reservation of the name.
  const width = (value) => `scene(mesh("box", width: ${value})).write(o0)`
  for (const value of ['interp(_id: "a", value: 0.5) * 2', 'vec2(1, 2) * 2']) {
    const error = errorOf(width(value))
    assert.ok(error instanceof DslError, value)
    assert.match(error.message, /Expected number/, value)
  }
  assert.doesNotThrow(() => ast(width('rand() * 2')))
  assert.doesNotThrow(() => ast(width('interp(_id: "a", value: 0.5)')))
})
