import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// Object.prototype member names must never act as real DSL names: not as let
// bindings, aliases, effect names, parameter names or surface names. They must
// neither resolve through the prototype nor mutate it, and every rejection is a
// clean diagnostic (DslError / TypeError), never an uncaught engine fault.
const PROTO_KEYS = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty']
const HEADER = 'search pts, synth, filter, render\n'
// `pts` is a host/custom namespace, not a built-in one: the DSL header only
// resolves it because this registry registers it, exactly as a host app would.
const registry = createDefaultRegistry().register(new EffectDefinition({
  namespace: 'pts', func: 'probe', kind: 'generator', params: {},
  passes: [{ kernel: 'pts/probe/main' }],
}))

// A definition with a deprecated alias, exercised through both APIs.
function aliasedRegistry() {
  const out = new EffectRegistry()
  out.register(new EffectDefinition({
    namespace: 'pts',
    func: 'tracer',
    kind: 'generator',
    params: {
      heightTex: { type: 'float', default: 2 },
      seed: { type: 'int', default: 1 },
    },
    paramAliases: { fieldTex: 'heightTex' },
    passes: [{ kernel: 'pts/tracer/main' }],
  }))
  return out
}

// Object.prototype must be byte-for-byte unchanged in shape after every case.
function assertPrototypeIntact() {
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype), [
    'constructor', '__defineGetter__', '__defineSetter__', 'hasOwnProperty',
    '__lookupGetter__', '__lookupSetter__', 'isPrototypeOf', 'propertyIsEnumerable',
    'toString', 'valueOf', '__proto__', 'toLocaleString',
  ])
  assert.equal(Object.getPrototypeOf({}), Object.prototype)
  assert.equal(Object.getPrototypeOf(''), String.prototype)
}

// Every rejection must be the engine's own diagnostic, never a raw TypeError
// escaping from an inherited member call.
function assertDslError(fn, pattern, label) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof Error && err.name === 'DslError', `${label}: ${err?.constructor?.name}`)
    if (pattern) assert.match(err.message, pattern, label)
    return true
  }, label)
}

function assertTypeError(fn, pattern, label) {
  assert.throws(fn, (err) => {
    assert.equal(err.constructor, TypeError, `${label}: ${err?.constructor?.name}`)
    assert.match(err.message, pattern, label)
    return true
  }, label)
}

function compile(src, reg = registry) {
  return compileDsl(HEADER + src, reg)
}

test('prototype-named let bindings compile as values and never become prototype members', () => {
  for (const key of PROTO_KEYS) {
    const plan = compile(`let ${key} = 2\nnoise(seed: ${key}).write(o0)`)
    assert.equal(plan.renderSurface, 'o0', key)
    assert.equal(plan.chains[0].steps[0].params.seed, 2, key)
  }
  // A let may shadow a callable only where the name is not an inherited
  // callable itself; the call still resolves as an effect.
  for (const key of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
    const plan = compile(`let ${key} = noise\n${key}(seed: 3).write(o0)`)
    assert.equal(plan.renderSurface, 'o0', key)
    assert.equal(plan.chains[0].steps[0].params.seed, 3, key)
  }
  assert.equal(compile('let __proto__ = noise\n__proto__(seed: 7).write(o0)').chains[0].steps[0].params.seed, 7)
  // An unbound prototype name is a plain unknown variable, not a prototype hit.
  for (const key of PROTO_KEYS) {
    assertDslError(() => compile(`noise(seed: ${key}).write(o0)`), /Variable used before assignment/, key)
  }
  assertPrototypeIntact()
})

test('prototype keys are not effect names: unknown effect reports S001, never a prototype hit', () => {
  for (const key of PROTO_KEYS) {
    assert.throws(() => compile(`noise(seed: 1).${key}().write(o0)`), (err) => {
      assert.ok(err instanceof Error && err.name === 'DslError', `${key}: ${err?.constructor?.name}`)
      assert.equal(err.code, 'S001', key)
      assert.match(err.message, new RegExp(`Unknown effect "${key}"`), key)
      return true
    }, `${key} in chained position`)
    // A bare prototype name is an unknown effect too, reported by name.
    assertDslError(() => compile(`${key}(seed: 1)`), /Unknown effect "[\s\S]*" in search namespaces/, `${key}() call`)
  }
  // Positive controls for both shapes.
  assert.equal(compile('noise(seed: 1).write(o0)').renderSurface, 'o0')
  assert.equal(compile('noise(seed: 1).blur().write(o0)').chains[0].steps.length, 3)
  assertPrototypeIntact()
})

test('prototype keys are not parameters: unknown parameter is reported as unknown, not as a type failure', () => {
  const reg = aliasedRegistry()
  for (const key of PROTO_KEYS) {
    // API path.
    assertTypeError(
      () => reg.get('pts', 'tracer').normalizeArguments([{ name: key, value: 5 }], {}),
      new RegExp(`^Unknown parameter "${key}"`),
      key,
    )
    // DSL path, alone and beside a real alias. Each of these is otherwise a
    // valid program, so the failure cannot come from a broken control.
    for (const src of [
      `tracer(seed: 3, ${key}: 5).write(o0)`,
      `tracer(fieldTex: 4, ${key}: 5).write(o0)`,
      `let x = tracer\nx(seed: 3, ${key}: 5).write(o0)`,
    ]) {
      assertDslError(() => compile(src, reg), new RegExp(`Unknown parameter "${key}"`), `${key} in ${src}`)
    }
  }
  // Positive controls: the declared parameter and the real alias still work,
  // and the alias resolves to its canonical name.
  assert.equal(reg.get('pts', 'tracer').normalizeArguments([{ name: 'fieldTex', value: 4 }], {}).heightTex, 4)
  const plan = compile('tracer(fieldTex: 4, seed: 2).write(o0)', reg)
  assert.equal(plan.chains[0].steps[0].params.heightTex, 4)
  assertPrototypeIntact()
})

test('prototype keys never resolve through member, string or palette choices', () => {
  const bitwise = registry.get('synth', 'bitwise')
  const colorLab = registry.get('classicNoisedeck', 'colorLab')
  // Positive controls: each accepts a bare word from its own choices.
  const channel = registry.get('filter', 'channel')
  const text = registry.get('filter', 'text')
  assert.equal(channel.normalizeArguments([{ name: 'channel', value: 'g' }], {}).channel, 1)
  assert.equal(text.normalizeArguments([{ name: 'font', value: 'serif' }], {}).font, 'serif')
  assert.equal(bitwise.normalizeArguments([{ name: 'colorMode', value: 'rgb' }], {}).colorMode, 1)
  assert.equal(colorLab.normalizeArguments([{ name: 'palette', value: 'bloob' }], {}).palette, 5)
  for (const key of PROTO_KEYS) {
    assertTypeError(
      () => bitwise.normalizeArguments([{ name: 'colorMode', value: key }], {}),
      /must be one of mono, rgb, hsv/,
      `colorMode ${key}`,
    )
    assertTypeError(
      () => colorLab.normalizeArguments([{ name: 'palette', value: key }], {}),
      /must be one of none, seventiesShirt/,
      `palette ${key}`,
    )
    // String choices map a word to its value; an inherited member is not a
    // choice, so it must fail like any other unknown word instead of resolving
    // to the Object.prototype member itself.
    assertTypeError(
      () => text.normalizeArguments([{ name: 'font', value: key }], {}),
      /must be one of nunito, sansSerif, serif, monospace, cursive, fantasy/,
      `font ${key}`,
    )
  }
  // The same rejection reaches the DSL, where it is a DslError diagnostic.
  assertDslError(
    () => compile('solid(color: #000).text(font: "constructor").write(o0)'),
    /must be one of nunito, sansSerif, serif, monospace, cursive, fantasy/,
    'DSL font constructor',
  )
  assertPrototypeIntact()
})

test('prototype keys are not surface names and never resolve through the prototype', () => {
  for (const key of PROTO_KEYS) {
    for (const src of [`noise(seed: 1).write(${key})`, `render(${key})`]) {
      assertDslError(() => compile(src), /write\(surface\) requires a current image|Expected surface reference/, `${key} in ${src}`)
    }
  }
  // Positive control.
  assert.equal(compile('noise(seed: 1).write(o0)').renderSurface, 'o0')
  assert.equal(compile('noise(seed: 1).write(o0)\nrender(o0)').renderSurface, 'o0')
  assertPrototypeIntact()
})

test('prototype keys never resolve through alias maps or the accumulator', () => {
  const plain = new EffectDefinition({
    namespace: 'pts', func: 'plain', kind: 'generator',
    params: { seed: { type: 'int', default: 1 } },
    passes: [{ kernel: 'pts/plain/main' }],
  })
  // With aliases present an inherited alias hit used to surface as
  // "Unsupported parameter type" instead of "Unknown parameter".
  const aliased = new EffectDefinition({
    namespace: 'pts', func: 'aliased', kind: 'generator',
    params: { seed: { type: 'int', default: 1 } },
    paramAliases: { legacySeed: 'seed' },
    passes: [{ kernel: 'pts/aliased/main' }],
  })
  for (const definition of [plain, aliased]) {
    for (const key of PROTO_KEYS) {
      assertTypeError(
        () => definition.normalizeArguments([{ name: key, value: 2 }], {}),
        new RegExp(`Unknown parameter "${key}"`),
        `${definition.id} ${key}`,
      )
    }
  }
  // Positive controls: real names still resolve through both paths.
  assert.equal(aliased.normalizeArguments([{ name: 'legacySeed', value: 7 }], {}).seed, 7)
  assert.equal(plain.normalizeArguments([{ name: 'seed', value: 9 }], {}).seed, 9)
  assertPrototypeIntact()
})

test('a declared prototype-named parameter stays a null-prototype own key', () => {
  // Only reachable when a definition really declares the name: the params map
  // keeps it as an own key and a positional or named supply never touches the
  // prototype and never leaks an inherited member into the values.
  const definition = new EffectDefinition({
    namespace: 'pts', func: 'protoParam', kind: 'generator',
    params: {
      ['__proto__']: { type: 'float', default: 1 },
      constructor: { type: 'int', default: 2 },
      seed: { type: 'int', default: 3 },
    },
    passes: [{ kernel: 'pts/protoParam/main' }],
  })
  assert.deepEqual(Object.getOwnPropertyNames(definition.params).sort(), ['__proto__', 'constructor', 'seed'])
  const byName = definition.normalizeArguments([
    { name: '__proto__', value: 4 }, { name: 'constructor', value: 5 },
  ], {})
  // The declared prototype-named parameter is an own data key of the result and
  // holds its supplied value; it did not become the result's prototype, and the
  // result neither gained nor lost Object.prototype properties.
  assert.equal(Object.getPrototypeOf(byName), Object.prototype)
  assert.equal(byName.seed, 3)
  assert.equal(Object.hasOwn(byName, '__proto__'), true)
  assert.equal(Object.getOwnPropertyDescriptor(byName, '__proto__').value, 4)
  assert.equal(byName.constructor, 5)
  assert.equal(Object.hasOwn(byName, 'toString'), false)
  // Positional supply reaches the same key, and still nothing leaks to Object.prototype.
  const positional = definition.normalizeArguments([
    { name: null, value: 6 }, { name: null, value: 7 }, { name: null, value: 8 },
  ], {})
  assert.equal(Object.getOwnPropertyDescriptor(positional, '__proto__').value, 6)
  assert.equal(positional.constructor, 7)
  // The prototype is untouched and other objects still see a clean prototype.
  assert.equal(Object.getPrototypeOf({}) === Object.prototype, true)
  assert.equal(({}).seed, undefined)
  assert.equal(Object.getOwnPropertyNames(Object.prototype).length, 12)
  assertPrototypeIntact()
})
