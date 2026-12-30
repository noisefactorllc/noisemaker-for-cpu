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

// A self-reference in a keyword other than the first closes the same cycle, and
// a ring of lets reports one closed path whose members are lets of the ring.
// The walk names only lets it reaches through a name still in force: a let
// already substituted into the value (upstream substitutes at declaration) is
// expanded inline and adds no member, so the path may be shorter than the ring
// and which member it starts at is the compiler's choice.
test('later keyword self-references and let rings report closed cycle paths', () => {
  for (const [body, members, ring] of [
    ['let a = noise(scaleX: 2, scaleY: a)', ['a'], ['a']],
    ['let a = pick(noise(scaleX: b), solid())\nlet b = pick(noise(scaleX: c), solid())\nlet c = pick(noise(scaleX: a), solid())', ['a', 'b', 'c'], ['b', 'c']],
    ['let b = noise(scaleX: c)\nlet c = noise(scaleX: d)\nlet d = pick(b, solid())', ['b', 'c', 'd'], ['d', 'b', 'c']],
  ]) {
    assert.throws(() => compileDsl(wrapProgram(body), registry), (error) => {
      assert.equal(error.code, 'S001', body)
      assert.ok(error.message.includes('Automation cycle detected: '), body)
      const marker = 'Automation cycle detected: '
      const path = error.message.slice(error.message.indexOf(marker) + marker.length).split(' -> ')
      // Closed, no repeated member inside the ring, nothing outside the ring's
      // lets, and the let reported at its declaration closes the walk.
      assert.ok(path.length >= 2, body)
      assert.equal(path[0], path.at(-1), body)
      const walked = path.slice(0, -1)
      assert.equal(new Set(walked).size, walked.length, body)
      for (const name of walked) assert.ok(members.includes(name), `${name} in ${body}`)
      // The walk is a subpath of the ring, in ring order.
      const order = ring.indexOf(walked[0])
      assert.notEqual(order, -1, body)
      assert.deepEqual(walked, [...ring.slice(order), ...ring.slice(0, order)], body)
      return true
    }, body)
  }
})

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

// A let already substituted into an earlier value is expanded inline, so a ring
// containing one reports the closed subpath it can still walk, which may be
// shorter than the written ring. These pin that a mixed ring stays refused and
// still reports a closed walk of ring lets starting at the last-declared member,
// rather than a truncated or empty one.
test('mixed and all-let rings stay refused with a closed walk from the last-declared let', () => {
  for (const body of [
    'let a = pick(noise(scaleX: b), solid())\nlet b = pick(noise(scaleX: c), solid())\nlet c = pick(noise(scaleX: a), solid())',
    'let a = noise(scaleX: b)\nlet b = noise(scaleX: c)\nlet c = noise(scaleX: a)',
    'let a = pick(noise(scaleX: b), solid())\nlet b = pick(noise(scaleX: a), solid())',
    'let b = noise(scaleX: c)\nlet c = noise(scaleX: b)\nlet a = pick(c, solid())',
  ]) {
    const declared = [...body.matchAll(/^let (\w+)/gm)].map((match) => match[1])
    assert.throws(() => compileDsl(wrapProgram(body), registry), (error) => {
      assert.equal(error.code, 'S001', body)
      const marker = 'Automation cycle detected: '
      assert.ok(error.message.includes(marker), body)
      const path = error.message.slice(error.message.indexOf(marker) + marker.length).split(' -> ')
      // Closed, and every member is a let of the program.
      assert.ok(path.length >= 2, body)
      assert.equal(path[0], path.at(-1), body)
      const walked = path.slice(0, -1)
      // Nothing repeats inside the walk, and it names only declared lets.
      assert.equal(new Set(walked).size, walked.length, body)
      for (const name of walked) assert.ok(declared.includes(name), `${name} in ${body}`)
      // The walk opens at whichever member was declared last, so a let that was
      // already substituted inline cannot be named after it.
      const lastDeclared = walked.reduce((best, name) => (declared.indexOf(name) > declared.indexOf(best) ? name : best))
      assert.equal(walked[0], lastDeclared, `${path.join(' -> ')} in ${body}`)
      return true
    }, body)
  }
})

// The cycle walk is iterative, so a let declared after many thousand unrelated
// lets is still reached without exhausting the stack, and the reported location
// is the closing identifier rather than the declaration.
test('a cycle declared after thousands of lets is still reported at its argument', () => {
  const filler = Array.from({ length: 2000 }, (_, index) => `let v${index} = noise(scaleX: ${index})`)
  assert.throws(
    () => compileDsl(wrapProgram([...filler, 'let c = noise(scaleX: c)'].join('\n')), registry),
    (error) => error.code === 'S001' && error.message.includes('Automation cycle detected: c -> c'),
  )

  // A long acyclic let chain resolves without a cycle or a stack overflow.
  const depth = 2000
  const chain = Array.from({ length: depth }, (_, index) => `let v${index} = noise(scaleX: v${index + 1})`)
  const plan = compileDsl(wrapProgram([...chain, `let v${depth} = noise(scaleX: 2)`].join('\n')), registry)
  assert.deepEqual(plan.diagnostics, [])
})

// The depth of the let graph, not only the number of statements before a short
// cycle, must not decide the outcome: a ring or a backward-declared acyclic
// chain of this depth used to exhaust the JavaScript stack and escape as a
// RangeError instead of the contract's S001 or acceptance. Depth is well past
// the ~3000 lets a recursive walk survived.
test('cycles and acyclic chains thousands of lets deep keep the S001 contract', () => {
  const depth = 6000
  const ring = Array.from({ length: depth }, (_, index) => `let v${index} = noise(scaleX: v${(index + 1) % depth})`)

  assert.throws(
    () => compileDsl(wrapProgram(ring.join('\n')), registry),
    (error) => {
      assert.equal(error.code, 'S001')
      assert.ok(error.message.includes('Automation cycle detected: '), error.message.slice(0, 80))
      const marker = 'Automation cycle detected: '
      const path = error.message.slice(error.message.indexOf(marker) + marker.length).split(' -> ')
      assert.equal(path[0], path.at(-1))
      const walked = path.slice(0, -1)
      assert.equal(new Set(walked).size, walked.length)
      assert.equal(walked.length, depth)
      // Ring order, starting at the let whose declaration closed the walk.
      const start = Number(walked[0].slice(1))
      assert.deepEqual(walked, Array.from({ length: depth }, (_, index) => `v${(start + index) % depth}`))
      return true
    },
  )

  // The same depth reading backward: each let names an already declared one.
  const backward = [
    `let v${depth} = noise(scaleX: 2)`,
    ...Array.from({ length: depth }, (_, index) => `let v${depth - 1 - index} = noise(scaleX: v${depth - index})`),
  ]
  const plan = compileDsl(wrapProgram(backward.join('\n')), registry)
  assert.deepEqual(plan.diagnostics, [])
})

// Spurious reports would show up as S001 anywhere else, so the accepted set must
// stay accepted regardless of the order the lets are declared in.
test('acyclic lets stay accepted in either declaration order', () => {
  for (const body of [
    'let b = noise(scaleX: 2)\nlet a = pick(b, solid())',
    'let a = pick(noise(scaleX: 2), solid())\nlet b = noise(scaleX: 3)',
    'let b = noise(scaleX: 2)\nlet a = b(scaleY: 3)\nlet d = a()',
  ]) {
    const plan = compileDsl(wrapProgram(body), registry)
    assert.deepEqual(plan.diagnostics, [], body)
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
