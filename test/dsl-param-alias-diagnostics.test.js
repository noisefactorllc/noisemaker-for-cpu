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

test('GAP-087 a canonical parameter named like an Object.prototype member still resolves', () => {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: {
      toString: { type: 'float', default: 2, min: 0, max: 10 },
      octaves: { type: 'int', default: 2, min: 1, max: 8 },
    },
    paramAliases: { legacyDepth: 'toString' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  // `toString` is an own parameter, not an inherited alias: no S007, value wins.
  const canonical = compileProgram('tracer(toString: 5, octaves: 4).write(o0)', reg, 'points')
  assert.deepEqual(canonical.diagnostics, [])
  assert.equal(canonical.chains[0].steps[0].params.toString, 5)
  assert.equal(canonical.chains[0].steps[0].params.octaves, 4)
  // An alias pointing at that name migrates and warns exactly once.
  const aliased = compileProgram('tracer(legacyDepth: 9).write(o0)', reg, 'points')
  assert.equal(aliased.chains[0].steps[0].params.toString, 9)
  assert.deepEqual(aliased.diagnostics, [s007('legacyDepth', 'toString')])
  // A prototype member that is not declared stays an unknown parameter.
  for (const name of ['valueOf', 'constructor', 'hasOwnProperty', '__proto__']) {
    assert.throws(
      () => compileProgram(`tracer(${name}: 1).write(o0)`, reg, 'points'),
      (error) => error.code === 'S001' && error.message.includes(`Unknown parameter "${name}"`),
      name,
    )
  }
})

test('GAP-087 alias resolution is one hop and fails closed on unusable targets', () => {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: { h: { type: 'float', default: 1 } },
    // `a -> b -> h` must not be chased; a numeric or empty target names no param.
    paramAliases: { a: 'b', b: 'h', n: 5, e: '' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  const oneHop = compileProgram('tracer(b: 7).write(o0)', reg, 'points')
  assert.equal(oneHop.chains[0].steps[0].params.h, 7)
  assert.deepEqual(oneHop.diagnostics, [s007('b', 'h')])
  for (const name of ['a', 'n', 'e']) {
    assert.throws(
      () => compileProgram(`tracer(${name}: 2).write(o0)`, reg, 'points'),
      (error) => error.code === 'S001' && error.message.includes(`Unknown parameter "${name}"`),
      name,
    )
  }
})

test('GAP-087 a self-mapping alias entry is not a deprecation', () => {
  // A table entry `octaves: 'octaves'` names no rename; warning would read
  // "param 'octaves' is deprecated, use 'octaves' instead". EffectDefinition
  // already skips this case (suppliedName !== name), so the compiler must too,
  // and the value must still land on the canonical parameter.
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: { octaves: { type: 'int', default: 2, min: 1, max: 8 } },
    paramAliases: { octaves: 'octaves' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  const compiled = compileProgram('tracer(octaves: 5).write(o0)', reg, 'points')
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(compiled.chains[0].steps[0].params.octaves, 5)
  // A real rename in the same table still warns.
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'probe',
    kind: 'generator',
    params: { h: { type: 'float', default: 1 } },
    paramAliases: { h: 'h', old: 'h' },
    passes: [{ kernel: 'points/probe/main' }],
  }))
  const mixed = compileProgram('probe(old: 4).write(o0)', reg, 'points')
  assert.deepEqual(mixed.diagnostics, [s007('old', 'h')])
})

test('GAP-087 a declared parameter that also names an alias key keeps its own slot', () => {
  // The alias table's key is also a declared parameter. Renaming it to
  // `ridges` would leave the declared `octaves` unsettable and move its value
  // into a sibling slot, so the own parameter wins - and the definition and
  // the DSL must agree about that, not only the compiler.
  const definition = new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: {
      octaves: { type: 'int', default: 2, min: 1, max: 8 },
      ridges: { type: 'int', default: 3, min: 1, max: 9 },
    },
    // `octaves` is a declared parameter, so this entry names no rename; `depth`
    // is a real rename onto the same target and must still warn.
    paramAliases: { octaves: 'ridges', depth: 'ridges' },
    passes: [{ kernel: 'points/tracer/main' }],
  })
  const reg = new EffectRegistry()
  reg.register(definition)
  const compiled = compileProgram('tracer(octaves: 5).write(o0)', reg, 'points')
  const params = compiled.chains[0].steps[0].params
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(params.octaves, 5)
  assert.equal(params.ridges, 3)
  const values = definition.normalizeArguments([{ name: 'octaves', value: 5 }])
  assert.equal(values.octaves, 5)
  assert.equal(values.ridges, 3)
  // A real rename elsewhere in the same table still migrates and warns once.
  const renamed = compileProgram('tracer(octaves: 5, depth: 6).write(o0)', reg, 'points')
  assert.equal(renamed.chains[0].steps[0].params.octaves, 5)
  assert.deepEqual(renamed.diagnostics, [s007('depth', 'ridges')])
})

test('GAP-087 the definition rejects unusable alias targets without renaming', () => {
  // Numeric, undefined and empty targets name no parameter: the definition,
  // like the compiler, keeps the supplied name and reports it as unknown
  // instead of rewriting it to the target and hiding the declared parameter.
  const definition = new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: { h: { type: 'float', default: 1 } },
    paramAliases: { a: 'b', b: 'h', n: 5, u: undefined, e: '' },
    passes: [{ kernel: 'points/tracer/main' }],
  })
  const warnings = []
  const original = console.warn
  console.warn = (message) => warnings.push(message)
  try {
    assert.equal(definition.normalizeArguments([{ name: 'b', value: 7 }]).h, 7)
    for (const name of ['a', 'n', 'u', 'e']) {
      assert.throws(
        () => definition.normalizeArguments([{ name, value: 2 }]),
        (error) => error.message.includes(`Unknown parameter "${name}"`),
        name,
      )
    }
  } finally {
    console.warn = original
  }
  // Only the one real hop is a deprecation; a rewrite that never happened
  // must not announce one.
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /param 'b' is deprecated, use 'h' instead/)
})

test('GAP-087 an alias whose target is a prototype-named parameter stays an own key', () => {
  // `__proto__` is declared, so the alias table may name it: the value must
  // land in an own slot of the params object and never on its prototype.
  const definition = new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: JSON.parse('{"__proto__":{"type":"float","default":0.5,"min":0,"max":1}}'),
    paramAliases: { legacy: '__proto__' },
    passes: [{ kernel: 'points/tracer/main' }],
  })
  const values = definition.normalizeArguments([{ name: 'legacy', value: 0.75 }])
  assert.ok(Object.hasOwn(values, '__proto__'))
  assert.equal(Object.getOwnPropertyDescriptor(values, '__proto__').value, 0.75)
  assert.equal(Object.getPrototypeOf(values), Object.prototype)
  assert.equal(Object.hasOwn(Object.prototype, 'legacy'), false)
  assert.equal(Object.getPrototypeOf(Object.prototype), null)
})

test('GAP-087 a declared parameter named __proto__ stays an own key', () => {
  // JSON.parse keeps `__proto__` as an own key of the params literal; the
  // compiler must store it as an own property of the frozen params object and
  // must never touch Object.prototype.
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: JSON.parse('{"__proto__":{"type":"float","default":0.5,"min":0,"max":1},"h":{"type":"float","default":1}}'),
    paramAliases: { legacy: '__proto__' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  const compiled = compileProgram('tracer(legacy: 0.75).write(o0)', reg, 'points')
  const params = compiled.chains[0].steps[0].params
  assert.ok(Object.hasOwn(params, '__proto__'))
  assert.equal(Object.getOwnPropertyDescriptor(params, '__proto__').value, 0.75)
  assert.equal(Object.getPrototypeOf(params), Object.prototype)
  assert.deepEqual(compiled.diagnostics, [s007('legacy', '__proto__')])
  // The range guard still applies to that key (S002 is a warning, not a throw).
  const clamped = compileProgram('tracer(__proto__: 2).write(o0)', reg, 'points')
  assert.equal(Object.getOwnPropertyDescriptor(clamped.chains[0].steps[0].params, '__proto__').value, 1)
  assert.deepEqual(clamped.diagnostics.map((entry) => entry.code), ['S002'])
  assert.equal(Object.prototype.legacy, undefined)
  assert.equal(Object.prototype.threw, undefined)
})

test('GAP-087 a positional argument never travels through the alias table', () => {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: {
      octaves: { type: 'int', default: 2, min: 1, max: 8 },
      ridges: { type: 'int', default: 3, min: 1, max: 9 },
    },
    // The alias name is itself the first declared parameter: a positional
    // argument binds by position (upstream's kwarg-only alias resolution), so
    // `octaves` keeps its own value and neither S007 nor a retarget happens.
    paramAliases: { octaves: 'ridges' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  const compiled = compileProgram('tracer(4).write(o0)', reg, 'points')
  const params = compiled.chains[0].steps[0].params
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(params.octaves, 4)
  assert.equal(params.ridges, 3)
})

test('GAP-087 an alias keeps the canonical int guard and the 2^24 boundary', () => {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: { octaves: { type: 'int', default: 2, min: 1, max: 8 } },
    paramAliases: { depth: 'octaves' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  // 2^24 - 1 is exact: it clamps to the declared max, S007 then S002.
  const clamped = compileProgram('tracer(depth: 16777215).write(o0)', reg, 'points')
  assert.equal(clamped.chains[0].steps[0].params.octaves, 8)
  assert.deepEqual(clamped.diagnostics.map((entry) => entry.code), ['S007', 'S002'])
  // 2^24 has no exact float32 integer: S016 under the canonical name only.
  for (const value of ['16777216', '-16777216', '16777215.5']) {
    assert.throws(
      () => compileProgram(`tracer(depth: ${value}).write(o0)`, reg, 'points'),
      (error) => error.code === 'S016' && /'octaves'/.test(error.message) && !/'depth'/.test(error.message),
      value,
    )
  }
})

test('GAP-087 an alias may not displace a declared parameter it points at', () => {
  // `octaves` is declared and is also an alias key (its entry names no rename),
  // so it is a canonical parameter. `legacy: 'octaves'` points at it. The alias
  // must not win: `octaves` keeps its authored value in either source order, and
  // the definition and the compiler must agree about the surviving value.
  const definition = new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: {
      octaves: { type: 'int', default: 2, min: 1, max: 9 },
      ridges: { type: 'int', default: 3, min: 1, max: 9 },
    },
    paramAliases: { octaves: 'ridges', legacy: 'octaves' },
    passes: [{ kernel: 'points/tracer/main' }],
  })
  const reg = new EffectRegistry()
  reg.register(definition)
  for (const body of ['tracer(octaves: 5, legacy: 7).write(o0)', 'tracer(legacy: 7, octaves: 5).write(o0)']) {
    const params = compileProgram(body, reg, 'points').chains[0].steps[0].params
    assert.equal(params.octaves, 5, body)
    assert.equal(params.ridges, 3, body)
  }
  const values = definition.normalizeArguments([{ name: 'octaves', value: 5 }, { name: 'legacy', value: 7 }])
  assert.equal(values.octaves, 5)
  assert.equal(values.ridges, 3)
  // The same rule for a parameter name that also exists on Object.prototype.
  const proto = new EffectDefinition({
    namespace: 'points',
    func: 'probe',
    kind: 'generator',
    params: { toString: { type: 'int', default: 2, min: 1, max: 9 } },
    paramAliases: { toString: 'toString', legacyDepth: 'toString' },
    passes: [{ kernel: 'points/probe/main' }],
  })
  reg.register(proto)
  for (const body of ['probe(toString: 4, legacyDepth: 8).write(o0)', 'probe(legacyDepth: 8, toString: 4).write(o0)']) {
    const params = compileProgram(body, reg, 'points').chains[0].steps[0].params
    assert.equal(params.toString, 4, body)
  }
  assert.equal(proto.normalizeArguments([{ name: 'legacyDepth', value: 8 }, { name: 'toString', value: 4 }]).toString, 4)
})

test('GAP-087 an alias key that is not a declared parameter is only a rename', () => {
  // `a -> b -> h` is one hop; `a` therefore names no parameter at all, so it is
  // reported unknown under its own name and never silently becomes `b`.
  const definition = new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: { h: { type: 'int', default: 1, min: -9, max: 9 } },
    paramAliases: { a: 'b', b: 'h', n: 5, u: undefined, e: '' },
    passes: [{ kernel: 'points/tracer/main' }],
  })
  const reg = new EffectRegistry()
  reg.register(definition)
  // A single-hop alias paired with its own target keeps the target's value.
  for (const body of ['tracer(b: 7, a: 4).write(o0)', 'tracer(a: 4, b: 7).write(o0)']) {
    assert.throws(
      () => compileProgram(body, reg, 'points'),
      (error) => error.code === 'S001' && error.message.includes('Unknown parameter "a"'),
      body,
    )
  }
  // A declared parameter whose alias entry has an unusable target keeps its slot
  // in both paths, and no S007 is emitted for a rename that never happens.
  for (const [aliases, name] of [[{ n: 5 }, 'n'], [{ u: undefined }, 'u'], [{ e: '' }, 'e']]) {
    const probe = new EffectDefinition({
      namespace: 'points',
      func: `probe${name}`,
      kind: 'generator',
      params: { [name === 'n' ? 'n' : 'h']: { type: 'int', default: 1, min: -9, max: 9 } },
      paramAliases: aliases,
      passes: [{ kernel: `points/probe${name}/main` }],
    })
    const declared = name === 'n' ? 'n' : 'h'
    reg.register(probe)
    assert.equal(probe.normalizeArguments([{ name: declared, value: 4 }])[declared], 4, name)
    const params = compileProgram(`probe${name}(${declared}: 4).write(o0)`, reg, 'points').chains[0].steps[0].params
    assert.equal(params[declared], 4, name)
  }
})

// An alias key that is also declared as a parameter is not a rename: the name
// keeps its own slot, no S007 fires, and the value it carries is its own.
test('an own parameter that is also an alias key stays itself', () => {
  const reg = new EffectRegistry()
  reg.register(new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: {
      octaves: { type: 'int', default: 2, min: 1, max: 9 },
      ridges: { type: 'int', default: 3, min: 1, max: 9 },
    },
    // `octaves` points at a name that is not a parameter at all; ` ridges` is
    // itself a parameter and an alias of `octaves` at the same time.
    paramAliases: { octaves: 'missing', ridges: 'octaves', legacy: 'octaves' },
    passes: [{ kernel: 'points/tracer/main' }],
  }))
  // Both names are declared, so neither is a rename: each keeps its own value
  // and the unset one keeps its default.
  for (const [body, expected] of [
    ['tracer(octaves: 5).write(o0)', { octaves: 5, ridges: 3 }],
    ['tracer(octaves: 5, ridges: 4).write(o0)', { octaves: 5, ridges: 4 }],
  ]) {
    const compiled = compileProgram(body, reg, 'points')
    assert.deepEqual(compiled.diagnostics.map((entry) => entry.code), [], body)
    assert.deepEqual({ ...compiled.chains[0].steps[0].params }, expected, body)
  }
  const both = compileProgram('tracer(octaves: 5, ridges: 4, legacy: 6).write(o0)', reg, 'points')
  assert.deepEqual(both.diagnostics.map((entry) => entry.code), ['S007'], 'only the real rename warns')
  assert.deepEqual({ ...both.chains[0].steps[0].params }, { octaves: 5, ridges: 4 })
})

// A declared `__proto__` parameter cannot reach the params object as a
// prototype, and reading it back does not see an inherited value.
test('a declared __proto__ parameter stays an own key', () => {
  const reg = new EffectRegistry()
  const probe = new EffectDefinition({
    namespace: 'points',
    func: 'protoProbe',
    kind: 'generator',
    params: { ['__proto__']: { type: 'int', default: 1, min: -9, max: 9 } },
    paramAliases: { legacy: '__proto__' },
    passes: [{ kernel: 'points/protoProbe/main' }],
  })
  reg.register(probe)
  const values = probe.normalizeArguments([{ name: 'legacy', value: 7 }])
  assert.deepEqual(Object.keys(values), ['__proto__'])
  assert.equal(Object.getOwnPropertyDescriptor(values, '__proto__').value, 7)
  assert.equal(Object.getPrototypeOf(values), Object.prototype)
  assert.equal({}.polluted, undefined)
  const params = compileProgram('protoProbe(legacy: 7).write(o0)', reg, 'points').chains[0].steps[0].params
  assert.equal(Object.getOwnPropertyDescriptor(params, '__proto__')?.value, 7)
  assert.equal(Object.getPrototypeOf(params), Object.prototype)
  assert.equal(Object.prototype.polluted, undefined)
})
