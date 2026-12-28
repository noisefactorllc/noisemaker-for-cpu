// noisemaker 2.x DSL/CSL source text may use a lone CR (`\r`) as its only line
// ending. A CR is ordinary whitespace for line/column counting (LF-only, see
// test/dsl_line_endings.test.js), but it must terminate a `//` comment instead
// of letting the comment swallow the rest of the program. `/* ... */` comments
// end at their `*/` only, so a CR inside one changes nothing.
//
// Uniform/parameter layout order is the declaration order in the source: the
// compiled CSL `uniforms` list and the DSL `params` object keep that order no
// matter which line ending or which argument order produced them.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { compileCsl } from '../src/csl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const EOLS = [['LF', '\n'], ['CR', '\r'], ['CRLF', '\r\n']]
const withEol = (lines, eol) => lines.join('\n').replace(/\n/g, eol)
const registry = createDefaultRegistry()

const tokensOf = (source) => tokenizeDsl(source).map(({ type, lexeme }) => [type, lexeme])

test('a lone CR ends a // comment instead of swallowing the code after it', () => {
  for (const [name, eol] of EOLS) {
    const source = withEol(['// banner render(o1)', 'render(o0) {', '  solid(0.5);', '}'], eol)
    assert.deepEqual(tokensOf(source), [
      ['keyword', 'render'], ['punctuation', '('], ['surface', 'o0'], ['punctuation', ')'],
      ['punctuation', '{'], ['identifier', 'solid'], ['punctuation', '('], ['number', '0.5'],
      ['punctuation', ')'], ['punctuation', ';'], ['punctuation', '}'], ['eof', ''],
    ], name)
  }
})

test('a CR inside a /* */ comment is not an end of comment, and code after */ survives', () => {
  for (const [name, eol] of EOLS) {
    const source = withEol(['/* a', 'b */ noise', 'solid()'], eol)
    assert.deepEqual(tokensOf(source), [
      ['identifier', 'noise'], ['identifier', 'solid'], ['punctuation', '('], ['punctuation', ')'], ['eof', ''],
    ], name)
  }
})

test('CR-only line and column counting stays LF-only, so CR adds no line advance', () => {
  assert.deepEqual(
    tokenizeDsl('// c\rnoise').map(({ type, lexeme, line, column }) => [type, lexeme, line, column]),
    [['identifier', 'noise', 1, 6], ['eof', '', 1, 11]],
  )
  // A block comment absorbs the CR whole: the next token keeps the CR's column.
  assert.deepEqual(
    tokenizeDsl('a/*x\r*/b').map(({ type, lexeme, line, column }) => [type, lexeme, line, column]),
    [['identifier', 'a', 1, 1], ['identifier', 'b', 1, 8], ['eof', '', 1, 9]],
  )
})

test('CR-only programs compile with the same chains and parameter set as LF', () => {
  const program = ['search synth', '// note: noise(o1)', 'noise(scaleX: 2, octaves: 3).write(o0)', 'render(o0)']
  const lf = compileDsl(withEol(program, '\n'), registry)
  for (const [name, eol] of EOLS) {
    const compiled = compileDsl(withEol(program, eol), registry)
    assert.deepEqual(compiled.diagnostics, [], name)
    assert.deepEqual(
      compiled.chains.map((chain) => chain.steps.map((step) => step.definition?.id ?? step.kind)),
      lf.chains.map((chain) => chain.steps.map((step) => step.definition?.id ?? step.kind)),
      name,
    )
    assert.deepEqual(Object.keys(compiled.chains[0].steps[0].params), Object.keys(lf.chains[0].steps[0].params), name)
  }
})

test('DSL parameter layout order is definition order, not argument order or line ending', () => {
  const declarations = ['search synth', 'noise(EXPR).write(o0)', 'render(o0)']
  const compileStep = (eol, args) => compileDsl(withEol(declarations, eol).replace('EXPR', args), registry).chains[0].steps[0]
  const expectedNames = Object.keys(compileStep('\n', '').definition.params)
  // `octaves` is declared before `scaleX`, so writing scaleX first must not reorder them.
  const keys = expectedNames.indexOf('octaves')
  assert.ok(keys >= 0 && expectedNames.indexOf('scaleX') > keys)
  for (const [name, eol] of EOLS) {
    for (const args of ['scaleX: 2, octaves: 3', 'octaves: 3, scaleX: 2']) {
      const step = compileStep(eol, args)
      assert.deepEqual(Object.keys(step.params), expectedNames, `${name} ${args}`)
      assert.deepEqual(step.definition.paramNames, expectedNames, `${name} ${args}`)
    }
  }
})

test('CSL uniform layout order and generated kernel are EOL-independent', () => {
  const lines = [
    '// banner: uniform float hidden;',
    'uniform float scale;',
    '/* block',
    '   spanning */',
    'uniform vec2 offset = vec2(1.0, 2.0);',
    'uniform sampler2D srcTex;',
    'vec4 main() { return texture(srcTex, uv) * scale + vec4(offset, 0.0, 0.0); }',
  ]
  const lf = compileCsl(withEol(lines, '\n'))
  assert.deepEqual(lf.uniforms.map((u) => [u.name, u.type]), [
    ['scale', 'float'], ['offset', 'vec2'], ['srcTex', 'sampler2D'],
  ])
  for (const [name, eol] of EOLS) {
    const compiled = compileCsl(withEol(lines, eol))
    assert.deepEqual(compiled.uniforms.map((u) => [u.name, u.type]), lf.uniforms.map((u) => [u.name, u.type]), name)
    assert.equal(compiled.generatedSource, lf.generatedSource, name)
  }
})
