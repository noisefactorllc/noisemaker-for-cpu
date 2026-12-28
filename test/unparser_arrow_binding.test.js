// Effect-binding arrow functions (`noise(scaleX: () => time)`, a let-bound
// `let f = () => frame`, a part argument override) must survive the
// parser/compiler path as a StateParameter whose `expression` is the arrow's
// body AST, and that AST must print back to DSL text that re-parses and
// re-compiles identically. The port has no unparser API: src/index.js exports
// parseDsl and compileDsl only, and scripts/upstream/reference-compiler.js is
// the only unparser (it needs NM_REFERENCE_ROOT). So the round trip here prints
// with a small local visitor over the parsed function AST - the same tree a real
// unparser walks - instead of a `unparse` export. The parser accepts only
// zero-argument arrows (`() => expr`; `(t) => t` is a syntax error), so the
// printer never needs to emit a parameter list.
import test from 'node:test'
import assert from 'node:assert/strict'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { resolveStateParameter } from '../src/runtime/state-parameter.js'

const registry = createDefaultRegistry()

// Prints a value/function AST node as DSL source. A `function` node is the
// arrow form; a compiled StateParameter instead carries the arrow's body, so
// `arrowText` re-attaches the `() => ` head. Nothing falls through to
// String(node), which is where '[object Object]' originates.
function expressionText(node) {
  if (typeof node === 'number') return String(node)
  if (typeof node === 'boolean') return String(node)
  if (node === null || typeof node !== 'object') throw new TypeError(`not a DSL value node: ${String(node)}`)
  switch (node.kind) {
    case 'function': return `() => ${expressionText(node.expression)}`
    case 'identifier': return node.name
    case 'unary': return `${node.operator}${expressionText(node.argument)}`
    case 'mathFunction': return `Math.${node.name}(${node.args.map(expressionText).join(', ')})`
    case 'binary': return `(${expressionText(node.left)} ${node.operator} ${expressionText(node.right)})`
    default: throw new TypeError(`unprintable DSL value node kind ${node.kind}`)
  }
}

const withoutLoc = (value) => JSON.parse(JSON.stringify(value, (key, node) => (key === 'loc' ? undefined : node)))

// A compiled StateParameter stores only the arrow body, so the arrow head is
// re-attached here before printing.
const arrowText = (body) => `() => ${expressionText(body)}`

function paramsOf(source, effectId = 'synth/noise') {
  const plan = compileDsl(source, registry)
  const step = plan.chains.flatMap((chain) => chain.steps).find((entry) => entry.definition?.id === effectId)
  assert.ok(step, `${effectId} step is missing from ${JSON.stringify(source)}`)
  return { plan, step }
}

const codes = (plan) => plan.diagnostics.map(({ code, severity, message }) => ({ code, severity, message }))

// Each case: the arrow as written, a program template containing __ARROW__, the
// parameter that carries it, and the DSL text the printer must emit for the
// arrow body. `rebuilt` is the template with the printed arrow spliced in, so a
// printer that produced '[object Object]' or invalid syntax fails to re-parse.
const ARROWS = [
  {
    label: 'inline body', arrow: '() => time', parameter: 'scaleX', printed: '() => time',
    template: 'search synth\nnoise(scaleX: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'inline literal body', arrow: '() => 2.5', parameter: 'scaleX', printed: '() => 2.5',
    template: 'search synth\nnoise(scaleX: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'binary body', arrow: '() => time * 2 + frame', parameter: 'scaleX', printed: '() => ((time * 2) + frame)',
    template: 'search synth\nnoise(scaleX: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'division body', arrow: '() => time / 2 % 64', parameter: 'scaleX', printed: '() => ((time / 2) % 64)',
    template: 'search synth\nnoise(scaleX: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'unary body', arrow: '() => -time', parameter: 'scaleX', printed: '() => -time',
    template: 'search synth\nnoise(scaleX: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'math function body', arrow: '() => Math.max(time, 1)', parameter: 'scaleX', printed: '() => Math.max(time, 1)',
    template: 'search synth\nnoise(scaleX: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'integer parameter', arrow: '() => Math.floor(time) + 1', parameter: 'octaves', printed: '() => (Math.floor(time) + 1)',
    template: 'search synth\nnoise(octaves: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'boolean parameter', arrow: '() => 1 > 0', parameter: 'wrap', printed: '() => (1 > 0)',
    template: 'search synth\nnoise(wrap: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'parenthesised arrow', arrow: '(() => time)', parameter: 'scaleX', printed: '() => time',
    template: 'search synth\nnoise(scaleX: __ARROW__).write(o0)\nrender(o0)',
  },
  {
    label: 'let-bound arrow', arrow: '() => frame', parameter: 'scaleX', printed: '() => frame',
    template: 'search synth\nlet f = __ARROW__\nnoise(scaleX: f).write(o0)\nrender(o0)',
  },
  {
    label: 'part parameter override', arrow: '() => frame', parameter: 'scaleX', printed: '() => frame',
    template: 'search synth\npart p {\nlet k = 1\nnoise(scaleX: k)\n}\nuse(p, k: __ARROW__).write(o0)\nrender(o0)',
  },
]

const source = (row) => row.template.replace('__ARROW__', row.arrow)
const rebuilt = (row) => row.template.replace('__ARROW__', row.printed)

test('arrow effect bindings print as DSL source, never as [object Object]', () => {
  for (const row of ARROWS) {
    const { step } = paramsOf(source(row))
    const value = step.params[row.parameter]
    const printed = arrowText(value.expression)
    assert.equal(printed, row.printed, row.label)
    assert.ok(!printed.includes('[object '), `${row.label}: ${printed}`)
  }
})

test('arrow effect bindings compile to a StateParameter carrying the body AST', () => {
  for (const row of ARROWS) {
    const { step } = paramsOf(source(row))
    const value = step.params[row.parameter]
    assert.equal(value?.type, 'StateParameter', `${row.label}: ${JSON.stringify(value)}`)
    assert.equal(typeof value.callSeed, 'number', row.label)
    // The body stays an AST node (or a bare literal); the compiled params never
    // hold a stringified object.
    const serialized = JSON.stringify(step.params)
    assert.ok(!serialized.includes('[object Object]'), row.label)
  }
})

test('unparsed arrow bindings re-parse to the same AST and re-compile identically', () => {
  for (const row of ARROWS) {
    const before = paramsOf(source(row))
    const printed = arrowText(before.step.params[row.parameter].expression)
    const text = rebuilt(row)
    assert.ok(text.includes(printed), `${row.label}: rebuilt source lacks ${printed}`)

    const after = paramsOf(text)
    const afterValue = after.step.params[row.parameter]
    assert.ok(afterValue !== undefined, row.label)

    // Same compiled parameter values, diagnostics and program AST. Locations
    // shift with the printed spacing, so they are compared out.
    assert.deepEqual(withoutLoc(after.step.params), withoutLoc(before.step.params), row.label)
    assert.deepEqual(codes(after.plan), codes(before.plan), row.label)
    assert.deepEqual(withoutLoc(after.plan.ast), withoutLoc(before.plan.ast), row.label)

    // And the printed arrow parses to the same function AST as the original.
    const reparsed = parseDsl(`search synth\nlet f = ${printed}\nrender(o0)`)
    assert.equal(reparsed.bindings[0].value.kind, 'function', row.label)
    assert.deepEqual(
      withoutLoc(reparsed.bindings[0].value.expression),
      withoutLoc(before.step.params[row.parameter].expression),
      row.label,
    )

    // Printing is stable: a second pass over the re-parsed AST is identical.
    const again = compileDsl(`search synth\nlet f = ${printed}\nnoise(scaleX: f).write(o0)\nrender(o0)`, registry)
    const againParam = again.chains.flatMap((chain) => chain.steps)
      .find((entry) => entry.definition?.id === 'synth/noise').params.scaleX
    if (row.parameter !== 'octaves' && row.parameter !== 'wrap') {
      assert.equal(arrowText(againParam.expression), printed, `${row.label}: not idempotent`)
    }
  }
})

test('the preserved arrow expression evaluates from the render state', () => {
  const { step } = paramsOf('search synth\nnoise(scaleX: () => time + 2 * frame).write(o0)\nrender(o0)')
  const value = step.params.scaleX
  assert.equal(value.type, 'StateParameter')
  assert.equal(resolveStateParameter(value, { time: 1, frame: 3, width: 4, height: 4 }, { type: 'float' }), 7)
  assert.equal(resolveStateParameter(value, { time: 0, frame: 0, width: 4, height: 4 }, { type: 'float' }), 0)
})
