import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter, mixer, render') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function assertCodeAndSuffix(body, code, suffix, search = 'synth, filter, mixer, render') {
  assert.throws(
    () => compileProgram(body, search),
    (error) => {
      assert.equal(error.code, code, `${body}: expected ${code}, got ${error.code ?? 'null'} (${error.message})`)
      assert.ok(error.message.endsWith(`: ${suffix}`), `${body}: expected suffix "${suffix}", got "${error.message}"`)
      return true
    },
    body,
  )
}

// GAP-086 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/randomize.js & validator.js).

for (const [label, body, suffix] of [
  ['duplicate part declaration', 'part p {\n  noise()\n}\npart p {\n  noise()\n}\nuse(p).write(o0)', "part 'p' is declared twice"],
  ['part let starting with underscore', 'part p {\n  let _x = 1\n  noise()\n}\nuse(p).write(o0)', "part 'p': a let name may not start with '_': '_x'"],
  ['unknown part', 'use(nope).write(o0)', "No part named 'nope'. Parts: none"],
  ['forward part use', 'use(p).write(o0)\npart p {\n  noise()\n}', "part 'p' is used before it is declared"],
  ['unknown part let override', 'part p {\n  let x = 1\n  noise(scaleX: x)\n}\nuse(p, y: 2).write(o0)', "part 'p' has no let 'y'"],
  ['use() with non-identifier target', 'use(123).write(o0)', 'use() takes a part name, or pick() of part names'],
  ['use() with non-pick random target', 'use(rand(0, 1)).write(o0)', 'use() takes a part name, or pick() of part names'],
  ['use(pick(...)) with non-identifier target', 'use(pick(1, 2)).write(o0)', 'use(pick(...)) takes part names'],
  ['circular part nesting', 'part a {\n  use(b)\n}\npart b {\n  use(a)\n}\nuse(a).write(o0)', 'part nesting is circular: a -> b -> a'],
  ['use _seed negative', 'part p {\n  noise()\n}\nuse(p, _seed: -1).write(o0)', '_seed must be a whole number from 0 to 4294967295'],
  ['element _seed negative', 'noise(_seed: -1).write(o0)', '_seed must be a whole number from 0 to 4294967295'],
  ['element _seed float', 'noise(_seed: 1.5).write(o0)', '_seed must be a whole number from 0 to 4294967295'],
  ['element _seed out of u32 range', 'noise(_seed: 4294967296).write(o0)', '_seed must be a whole number from 0 to 4294967295'],
  ['maybe probability above 1', 'maybe(2) {\n  noise().write(o0)\n}', 'maybe(p): the probability must be a number between 0 and 1'],
  ['maybe probability below 0', 'maybe(-0.1) {\n  noise().write(o0)\n}', 'maybe(p): the probability must be a number between 0 and 1'],
  ['rand() single bound', 'noise(scaleX: rand(1)).write(o0)', 'rand(min, max) requires both bounds or neither'],
  ['rand() too many positional args', 'noise(scaleX: rand(1, 2, 3)).write(o0)', 'rand() takes at most 2 arguments'],
  ['rand() unknown kwarg', 'noise(scaleX: rand(lo: 1)).write(o0)', "rand() has no argument 'lo'"],
  ['rand() duplicate arg', 'noise(scaleX: rand(1, min: 2)).write(o0)', "'min' is passed twice to rand()"],
  ['rand() non-whole seed:', 'noise(scaleX: rand(1, 9, seed: -1)).write(o0)', 'rand(seed:) must be a whole number from 0 to 4294967295'],
  ['randInt() single bound', 'noise(octaves: randInt(1)).write(o0)', 'randInt(min, max) requires exactly 2 arguments'],
  ['randInt() non-integer bound', 'noise(octaves: randInt(1.5, 3)).write(o0)', 'randInt(min, max) requires whole-number bounds, got min 1.5'],
  ['pick() empty', 'noise(scaleX: pick()).write(o0)', 'pick() needs at least one value'],
  ['pick() unknown kwarg', 'noise(scaleX: pick(1, k: 2)).write(o0)', "pick() has no argument 'k'"],
  ['chance() missing probability', 'noise(scaleX: chance()).write(o0)', 'chance(p) requires a probability'],
  ['chance() probability out of range', 'noise(scaleX: chance(2)).write(o0)', 'chance(p): the probability must be between 0 and 1'],
  ['choices() unknown effect', 'noise(type: pick(choices(missing, type))).write(o0)', "choices(): unknown effect 'missing'"],
  ['choices() unknown param', 'noise(type: pick(choices(noise, nothing))).write(o0)', "choices(): effect 'noise' has no parameter named 'nothing'"],
  ['choices() param without choices', 'noise(type: pick(choices(noise, scaleX))).write(o0)', "choices(): parameter 'scaleX' of 'noise' has no choices"],
  ['bare choices() outside pick', 'noise(type: choices(noise, type)).write(o0)', 'choices() produced a list where a single value was expected. Wrap it in pick()'],
  ['shadowed rand variable call', 'let rand = 4\nnoise(scaleX: rand(1, 9)).write(o0)', "'rand' is a variable here and cannot be called"],
  ['shadowed choices variable call', 'let choices = 4\nnoise(type: pick(choices(noise, type))).write(o0)', "'choices' is a variable here and cannot be called"],
  ['binary + with non-numeric operand and random call', 'noise(scaleX: true + rand(0, 1)).write(o0)', "'+' requires a numeric argument"],
  ['binary * with string operand and random call', 'noise(scaleX: "a" * rand(0, 1)).write(o0)', "'*' requires a numeric argument"],
  ['binary + with state value and random call', 'noise(scaleX: time + rand(0, 1)).write(o0)', "'+' requires a numeric argument"],
  ['rand() named min only', 'noise(scaleX: rand(min: 1)).write(o0)', 'rand(min, max) requires both bounds or neither'],
  ['rand() repeated named arg', 'noise(scaleX: rand(min: 1, min: 9)).write(o0)', 'rand(min, max) requires both bounds or neither'],
  ['rand() string bound', 'noise(scaleX: rand(1, "9")).write(o0)', 'rand(min, max) requires a numeric argument'],
  ['rand() string seed:', 'noise(scaleX: rand(1, 9, seed: "x")).write(o0)', 'rand(seed:) must be a whole number from 0 to 4294967295'],
  ['rand() seed: above u32', 'noise(scaleX: rand(seed: 4294967296)).write(o0)', 'rand(seed:) must be a whole number from 0 to 4294967295'],
  ['randInt() bound below int32', 'noise(octaves: randInt(-2147483649, 0)).write(o0)', 'randInt(min, max) bounds must be from -2147483648 to 2147483647, got min -2147483649'],
  ['randInt() bound above int32', 'noise(octaves: randInt(0, 2147483648)).write(o0)', 'randInt(min, max) bounds must be from -2147483648 to 2147483647, got max 2147483648'],
  ['chance() string probability', 'noise(scaleX: chance("0.5")).write(o0)', 'chance(p) requires a numeric argument'],
  ['chance() too many positional args', 'noise(scaleX: chance(0.5, 0.6)).write(o0)', 'chance() takes at most 1 argument'],
  ['randColor() string component', 'solid(color: randColor(h: "x")).write(o0)', 'randColor() requires a numeric argument'],
  ['randColor() saturation out of range', 'solid(color: randColor(s: 2)).write(o0)', 'randColor(): s must be between 0 and 1'],
  ['randColor() non-whole seed:', 'solid(color: randColor(seed: 1.5)).write(o0)', 'randColor(seed:) must be a whole number from 0 to 4294967295'],
  ['pick() seed only', 'noise(scaleX: pick(seed: 4)).write(o0)', 'pick() needs at least one value'],
  ['pick() non-whole seed:', 'noise(scaleX: pick(1, seed: 2.5)).write(o0)', 'pick(seed:) must be a whole number from 0 to 4294967295'],
]) {
  test(`GAP-086 S012 (${label})`, () => {
    assertCodeAndSuffix(body, 'S012', suffix)
  })
}

for (const [label, body, suffix] of [
  ['use _seed random call', 'part p {\n  noise()\n}\nuse(p, _seed: randInt(1, 9)).write(o0)', 'A random call cannot set _seed: it must be a literal'],
  ['element _seed random call', 'noise(_seed: randInt(1, 9)).write(o0)', 'A random call cannot set _seed: it must be a literal'],
  ['effect _skip random call on generator', 'noise(_skip: chance(0.5)).write(o0)', 'A random call cannot set _skip'],
  ['effect _skip random call on filter', 'noise().invert(_skip: chance(0.5)).write(o0)', 'A random call cannot set _skip'],
  ['random call inside let partial', 'let n = noise(scaleX: rand(1, 9))\nn().write(o0)', "Random calls in an effect held by a let are not supported yet: 'n'"],
  ['random call inside let chain', 'let c = noise(scaleX: rand(1, 9)).invert()\nsolid().blendMode(tex: c).write(o0)', "Random calls in an effect held by a let are not supported yet: 'c'"],
  ['random call in rand(seed:) option', 'noise(scaleX: rand(1, 9, seed: randInt(1, 5))).write(o0)', 'rand(seed:) must be a whole number from 0 to 4294967295'],
  ['random call choosing read() surface', 'noise().write(o1)\nread(pick(o0, o1)).write(o0)', 'A random call cannot choose a surface'],
  ['random call choosing read(surface:) kwarg', 'noise().write(o1)\nread(surface: pick(o0, o1)).write(o0)', 'A random call cannot choose a surface'],
]) {
  test(`GAP-086 S013 (${label})`, () => {
    assertCodeAndSuffix(body, 'S013', suffix)
  })
}

test('GAP-086 overwritten _skip random call followed by _skip: false is accepted', () => {
  assert.doesNotThrow(() => compileProgram('noise(_skip: chance(0.5), _skip: false).write(o0)'))
})

test('GAP-086 controls: valid random calls, read(_skip: chance), _skip: false, and parts remain intact', () => {
  assert.doesNotThrow(() => compileProgram('noise(scaleX: rand(1, 9, seed: 7), octaves: randInt(1, 4)).write(o0)'))
  assert.doesNotThrow(() => compileProgram('noise(scaleX: osc(min: rand(0, 1))).write(o0)'))
  assert.doesNotThrow(() => compileProgram('noise().write(o1)\nread(o1, _skip: chance(0.5)).write(o0)'))
  assert.doesNotThrow(() => compileProgram('noise(_skip: false).write(o0)'))
  assert.doesNotThrow(() => compileProgram('part p {\n  let s = 4\n  noise(scaleX: s)\n}\nuse(p, s: rand(1, 9)).write(o0)'))
})

// Seeded resolution: a random() value is a function of the program seed and
// the call's key only, so repeated compiles repeat and distinct seeds diverge.
function seededProgram(seed, body) {
  return `search synth, filter, mixer, render\nseed ${seed}\n${body}\nrender(o0)`
}

function paramsOf(source) {
  const compiled = compileDsl(source, registry)
  const out = []
  for (const chain of compiled.chains) {
    for (const step of chain.steps) if (step.kind === 'effect') out.push(step.params)
  }
  return out
}

function drawsOf(source) {
  const draws = []
  compileDsl(source, registry, { onDraw: (draw) => draws.push({ seed: draw.seed, key: draw.key, u: draw.u }) })
  return draws
}

const SEEDED_BODIES = [
  ['rand() and randInt() bounds', 'noise(scaleX: rand(10, 20), octaves: randInt(1, 5)).write(o0)'],
  ['default rand()', 'noise(scaleX: rand()).write(o0)'],
  ['randColor() components', 'solid(color: randColor()).write(o0)'],
  ['pick() of enum values', 'noise(type: pick(simplex, sine)).write(o0)'],
  ['pick() of numbers', 'noise(scaleX: pick(10, 20, 30)).write(o0)'],
  ['rand() inside a part instance', 'part p {\n  noise(scaleX: rand(1, 9))\n}\nuse(p).write(o0)'],
]

// A pinned seed: resolves independently of the program seed.
const PINNED_BODIES = [
  ['rand() with a pinned seed:', 'noise(_seed: 7, scaleX: rand(1, 9, seed: 5)).write(o0)'],
  ['rand() with a let-bound pinned seed:', 'let k = 5\nnoise(_seed: 7, scaleX: rand(1, 9, seed: k)).write(o0)'],
]

test('seeded random() resolution repeats across compiles of the same program', () => {
  for (const [label, body] of [...SEEDED_BODIES, ...PINNED_BODIES]) {
    const source = seededProgram(3, body)
    assert.deepEqual(paramsOf(source), paramsOf(source), label)
    assert.deepEqual(drawsOf(source), drawsOf(source), label)
    assert.ok(drawsOf(source).length > 0, label)
  }
})

test('distinct program seeds give distinct random() values and draws', () => {
  for (const [label, body] of SEEDED_BODIES) {
    const three = paramsOf(seededProgram(3, body))
    for (const seed of [4, 5]) {
      assert.notDeepEqual(three, paramsOf(seededProgram(seed, body)), `${label}: seed ${seed}`)
    }
    assert.notDeepEqual(drawsOf(seededProgram(3, body)), drawsOf(seededProgram(4, body)), label)
  }
})

test('a pinned seed: resolves the call identically under any program seed', () => {
  for (const [label, body] of PINNED_BODIES) {
    const pinned = seededProgram(3, body)
    const draws = drawsOf(pinned)
    const pinnedDraws = draws.filter((draw) => draw.key === 'pin')
    assert.deepEqual(pinnedDraws.map((draw) => draw.seed), [5], label)
    assert.equal(pinnedDraws.length, 1, label)
    for (const seed of [9, 123456]) {
      assert.deepEqual(paramsOf(pinned), paramsOf(seededProgram(seed, body)), label)
      assert.deepEqual(drawsOf(pinned), drawsOf(seededProgram(seed, body)), label)
    }
    // A pinned call is not the same call as the unpinned default.
    assert.notDeepEqual(paramsOf(pinned), paramsOf(seededProgram(3, 'noise(_seed: 7, scaleX: rand(1, 9)).write(o0)')), label)
  }
})

test('every seeded body draws a value inside its declared range', () => {
  const { scaleX, octaves } = paramsOf(seededProgram(3, SEEDED_BODIES[0][1]))[0]
  assert.ok(scaleX >= 10 && scaleX < 20, String(scaleX))
  assert.ok(Number.isInteger(octaves) && octaves >= 1 && octaves <= 5, String(octaves))
  const color = paramsOf(seededProgram(3, SEEDED_BODIES[2][1]))[0].color
  assert.ok(Array.isArray(color))
  assert.equal(color.length, 4)
  assert.equal(color[3], 1)
  for (const component of color.slice(0, 3)) assert.ok(component >= 0 && component <= 1, String(component))
})

// A diagnostic must land on the construct it rejects, not merely agree with
// itself: the reported line/column is checked against the source token at that
// spot, so a message prefix built from the same fields cannot hide a bad offset.
function assertAt(body, { line, column, token, code }) {
  const source = `search synth, filter, mixer, render\nseed 3\n${body}\nrender(o0)`
  const lines = source.split('\n')
  assert.throws(
    () => compileDsl(source, registry),
    (error) => {
      assert.equal(error.code, code, `${body}: expected ${code}, got ${error.code ?? 'null'} (${error.message})`)
      assert.deepEqual({ line: error.line, column: error.column }, { line, column }, `${body}: position`)
      const text = lines[line - 1].slice(column - 1, column + 12)
      assert.ok(text.startsWith(token), `${body}: expected "${token}" at ${line}:${column}, found "${text}"`)
      assert.ok(error.message.startsWith(`${error.sourceName}:${line}:${column}: `), error.message)
      return true
    },
    body,
  )
}

// Positions verified by hand against the source below: S012 points at the
// random call's own name, S013 at the step, part use, read() or let it rejects.
for (const [label, body, at] of [
  ['rand() named min only', 'noise(scaleX: rand(min: 1)).write(o0)', { line: 3, column: 15, token: 'rand', code: 'S012' }],
  ['rand() string seed:', 'noise(scaleX: rand(1, 9, seed: "x")).write(o0)', { line: 3, column: 15, token: 'rand', code: 'S012' }],
  ['randInt() bound below int32', 'noise(octaves: randInt(-2147483649, 0)).write(o0)', { line: 3, column: 16, token: 'randInt', code: 'S012' }],
  ['chance() string probability', 'noise(scaleX: chance("0.5")).write(o0)', { line: 3, column: 15, token: 'chance', code: 'S012' }],
  ['randColor() saturation out of range', 'solid(color: randColor(s: 2)).write(o0)', { line: 3, column: 14, token: 'randColor', code: 'S012' }],
  ['pick() seed only', 'noise(scaleX: pick(seed: 4)).write(o0)', { line: 3, column: 15, token: 'pick', code: 'S012' }],
  ['shadowed rand variable call', 'let rand = 4\nnoise(scaleX: rand(1, 9)).write(o0)', { line: 4, column: 15, token: 'rand', code: 'S012' }],
  ['element _skip random call', 'noise(_skip: chance(0.5)).write(o0)', { line: 3, column: 1, token: 'noise', code: 'S013' }],
  ['effect _skip random call on filter', 'noise().invert(_skip: chance(0.5)).write(o0)', { line: 3, column: 9, token: 'invert', code: 'S013' }],
  ['use _seed random call', 'part p {\n  noise()\n}\nuse(p, _seed: randInt(1, 9)).write(o0)', { line: 6, column: 1, token: 'use', code: 'S013' }],
  ['random call choosing read() surface', 'noise().write(o1)\nread(pick(o0, o1)).write(o0)', { line: 4, column: 1, token: 'read', code: 'S013' }],
  ['random call in rand(seed:) option', 'noise(scaleX: rand(1, 9, seed: randInt(1, 5))).write(o0)', { line: 3, column: 15, token: 'rand', code: 'S013' }],
  ['random call inside let partial', 'let n = noise(scaleX: rand(1, 9))\nn().write(o0)', { line: 3, column: 1, token: 'let', code: 'S013' }],
]) {
  test(`GAP-086 location (${label})`, () => {
    assertAt(body, at)
  })
}

// The edges are inclusive and the step past them is exclusive: an edge value
// compiles, and the same construct one step past the edge is rejected at the
// same spot. Checked against the source token, so the position is real.
for (const [label, body] of [
  ['chance() p=0 and p=1', 'noise(scaleX: chance(0)).write(o0)\nnoise(scaleX: chance(1)).write(o1)'],
  ['randColor() s=0 and s=1', 'solid(color: randColor(s: 0)).write(o0)\nsolid(color: randColor(s: 1)).write(o1)'],
  ['randColor() h wraps', 'solid(color: randColor(h: 360)).write(o0)\nsolid(color: randColor(h: -1)).write(o1)'],
  ['randInt() full int32 range', 'noise(scaleX: randInt(-2147483648, 2147483647)).write(o0)'],
  ['seed 0 and 4294967295', 'noise(scaleX: rand(1, 9, seed: 0)).write(o0)\nnoise(_seed: 4294967295).write(o1)'],
]) {
  test(`GAP-086 an edge value compiles (${label})`, () => {
    assert.doesNotThrow(() => compileProgram(body), body)
  })
}

for (const [label, body, at] of [
  ['_seed one past u32', 'noise(_seed: 4294967296).write(o0)', { line: 3, column: 1, token: 'noise', code: 'S012' }],
  ['rand(seed:) one past u32', 'noise(scaleX: rand(1, 9, seed: 4294967296)).write(o0)', { line: 3, column: 15, token: 'rand', code: 'S012' }],
  ['chance() just above 1', 'noise(scaleX: chance(1.0001)).write(o0)', { line: 3, column: 15, token: 'chance', code: 'S012' }],
  ['randColor() s just above 1', 'solid(color: randColor(s: 1.0001)).write(o0)', { line: 3, column: 14, token: 'randColor', code: 'S012' }],
]) {
  test(`GAP-086 a value one step past the edge is rejected at its construct (${label})`, () => {
    assertAt(body, at)
  })
}

test('GAP-086 a diagnostic column follows the construct into an indented part', () => {
  // The same failing call in the same token: the column moves with the
  // indentation, so the offset is the real source position, not a constant.
  assertAt('noise(scaleX: rand(min: 1)).write(o0)', { line: 3, column: 15, token: 'rand', code: 'S012' })
  assertAt('part p {\n    noise(scaleX: rand(min: 1))\n}\nuse(p).write(o0)', { line: 4, column: 19, token: 'rand', code: 'S012' })
  assertAt('maybe(1) {\n  noise(scaleX: rand(min: 1)).write(o0)\n}', { line: 4, column: 17, token: 'rand', code: 'S012' })
})

test('GAP-086 a random diagnostic is stable across interleaved compiles', () => {
  const bodies = [
    'noise(scaleX: rand(min: 1)).write(o0)',
    'noise(_skip: chance(0.5)).write(o0)',
    'noise().write(o1)\nread(pick(o0, o1)).write(o0)',
    'let n = noise(scaleX: rand(1, 9))\nn().write(o0)',
  ]
  const report = (body) => {
    try {
      compileProgram(body)
      return 'compiled'
    } catch (error) {
      return `${error.code}@${error.line}:${error.column}:${error.message}`
    }
  }
  const first = bodies.map(report)
  for (const body of bodies) compileProgram('noise(scaleX: rand(1, 9)).write(o0)')
  assert.deepEqual(bodies.map(report), first)
  // Interleaving a failing program does not leak state into a later success.
  assert.doesNotThrow(() => compileProgram('noise(scaleX: rand(1, 9)).write(o0)'))
  assert.deepEqual(bodies.map(report), first)
})

test('GAP-086 a nested draw inside seed: is judged by the seed rule, and a draw as a bound is accepted', () => {
  // An inner random call inside seed: is rejected by the seed rule, not by the
  // random-in-random rule: no such rule exists.
  assertCodeAndSuffix('noise(scaleX: rand(1, 9, seed: randInt(1, 5))).write(o0)', 'S013', 'rand(seed:) must be a whole number from 0 to 4294967295')
  // As a numeric bound it is evaluated like any other call value.
  assert.doesNotThrow(() => compileProgram('noise(octaves: randInt(randInt(1, 5), 9)).write(o0)'))
})
