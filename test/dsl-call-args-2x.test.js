// Effect-call argument lists in CPU 2.x, pinned to the contract of canonical
// noisemaker 2.x `parseCall` (shaders/src/lang/parser.js): a trailing comma is
// legal in a keyword list and in a positional list, inline `/* ... */` comments
// are ordinary whitespace in every slot of an argument (`name /*a*/ : /*b*/ v`),
// a repeated keyword keeps the last value and claims one slot, and an argument
// list left unclosed is refused where the closer was owed.
import test from 'node:test'
import assert from 'node:assert/strict'

import { DslError, compileDsl, createDefaultRegistry, parseDsl } from '../src/index.js'

const registry = createDefaultRegistry()

function source(body) {
  return `search synth\nseed 3\n${body}\nrender(o0)\n`
}

// Argument names in source order, `null` for a positional.
function argNames(src) {
  const call = parseDsl(src).chains[0].calls[0]
  return call.args.map((arg) => arg.name)
}

function argsOf(body) {
  return parseDsl(source(body)).chains[0].calls[0].args
    .map((arg) => [arg.name, arg.value])
}

function stepOf(body, index = 0) {
  return compileDsl(source(body), registry).chains[0].steps[index]
}

function errorOf(src) {
  try {
    compileDsl(src, registry)
  } catch (error) {
    return error
  }
  assert.fail(`expected ${JSON.stringify(src)} to be refused`)
}

test('a keyword argument list accepts a trailing comma', () => {
  const args = argsOf('noise(seed: 1, octaves: 2,).write(o0)')
  assert.deepEqual(args, [['seed', 1], ['octaves', 2]])

  const step = stepOf('noise(seed: 1, octaves: 2,).write(o0)')
  assert.equal(step.params.seed, 1)
  assert.equal(step.params.octaves, 2)
  // The trailing comma adds no argument: both keywords stay explicit.
  assert.deepEqual([...step.explicitParams], ['seed', 'octaves'])

  // Mixed list: `2,` still fills the next free positional slot.
  assert.deepEqual([...stepOf('noise(scaleX: 2, 4,).write(o0)').explicitParams], ['type', 'scaleX'])
  assert.equal(stepOf('noise(scaleX: 2, 4,).write(o0)').params.type, 4)
})

test('a positional argument list accepts a trailing comma', () => {
  assert.deepEqual(argsOf('noise(1, 2,).write(o0)'), [[null, 1], [null, 2]])
  assert.equal(parseDsl(source('noise(1, 2,)')).chains[0].calls[0].argMode, 'positional')
  const step = stepOf('noise(1, 2,).write(o0)')
  assert.equal(step.params.type, 1)
  assert.equal(step.params.octaves, 2)
  assert.deepEqual([...step.explicitParams], ['type', 'octaves'])
})

test('an empty argument list and a trailing comma stay distinct', () => {
  // `noise()` is legal and binds no explicit parameter.
  assert.deepEqual(argsOf('noise().write(o0)'), [])
  assert.deepEqual([...stepOf('noise().write(o0)').explicitParams], [])
  // A leading comma is a missing value, not a trailing comma.
  const error = errorOf(source('noise(,).write(o0)'))
  assert.ok(error instanceof DslError)
  // `1,,` is the same fault: the second comma has no value after it.
  assert.ok(errorOf(source('noise(seed: 1,, octaves: 2).write(o0)')) instanceof DslError)
})

test('inline block comments are whitespace around every argument part', () => {
  assert.deepEqual(
    argsOf('noise(seed /*a*/ : /*b*/ 1 /*c*/, /*d*/ octaves: 2 /*e*/).write(o0)'),
    [['seed', 1], ['octaves', 2]],
  )
  // Same list with the comments removed must compile to the same params.
  const commented = JSON.stringify(stepOf('noise(seed /*a*/ : /*b*/ 1 /*c*/, /*d*/ octaves: 2 /*e*/).write(o0)').params)
  const plain = JSON.stringify(stepOf('noise(seed: 1, octaves: 2).write(o0)').params)
  assert.equal(commented, plain)

  // Comments around the closer and around a trailing comma, and inside a
  // positional list, are whitespace too.
  assert.deepEqual(argsOf('noise(1 /*a*/, /*b*/ 2 /*c*/, /*d*/).write(o0)'), [[null, 1], [null, 2]])
  assert.deepEqual(argsOf('noise(/*a*/).write(o0)'), [])
})

test('a repeated keyword keeps the last value and claims one slot', () => {
  // Upstream validator semantics: last-wins, no second diagnostic.
  const dup = argsOf('noise(seed: 1, seed: 2).write(o0)')
  assert.deepEqual(dup, [['seed', 1], ['seed', 2]])
  const step = stepOf('noise(seed: 1, seed: 2).write(o0)')
  assert.equal(step.params.seed, 2)
  assert.deepEqual([...step.explicitParams], ['seed'])
  // The duplicate is not itself a diagnostic: a program with the repeated
  // keyword reports exactly what the same program without it reports.
  const withDup = compileDsl(source('noise(seed: 1, seed: 2).write(o0)'), registry).diagnostics
  const without = compileDsl(source('noise(seed: 2).write(o0)'), registry).diagnostics
  assert.deepEqual(withDup, without)

  // The duplicate claims exactly one slot: a trailing positional takes `type`.
  const mixed = stepOf('noise(seed: 1, seed: 9, 4).write(o0)')
  assert.equal(mixed.params.seed, 9)
  assert.equal(mixed.params.type, 4)

  // Three copies still collapse to one slot holding the last value.
  assert.equal(stepOf('noise(seed: 1, seed: 2, seed: 7).write(o0)').params.seed, 7)
})

test('an unclosed argument list is refused at the token the closer was owed to', () => {
  // `render` on line 3 column 1 is named; `noise(`'s closer is what is missing.
  const error = errorOf('search synth\nnoise(seed: 1\nrender(o0)\n')
  assert.ok(error instanceof DslError)
  assert.match(error.message, /Expected "\)"$/)
  assert.equal(error.line, 3)
  assert.equal(error.column, 1)
  assert.equal(error.code, 'P002')
  assert.match(error.message, /:3:1:/)

  // The same fault inside a chained call is blamed the same way.
  assert.equal(errorOf('search synth\nnoise(seed: 1).posterize(gamma: 2\nrender(o0)\n').column, 1)

  // A missing comma between arguments leaves the second name un-consumed, so the
  // closer is owed at `octaves`, not at the open paren.
  const noComma = errorOf('search synth\nseed 3\nnoise(seed: 1 octaves: 2).write(o0)\nrender(o0)\n')
  assert.match(noComma.message, /Expected "\)"$/)
  assert.equal(noComma.line, 3)
  assert.equal(noComma.column, 'noise(seed: 1 '.length + 1)

  // A closer on its own line is accepted: only the token matters, not the line.
  assert.equal(stepOf('noise(seed: 1\n).write(o0)').params.seed, 1)

  // A trailing comma does not excuse a missing closer: the list is still open,
  // so `render` is read as the next argument and refused at 3:1.
  const comma = errorOf('search synth\nnoise(seed: 1,\nrender(o0)\n')
  assert.ok(comma instanceof DslError)
  assert.equal(comma.line, 3)
  assert.equal(comma.column, 1)
})
