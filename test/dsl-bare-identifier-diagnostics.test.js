import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body) {
  const source = `search synth, filter\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function assertAuthorityS003(body, name) {
  assert.throws(
    () => compileProgram(body),
    (error) => {
      assert.equal(error.code, 'S003', `${body}: expected S003, got ${error.code ?? 'none'} (${error.message})`)
      assert.equal(
        error.message,
        `${error.sourceName}:${error.line}:${error.column}: Variable used before assignment: '${name}'`,
        body,
      )
      return true
    },
    body,
  )
}

// GAP-071 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, name] of [
  [
    'part use override on float parameter',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: zzz).write(o0)',
    'zzz',
  ],
  [
    'part use override on choice-bearing numeric parameter',
    'part p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: zzz).write(o0)',
    'zzz',
  ],
  [
    'part use override on boolean parameter',
    'part p {\n  let k = 1\n  noise(wrap: k)\n}\nuse(p, k: zzz).write(o0)',
    'zzz',
  ],
  [
    'part use override on positional parameter',
    'part p {\n  let k = 1\n  noise(k)\n}\nuse(p, k: zzz).write(o0)',
    'zzz',
  ],
  [
    'part use override with bare choice name on non-choice float parameter',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: rgb).write(o0)',
    'rgb',
  ],
  [
    'part use override with unary plus unknown identifier',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: +zzz).write(o0)',
    'zzz',
  ],
  [
    'part use override with pick selecting unknown identifier',
    'part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: pick(4, zzz)).write(o0)',
    'zzz',
  ],
  [
    'nested part use override unknown identifier',
    'part inner {\n  let m = 1\n  noise(scaleX: m)\n}\npart outer {\n  let k = 1\n  use(inner, m: k)\n}\nuse(outer, k: zzz).write(o0)',
    'zzz',
  ],
  [
    'indirect let inside part reading unknown override',
    'part p {\n  let k = 1\n  let m = k\n  noise(scaleX: m)\n}\nuse(p, k: zzz).write(o0)',
    'zzz',
  ],
  [
    'indirect let inside part reading unused unknown override',
    'part p {\n  let k = 1\n  let m = k\n  noise(scaleX: 2)\n}\nuse(p, k: zzz).write(o0)',
    'zzz',
  ],
  [
    'indirect let inside part reading bare choice override',
    'part p {\n  let k = 1\n  let m = k\n  noise(colorMode: m)\n}\nuse(p, k: rgb).write(o0)',
    'rgb',
  ],
  [
    'part use override in if condition',
    'part p {\n  let k = 1\n  if (k) { noise().write(o0) }\n}\nuse(p, k: zzz)',
    'zzz',
  ],
  [
    'part use override in elif condition',
    'part p {\n  let k = 1\n  if (0) { noise().write(o0) } elif (k) { noise().write(o0) }\n}\nuse(p, k: zzz)',
    'zzz',
  ],
  [
    'part use override with bare choice name in if condition',
    'part p {\n  let k = 1\n  if (k) { noise().write(o0) }\n}\nuse(p, k: rgb)',
    'rgb',
  ],
  [
    'part use override with unary plus in if condition',
    'part p {\n  let k = 1\n  if (+k) { noise().write(o0) }\n}\nuse(p, k: zzz)',
    'zzz',
  ],
  [
    'part use override with pick selecting unknown identifier in if condition',
    'part p {\n  let k = 1\n  if (k) { noise().write(o0) }\n}\nuse(p, k: pick(0, zzz))',
    'zzz',
  ],
  [
    'part use override with pick selecting unknown identifier over quoted string in if condition',
    'part p {\n  let k = 1\n  if (k) { noise().write(o0) }\n}\nuse(p, k: pick("zzz", zzz))',
    'zzz',
  ],
  [
    'part use override inside if pick condition',
    'part p {\n  let k = 1\n  if (pick(0, k)) { noise().write(o0) }\n}\nuse(p, k: zzz)',
    'zzz',
  ],
  [
    'direct effect argument with pick selecting unknown identifier',
    'noise(scaleX: pick(4, zzz)).write(o0)',
    'zzz',
  ],
  [
    'direct if condition with pick selecting unknown identifier',
    'if (pick(0, zzz)) { noise().write(o0) }',
    'zzz',
  ],
  [
    'direct let with pick selecting unknown identifier (unused)',
    'let k = pick(zzz, 4)\nnoise(scaleX: 2).write(o0)',
    'zzz',
  ],
  [
    'direct let with pick selecting bare choice identifier',
    'let k = pick(rgb, "rgb")\nnoise(colorMode: k).write(o0)',
    'rgb',
  ],
]) {
  test(`GAP-071 bare identifier (${label}) reports S003`, () => {
    assertAuthorityS003(body, name)
  })
}

test('GAP-071 part use override unknown bare identifier resolves to member parameter defaults', () => {
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  osc2d(oscType: k)\n}\nuse(p, k: zzz).write(o0)').chains[0].steps[0].params.oscType,
    0,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  osc2d(oscType: k)\n}\nuse(p, k: pick(0, zzz)).write(o0)').chains[0].steps[0].params.oscType,
    0,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise().channel(channel: k)\n}\nuse(p, k: zzz).write(o0)').chains[0].steps[1].params.channel,
    0,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise().palette(index: k)\n}\nuse(p, k: zzz).write(o0)').chains[0].steps[1].params.index,
    compileProgram('noise().palette(index: zzz).write(o0)').chains[0].steps[1].params.index,
  )
})

test('GAP-071 controls: valid bare choices, state values, quoted strings in conditions, unused overrides, and unselected pick branches remain accepted', () => {
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(colorMode: k)\n}\nuse(p, k: rgb).write(o0)').chains[0].steps[0].params.colorMode,
    1,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  osc2d(oscType: k)\n}\nuse(p, k: sawtooth).write(o0)').chains[0].steps[0].params.oscType,
    2,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(scaleX: 2)\n}\nuse(p, k: zzz).write(o0)').chains[0].steps[0].params.scaleX,
    2,
  )
  assert.equal(
    compileProgram('part p {\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: pick(zzz, 4)).write(o0)').chains[0].steps[0].params.scaleX,
    4,
  )
  assert.equal(
    compileProgram('noise(scaleX: pick(zzz, 4)).write(o0)').chains[0].steps[0].params.scaleX,
    4,
  )
  assert.doesNotThrow(() => compileProgram('part p {\n  let k = 1\n  if (k) { noise().write(o0) }\n}\nuse(p, k: "zzz")'))
  assert.doesNotThrow(() => compileProgram('part p {\n  let k = 1\n  if (k) { noise().write(o0) }\n}\nuse(p, k: pick(zzz, "zzz"))'))
  assert.doesNotThrow(() => compileProgram('part p {\n  let k = 1\n  if (pick(0, k)) { noise().write(o0) }\n}\nuse(p, k: "zzz")'))
  assert.doesNotThrow(() => compileProgram('part p {\n  let k = 1\n  if (k) { noise().write(o0) }\n}\nuse(p, k: time)'))
  assert.equal(
    compileProgram('let a = 2\npart p {\n  let a = 1\n  let k = 1\n  noise(scaleX: k)\n}\nuse(p, k: a).write(o0)').chains[0].steps[0].params.scaleX,
    2,
  )
})
