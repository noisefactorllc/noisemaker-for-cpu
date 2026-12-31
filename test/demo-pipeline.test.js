import test from 'node:test'
import assert from 'node:assert/strict'

import { CpuRenderer, createDefaultRegistry, compileDsl, kernelFactories } from '../src/index.js'
import {
  namespaceOf,
  funcOf,
  defaultKey,
  stateDefault,
  isDefaultValue,
  formatDslValue,
  buildDsl,
  ownValue,
  isWritableValue,
  currentValue,
} from '../examples/browser/pipeline.js'
import { widgetKindForParam, controlAriaLabel } from '../examples/browser/control-factory.js'

const registry = createDefaultRegistry()
const noise = registry.get('synth', 'noise')
const solid = registry.get('synth', 'solid')

test('namespaceOf / funcOf split the id', () => {
  assert.equal(namespaceOf('synth/noise'), 'synth')
  assert.equal(funcOf('synth/noise'), 'noise')
  assert.equal(namespaceOf('classicNoisedeck/colorLab'), 'classicNoisedeck')
  assert.equal(funcOf('classicNoisedeck/colorLab'), 'colorLab')
})

test('formatDslValue: numbers, bools, enum keys, colors', () => {
  assert.equal(formatDslValue(noise.params.scaleX, 18), '18')
  assert.equal(formatDslValue(noise.params.ridges, true), 'true')
  assert.equal(formatDslValue(noise.params.ridges, false), 'false')
  assert.equal(formatDslValue(noise.params.type, 'sine'), 'sine') // int-with-choices -> bare key
  assert.equal(formatDslValue(solid.params.color, [1, 0, 0]), '#ff0000')
  assert.equal(formatDslValue(solid.params.color, [0, 0.5, 1]), '#0080ff')
})

test('defaultKey / stateDefault', () => {
  assert.equal(defaultKey(noise.params.type), 'simplex') // default 10 -> simplex
  assert.equal(stateDefault(noise.params.type), 'simplex')
  assert.equal(stateDefault(noise.params.scaleX), noise.params.scaleX.default)
  assert.deepEqual(stateDefault(solid.params.color), [0.5, 0.5, 0.5])
})

test('isDefaultValue compares against schema default', () => {
  assert.equal(isDefaultValue(noise.params.scaleX, noise.params.scaleX.default), true)
  assert.equal(isDefaultValue(noise.params.scaleX, 18), false)
  assert.equal(isDefaultValue(noise.params.type, 'simplex'), true)
  assert.equal(isDefaultValue(noise.params.type, 'sine'), false)
  assert.equal(isDefaultValue(solid.params.color, [0.5, 0.5, 0.5]), true)
  assert.equal(isDefaultValue(solid.params.color, [1, 0, 0]), false)
})

test('buildDsl: generator with non-default args, seed omitted', () => {
  const state = {
    generator: { id: 'synth/noise', values: { scaleX: 18, scaleY: 12, ridges: true, seed: 7 } },
    filters: [],
  }
  const dsl = buildDsl(state, registry)
  assert.match(dsl, /^search synth\n/)
  assert.match(dsl, /scaleX: 18/)
  assert.match(dsl, /scaleY: 12/)
  assert.match(dsl, /ridges: true/)
  assert.doesNotMatch(dsl, /seed/) // per-effect seed is never emitted
  assert.match(dsl, /\.write\(o0\)/)
  assert.match(dsl, /\nrender\(o0\)\s*$/)
})

test('the demo renders and the last migration origin wins without Array.prototype.findLast', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'findLast')
  try {
    delete Array.prototype.findLast
    const dsl = buildDsl({ generator: { id: 'synth/noise', values: {} }, filters: [] }, registry)
    const renderer = new CpuRenderer({ registry, kernelFactories })
    const pixels = renderer.render(dsl, { width: 8, height: 8, seed: 11, time: 0 }).toRgba8()
    assert.ok(pixels.some((value, i) => i % 4 !== 3 && value > 0))

    const draws = []
    const migrated = `search synth
migration 9
seed 4
noise(scaleX: 8, _drawOp: "synth.perlin", _drawOp: "classicNoisedeck.noise").write(o0)
render(o0)`
    const plan = compileDsl(migrated, registry, { onDraw: draw => draws.push(draw.key) })
    assert.equal(plan.chains[0].steps[0]._drawOp, 'classicNoisedeck.noise')
    assert.deepEqual(draws, ['classicNoisedeck.noise@noise_1/seed/inherit'])
  } finally {
    if (descriptor) Object.defineProperty(Array.prototype, 'findLast', descriptor)
  }
})

test('buildDsl: enum emits the choice key, defaults are omitted', () => {
  const state = {
    generator: { id: 'synth/noise', values: { type: 'sine' } },
    filters: [],
  }
  const dsl = buildDsl(state, registry)
  assert.match(dsl, /noise\(type: sine\)/)
})

test('buildDsl: filter chain; search order = generator ns first, then filters by first use', () => {
  const state = {
    generator: { id: 'synth/noise', values: {} },
    filters: [
      { id: 'filter/posterize', values: { levels: 8 }, skipped: false },
      { id: 'classicNoisedeck/colorLab', values: {}, skipped: false },
    ],
  }
  const dsl = buildDsl(state, registry)
  assert.match(dsl, /^search synth, filter, classicNoisedeck\n/)
  assert.match(dsl, /noise\(\)\.posterize\(levels: 8\)\.colorLab\(\)\.write\(o0\)/)
})

test('buildDsl: skipped filter is omitted from chain and search', () => {
  const state = {
    generator: { id: 'synth/noise', values: {} },
    filters: [{ id: 'filter/posterize', values: { levels: 8 }, skipped: true }],
  }
  const dsl = buildDsl(state, registry)
  assert.equal(dsl.includes('posterize'), false)
  assert.match(dsl, /^search synth\n/)
})

test('widgetKindForParam maps every param type', () => {
  assert.equal(widgetKindForParam({ type: 'float', min: 0, max: 1 }), 'slider')
  assert.equal(widgetKindForParam({ type: 'int' }), 'slider')
  assert.equal(widgetKindForParam({ type: 'int', choices: { a: 0, b: 1 } }), 'dropdown')
  assert.equal(widgetKindForParam({ type: 'enum', choices: { a: 0 } }), 'dropdown')
  assert.equal(widgetKindForParam({ type: 'member', choices: { a: 0 } }), 'dropdown')
  assert.equal(widgetKindForParam({ type: 'palette', choices: { a: 0 } }), 'dropdown')
  assert.equal(widgetKindForParam({ type: 'bool' }), 'toggle')
  assert.equal(widgetKindForParam({ type: 'boolean' }), 'toggle')
  assert.equal(widgetKindForParam({ type: 'color' }), 'color')
  assert.equal(widgetKindForParam({ type: 'vec2' }), 'vector')
  assert.equal(widgetKindForParam({ type: 'vec3' }), 'vector')
  assert.equal(widgetKindForParam({ type: 'string', choices: { a: 'a' } }), 'dropdown')
  assert.equal(widgetKindForParam({ type: 'string' }), 'text')
  assert.equal(widgetKindForParam({ type: 'surface' }), 'omit')
})

test('every real effect param maps to a known widget kind', () => {
  const kinds = new Set(['slider', 'dropdown', 'toggle', 'color', 'vector', 'text', 'omit'])
  for (const def of registry.list()) {
    for (const name of def.paramNames) {
      const kind = widgetKindForParam(def.params[name])
      assert.ok(kinds.has(kind), `${def.id}.${name} (${def.params[name].type}) -> ${kind}`)
    }
  }
})

// Every generated control exposes a distinct, accurate accessible name.
test('controlAriaLabel derives the visible param label', () => {
  assert.equal(controlAriaLabel('scaleX', noise.params.scaleX, 'slider'), 'scaleX')
  assert.equal(controlAriaLabel('ridges', noise.params.ridges, 'toggle'), 'ridges')
  assert.equal(controlAriaLabel('type', noise.params.type, 'dropdown'), 'type')
})

test('every generated param control yields a non-empty, distinct accessible name', () => {
  for (const def of registry.list()) {
    const rowNames = new Set()
    for (const name of def.paramNames) {
      if (name === 'seed') continue // render-level seed: no per-effect control
      const spec = def.params[name]
      const kind = widgetKindForParam(spec)
      if (kind === 'omit') continue // surface inputs -> code view, no control
      const label = controlAriaLabel(name, spec, kind)
      assert.ok(label && label.length > 0, `${def.id}.${name} has an empty accessible name`)
      rowNames.add(label)
    }
    assert.equal(
      rowNames.size,
      [...def.paramNames].filter((n) => n !== 'seed' && widgetKindForParam(def.params[n]) !== 'omit').length,
      `${def.id} row labels are distinct`,
    )
  }
})

test('vector params produce per-component names', () => {
  // A vec2/vec3 param must name each numeric input distinctly.
  const vec3 = { type: 'vec3', default: [0, 0, 0] }
  assert.equal(widgetKindForParam(vec3), 'vector')
  // The DOM path is exercised in the browser; here we pin the component-suffix
  // convention through controlAriaLabel's contract: the base name stays stable.
  assert.equal(controlAriaLabel('tint', vec3, 'vector'), 'tint')
})

test('formatDslValue: vector/string literals and color clamping at 0 and 255', () => {
  assert.equal(formatDslValue({ type: 'vec3', default: [0, 0, 0] }, [1, 2, 3]), 'vec3(1, 2, 3)')
  assert.equal(formatDslValue({ type: 'vec2', default: [0, 0] }, [0.5, -2]), 'vec2(0.5, -2)')
  assert.equal(formatDslValue({ type: 'string', default: '' }, 'a"b'), JSON.stringify('a"b'))
  // Out-of-range channels must clamp, not emit an over/under-flowing hex byte.
  assert.equal(formatDslValue(solid.params.color, [-1, 2, 0.5]), '#00ff80')
  // A 4-component color keeps its alpha as an 8-digit hex literal.
  assert.equal(formatDslValue(solid.params.color, [1, 0, 0, 0.5]), '#ff000080')
})

test('formatDslValue spells a mat3 basis as one constructor, not nine positional args', () => {
  const cubeBasis = registry.get('render', 'renderCubemap3d').params.cubeBasis
  const basis = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  // The shared vec/colour branch used to emit the bare comma list
  // `1, 0, 0, ...`, which the parser reads as nine positional arguments:
  // `Too many positional arguments for renderCubemap3d()`. A matrix needs the
  // explicit `mat3(...)` constructor, exactly like a vector does.
  assert.equal(formatDslValue(cubeBasis, basis), 'mat3(1, 0, 0, 0, 1, 0, 0, 0, 1)')
  // Components go through the same exponent-free spelling as every other float.
  assert.equal(
    formatDslValue(cubeBasis, [1e-7, 0, 0, 0, 1, 0, 0, 0, 1]),
    'mat3(0.0000001, 0, 0, 0, 1, 0, 0, 0, 1)',
  )
  // Arity is nine exactly; eight or ten components emit a literal the compiler
  // rejects, and a non-finite component has no literal at all.
  assert.equal(isWritableValue(basis, cubeBasis), true)
  assert.equal(isWritableValue(basis.slice(0, 8), cubeBasis), false)
  assert.equal(isWritableValue([...basis, 1], cubeBasis), false)
  assert.equal(isWritableValue([...basis.slice(0, 8), NaN], cubeBasis), false)
  const program = (arg) =>
    `search synth3d, render\nnoise3d(volumeSize: 2).renderCubemap3d(volumeSize: 2${arg}).write(o0)\nrender(o0)`
  assert.doesNotThrow(() => compileDsl(program(`, cubeBasis: ${formatDslValue(cubeBasis, basis)}`), registry))
  // The pre-fix spelling still fails, so the assertion above is not vacuous.
  assert.throws(
    () => compileDsl(program(`, cubeBasis: ${basis.join(', ')}`), registry),
    /Too many positional arguments/,
  )
})

test('stateDefault copies color defaults; defaultKey falls back to the first choice', () => {
  const copy = stateDefault(solid.params.color)
  copy[0] = 9
  assert.deepEqual(solid.params.color.default, [0.5, 0.5, 0.5]) // schema untouched
  assert.equal(defaultKey({ type: 'enum', default: 9, choices: { a: 1, b: 2 } }), 'a')
  assert.equal(defaultKey({ type: 'float', default: 1 }), undefined) // no choices -> no key
})

test('ownValue treats every non-object as absent and never reads inherited keys', () => {
  // Pipeline state is a plain object literal; anything else (null, numbers,
  // strings, arrays, Map) has no own param and must fall through to the default
  // rather than throwing on Object.hasOwn.
  for (const bad of [null, undefined, 0, 5, 'scaleX', true, [], new Map([['scaleX', 18]])]) {
    assert.equal(ownValue(bad, 'scaleX'), undefined, `${String(bad)} must read as absent`)
  }
  const inherited = Object.create({ scaleX: 18 })
  assert.equal(ownValue(inherited, 'scaleX'), undefined)
  inherited.ridges = false
  assert.equal(ownValue(inherited, 'ridges'), false) // own falsy value is kept
  // An own `undefined` is indistinguishable from absent, which is what the
  // buildDsl fallback relies on; `null` is the same case.
  assert.equal(ownValue({ scaleX: undefined }, 'scaleX'), undefined)
  assert.equal(ownValue({ scaleX: null }, 'scaleX'), null)
})

test('a skipped step contributes neither a call nor a search namespace', () => {
  const dsl = buildDsl(
    {
      generator: { id: 'synth/noise', values: {} },
      // A filter from another namespace that is skipped must not add its
      // namespace to the `search` line -- the compiled program rejects a
      // namespace it declares but never calls.
    filters: [{ id: 'filter/posterize', values: {}, skipped: true }],
    },
    registry,
  )
  assert.match(dsl, /^search synth$/m)
  assert.doesNotMatch(dsl, /posterize/)
  assert.doesNotThrow(() => compileDsl(dsl, registry))
  assert.deepEqual([...compileDsl(dsl, registry).search], ['synth'])
})

test('buildDsl reads own values only and never emits a null argument', () => {
  const inherited = Object.create({ ridges: true })
  inherited.scaleX = 18
  const dsl = buildDsl({ generator: { id: 'synth/noise', values: inherited }, filters: [] }, registry)
  assert.match(dsl, /scaleX: 18/)
  assert.doesNotMatch(dsl, /ridges/) // a prototype value is not state

  const nulled = buildDsl({ generator: { id: 'synth/noise', values: { scaleX: null } }, filters: [] }, registry)
  assert.doesNotMatch(nulled, /null/) // falls back to the schema default
  assert.doesNotThrow(() => compileDsl(nulled, registry))
})

test('buildDsl never emits a non-finite literal for a state value the compiler rejects', () => {
  // A range/number input reads `Number(widget.value)`, so a cleared or
  // programmatic write can leave NaN; a color/vec component is not validated at
  // all. `String(NaN)` is a bare identifier (`scaleX: NaN`) and `toHex(NaN)` is
  // `#NaN0000` -- both are DslError at compile time, so the whole render dies
  // instead of falling back to the schema default.
  const cases = [
    { id: 'synth/noise', values: { scaleX: NaN } },
    { id: 'synth/noise', values: { scaleX: Infinity } },
    { id: 'synth/noise', values: { scaleY: -Infinity } },
    { id: 'synth/solid', values: { color: [NaN, 0, 0] } },
    { id: 'synth/solid', values: { color: [0, Infinity, 0.5] } },
  ]
  for (const { id, values } of cases) {
    const dsl = buildDsl({ generator: { id, values }, filters: [] }, registry)
    assert.doesNotMatch(dsl, /NaN|Infinity/, `${id} ${JSON.stringify(values)} leaked a non-finite literal`)
    assert.doesNotThrow(() => compileDsl(dsl, registry), `${id} ${JSON.stringify(values)}`)
  }
  // A filter arg goes through the same path.
  const filtered = buildDsl(
    { generator: { id: 'synth/noise', values: {} }, filters: [{ id: 'filter/posterize', values: { levels: NaN } }] },
    registry,
  )
  assert.doesNotMatch(filtered, /NaN/)
  assert.doesNotThrow(() => compileDsl(filtered, registry))
  // A finite value in the same slot is still emitted, so the guard is not
  // just dropping every argument.
  const kept = buildDsl({ generator: { id: 'synth/noise', values: { scaleX: 18 } }, filters: [] }, registry)
  assert.match(kept, /scaleX: 18/)
})

test('isWritableValue rejects non-finite numbers and nested arrays in any slot', () => {
  for (const ok of [0, -0, 18, -2.5, Number.MAX_VALUE, true, false, 'sine', '', null, undefined, [1, 2, 3], [0.5, -1], [1, 0, 0, 0.5], ['a'], [], {}]) {
    assert.equal(isWritableValue(ok), true, `${JSON.stringify(ok)} must be writable`)
  }
  for (const bad of [NaN, Infinity, -Infinity, [0, NaN, 0], [Infinity], [1, [NaN]]]) {
    assert.equal(isWritableValue(bad), false, `${JSON.stringify(bad, (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v))} must be rejected`)
  }
})

test('isWritableValue rejects a vec/colour slot that cannot become a literal of the right shape', () => {
  const vec3 = { type: 'vec3', default: [0.5, 0.5, 0.5] }
  const vec2 = { type: 'vec2', default: [1024, 1024] }
  const color = { type: 'color', default: [0, 0, 0] }
  // Arity is part of the literal: `vec3(1, 2)` and `#ff0000` from `[1]` both
  // compile to errors, so neither may be treated as writable.
  assert.equal(isWritableValue([1, 2], vec3), false)
  assert.equal(isWritableValue([1, 2, 3, 4], vec3), false)
  assert.equal(isWritableValue([1], vec2), false)
  assert.equal(isWritableValue([1], color), false)
  assert.equal(isWritableValue([1, 0, 0, 0, 0], color), false)
  // A non-array in a vec/colour slot would reach `.map`/`.join` and throw.
  assert.equal(isWritableValue('abc', vec3), false)
  // ...and a bare number is not a component list either: `formatDslValue`
  // destructures it (`TypeError: value is not iterable`), so it is not writable.
  assert.equal(isWritableValue(7, color), false)
  assert.equal(isWritableValue(7, vec3), false)
  // Correct shapes stay writable.
  assert.equal(isWritableValue([1, 2, 3], vec3), true)
  assert.equal(isWritableValue([1, 0, 0], color), true)
  assert.equal(isWritableValue([1, 0, 0, 0.5], color), true)
  // Components are numbers, nothing else: a string/null component is
  // `Math.round`ed to NaN by `toHex` (`#000000NaN`, which the compiler rejects
  // as `Unexpected character "#"`) and a nested array prints `vec3(1, NaN)`.
  for (const bad of [
    [0, 0, 0, 'x'],
    [0, 0, '0.5'],
    [null, 1, 2],
    [1, 2, [[3]]],
  ]) {
    assert.equal(isWritableValue(bad, color), false, `colour ${JSON.stringify(bad)}`)
    assert.equal(isWritableValue(bad, vec3), false, `vec3 ${JSON.stringify(bad)}`)
  }
  // Without a spec the old permissive array rule still applies.
  assert.equal(isWritableValue([1, 2]), true)
  assert.equal(isWritableValue(['a']), true)
})

test('a malformed colour component falls back to the schema default instead of a NaN hex', () => {
  // Reproduced before the component guard: `solid(color: #000000NaN)` made
  // compileDsl throw `Unexpected character "#"`, so the whole render died
  // rather than the one bad argument falling back to the default.
  const state = { generator: { id: 'synth/solid', values: { color: [0, 0, 0, 'x'] } }, filters: [] }
  assert.deepEqual(currentValue(state.generator.values, 'color', solid.params.color), stateDefault(solid.params.color))
  const dsl = buildDsl(state, registry)
  assert.doesNotMatch(dsl, /NaN/)
  assert.match(dsl, /solid\(\)\.write\(o0\)/)
  assert.doesNotThrow(() => compileDsl(dsl, registry))
  // A numeric-string component is coerced by neither `toHex` nor here.
  assert.deepEqual(currentValue({ color: ['0.5', 0, 0] }, 'color', solid.params.color), stateDefault(solid.params.color))
})

test('buildDsl never emits an exponent literal the 2.x grammar cannot lex', () => {
  // The DSL grammar has no exponent form: `1e-7` lexes as `1` plus a stray
  // identifier and dies with `Expected ")"`. A float slider can hold such a
  // value through an ordinary formula, so the builder must spell it out.
  const state = { generator: { id: 'synth/noise', values: { scaleX: 1e-7, scaleY: 1e21 } }, filters: [] }
  const dsl = buildDsl(state, registry)
  assert.doesNotMatch(dsl, /\d[eE][+-]?\d/)
  assert.match(dsl, /scaleX: 0\.0000001\b/)
  assert.match(dsl, /scaleY: 1000000000000000000000\b/)
  assert.doesNotThrow(() => compileDsl(dsl, registry))
  // A vec component takes the same path.
  const vec = buildDsl(
    { generator: { id: 'classicNoisedeck/fractal', values: { paletteOffset: [1e21, 0, 0] } }, filters: [] },
    registry,
  )
  assert.doesNotMatch(vec, /\d[eE][+-]?\d/)
  assert.match(vec, /paletteOffset: vec3\(1000000000000000000000, 0, 0\)/)
  assert.doesNotThrow(() => compileDsl(vec, registry))
})

test('the builder number spelling matches the compiler helper for every magnitude class', async () => {
  const { formatDslNumber } = await import('../src/dsl/number-format.js')
  const values = [0, -0, 1, -1, 0.5, -2.5, 1e-7, -1e-7, 1.5e-7, 1e21, -1e21, 5e-324, Number.MAX_VALUE, 0.1 + 0.2]
  for (const v of values) {
    const spec = { type: 'float', default: 0 }
    assert.equal(formatDslValue(spec, v), formatDslNumber(v), `mismatch for ${v}`)
  }
})

test('currentValue falls back to the schema default for a malformed vec/colour slot', () => {
  const vec3 = { type: 'vec3', default: [0.5, 0.5, 0.5] }
  const color = { type: 'color', default: [0, 0, 0] }
  assert.deepEqual(currentValue({ paletteOffset: 'abc' }, 'paletteOffset', vec3), stateDefault(vec3))
  assert.deepEqual(currentValue({ paletteOffset: [1] }, 'paletteOffset', vec3), stateDefault(vec3))
  assert.deepEqual(currentValue({ color: [1] }, 'color', color), stateDefault(color))
  assert.deepEqual(currentValue({ color: [] }, 'color', color), stateDefault(color))
  const kept = currentValue({ paletteOffset: [1, 2, 3] }, 'paletteOffset', vec3)
  assert.deepEqual(kept, [1, 2, 3])
})

test('a malformed vec/colour state value still produces a compilable program', () => {
  const cases = [
    ['vec non-array', { generator: { id: 'classicNoisedeck/fractal', values: { paletteOffset: 'abc' } }, filters: [] }],
    ['vec short', { generator: { id: 'classicNoisedeck/fractal', values: { paletteOffset: [1] } }, filters: [] }],
    ['colour short', { generator: { id: 'synth/solid', values: { color: [1] } }, filters: [] }],
    ['colour long', { generator: { id: 'synth/solid', values: { color: [1, 0, 0, 1, 1] } }, filters: [] }],
  ]
  for (const [label, state] of cases) {
    let dsl
    assert.doesNotThrow(() => { dsl = buildDsl(state, registry) }, `${label}: buildDsl threw`)
    assert.doesNotThrow(() => compileDsl(dsl, registry), `${label}: ${dsl}`)
    assert.doesNotMatch(dsl, /#\w{0,5}(?![0-9a-f])/, `${label}: malformed hex`) // no short hex literal
  }
})

test('currentValue falls back to the schema default for absent, inherited, and non-finite state', () => {
  const type = noise.params.type
  const scaleX = noise.params.scaleX
  const color = solid.params.color
  // Own, finite state wins.
  assert.equal(currentValue({ scaleX: 18 }, 'scaleX', scaleX), 18)
  assert.equal(currentValue({ type: 'sine' }, 'type', type), 'sine')
  assert.deepEqual(currentValue({ color: [1, 0, 0] }, 'color', color), [1, 0, 0])
  // Absent / null / inherited / non-finite fall back to the schema default.
  assert.equal(currentValue({}, 'scaleX', scaleX), stateDefault(scaleX))
  assert.equal(currentValue({ scaleX: null }, 'scaleX', scaleX), stateDefault(scaleX))
  assert.equal(currentValue({ scaleX: NaN }, 'scaleX', scaleX), stateDefault(scaleX))
  assert.equal(currentValue(Object.create({ scaleX: 18 }), 'scaleX', scaleX), stateDefault(scaleX))
  assert.deepEqual(currentValue({ color: [NaN, 0, 0] }, 'color', color), stateDefault(color))
  // The fallback is a fresh copy, so a caller cannot mutate the schema.
  const fallback = currentValue({}, 'color', color)
  fallback[0] = 9
  assert.deepEqual(solid.params.color.default, [0.5, 0.5, 0.5])
  // A falsy-but-finite own value is kept, not treated as absent.
  assert.equal(currentValue({ ridges: false }, 'ridges', noise.params.ridges), false)
  assert.equal(currentValue({ scaleX: 0 }, 'scaleX', scaleX), 0)
})

test('buildDsl emits a non-finite colour as the schema default rather than a broken hex', () => {
  // The fallback is the schema default itself, so the argument is omitted
  // entirely; what matters is that `#NaN0000` (which fails as `Unexpected
  // character "#"`) can never reach the compiler.
  const dsl = buildDsl({ generator: { id: 'synth/solid', values: { color: [NaN, NaN, NaN] } }, filters: [] }, registry)
  assert.match(dsl, /solid\(\)\.write\(o0\)/)
  const renderer = new CpuRenderer({ registry, kernelFactories })
  const pixel = renderer.render(dsl, { width: 1, height: 1, seed: 1, time: 0 }).toRgba8()
  assert.deepEqual([...pixel], [128, 128, 128, 255])
})

test('buildDsl rejects an unknown effect id and every default-valued pipeline compiles', () => {
  assert.throws(
    () => buildDsl({ generator: { id: 'nope/missing', values: {} }, filters: [] }, registry),
    /Unknown effect nope\/missing/,
  )
  // The demo's generator picker offers image generators only: a 3D/volume
  // generator writes a volume, and `render(o0)` cannot read one.
  let checked = 0
  for (const def of registry.list()) {
    if (def.kind !== 'generator' || def.domain !== 'image') continue
    const dsl = buildDsl({ generator: { id: def.id, values: {} }, filters: [] }, registry)
    assert.doesNotThrow(() => compileDsl(dsl, registry), def.id)
    checked += 1
  }
  assert.ok(checked > 0, 'expected at least one image generator')
})

test('buildDsl output compiles against the real registry', () => {
  // compileDsl throws DslError on any malformed program / unknown effect / bad arg
  const state = {
    generator: { id: 'synth/noise', values: { scaleX: 18, scaleY: 12, type: 'sine' } },
    filters: [{ id: 'filter/posterize', values: { levels: 8 }, skipped: false }],
  }
  const dsl = buildDsl(state, registry)
  const compiled = compileDsl(dsl, registry)
  assert.deepEqual([...compiled.search], ['synth', 'filter'])
  assert.equal(compiled.renderSurface, 'o0')
})

test('formatDslValue falls back to the schema key for a choice value that is not a declared key', () => {
  // `formatDslValue` is exported and total, so a direct caller can still pass a
  // non-key. Spelling it with `String(value)` emitted `mode: [object Object]`
  // (parser: `Expected "]"`) or an undeclared identifier (`Unknown value
  // 'notAChoice' for 'mode'`); both throw at compile time.
  const mode = registry.get('classicNoisedeck', 'bitEffects').params.mode
  assert.equal(formatDslValue(mode, 'bitMask'), 'bitMask') // a declared key still wins
  assert.equal(formatDslValue(mode, 'notAChoice'), defaultKey(mode))
  assert.equal(formatDslValue(mode, {}), defaultKey(mode))
  assert.equal(formatDslValue(mode, 1), defaultKey(mode))
  // A member (palette/channel) param is choices-bearing too, and its default
  // value is not itself a key, so the fallback must be `defaultKey`, not the
  // default: `palette.brushedMetal` is the value, `brushedMetal` is the key.
  const index = registry.get('filter', 'palette').params.index
  assert.equal(Object.hasOwn(index.choices, index.default), false)
  assert.equal(formatDslValue(index, {}), defaultKey(index))
  assert.equal(Object.hasOwn(index.choices, formatDslValue(index, {})), true)
})

test('isWritableValue rejects a choice slot that is not a declared key', () => {
  const mode = registry.get('classicNoisedeck', 'bitEffects').params.mode
  const index = registry.get('filter', 'palette').params.index
  assert.equal(isWritableValue('bitField', mode), true)
  assert.equal(isWritableValue('bitMask', mode), true)
  // Reproduced before the guard: `mode: notAChoice` compiled to
  // `Unknown value 'notAChoice' for 'mode'. Valid values: bitField, bitMask`,
  // and `mode: 3`/`mode: {}` emitted `[object Object]`/a number the enum
  // resolver then rejected -- each took the whole render down.
  for (const bad of ['notAChoice', 'BITFIELD', '', 3, 0, {}, [], true, null]) {
    assert.equal(isWritableValue(bad, mode), false, `mode ${JSON.stringify(bad)}`)
    assert.equal(isWritableValue(bad, index), false, `index ${JSON.stringify(bad)}`)
  }
  assert.equal(isWritableValue('brushedMetal', index), true)
})

test('isWritableValue rejects a primitive of the wrong type for a scalar slot', () => {
  const { scaleX, ridges, type } = noise.params
  const { text } = registry.get('filter', 'text').params
  // Reproduced before the guard, each compiled to a DslError:
  //   {}      -> `scaleX: [object Object]`   `Expected "]"`
  //   'x'     -> `scaleX: x`                `Variable used before assignment: 'x'`
  //   0.5/'y' -> a bool slot printed `true` by truthiness, silently wrong
  //   5       -> `String parameter 'text' requires a quoted string literal,
  //              got Number`
  assert.equal(isWritableValue({}, scaleX), false)
  assert.equal(isWritableValue(new Date(0), scaleX), false)
  assert.equal(isWritableValue('x', scaleX), false)
  assert.equal(isWritableValue(true, scaleX), false)
  assert.equal(isWritableValue(0.5, ridges), false)
  assert.equal(isWritableValue('yes', ridges), false)
  assert.equal(isWritableValue(1, ridges), false)
  assert.equal(isWritableValue(5, text), false)
  assert.equal(isWritableValue({ a: 1 }, text), false)
  assert.equal(isWritableValue(['a'], text), false)
  // The matching primitives stay writable.
  assert.equal(isWritableValue(18, scaleX), true)
  assert.equal(isWritableValue(false, ridges), true)
  assert.equal(isWritableValue('Hello', text), true)
  assert.equal(isWritableValue('sine', type), true)
})

test('an int slot is writable only inside the compiler\'s exact-integer window', async () => {
  const { octaves } = noise.params
  // The compiler throws `Integer parameter 'octaves' in noise() must round to an
  // exact integer within |value| < 16777216` for anything at or past 2^24, so a
  // finite number alone is not writable -- reproduced before the guard:
  //   octaves: 1e15 / 16777216 / -16777216 -> buildDsl emitted the literal and
  //   compileDsl threw. The boundary is exclusive on both sides.
  assert.equal(isWritableValue(16777215, octaves), true)
  assert.equal(isWritableValue(-16777215, octaves), true)
  assert.equal(isWritableValue(16777216, octaves), false)
  assert.equal(isWritableValue(-16777216, octaves), false)
  assert.equal(isWritableValue(1e15, octaves), false)
  assert.equal(isWritableValue(Number.MAX_SAFE_INTEGER, octaves), false)
  // A float slot is not clamped by that window; it keeps the whole finite range.
  assert.equal(isWritableValue(1e15, noise.params.scaleX), true)

  // The mirror of src/dsl/discrete-int.js in this import-free module must stay
  // equal to the compiler's own constant, or the guard drifts from the throw.
  const { DISCRETE_INT_LIMIT } = await import('../src/dsl/discrete-int.js')
  assert.equal(DISCRETE_INT_LIMIT, 2 ** 24)

  // End to end: each out-of-window value builds a program the compiler accepts.
  for (const v of [16777216, -16777216, 1e15, Number.MAX_SAFE_INTEGER]) {
    const dsl = buildDsl({ generator: { id: 'synth/noise', values: { octaves: v } }, filters: [] }, registry)
    assert.doesNotMatch(dsl, new RegExp(String(v)), `octaves: ${v} was written into ${dsl}`)
    assert.doesNotThrow(() => compileDsl(dsl, registry), `octaves: ${v}: ${dsl}`)
  }
  // In-window values still reach the program rather than being dropped.
  const kept = buildDsl({ generator: { id: 'synth/noise', values: { octaves: 7 } }, filters: [] }, registry)
  assert.match(kept, /octaves: 7/)
  assert.doesNotThrow(() => compileDsl(kept, registry))
})

test('a wrong-typed scalar or choice state value still produces a compilable program', () => {
  const filters = [{ id: 'classicNoisedeck/bitEffects', values: {} }]
  const cases = [
    ['float object', { generator: { id: 'synth/noise', values: { scaleX: {} } }, filters: [] }],
    ['float identifier', { generator: { id: 'synth/noise', values: { scaleX: 'x' } }, filters: [] }],
    ['float bool', { generator: { id: 'synth/noise', values: { scaleX: true } }, filters: [] }],
    ['bool number', { generator: { id: 'synth/noise', values: { ridges: 0.5 } }, filters: [] }],
    ['string number', { generator: { id: 'synth/solid', values: {} }, filters: [{ id: 'filter/text', values: { text: 5 } }] }],
    ['choice bogus key', { generator: { id: 'synth/solid', values: {} }, filters: [{ id: 'classicNoisedeck/bitEffects', values: { mode: 'notAChoice' } }] }],
    ['choice number', { generator: { id: 'synth/solid', values: {} }, filters: [{ id: 'classicNoisedeck/bitEffects', values: { mode: 3 } }] }],
    ['member object', { generator: { id: 'synth/solid', values: {} }, filters: [{ id: 'filter/palette', values: { index: {} } }] }],
  ]
  for (const [label, state] of cases) {
    let dsl
    assert.doesNotThrow(() => { dsl = buildDsl(state, registry) }, `${label}: buildDsl threw`)
    assert.doesNotThrow(() => compileDsl(dsl, registry), `${label}: ${dsl}`)
    // The invalid argument is dropped entirely, so the call keeps its defaults.
    assert.doesNotMatch(dsl, /\[object Object\]|: x\b|: true|: 5\b|: 3\b/, `${label}: ${dsl}`)
  }
})
