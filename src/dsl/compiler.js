import { DslError } from './error.js'
import { DISCRETE_INT_LIMIT, coerceDiscreteInt } from './discrete-int.js'
import { chanceFrom, joinKey, pathSegment } from './draws.js'
import { findLast } from './find-last.js'
import { drawKeyEffectName, drawKeyParamName, drawKeySplitParamName, isMergeOrRenameOrigin, isValidSplitOrigin } from './migration-entries.js'
import { isProgramCameraStatement, parseDsl } from './parser.js'
import { tokenizeDsl } from './tokenize.js'
import { canInheritSeed, containsRandom, containsRandomDeep, drawContext, inheritedSeed, isRandomCall, isSeedParam, resolveRandomCall } from './random.js'
import { isLegacy1xEdition, resolveLegacyEdition } from './shaders-pragma.js'
import { defaultLegacyShadersProvider } from '../effects/legacy-1x.js'
import { EffectRegistry } from '../effects/registry.js'
import { ALIAS_EOL_DATE, isStarterDefinition } from '../effects/definition.js'
import { isAutomationValue } from '../runtime/automation.js'
import { CAMERA_FIELDS, defaultProgramCamera, hasFiniteProjection, preservesInverseViewProjection } from '../runtime/camera-contract.js'
import { assignPlanStateScopes } from '../runtime/state-scope.js'
import { isParameterStateName } from '../runtime/state-parameter.js'

// Mirrors upstream std_enums.js oscKind (sine..noise2d; noise/noise1d alias kind 5,
// noise2d is the two-stage periodic noise added upstream at eabb537e).
const OSC_KINDS = { sine: 0, tri: 1, saw: 2, sawInv: 3, square: 4, noise: 5, noise1d: 5, noise2d: 6 }
const OSC_PARAM_ORDER = ['type', 'min', 'max', 'speed', 'offset', 'seed']
const MAX_AUTOMATION_DEPTH = 8
const VALUE_CALLS = new Set(['osc', 'midi', 'audio'])
// Array components of these parameter types must be finite numbers; the same rule
// covers vec2/vec3 dependents such as media.imageSize or fractal.paletteOffset.
const NUMERIC_VECTOR_TYPES = new Set(['vec2', 'vec3', 'vec4', 'color', 'mat3'])

// Upstream rejectValueId (noisemaker 2.x 31f2f5e5): a read() or read3d() passed
// as a parameter value is a surface, not a chain element, so it takes no `_id:`.
const VALUE_READ_ID_MESSAGE = "_id: names a chain element, and a 'read()' or 'read3d()' passed as a value is not one"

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

const conditionEnumCache = new WeakMap()

// Builds the condition enum tables for a registry: registered effect choices
// (excluding palette params which live under standard `palette.*`, matching
// upstream registerEffectWithRuntime) and standard enums. Kept separate from
// argument choice coercion in EffectDefinition.
function conditionEnumsFor(registry) {
  const count = registry.effects?.size ?? 0
  const cached = conditionEnumCache.get(registry)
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
  conditionEnumCache.set(registry, { count, tables })
  return tables
}

function parameterChoices(spec, bindings) {
  if (bindings.isLegacy1x || !spec) return undefined
  const path = spec.enum || spec.enumPath
  if (!path) return spec.choices
  const { registered, standard } = conditionEnumsFor(bindings.registry)
  const [head, ...rest] = Array.isArray(path) ? path : path.split('.')
  let table = registered[head] ?? standard[head]
  for (const part of rest) table = table && Object.hasOwn(table, part) ? table[part] : undefined
  return table ?? spec.choices
}

function choiceValue(table, name) {
  if (!table || !Object.hasOwn(table, name) || name.endsWith(':')) return undefined
  return table[name] ?? undefined
}

function enumAlternatives(table) {
  return Object.keys(table).filter(name => table[name] != null && /^[a-zA-Z_]\w*$/.test(name) &&
    tokenizeDsl(name)[0].type === 'identifier').join(', ')
}

function unknownChoice(table, name, value, loc, code = 'S003') {
  const names = table && enumAlternatives(table)
  return names ? new DslError(`Unknown value '${value}' for '${name}'. Valid values: ${names}`, loc, code)
    : unassignedVariable(value, loc)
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
function compileOscillator(call, bindings, depth, resolving = [], at = null) {
  if (depth > MAX_AUTOMATION_DEPTH) {
    throw new DslError(`Automation nesting exceeds the maximum depth of ${MAX_AUTOMATION_DEPTH}`, call.loc)
  }
  const fields = {}
  // A random call in an argument is keyed by the argument's name, whether it is
  // written by position or by name. Keywords claim their own slots and
  // positionals fill the remaining slots left to right (upstream transformOscInvocation).
  const fieldAt = (name) => at && { key: at.key, path: [...at.path, pathSegment.named(name)] }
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

  const rawTypeMeta = { fromString: false, fromBareIdent: false, fromRead3d: false, fromLet: false, fromAuthoredNumber: false }
  if (!bindings.isLegacy1x) rawTypeMeta.choices = OSC_KINDS
  const rawType = fields.type === undefined ? 0 : evaluateValue(fields.type, bindings, depth + 1, resolving, fieldAt('type'), rawTypeMeta)
  if (typeof rawType === 'string' && rawTypeMeta.fromString) {
    const base = 'String literal not allowed for osc() type'
    const label = rawType || '[String]'
    throw new DslError(base.includes(label) ? base : `${base}: '${label}'`, fields.type?.loc ?? call.loc, 'S001')
  }
  let oscType = oscTypeOf(rawType, bindings)
  if (oscType === undefined) {
    const baseMessage = 'osc() type must resolve to a supported enum value'
    const label = oscTypeLabel(rawType, boundExpression(fields.type, bindings))
    const message = !bindings.isLegacy1x && rawTypeMeta.fromBareIdent
      ? `${baseMessage}: '${label}'. Valid values: ${enumAlternatives(OSC_KINDS)}`
      : label && !baseMessage.includes(label) ? `${baseMessage}: '${label}'` : baseMessage
    bindings.diagnostics.push(Object.freeze({
      code: 'S002',
      severity: 'warning',
      message,
    }))
    oscType = 0
  }

  const numberField = (node, name, fallback, clamp) => {
    if (node === undefined) return fallback
    const value = evaluateValue(node, bindings, depth + 1, resolving, fieldAt(name))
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
    kind = rawType.includes('.') ? resolveConditionEnum(rawType.split('.'), bindings) : OSC_KINDS[rawType]
  }
  return Number.isInteger(kind) && kind >= 0 && kind <= 6 ? kind : undefined
}

// The name upstream's pushDiag appends to the S002 message (extractIdentifierName):
// an identifier or member path, or the literal's value, with `[Type]` when the
// value is falsy or the node has none.
function oscTypeLabel(rawType, node) {
  if (isUnknownValueCall(rawType)) return rawType.name
  if (typeof rawType === 'string' || (typeof rawType === 'number' && rawType) || rawType === true) return String(rawType)
  if (typeof rawType === 'number') return '[Number]'
  if (rawType === false) return '[Boolean]'
  if (node?.kind === 'color') return String(node.length === 3 ? [...node, 1] : node)
  if (Array.isArray(rawType)) return node?.kind === 'vector' ? `vec${node.width}` : '[ArrayLiteral]'
  if (isOscValue(rawType)) return '[Oscillator]'
  const nodeType = { osc: 'Oscillator', midi: 'Midi', audio: 'Audio' }[node?.kind === 'Call' ? node.name : '']
  return `[${nodeType ?? 'unknown'}]`
}

// Sentinel for a non-automation Call value in a non-surface position (e.g. a
// non-oscillator osc() call or an unknown call like hsv(...) or random()).
// Non-surface parameters handle it like upstream validator.js (S002 warning +
// default fallback on scalar/color/vector/bool params; S001 on string/enum).
function unknownValueCall(name) {
  return Object.freeze({ kind: 'unknownValueCall', name })
}

function isUnknownValueCall(value) {
  return value?.kind === 'unknownValueCall'
}

function chainAsUnknownValueCall(chain) {
  const first = chain?.calls?.[0]
  if (first?.kind === 'Call' && first.name !== 'read' && first.name !== 'read3d') {
    return unknownValueCall(first.name)
  }
  return null
}

function isOscillatorCall(call, legacy) {
  const positional = call.args.filter((arg) => arg.name === null)
  const named = call.args.filter((arg) => arg.name !== null)
  const first = positional[0]?.value
  return named.some((arg) => arg.name === 'type') ||
    (first?.kind === 'identifier' && (first.name.startsWith('oscKind.') || (!legacy && Object.hasOwn(OSC_KINDS, first.name)))) ||
    (positional.length === 0 && named.length === 0) ||
    (named.length > 0 && named.every((arg) => OSC_PARAM_ORDER.includes(arg.name)))
}

// The origin of an `_id:` written in a let's value (upstream `_letIdOrigin`).
// An enumerable symbol, so a copy of the argument keeps the same origin.
const ID_ORIGIN = Symbol('letIdOrigin')

// The positional order of midi() and audio() arguments (upstream parser), and
// the fields upstream resolves random calls in (randomize.js).
const AUTOMATION_ORDER = { midi: ['channel', 'mode', 'min', 'max', 'sensitivity'], audio: ['band', 'min', 'max'] }
const AUTOMATION_FIELDS = {
  midi: new Set(['channel', 'mode', 'cc', 'nrpn', 'zone', 'members', 'min', 'max', 'sensitivity']),
  audio: new Set(['band', 'min', 'max']),
}

const AUTOMATION_KEYWORD_ONLY = { midi: ['name', 'id', 'cc', 'nrpn', 'zone', 'members'], audio: ['channel', 'name', 'id'] }

// Upstream's parser fills positional arguments into the slots no keyword set,
// in order, and keeps the last value of a keyword written twice. It refuses an
// excess positional, an unknown keyword and a name or id that is not a string.
function automationFields(call) {
  const order = AUTOMATION_ORDER[call.name]
  const valid = [...order, ...AUTOMATION_KEYWORD_ONLY[call.name]]
  const positional = call.args.filter((arg) => arg.name === null)
  if (positional.length > order.length) {
    throw new DslError(`${call.name}() ${AUTOMATION_KEYWORD_ONLY[call.name].join(', ').replace(/, ([^,]*)$/, ' and $1')} are keyword-only`, call.loc)
  }
  const named = new Map(call.args.filter((arg) => arg.name !== null).map((arg) => [arg.name, arg.value]))
  for (const [name, value] of named) {
    if (!valid.includes(name)) throw new DslError(`${call.name}() unknown parameter '${name}'. Valid: ${valid.join(', ')}`, call.loc)
    if ((name === 'name' || name === 'id') && typeof value !== 'string') {
      throw new DslError(`${call.name}() '${name}' requires a quoted string`, call.loc)
    }
  }
  const free = order.filter((name) => !named.has(name))
  if (positional.length > free.length) throw new DslError(`${call.name}() has an excess positional argument`, call.loc)
  const fields = new Map()
  positional.forEach((arg, index) => fields.set(free[index], arg.value))
  for (const [name, value] of named) fields.set(name, value)
  return fields
}

function compileAutomationCall(call, bindings, depth, resolving = [], at = null, audioInput = false) {
  if (call.name !== 'osc') {
    // The input is ignored, but a random call in an argument still draws and is
    // checked, as upstream resolves it before the input is read.
    let minimum = 0
    for (const [name, value] of automationFields(call)) {
      if (audioInput && call.name === 'audio' && name === 'min') {
        minimum = evaluateValue(value, bindings, depth + 1, resolving, at && { key: at.key, path: [...at.path, pathSegment.named(name)] })
        continue
      }
      if (AUTOMATION_FIELDS[call.name].has(name) && containsRandom(value)) {
        evaluateValue(value, bindings, depth + 1, resolving, at && { key: at.key, path: [...at.path, pathSegment.named(name)] })
      }
    }
    console.warn(`Warning: ${call.name}() is unsupported in CPU ports; real-time input is unavailable. Ignoring this unsupported input value.`)
    // VJ audio controls use the descriptor minimum in the absence of an
    // audio state. Omitting the descriptor still selects the manual default.
    if (audioInput && call.name === 'audio') return Number.isFinite(minimum) ? minimum : 0
    return undefined
  }
  return compileOscillator(call, bindings, depth, resolving, at)
}

// `at` is where a random call in the value draws: the key of the place the value
// is written and the path inside the value (upstream randomize.js). Without it a
// random call is not allowed here.
function extend(at, segment) {
  return at && { key: at.key, path: [...at.path, segment] }
}

function unassignedVariable(name, loc) {
  const message = 'Variable used before assignment'
  // Upstream appends the name only when the diagnostic does not already contain it.
  return new DslError(message.includes(name) ? message : `${message}: '${name}'`, loc, 'S003')
}

function nullOrUndefinedAssignment(name, loc) {
  const message = 'Cannot assign null or undefined'
  // Upstream appends the let name only when the diagnostic does not already contain it.
  return new DslError(message.includes(name) ? message : `${message}: '${name}'`, loc, 'S004')
}

function tupleNumber(value, fromLet) {
  if (!fromLet) return value
  if (!Number.isFinite(value)) return null
  return value
}

// A let whose chain is still compiling is read again here: the port returns
// S005 without overflowing, rather than expanding the chain again.
function recursiveTexture(name, loc) {
  return new DslError(`Recursive texture reference: '${name}'`, loc, 'S005')
}

// `resolving` threads the chain of binding names currently being resolved so a
// cyclic let set (`let a = b`, `let b = a`) fails instead of looping forever,
// as upstream's validator substitution detects the same cycle.
function evaluateValue(value, bindings, oscDepth = 0, resolving = [], at = null, meta = null) {
  if (Array.isArray(value)) {
    if (meta) {
      meta.fromString = false
      meta.fromBareIdent = false
      meta.fromRead3d = false
      meta.fromLet = bindings.letClonedArrays.has(value)
      meta.fromAuthoredNumber = false
    }
    const authoredNumbers = value.kind === 'color' ? null : []
    const preserveIdentifiers = Boolean(meta?.tupleType) && value.kind !== 'color' && value.kind !== 'vector'
    const mapped = value.map((item, index) => {
      // Preserve bound identifiers as authored elements and avoid compiling
      // an effect chain whose value the validator will discard.
      if (preserveIdentifiers && item?.kind === 'identifier' && (bindings.boundOf(item) || bindings.has(item.name))) {
        authoredNumbers.push(false)
        return item.name
      }
      const itemMeta = authoredNumbers
        ? { fromString: false, fromBareIdent: false, fromRead3d: false, fromLet: false, fromAuthoredNumber: false }
        : null
      const evaluated = evaluateValue(item, bindings, oscDepth, resolving, extend(at, pathSegment.component(index)), itemMeta)
      if (authoredNumbers) authoredNumbers.push(itemMeta.fromAuthoredNumber)
      return evaluated
    })
    if (value.kind === 'color') Object.defineProperty(mapped, 'kind', { value: 'color' })
    else Object.defineProperty(mapped, 'authoredNumbers', { value: authoredNumbers })
    return mapped
  }
  if (!value || typeof value !== 'object') {
    if (meta) {
      meta.fromString = typeof value === 'string'
      meta.fromBareIdent = false
      meta.fromRead3d = false
      meta.fromLet = false
      meta.fromAuthoredNumber = typeof value === 'number'
    }
    return value
  }
  if (value.kind === 'surface' || value.kind === 'function') return value
  if (value.kind === 'read3d') {
    if (meta) {
      meta.fromString = false
      meta.fromBareIdent = false
      meta.fromRead3d = true
      // A two-argument `read3d(vol0, geo0)` value node: upstream's validator
      // matches no value branch for a volume or geometry parameter, so the
      // parameter becomes null there.
      meta.read3dHasGeo = value.geo !== undefined
      meta.fromLet = false
      meta.fromAuthoredNumber = false
      meta.valueId = value.valueId
    }
    return value.name
  }
  if (isRandomCall(value)) {
    if (bindings.has(value.name)) throw new DslError(`'${value.name}' is a variable here and cannot be called`, value.loc, 'S012')
    if (!at) throw new DslError(`A random call is not allowed here: ${value.name}()`, value.loc, 'S013')
    if (meta) {
      meta.fromString = false
      meta.fromBareIdent = false
      meta.fromRead3d = false
      meta.fromLet = false
      meta.fromAuthoredNumber = value.name === 'rand' || value.name === 'randInt'
    }
    const ctx = {
      seed: bindings.scopeSeed(),
      key: at.key,
      draw: bindings.draws.draw,
      choicesFor: bindings.choicesFor,
      isShadowed: (name) => bindings.has(name),
      onMeta: (chosenMeta) => {
        if (meta) {
          meta.fromString = Boolean(chosenMeta?.fromString)
          meta.fromBareIdent = Boolean(chosenMeta?.fromBareIdent)
          meta.fromRead3d = Boolean(chosenMeta?.fromRead3d)
          // A picked two-argument read3d(vol0, geo0) is the same value as the
          // direct form, so its volume/geometry null outcome must survive pick().
          meta.read3dHasGeo = Boolean(chosenMeta?.read3dHasGeo)
          // The same holds for a `read()/read3d()` `_id:` the option carries:
          // narrowing it to the direct form's S001 keeps pick() from accepting
          // a value the bare form rejects.
          meta.valueId = chosenMeta?.valueId
          meta.fromLet = Boolean(chosenMeta?.fromLet)
          meta.fromAuthoredNumber = Boolean(chosenMeta?.fromAuthoredNumber)
        }
      },
    }
    return resolveRandomCall(value, ctx, at.path, (item, path, defer = false, itemMeta = null) => {
      const outer = bindings.deferChains
      if (defer) bindings.deferChains = true
      try {
        const effectiveMeta = itemMeta ?? (meta ? { tupleType: meta.tupleType } : null)
        if (effectiveMeta) {
          effectiveMeta.tupleType = meta?.tupleType
          if (value.name === 'pick') effectiveMeta.choices = meta?.choices
        }
        return evaluateValue(item, bindings, oscDepth, resolving, { key: at.key, path }, effectiveMeta)
      } finally {
        bindings.deferChains = outer
      }
    })
  }
  if (value.kind === 'Call') {
    if (value.name === 'osc' && !isOscillatorCall(value, bindings.isLegacy1x)) return unknownValueCall('osc')
    if (VALUE_CALLS.has(value.name)) return compileAutomationCall(value, bindings, oscDepth, resolving, at, meta?.audioInput)
    return unknownValueCall(value.name)
  }
  if (value.kind === 'identifier') {
    // A bare member belongs to its typed slot, even when a let uses the
    // same spelling. This context does not extend to a pick's seed.
    const member = choiceValue(meta?.choices, value.name)
    if (member !== undefined) return meta.tupleType === 'string' ? value.name : member
    // A let's own partial or alias is the one in force where that let was written.
    if (bindings.boundOf(value) || bindings.has(value.name)) {
      const binding = bindings.boundOf(value) ?? bindings.get(value.name)
      if (binding.kind === 'chainLet') {
        if (bindings.deferChains || !bindings.pending) return binding.chain
        if (meta?.tupleType !== 'surface') {
          const fallback = chainAsUnknownValueCall(binding.chain)
          if (fallback) return fallback
        }
        return bindings.compileInlineChain(binding.chain, at, { count: false })
      }
      // A let that holds an effect, passed as a value, compiles as that effect,
      // under the let's key (upstream `let:<name>/<op>@<occurrence>`).
      if (binding.kind === 'partial') {
        const readIdArg = binding.call?.name === 'read'
        if (!bindings.deferChains && !readIdArg && meta?.tupleType !== 'surface') {
          return unknownValueCall(binding.call.name)
        }
        const call = { kind: 'Call', name: value.name, args: [], argMode: null, loc: value.loc }
        bindings.bind(call, binding)
        const chain = { kind: 'Chain', calls: [call], loc: value.loc }
        if (bindings.deferChains) return chain
        if (!bindings.pending) throw new DslError(`Effect partial "${value.name}" cannot be used as a value`, value.loc)
        // A read a let holds is a value on the authority (upstream substitutes
        // the Read node), so its let-authored `_id:` is rejected where the value
        // is used as a surface, volume or geometry parameter, and not consumed
        // as this use's element id. A chain element keeps it (upstream S011).
        const idArg = readIdArg ? findLast(binding.call.args, (arg) => arg.name === '_id' && arg[ID_ORIGIN]) : undefined
        if (idArg) bindings.bind(call, { ...binding, call: { ...binding.call, args: binding.call.args.filter((arg) => !(arg.name === '_id' && arg[ID_ORIGIN])) } })
        const result = bindings.compileInlineChain(chain, at, { count: true })
        if (idArg) Object.defineProperty(result, 'valueId', { value: { value: idArg.value, loc: idArg.loc ?? binding.call.loc } })
        return result
      }
      // An effect alias used as a value stays the effect's bare name.
      if (binding.kind === 'alias') {
        if (meta) {
          meta.fromString = false
          meta.fromBareIdent = false
          meta.fromRead3d = false
          meta.fromLet = false
          meta.fromAuthoredNumber = false
        }
        return binding.name
      }
      // A value binding resolves lazily at its first use. Statement order
      // (upstream 9cc041d0) makes a chain see only lets declared at or before
      // its own index, so a name declared by a later let is pending here and
      // reading it reports S003, as upstream does.
      // An effect a value let chose compiles where it is used, under that
      // place's key, and is not counted as an element (upstream).
      if (binding.resolved && binding.value?.kind === 'Chain') {
        if (bindings.deferChains) return binding.value
        if (meta?.tupleType !== 'surface') {
          const fallback = chainAsUnknownValueCall(binding.value)
          if (fallback) return fallback
        }
        if (bindings.pending) {
          // Its chain reading the let again is a cycle.
          if (binding.evaluating) throw new DslError(`Automation cycle detected: ${value.name} -> ${value.name}`, value.loc, 'S001')
          binding.evaluating = true
          try {
            return bindings.compileInlineChain(binding.value, at, { count: false })
          } finally {
            binding.evaluating = false
          }
        }
      }
      if (binding.resolved) {
        if (meta) {
          meta.fromString = Boolean(binding.fromString)
          meta.fromBareIdent = Boolean(binding.fromBareIdent)
          meta.fromRead3d = Boolean(binding.fromRead3d)
          meta.read3dHasGeo = Boolean(binding.read3dHasGeo)
          meta.fromLet = true
          meta.fromAuthoredNumber = false
          meta.valueId = binding.valueId
        }
        return binding.value
      }
      // An inline chain resolves its arguments afresh, so a let read again
      // while it evaluates is a cycle too; a shadowed earlier binding is distinct.
      if (binding.evaluating) {
        const start = resolving.findIndex((entry) => entry.binding === binding)
        const cycle = start >= 0 ? [...resolving.slice(start).map((entry) => entry.name), value.name] : [value.name, value.name]
        throw new DslError(`Automation cycle detected: ${cycle.join(' -> ')}`, value.loc, 'S001')
      }
      binding.evaluating = true
      const innerMeta = { fromString: false, fromBareIdent: false, fromRead3d: false, fromLet: false, fromAuthoredNumber: false, tupleType: meta?.tupleType }
      try {
        binding.value = evaluateValue(binding.expr, bindings, oscDepth, [...resolving, { name: value.name, binding }], binding.at, innerMeta)
      } finally {
        binding.evaluating = false
      }
      binding.fromString = innerMeta.fromString
      binding.fromBareIdent = innerMeta.fromBareIdent
      binding.fromRead3d = innerMeta.fromRead3d
      binding.read3dHasGeo = innerMeta.read3dHasGeo
      binding.valueId = innerMeta.valueId
      binding.resolved = true
      if (meta) {
        meta.fromString = binding.fromString
        meta.fromBareIdent = binding.fromBareIdent
        meta.fromRead3d = binding.fromRead3d
        meta.read3dHasGeo = Boolean(binding.read3dHasGeo)
        meta.fromLet = true
        meta.fromAuthoredNumber = false
        meta.valueId = binding.valueId
      }
      return binding.value
    }
    if (bindings.pendingNames?.has(value.name)) {
      throw unassignedVariable(value.name, value.loc)
    }
    if (meta) {
      meta.fromString = false
      meta.fromBareIdent = !value.name.includes('.')
      meta.fromRead3d = false
      meta.fromLet = false
      meta.fromAuthoredNumber = false
    }
    return value.name
  }
  if (value.kind === 'vector') {
    const clonedComponents = []
    const components = value.values.map((item, index) => {
      const componentMeta = { fromLet: false }
      const component = evaluateValue(item, bindings, 0, resolving, extend(at, pathSegment.component(index)), componentMeta)
      clonedComponents.push(componentMeta.fromLet)
      return component
    })
    Object.defineProperty(components, 'kind', { value: 'vector' })
    Object.defineProperty(components, 'vectorWidth', { value: value.width })
    Object.defineProperty(components, 'clonedComponents', { value: clonedComponents })
    if (meta) meta.fromLet = bindings.letClonedArrays.has(value)
    return components
  }
  if (value.kind === 'unary') {
    const input = evaluateValue(
      value.argument,
      bindings,
      0,
      resolving,
      value.operator === '-' ? extend(at, pathSegment.operand(0)) : at,
      value.operator === '+' ? meta : null,
    )
    if (value.operator === '+') return input
    if (typeof input !== 'number') throw new DslError("'-' requires a numeric argument", value.loc, 'S012')
    if (meta) {
      meta.fromString = false
      meta.fromBareIdent = false
      meta.fromRead3d = false
      meta.fromLet = false
      meta.fromAuthoredNumber = true
    }
    return -input
  }
  if (value.kind === 'binary') {
    const left = evaluateValue(value.left, bindings, 0, resolving, extend(at, pathSegment.operand(0)))
    const right = evaluateValue(value.right, bindings, 0, resolving, extend(at, pathSegment.operand(1)))
    if (typeof left !== 'number' || typeof right !== 'number') {
      throw new DslError(`'${value.operator}' requires a numeric argument`, value.loc, 'S012')
    }
    if (meta) {
      meta.fromString = false
      meta.fromBareIdent = false
      meta.fromRead3d = false
      meta.fromLet = false
      meta.fromAuthoredNumber = true
    }
    if (value.operator === '+') return left + right
    if (value.operator === '-') return left - right
    if (value.operator === '*') return left * right
    // `%` is the truncating remainder, as JavaScript computes it.
    if (value.operator === '%') return left % right
    return left / right
  }
  // A value let keeps an effect it holds as written until it is used.
  if (value.kind === 'Chain' && bindings.deferChains) return value
  if (value.kind === 'Chain' && meta?.tupleType !== 'surface') {
    const fallback = chainAsUnknownValueCall(value)
    if (fallback) return fallback
  }
  if (value.kind === 'Chain' && bindings.pending) return bindings.compileInlineChain(value, at)
  throw new DslError(`Unsupported DSL value ${value.kind}`, value.loc)
}

// Look through value aliases without evaluating expressions that may compile
// inline chains. evaluateValue handles pending names and cycles at evaluation.
function boundExpression(value, bindings) {
  if (value?.kind !== 'identifier') return value
  const seen = new Set()
  while (value?.kind === 'identifier' && !seen.has(value.name)) {
    seen.add(value.name)
    const binding = bindings.boundOf(value) ?? bindings.get(value.name)
    if (binding?.kind === 'chainLet') return binding.chain
    if (binding?.kind !== 'value') break
    if (binding.resolved && binding.value?.kind === 'Chain') return binding.value
    value = binding.expr
  }
  return value
}

function isNonScalarFallbackValue(resolved, valueMeta) {
  return resolved?.kind === 'color' ||
    resolved?.kind === 'vector' ||
    resolved?.kind === 'surface' ||
    isUnknownValueCall(resolved) ||
    Boolean(valueMeta.fromRead3d) ||
    (typeof resolved === 'string' && !valueMeta.fromString && REFERENCE_NAME.test(resolved))
}

// Each argument draws under its element's key and its canonical parameter name,
// whether it is written by position or by name.
function drawOrigin(call, definition) {
  const arg = findLast(call.args, (item) => item.name === '_drawOp')
  if (!arg || !definition) return null
  const origin = arg.value
  const op = `${definition.namespace}.${definition.func}`
  if (containsRandomDeep(origin)) throw new DslError('A random call cannot set _drawOp: it must be a literal string', call.loc, 'S013')
  if (typeof origin !== 'string') throw new DslError('_drawOp must be a literal string naming a migrated effect op', arg.loc, 'S001')
  if (isMergeOrRenameOrigin(origin, op)) return { origin, split: false }
  if (isValidSplitOrigin(origin, op)) return { origin, split: true }
  throw new DslError(`_drawOp '${origin}' is not a recorded migration origin for '${op}'`, arg.loc, 'S001')
}

function drawOperation(call, definition, bindings) {
  const migration = bindings.isLegacy1x ? null : drawOrigin(call, definition)
  return drawKeyEffectName(migration?.origin ?? `${definition.namespace}.${definition.func}`)
}

function resolveArgs(args, bindings, call, definition, elementKey, migration) {
  let positional = 0
  const diagnosticGroups = []
  const resolvedArgs = args.map((arg) => {
    const diagnosticStart = bindings.diagnostics.length
    const written = arg.name ?? definition?.paramNames[positional++]
    const name = paramAliasOf(definition, written) ?? written
    const choices = parameterChoices(definition?.params[name], bindings)
    const ownChoice = arg.value?.kind === 'identifier' && choiceValue(choices, arg.value.name) !== undefined
    const chain = ownChoice ? arg.value : boundExpression(arg.value, bindings)
    if (definition && chain?.kind === 'Chain' && chain.calls.some(entry =>
      entry.kind !== 'Call' || entry.name === 'read' || entry.name === 'read3d')) {
      throw new DslError(`Chain for argument '${name}' in ${call.name}() may contain only effect calls`, chain.loc, 'S001')
    }
    const op = definition ? `${definition.namespace}.${definition.func}` : null
    const drawParam = migration?.split
      ? drawKeySplitParamName(migration.origin, op, name)
      : op && name ? drawKeyParamName(migration?.origin ?? op, name) : name
    const at = elementKey && drawParam ? { key: joinKey(elementKey, drawParam), path: [] } : null
    if (call.name === 'read' && containsRandomDeep(arg.value)) {
      throw new DslError('A random call cannot choose a surface', call.loc, 'S013')
    }
    const param = definition?.params[name]
    const value = arg.value
    let resolved
    // Set when the non-finite color constructor branch below has already
    // reported S002 and substituted the registered default.
    let colorFallbackApplied = false
    const valueMeta = { fromString: false, fromBareIdent: false, fromRead3d: false, fromLet: false, tupleType: param?.type, choices,
      audioInput: definition?.namespace === 'vj' && param?.ui?.category === 'audio' }
    if (value?.kind === 'identifier' && !value.name.includes('.') &&
        !bindings.boundOf(value) && !bindings.has(value.name) &&
        !STATE_VALUES.has(value.name) && !REFERENCE_NAME.test(value.name) &&
        ['float', 'int', 'bool', 'boolean', 'enum', 'member', 'palette', 'vec2', 'mat3'].includes(param?.type) &&
        !ownChoice && !(Object.hasOwn(param.choices ?? {}, value.name) && param.choices[value.name] !== null)) {
      if (bindings.pendingNames?.has(value.name)) throw unassignedVariable(value.name, value.loc)
      if (choices || param.type !== 'member') {
        throw unknownChoice(choices, name, value.name, value.loc)
      }
      resolved = param.default
    } else {
      resolved = evaluateValue(arg.value, bindings, 0, [], at, valueMeta)
      if (typeof resolved === 'string' && valueMeta.fromBareIdent &&
          !STATE_VALUES.has(resolved) && !REFERENCE_NAME.test(resolved) &&
          ['float', 'int', 'bool', 'boolean', 'enum', 'member', 'palette', 'vec2', 'mat3'].includes(param?.type) &&
          !(Object.hasOwn(param.choices ?? {}, resolved) && param.choices[resolved] !== null)) {
        if (choices || param.type !== 'member') {
          throw unknownChoice(choices, name, resolved, arg.value?.loc ?? arg.loc ?? call.loc)
        }
        resolved = param.default
      }
    }
    const acceptsStateParameter = ['float', 'int', 'bool', 'boolean', 'enum', 'member', 'palette'].includes(param?.type)
    if (acceptsStateParameter && resolved?.kind === 'function') {
      resolved = Object.freeze({ type: 'StateParameter', expression: resolved.expression, callSeed: bindings.scopeSeed() })
    } else if (acceptsStateParameter && valueMeta.fromBareIdent && isParameterStateName(resolved) &&
        (resolved !== 'seed' || param.type === 'int') &&
        !(Object.hasOwn(param.choices ?? {}, resolved) && param.choices[resolved] !== null)) {
      resolved = Object.freeze({
        type: 'StateParameter', name: resolved,
        ...(resolved === 'seed' ? { callSeed: bindings.scopeSeed() } : {}),
      })
    }
    // A read() or read3d() passed as a value is a surface, not a chain element,
    // so its `_id:` is rejected where a surface, volume or geometry parameter
    // takes the value (upstream rejectValueId). Other parameter types keep
    // their fallback behaviour.
    const readValueId = chain?.valueId ?? resolved?.valueId ?? valueMeta.valueId
    const isArrayLiteral = Array.isArray(resolved) && resolved.kind !== 'color' && resolved.kind !== 'vector'
    const isDslArrayLiteral = isArrayLiteral && param !== undefined
    const matchingVector = resolved?.kind === 'vector' && resolved.length === resolved.vectorWidth && (
      (param?.type === 'vec2' && resolved.vectorWidth === 2) ||
      (param?.type === 'vec3' && resolved.vectorWidth === 3) ||
      (param?.type === 'vec4' && resolved.vectorWidth === 4) ||
      (param?.type === 'color' && (resolved.vectorWidth === 3 || resolved.vectorWidth === 4)))
    const clonedComponents = matchingVector ? resolved.clonedComponents : null
    const clonedTuple = matchingVector && (valueMeta.fromLet || clonedComponents?.some(Boolean))
    if (isDslArrayLiteral) {
      // Upstream validator.js handles ArrayLiteral before parameter-type checks
      // without length or type gating: authored Number elements pass through
      // without Number.isFinite checks or identifier substitution, and values
      // cloned through any let binding (value, chain, partial, or part override)
      // normalize non-finite numbers to null and -0 to 0 without S002.
      const authoredNumbers = resolved.authoredNumbers
      resolved = resolved.map((item, index) => {
        if (typeof item === 'number' && (!authoredNumbers || authoredNumbers[index])) {
          return tupleNumber(item, valueMeta.fromLet)
        }
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Array element must be a number for '${name}' in ${call.name}()`,
        }))
        return 0
      })
    } else if (matchingVector && param.type === 'color' &&
        (resolved.vectorWidth !== 4 || param.default?.length !== 4) &&
        resolved.some((item) => typeof item === 'number' && !Number.isFinite(item))) {
      // The pinned authority falls back for these non-finite color constructors.
      bindings.diagnostics.push(Object.freeze({
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${name}' in ${call.name}()`,
      }))
      resolved = param.default
      // The fallback is already reported and already applied, so the color
      // branch below must validate the authored value, not the substituted
      // default: a default that is not a tuple (a color parameter written as a
      // hex string) would otherwise report the same fallback a second time.
      colorFallbackApplied = true
    } else if (matchingVector) {
      resolved = resolved.map((item, index) => {
        if (typeof item === 'number') return tupleNumber(item, valueMeta.fromLet || clonedComponents?.[index])
        if (param.type === 'vec3' && isAutomationValue(item)) return item
        if (param.type === 'vec3' && item === undefined) return param.default?.[index] ?? 0
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Argument out of range for '${name}' in ${call.name}()`,
        }))
        return 0
      })
    }
    if (isDslArrayLiteral) {
      // Already handled by the ArrayLiteral branch above, matching upstream's
      // early continue before parameter-type checks.
    } else if (!bindings.isLegacy1x && isAutomationValue(resolved) && ['color', 'vec2', 'vec3', 'vec4', 'mat3', 'bool', 'boolean'].includes(param?.type)) {
      bindings.diagnostics.push(Object.freeze({
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${name}' in ${call.name}()`,
      }))
      resolved = param.default
    } else if (param?.type === 'float' || param?.type === 'int' || param?.type === 'palette') {
      if (typeof resolved === 'boolean') {
        resolved = resolved ? 1 : 0
      } else if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(
          `String literal not allowed for numeric parameter '${name}' - strings are only valid for type: "string" parameters`,
          arg.value?.loc ?? arg.loc ?? call.loc,
          'S001',
        )
      } else if (typeof resolved === 'string' && resolved.includes('.') &&
          (containsDottedIdentifier(arg.value, resolved, bindings) || containsDottedIdentifier(chain, resolved, bindings))) {
        const enumValue = resolveConditionEnum(resolved.split('.'), bindings)
        if (typeof enumValue === 'number') {
          resolved = enumValue
        } else if (typeof enumValue === 'boolean') {
          resolved = enumValue ? 1 : 0
        } else {
          throw new DslError(`Cannot resolve enum value for '${name}': '${resolved}'`, arg.value?.loc ?? arg.loc ?? call.loc, 'S001')
        }
      } else if (param.default !== undefined && isNonScalarFallbackValue(resolved, valueMeta)) {
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Argument out of range for '${name}' in ${call.name}()`,
        }))
        resolved = param.default
      }
      if (param.type === 'int') {
        if (typeof resolved === 'number') {
          const rawValue = (valueMeta.fromLet || bindings.letClonedArgs.has(arg)) && !Number.isFinite(resolved)
            ? null
            : resolved
          const coerced = coerceDiscreteInt(rawValue, { min: param.min, max: param.max })
          if (!coerced.ok) {
            const detail = coerced.reason === 'non-finite'
              ? `Integer parameter '${name}' in ${call.name}() requires a finite number (got ${rawValue})`
              : `Integer parameter '${name}' in ${call.name}() must round to an exact integer within |value| < ${DISCRETE_INT_LIMIT} (got ${rawValue})`
            throw new DslError(detail, arg.value?.loc ?? arg.loc ?? call.loc, 'S016')
          }
          if (coerced.outOfRange) {
            bindings.diagnostics.push(Object.freeze({
              code: 'S002',
              severity: 'warning',
              message: `Argument out of range for '${name}' in ${call.name}() (got ${coerced.rounded}, clamped to ${coerced.value})`,
            }))
          }
          resolved = coerced.value
        }
      } else {
        const allowNonFinite = param.type === 'float' || param.type === 'palette'
        if (typeof resolved === 'number' && (allowNonFinite || Number.isFinite(resolved))) {
          // A value cloned through a let keeps its sign, including a negative
          // zero (upstream validator clone), so only non-finite values become null.
          if (allowNonFinite && (valueMeta.fromLet || bindings.letClonedArgs.has(arg)) && !Number.isFinite(resolved)) {
            resolved = null
          }
          if (!bindings.isLegacy1x && !Number.isFinite(resolved)) {
            bindings.diagnostics.push(Object.freeze({
              code: 'S002',
              severity: 'warning',
              message: `Argument out of range for '${name}' in ${call.name}() (got ${resolved}, requires a finite number)`,
            }))
            resolved = param.default
          }
          const clamped = typeof param.min === 'number' && resolved < param.min ? param.min
            : typeof param.max === 'number' && resolved > param.max ? param.max : resolved
          if (clamped !== resolved) {
            bindings.diagnostics.push(Object.freeze({
              code: 'S002',
              severity: 'warning',
              message: `Argument out of range for '${name}' in ${call.name}() (got ${resolved}, clamped to ${clamped})`,
            }))
            resolved = clamped
          }
        }
      }
    } else if (param?.type === 'member' || param?.type === 'enum') {
      if (!bindings.isLegacy1x && param.type === 'member' && param.enum && (isUnknownValueCall(resolved) || isAutomationValue(resolved))) {
        throw new DslError(`Invalid enum value for '${name}' in ${call.name}()`, arg.value?.loc ?? arg.loc ?? call.loc, 'S001')
      }
      if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(
          `String literal not allowed for member/enum parameter '${name}'`,
          arg.value?.loc ?? arg.loc ?? call.loc,
          'S001',
        )
      } else if (typeof resolved === 'boolean') {
        resolved = resolved ? 1 : 0
      } else if (typeof resolved === 'number') {
        // A value cloned through a let keeps its sign, including a negative zero.
        if ((valueMeta.fromLet || bindings.letClonedArgs.has(arg)) && !Number.isFinite(resolved)) {
          resolved = null
        }
      } else if (typeof resolved === 'string' && resolved.includes('.') &&
          (containsDottedIdentifier(arg.value, resolved, bindings) || containsDottedIdentifier(chain, resolved, bindings))) {
        const enumValue = resolveConditionEnum(resolved.split('.'), bindings)
        if (typeof enumValue === 'number') {
          resolved = enumValue
        } else if (typeof enumValue === 'boolean') {
          resolved = enumValue ? 1 : 0
        } else {
          resolved = param.default
        }
      } else if (param.default !== undefined && isNonScalarFallbackValue(resolved, valueMeta)) {
        resolved = param.default
      }
    } else if (param?.type === 'string') {
      const errorLoc = arg.value?.loc ?? arg.loc ?? call.loc
      if (valueMeta.fromRead3d) {
        throw new DslError(`String parameter '${name}' requires a quoted string literal, got Read3D`, errorLoc, 'S001')
      } else if (typeof resolved === 'string' && !valueMeta.fromString) {
        if (choices && !REFERENCE_NAME.test(resolved)) {
          const prefix = `${definition.namespace}.${definition.func}.${name}.`
          const member = resolved.startsWith(prefix) ? resolved.slice(prefix.length) : resolved
          if (typeof choiceValue(choices, member) !== 'string') {
            throw unknownChoice(choices, name, resolved, errorLoc, 'S001')
          }
          resolved = member
        }
        if (resolved.includes('.') &&
            (containsDottedIdentifier(arg.value, resolved, bindings) || containsDottedIdentifier(chain, resolved, bindings))) {
          throw new DslError(`String parameter '${name}' requires a quoted string literal, got Member`, errorLoc, 'S001')
        }
        const refKind = REFERENCE_NAME.test(resolved) ? REFERENCE_KINDS.get(resolved.replace(/\d+$/, '')) : null
        if (refKind) {
          throw new DslError(`String parameter '${name}' requires a quoted string literal, got ${refKind}`, errorLoc, 'S001')
        }
        if (param.choices) {
          if (!Object.hasOwn(param.choices, resolved)) {
            throw new DslError(`Invalid choice '${resolved}' for string parameter '${name}'`, errorLoc, 'S001')
          }
        } else {
          throw new DslError(`String parameter '${name}' requires a quoted string literal, got Ident`, errorLoc, 'S001')
        }
      } else if (typeof resolved === 'number') {
        throw new DslError(`String parameter '${name}' requires a quoted string literal, got Number`, errorLoc, 'S001')
      } else if (typeof resolved === 'boolean') {
        throw new DslError(`String parameter '${name}' requires a quoted string literal, got Boolean`, errorLoc, 'S001')
      } else if (resolved?.kind === 'color') {
        throw new DslError(`String parameter '${name}' requires a quoted string literal, got Color`, errorLoc, 'S001')
      } else if (!bindings.isLegacy1x && isAutomationValue(resolved)) {
        throw new DslError(`String parameter '${name}' requires a quoted string literal, got Oscillator`, errorLoc, 'S001')
      } else if (resolved?.kind === 'vector' || isUnknownValueCall(resolved)) {
        throw new DslError(`String parameter '${name}' requires a quoted string literal, got Call`, errorLoc, 'S001')
      } else if (resolved?.kind === 'surface' && (resolved.fromRead || /^o\d+$/.test(resolved.name))) {
        const surfaceKind = resolved.fromRead ? 'Read' : 'OutputRef'
        throw new DslError(`String parameter '${name}' requires a quoted string literal, got ${surfaceKind}`, errorLoc, 'S001')
      }
    } else if (param?.type === 'bool' || param?.type === 'boolean') {
      if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(
          `String literal not allowed for boolean parameter '${name}'`,
          arg.value?.loc ?? arg.loc ?? call.loc,
          'S001',
        )
      } else if (typeof resolved === 'number') {
        resolved = resolved !== 0
      } else if (isNonScalarFallbackValue(resolved, valueMeta) || (typeof resolved === 'string' && resolved.includes('.') &&
          (containsDottedIdentifier(arg.value, resolved, bindings) || containsDottedIdentifier(chain, resolved, bindings)))) {
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Argument out of range for '${name}' in ${call.name}()`,
        }))
        resolved = param.default !== undefined ? Boolean(param.default) : false
      }
    } else if (param?.type === 'color' || param?.type === 'vec4') {
      if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(
          `String literal not allowed for color parameter '${name}'`,
          arg.value?.loc ?? arg.loc ?? call.loc,
          'S001',
        )
      } else if (param.type === 'vec4' && resolved?.kind === 'color' && Array.isArray(resolved) && resolved.length === 3) {
        resolved = [...resolved, 1]
      } else if (typeof resolved === 'string' && valueMeta.fromBareIdent) {
        resolved = param.default
      } else if (!colorFallbackApplied && resolved !== undefined && !isAutomationValue(resolved) && !(
          Array.isArray(resolved) &&
          (resolved.kind !== 'vector' || (
            resolved.length === resolved.vectorWidth &&
            (param.type === 'vec4' ? resolved.vectorWidth === 4 : resolved.vectorWidth === 3 || resolved.vectorWidth === 4))) &&
          (param.type === 'vec4' ? resolved.length === 4 : resolved.length === 3 || resolved.length === 4) &&
          resolved.every((item) => typeof item === 'number' || (clonedTuple && item === null)))) {
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Argument out of range for '${name}' in ${call.name}()`,
        }))
        resolved = param.default
      }
    } else if (param?.type === 'vec3') {
      if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(
          `String literal not allowed for vec3 parameter '${name}'`,
          arg.value?.loc ?? arg.loc ?? call.loc,
          'S001',
        )
      } else if (resolved?.kind === 'color' && Array.isArray(resolved) && resolved.length >= 3) {
        resolved = resolved.slice(0, 3)
      } else if (typeof resolved === 'string' && valueMeta.fromBareIdent) {
        resolved = param.default
      } else if (resolved !== undefined && !isAutomationValue(resolved) && !(
          Array.isArray(resolved) &&
          (resolved.kind !== 'vector' || resolved.vectorWidth === 3) &&
          resolved.length === 3 &&
          resolved.every((item) => typeof item === 'number' || isAutomationValue(item) || (clonedTuple && item === null)))) {
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Argument out of range for '${name}' in ${call.name}()`,
        }))
        resolved = param.default
      }
    } else if (param?.type === 'vec2' || param?.type === 'mat3') {
      const errorLoc = arg.value?.loc ?? arg.loc ?? call.loc
      if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(
          `String literal not allowed for numeric parameter '${name}' - strings are only valid for type: "string" parameters`,
          errorLoc,
          'S001',
        )
      } else if (typeof resolved === 'string' && resolved.includes('.') &&
          (containsDottedIdentifier(arg.value, resolved, bindings) || containsDottedIdentifier(chain, resolved, bindings))) {
        const enumValue = resolveConditionEnum(resolved.split('.'), bindings)
        if (typeof enumValue !== 'number' && typeof enumValue !== 'boolean') {
          throw new DslError(`Cannot resolve enum value for '${name}': '${resolved}'`, errorLoc, 'S001')
        }
      } else if (param.default !== undefined && (
          resolved?.kind === 'color' ||
          (resolved?.kind === 'vector' && (param.type === 'mat3' || resolved.vectorWidth !== 2 || resolved.length !== 2)) ||
          (param.type === 'vec2' && (typeof resolved === 'number' || typeof resolved === 'boolean')) ||
          resolved?.kind === 'surface' ||
          isUnknownValueCall(resolved) ||
          valueMeta.fromRead3d ||
          (typeof resolved === 'string' && !valueMeta.fromString && REFERENCE_NAME.test(resolved)))) {
        bindings.diagnostics.push(Object.freeze({
          code: 'S002',
          severity: 'warning',
          message: `Argument out of range for '${name}' in ${call.name}()`,
        }))
        resolved = param.default
      }
    } else if (param?.type === 'surface') {
      if (readValueId) {
        throw new DslError(VALUE_READ_ID_MESSAGE, readValueId.loc ?? arg.value?.loc ?? call.loc, 'S001')
      }
      if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(
          `String literal not allowed for surface parameter '${name}'`,
          arg.value?.loc ?? arg.loc ?? call.loc,
          'S001',
        )
      } else if (param.default !== undefined && (
          typeof resolved === 'number' ||
          typeof resolved === 'boolean' ||
          resolved?.kind === 'color' ||
          valueMeta.fromRead3d ||
          (typeof resolved === 'string' && resolved !== 'none' && resolved !== 'inputTex' && !/^(s|xyz|vel|rgba|mesh)\d+$/.test(resolved)))) {
        resolved = param.default
      }
    } else if (param?.type === 'volume') {
      const errorLoc = arg.value?.loc ?? arg.loc ?? call.loc
      if (readValueId) {
        throw new DslError(VALUE_READ_ID_MESSAGE, readValueId.loc ?? errorLoc, 'S001')
      }
      if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(`String literal not allowed for volume parameter '${name}'`, errorLoc, 'S001')
      } else if (typeof resolved === 'string' && valueMeta.fromRead3d) {
        if (valueMeta.read3dHasGeo) {
          // Upstream validator: a two-argument read3d(vol0, geo0) matches no
          // value branch for a volume parameter, so the parameter is null.
          resolved = null
        } else if (!/^vol[0-7]$/.test(resolved)) {
          throw new DslError(`Invalid volume reference '${resolved}' in read3d() for '${name}' - expected vol0-vol7`, errorLoc, 'S001')
        }
      } else if (typeof resolved === 'string' && valueMeta.fromBareIdent &&
          !REFERENCE_NAME.test(resolved) && resolved !== 'none' && !/^vol[0-7]$/.test(resolved)) {
        throw new DslError(`Invalid volume reference '${resolved}' for '${name}' - expected vol0-vol7 or none`, errorLoc, 'S001')
      }
    } else if (param?.type === 'geometry') {
      const errorLoc = arg.value?.loc ?? arg.loc ?? call.loc
      if (readValueId) {
        throw new DslError(VALUE_READ_ID_MESSAGE, readValueId.loc ?? errorLoc, 'S001')
      }
      if (typeof resolved === 'string' && valueMeta.fromString) {
        throw new DslError(`String literal not allowed for geometry parameter '${name}'`, errorLoc, 'S001')
      } else if (typeof resolved === 'string' && valueMeta.fromRead3d) {
        if (valueMeta.read3dHasGeo) {
          // Upstream validator: a two-argument read3d(vol0, geo0) matches no
          // value branch for a geometry parameter, so the parameter is null.
          resolved = null
        } else if (!/^geo[0-7]$/.test(resolved)) {
          throw new DslError(`Invalid geometry reference '${resolved}' in read3d() for '${name}' - expected geo0-geo7`, errorLoc, 'S001')
        }
      } else if (typeof resolved === 'string' && valueMeta.fromBareIdent &&
          !REFERENCE_NAME.test(resolved) && resolved !== 'none' && !/^geo[0-7]$/.test(resolved)) {
        throw new DslError(`Invalid geometry reference '${resolved}' for '${name}' - expected geo0-geo7 or none`, errorLoc, 'S001')
      }
    }
    if (!bindings.isLegacy1x && NUMERIC_VECTOR_TYPES.has(param?.type) && Array.isArray(resolved)) {
      // Upstream reports one S002 per null or non-finite component, in order (a
      // cloned let turns non-finite numbers into null), and then falls back to the
      // registered default once for the whole tuple.
      let sawInvalid = false
      for (const item of resolved) {
        if (item === null || (typeof item === 'number' && !Number.isFinite(item))) {
          sawInvalid = true
          bindings.diagnostics.push(Object.freeze({
            code: 'S002',
            severity: 'warning',
            message: `Argument out of range for '${name}' in ${call.name}() (got ${item}, requires a finite number)`,
          }))
        }
      }
      if (sawInvalid) {
        resolved = param.default
      }
    }
    diagnosticGroups.push({ index: definition?.paramNames.indexOf(name) ?? 0, entries: bindings.diagnostics.splice(diagnosticStart) })
    return { ...arg, value: resolved }
  })
  // The authority visits parameters in definition order, including inline chains.
  // Keep that warning order without changing the existing random evaluation order.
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
  constructor(registry, search, draws = drawContext(null)) {
    super()
    this.registry = registry
    this.search = search
    this.diagnostics = []
    this.pending = null
    this.inlineCount = 0
    // The program's draws, and the occurrence counts that name its elements
    // (upstream: `<effect>_<n>` by source order).
    this.draws = draws
    this.occurrences = new Map()
    // The declarations of each let name, counted apart for lets that hold
    // effects and lets that hold values (upstream `let:<name>#k`).
    this.letCounts = { effect: new Map(), value: new Map() }
    // Effects passed as values inside a let that holds an effect: counted once,
    // where the let is written, and not again where the let is called.
    this.letChains = new WeakSet()
    // The chains currently being expanded, innermost last; a frame holds just
    // the chain it expands. A chain that reaches itself again is a recursive
    // texture, reported as S005 rather than expanded again.
    this.expandingChains = []
    // The effect a let holds, for each open chain (#1211: a chain built from a
    // call of a let is a fresh chain each expansion, so chain identity alone
    // does not tell the repeat apart; the held effect does).
    this.expandingBindings = []
    this.letClonedArrays = new WeakSet()
    this.letClonedArgs = new WeakSet()
    this.letElements = new WeakMap()
    this.deferChains = false
    // Key names (upstream: the naming body's _id: values, the ids already
    // claimed and the names already given) and the `_seed:` scopes in force.
    this.bodyIds = new Set()
    this.claimedIds = new Set()
    this.givenNames = new Set()
    this.seedScopes = []
    // The key scope (upstream keyScope): the enclosing `maybe_<n>` blocks and
    // `use@<name>` instances. The parts by name, the parts being expanded, each
    // instance's scope, and the top-level statement being compiled.
    this.keyScope = []
    this.parts = new Map()
    this.partStack = []
    this.partScopes = []
    this.usePath = []
    // Compiled element `_id:` entries (settled at end of compileDsl for S010)
    // and deduplicated `S014` let-name reports.
    this.elementIdRecords = []
    this.reportedLetNames = new Set()
    // The `if` statements of the naming body, numbered from 1, and the
    // control flow the program holds.
    this.ifCount = 0
    this.controlFlow = []
    // The bindings a let's names stand for where the let is written, by node.
    // Each part instance binds in a map of its own, over the enclosing one's,
    // so one instance's bindings never reach another's (upstream substitutes
    // per instance).
    this.boundMaps = [new WeakMap()]
    this.statementIndex = 0
    this.choicesFor = (effectName, paramName, loc) => {
      // A two-part name, `synth.noise`, names its namespace.
      const parts = effectName.split('.')
      const candidates = parts.length === 2 ? [registry.resolve(parts[1], [parts[0]])].filter(Boolean)
        : this.search.map((namespace) => registry.resolve(effectName, [namespace])).filter(Boolean)
      if (candidates.length > 1) {
        throw new DslError(`choices(): effect name '${effectName}' is ambiguous: ${candidates.map((item) => `${item.namespace}.${item.func}`).join(', ')}`, loc, 'S012')
      }
      if (candidates.length === 0) throw new DslError(`choices(): unknown effect '${effectName}'`, loc, 'S012')
      const param = candidates[0].params[paramName]
      if (!param) throw new DslError(`choices(): effect '${effectName}' has no parameter named '${paramName}'`, loc, 'S012')
      const names = param.choices && typeof param.choices === 'object'
        ? Object.keys(param.choices).filter((name) => !name.endsWith(':'))
        : []
      if (names.length === 0) {
        throw new DslError(`choices(): parameter '${paramName}' of '${effectName}' has no choices`, loc, 'S012')
      }
      return names
    }
    // Names of the program's lets that a later statement declares. Reading one
    // before its let reports S003, as upstream's validator does.
    this.pendingNames = null
  }

  // An `_id:` written in a let's value is one id however the let is reached;
  // an element that takes it a second time would share it (upstream S011).
  takeId(arg, loc) {
    const origin = arg[ID_ORIGIN]
    if (!origin) return
    // The report names the label the let wrote, not the use that revisited it
    // (upstream S011 at the original `_id:` value).
    if (origin.taken) throw new DslError(`_id: "${arg.value}" is in a 'let' value used more than once, so its uses would share one id`, origin.loc ?? loc, 'S011')
    origin.taken = true
  }

  idScope() {
    return this.usePath.map((entry) => entry.name).join('/')
  }

  recordElementId(id, step = null) {
    if (id !== undefined) this.elementIdRecords.push({ scope: this.idScope(), id, step })
  }

  // Report S014 for a let's renamed element once per source location and name,
  // matching upstream reportLetName across repeated part instances.
  reportLetName(loc, name, message) {
    if (loc) {
      const report = `${loc.line}:${loc.column}|${name}`
      if (this.reportedLetNames.has(report)) return
      this.reportedLetNames.add(report)
    }
    this.diagnostics.push(Object.freeze({ code: 'S014', severity: 'warning', message }))
  }

  // Settle duplicate `_id:` entries after compilation in first-occurrence
  // `(scope, id)` group order (upstream settleElementIds).
  settleElementIds() {
    const byId = new Map()
    for (const record of this.elementIdRecords) {
      const key = `${record.scope}\u0000${record.id}`
      if (!byId.has(key)) byId.set(key, [])
      byId.get(key).push(record)
    }
    for (const records of byId.values()) {
      const id = records[0].id
      for (let index = 1; index < records.length; index += 1) {
        if (records[index].step) records[index].step.idDuplicate = true
        this.diagnostics.push(Object.freeze({
          code: 'S010',
          severity: 'warning',
          message: `Duplicate _id: "${id}": another element, compiled before this one, keeps it`,
        }))
      }
    }
  }

  // Mark every `_id:` written in a let's value.
  markLetIds(value) {
    if (Array.isArray(value)) return value.forEach((item) => this.markLetIds(item))
    if (!value || typeof value !== 'object') return
    if (value.kind === 'Chain') return value.calls.forEach((call) => this.markLetIds(call.kind === 'Subchain' ? call.body : call))
    if (value.kind === 'Call') {
      for (const arg of value.args) {
        if (arg.name === '_id' && !arg[ID_ORIGIN]) arg[ID_ORIGIN] = { taken: false, loc: arg.value?.loc ?? arg.loc }
        this.markLetIds(arg.value)
      }
    } else if (value.kind === 'binary') { this.markLetIds(value.left); this.markLetIds(value.right) }
    else if (value.kind === 'unary') this.markLetIds(value.argument)
    else if (value.kind === 'vector') this.markLetIds(value.values)
  }

  bind(node, binding) {
    this.boundMaps.at(-1).set(node, binding)
  }

  boundHere(node) {
    return this.boundMaps.at(-1).has(node)
  }

  boundOf(node) {
    if (!node || typeof node !== 'object') return undefined
    for (let index = this.boundMaps.length - 1; index >= 0; index -= 1) {
      if (this.boundMaps[index].has(node)) return this.boundMaps[index].get(node)
    }
    return undefined
  }

  // A key in the current scope.
  scoped(...segments) {
    return joinKey(...this.keyScope, ...segments)
  }

  // The scope of the part instance being compiled, '' outside every part.
  partScope() {
    return this.partScopes.length ? this.partScopes.at(-1) : ''
  }

  // A maybe (upstream maybe_<n>): its probability, drawn at `<scope>/maybe_<n>/p`
  // when random, and its decision at `<scope>/maybe_<n>/decide`. Its body
  // compiles inside its scope either way, so its draws happen; returns the
  // decision.
  withMaybe(node, body) {
    const maybeKey = this.nextOccurrence('maybe')
    const at = { key: this.scoped(maybeKey, 'p'), path: [] }
    const p = containsRandom(node.probability) ? evaluateValue(node.probability, this, 0, [], at) : evaluateValue(node.probability, this)
    if (typeof p !== 'number' || !(p >= 0 && p <= 1)) throw new DslError('maybe(p): the probability must be a number between 0 and 1', node.loc, 'S012')
    const taken = chanceFrom(this.draws.draw(this.scopeSeed(), this.scoped(maybeKey, 'decide')), p)
    this.keyScope.push(maybeKey)
    try {
      body()
    } finally {
      this.keyScope.pop()
    }
    return taken
  }

  // A use of a part (upstream resolvePartTarget and withPart): its key name, its
  // part (named, or drawn by pick() at `<use>/part`), its arguments for the
  // part's lets (drawn at `<use>/arg:<name>`), and the scope, seed and naming
  // body of the instance. `body(part, declare)` compiles the part's items.
  withUse(use, body) {
    const idArg = findLast(use.args, (arg) => arg.name === '_id')
    if (idArg && validId(idArg.value) === undefined) throw new DslError("_id: takes a string literal of letters, digits and '_' that starts with a letter", use.loc, 'S001')
    const useKey = `use@${this.keyNameFor(this.nextOccurrence('use'), idArg?.value)}`
    const part = this.resolvePart(use, useKey)
    let ownSeed = null
    const seedArg = findLast(use.args, (arg) => arg.name === '_seed')
    if (seedArg) {
      if (containsRandomDeep(seedArg.value)) throw new DslError('A random call cannot set _seed: it must be a literal', use.loc, 'S013')
      ownSeed = foldConstant(seedArg.value)
      if (!Number.isInteger(ownSeed) || ownSeed < 0 || ownSeed > 4294967295) throw new DslError('_seed must be a whole number from 0 to 4294967295', use.loc, 'S012')
    }
    const overrides = new Map()
    for (const arg of lastOfEachName(use.args.filter((entry) => !entry.name.startsWith('_')), null)) {
      const at = { key: this.scoped(useKey, `arg:${arg.name}`), path: [] }
      // Evaluated where the use is written, before the part's own lets exist. A
      // name of a let that holds an effect stands for that let, keyed under it.
      const named = arg.value?.kind === 'identifier' ? (this.boundOf(arg.value) ?? this.get(arg.value.name)) : null
      if (named?.kind === 'partial' || named?.kind === 'alias' || named?.kind === 'chainLet') {
        overrides.set(arg.name, { binding: named })
        continue
      }
      const outer = this.deferChains
      this.deferChains = true
      try {
        const valueMeta = { fromString: false, fromBareIdent: false, fromRead3d: false, read3dHasGeo: false, fromLet: false }
        const value = containsRandom(arg.value)
          ? evaluateValue(arg.value, this, 0, [], at, valueMeta)
          : evaluateValue(arg.value, this, 0, [], null, valueMeta)
        if (value?.kind === 'Chain') bindCalls(value, this)
        const expr = typeof value === 'string' && value.includes('.') && !valueMeta.fromString &&
          containsDottedIdentifier(arg.value, value, this)
          ? { kind: 'identifier', name: value, loc: arg.value?.loc }
          : value
        overrides.set(arg.name, { expr, value, fromString: valueMeta.fromString, fromBareIdent: valueMeta.fromBareIdent, fromRead3d: valueMeta.fromRead3d, read3dHasGeo: valueMeta.read3dHasGeo, valueId: valueMeta.valueId })
      } finally {
        this.deferChains = outer
      }
    }
    const saved = {
      keyScope: this.keyScope.splice(0), occurrences: this.occurrences, letCounts: this.letCounts, ifCount: this.ifCount,
      bodyIds: this.bodyIds, claimedIds: this.claimedIds, givenNames: this.givenNames,
    }
    if (ownSeed !== null) {
      this.keyScope.push(`part:${part.name}`)
      this.seedScopes.push(ownSeed)
    } else this.keyScope.push(...saved.keyScope, useKey)
    this.partScopes.push(this.keyScope.join('/'))
    this.occurrences = new Map()
    this.letCounts = { effect: new Map(), value: new Map() }
    // A part body numbers its `if` statements from 1 in each instance.
    this.ifCount = 0
    this.bodyIds = new Set()
    collectIds(part.body.map((item) => (item.kind === 'Binding' ? item.value : item.kind === 'ChainTail' ? { kind: 'Chain', calls: item.calls } : item)), this.bodyIds)
    this.claimedIds = new Set()
    this.givenNames = new Set()
    const shadowed = new Map()
    for (const item of part.body) {
      if (item.kind === 'Binding' && !shadowed.has(item.name)) shadowed.set(item.name, this.has(item.name) ? { value: this.get(item.name) } : null)
    }
    this.partStack.push(part.name)
    this.usePath.push({ name: useKey.slice('use@'.length), hasId: idArg !== undefined })
    this.boundMaps.push(new WeakMap())
    try {
      body(part, (item) => {
        // A part's let, replaced by the use's argument for it or not. A replaced
        // let is still declared and drawn; the argument takes its place.
        declareBinding(item, this)
        if (overrides.has(item.name)) {
          const override = overrides.get(item.name)
          if (override.binding) this.set(item.name, override.binding)
          else if (override.value?.kind === 'Chain') {
            const letKey = this.get(item.name).letKey ?? this.letKey(item.name, 'effect')
            const chain = prepareEffectChain(override.value, this, letKey, { countBody: false })
            const call = singleEffect(chain)
            const held = call && this.boundOf(call)
            const mark = call && this.letElements.get(call)
            if (held?.kind === 'partial') {
              const merged = mergePartial(held.call, call)
              markLetClonedArrays(merged, this)
              this.set(item.name, { ...held, call: merged })
            } else if (mark) {
              const effect = held?.kind === 'alias' ? { ...call, name: held.name } : call
              markLetClonedArrays(effect, this)
              this.set(item.name, { kind: 'partial', call: effect, ...mark })
            } else this.set(item.name, { kind: 'chainLet', chain, letKey })
          } else {
            markLetClonedArrays(override.value, this)
            this.set(item.name, { kind: 'value', expr: override.expr, resolved: true, value: override.value, fromString: override.fromString, fromBareIdent: override.fromBareIdent, fromRead3d: override.fromRead3d, read3dHasGeo: override.read3dHasGeo, valueId: override.valueId, at: null })
          }
        }
      })
    } finally {
      this.partStack.pop()
      this.usePath.pop()
      this.boundMaps.pop()
      for (const [name, previous] of shadowed) {
        if (previous) this.set(name, previous.value)
        else this.delete(name)
      }
      this.partScopes.pop()
      if (ownSeed !== null) this.seedScopes.pop()
      this.keyScope.splice(0, this.keyScope.length, ...saved.keyScope)
      Object.assign(this, { occurrences: saved.occurrences, letCounts: saved.letCounts, ifCount: saved.ifCount, bodyIds: saved.bodyIds, claimedIds: saved.claimedIds, givenNames: saved.givenNames })
    }
  }

  resolvePart(use, useKey) {
    const argNames = use.args.map((arg) => arg.name).filter((name) => !name.startsWith('_'))
    const lookUp = (name) => {
      const part = this.parts.get(name)
      if (!part) throw new DslError(`No part named '${name}'. Parts: ${[...this.parts.keys()].join(', ') || 'none'}`, use.loc, 'S012')
      if ((part.planIndex ?? 0) > this.statementIndex) throw new DslError(`part '${name}' is used before it is declared`, use.loc, 'S012')
      const lets = new Set(part.body.filter((item) => item.kind === 'Binding').map((item) => item.name))
      for (const argName of argNames) if (!lets.has(argName)) throw new DslError(`part '${name}' has no let '${argName}'`, use.loc, 'S012')
      return part
    }
    let target = use.target
    if (isRandomCall(target)) {
      if (target.name !== 'pick') throw new DslError('use() takes a part name, or pick() of part names', use.loc, 'S012')
      if (this.has(target.name)) throw new DslError(`'${target.name}' is a variable here and cannot be called`, target.loc, 'S012')
      for (const arg of target.args) {
        if (arg.name !== null) {
          if (arg.name !== 'seed') throw new DslError(`pick() has no argument '${arg.name}'`, target.loc, 'S012')
          continue
        }
        if (arg.value?.kind !== 'identifier') throw new DslError('use(pick(...)) takes part names', use.loc, 'S012')
        lookUp(arg.value.name)
      }
      const ctx = { seed: this.scopeSeed(), key: this.scoped(useKey, 'part'), draw: this.draws.draw, choicesFor: this.choicesFor, isShadowed: (name) => this.has(name) }
      target = { kind: 'identifier', name: resolveRandomCall(target, ctx, [], (item) => item.name) }
    }
    if (target?.kind !== 'identifier') throw new DslError('use() takes a part name, or pick() of part names', use.loc, 'S012')
    const part = lookUp(target.name)
    if (this.partStack.includes(part.name)) throw new DslError(`part nesting is circular: ${[...this.partStack, part.name].join(' -> ')}`, use.loc, 'S012')
    return part
  }

  // The seed draws use here: the innermost `_seed:` scope's, else the program's.
  scopeSeed() {
    return this.seedScopes.length ? this.seedScopes.at(-1) : this.draws.seed
  }

  // Upstream's key name: an element's `_id:` unless an earlier element took it,
  // else its occurrence name, with `'` added while it is another element's
  // `_id:` in the body or a name already given.
  keyNameFor(occurrence, id) {
    if (id !== undefined && !this.claimedIds.has(id)) {
      this.claimedIds.add(id)
      this.givenNames.add(id)
      return id
    }
    let name = occurrence
    while (this.bodyIds.has(name) || this.givenNames.has(name)) name += "'"
    this.givenNames.add(name)
    if (name !== occurrence) {
      this.diagnostics.push(Object.freeze({
        code: 'S014',
        severity: 'warning',
        message: `'${occurrence}' is another element's _id:, so this element draws as '${name}'`,
      }))
    }
    return name
  }

  nextOccurrence(func) {
    const n = (this.occurrences.get(func) ?? 0) + 1
    this.occurrences.set(func, n)
    return `${func}_${n}`
  }

  letKey(name, kind) {
    // Counted in each key scope apart (upstream letKeyOf).
    const counted = `${this.keyScope.join('/')}|${name}`
    const k = (this.letCounts[kind].get(counted) ?? 0) + 1
    this.letCounts[kind].set(counted, k)
    return this.scoped(k === 1 ? `let:${name}` : `let:${name}#${k}`)
  }

  // An effect passed as a value draws under the value's key: `<key>/e:<op>/...`.
  compileInlineChain(chain, at, { count = !this.letChains.has(chain) } = {}) {
    // A chain reached again while it is still open is a recursive texture: the
    // port returns S005 here, without overflowing. Chain identity, not a head
    // name, tells a repeat apart: `subdivide(colorTex: subdivide(...))` nests
    // fresh chains of one built-in name, and a chain that has finished expanding
    // is not open any more. The error names the saved binding the chain reads,
    // not the built-in it happens to start with.
    if (this.expandingChains.some((frame) => frame.chain === chain)) {
      const saved = this.savedBindingIn([chain]) ?? this.savedBindingIn(this.expandingChains.map((frame) => frame.chain).reverse())
      throw recursiveTexture(saved ?? 'texture', chain.loc)
    }
    // A let of a call (`let c = a()`, `let a = blendMode(blendTex: c)`) expands
    // to a chain built fresh from its held call each time it is read as a
    // texture, so an alias cycle through it never repeats a chain node. The
    // held effect is the same object on every expansion, and is what tells the
    // repeat apart here (#1211), as upstream's substitution does.
    const head = chain.calls[0]
    const held = head?.kind === 'Call' ? this.boundOf(head) : null
    if (held?.kind === 'partial' && this.expandingBindings.includes(held)) {
      throw recursiveTexture(head.name, chain.loc)
    }
    this.expandingChains.push({ chain })
    this.expandingBindings.push(held)
    try {
      return this.inlineChain(chain, at, count)
    } finally {
      this.expandingChains.pop()
      this.expandingBindings.pop()
    }
  }

  // The saved binding a cycle reads: the first call in these chains whose name
  // is a let in scope, the repeated chain before the open chains, innermost
  // first.
  savedBindingIn(chains) {
    for (const chain of chains) {
      for (const call of chain.calls) {
        if (call?.kind === 'Call' && this.has(call.name)) return call.name
      }
    }
    return null
  }

  inlineChain(chain, at, count) {
    const keyBase = at ? joinKey(at.key, ...at.path) : null
    const compiled = compileChain(chain, this, { inline: true, keyBase, count })
    const surface = `inline:${this.inlineCount++}`
    this.pending.push(Object.freeze({ surface, chain: compiled }))
    const result = { kind: 'surface', name: surface, loc: chain.loc }
    if (compiled.steps.length === 1 && compiled.steps[0].kind === 'read') {
      Object.defineProperty(result, 'fromRead', { value: true })
    }
    return result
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
  if (!writtenMixed && positional.length && stored.args.some(arg => arg.name !== null && !['_id', '_skip', '_seed', '_drawOp'].includes(arg.name))) {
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

// A saved call of a let (`let c = a()`) keeps the stamp of the call it was
// saved from, so every copy of it draws the one draw `c` stamped. A use of it
// as a texture, after the callee's name was rebound, draws the rebinding under
// the let it was saved in, reusing that stamp rather than taking a new
// occurrence: `let:c/<op>@a_1/seed/inherit`.
function savedTextureStamp(binding, op) {
  const ownName = binding.unresolved?.occurrence
  if (!op || !ownName) return null
  const element = `${op}@${ownName}`
  const letKey = binding.unresolved.letKey
  return { element, op, ownName, letKey, key: joinKey(letKey, element),
    ownNames: new Set([ownName]), unresolved: { ...binding.unresolved } }
}

// The single resolution of a saved call used as a texture, whether written as
// `c` or called as `c()`: its callee is looked up where the saved call is
// used. A callee now bound bare (`let a = noise`) or as a partial
// (`let a = noise()`) resolves the saved call against it, keeping the options
// saved with the call and the stamp of its declaration. Null when the callee
// is not a bare alias or a partial, so the call stays as saved.
function resolveSavedTexture(binding, bindings) {
  if (binding?.kind !== 'partial') return null
  const name = binding.call?.name
  const callee = name ? bindings.get(name) : null
  if (!callee || callee === binding) return null
  if (callee.kind === 'alias') {
    const call = { ...binding.call, name: callee.name }
    const definition = bindings.registry.resolve(call.name, call.namespace ? [call.namespace] : bindings.search)
    const stamped = savedTextureStamp(binding, definition ? drawOperation(call, definition, bindings) : null)
    return stamped ? { ...binding, call, ...stamped } : null
  }
  if (callee.kind === 'partial') {
    // A partial draws under its own element and let key, with the options the
    // saved call wrote merged over the partial's (`let a = noise()` keeps its
    // own occurrence, `noise_3`, and its own key).
    const call = mergePartial(callee.call, binding.call)
    // A callee that leads back to the saved binding leaves its original call in place.
    if (bindings.get(call.name) === binding) return null
    return { ...binding, ...callee, call, unresolved: callee.unresolved ?? null }
  }
  return null
}

function effectArguments(call, definition, bindings) {
  let args = call.args
  const copyArg = (arg, patch) => {
    const next = { ...arg, ...patch }
    if (bindings.letClonedArgs.has(arg)) bindings.letClonedArgs.add(next)
    return next
  }
  if (call.argMode === 'mixed') {
    const positional = args.filter((arg) => arg.name === null)
    const named = args.filter((arg) => arg.name !== null)
    const canonicalOf = (arg) => paramAliasOf(definition, arg.name) ?? arg.name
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
        bound.push(copyArg(splatArg, { name: paramName, value: splatValues[paramName] }))
      } else if (posCursor < positional.length) {
        bound.push(copyArg(positional[posCursor++], { name: paramName }))
      }
    }
    if (posCursor < positional.length) {
      throw new DslError(
        `Too many positional arguments for ${call.name}(): '${call.name}' takes ${definition.paramNames.length}`,
        positional[posCursor].loc ?? call.loc,
        'S009',
      )
    }
    bound.push(...extraNamed)
    return bound
  }
  const positional = args.filter(arg => arg.name === null)
  if (positional.length > definition.paramNames.length) {
    throw new DslError(
      `Too many positional arguments for ${call.name}(): '${call.name}' takes ${definition.paramNames.length}`,
      positional[definition.paramNames.length].loc ?? call.loc,
      'S009',
    )
  }
  const r = definition.paramNames.indexOf('r')
  if (r >= 0 && r < positional.length && r < (call.colorSplatLimit ?? Infinity) &&
      definition.params.r.type !== 'color' && definition.paramNames[r + 1] === 'g' && definition.paramNames[r + 2] === 'b') {
    const arg = positional[r]
    const color = boundExpression(arg.value, bindings)
    if (color?.kind === 'color') {
      // A hex colour stands in three indexed slots. Positionals at the g
      // and b indexes are ignored; a fourth positional keeps its own index.
      positional.splice(r, 3, ...color.slice(0, 3).map(value => copyArg(arg, { value })))
      if (call.argMode !== 'merged') return positional
    }
  }
  if (call.argMode === 'merged') {
    // Discard overridden values before resolving them or compiling inline chains.
    const named = args.filter(arg => arg.name !== null)
    const overridden = new Set(named.map(arg => paramAliasOf(definition, arg.name) ?? arg.name))
    return positional.map((arg, index) => copyArg(arg, { name: definition.paramNames[index] }))
      .filter(arg => !overridden.has(arg.name)).concat(named)
  }
  return args
}

// Names a volume, geometry or surface target may never take: `Object.prototype`'s
// own members are inherited by every plain object, and `kind` is the runtime's own
// step discriminator. Binding either names an existing property instead of a
// stored surface, and read3d() then fails late with a non-DSL Error.
const RESERVED_TARGET_NAMES = new Set(['kind'])

// One target name, or null when the argument is not a target at all. `none` stores
// nothing but is a valid slot (compiler messages: `expected vol0-vol7 or none`);
// volN/geoN (0..7), named surfaces and let-named identifiers name real surfaces.
function volumeTargetName(value) {
  if (value?.kind === 'surface') return value.name
  if (value?.kind !== 'identifier') return null
  const { name } = value
  if (name === 'none' || /^(vol|geo)[0-7]$/.test(name)) return name
  // A reference outside vol0-vol7/geo0-geo7 (vol8) is malformed, not a target.
  if (REFERENCE_NAME.test(name)) return null
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return null
  if (RESERVED_TARGET_NAMES.has(name) || Object.hasOwn(Object.prototype, name)) return null
  return name
}

// `read3d(vol, geo)` and `write3d(vol, geo)` take two positional references:
// identifiers such as vol0 and geo0, or surface references (upstream parseWriteCall
// and the validator's Read3D handling). A rejected identifier is reported here so
// it becomes a DSL diagnostic instead of an inherited-key binding.
function volumeReferences(call) {
  if (call.argMode !== 'positional' || call.args.length !== 2) return null
  const names = call.args.map(({ value }) => {
    const name = volumeTargetName(value)
    if (name === null && value?.kind === 'identifier') {
      throw new DslError(`Expected surface reference - '${value.name}' is not a volume or geometry target`, value.loc ?? call.loc, 'S001')
    }
    return name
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

function singleEffect(chain) {
  if (chain?.kind !== 'Chain' || chain.calls.length !== 1) return null
  const [call] = chain.calls
  return call.kind === 'Call' ? call : null
}

// Compiles one chain. A statement chain that begins with a generator must end with
// write(oN). A chain argument (`inline`) needs no write(): its last image is the
// argument's surface.
function compileChain(chain, bindings, { inline = false, keyBase = null, count = true } = {}) {
  const { registry, search } = bindings
  const splitOrigins = new Map()
  const steps = []
  let hasInput = false
  let hasImage = false
  let hasVolume = false
  let startsWithGenerator = false
  let openLoop = null
  // A subchain block emits its argument warnings and contributes its body calls
  // in place. Upstream's validator wraps them in `_subchain_begin`/`_subchain_end`
  // markers, which its expander passes through without a render pass.
  const calls = chain.calls
  // One element of the chain. A use, subchain or maybe tail feeds its own elements
  // through this in place, as upstream expands them.
  // An element starts the chain when the chain has no element yet, whether
  // it is written first or comes first from a use or a maybe (upstream reads
  // whether the chain has an input).
  const atStart = () => steps.length === 0 && !hasInput
  const processCall = (call, index) => {
    if (call.kind === 'Subchain') {
      if (call.diagnostics) bindings.diagnostics.push(...call.diagnostics)
      call.body.forEach((entry, offset) => processCall(entry, index + offset))
      return
    }
    if (call.kind === 'Use') return expandUse(call, index)
    if (call.kind === 'MaybeTail') return expandMaybeTail(call, index)
    const start = atStart()
    const letElement = bindings.letElements.get(call)
    // A saved call of a let (`let c = a()`) used as a chain argument, directly
    // or called, is looked up where it is used: the name it saved may have
    // been rebound since. This one step resolves it, so a direct `c` and a
    // `c()` draw the same element. A statement element keeps the call it
    // saved, so `c().write(o0)` stays an unknown effect.
    const read = bindings.boundOf(call) ?? bindings.get(call.name)
    const binding = (inline ? resolveSavedTexture(read, bindings) : null) ?? read
    const chosen = binding?.kind === 'value' && binding.resolved ? singleEffect(binding.value) : null
    if (chosen) call = mergePartial(chosen, call)
    const partial = chosen ? bindings.boundOf(chosen) : binding
    let heldKey = null
    let heldBody = null
    let target = partial
    // An alias names an effect; its target name resolves where it is called, so
    // a let that later makes that name a partial is followed (upstream
    // substitutes the alias's name).
    // Upstream follows it for an effect passed as a value; a statement element
    // calls the alias's effect itself.
    // The number of hops is the length of the let chain itself, so the walk is
    // bounded by the bindings it has already visited, not by a fixed count. A
    // chain that reaches back to a binding it came from stops there instead of
    // resolving forever.
    const aliasSeen = new Set()
    while (target?.kind === 'alias' && !aliasSeen.has(target)) {
      aliasSeen.add(target)
      call = { ...call, name: target.name }
      const next = inline ? bindings.get(target.name) : null
      target = next && next !== target ? next : null
    }
    if (partial?.kind === 'alias' && target?.kind !== 'partial') {
      // The alias's target is the effect itself.
    } else if (target?.kind === 'value' && target.value?.kind !== 'Chain' &&
        (call.name === 'read' || call.name === 'read3d' ||
          registry.resolve(call.name, call.namespace ? [call.namespace] : search))) {
      // Value bindings share a name with effects or built-in reads only in
      // value positions; calling that name still resolves the effect or read,
      // while a resolved multi-step chain value stays non-callable.
    } else if (target?.kind === 'chainLet' &&
        (call.name === 'read' || call.name === 'read3d' ||
          registry.resolve(call.name, call.namespace ? [call.namespace] : search))) {
      // A chain let's name that an effect also has still calls the effect:
      // `let solid = noise().noise()` leaves `solid()` as builtin solid, since
      // a chain is not callable. A name no effect has stays S001.
    } else if (target) {
      const partial = target
      if (partial.kind !== 'partial') throw new DslError(`Binding "${call.name}" is not callable`, call.loc, 'S001')
      // An `_id:` written where the let is called names the element at this
      // use, with `'` added while it is one of the let's own names (upstream).
      // An id an earlier element claimed falls back to the let's name, and one
      // written inside another let's value is the let's (upstream letKeyName).
      const writtenSiteId = validId(findLast(call.args, (arg) => arg.name === '_id')?.value)
      const siteId = count ? writtenSiteId : undefined
      call = mergePartial(partial.call, call)
      // An element held by a let draws under the let's key and the name the let
      // gave it.
      heldKey = partial.key
      heldBody = partial.body
      if (siteId !== undefined && partial.letKey && !bindings.claimedIds.has(siteId)) {
        bindings.claimedIds.add(siteId)
        let name = siteId
        while (partial.ownNames.has(name)) name += "'"
        if (name !== siteId) {
          bindings.reportLetName(call.loc, name, `'${siteId}' is the let's own name for an element, so this element draws as '${name}'`)
        }
        heldKey = joinKey(partial.letKey, `${partial.op}@${name}`)
      }
    }
    if (letElement) {
      heldKey = letElement.key
      heldBody = letElement.body
    }
    // A let used by a different part instance draws under that instance.
    const partScope = bindings.partScope()
    if (heldKey && partScope && heldBody !== partScope) heldKey = joinKey(partScope, 'outer', heldKey)
    const isRead = call.name === 'read' || call.name === 'read3d'
    const metadata = {}
    const parameters = call.args.filter(arg => {
      if (arg.name === '_id') {
        // The last `_id:` is the element's; it must be an identifier string (upstream S001).
        if (arg !== findLast(call.args, (other) => other.name === '_id')) return false
        if (validId(arg.value) === undefined) throw new DslError("_id: takes a string literal of letters, digits and '_' that starts with a letter", call.loc, 'S001')
        bindings.takeId(arg, call.loc)
        // An id inside a part names one element per instance only when every
        // enclosing use has an id of its own (upstream S001); read and write
        // elements are not checked.
        if (!['read', 'read3d', 'write', 'write3d'].includes(call.name) && bindings.usePath.some((entry) => !entry.hasId)) {
          throw new DslError(`an _id: inside a part needs an _id: on every use of that part: '${call.name}'`, call.loc, 'S001')
        }
        metadata._id = arg.value
        return false
      }
      // `_seed: <n>` gives the element's draws the seed n (upstream scopes).
      // Only the last `_seed:` is read, as upstream's keywords keep one, and
      // constant arithmetic folds first.
      if (arg.name === '_seed') {
        if (arg !== findLast(call.args, (other) => other.name === '_seed')) return false
        if (containsRandomDeep(arg.value)) throw new DslError('A random call cannot set _seed: it must be a literal', call.loc, 'S013')
        const seed = foldConstant(arg.value)
        if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
          throw new DslError('_seed must be a whole number from 0 to 4294967295', call.loc, 'S012')
        }
        metadata._seed = seed === 0 ? 0 : seed
        return false
      }
      // The upstream expander binds built-in reads before it checks effect
      // skipping. Its read steps retain the flag and still fetch the texture.
      if (isRead && arg.name === '_skip') {
        if (arg.value === true) metadata._skip = true
        else delete metadata._skip
        return false
      }
      if (!isRead && arg.name === '_skip') {
        if (arg !== findLast(call.args, (other) => other.name === '_skip')) return false
        if (containsRandomDeep(arg.value)) throw new DslError('A random call cannot set _skip', call.loc, 'S013')
        if (arg.value === true) metadata._skip = true
        else delete metadata._skip
        return false
      }
      return true
    })
    const namespaces = call.namespace ? [call.namespace] : search
    const definition = registry.resolve(call.name, namespaces)
    const migration = bindings.isLegacy1x ? null : drawOrigin(call, definition)
    const parent = migration?.split ? splitOrigins.get(migration.origin) : null
    if (migration) metadata._drawOp = migration.origin
    if (migration || parameters.length !== call.args.length) {
      call = { ...call, args: migration ? parameters.filter((arg) => arg.name !== '_drawOp') : parameters }
    }
    if (definition?.paramAliases) {
      const suppliedNames = new Set(call.args.filter((arg) => arg.name !== null).map((arg) => arg.name))
      for (const oldName of Object.keys(definition.paramAliases)) {
        // Only a usable (non-empty string) target names a rename; see paramAliasOf.
        const newName = paramAliasOf(definition, oldName)
        if (newName === null || oldName === newName) continue
        if (suppliedNames.has(oldName)) {
          bindings.diagnostics.push(Object.freeze({
            code: 'S007',
            severity: 'warning',
            message: `param '${oldName}' is deprecated, use '${newName}' instead. Aliases will be removed on ${ALIAS_EOL_DATE}.`,
          }))
        }
      }
    }
    const rawArgs = definition ? effectArguments(call, definition, bindings) : call.args
    // The element's key for its draws (upstream validator): its occurrence name
    // at the top level, under its let, or under the value it is passed as. The
    // occurrence is counted before the element's arguments, so an element
    // passed as a value counts after the element that takes it.
    let elementKey = parent?.elementKey ?? null
    if (!parent && definition && !['read', 'write', 'write3d'].includes(call.name) && !(start && call.name === 'read3d' && read3dReferences(call))) {
      const op = drawKeyEffectName(migration?.origin ?? `${definition.namespace}.${definition.func}`)
      const drawFunc = op.includes('.') ? op.split('.').at(-1) : op
      // Calling a let's chosen effect does not take a numbered occurrence.
      let keyName = chosen ? call.name : null
      if (!heldKey && !chosen && count) keyName = bindings.keyNameFor(bindings.nextOccurrence(drawFunc), metadata._id)
      // An element with its own `_seed:` restarts its keys at itself.
      if (metadata._seed !== undefined) elementKey = op
      else if (heldKey) elementKey = heldKey
      else elementKey = inline && keyBase !== null ? joinKey(keyBase, `e:${op}`) : bindings.scoped(`${op}@${keyName}`)
    }
    const localSeed = parent ? parent.seed : metadata._seed
    const ownSeed = elementKey !== null && localSeed !== undefined
    if (ownSeed) bindings.seedScopes.push(localSeed)
    if (migration && !migration.split) splitOrigins.set(migration.origin, { elementKey, seed: bindings.scopeSeed() })
    // Chain arguments compile while the arguments resolve; they belong to this call.
    const outerPending = bindings.pending
    bindings.pending = []
    let args
    let inlineChains
    try {
      args = resolveArgs(resolveCallParamAliases(lastOfEachName(rawArgs), definition), bindings, call, definition, elementKey, migration)
    } catch (error) {
      if (ownSeed) bindings.seedScopes.pop()
      throw error
    } finally {
      inlineChains = bindings.pending
      bindings.pending = outerPending
    }
    if (call.name === 'read') {
      if (!start || args.length !== 1 || args[0].value?.kind !== 'surface') throw new DslError('read(surface) must begin a chain', call.loc, 'S001')
      const step = { kind: 'read', ...metadata, surface: args[0].value.name, loc: call.loc }
      bindings.recordElementId(metadata._id, step)
      steps.push(step)
      hasInput = true
      hasImage = true
      return
    }
    if (call.name === 'write') {
      if (openLoop) throw new DslError('loopBegin must be closed by loopEnd before write', call.loc)
      if (!hasImage || args.length !== 1 || args[0].value?.kind !== 'surface') throw new DslError('write(surface) requires a current image', call.loc)
      const step = { kind: 'write', ...metadata, surface: args[0].value.name, loc: call.loc }
      bindings.recordElementId(metadata._id, step)
      steps.push(step)
      return
    }
    // Built-in volume I/O (upstream `_write3d` and `_read3d`). write3d stores the
    // current volume and geometry under the two names and passes the chain through;
    // read3d starts a chain from them. A mid-chain read3d() is not a starter, so it
    // fails below as an unknown effect, as a one-argument read3d() at a chain start
    // does.
    if (call.name === 'write3d') {
      // Upstream's lexer reserves write3d, so it cannot start a chain.
      if (start) throw new DslError('Expected effect or IO function name', call.loc)
      if (openLoop) throw new DslError('loopBegin must be closed by loopEnd before write', call.loc)
      const references = volumeReferences(call)
      if (!references) throw new DslError('Expected surface reference', call.loc)
      const step = { kind: 'write3d', ...metadata, volume: references[0], geometry: references[1], loc: call.loc }
      bindings.recordElementId(metadata._id, step)
      steps.push(step)
      return
    }
    if (start && call.name === 'read3d' && read3dReferences(call)) {
      const [volume, geometry] = read3dReferences(call)
      const step = { kind: 'read3d', ...metadata, volume, geometry, loc: call.loc }
      bindings.recordElementId(metadata._id, step)
      steps.push(step)
      hasInput = true
      hasVolume = true
      return
    }
    if (!definition) throw new DslError(`Unknown effect "${call.name}" in search namespaces ${namespaces.join(', ')}`, call.loc, 'S001')
    const skipped = metadata._skip === true
    const starterEffect = isStarterDefinition(definition)
    let isInlineStarter = false
    if (definition.domain === 'volume-generator') {
      if (!start) {
        if (bindings.isLegacy1x && !(definition.iterated && hasVolume)) {
          throw new DslError(`Generator ${definition.id} must begin a chain`, call.loc, 'S005')
        }
        if (!bindings.isLegacy1x) isInlineStarter = true
      }
      if (start) startsWithGenerator = true
      // A skipped inline starter never runs (upstream), so the chain keeps the
      // image and volume it arrived with instead of starting a fresh chain.
      if (!isInlineStarter || !skipped) {
        hasInput = true
        hasVolume = true
        if (isInlineStarter) hasImage = false
      }
    } else if (definition.domain === 'volume-filter') {
      if (!skipped) {
        if (!hasVolume) throw new DslError(`volume filter ${definition.id} requires a volume input`, call.loc)
        hasInput = true
      } else if (!hasInput) {
        throw new DslError(`volume filter ${definition.id} requires a volume input`, call.loc, 'S005')
      }
    } else if (definition.domain === 'volume-renderer') {
      if (!skipped) {
        if (!hasVolume) throw new DslError(`volume renderer ${definition.id} requires a volume input`, call.loc)
        hasInput = true
        hasImage = true
      } else if (!hasInput) {
        throw new DslError(`volume renderer ${definition.id} requires a volume input`, call.loc, 'S005')
      }
    } else if (definition.domain === 'loop-begin') {
      if (!skipped ? !hasImage : !hasInput) throw new DslError(`${definition.id} requires a current image`, call.loc, skipped ? 'S005' : null)
      if (openLoop) throw new DslError('nested loopBegin regions are not supported', call.loc)
      openLoop = call.loc
    } else if (definition.domain === 'loop-end') {
      if (!openLoop) throw new DslError('loopEnd has no matching loopBegin', call.loc)
      if (!skipped ? !hasImage : !hasInput) throw new DslError(`${definition.id} requires a current image`, call.loc, skipped ? 'S005' : null)
      openLoop = null
    } else if (definition.kind === 'generator' || starterEffect) {
      if (!start) {
        if (bindings.isLegacy1x) {
          throw new DslError(`Generator ${definition.id} must begin a chain`, call.loc, 'S005')
        }
        isInlineStarter = true
      } else {
        startsWithGenerator = true
      }
      if (!isInlineStarter || !skipped) {
        hasInput = true
        hasImage = true
        if (isInlineStarter) hasVolume = false
      }
    } else if (!hasImage) {
      const requiresInputTex = definition.passes.some((pass) => Object.values(pass.inputs ?? {}).includes('inputTex'))
      if (requiresInputTex) {
        if (!skipped || !hasInput) {
          throw new DslError(`${definition.kind} ${definition.id} requires an input; begin with a generator or read(oN)`, call.loc, 'S005')
        }
      } else if (!skipped || !hasInput) {
        hasInput = true
        hasImage = true
      }
    }
    let params
    try {
      params = definition.normalizeArguments(args, { allowFractionalInt: true, allowNonFiniteNumber: true, allowDslArray: true, allowDslTupleValues: true, dslNullUnset: true })
    } catch (error) {
      const code = error.message?.startsWith('Unknown parameter ') ? 'S001' : null
      throw new DslError(error.message, call.loc, code)
    }
    const explicitParams = Object.freeze([...new Set(args.flatMap((arg, argumentIndex) => {
      if (arg.value === undefined) return []
      // A deprecated alias records its canonical name, as upstream's
      // post-resolution `seen` set does.
      const name = arg.name ?? definition.paramNames[argumentIndex]
      return [paramAliasOf(definition, name) ?? name]
    }))])
    // With a seed directive, an effect seed the program does not set inherits:
    // a draw over the parameter's whole-number range.
    // Inside a `_seed:` scope too, with that scope's seed.
    let inheritedSeeds = null
    if (!parent && (bindings.draws.directive || bindings.seedScopes.length) && elementKey) {
      let inherited = null
      const op = `${definition.namespace}.${definition.func}`
      for (const name of definition.paramNames) {
        if (!isSeedParam(definition, name, { legacy1x: bindings.isLegacy1x }) || explicitParams.includes(name) || !canInheritSeed(definition.params[name])) continue
        inherited ??= {}
        const drawParam = drawKeyParamName(migration?.origin ?? op, name)
        inherited[name] = inheritedSeed(bindings.draws.draw(bindings.scopeSeed(), joinKey(elementKey, drawParam, 'inherit')), definition.params[name])
      }
      if (inherited) {
        params = Object.isFrozen(params) ? Object.freeze({ ...params, ...inherited }) : Object.assign(params, inherited)
        inheritedSeeds = Object.freeze(Object.keys(inherited))
      }
    }
    if (ownSeed) bindings.seedScopes.pop()
    const authoredInputs = isInlineStarter
      ? explicitParams.filter((name) => ['surface', 'volume', 'geometry'].includes(definition.params[name]?.type))
      : null
    const step = {
      kind: 'effect',
      ...metadata,
      definition,
      params,
      explicitParams,
      ...(isInlineStarter ? { inlineStarter: true } : {}),
      ...(authoredInputs?.length ? { authoredInputs: Object.freeze(authoredInputs) } : {}),
      ...(inheritedSeeds ? { inheritedSeeds } : {}),
      loc: call.loc,
    }
    const scope = metadata._id !== undefined ? bindings.idScope() : ''
    if (scope) step.idScope = scope
    if (inlineChains.length > 0) step.inlineChains = Object.freeze(inlineChains)
    bindings.recordElementId(metadata._id, step)
    steps.push(step)
  }
  const state = () => ({ steps: steps.length, elementIdRecords: bindings.elementIdRecords.length, hasInput, hasImage, hasVolume, startsWithGenerator, openLoop })
  const restore = (saved) => {
    steps.length = saved.steps
    bindings.elementIdRecords.length = saved.elementIdRecords
    ;({ hasInput, hasImage, hasVolume, startsWithGenerator, openLoop } = saved)
  }
  // A maybe tail (upstream `maybe_<n>`): its elements compile, and draw, whether
  // or not it is taken; an untaken one leaves the chain as it was.
  const expandMaybeTail = (tail, index) => {
    const saved = state()
    const taken = bindings.withMaybe(tail, () => tail.body.forEach((entry, offset) => processCall(entry, index + offset + 1)))
    if (!taken) restore(saved)
  }
  // A use in a chain: the part's lets, then its chain fragments in place.
  const expandUse = (use, index) => {
    bindings.withUse(use, (part, declare) => {
      for (const item of part.body) {
        // A chain fragment, or a chain with no write (a use included), continues
        // this chain; a maybe block or a chain that writes cannot (upstream).
        if (item.kind === 'Binding') declare(item)
        else if (item.kind === 'ChainTail' || (item.kind === 'Chain' && !writes(item))) {
          item.calls.forEach((entry, offset) => processCall(entry, index + offset + 1))
        } else throw new DslError(`part '${part.name}' holds statements; use it on its own, as use(${part.name})`, use.loc, 'S005')
      }
    })
  }
  for (let index = 0; index < calls.length; index += 1) processCall(calls[index], index)
  if (openLoop) throw new DslError('loopBegin must be closed by loopEnd before the chain ends', openLoop)
  const terminal = steps.at(-1)?.kind
  if (!inline && startsWithGenerator && terminal !== 'write' && terminal !== 'write3d') throw new DslError('Generator chain must end with write(oN)', chain.loc, 'S006')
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
    return {
      ...value,
      calls: value.calls.map(call => (
        call.kind === 'Subchain'
          ? { ...call, body: call.body.map(entry => captureHexColors(entry, bindings)) }
          : captureHexColors(call, bindings)
      )),
    }
  }
  const resolved = boundExpression(value, bindings)
  return resolved?.kind === 'color' ? resolved : value
}

// A whole-number literal or arithmetic on literals, as upstream reads `_seed:`;
// undefined for anything else, a let's name included.
function foldConstant(value) {
  if (typeof value === 'number') return value
  if (value?.kind === 'unary') {
    const input = foldConstant(value.argument)
    return input === undefined ? undefined : value.operator === '-' ? -input : input
  }
  if (value?.kind === 'binary') {
    const left = foldConstant(value.left)
    const right = foldConstant(value.right)
    if (left === undefined || right === undefined) return undefined
    // A remainder by zero does not fold (upstream's constant fold cannot
    // compute it), so the value stays unfolded rather than becoming NaN.
    if (value.operator === '%') return right === 0 ? undefined : left % right
    return value.operator === '+' ? left + right : value.operator === '-' ? left - right : value.operator === '*' ? left * right : left / right
  }
  return undefined
}

// An `_id:` value the port keeps: a string that is an identifier.
function validId(value) {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(value) ? value : undefined
}

// Every `_id:` string written in a value, in calls at any depth.
function collectIds(value, ids) {
  if (Array.isArray(value)) return value.forEach((item) => collectIds(item, ids))
  if (!value || typeof value !== 'object') return
  if (value.kind === 'Chain') return value.calls.forEach((call) => collectIds(call.kind === 'Subchain' ? call.body : call, ids))
  // A maybe block's or tail's body, a binding's value and a use's arguments
  // are written in the same naming body.
  if (value.kind === 'Maybe' || value.kind === 'MaybeTail') return collectIds(value.body, ids)
  if (value.kind === 'If') return collectIds([value.condition, value.then, ...value.elif.flatMap((entry) => [entry.condition, entry.then]), value.else], ids)
  if (value.kind === 'Binding') return collectIds(value.value, ids)
  if (value.kind === 'ChainTail') return collectIds(value.calls, ids)
  if (value.kind === 'Call' || value.kind === 'Use') {
    for (const arg of value.args) {
      if (arg.name === '_id' && typeof arg.value === 'string') ids.add(arg.value)
      collectIds(arg.value, ids)
    }
  } else if (value.kind === 'binary') { collectIds(value.left, ids); collectIds(value.right, ids) }
  else if (value.kind === 'unary') collectIds(value.argument, ids)
  else if (value.kind === 'vector') collectIds(value.values, ids)
}

// A keyword written twice keeps its last value, as upstream's keyword object
// does, so an earlier one neither draws nor is checked. Distinct keys (such as
// a canonical name and its deprecated alias) remain distinct until call-time
// alias resolution, matching upstream's parser kwargs object.
function lastOfEachName(args) {
  const last = new Map()
  args.forEach((arg, index) => { if (arg.name !== null) last.set(arg.name, index) })
  return args.filter((arg, index) => arg.name === null || last.get(arg.name) === index)
}

// A deprecated alias for `name`, or null. Only the alias table's own keys
// count: inherited Object.prototype members (`constructor`, `toString`, ...)
// are not aliases, so a declared parameter carrying one of those names keeps
// its own name instead of being rewritten to `function Object() { ... }`.
// A table entry only names another parameter when its target is a non-empty
// string: a numeric, undefined or empty target names nothing, so the supplied
// name stays as written instead of being rewritten to `undefined`/`5` (which
// would both mis-report the deprecation and hide a declared parameter).
// A name the definition also declares is that parameter, not an alias: renaming
// it would make the declared parameter unsettable (its value would land on the
// alias target and its own slot would keep the default).
function paramAliasOf(definition, name) {
  const aliases = definition?.paramAliases
  if (!aliases || !Object.hasOwn(aliases, name)) return null
  if (Object.hasOwn(definition.params ?? {}, name)) return null
  const target = aliases[name]
  return typeof target === 'string' && target !== '' ? target : null
}

// Resolve deprecated parameter aliases on a compiled call (upstream
// resolveParamAliases): when both a canonical parameter and a deprecated alias
// are present, the canonical parameter always wins regardless of source order.
function resolveCallParamAliases(args, definition) {
  const aliases = definition?.paramAliases
  if (!aliases) return args
  // Only a usable rename counts as an alias: a table key that names a declared
  // parameter (or an unusable target) is that parameter itself, so it belongs
  // in canonicalSupplied and must never be displaced by another alias
  // pointing at it.
  const isAlias = (name) => paramAliasOf(definition, name) !== null
  const targetOf = (name) => paramAliasOf(definition, name) ?? name
  const canonicalSupplied = new Set()
  for (const arg of args) {
    if (arg.name !== null && !isAlias(arg.name)) canonicalSupplied.add(arg.name)
  }
  const last = new Map()
  args.forEach((arg, index) => {
    if (arg.name === null) return
    const target = targetOf(arg.name)
    if (isAlias(arg.name) && canonicalSupplied.has(target)) return
    last.set(target, index)
  })
  return args.filter((arg, index) => {
    if (arg.name === null) return true
    const target = targetOf(arg.name)
    if (isAlias(arg.name) && canonicalSupplied.has(target)) return false
    return last.get(target) === index
  })
}

// Count the effects passed as values inside a let's arguments, where the let is
// written, outer before inner.
function countLetValues(args, bindings) {
  for (const arg of args) {
    const value = arg.value
    if (value?.kind !== 'Chain') {
      if (Array.isArray(value)) countLetValues(value.map((item) => ({ value: item })), bindings)
      continue
    }
    bindings.letChains.add(value)
    // Its top-level calls, as upstream's chainCalls reads them: not a
    // subchain's body.
    for (const entry of value.calls) {
      if (entry.kind !== 'Call') continue
      const definition = elementDefinition(entry, bindings)
      // An element that calls another let's partial is that let's element, counted where it was written.
      const held = (bindings.boundOf(entry) ?? bindings.get(entry.name))?.kind === 'partial'
      if (definition && !held) bindings.nextOccurrence(drawOperation(entry, definition, bindings).split('.').at(-1))
      countLetValues(lastOfEachName(entry.args, definition), bindings)
    }
  }
}

// The definition a chain element's name stands for here: through an alias or a
// partial a let holds, then the registry.
function elementDefinition(entry, bindings) {
  const binding = bindings.boundOf(entry) ?? bindings.get(entry.name)
  const name = binding?.kind === 'alias' ? binding.name : binding?.kind === 'partial' ? binding.call.name : entry.name
  const namespace = binding?.kind === 'partial' ? (entry.namespace ?? binding.call.namespace) : entry.namespace
  return bindings.registry.resolve(name, namespace ? [namespace] : bindings.search)
}

function cloneUnmarkedArgs(value) {
  if (Array.isArray(value)) {
    const cloned = value.map((item) => cloneUnmarkedArgs(item))
    if (value.kind === 'color') Object.defineProperty(cloned, 'kind', { value: 'color' })
    return cloned
  }
  if (!value || typeof value !== 'object') return value
  if (value.kind === 'Chain') {
    return {
      ...value,
      calls: value.calls.map((call) => (
        call.kind === 'Subchain'
          ? { ...call, body: call.body.map((entry) => cloneUnmarkedArgs(entry)) }
          : cloneUnmarkedArgs(call)
      )),
    }
  }
  if (value.kind === 'Call') {
    return {
      ...value,
      args: value.args.map((arg) => (
        arg[ID_ORIGIN] ? arg : { ...arg, value: cloneUnmarkedArgs(arg.value) }
      )),
    }
  }
  if (value.kind === 'binary') return { ...value, left: cloneUnmarkedArgs(value.left), right: cloneUnmarkedArgs(value.right) }
  if (value.kind === 'unary') return { ...value, argument: cloneUnmarkedArgs(value.argument) }
  if (value.kind === 'vector') return { ...value, values: cloneUnmarkedArgs(value.values) }
  return value
}

function prepareEffectChain(value, bindings, letKey, { countBody = true } = {}) {
  // Part instances can share their parsed body. Copy the calls (and any
  // unmarked argument nodes) so each instance's names and `_id:` origins
  // belong to its own chain while preserving origins inherited from outer lets.
  const chain = { ...value, calls: value.calls.map((source) => {
    if (source.kind !== 'Call') return source
    const call = bindings.letElements.has(source) ? { ...source } : cloneUnmarkedArgs(source)
    const captured = bindings.boundOf(source)
    if (captured) bindings.bind(call, captured)
    const element = bindings.letElements.get(source)
    if (element) bindings.letElements.set(call, element)
    return call
  }) }
  bindCalls(chain, bindings)
  bindings.markLetIds(chain)
  bindings.letChains.add(chain)
  markLetClonedArrays(chain, bindings)

  const elements = []
  const names = new Set()
  const counts = new Map()
  for (const call of chain.calls) {
    if (call.kind !== 'Call' || bindings.letElements.has(call)) continue
    const held = bindings.boundOf(call)
    const partial = held?.kind === 'partial' ? held : null
    // A part override keeps any key already assigned by an enclosing let.
    if (!countBody && partial) continue
    const definition = elementDefinition(call, bindings)
    if (definition) {
      const drawOp = drawOperation(call, definition, bindings)
      const func = drawOp.includes('.') ? drawOp.split('.').at(-1) : drawOp
      let occurrence
      if (partial?.ownName) occurrence = partial.ownName
      else if (countBody) occurrence = bindings.nextOccurrence(func)
      else {
        // Override effects take positions in the argument, outside the part's
        // occurrence counts.
        const number = (counts.get(func) ?? 0) + 1
        counts.set(func, number)
        occurrence = `${func}_${number}`
      }
      const id = validId(findLast(call.args, (arg) => arg.name === '_id')?.value)
      const name = id !== undefined && !names.has(id) ? id : null
      if (name) names.add(name)
      elements.push({ call, definition, occurrence, name })
    }
    if (countBody) countLetValues(lastOfEachName(call.args, definition), bindings)
  }
  for (const { call, definition, occurrence, name: explicitName } of elements) {
    let name = explicitName ?? occurrence
    if (explicitName === null) {
      while (names.has(name)) name += "'"
      if (name !== occurrence) {
        bindings.reportLetName(call.loc, name, `'${occurrence}' is another element's _id: in this let, so this element draws as '${name}'`)
      }
      names.add(name)
    }
    const op = drawOperation(call, definition, bindings)
    const key = joinKey(letKey, `${op}@${name}`)
    bindings.letElements.set(call, { key, letKey, op, ownName: name, ownNames: names, body: bindings.partScope() })
  }
  return chain
}

// Mark each chain element in a value that names a let partial or alias with the
// binding in force now, as upstream substitutes it where the let is written, so
// a later let of the same name does not change it.
function bindCalls(value, bindings) {
  if (Array.isArray(value)) return value.forEach((item) => bindCalls(item, bindings))
  if (!value || typeof value !== 'object') return
  if (value.kind === 'identifier') {
    // A name the value reads is the binding in force here, a value let's too.
    const binding = bindings.get(value.name)
    if (!bindings.boundHere(value) && binding) bindings.bind(value, binding)
  } else if (value.kind === 'Chain') {
    for (const entry of value.calls.flatMap((call) => (call.kind === 'Subchain' ? call.body : [call]))) {
      const binding = bindings.get(entry.name)
      if (!bindings.boundHere(entry) && (binding?.kind === 'partial' || binding?.kind === 'alias')) bindings.bind(entry, binding)
      entry.args.forEach((arg) => bindCalls(arg.value, bindings))
    }
  } else if (value.kind === 'Call') value.args.forEach((arg) => bindCalls(arg.value, bindings))
  else if (value.kind === 'binary') { bindCalls(value.left, bindings); bindCalls(value.right, bindings) }
  else if (value.kind === 'unary') bindCalls(value.argument, bindings)
  else if (value.kind === 'vector') bindCalls(value.values, bindings)
}

// Every chain in a value, nested argument chains included, as written in a let:
// its elements were counted there.
function markLetChains(value, bindings) {
  if (Array.isArray(value)) return value.forEach((item) => markLetChains(item, bindings))
  if (!value || typeof value !== 'object') return
  if (value.kind === 'Chain') {
    bindings.letChains.add(value)
    for (const entry of value.calls) if (entry.kind === 'Call') entry.args.forEach((arg) => markLetChains(arg.value, bindings))
  } else if (value.kind === 'Call') value.args.forEach((arg) => markLetChains(arg.value, bindings))
}

// Array literals and vector constructors nested inside a let binding inherit
// the pinned validator's JSON AST clone (non-finite -> null, -0 -> 0).
function markLetClonedArrays(value, bindings) {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    if (value.kind !== 'color' && value.kind !== 'vector') bindings.letClonedArrays.add(value)
    value.forEach((item) => markLetClonedArrays(item, bindings))
    return
  }
  if (value.kind === 'Chain') {
    value.calls.forEach((call) => markLetClonedArrays(call.kind === 'Subchain' || call.kind === 'MaybeTail' ? call.body : call, bindings))
  } else if (value.kind === 'Call' || value.kind === 'Use') {
    value.args.forEach((arg) => {
      bindings.letClonedArgs.add(arg)
      markLetClonedArrays(arg.value, bindings)
    })
  } else if (value.kind === 'binary') {
    markLetClonedArrays(value.left, bindings)
    markLetClonedArrays(value.right, bindings)
  } else if (value.kind === 'unary') {
    markLetClonedArrays(value.argument, bindings)
  } else if (value.kind === 'vector') {
    bindings.letClonedArrays.add(value)
    value.values.forEach((item) => markLetClonedArrays(item, bindings))
  }
}

// Check a let's authored expression for declaration-time cycles, matching
// upstream's declareVar -> substitute(clone(v.expr), [v.name]) resolution stack
// without drawing or compiling deferred effects.
// The walk is an explicit depth-first stack rather than recursion: a program may
// declare a ring (or a backward-declared chain) thousands of lets deep, and a
// recursive walk would exhaust the JavaScript stack and surface a RangeError
// where the contract promises S001 (or acceptance) for any program that fits in
// memory. Frames carry their own immutable `resolving` list, exactly as the
// recursive form passed `[...resolving, name]`.
function checkLetCycles(value, bindings, resolving, inExpanded = false) {
  const stack = [{ value, resolving, inExpanded }]
  while (stack.length > 0) {
    const frame = stack.pop()
    const current = frame.value
    // The recursive walk returned without visiting these, so no frame is pushed.
    if (!current || typeof current !== 'object' || Array.isArray(current)) continue
    if (current.kind === 'identifier') {
      const bound = bindings.boundOf(current)
      // Inside an already-declared let, an identifier bound when that let was
      // declared has already been substituted in upstream's AST, so it expands
      // inline under the same resolving stack rather than naming a symbol. That
      // holds when the let holding the identifier is reused, too: a chosen effect
      // copied into a later `let a = b` carries b's arguments, whose identifiers
      // name the bindings in force where b was written (`let a = 1` above), not
      // the name now being declared.
      if (bound) {
        if (bound.kind === 'partial') stack.push({ value: bound.call, resolving: frame.resolving, inExpanded: true })
        else if (bound.kind === 'chainLet') stack.push({ value: bound.chain, resolving: frame.resolving, inExpanded: true })
        else if (bound.kind === 'value') stack.push({ value: bound.resolved ? bound.value : bound.expr, resolving: frame.resolving, inExpanded: true })
        continue
      }
      if (frame.resolving.includes(current.name)) {
        const start = frame.resolving.indexOf(current.name)
        const cycle = [...frame.resolving.slice(start), current.name]
        throw new DslError(`Automation cycle detected: ${cycle.join(' -> ')}`, current.loc, 'S001')
      }
      const binding = bound ?? bindings.get(current.name)
      if (!binding) continue
      const next = [...frame.resolving, current.name]
      if (binding.kind === 'partial') stack.push({ value: binding.call, resolving: next, inExpanded: true })
      else if (binding.kind === 'chainLet') stack.push({ value: binding.chain, resolving: next, inExpanded: true })
      // A bare alias substitutes the name it stands for, so `let a = noise` then
      // `let noise = a` closes a cycle on the effect's own name.
      else if (binding.kind === 'alias') stack.push({ value: { kind: 'identifier', name: binding.name, loc: current.loc }, resolving: next, inExpanded: frame.inExpanded })
      else if (binding.kind === 'value') stack.push({ value: binding.resolved ? binding.value : binding.expr, resolving: next, inExpanded: true })
      continue
    }
    if (current.kind === 'Chain') {
      const children = []
      for (const entry of current.calls) {
        if (entry.kind !== 'Call') continue
        const definition = VALUE_CALLS.has(entry.name) || isRandomCall(entry) ? null : elementDefinition(entry, bindings)
        for (const arg of lastOfEachName(entry.args, definition)) children.push(arg.value)
      }
      pushCycleFrames(stack, children, frame)
      continue
    }
    if (current.kind === 'Call') {
      const definition = VALUE_CALLS.has(current.name) || isRandomCall(current) ? null : elementDefinition(current, bindings)
      pushCycleFrames(stack, lastOfEachName(current.args, definition).map((arg) => arg.value), frame)
      continue
    }
    if (current.kind === 'binary') {
      pushCycleFrames(stack, [current.left, current.right], frame)
      continue
    }
    if (current.kind === 'unary') {
      pushCycleFrames(stack, [current.argument], frame)
      continue
    }
    if (current.kind === 'vector') pushCycleFrames(stack, current.values, frame)
  }
}

// Reversed so the stack pops siblings left to right, which is the order the
// recursive walk visited them and therefore which cycle it reports first.
function pushCycleFrames(stack, values, frame) {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const value = values[index]
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    stack.push({ value, resolving: frame.resolving, inExpanded: frame.inExpanded })
  }
}

// Whether a let's argument holds a random call, in effects passed as values too,
// reading only the last of a keyword written twice at every depth.
function randomInLetValue(value, bindings) {
  if (Array.isArray(value)) return value.some((item) => randomInLetValue(item, bindings))
  if (value?.kind !== 'Chain') return containsRandomDeep(value)
  return value.calls.some((entry) => {
    // A use's, a maybe tail's, a subchain's and an automation call's arguments
    // are not an element's (upstream S013 skips them).
    if (entry.kind !== 'Call' || VALUE_CALLS.has(entry.name)) return false
    const definition = elementDefinition(entry, bindings)
    return lastOfEachName(entry.args, definition).some((arg) => randomInLetValue(arg.value, bindings))
  })
}

// Whether a value names a value let that chose an effect, as upstream
// substitutes it into an effect let. The port does not key that yet.
function namesChosenEffect(value, bindings) {
  if (Array.isArray(value)) return value.some((item) => namesChosenEffect(item, bindings))
  if (value?.kind !== 'identifier') return false
  const binding = bindings.get(value.name)
  return binding?.kind === 'value' && binding.resolved && binding.value?.kind === 'Chain'
}

// Declares one let. Statement order (upstream 9cc041d0): a chain sees only the
// lets declared at or before its own statement index; a later `let` of the same
// name reassigns it for later statements; reading a pending name reports S003.
// A bare identifier value must name something resolvable now (an earlier
// binding, an alias, or an effect), as upstream's declareVar requires.
function declareBinding(binding, bindings, savedStamp = null) {
  if (binding.value?.kind === 'identifier') {
    checkLetCycles(binding.value, bindings, [binding.name])
  }
  const source = binding.value?.kind === 'identifier'
    ? (bindings.boundOf(binding.value) ?? bindings.get(binding.value.name)) : null
  if (source?.kind === 'chainLet') {
    const letKey = bindings.letKey(binding.name, 'effect')
    bindings.set(binding.name, { ...source, letKey })
    return
  }
  // Count compound let elements where they are written. A read chain follows
  // the value path so argument validation still sees the surface read.
  if (binding.value?.kind === 'Chain') {
    // A chain that reads its own let or closes a cycle is S001 at declaration.
    checkLetCycles(binding.value, bindings, [binding.name])
    if (randomInLetValue(binding.value, bindings)) {
      throw new DslError(`Random calls in an effect held by a let are not supported yet: '${binding.name}'`, binding.loc, 'S013')
    }
    if (!['read', 'read3d'].includes(binding.value.calls[0]?.name)) {
      const letKey = bindings.letKey(binding.name, 'effect')
      bindings.set(binding.name, { kind: 'chainLet', chain: prepareEffectChain(binding.value, bindings, letKey), letKey })
      return
    }
    countLetValues([{ value: binding.value }], bindings)
  }
  // Upstream substitutes a value let that chose an effect into the let that
  // names it: `let w = v` holds v's effect, and an argument that names v holds
  // that effect as written.
  const chosen = (value) => {
    const bound = value?.kind === 'identifier' ? (bindings.boundOf(value) ?? bindings.get(value.name)) : null
    return bound?.kind === 'value' && bound.resolved && bound.value?.kind === 'Chain' ? bound.value : null
  }
  const copied = chosen(binding.value)
  if (copied) {
    const call = singleEffect(copied)
    if (!call) return declareBinding({ ...binding, value: copied }, bindings)
    // A chosen call of another let's partial is that partial, keyed where it was written.
    const held = bindings.boundOf(call) ?? bindings.get(call.name)
    if (held?.kind === 'partial' && call.args.length === 0) {
      // It is still a let of this name, counted as one that holds an effect.
      bindings.letKey(binding.name, 'effect')
      bindings.set(binding.name, held)
      return
    }
    return declareBinding({ ...binding, value: call }, bindings)
  }
  // Substitute chosen effects at any depth of the let's arguments. Nodes with
  // nothing to substitute are kept as they are, with every mark they carry.
  const substituteArgs = (args) => {
    const next = args.map((arg) => {
      const value = substitute(arg.value)
      return value === arg.value ? arg : { ...arg, value }
    })
    return next.every((arg, index) => arg === args[index]) ? args : next
  }
  const substitute = (value) => {
    if (chosen(value)) return chosen(value)
    if (Array.isArray(value)) {
      const next = value.map(substitute)
      return next.every((item, index) => item === value[index]) ? value : next
    }
    if (value?.kind === 'Chain') {
      const calls = value.calls.map((call) => {
        if (call.kind === 'Subchain') {
          const body = call.body.map((entry) => { const args = substituteArgs(entry.args); return args === entry.args ? entry : { ...entry, args } })
          return body.every((entry, index) => entry === call.body[index]) ? call : { ...call, body }
        }
        const args = substituteArgs(call.args)
        return args === call.args ? call : { ...call, args }
      })
      return calls.every((call, index) => call === value.calls[index]) ? value : { ...value, calls }
    }
    return value
  }
  const rawCallValue = binding.value?.kind === 'Call' ? binding.value : null
  if (binding.value?.kind === 'Call') {
    const args = substituteArgs(binding.value.args)
    if (args !== binding.value.args) binding = { ...binding, value: { ...binding.value, args } }
  }
  if (binding.value?.kind === 'Call' && !VALUE_CALLS.has(binding.value.name) && !isRandomCall(binding.value)) {
    // Other partial arguments keep their existing use-site resolution. The
    // let's element is counted here, where the let is written, and draws under
    // the let's key wherever it is called. A let of another let's name keys
    // the element under its own name, with the occurrence name the other let
    // gave it.
    const previous = bindings.get(binding.value.name)
    if (rawCallValue) {
      let rawCheck = rawCallValue
      if (previous?.kind === 'partial') rawCheck = mergePartial(previous.call, rawCheck)
      checkLetCycles(rawCheck, bindings, [binding.name])
    }
    let call = captureHexColors(binding.value, bindings)
    const own = call
    if (previous?.kind === 'partial') call = mergePartial(previous.call, call)
    if (previous?.kind === 'alias') call = { ...call, name: previous.name }
    // A call of a let that holds a saved call (`let d = c(octaves: 2)`) is a
    // copy of it with its own options: like `let d = c`, it looks the callee up
    // where the copy is written and draws the rebinding under this let's key,
    // reusing the occurrence the saved call stamped. A written argument is what
    // makes it a copy of the saved call; a bare `c()` names no element of its
    // own and stays a call of a non-callable let (S001).
    let copy = null
    if (own.args.length > 0 && previous?.kind === 'partial' && !previous.element && previous.call?.name) {
      const rebound = bindings.get(previous.call.name)
      if (rebound?.kind === 'alias' && previous.unresolved) copy = { held: previous, call: { ...call, name: rebound.name } }
      else if (rebound?.kind === 'partial' && rebound !== previous) copy = { held: rebound, call: mergePartial(rebound.call, call) }
      if (copy) copy.id = validId(findLast(own.args, (arg) => arg.name === '_id')?.value)
    }
    const emitted = copy ? copy.call : call
    const definition = bindings.registry.resolve(emitted.name, emitted.namespace ? [emitted.namespace] : bindings.search)
    // The arguments this let writes, with only the last of a keyword written
    // twice (upstream keeps one). The merge above keeps these same nodes.
    // A copy's arguments are checked here like any other let's: they are bound,
    // refused when they hold a random call (S013) or another let's chosen
    // effect, and their chains are counted where the copy is written.
    const written = lastOfEachName(own.args, definition)
    written.forEach((arg) => bindCalls(arg.value, bindings))
    checkLetCycles(emitted, bindings, [binding.name])
    if (written.some((arg) => randomInLetValue(arg.value, bindings))) {
      throw new DslError(`Random calls in an effect held by a let are not supported yet: '${binding.name}'`, binding.loc, 'S013')
    }
    if (written.some((arg) => namesChosenEffect(arg.value, bindings))) {
      throw new DslError(`A let that holds an effect cannot take another let's chosen effect yet: '${binding.name}'`, binding.loc)
    }
    // A let names its element as a body does: an `_id:` written in the let,
    // else its occurrence name. A copy reuses the saved call's occurrence and
    // its own written label, which names the element as on any let.
    const writtenId = validId(findLast(own.args, (arg) => arg.name === '_id')?.value)
    let op
    let ownName = null
    if (copy) {
      op = definition ? drawOperation(emitted, definition, bindings) : copy.held.op
      ownName = copy.id ?? copy.held.ownName ?? copy.held.unresolved?.occurrence ?? null
    } else {
      op = definition ? drawOperation(emitted, definition, bindings) : null
      const drawFunc = op ? (op.includes('.') ? op.split('.').at(-1) : op) : null
      if (previous?.kind === 'partial') ownName = writtenId ?? previous.ownName
      else if (definition) {
        const occurrence = bindings.nextOccurrence(drawFunc)
        ownName = writtenId ?? occurrence
      }
    }
    const element = op && ownName ? `${op}@${ownName}` : null
    let letKey = element || copy ? bindings.letKey(binding.name, 'effect') : null
    // Even a call whose callee is still unknown counts as a declaration.
    // Keep its stamp so a texture can resolve the name later without taking
    // another occurrence or changing the saved call at a statement.
    let unresolved = null
    if (!element) {
      const counted = bindings.letKey(binding.name, 'effect')
      if (copy) {
        unresolved = copy.held.unresolved ? { ...copy.held.unresolved } : null
      } else if (savedStamp) {
        unresolved = { ...savedStamp }
      } else {
        // A label replaces the generated name but still consumes the occurrence.
        const occurrence = previous?.unresolved?.occurrence ?? bindings.nextOccurrence(own.name)
        unresolved = { letKey: counted, occurrence: writtenId ?? occurrence }
      }
      if (!copy) letKey = null
    }
    const key = element ? joinKey(letKey, element) : null
    countLetValues(written, bindings)
    bindings.markLetIds(emitted)
    markLetClonedArrays(emitted, bindings)
    // A copy names its element under its own let key, counted in the key scope
    // the copy is written in, so its body is that scope: inheriting the saved
    // let's scope would prefix the use's scope a second time when the copy is
    // written inside a part instance.
    bindings.set(binding.name, { ...(copy ? copy.held : {}), kind: 'partial', call: emitted, key, element, op, ownName, letKey, ownNames: new Set(ownName ? [ownName] : []), body: bindings.partScope(), unresolved })
    return
  }
  const alias = aliasBinding(binding.value, bindings)
  if (alias) {
    if (alias.kind === 'partial') {
      // A copied call looks its callee up again where the copy is written: if
      // that name now holds a partial, the copy is a call of the rebound
      // partial, emitted under this let's own key and the rebound element's
      // occurrence name, not under the key of the let it was copied from.
      const rebound = bindings.get(alias.call.name) ?? bindings.boundOf(alias.call)
      // A binding that shadows its own effect resolves to the same call.
      // Its copies keep the arguments and element but draw under their own keys.
      const sameCall = alias.element && rebound?.call === alias.call
      if (rebound?.kind === 'partial' && (sameCall || (rebound !== alias && alias.call.args.length === 0))) {
        const letKey = bindings.letKey(binding.name, 'effect')
        const key = rebound.element ? joinKey(letKey, rebound.element) : null
        bindings.set(binding.name, { ...rebound, key, letKey })
        return
      }
      const cloneBound = (node) => {
        if (Array.isArray(node)) return node.map(cloneBound)
        if (!node || typeof node !== 'object') return node
        let copy
        if (node.kind === 'identifier') copy = { ...node }
        else if (node.kind === 'Chain') {
          copy = { ...node, calls: node.calls.map((c) => (c.kind === 'Subchain' ? { ...c, body: c.body.map(cloneBound) } : cloneBound(c))) }
        } else if (node.kind === 'Call') {
          copy = { ...node, args: node.args.map((arg) => (arg[ID_ORIGIN] ? { ...arg, [ID_ORIGIN]: arg[ID_ORIGIN], value: cloneBound(arg.value) } : { ...arg, value: cloneBound(arg.value) })) }
        } else if (node.kind === 'binary') copy = { ...node, left: cloneBound(node.left), right: cloneBound(node.right) }
        else if (node.kind === 'unary') copy = { ...node, argument: cloneBound(node.argument) }
        else if (node.kind === 'vector') copy = { ...node, values: node.values.map(cloneBound) }
        else return node
        const existing = bindings.boundOf(node)
        if (existing) bindings.bind(copy, existing)
        return copy
      }
      // A partial with no element (a call of a let holding a chain, `let c = a()`)
      // stands for the call it holds, so a copy of it declares that call again
      // rather than a second partial that names no element.
      if (!alias.element) {
        // The copy's own arguments are kept over the call it was saved from,
        // so `let d = c(octaves: 2)` draws the saved element with those options
        // at a statement as well as at a texture argument.
        const saved = binding.value?.kind === 'Call' ? mergePartial(alias.call, binding.value) : alias.call
        const callee = alias.call.name ? bindings.get(alias.call.name) : null
        // When the callee's name was rebound bare (`let a = noise`), the copy
        // keeps the call the let saved and draws it under the let it was saved
        // in, reusing the occurrence stamped there rather than taking a new
        // one: `let d = c` draws `let:c/<op>@a_1/seed/inherit`.
        if (callee?.kind === 'alias' && alias.unresolved) {
          const call = { ...saved, name: callee.name }
          const definition = bindings.registry.resolve(call.name, call.namespace ? [call.namespace] : bindings.search)
          const op = definition ? drawOperation(call, definition, bindings) : alias.op
          // The copy is still a let of this name, counted in declaration order.
          bindings.letKey(binding.name, 'effect')
          const ownName = alias.unresolved.occurrence
          const element = op && ownName ? `${op}@${ownName}` : null
          const letKey = alias.unresolved.letKey
          const key = element ? joinKey(letKey, element) : null
          bindings.set(binding.name, { ...alias, call, key, element, op, ownName, letKey, ownNames: new Set(ownName ? [ownName] : []), unresolved: { ...alias.unresolved } })
          return
        }
        // Count the new let, but reuse the saved call's occurrence.
        declareBinding({ ...binding, value: saved }, bindings, alias.unresolved)
        return
      }
      // A plain copy is still a let of this name, counted in declaration
      // order, but it keeps the alias's key, so it re-emits that occurrence.
      bindings.letKey(binding.name, 'effect')
      const call = cloneBound(alias.call)
      bindCalls(call, bindings)
      markLetClonedArrays(call, bindings)
      // The clone is the same partial, so its inline argument chains are the
      // ones counted where `alias` was written; each use draws them, uncounted.
      markLetChains(call, bindings)
      bindings.set(binding.name, { ...alias, call })
      return
    }
    bindings.set(binding.name, alias)
    return
  }
  let rhs = binding.value
  while (rhs?.kind === 'unary' && rhs.operator === '+') rhs = rhs.argument
  if (rhs?.kind === 'identifier' && !rhs.name.includes('.')) {
    if (!bindings.has(rhs.name) && (rhs.name === 'null' || rhs.name === 'undefined')) {
      throw nullOrUndefinedAssignment(binding.name, binding.loc)
    }
    if (!bindings.has(rhs.name) && !isParameterStateName(rhs.name) && !REFERENCE_NAME.test(rhs.name) && !bindings.registry.resolve(rhs.name, bindings.search)) {
      throw unassignedVariable(rhs.name, rhs.loc)
    }
    const ref = bindings.boundOf(rhs) ?? bindings.get(rhs.name)
    if (ref?.kind === 'value' && ref.resolved && typeof ref.value === 'string' && ref.fromBareIdent &&
        !STATE_VALUES.has(ref.value) && !REFERENCE_NAME.test(ref.value) &&
        !bindings.registry.resolve(ref.value, bindings.search)) {
      throw unassignedVariable(ref.value, rhs.loc)
    }
  }
  // A value let draws once, under its own key, wherever it is used. One that
  // holds a random call draws where it is written, used or not, as upstream's
  // validator resolves it at the declaration.
  if (namesChosenEffect(binding.value, bindings)) {
    throw new DslError(`A let cannot copy another let's chosen effect yet: '${binding.name}'`, binding.loc)
  }
  // A read chain is a let that holds effects, counted as upstream counts one.
  checkLetCycles(binding.value, bindings, [binding.name])
  const kind = binding.value?.kind === 'Chain' ? 'effect' : 'value'
  const entry = { kind: 'value', expr: captureHexColors(binding.value, bindings), resolved: false, value: null, at: { key: bindings.letKey(binding.name, kind), path: [] } }
  // Bound before the let's own name is set, so the value sees the earlier binding of that name.
  bindCalls(entry.expr, bindings)
  bindings.markLetIds(entry.expr)
  markLetClonedArrays(entry.expr, bindings)
  // A read chain's elements were counted where it is written; the chain it
  // stores is not counted again where it is used.
  if (entry.expr?.kind === 'Chain') markLetChains(entry.expr, bindings)
  bindings.set(binding.name, entry)
  checkLetCycles(entry.expr, bindings, [binding.name])
  if (containsRandom(binding.value)) {
    bindings.deferChains = true
    const innerMeta = { fromString: false, fromBareIdent: false, fromRead3d: false, fromLet: false, fromAuthoredNumber: false }
    try {
      entry.value = evaluateValue(entry.expr, bindings, 0, [{ name: binding.name, binding: entry }], entry.at, innerMeta)
    } finally {
      bindings.deferChains = false
    }
    if (typeof entry.value === 'string' && innerMeta.fromBareIdent) {
      if (entry.value === 'null' || entry.value === 'undefined') {
        throw nullOrUndefinedAssignment(binding.name, binding.loc)
      }
      if (!STATE_VALUES.has(entry.value) && !REFERENCE_NAME.test(entry.value) &&
          !bindings.registry.resolve(entry.value, bindings.search)) {
        throw unassignedVariable(entry.value, binding.value.loc)
      }
    }
    entry.fromString = innerMeta.fromString
    entry.fromBareIdent = innerMeta.fromBareIdent
    entry.fromRead3d = innerMeta.fromRead3d
    entry.read3dHasGeo = innerMeta.read3dHasGeo
    entry.valueId = innerMeta.valueId
    entry.resolved = true
    // An effect the let chose is compiled where the let is used, uncounted.
    if (entry.value?.kind === 'Chain') {
      bindings.letChains.add(entry.value)
      markLetClonedArrays(entry.value, bindings)
    }
  }
}

// The run-time state names a condition may read (upstream stateValues).
const STATE_VALUES = new Set(['time', 'frame', 'mouse', 'resolution', 'seed', 'a', 'u1', 'u2', 'u3', 'u4', 's1', 's2', 'b1', 'b2', 'a1', 'a2', 'deltaTime'])

// Names upstream's lexer reads as references, not variables.
const REFERENCE_NAME = /^(s|vol|geo|xyz|vel|rgba|mesh)\d+$/
const REFERENCE_KINDS = new Map([
  ['s', 'SourceRef'],
  ['vol', 'VolRef'],
  ['geo', 'GeoRef'],
  ['xyz', 'XyzRef'],
  ['vel', 'VelRef'],
  ['rgba', 'RgbaRef'],
  ['mesh', 'MeshRef'],
])

// The reads of a condition or a return value, as upstream checks them: a let
// written later is S003 at any depth (reportReadsBeforeLet); arithmetic on a
// boolean is refused ("Expected number"); and a condition resolves bindings and
// member paths against scoped bindings, registered choices and standard enums
// (evalCondition / resolveEnum).
function containsDottedIdentifier(node, name, bindings = null, seen = new Set()) {
  if (Array.isArray(node)) return node.some((item) => containsDottedIdentifier(item, name, bindings, seen))
  if (!node || typeof node !== 'object') return false
  if (node.kind === 'identifier') {
    if (node.name === name) return true
    if (bindings && !seen.has(node.name)) {
      const binding = bindings.boundOf(node) ?? bindings.get(node.name)
      if (binding?.kind === 'value') {
        const nextSeen = new Set(seen)
        nextSeen.add(node.name)
        return containsDottedIdentifier(binding.expr, name, bindings, nextSeen)
      }
    }
    return false
  }
  if (node.kind === 'Call') return node.args.some((arg) => containsDottedIdentifier(arg.value, name, bindings, seen))
  if (node.kind === 'unary') return containsDottedIdentifier(node.argument, name, bindings, seen)
  if (node.kind === 'binary') return containsDottedIdentifier(node.left, name, bindings, seen) || containsDottedIdentifier(node.right, name, bindings, seen)
  if (node.kind === 'vector') return containsDottedIdentifier(node.values, name, bindings, seen)
  return false
}

function resolveConditionBinding(binding, bindings, seen) {
  let target = binding.resolved ? binding.value : binding.expr
  while (target?.kind === 'unary' && target.operator === '+') target = target.argument
  if (binding.resolved && typeof target === 'string' && target.includes('.') && containsDottedIdentifier(binding.expr, target)) {
    return resolveConditionEnum(target.split('.'), bindings, seen)
  }
  if (target?.kind === 'identifier') {
    if (target.name.includes('.')) return resolveConditionEnum(target.name.split('.'), bindings, seen)
    const next = bindings.boundOf(target) ?? bindings.get(target.name)
    if (next?.kind === 'value' && !seen.has(target.name)) {
      const nextSeen = new Set(seen)
      nextSeen.add(target.name)
      return resolveConditionBinding(next, bindings, nextSeen)
    }
    return undefined
  }
  return target
}

function resolveConditionEnum(segments, bindings, seen = new Set()) {
  if (!Array.isArray(segments) || segments.length === 0) return undefined
  const [head, ...rest] = segments
  const { registered, standard } = conditionEnumsFor(bindings.registry)
  let cur
  if (bindings.has(head)) {
    const binding = bindings.get(head)
    if (binding.kind !== 'value' || seen.has(head)) return undefined
    const nextSeen = new Set(seen)
    nextSeen.add(head)
    cur = resolveConditionBinding(binding, bindings, nextSeen)
  } else if (Object.hasOwn(registered, head)) {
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

function checkConditionValue(value, bindings, loc, seen = new Set()) {
  while (value?.kind === 'unary' && value.operator === '+') value = value.argument
  if (value?.kind !== 'identifier') return
  const at = value.loc ?? loc
  if (value.name.includes('.')) {
    if (resolveConditionEnum(value.name.split('.'), bindings, seen) === undefined) {
      throw new DslError(`Unknown enum path: '${value.name}'`, at, 'S001')
    }
    return
  }
  const binding = bindings.boundOf(value) ?? bindings.get(value.name)
  if (binding) {
    if (binding.kind !== 'value' || seen.has(value.name)) return
    const nextSeen = new Set(seen)
    nextSeen.add(value.name)
    if (!binding.resolved) {
      checkConditionValue(binding.expr, bindings, at, nextSeen)
    } else if (typeof binding.value === 'string' && binding.value.includes('.') && containsDottedIdentifier(binding.expr, binding.value)) {
      if (resolveConditionEnum(binding.value.split('.'), bindings, nextSeen) === undefined) {
        throw new DslError(`Unknown enum path: '${binding.value}'`, at, 'S001')
      }
    } else if (typeof binding.value === 'string' && binding.fromBareIdent &&
        !STATE_VALUES.has(binding.value) && !REFERENCE_NAME.test(binding.value)) {
      throw unassignedVariable(binding.value, at)
    }
    return
  }
  if (!STATE_VALUES.has(value.name) && !REFERENCE_NAME.test(value.name)) {
    throw unassignedVariable(value.name, at)
  }
}

function checkReads(value, bindings, { condition = false } = {}) {
  checkPendingReads(value, bindings)
  if (condition) checkConditionValue(value, bindings, value?.loc)
}

// Upstream folds an operation on constants to a number, and defers one that
// holds a random call (isDeferred). Unary `+` does nothing.
function isDeferredValue(value) {
  if (isRandomCall(value)) return true
  if (value?.kind === 'binary') return isDeferredValue(value.left) || isDeferredValue(value.right)
  if (value?.kind === 'unary') return isDeferredValue(value.argument)
  return false
}

// An operand upstream's parser takes: a number, a folded constant operation,
// or a deferred one (toNumber).
function arithmeticOperand(value) {
  if (typeof value === 'number' || isDeferredValue(value)) return true
  if (value?.kind === 'binary') return arithmeticOperand(value.left) && arithmeticOperand(value.right)
  if (value?.kind === 'unary') return arithmeticOperand(value.argument)
  return false
}

function checkPendingReads(value, bindings) {
  if (Array.isArray(value)) return value.forEach((item) => checkPendingReads(item, bindings))
  if (!value || typeof value !== 'object') return
  if (value.kind === 'identifier') {
    // Upstream's lexer splits a reference followed by more characters, `s5x`,
    // into a reference and a name, which does not parse.
    // So does a reference followed by a member, `s5.x`.
    const segments = value.name.split('.')
    if (segments.some((segment) => /^(o|s|vol|geo|xyz|vel|rgba|mesh)\d+[A-Za-z_]/.test(segment))) throw new DslError("Expect '('", value.loc)
    if (segments.length > 1 && /^(o|s|vol|geo|xyz|vel|rgba|mesh)\d+$/.test(segments[0])) throw new DslError('Expected identifier', value.loc)
    if (!bindings.has(value.name) && bindings.pendingNames?.has(value.name)) {
      throw unassignedVariable(value.name, value.loc)
    }
  } else if (value.kind === 'binary') {
    // Checked only when neither operand is deferred (upstream isDeferred).
    if (!isDeferredValue(value.left) && !isDeferredValue(value.right) && (!arithmeticOperand(value.left) || !arithmeticOperand(value.right))) {
      throw new DslError('Expected number', value.loc)
    }
    checkPendingReads(value.left, bindings)
    checkPendingReads(value.right, bindings)
  } else if (value.kind === 'unary') {
    if (value.operator === '-' && !arithmeticOperand(value.argument)) throw new DslError('Expected number', value.loc)
    checkPendingReads(value.argument, bindings)
  }
  else if (value.kind === 'vector') checkPendingReads(value.values, bindings)
  else if (value.kind === 'Call') value.args.forEach((arg) => checkPendingReads(arg.value, bindings))
  else if (value.kind === 'Chain') value.calls.forEach((call) => checkPendingReads(call, bindings))
}

// One statement, as the chains it renders. A maybe block's chains render only
// when it is taken; its body compiles, and draws, either way. A use on its own
// expands its part's statements in the instance's scope.
function compileStatement(statement, bindings) {
  if (isProgramCameraStatement(statement)) {
    throw new DslError('camera() is a program statement: write it in the program body, not inside a block', statement.calls[0].loc, 'S001')
  }
  // Control flow compiles, and draws, as upstream compiles it; its program is
  // not rendered, as upstream's runtime does not execute control flow yet.
  if (statement.kind === 'If') {
    const ifKey = `if_${++bindings.ifCount}`
    const condition = (node, k) => {
      checkReads(node, bindings, { condition: true })
      if (containsRandom(node)) {
        const valueMeta = { fromString: false, fromBareIdent: false, fromRead3d: false, fromLet: false }
        const resolved = evaluateValue(node, bindings, 0, [], { key: bindings.scoped(ifKey, `cond${k}`), path: [] }, valueMeta)
        if (typeof resolved === 'string' && resolved.includes('.') && containsDottedIdentifier(node, resolved)) {
          if (resolveConditionEnum(resolved.split('.'), bindings) === undefined) {
            throw new DslError(`Unknown enum path: '${resolved}'`, node.loc, 'S001')
          }
        } else if (typeof resolved === 'string' && valueMeta.fromBareIdent &&
            !STATE_VALUES.has(resolved) && !REFERENCE_NAME.test(resolved)) {
          throw unassignedVariable(resolved, node.loc)
        }
      }
    }
    const branch = (k, body) => {
      bindings.keyScope.push(`${ifKey}/b${k}`)
      try {
        compileBlock(body ?? [], bindings)
      } finally {
        bindings.keyScope.pop()
      }
    }
    bindings.controlFlow.push('if')
    condition(statement.condition, 0)
    branch(0, statement.then)
    statement.elif.forEach((entry, index) => {
      condition(entry.condition, index + 1)
      branch(index + 1, entry.then)
    })
    branch(statement.elif.length + 1, statement.else)
    return []
  }
  if (statement.kind === 'Break' || statement.kind === 'Continue' || statement.kind === 'Return') {
    if (statement.value !== undefined) checkReads(statement.value, bindings)
    bindings.controlFlow.push(statement.kind.toLowerCase())
    return []
  }
  if (statement.kind === 'Maybe') {
    let chains = []
    const savedElementIds = bindings.elementIdRecords.length
    const taken = bindings.withMaybe(statement, () => { chains = compileBlock(statement.body, bindings) })
    if (!taken) bindings.elementIdRecords.length = savedElementIds
    return taken ? chains : []
  }
  const calls = statement.calls ?? []
  if (calls.length === 1 && calls[0].kind === 'Use') {
    const chains = []
    bindings.withUse(calls[0], (part, declare) => {
      for (const item of part.body) {
        if (item.kind === 'Binding') declare(item)
        else if (isProgramCameraStatement(item)) throw new DslError('camera() is a program statement: write it in the program body, not inside a block', item.calls[0].loc, 'S001')
        else if (item.kind === 'Maybe' || item.kind === 'If' || (item.kind === 'Chain' && writes(item))) chains.push(...compileStatement(item, bindings))
        else throw new DslError(`part '${part.name}' continues a chain; use it in a chain`, calls[0].loc, 'S005')
      }
    })
    return chains
  }
  // A chain with a use or a maybe tail takes its write from its last written
  // element, as upstream reads it from the source.
  if (calls.some((call) => call.kind === 'Use' || call.kind === 'MaybeTail') && !writes(statement)) {
    throw new DslError('Chain must have explicit write()', statement.loc, 'S006')
  }
  return [compileChain(statement, bindings)]
}

// Whether a chain as written ends in write() or write3d().
function writes(chain) {
  const last = chain.calls?.at(-1)
  return last?.kind === 'Call' && (last.name === 'write' || last.name === 'write3d')
}

// A block's statements in order. Its lets hold until the block ends.
function compileBlock(items, bindings) {
  const shadowed = new Map()
  const chains = []
  try {
    for (const item of items) {
      if (item.kind === 'Binding') {
        if (!shadowed.has(item.name)) shadowed.set(item.name, bindings.has(item.name) ? { value: bindings.get(item.name) } : null)
        declareBinding(item, bindings)
      } else chains.push(...compileStatement(item, bindings))
    }
  } finally {
    for (const [name, previous] of shadowed) {
      if (previous) bindings.set(name, previous.value)
      else bindings.delete(name)
    }
  }
  return chains
}

const CAMERA_KEYS = new Set(Object.keys(CAMERA_FIELDS))

function defaultCompiledCamera() {
  const defaults = defaultProgramCamera()
  const fields = {}
  for (const [name, value] of Object.entries(defaults)) {
    fields[name] = Array.isArray(value) ? Object.freeze(value) : value
  }
  return Object.freeze({ source: 'default', fields: Object.freeze(fields), bound: Object.freeze([]) })
}

// Compile one top-level camera(...) statement into the program camera contract,
// mirroring upstream compileProgramCameraCall (shaders/src/rendering/scene-compiler.js):
// keywords only, every CAMERA_FIELDS key accepted with defaults, vec3 fields take
// arrays or vec3() with numeric or bound components, scalar fields take finite
// numbers or bindings, and every literal rule is checked with its location.
function compileProgramCameraCall(call, bindings) {
  for (const arg of call.args) {
    if (arg.name === null) {
      throw new DslError('camera() takes keyword arguments only', arg.loc ?? call.loc, 'S001')
    }
    if (!CAMERA_KEYS.has(arg.name)) {
      throw new DslError(`camera() has no keyword '${arg.name}'; valid: ${[...CAMERA_KEYS].join(', ')}`, arg.nameLoc ?? arg.loc ?? call.loc, 'S001')
    }
  }
  const kwargs = new Map()
  for (const arg of call.args) kwargs.set(arg.name, arg)

  const fields = {}
  const bound = []
  const locOf = (name) => kwargs.get(name)?.value?.loc ?? kwargs.get(name)?.loc ?? call.loc

  for (const [name, spec] of Object.entries(CAMERA_FIELDS)) {
    const arg = kwargs.get(name)
    if (!arg) {
      fields[name] = spec.type === 'vec3' ? Object.freeze([...spec.default]) : spec.default
      continue
    }
    const loc = locOf(name)
    if (spec.type === 'vec3') {
      const directExpr = boundExpression(arg.value, bindings)
      if (directExpr?.kind === 'Call' && (directExpr.name === 'midi' || directExpr.name === 'audio')) {
        throw new DslError(`camera() ${name} takes three components; bind a component, as in vec3(0, osc(), 0)`, loc, 'S001')
      }
      const value = evaluateValue(arg.value, bindings, 0, [], null)
      if (isAutomationValue(value)) {
        throw new DslError(`camera() ${name} takes three components; bind a component, as in vec3(0, osc(), 0)`, loc, 'S001')
      }
      if (!Array.isArray(value) || value.kind === 'color' || (value.kind === 'vector' && value.vectorWidth !== 3) || value.length !== 3) {
        throw new DslError(`${name} must contain exactly 3 values`, loc, 'S001')
      }
      const components = value.map((component, index) => {
        if (component === undefined) return spec.default[index]
        if ((typeof component === 'number' && Number.isFinite(component)) || isAutomationValue(component)) return component
        throw new DslError(`${name} must contain finite numbers, or osc(), midi() or audio() components`, loc, 'S001')
      })
      fields[name] = Object.freeze(components)
      if (components.some(isAutomationValue)) bound.push(name)
    } else {
      const value = evaluateValue(arg.value, bindings, 0, [], null)
      if (value === undefined) {
        fields[name] = spec.default
        continue
      }
      if (isAutomationValue(value)) {
        fields[name] = value
        bound.push(name)
        continue
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new DslError(`${name} must be a finite number`, loc, 'S001')
      }
      fields[name] = value
    }
  }

  const literal = (name) => !bound.includes(name)
  if (literal('fov') && !(fields.fov > 0 && fields.fov <= 179)) {
    throw new DslError('fov must be between 0 and 179 degrees', locOf('fov'), 'S001')
  }
  if (literal('fov') && !hasFiniteProjection(fields.fov)) {
    throw new DslError('fov must be large enough for a finite projection', locOf('fov'), 'S001')
  }
  if (literal('height') && !(fields.height > 0)) {
    throw new DslError('height must be greater than zero', locOf('height'), 'S001')
  }
  if (literal('near') && !(fields.near > 0)) {
    throw new DslError('near must be greater than zero', locOf('near'), 'S001')
  }
  if (literal('far') && !(fields.far > 0)) {
    throw new DslError('far must be greater than zero', locOf('far'), 'S001')
  }
  if (literal('near') && literal('far') && !(fields.far > fields.near)) {
    throw new DslError('far must be greater than near', locOf(kwargs.has('far') ? 'far' : 'near'), 'S001')
  }
  // The probe builds a real float32 projection*view from the statement's own
  // pos/target/up, so it can only speak for fields that are concrete numbers:
  // an automation-driven field (e.g. a `camera(pos: vec3(osc(...), 0, 0))`
  // statement) is still an automation object here and would make every matrix
  // non-finite, refusing a camera that renders fine. A field above the float32
  // range (`far: 1e308`) narrows to Infinity and collapses the same probe, but
  // that is the runtime contract's call, not the compiler's: skip the probe and
  // let validateProgramCamera report the precise reason (float32 overflow vs. a
  // singular near/far pair).
  const concrete = (name) => {
    if (bound.includes(name)) return false
    const value = fields[name]
    return CAMERA_FIELDS[name].type === 'vec3'
      ? value.every((component) => Number.isFinite(Math.fround(component)))
      : Number.isFinite(Math.fround(value))
  }
  const probeable = ['pos', 'target', 'up', 'fov', 'height', 'near', 'far'].every(concrete)
  if (literal('near') && literal('far') && probeable && !preservesInverseViewProjection(fields)) {
    throw new DslError('near must be large enough relative to far for an invertible view-projection', locOf(kwargs.has('near') ? 'near' : 'far'), 'S001')
  }
  if (literal('pos') && literal('target') &&
      [0, 1, 2].every((i) => Math.fround(fields.pos[i]) === Math.fround(fields.target[i]))) {
    throw new DslError('camera() pos must not equal its target', locOf(kwargs.has('pos') ? 'pos' : 'target'), 'S001')
  }
  return Object.freeze({ source: 'statement', fields: Object.freeze(fields), bound: Object.freeze(bound) })
}

// The namespaces the reference 2.x runtime always knows (shaders/src/runtime/
// tags.js). A search entry naming one of these is valid even when the registry
// handed to the compiler is a narrowed or isolated one (an edition registry, or
// a host subset), exactly as upstream validates against its built-in list.
const BUILTIN_NAMESPACES = Object.freeze([
  'io', 'classicNoisedeck', 'synth', 'mixer', 'filter', 'render', 'points',
  'synth3d', 'filter3d', 'vj', 'tiles', 'nano', 'materials', 'flows', 'clouds',
  'fractals', 'abstract', 'retro', 'scenery', 'user',
])

// `sourceName` is the only tokenizer option `parseDsl` uses, so the tokens are
// re-collected with the same one; passing compile options through would hand
// `tokenizeDsl` entries it does not read.
function searchTokenizerOptions(options) {
  return options?.sourceName === undefined ? {} : { sourceName: options.sourceName }
}

// Positions of the written search namespaces, in the same order `parseDsl`
// recorded them, so an unknown entry is reported at its own token rather than
// at the program's first line. The parser keeps only lexemes in the AST, so the
// tokens are collected again here under the parser's own rule: an entry follows
// the `search` keyword or a comma, and a comma that trails its line cannot
// reach across the newline for the next entry.
function searchNamespaceLocations(source, options, expected) {
  let tokens = null
  try {
    tokens = tokenizeDsl(source, searchTokenizerOptions(options))
  } catch {
    return []
  }
  const locations = []
  let start = tokens.findIndex((token) => token.lexeme === 'search' && token.type === 'keyword')
  if (start < 0) return []
  start += 1
  for (;;) {
    const entry = tokens[start]
    if (!entry) return []
    if (entry.type !== 'identifier' && !(entry.type === 'keyword' && entry.lexeme === 'render')) return []
    locations.push({ sourceName: entry.sourceName, line: entry.line, column: entry.column, index: entry.index })
    const comma = tokens[start + 1]
    if (!comma || comma.lexeme !== ',') break
    const next = tokens[start + 2]
    if (!next || next.line !== comma.line) break
    start += 2
  }
  return locations.length === expected ? locations : []
}

function withHostUserEffects(editionRegistry, hostRegistry) {
  if (!hostRegistry || hostRegistry === editionRegistry || typeof hostRegistry.list !== 'function') {
    return editionRegistry
  }
  const userEffects = hostRegistry.list().filter((effect) => effect.namespace === 'user')
  if (userEffects.length === 0) return editionRegistry
  const combined = new EffectRegistry(editionRegistry.list())
  for (const effect of userEffects) combined.register(effect)
  return combined
}

export function compileDsl(source, registry, options = {}) {
  const ast = parseDsl(source, options)
  if (ast.search.length === 0) throw new DslError('Missing required search directive', ast.loc, 'P004')
  const shadersVersion = ast.shaders?.value ?? null
  const hasExplicitProvider = Object.hasOwn(options, 'legacyShadersProvider') || Object.hasOwn(options, 'legacyEditions')
  const legacyProvider = hasExplicitProvider
    ? (options.legacyShadersProvider ?? options.legacyEditions ?? null)
    : defaultLegacyShadersProvider
  let activeRegistry = registry
  let shadersEdition = null
  if (shadersVersion !== null) {
    if (options._resolvedLegacyEdition) {
      shadersEdition = options._resolvedLegacyEdition
      activeRegistry = withHostUserEffects(shadersEdition.registry, registry)
    } else {
      shadersEdition = resolveLegacyEdition(shadersVersion, legacyProvider)
      if (!shadersEdition) {
        throw new DslError(`No 1.x shader edition available for 'shaders ${shadersVersion}'`, ast.shaders.loc, 'S001')
      }
      activeRegistry = withHostUserEffects(shadersEdition.registry, registry)
    }
  }

  // Upstream (shaders/src/lang/parser.js parseSearchDirective and
  // shaders/src/runtime/tags.js namespace resolution): every written namespace
  // is validated on its own, against the built-in namespace list plus the
  // namespaces the active registry registers, and the FIRST unknown entry is a
  // P004 at that entry. A known sibling never excuses an unknown one, so
  // `search synth, bogus` fails on `bogus` instead of compiling, and a host or
  // edition namespace (`pts` registered by a host app, an edition's own
  // namespace under `shaders 1`) resolves only because the active registry
  // really registers it.
  const activeNamespaces = new Set(BUILTIN_NAMESPACES)
  for (const effect of activeRegistry.list()) activeNamespaces.add(effect.namespace)
  const searchLocations = searchNamespaceLocations(source, options, ast.search.length)
  for (let index = 0; index < ast.search.length; index += 1) {
    const namespace = ast.search[index]
    if (activeNamespaces.has(namespace)) continue
    throw new DslError(
      `Unknown namespace "${namespace}" in search directive`,
      searchLocations[index] ?? ast.loc,
      'P004',
    )
  }

  const bindings = new CompileScope(activeRegistry, ast.search, drawContext(ast.seed?.value ?? null, options.onDraw))
  bindings.shadersVersion = shadersVersion
  bindings.isLegacy1x = isLegacy1xEdition(shadersVersion)
  // The naming body's ids: every `_id:` written in the program.
  collectIds([...ast.bindings.map((binding) => binding.value), ...ast.chains], bindings.bodyIds)
  const cameraStatements = ast.cameraStatements ?? []
  let nextBinding = 0
  let nextCamera = 0
  let compiledCamera = null
  let firstCameraLoc = null
  const declareBindingsCount = (count) => {
    while (nextBinding < ast.bindings.length && nextBinding < count) {
      declareBinding(ast.bindings[nextBinding++], bindings)
    }
  }
  const declareThrough = (chainIndex) => {
    while (nextBinding < ast.bindings.length && (ast.bindings[nextBinding].planIndex ?? 0) <= chainIndex) {
      declareBinding(ast.bindings[nextBinding++], bindings)
    }
  }
  const declareCamerasBefore = (chainIndex) => {
    while (nextCamera < cameraStatements.length && (cameraStatements[nextCamera].planIndex ?? 0) <= chainIndex) {
      const statement = cameraStatements[nextCamera++]
      declareBindingsCount(statement.varsBefore ?? 0)
      bindings.pendingNames = new Set(ast.bindings.slice(nextBinding).map((binding) => binding.name))
      try {
        const call = statement.calls[0]
        if (firstCameraLoc) {
          const where = ` (line ${firstCameraLoc.line}, column ${firstCameraLoc.column})`
          throw new DslError(
            `A program has one camera: this camera() is a second declaration; the first is earlier${where}`,
            call.loc,
            'S001',
          )
        }
        firstCameraLoc = call.loc
        compiledCamera = compileProgramCameraCall(call, bindings)
      } finally {
        bindings.pendingNames = null
      }
    }
  }

  // Parts, by name (upstream partDecls). A part expands where it is used.
  for (const part of ast.parts) {
    if (bindings.parts.has(part.name)) throw new DslError(`part '${part.name}' is declared twice`, part.loc, 'S012')
    for (const item of part.body) {
      if (item.kind === 'Binding' && item.name.startsWith('_')) {
        throw new DslError(`part '${part.name}': a let name may not start with '_': '${item.name}'`, part.loc, 'S012')
      }
    }
    bindings.parts.set(part.name, part)
  }

  const chains = []
  ast.chains.forEach((statement, chainIndex) => {
    bindings.statementIndex = chainIndex
    declareCamerasBefore(chainIndex)
    declareThrough(chainIndex)
    // pendingNames covers the whole chain compile, including inline chains:
    // every argument position reports a pending read, as upstream does.
    bindings.pendingNames = new Set(ast.bindings.slice(nextBinding).map((binding) => binding.name))
    try {
      chains.push(...compileStatement(statement, bindings))
    } finally {
      bindings.pendingNames = null
    }
  })
  declareCamerasBefore(Infinity)
  declareThrough(Infinity)

  let lastWrittenSurface = null
  for (const chain of chains) {
    for (const step of chain.steps) if (step.kind === 'write') lastWrittenSurface = step.surface
  }
  const renderSurface = ast.render?.name ?? lastWrittenSurface
  // A program with control flow is not rendered; upstream finds its surface
  // only where it expands, so it compiles without one.
  if (!renderSurface && !bindings.controlFlow.length) throw new DslError('No render surface specified and no write() found - add render(oN) or write(oN)', ast.loc)

  bindings.settleElementIds()

  const { elementKeys, stepStateKeys, mediaSteps } = assignPlanStateScopes(chains, { legacy1x: bindings.isLegacy1x })

  const plan = {
    search: Object.freeze(ast.search.slice()),
    shaders: shadersVersion,
    ...(shadersEdition ? {
      shadersEdition: Object.freeze({
        requestedVersion: shadersEdition.requestedVersion,
        resolvedVersion: shadersEdition.resolvedVersion,
        precision: shadersEdition.precision,
      }),
    } : {}),
    gamut: ast.gamut?.value ?? null,
    migration: ast.migration?.value ?? null,
    camera: compiledCamera ?? defaultCompiledCamera(),
    chains: Object.freeze(chains),
    renderSurface,
    controlFlow: Object.freeze(bindings.controlFlow.slice()),
    diagnostics: Object.freeze(bindings.diagnostics.slice()),
    stepStateKeys: Object.freeze(stepStateKeys),
    mediaSteps: Object.freeze(mediaSteps),
    ast,
  }
  if (Object.keys(elementKeys).length > 0) plan.elementKeys = Object.freeze(elementKeys)
  return Object.freeze(plan)
}
