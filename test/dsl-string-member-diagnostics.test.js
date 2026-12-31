import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function assertAuthorityS001(body, message, search = 'synth, filter') {
  assert.throws(
    () => compileProgram(body, search),
    (error) => {
      assert.equal(error.code, 'S001', `${body}: expected S001, got ${error.code ?? 'none'} (${error.message})`)
      assert.equal(error.message, `${error.sourceName}:${error.line}:${error.column}: ${message}`, body)
      return true
    },
    body,
  )
}

// GAP-072 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, message] of [
  [
    'direct unquoted identifier on string parameter',
    'noise().text(text: zzz).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Ident",
  ],
  [
    'direct state identifier on string parameter',
    'noise().text(text: time).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Ident",
  ],
  [
    'direct dotted unknown path on string parameter',
    'noise().text(text: foo.bar).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Member",
  ],
  [
    'direct valid enum path on string parameter',
    'noise().text(text: oscKind.tri).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Member",
  ],
  [
    'direct number on string parameter',
    'noise().text(text: 123).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Number",
  ],
  [
    'direct boolean on string parameter',
    'noise().text(text: true).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Boolean",
  ],
  [
    'let-bound number on string parameter',
    'let s = 123\nnoise().text(text: s).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Number",
  ],
  [
    'part use override unquoted identifier on string parameter',
    'part p {\n  let k = "hi"\n  noise().text(text: k)\n}\nuse(p, k: zzz).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Ident",
  ],
  [
    'part use override dotted path on string parameter',
    'part p {\n  let k = "hi"\n  noise().text(text: k)\n}\nuse(p, k: foo.bar).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Member",
  ],
  [
    'part use override number on string parameter',
    'part p {\n  let k = "hi"\n  noise().text(text: k)\n}\nuse(p, k: 123).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Number",
  ],
  [
    'part use override boolean on string parameter',
    'part p {\n  let k = "hi"\n  noise().text(text: k)\n}\nuse(p, k: true).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Boolean",
  ],
  [
    'pick selects unquoted identifier on string parameter',
    'noise().text(text: pick(zzz, "ok")).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Ident",
  ],
  [
    'pick selects dotted path on string parameter',
    'noise().text(text: pick(foo.bar, "ok")).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Member",
  ],
  [
    'pick selects number on string parameter',
    'noise().text(text: pick(123, "ok")).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Number",
  ],
  [
    'pick selects boolean on string parameter',
    'noise().text(text: pick(true, "ok")).write(o0)',
    "String parameter 'text' requires a quoted string literal, got Boolean",
  ],
  [
    'invalid bare choice on font string parameter',
    'noise().text(font: zzz).write(o0)',
    "Unknown value 'zzz' for 'font'. Valid values: nunito, sansSerif, serif, monospace, cursive, fantasy",
  ],
  [
    'state identifier as invalid choice on font string parameter',
    'noise().text(font: time).write(o0)',
    "Unknown value 'time' for 'font'. Valid values: nunito, sansSerif, serif, monospace, cursive, fantasy",
  ],
  [
    'invalid bare choice on justify string parameter',
    'noise().text(justify: zzz).write(o0)',
    "Unknown value 'zzz' for 'justify'. Valid values: left, center, right",
  ],
  [
    'part use override invalid choice on font string parameter',
    'part p {\n  let k = "nunito"\n  noise().text(font: k)\n}\nuse(p, k: zzz).write(o0)',
    "Unknown value 'zzz' for 'font'. Valid values: nunito, sansSerif, serif, monospace, cursive, fantasy",
  ],
  [
    'pick selects invalid choice on font string parameter',
    'noise().text(font: pick(zzz, nunito)).write(o0)',
    "Unknown value 'zzz' for 'font'. Valid values: nunito, sansSerif, serif, monospace, cursive, fantasy",
  ],
  [
    'dotted path on choice-bearing font string parameter',
    'noise().text(font: foo.bar).write(o0)',
    "Unknown value 'foo.bar' for 'font'. Valid values: nunito, sansSerif, serif, monospace, cursive, fantasy",
  ],
  [
    'number on choice-bearing font string parameter',
    'noise().text(font: 123).write(o0)',
    "String parameter 'font' requires a quoted string literal, got Number",
  ],
  [
    'number on choice-bearing justify string parameter',
    'noise().text(justify: 123).write(o0)',
    "String parameter 'justify' requires a quoted string literal, got Number",
  ],
]) {
  test(`GAP-072 string parameter (${label}) reports S001`, () => {
    assertAuthorityS001(body, message)
  })
}

// GAP-072 contract for parameters declared `type: 'string'` without a choice
// table (`text.style`): still a quoted-literal-only parameter, but the message
// reports the AST kind rather than falling through to a choice diagnostic.
for (const [label, body, kind] of [
  ['bare identifier on style', 'noise().text(style: zzz).write(o0)', 'Ident'],
  ['number on style', 'noise().text(style: 1).write(o0)', 'Number'],
  ['member path on style', 'noise().text(style: foo.bar).write(o0)', 'Member'],
  ['color on style', 'noise().text(style: #ff0000).write(o0)', 'Color'],
  ['vec2 call on style', 'noise().text(style: vec2(1, 2)).write(o0)', 'Call'],
  ['source ref on style', 'noise().text(style: s0).write(o0)', 'SourceRef'],
  ['oscillator on style', 'noise().text(style: osc()).write(o0)', 'Oscillator'],
]) {
  test(`GAP-072 unconstrained string parameter (${label}) reports S001 got ${kind}`, () => {
    assertAuthorityS001(body, `String parameter 'style' requires a quoted string literal, got ${kind}`)
  })
}

for (const [label, body, parameter] of [
  ['direct valid-spelling string on oscType', 'osc2d(oscType: "sine").write(o0)', 'oscType'],
  ['direct unknown string on oscType', 'osc2d(oscType: "zzz").write(o0)', 'oscType'],
  ['direct valid-spelling string on channel', 'noise().channel(channel: "r").write(o0)', 'channel'],
  ['direct valid-spelling string on palette index', 'noise().palette(index: "none").write(o0)', 'index'],
  ['let-bound string on oscType', 'let t = "sine"\nosc2d(oscType: t).write(o0)', 'oscType'],
  ['part use override string on oscType', 'part p {\n  let k = 1\n  osc2d(oscType: k)\n}\nuse(p, k: "sine").write(o0)', 'oscType'],
  ['part use override string on channel', 'part p {\n  let k = 1\n  noise().channel(channel: k)\n}\nuse(p, k: "r").write(o0)', 'channel'],
  ['pick selects quoted string on oscType', 'osc2d(oscType: pick("sine", sine)).write(o0)', 'oscType'],
  ['pick selects quoted string on channel', 'noise().channel(channel: pick("r", r)).write(o0)', 'channel'],
  ['unary plus quoted string on oscType', 'osc2d(oscType: +"sine").write(o0)', 'oscType'],
]) {
  test(`GAP-072 member parameter (${label}) reports S001`, () => {
    assertAuthorityS001(body, `String literal not allowed for member/enum parameter '${parameter}'`)
  })
}

for (const [label, body, message] of [
  [
    'direct valid-spelling string on palette parameter',
    'noise(palette: "none").write(o0)',
    "String literal not allowed for numeric parameter 'palette' - strings are only valid for type: \"string\" parameters",
  ],
  [
    'direct unknown string on palette parameter',
    'noise(palette: "zzz").write(o0)',
    "String literal not allowed for numeric parameter 'palette' - strings are only valid for type: \"string\" parameters",
  ],
  [
    'let-bound string on palette parameter',
    'let p = "none"\nnoise(palette: p).write(o0)',
    "String literal not allowed for numeric parameter 'palette' - strings are only valid for type: \"string\" parameters",
  ],
  [
    'unresolved enum path on palette parameter',
    'noise(palette: foo.bar).write(o0)',
    "Cannot resolve enum value for 'palette': 'foo.bar'",
  ],
]) {
  test(`GAP-072 palette parameter (${label}) reports S001`, () => {
    assertAuthorityS001(body, message, 'classicNoisedeck\nshaders 1')
  })
}

test('GAP-072 controls: quoted strings, valid bare choices, enum paths, choices() draws, and unselected pick branches remain accepted', () => {
  assert.equal(compileProgram('noise().text(text: "hello").write(o0)').chains[0].steps[1].params.text, 'hello')
  assert.equal(compileProgram('let s = "hello"\nnoise().text(text: s).write(o0)').chains[0].steps[1].params.text, 'hello')
  assert.equal(compileProgram('part p {\n  let k = "hi"\n  noise().text(text: k)\n}\nuse(p, k: "world").write(o0)').chains[0].steps[1].params.text, 'world')
  assert.equal(compileProgram('noise().text(text: +"ok").write(o0)').chains[0].steps[1].params.text, 'ok')
  assert.equal(compileProgram('noise().text(font: nunito).write(o0)').chains[0].steps[1].params.font, 'Nunito')
  assert.equal(compileProgram('noise().text(font: filter.text.font.nunito).write(o0)').chains[0].steps[1].params.font, 'Nunito')
  assert.equal(compileProgram('noise().text(font: "nunito").write(o0)').chains[0].steps[1].params.font, 'Nunito')
  assert.equal(compileProgram('noise().text(justify: center).write(o0)').chains[0].steps[1].params.justify, 'center')
  assert.equal(compileProgram('part p {\n  let k = "serif"\n  noise().text(font: k)\n}\nuse(p, k: nunito).write(o0)').chains[0].steps[1].params.font, 'Nunito')
  assert.equal(compileProgram('noise().text(text: pick("ok", zzz)).write(o0)').chains[0].steps[1].params.text, 'ok')
  assert.equal(compileProgram('noise().text(font: pick(nunito, zzz)).write(o0)').chains[0].steps[1].params.font, 'Nunito')
  assert.equal(compileProgram('osc2d(oscType: sine).write(o0)').chains[0].steps[0].params.oscType, 0)
  assert.equal(compileProgram('osc2d(oscType: oscType.sine).write(o0)').chains[0].steps[0].params.oscType, 0)
  assert.equal(compileProgram('osc2d(oscType: pick(sine, "sine")).write(o0)').chains[0].steps[0].params.oscType, 0)
  assert.equal(compileProgram('noise(palette: none).write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].params.palette, 0)
  assert.equal(compileProgram('noise(palette: palette.brushedMetal).write(o0)', 'classicNoisedeck\nshaders 1').chains[0].steps[0].params.palette, 7)
  assert.doesNotThrow(() => compileProgram('noise().text(font: pick(choices(text, font))).write(o0)'))
  assert.doesNotThrow(() => compileProgram('noise().text(justify: pick(choices(text, justify))).write(o0)'))
})

// GAP-072 location contract: the message above already pins the text, but not
// where the caret lands. A quoted-literal S001 points at the offending value
// node - the identifier, the reference, or the callee - never at the parameter
// name or the opening parenthesis of the call. A part override is the one
// exception: it is reported at the value node inside the part body it fills.
function assertS001Location(body, token, at = null, search = 'synth, filter') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  const lines = source.split('\n')
  const line = lines.findIndex((text) => text.includes(token)) + 1
  const expected = at ?? [line, lines[line - 1].indexOf(token) + 1]
  assert.throws(
    () => compileDsl(source, registry),
    (error) => {
      assert.equal(error.code, 'S001', `${body}: expected S001, got ${error.code ?? 'none'} (${error.message})`)
      assert.deepEqual(
        [error.line, error.column],
        expected,
        `${body}: expected ${expected[0]}:${expected[1]} on "${token}", got ${error.line}:${error.column} (${error.message})`,
      )
      return true
    },
    body,
  )
}

for (const [label, body, token, at] of [
  ['bare identifier on text', 'noise().text(text: zzz).write(o0)', 'zzz'],
  ['later argument on the same line', 'noise().text(text: "ok", justify: zzz).write(o0)', 'zzz'],
  ['argument written on a following line', 'noise().text(\n  text: "ok",\n  justify: zzz\n).write(o0)', 'zzz'],
  ['parenthesised value', 'noise().text(justify: (zzz)).write(o0)', 'zzz'],
  ['parenthesised value on style', 'noise().text(style: (zzz)).write(o0)', 'zzz'],
  ['source reference on style', 'noise().text(style: s0).write(o0)', 's0'],
  ['bare choice on font', 'noise().text(font: zzz).write(o0)', 'zzz'],
  [
    'part use override reports the filled value in the part body',
    'part p {\n  let k = "hi"\n  text(text: k)\n}\nnoise().use(p, k: zzz).write(o0)',
    'k',
    [5, 14],
  ],
  ['read() points at its target', 'noise().text(text: read(o1)).write(o0)', 'o1'],
  ['read3d() points at its target', 'noise().text(text: read3d(vol0)).write(o0)', 'vol0'],
]) {
  test(`GAP-072 string parameter (${label}) points at the value node`, () => {
    assertS001Location(body, token, at)
  })
}
