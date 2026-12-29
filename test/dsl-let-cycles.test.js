import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

const registry = createDefaultRegistry()

function wrapProgram(body) {
  return `search synth, filter, mixer\n${body}\nnoise().write(o0)\nrender(o0)\n`
}

const CYCLIC_CASES = [
  ['let a = pick(noise(scaleX: a), solid())', 'a -> a'],
  ['let a = pick(noise(scaleX: a).tint(), solid())', 'a -> a'],
  ['let a = pick(solid(), noise(scaleX: a))', 'a -> a'],
  ['let a = 3\nlet a = pick(noise(scaleX: a), solid())', 'a -> a'],
  ['let a = #ff0000\nlet a = pick(noise(scaleX: a), solid())', 'a -> a'],
  ['let a = noise(scaleX: a)', 'a -> a'],
  ['let a = 3\nlet a = noise(scaleX: a)', 'a -> a'],
  ['let a = noise(scaleX: 2)\nlet a = a(scaleY: a)', 'a -> a'],
  ['let a = pick(noise().tint(color: vec3(a, 1, 1)), solid())', 'a -> a'],
  ['let a = pick(noise(scaleX: osc(min: a)), solid())', 'a -> a'],
  ['let a = pick(noise(scaleX: midi(1, min: a)), solid())', 'a -> a'],
  ['let a = pick(noise(scaleX: audio(a, band: 0)), solid())', 'a -> a'],
  ['let a = pick(noise(scaleX: pick(a, 2)), solid())', 'a -> a'],
  ['let x = noise\nlet a = pick(x(scaleX: a), solid())', 'a -> a'],
  ['let b = noise(scaleX: a)\nlet a = pick(b, solid())', 'a -> b -> a'],
  ['let b = noise(scaleX: a)\nlet a = pick(solid().blendMode(tex: b), solid())', 'a -> b -> a'],
  ['let b = osc(min: a)\nlet a = pick(noise(scaleX: b), solid())', 'a -> b -> a'],
  ['let b = vec3(a, 1, 1)\nlet a = pick(noise().tint(color: b), solid())', 'a -> b -> a'],
  ['let b = noise(scaleX: a)\nlet c = b(scaleY: 2)\nlet a = pick(c, solid())', 'a -> c -> a'],
  ['let b = noise(scaleX: a)\nlet c = b\nlet a = pick(c, solid())', 'a -> c -> a'],
  ['let b = noise(scaleX: a)\nlet c = noise(scaleX: b)\nlet a = pick(c, solid())', 'a -> c -> a'],
  ['let a = pick(noise(scaleX: b), solid())\nlet b = noise(scaleX: c)\nlet c = noise(scaleX: a)', 'c -> a -> b -> c'],
  ['noise().write(o0)\nlet a = pick(noise(scaleX: a), solid())', 'a -> a'],
  ['let a = noise\nlet a = a', 'a -> a'],
  ['let a = noise\nlet b = a\nlet b = b', 'b -> b'],
  ['let b = noise(scaleX: a)\nlet c = b\nlet d = c\nlet a = pick(d, solid())', 'a -> d -> a'],
  ['let b = noise(scaleX: c)\nlet c = b()', 'c -> c'],
  ['let a = noise(scaleX: 1)\nlet b = a(scaleY: b)', 'b -> b'],
  ['let a = noise(scaleX: b)\nlet b = pick(a, solid())', 'b -> a -> b'],
]

const ACCEPTED_CASES = [
  'let a = pick(noise(scaleX: 3), solid())',
  'let a = pick(blur().tint(), solid())',
  'let a = pick(noise(scaleX: a, scaleX: 3), solid())',
  'let a = pick(blur().tint(color: [a, 1, 1]), solid())',
  'let b = blendMode(tex: noise(scaleX: a))\nlet a = pick(blur().b(), solid())',
  'let a = noise(scaleX: 2)\nlet a = a(scaleY: 4)',
  'let a = 1\nlet b = noise(scaleX: a)\nlet a = pick(b, solid())',
  'let a = #ff0000\nlet b = noise(scaleX: a)\nlet c = b(scaleY: 2)\nlet a = pick(c, solid())',
  'let b = noise(scaleX: a)\nlet c = b(scaleX: 3)\nlet a = pick(c, solid())',
  'let b = noise(scaleX: a)\nlet a = 1\nlet c = b\nlet a = pick(c, solid())',
  'let a = pick(blur().subchain() { .tint(amount: a) }, solid())',
  // A later let that reuses an earlier let keeps the bindings in force where
  // the reused let was written, so `a` in b's argument names the `let a = 1`
  // above rather than the name now being declared.
  'let a = 1\nlet b = noise(scaleX: a)\nlet a = b()',
  'let a = 1\nlet b = noise(scaleX: a)\nlet a = b(scaleY: 2)',
  'let a = 1\nlet b = noise(scaleX: a)\nlet c = b\nlet a = c(scaleY: 2)',
  'let a = 2\nlet b = noise(scaleX: a)\nlet a = b(scaleY: 3)\nlet d = b()',
]

test('partial and call lets refuse declaration-time self-references and indirect cycles', () => {
  for (const [body, cycle] of CYCLIC_CASES) {
    assert.throws(
      () => compileDsl(wrapProgram(body), registry),
      (error) => error.code === 'S001' && error.message.includes(`Automation cycle detected: ${cycle}`),
      body,
    )
  }
})

test('cycle diagnostics name the code S001 and point at the argument that closes the chain', () => {
  // Self-reference through a partial call reports the reuse's own argument.
  assert.throws(
    () => compileDsl(wrapProgram('let a = noise\nlet b = a\nlet b = b'), registry),
    (error) => error.code === 'S001' && error.line === 4 && error.column === 9
      && error.message.includes('Automation cycle detected: b -> b'),
  )
  // The closing identifier, not the let, carries the location: column 23 is the
  // `d` argument inside `pick(d, solid())` on line 5.
  assert.throws(
    () => compileDsl(wrapProgram('let b = noise(scaleX: a)\nlet c = b\nlet d = c\nlet a = pick(d, solid())'), registry),
    (error) => error.code === 'S001' && error.line === 2 && error.column === 23
      && error.message.includes('Automation cycle detected: a -> d -> a'),
  )
  // A rebound partial called under a new name closes on the callee itself.
  assert.throws(
    () => compileDsl(wrapProgram('let b = noise(scaleX: c)\nlet c = b()'), registry),
    (error) => error.code === 'S001' && error.line === 2 && error.column === 23
      && error.message.includes('Automation cycle detected: c -> c'),
  )
  // A let calling itself in its own arguments.
  assert.throws(
    () => compileDsl(wrapProgram('let a = noise(scaleX: 1)\nlet b = a(scaleY: b)'), registry),
    (error) => error.code === 'S001' && error.line === 3 && error.column === 19
      && error.message.includes('Automation cycle detected: b -> b'),
  )
})

test('non-cyclic partial lets, shadowed rebindings, overridden kwargs, and array literals stay accepted', () => {
  for (const body of ACCEPTED_CASES) {
    assert.ok(compileDsl(wrapProgram(body), registry), body)
  }
})

test('declaration-time cycle checks match the pinned authority compiler when NM_REFERENCE_ROOT is available', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)

  for (const [body, cycle] of CYCLIC_CASES) {
    const source = wrapProgram(body)
    const refOutcome = reference.compile(source)
    assert.equal(refOutcome.accepted, false, `authority should reject:\n${body}`)
    assert.ok(
      refOutcome.errors.some((message) => message.includes(`Automation cycle detected: ${cycle}`)),
      `authority errors for:\n${body}\ngot: ${refOutcome.errors.join('; ')}`,
    )
    assert.throws(
      () => compileDsl(source, registry),
      (error) => error.code === 'S001' && error.message.includes(`Automation cycle detected: ${cycle}`),
      body,
    )
  }

  for (const body of ACCEPTED_CASES) {
    const source = wrapProgram(body)
    const refOutcome = reference.compile(source)
    assert.equal(refOutcome.accepted, true, `authority should accept:\n${body}\nerrors: ${refOutcome.errors.join('; ')}`)
    assert.ok(compileDsl(source, registry), body)
  }
})
