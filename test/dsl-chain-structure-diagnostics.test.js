import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, synth3d, filter, mixer, render') {
  return compileDsl(`search ${search}\nseed 3\n${body}\nrender(o0)`, registry)
}

// GAP-088 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, code, pattern] of [
  ['starter generator chain missing write()', 'noise()', 'S006', /Generator chain must end with write\(oN\)/],
  ['chain with part use missing top-level write()', 'part p {\n  .tint().write(o0)\n}\nnoise().use(p)', 'S006', /Chain must have explicit write\(\)/],
  ['chain with maybe tail missing top-level write()', 'noise().maybe(1) { .write(o0) }', 'S006', /Chain must have explicit write\(\)/],
  ['2D generator mid-chain under shaders 1', 'shaders 1\nnoise().noise().write(o0)', 'S005', /Generator synth\/noise must begin a chain/],
  ['2D generator inside subchain under shaders 1', 'shaders 1\nnoise().subchain() { .noise() }.write(o0)', 'S005', /Generator synth\/noise must begin a chain/],
  ['3D volume generator mid-chain under shaders 1', 'shaders 1\nnoise3d().noise3d().render3d().write(o0)', 'S005', /Generator synth3d\/noise3d must begin a chain/],
  ['filter requiring input at chain start', 'invert().write(o0)', 'S005', /filter filter\/invert requires an input/],
  ['filter requiring input at inline chain start', 'noise().blendMode(tex: invert()).write(o0)', 'S005', /filter filter\/invert requires an input/],
  ['chain-fragment part used standalone', 'part p {\n  .tint()\n}\nuse(p)\nnoise().write(o0)', 'S005', /part 'p' continues a chain; use it in a chain/],
  ['statement part used mid-chain', 'part p {\n  noise().write(o0)\n}\nnoise().use(p).write(o1)', 'S005', /part 'p' holds statements; use it on its own, as use\(p\)/],
  ['read() mid-chain', 'noise().read(o0).write(o0)', 'S001', /read\(surface\) must begin a chain/],
  ['read() inside subchain', 'noise().write(o1)\nread(o1).subchain() { .read(o1) }.write(o0)', 'S001', /read\(surface\) must begin a chain/],
  ['unknown effect at chain start', 'nosuch().write(o0)', 'S001', /Unknown effect "nosuch"/],
  ['unknown effect inside inline chain', 'noise().blendMode(tex: nosuch()).write(o0)', 'S001', /Unknown effect "nosuch"/],
  ['unknown named parameter on effect', 'noise(bogus: 1).write(o0)', 'S001', /Unknown parameter "bogus"/],
  ['unknown named parameter in mixed call', 'noise(10, bogus: 1).write(o0)', 'S001', /Unknown parameter "bogus"/],
  ['subchain with an empty body', 'noise().subchain() { }.write(o0)', 'P006', /Expected "\."/],
  ['2D generator inside a multiline subchain under shaders 1', 'shaders 1\nnoise().subchain() {\n  .noise()\n}.write(o0)', 'S005', /Generator synth\/noise must begin a chain/],
  ['2D generator inside a multiline maybe tail under shaders 1', 'shaders 1\nnoise().maybe(1) {\n  .noise()\n}.write(o0)', 'S005', /Generator synth\/noise must begin a chain/],
  ['read() inside a multiline maybe tail', 'noise().write(o1)\nnoise().maybe(1) {\n  .read(o1)\n}.write(o0)', 'S001', /read\(surface\) must begin a chain/],
]) {
  test(`GAP-088 ${code} (${label})`, () => {
    assert.throws(
      () => compileProgram(body),
      (error) => {
        assert.equal(error.code, code, `${body}: expected ${code}, got ${error.code ?? 'null'} (${error.message})`)
        assert.match(error.message, pattern)
        return true
      },
      body,
    )
  })
}

test('GAP-088 controls: valid chains, inline chains, iterated 3D generators, and parts remain intact', () => {
  assert.doesNotThrow(() => compileProgram('noise().invert().write(o0)'))
  assert.doesNotThrow(() => compileProgram('noise().write(o1)\nread(o1).blendMode(tex: noise()).write(o0)'))
  assert.doesNotThrow(() => compileProgram('part p {\n  .invert()\n}\nnoise().use(p).write(o0)'))
  assert.doesNotThrow(() => compileProgram('part p {\n  noise().write(o0)\n}\nuse(p)'))
  assert.doesNotThrow(() => compileProgram('cellularAutomata3d().render3d().write(o0)'))
})

// Exact-span regressions for chain placement. The expected line and column are
// fixed oracles, and the blamed character is re-derived from the program text so
// a column that drifts with the indentation fails instead of silently agreeing
// with error.line/error.column.
function spanProgram(body) {
  return `search synth, synth3d, filter, mixer, render\nseed 3\n${body}\nrender(o0)`
}

function assertChainSpan(body, expected) {
  const source = spanProgram(body)
  assert.throws(
    () => compileDsl(source, registry),
    (error) => {
      const { code, message, line, column, token } = expected
      assert.equal(error.code, code, `${body}: expected ${code}, got ${error.code ?? 'null'} (${error.message})`)
      assert.equal(error.line, line, `${body}: line`)
      assert.equal(error.column, column, `${body}: column`)
      assert.equal(error.message, `<dsl>:${line}:${column}: ${message}`, body)
      const text = source.split('\n')[line - 1]
      assert.equal(
        text.slice(column - 1, column - 1 + token.length),
        token,
        `${body}: column ${column} of ${JSON.stringify(text)} does not start ${JSON.stringify(token)}`,
      )
      return true
    },
    body,
  )
}

for (const [label, body, expected] of [
  ['2D generator mid-chain, indented', 'shaders 1\n    noise().noise().write(o0)', {
    code: 'S005', message: 'Generator synth/noise must begin a chain', line: 4, column: 13, token: 'noise',
  }],
  ['3D generator mid-chain, indented', 'shaders 1\n    noise3d().noise3d().render3d().write(o0)', {
    code: 'S005', message: 'Generator synth3d/noise3d must begin a chain', line: 4, column: 15, token: 'noise3d',
  }],
  ['read() mid-chain, indented', '    noise().read(o0).write(o0)', {
    code: 'S001', message: 'read(surface) must begin a chain', line: 3, column: 13, token: 'read',
  }],
  ['filter at chain start, indented', '    invert().write(o0)', {
    code: 'S005', message: 'filter filter/invert requires an input; begin with a generator or read(oN)',
    line: 3, column: 5, token: 'invert',
  }],
  ['chain-fragment part used standalone, indented', 'part p {\n  .tint()\n}\n  use(p)', {
    code: 'S005', message: "part 'p' continues a chain; use it in a chain", line: 6, column: 3, token: 'use',
  }],
  ['statement part used mid-chain, indented', 'part p {\n  noise().write(o0)\n}\n    noise().use(p).write(o1)', {
    code: 'S005', message: "part 'p' holds statements; use it on its own, as use(p)",
    line: 6, column: 13, token: 'use',
  }],
  ['generator chain missing write(), indented', '    noise()', {
    code: 'S006', message: 'Generator chain must end with write(oN)', line: 3, column: 5, token: 'noise',
  }],
  ['part chain missing write(), indented', 'part p {\n  .tint()\n}\n    noise().use(p)', {
    code: 'S006', message: 'Chain must have explicit write()', line: 6, column: 5, token: 'noise',
  }],
  ['2D generator in an indented subchain body under shaders 1', 'shaders 1\nnoise().subchain() {\n    .noise()\n}.write(o0)', {
    code: 'S005', message: 'Generator synth/noise must begin a chain', line: 5, column: 6, token: 'noise',
  }],
  ['read() in an indented maybe tail', 'noise().write(o1)\nnoise().maybe(1) {\n    .read(o1)\n}.write(o0)', {
    code: 'S001', message: 'read(surface) must begin a chain', line: 5, column: 6, token: 'read',
  }],
]) {
  test(`chain placement span (${label})`, () => {
    assertChainSpan(body, expected)
  })
}

test('chain placement span controls: indented valid chains keep exact step locations', () => {
  const chainSource = spanProgram('  noise().invert().write(o0)')
  const chain = compileDsl(chainSource, registry).chains[0]
  assert.deepEqual(
    chain.steps.map((step) => [step.kind, step.loc.line, step.loc.column]),
    [['effect', 3, 3], ['effect', 3, 11], ['write', 3, 20]],
  )
  const shadersSource = spanProgram('shaders 1\n  noise().write(o0)')
  const shadersChain = compileDsl(shadersSource, registry).chains[0]
  assert.deepEqual(
    shadersChain.steps.map((step) => [step.kind, step.loc.line, step.loc.column]),
    [['effect', 4, 3], ['write', 4, 11]],
  )
})
