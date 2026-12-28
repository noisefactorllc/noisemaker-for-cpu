import test from 'node:test'
import assert from 'node:assert/strict'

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

test('a closed block comment keeps separating elif and else branches', () => {
  const source = 'search synth\nif (1) {\nnoise().write(o1)\n}\n/* a * b */\nelse {\nnoise().write(o2)\n}\nrender(o0)'
  assert.throws(() => parseDsl(source), (error) => error.name === 'DslError' && error.line === 6 && error.column === 1)
})
