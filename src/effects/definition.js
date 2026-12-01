import { isAutomationValue } from '../runtime/automation.js'

// Hard removal date for every deprecated parameter alias, mirroring upstream's
// ALIAS_EOL_DATE (shaders/src/lang/paramAliases.js).
const ALIAS_EOL_DATE = '2027-06-01'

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
    if (!(key in (param.choices ?? {})) || param.choices[key] === null) {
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

function normalizeValue(param, value, name, options) {
  // An `osc(...)` automation value (numeric params only, matching upstream's
  // uniformSpecs contract) is kept as-is here and resolved to a concrete number
  // per render in CpuRenderer.effectParams; static values validate as before.
  if (isAutomationValue(value) && (param.type === 'float' || param.type === 'int')) {
    return cloneValue(value)
  }
  switch (param.type) {
    case 'float':
      // A float parameter may declare inline choices (the `rotation` parameter of the
      // palette filters). Upstream's validator resolves a bare identifier against them
      // and its unparser writes the choice name, so they resolve here as for `int`.
      value = param.choices ? enumValue(param, value, name) : value
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`Parameter "${name}" must be a finite number`)
      break
    case 'int':
      value = param.choices ? enumValue(param, value, name) : value
      if (typeof value !== 'number' || !Number.isInteger(value)) throw new TypeError(`Parameter "${name}" must be an integer`)
      break
    case 'bool':
    case 'boolean':
      // Upstream evaluates a boolean parameter from a Number argument with
      // `value !== 0`, so finite and non-finite numbers alike coerce; a
      // `let`-bound non-finite Number already JSON-cloned to null, which
      // coerces true the same way. The direct JS API keeps boolean-only
      // validation when the option is unset.
      if (options?.allowNonFiniteNumber && (typeof value === 'number' || value === null)) value = value !== 0
      if (typeof value !== 'boolean') throw new TypeError(`Parameter "${name}" must be boolean`)
      break
    case 'color':
      value = colorValue(value, name)
      if (!Array.isArray(value) || (value.length !== 3 && value.length !== 4) || value.some((item) => typeof item !== 'number')) {
        throw new TypeError(`Parameter "${name}" must be an RGB or RGBA color`)
      }
      break
    case 'vec2':
    case 'vec3':
    case 'vec4': {
      const width = Number(param.type.at(-1))
      if (!Array.isArray(value) || value.length !== width || value.some((item) => typeof item !== 'number')) {
        throw new TypeError(`Parameter "${name}" must be a ${param.type}`)
      }
      break
    }
    case 'mat3':
      if (!Array.isArray(value) || value.length !== 9 || value.some((item) => typeof item !== 'number' || !Number.isFinite(item))) {
        throw new TypeError(`Parameter "${name}" must be a mat3`)
      }
      break
    case 'enum': {
      value = enumValue(param, value, name)
      if (typeof value !== 'number') throw new TypeError(`Parameter "${name}" must be an enum value`)
      break
    }
    case 'member':
    case 'palette':
      value = enumValue(param, value, name)
      // Upstream passes a non-finite Number argument through and resolves a
      // `let`-bound one to its JSON-cloned null; the DSL compiler sets
      // allowNonFiniteNumber to permit both. The direct JS API keeps
      // integer-only validation when the option is unset.
      if (options?.allowNonFiniteNumber && (value === null || (typeof value === 'number' && !Number.isFinite(value)))) break
      if (typeof value !== 'number' || !Number.isInteger(value)) throw new TypeError(`Parameter "${name}" must be an enum value`)
      break
    case 'string': {
      if (typeof value !== 'string') throw new TypeError(`Parameter "${name}" must be a string`)
      if (param.choices) {
        const key = value.includes('.') ? value.split('.').at(-1) : value
        if (key in param.choices) value = param.choices[key]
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

export class EffectDefinition {
  constructor(spec) {
    if (!spec?.namespace || !spec?.func) throw new TypeError('Effect definition requires namespace and func')
    if (!['generator', 'filter', 'mixer'].includes(spec.kind)) throw new TypeError(`Invalid effect kind "${spec.kind}"`)
    if (!Array.isArray(spec.passes) || spec.passes.length === 0) throw new TypeError('Effect definition requires at least one pass')

    this.namespace = spec.namespace
    this.func = spec.func
    this.id = `${spec.namespace}/${spec.func}`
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
    this.passes = cloneValue(spec.passes.map((pass) =>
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
    // Deprecated parameter names, mirroring upstream's `paramAliases`
    // (shaders/src/lang/paramAliases.js): named arguments using an old name
    // resolve to the new name, and a directly supplied new-name value wins.
    this.paramAliases = spec.paramAliases ? { ...spec.paramAliases } : null
    Object.freeze(this)
  }

  // `options.allowNonFiniteNumber` is set by the DSL compiler: upstream's
  // validator passes non-finite and JSON-cloned `let`-bound numeric arguments
  // through bool/member/palette validation. Unset, the direct JS API validates
  // exactly as before.
  normalizeArguments(args, options = {}) {
    const values = {}
    for (const name of this.paramNames) {
      const param = this.params[name]
      if ('default' in param) values[name] = normalizeValue(param, param.default, name, options)
    }
    const named = args.length > 0 && args[0].name !== null
    // Deprecated aliases resolve exactly as upstream's resolveParamAliases: an
    // alias present without its canonical name migrates the value; with both
    // present the canonical name wins; the alias is always consumed. Only
    // named arguments participate, matching upstream's kwarg-only resolution.
    const canonicalSupplied = new Set()
    const aliasWarned = new Set()
    if (named) {
      for (const arg of args) {
        if (arg.value !== undefined && arg.name !== null) canonicalSupplied.add(arg.name)
      }
    }
    for (let index = 0; index < args.length; index += 1) {
      const suppliedName = named ? args[index].name : this.paramNames[index]
      const name = named ? (this.paramAliases?.[suppliedName] ?? suppliedName) : suppliedName
      if (!name || !(name in this.params)) {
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
            if (!canonicalSupplied.has(name)) {
              values[name] = normalizeValue(this.params[name], args[index].value, name, options)
            }
          }
          continue
        }
        if (args[index].value === undefined) continue
        values[name] = normalizeValue(this.params[name], args[index].value, name, options)
        continue
      }
      if (args[index].value === undefined) continue
      values[name] = normalizeValue(this.params[name], args[index].value, name, options)
    }
    for (const name of this.paramNames) {
      if (!(name in values)) throw new TypeError(`Missing required parameter "${name}" for ${this.id}`)
    }
    return Object.freeze(values)
  }
}
