import test from 'node:test'
import assert from 'node:assert/strict'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// GAP-096: subchain() argument forms, body dot-prefix and the P006/P008/P009/P010
// diagnostics, verified against stable noisemaker 2.x (ebb7d1013c2b,
// shaders/src/lang/parser.js:1510-1628). The upstream contract is
//   subchain '(' ( String | Key ':' String ( ',' Key ':' String )* ','? ')' '{' ('.' Call)+ '}'
// where a single leading string is shorthand for `name`. Unknown keys (P008),
// repeated keys (P009) and a missing ',' between keys (P010) are warnings that
// leave the program compiling; a non-string value, an empty body and a body call
// without its leading '.' are P006 hard errors.
const registry = createDefaultRegistry()

const program = (chain) => `search synth, filter\n${chain}\nrender(o0)`

function subchain(source) {
  return parseDsl(program(`noise().${source}`)).chains[0].calls.find((call) => call.kind === 'Subchain')
}

function rejection(source) {
  try {
    parseDsl(source)
  } catch (error) {
    return error
  }
  assert.fail(`expected a diagnostic for ${JSON.stringify(source)}`)
}

function assertDiagnostic(source, code, line, column, message) {
  const error = rejection(source)
  assert.equal(error.code, code, `${JSON.stringify(source)}: ${error.message}`)
  assert.deepEqual([error.line, error.column], [line, column], JSON.stringify(source))
  assert.equal(error.message, `<dsl>:${line}:${column}: ${message}`, JSON.stringify(source))
}

const names = (node) => node.body.map((call) => call.name)

for (const [label, source, expected] of [
  ['positional name', 'subchain("look") { .invert() }', { name: 'look', id: null, body: ['invert'] }],
  ['keyword name', 'subchain(name: "look") { .invert() }', { name: 'look', id: null, body: ['invert'] }],
  ['keyword id alone', 'subchain(id: "sc1") { .invert() }', { name: null, id: 'sc1', body: ['invert'] }],
  [
    'both keys with two body effects',
    'subchain(name: "look", id: "sc1") { .invert() .posterize(levels: 4) }',
    { name: 'look', id: 'sc1', body: ['invert', 'posterize'] },
  ],
  ['no arguments', 'subchain() { .invert() }', { name: null, id: null, body: ['invert'] }],
  ['trailing comma', 'subchain(name: "look", id: "sc1",) { .invert() }', { name: 'look', id: 'sc1', body: ['invert'] }],
  ['spaced trailing comma', 'subchain(name: "look" , ) { .invert() }', { name: 'look', id: null, body: ['invert'] }],
  [
    'comments around colon, comma and body elements',
    'subchain(name /*a*/ : /*b*/ "look" /*c*/, /*d*/ id: /*e*/ "sc1") {\n  // head\n  .invert() /*f*/ .posterize(levels: 4)\n}',
    { name: 'look', id: 'sc1', body: ['invert', 'posterize'] },
  ],
  ['body on its own lines', 'subchain("look") {\n  .invert()\n  .blur()\n}', { name: 'look', id: null, body: ['invert', 'blur'] }],
  ['body without inner spaces', 'subchain("look") {.invert()}', { name: 'look', id: null, body: ['invert'] }],
  ['dotted body elements', 'subchain("look") { .invert().blur() }', { name: 'look', id: null, body: ['invert', 'blur'] }],
]) {
  test(`subchain accepts ${label}`, () => {
    const node = subchain(source)
    assert.equal(node.name, expected.name, source)
    assert.equal(node.id, expected.id, source)
    assert.deepEqual(names(node), expected.body, source)
    assert.equal(node.diagnostics, undefined, `${source}: expected no warnings`)
  })
}

test('a subchain chains after the call it is attached to, and the chain continues after it', () => {
  const chained = parseDsl(program('noise().subchain("a") { .invert() }.subchain("b") { .blur() }.write(o0)'))
  assert.deepEqual(chained.chains[0].calls.map((call) => call.kind), ['Call', 'Subchain', 'Subchain', 'Call'])

  const trailing = parseDsl(program('noise().invert().subchain("a") { .blur() }.write(o0)'))
  assert.deepEqual(
    trailing.chains[0].calls.map((call) => (call.kind === 'Subchain' ? `subchain:${call.name}` : call.name)),
    ['noise', 'invert', 'subchain:a', 'write'],
  )

  // Chaining off a subchain's closing '}' is what makes it an element, not a tail.
  assert.equal(subchain('subchain("a") { .invert() }.invert()').body.length, 1)
})

test('a subchain block flattens into the steps of its body in place', () => {
  const steps = compileDsl(
    program('noise().subchain(name: "look", id: "sc1") { .invert() .posterize(levels: 4) }.write(o0)'),
    registry,
  ).chains[0].steps
  assert.deepEqual(
    steps.map((step) => step.definition?.id ?? step.kind),
    ['synth/noise', 'filter/invert', 'filter/posterize', 'write'],
  )
})

// P006: every hard error a subchain value or body can raise, reported at the token
// where the offending value or body element sits.
for (const [label, source, line, column, message] of [
  ['a numeric name value', 'noise().subchain(name: 123) { .invert() }', 2, 24, 'Expected ")"'],
  ['a boolean name value', 'noise().subchain(name: true) { .invert() }', 2, 24, 'Expected ")"'],
  ['a numeric id value', 'noise().subchain(id: 4) { .invert() }', 2, 22, 'Expected ")"'],
  ['a bare identifier value', 'noise().subchain(name: look) { .invert() }', 2, 24, 'Expected ")"'],
  ['an empty body', 'noise().subchain("n") {}', 2, 24, 'Expected "."'],
  ['an empty body with a space', 'noise().subchain("n") { }', 2, 25, 'Expected "."'],
  ['a body call without its leading dot', 'noise().subchain("n") { bloom() }', 2, 25, 'Expected "."'],
  ['a dotless body call after a dotted one', 'noise().subchain("n") { .invert() bloom() }', 2, 35, 'Expected "."'],
  ['a dotless body call after the last one', 'noise().subchain("a") { .invert() extra', 2, 35, 'Expected "."'],
]) {
  test(`subchain reports P006 for ${label}`, () => {
    assertDiagnostic(program(source), 'P006', line, column, message)
  })
}

test('a P006 value diagnostic points at the value token, not at the key', () => {
  const source = program('noise().subchain(name: 123) { .invert() }')
  const line = source.split('\n')[1]
  // Slice the reported column out of the line: it must be the literal itself.
  const error = rejection(source)
  assert.equal(line.slice(error.column - 1, error.column + 2), '123')
  assert.equal(line.slice(0, error.column - 1).trimEnd(), 'noise().subchain(name:')
})

// P008/P009/P010 warn without dropping anything silently: the program still
// compiles, an unknown key's value is discarded, and a repeated key keeps its
// last value.
for (const [label, source, expected] of [
  [
    'an unknown key after a known one',
    'noise().subchain(name: "look", color: "red") { .invert() }.write(o0)',
    {
      name: 'look',
      id: null,
      warnings: ["P008:warning:Unknown subchain argument 'color' at line 2 col 32. Valid keys: name, id. The value is discarded."],
    },
  ],
  [
    'an unknown key alone',
    'noise().subchain(foo: "x") { .invert() }.write(o0)',
    {
      name: null,
      id: null,
      warnings: ["P008:warning:Unknown subchain argument 'foo' at line 2 col 18. Valid keys: name, id. The value is discarded."],
    },
  ],
  [
    'a repeated name',
    'noise().subchain(name: "a", name: "b") { .invert() }.write(o0)',
    { name: 'b', id: null, warnings: ["P009:warning:Duplicate subchain argument 'name' at line 2 col 29. The last value wins."] },
  ],
  [
    'a repeated id',
    'noise().subchain(id: "1", id: "2") { .invert() }.write(o0)',
    { name: null, id: '2', warnings: ["P009:warning:Duplicate subchain argument 'id' at line 2 col 27. The last value wins."] },
  ],
  [
    'a missing comma between keys',
    'noise().subchain(name: "a" id: "b") { .invert() }.write(o0)',
    { name: 'a', id: 'b', warnings: ["P010:warning:Missing ',' between subchain arguments at line 2 col 28"] },
  ],
  [
    'a missing comma before a repeated key',
    'noise().subchain(name: "a" name: "b") { .invert() }.write(o0)',
    {
      name: 'b',
      id: null,
      warnings: [
        "P010:warning:Missing ',' between subchain arguments at line 2 col 28",
        "P009:warning:Duplicate subchain argument 'name' at line 2 col 28. The last value wins.",
      ],
    },
  ],
]) {
  test(`subchain warns for ${label} and keeps compiling`, () => {
    const compiled = compileDsl(program(source), registry)
    assert.deepEqual(
      compiled.diagnostics.map((entry) => `${entry.code}:${entry.severity}:${entry.message}`),
      expected.warnings,
      source,
    )
    const node = compiled.ast.chains[0].calls.find((call) => call.kind === 'Subchain')
    assert.equal(node.name, expected.name, source)
    assert.equal(node.id, expected.id, source)
    // A warning is not a rejection: the flattened chain still ends in write().
    assert.equal(compiled.chains[0].steps.at(-1).kind, 'write', source)
  })
}

test('an unknown key never becomes the subchain name or id', () => {
  const node = subchain('subchain(color: "red") { .invert() }')
  assert.equal(node.name, null)
  assert.equal(node.id, null)
  assert.deepEqual(names(node), ['invert'])
  assert.deepEqual(node.diagnostics.map((entry) => entry.code), ['P008'])
})

test('an unclosed argument list is P002 and an unclosed body brace is P001', () => {
  // The owed ')' is blamed on the token that ends the list, which is the
  // newline-led EOF at the end of the line, so the location is the line's end.
  assertDiagnostic('search synth, filter\nnoise().subchain("n"', 'P002', 2, 21, 'Expected ")"')
  assertDiagnostic('search synth, filter\nnoise().subchain(name: "n", id: "i"', 'P002', 2, 36, 'Expected ")"')
  assertDiagnostic('search synth, filter\nnoise().subchain(name: "n" id: "i"', 'P002', 2, 35, 'Expected ")"')
  // The body brace, unlike the paren, is blamed where the block ended.
  assertDiagnostic('search synth, filter\nnoise().subchain("n") {', 'P001', 2, 24, 'Expected "}"')
  assertDiagnostic('search synth, filter\nnoise().subchain("n") { .invert()', 'P001', 2, 34, 'Expected "}"')
  assertDiagnostic('search synth, filter\nnoise().subchain("n") { .invert()\n', 'P001', 3, 1, 'Expected "}"')
})

// The owed ')' is blamed where the trailing comment run opens, not on the token
// the comment hides: a comment is no token, so the line comment's `// tail)`
// leaves the EOF token at the end of the line, which is where the list used to
// be blamed. Nothing but blanks may stand before the run, so a run on a line of
// its own still leads the EOF token and keeps the list-end location.
for (const [label, suffix] of [
  ['a line comment hiding a whole tail', ' // tail) { .blur() }.write(o1)'],
  ['a block comment then a line comment', ' /*x*/ // tail'],
  ['a block comment at EOF', ' /*x*/'],
]) {
  test(`a trailing comment at EOF blames the comment for a missing ')' (${label})`, () => {
    assertDiagnostic(`search synth, filter\nread(o0).subchain(name: "a", id: "b"${suffix}`, 'P002', 2, 38, 'Expected ")"')
  })
}

test('a comment before a real following token keeps that token as the location', () => {
  assertDiagnostic('search synth, filter\nread(o0).subchain(name: "a", id: "b" /*x*/ { .blur() }', 'P002', 2, 44, 'Expected ")"')
  assertDiagnostic('search synth, filter\nread(o0).subchain(name: "a", id: "b" // tail\n{ .blur() }', 'P002', 3, 1, 'Expected ")"')
  // A run that opens on a later line still leads nothing but EOF, so it names
  // its own first character rather than the end of the line it sits on.
  assertDiagnostic('search synth, filter\nread(o0).subchain(name: "a", id: "b"\n  // tail', 'P002', 3, 3, 'Expected ")"')
  assertDiagnostic('search synth, filter\nread(o0).subchain(name: "a", id: "b"\n\n/*x*/', 'P002', 4, 1, 'Expected ")"')
  // Blank lines alone are no run, so the EOF token keeps the list-end location.
  assertDiagnostic('search synth, filter\nread(o0).subchain(name: "a", id: "b"\n', 'P002', 3, 1, 'Expected ")"')
  // A real token after the later-line run is still the blamed token.
  assertDiagnostic('search synth, filter\nread(o0).subchain(name: "a", id: "b"\n// tail\n{ .blur() }', 'P002', 4, 1, 'Expected ")"')
})

test('a missing subchain ")" with no comment keeps the list-end and closer diagnostics', () => {
  assertDiagnostic('search synth, filter\nread(o0).subchain(name: "a", id: "b"', 'P002', 2, 37, 'Expected ")"')
  assertDiagnostic('search synth, filter\nread(o0).subchain("a" }', 'P001', 2, 23, 'Expected ")"')
  // A closer standing after the comment run is still a mismatched delimiter.
  assertDiagnostic('search synth, filter\nread(o0).subchain(name: "a" /*x*/ }', 'P001', 2, 35, 'Expected ")"')
  // A closing ')' before the comment is read normally, so the body opens there.
  const brace = rejection('search synth, filter\nread(o0).subchain(name: "a", id: "b") // tail')
  assert.equal(brace.code, undefined)
  assert.deepEqual([brace.line, brace.column], [2, 46])
  assert.equal(brace.message, '<dsl>:2:46: Expected "{"')
})

// The blame is the first character of the comment run, whatever the gap's
// blanks are and whatever the last argument's source text costs: a string
// token's lexeme is its value, so its quotes are measured from the source.
for (const [label, source, column] of [
  ['no blank before the block comment', 'search synth, filter\nread(o0).subchain(name: "a", id: "b"/*x*/', 37],
  ['two blanks before the line comment', 'search synth, filter\nread(o0).subchain(name: "a", id: "b"  // c', 39],
  ['a tab before the block comment', 'search synth, filter\nread(o0).subchain(name: "a", id: "b"\t/*x*/', 38],
  ['an escaped string argument', 'search synth, filter\nread(o0).subchain(name: "a", id: "b\\"c" /*x*/', 41],
]) {
  test(`a trailing comment at EOF blames its first character (${label})`, () => {
    assertDiagnostic(source, 'P002', 2, column, 'Expected ")"')
  })
}

// Only a keyword value ends the argument list with a comment behind it: a leading
// string is the name and a ',' opens another argument, so both shapes report at
// the token where the ')' was expected, comment or not.
for (const [label, source, column] of [
  ['a single-quoted positional argument', "search synth, filter\nnoise().subchain('a' // c", 26],
  ['a triple-quoted positional argument', 'search synth, filter\nnoise().subchain("""a""" /*x*/', 31],
  ['a trailing comma before the comment', 'search synth, filter\nnoise().subchain(name: "a", /*x*/', 34],
]) {
  test(`a comment does not move the list end (${label})`, () => {
    assertDiagnostic(source, 'P002', 2, column, 'Expected ")"')
  })
}

// The blamed character is located from the source, so a run whose block comment
// spans lines still names the comment's own line and column rather than a
// column shifted back from the EOF token.
for (const [label, suffix, line, column] of [
  ['a block comment spanning lines', ' /*x\ny*/', 2, 38],
  ['a spanning block comment then a line comment', ' /*x\ny*/ // t', 2, 38],
  ['a block comment before a CRLF line end', ' /*x*/\r\n', 2, 38],
  ['a block comment and blanks before a line comment', ' /*x*/   // y', 2, 38],
]) {
  test(`a trailing comment run locates its first character from the source (${label})`, () => {
    assertDiagnostic(`search synth\nread(o0).subchain(name: "a", id: "b"${suffix}`, 'P002', line, column, 'Expected ")"')
  })
}

// A leading BOM is encoding signature, so it costs no column: the blamed comment
// and the EOF token around it keep the columns they have without the BOM.
test('a leading BOM does not shift the blamed comment column', () => {
  const source = 'search synth, filter\nread(o0).subchain(name: "a" /*x*/'
  assertDiagnostic(source, 'P002', 2, 29, 'Expected ")"')
  assertDiagnostic(`\uFEFF${source}`, 'P002', 2, 29, 'Expected ")"')
})

test('a comment after a written ")" does not move the body-brace diagnostic', () => {
  const brace = rejection('search synth, filter\nread(o0).subchain(name: "a", id: "b") /*x*/')
  assert.equal(brace.code, undefined)
  assert.deepEqual([brace.line, brace.column], [2, 44])
  assert.equal(brace.message, '<dsl>:2:44: Expected "{"')
})

test('a subchain argument list still rejects positional-plus-keyword mixes and bare words', () => {
  assertDiagnostic(
    'search synth, filter\nnoise().subchain("look", id: "sc1") { .invert() }',
    'P002',
    2,
    24,
    'Expected ")"',
  )
  assertDiagnostic('search synth, filter\nnoise().subchain(look) { .invert() }', 'P002', 2, 18, 'Expected ")"')
  // A body brace owed after a closed argument list carries no code (only a
  // closer that is owed as a delimiter earns P001/P002).
  const brace = rejection('search synth, filter\nnoise().subchain("n") .invert()')
  assert.equal(brace.code, undefined)
  assert.deepEqual([brace.line, brace.column], [2, 23])
  assert.equal(brace.message, '<dsl>:2:23: Expected "{"')
})

// A positional value is the name only as a leading string: any other positional
// token, and any positional token after a keyword argument, leaves the opening
// '(' owed a ')' as a delimiter, so both are P002 at the offending token.
for (const [label, source, column] of [
  ['a numeric positional argument', 'search synth, filter\nread(o0).subchain(1) { .blur() }.write(o1)', 19],
  ['a positional string after a keyword', 'search synth, filter\nread(o0).subchain(name: "a", "b") { .blur() }.write(o1)', 30],
]) {
  test(`a subchain argument list reports P002 for ${label}`, () => {
    assertDiagnostic(source, 'P002', 2, column, 'Expected ")"')
  })
}
