import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError } from '../src/dsl/error.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

// CPU 2.x DSL block comments: `/* ... */` must swallow `*` and `/` inside the
// body, and an unclosed `/*` at EOF must raise a positioned, non-crashing
// diagnostic pointing at the opener.

const lexemes = (source) => tokenizeDsl(source).filter((token) => token.type !== 'eof').map((token) => token.lexeme)

for (const [label, source, expected] of [
  ['stars and slashes in the body', '/* a * b / c */ noise', ['noise']],
  ['runs of stars', '/* *** */ noise', ['noise']],
  ['separated star slash pairs', '/* * / * / */ noise', ['noise']],
  ['empty body', '/**/ noise', ['noise']],
  ['single star body', '/* * */ noise', ['noise']],
  ['double slash inside', '/* // */ noise', ['noise']],
  ['comment marker inside', '/* /* */ noise', ['noise']],
  ['slash-star-slash', '/*/*/ noise', ['noise']],
  ['multiline body with stars', '/*\n * a / b\n ** */ noise', ['noise']],
  ['CRLF inside the body', '/* a\r\nb */ noise', ['noise']],
]) {
  test(`block comment keeps ${label}`, () => {
    assert.deepEqual(lexemes(source), expected, label)
  })
}

test('comment markers inside string literals are not treated as comments', () => {
  assert.deepEqual(lexemes('"/*" noise'), ['/*', 'noise'])
  assert.deepEqual(lexemes('"*/" noise'), ['*/', 'noise'])
  assert.deepEqual(tokenizeDsl('"/*"')[0].type, 'string')
})

test('a stray */ outside a comment lexes as multiplication and division operators', () => {
  assert.deepEqual(
    tokenizeDsl('noise() */ .write(o0)').map((token) => `${token.type}:${token.lexeme}`),
    ['identifier:noise', 'punctuation:(', 'punctuation:)', 'operator:*', 'operator:/', 'punctuation:.', 'keyword:write', 'punctuation:(', 'surface:o0', 'punctuation:)', 'eof:'],
  )
})

test('tokens after a multiline comment carry accurate line and column', () => {
  const tokens = tokenizeDsl('/*\n * multi\n */ noise', { sourceName: 'pos.dsl' })
  assert.equal(tokens[0].type, 'identifier')
  assert.equal(tokens[0].line, 3)
  assert.equal(tokens[0].column, 5)
  assert.equal(tokens[0].sourceName, 'pos.dsl')
})

for (const [label, source, line, column] of [
  ['open at start of file', '/* open', 1, 1],
  ['open after a token', 'noise() /* open', 1, 9],
  ['open after a line comment line', '// c\n/* open', 2, 1],
  ['open after a closed comment', '/* ok */ /* open', 1, 10],
  ['open on a later line', 'noise()\nxxxx\n  /* open\n more', 3, 3],
  ['open after CRLF newlines', '\r\n\r\n/* open', 3, 1],
  ['open that ends with a single star', '/* a *', 1, 1],
  ['open whose body is one slash', '/*/', 1, 1],
  ['open immediately at EOF', '/*', 1, 1],
  ['unclosed after a block comment body of stars', '/* ** ***', 1, 1],
]) {
  test(`unclosed block comment (${label}) reports the opener position`, () => {
    assert.throws(
      () => tokenizeDsl(source, { sourceName: 'bad.dsl' }),
      (error) => {
        assert.equal(error.name, 'DslError')
        assert.equal(error.sourceName, 'bad.dsl')
        assert.equal(error.line, line, `${label}: line`)
        assert.equal(error.column, column, `${label}: column`)
        assert.equal(error.message, `bad.dsl:${line}:${column}: Unterminated block comment`)
        return true
      },
      label,
    )
  })
}

test('the reported opener position is the unmatched /* and not a later marker', () => {
  const source = 'a /* b\nc /* d'
  assert.throws(() => tokenizeDsl(source), (error) => {
    assert.equal(error.line, 1)
    assert.equal(error.column, 3)
    assert.equal(source.split('\n')[error.line - 1][error.column - 1], '/')
    return true
  })
})

test('unclosed block comment surfaces from parseDsl and compileDsl with a position', () => {
  const source = 'search synth\nseed 3\nnoise() /* open\n.write(o0)\nrender(o0)'
  for (const run of [() => parseDsl(source, { sourceName: 'u.dsl' }), () => compileDsl(source, registry, { sourceName: 'u.dsl' })]) {
    assert.throws(run, (error) => {
      assert.equal(error.name, 'DslError')
      assert.equal(error.line, 3)
      assert.equal(error.column, 9)
      assert.match(error.message, /^u\.dsl:3:9: Unterminated block comment$/)
      return true
    })
  }
})

test('comment bodies with * and / do not disturb parsing or compiled chains', () => {
  const source = [
    'search synth, filter',
    'seed 3',
    '/* a * b / c ** / */',
    'noise(/* * / */ scaleX: 2)',
    '/* *',
    ' */ .write(o0)',
    'render(o0)',
  ].join('\n')
  const ast = parseDsl(source)
  assert.deepEqual(ast.chains[0].calls.map((call) => call.name), ['noise', 'write'])
  const compiled = compileDsl(source, registry)
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(compiled.chains[0].steps[0].params.scaleX, 2)
})

test('a */ split across a newline is not a terminator, so the comment stays open', () => {
  assert.throws(() => tokenizeDsl('/* open *\n/ noise'), (error) => {
    assert.equal(error.message, '<dsl>:1:1: Unterminated block comment')
    return true
  })
  // A `* /` pair with a space is body text; the later `*/` closes the comment.
  assert.doesNotThrow(() => tokenizeDsl('/* a * / b */'))
  assert.equal(tokenizeDsl('/* a * / b */').length, 1)
})

test('a /* with no closing */ at EOF throws rather than returning partial tokens', () => {
  assert.throws(() => tokenizeDsl('noise().write(o0)\n/* never closed'), (error) => {
    assert.equal(error.name, 'DslError')
    assert.equal(error.line, 2)
    assert.equal(error.column, 1)
    return true
  })
})

// --- Canonical 2.x lexer contract (shaders/src/lang/lexer.js:221-235) ---
// The tests above check messages and positions; these pin the rest of the
// contract: the L003 code itself, a stray `*/` failing cleanly out of the
// parser, and comment markers surviving as string text.

const caught = (fn) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  return assert.fail('expected a diagnostic')
}

test('every unclosed /* carries the L003 code, not just an "Unterminated" message', () => {
  for (const [source, line, column] of [
    ['/*', 1, 1],
    ['/* open', 1, 1],
    ['noise() /* open', 1, 9],
    ['/*\nnoise()\n', 1, 1],
    ['noise()\n  /* a\n b', 2, 3],
    ['search synth\n\n   /* body\n * still body\n never closed', 3, 4],
    ['// a\r\n// b\r\n/* open', 3, 1],
    ['/* a *', 1, 1],
    ['/*/', 1, 1],
    ['/**', 1, 1],
    ['/* a /', 1, 1],
    ['/* "', 1, 1],
    ["/* 'a", 1, 1],
    ['/* open *\n/ noise', 1, 1],
  ]) {
    const label = JSON.stringify(source)
    const error = caught(() => tokenizeDsl(source, { sourceName: 'code.dsl' }))
    assert.ok(error instanceof DslError, label)
    assert.equal(error.code, 'L003', label)
    assert.equal(error.line, line, `${label}: line`)
    assert.equal(error.column, column, `${label}: column`)
    // The reported position must land on the `/` that opened the comment.
    assert.equal(source.split('\n')[line - 1].slice(column - 1, column + 1), '/*', `${label}: opener`)
    assert.ok(error.message.startsWith(`code.dsl:${line}:${column}: `), `${label}: ${error.message}`)
  }
})

test('a leading BOM does not shift the L003 position', () => {
  const error = caught(() => tokenizeDsl('\uFEFF/* open', { sourceName: 'bom.dsl' }))
  assert.equal(error.code, 'L003')
  assert.deepEqual([error.line, error.column], [1, 1])
})

test('a stray */ fails out of the parser as a DslError, never a TypeError', () => {
  for (const source of ['*/', '*/ 1', 'search */ synth', 'let a = 1 */', '/* c */ */', 'a*/b']) {
    const label = JSON.stringify(source)
    const error = caught(() => parseDsl(source, { sourceName: 'stray.dsl' }))
    assert.equal(error.name, 'DslError', label)
    assert.ok(error instanceof Error, label)
    assert.ok(!(error instanceof TypeError), `${label}: ${error.name}: ${error.message}`)
    assert.ok(Number.isInteger(error.line) && Number.isInteger(error.column), label)
    assert.ok(typeof error.message === 'string' && error.message.length > 0, label)
  }
  // Same source, same diagnostic: the failure does not depend on lexer state.
  assert.equal(caught(() => parseDsl('*/ 1')).message, caught(() => parseDsl('*/ 1')).message)
})

test('/* and */ are preserved as text in both string forms', () => {
  assert.deepEqual(lexemes("'a /* b */ c'"), ['a /* b */ c'])
  assert.deepEqual(lexemes("'/*'"), ['/*'])
  assert.deepEqual(lexemes("'*/'"), ['*/'])
  assert.deepEqual(lexemes('"a /* b */ c" noise'), ['a /* b */ c', 'noise'])
  assert.deepEqual(lexemes('"""/* a\nb */""" noise'), ['/* a\nb */', 'noise'])
  const quoted = tokenizeDsl('"/* open"')
  assert.equal(quoted[0].type, 'string')
  assert.equal(quoted[0].lexeme, '/* open')
  // A string that only looks like an unclosed comment is not L003.
  assert.doesNotThrow(() => tokenizeDsl('"/* open"'))
  assert.doesNotThrow(() => tokenizeDsl("'*/'"))
})

test('/* is not nested: only the first */ closes, the next is * then /', () => {
  assert.deepEqual(lexemes('/* /* */ */ noise'), ['*', '/', 'noise'])
  assert.deepEqual(lexemes('/* a /* b */ c'), ['c'])
  const [first] = tokenizeDsl('/* /* */ noise').filter((token) => token.type !== 'eof')
  assert.deepEqual([first.line, first.column], [1, 10])
  // The opener left over after the first */ opens a fresh, unclosed comment.
  const rest = caught(() => tokenizeDsl('/* /* */ /* open'))
  assert.equal(rest.code, 'L003')
  assert.deepEqual([rest.line, rest.column], [1, 10])
})

test('a closed block comment keeps separating elif and else branches', () => {
  const source = 'search synth\nif (1) {\nnoise().write(o1)\n}\n/* a * b */\nelse {\nnoise().write(o2)\n}\nrender(o0)'
  assert.throws(() => parseDsl(source), (error) => error.name === 'DslError' && error.line === 6 && error.column === 1)
})

// The scalar arrow body has its own scanner, so an unclosed `/*` inside it is a
// second path to L003 and must report the same opener position.
test('an unclosed /* inside a scalar arrow body reports L003 at its own opener', () => {
  for (const source of [
    'let f = () => 1 /* open',
    'let f = () => 1 /*',
    'let f = () /* open',
    'let f = () => /* open',
    'let f = () => 1 /* a\nb',
    'let f = () => 1 /* a */ /* open',
  ]) {
    const label = JSON.stringify(source)
    const error = caught(() => tokenizeDsl(source, { sourceName: 'arrow.dsl' }))
    assert.equal(error.code, 'L003', label)
    const opener = source.lastIndexOf('/*')
    assert.deepEqual([error.line, error.column], [source.slice(0, opener).split('\n').length, opener - source.slice(0, opener).lastIndexOf('\n')], `${label}: ${error.message}`)
    assert.equal(error.message, `arrow.dsl:${error.line}:${error.column}: Unterminated block comment`, label)
  }
})

test('an unclosed /* is located on the same characters under LF, CRLF and CR', () => {
  // Only LF advances a line, so the same source retargeted to another line
  // ending may move the reported line/column but never the opener it names.
  const lf = '// a\n// b\n/* open'
  const locate = (source) => caught(() => tokenizeDsl(source, { sourceName: 'eol.dsl' }))
  const expected = locate(lf)
  assert.equal(expected.code, 'L003')
  assert.deepEqual([expected.line, expected.column], [3, 1])
  const crlf = locate(lf.replace(/\n/g, '\r\n'))
  assert.deepEqual([crlf.line, crlf.column, crlf.message], [3, 1, expected.message])
  const cr = lf.replace(/\n/g, '\r')
  const crOnly = locate(cr)
  // The lone CRs are one column each, so the opener sits on line 1 at the
  // offset of its `/` and the rest of the message is unchanged.
  assert.deepEqual([crOnly.line, crOnly.column], [1, cr.lastIndexOf('/*') + 1])
  assert.equal(crOnly.message, 'eol.dsl:1:11: Unterminated block comment')
})

test('an unclosed /* in an arrow body keeps its position under any line ending', () => {
  // The arrow body scan sees a CR as a body-ending line break, but the opener
  // is always before it, so all three line endings name the same coordinates.
  for (const lf of ['let f = () => 1 /* open', 'let f = () => 1 /* a\nb', 'let f = () => 1 /* a */ /* open']) {
    const at = (source) => {
      const error = caught(() => tokenizeDsl(source, { sourceName: 'arrow-eol.dsl' }))
      return [error.code, error.line, error.column, error.message]
    }
    const expected = at(lf)
    assert.equal(expected[0], 'L003', JSON.stringify(lf))
    assert.deepEqual(at(lf.replace(/\n/g, '\r\n')), expected, `${JSON.stringify(lf)}: CRLF`)
    assert.deepEqual(at(lf.replace(/\n/g, '\r')), expected, `${JSON.stringify(lf)}: CR`)
  }
})

test('a closed block comment inside a scalar arrow body does not end the body early', () => {
  const source = 'let f = () => 1 /* a\nb */ \nlet g = 2'
  const arrow = tokenizeDsl(source).find((token) => token.lexeme === '=>')
  // The body runs past the newline inside the comment and stops at its last
  // token, so the span is exactly the body text, not a bound either side of it.
  assert.equal(source.slice(arrow.index + 2, arrow.bodyEnd).trim(), '1 /* a\nb */')
  const trailing = tokenizeDsl('let f = () => 1 /* a */ + 2').filter((token) => token.type !== 'eof').map((token) => token.lexeme)
  assert.deepEqual(trailing, ['let', 'f', '=', '(', ')', '=>', '1', '+', '2'])
})
