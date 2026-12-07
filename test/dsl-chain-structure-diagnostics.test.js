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
