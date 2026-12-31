import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// Deprecated parameter aliases resolve exactly as upstream's
// resolveParamAliases (shaders/src/lang/paramAliases.js): an alias present
// without its canonical name migrates the value; with both present the
// canonical name wins; the alias is always consumed.
function aliasedDefinition() {
  return new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: {
      heightTex: { type: 'float', default: 2 },
      seed: { type: 'int', default: 1 },
    },
    paramAliases: { fieldTex: 'heightTex' },
    passes: [{ kernel: 'points/tracer/main' }],
  })
}

function aliasedRegistry() {
  const out = new EffectRegistry()
  out.register(aliasedDefinition())
  return out
}

test('a deprecated alias migrates its value when the canonical name is absent', () => {
  const values = aliasedDefinition().normalizeArguments([{ name: 'fieldTex', value: 3 }])
  assert.equal(values.heightTex, 3)
  assert.ok(!('fieldTex' in values))
  assert.equal(values.seed, 1)
})

test('the canonical name wins when both names are present', () => {
  const values = aliasedDefinition().normalizeArguments([
    { name: 'fieldTex', value: 3 },
    { name: 'heightTex', value: 5 },
  ])
  assert.equal(values.heightTex, 5)
  assert.ok(!('fieldTex' in values))
})

test('positional arguments keep their positional names', () => {
  const values = aliasedDefinition().normalizeArguments([{ name: null, value: 3 }])
  assert.equal(values.heightTex, 3)
})

test('an unknown name still reports the supplied name', () => {
  assert.throws(() => aliasedDefinition().normalizeArguments([{ name: 'bogus', value: 1 }]), /Unknown parameter "bogus"/)
})

test('the DSL resolves an alias argument and records the canonical name', () => {
  const plan = compileDsl('search points\ntracer(fieldTex: 3).write(o0)\nrender(o0)', aliasedRegistry())
  const step = plan.chains[0].steps[0]
  assert.equal(step.params.heightTex, 3)
  assert.ok(!('fieldTex' in step.params))
  assert.deepEqual([...step.explicitParams], ['heightTex'])
})

test('the DSL records the canonical name once when both names are present', () => {
  const plan = compileDsl('search points\ntracer(fieldTex: 3, heightTex: 5).write(o0)\nrender(o0)', aliasedRegistry())
  const step = plan.chains[0].steps[0]
  assert.equal(step.params.heightTex, 5)
  assert.deepEqual([...step.explicitParams], ['heightTex'])
})

test('an alias hit warns with the upstream deprecation text', () => {
  const warnings = []
  const original = console.warn
  console.warn = (message) => warnings.push(message)
  try {
    aliasedDefinition().normalizeArguments([{ name: 'fieldTex', value: 3 }])
    aliasedDefinition().normalizeArguments([
      { name: 'fieldTex', value: 3 },
      { name: 'heightTex', value: 5 },
    ])
  } finally {
    console.warn = original
  }
  const expected = "param 'fieldTex' is deprecated, use 'heightTex' instead. Aliases will be removed on 2028-06-01."
  assert.deepEqual(warnings, [expected, expected])
})

test('a canonical argument does not warn', () => {
  const warnings = []
  const original = console.warn
  console.warn = (message) => warnings.push(message)
  try {
    aliasedDefinition().normalizeArguments([{ name: 'heightTex', value: 3 }])
  } finally {
    console.warn = original
  }
  assert.deepEqual(warnings, [])
})

test('the flow, dla and physarum catalog effects accept the heightTex alias', () => {
  const registry = createDefaultRegistry()
  for (const id of ['points/flow', 'points/dla', 'points/physarum']) {
    const definition = registry.get(...id.split('/'))
    assert.ok(definition, id)
    assert.deepEqual(definition.paramAliases, { fieldTex: 'heightTex' }, id)
    const aliased = definition.normalizeArguments([{ name: 'fieldTex', value: 'inputTex' }])
    const canonical = definition.normalizeArguments([{ name: 'heightTex', value: 'inputTex' }])
    assert.deepEqual(aliased, canonical, id)
  }
})

test('a real catalog alias hit emits the upstream deprecation warning', () => {
  const definition = createDefaultRegistry().get('points', 'flow')
  const warnings = []
  const original = console.warn
  console.warn = (message) => warnings.push(message)
  try {
    definition.normalizeArguments([{ name: 'fieldTex', value: 'inputTex' }])
  } finally {
    console.warn = original
  }
  assert.deepEqual(warnings, [
    "param 'fieldTex' is deprecated, use 'heightTex' instead. Aliases will be removed on 2028-06-01.",
  ])
})

// An alias table is a plain object, so its inherited Object.prototype members
// (`constructor`, `toString`, ...) must not be read as aliases. A declared
// parameter carrying one of those names keeps its own name and value.
function inheritedNameDefinition(name) {
  return new EffectDefinition({
    namespace: 'points',
    func: 'tracer',
    kind: 'generator',
    params: {
      heightTex: { type: 'float', default: 2 },
      [name]: { type: 'int', default: 1 },
    },
    paramAliases: { fieldTex: 'heightTex' },
    passes: [{ kernel: 'points/tracer/main' }],
  })
}

test('an inherited Object.prototype name is not treated as an alias', () => {
  for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
    const definition = inheritedNameDefinition(name)
    const named = definition.normalizeArguments([{ name, value: 7 }])
    assert.equal(named[name], 7, `${name} named`)
    assert.equal(named.heightTex, 2, `${name} named keeps the other default`)
    const positional = definition.normalizeArguments([{ name: null, value: 7 }])
    assert.deepEqual(positional, { heightTex: 7, [name]: 1 }, `${name} positional`)
  }
})

test('the DSL keeps an argument named after an inherited member', () => {
  const registry = new EffectRegistry()
  registry.register(inheritedNameDefinition('constructor'))
  const plan = compileDsl('search points\ntracer(constructor: 7).write(o0)\nrender(o0)', registry)
  const step = plan.chains[0].steps[0]
  assert.equal(step.params.constructor, 7)
  assert.equal(step.params.heightTex, 2)
  assert.deepEqual([...step.explicitParams], ['constructor'])
})

test('a mixed call keeps an inherited-member name beside a real alias', () => {
  const registry = new EffectRegistry()
  registry.register(inheritedNameDefinition('constructor'))
  const positional = compileDsl('search points\ntracer(4, constructor: 7).write(o0)\nrender(o0)', registry)
  const first = positional.chains[0].steps[0]
  assert.equal(first.params.heightTex, 4)
  assert.equal(first.params.constructor, 7)
  assert.deepEqual([...first.explicitParams].sort(), ['constructor', 'heightTex'])
  const aliased = compileDsl('search points\ntracer(4, fieldTex: 7).write(o0)\nrender(o0)', registry)
  const second = aliased.chains[0].steps[0]
  assert.equal(second.params.heightTex, 7)
  assert.equal(second.params.constructor, 4)
  assert.deepEqual([...second.explicitParams].sort(), ['constructor', 'heightTex'])
})

// A repeated alias target must resolve by the same rule as a repeated
// canonical name (last supply wins), and an alias must yield to the canonical
// name whatever the source order. The compiler already settles duplicates that
// way; a definition that resolved the first alias instead made the pair
// disagree about the same call.
test('duplicate alias supply resolves last-wins, matching the canonical name rule', () => {
  const warn = console.warn
  console.warn = () => {}
  try {
    const lastWins = aliasedDefinition().normalizeArguments([
      { name: 'fieldTex', value: 3 },
      { name: 'fieldTex', value: 8 },
    ])
    assert.equal(lastWins.heightTex, 8)
    assert.equal(lastWins.seed, 1)
    const canonicalLastWins = aliasedDefinition().normalizeArguments([
      { name: 'heightTex', value: 3 },
      { name: 'heightTex', value: 8 },
    ])
    assert.equal(canonicalLastWins.heightTex, 8)
    assert.deepEqual(lastWins, canonicalLastWins)
    // Canonical presence wins over every alias supply, in either order.
    for (const args of [
      [{ name: 'heightTex', value: 5 }, { name: 'fieldTex', value: 9 }],
      [{ name: 'fieldTex', value: 9 }, { name: 'heightTex', value: 5 }],
    ]) {
      assert.equal(aliasedDefinition().normalizeArguments(args).heightTex, 5, JSON.stringify(args))
    }
    // An alias the source explicitly leaves undefined keeps the default.
    assert.equal(aliasedDefinition().normalizeArguments([{ name: 'fieldTex', value: undefined }]).heightTex, 2)
  } finally {
    console.warn = warn
  }
})

test('the DSL and the definition agree on a repeated alias and on precedence', () => {
  const registry = aliasedRegistry()
  const duplicated = compileDsl('search points\ntracer(fieldTex: 3, fieldTex: 8).write(o0)\nrender(o0)', registry)
  const step = duplicated.chains[0].steps[0]
  assert.equal(step.params.heightTex, 8)
  assert.deepEqual(duplicated.diagnostics.map((diagnostic) => diagnostic.code), ['S007'])
  const both = compileDsl('search points\ntracer(heightTex: 5, fieldTex: 9).write(o0)\nrender(o0)', registry)
  assert.equal(both.chains[0].steps[0].params.heightTex, 5)
  assert.deepEqual([...both.chains[0].steps[0].explicitParams], ['heightTex'])
})

// A sparse or malformed argument list has no name or value to read. Report the
// argument instead of failing on a property dereference of a hole.
test('a sparse or non-object argument is rejected by name, not by a TypeError dereference', () => {
  const sparse = [{ name: 'heightTex', value: 5 }, ,]
  assert.throws(
    () => aliasedDefinition().normalizeArguments(sparse),
    (error) => error instanceof TypeError && /^Argument 2 for points\/tracer must be an object with name and value$/.test(error.message),
  )
  assert.throws(
    () => aliasedDefinition().normalizeArguments([{ name: 'heightTex', value: 5 }, null]),
    /^TypeError: Argument 2 for points\/tracer must be an object with name and value$/,
  )
  assert.throws(
    () => aliasedDefinition().normalizeArguments(['heightTex']),
    /^TypeError: Argument 1 for points\/tracer must be an object with name and value$/,
  )
})
