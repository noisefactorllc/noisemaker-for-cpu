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

// A let that reads itself through a texture parameter has its own chain open
// while that chain compiles, so the port returns S005 without overflowing.
test('a let reading itself through blendTex reports S005, not RangeError', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: c())\nnoise().c().write(o0)\nrender(o0)',
    'c',
  )
})

test('a let whose repeated chain starts with a built-in names the saved binding', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: noise().c())\nnoise().c().write(o0)\nrender(o0)',
    'c',
  )
})

test('a nested texture around the repeated chain still names the saved binding', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: blendMode(blendTex: noise().c()))\nnoise().c().write(o0)\nrender(o0)',
    'c',
  )
})

// The cycle is tracked by the chain that is open, not by a head name: a use
// of the let whose chain is still expanding is caught even when the head of
// that chain is not the recursive call itself.
test('a texture let used mid-chain by its own argument reports S005', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: c().blur())\nnoise().c().write(o0)\nrender(o0)',
    'c',
  )
})

test('a mutually recursive pair of texture lets reports S005, not RangeError', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet b = blendMode(blendTex: a)\nlet a = blendMode(blendTex: b())\nnoise().a().write(o0)\nrender(o0)',
    'b',
  )
})

test('an unused recursive texture let still compiles', () => {
  assert.doesNotThrow(() =>
    compile('search synth, mixer\nseed 8\nlet c = blendMode(blendTex: c())\nnoise().write(o0)\nrender(o0)'),
  )
})

test('a bare self-reference stays an S001 automation cycle', () => {
  assert.throws(
    () => compile('search synth, mixer\nseed 7\nlet c = c\nnoise().write(o0)\nrender(o0)'),
    (error) => {
      assert.equal(error.code, 'S001')
      assert.match(error.message, /: Automation cycle detected: c -> c$/)
      return true
    },
  )
})

// Controls: a texture let that is not part of a cycle expands as before, and
// a let chain read from a sibling let is still allowed.
// Nested inline chains of one built-in name are distinct chains, so they are
// not recursive and must still compile.
test('nested inline built-in texture chains of one name compile', () => {
  assert.doesNotThrow(() =>
    compile('search synth, mixer\nseed 7\nnoise().subdivide(colorTex: subdivide(colorTex: subdivide(colorTex: noise()))).write(o0)\nrender(o0)'),
  )
})

test('a non-recursive texture let is unaffected', () => {
  assert.doesNotThrow(() =>
    compile('search synth, mixer\nseed 7\nlet t = noise()\nnoise().blendMode(blendTex: t).write(o0)\nrender(o0)'),
  )
  assert.doesNotThrow(() =>
    compile(
      'search synth, mixer\nseed 7\nlet base = noise()\nlet mix = blendMode(blendTex: base())\nnoise().mix().write(o0)\nrender(o0)',
    ),
  )
})
