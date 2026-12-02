import { DslError } from './error.js'
import { parseDsl } from './parser.js'
import { isAutomationValue } from '../runtime/automation.js'

// Mirrors upstream std_enums.js oscKind (sine..noise2d; noise/noise1d alias kind 5,
// noise2d is the two-stage periodic noise added upstream at eabb537e).
const OSC_KINDS = { sine: 0, tri: 1, saw: 2, sawInv: 3, square: 4, noise: 5, noise1d: 5, noise2d: 6 }
const OSC_PARAM_ORDER = ['type', 'min', 'max', 'speed', 'offset', 'seed']
const MAX_AUTOMATION_DEPTH = 8
const VALUE_CALLS = new Set(['osc', 'midi', 'audio'])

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
// are allowed, and the oscType resolves from an integer 0..6 or an oscKind name
// (bare or oscKind-qualified). Invalid programs throw DslError, as everywhere
// else in this compiler.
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
  let posCursor = 0
  for (const paramName of OSC_PARAM_ORDER) {
    if (fields[paramName] === undefined && posCursor < positional.length) {
      fields[paramName] = positional[posCursor++]
    }
  }

  const rawType = fields.type === undefined ? 0 : evaluateValue(fields.type, bindings, depth + 1, resolving)
  let oscType
  if (typeof rawType === 'number') {
    if (!Number.isInteger(rawType) || rawType < 0 || rawType > 6) {
      throw new DslError('osc() type must resolve to a supported oscKind value (0-6)', call.loc)
    }
    oscType = rawType
  } else if (typeof rawType === 'string') {
    const kindName = rawType.startsWith('oscKind.') ? rawType.slice('oscKind.'.length) : rawType
    if (!(kindName in OSC_KINDS)) {
      throw new DslError(`osc() type must resolve to a supported oscKind value; got "${rawType}"`, call.loc)
    }
    oscType = OSC_KINDS[kindName]
  } else {
    throw new DslError('osc() type must resolve to a supported oscKind value', call.loc)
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
function evaluateValue(value, bindings, oscDepth = 0, resolving = []) {
  if (Array.isArray(value)) return value.map((item) => evaluateValue(item, bindings, oscDepth, resolving))
  if (!value || typeof value !== 'object') return value
  if (value.kind === 'surface') return value
  if (value.kind === 'Call') {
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
      if (binding.resolved) return binding.value
      if (resolving.includes(value.name)) {
        throw new DslError(`Automation cycle detected: ${[...resolving, value.name].join(' -> ')}`, value.loc)
      }
      binding.value = evaluateValue(binding.expr, bindings, oscDepth, [...resolving, value.name])
      binding.resolved = true
      return binding.value
    }
    if (bindings.pendingNames?.has(value.name)) {
      throw new DslError(`Variable used before assignment: '${value.name}'`, value.loc)
    }
    return value.name
  }
  if (value.kind === 'vector') {
    const components = value.values.map((item) => evaluateValue(item, bindings, 0, resolving))
    if (components.length !== value.width || components.some((item) => typeof item !== 'number')) {
      throw new DslError(`vec${value.width} requires ${value.width} numeric values`, value.loc)
    }
    return components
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

function jsonCloneNumber(value) {
  return JSON.parse(JSON.stringify(value))
}

function resolveArgValue(node, bindings, value) {
  if (typeof value !== 'number') return value
  if (Number.isFinite(value) && !Object.is(value, -0)) return value
  if (node?.kind !== 'identifier') return value
  return bindings.get(node.name)?.kind === 'value' ? jsonCloneNumber(value) : value
}

function resolveArgs(args, bindings, call, definition) {
  return args.map((arg, index) => {
    const chain = boundExpression(arg.value, bindings)
    if (definition && chain?.kind === 'Chain' && chain.calls.some(entry =>
      entry.kind !== 'Call' || entry.name === 'read' || entry.name === 'read3d')) {
      const name = definition?.paramAliases?.[arg.name] ?? arg.name ?? definition?.paramNames[index]
      throw new DslError(`Chain for argument '${name}' in ${call.name}() may contain only effect calls`, chain.loc, 'S001')
    }
    return { ...arg, value: resolveArgValue(arg.value, bindings, evaluateValue(arg.value, bindings)) }
  })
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
    } else if (partial) {
      if (partial.kind !== 'partial') throw new DslError(`Binding "${call.name}" is not callable`, call.loc)
      call = mergePartial(partial.call, call)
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
      params = definition.normalizeArguments(args, { allowNonFiniteNumber: true })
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
      return compileChain(chain, bindings)
    } finally {
      bindings.pendingNames = null
    }
  })
  declareThrough(Infinity)

  let lastWrittenSurface = null
  for (const chain of chains) {
    for (const step of chain.steps) if (step.kind === 'write') lastWrittenSurface = step.surface
  }
  const renderSurface = ast.render?.name ?? lastWrittenSurface
  if (!renderSurface) throw new DslError('No render surface specified and no write() found - add render(oN) or write(oN)', ast.loc)

  return Object.freeze({ search: Object.freeze(ast.search.slice()), chains: Object.freeze(chains), renderSurface, ast })
}
