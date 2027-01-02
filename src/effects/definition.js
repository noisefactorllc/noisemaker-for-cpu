import { DISCRETE_INT_LIMIT } from '../dsl/discrete-int.js'
import { isAutomationValue } from '../runtime/automation.js'
import { isStateParameter } from '../runtime/state-parameter.js'

// Hard removal date for every deprecated parameter alias, mirroring upstream's
// ALIAS_EOL_DATE (shaders/src/lang/paramAliases.js).
export const ALIAS_EOL_DATE = '2028-06-01'

export const PORTABLE_FORMAT = 'noisemaker-portable-effect'
export const PORTABLE_VERSION = 2

const TILING_MODES = new Set(['exact', 'overlap', 'none'])
const LOOP_LEVELS = new Set(['noise', 'exact'])
const RADIUS_PX_KEYS = new Set(['px', 'renderScale'])
const RADIUS_PARAM_KEYS = new Set(['param', 'scale', 'add', 'min', 'max', 'abs', 'renderScale'])
const RADIUS_COMBINE_KEYS = new Set(['max', 'sum', 'prod'])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateSamplingRadius(spec, globalsMap, basePath = 'samplingRadius', depth = 0) {
  if (depth > 8) {
    throw new TypeError(`${basePath} exceeds maximum nesting depth`)
  }
  if (typeof spec === 'number') {
    if (!Number.isFinite(spec) || spec < 0) {
      throw new TypeError(`${basePath} must be a non-negative finite number`)
    }
    return
  }
  if (!isRecord(spec)) {
    throw new TypeError(`${basePath} must be a non-negative number or a radius expression object`)
  }
  const keys = Object.keys(spec)
  if (keys.length === 0) {
    throw new TypeError(`${basePath} must not be empty`)
  }
  const hasPx = Object.hasOwn(spec, 'px')
  const hasParam = Object.hasOwn(spec, 'param')
  const combineKey = (!hasPx && !hasParam) ? keys.find((k) => RADIUS_COMBINE_KEYS.has(k)) : undefined
  const formCount = (hasPx ? 1 : 0) + (hasParam ? 1 : 0) + (combineKey ? 1 : 0)
  if (formCount !== 1) {
    throw new TypeError(`${basePath} must specify exactly one of px, param, max, sum, or prod`)
  }
  if (hasPx) {
    for (const key of keys) {
      if (!RADIUS_PX_KEYS.has(key)) {
        throw new TypeError(`${basePath}.${key} is not a recognized pixel-radius field`)
      }
    }
    if (typeof spec.px !== 'number' || !Number.isFinite(spec.px) || spec.px < 0) {
      throw new TypeError(`${basePath}.px must be a non-negative finite number`)
    }
    if (spec.renderScale !== undefined && typeof spec.renderScale !== 'boolean') {
      throw new TypeError(`${basePath}.renderScale must be a boolean`)
    }
    return
  }
  if (hasParam) {
    for (const key of keys) {
      if (!RADIUS_PARAM_KEYS.has(key)) {
        throw new TypeError(`${basePath}.${key} is not a recognized parameter-radius field`)
      }
    }
    if (typeof spec.param !== 'string' || spec.param.length === 0) {
      throw new TypeError(`${basePath}.param must be a non-empty parameter name`)
    }
    if (isRecord(globalsMap) && !Object.hasOwn(globalsMap, spec.param)) {
      throw new TypeError(`${basePath}.param names '${spec.param}', which is not declared in globals`)
    }
    for (const numKey of ['scale', 'add', 'min', 'max']) {
      if (spec[numKey] !== undefined && (typeof spec[numKey] !== 'number' || !Number.isFinite(spec[numKey]))) {
        throw new TypeError(`${basePath}.${numKey} must be a finite number`)
      }
    }
    if (typeof spec.min === 'number' && spec.min < 0) {
      throw new TypeError(`${basePath}.min must be non-negative`)
    }
    if (typeof spec.max === 'number' && spec.max < 0) {
      throw new TypeError(`${basePath}.max must be non-negative`)
    }
    if (typeof spec.min === 'number' && typeof spec.max === 'number' && spec.min > spec.max) {
      throw new TypeError(`${basePath}.min (${spec.min}) must not exceed max (${spec.max})`)
    }
    for (const boolKey of ['abs', 'renderScale']) {
      if (spec[boolKey] !== undefined && typeof spec[boolKey] !== 'boolean') {
        throw new TypeError(`${basePath}.${boolKey} must be a boolean`)
      }
    }
    return
  }
  for (const key of keys) {
    if (key !== combineKey) {
      throw new TypeError(`${basePath}.${key} is not allowed alongside '${combineKey}'`)
    }
  }
  const items = spec[combineKey]
  if (!Array.isArray(items) || items.length === 0) {
    throw new TypeError(`${basePath}.${combineKey} must be a non-empty array of radius expressions`)
  }
  for (let i = 0; i < items.length; i += 1) {
    validateSamplingRadius(items[i], globalsMap, `${basePath}.${combineKey}.${i}`, depth + 1)
  }
}

// Radius `param` references may name a parameter declared either in `params`
// (runtime definition shape) or in `globals` (portable/upstream shape). A
// definition is allowed to carry both, so the declared set is the merge of the
// two rather than whichever one happens to be present first.
export function declaredRadiusParams(spec) {
  if (!isRecord(spec)) return null
  const params = isRecord(spec.params) ? spec.params : null
  const globals = isRecord(spec.globals) ? spec.globals : null
  if (params && globals) return { ...globals, ...params }
  return params ?? globals ?? null
}

export function validateTilingAndLoopMetadata(spec, globalsMap = null) {
  const { tiling, tilingReason, samplingRadius, loopLevel } = spec
  if (tiling === undefined || tiling === null) {
    if (tilingReason !== undefined && tilingReason !== null) {
      throw new TypeError('tilingReason requires tiling: "none"')
    }
    if (samplingRadius !== undefined && samplingRadius !== null) {
      throw new TypeError('samplingRadius requires a tiling declaration')
    }
  } else {
    if (typeof tiling !== 'string' || !TILING_MODES.has(tiling)) {
      throw new TypeError(`Invalid tiling "${tiling}"; expected one of exact, overlap, none`)
    }
    if (tiling === 'exact') {
      if (tilingReason !== undefined && tilingReason !== null) {
        throw new TypeError('tilingReason is only allowed when tiling is "none"')
      }
      if (samplingRadius !== undefined && samplingRadius !== null && samplingRadius !== 0) {
        throw new TypeError('samplingRadius must be 0 or omitted when tiling is "exact"')
      }
    } else if (tiling === 'overlap') {
      if (tilingReason !== undefined && tilingReason !== null) {
        throw new TypeError('tilingReason is only allowed when tiling is "none"')
      }
      if (samplingRadius === undefined || samplingRadius === null) {
        throw new TypeError('samplingRadius is required when tiling is "overlap"')
      }
      validateSamplingRadius(samplingRadius, globalsMap)
    } else if (tiling === 'none') {
      if (typeof tilingReason !== 'string' || tilingReason.trim().length === 0) {
        throw new TypeError('tilingReason must be a non-empty string when tiling is "none"')
      }
      if (samplingRadius !== undefined && samplingRadius !== null) {
        throw new TypeError('samplingRadius must be omitted when tiling is "none"')
      }
    }
  }
  if (loopLevel !== undefined && loopLevel !== null && (typeof loopLevel !== 'string' || !LOOP_LEVELS.has(loopLevel))) {
    throw new TypeError(`Invalid loopLevel "${loopLevel}"; expected one of noise, exact`)
  }
}

function normalizePasses(spec) {
  if (Array.isArray(spec.passes)) return spec.passes
  if (spec.format === PORTABLE_FORMAT && spec.passes && typeof spec.passes === 'object') {
    return Object.entries(spec.passes).map(([name, pass]) => ({ name, ...pass }))
  }
  return null
}

const STARTER_PIPELINE_INPUTS = new Set([
  'inputTex', 'inputTex3d', 'inputGeo',
  'inputXyz', 'inputVel', 'inputRgba',
  'src',
  'o0', 'o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7',
])

function consumesPipelineInput(passes, textures) {
  return passes.some((pass) =>
    pass && typeof pass === 'object' && pass.inputs && Object.values(pass.inputs).some((val) =>
      STARTER_PIPELINE_INPUTS.has(val) ||
      (typeof val === 'string' && val.startsWith('global_') && !Object.hasOwn(textures ?? {}, val)),
    ),
  )
}

export function isStarterDefinition(definition) {
  if (!definition) return false
  if (typeof definition.starter === 'boolean') return definition.starter
  if (definition.kind === 'generator') return true
  if (definition.kind !== 'mixer') return false
  // A portable v2 definition carries its passes as a name-keyed map; normalize it
  // the same way EffectDefinition does so the derived verdict matches `starter`.
  // Anything else (absent, a number, a string) is not a set of passes that can
  // pull a pipeline input: treat it as empty instead of throwing out of
  // `passes.some`, because this verdict is derived for untrusted definitions.
  const passes = Array.isArray(definition.passes)
    ? definition.passes
    : (definition.format === PORTABLE_FORMAT && definition.passes && typeof definition.passes === 'object'
      ? Object.entries(definition.passes).map(([name, pass]) => ({ name, ...pass }))
      : [])
  if (passes.length === 0) return true
  return !consumesPipelineInput(passes, definition.textures)
}

function cloneValue(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(cloneValue))
  if (value && typeof value === 'object') {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)])))
  }
  return value
}

function enumValue(param, value, name) {
  if (typeof value === 'string') {
    const key = value.includes('.') ? value.split('.').at(-1) : value
    // Own keys only: inherited Object.prototype members (__proto__,
    // constructor, toString, ...) are not choices.
    if (!Object.hasOwn(param.choices ?? {}, key) || param.choices[key] === null) {
      const choices = Object.entries(param.choices ?? {}).filter(([, item]) => item !== null).map(([choice]) => choice)
      throw new TypeError(`Parameter "${name}" must be one of ${choices.join(', ')}`)
    }
    return param.choices[key]
  }
  return value
}

function colorValue(value, name) {
  if (typeof value === 'string') {
    const match = value.match(/^#([\da-f]{6}|[\da-f]{8})$/i)
    if (!match) throw new TypeError(`Parameter "${name}" must be an RGB or RGBA color`)
    const channels = match[1].match(/../g)
    return channels.map((channel) => Number.parseInt(channel, 16) / 255)
  }
  return value
}

function isTupleComponent(value, options) {
  return typeof value === 'number' || (value === null && options?.allowDslTupleValues)
}

function normalizeValue(param, value, name, options) {
  if (isStateParameter(value) && ['float', 'int', 'bool', 'boolean', 'enum', 'member', 'palette'].includes(param.type)) {
    return cloneValue(value)
  }
  // An `osc(...)` automation value (numeric params only, matching upstream's
  // uniformSpecs contract) is kept as-is here and resolved to a concrete number
  // per render in CpuRenderer.effectParams; static values validate as before.
  if (isAutomationValue(value) && (param.type === 'float' || param.type === 'int')) {
    return cloneValue(value)
  }
  if (options?.allowDslArray &&
      Array.isArray(value) && value.kind !== 'color' && value.kind !== 'vector' &&
      value.every((item) => typeof item === 'number' || item === null)) {
    return cloneValue(value)
  }
  switch (param.type) {
    case 'float':
      // A float parameter may declare inline choices (the `rotation` parameter of the
      // palette filters). Upstream's validator resolves a bare identifier against them
      // and its unparser writes the choice name, so they resolve here as for `int`.
      value = param.choices ? enumValue(param, value, name) : value
      if (options?.allowNonFiniteNumber && (typeof value === 'number' || value === null)) break
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`Parameter "${name}" must be a finite number`)
      break
    case 'int':
      value = param.choices ? enumValue(param, value, name) : value
      if (options?.allowNonFiniteNumber && (typeof value === 'number' || value === null)) break
      if (typeof value !== 'number' || !(options?.allowFractionalInt ? Number.isFinite(value) : Number.isInteger(value))) {
        throw new TypeError(`Parameter "${name}" must be an integer`)
      }
      if (Math.abs(value) >= DISCRETE_INT_LIMIT) {
        throw new RangeError(`Parameter "${name}" must satisfy |value| < ${DISCRETE_INT_LIMIT}`)
      }
      if (value === 0) value = 0
      break
    case 'bool':
    case 'boolean':
      if (typeof value !== 'boolean') throw new TypeError(`Parameter "${name}" must be boolean`)
      break
    case 'color':
      value = colorValue(value, name)
      if (!Array.isArray(value) || (value.length !== 3 && value.length !== 4) || value.some((item) => !isTupleComponent(item, options))) {
        throw new TypeError(`Parameter "${name}" must be an RGB or RGBA color`)
      }
      break
    case 'vec2':
    case 'vec3':
    case 'vec4': {
      const width = Number(param.type.at(-1))
      if (!Array.isArray(value) || value.length !== width || value.some((item) => !(
        isTupleComponent(item, options) || (param.type === 'vec3' && isAutomationValue(item))
      ))) {
        throw new TypeError(`Parameter "${name}" must be a ${param.type}`)
      }
      break
    }
    case 'mat3':
      if (!Array.isArray(value) || value.length !== 9 || value.some((item) => (
        options?.allowDslTupleValues ? !isTupleComponent(item, options) : !Number.isFinite(item)
      ))) {
        throw new TypeError(`Parameter "${name}" must be a mat3`)
      }
      break
    case 'enum': {
      value = enumValue(param, value, name)
      if (options?.allowNonFiniteNumber && (typeof value === 'number' || value === null)) break
      if (typeof value !== 'number') throw new TypeError(`Parameter "${name}" must be an enum value`)
      break
    }
    case 'member':
    case 'palette':
      value = enumValue(param, value, name)
      if (options?.allowNonFiniteNumber && (typeof value === 'number' || value === null)) break
      if (typeof value !== 'number' || !(options?.allowFractionalInt ? Number.isFinite(value) : Number.isInteger(value))) {
        throw new TypeError(`Parameter "${name}" must be an enum value`)
      }
      break
    case 'string': {
      if (typeof value !== 'string') throw new TypeError(`Parameter "${name}" must be a string`)
      if (param.choices) {
        const key = value.includes('.') ? value.split('.').at(-1) : value
        // Own keys only: inherited Object.prototype members (__proto__,
        // constructor, toString, ...) are not choices.
        if (Object.hasOwn(param.choices, key)) value = param.choices[key]
        else if (!Object.values(param.choices).includes(value)) throw new TypeError(`Parameter "${name}" must be one of ${Object.keys(param.choices).join(', ')}`)
      }
      break
    }
    case 'surface':
      if (value === 'none' || value === null) return null
      if (value === 'inputTex') return Object.freeze({ kind: 'input' })
      if (!value || value.kind !== 'surface') throw new TypeError(`Parameter "${name}" must be a surface reference`)
      break
    case 'volume':
    case 'geometry':
      // Only DSL compilation may produce a null volume or geometry parameter:
      // upstream's validator leaves the value null there for a two-argument
      // read3d(vol0, geo0) consumed by the parameter (shaders/src/lang/
      // validator.js). Direct API calls still reject null.
      if (value === null && options?.dslNullUnset) return null
      if (typeof value !== 'string' || value.length === 0) throw new TypeError(`Parameter "${name}" must be a ${param.type} reference`)
      break
    default:
      throw new TypeError(`Unsupported parameter type "${param.type}"`)
  }
  if (typeof value === 'number') {
    if (param.min !== undefined && value < param.min) throw new RangeError(`Parameter "${name}" must be at least ${param.min}`)
    if (param.max !== undefined && value > param.max) throw new RangeError(`Parameter "${name}" must be at most ${param.max}`)
  }
  return cloneValue(value)
}

// A deprecated alias for `name`, or null. Only the alias table's own keys
// count: inherited Object.prototype members (`constructor`, `toString`, ...)
// are not aliases, so a declared parameter carrying one of those names keeps
// its own name instead of being rewritten to an inherited function.
// Only a non-empty string target names another parameter; a numeric, undefined
// or empty target names nothing, leaving the supplied name as written, exactly
// as the DSL compiler's paramAliasOf decides it. A name the definition also
// declares is that parameter, not an alias, so it keeps its own slot.
function aliasTarget(paramAliases, name, params) {
  if (!paramAliases || !Object.hasOwn(paramAliases, name)) return null
  if (params && Object.hasOwn(params, name)) return null
  const target = paramAliases[name]
  return typeof target === 'string' && target !== '' ? target : null
}

export class EffectDefinition {
  constructor(spec) {
    if (spec?.format !== undefined) {
      if (spec.format !== PORTABLE_FORMAT) {
        throw new TypeError(`Unsupported effect definition format "${spec.format}"; expected "${PORTABLE_FORMAT}"`)
      }
      if (spec.version !== PORTABLE_VERSION) {
        throw new TypeError(`Unsupported portable effect version "${spec.version}"; supported version is ${PORTABLE_VERSION}`)
      }
    }
    if (!spec?.namespace || !spec?.func) throw new TypeError('Effect definition requires namespace and func')
    if (!['generator', 'filter', 'mixer'].includes(spec.kind)) throw new TypeError(`Invalid effect kind "${spec.kind}"`)
    const rawPasses = normalizePasses(spec)
    if (!Array.isArray(rawPasses) || rawPasses.length === 0) throw new TypeError('Effect definition requires at least one pass')

    this.namespace = spec.namespace
    this.func = spec.func
    this.id = `${spec.namespace}/${spec.func}`
    if (spec.format !== undefined) {
      this.format = spec.format
      this.version = spec.version
    }
    this.kind = spec.kind
    this.domain = spec.domain ?? 'image'
    if (!['image', 'volume-generator', 'volume-filter', 'volume-renderer', 'loop-begin', 'loop-end'].includes(this.domain)) {
      throw new TypeError(`Invalid effect domain "${this.domain}"`)
    }
    // CPU-only stateful/particle effects re-run their passes `params.iterationCount.default`
    // times per frame. Surfaced here (not just on the raw snapshot record) so renderer and
    // tooling code that walks the runtime catalog can skip or special-case them without a
    // second lookup against the generated snapshot.
    this.iterated = spec.iterated === true
    this.name = spec.name ?? spec.func
    this.tags = cloneValue(spec.tags ?? [])
    this.description = spec.description ?? ''
    this.params = cloneValue(spec.params ?? {})
    this.paramNames = Object.freeze(Object.keys(this.params))
    // A CPU pixel kernel writes the same Surface whether the upstream fragment
    // equivalent calls it a color attachment or a compute storage target.
    this.passes = cloneValue(rawPasses.map((pass) =>
      pass.storageTextures && !Object.keys(pass.outputs ?? {}).length
        ? { ...pass, outputs: pass.storageTextures }
        : pass))
    this.textures = cloneValue(spec.textures ?? {})
    this.externalTexture = spec.externalTexture ?? null
    for (const field of ['outputTex', 'outputTex3d', 'outputGeo', 'outputXyz', 'outputVel', 'outputRgba']) {
      const name = spec[field]
      if (name === undefined) continue
      if (typeof name !== 'string' || !name.trim()) {
        throw new TypeError(`"${field}" must be a non-empty string`)
      }
      this[field] = name
    }
    this.loopRole = spec.loopRole ?? null
    this.cooperatingGroups = Array.isArray(spec.cooperatingGroups) ? cloneValue(spec.cooperatingGroups) : null
    validateTilingAndLoopMetadata(spec, declaredRadiusParams(spec))
    this.tiling = spec.tiling ?? null
    this.tilingReason = spec.tilingReason ?? null
    this.samplingRadius = spec.samplingRadius !== undefined ? cloneValue(spec.samplingRadius) : null
    this.loopLevel = spec.loopLevel ?? null
    this.includes = Array.isArray(spec.includes) ? cloneValue(spec.includes) : null
    this.starter = typeof spec.starter === 'boolean'
      ? spec.starter
      : (this.kind === 'generator' || (this.kind === 'mixer' && !consumesPipelineInput(this.passes, this.textures)))
    // Deprecated parameter names, mirroring upstream's `paramAliases`
    // (shaders/src/lang/paramAliases.js): named arguments using an old name
    // resolve to the new name, and a directly supplied new-name value wins.
    // Frozen like the rest of the shared metadata: the map rewrites argument
    // names at compile time, so leaving it mutable would let any caller retarget
    // a later compile by editing a catalog definition in place.
    this.paramAliases = spec.paramAliases ? Object.freeze({ ...spec.paramAliases }) : null
    Object.freeze(this)
  }

  normalizeArguments(args, options) {
    // A declared `__proto__` parameter must stay an ordinary own key instead of
    // setting the prototype, so it is written as a data property.
    const values = {}
    const setValue = (key, value) => {
      if (key === '__proto__') Object.defineProperty(values, key, { value, writable: true, enumerable: true, configurable: true })
      else values[key] = value
    }
    for (const name of this.paramNames) {
      const param = this.params[name]
      if ('default' in param) setValue(name, normalizeValue(param, param.default, name, options))
    }
    // A hole or a non-object entry has no name/value to read; report it as the
    // malformed argument it is instead of failing on a property dereference.
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index]
      if (arg === null || typeof arg !== 'object') {
        throw new TypeError(`Argument ${index + 1} for ${this.id} must be an object with name and value`)
      }
    }
    const named = args.length > 0 && args[0].name !== null
    // Deprecated aliases resolve exactly as upstream's resolveParamAliases: an
    // alias present without its canonical name migrates the value; with both
    // present the canonical name wins; the alias is always consumed. Only
    // named arguments participate, matching upstream's kwarg-only resolution.
    const canonicalSupplied = new Set()
    const aliasWarned = new Set()
    // A repeated target keeps its last supply, as a canonical name does; the
    // compiler's resolveParamAliases applies the same rule, so a definition
    // and the DSL cannot disagree about which duplicate value wins.
    const lastAliasIndex = new Map()
    // Resolved once so the canonical-wins and deprecation-warning paths agree
    // with the name each argument actually binds to.
    const boundName = (suppliedName) => aliasTarget(this.paramAliases, suppliedName, this.params) ?? suppliedName
    if (named) {
      for (const arg of args) {
        if (arg.value !== undefined && arg.name !== null) canonicalSupplied.add(arg.name)
      }
      for (let index = 0; index < args.length; index += 1) {
        const target = args[index].name === null ? null : aliasTarget(this.paramAliases, args[index].name, this.params)
        if (target !== null && args[index].value !== undefined) lastAliasIndex.set(target, index)
      }
    }
    for (let index = 0; index < args.length; index += 1) {
      const suppliedName = named ? args[index].name : this.paramNames[index]
      const name = named ? boundName(suppliedName) : suppliedName
      // Own keys only: inherited Object.prototype members (__proto__,
      // constructor, toString, ...) are not parameters.
      if (!name || !Object.hasOwn(this.params, name)) {
        const badName = suppliedName ?? `argument ${index + 1}`
        throw new TypeError(`Unknown parameter "${badName}" for ${this.id}; accepted: ${this.paramNames.join(', ')}`)
      }
      if (named) {
        // An alias argument migrates its value to the canonical name unless
        // that name was also supplied directly; the canonical name wins.
        // Every alias hit warns, as upstream's S007 diagnostic does.
        if (suppliedName !== name) {
          if (args[index].value !== undefined && !aliasWarned.has(suppliedName)) {
            aliasWarned.add(suppliedName)
            console.warn(`param '${suppliedName}' is deprecated, use '${name}' instead. Aliases will be removed on ${ALIAS_EOL_DATE}.`)
          }
          // Last supply wins, and an alias yields to the canonical name even
          // when the canonical name comes first.
          if (args[index].value !== undefined && !canonicalSupplied.has(name) && lastAliasIndex.get(name) === index) {
            setValue(name, normalizeValue(this.params[name], args[index].value, name, options))
          }
          continue
        }
        if (args[index].value === undefined) continue
        setValue(name, normalizeValue(this.params[name], args[index].value, name, options))
        continue
      }
      if (args[index].value === undefined) continue
      setValue(name, normalizeValue(this.params[name], args[index].value, name, options))
    }
    for (const name of this.paramNames) {
      if (!Object.hasOwn(values, name)) throw new TypeError(`Missing required parameter "${name}" for ${this.id}`)
    }
    return Object.freeze(values)
  }
}
