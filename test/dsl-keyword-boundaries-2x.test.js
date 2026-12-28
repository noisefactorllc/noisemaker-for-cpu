// Reserved-word boundaries in the 2.x DSL lexer: a keyword is recognized only
// when the whole word is the keyword, so `trueValue`, `let_1`, `write3d_buf`
// and friends stay single identifiers instead of splitting into keyword +
// suffix. Keyword matching is case-sensitive, and the reserved words keep their
// meaning: `true`/`false` are booleans in `let` and in effect arguments, and
// `subchain` opens a block only after a '.' in a chain.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const RESERVED = [
  'search', 'let', 'render', 'write', 'write3d', 'true', 'false', 'subchain',
  'if', 'elif', 'else', 'break', 'continue', 'return',
]
const PREFIXED = [
  'trueValue', 'falsehood', 'searchPath', 'let_1', 'renderTarget', 'writeMode',
  'write3d_buf', 'if_cond', 'elifChain', 'elsewhere', 'returnVal',
  'subchains', 'search_', 'breakpoint', 'continueFlag', 'letter',
]
const MIXED_CASE = ['TRUE', 'FALSE', 'True', 'False', 'Search', 'Let', 'Render', 'Subchain', 'Write3D', 'If']

const registry = createDefaultRegistry()
const lex = (source) => tokenizeDsl(source).map(({ type, lexeme }) => [type, lexeme])

test('each reserved word is one keyword token with its spelling preserved', () => {
  for (const word of RESERVED) {
    assert.deepEqual(lex(word), [['keyword', word], ['eof', '']], word)
  }
})

test('keyword-prefixed identifiers are one identifier token, not keyword + suffix', () => {
  for (const word of PREFIXED) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
  // Adjacent identifiers still split on whitespace only, never on a keyword prefix.
  assert.deepEqual(lex('trueValue falsehood'), [['identifier', 'trueValue'], ['identifier', 'falsehood'], ['eof', '']])
  assert.deepEqual(lex('write3d_buf o0'), [['identifier', 'write3d_buf'], ['surface', 'o0'], ['eof', '']])
})

test('keyword words next to punctuation and each other stay standalone', () => {
  assert.deepEqual(lex('write3d'), [['keyword', 'write3d'], ['eof', '']])
  assert.deepEqual(lex('write3d_buf'), [['identifier', 'write3d_buf'], ['eof', '']])
  assert.deepEqual(lex('true,false'), [['keyword', 'true'], ['punctuation', ','], ['keyword', 'false'], ['eof', '']])
  assert.deepEqual(lex('let_1(if_cond)'), [
    ['identifier', 'let_1'], ['punctuation', '('], ['identifier', 'if_cond'], ['punctuation', ')'], ['eof', ''],
  ])
})

test('reserved words are case-sensitive: mixed case is an identifier', () => {
  for (const word of MIXED_CASE) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
})

test('true and false parse to booleans in let bindings and effect arguments', () => {
  const ast = parseDsl('search synth\nlet a = true\nlet b = false\nnoise(wrap: true, ridges: false).write(o0)\nrender(o0)')
  assert.deepEqual(ast.bindings.map((binding) => [binding.name, binding.value]), [['a', true], ['b', false]])
  const params = ast.chains[0].calls[0].args.map((arg) => [arg.name, arg.value])
  assert.deepEqual(params, [['wrap', true], ['ridges', false]])

  const compiled = compileDsl(
    'search synth\nlet a = true\nlet b = false\nnoise(wrap: a, ridges: b).write(o0)\nrender(o0)',
    registry,
  )
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(compiled.chains[0].steps[0].params.wrap, true)
  assert.equal(compiled.chains[0].steps[0].params.ridges, false)
})

test('keyword-prefixed and mixed-case names bind and resolve as plain identifiers', () => {
  const source = [
    'search synth',
    'let trueValue = true',
    'let falsehood = false',
    'let TRUE = false',
    'let let_1 = 3',
    'noise(wrap: trueValue, ridges: falsehood, octaves: let_1, seed: 2).write(o0)',
    'noise(ridges: TRUE).write(o1)',
    'render(o0)',
  ].join('\n')
  const ast = parseDsl(source)
  assert.deepEqual(ast.bindings.map((binding) => binding.name), ['trueValue', 'falsehood', 'TRUE', 'let_1'])
  assert.deepEqual(ast.bindings.map((binding) => binding.value), [true, false, false, 3])
  assert.equal(ast.chains[0].calls[0].args[0].value.kind, 'identifier')
  assert.equal(ast.chains[0].calls[0].args[0].value.name, 'trueValue')

  const compiled = compileDsl(source, registry)
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(compiled.chains[0].steps[0].params.wrap, true)
  assert.equal(compiled.chains[0].steps[0].params.ridges, false)
  assert.equal(compiled.chains[0].steps[0].params.octaves, 3)
  assert.equal(compiled.chains[1].steps[0].params.ridges, false)
})

test('subchain opens a block only after a dot; a prefixed name is an ordinary call', () => {
  const ast = parseDsl('search synth, filter\nnoise().subchain(name: "s") { .invert() }.write(o0)\nrender(o0)')
  const calls = ast.chains[0].calls
  assert.deepEqual(calls.map((call) => call.kind), ['Call', 'Subchain', 'Call'])
  assert.equal(calls[1].name, 's')
  assert.deepEqual(calls[1].body.map((call) => call.name), ['invert'])

  const prefixed = parseDsl('search synth\nnoise().subchains().write(o0)\nrender(o0)')
  assert.deepEqual(prefixed.chains[0].calls.map((call) => [call.kind, call.name]), [
    ['Call', 'noise'], ['Call', 'subchains'], ['Call', 'write'],
  ])
  // Without a leading dot, `subchain` is not a chain step.
  assert.throws(() => parseDsl('search synth\nsubchain(name: "s") { .invert() }\nrender(o0)'))
})
