// Arrow-function bodies (`() => expr`) are scanned by the lexer, matching
// upstream's scanArrowSource: the body runs from just after `=>` to the first
// top-level `,`, `;`, newline, closing delimiter or end of input, and nested
// delimiters, quoted strings and comments inside it are skipped rather than
// treated as its end. An arrow whose body is empty, or leaves a delimiter open
// or mismatched, is a lexical error (L001).
//
// The port's tokenizer emits one flat token stream rather than a single FUNC
// token, so the body span is read from the arrow token's `bodyEnd` index, the
// offset at which the body stops.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'
import { DslError } from '../src/dsl/error.js'

const arrowOf = (source) => {
  const tokens = tokenizeDsl(source)
  const token = tokens.find((entry) => entry.type === 'punctuation' && entry.lexeme === '=>')
  assert.ok(token, `no arrow token in ${JSON.stringify(source)}`)
  assert.equal(typeof token.bodyEnd, 'number', `no body end in ${JSON.stringify(source)}`)
  return { tokens, token, body: source.slice(token.index + 2, token.bodyEnd).trim() }
}

const rejection = (source) => {
  try {
    tokenizeDsl(source)
  } catch (error) {
    assert.ok(error instanceof DslError, `${source}: ${error?.name}: ${error?.message}`)
    assert.match(error.message, /^<[^>]+>:\d+:\d+: .+$/, source)
    return error
  }
  assert.fail(`expected a lexical error for ${JSON.stringify(source)}`)
}

test('a nested body is one span that stops at the enclosing top-level comma', () => {
  const source = 'noise(scaleX: () => (time * 2 + Math.sin(time)), scaleY: 3).write(o0)\n'
  const { body } = arrowOf(source)
  assert.equal(body, '(time * 2 + Math.sin(time))')
  // The comma inside the body's parens and the commas of Math.sin's argument
  // list stay in the body; the comma after it ends the body, so the call keeps
  // both arguments and parses.
  const call = parseDsl(source).chains[0].calls[0]
  assert.equal(call.name, 'noise')
  assert.deepEqual(call.args.map((arg) => arg.name), ['scaleX', 'scaleY'])
  assert.equal(call.args[0].value.kind, 'function')
  assert.equal(call.args[0].value.expression.kind, 'binary')
})

test('an indexed array body keeps its brackets and commas', () => {
  const source = 'let f = () => [1, 2][0]\n'
  const { body, tokens } = arrowOf(source)
  assert.equal(body, '[1, 2][0]')
  assert.deepEqual(
    tokens.filter((token) => token.type === 'punctuation').map((token) => token.lexeme),
    ['=', '(', ')', '=>', '[', ',', ']', '[', ']'],
  )
})

test('a closer that belongs to the enclosing construct ends the body', () => {
  // `]` and `}` around the arrow are the array literal's and the block's own
  // closers, not the body's: at depth 0 every closer ends the body, so an arrow
  // inside `[...]` or `{...}` is not reported as a mismatched delimiter.
  const array = 'let a = [() => 1, 2]\n'
  assert.equal(arrowOf(array).body, '1')
  assert.doesNotThrow(() => parseDsl(array))
  assert.equal(arrowOf('let f = () => [1, 2]\n').body, '[1, 2]')
  assert.equal(arrowOf('let o = {a: () => 1}\n').body, '1')
  assert.equal(arrowOf('noise(scaleX: () => 2).write(o0)\n').body, '2')
})

test('a body stops at a top-level newline, semicolon and closing paren', () => {
  assert.equal(arrowOf('let f = () => time * 2\nlet g = 1\n').body, 'time * 2')
  assert.equal(arrowOf('let f = () => time * 2; let g = 1\n').body, 'time * 2')
  assert.equal(arrowOf('noise(scaleX: () => time + 1).write(o0)\n').body, 'time + 1')
  // The tokens after the body are still lexed, so the arrow does not swallow
  // the rest of the program.
  const { tokens } = arrowOf('let f = () => time\nlet g = 1\n')
  assert.deepEqual(tokens.map((token) => token.lexeme), ['let', 'f', '=', '(', ')', '=>', 'time', 'let', 'g', '=', '1', ''])
})

test('a comma or paren inside a quoted string does not end the body', () => {
  const { body } = arrowOf('noise(text: () => "a,b)c" + 1).write(o0)\n')
  assert.equal(body, '"a,b)c" + 1')
  assert.equal(arrowOf("let f = () => 'a(b,c' + 2\n").body, "'a(b,c' + 2")
  // An escaped quote does not close the string, so the delimiter after it stays.
  assert.equal(arrowOf('let f = () => "a\\",b" + 1\n').body, '"a\\",b" + 1')
})

test('a comma or paren inside a block or line comment does not end the body', () => {
  const source = 'noise(scaleX: () => time /* , ) */ * 2).write(o0)\n'
  assert.equal(arrowOf(source).body, 'time /* , ) */ * 2')
  assert.doesNotThrow(() => parseDsl(source))
  assert.equal(arrowOf('let f = () => time // , )\n + 1\n').body, 'time // , )')
})

test('an empty arrow body is L001', () => {
  for (const source of ['let f = () => \n', 'let f = () => )\n', 'noise(scaleX: () => ).write(o0)\n']) {
    const error = rejection(source)
    assert.equal(error.code, 'L001', source)
  }
})

test('an unclosed delimiter inside the body is L001', () => {
  for (const source of [
    'let f = () => (time + 1\n',
    'let f = () => [1, 2\n',
    'let f = () => (time + (1 * 2)\n',
    'let f = () => [1, (2]\n',
    'let f = () => {a: 1\n',
  ]) {
    const error = rejection(source)
    assert.equal(error.code, 'L001', source)
  }
})

test('a mismatched delimiter inside the body is L001', () => {
  for (const source of ['let f = () => (time]\n', 'let f = () => [1, 2)\n', 'let f = () => (time + [1, 2)\n']) {
    const error = rejection(source)
    assert.equal(error.code, 'L001', source)
  }
})

test('a bare arrow with no parameter list is lexed, not rejected as empty', () => {
  // `=>` after a line break has no `()` to introduce it, so it is not the empty
  // scalar-function body that L001 reports; its body still ends at the newline.
  assert.deepEqual(
    tokenizeDsl('a\r\n=>\r\nb').map((token) => token.lexeme),
    ['a', '=>', 'b', ''],
  )
})

test('a body ending in an unterminated string keeps its own L002 diagnosis', () => {
  const error = rejection('let f = () => "open\n')
  assert.equal(error.code, 'L002')
})

test('a multi-line body reports the line and column of the offending delimiter', () => {
  // A triple-quoted string or block comment lets the body continue past a
  // newline; the scan runs ahead of the main loop, so its own line/column must
  // follow the walk rather than stay at the arrow's line.
  const triple = rejection('let f = () => """a\nb""" + (1\n')
  assert.equal(triple.code, 'L001')
  assert.equal(triple.line, 2)
  assert.equal(triple.column, 8)
  const comment = rejection('let f = () => 1 /* a\nb */ + [1\n')
  assert.equal(comment.code, 'L001')
  assert.equal(comment.line, 2)
  assert.equal(comment.column, 8)
  // A mismatch after a multi-line string names the closer, not the opener.
  const mismatched = rejection('let f = () => """a\nb""" + (1]\n')
  assert.equal(mismatched.code, 'L001')
  assert.equal(mismatched.line, 2)
  assert.equal(mismatched.column, 10)
})

test('a body span excludes the spacing before whatever ends it', () => {
  // The body has no marker of its own where the scan stops, so its span must
  // stop after its last token instead of running to the terminator: otherwise
  // the CR of a CRLF line ending, or the blanks before a newline, sit inside it.
  const lf = 'let f = () => 1\r\nlet g = 2\n'
  assert.equal(arrowOf(lf).token.bodyEnd, 'let f = () => 1'.length)
  assert.equal(arrowOf(lf).body, '1')
  assert.equal(arrowOf('let f = () => 1').body, '1')
  assert.equal(arrowOf('let f = () => (time)   \n').body, '(time)')
  assert.doesNotThrow(() => parseDsl(lf))
  // A `,`, `;` or enclosing closer ends the body the same way, so the blanks
  // before it are not body text either.
  const atCloser = (source) => arrowOf(source).body
  assert.equal(atCloser('noise(scaleX: () => time   , scaleY: 2)\n'), 'time')
  assert.equal(atCloser('noise(scaleX: () => time  ).write(o0)\n'), 'time')
  assert.equal(atCloser('let f = () => time   ; let g = 1\n'), 'time')
  assert.equal(atCloser('let a = [() => 1   , 2]\n'), '1')
  assert.equal(atCloser('let o = {a: () => 1   }\n'), '1')
})

test('a lone CR ends a body like any other line ending', () => {
  // 2.x source may use a lone CR as its only line ending, so the scan must stop
  // there: otherwise the body runs on into the next line's tokens.
  const cr = 'let f = () => 1\rlet g = 2\r'
  assert.equal(arrowOf(cr).token.bodyEnd, 'let f = () => 1'.length)
  assert.equal(arrowOf(cr).body, '1')
  // The tokens after the body are still lexed, exactly as the LF form lexes.
  const lexemes = (source) => tokenizeDsl(source).map((token) => token.lexeme)
  assert.deepEqual(lexemes(cr), lexemes('let f = () => 1\nlet g = 2\n'))
  assert.doesNotThrow(() => parseDsl(cr))
  // A CR directly after the arrow is an empty body, the same as a newline.
  assert.equal(rejection('let f = () => \rlet g = 2\r').code, 'L001')
  assert.equal(rejection('noise(scaleX: () => \r).write(o0)\r').code, 'L001')
})

test('a body that is only a comment has no expression and is L001', () => {
  // Comments are skipped by the scan, so neither form supplies the token the
  // body needs; the error still points at the arrow, not at the comment.
  for (const source of [
    'let f = () => /* c */\n',
    'let f = () => // c\n',
    'noise(scaleX: () => /* c */).write(o0)\n',
  ]) {
    const error = rejection(source)
    assert.equal(error.code, 'L001', source)
    assert.equal(error.line, 1, source)
    // The error names the arrow token itself, wherever it sits on the line.
    assert.equal(error.column, source.indexOf('=>') + 1, source)
  }
})

test('a trailing comment after a body is not part of the expression', () => {
  // The comment supplies no token, but it must not push the body past its
  // expression or make the body look empty.
  assert.equal(arrowOf('let f = () => 1 /* c */\n').body, '1 /* c */')
  assert.equal(arrowOf('let f = () => 1 // c\r\n').body, '1 // c')
  assert.doesNotThrow(() => parseDsl('noise(scaleX: () => time /* , ) */).write(o0)\n'))
})

test('an escaped quote does not close a string and leave the body early', () => {
  // The `\\` before the quote escapes it, so the comma and closer inside the
  // literal stay in the body and the `+ 1` is still part of it.
  assert.equal(arrowOf("let f = () => 'a\\',b' + 1\n").body, "'a\\',b' + 1")
  assert.equal(arrowOf('let f = () => "a\\\r\nb" + 1\n').body, '"a\\\r\nb" + 1')
  // A string literal that is the whole body ends at the literal's own quote.
  assert.equal(arrowOf('let f = () => "a)b"\n').body, '"a)b"')
})

test('a body holding a nested arrow ends at the enclosing delimiter', () => {
  // Both arrows are lexed, and each one's body stops at the first top-level
  // closer: the inner body at the call's `)`, the outer body at the same `)`.
  const source = 'noise(scaleX: () => () => 1).write(o0)\n'
  const arrows = tokenizeDsl(source).filter((entry) => entry.type === 'punctuation' && entry.lexeme === '=>')
  assert.equal(arrows.length, 2)
  assert.equal(source.slice(arrows[0].index + 2, arrows[0].bodyEnd).trim(), '() => 1')
  assert.equal(source.slice(arrows[1].index + 2, arrows[1].bodyEnd).trim(), '1')
})
