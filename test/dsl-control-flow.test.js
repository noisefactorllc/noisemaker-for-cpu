import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

// The pinned authority parses and compiles if, elif, else,
// break, continue and return into control-flow plans and does not render them.
const registry = createDefaultRegistry()
const compile = (source) => compileDsl(source, registry)

const UNARY_PLUS_CHANCE = 'search synth, filter\nnoise().write(o0)\nif (+chance(0.5)) {\n  noise().write(o1)\n}\nrender(o0)'

// Programs the authority accepts, with the kinds of the compiled top-level plans.
const ACCEPTED = [
  ['search synth\nlet x = synth.noise\nlet y = x\nif (y.type.simplex) {}\nrender(o0)', ['branch']],
  ['search synth\nlet x = synth.noise.type\nlet y = x\nif (y.simplex) {}\nrender(o0)', ['branch']],
  [UNARY_PLUS_CHANCE, ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (chance(0.5)) {\n  noise().write(o1)\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (1) {\n  let x = 2\n  noise(scaleX: x).write(o1)\n} elif (0) {\n  break\n} else {\n  return\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nreturn\nrender(o0)', ['chain', 'return']],
  ['search synth\nnoise().write(o0)\nreturn undefinedName\nrender(o0)', ['chain', 'return']],
  ['search synth\nnoise().write(o0)\ncontinue\nrender(o0)', ['chain', 'continue']],
  ['search synth\nlet a = 3\nnoise().write(o0)\nif (a) {\n  noise().write(o1)\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (time) {\n  noise().write(o1)\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif ("s") {\n  noise().write(o1)\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (oscKind.sine) {\n  noise().write(o1)\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (synth.noise.type.simplex) {\n  noise().write(o1)\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (palette.blueSkies) {\n  noise().write(o1)\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (bogusEffect().blur()) {\n  noise().write(o1)\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (1) {\n  if (0) {\n    noise().write(o1)\n  } else {\n    continue\n  }\n}\nrender(o0)', ['chain', 'branch']],
  ['search synth\nnoise().write(o0)\nif (1) {} elif (0) {} else {}\nrender(o0)', ['chain', 'branch']],
  ['search synth;\nnoise().write(o0);\nif (1) { noise().write(o1);; };\nrender(o0)', ['chain', 'branch']],
  ['search synth\nlet x = foo.return\nnoise().write(o0)\nrender(o0)', ['chain']],
]

// Programs the authority refuses, with the port's code and message.
const SURFACELESS = ['if (true) {}', 'return', 'continue', 'break']

const REFUSED = [
  ['search synth\nlet a = noise\nif (a.type.simplex) {}\nrender(o0)', 'S001', /Unknown enum path: 'a.type.simplex'/],
  ['search synth\nlet x = noise\nlet y = x\nif (y) {}\nrender(o0)', 'S003', /Variable used before assignment: 'noise'/],
  ['search synth\nif (noise(scaleX: t)) {}\nlet t = 4\nrender(o0)', 'S003', /Variable used before assignment: 't'/],
  ['search synth\nif (1) { let x = 5 } elif (x) {}\nrender(o0)', 'S003', /Variable used before assignment: 'x'/],
  ['search synth\nif (oscKind.return) {}\nrender(o0)', 'S001', /Unknown enum path: 'oscKind.return'/],
  ['search synth\nif (oscKind.o0) {}\nrender(o0)', 'S001', /Unknown enum path: 'oscKind.o0'/],
  ['search synth\nnoise().write(o0)\nif (-chance(0.5)) {\n  noise().write(o1)\n}\nrender(o0)', undefined, /Expected number/],
  ['search synth\nnoise().write(o0)\nif (undefinedName) {\n  noise().write(o1)\n}\nrender(o0)', 'S003', /Variable used before assignment: 'undefinedName'/],
  ['search synth\nnoise().write(o0)\nif (b) {\n  noise().write(o1)\n}\nlet b = 1\nrender(o0)', 'S003', /Variable used before assignment: 'b'/],
  ['search synth\nnoise().write(o0)\nreturn b\nlet b = 1\nrender(o0)', 'S003', /Variable used before assignment: 'b'/],
  ['search synth\nnoise().write(o0)\nif (noise) {\n  noise().write(o1)\n}\nrender(o0)', 'S003', /Variable used before assignment: 'noise'/],
  ['search synth\nnoise().write(o0)\nif (oscKind.bogus) {\n  noise().write(o1)\n}\nrender(o0)', 'S001', /Unknown enum path: 'oscKind.bogus'/],
  ['search synth\nnoise().write(o0)\nelif (1) {\n}\nrender(o0)', undefined, /Expected effect or IO function name/],
  ['search synth\nnoise().write(o0)\nif 1 {\n}\nrender(o0)', undefined, /Expected "\("/],
  ['search synth\nnoise().write(o0)\nif (1) {\n  render(o0)\n}', undefined, /Expected effect or IO function name/],
  ['search synth\nnoise().write(o0)\nif (1) {\n  noise().write(o1)\n', undefined, /Expected '}'/],
  ['search synth\nlet if = 1\nnoise().write(o0)\nrender(o0)', undefined, /Expected binding name after let/],
]

test('control-flow statements compile into plans as the authority accepts them', () => {
  for (const [source, kinds] of ACCEPTED) {
    const plan = compile(source)
    assert.deepEqual(plan.chains.map((entry) => entry.kind ?? 'chain'), kinds, source)
    assert.equal(plan.renderSurface, 'o0', source)
  }
})

test('an if keeps its condition, branches and block-scoped lets', () => {
  const branch = compile('search synth\nlet x = 5\nnoise().write(o0)\nif (1) {\n  let x = 2\n  noise(scaleX: x).write(o1)\n} elif (0) {\n  break\n} else {\n  return 3\n}\nnoise(scaleX: x).write(o2)\nrender(o0)')
  const [, plan, after] = branch.chains
  assert.equal(plan.kind, 'branch')
  assert.equal(plan.condition, 1)
  assert.equal(plan.then[0].steps[0].params.scaleX, 2)
  assert.equal(plan.elif.length, 1)
  assert.equal(plan.elif[0].condition, 0)
  assert.deepEqual(plan.elif[0].then.map((entry) => entry.kind), ['break'])
  assert.deepEqual(plan.else.map((entry) => [entry.kind, entry.value]), [['return', 3]])
  // The block's `let x = 2` does not reach the statement after the block.
  assert.equal(after.steps[0].params.scaleX, 5)
})

test('the render surface defaults to the last write, including writes inside control flow', () => {
  assert.equal(compile('search synth\nif (true) {\n  noise().write(o1)\n}').renderSurface, 'o1')
})

test('control-flow errors follow the authority, and a unary minus on a call is still refused', () => {
  for (const [source, code, message] of REFUSED) {
    assert.throws(() => compile(source), (error) => {
      assert.equal(error.name, 'DslError', source)
      assert.equal(error.code, code, source)
      assert.match(error.message, message, source)
      return true
    })
  }
})

test('control flow without a surface compiles but fails before rendering', async () => {
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  for (const statement of SURFACELESS) {
    const source = `search synth\n${statement}`
    assert.equal(compile(source).renderSurface, null)
    const message = `The runtime does not yet execute control flow ('${statement.split(' ')[0]}')`
    assert.throws(() => renderer.render(source, { width: 2, height: 2 }), { message })
    await assert.rejects(renderer.renderAsync(source, { width: 2, height: 2 }), { message })
  }
})

test('a program with control flow does not render, as the authority runtime refuses it', async () => {
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const message = /The runtime does not yet execute control flow \('if'\)/
  assert.throws(() => renderer.render(UNARY_PLUS_CHANCE, { width: 2, height: 2 }), message)
  await assert.rejects(renderer.renderAsync(UNARY_PLUS_CHANCE, { width: 2, height: 2 }), message)
  assert.throws(() => renderer.render('search synth\nnoise().write(o0)\nreturn\nrender(o0)', { width: 2, height: 2 }),
    /The runtime does not yet execute control flow \('return'\)/)
})

test('the pinned compiler confirms the control-flow acceptance cases', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  for (const [source] of ACCEPTED) assert.equal(reference.compile(source).accepted, true, source)
  for (const statement of SURFACELESS) {
    assert.equal(reference.compile(`search synth\n${statement}`).accepted, true, statement)
  }
  for (const [source] of REFUSED) assert.equal(reference.compile(source).accepted, false, source)
})
