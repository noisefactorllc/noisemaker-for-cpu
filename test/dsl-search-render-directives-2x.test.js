import assert from 'node:assert/strict'
import test from 'node:test'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'

// Parity target: upstream 2.x reference parser `shaders/src/lang/parser.js`
// (parseSearchDirective / parseRenderDirective), whose rules are reproduced by
// `src/dsl/parser.js`: `search` is the single leading directive, its namespace
// list keeps written order, and `render(oN)` takes exactly one surface 0..7.

const registry = createDefaultRegistry()

const parseError = (source) => {
  try {
    parseDsl(source)
  } catch (error) {
    return error
  }
  throw new Error(`expected a DslError for: ${JSON.stringify(source)}`)
}

const compileError = (source) => {
  try {
    compileDsl(source, registry)
  } catch (error) {
    return error
  }
  throw new Error(`expected a DslError for: ${JSON.stringify(source)}`)
}

test('a multi-namespace search directive parses with every namespace in written order', () => {
  const ast = parseDsl('search synth, filter, mixer\nnoise().write(o0)')
  assert.deepEqual(ast.search, ['synth', 'filter', 'mixer'])

  const plan = compileDsl('search synth, filter, mixer\nnoise().write(o0)', registry)
  assert.deepEqual(plan.search, ['synth', 'filter', 'mixer'])
  assert.equal(plan.chains.length, 1)

  // A single space after each comma is the only separator; no commas are invented.
  const spaced = parseDsl('search  synth,filter,mixer\nnoise().write(o0)')
  assert.deepEqual(spaced.search, ['synth', 'filter', 'mixer'])

  // `render` is a keyword that also names a catalog namespace; it is accepted here.
  const withKeyword = parseDsl('search synth, render\nperlin().pointsEmit().write(o0)')
  assert.deepEqual(withKeyword.search, ['synth', 'render'])
  assert.doesNotThrow(() => compileDsl('search synth, render\nperlin().pointsEmit().write(o0)', registry))
})

test('a duplicate search directive is a located P004 diagnostic, not a merge', () => {
  for (const source of [
    'search synth\nsearch filter\nnoise().write(o0)',
    'search synth, filter\nsearch mixer\nnoise().write(o0)',
    'search synth;\nsearch filter;\nnoise().write(o0)',
    'search render\nsearch synth\nperlin().pointsEmit().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.name, 'DslError', source)
    assert.equal(error.code, 'P004', source)
    assert.match(error.message, /Only one search directive is allowed per program/, source)
    const compiled = compileError(source)
    assert.equal(compiled.message, error.message, source)
  }

  // The diagnostic points at the second `search` keyword itself.
  const error = parseError('search synth\nsearch filter\nnoise().write(o0)')
  assert.deepEqual({ line: error.line, column: error.column }, { line: 2, column: 1 })
})

test('a search directive after a chain statement is a P004 out-of-order diagnostic', () => {
  // No preceding search: the late directive is out of order.
  for (const source of [
    'noise().write(o0)\nsearch synth\nnoise().write(o0)',
    'solid().write(o0)\nsearch filter\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P004', source)
    assert.match(error.message, /'search' directive must appear before other statements/, source)
    assert.equal(compileError(source).message, error.message, source)
  }
  assert.deepEqual(
    { line: parseError('noise().write(o0)\nsearch synth').line, column: parseError('noise().write(o0)\nsearch synth').column },
    { line: 2, column: 1 },
  )

  // A search already seen wins the duplicate wording, still P004 at the late keyword.
  const late = parseError('search synth\nnoise().write(o0)\nsearch filter')
  assert.equal(late.code, 'P004')
  assert.match(late.message, /Only one search directive is allowed per program/)
  assert.deepEqual({ line: late.line, column: late.column }, { line: 3, column: 1 })
  assert.equal(compileError('search synth\nnoise().write(o0)\nsearch filter').message, late.message)
})

test('a trailing comma or an empty search list is an invalid-namespace diagnostic', () => {
  for (const source of [
    'search synth,',
    'search',
    'search ,',
    'search synth, ,',
    'search 3\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.name, 'DslError', source)
    assert.equal(error.code, 'P004', source)
    assert.match(error.message, /Expected namespace after search|invalid namespace/i, source)
  }
  // No empty or `undefined` namespace ever reaches the AST or the planner. A
  // comma that trails its line must not reach across the newline and accept the
  // next statement's head (`noise`) as a namespace: that is a P004, not a chain.
  for (const source of [
    'search synth,\nnoise().write(o0)',
    'search synth, // c\nnoise().write(o0)',
    'search synth,\nfilter\nnoise().write(o0)',
  ]) {
    const error = parseError(source)
    assert.equal(error.code, 'P004', source)
    assert.equal(error.line, 2, source)
    assert.equal(error.column, 1, source)
    assert.equal(compileError(source).code, 'P004', source)
  }
  // A comma that opens the next line is a written continuation, so it still joins.
  assert.deepEqual(parseDsl('search synth\n, filter\nnoise().write(o0)').search, ['synth', 'filter'])

  // An unknown namespace is a P004 from the planner, which owns the catalog.
  const unknown = compileError('search bogus\nnoise().write(o0)')
  assert.equal(unknown.code, 'P004')
  assert.match(unknown.message, /Unknown namespace "bogus" in search directive/)
})

test('every search namespace is validated on its own: a known sibling excuses nothing', () => {
  // Upstream validates each written namespace against its built-in list plus the
  // registered ones, so the FIRST unknown entry is P004 at that entry, in
  // written order — a known entry earlier in the list never rescues a later one.
  for (const [source, namespace, column] of [
    ['search synth, bogus\nnoise().write(o0)', 'bogus', 15],
    ['search synth, synth3\nnoise().write(o0)', 'synth3', 15],
    ['search synth,filter,bogus\nnoise().write(o0)', 'bogus', 21],
    ['search synth, pts, bogus, nope\nnoise().write(o0)', 'pts', 15],
  ]) {
    const error = compileError(source)
    assert.equal(error.name, 'DslError', source)
    assert.equal(error.code, 'P004', source)
    assert.match(error.message, new RegExp(`Unknown namespace "${namespace}" in search directive`), source)
    assert.deepEqual({ line: error.line, column: error.column }, { line: 1, column }, source)
  }
  // Only the first unknown entry is reported; `bogus` follows it.
  assert.doesNotMatch(compileError('search synth, pts, bogus\nnoise().write(o0)').message, /bogus/)

  // A host/custom namespace resolves only when the active registry registers it,
  // and the unknown entry after it is still reported at its own token.
  const host = createDefaultRegistry().register(new EffectDefinition({
    namespace: 'pts', func: 'probe', kind: 'generator', params: {},
    passes: [{ kernel: 'pts/probe/main' }],
  }))
  const plan = compileDsl('search pts, synth, filter, render\nnoise().write(o0)', host)
  assert.deepEqual(plan.search, ['pts', 'synth', 'filter', 'render'])
  const registered = (() => {
    try {
      compileDsl('search synth, pts, bogus, nope\nnoise().write(o0)', host)
    } catch (error) {
      return error
    }
    throw new Error('expected a DslError for the unregistered entry')
  })()
  assert.equal(registered.code, 'P004')
  assert.match(registered.message, /Unknown namespace "bogus" in search directive/)
  assert.deepEqual({ line: registered.line, column: registered.column }, { line: 1, column: 20 })
  // Without the registration the same name is unknown, at its own token.
  const unregistered = compileError('search pts, synth, filter, render\nnoise().write(o0)')
  assert.equal(unregistered.code, 'P004')
  assert.match(unregistered.message, /Unknown namespace "pts" in search directive/)
  assert.deepEqual({ line: unregistered.line, column: unregistered.column }, { line: 1, column: 8 })
})

test('built-in namespaces resolve individually even outside the default registry', () => {
  // io, user and nano are reference built-ins the default catalog does not
  // register, so naming one alone must still be a valid directive.
  for (const namespace of ['io', 'user', 'nano', 'points', 'synth', 'classicNoisedeck']) {
    const plan = compileDsl(`search ${namespace}\nrender(o0)`, registry)
    assert.deepEqual(plan.search, [namespace])
    assert.equal(plan.renderSurface, 'o0')
  }
  assert.deepEqual(compileDsl('search io, user, nano\nrender(o0)', registry).search, ['io', 'user', 'nano'])
})

test('render(o7) targets OutputRef o7 while bad render arguments are diagnostics', () => {
  const ast = parseDsl('search synth\nrender(o7)\nnoise().write(o7)')
  assert.equal(ast.render.kind, 'surface')
  assert.equal(ast.render.name, 'o7')

  const plan = compileDsl('search synth\nrender(o7)\nnoise().write(o7)', registry)
  assert.equal(plan.renderSurface, 'o7')
  assert.equal(plan.ast.render.name, 'o7')

  // render(foo): a bare identifier is not an output reference.
  for (const source of ['search synth\nrender(foo)\nnoise().write(o0)', 'search synth\nrender()\nnoise().write(o0)']) {
    const error = parseError(source)
    assert.equal(error.name, 'DslError', source)
    assert.match(error.message, /Expected surface reference|output reference/i, source)
    assert.equal(compileError(source).message, error.message, source)
  }

  // render(o0, o1): the surface parses, then the argument list must close.
  const extra = parseError('search synth\nrender(o0, o1)\nnoise().write(o0)')
  assert.equal(extra.code, 'P002', extra.message)
  assert.match(extra.message, /Expected "\)"/)
  assert.deepEqual({ line: extra.line, column: extra.column }, { line: 2, column: 10 })
  assert.equal(compileError('search synth\nrender(o0, o1)\nnoise().write(o0)').message, extra.message)
})

test('search and render directives are order-stable and deterministic across repeats', () => {
  const source = 'search synth, filter, mixer\nseed 4\nnoise().write(o0)\nrender(o7)'
  const first = compileDsl(source, registry)
  const second = compileDsl(source, registry)
  assert.deepEqual(first.search, ['synth', 'filter', 'mixer'])
  assert.deepEqual(second.search, first.search)
  assert.equal(first.renderSurface, 'o7')
  assert.equal(second.renderSurface, first.renderSurface)
  assert.deepEqual(first.chains.map((chain) => chain.steps[0].definition.id), second.chains.map((chain) => chain.steps[0].definition.id))
})
