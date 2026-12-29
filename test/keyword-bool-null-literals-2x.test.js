// Boolean and null-ish words in the 2.x DSL: only the exact lowercase words
// `true` and `false` are boolean literals. `null`/`none` are ordinary
// identifiers that a value position carries as identifier nodes, and no word is
// normalized across case or a suffix (`True`, `NULL`, `none0` stay identifiers).
// Reserved directive words are lowercase only, so `SEARCH`/`LET`/`SUBCHAIN` are
// not directives and `RENDER(o0)` is an ordinary call.
import test from 'node:test'
import assert from 'node:assert/strict'

import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { parseDsl } from '../src/dsl/parser.js'

const lex = (source) => tokenizeDsl(source).map(({ type, lexeme }) => [type, lexeme])
const program = (body) => `search synth\n${body}\nrender(o0)`
const firstCallArgs = (body) => parseDsl(program(body)).chains[0].calls[0].args

test('lowercase true and false are the only boolean keyword tokens', () => {
  for (const word of ['true', 'false']) {
    const tokens = tokenizeDsl(word)
    assert.deepEqual(tokens.map(({ type, lexeme }) => [type, lexeme]), [['keyword', word], ['eof', '']], word)
    // A keyword token carries its spelling, not a pre-baked JS value.
    assert.equal(tokens[0].value, undefined, word)
  }
  assert.deepEqual(lex('true false'), [['keyword', 'true'], ['keyword', 'false'], ['eof', '']])
  assert.deepEqual(lex('true,false'), [
    ['keyword', 'true'], ['punctuation', ','], ['keyword', 'false'], ['eof', ''],
  ])
})

test('case and suffix variants of true/false stay single identifiers', () => {
  for (const word of ['True', 'False', 'TRUE', 'FALSE', 'tRue', 'FaLsE', 'true1', 'false_', 'trueValue', 'FALSEY']) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
})

test('true and false parse to boolean primitives; variants parse to identifier nodes', () => {
  const ast = parseDsl(program('let a = true\nlet b = false\nlet c = True'))
  assert.deepEqual(ast.bindings.map((binding) => binding.name), ['a', 'b', 'c'])
  assert.equal(ast.bindings[0].value, true)
  assert.equal(ast.bindings[1].value, false)
  assert.equal(typeof ast.bindings[0].value, 'boolean')
  assert.equal(typeof ast.bindings[1].value, 'boolean')
  const variant = ast.bindings[2].value
  assert.equal(variant.kind, 'identifier')
  assert.equal(variant.name, 'True')

  assert.deepEqual(firstCallArgs('noise(wrap: true, ridges: false).write(o0)').map((arg) => [arg.name, arg.value]), [
    ['wrap', true], ['ridges', false],
  ])
  const capitalized = firstCallArgs('noise(wrap: True, ridges: FALSE).write(o0)')
  assert.deepEqual(capitalized.map((arg) => [arg.name, arg.value.kind, arg.value.name]), [
    ['wrap', 'identifier', 'True'], ['ridges', 'identifier', 'FALSE'],
  ])
  const suffixed = firstCallArgs('noise(wrap: true1, ridges: false_).write(o0)')
  assert.deepEqual(suffixed.map((arg) => [arg.value.kind, arg.value.name]), [
    ['identifier', 'true1'], ['identifier', 'false_'],
  ])
})

test('null and none lex and parse as plain identifiers, never as literals', () => {
  for (const word of ['null', 'none', 'NULL', 'None', 'nullx', 'none0']) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
  assert.deepEqual(lex('null none'), [['identifier', 'null'], ['identifier', 'none'], ['eof', '']])

  const args = firstCallArgs('noise(wrap: null, ridges: none).write(o0)')
  assert.deepEqual(args.map((arg) => [arg.name, arg.value.kind, arg.value.name]), [
    ['wrap', 'identifier', 'null'], ['ridges', 'identifier', 'none'],
  ])
  assert.equal(args[0].value.value, undefined)

  const variants = firstCallArgs('noise(wrap: NULL, ridges: None, seed: nullx, octaves: none0).write(o0)')
  assert.deepEqual(variants.map((arg) => [arg.value.kind, arg.value.name]), [
    ['identifier', 'NULL'], ['identifier', 'None'], ['identifier', 'nullx'], ['identifier', 'none0'],
  ])

  // `null` is still a usable identifier name in a `let` position, as upstream.
  const bound = parseDsl(program('let null = 2\nnoise(seed: null).write(o0)'))
  assert.equal(bound.bindings.length, 1)
  assert.equal(bound.bindings[0].name, 'null')
  assert.equal(bound.bindings[0].value, 2)
  assert.equal(bound.chains[0].calls[0].args[0].value.name, 'null')
})

test('control-flow words are lowercase keywords; mixed case is an identifier', () => {
  for (const word of ['if', 'elif', 'else', 'break', 'continue', 'return']) {
    assert.deepEqual(lex(word), [['keyword', word], ['eof', '']], word)
  }
  for (const word of ['If', 'ELIF', 'Else', 'BREAK', 'Continue', 'RETURN']) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
})

test('directive keywords are lowercase only: uppercase forms are not directives', () => {
  assert.deepEqual(lex('SEARCH synth'), [['identifier', 'SEARCH'], ['identifier', 'synth'], ['eof', '']])
  assert.deepEqual(lex('LET'), [['identifier', 'LET'], ['eof', '']])
  assert.deepEqual(lex('SUBCHAIN'), [['identifier', 'SUBCHAIN'], ['eof', '']])

  // Uppercase `SEARCH` opens no program: the parser sees a bare identifier.
  assert.throws(() => parseDsl('SEARCH synth\nnoise().write(o0)\nrender(o0)'))
  assert.throws(() => parseDsl('search synth\nLET a = 2\nnoise().write(o0)\nrender(o0)'))
  assert.throws(() => parseDsl('search synth\nsubchain(name: "s") { .invert() }\nrender(o0)'))

  // `RENDER(o0)` is a plain chain call, so the program has no render directive.
  const ast = parseDsl('search synth\nnoise().write(o0)\nRENDER(o0)')
  assert.equal(ast.render, null)
  assert.deepEqual(ast.chains.map((chain) => chain.calls.map((call) => [call.kind, call.name])), [
    [['Call', 'noise'], ['Call', 'write']],
    [['Call', 'RENDER']],
  ])
})

test('prefixed and suffixed directive names stay plain identifiers', () => {
  for (const word of ['let_x', 'search2', 'render_out', 'renderTarget', 'search_']) {
    assert.deepEqual(lex(word), [['identifier', word], ['eof', '']], word)
  }
  const ast = parseDsl(program('let let_x = 2\nnoise().search2().render_out().write(o0)'))
  assert.deepEqual(ast.bindings.map((binding) => [binding.name, binding.value]), [['let_x', 2]])
  assert.deepEqual(ast.chains[0].calls.map((call) => call.name), ['noise', 'search2', 'render_out', 'write'])
  assert.notEqual(ast.render, null)
})
