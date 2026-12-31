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
    'part use override on boolean parameter',
    'part p {\n  let k = 1\n  noise(wrap: k)\n}\nuse(p, k: zzz).write(o0)',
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

for (const [expression, parameter] of [
  ['noise(colorMode: k)', 'colorMode'],
  ['noise(k)', 'type'],
  ['osc2d(oscType: k)', 'oscType'],
  ['noise().channel(channel: k)', 'channel'],
  ['noise().palette(index: k)', 'index'],
]) {
  test(`GAP-071 part override reports unknown choices for ${parameter}`, () => {
    for (const value of ['zzz', 'pick(0, zzz)']) {
      const program = `part p {\n  let k = 1\n  ${expression}\n}\nuse(p, k: ${value}).write(o0)`
      assert.throws(() => compileProgram(program), error => {
        assert.equal(error.code, 'S003')
        assert.ok(error.message.includes(`Unknown value 'zzz' for '${parameter}'. Valid values: `), error.message)
        return true
      })
    }
  })
}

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

// Exact-span regressions for undefined bare identifiers after indentation. The
// expected line/column are fixed oracles and the identifier is re-located in the
// raw line text, so the assertion cannot be satisfied by echoing error.line and
// error.column back (which the GAP-071 matrix above does).
function assertBareIdentifierSpan(body, expected) {
  const source = `search synth, filter\nseed 3\n${body}\nrender(o0)`
  assert.throws(
    () => compileDsl(source, registry),
    (error) => {
      const { code, name, line, column, at = name } = expected
      assert.equal(error.code, code, `${body}: expected ${code}, got ${error.code ?? 'none'} (${error.message})`)
      assert.equal(error.line, line, `${body}: line`)
      assert.equal(error.column, column, `${body}: column`)
      assert.equal(
        error.message,
        `<dsl>:${line}:${column}: Variable used before assignment: '${name}'`,
        body,
      )
      const text = source.split('\n')[line - 1]
      assert.equal(
        text.slice(column - 1, column - 1 + at.length),
        at,
        `${body}: column ${column} of ${JSON.stringify(text)} does not start ${JSON.stringify(at)}`,
      )
      return true
    },
    body,
  )
}

for (const [label, body, expected] of [
  ['direct argument, two-space indent', '  noise(scaleX: zzz).write(o0)', {
    code: 'S003', name: 'zzz', line: 3, column: 17,
  }],
  ['direct argument, eight-space indent', '        noise(scaleX: zzz).write(o0)', {
    code: 'S003', name: 'zzz', line: 3, column: 23,
  }],
  ['direct argument, tab indent', '\tnoise(scaleX: zzz).write(o0)', {
    code: 'S003', name: 'zzz', line: 3, column: 16,
  }],
  ['inside if body, four-space indent', 'if (1) {\n    noise(scaleX: zzz).write(o0)\n}', {
    code: 'S003', name: 'zzz', line: 4, column: 19,
  }],
  ['inside part body, four-space indent', 'part p {\n    noise(scaleX: zzz).write(o0)\n}\nuse(p)', {
    code: 'S003', name: 'zzz', line: 4, column: 19,
  }],
  ['second line of a multiline call', 'noise(\n      scaleX: zzz\n).write(o0)', {
    code: 'S003', name: 'zzz', line: 4, column: 15,
  }],
  // A picked branch reaches the parameter as a bare name, so its own location is
  // gone; the diagnostic is blamed on the pick() value expression that is
  // retained. The oracle below is that expression's start, and the trailing
  // assertion still proves the named identifier is on the blamed line.
  ['pick argument, two-space indent', '  noise(scaleX: pick(4, zzz)).write(o0)', {
    code: 'S003', name: 'zzz', line: 3, column: 17, at: 'pick(',
  }],
  ['unary plus argument, four-space indent', '    noise(scaleX: +zzz).write(o0)', {
    code: 'S003', name: 'zzz', line: 3, column: 20,
  }],
  ['inside if/else branch, no indent', 'if (1) { noise(scaleX: zzz).write(o0) } else { noise().write(o1) }', {
    code: 'S003', name: 'zzz', line: 3, column: 24,
  }],
  // Body contexts that the matrix above does not reach: a subchain block, a
  // maybe tail and the else branch each hold their own statement list, and a
  // bare effect name in a value position is a name the effect table also owns.
  ['inside subchain body, two-space indent', 'noise().subchain() {\n  .noise(scaleX: zzz)\n}.write(o0)', {
    code: 'S003', name: 'zzz', line: 4, column: 18,
  }],
  ['inside maybe tail, two-space indent', 'noise().maybe(1) {\n  .noise(scaleX: zzz)\n}.write(o0)', {
    code: 'S003', name: 'zzz', line: 4, column: 18,
  }],
  ['inside else branch, four-space indent', 'if (0) {\n    noise().write(o0)\n} else {\n    noise(scaleX: zzz).write(o0)\n}', {
    code: 'S003', name: 'zzz', line: 6, column: 19,
  }],
  ['bare effect name in a value position', 'noise(scaleX: noise).write(o0)', {
    code: 'S003', name: 'noise', line: 3, column: 15,
  }],
  ['undeclared name that a later let declares', 'noise(scaleX: zzz).write(o0)\nlet zzz = 2', {
    code: 'S003', name: 'zzz', line: 3, column: 15,
  }],
]) {
  test(`bare identifier span (${label})`, () => {
    assertBareIdentifierSpan(body, expected)
  })
}

test('bare identifier span controls: indented resolvable names stay valid', () => {
  assert.equal(
    compileDsl('search synth, filter\nseed 3\n    let k = 2\n    noise(scaleX: k).write(o0)\nrender(o0)', registry)
      .chains[0].steps[0].params.scaleX,
    2,
  )
  assert.equal(
    compileDsl('search synth, filter\nseed 3\n  noise(colorMode: rgb).write(o0)\nrender(o0)', registry)
      .chains[0].steps[0].params.colorMode,
    1,
  )
  assert.equal(
    compileDsl('search synth, filter\nseed 3\n\tnoise(scaleX: 3).write(o0)\nrender(o0)', registry)
      .chains[0].steps[0].params.scaleX,
    3,
  )
})
