import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compile(source) {
  return compileDsl(source, registry)
}

function assertRecursiveS005(source, name) {
  assert.throws(
    () => compile(source),
    (error) => {
      assert.notEqual(error.constructor.name, 'RangeError', 'a cycle must not overflow the stack')
      assert.equal(error.code, 'S005', `expected S005, got ${error.code ?? 'none'} (${error.message})`)
      assert.match(error.message, new RegExp(`: Recursive texture reference: '${name}'$`))
      return true
    },
    source,
  )
}

// GAP-838 / #1211 (comment 8123658324). A let of a call expands to a chain
// built fresh from its held call on every read, so a bare-alias cycle through
// it (`let c = a()`, `let a = blendMode(blendTex: c)`) never repeats a chain
// node. The held effect identifies the repeat, and the port reports S005 where
// noisemaker 2.x reports "Illegal chain structure" (severity error), instead of
// overflowing the stack with a bare RangeError.

test('GAP-838 the reported bare-alias cycle through a let of a call reports S005', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet a = noise().noise()\nlet c = a()\nlet a = blendMode(blendTex: c)\nnoise().a().write(o0)\nrender(o0)',
    'c',
  )
})

test('GAP-838 the same let, left unused, still compiles', () => {
  assert.doesNotThrow(() => compile(
    'search synth, mixer\nseed 7\nlet a = noise().noise()\nlet c = a()\nlet a = blendMode(blendTex: c)\nrender(o0)',
  ))
})

test('GAP-838 calling the let in the texture slot still reports S005', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet a = noise().noise()\nlet c = a()\nlet a = blendMode(blendTex: c())\nnoise().a().write(o0)\nrender(o0)',
    'c',
  )
})

test('GAP-838 a repeat reached through a nested chain argument reports S005', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet a = noise().noise()\nlet c = a()\nlet a = blendMode(blendTex: noise().blendMode(blendTex: c))\nnoise().a().write(o0)\nrender(o0)',
    'c',
  )
})

test('GAP-838 a chain let reached through a bare alias stays accepted', () => {
  // `c` is a chain let, not a let of a call: it is reached once and finishes
  // expanding, so nothing repeats.
  assert.doesNotThrow(() => compile(
    'search synth, mixer\nseed 7\nlet a = noise().noise()\nlet c = a\nlet a = blendMode(blendTex: c)\nnoise().a().write(o0)\nrender(o0)',
  ))
})

test('GAP-838 a cycle that closes over two lets of calls names the innermost binding', () => {
  // c -> d -> c, each hop a let of a call. The repeat is found on the second
  // expansion of `c`, and the report names the binding the reopened chain
  // reads, one hop before the repeat.
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet a = noise().noise()\nlet c = a()\nlet d = blendMode(blendTex: c)\nlet a = blendMode(blendTex: d)\nnoise().a().write(o0)\nrender(o0)',
    'd',
  )
})

test('GAP-838 a cycle closing through a let of a let of a call names the last hop', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet a = noise().noise()\nlet c = a()\nlet e = c()\nlet a = blendMode(blendTex: e)\nnoise().a().write(o0)\nrender(o0)',
    'e',
  )
})

test('GAP-838 two lets of calls of one let read together are not a cycle', () => {
  // Both `d` and `c` hold a call of `k`, so the guard sees one held effect
  // twice. They are two reads, not a repeat: nothing expands its own chain,
  // and the guard must stay quiet.
  assert.doesNotThrow(() => compile(
    'search synth, mixer\nseed 7\nlet k = noise()\nlet d = k()\nlet c = k().blendMode(blendTex: d)\nnoise().blendMode(blendTex: c).write(o0)\nrender(o0)',
  ))
})

test('GAP-838 a let-of-a-call texture read once stays accepted', () => {
  // `c` holds a call of a let; it is read as a texture once and finishes
  // expanding, so nothing repeats and the guard stays quiet.
  assert.doesNotThrow(() => compile(
    'search synth, mixer\nseed 7\nlet a = noise()\nlet c = a()\nnoise().blendMode(blendTex: c).write(o0)\nrender(o0)',
  ))
})
