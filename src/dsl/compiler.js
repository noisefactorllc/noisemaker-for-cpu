import { DslError } from './error.js'
import { parseDsl } from './parser.js'
import { isAutomationValue } from '../runtime/automation.js'

// Mirrors upstream std_enums.js oscKind (sine..noise2d; noise/noise1d alias kind 5,
// noise2d is the two-stage periodic noise added upstream at eabb537e).
const OSC_KINDS = { sine: 0, tri: 1, saw: 2, sawInv: 3, square: 4, noise: 5, noise1d: 5, noise2d: 6 }
const OSC_PARAM_ORDER = ['type', 'min', 'max', 'speed', 'offset', 'seed']
const MAX_AUTOMATION_DEPTH = 8
const VALUE_CALLS = new Set(['osc', 'midi', 'audio'])

function nullMap(entries = {}) {
  return Object.assign(Object.create(null), entries)
}

// Mirrors upstream shaders/src/lang/std_enums.js (palette entries come from the
// registry's filter/palette definition so they stay in lockstep with the catalog).
const STATIC_STD_ENUMS = nullMap({
  channel: nullMap({ r: 0, g: 1, b: 2, a: 3 }),
  color: nullMap({ mono: 0, rgb: 1, hsv: 2 }),
  oscType: nullMap({ sine: 0, linear: 1, sawtooth: 2, sawtoothInv: 3, square: 4, noise1d: 5, noise2d: 6 }),
  oscKind: nullMap(OSC_KINDS),
  midiMode: nullMap({
    noteChange: 0, gateNote: 1, gateVelocity: 2, triggerNote: 3, velocity: 4,
    cc: 5, cc14: 6, nrpn: 7, pitchBend: 8, pressure: 9, polyPressure: 10,
  }),
  midiZone: nullMap({ lower: 0, upper: 1 }),
  audioBand: nullMap({ low: 0, mid: 1, high: 2, vol: 3, raw: 4 }),
})

// Mirrors upstream shaders/src/renderer/canvas.js sanitizeEnumName.
function sanitizeEnumName(name) {
  const result = name.replace(/\s+(.)/g, (_, ch) => ch.toUpperCase()).replace(/\s+/g, '').replace(/[^a-zA-Z0-9_]/g, '')
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(result) ? result : null
}

const enumCache = new WeakMap()

function enumsFor(registry) {
  const count = registry.effects?.size ?? 0
  const cached = enumCache.get(registry)
  if (cached && cached.count === count) return cached.tables

  const registered = Object.create(null)
  const palette = Object.create(null)
  const paletteChoices = registry.get('filter', 'palette')?.params?.index?.choices
  if (paletteChoices && typeof paletteChoices === 'object') {
    for (const [name, val] of Object.entries(paletteChoices)) {
      if (!name.endsWith(':') && val !== null) palette[name] = val
    }
  }
  for (const effect of registry.list()) {
    for (const [paramName, spec] of Object.entries(effect.params ?? {})) {
      if (!spec?.choices || typeof spec.choices !== 'object' || spec.enum || spec.enumPath) continue
      const ns = (registered[effect.namespace] ??= Object.create(null))
      const fn = (ns[effect.func] ??= Object.create(null))
      const table = (fn[paramName] ??= Object.create(null))
      for (const [choiceName, val] of Object.entries(spec.choices)) {
        if (choiceName.endsWith(':') || val === null) continue
        table[choiceName] = val
        const sanitized = sanitizeEnumName(choiceName)
        if (sanitized && sanitized !== choiceName) table[sanitized] = val
      }
    }
  }
  const standard = nullMap({ ...STATIC_STD_ENUMS, palette })
  const tables = { registered, standard }
  enumCache.set(registry, { count, tables })
  return tables
}

function resolveEnumPath(segments, bindings) {
  if (!Array.isArray(segments) || segments.length === 0) return undefined
  const [head, ...rest] = segments
  const { registered, standard } = enumsFor(bindings.registry)
  let cur
  if (Object.hasOwn(registered, head)) {
    cur = registered[head]
  } else if (Object.hasOwn(standard, head)) {
    cur = standard[head]
  } else {
    return undefined
  }
  for (const part of rest) {
    if (cur && typeof cur === 'object' && Object.hasOwn(cur, part)) cur = cur[part]
    else return undefined
  }
  return cur
}

function isOscValue(value) {
  return isAutomationValue(value)
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value))
}

// Compiles an `osc(...)` value-position call into the automation value shape the
// runtime evaluator consumes ({type: 'Oscillator', oscType, min, max, speed,
// offset, seed}), mirroring upstream's parser transformOscInvocation plus the
// validator's compileAutomationDescriptor: positional args fill
// type/min/max/speed/offset/seed in order, kwargs select by name, every field
// defaults as upstream defaults, min/max clamp into [0,1], nested osc() fields
// are allowed, positionals past the sixth slot are dropped, and the oscType
// resolves as upstream resolveAutomationEnum does (see oscTypeOf). Invalid
// programs throw DslError, as everywhere else in this compiler.
function compileOscillator(call, bindings, depth, resolving = []) {
  if (depth > MAX_AUTOMATION_DEPTH) {
    throw new DslError(`Automation nesting exceeds the maximum depth of ${MAX_AUTOMATION_DEPTH}`, call.loc)
  }
  const fields = {}
  const positional = []
  for (const arg of call.args) {
    if (arg.name !== null) {
      if (!OSC_PARAM_ORDER.includes(arg.name)) {
        throw new DslError(`osc() unknown parameter '${arg.name}'; valid: ${OSC_PARAM_ORDER.join(', ')}`, call.loc)
      }
      fields[arg.name] = arg.value
    } else {
      positional.push(arg.value)
    }
  }
  // Positionals left after the six slots are filled bind to nothing and are
  // never evaluated, with no diagnostic (upstream transformOscInvocation).
  let posCursor = 0
  for (const paramName of OSC_PARAM_ORDER) {
    if (fields[paramName] === undefined && posCursor < positional.length) {
      fields[paramName] = positional[posCursor++]
    }
  }

  const rawTypeMeta = { fromString: false }
  const rawType = fields.type === undefined ? 0 : evaluateValue(fields.type, bindings, depth + 1, resolving, rawTypeMeta)
  if (typeof rawType === 'string' && rawTypeMeta.fromString) {
    const baseMessage = 'String literal not allowed for osc() type'
    const label = rawType || '[String]'
    const message = baseMessage.includes(label) ? baseMessage : `${baseMessage}: '${label}'`
    throw new DslError(message, fields.type?.loc ?? call.loc, 'S001')
  }
  let oscType = oscTypeOf(rawType, bindings)
  if (oscType === undefined) {
    const baseMessage = 'osc() type must resolve to a supported enum value'
    const label = oscTypeLabel(rawType, boundExpression(fields.type, bindings))
    const message = label && !baseMessage.includes(label) ? `${baseMessage}: '${label}'` : baseMessage
    bindings.diagnostics.push(Object.freeze({
      code: 'S002',
      severity: 'warning',
      message,
    }))
    oscType = 0
  }

  const numberField = (node, name, fallback, clamp) => {
    if (node === undefined) return fallback
    const value = evaluateValue(node, bindings, depth + 1, resolving)
    if (value === undefined) return fallback
    if (isOscValue(value)) return value
    if (value === true) return 1
    if (value === false) return 0
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new DslError(`osc() ${name} must be a number or a nested osc()`, call.loc)
    }
    return clamp ? clamp01(value) : value
  }

  return {
    type: 'Oscillator',
    oscType,
    min: numberField(fields.min, 'min', 0, true),
    max: numberField(fields.max, 'max', 1, true),
    speed: numberField(fields.speed, 'speed', 1, false),
    offset: numberField(fields.offset, 'offset', 0, false),
    seed: numberField(fields.seed, 'seed', 1, false),
  }
}

// Upstream resolveAutomationEnum(node.oscType, 'oscKind', 0, 0..6, 'osc', 'type'):
// a number, an enum member path or a bare oscKind name gives the kind it names
// when that is one of 0 to 6. Anything else gives undefined, and the caller falls
// back to 0 with S002.
function oscTypeOf(rawType, bindings) {
  let kind
  if (typeof rawType === 'number') {
    kind = rawType
  } else if (typeof rawType === 'string') {
    kind = rawType.includes('.')
      ? resolveEnumPath(rawType.split('.'), bindings)
      : (Object.hasOwn(OSC_KINDS, rawType) ? OSC_KINDS[rawType] : undefined)
  }
  return Number.isInteger(kind) && kind >= 0 && kind <= 6 ? kind : undefined
}

// The name upstream's pushDiag appends to the S002 message (extractIdentifierName):
// an identifier or member path, or the literal's value, with `[Type]` when the
// value is falsy or the node has none.
function oscTypeLabel(rawType, node) {
  if (rawType === OSC_EFFECT_CALL) return 'osc'
  if (typeof rawType === 'string' || (typeof rawType === 'number' && rawType) || rawType === true) return String(rawType)
  if (typeof rawType === 'number') return '[Number]'
  if (rawType === false) return '[Boolean]'
  if (node?.kind === 'color') return String(node.length === 3 ? [...node, 1] : node)
  if (Array.isArray(rawType)) return node?.kind === 'vector' ? `vec${node.width}` : '[ArrayLiteral]'
  if (isOscValue(rawType)) return '[Oscillator]'
  const nodeType = { osc: 'Oscillator', midi: 'Midi', audio: 'Audio' }[node?.kind === 'Call' ? node.name : '']
  return `[${nodeType ?? 'unknown'}]`
}

// Upstream's parser makes osc() an oscillator only when it has a `type:` keyword,
// an oscKind member as its first positional, no arguments at all, or keywords
// that are all oscillator fields. Any other osc() stays a call to an effect named
// `osc`, which a parameter gives its default with S002, without evaluating the
// call's arguments.
const OSC_EFFECT_CALL = Object.freeze({ kind: 'oscEffectCall' })

function isOscillatorCall(call) {
  const positional = call.args.filter((arg) => arg.name === null)
  const named = call.args.filter((arg) => arg.name !== null)
  const first = positional[0]?.value
  return named.some((arg) => arg.name === 'type') ||
    (first?.kind === 'identifier' && first.name.startsWith('oscKind.')) ||
    (positional.length === 0 && named.length === 0) ||
    (named.length > 0 && named.every((arg) => OSC_PARAM_ORDER.includes(arg.name)))
}

function compileAutomationCall(call, bindings, depth, resolving = []) {
  if (call.name !== 'osc') {
    console.warn(`Warning: ${call.name}() is unsupported in CPU ports; real-time input is unavailable. Ignoring this unsupported input value.`)
    return undefined
  }
  return compileOscillator(call, bindings, depth, resolving)
}

// `resolving` threads the chain of binding names currently being resolved so a
// cyclic let set (`let a = b`, `let b = a`) fails instead of looping forever,
// as upstream's validator substitution detects the same cycle.
function evaluateValue(value, bindings, oscDepth = 0, resolving = [], meta = null) {
  if (Array.isArray(value)) return value.map((item) => evaluateValue(item, bindings, oscDepth, resolving))
  if (typeof value === 'string') {
    if (meta) meta.fromString = true
    return value
  }
  if (!value || typeof value !== 'object') return value
  if (value.kind === 'surface') return value
  if (value.kind === 'Call') {
    if (value.name === 'osc' && !isOscillatorCall(value)) return OSC_EFFECT_CALL
    if (VALUE_CALLS.has(value.name)) return compileAutomationCall(value, bindings, oscDepth, resolving)
    throw new DslError(`Unsupported DSL value ${value.kind} "${value.name}"`, value.loc)
  }
  if (value.kind === 'identifier') {
    if (bindings.has(value.name)) {
      const binding = bindings.get(value.name)
      if (binding.kind === 'partial') throw new DslError(`Effect partial "${value.name}" cannot be used as a value`, value.loc)
      // An effect alias used as a value stays the effect's bare name.
      if (binding.kind === 'alias') return binding.name
      // A value binding resolves lazily at its first use. Statement order
      // (upstream 9cc041d0) makes a chain see only lets declared at or before
      // its own index, so a name declared by a later let is pending here and
      // reading it reports S003, as upstream does.
      if (binding.resolved) {
        if (meta && binding.fromString) meta.fromString = true
        return binding.value
      }
      if (resolving.includes(value.name)) {
        throw new DslError(`Automation cycle detected: ${[...resolving, value.name].join(' -> ')}`, value.loc)
      }
      const bindingMeta = { fromString: false }
      binding.value = evaluateValue(binding.expr, bindings, oscDepth, [...resolving, value.name], bindingMeta)
      binding.fromString = bindingMeta.fromString
      binding.resolved = true
      if (meta && binding.fromString) meta.fromString = true
      return binding.value
    }
    if (bindings.pendingNames?.has(value.name)) {
      throw new DslError(`Variable used before assignment: '${value.name}'`, value.loc)
    }
    return value.name
  }
  if (value.kind === 'vector') {
    // Components keep their evaluated form; the parameter contract reports a
    // non-number component (S002, replaced by 0) as upstream's vector branches do.
    return value.values.map((item) => evaluateValue(item, bindings, 0, resolving))
  }
  if (value.kind === 'unary') {
    const input = evaluateValue(value.argument, bindings, 0, resolving)
    if (typeof input !== 'number') throw new DslError('Unary arithmetic requires a number', value.loc)
    return value.operator === '-' ? -input : input
  }
  if (value.kind === 'binary') {
    const left = evaluateValue(value.left, bindings, 0, resolving)
    const right = evaluateValue(value.right, bindings, 0, resolving)
    if (typeof left !== 'number' || typeof right !== 'number') throw new DslError('Arithmetic requires numeric values', value.loc)
    if (value.operator === '+') return left + right
    if (value.operator === '-') return left - right
    if (value.operator === '*') return left * right
    return left / right
  }
  if (value.kind === 'Chain' && bindings.pending) return bindings.compileInlineChain(value)
  throw new DslError(`Unsupported DSL value ${value.kind}`, value.loc)
}

// Look through value aliases without evaluating expressions that may compile
// inline chains. evaluateValue handles pending names and cycles at evaluation.
function boundExpression(value, bindings) {
  if (value?.kind !== 'identifier') return value
  const seen = new Set()
  while (value?.kind === 'identifier' && !seen.has(value.name)) {
    seen.add(value.name)
    const binding = bindings.get(value.name)
    if (binding?.kind !== 'value') break
    value = binding.expr
  }
  return value
}

function clone(node) {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(clone)
  const copy = {}
  for (const [key, value] of Object.entries(node)) copy[key] = clone(value)
  return copy
}

function resolveArgValue(node, bindings, value) {
  if (typeof value !== 'number') return value
  if (Number.isFinite(value) && !Object.is(value, -0)) return value
  if (node?.kind !== 'identifier') return value
  return bindings.get(node.name)?.kind === 'value' ? clone(value) : value
}

// Parameter types whose value is a fixed-width vector. The upstream validator
// takes its own branch for each: a constructor of the matching width supplies
// the components, a non-finite component reports S002 and falls back to the
// declared default, and any other form reports S002 and takes the default.
const VECTOR_WIDTH = { vec2: 2, vec3: 3, vec4: 4 }

function vectorFallback(param, width) {
  if (Array.isArray(param?.default)) return param.default.slice()
  return width === 4 ? [0, 0, 0, 1] : Array.from({ length: width }, () => 0)
}

function rangeWarning(bindings, name, call) {
  bindings.diagnostics.push(Object.freeze({
    code: 'S002',
    severity: 'warning',
    message: `Argument out of range for '${name}' in ${call.name}()`,
  }))
}

function finiteWarning(bindings, name, call, value) {
  bindings.diagnostics.push(Object.freeze({
    code: 'S002',
    severity: 'warning',
    message: `Argument out of range for '${name}' in ${call.name}() (got ${value}, requires a finite number)`,
  }))
}

// Upstream's vector branches collect finite components and replace a non-number
// component with 0 (S002). When any component is non-finite the validator
// reports S002 and substitutes the declared default for the whole vector.
function checkComponents(components, width, bindings, call, name, arrayElement = false) {
  const values = []
  let nonFinite = false
  for (const component of components) {
    if (typeof component === 'number') {
      if (!Number.isFinite(component)) {
        finiteWarning(bindings, name, call, component)
        nonFinite = true
      } else values.push(component)
    } else {
      if (arrayElement) {
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Array element must be a number for '${name}' in ${call.name}()`,
        }))
      } else rangeWarning(bindings, name, call)
      values.push(0)
    }
  }
  if (nonFinite) return { value: vectorFallback(null, width), nonFinite: true }
  return { value: values, nonFinite: false }
}

// Evaluates a vector constructor's components without the generic vector check,
// which upstream replaces with its per-type parameter branch.
function vectorParameterValue(param, node, bindings, call, name) {
  // A keyword-argument constructor is not the bare constructor form.
  if (node.kwargs) {
    rangeWarning(bindings, name, call)
    return param.type === 'color' ? param.default : vectorFallback(param, VECTOR_WIDTH[param.type] ?? node.width)
  }
  const width = VECTOR_WIDTH[param.type] ?? node.width
  const components = node.values.map((item) => evaluateValue(item, bindings))
  const matches = param.type === 'color'
    ? (node.width === 3 || node.width === 4) && components.length === node.width
    : node.width === width && components.length === width
  if (!matches) {
    rangeWarning(bindings, name, call)
    return param.type === 'color' ? param.default : vectorFallback(param, width)
  }
  const { value, nonFinite } = checkComponents(components, width, bindings, call, name)
  if (nonFinite) return param.type === 'color' ? param.default : vectorFallback(param, width)
  return value
}

// Mirrors the validator's per-parameter branches for vector, color and numeric
// parameters: a division by zero result reports S002 and the parameter takes its
// default instead of leaking Infinity or NaN into a step.
function parameterContract(param, node, resolved, bindings, call, name, context) {
  const type = param?.type
  if (!type) return resolved
  // An array literal takes its own branch before the per-type branches: an
  // element that is not a number becomes 0 with S002, and a non-finite
  // element replaces the whole value with the declared default.
  if (Array.isArray(node) && node.kind !== 'color' && type !== 'surface') {
    const { value, nonFinite } = checkComponents(node, node.length, bindings, call, name, true)
    return nonFinite ? param.default : value
  }
  if (type === 'float' || type === 'int') {
    // A vector constructor, array or hex color is not a number: the reference
    // numeric branch reports S002 and keeps the declared default.
    if (Array.isArray(resolved)) {
      rangeWarning(bindings, name, call)
      return param.default
    }
    if (typeof resolved === 'number' && !Number.isFinite(resolved)) {
      finiteWarning(bindings, name, call, resolved)
      // Upstream's defaultFrom reads the referenced argument's own resolved
      // value first, then the declared default.
      if (param.defaultFrom) {
        const referenced = context?.canonicalName?.(param.defaultFrom) ?? param.defaultFrom
        if (context?.resolvedByName?.has(referenced)) return context.resolvedByName.get(referenced)
      }
      return param.default
    }
    return resolved
  }
  const width = VECTOR_WIDTH[type]
  if (!width && type !== 'color') return resolved

  if (typeof node === 'string') {
    throw new DslError(`String literal not allowed for ${type} parameter '${name}'`, context?.loc ?? call.loc, 'S001')
  }
  if (node?.kind === 'vector') return vectorParameterValue(param, node, bindings, call, name)

  // An array literal supplies components directly (upstream's ArrayLiteral
  // branch) and keeps its length; the runtime decides what is valid.
  if (Array.isArray(resolved) && node?.kind !== 'color') {
    const { value, nonFinite } = checkComponents(resolved, resolved.length, bindings, call, name, true)
    if (nonFinite) return type === 'color' ? param.default : vectorFallback(param, width)
    return value
  }
  if (Array.isArray(resolved)) {
    // A hex color node always carries an alpha component upstream: vec3 takes
    // the first three, vec4 keeps all four, and vec2 takes the S002 default.
    if (node?.kind === 'color' && type.startsWith('vec')) {
      if (type === 'vec2') {
        rangeWarning(bindings, name, call)
        return vectorFallback(param, width)
      }
      const components = resolved.length === 4 ? resolved : [...resolved, 1]
      return type === 'vec3' ? components.slice(0, 3) : components
    }
    return resolved
  }
  if (node?.kind === 'identifier' && typeof resolved === 'string') {
    // A bound name was substituted by its value; upstream reads the value's
    // own node type, so a let-bound string is a String node (S001).
    if (bindings.has(node.name)) {
      throw new DslError(`String literal not allowed for ${type} parameter '${name}'`, context?.loc ?? node.loc ?? call.loc, 'S001')
    }
    if (type === 'vec2') {
      if (!CONDITION_STATE_NAMES.has(resolved)) {
        throw new DslError(`Variable used before assignment: '${resolved}'`, context?.loc ?? node.loc ?? call.loc, 'S003')
      }
      // A state name is an Ident the vec2 branch does not accept as a vector.
      rangeWarning(bindings, name, call)
      return vectorFallback(param, width)
    }
    return type === 'color' ? param.default : vectorFallback(param, width)
  }
  if (type === 'color') {
    if (node !== undefined && node !== null) rangeWarning(bindings, name, call)
    return param.default
  }
  if (node !== undefined && node !== null) rangeWarning(bindings, name, call)
  return vectorFallback(param, width)
}

function resolveArgs(args, bindings, call, definition) {
  let positional = 0
  const diagnosticGroups = []
  const resolvedByName = new Map()
  const canonicalName = (written) => definition?.paramAliases?.[written] ?? written
  const resolvedArgs = args.map((arg) => {
    const diagnosticStart = bindings.diagnostics.length
    const written = arg.name ?? definition?.paramNames[positional++]
    const name = canonicalName(written)
    const chain = boundExpression(arg.value, bindings)
    if (definition && chain?.kind === 'Chain' && chain.calls.some(entry =>
      entry.kind !== 'Call' || entry.name === 'read' || entry.name === 'read3d')) {
      throw new DslError(`Chain for argument '${name}' in ${call.name}() may contain only effect calls`, chain.loc, 'S001')
    }
    const param = definition?.params[name]
    const context = { loc: arg.loc, resolvedByName, canonicalName }
    let resolved
    const effectiveValue = boundExpression(arg.value, bindings)
    if (param && VECTOR_WIDTH[param.type] && effectiveValue?.kind === 'vector') {
      resolved = vectorParameterValue(param, effectiveValue, bindings, call, name)
    } else {
      resolved = resolveArgValue(arg.value, bindings, evaluateValue(arg.value, bindings))
      resolved = parameterContract(param, arg.value, resolved, bindings, call, name, context)
    }
    if (resolved !== undefined) resolvedByName.set(name, resolved)
    if (resolved === OSC_EFFECT_CALL && param) {
      if (param.type === 'string') {
        throw new DslError(
          `String parameter '${name}' requires a quoted string literal, got Call`,
          arg.value?.loc ?? arg.loc ?? call.loc,
          'S001',
        )
      } else if (param.type === 'bool' || param.type === 'boolean') {
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Argument out of range for '${name}' in ${call.name}()`,
        }))
        resolved = param.default !== undefined ? Boolean(param.default) : false
      } else if (param.type === 'member' || param.type === 'enum') {
        if (param.default !== undefined) resolved = param.default
      } else if (param.default !== undefined && (
          param.type === 'float' || param.type === 'int' || param.type === 'palette' ||
          param.type === 'color' || param.type === 'vec4' || param.type === 'vec3' ||
          param.type === 'vec2' || param.type === 'mat3')) {
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Argument out of range for '${name}' in ${call.name}()`,
        }))
        resolved = param.default
      }
    }
    diagnosticGroups.push({ index: definition?.paramNames.indexOf(name) ?? 0, entries: bindings.diagnostics.splice(diagnosticStart) })
    return { ...arg, value: resolved }
  })
  diagnosticGroups.sort((a, b) => a.index - b.index)
  for (const group of diagnosticGroups) bindings.diagnostics.push(...group.entries)
  return resolvedArgs
}

// The `let` bindings of a program, plus the compiler of chain arguments. A chain in
// an argument (`tex: solid(color: #f00)`) compiles to its own chain that writes a
// hidden surface. The consuming step carries it in `inlineChains`, and the
// renderer runs it before the step, as upstream's validator compiles the chain into
// temporary steps ahead of the consuming effect.
class CompileScope extends Map {
  constructor(registry, search) {
    super()
    this.registry = registry
    this.search = search
    this.pending = null
    this.inlineCount = 0
    this.diagnostics = []
    // Names of the program's lets that a later statement declares. Reading one
    // before its let reports S003, as upstream's validator does.
    this.pendingNames = null
  }

  compileInlineChain(chain) {
    const compiled = compileChain(chain, this, { inline: true })
    const surface = `inline:${this.inlineCount++}`
    this.pending.push(Object.freeze({ surface, chain: compiled }))
    return { kind: 'surface', name: surface, loc: chain.loc }
  }
}

function mergeArgs(stored, call) {
  if (!stored.argMode) return { ...call, name: stored.name }
  if (!call.argMode) return { ...stored, loc: call.loc }
  if (stored.argMode === 'positional' && call.argMode === 'positional') return { ...call, name: stored.name, args: [...stored.args, ...call.args] }
  const args = [...stored.args, ...call.args]
  const positional = args.filter((arg) => arg.name === null)
  const named = new Map(args.filter((arg) => arg.name !== null).map((arg) => [arg.name, arg]))
  const writtenMixed = stored.argMode === 'mixed' || call.argMode === 'mixed'
  const merged = { ...call, name: stored.name, args: [...positional, ...named.values()], argMode: positional.length ? (writtenMixed ? 'mixed' : 'merged') : 'named' }
  // A parameter bound before a positional colour limits it to its indexed
  // slot. Metadata binds no slot, and later keywords override only their slot.
  if (!writtenMixed && positional.length && stored.args.some(arg => arg.name !== null && arg.name !== '_id' && arg.name !== '_skip')) {
    merged.colorSplatLimit = stored.colorSplatLimit ?? stored.args.filter(arg => arg.name === null).length
  }
  return merged
}

// A `from(ns, ...)` namespace on the call site wins over one stored in the partial,
// as in upstream's resolveCall.
function mergePartial(stored, call) {
  const merged = mergeArgs(stored, call)
  const namespace = call.namespace ?? stored.namespace
  if (namespace) merged.namespace = namespace
  else delete merged.namespace
  return merged
}

function effectArguments(call, definition, bindings) {
  let args = call.args
  if (call.argMode === 'mixed') {
    const positional = args.filter((arg) => arg.name === null)
    const named = args.filter((arg) => arg.name !== null)
    const canonicalOf = (arg) => definition.paramAliases?.[arg.name] ?? arg.name
    const namedByCanonical = new Map()
    const extraNamed = []
    const paramSet = new Set(definition.paramNames)
    for (const arg of named) {
      const canonical = canonicalOf(arg)
      if (!paramSet.has(canonical)) {
        extraNamed.push(arg)
        continue
      }
      if (!namedByCanonical.has(canonical)) namedByCanonical.set(canonical, [])
      namedByCanonical.get(canonical).push(arg)
    }
    const bound = []
    let posCursor = 0
    let splatValues = null
    let splatArg = null
    for (let i = 0; i < definition.paramNames.length; i += 1) {
      const paramName = definition.paramNames[i]
      const fromKeyword = namedByCanonical.has(paramName)
      if (posCursor < positional.length && paramName === 'r' && definition.params.r.type !== 'color' &&
          definition.paramNames[i + 1] === 'g' && definition.paramNames[i + 2] === 'b') {
        const color = boundExpression(positional[posCursor].value, bindings)
        if (color?.kind === 'color') {
          splatArg = positional[posCursor++]
          splatValues = { r: color[0], g: color[1], b: color[2] }
        }
      }
      if (fromKeyword) {
        bound.push(...namedByCanonical.get(paramName))
      } else if (splatValues && paramName in splatValues) {
        bound.push({ ...splatArg, name: paramName, value: splatValues[paramName] })
      } else if (posCursor < positional.length) {
        bound.push({ ...positional[posCursor++], name: paramName })
      }
    }
    if (posCursor < positional.length) {
      console.warn(`Too many positional arguments for ${call.name}(): '${call.name}' takes ${definition.paramNames.length}`)
    }
    bound.push(...extraNamed)
    return bound
  }
  if (args.filter((arg) => arg.name === null).length > definition.paramNames.length) {
    console.warn(`Too many positional arguments for ${call.name}(): '${call.name}' takes ${definition.paramNames.length}`)
    let positionalIndex = 0
    args = args.filter((arg) => arg.name !== null || positionalIndex++ < definition.paramNames.length)
  }
  const positional = args.filter(arg => arg.name === null)
  const r = definition.paramNames.indexOf('r')
  if (r >= 0 && r < positional.length && r < (call.colorSplatLimit ?? Infinity) &&
      definition.params.r.type !== 'color' && definition.paramNames[r + 1] === 'g' && definition.paramNames[r + 2] === 'b') {
    const arg = positional[r]
    const color = boundExpression(arg.value, bindings)
    if (color?.kind === 'color') {
      // A hex colour stands in three indexed slots. Positionals at the g
      // and b indexes are ignored; a fourth positional keeps its own index.
      positional.splice(r, 3, ...color.slice(0, 3).map(value => ({ ...arg, value })))
      if (call.argMode !== 'merged') return positional
    }
  }
  if (call.argMode === 'merged') {
    // Discard overridden values before resolving them or compiling inline chains.
    const named = args.filter(arg => arg.name !== null)
    const overridden = new Set(named.map(arg => definition.paramAliases?.[arg.name] ?? arg.name))
    return positional.map((arg, index) => ({ ...arg, name: definition.paramNames[index] }))
      .filter(arg => !overridden.has(arg.name)).concat(named)
  }
  return args
}

// `read3d(vol, geo)` and `write3d(vol, geo)` take two positional references:
// identifiers such as vol0 and geo0, or surface references (upstream parseWriteCall
// and the validator's Read3D handling).
function volumeReferences(call) {
  if (call.argMode !== 'positional' || call.args.length !== 2) return null
  const names = call.args.map(({ value }) => {
    if (value?.kind === 'surface') return value.name
    if (value?.kind === 'identifier' && !value.name.includes('.')) return value.name
    return null
  })
  return names.includes(null) ? null : names
}

function read3dReferences(call) {
  if (call.argMode === 'named') {
    const named = new Map(call.args.map((arg) => [arg.name, arg]))
    if (!named.has('tex3d') || !named.has('geo')) return null
    return volumeReferences({ argMode: 'positional', args: [named.get('tex3d'), named.get('geo')] })
  }
  return volumeReferences(call)
}

// Compiles one chain. A statement chain that begins with a generator must end with
// write(oN). A chain argument (`inline`) needs no write(): its last image is the
// argument's surface.
function compileChain(chain, bindings, { inline = false } = {}) {
  const { registry, search } = bindings
  const steps = []
  let hasInput = false
  let hasImage = false
  let hasVolume = false
  let startsWithGenerator = false
  let openLoop = null
  // A subchain block contributes its body calls in place. Upstream's validator
  // wraps them in `_subchain_begin`/`_subchain_end` markers, which its expander
  // passes through without a render pass.
  const calls = chain.calls.flatMap((element) => element.kind === 'Subchain' ? element.body : [element])
  for (let index = 0; index < calls.length; index += 1) {
    let call = calls[index]
    const partial = bindings.get(call.name)
    if (partial?.kind === 'alias') {
      call = { ...call, name: partial.name }
    } else if (partial?.kind === 'partial') {
      call = mergePartial(partial.call, call)
    } else if (partial) {
      // Upstream resolveCall leaves a call alone when the name's symbol holds a
      // value: the call resolves as an ordinary effect call, and the value is
      // substituted only in value positions. A name no effect answers still
      // refuses the call.
      if (!registry.resolve(call.name, call.namespace ? [call.namespace] : search)) {
        throw new DslError(`Binding "${call.name}" is not callable`, call.loc)
      }
    }
    const isRead = call.name === 'read' || call.name === 'read3d'
    const metadata = {}
    const parameters = call.args.filter(arg => {
      if (arg.name === '_id') {
        if (typeof arg.value === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(arg.value)) metadata._id = arg.value
        else delete metadata._id
        return false
      }
      // The upstream expander binds built-in reads before it checks effect
      // skipping. Its read steps retain the flag and still fetch the texture.
      if (isRead && arg.name === '_skip') {
        if (arg.value === true) metadata._skip = true
        else delete metadata._skip
        return false
      }
      return arg.name !== '_skip' || arg.value !== false
    })
    if (parameters.length !== call.args.length) call = { ...call, args: parameters }
    const namespaces = call.namespace ? [call.namespace] : search
    const definition = registry.resolve(call.name, namespaces)
    const rawArgs = definition ? effectArguments(call, definition, bindings) : call.args
    // Chain arguments compile while the arguments resolve; they belong to this call.
    const outerPending = bindings.pending
    bindings.pending = []
    let args
    let inlineChains
    try {
      args = resolveArgs(rawArgs, bindings, call, definition)
    } finally {
      inlineChains = bindings.pending
      bindings.pending = outerPending
    }
    if (call.name === 'read') {
      if (index !== 0 || args.length !== 1 || args[0].value?.kind !== 'surface') throw new DslError('read(surface) must begin a chain', call.loc)
      steps.push({ kind: 'read', ...metadata, surface: args[0].value.name, loc: call.loc })
      hasInput = true
      hasImage = true
      continue
    }
    if (call.name === 'write') {
      if (openLoop) throw new DslError('loopBegin must be closed by loopEnd before write', call.loc)
      if (!hasImage || args.length !== 1 || args[0].value?.kind !== 'surface') throw new DslError('write(surface) requires a current image', call.loc)
      steps.push({ kind: 'write', ...metadata, surface: args[0].value.name, loc: call.loc })
      continue
    }
    // Built-in volume I/O (upstream `_write3d` and `_read3d`). write3d stores the
    // current volume and geometry under the two names and passes the chain through;
    // read3d starts a chain from them. A mid-chain read3d() is not a starter, so it
    // fails below as an unknown effect, as a one-argument read3d() at a chain start
    // does.
    if (call.name === 'write3d') {
      // Upstream's lexer reserves write3d, so it cannot start a chain.
      if (index === 0) throw new DslError('Expected effect or IO function name', call.loc)
      if (openLoop) throw new DslError('loopBegin must be closed by loopEnd before write', call.loc)
      const references = volumeReferences(call)
      if (!references) throw new DslError('Expected surface reference', call.loc)
      steps.push({ kind: 'write3d', ...metadata, volume: references[0], geometry: references[1], loc: call.loc })
      continue
    }
    if (index === 0 && call.name === 'read3d' && read3dReferences(call)) {
      const [volume, geometry] = read3dReferences(call)
      steps.push({ kind: 'read3d', ...metadata, volume, geometry, loc: call.loc })
      hasInput = true
      hasVolume = true
      continue
    }
    if (!definition) throw new DslError(`Unknown effect "${call.name}" in search namespaces ${namespaces.join(', ')}`, call.loc)
    if (definition.domain === 'volume-generator') {
      if (index !== 0 && !(definition.iterated && hasVolume)) {
        throw new DslError(`Generator ${definition.id} must begin a chain`, call.loc)
      }
      if (index === 0) startsWithGenerator = true
      hasInput = true
      hasVolume = true
    } else if (definition.domain === 'volume-filter') {
      if (!hasVolume) throw new DslError(`volume filter ${definition.id} requires a volume input`, call.loc)
      hasInput = true
    } else if (definition.domain === 'volume-renderer') {
      if (!hasVolume) throw new DslError(`volume renderer ${definition.id} requires a volume input`, call.loc)
      hasInput = true
      hasImage = true
    } else if (definition.domain === 'loop-begin') {
      if (!hasImage) throw new DslError(`${definition.id} requires a current image`, call.loc)
      if (openLoop) throw new DslError('nested loopBegin regions are not supported', call.loc)
      openLoop = call.loc
    } else if (definition.domain === 'loop-end') {
      if (!openLoop) throw new DslError('loopEnd has no matching loopBegin', call.loc)
      if (!hasImage) throw new DslError(`${definition.id} requires a current image`, call.loc)
      openLoop = null
    } else if (definition.kind === 'generator') {
      if (index !== 0) throw new DslError(`Generator ${definition.id} must begin a chain`, call.loc)
      startsWithGenerator = true
      hasInput = true
      hasImage = true
    } else if (!hasImage) {
      const requiresInputTex = definition.passes.some((pass) => Object.values(pass.inputs ?? {}).includes('inputTex'))
      if (requiresInputTex) {
        throw new DslError(`${definition.kind} ${definition.id} requires an input; begin with a generator or read(oN)`, call.loc)
      }
      hasInput = true
      hasImage = true
    }
    let params
    try {
      params = definition.normalizeArguments(args, { allowNonFiniteNumber: true, allowArrayLiteral: true })
    } catch (error) {
      throw new DslError(error.message, call.loc)
    }
    const explicitParams = Object.freeze([...new Set(args.flatMap((arg, argumentIndex) => {
      if (arg.value === undefined) return []
      // A deprecated alias records its canonical name, as upstream's
      // post-resolution `seen` set does.
      const name = arg.name ?? definition.paramNames[argumentIndex]
      return [definition.paramAliases?.[name] ?? name]
    }))])
    const step = { kind: 'effect', ...metadata, definition, params, explicitParams, loc: call.loc }
    if (inlineChains.length > 0) step.inlineChains = Object.freeze(inlineChains)
    steps.push(step)
  }
  if (openLoop) throw new DslError('loopBegin must be closed by loopEnd before the chain ends', openLoop)
  const terminal = steps.at(-1)?.kind
  if (!inline && startsWithGenerator && terminal !== 'write' && terminal !== 'write3d') throw new DslError('Generator chain must end with write(oN)', chain.loc)
  return { steps, loc: chain.loc }
}

// Upstream `let x = noise` makes `x` an alias of the effect function, and
// `let y = x` copies a partial or an alias (the validator stores the symbol's
// expression and substitutes it where `y` is used).
function aliasBinding(value, bindings) {
  if (value?.kind !== 'identifier' || value.name.includes('.')) return null
  const bound = bindings.get(value.name)
  if (bound) return bound.kind === 'partial' || bound.kind === 'alias' ? bound : null
  return bindings.registry.resolve(value.name, bindings.search) ? { kind: 'alias', name: value.name } : null
}

// Upstream substitutes a known hex colour into the new binding at declaration.
function captureHexColors(value, bindings) {
  if (value?.kind === 'Call') {
    return { ...value, args: value.args.map(arg => ({ ...arg, value: captureHexColors(arg.value, bindings) })) }
  }
  if (value?.kind === 'Chain') {
    return { ...value, calls: value.calls.map(call => captureHexColors(call, bindings)) }
  }
  const resolved = boundExpression(value, bindings)
  return resolved?.kind === 'color' ? resolved : value
}

function callArgsBySlot(args) {
  const positional = []
  const named = new Map()
  for (const arg of args) {
    if (arg.name === null) positional.push(arg)
    else named.set(arg.name, arg)
  }
  return { positional, named }
}

function addUniqueRef(refs, ref) {
  if (!refs.some((item) => item.name === ref.name)) refs.push(ref)
}

// Tracks the unbound identifiers that survive declaration-time substitution,
// mirroring upstream validator.js substitute(clone(v.expr), [v.name]) so
// partial and call lets refuse direct and indirect cycles at declaration time.
function collectUnboundRefs(node, bindings, resolving, options, out = []) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return out
  if (node.kind === 'identifier') {
    if (resolving.includes(node.name)) {
      if (options.throwOnCycle) {
        const start = resolving.indexOf(node.name)
        const cycle = [...resolving.slice(start), node.name]
        throw new DslError(`Automation cycle detected: ${cycle.join(' -> ')}`, node.loc, 'S001')
      }
      return out
    }
    const bound = bindings.get(node.name)
    if (bound) {
      const nextResolving = [...resolving, node.name]
      for (const ref of bound.unboundRefs ?? []) {
        collectUnboundRefs({ kind: 'identifier', name: ref.name, loc: ref.loc }, bindings, nextResolving, options, out)
      }
    } else {
      addUniqueRef(out, { name: node.name, loc: node.loc })
    }
    return out
  }
  if (node.kind === 'Call') {
    const { positional, named } = callArgsBySlot(node.args)
    for (const arg of positional) collectUnboundRefs(arg.value, bindings, resolving, options, out)
    for (const arg of named.values()) collectUnboundRefs(arg.value, bindings, resolving, options, out)
    return out
  }
  if (node.kind === 'Chain') {
    for (const entry of node.calls) collectUnboundRefs(entry, bindings, resolving, options, out)
    return out
  }
  if (node.kind === 'vector') {
    for (const item of node.values) collectUnboundRefs(item, bindings, resolving, options, out)
    return out
  }
  if (node.kind === 'unary') {
    collectUnboundRefs(node.argument, bindings, resolving, options, out)
    return out
  }
  if (node.kind === 'binary') {
    collectUnboundRefs(node.left, bindings, resolving, options, out)
    collectUnboundRefs(node.right, bindings, resolving, options, out)
  }
  return out
}

function resolveRefGroup(group, bindings, resolving, options) {
  const out = []
  for (const ref of group) {
    collectUnboundRefs({ kind: 'identifier', name: ref.name, loc: ref.loc }, bindings, resolving, options, out)
  }
  return out
}

function flattenPartialRefs(partialArgs) {
  const refs = []
  for (const group of partialArgs.positional) {
    for (const ref of group) addUniqueRef(refs, ref)
  }
  for (const group of partialArgs.named.values()) {
    for (const ref of group) addUniqueRef(refs, ref)
  }
  return refs
}

// Declares one let. Statement order (upstream 9cc041d0): a chain sees only the
// lets declared at or before its own statement index; a later `let` of the same
// name reassigns it for later statements; reading a pending name reports S003.
// A bare identifier value must name something resolvable now (an earlier
// binding, an alias, or an effect), as upstream's declareVar requires.
function declareBinding(binding, bindings) {
  if (binding.value?.kind === 'Call' && !VALUE_CALLS.has(binding.value.name)) {
    const { positional, named } = callArgsBySlot(binding.value.args)
    const resolving = [binding.name]
    const options = { throwOnCycle: true }
    const ownPositional = positional.map((arg) => collectUnboundRefs(arg.value, bindings, resolving, options))
    const ownNamed = new Map([...named.entries()].map(([name, arg]) => [
      name,
      collectUnboundRefs(arg.value, bindings, resolving, options),
    ]))
    // Other partial arguments keep their existing use-site resolution.
    let call = captureHexColors(binding.value, bindings)
    const previous = bindings.get(call.name)
    let partialArgs = { positional: ownPositional, named: ownNamed }
    if (previous?.kind === 'partial') {
      call = mergePartial(previous.call, call)
      partialArgs = {
        positional: [...previous.partialArgs.positional, ...ownPositional],
        named: new Map([...previous.partialArgs.named, ...ownNamed]),
      }
    }
    if (previous?.kind === 'alias') call = { ...call, name: previous.name }
    bindings.set(binding.name, { kind: 'partial', call, partialArgs, unboundRefs: flattenPartialRefs(partialArgs) })
    return
  }
  const alias = aliasBinding(binding.value, bindings)
  if (alias) {
    if (alias.kind === 'partial') {
      const resolving = [binding.name, binding.value.name]
      const options = { throwOnCycle: true }
      const partialArgs = {
        positional: alias.partialArgs.positional.map((group) => resolveRefGroup(group, bindings, resolving, options)),
        named: new Map([...alias.partialArgs.named.entries()].map(([name, group]) => [
          name,
          resolveRefGroup(group, bindings, resolving, options),
        ])),
      }
      bindings.set(binding.name, { ...alias, partialArgs, unboundRefs: flattenPartialRefs(partialArgs) })
      return
    }
    bindings.set(binding.name, alias)
    return
  }
  if (binding.value?.kind === 'identifier' && !binding.value.name.includes('.') &&
      !bindings.has(binding.value.name) && !bindings.registry.resolve(binding.value.name, bindings.search)) {
    throw new DslError(`Variable used before assignment: '${binding.value.name}'`, binding.value.loc)
  }
  const unboundRefs = collectUnboundRefs(binding.value, bindings, [binding.name], { throwOnCycle: false })
  bindings.set(binding.name, { kind: 'value', expr: captureHexColors(binding.value, bindings), resolved: false, value: null, unboundRefs })
}

// Upstream validator.js stateValues: names a condition reads from the runtime
// state when no let binds them.
const CONDITION_STATE_NAMES = new Set([
  'time', 'frame', 'mouse', 'resolution', 'seed', 'a', 'u1', 'u2', 'u3', 'u4',
  's1', 's2', 'b1', 'b2', 'a1', 'a2', 'deltaTime',
])

// Upstream resolveEnum for a condition's member path. A path headed by a value
// binding follows the binding's own expression.
function resolveConditionEnum(segments, scope, seen) {
  const [head, ...rest] = segments
  if (scope.has(head)) {
    const binding = scope.get(head)
    if (binding.kind !== 'value' || seen.has(head)) return undefined
    const expr = binding.expr
    if (expr?.kind === 'identifier') {
      return resolveConditionEnum([...expr.name.split('.'), ...rest], scope, new Set([...seen, head]))
    }
    return undefined
  }
  return resolveEnumPath(segments, scope)
}

// Upstream reportReadsBeforeLet: a condition or return value that reads a name
// a later let declares reports S003.
function checkPendingReads(value, scope) {
  if (!scope.pendingNames?.size || !value || typeof value !== 'object') return
  if (value.kind === 'identifier' && !scope.has(value.name) && scope.pendingNames.has(value.name)) {
    throw new DslError(`Variable used before assignment: '${value.name}'`, value.loc, 'S003')
  }
  for (const child of Object.values(value)) checkPendingReads(child, scope)
}

// Upstream evalCondition's checks. A number, a boolean, a string, a chain or a
// call is a condition without a diagnostic. A bare name must be a let or a
// runtime state name (S003), and a member path must resolve as an enum (S001).
function checkCondition(value, scope, seen = new Set()) {
  if (value?.kind !== 'identifier') return
  if (value.name.includes('.')) {
    if (resolveConditionEnum(value.name.split('.'), scope, seen) === undefined) {
      throw new DslError(`Unknown enum path: '${value.name}'`, value.loc, 'S001')
    }
    return
  }
  if (scope.has(value.name)) {
    const binding = scope.get(value.name)
    if (seen.has(value.name)) return
    seen.add(value.name)
    if (binding.kind === 'alias') checkCondition({ ...value, name: binding.name }, scope, seen)
    if (binding.kind === 'value') checkCondition(binding.expr, scope, seen)
    return
  }
  if (CONDITION_STATE_NAMES.has(value.name)) return
  throw new DslError(`Variable used before assignment: '${value.name}'`, value.loc, 'S003')
}

// Upstream compileBlock: a let inside a block applies to the rest of that block
// only, so a block cannot change how statements outside it compile.
function compileBlock(body, scope) {
  const shadowed = new Map()
  const result = []
  for (const statement of body ?? []) {
    if (statement.kind === 'Binding') {
      if (!shadowed.has(statement.name)) {
        shadowed.set(statement.name, scope.has(statement.name) ? { value: scope.get(statement.name) } : null)
      }
      declareBinding(statement, scope)
      continue
    }
    result.push(compileStatement(statement, scope))
  }
  for (const [name, previous] of shadowed) {
    if (previous) scope.set(name, previous.value)
    else scope.delete(name)
  }
  return Object.freeze(result)
}

// Upstream compileStmt for control flow. The plans keep their conditions and
// return values as written: the runtime does not execute control flow.
function compileStatement(statement, scope) {
  if (statement.kind === 'Chain') return compileChain(statement, scope)
  if (statement.kind === 'If') {
    const branch = (condition, body, loc) => {
      checkPendingReads(condition, scope)
      checkCondition(condition, scope)
      return { condition, then: compileBlock(body, scope), loc }
    }
    const first = branch(statement.condition, statement.then, statement.loc)
    const elif = statement.elif.map((entry) => Object.freeze(branch(entry.condition, entry.then, entry.loc)))
    const otherwise = compileBlock(statement.else, scope)
    return Object.freeze({ kind: 'branch', ...first, elif: Object.freeze(elif), else: otherwise })
  }
  if (statement.kind === 'Return') {
    if (statement.value !== undefined) checkPendingReads(statement.value, scope)
    return Object.freeze({ kind: 'return', value: statement.value, loc: statement.loc })
  }
  return Object.freeze({ kind: statement.kind === 'Break' ? 'break' : 'continue', loc: statement.loc })
}

export function compileDsl(source, registry, options = {}) {
  const ast = parseDsl(source, options)
  if (ast.search.length === 0) throw new DslError('Missing required search directive', ast.loc)

  const bindings = new CompileScope(registry, ast.search)
  let nextBinding = 0
  const declareThrough = (chainIndex) => {
    while (nextBinding < ast.bindings.length && (ast.bindings[nextBinding].planIndex ?? 0) <= chainIndex) {
      declareBinding(ast.bindings[nextBinding++], bindings)
    }
  }

  const chains = ast.chains.map((chain, chainIndex) => {
    declareThrough(chainIndex)
    // pendingNames covers the whole chain compile, including inline chains:
    // every argument position reports a pending read, as upstream does.
    bindings.pendingNames = new Set(ast.bindings.slice(nextBinding).map((binding) => binding.name))
    try {
      return compileStatement(chain, bindings)
    } finally {
      bindings.pendingNames = null
    }
  })
  declareThrough(Infinity)

  let lastWrittenSurface = null
  const visit = (entries) => {
    for (const entry of entries) {
      if (entry.kind === 'branch') {
        visit(entry.then)
        for (const alternative of entry.elif) visit(alternative.then)
        visit(entry.else)
      } else if (entry.steps) {
        for (const step of entry.steps) if (step.kind === 'write') lastWrittenSurface = step.surface
      }
    }
  }
  visit(chains)
  const renderSurface = ast.render?.name ?? lastWrittenSurface
  // Control flow reaches the expander's refusal even without an output.
  if (!renderSurface && !chains.some(entry => entry.kind)) {
    throw new DslError('No render surface specified and no write() found - add render(oN) or write(oN)', ast.loc)
  }

  return Object.freeze({ search: Object.freeze(ast.search.slice()), chains: Object.freeze(chains), renderSurface, diagnostics: Object.freeze(bindings.diagnostics.slice()), ast })
}
