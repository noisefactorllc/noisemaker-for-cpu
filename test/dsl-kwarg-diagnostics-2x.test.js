import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// Canonical Noisemaker 2.x argument-list behaviour (shaders/src/lang/parser.js
// `parseCall`, which parses ordinary calls with `allowMixed = true`, and
// shaders/src/lang/validator.js, which reports an unknown keyword argument as
// S001 at the call site and lets the last of two identical keywords win):
//   * a positional written after a keyword is legal and fills the next free slot
//     in declaration order (so `noise(scaleX: 2, 4)` binds type = 4);
//   * a keyword written twice keeps the last value and claims one slot;
//   * a named argument naming no declared parameter is an error, reported once
//     at the effect-name token of the call, even when the same call repeats a
//     keyword or writes positionals after it;
//   * positional-then-keyword calls bind exactly by name.
// The registry is the shipped CPU catalog, so `noise` declares
// type, octaves, scaleX, scaleY, seed, wrap, ridges, loopOffset, loopScale,
// speed, colorMode, hueRotation, hueRange; `posterize` declares
// levels, gamma, antialias; `solid` declares color, alpha.

const registry = createDefaultRegistry()

function source(body, search = 'synth, filter') {
  return `search ${search}\nseed 3\n${body}\nrender(o0)\n`
}

function compile(body, search) {
  return compileDsl(source(body, search), registry)
}

function stepOf(body, index = 0) {
  return compile(body).chains[0].steps[index]
}

function errorOf(body, search) {
  try {
    compile(body, search)
  } catch (error) {
    return error
  }
  assert.fail(`expected ${body} to be refused`)
}

// The zero-based index of `needle` inside the statement's own source line.
function columnOf(body, needle, occurrence = 1) {
  const line = source(body).split('\n')[2]
  let index = -1
  for (let seen = 0; seen < occurrence; seen += 1) index = line.indexOf(needle, index + 1)
  return index + 1
}

test('a positional after a keyword fills the next free slot, not the keyword slot', () => {
  // `scaleX: 2` claims the third slot; the trailing positional takes the first
  // slot still free in declaration order, `type`.
  const step = stepOf('noise(scaleX: 2, 4).write(o0)')
  assert.equal(step.params.scaleX, 2)
  assert.equal(step.params.type, 4)
  assert.equal(step.params.octaves, step.definition.params.octaves.default)
  assert.deepEqual([...step.explicitParams], ['type', 'scaleX'])

  // A leading keyword does not shift the positional cursor past one free slot.
  const two = stepOf('noise(type: 9, 5, 6).write(o0)')
  assert.equal(two.params.type, 9)
  assert.equal(two.params.octaves, 5)
  assert.equal(two.params.scaleX, 6)

  // The parser records the mixed mode and keeps source order for the arguments.
  const ast = parseDsl('search synth\nnoise(scaleX: 2, 4)\n')
  const call = ast.chains[0].calls[0]
  assert.equal(call.argMode, 'mixed')
  assert.deepEqual(call.args.map((arg) => arg.name), ['scaleX', null])
})

test('a positional after a keyword is accepted mid-chain too', () => {
  const step = stepOf('noise(seed: 1).posterize(gamma: 2, 4).write(o0)', 1)
  assert.deepEqual(step.params, { levels: 4, gamma: 2, antialias: true })
})

test('a keyword naming no parameter is refused, positional after it or not', () => {
  // `scale` is not a noise parameter (the canonical names are scaleX/scaleY),
  // so the call is rejected at the call site whether a positional follows it,
  // precedes it, or is absent.
  for (const body of [
    'noise(scale: 2, 4).write(o0)',
    'noise(4, scale: 2).write(o0)',
    'noise(scale: 2).write(o0)',
  ]) {
    const error = errorOf(body)
    assert.equal(error.code, 'S001', body)
    assert.match(error.message, /Unknown parameter "scale" for synth\/noise/)
    assert.match(error.message, /accepted: type, octaves, scaleX, scaleY/)
    assert.deepEqual({ line: error.line, column: error.column }, { line: 3, column: 1 }, body)
    assert.equal(columnOf(body, 'noise', 1), 1)
  }
})

test('an unknown keyword is refused at the call site with line and column', () => {
  const head = errorOf('noise(type: 1, nope: 2).write(o0)')
  assert.equal(head.code, 'S001')
  assert.match(head.message, /Unknown parameter "nope" for synth\/noise; accepted: type, octaves/)
  assert.deepEqual({ line: head.line, column: head.column }, { line: 3, column: 1 })

  const tail = errorOf('noise(seed: 1).posterize(nope: 3).write(o0)')
  assert.equal(tail.code, 'S001')
  assert.match(tail.message, /Unknown parameter "nope" for filter\/posterize; accepted: levels, gamma, antialias/)
  // The column is the effect name's own token: `posterize` starts at col 16.
  assert.deepEqual({ line: tail.line, column: tail.column }, { line: 3, column: 16 })
  assert.equal(columnOf('noise(seed: 1).posterize(nope: 3).write(o0)', 'posterize'), 16)

  // The report stays on the call's first line when the arguments span lines.
  const wrapped = errorOf('noise(\n  type: 1,\n  nope: 2\n).write(o0)')
  assert.equal(wrapped.code, 'S001')
  assert.deepEqual({ line: wrapped.line, column: wrapped.column }, { line: 3, column: 1 })

  // A keyword that merely differs in case is unknown, not a near-miss.
  const cased = errorOf('noise(Seed: 1).write(o0)')
  assert.equal(cased.code, 'S001')
  assert.match(cased.message, /Unknown parameter "Seed"/)

  // An unknown keyword outranks a duplicate keyword in the same call.
  const both = errorOf('noise(seed: 1, seed: 2, nope: 3).write(o0)')
  assert.equal(both.code, 'S001')
  assert.match(both.message, /Unknown parameter "nope"/)
})

test('a duplicate keyword keeps the last value and claims one slot', () => {
  const head = stepOf('noise(seed: 1, seed: 9).write(o0)')
  assert.equal(head.params.seed, 9)
  assert.deepEqual([...head.explicitParams], ['seed'])

  // The duplicate still occupies exactly one slot, so the trailing positional
  // lands on octaves, the next free slot, and not one further on.
  const mixed = stepOf('noise(2, seed: 3, seed: 7, 4).write(o0)')
  assert.equal(mixed.params.type, 2)
  assert.equal(mixed.params.seed, 7)
  assert.equal(mixed.params.octaves, 4)
  assert.deepEqual([...mixed.explicitParams], ['type', 'octaves', 'seed'])

  const tail = stepOf('noise(seed: 1).posterize(gamma: 1, gamma: 3).write(o0)', 1)
  assert.equal(tail.params.gamma, 3)
  assert.equal(tail.params.levels, tail.definition.params.levels.default)

  // A duplicate is a last-wins value, not a second diagnostic: the program
  // compiles with no warning or error for it.
  assert.deepEqual(compile('noise(seed: 1, seed: 2).write(o0)').diagnostics, [])

  // Each occurrence keeps its own token location, so a later pass can report
  // either one accurately.
  const ast = parseDsl('search synth\nnoise(seed: 1, 4, seed: 2)\n')
  const args = ast.chains[0].calls[0].args
  assert.equal(ast.chains[0].calls[0].argMode, 'mixed')
  assert.deepEqual(args.map((arg) => arg.name), ['seed', null, 'seed'])
  assert.deepEqual(
    args.map((arg) => (arg.nameLoc ? `${arg.nameLoc.line}:${arg.nameLoc.column}` : null)),
    ['2:7', null, '2:19'],
  )
  assert.deepEqual(args.map((arg) => `${arg.loc.line}:${arg.loc.column}`), ['2:13', '2:16', '2:25'])
})

test('positional-then-keyword calls keep exact parameter bindings', () => {
  const step = stepOf('noise(4, seed: 2).write(o0)')
  assert.equal(step.params.type, 4)
  assert.equal(step.params.seed, 2)
  assert.equal(step.params.octaves, step.definition.params.octaves.default)
  assert.deepEqual([...step.explicitParams], ['type', 'seed'])

  const solid = stepOf('solid(#ff0000, alpha: 0.25).write(o0)')
  assert.deepEqual(solid.params.color, [1, 0, 0])
  assert.equal(solid.params.alpha, 0.25)

  // A keyword in the middle of a positional list leaves the other positionals
  // in order, exactly as upstream's slot filling does.
  const mid = stepOf('noise(3, octaves: 5, 7).write(o0)')
  assert.equal(mid.params.type, 3)
  assert.equal(mid.params.octaves, 5)
  assert.equal(mid.params.scaleX, 7)
  assert.equal(mid.params.scaleY, mid.definition.params.scaleY.default)

  // Three positionals plus a keyword that names an already-filled slot: the
  // keyword wins its slot and the positionals skip it.
  const clash = stepOf('noise(1, 2, 3, scaleY: 9).write(o0)')
  assert.equal(clash.params.type, 1)
  assert.equal(clash.params.octaves, 2)
  assert.equal(clash.params.scaleX, 3)
  assert.equal(clash.params.scaleY, 9)
  assert.deepEqual([...clash.explicitParams], ['type', 'octaves', 'scaleX', 'scaleY'])
})

test('a surplus positional is refused at its own token, mixed or not', () => {
  const plain = errorOf('noise(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14).write(o0)')
  assert.equal(plain.code, 'S009')
  assert.match(plain.message, /Too many positional arguments for noise\(\): 'noise' takes 13/)
  assert.deepEqual(
    { line: plain.line, column: plain.column },
    { line: 3, column: columnOf('noise(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14).write(o0)', '14') },
  )

  // A keyword cannot make room for a surplus positional: the count is over the
  // parameters no keyword claimed, and the location is the first surplus one.
  const body = 'noise(1, seed: 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14).write(o0)'
  const mixed = errorOf(body)
  assert.equal(mixed.code, 'S009')
  assert.match(mixed.message, /Too many positional arguments for noise\(\)/)
  assert.deepEqual(
    { line: mixed.line, column: mixed.column },
    { line: 3, column: columnOf(body, '14') },
  )

  const afterKeyword = errorOf('noise(seed: 1).posterize(gamma: 2, 4, 5, 6).write(o0)')
  assert.equal(afterKeyword.code, 'S009')
  assert.match(afterKeyword.message, /Too many positional arguments for posterize\(\): 'posterize' takes 3/)
  assert.deepEqual(
    { line: afterKeyword.line, column: afterKeyword.column },
    { line: 3, column: columnOf('noise(seed: 1).posterize(gamma: 2, 4, 5, 6).write(o0)', '6') },
  )
})

test('non-vacuity: each diagnostic above is observable and defaults are untouched', () => {
  // The same bodies without the offending argument compile, so the failures
  // above come from the arguments themselves.
  for (const body of ['noise(2, 4).write(o0)', 'noise(seed: 2, seed: 4).write(o0)']) {
    assert.deepEqual(compile(body).diagnostics, [], body)
  }
  const ok = stepOf('noise(scaleX: 2).write(o0)')
  assert.equal(ok.params.scaleX, 2)
  assert.equal(ok.params.octaves, ok.definition.params.octaves.default)
  assert.deepEqual([...ok.explicitParams], ['scaleX'])
})
