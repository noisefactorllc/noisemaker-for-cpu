// Seeded draws agree with upstream. test/fixtures/seeded-agreement.json holds,
// for each program, every draw upstream made (seed, key and uint32) and the
// values of the parameters a random call or an inherited seed set. It is
// recorded by scripts/upstream/seeded-agreement/record.mjs from an upstream
// checkout on the 2.x line, at the commit the fixture names.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/seeded-agreement.json', import.meta.url), 'utf8'))
const registry = await createDefaultRegistry()

// The effect elements of a compiled program in upstream's plan order: an
// effect passed as a value comes before the element that takes it.
function elements(compiled) {
  const out = []
  const visit = (steps) => {
    for (const step of steps) {
      for (const inline of step.inlineChains ?? []) visit(inline.chain.steps)
      if (step.kind === 'effect') out.push(step)
    }
  }
  for (const chain of compiled.chains) visit(chain.steps)
  return out
}

function comparable(value) {
  if (value?.type === 'Oscillator') {
    const { oscType, min, max, speed, offset, seed } = value
    return { type: 'Oscillator', oscType, min, max, speed, offset, seed }
  }
  return value
}

const order = (draws) => [...draws].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.seed - b.seed || a.u - b.u))

test('the fixture comes from the 2.x line and covers programs', () => {
  assert.equal(fixture.branch, '2.x')
  assert.match(fixture.commit, /^[0-9a-f]{40}$/)
  assert.ok(fixture.programs.length > 0)
})

for (const program of fixture.programs) {
  test(`${program.name}: every draw and drawn value matches upstream`, () => {
    const draws = []
    const compiled = compileDsl(program.dsl, registry, { onDraw: (draw) => draws.push(draw) })
    assert.deepEqual(order(draws), order(program.draws))
    // A program with control flow compiles and draws but is not rendered, as
    // upstream's runtime does not execute it: its draws are the agreement.
    if (compiled.controlFlow.length) return
    const steps = elements(compiled)
    assert.deepEqual(steps.map((step) => `${step.definition.namespace}.${step.definition.func}`), program.elements.map((element) => element.op))
    program.elements.forEach((element, index) => {
      for (const [name, value] of Object.entries(element.values)) {
        // A chosen effect is a texture: upstream names a temporary, the port a surface.
        if (value?.kind === 'temp') assert.equal(steps[index].params[name]?.kind, 'surface', `${element.op} #${index} ${name}`)
        else assert.deepEqual(comparable(steps[index].params[name]), value, `${element.op} #${index} ${name}`)
      }
    })
  })
}

// --- Edge cases that the fixture programs cannot express -------------------
//
// The programs above pin what upstream recorded. These cover the boundaries
// around that agreement: the seed range and its refusals, the unseeded default,
// call-level `seed:` pins, and the refusals a malformed random call raises.

const { drawU32, pinSeed, PIN_KEY, randIntFrom, randFrom, chanceFrom, pickIndex, randColorFrom, mix32, unmix32 } = await import('../src/dsl/draws.js')

function collect(dsl) {
  const draws = []
  const compiled = compileDsl(dsl, registry, { onDraw: (draw) => draws.push(draw) })
  return { draws, compiled }
}

function refusal(dsl) {
  try {
    compileDsl(dsl, registry, { onDraw: () => {} })
  } catch (error) {
    return error
  }
  return undefined
}

test('every recorded draw is the uint32 its own seed and key produce', () => {
  // The fixture is only an agreement if it is self-consistent; a key or seed
  // edited on one side alone would otherwise pass by matching itself.
  let checked = 0
  for (const program of fixture.programs) {
    for (const draw of program.draws) {
      assert.ok(Number.isInteger(draw.seed) && draw.seed >= 0 && draw.seed <= 4294967295, `${program.name} seed ${draw.seed}`)
      assert.equal(typeof draw.key, 'string', `${program.name} key`)
      assert.notEqual(draw.key, '', `${program.name}: empty key`)
      assert.equal(drawU32(draw.seed, draw.key), draw.u, `${program.name} ${draw.key} @${draw.seed}`)
      // A call-level `seed:` reaches its value through the pin key, whose
      // inverse must return the seed the program wrote.
      if (draw.key === PIN_KEY) assert.equal(pinSeed(draw.u), draw.seed, `${program.name} pin @${draw.seed}`)
      checked += 1
    }
  }
  assert.ok(checked > 0)
})

test('the seed directive accepts exactly 0 .. 4294967295 and refuses the edges', () => {
  for (const seed of [0, 4294967295]) {
    assert.doesNotThrow(() => compileDsl(`search synth\nseed ${seed}\nnoise().write(o0)`, registry, {}), `seed ${seed}`)
  }
  const cases = [
    ['4294967296', 'The seed must be a whole number from 0 to 4294967295', '2:6'],
    ['-1', 'The seed must be a whole number from 0 to 4294967295', '2:6'],
    ['1.5', 'The seed must be a whole number from 0 to 4294967295', '2:6'],
    // A decimal literal has no hexadecimal or exponent form.
    ['0x10', "Unexpected token 'x10' in seed directive", '2:7'],
    ['1e3', "Unexpected token 'e3' in seed directive", '2:7'],
  ]
  for (const [written, message, loc] of cases) {
    const error = refusal(`search synth\nseed ${written}\nnoise().write(o0)`)
    assert.ok(error, `seed ${written} should be refused`)
    assert.equal(error.code, 'P011', `seed ${written}: ${error.message}`)
    assert.equal(error.message, `<dsl>:${loc}: ${message}`, `seed ${written}`)
  }
})

test('a program without a seed directive draws exactly as seed 0', () => {
  const body = 'noise(scaleX: rand(1, 9), seed: randInt(1, 5)).write(o0)\nrender(o0)'
  const implicit = collect(`search synth\n${body}`)
  const explicit = collect(`search synth\nseed 0\n${body}`)
  assert.ok(implicit.draws.length > 0)
  assert.deepEqual(implicit.draws, explicit.draws)
  assert.deepEqual(implicit.draws.map((draw) => draw.seed), implicit.draws.map(() => 0))
})

test('a call-level seed: pin is independent of the program seed and shared by value', () => {
  const pinned = (seed) => collect(`search synth\nseed ${seed}\nnoise(scaleX: rand(1, 9, seed: 7), scaleY: rand(1, 9, seed: 7)).write(o0)`)
  const one = pinned(1)
  const other = pinned(99)
  // rand(1, 9, seed: 7) samples the pinned draw over the closed interval [1, 9].
  const pinnedValue = 8.532272338867188
  // The same pin seed yields the same value under any program seed ...
  assert.ok(one.draws.some((draw) => draw.key === PIN_KEY && draw.seed === 7))
  assert.deepEqual(one.draws.filter((draw) => draw.key === PIN_KEY), other.draws.filter((draw) => draw.key === PIN_KEY))
  const params = (compiled) => compiled.chains[0].steps.filter((step) => step.kind === 'effect')[0].params
  assert.equal(params(one.compiled).scaleX, params(other.compiled).scaleX)
  assert.equal(params(one.compiled).scaleX, params(one.compiled).scaleY)
  // The pinned value is the closed interval [1, 9] sampled from drawU32(7, 'pin').
  assert.equal(params(one.compiled).scaleX, pinnedValue)
  assert.equal(params(other.compiled).scaleX, pinnedValue)
  // The pin value is the same closed-interval sample for every program seed.
  assert.equal(params(one.compiled).scaleX, randFrom(drawU32(7, PIN_KEY), 1, 9))
  // ... while an unpinned draw in the same call still follows the program seed.
  const unpinned = (seed) => collect(`search synth\nseed ${seed}\nnoise(scaleX: rand(1, 9, seed: 7), scaleY: rand(1, 9)).write(o0)`)
  assert.notEqual(params(unpinned(1).compiled).scaleY, params(unpinned(99).compiled).scaleY)
  assert.ok(unpinned(1).draws.some((draw) => /\/scaleY$/.test(draw.key) && draw.seed === 1))
  assert.ok(unpinned(99).draws.some((draw) => /\/scaleY$/.test(draw.key) && draw.seed === 99))
})

test('the random-call boundaries: max pin seed, degenerate and swapped ranges', () => {
  // 4294967295 is a valid pin seed even though it is out of a `seed:` parameter's
  // |value| < 16777216 range, because a pin is not a parameter value.
  const max = collect('search synth\nnoise(octaves: rand(seed: 4294967295)).write(o0)')
  assert.deepEqual(max.draws, [{ seed: 4294967295, key: PIN_KEY, u: 1547001661 }])

  const octaves = (dsl) => collect(dsl).compiled.chains[0].steps.filter((step) => step.kind === 'effect')[0].params.octaves
  assert.equal(octaves('search synth\nnoise(octaves: randInt(4, 2)).write(o0)'), octaves('search synth\nnoise(octaves: randInt(2, 4)).write(o0)'))
  assert.equal(octaves('search synth\nnoise(octaves: randInt(5, 5)).write(o0)'), 5)
  assert.equal(randIntFrom(1792587922, 4, 2), randIntFrom(1792587922, 2, 4))
  // rand() keeps reversed bounds between them rather than mirroring randInt()'s order swap.
  const scaleX = (dsl) => collect(dsl).compiled.chains[0].steps.filter((step) => step.kind === 'effect')[0].params.scaleX
  const reversed = scaleX('search synth\nnoise(scaleX: rand(9, 1)).write(o0)')
  assert.ok(reversed >= 1 && reversed <= 9, `rand(9, 1) = ${reversed}`)
  assert.notEqual(reversed, scaleX('search synth\nnoise(scaleX: rand(1, 9)).write(o0)'))
})

test('a malformed random call is refused with S012 and draws nothing of its own', () => {
  const cases = [
    ['rand(1)', 'rand(min, max) requires both bounds or neither', 'S012'],
    ['randInt(1)', 'randInt(min, max) requires exactly 2 arguments', 'S012'],
    ['randInt(0, 1, 3)', 'randInt() takes at most 2 arguments', 'S012'],
    ['pick()', 'pick() needs at least one value', 'S012'],
    ['chance([1])', 'chance(p) requires a numeric argument', 'S012'],
    ['rand(seed: 1.5)', 'rand(seed:) must be a whole number from 0 to 4294967295', 'S012'],
    ['rand(seed: -1)', 'rand(seed:) must be a whole number from 0 to 4294967295', 'S012'],
    ['rand(seed: 4294967296)', 'rand(seed:) must be a whole number from 0 to 4294967295', 'S012'],
    // A written random call cannot supply a pin: the written call is refused first.
    ['rand(seed: rand())', 'rand(seed:) must be a whole number from 0 to 4294967295', 'S013'],
  ]
  for (const [call, message, code] of cases) {
    const draws = []
    let thrown
    try {
      compileDsl(`search synth\nnoise(octaves: ${call}).write(o0)`, registry, { onDraw: (draw) => draws.push(draw) })
    } catch (error) {
      thrown = error
    }
    assert.ok(thrown, `${call} should be refused`)
    assert.equal(thrown.code, code, `${call}: ${thrown.message}`)
    assert.equal(thrown.message, `<dsl>:2:16: ${message}`, call)
    // Only the parameter's own scope draw may escape; a refused pin never does.
    assert.deepEqual(draws.filter((draw) => draw.key === PIN_KEY), [], call)
  }
})

test('the uint32 boundaries: the mixer is a bijection and draws stay under 1', () => {
  for (const x of [0, 1, 2147483647, 2147483648, 4294967295]) assert.equal(unmix32(mix32(x)), x, `mix32 round trip @${x}`)
  // rand() takes the top 24 bits, so the largest draw is 1 - 2^-24, never 1.
  assert.equal(randFrom(4294967295), 16777215 / 16777216)
  assert.ok(randFrom(4294967295) < 1)
  assert.equal(randFrom(0), 0)
  // A draw of 4294967295 exceeds every chance threshold below 1 and meets p = 1.
  assert.equal(chanceFrom(4294967295, 1), true)
  assert.equal(chanceFrom(0, 0), false)
  assert.equal(chanceFrom(4294967294, 1), true)
  // A one-item pick takes its only item whatever the draw.
  assert.equal(pickIndex(0, 1), 0)
  assert.equal(pickIndex(4294967295, 1), 0)
})

test('randInt over the whole int32 range does not wrap', () => {
  // The range is 2^32, which stays exact in f64: the endpoints map exactly.
  assert.equal(randIntFrom(0, -2147483648, 2147483647), -2147483648)
  assert.equal(randIntFrom(4294967295, -2147483648, 2147483647), 2147483647)
  assert.equal(randIntFrom(2147483648, -2147483648, 2147483647), 0)
  // A bound one past int32 is refused rather than silently narrowed.
  for (const call of ['randInt(-2147483649, 0)', 'randInt(0, 2147483648)']) {
    const error = refusal(`search synth\nnoise(octaves: ${call}).write(o0)`)
    assert.ok(error, call)
    assert.equal(error.code, 'S012', call)
    assert.match(error.message, /randInt\(min, max\) bounds must be from -2147483648 to 2147483647, got (min|max)/, call)
  }
})

test('randColor wraps h and rejects s and v outside 0 .. 1', () => {
  // h is a hue fraction: 1.25 and 0.25 name the same color, as does -0.75.
  const at = (h) => randColorFrom(4294967295, { h })
  assert.equal(at(1.25), at(0.25))
  assert.equal(at(-0.75), at(0.25))
  const cases = [
    ['randColor(s: 2)', 'randColor(): s must be between 0 and 1'],
    ['randColor(h: 1, v: -0.5)', 'randColor(): v must be between 0 and 1'],
  ]
  for (const [call, message] of cases) {
    const error = refusal(`search synth\nnoise(octaves: ${call}).write(o0)`)
    assert.ok(error, call)
    assert.equal(error.code, 'S012', call)
    assert.equal(error.message, `<dsl>:2:16: ${message}`, call)
  }
  // chance(p) outside 0 .. 1 is refused, not clamped.
  const error = refusal('search synth\nnoise(octaves: chance(1.5)).write(o0)')
  assert.ok(error)
  assert.equal(error.code, 'S012')
  assert.equal(error.message, '<dsl>:2:16: chance(p): the probability must be between 0 and 1')
})

test('a seed: parameter is an exact integer below 16777216', () => {
  const error = refusal('search synth\nnoise(seed: 16777216).write(o0)')
  assert.ok(error)
  assert.equal(error.code, 'S016')
  assert.equal(error.message, "<dsl>:2:13: Integer parameter 'seed' in noise() must round to an exact integer within |value| < 16777216 (got 16777216)")
})
