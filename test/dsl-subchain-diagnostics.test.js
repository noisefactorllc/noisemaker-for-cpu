import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function warningSummary(source) {
  return compileDsl(source, registry).diagnostics.map((entry) => `${entry.code}:${entry.severity}:${entry.message}`)
}

const WARNING_CASES = [
  [
    'unknown subchain key emits P008',
    'search synth, filter\nnoise().subchain(name: "look", color: "red") { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'color' at line 2 col 32. Valid keys: name, id. The value is discarded."],
  ],
  [
    'repeated unknown subchain keys emit P008 for each occurrence',
    'search synth, filter\nnoise().subchain(color: "red", color: "blue") { .invert() }.write(o0)',
    [
      "P008:warning:Unknown subchain argument 'color' at line 2 col 18. Valid keys: name, id. The value is discarded.",
      "P008:warning:Unknown subchain argument 'color' at line 2 col 32. Valid keys: name, id. The value is discarded.",
    ],
  ],
  [
    'duplicate name key emits P009',
    'search synth, filter\nnoise().subchain(name: "a", name: "b") { .invert() }.write(o0)',
    ["P009:warning:Duplicate subchain argument 'name' at line 2 col 29. The last value wins."],
  ],
  [
    'duplicate id key emits P009',
    'search synth, filter\nnoise().subchain(id: "a", id: "b") { .invert() }.write(o0)',
    ["P009:warning:Duplicate subchain argument 'id' at line 2 col 27. The last value wins."],
  ],
  [
    'triple name key emits P009 twice',
    'search synth, filter\nnoise().subchain(name: "a", name: "b", name: "c") { .invert() }.write(o0)',
    [
      "P009:warning:Duplicate subchain argument 'name' at line 2 col 29. The last value wins.",
      "P009:warning:Duplicate subchain argument 'name' at line 2 col 40. The last value wins.",
    ],
  ],
  [
    'missing comma between valid keys emits P010',
    'search synth, filter\nnoise().subchain(name: "a" id: "b") { .invert() }.write(o0)',
    ["P010:warning:Missing ',' between subchain arguments at line 2 col 28"],
  ],
  [
    'missing comma before duplicate key emits P010 then P009',
    'search synth, filter\nnoise().subchain(name: "a" name: "b") { .invert() }.write(o0)',
    [
      "P010:warning:Missing ',' between subchain arguments at line 2 col 28",
      "P009:warning:Duplicate subchain argument 'name' at line 2 col 28. The last value wins.",
    ],
  ],
  [
    'missing comma before unknown key emits P010 then P008',
    'search synth, filter\nnoise().subchain(name: "a" foo: "b") { .invert() }.write(o0)',
    [
      "P010:warning:Missing ',' between subchain arguments at line 2 col 28",
      "P008:warning:Unknown subchain argument 'foo' at line 2 col 28. Valid keys: name, id. The value is discarded.",
    ],
  ],
  [
    'multiple subchains emit warnings in source order',
    'search synth, filter\nnoise().subchain(foo: "a") { .invert() }.subchain(id: "1", id: "2") { .invert() }.write(o0)',
    [
      "P008:warning:Unknown subchain argument 'foo' at line 2 col 18. Valid keys: name, id. The value is discarded.",
      "P009:warning:Duplicate subchain argument 'id' at line 2 col 60. The last value wins.",
    ],
  ],
  [
    'subchain warning precedes body effect S002 warning',
    'search synth, filter\nnoise().subchain(foo: "a") { .posterize(levels: 999) }.write(o0)',
    [
      "P008:warning:Unknown subchain argument 'foo' at line 2 col 18. Valid keys: name, id. The value is discarded.",
      "S002:warning:Argument out of range for 'levels' in posterize() (got 999, clamped to 32)",
    ],
  ],
  [
    'used part starter chain emits subchain warning',
    'search synth, filter\npart p {\n  noise().subchain(foo: "x") { .invert() }\n}\nuse(p).write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 3 col 20. Valid keys: name, id. The value is discarded."],
  ],
  [
    'part chain-tail used twice emits subchain warning per expansion',
    'search synth, filter\npart p {\n  .subchain(foo: "x") { .invert() }\n}\nnoise().use(p).use(p).write(o0)',
    [
      "P008:warning:Unknown subchain argument 'foo' at line 3 col 13. Valid keys: name, id. The value is discarded.",
      "P008:warning:Unknown subchain argument 'foo' at line 3 col 13. Valid keys: name, id. The value is discarded.",
    ],
  ],
  [
    'maybe tail compiles and emits subchain warning even when probability is 0',
    'search synth, filter\nnoise().maybe(0) { .subchain(foo: "x") { .invert() } }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 2 col 30. Valid keys: name, id. The value is discarded."],
  ],
  [
    'maybe statement compiles and emits subchain warning even when probability is 0',
    'search synth, filter\nmaybe(0) { noise().subchain(foo: "x") { .invert() }.write(o0) }\nnoise().write(o1)',
    ["P008:warning:Unknown subchain argument 'foo' at line 2 col 29. Valid keys: name, id. The value is discarded."],
  ],
]

for (const [label, source, expected] of WARNING_CASES) {
  test(`GAP-095 (${label})`, () => {
    assert.deepEqual(warningSummary(source), expected)
  })
}

test('GAP-095 controls: valid subchains, trailing comma, unused parts, and unused lets emit no warnings', () => {
  for (const source of [
    'search synth, filter\nnoise().subchain() { .invert() }.write(o0)',
    'search synth, filter\nnoise().subchain("look") { .invert() }.write(o0)',
    'search synth, filter\nnoise().subchain(name: "look", id: "sc1") { .invert() }.write(o0)',
    'search synth, filter\nnoise().subchain(name: "a",) { .invert() }.write(o0)',
    'search synth, filter\npart p {\n  noise().subchain(foo: "x") { .invert() }\n}\nnoise().write(o0)',
    'search synth, filter\nlet f = noise().subchain(foo: "x") { .invert() }\nnoise().write(o0)',
  ]) {
    assert.deepEqual(warningSummary(source), [], source)
  }
})

// The reported line/column is the argument's own 'key:' token, located from the
// source, so a newline or tab gap before a keyword still names that keyword and
// a preceding block comment costs only its own characters.
for (const [label, source, expected] of [
  [
    'multiline unknown key',
    'search synth, filter\nnoise().subchain(\n  foo: "x"\n) { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 3 col 3. Valid keys: name, id. The value is discarded."],
  ],
  [
    'multiline duplicate key',
    'search synth, filter\nnoise().subchain(name: "a",\n  name: "b"\n) { .invert() }.write(o0)',
    ["P009:warning:Duplicate subchain argument 'name' at line 3 col 3. The last value wins."],
  ],
  [
    'multiline missing comma',
    'search synth, filter\nnoise().subchain(name: "a"\n  id: "b"\n) { .invert() }.write(o0)',
    ["P010:warning:Missing ',' between subchain arguments at line 3 col 3"],
  ],
  [
    'missing comma across a CRLF line end',
    'search synth, filter\r\nnoise().subchain(name: "a"\r\n  id: "b"\r\n) { .invert() }.write(o0)',
    ["P010:warning:Missing ',' between subchain arguments at line 3 col 3"],
  ],
  [
    'block comment before an unknown key',
    'search synth, filter\nnoise().subchain(/*c*/ foo: "x") { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 2 col 24. Valid keys: name, id. The value is discarded."],
  ],
  [
    'block comment after a comma before an unknown key',
    'search synth, filter\nnoise().subchain(name: "a", /* c */ foo: "x") { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 2 col 37. Valid keys: name, id. The value is discarded."],
  ],
  [
    'tab indent before an unknown key',
    'search synth, filter\nnoise().subchain(\tfoo: "x") { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 2 col 19. Valid keys: name, id. The value is discarded."],
  ],
  [
    'line comment between arguments before an unknown key',
    'search synth, filter\nnoise().subchain(name: "a", // c\n  foo: "x") { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 3 col 3. Valid keys: name, id. The value is discarded."],
  ],
  [
    'block comment spanning lines before an unknown key',
    'search synth, filter\nnoise().subchain(/*\n x\n*/ foo: "x") { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 4 col 4. Valid keys: name, id. The value is discarded."],
  ],
  [
    'triple-quoted multi-line value before an unknown key',
    'search synth, filter\nnoise().subchain(name: """a\nb""", foo: "x") { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 3 col 7. Valid keys: name, id. The value is discarded."],
  ],
  // Line counting advances on LF only (test/dsl_line_endings.test.js): a lone CR
  // is ordinary whitespace worth one column, so a CR-only program reports the
  // key's offset on line 1, not the visual line its text appears on.
  [
    'lone CR line endings keep LF-only line counting',
    'search synth, filter\rnoise().subchain(\r  foo: "x"\r) { .invert() }.write(o0)',
    ["P008:warning:Unknown subchain argument 'foo' at line 1 col 42. Valid keys: name, id. The value is discarded."],
  ],
]) {
  test(`GAP-095 subchain argument location (${label})`, () => {
    assert.deepEqual(warningSummary(source), expected)
  })
}

// A key is a string token whose lexeme is its value, so a quote escape inside the
// last value shifts the blamed token only by its own source cost: P010 names the
// second key, P008 names the unknown key that follows an escaped value.
test('GAP-095 escaped key values keep the argument token location', () => {
  assert.deepEqual(
    warningSummary('search synth, filter\nnoise().subchain(name: "a\\"b" id: "c") { .invert() }.write(o0)'),
    ["P010:warning:Missing ',' between subchain arguments at line 2 col 31"],
  )
  assert.deepEqual(
    warningSummary('search synth, filter\nnoise().subchain(foo: "ab", bar: "a\\"b") { .invert() }.write(o0)'),
    [
      "P008:warning:Unknown subchain argument 'foo' at line 2 col 18. Valid keys: name, id. The value is discarded.",
      "P008:warning:Unknown subchain argument 'bar' at line 2 col 29. Valid keys: name, id. The value is discarded.",
    ],
  )
  // Unknown words are discarded, not sorted: each occurrence keeps source order,
  // and a duplicate between them is still located at its own key.
  assert.deepEqual(
    warningSummary('search synth, filter\nnoise().subchain(bar: "x", foo: "y") { .invert() }.write(o0)'),
    [
      "P008:warning:Unknown subchain argument 'bar' at line 2 col 18. Valid keys: name, id. The value is discarded.",
      "P008:warning:Unknown subchain argument 'foo' at line 2 col 28. Valid keys: name, id. The value is discarded.",
    ],
  )
  assert.deepEqual(
    warningSummary('search synth, filter\nnoise().subchain(foo: "x", name: "a", name: "b") { .invert() }.write(o0)'),
    [
      "P008:warning:Unknown subchain argument 'foo' at line 2 col 18. Valid keys: name, id. The value is discarded.",
      "P009:warning:Duplicate subchain argument 'name' at line 2 col 39. The last value wins.",
    ],
  )
})
