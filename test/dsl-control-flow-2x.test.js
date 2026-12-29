import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError } from '../src/dsl/error.js'
import { parseDsl } from '../src/dsl/parser.js'

// CPU 2.x DSL statements: `if`/`elif`/`else` chains, `let`, the
// `break`/`continue`/`return` jumps, and the mid-program `search` diagnostic.
// Every expectation below was read off the parser's own output, so a change in
// the statement grammar (or in a comment rule) shows up as a diff here.

const W = 'noise().write(o0)'
const program = (body) => `search synth\n${body}`
const astOf = (body) => parseDsl(program(body))
const kindsOf = (body) => astOf(body).chains.map((chain) => chain.kind)

function rejection(source) {
  try {
    parseDsl(source)
  } catch (error) {
    assert.ok(error instanceof DslError, `${source}: ${error?.message}`)
    return error
  }
  return assert.fail(`expected ${JSON.stringify(source)} to fail`)
}

test('if, chained elif and else build one If node with both tails', () => {
  const ast = astOf(`if (1) { ${W} } elif (2) { ${W} } elif (3) { ${W} } else { ${W} }\nrender(o0)`)
  assert.equal(ast.chains.length, 1)
  const branch = ast.chains[0]
  assert.equal(branch.kind, 'If')
  assert.equal(branch.condition, 1)
  assert.deepEqual(branch.elif.map((arm) => arm.condition), [2, 3])
  assert.ok(branch.elif.every((arm) => arm.then.length === 1))
  assert.equal(branch.then.length, 1)
  assert.equal(branch.then[0].kind, 'Chain')
  assert.deepEqual(branch.else.map((statement) => statement.kind), ['Chain'])
})

test('if without a tail keeps empty tails and leaves the next statement alone', () => {
  for (const comment of ['', ' // trailing', ' /* trailing */']) {
    const ast = astOf(`if (1) { ${W} }${comment}\n${W}\nrender(o0)`)
    const branch = ast.chains[0]
    assert.equal(branch.kind, 'If', comment)
    assert.deepEqual(branch.elif, [], comment)
    assert.equal(branch.else, null, comment)
    // The trailing comment belongs to the if, not to a branch that never came.
    assert.deepEqual(ast.chains.map((chain) => chain.kind), ['If', 'Chain'], comment)
  }
})

test('comments are accepted around the condition and the block of a branch', () => {
  for (const [label, body] of [
    ['before (', `if /*c*/ (1) { ${W} }\nrender(o0)`],
    ['after (', `if (/*c*/ 1) { ${W} }\nrender(o0)`],
    ['before )', `if (1 /*c*/) { ${W} }\nrender(o0)`],
    ['before {', `if (1) /*c*/ { ${W} }\nrender(o0)`],
    ['before else {', `if (1) { ${W} } else /*c*/ { ${W} }\nrender(o0)`],
    ['before elif (', `if (1) { ${W} } elif /*c*/ (0) { ${W} }\nrender(o0)`],
  ]) {
    assert.deepEqual(kindsOf(body), ['If'], label)
  }
  const attached = astOf(`if (1) { ${W} } else /*c*/ { ${W} }\nrender(o0)`).chains[0]
  assert.equal(attached.elif.length, 0)
  assert.equal(attached.else.length, 1)
})

test('a comment before elif or else keeps a single If when it trails the block', () => {
  // CPU-specific exception, pinned by test/dsl-statement-boundaries.test.js and
  // test/dsl-unclosed-comment-2x.test.js: a comment on the same line as the
  // closing `}` still attaches the branch to one If node; a comment on a line of
  // its own is a statement boundary, so the branch there is stray (P001).
  for (const [label, body, kind] of [
    ['line comment before elif', `if (1) { ${W} } // c\nelif (0) { ${W} }`, 'elif'],
    ['block comment before elif', `if (1) { ${W} } /*c*/ elif (0) { ${W} }`, 'elif'],
    ['line comment before else', `if (1) { ${W} } // c\nelse { ${W} }`, 'else'],
    ['block comment before else', `if (1) { ${W} } /*c*/ else { ${W} }`, 'else'],
  ]) {
    const ast = astOf(`${body}\nrender(o0)`)
    assert.equal(ast.chains.length, 1, label)
    const branch = ast.chains[0]
    assert.equal(branch.kind, 'If', label)
    if (kind === 'elif') {
      assert.equal(branch.elif.length, 1, label)
      assert.equal(branch.elif[0].condition, 0, label)
      assert.equal(branch.elif[0].then.length, 1, label)
      assert.equal(branch.else, null, label)
    } else {
      assert.deepEqual(branch.elif, [], label)
      assert.equal(branch.else.length, 1, label)
    }
  }
})

test('a comment on its own line opens a statement, so the branch after it is stray', () => {
  for (const [label, source, line] of [
    ['line comment own line', program(`if (1) { ${W} }\n// c\nelif (0) { ${W} }\nrender(o0)`), 4],
    ['block comment own line', program(`if (1) { ${W} }\n/*c*/\nelse { ${W} }\nrender(o0)`), 4],
  ]) {
    const error = rejection(source)
    assert.equal(error.code, 'P001', label)
    assert.deepEqual([error.line, error.column], [line, 1], label)
  }
})

test('break, continue, bare return and valued return keep distinct node kinds', () => {
  const jumps = astOf(`if (1) { break continue; return }\nrender(o0)`).chains[0].then
  assert.deepEqual(jumps.map((statement) => statement.kind), ['Break', 'Continue', 'Return'])
  assert.equal(Object.hasOwn(jumps[2], 'value'), false, 'bare return carries no value')
  assert.equal(Object.hasOwn(jumps[2], 'loc'), true)

  // A valued return keeps the parsed value: literals are raw JS values, and a
  // call keeps its Chain node.
  for (const [expression, expected] of [['2', 2], ['(2)', 2], ['#fff', [1, 1, 1]], ['true', true]]) {
    const valued = astOf(`if (1) { return ${expression} }\nrender(o0)`).chains[0].then[0]
    assert.equal(valued.kind, 'Return', expression)
    assert.deepEqual(valued.value, expected, expression)
  }
  const call = astOf(`if (1) { return noise() }\nrender(o0)`).chains[0].then[0]
  assert.equal(call.value.kind, 'Chain')
  assert.equal(call.value.calls[0].name, 'noise')

  // Each jump is also a top-level statement of its own.
  for (const keyword of ['break', 'continue', 'return']) {
    assert.deepEqual(kindsOf(`${keyword}\nrender(o0)`), [keyword[0].toUpperCase() + keyword.slice(1)], keyword)
  }
})

test('let parses into a Binding and rejects comments in the binding slots', () => {
  const plain = astOf(`let x = 1 + 2\nrender(o0)`).bindings[0]
  assert.equal(plain.kind, 'Binding')
  assert.equal(plain.name, 'x')
  assert.equal(plain.value, 3)

  // Unlike every other statement, `let` does not skip comments before its `=`
  // or its value: each commented form is P001 on the token the comment precedes.
  // A comment straight after `let` is accepted (`let/*c*/x=noise()` is pinned by
  // test/dsl-block-comment-sep-2x.test.js), so that slot is not asserted here.
  for (const [body, line, column, message] of [
    [`let x /*c*/ = 1 + 2\nrender(o0)`, 2, 13, "Expected '='"],
    [`let x = /*c*/ 1 + 2\nrender(o0)`, 2, 15, 'Expected DSL value'],
  ]) {
    const error = rejection(program(body))
    assert.equal(error.code, 'P001', body)
    assert.deepEqual([error.line, error.column], [line, column], body)
    assert.equal(error.message, `<dsl>:${line}:${column}: ${message}`, body)
  }
})

test('let with no right-hand side is reported where the value was owed', () => {
  for (const [source, line, column] of [
    [program(`let x =\nrender(o0)`), 3, 1],
    [`search synth\nlet x =`, 2, 8],
  ]) {
    const error = rejection(source)
    assert.equal(error.code, 'P001', source)
    assert.equal(error.message, `<dsl>:${line}:${column}: Expected expression after '='`, source)
    assert.deepEqual([error.line, error.column], [line, column], source)
  }
})

test('if without a parenthesized condition is a P001 on the token that owed it', () => {
  // Columns: `i`=1 `f`=2 ` `=3 `1`=4 -- the blamed token is the condition.
  const error = rejection(program(`if 1 { ${W} }\nrender(o0)`))
  assert.equal(error.code, 'P001')
  assert.deepEqual([error.line, error.column], [2, 4])
  assert.equal(error.message, "<dsl>:2:4: Expect '('")
})

test('a standalone elif or else cannot open a statement', () => {
  for (const keyword of ['elif (1)', 'else']) {
    const error = rejection(program(`${keyword} { ${W} }\nrender(o0)`))
    assert.equal(error.code, 'P001', keyword)
    assert.deepEqual([error.line, error.column], [2, 1], keyword)
    assert.equal(error.message, '<dsl>:2:1: Expected effect or IO function name', keyword)
  }
})

test('an unclosed if block reports the brace it owes', () => {
  const error = rejection(program(`if (1) {\n${W}\n`))
  assert.equal(error.code, 'P001')
  assert.deepEqual([error.line, error.column], [4, 1])
  assert.equal(error.message, "<dsl>:4:1: Expect '}'")
})

test('a search directive after another statement is P004 at its own line', () => {
  for (const [body, line] of [
    [`${W}\nsearch filter\nrender(o0)`, 3],
    [`let x = 1\nsearch synth\nrender(o0)`, 3],
    [`if (1) { ${W} }\nsearch filter\nrender(o0)`, 3],
  ]) {
    const error = rejection(program(body))
    assert.equal(error.code, 'P004', body)
    assert.equal(error.message, `<dsl>:${line}:1: Only one search directive is allowed per program`, body)
    assert.deepEqual([error.line, error.column], [line, 1], body)
  }
})
