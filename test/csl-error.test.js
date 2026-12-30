import test from 'node:test'
import assert from 'node:assert/strict'

import { CslError } from '../src/csl/error.js'
import { tokenizeCsl } from '../src/csl/tokenize.js'
import { parseCsl } from '../src/csl/parser.js'
import { checkCsl } from '../src/csl/types.js'
import { formatDiagnostic } from '../src/diagnostic/format.js'

// `new CslError(message, location)` is the only diagnostic type the CSL lane
// raises, and its header (`name:line:column: message`) is what users and tests
// match on. These cases exercise the constructor directly: a location can come
// from a token, from a caller, or from a polluted prototype, so the header must
// survive every shape without losing its position format.

test('the default location renders the placeholder header', () => {
  const error = new CslError('boom')
  assert.equal(error.message, '<csl>:1:1: boom')
  assert.deepEqual(
    [error.name, error.sourceName, error.line, error.column],
    ['CslError', '<csl>', 1, 1],
  )
  assert.ok(error instanceof SyntaxError)
  assert.ok(error instanceof Error)
})

test('a well-formed location is reproduced verbatim', () => {
  const error = new CslError('Unknown identifier "x"', { sourceName: 'shader.csl', line: 7, column: 12 })
  assert.equal(error.message, 'shader.csl:7:12: Unknown identifier "x"')
  assert.deepEqual([error.sourceName, error.line, error.column], ['shader.csl', 7, 12])
})

test('a missing, null or primitive location still yields a located header', () => {
  for (const location of [undefined, null, 0, 5, 'ab', true, Symbol('loc'), () => {}]) {
    const error = new CslError('boom', location)
    assert.equal(error.message, '<csl>:1:1: boom', String(location))
    assert.deepEqual([error.line, error.column], [1, 1], String(location))
  }
})

test('non-finite, negative, fractional and non-numeric coordinates fall back to 1', () => {
  const rejected = [NaN, Infinity, -Infinity, 0, -1, 1.5, '3', null, undefined, [], {}, 2n]
  for (const bad of rejected) {
    const error = new CslError('boom', { sourceName: 's.csl', line: bad, column: bad })
    assert.equal(error.message, 's.csl:1:1: boom', String(bad))
    assert.deepEqual([error.line, error.column], [1, 1], String(bad))
  }
  // A single bad coordinate must not discard the good one.
  const mixed = new CslError('boom', { line: 4, column: NaN })
  assert.equal(mixed.message, '<csl>:4:1: boom')
  assert.deepEqual([mixed.line, mixed.column], [4, 1])
})

test('an unusable source name falls back to the placeholder', () => {
  for (const name of [null, undefined, 0, '', {}, [], Symbol('n')]) {
    assert.equal(new CslError('boom', { sourceName: name }).sourceName, '<csl>', String(name))
  }
  assert.equal(new CslError('boom', { sourceName: 'a:b.c' }).message, 'a:b.c:1:1: boom')
})

test('an inherited or polluted location field is never used', () => {
  const poisoned = { sourceName: 'evil.csl', line: 99, column: 99 }
  const inherited = new CslError('boom', Object.create(poisoned))
  assert.equal(inherited.message, '<csl>:1:1: boom')
  assert.deepEqual([inherited.sourceName, inherited.line, inherited.column], ['<csl>', 1, 1])

  // Deleting from the prototype keeps the constructor total for every caller.
  const saved = {}
  for (const key of Object.keys(poisoned)) {
    saved[key] = Object.getOwnPropertyDescriptor(Object.prototype, key)
    Object.defineProperty(Object.prototype, key, { value: poisoned[key], configurable: true })
  }
  try {
    const polluted = new CslError('boom', {})
    assert.equal(polluted.message, '<csl>:1:1: boom')
    assert.deepEqual([polluted.sourceName, polluted.line, polluted.column], ['<csl>', 1, 1])
  } finally {
    for (const key of Object.keys(poisoned)) {
      if (saved[key]) Object.defineProperty(Object.prototype, key, saved[key])
      else delete Object.prototype[key]
    }
  }
})

test('an accessor location field is evaluated once and may not throw', () => {
  let reads = 0
  const error = new CslError('boom', {
    get line() {
      reads += 1
      return 3
    },
    column: 2,
  })
  assert.equal(reads, 1)
  assert.equal(error.message, '<csl>:3:2: boom')

  // A location read is confined to the fields: a getter that throws for an
  // unrelated key is never consulted.
  const trap = new Proxy({}, {
    get() {
      throw new Error('location must not be probed')
    },
  })
  assert.equal(new CslError('boom', trap).message, '<csl>:1:1: boom')
})

test('the message body is preserved exactly, including separators', () => {
  const body = 'Expected ")" but found "}"'
  assert.equal(new CslError(body).message, `<csl>:1:1: ${body}`)
  assert.equal(new CslError('').message, '<csl>:1:1: ')
  const nonString = new CslError(42).message
  assert.equal(nonString, '<csl>:1:1: 42')
})

test('the stack keeps the diagnostic header and names the raising code', () => {
  function raise() {
    throw new CslError('boom', { sourceName: 's.csl', line: 2, column: 3 })
  }
  try {
    raise()
    assert.fail('expected a CslError')
  } catch (error) {
    assert.ok(error instanceof CslError)
    assert.equal(error.name, 'CslError')
    const frames = error.stack.split('\n')
    assert.equal(frames[0], 'CslError: s.csl:2:3: boom')
    assert.ok(frames.some((frame) => frame.includes('raise')), error.stack)
    // The constructor's own internal frames are trimmed, not the caller's.
    assert.ok(!frames.some((frame) => frame.includes('/csl/error.js')), error.stack)
  }
})

test('a non-writable prototype field cannot turn the diagnostic into a TypeError', () => {
  // Assigning through a poisoned prototype throws, so the constructor must not
  // depend on plain assignment for these fields.
  for (const key of ['sourceName', 'line', 'column']) {
    Object.defineProperty(Object.prototype, key, { value: 9, writable: false, configurable: true })
    try {
      const error = new CslError('boom', {})
      assert.equal(error.message, '<csl>:1:1: boom', key)
      assert.deepEqual([error.sourceName, error.line, error.column], ['<csl>', 1, 1], key)
    } finally {
      delete Object.prototype[key]
    }
  }
})

test('the formatter header keeps the source name the error carries', () => {
  const source = 'float a = 1;\n'
  const error = new CslError('boom', { sourceName: 's.csl', line: 1, column: 5 })
  const { lines } = formatDiagnostic(error, source)
  assert.equal(lines[0], 's.csl:1:5: boom')
  // The formatter strips the embedded position, so it must appear once.
  assert.equal(lines[0].split('s.csl:').length - 1, 1)
})

// The constructor is only as good as the locations the pipeline hands it, so
// each stage is checked end to end: token position, parser blame, type error.
function caught(fn) {
  try {
    fn()
  } catch (error) {
    return error
  }
  assert.fail('expected a CslError')
}

test('lexer, parser and checker locations keep the located header contract', () => {
  const lexical = caught(() => tokenizeCsl('float a = 1e;', { sourceName: 'edge.csl' }))
  assert.ok(lexical instanceof CslError)
  assert.deepEqual([lexical.sourceName, lexical.line, lexical.column], ['edge.csl', 1, 11])
  assert.equal(lexical.message, 'edge.csl:1:11: Invalid numeric exponent')

  const syntax = caught(() => parseCsl('vec4 main( { return vec4(0.0); }'))
  assert.ok(syntax instanceof CslError)
  assert.equal(syntax.sourceName, '<csl>')
  assert.ok(Number.isInteger(syntax.line) && syntax.line >= 1, syntax.message)
  assert.ok(Number.isInteger(syntax.column) && syntax.column >= 1, syntax.message)
  assert.match(syntax.message, /^<csl>:\d+:\d+: /)

  const typed = caught(() => checkCsl(parseCsl('vec4 main() { return 1; }', { sourceName: 't.csl' })))
  assert.ok(typed instanceof CslError)
  assert.equal(typed.sourceName, 't.csl')
  assert.match(typed.message, /^t\.csl:1:15: Cannot return int from vec4 function$/)
})

// A token location always carries an extra `index`; the header must not leak it.
test('a token location formats exactly its three header fields', () => {
  const [token] = tokenizeCsl('\n  float', { sourceName: 'pos.csl' })
  const error = new CslError('boom', {
    sourceName: token.sourceName,
    line: token.line,
    column: token.column,
    index: token.index,
  })
  assert.equal(error.message, 'pos.csl:2:3: boom')
  assert.equal(Object.hasOwn(error, 'index'), false)
})
