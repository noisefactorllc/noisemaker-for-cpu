import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const S004_CASES = [
  ['top-level let x = null', 'search synth\nlet x = null\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['top-level let x = undefined', 'search synth\nlet x = undefined\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['variable name already present in message omits suffix', 'search synth\nlet a = null\nnoise().write(o0)', /: Cannot assign null or undefined$/],
  ['unary +null', 'search synth\nlet x = +null\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['unary +undefined', 'search synth\nlet x = +undefined\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['double unary ++null', 'search synth\nlet x = ++null\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['forward let null declared later', 'search synth\nlet x = null\nlet null = 1\nnoise(scaleX: x).write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['forward let undefined declared later', 'search synth\nlet x = undefined\nlet undefined = 1\nnoise(scaleX: x).write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['reassignment to null', 'search synth\nlet x = 1\nlet x = null\nnoise(scaleX: x).write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['pick(null)', 'search synth\nlet x = pick(null)\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['pick(undefined)', 'search synth\nlet x = pick(undefined)\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['pick(+null)', 'search synth\nlet x = pick(+null)\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['unary +pick(null)', 'search synth\nlet x = +pick(null)\nnoise().write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['seeded pick(null, 2) drawing null', 'search synth\nseed 0\nlet x = pick(null, 2)\nnoise(scaleX: x).write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['part-scoped let x = null', 'search synth\npart p {\n  let x = null\n  noise()\n}\nuse(p).write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['part-scoped let x = undefined', 'search synth\npart p {\n  let x = undefined\n  noise()\n}\nuse(p).write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['part-scoped forward let null declared later', 'search synth\npart p {\n  let x = null\n  let null = 1\n  noise(scaleX: x)\n}\nuse(p).write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['part-scoped let x = null even when use overrides x', 'search synth\npart p {\n  let x = null\n  noise(scaleX: x)\n}\nuse(p, x: 1).write(o0)', /: Cannot assign null or undefined: 'x'$/],
  ['part-scoped let x = pick(null)', 'search synth\npart p {\n  let x = pick(null)\n  noise()\n}\nuse(p).write(o0)', /: Cannot assign null or undefined: 'x'$/],
]

for (const [label, source, message] of S004_CASES) {
  test(`GAP-093 S004 (${label})`, () => {
    assert.throws(() => compileDsl(source, registry), { code: 'S004', message })
  })
}

test('GAP-093 controls: shadowed null/undefined bindings and string literals still compile', () => {
  const shadowedNull = compileDsl('search synth\nlet null = 2\nlet x = null\nnoise(scaleX: x).write(o0)', registry)
  assert.equal(shadowedNull.chains[0].steps[0].params.scaleX, 2)

  const shadowedUndef = compileDsl('search synth\nlet undefined = 3\nlet x = undefined\nnoise(scaleX: x).write(o0)', registry)
  assert.equal(shadowedUndef.chains[0].steps[0].params.scaleX, 3)

  const shadowedPick = compileDsl('search synth\nlet null = 4\nlet x = pick(null)\nnoise(scaleX: x).write(o0)', registry)
  assert.equal(shadowedPick.chains[0].steps[0].params.scaleX, 4)

  const partShadowed = compileDsl('search synth\nlet null = 5\npart p {\n  let x = null\n  noise(scaleX: x)\n}\nuse(p).write(o0)', registry)
  assert.equal(partShadowed.chains[0].steps[0].params.scaleX, 5)

  assert.doesNotThrow(() => compileDsl('search synth\nlet x = "null"\nnoise().write(o0)', registry))
  assert.doesNotThrow(() => compileDsl('search synth\nlet x = pick("null")\nnoise().write(o0)', registry))
  assert.doesNotThrow(() => compileDsl('search synth\nseed 1\nlet x = pick(null, 2)\nnoise(scaleX: x).write(o0)', registry))
  assert.doesNotThrow(() => compileDsl('search synth\nlet null = 1\npart p {\n  let x = null\n  let null = 2\n  noise(scaleX: x)\n}\nuse(p).write(o0)', registry))
  assert.doesNotThrow(() => compileDsl('search synth\npart p {\n  let x = null\n  noise()\n}\nnoise().write(o0)', registry))
})

test('GAP-093 controls: S003 undeclared identifiers, argument null/undefined, use overrides, and S001 self-cycles remain unchanged', () => {
  assert.throws(() => compileDsl('search synth\nlet x = unknownName\nnoise().write(o0)', registry), {
    code: 'S003',
    message: /: Variable used before assignment: 'unknownName'$/,
  })
  assert.throws(() => compileDsl('search synth\nnoise(scaleX: null).write(o0)', registry), {
    code: 'S003',
    message: /: Variable used before assignment: 'null'$/,
  })
  assert.throws(() => compileDsl('search synth\nnoise(scaleX: undefined).write(o0)', registry), {
    code: 'S003',
    message: /: Variable used before assignment: 'undefined'$/,
  })
  assert.throws(() => compileDsl('search synth\nlet a = b\nlet b = 1\nnoise(scaleX: a).write(o0)', registry), {
    code: 'S003',
    message: /: Variable used before assignment$/,
  })
  assert.throws(() => compileDsl('search synth\npart p {\n  let x = 1\n  noise(scaleX: x)\n}\nuse(p, x: null).write(o0)', registry), {
    code: 'S003',
    message: /: Variable used before assignment: 'null'$/,
  })
  assert.throws(() => compileDsl('search synth\npart p {\n  let x = 1\n  noise(scaleX: x)\n}\nuse(p, x: undefined).write(o0)', registry), {
    code: 'S003',
    message: /: Variable used before assignment: 'undefined'$/,
  })
  assert.throws(() => compileDsl('search synth\nlet null = null\nnoise().write(o0)', registry), {
    code: 'S001',
    message: /Automation cycle detected: null -> null/,
  })
})
