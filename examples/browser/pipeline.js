/**
 * Pure Polymorphic-DSL builder for the CPU demo pipeline.
 *
 * No DOM, no engine imports — importable in Node for tests. Given the pipeline
 * `state` and a `createDefaultRegistry()` result, it emits the DSL text the
 * renderer consumes. See docs/superpowers/specs/2026-07-15-noisemaker-cpu-demo-design.md.
 *
 * state shape:
 *   { generator: { id, values }, filters: [ { id, values, skipped } ] }
 * where `values` maps paramName -> state value (enum/choice params store the
 * choice KEY string; color params store an RGB(A) array in 0..1; others store
 * the native number/boolean/string).
 */

// The compiler admits an `int` only while |round(v)| < 2^24 (values travel
// through 32-bit floats, so nothing above 2^24 stays exact). Mirrored here
// because this module stays import-free; a test pins the two together.
const DISCRETE_INT_LIMIT = 2 ** 24

// The compiler's own number spelling: the 2.x grammar has no exponent form, so
// `String(1e-7)` would emit an unparseable literal (`1` then a stray
// identifier -> `Expected ")"`). See docs and src/dsl/number-format.js; this
// module stays import-free, and a test pins the two implementations together.
function formatNumber(value) {
  if (Object.is(value, -0)) return '-0'
  const text = String(value)
  if (!/[eE]/.test(text)) return text
  const [coefficient, exponentText] = text.toLowerCase().split('e')
  const exponent = Number(exponentText)
  const negative = coefficient.startsWith('-')
  const unsigned = negative ? coefficient.slice(1) : coefficient
  const [integerPart, fractionPart = ''] = unsigned.split('.')
  const digits = integerPart + fractionPart
  const decimalIndex = integerPart.length + exponent
  const sign = negative ? '-' : ''
  if (decimalIndex <= 0) return `${sign}0.${'0'.repeat(-decimalIndex)}${digits}`
  if (decimalIndex >= digits.length) return `${sign}${digits}${'0'.repeat(decimalIndex - digits.length)}`
  return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`
}

export const namespaceOf = (id) => id.split('/')[0]
export const funcOf = (id) => id.split('/').slice(1).join('/')

const hasChoices = (spec) => Boolean(spec && spec.choices && typeof spec.choices === 'object')

/** For a choices param, the key whose numeric value equals the schema default. */
export function defaultKey(spec) {
  if (!hasChoices(spec)) return undefined
  const entry = Object.entries(spec.choices).find(([, v]) => v === spec.default)
  return entry ? entry[0] : Object.keys(spec.choices)[0]
}

/** The initial state value for a param (enum -> default key, color -> array copy, else default). */
export function stateDefault(spec) {
  if (hasChoices(spec)) return defaultKey(spec)
  if (spec.type === 'color') return Array.isArray(spec.default) ? spec.default.slice() : [0, 0, 0]
  return spec.default
}

const sameArray = (a, b) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i])

export function isDefaultValue(spec, value) {
  const def = stateDefault(spec)
  if (Array.isArray(def)) return sameArray(def, value)
  return def === value
}

const toHex = (c) => Math.max(0, Math.min(255, Math.round(c * 255))).toString(16).padStart(2, '0')

/**
 * Format a state value as a DSL literal for its param spec.
 *
 * Numbers go through `formatDslNumber`: the 2.x grammar has no exponent form
 * (`1e-7` lexes as the number `1` followed by a stray identifier, so
 * `scaleX: 1e-7` dies with `Expected ")"`), while `String(1e-7)` is exactly
 * that text. A float slider reaches these magnitudes through a plain formula,
 * not just through hostile input.
 */
export function formatDslValue(spec, value) {
  if (hasChoices(spec)) {
    // Still an import-free total function: `currentValue` already refuses a
    // non-key, but a direct caller must not hand the compiler
    // `[object Object]` (parser error) or an undeclared key
    // (`Unknown value 'x' for 'mode'`). Fall back to the schema's own key.
    return typeof value === 'string' && Object.hasOwn(spec.choices, value) ? value : defaultKey(spec)
  }
  switch (spec.type) {
    case 'bool':
    case 'boolean':
      return value ? 'true' : 'false'
    case 'color': {
      const [r, g, b, a] = value
      return `#${toHex(r)}${toHex(g)}${toHex(b)}${a === undefined ? '' : toHex(a)}`
    }
    case 'vec2':
    case 'vec3':
    case 'vec4':
    case 'mat3':
      // A matrix is spelled with an explicit constructor, exactly like a
      // vector: the bare comma list `1, 0, 0, ...` is read as nine positional
      // arguments, and the compiler rejects it with `Too many positional
      // arguments`. `mat3(...)` is the form the grammar accepts.
      return `${spec.type}(${value.map(formatNumber).join(', ')})`
    case 'string':
      return JSON.stringify(value)
    default:
      return Number.isFinite(value) ? formatNumber(value) : String(value) // float / int
  }
}

/**
 * Read `name` from `values` only when `values` is an object that owns it.
 *
 * Pipeline state is a plain object literal, so an inherited property (from a
 * prototype) is never state, and `null`/`undefined` mean "not set". Both cases
 * must fall back to the schema default rather than emit an `name: null`
 * literal the compiler rejects. demo.js uses this too when seeding a control.
 */
export const ownValue = (values, name) =>
  values !== null && typeof values === 'object' && Object.hasOwn(values, name) ? values[name] : undefined

/**
 * True when `value` can be written back out as a DSL literal.
 *
 * `String(NaN)`/`String(Infinity)` are not number literals: they emit a bare
 * identifier (`scaleX: NaN`), `toHex(NaN)` emits `#NaN0000`, and the compiler
 * rejects both. A slider whose text was cleared (`Number('')` is 0, but a
 * `vec3` component or a programmatic state write can still be NaN) would
 * otherwise take the whole render down instead of falling back to the schema
 * default.
 */
export const isWritableValue = (value, spec) => {
  // A vec/colour slot holds an array and nothing else: a bare number would be
  // destructured by `formatDslValue` (`TypeError: not iterable`) and a string
  // would reach `.map`. Shape is checked before the scalar rule.
  const component = Boolean(spec) && ['vec2', 'vec3', 'vec4', 'mat3', 'color'].includes(spec.type)
  if (component && !Array.isArray(value)) return false
  // A choice slot is spelled as one bare key (`formatDslValue` returns
  // `String(value)`), so only a string the schema actually declares resolves.
  // A bogus key compiles to `Unknown value 'notAChoice' for 'mode'` and an
  // object spells `[object Object]` (a parser error); both take the render
  // down, so neither is writable.
  if (hasChoices(spec)) return typeof value === 'string' && Object.hasOwn(spec.choices, value)
  // A vec/colour slot holds an array and nothing else. This runs before the
  // scalar rule because a vec slot's `spec.type` is not one of the scalars
  // below but an array must still be validated per component.
  if (component) {
    if (!Array.isArray(value)) return false
    // Every component is spelled straight into the literal. A string or a
    // `null` component becomes `Math.round('x')` -> NaN in `toHex`
    // (`#000000NaN`, rejected as `Unexpected character "#"`), and a nested
    // array prints `vec3(1, NaN)`. Only finite numbers survive.
    if (!value.every((item) => typeof item === 'number' && Number.isFinite(item))) return false
    // Arity is part of the literal: `vec3(1, 2)` and a 1-element colour both
    // emit something the compiler rejects, so a wrong-length array is not
    // writable either. Colours are RGB or RGBA.
    if (spec.type === 'color') return value.length === 3 || value.length === 4
    if (spec.type === 'mat3') return value.length === 9
    return value.length === Number(spec.type.at(-1))
  }
  // A scalar slot spells its value straight into the literal, so it must be
  // the primitive the param type expects: `{}.toString()` -> `scaleX:
  // [object Object]` (`Expected "]"`), a bare identifier `x` -> `Variable used
  // before assignment: 'x'`, and a number in a `string` slot ->
  // `requires a quoted string literal, got Number`. `formatDslValue` would
  // also `JSON.stringify` an object into a `string` slot, which the parser
  // rejects as `Expected DSL value`. Anything else falls back to the default.
  if (spec && spec.type === 'string') return typeof value === 'string'
  if (spec && (spec.type === 'bool' || spec.type === 'boolean')) return typeof value === 'boolean'
  if (spec && spec.type === 'float') return typeof value === 'number' && Number.isFinite(value)
  // `int` is narrower than `float`: the compiler admits only |round(v)| < 2^24
  // (src/dsl/discrete-int.js) and throws
  // `Integer parameter 'octaves' in noise() must round to an exact integer ...`
  // for anything larger -- `octaves: 1e15` and `octaves: 16777216` both die
  // that way. A value outside that window, or one that is not a number at all,
  // cannot be written as a literal, so it falls back to the schema default.
  if (spec && spec.type === 'int') {
    return typeof value === 'number' && Number.isFinite(value) && Math.abs(Math.round(value)) < DISCRETE_INT_LIMIT
  }
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) {
    // No spec: the old permissive array rule still applies, minus the values
    // that cannot become a literal at all.
    return value.every((item) => !Array.isArray(item) && (typeof item !== 'number' || Number.isFinite(item)))
  }
  return true
}

/**
 * The value to build a control / DSL argument from: an own, writable state
 * entry, else the schema default. `buildDsl` and demo.js share this one rule so
 * a control never displays a value the builder would silently drop.
 */
export function currentValue(values, name, spec) {
  const explicit = ownValue(values, name)
  return explicit == null || !isWritableValue(explicit, spec) ? stateDefault(spec) : explicit
}

/** Legacy runtime support: these stay loadable but are never offered as new steps. */
export const RETIRED_EFFECTS = Object.freeze(['filter/bc', 'filter/hs', 'filter/colorspace'])

/**
 * The effect lists the demo's pickers may offer, derived from the registry.
 *
 * demo.js renders a single 2-D image, so a `synth3d/*` generator (writes a
 * volume) or a `filter3d/*` filter (demands one) compiles to a program whose
 * `render(o0)` cannot read the result — the page throws instead of drawing.
 * Domain is therefore part of the selection rule, not a display detail; the
 * smoke test asserts the page's real offered set against this function.
 */
export function pickerEntries(registry) {
  const retired = new Set(RETIRED_EFFECTS)
  const offered = registry.list().filter((def) => !retired.has(def.id) && def.domain === 'image')
  return {
    generators: offered.filter((def) => def.kind === 'generator'),
    filters: offered.filter((def) => def.kind === 'filter'),
  }
}

/** Render one effect call, emitting only params that differ from their default. */
function callFor(id, values, registry) {
  const def = registry.get(namespaceOf(id), funcOf(id))
  if (!def) throw new Error(`Unknown effect ${id}`)
  const args = []
  for (const name of def.paramNames) {
    if (name === 'seed') continue // render-level seed drives all effect seeds
    const spec = def.params[name]
    if (spec.type === 'surface') continue // mixer inputs -> code view only
    // Own, finite properties only: an inherited value is not pipeline state,
    // null/undefined mean "absent" (matching demo.js), and a non-finite number
    // has no DSL literal (`scaleX: NaN` / `#NaN0000` are compiler errors). Each
    // falls back to the schema default instead of emitting an uncompilable arg.
    const value = currentValue(values, name, spec)
    if (value === undefined || isDefaultValue(spec, value)) continue
    args.push(`${name}: ${formatDslValue(spec, value)}`)
  }
  return `${funcOf(id)}(${args.join(', ')})`
}

/** Build the full DSL program for the current pipeline state. */
export function buildDsl(state, registry) {
  const active = [state.generator, ...state.filters.filter((f) => !f.skipped)]
  const namespaces = []
  for (const step of active) {
    const ns = namespaceOf(step.id)
    if (!namespaces.includes(ns)) namespaces.push(ns)
  }
  const chain = active.map((step) => callFor(step.id, step.values, registry)).join('.') + '.write(o0)'
  return `search ${namespaces.join(', ')}\n${chain}\nrender(o0)`
}
