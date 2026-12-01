import test from 'node:test'
import assert from 'node:assert/strict'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()
const prefix = 'search synth, filter\nseed 3\nnoise().write(o0)\n'

for (const call of ['write(o1)', 'write3d(vol0, geo0)']) {
  test(`return cannot consume standalone ${call} as its value`, () => {
    const source = `${prefix}return\n${call}\nrender(o0)`
    assert.throws(() => parseDsl(source), (error) => {
      assert.equal(error.name, 'DslError')
      assert.equal(error.line, 5)
      assert.equal(error.column, 1)
      return true
    })
  })
}

for (const comment of ['// boundary', '/* boundary */']) {
  for (const branch of ['else', 'elif (1)']) {
    test(`${comment} separates ${branch} from the preceding if`, () => {
      const source = `${prefix}if (1) {\nnoise().write(o1)\n}\n${comment}\n${branch} {\nnoise().write(o2)\n}\nrender(o0)`
      assert.throws(() => parseDsl(source), (error) => {
        assert.equal(error.name, 'DslError')
        assert.equal(error.line, 8)
        assert.equal(error.column, 1)
        return true
      })
    })
  }
}

test('a comment after return leaves the following chain as a statement', () => {
  const source = `${prefix}return\n// next statement\nnoise().write(o1)\nrender(o0)`
  const ast = parseDsl(source)
  assert.equal(ast.chains[1].kind, 'Return')
  assert.equal(Object.hasOwn(ast.chains[1], 'value'), false)
  assert.equal(ast.chains[2].kind, 'Chain')
  assert.equal(ast.chains[2].calls.at(-1).name, 'write')
  assert.doesNotThrow(() => compileDsl(source, registry))
})

test('attached branches accept comments inside their blocks', () => {
  const source = `${prefix}if (1) {\n// body\nnoise().write(o1)\n/* trailing */\n} elif (0) {\nnoise().write(o2)\n} else {\nnoise().write(o3)\n}\nrender(o0)`
  const branch = parseDsl(source).chains[1]
  assert.equal(branch.kind, 'If')
  assert.equal(branch.elif.length, 1)
  assert.equal(branch.else.length, 1)
  assert.doesNotThrow(() => compileDsl(source, registry))
})

test('ordinary leading, argument and chain comments preserve chained writes', () => {
  const source = '// leading\nsearch synth, filter\nnoise(/* argument */ scaleX: 3)\n// before dot\n. /* after dot */ tint().write(o0, _id: "out")\nrender(o0)\n// trailing'
  const calls = parseDsl(source).chains[0].calls
  assert.deepEqual(calls.map(call => call.name), ['noise', 'tint', 'write'])
  assert.doesNotThrow(() => compileDsl(source, registry))
})

test('write3d remains valid in a statement chain', () => {
  const ast = parseDsl('search synth\nread3d(vol0, geo0).write3d(vol0, geo0)')
  assert.deepEqual(ast.chains[0].calls.map(call => call.name), ['read3d', 'write3d'])
})

test('a newline-leading part chain tail stays outside the preceding effect let', () => {
  const source = 'search synth, filter\npart p {\n  let t = tint(alpha: 0.2)\n  .tint(alpha: 0.7)\n}\nnoise().use(p).write(o0)'
  const part = parseDsl(source).parts[0]
  assert.equal(part.body[0].kind, 'Binding')
  assert.equal(part.body[1].kind, 'ChainTail')
  assert.deepEqual(part.body[1].calls.map(call => call.name), ['tint'])
  assert.deepEqual(compileDsl(source, registry).chains[0].steps.filter(step => step.definition).map(step => step.definition.id), ['synth/noise', 'filter/tint'])
})

test('a same-line effect let chain remains part of the binding value', () => {
  const source = 'search synth, filter\npart p {\n  let t = tint(alpha: 0.2).tint(alpha: 0.7)\n}\nnoise().use(p).write(o0)'
  const part = parseDsl(source).parts[0]
  assert.equal(part.body.length, 1)
  assert.equal(part.body[0].kind, 'Binding')
  assert.equal(part.body[0].value.kind, 'Chain')
  assert.deepEqual(part.body[0].value.calls.map(call => call.name), ['tint', 'tint'])
  assert.deepEqual(compileDsl(source, registry).chains[0].steps.filter(step => step.definition).map(step => step.definition.id), ['synth/noise'])
})

test('a top-level effect let may continue on the next line', () => {
  const source = 'search synth, filter\nlet t = tint(alpha: 0.2)\n  .invert()\nnoise().t().write(o0)'
  const binding = parseDsl(source).bindings[0]
  assert.equal(binding.value.kind, 'Chain')
  assert.deepEqual(binding.value.calls.map(call => call.name), ['tint', 'invert'])
})

for (const [label, expression] of [
  ['same-line chain before the tail', 'tint(alpha: 0.2).invert()'],
  ['bare effect identifier', 'tint'],
  ['member value', 'oscKind.sine'],
  ['part use', 'use(q)'],
]) {
  test(`a newline-leading part tail stays outside a ${label} let expression`, () => {
    const nested = expression === 'use(q)' ? 'part q {\n  .invert()\n}\n' : ''
    const source = `search synth, filter\n${nested}part p {\n  let t = ${expression}\n  .tint(alpha: 0.7)\n}\nnoise().use(p).write(o0)`
    const part = parseDsl(source).parts.at(-1)
    assert.equal(part.body[0].kind, 'Binding')
    assert.equal(part.body[1].kind, 'ChainTail')
    assert.deepEqual(part.body[1].calls.map(call => call.name), ['tint'])
    assert.equal(compileDsl(source, registry).chains[0].steps.filter(step => step.definition?.id === 'filter/tint').length, 1)
  })
}

for (const [label, expression] of [
  ['blendMode argument chain', 'noise().blendMode(tex: noise()\n    .invert())'],
  ['pick argument chain', 'pick(noise()\n    .invert(), noise())'],
  ['parenthesized chain', '(noise()\n    .invert())'],
  ['array element chain', '[noise()\n    .invert()]'],
  ['multiline enum member', 'osc(oscType: oscType\n    .sine)'],
]) {
  test(`a ${label} may cross a newline inside a part let before a trailing tail`, () => {
    const source = `search synth, filter, mixer\npart p {\n  let t = ${expression}\n  .tint(alpha: 0.7)\n}\nnoise().use(p).write(o0)`
    const part = parseDsl(source).parts[0]
    assert.equal(part.body[0].kind, 'Binding')
    assert.equal(part.body[1].kind, 'ChainTail')
    assert.deepEqual(part.body[1].calls.map(call => call.name), ['tint'])
    assert.doesNotThrow(() => compileDsl(source, registry))
  })
}
