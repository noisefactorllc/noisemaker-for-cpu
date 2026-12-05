// The draw library against upstream's golden vectors. The copy in
// test/fixtures/seeded-draws.json is byte-identical to upstream's file at the
// commit that test/fixtures/seeded-draws.source.json records.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import {
  PIN_KEY, chanceFrom, colorComponentDraw, drawU32, fnv1a32, joinKey, mix32, pickIndex, pinSeed,
  randColorFrom, randFrom, randIntFrom, unmix32,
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
