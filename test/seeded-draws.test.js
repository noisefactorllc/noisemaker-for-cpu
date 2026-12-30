// The draw library against upstream's golden vectors. The copy in
// test/fixtures/seeded-draws.json is byte-identical to upstream's file at the
// commit that test/fixtures/seeded-draws.source.json records.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import {
  PIN_KEY, chanceFrom, colorComponentDraw, drawU32, fnv1a32, joinKey, mix32, pathSegment, pickIndex,
  pinSeed, randColorFrom, randFrom, randIntFrom, unmix32,
} from '../src/dsl/draws.js'

const fixture = new URL('./fixtures/seeded-draws.json', import.meta.url)
const bytes = readFileSync(fixture)
const vectors = JSON.parse(bytes)
const source = JSON.parse(readFileSync(new URL('./fixtures/seeded-draws.source.json', import.meta.url), 'utf8'))

const MASK32 = 0xFFFFFFFFn
const utf8 = new TextEncoder()

// Standalone BigInt reference implementation matching upstream 8eab1450 so
// defects shared between src/dsl/draws.js and seeded-draws.json fail the test.
const big = {
  mix32(x) {
    let z = (BigInt(x) + 0x9E3779B9n) & MASK32
    z = ((z ^ (z >> 16n)) * 0x21F0AAADn) & MASK32
    z = ((z ^ (z >> 15n)) * 0x735A2D97n) & MASK32
    return Number((z ^ (z >> 15n)) & MASK32)
  },
  fnv1a32(text) {
    let h = 0x811C9DC5n
    for (const byte of utf8.encode(text)) {
      h = ((h ^ BigInt(byte)) * 0x01000193n) & MASK32
    }
    return Number(h)
  },
  draw(seed, key) {
    return big.mix32(Number(BigInt(big.mix32(seed)) ^ BigInt(big.fnv1a32(key))))
  },
  randInt(u, min, max) {
    const lo = BigInt(Math.min(min, max))
    const hi = BigInt(Math.max(min, max))
    return Number(lo + (BigInt(u) % (hi - lo + 1n)))
  },
  fraction(u) {
    return Number(BigInt(u) >> 8n) / 2 ** 24
  },
  rand(u, min, max) {
    const f = big.fraction(u)
    const d = max - min
    const m = f * d
    return min + m
  },
  chance(u, p) {
    const view = new DataView(new ArrayBuffer(8))
    view.setFloat64(0, p)
    const bits = view.getBigUint64(0)
    const exponent = Number((bits >> 52n) & 0x7FFn)
    const fraction = bits & ((1n << 52n) - 1n)
    if (exponent === 0 && fraction === 0n) return false
    const significand = exponent === 0 ? fraction : (1n << 52n) | fraction
    const shift = exponent - 1075 + 32
    const threshold = shift >= 0 ? significand << BigInt(shift) : significand >> BigInt(-shift)
    return BigInt(u) < threshold
  },
  colorComponent(u, name) {
    return big.mix32(Number(BigInt(u) ^ BigInt(big.fnv1a32(name))))
  },
  randColor(u, given = {}) {
    const h = given.h !== undefined ? given.h : big.fraction(big.colorComponent(u, 'h'))
    const s = given.s !== undefined ? given.s : big.fraction(big.colorComponent(u, 's'))
    const v = given.v !== undefined ? given.v : big.fraction(big.colorComponent(u, 'v'))
    const hw = h - Math.floor(h)
    const channel = (n) => {
      let k = n + 6 * hw
      if (k >= 6) k -= 6
      const m = Math.max(0, Math.min(k, 4 - k, 1))
      const c = v - (v * s) * m
      const byte = Math.min(255, Math.max(0, Math.floor(255 * c + 0.5)))
      return byte.toString(16).padStart(2, '0')
    }
    return `#${channel(5)}${channel(3)}${channel(1)}`
  },
  joinKey(segments) {
    let joined = ''
    for (const segment of segments) {
      if (segment === undefined || segment === null || segment === '') continue
      joined = joined === '' ? segment : `${joined}/${segment}`
    }
    return joined
  },
}

const fromJson = (value) => {
  if (value === 'NaN') return NaN
  if (value === 'Infinity') return Infinity
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, fromJson(item)]))
  }
  return value
}
const calls = { drawU32, randInt: randIntFrom, rand: randFrom, pick: pickIndex, chance: chanceFrom, randColor: randColorFrom }
const errorTypes = { RangeError, TypeError }

test('the golden vectors are the upstream file the source record names', () => {
  assert.equal(createHash('sha256').update(bytes).digest('hex'), source.sha256)
  assert.match(source.commit, /^[0-9a-f]{40}$/)
  assert.equal(source.branch, '2.x')
  assert.equal(vectors.format, 1)
})

test('mix32, unmix32 and fnv1a32 match every vector and standalone reference', () => {
  for (const entry of vectors.mix32) {
    assert.equal(mix32(entry.x), entry.mix32, `mix32(${entry.x})`)
    assert.equal(big.mix32(entry.x), entry.mix32, `reference mix32(${entry.x})`)
    assert.equal(unmix32(entry.x), entry.unmix32, `unmix32(${entry.x})`)
    assert.ok(Number.isInteger(entry.unmix32) && entry.unmix32 >= 0 && entry.unmix32 <= 0xFFFFFFFF, `reference unmix32 uint32(${entry.x})`)
    assert.equal(big.mix32(entry.unmix32), entry.x, `reference mix32(unmix32(${entry.x}))`)
    assert.equal(mix32(entry.unmix32), entry.x, `mix32(unmix32(${entry.x}))`)
    assert.equal(unmix32(mix32(entry.x)), entry.x)
  }
  for (const entry of vectors.fnv1a32) {
    assert.equal(fnv1a32(entry.text), entry.fnv1a32, JSON.stringify(entry.text))
    assert.equal(big.fnv1a32(entry.text), entry.fnv1a32, `reference fnv1a32(${JSON.stringify(entry.text)})`)
  }
})

test('drawU32 and pinSeed match every vector and standalone reference', () => {
  assert.equal(PIN_KEY, 'pin')
  for (const entry of vectors.draws) {
    assert.equal(drawU32(entry.seed, entry.key), entry.u, `${entry.seed} ${entry.key}`)
    assert.equal(big.draw(entry.seed, entry.key), entry.u, `reference ${entry.seed} ${entry.key}`)
  }
  for (const entry of vectors.pin) {
    assert.equal(pinSeed(entry.u), entry.seed, `pin ${entry.u}`)
    assert.equal(drawU32(entry.seed, PIN_KEY), entry.u)
    assert.equal(big.draw(entry.seed, PIN_KEY), entry.u)
    assert.equal(big.draw(entry.seed, 'pin'), entry.u, `reference pin ${entry.u}`)
  }
})

test('the mappings match every vector and standalone reference', () => {
  for (const entry of vectors.randInt) {
    assert.equal(randIntFrom(entry.u, entry.min, entry.max), entry.value, JSON.stringify(entry))
    assert.equal(big.randInt(entry.u, entry.min, entry.max), entry.value, `reference ${JSON.stringify(entry)}`)
  }
  for (const entry of vectors.rand) {
    assert.equal(randFrom(entry.u, entry.min, entry.max), entry.value, JSON.stringify(entry))
    assert.equal(big.rand(entry.u, entry.min, entry.max), entry.value, `reference ${JSON.stringify(entry)}`)
  }
  for (const entry of vectors.pick) assert.equal(pickIndex(entry.u, entry.length), entry.index, JSON.stringify(entry))
  for (const entry of vectors.chance) {
    assert.equal(chanceFrom(entry.u, entry.p), entry.value, JSON.stringify(entry))
    assert.equal(big.chance(entry.u, entry.p), entry.value, `reference ${JSON.stringify(entry)}`)
  }
  for (const entry of vectors.randColor) {
    for (const [name, u] of Object.entries(entry.components)) {
      const expected = big.colorComponent(entry.u, name)
      assert.equal(colorComponentDraw(entry.u, name), expected, `${entry.u} ${name}`)
      assert.equal(u, expected)
    }
    assert.equal(randColorFrom(entry.u, entry.given), entry.value, JSON.stringify(entry))
    assert.equal(big.randColor(entry.u, entry.given), entry.value, `reference ${JSON.stringify(entry)}`)
  }
})

test('keys join their segments as the vectors and standalone reference do', () => {
  for (const entry of vectors.keys) {
    assert.equal(joinKey(...entry.segments), entry.key, JSON.stringify(entry.segments))
    assert.equal(big.joinKey(entry.segments), entry.key, `reference ${JSON.stringify(entry.segments)}`)
  }
})

test('a vector draws each random component at its own component key', () => {
  assert.ok(vectors.vector.length > 0)
  for (const { seed, key, components } of vectors.vector) {
    for (const component of components) {
      if ('literal' in component) continue
      assert.equal(joinKey(key, `c${component.index}`), component.key)
      assert.equal(big.joinKey([key, `c${component.index}`]), component.key, `reference key ${component.key}`)
      const u = drawU32(seed, component.key)
      const referenceU = big.draw(seed, component.key)
      assert.equal(u, component.u, component.key)
      assert.equal(referenceU, component.u, `reference ${component.key}`)
      const value = component.call === 'rand'
        ? randFrom(u, component.min, component.max)
        : randIntFrom(u, component.min, component.max)
      assert.equal(value, component.value, component.key)
      const referenceValue = component.call === 'rand'
        ? big.rand(referenceU, component.min, component.max)
        : big.randInt(referenceU, component.min, component.max)
      assert.equal(referenceValue, component.value, `reference value ${component.key}`)
    }
  }
})

test('invalid arguments throw the golden-vector errors', () => {
  assert.ok(vectors.errors.length > 0)
  for (const { call, args, error } of vectors.errors) {
    assert.ok(calls[call], `known call: ${call}`)
    assert.ok(errorTypes[error], `known error: ${error}`)
    assert.throws(() => calls[call](...args.map(fromJson)), errorTypes[error], `${call}(${JSON.stringify(args)})`)
  }
})

// The vectors hold values, not messages, so the contract's wording and its
// diagnostic location (the caller-supplied `what`) are pinned here.
test('the rejection messages and the caller-supplied name are the contract', () => {
  for (const [call, args, pattern] of [
    ['drawU32', [-1, 'k'], /seed must be an integer from 0 to 4294967295, got -1$/],
    ['drawU32', [4294967296, 'k'], /seed must be an integer from 0 to 4294967295, got 4294967296$/],
    ['drawU32', [1.5, 'k'], /seed must be an integer from 0 to 4294967295, got 1.5$/],
    ['drawU32', [1, 7], /a draw key must be a string$/],
    ['randInt', [0, 1.5, 3], /randInt\(min, max\) requires whole-number bounds, got min 1.5$/],
    ['randInt', [0, -2147483649, 3], /randInt\(min, max\) bounds must be from -2147483648 to 2147483647, got min -2147483649$/],
    ['randInt', [0, 0, 2147483648], /randInt\(min, max\) bounds must be from -2147483648 to 2147483647, got max 2147483648$/],
    ['pick', [0, 0], /pick needs at least one value$/],
    ['chance', [0, -0.1], /chance\(p\): the probability must be between 0 and 1$/],
    ['rand', [0, 0, 'Infinity'], /rand\(min, max\) requires numeric arguments$/],
    ['randColor', [0, { s: 1.5 }], /randColor\(\): s must be between 0 and 1$/],
    ['randColor', [0, { v: -0.1 }], /randColor\(\): v must be between 0 and 1$/],
    ['randColor', [0, { h: 'NaN' }], /randColor\(\): h must be a number$/],
  ]) {
    assert.throws(() => calls[call](...args.map(fromJson)), pattern, `${call}(${JSON.stringify(args)})`)
  }
  // `what` is the third argument and reaches both rejection branches, so a
  // per-call label survives into diagnostics instead of being hard-coded.
  assert.throws(() => chanceFrom(0, 1.5, 'maybe(p)'), /maybe\(p\): the probability must be between 0 and 1$/)
  assert.throws(() => chanceFrom(0, NaN, 'maybe(p)'), /maybe\(p\) requires a numeric probability$/)
  assert.throws(() => chanceFrom(0, 1.5), /chance\(p\): the probability must be between 0 and 1$/)
})

test('chance is an exact threshold at every power-of-two boundary', () => {
  // floor(p * 2^32) is exact and may reach 2^32, so p = 0 and p = 1 are the two
  // ends where a uint32 comparison would break; 2^-32 is the smallest step that
  // admits u = 0 and 2^-33 admits nothing.
  assert.equal(chanceFrom(0, 0), false)
  assert.equal(chanceFrom(4294967295, 0), false)
  assert.equal(chanceFrom(0, 2 ** -33), false)
  assert.equal(chanceFrom(0, 2 ** -32), true)
  assert.equal(chanceFrom(1, 2 ** -32), false)
  assert.equal(chanceFrom(4294967295, 1), true)
  assert.equal(big.chance(4294967295, 1), true)
  for (const p of [0, 5e-324, 2 ** -32, 0.5, 1 - 2 ** -53, 1]) {
    for (const u of [0, 1, 2147483647, 2147483648, 4294967295]) {
      assert.equal(chanceFrom(u, p), big.chance(u, p), `chance(${u}, ${p})`)
      assert.equal(chanceFrom(u, p), u < Math.floor(p * 4294967296), `threshold ${u} ${p}`)
    }
  }
})

test('pinSeed inverts drawU32 at the uint32 ends and for samples', () => {
  for (const u of [0, 1, 0x7FFFFFFF, 0x80000000, 0xFFFFFFFF]) {
    const seed = pinSeed(u)
    assert.ok(Number.isInteger(seed) && seed >= 0 && seed <= 0xFFFFFFFF, `pin seed uint32 ${u}`)
    assert.equal(drawU32(seed, PIN_KEY), u, `round trip ${u}`)
    assert.equal(big.draw(seed, PIN_KEY), u, `reference round trip ${u}`)
  }
  for (let index = 0; index < 64; index += 1) {
    const u = mix32(index * 0x9E3779B1)
    assert.equal(drawU32(pinSeed(u), PIN_KEY), u, `sampled round trip ${u}`)
  }
})

test('randColor wraps any given hue into one turn and rejects a non-finite one', () => {
  const u = 12345
  for (const h of [0.25, 1.25, 2.25, -0.75, 1e9 + 0.25]) {
    assert.equal(randColorFrom(u, { h, s: 1, v: 1 }), randColorFrom(u, { h: 0.25, s: 1, v: 1 }), `wrap ${h}`)
  }
  assert.equal(randColorFrom(u), randColorFrom(u, {}), 'an empty call and an empty object draw alike')
  for (const h of [Infinity, -Infinity, NaN]) {
    assert.throws(() => randColorFrom(u, { h }), /randColor\(\): h must be a number/, `h ${h}`)
  }
  // s and v are drawn, not wrapped: an out-of-range supplied component is an error
  assert.throws(() => randColorFrom(u, { s: 1.0000000000000002 }), /s must be between 0 and 1/)
})

test('joinKey leaves out every empty segment and keeps a zero segment', () => {
  assert.equal(joinKey(), '')
  assert.equal(joinKey('', null, undefined), '')
  assert.equal(joinKey('', null, 'a', '', undefined, 'b'), 'a/b')
  assert.equal(joinKey('a', null, 'b'), 'a/b')
  // a numeric zero is a segment; only undefined, null and '' are dropped
  assert.equal(joinKey(0, 'a'), '0/a')
  assert.equal(big.joinKey([0, 'a']), '0/a', 'reference zero segment')
  // the segment constructors are the only source of key shapes, and the
  // fixtures' keys use exactly these prefixes
  assert.deepEqual(
    [pathSegment.named('min'), pathSegment.arg(2), pathSegment.component(1), pathSegment.operand(0)],
    ['k:min', 'a2', 'c1', 'o0'],
  )
  assert.ok(Object.isFrozen(pathSegment))
  assert.equal(joinKey('use@use_1', pathSegment.arg(1), pathSegment.component(0)), 'use@use_1/a1/c0')
  // the vectors cover lengths 1..56 only, so the vector count itself must be
  // a plain index; a fractional or non-finite length is rejected at the source
  for (const length of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => pickIndex(0, length), /pick needs at least one value/, `length ${length}`)
  }
})
