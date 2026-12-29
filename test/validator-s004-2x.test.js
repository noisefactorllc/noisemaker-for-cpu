import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

// S004 must be located: the diagnostic is reported where the offending `let`
// starts, both at top level and inside a `part {}` body.
const S004_CASES = [
  ['top-level null', 'search synth\nlet x = null\nnoise().write(o0)', 2, 1],
  ['top-level undefined', 'search synth\nlet x = undefined\nnoise().write(o0)', 2, 1],
  ['part null', 'search synth\npart p {\n  let x = null\n  noise()\n}\nuse(p).write(o0)', 3, 3],
  ['part undefined', 'search synth\npart p {\n  let x = undefined\n  noise()\n}\nuse(p).write(o0)', 3, 3],
  ['part reassignment to null', 'search synth\npart p {\n  let x = 1\n  let x = null\n  noise(scaleX: x)\n}\nuse(p).write(o0)', 4, 3],
  ['part indented body', 'search synth\npart p {\n    let y = null\n    noise()\n}\nuse(p).write(o0)', 3, 5],
]

for (const [label, source, line, column] of S004_CASES) {
  test(`S004 located (${label})`, () => {
    assert.throws(() => compileDsl(source, registry), (err) => {
      assert.equal(err.code, 'S004')
      assert.match(err.message, /: Cannot assign null or undefined: '[xy]'$/)
      assert.equal(err.line, line)
      assert.equal(err.column, column)
      assert.equal(err.sourceName, '<dsl>')
      assert.ok(err.message.startsWith('<dsl>:' + line + ':' + column + ': '))
      return true
    })
  })
}

// S003 controls: a pending (declared later) or undeclared read stays S003, and
// the port must not widen that into S004.
const S003_CASES = [
  ['top-level pending read', 'search synth\nlet a = b\nlet b = 1\nnoise(scaleX: a).write(o0)', 2, 9, /: Variable used before assignment$/],
  ['top-level undeclared read', 'search synth\nlet x = nope\nnoise().write(o0)', 2, 9, /: Variable used before assignment: 'nope'$/],
  ['part pending read', 'search synth\npart p {\n  let a = b\n  let b = 1\n  noise(scaleX: a)\n}\nuse(p).write(o0)', 3, 11, /: Variable used before assignment$/],
  ['part undeclared read', 'search synth\npart p {\n  let x = nope\n  noise()\n}\nuse(p).write(o0)', 3, 11, /: Variable used before assignment: 'nope'$/],
  ['argument null is not S004', 'search synth\nnoise(scaleX: null).write(o0)', 2, 15, /: Variable used before assignment: 'null'$/],
]

for (const [label, source, line, column, message] of S003_CASES) {
  test(`S003 located (${label})`, () => {
    assert.throws(() => compileDsl(source, registry), (err) => {
      assert.equal(err.code, 'S003')
      assert.match(err.message, message)
      assert.equal(err.line, line)
      assert.equal(err.column, column)
      return true
    })
  })
}

test('valid let bindings still compile and resolve to their values', () => {
  const scalar = compileDsl('search synth\nlet x = 2\nnoise(scaleX: x).write(o0)', registry)
  assert.equal(scalar.chains[0].steps[0].params.scaleX, 2)

  const expression = compileDsl('search synth\nlet x = 1 + 2\nnoise(scaleX: x).write(o0)', registry)
  assert.equal(expression.chains[0].steps[0].params.scaleX, 3)

  const partScoped = compileDsl('search synth\npart p {\n  let x = 4\n  noise(scaleX: x)\n}\nuse(p).write(o0)', registry)
  assert.equal(partScoped.chains[0].steps[0].params.scaleX, 4)

  assert.doesNotThrow(() => compileDsl('search synth\nlet null = 2\nlet x = null\nnoise(scaleX: x).write(o0)', registry))
  assert.doesNotThrow(() => compileDsl('search synth\npart p {\n  let x = null\n  noise()\n}\nnoise().write(o0)', registry))
})
