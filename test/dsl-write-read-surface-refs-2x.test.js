import assert from 'node:assert/strict'
import test from 'node:test'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

// Surface-reference contract for write()/read() in the CPU 2.x DSL: the
// accepted range o0..o7, the non-surface arguments (`none`, plain identifiers,
// s0..s8), and the diagnostics this checkout raises — L004 for an out-of-range
// oN (parser.js:1035), P005 for a duplicate render() directive (parser.js:214),
// S001 for read() without a surface (compiler.js:1987), and the uncoded
// "requires a current image" for write() without one (compiler.js:1997).

const registry = createDefaultRegistry()
const HEADER = 'search synth\nseed 3\n'
const compile = (body) => compileDsl(`${HEADER}${body}\nrender(o0)`, registry)

const failure = (run, body) => {
  try {
    run(body)
  } catch (error) {
    assert.equal(error.name, 'DslError', body)
    return error
  }
  throw new Error(`expected a DslError for: ${JSON.stringify(body)}`)
}

const stepsOf = (plan) => plan.chains.flatMap((chain) => chain.steps)
  .filter((step) => step.kind === 'read' || step.kind === 'write')
  .map((step) => `${step.kind}:${step.surface}`)

test('every o0..o7 reference is accepted by write() and read()', () => {
  for (let index = 0; index <= 7; index += 1) {
    assert.deepEqual(stepsOf(compile(`solid(color: #f00).write(o${index})`)), [`write:o${index}`], `write(o${index})`)
    assert.deepEqual(stepsOf(compile(`read(o${index}).write(o0)`)), [`read:o${index}`, 'write:o0'], `read(o${index})`)
  }
  assert.equal(compile('solid(color: #f00).write(o7)').renderSurface, 'o0')
})

test('a padded reference names the same surface as its index', () => {
  // Regression: `o00` kept its lexeme, so it stored "o00" while render(o0)
  // bound "o0" and the program failed with "Surface o0 has not been written".
  assert.deepEqual(stepsOf(compile('solid(color: #f00).write(o00)')), ['write:o0'])
  assert.deepEqual(stepsOf(compile('solid(color: #f00).write(o07)')), ['write:o7'])
  assert.deepEqual(stepsOf(compile('read(o00).write(o1)')), ['read:o0', 'write:o1'])
})

test('write(o00) renders the surface that render(o0) reads', () => {
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const run = (body) => renderer.render(`${HEADER}${body}`, { width: 2, height: 1 })
  const padded = Array.from(run('solid(color: #f00).write(o00)\nrender(o0)').toRgba8())
  const plain = Array.from(run('solid(color: #f00).write(o0)\nrender(o0)').toRgba8())
  assert.deepEqual(padded, plain)
  assert.deepEqual(padded.slice(0, 4), [255, 0, 0, 255])
})

test('write(none) and read(none) are not surface targets', () => {
  const write = failure(compile, 'solid(color: #f00).write(none)')
  assert.equal(write.code, undefined)
  assert.equal(write.message, '<dsl>:3:20: write(surface) requires a current image')
  const read = failure(compile, 'read(none).write(o0)')
  assert.equal(read.code, 'S001')
  assert.equal(read.message, '<dsl>:3:1: read(surface) must begin a chain')
})

test('read(s0) is a non-surface argument: there is no s0..s7 family', () => {
  for (const body of ['read(s0).write(o0)', 'read(s8).write(o0)']) {
    const error = failure(compile, body)
    assert.equal(error.code, 'S001', body)
    assert.match(error.message, /read\(surface\) must begin a chain/, body)
  }
  // s0 as a write() target never reaches parseSurface(), so it is never L004.
  const write = failure(compile, 'solid(color: #f00).write(s0)')
  assert.equal(write.code, undefined)
  assert.equal(write.message, '<dsl>:3:20: write(surface) requires a current image')
})

test('write(foo) is the uncoded surface-shape diagnostic', () => {
  const error = failure(compile, 'solid(color: #f00).write(foo)')
  assert.equal(error.code, undefined)
  assert.equal(error.message, '<dsl>:3:20: write(surface) requires a current image')
})

test('P005 is the duplicate render() directive, not a surface reference', () => {
  const duplicate = failure((code) => parseDsl(code), 'search synth\nrender(o0)\nrender(o1)')
  assert.equal(duplicate.code, 'P005')
  assert.equal(duplicate.message, '<dsl>:3:1: Program may only declare one render surface')
})

test('o8 and o08 are out of range at the reference for write(), read() and render()', () => {
  const write = failure(compile, 'solid(color: #f00).write(o8)')
  assert.equal(write.code, 'L004')
  assert.equal(write.message, '<dsl>:3:26: Surface reference must be o0 through o7')
  assert.equal(failure(compile, 'solid(color: #f00).write(o08)').code, 'L004')
  const read = failure(compile, 'read(o8).write(o0)')
  assert.equal(read.code, 'L004')
  assert.deepEqual({ line: read.line, column: read.column }, { line: 3, column: 6 })
  const render = failure((code) => compileDsl(code, registry), 'search synth\nrender(o8)')
  assert.equal(render.code, 'L004')
  assert.deepEqual({ line: render.line, column: render.column }, { line: 2, column: 8 })
})

test('s8 and o8-suffixed identifiers are not oN references and never raise L004', () => {
  assert.notEqual(failure(compile, 'solid(color: #f00).write(s8)').code, 'L004')
  assert.notEqual(failure(compile, 'solid(color: #f00).write(o8_custom)').code, 'L004')
  assert.throws(() => compile('solid(color: #f00).write(o8)'), (error) => error.code === 'L004')
})
