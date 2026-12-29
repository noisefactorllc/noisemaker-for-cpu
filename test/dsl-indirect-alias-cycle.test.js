import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function wrapProgram(body, head = 'search synth, mixer') {
  return `${head}\n${body}\nnoise().write(o0)\nrender(o0)\n`
}

// A bare alias chain that closes on the effect's own name is a declaration-time
// cycle even when nothing ever calls the rebound let (upstream declareVar
// substitutes the alias at declaration).
const CYCLIC_CASES = [
  ['seed 7\nlet a = noise\nlet noise = a', 'noise -> a -> noise'],
  ['let a = noise\nlet noise = a', 'noise -> a -> noise'],
  ['let c = perlin\nlet perlin = c', 'perlin -> c -> perlin'],
  ['let a = noise\nlet b = a\nlet noise = b', 'noise -> b -> noise'],
  ['let noise = perlin\nlet a = noise\nlet perlin = a', 'perlin -> a -> perlin'],
  ['let noise = noise', 'noise -> noise'],
  ['let p = perlin\nlet q = p\nlet perlin = q', 'perlin -> q -> perlin'],
  ['let noise = perlin\nlet a = noise\nlet b = a\nlet perlin = b', 'perlin -> b -> perlin'],
  ['let a = noise\nlet noise = a\nlet a = noise', 'noise -> a -> noise'],
  ['seed 7\nlet b = noise\nlet c = b\nlet b = c\nlet noise = b', 'noise -> b -> noise'],
  ['let a = noise\nlet b = a\nlet c = b\nlet noise = c', 'noise -> c -> noise'],
]

// Ordinary bare aliases, earlier resolved values and partial calls of aliases
// keep compiling.
const ACCEPTED_CASES = [
  // Reported rebinding control: `let c = b` stores the alias b already holds
  // (the effect's own name), so `let b = c` rebinds b to `noise` again and the
  // chain never names b. It stays an ordinary alias chain, declared and drawn.
  'seed 7\nlet b = noise\nlet c = b\nlet b = c\nb().write(o0)',
  'let a = noise',
  'let a = noise\nlet b = a',
  'let a = noise\nlet b = a\nlet c = b',
  'let a = noise\nlet b = noise(scaleX: a)',
  'let a = noise(scaleX: 2)\nlet a = a(scaleY: 4)',
  'let b = noise\nlet a = pick(b, solid())',
  'let a = noise\nlet noise = noise(scaleX: 3)',
  'let a = perlin\nlet b = noise(scaleX: a)',
]

test('bare alias chains that close an indirect self-alias are S001 cycles', () => {
  for (const [body, cycle] of CYCLIC_CASES) {
    assert.throws(
      () => compileDsl(wrapProgram(body), registry),
      (error) => error.code === 'S001' && error.message.includes(`Automation cycle detected: ${cycle}`),
      body,
    )
  }
})

test('an unused cyclic alias still fails on the effect name, not on a call', () => {
  // Nothing calls `noise` here; the declaration alone is the cycle.
  assert.throws(
    () => compileDsl(wrapProgram('let a = noise\nlet noise = a\nsolid().write(o0)'), registry),
    (error) => error.code === 'S001' && error.message.includes('noise -> a -> noise') && error.line === 3,
  )
  // Three alias hops, also unused.
  assert.throws(
    () => compileDsl(wrapProgram('let a = noise\nlet b = a\nlet noise = b\nsolid().write(o0)'), registry),
    (error) => error.code === 'S001' && error.message.includes('noise -> b -> noise') && error.line === 4,
  )
})

test('the first declaration of the rebound name reports the cycle', () => {
  // The unused cycle still fails, and it fails when `noise` is declared rather
  // than when the alias or the chain that names it is declared.
  assert.throws(
    () => compileDsl(wrapProgram('let a = noise\nlet noise = a'), registry),
    (error) => error.code === 'S001' && error.message.includes('noise -> a -> noise') && error.line === 3,
  )
  assert.throws(
    () => compileDsl(wrapProgram('let c = perlin\nlet perlin = c'), registry),
    (error) => error.code === 'S001' && error.message.includes('perlin -> c -> perlin') && error.line === 3,
  )
})

test('a self-alias and a four-hop rebinding report S001 at the closing identifier', () => {
  // `let noise = noise` closes on itself at the right-hand `noise` (line 2,
  // column 13), not at the effect name's first use.
  assert.throws(
    () => compileDsl(wrapProgram('let noise = noise'), registry),
    (error) => error.code === 'S001' && error.line === 2 && error.column === 13
      && error.message.includes('Automation cycle detected: noise -> noise'),
  )
  // Four hops through distinct names; the chain still closes on `perlin` and
  // the location is the `b` in `let perlin = b` (line 5, column 14).
  assert.throws(
    () => compileDsl(wrapProgram('let noise = perlin\nlet a = noise\nlet b = a\nlet perlin = b'), registry),
    (error) => error.code === 'S001' && error.line === 5 && error.column === 14
      && error.message.includes('Automation cycle detected: perlin -> b -> perlin'),
  )
  // A second rebinding of an already-cyclic name is not required to re-report:
  // the first close wins, at line 3.
  assert.throws(
    () => compileDsl(wrapProgram('let a = noise\nlet noise = a\nlet a = noise'), registry),
    (error) => error.code === 'S001' && error.line === 3 && error.column === 13
      && error.message.includes('Automation cycle detected: noise -> a -> noise'),
  )
})

test('a long alias chain that closes still fails, and stays accepted when it does not', () => {
  const deep = Array.from({ length: 40 }, (_, i) => `let v${i} = ${i === 0 ? 'noise' : `v${i - 1}`}`).join('\n')
  assert.throws(
    () => compileDsl(wrapProgram(`${deep}\nlet noise = v39`), registry),
    (error) => error.code === 'S001' && error.line === 42
      && error.message.includes('Automation cycle detected: noise -> v39 -> noise'),
  )
  assert.ok(compileDsl(wrapProgram(deep), registry))
})

test('aliases under distinct names, resolved values and partial calls stay accepted', () => {
  for (const body of ACCEPTED_CASES) {
    assert.ok(compileDsl(wrapProgram(body), registry), body)
  }
})

// Bindings are keyed by name, so a name that collides with an Object prototype
// key is still an ordinary binding: its cycle closes, and a value bound to it
// resolves instead of picking up the prototype member.
test('alias cycles and value bindings honour names that collide with prototype keys', () => {
  for (const [body, cycle] of [
    ['let __proto__ = noise\nlet noise = __proto__', 'noise -> __proto__ -> noise'],
    ['let constructor = perlin\nlet perlin = constructor', 'perlin -> constructor -> perlin'],
    ['let toString = noise\nlet a = toString\nlet noise = a', 'noise -> a -> noise'],
  ]) {
    assert.throws(
      () => compileDsl(wrapProgram(body), registry),
      (error) => error.code === 'S001' && error.message.includes(`Automation cycle detected: ${cycle}`),
      body,
    )
  }

  for (const [name, value] of [['__proto__', 3], ['constructor', 4], ['toString', 5]]) {
    const plan = compileDsl(`search synth, mixer\nlet ${name} = ${value}\nnoise(scaleX: ${name}).write(o0)\nrender(o0)`, registry)
    assert.deepEqual(plan.diagnostics, [], name)
    assert.equal(plan.chains[0].steps[0].params.scaleX, value, name)
  }
})

test('an alias rebound to a call of itself is not a declaration cycle', () => {
  // `noise` here is a partial, not a bare alias, so the call is ordinary.
  assert.ok(compileDsl(wrapProgram('seed 7\nlet noise = noise(scaleX: 3)'), registry))
  assert.ok(compileDsl(wrapProgram('let a = noise\nlet noise = a(scaleY: 2)'), registry))
})
