// `_seed:` argument validation: S012 for a value that is not a whole number
// (float literals, arithmetic that leaves a fraction, non-finite results,
// let-bound identifiers, negatives), S013 for a random call, and clean
// compilation with deterministic enabling draws for the integer literals.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = await createDefaultRegistry()
const SEARCH = 'search synth, filter, mixer, render'

function compile(body, seed = 3) {
  return compileDsl(`${SEARCH}\nseed ${seed}\n${body}\nrender(o0)`, registry)
}

const steps = (compiled, chain = 0) => compiled.chains[chain].steps

function refusal(body, code, suffix) {
  assert.throws(
    () => compile(body),
    (error) => {
      assert.equal(error.code, code, `${body}: expected ${code}, got ${error.code ?? 'null'} (${error.message})`)
      assert.ok(error.message.endsWith(`: ${suffix}`), `${body}: expected suffix "${suffix}", got "${error.message}"`)
      return true
    },
    body,
  )
}

const WHOLE = '_seed must be a whole number from 0 to 4294967295'
const LITERAL_ONLY = 'A random call cannot set _seed: it must be a literal'
const PART = 'part p {\n  noise(scaleX: rand(10, 20))\n}\n'

test('S012: a float literal _seed is refused', () => {
  for (const body of [
    'noise(_seed: 1.5).write(o0)',
    'noise(_seed: .5).write(o0)',
    'noise(_seed: -1.5).write(o0)',
    'noise(_seed: 3.0000000001).write(o0)',
    'noise(_seed: 4294967295.5).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
})

test('S012: arithmetic that leaves a fraction is refused', () => {
  for (const body of [
    'noise(_seed: 5/2).write(o0)',
    'noise(_seed: 1/3).write(o0)',
    'noise(_seed: 10 - 10.5).write(o0)',
    'noise(_seed: 0.5 + 0.1).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
})

test('S012: a non-finite _seed is refused', () => {
  for (const body of [
    'noise(_seed: 1/0).write(o0)',
    'noise(_seed: (1 - 1)/0).write(o0)',
    'noise(_seed: (0/0)).write(o0)',
    'noise(_seed: Infinity).write(o0)',
    'noise(_seed: NaN).write(o0)',
    'noise(_seed: INFINITY).write(o0)',
    'noise(_seed: 4294967295 + 0.5).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
})

test('S012: a negative _seed is refused, and -0 is zero', () => {
  for (const body of [
    'noise(_seed: -1).write(o0)',
    'noise(_seed: 1 - 2).write(o0)',
    'noise(_seed: 0 - 4294967295).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
  assert.equal(steps(compile('noise(_seed: -0).write(o0)'))[0]._seed, 0)
  assert.equal(steps(compile('noise(_seed: 0 * -1).write(o0)'))[0]._seed, 0)
})

test('S012: a _seed above the u32 range is refused', () => {
  for (const body of [
    'noise(_seed: 4294967296).write(o0)',
    'noise(_seed: 4294967295 * 2).write(o0)',
    'noise(_seed: 10000000000).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
  assert.equal(steps(compile('noise(_seed: 4294967295).write(o0)'))[0]._seed, 4294967295)
})

test('S012: a let-bound identifier _seed is refused, integer or not', () => {
  for (const body of [
    'let s = 2\nnoise(_seed: s).write(o0)',
    'let s = 1.5\nnoise(_seed: s).write(o0)',
    'let noise = 5\nnoise(_seed: noise).write(o0)',
    'noise(_seed: s).write(o0)',
    'part q {\n  noise()\n}\nlet s = 2\nuse(q, _seed: s).write(o0)',
    'part p {\n  let t = 1.5\n  noise(_seed: t)\n}\nuse(p).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
})

test('S012: a non-numeric or non-scalar _seed is refused', () => {
  for (const body of [
    'noise(_seed: "9").write(o0)',
    'noise(_seed: true).write(o0)',
    'noise(_seed: [1, 2]).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
})

test('S012: an unknown call such as randFloat() is not a random call, so it is S012', () => {
  for (const body of [
    'noise(_seed: randFloat(0, 1)).write(o0)',
    'noise(_seed: randFloat()).write(o0)',
    'noise(_seed: randFloat(1)).write(o0)',
    'noise(_seed: randFloat(0, 1, 2)).write(o0)',
    'read(o0, _seed: randFloat(0, 1)).write(o1)',
    'part q {\n  noise()\n}\nuse(q, _seed: randFloat(0, 1)).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
})

test('S013: a random integer call _seed is refused as a non-literal', () => {
  for (const body of [
    'noise(_seed: randInt(1, 5)).write(o0)',
    'noise(_seed: pick(1, 2, 3)).write(o0)',
    'noise(_seed: rand(0, 1)).write(o0)',
    'noise(_seed: chance(0.5)).write(o0)',
    'noise(_seed: randColor()).write(o0)',
    'noise(_seed: choices(noise, scaleX)).write(o0)',
    'noise(_seed: pick(1.5, 2)).write(o0)',
    'noise(_seed: randInt(1, 5) + 1).write(o0)',
    'noise(_seed: -randInt(1, 5)).write(o0)',
    'noise(_seed: 1.5 + randInt(1, 5)).write(o0)',
    'noise(_seed: (rand(0, 1))).write(o0)',
    'noise(_seed: [1, rand(0, 1)]).write(o0)',
  ]) refusal(body, 'S013', LITERAL_ONLY)
})

test('S013: a random _seed on use() is refused as a non-literal', () => {
  for (const body of [
    `${PART}use(p, _seed: pick(1, 2)).write(o0)`,
    `${PART}use(p, _seed: randInt(1, 5)).write(o0)`,
    `${PART}use(p, _seed: rand(0, 1)).write(o0)`,
    `${PART}use(p, _seed: 2, _seed: randInt(1, 9)).write(o0)`,
    'part q {\n  noise()\n}\npart p {\n  use(q, _seed: randInt(1, 9))\n}\nuse(p).write(o0)',
  ]) refusal(body, 'S013', LITERAL_ONLY)
})

test('use(): a float, negative or out-of-range _seed is S012, not S013', () => {
  for (const body of [
    `${PART}use(p, _seed: 1.5).write(o0)`,
    `${PART}use(p, _seed: -1).write(o0)`,
    `${PART}use(p, _seed: 5/2).write(o0)`,
    `${PART}use(p, _seed: 4294967296).write(o0)`,
    `${PART}use(p, _seed: 1/0).write(o0)`,
  ]) refusal(body, 'S012', WHOLE)
})

test('only the last _seed: is read, so an earlier refused value is ignored', () => {
  assert.equal(steps(compile('noise(_seed: 1.5, _seed: 3).write(o0)'))[0]._seed, 3)
  assert.equal(steps(compile('noise(_seed: randInt(1, 9), _seed: 2).write(o0)'))[0]._seed, 2)
  refusal('noise(_seed: 3, _seed: 1.5).write(o0)', 'S012', WHOLE)
  refusal('noise(_seed: 3, _seed: randInt(1, 9)).write(o0)', 'S013', LITERAL_ONLY)
})

test('whole-number literals and constant arithmetic compile with the _seed kept', () => {
  for (const [body, seed] of [
    ['noise(_seed: 0).write(o0)', 0],
    ['noise(_seed: 9).write(o0)', 9],
    ['noise(_seed: 1.0).write(o0)', 1],
    ['noise(_seed: 007).write(o0)', 7],
    ['noise(_seed: 2 + 3).write(o0)', 5],
    ['noise(_seed: 5 * (2 - 1)).write(o0)', 5],
    ['noise(_seed: 3 * 1.5 - 0.5).write(o0)', 4],
    ['noise(_seed: 2.0 + 1).write(o0)', 3],
    ['noise(_seed: 0.5 + 0.5).write(o0)', 1],
  ]) {
    const [step] = steps(compile(body))
    assert.equal(step._seed, seed, body)
    assert.ok(Number.isInteger(step.params.seed) && step.params.seed >= 0 && step.params.seed <= 4294967295, body)
  }
  assert.deepEqual(steps(compile(`${PART}use(p, _seed: 0).write(o0)`)), steps(compile(`${PART}use(p, _seed: 0).write(o0)`)))
  assert.notDeepEqual(steps(compile(`${PART}use(p, _seed: 0).write(o0)`)), steps(compile(`${PART}use(p, _seed: 9).write(o0)`)))
})

test('an element _seed under a scope seed still draws deterministically', () => {
  const body = (seed) => `noise(_seed: ${seed}, scaleX: rand(10, 20), octaves: randInt(1, 5)).write(o0)`
  const a = steps(compile(body(9)))
  assert.deepEqual(a, steps(compile(body(9))))
  assert.notDeepEqual(a, steps(compile(body(0))))
  assert.notDeepEqual(a, steps(compile(body(1))))
  // The element's own seed pins the draw, so the seed directive cannot move it.
  assert.deepEqual(steps(compile(body(9), 3)), steps(compile(body(9), 5)))
  assert.equal(a[0]._seed, 9)
  assert.equal(steps(compile(body(0)))[0]._seed, 0)
})

test('a use() _seed pins the part draws, deterministically and apart from 0', () => {
  const body = (seed) => `${PART}use(p, _seed: ${seed}).write(o0)`
  const nine = steps(compile(body(9)))
  assert.deepEqual(nine, steps(compile(body(9))))
  assert.deepEqual(nine, steps(compile(body(9), 5)))
  assert.notDeepEqual(nine, steps(compile(body(0))))
  assert.notDeepEqual(nine, steps(compile(`${PART}use(p).write(o0)`)))
  assert.deepEqual(steps(compile(body(0))), steps(compile(body(0), 5)))
  assert.notDeepEqual(steps(compile(body(0))), steps(compile(`${PART}use(p).write(o0)`)))
})

test('S012: a _seed on a mid-chain element is validated the same way', () => {
  for (const body of [
    'noise().blur(_seed: 1.5).write(o0)',
    'noise().blur(_seed: -1).write(o0)',
    'noise().blur(_seed: 1/0).write(o0)',
    'noise().blur(_seed: s).write(o0)',
    'noise().blur(_seed: 2).invert(_seed: 1.5).write(o0)',
    'noise().blur(_seed: randInt(1, 5)).write(o0)',
    'noise().blur(_seed: 1.5 + rand(0, 1)).write(o0)',
  ]) refusal(body, body.includes('rand') ? 'S013' : 'S012', body.includes('rand') ? LITERAL_ONLY : WHOLE)
  // Whole-number element seeds stay on their own steps, in chain order.
  assert.deepEqual(
    steps(compile('noise().blur(_seed: 2).invert(_seed: 1.0).write(o0)')).map((step) => step._seed),
    [undefined, 2, 1, undefined],
  )
})

test('S012: a _seed inside a subchain body or on read3d is validated', () => {
  const SUB = 'noise().subchain(name: "s") { .blur(_seed: SEED) }.write(o0)'
  refusal(SUB.replace('SEED', '1.5'), 'S012', WHOLE)
  refusal(SUB.replace('SEED', '-1'), 'S012', WHOLE)
  refusal(SUB.replace('SEED', 's'), 'S012', WHOLE)
  refusal(SUB.replace('SEED', 'rand(0, 1)'), 'S013', LITERAL_ONLY)
  assert.equal(steps(compile(SUB.replace('SEED', '3'))).find((step) => step._seed !== undefined)._seed, 3)
  refusal('read3d(vol0, geo0, _seed: 1.5).write3d(vol0, geo0)', 'S012', WHOLE)
  refusal('read3d(vol0, geo0, _seed: randInt(1, 5)).write3d(vol0, geo0)', 'S013', LITERAL_ONLY)
})

test('S012: let-bound seeds are refused whatever the binding holds', () => {
  for (const body of [
    'let s = -1\nnoise(_seed: s).write(o0)',
    'let s = 1/0\nnoise(_seed: s).write(o0)',
    'let s = "9"\nnoise(_seed: s).write(o0)',
    'let s = true\nnoise(_seed: s).write(o0)',
    'let s = randInt(1, 5)\nnoise(_seed: s).write(o0)',
    'let a = 2\nlet b = a\nnoise(_seed: b).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
})

test('the u32 bounds are exact, including float spellings of a whole number', () => {
  assert.equal(steps(compile('noise(_seed: 4294967295).write(o0)'))[0]._seed, 4294967295)
  assert.equal(steps(compile('noise(_seed: 4294967295.0).write(o0)'))[0]._seed, 4294967295)
  assert.equal(steps(compile('noise(_seed: 2147483648).write(o0)'))[0]._seed, 2147483648)
  refusal('noise(_seed: 4294967296.0).write(o0)', 'S012', WHOLE)
  refusal('noise(_seed: 9007199254740993).write(o0)', 'S012', WHOLE)
  // float64 rounds these literals onto a whole number, so they are accepted.
  assert.equal(steps(compile('noise(_seed: 1.9999999999999999).write(o0)'))[0]._seed, 2)
  refusal('noise(_seed: 3.0000000000000004).write(o0)', 'S012', WHOLE)
  refusal('noise(_seed: 4294967295 - 0.5).write(o0)', 'S012', WHOLE)
  refusal('noise(_seed: 0.1 + 0.2).write(o0)', 'S012', WHOLE)
})

test('an integer _seed fixes every draw u, and a different seed moves them', () => {
  const draw = (body, seed = 3) => {
    const seen = []
    compileDsl(`${SEARCH}\nseed ${seed}\n${body}\nrender(o0)`, registry, { onDraw: (entry) => seen.push(`${entry.key}=${entry.u}`) })
    return seen
  }
  const body = (seed) => `noise(_seed: ${seed}, scaleX: rand(10, 20), octaves: randInt(1, 5)).write(o0)`
  const nine = draw(body(9))
  assert.ok(nine.length >= 2, 'expected the draws to be observed')
  assert.deepEqual(nine, draw(body(9)))
  assert.deepEqual(nine, draw(body(9), 5))
  assert.notDeepEqual(nine, draw(body(0)))
  assert.notDeepEqual(draw(body(0)), draw(body(1)))
})

test('S012: parentheses change nothing, and unary plus keeps a whole number', () => {
  for (const body of [
    'noise(_seed: (1.5)).write(o0)',
    'noise(_seed: ((1.5))).write(o0)',
    'noise(_seed: (2/4)).write(o0)',
    'noise(_seed: (randFloat(0, 1))).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
  for (const body of [
    `${PART}use(p, _seed: (1.5)).write(o0)`,
    `${PART}use(p, _seed: ((1/0))).write(o0)`,
    'noise().blur(_seed: (2/4)).write(o0)',
  ]) refusal(body, 'S012', WHOLE)
  for (const [body, seed] of [
    ['noise(_seed: (2)).write(o0)', 2],
    ['noise(_seed: ((4294967295))).write(o0)', 4294967295],
    ['noise(_seed: +2).write(o0)', 2],
    ['noise(_seed: -(-3)).write(o0)', 3],
    ['noise(_seed: 3 - 3).write(o0)', 0],
    ['noise(_seed: 2 * 3 + 1).write(o0)', 7],
    ['noise(_seed: 4294967295 * 1).write(o0)', 4294967295],
  ]) assert.equal(steps(compile(body))[0]._seed, seed, body)
})

test('S012: an unknown non-random call is not folded, on an element or on use()', () => {
  for (const body of [
    'noise(_seed: clamp(1, 0, 2)).write(o0)',
    'noise(_seed: max(2, 1)).write(o0)',
    'noise(_seed: abs(-2)).write(o0)',
    'noise(_seed: floor(1.5)).write(o0)',
    `${PART}use(p, _seed: round(2)).write(o0)`,
  ]) refusal(body, 'S012', WHOLE)
})

test('use(): a whole _seed spelled as a float pins the same draws as its integer', () => {
  const flat = (seed) => JSON.parse(JSON.stringify(
    steps(compile(`${PART}use(p, _seed: ${seed}).write(o0)`)),
    (key, value) => (key === 'definition' || key === 'loc' ? undefined : value),
  ))
  assert.ok(flat(9).length >= 2, 'expected the part steps to be present')
  assert.deepEqual(flat('0.0'), flat(0))
  assert.deepEqual(flat('9.0'), flat(9))
  assert.deepEqual(flat('9.00'), flat(9))
  assert.deepEqual(flat(9), flat(9), 'the same use() _seed must compile the same twice')
  assert.notDeepEqual(flat('9.0'), flat(0))
  assert.notDeepEqual(flat('0.0'), flat('9.00'))
})

test('the same _seed renders the same pixels, and 0 and 9 render apart', () => {
  const render = (body) => {
    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
    return Buffer.from(renderer.render(`${SEARCH}\nseed 3\n${body}\nrender(o0)`, { width: 16, height: 16, time: 0, seed: 1 }).toRgba8())
  }
  const body = (seed) => `noise(_seed: ${seed}, scaleX: rand(10, 20), speed: 0).write(o0)`
  const zero = render(body(0))
  const nine = render(body(9))
  assert.deepEqual(zero, render(body(0)))
  assert.notDeepEqual(zero, nine)
  assert.notDeepEqual(render(`${PART}use(p, _seed: 0).write(o0)`), render(`${PART}use(p, _seed: 9).write(o0)`))
})
