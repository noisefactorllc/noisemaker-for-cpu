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
