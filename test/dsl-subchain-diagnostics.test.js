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
