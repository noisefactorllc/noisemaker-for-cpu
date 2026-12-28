// GAP-838. A texture chain that closes a cycle must be reported as S005 at the
// reading argument, and must never surface as a bare RangeError from expanding
// the cycle until the stack runs out. Pinned here: a let reading itself, a
// mutually recursive pair of lets, and a shadowed let that closes a cycle
// through an earlier binding of the same name.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()
const HEADER = 'search synth, mixer\nseed 7\n'

function source(...lines) {
  return `${HEADER}${lines.join('\n')}\n`
}

// Both the cycle and the stack are under test: a RangeError means the cycle was
// expanded until the stack ran out, whatever the diagnostic code says.
function assertCycleS005(text, expected) {
  assert.throws(
    () => compileDsl(text, registry),
    (error) => {
      assert.notEqual(error.constructor.name, 'RangeError', `${text}\noverflowed the stack instead of reporting a cycle`)
      assert.equal(error.code, 'S005', `${text}\nexpected S005, got ${error.code ?? 'none'} (${error.message})`)
      assert.match(
        error.message,
        new RegExp(`^<[^>]*>:${expected.at}: Recursive texture reference: '${expected.name}'$`),
        `${text}\nexpected the read at ${expected.at} naming '${expected.name}', got ${error.message}`,
      )
      return true
    },
    text,
  )
}

test('GAP-838: a let reading itself through a texture slot reports S005, not a stack overflow', () => {
  assertCycleS005(
    source('let c = blendMode(blendTex: c())', 'noise().c().write(o0)', 'render(o0)'),
    { at: '3:29', name: 'c' },
  )
})

test('GAP-838: a mutually recursive pair of texture lets reports S005, not a stack overflow', () => {
  assertCycleS005(
    source('let a = blendMode(blendTex: b())', 'let b = blendMode(blendTex: a())', 'noise().a().write(o0)', 'render(o0)'),
    { at: '3:29', name: 'b' },
  )
})

test('GAP-838: a shadowed let closing a texture cycle through an earlier binding reports S005', () => {
  assertCycleS005(
    source('let a = noise().noise()', 'let c = a()', 'let a = blendMode(blendTex: c)', 'noise().a().write(o0)', 'render(o0)'),
    { at: '5:29', name: 'c' },
  )
})

test('GAP-838: the shadowed cycle written as a call reports S005 at the same argument', () => {
  assertCycleS005(
    source('let a = noise().noise()', 'let c = a()', 'let a = blendMode(blendTex: c())', 'noise().a().write(o0)', 'render(o0)'),
    { at: '5:29', name: 'c' },
  )
})

test('GAP-838: the shadowed let left unused compiles cleanly', () => {
  const compiled = compileDsl(
    source('let a = noise().noise()', 'let c = a()', 'let a = blendMode(blendTex: c)', 'noise().write(o0)', 'render(o0)'),
    registry,
  )
  assert.equal(compiled.chains.length, 1)
  assert.deepEqual(compiled.diagnostics, [])
})
