import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'

const registry = createDefaultRegistry()

function compileProgram(body, reg = registry, search = 'synth, points, render') {
  return compileDsl(`search ${search}\nseed 3\n${body}\nrender(o0)`, reg)
}

function s007(oldName, newName) {
  return {
    code: 'S007',
    severity: 'warning',
    message: `param '${oldName}' is deprecated, use '${newName}' instead. Aliases will be removed on 2028-06-01.`,
  }
}

function inlineIds(compiled, stepIndex = 1) {
  return (compiled.chains[0].steps[stepIndex].inlineChains ?? []).map((entry) => entry.chain.steps.map((step) => step.definition.id))
}

function customRegistry() {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: {
      heightTex: { type: 'float', default: 2 },
      seed: { type: 'int', default: 1 },
    },
    paramAliases: { fieldTex: 'heightTex' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  return reg
}

// GAP-087 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/paramAliases.js & validator.js).

for (const [label, body, expectedInlines] of [
  ['dla fieldTex alias emits S007', 'solid().dla(fieldTex: noise()).write(o0)', [['synth/noise']]],
  ['flow fieldTex alias emits S007', 'noise().flow(fieldTex: noise()).write(o0)', [['synth/noise']]],
  ['physarum fieldTex alias emits S007', 'solid().physarum(fieldTex: noise()).write(o0)', [['synth/noise']]],
  ['dla canonical heightTex wins over later fieldTex and emits S007', 'solid().dla(heightTex: noise(), fieldTex: solid()).write(o0)', [['synth/noise']]],
  ['dla canonical heightTex wins over earlier fieldTex and emits S007', 'solid().dla(fieldTex: solid(), heightTex: noise()).write(o0)', [['synth/noise']]],
  ['dla duplicate fieldTex keeps last alias value and emits one S007', 'solid().dla(fieldTex: solid(), fieldTex: noise()).write(o0)', [['synth/noise']]],
  ['dla mixed positional plus fieldTex shifts positional to diffuseTex and emits S007', 'solid().dla(noise(), fieldTex: solid()).write(o0)', [['synth/solid'], ['synth/noise']]],
  ['dla mixed canonical heightTex plus later fieldTex plus positional keeps canonical and emits S007', 'solid().dla(heightTex: noise(), fieldTex: solid(), read(o1)).write(o0)', [['synth/noise']]],
  ['dla partial heightTex wins over call-site fieldTex and emits S007', 'let d = dla(heightTex: noise())\nsolid().d(fieldTex: solid()).write(o0)', [['synth/noise']]],
  ['dla partial fieldTex overridden by call-site heightTex emits S007', 'let d = dla(fieldTex: solid())\nsolid().d(heightTex: noise()).write(o0)', [['synth/noise']]],
  ['dla discarded fieldTex with invalid string is ignored when canonical heightTex is present', 'solid().dla(heightTex: noise(), fieldTex: "bad").write(o0)', [['synth/noise']]],
  ['dla discarded earlier fieldTex with invalid string is ignored when canonical heightTex is present', 'solid().dla(fieldTex: "bad", heightTex: noise()).write(o0)', [['synth/noise']]],
]) {
  test(`GAP-087 ${label}`, () => {
    const compiled = compileProgram(body)
    assert.deepEqual(compiled.diagnostics, [s007('fieldTex', 'heightTex')])
    assert.deepEqual(inlineIds(compiled), expectedInlines)
  })
}

test('GAP-087 custom registered definition canonical param wins over later alias and emits S007', () => {
  const reg = customRegistry()
  const compiled = compileProgram('tracer(heightTex: 5, fieldTex: 3).write(o0)', reg, 'points')
  assert.equal(compiled.chains[0].steps[0].params.heightTex, 5)
  assert.deepEqual(compiled.diagnostics, [s007('fieldTex', 'heightTex')])
})

test('GAP-087 S007 precedes argument S002 warning on the same call', () => {
  const reg = customRegistry()
  const compiled = compileProgram('tracer(fieldTex: #ff0000).write(o0)', reg, 'points')
  assert.equal(compiled.chains[0].steps[0].params.heightTex, 2)
  assert.deepEqual(compiled.diagnostics, [
    s007('fieldTex', 'heightTex'),
    {
      code: 'S002',
      severity: 'warning',
      message: "Argument out of range for 'heightTex' in tracer()",
    },
  ])
})

test('GAP-087 let-declaration checks still inspect distinct canonical and alias kwargs', () => {
  assert.throws(
    () => compileProgram('let d = dla(heightTex: noise(), fieldTex: solid(alpha: rand(0, 1)))\nsolid().d().write(o0)'),
    /Random calls in an effect held by a let are not supported yet: 'd'/,
  )
  assert.throws(
    () => compileProgram('let d = dla(heightTex: noise(), fieldTex: solid(alpha: d))\nsolid().d().write(o0)'),
    (error) => error.code === 'S001' && error.message.endsWith(': Automation cycle detected: d -> d'),
  )
})

test('GAP-087 controls: canonical heightTex and positional args emit no S007 warning', () => {
  for (const body of [
    'solid().dla(heightTex: noise()).write(o0)',
    'noise().flow(heightTex: noise()).write(o0)',
    'solid().physarum(heightTex: noise()).write(o0)',
    'solid().dla(noise()).write(o0)',
  ]) {
    assert.deepEqual(compileProgram(body).diagnostics, [], body)
  }
})

test('GAP-087 multiple distinct aliases on one call each migrate and each emit S007', () => {
  const compiled = compileProgram('noise().mashup(source: solid(), layer0_tex: noise()).write(o0)', registry, 'synth, mixer, render')
  assert.deepEqual(compiled.diagnostics, [s007('source', 'baseTex'), s007('layer0_tex', 'layer0Tex')])
  const params = compiled.chains[0].steps[1].params
  // Each alias value lands on its own canonical name, in call order.
  assert.equal(params.baseTex?.name, 'inline:0')
  assert.equal(params.layer0Tex?.name, 'inline:1')
  assert.ok(!('source' in params) && !('layer0_tex' in params))
})

test('GAP-087 S007 follows paramAliases declaration order, not call-site order', () => {
  const compiled = compileProgram('noise().mashup(layer0_tex: noise(), source: solid()).write(o0)', registry, 'synth, mixer, render')
  // Upstream resolveParamAliases iterates the alias table, so `source` is
  // reported before the earlier-written `layer0_tex`.
  assert.deepEqual(compiled.diagnostics, [s007('source', 'baseTex'), s007('layer0_tex', 'layer0Tex')])
})

test('GAP-087 repeated identical alias reports a single S007 and keeps the last value', () => {
  const compiled = compileProgram('noise().mashup(source: solid(), source: noise()).write(o0)', registry, 'synth, mixer, render')
  assert.deepEqual(compiled.diagnostics, [s007('source', 'baseTex')])
  const step = compiled.chains[0].steps[1]
  // The later duplicate wins; the discarded argument's chain is not inlined.
  assert.equal(step.params.baseTex?.loc.column, 41)
  assert.equal((step.inlineChains ?? []).length, 1)
  assert.equal(step.inlineChains[0].chain.steps[0].definition.id, 'synth/noise')
})

test('GAP-087 alias reports the canonical name in S016 and never leaks the alias', () => {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: { octaves: { type: 'int', default: 2, min: 1, max: 8 } },
    paramAliases: { depth: 'octaves' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  assert.throws(
    () => compileProgram('tracer(depth: 0 / 0).write(o0)', reg, 'points'),
    (error) => error.code === 'S016' && /'octaves' in tracer\(\)/.test(error.message) && !/'depth'/.test(error.message),
  )
})
