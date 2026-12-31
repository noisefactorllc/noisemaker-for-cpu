import { compileDsl } from '../dsl/compiler.js'
import { extractShadersPragma, resolveLegacyEdition } from '../dsl/shaders-pragma.js'
import { defaultLegacyShadersProvider } from '../effects/legacy-1x.js'
import { bindCanonicalKernel } from '../csl/glsl-kernel.js'
import { BufferPool } from './buffer-pool.js'
import { blendPassOutput, runPass, runPassAsync, viewportSpan } from './pass-runner.js'
import { RenderResult } from './render-result.js'
import { FrameExportQueue } from './frame-export.js'
import { CpuFrameExportAdapter } from './cpu-frame-export.js'
import { displayP3ToSrgb } from './display-p3-conversion.js'
import { SinkManager } from './sink.js'
import { Surface } from './surface.js'
import { quantizeTexture } from './texture-format.js'
import { renderCanonicalWormOverlay } from '../effects/cpu/worm-overlay.js'
import { resolveScatterAdapter } from '../effects/cpu/scatter-registry.js'
import { resolveMeshAdapter } from '../effects/cpu/mesh-render.js'
import { externalDataSurface } from './external-textures.js'
import { emptyMeshData, positionsAsPackedTexels } from './external-input.js'
import { isBoundValue, resolveAutomationUniform } from './automation.js'
import { CAMERA_FIELDS, ProgramCamera, validateProgramCamera } from './camera-contract.js'
import { ViewContext } from './view-context.js'
import { isStateParameter, resolveStateParameter } from './state-parameter.js'
import { paletteData } from '../effects/generated/canonical-adapter-data.js'
import { computeIterationGroups, isParticleStateName, isSurfaceIo, iterationTime, ITERATION_DELTA_TIME } from './iteration.js'
import { isCooperatingGroupShared, isSharedParticleResource } from './state-scope.js'

const RADIAN_ROTATION_RENDERERS = new Set([
  'render/renderLandscape3d',
  'render/pointsRender',
  'render/pointsBillboardRender',
])

function withRotationRadians(effectId, uniforms) {
  if (!effectId || !RADIAN_ROTATION_RENDERERS.has(effectId)) return uniforms
  const degrees = uniforms.rotation
  if (typeof degrees === 'number') {
    uniforms.rotation = (degrees * Math.PI) / 180
  } else if (Array.isArray(degrees) || ArrayBuffer.isView(degrees)) {
    uniforms.rotation = Array.from(degrees, (d) => (d * Math.PI) / 180)
  }
  return uniforms
}

// Pass an isolated sink failure to the sink that threw it. A sink opts in
// with an optional onError(error) method, for example to end an output whose
// new size it cannot send. Rendering and the other sinks continue either way.
function reportSinkError(error, sink) {
  if (typeof sink?.onError === 'function') sink.onError(error)
}

// Fallback size/format for a group-scoped particle-state texture (`global_xyz`/`global_vel`/
// `global_rgba`/`global_life_data`/`global_*_trail`) that nobody in its iteration group declares
// in `definition.textures` (e.g. a `points/*` effect used without a `pointsEmit` ahead of it).
// Sized from the REFERENCING step's own `stateSize` param when it has one (never the screen-size
// fallback — an undeclared particle buffer is agent-count-shaped, not image-shaped) and 256
// otherwise, matching every declared `{param:'stateSize', default:256}` spec in the real catalog.
const PARTICLE_STATE_FALLBACK_SIZE = 256
const PARTICLE_STATE_FALLBACK_FORMATS = {
  global_xyz: 'rgba32f',
  global_vel: 'rgba32f',
  global_rgba: 'rgba8',
  global_life_data: 'rgba16f',
}

function particleStateFallbackFormat(name) {
  return PARTICLE_STATE_FALLBACK_FORMATS[name] ?? 'rgba16f'
}

// The value every JOINING step in a group must inherit for its own `stateSize` (both for sizing
// any group-scoped particle texture it declares and for its own `stateSize` uniform binding) —
// `undefined` for an ungrouped/single-step group (nothing to inherit from) or when the owner
// itself declares no `stateSize` param. See `initializeGroupStepState`'s doc comment for why
// this must be unconditional (matches upstream marking a joining effect's `stateSize` control
// hidden/non-user-facing) and why it has to reach both the texture-sizing and uniform-binding
// paths, not just one.
function groupOwnerStateSize(group, renderOptions) {
  if (group.steps.length <= 1) return undefined
  // A particle group's owner is its pointsEmit step, which an animated input generator may precede.
  const owner = group.steps.find((step) => Object.hasOwn(step.definition?.textures ?? {}, 'global_xyz')) ?? group.steps[0]
  return resolveGroupParameter(owner, 'stateSize', renderOptions)
}

// A texture dimension spec reading the group's shared `stateSize` through the `inherit: true`
// flag (upstream's inherited texture dimension): it resolves against the scope's stateSize —
// `pointsEmit`'s value — and never the behavior's own default over it. Every particle behavior's
// `global_<behavior>_base_color` memory is sized this way, and several behaviors (flock,
// hydraulic, lenia, physarum) declare no `stateSize` global of their own.
function declaresInheritedStateSizeTextures(definition) {
  for (const texture of Object.values(definition.textures ?? {})) {
    for (const spec of [texture?.width, texture?.height]) {
      if (spec && typeof spec === 'object' && spec.inherit === true && spec.param === 'stateSize') return true
    }
  }
  return false
}

// Shared by `canonicalMrtDestinations` (non-iterated fast path) and `groupMrtDestinations`
// (iterated groups): every destination an MRT pass writes in one shared pixel loop must resolve
// to identical dimensions, or whichever destination is smaller would silently get scrambled by
// the larger loop's scatter stride.
function assertMrtDestinationsShareDimensions(definitionId, passName, destinations) {
  const [{ surface: first }] = destinations
  const mismatched = destinations.some(({ surface }) => surface.width !== first.width || surface.height !== first.height)
  if (mismatched) {
    const sizes = destinations.map(({ name, surface }) => `${name} (${surface.width}x${surface.height})`).join(', ')
    throw new Error(`${definitionId} pass "${passName}" MRT destinations must share dimensions: ${sizes}`)
  }
}

// Shared by `runGroupStepIterationSync`/`Async`'s end-of-iteration `selfTex`/`feedback` memcpy:
// `state.selfTexSurface` is allocated once (see `initializeGroupStepState`) from the step's own
// declared `outputTex` texture spec, and the group's real per-iteration `result` must resolve to
// that same size for the plain `Float32Array#set` copy that follows to be meaningful. Unreachable
// in the shipped catalog — `filter/convolutionFeedback` (the only selfTex reader) has its
// `outputTex` and `selfTex` placeholder resolve from that same texture spec, so they always
// match — but silently skipping the copy on a hypothetical future mismatch would leave selfTex
// permanently zero with no signal. Loud-failure convention (cf.
// `assertMrtDestinationsShareDimensions` above): name the effect and both sizes instead.
function assertSelfTexMatchesOutput(definitionId, result, selfTexSurface) {
  if (result.data.length === selfTexSurface.data.length) return
  throw new Error(`${definitionId} selfTex (${selfTexSurface.width}x${selfTexSurface.height}) must match the step's output (${result.width}x${result.height})`)
}

function assertRenderOptions(options) {
  const width = options.width ?? 512
  const height = options.height ?? 512
  if (!Number.isInteger(width) || width <= 0) throw new RangeError('width must be a positive integer')
  if (!Number.isInteger(height) || height <= 0) throw new RangeError('height must be a positive integer')
  const time = options.time ?? 0
  const seed = options.seed ?? 1
  if (!Number.isFinite(time)) throw new TypeError('time must be finite')
  if (!Number.isInteger(seed)) throw new TypeError('seed must be an integer')
  const oneShot = options.oneShot ?? 'ready'
  if (!['ready', 'initial'].includes(oneShot)) throw new TypeError('oneShot must be "ready" or "initial"')
  const deltaTime = options.deltaTime
  if (deltaTime !== undefined && !Number.isFinite(deltaTime)) throw new TypeError('deltaTime must be finite')
  return {
    width,
    height,
    time,
    ...(deltaTime !== undefined ? { deltaTime } : {}),
    frame: options.frame ?? 0,
    seed,
    externalTextures: options.externalTextures ?? {},
    externalInputs: options.externalInputs ?? null,
    seedSurfaces: options.seedSurfaces ?? null,
    oneShot,
  }
}

function isChainBundle(value) {
  return value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'image')
}

function chainBundle(value) {
  if (!isChainBundle(value)) return { image: value ?? null, volume: null, geometry: null, volumeSize: null }
  return value.image instanceof TextureBinding ? { ...value, imageBinding: value.image, image: value.image.surface } : value
}

const agentTextureFields = [
  ['outputXyz', 'inputXyz'],
  ['outputVel', 'inputVel'],
  ['outputRgba', 'inputRgba'],
]

// A published name denotes a texture across passes. Its physical Surface changes
// on a ping-pong write, but every alias must continue to read the same target.
export class TextureBinding {
  constructor(surface) {
    this.surface = surface
  }
}

function isGroupSharedParticleTex(definition, name, legacy1x = false) {
  return legacy1x ? isParticleStateName(name) : isSharedParticleResource(definition, name)
}

// Upstream scopes a global used by different effects to their chain only when
// they belong to the same cooperating group (or under shaders 1* legacy
// editions). A private storage target of repeated or unrelated effects stays
// local; particle targets already belong to their emitter's group and
// global_accum to its loop region.
function sharedStorageTargets(steps, legacy1x = false) {
  const targets = new Map()
  for (const step of steps) {
    if (step._skip === true) continue
    for (const pass of step.definition?.passes ?? []) {
      for (const name of Object.values(pass.storageTextures ?? {})) {
        if (name.startsWith('global_') && !isParticleStateName(name) && name !== 'global_accum') targets.set(name, step)
      }
    }
  }
  const shared = new Map()
  for (const [name, writer] of targets) {
    const users = new Set([writer.definition])
    let owner = writer
    for (const step of steps) {
      if (step._skip === true) continue
      const definition = step.definition
      if (!definition) continue
      if (!legacy1x && definition !== writer.definition && !isCooperatingGroupShared(writer.definition, definition, name)) {
        const hasDeclaredGroups = Array.isArray(writer.definition.cooperatingGroups) || Array.isArray(definition.cooperatingGroups)
        if (hasDeclaredGroups || (Object.hasOwn(writer.definition.textures ?? {}, name) && Object.hasOwn(definition.textures ?? {}, name))) continue
      }
      if (Object.hasOwn(definition.textures, name)) {
        owner = step
        users.add(definition)
      } else if (definition.passes.some(pass => [...Object.values(pass.inputs ?? {}), ...Object.values(pass.outputs ?? {})].includes(name)) ||
          ['outputTex', 'outputTex3d', 'outputGeo', 'outputXyz', 'outputVel', 'outputRgba'].some(field => definition[field] === name)) {
        users.add(definition)
      }
    }
    if (users.size > 1) shared.set(name, { owner, users, binding: new TextureBinding(null) })
  }
  return shared
}

function textureSurface(resource) {
  return resource instanceof TextureBinding ? resource.surface : resource
}

function chainSurfaces(value) {
  if (!isChainBundle(value)) return [value]
  return [textureSurface(value.image), value.volume, value.geometry, textureSurface(value.inputXyz), textureSurface(value.inputVel), textureSurface(value.inputRgba)]
}

function inheritVolumeSize(definition, params, inputBundle, step = null, legacy1x = false) {
  if (step?.inlineStarter && !legacy1x) return params
  const volume = inputBundle.volume
  if (!volume || !Object.hasOwn(params, 'volumeSize')) return params
  if (definition.domain !== 'volume-generator' && definition.domain !== 'volume-filter' && definition.domain !== 'volume-renderer') return params
  const volumeSize = volume.width
  if (volume.height !== volumeSize ** 2) {
    throw new Error(`${definition.id} input volume atlas expected ${volumeSize}x${volumeSize ** 2}, received ${volume.width}x${volume.height}`)
  }
  return params.volumeSize === volumeSize ? params : { ...params, volumeSize }
}

// The consumer-range spec upstream's expander builds for automation scaling
// (shaders/src/runtime/expander.js uniformSpecs): a float/int parameter without
// choices scales the 0..1 automation output into its declared min..max (0..100
// when undeclared); an int parameter with choices (a conditional selector) is
// only rounded to the selected integer, scaled into its declared range when it
// declares one. Everything else gets no spec, so an automation value resolves
// unscaled.
function automationParamSpec(param, legacy1x = false) {
  if (!param) return undefined
  if ((param.type === 'float' || param.type === 'int') && !param.choices) {
    return { type: param.type, min: param.min ?? 0, max: param.max ?? 100, ...(legacy1x ? { legacy1x: true } : {}) }
  }
  if (param.type === 'int' && param.choices) {
    const spec = { type: 'int', ...(legacy1x ? { legacy1x: true, legacyRound: true } : {}) }
    if (Number.isFinite(param.min) && Number.isFinite(param.max)) {
      spec.min = param.min
      spec.max = param.max
    }
    return spec
  }
  if (param.type === 'vec3') {
    const components = (bound) => {
      if (Number.isFinite(bound)) return [bound, bound, bound]
      if (Array.isArray(bound) && bound.length === 3 && bound.every(Number.isFinite)) return bound.slice()
      return null
    }
    const min = components(param.min)
    const max = components(param.max)
    return min && max ? { type: 'vec3', min, max } : undefined
  }
  return undefined
}

// The fixed allocation is shared with downstream consumers. An authored
// function must never resize a texture or change just its size uniform.
function allocationDefault(definition, name) {
  for (const texture of Object.values(definition.textures ?? {})) {
    for (const dimension of [texture.width, texture.height]) {
      if (dimension?.param === name || dimension?.screenDivide === name) {
        return dimension.paramDefault ?? dimension.default ?? definition.params[name].default
      }
    }
  }
  return undefined
}

function resolveEffectParameters(definition, params, renderOptions) {
  let hasDynamic = false
  for (const value of Object.values(params)) {
    if (isBoundValue(value) || isStateParameter(value)) {
      hasDynamic = true
      break
    }
  }
  if (!hasDynamic) return params
  const resolved = {}
  for (const [name, value] of Object.entries(params)) {
    if (isStateParameter(value)) {
      const param = definition.params[name]
      const allocation = !renderOptions.legacy1x && param.type === 'int' ? allocationDefault(definition, name) : undefined
      resolved[name] = allocation ?? resolveStateParameter(value, renderOptions, param)
    } else {
      resolved[name] = isBoundValue(value)
        ? resolveAutomationUniform(value, renderOptions.time, automationParamSpec(definition.params[name], Boolean(renderOptions.legacy1x)))
        : value
    }
  }
  return Object.freeze(resolved)
}

function resolveGroupParameter(step, name, renderOptions) {
  const value = step.params[name]
  if (!isStateParameter(value) && !isBoundValue(value)) return value
  return resolveEffectParameters(step.definition, { [name]: value }, renderOptions)[name]
}

function iterationGroups(chain, renderOptions) {
  return computeIterationGroups(chain.steps, {
    legacy1x: renderOptions.legacy1x,
    iterationCount: (step) => resolveGroupParameter(step, 'iterationCount', renderOptions),
  })
}

function evaluateProgramViewGlobals(programCamera, renderOptions) {
  const fields = {}
  for (const [name, value] of Object.entries(programCamera.fields)) {
    fields[name] = Array.isArray(value) ? [...value] : value
  }
  for (const name of programCamera.bound) {
    const [min, max] = CAMERA_FIELDS[name].range
    fields[name] = resolveAutomationUniform(programCamera.fields[name], renderOptions.time, { min, max })
  }
  let validated
  try {
    validated = validateProgramCamera(fields)
  } catch (error) {
    const refusal = new RangeError(`The program camera at time ${renderOptions.time} is refused: ${error.message}`)
    refusal.code = 'ERR_CAMERA_REFUSED'
    refusal.time = renderOptions.time
    throw refusal
  }
  const viewContext = new ViewContext(new ProgramCamera(validated))
  viewContext.latch(renderOptions.width, renderOptions.height)
  const raw = viewContext.writeGlobals({}, 'webgl2')
  return Object.freeze({
    viewMatrix: new Float32Array(raw.viewMatrix),
    projectionMatrix: new Float32Array(raw.projectionMatrix),
    inverseViewProjection: new Float32Array(raw.inverseViewProjection),
    viewPosition: new Float32Array(raw.viewPosition),
    viewNear: Math.fround(raw.viewNear),
    viewFar: Math.fround(raw.viewFar),
    viewTanHalfFov: Math.fround(raw.viewTanHalfFov),
    viewOrthoHeight: Math.fround(raw.viewOrthoHeight),
  })
}

function bundleOutput(name, inherited, resources, groupResources) {
  if (name === 'inputTex') return resources.get(name) ?? inherited
  if (!name || name === 'inputTex3d' || name === 'inputGeo') return inherited
  return groupResources?.get(name) ?? resources.get(name) ?? null
}

function outputTextureName(definition, field, resources) {
  const configured = definition[field]
  if (!resources.has(field)) return configured
  if (field === 'outputTex' && !configured) return field
  // A reserved (zero-filled) texture alone does not publish an agent channel.
  return definition.passes.some((pass) => Object.values(pass.outputs ?? {}).includes(field)) ? field : configured
}

function handedOnAgentTexture(definition, field, inputName, resources, groupResources) {
  const name = outputTextureName(definition, field, resources) ?? inputName
  const source = groupResources?.has(name) ? groupResources : resources
  const resource = source.get(name)
  if (!resource || resource instanceof TextureBinding) return resource
  const binding = new TextureBinding(resource)
  source.set(name, binding)
  return binding
}

// Resolve all channels before any step or group scratch surfaces go back to the pool.
function canonicalStepOutput(definition, params, current, resources, lastOutput, groupResources, inlineStarter = false) {
  const input = inlineStarter ? { image: null, volume: null, geometry: null, volumeSize: null } : chainBundle(current)
  const isVolumeDomain = definition.domain.startsWith('volume-')
  const inheritedImage = definition.outputTex || isVolumeDomain ? (input.imageBinding ?? input.image) : lastOutput
  const image = bundleOutput(outputTextureName(definition, 'outputTex', resources), inheritedImage, resources, groupResources)
  const volume = textureSurface(bundleOutput(definition.outputTex3d, input.volume, resources, groupResources))
  const geometry = textureSurface(bundleOutput(definition.outputGeo, input.geometry, resources, groupResources))
  const volumeSize = definition.domain === 'volume-generator'
    ? (params.volumeSize ?? volume?.width ?? null)
    : (input.volumeSize ?? params.volumeSize ?? volume?.width ?? null)
  if (isVolumeDomain && !volume && definition.domain !== 'volume-renderer') throw new Error(`${definition.id} did not produce outputTex3d`)
  if (volume && (definition.domain === 'volume-generator' || definition.domain === 'volume-filter')) {
    if (volume.width !== volumeSize || volume.height !== volumeSize ** 2) {
      throw new Error(`${definition.id} volume atlas expected ${volumeSize}x${volumeSize ** 2}, received ${volume.width}x${volume.height}`)
    }
  }
  if (!image && definition.domain !== 'volume-generator' && definition.domain !== 'volume-filter') {
    throw new Error(`${definition.id} did not produce outputTex`)
  }

  const result = { image, volume, geometry, volumeSize }
  let hasAgentState = false
  for (const [outputName, inputName] of agentTextureFields) {
    const surface = handedOnAgentTexture(definition, outputName, inputName, resources, groupResources)
    if (surface) {
      result[inputName] = surface
      if (surface.surface === image) result.image = surface
      hasAgentState = true
    }
  }
  return isChainBundle(current) || isVolumeDomain || hasAgentState || image instanceof TextureBinding ? result : image
}

function finishPixelAttachment(pass, name, surface, resources, viewport = null, groupResources = undefined) {
  if (pass.blend) {
    // `clear` discards the attachment's prior contents (the authority's colour
    // loadOp), so the blend's destination term reads transparent black.
    const previous = pass.clear ? null : textureSurface(groupResources?.get(name) ?? resources.get(name))
    blendPassOutput(pass.blend, surface, previous, viewport)
  }
  quantizeTexture(surface, surface.format)
}

// A pass declaring `clear` starts its attachments transparent black, matching
// the render-pass colour loadOp.
export function restorePassBackdrop(pass, destination, previous) {
  if (pass.clear) destination.clear()
  else if (previous?.data && previous.data.length === destination.data.length) destination.data.set(previous.data)
  else destination.clear()
}

// Resolves an authored pass viewport to attachment pixels. Authored y=0
// addresses the bottom row of the presented image; omitted and zero origins
// resolve to 0.
function passViewportBox(pass, width, height, params, renderOptions) {
  const spec = pass?.viewport
  if (!spec || typeof spec !== 'object') return null
  const ctx = { params, width: renderOptions.width, height: renderOptions.height, resources: null }
  const x = spec.x != null ? textureDimension(spec.x, 'width', ctx, 0) : 0
  const y = spec.y != null ? textureDimension(spec.y, 'height', ctx, 0) : 0
  const w = spec.w !== undefined ? textureDimension(spec.w, 'width', ctx)
    : spec.width !== undefined ? textureDimension(spec.width, 'width', ctx) : width
  const h = spec.h !== undefined ? textureDimension(spec.h, 'height', ctx)
    : spec.height !== undefined ? textureDimension(spec.height, 'height', ctx) : height
  return { x, y, w, h }
}

// `axis` selects which of `ctx.width`/`ctx.height` is this dimension's own screen-relative
// fallback; `ctx.params` are the invocation's normalized effect params (used by the
// `{ param }`/`{ screenDivide }` object forms below).
function textureDimension(spec, axis, ctx, min = 1) {
  const fallback = ctx[axis]
  if (spec === undefined || spec === 'input' || spec === 'screen' || spec === 'auto' || spec === 'resolution' || spec === '100%') return fallback
  if (typeof spec === 'number') return Math.max(min, Math.round(spec))
  if (typeof spec === 'string') {
    const percent = spec.match(/^(\d+(?:\.\d+)?)%$/)
    if (percent) return Math.max(min, Math.round(fallback * Number(percent[1]) / 100))
    throw new TypeError(`Unsupported canonical texture dimension ${JSON.stringify(spec)}`)
  }
  if (spec && typeof spec === 'object') {
    if (spec.inputOverride) {
      const input = textureSurface(ctx.resources?.get(spec.inputOverride))
      if (input?.data) return axis === 'width' ? input.width : input.height
    }
    if ('param' in spec) {
      const hasTransform = spec.power !== undefined || spec.multiply !== undefined
      const paramDefault = spec.paramDefault ?? spec.default ?? 64
      let value = ctx.params?.[spec.param] ?? paramDefault
      if (spec.multiply !== undefined) value *= spec.multiply
      if (spec.power !== undefined) value = Math.pow(value, spec.power)
      if (hasTransform && ctx.params?.[spec.param] === undefined && spec.default !== undefined) {
        value = spec.default
      }
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
        throw new RangeError(`texture dimension parameter "${spec.param}" must be a finite integer >= ${min}, received ${String(value)}`)
      }
      return Math.max(min, Math.round(value))
    }
    if ('screenDivide' in spec) {
      const divisor = Math.max(1, ctx.params?.[spec.screenDivide] ?? spec.default ?? 1)
      return Math.max(min, Math.ceil(fallback / divisor))
    }
    if ('scale' in spec) {
      let computed = Math.floor(fallback * spec.scale)
      if (spec.clamp) {
        if (spec.clamp.min !== undefined) computed = Math.max(spec.clamp.min, computed)
        if (spec.clamp.max !== undefined) computed = Math.min(spec.clamp.max, computed)
      }
      return Math.max(min, computed)
    }
  }
  throw new TypeError(`Unsupported canonical texture dimension ${JSON.stringify(spec)}`)
}

// Numeric `pass.repeat` is used as-is (default 1, unchanged from the original behavior).
// String `pass.repeat` names a uniform (already resolved onto the step's bound uniforms by
// `buildBindings`/param `uniform:` wiring) holding the iteration count for this invocation.
function resolveRepeatCount(pass, uniforms) {
  if (typeof pass.repeat === 'string') return Math.max(0, Math.trunc(uniforms[pass.repeat] ?? 1))
  return pass.repeat ?? 1
}

// Resolves a uniform named in `pass.conditions.runIf`/`skipIf` against pass uniforms,
// step parameter uniforms, and per-step frame uniforms (`frame`, `time`, `deltaTime`, `seed`).
function conditionUniformValue(name, pass, uniforms, frameOptions) {
  if (pass.uniforms && Object.hasOwn(pass.uniforms, name)) {
    const source = pass.uniforms[name]
    if (typeof source === 'string' && Object.hasOwn(uniforms, source)) return uniforms[source]
    if (typeof source === 'string' && frameOptions && (source === 'frame' || source === 'time' || source === 'deltaTime' || source === 'seed')) {
      return source === 'deltaTime' ? (frameOptions.deltaTime ?? 0) : frameOptions[source]
    }
    return source
  }
  if (Object.hasOwn(uniforms, name)) return uniforms[name]
  if (frameOptions && (name === 'frame' || name === 'time' || name === 'deltaTime' || name === 'seed')) {
    return name === 'deltaTime' ? (frameOptions.deltaTime ?? 0) : frameOptions[name]
  }
  return undefined
}

// `pass.conditions.runIf`/`skipIf` gate whether a pass runs at all this invocation, evaluated
// against the pass's bound uniforms and frame uniforms (numeric comparison after `Number(...)`
// coercion so boolean- or string-valued uniforms compare sanely against a literal `equals`).
function passIsActive(pass, uniforms, frameOptions = null) {
  const conditions = pass.conditions
  if (!conditions) return true
  for (const entry of conditions.runIf ?? []) {
    if (Number(conditionUniformValue(entry.uniform, pass, uniforms, frameOptions)) !== Number(entry.equals)) return false
  }
  for (const entry of conditions.skipIf ?? []) {
    if (Number(conditionUniformValue(entry.uniform, pass, uniforms, frameOptions)) === Number(entry.equals)) return false
  }
  return true
}

// Layout mirrors reference synth/remap/definition.js (275 vec4 slots, reference 0ed489ec):
// slot 0 bgColor/bgAlpha, slot 1 zoneCount/smoothEdge/_/time, slots 2-9 zone meta, slots
// 10-265 packed zone vertex pairs, slot 266 resolution (unchanged position), slots 267-274
// zone{N}_bounds (new: per-zone bounding box the shader uses to skip a zone outside it -
// default [0,0,1,1] never rejects, so maps without bounds render exactly as before).
const REMAP_BOUNDS_SLOT = 267

// Copies an authored vector into one vec4 slot. An array literal keeps whatever
// arity was written, and `TypedArray#set` throws "offset is out of bounds" when
// the source is longer than the destination, which fails the whole frame instead
// of the one argument. A longer value contributes only its first four
// components, copied component-wise so no per-slot temporary is allocated. Short
// values are handed straight to `set`, which keeps the zero-fill from the
// freshly zeroed slot and rejects a malformed (non-array) value as before.
function setVec4(slot, value) {
  if (!(value.length > 4)) {
    slot.set(value)
    return
  }
  slot[0] = value[0]
  slot[1] = value[1]
  slot[2] = value[2]
  slot[3] = value[3]
}

function remapUniformData(uniforms, width, height) {
  const data = Array.from({ length: 275 }, () => new Float32Array(4))
  const bg = uniforms.bgColor ?? [0, 0, 0]
  data[0].set([bg[0], bg[1], bg[2], uniforms.bgAlpha ?? 1])
  data[1].set([uniforms.zoneCount ?? 0, uniforms.smoothEdge ?? 0.04, 0, uniforms.time ?? 0])
  for (let zone = 0; zone < 8; zone += 1) {
    data[2 + zone].set([
      uniforms[`zone${zone}_count`] ?? 0,
      uniforms[`zone${zone}_active`] ?? 0,
      0,
      uniforms[`zone${zone}_alpha`] ?? 1,
    ])
    for (let pair = 0; pair < 32; pair += 1) {
      setVec4(data[10 + zone * 32 + pair], uniforms[`zone${zone}_v${pair}`] ?? [0, 0, 0, 0])
    }
    // Same arity hazard for the authored bounding box: the slot is one vec4, so
    // take the first four components (see setVec4).
    setVec4(data[REMAP_BOUNDS_SLOT + zone], uniforms[`zone${zone}_bounds`] ?? [0, 0, 1, 1])
  }
  data[266][0] = width
  data[266][1] = height
  return data
}

// Reactive (MIDI/audio) uniform defaults and mesh/external data-texture bindings.
// Mirrors the upstream pipeline's global-uniform stage (updateGlobalUniforms): the
// 128-float audio arrays and the MIDI clock counter are bound only for the effects
// whose kernels declare them, zero-initialized when no external state is supplied,
// and the packed note grid uploads as a 128x16 RGBA data texture. Mesh textures
// (`global_mesh0_*`) bind from `renderOptions.externalInputs.meshData` — the same
// packed RGBA arrays the upstream `uploadMeshData` path feeds.
const REACTIVE_EFFECT_IDS = new Set(['synth/roll', 'synth/scope', 'synth/spectrum'])
const MESH_TEX_WIDTH = 256
const MESH_TEX_HEIGHT = 256

function bindExternalInputs(definition, uniforms, textures, renderOptions) {
  const externalInputs = renderOptions.externalInputs ?? {}
  const passInputNames = new Set()
  for (const pass of definition.passes ?? []) {
    for (const resourceName of Object.values(pass.inputs ?? {})) passInputNames.add(resourceName)
  }
  if (REACTIVE_EFFECT_IDS.has(definition.id)) {
    const midiState = externalInputs.midiState
    const audioState = externalInputs.audioState
    uniforms.midiClockCount = midiState ? midiState.clockCount : 0
    // GLSL uniform arrays are zero-initialized when the upstream pipeline has no
    // external state; the CPU kernels index them unconditionally, so always bind
    // 128-float arrays (zeros when no audio state is supplied).
    uniforms.audioWaveform = audioState ? audioState.waveform : new Float32Array(128)
    uniforms.audioSpectrum = audioState ? audioState.spectrum : new Float32Array(128)
    if (passInputNames.has('midiNoteGrid')) {
      const grid = midiState ? midiState.noteGrid : new Float32Array(128 * 16 * 4)
      textures.midiNoteGrid = externalDataSurface(Surface, grid, 128, 16, 'rgba32f')
    }
  }
  const meshNames = [...passInputNames].filter((name) => name.startsWith('global_mesh0_'))
  if (meshNames.length > 0) {
    // With no meshData, bind the zero mesh upstream samples before an upload.
    // `meshData` may be the packed texture layout (`positionData`/`normalData`)
    // or the parseOBJ tuple layout (`positions`/`normals`); both reach the mesh
    // adapter and the data textures as the same packed RGBA texels.
    const supplied = externalInputs.meshData ?? emptyMeshData()
    const meshData = positionsAsPackedTexels(supplied)
    const texWidth = supplied.texWidth ?? MESH_TEX_WIDTH
    const texHeight = supplied.texHeight ?? MESH_TEX_HEIGHT
    if (meshNames.includes('global_mesh0_positions')) {
      textures.global_mesh0_positions = externalDataSurface(Surface, meshData.positionData, texWidth, texHeight, 'rgba32f')
    }
    if (meshNames.includes('global_mesh0_normals')) {
      textures.global_mesh0_normals = externalDataSurface(Surface, meshData.normalData, texWidth, texHeight, 'rgba32f')
    }
    if (meshNames.includes('global_mesh0_uvs')) {
      textures.global_mesh0_uvs = externalDataSurface(Surface, meshData.uvData, texWidth, texHeight, 'rgba32f')
    }
  }
}

// Upstream's runtime does not execute control flow yet; a program that holds
// it compiles, and draws, but is not rendered (upstream expander).
function assertNoControlFlow(plan) {
  if (plan.controlFlow?.length) throw new Error(`The runtime does not yet execute control flow ('${plan.controlFlow[0]}')`)
}

export class CpuRenderer {
  constructor(options = {}) {
    if (!options.registry) throw new TypeError('CpuRenderer requires an EffectRegistry')
    this.registry = options.registry
    this.kernels = options.kernels instanceof Map ? options.kernels : new Map(Object.entries(options.kernels ?? {}))
    this.kernelFactories = options.kernelFactories instanceof Map ? options.kernelFactories : new Map(Object.entries(options.kernelFactories ?? {}))
    const hasExplicitProvider = Object.hasOwn(options, 'legacyShadersProvider') || Object.hasOwn(options, 'legacyEditions')
    this.legacyShadersProvider = hasExplicitProvider
      ? (options.legacyShadersProvider ?? options.legacyEditions ?? null)
      : defaultLegacyShadersProvider
    this.tileRows = options.tileRows ?? 32
    this.pool = options.pool ?? new BufferPool()
    this.emptySurface = options.emptySurface ?? new Surface(1, 1)
    this.cpuTextureCacheByteLimit = options.cpuTextureCacheByteLimit ?? 64 * 1024 * 1024
    if (!Number.isSafeInteger(this.cpuTextureCacheByteLimit) || this.cpuTextureCacheByteLimit < 0) {
      throw new RangeError('cpuTextureCacheByteLimit must be a non-negative safe integer')
    }
    this.cpuTextureCache = new Map()
    this.cpuTextureCacheBytes = 0
    this.sinkManager = new SinkManager({ onError: reportSinkError })
    this._sinkDescriptor = {
      width: 0,
      height: 0,
      format: 'rgba8unorm',
      colorSpace: 'srgb',
      alphaMode: 'straight',
      fps: 60,
    }
    this._sinksConfigured = false
  }

  addSink(sink) {
    return this.sinkManager.add(sink)
  }

  shouldDeferRender() {
    return this.sinkManager.shouldDeferRender()
  }

  createFrameExportQueue(options = {}) {
    return new FrameExportQueue(new CpuFrameExportAdapter(), options)
  }

  _configureSinks(width, height) {
    if (this._sinksConfigured && this._sinkDescriptor.width === width && this._sinkDescriptor.height === height) return
    this._sinkDescriptor.width = width
    this._sinkDescriptor.height = height
    this._sinksConfigured = true
    this.sinkManager.configure(this._sinkDescriptor)
  }

  _submitToSinks(result, timestamp) {
    const presentationTimestamp = timestamp ?? (typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now())
    this.sinkManager.submit(result, presentationTimestamp)
  }

  resolveKernel(key) {
    const compiled = typeof key === 'function' ? key : this.kernels.get(key)
    const kernel = typeof compiled === 'function' ? compiled : compiled?.runPixel
    if (typeof kernel !== 'function') throw new Error(`Missing compiled CSL kernel "${key}"`)
    return kernel
  }

  buildBindings(definition, params, explicitParams, current, surfaces, renderOptions, step = null) {
    const uniforms = {}
    const textures = {}
    if (current) textures.inputTex = current
    const authoredSet = new Set(explicitParams ?? [])
    let inlineSurfaceTarget = null
    if (step?.inlineStarter && !renderOptions?.legacy1x && current) {
      for (const name of definition.paramNames) {
        if (definition.params[name]?.type === 'surface' && !authoredSet.has(name)) {
          inlineSurfaceTarget = name
          break
        }
      }
    }
    const isParticleEmitter = Object.hasOwn(definition.textures ?? {}, 'global_xyz')
    const inheritedParticleSurfaces = !isParticleEmitter ? (renderOptions?.particleSurfaces ?? null) : null
    for (const name of definition.paramNames) {
      const param = definition.params[name]
      const value = params[name]
      if (param.type === 'surface') {
        let surface
        let isBound = value !== null
        if (name === inlineSurfaceTarget) {
          surface = current
          isBound = true
        } else if (
          inheritedParticleSurfaces &&
          (name === 'heightTex' || name === 'diffuseTex') &&
          !authoredSet.has(name) &&
          inheritedParticleSurfaces[name]
        ) {
          surface = inheritedParticleSurfaces[name]
          isBound = true
        } else if (value === null) surface = this.emptySurface
        else if (value.kind === 'input') surface = current ?? this.emptySurface
        else {
          surface = surfaces.get(value.name)
          if (!surface) throw new Error(`Surface ${value.name} has not been written`)
        }
        if (!surface) throw new Error(`${definition.id} parameter "${name}" requires an input surface`)
        textures[param.texture ?? name] = surface
        if (param.colorModeUniform) uniforms[param.colorModeUniform] = isBound ? 1 : 0
      } else {
        if (param.define) uniforms[param.define] = value
        else uniforms[param.uniform ?? name] = value
      }
    }
    if (definition.namespace === 'classicNoisedeck') {
      const paletteName = definition.paramNames.find((name) => definition.params[name].type === 'palette')
      const paletteIndex = paletteName ? params[paletteName] : 0
      const entry = Number.isInteger(paletteIndex) && paletteIndex > 0 ? paletteData[paletteIndex - 1] : null
      if (entry) {
        uniforms.paletteAmp = entry.slice(0, 3)
        uniforms.paletteFreq = entry.slice(4, 7)
        uniforms.paletteOffset = entry.slice(8, 11)
        uniforms.palettePhase = entry.slice(12, 15)
        uniforms.paletteMode = entry[3] === 0 ? 3 : entry[3]
      }
    }
    if (definition.externalTexture) {
      const extMap = renderOptions.externalTextures ?? {}
      const external = (step?.mediaTextureId && Object.hasOwn(extMap, step.mediaTextureId) ? extMap[step.mediaTextureId] : null)
        ?? (step?.stateKey && Object.hasOwn(extMap, `${step.stateKey}_${definition.externalTexture}`) ? extMap[`${step.stateKey}_${definition.externalTexture}`] : null)
        ?? (Number.isInteger(step?.stepIndex) && Object.hasOwn(extMap, `${definition.externalTexture}_step_${step.stepIndex}`) ? extMap[`${definition.externalTexture}_step_${step.stepIndex}`] : null)
        // The bare name is guarded like the keyed slots: an inherited member is
        // not a supplied texture, and reading it here would smuggle one in.
        ?? (Object.hasOwn(extMap, definition.externalTexture) ? extMap[definition.externalTexture] : null)
      if (!external?.data) throw new Error(`${definition.id} requires external texture "${definition.externalTexture}"`)
      let data = external.data
      if (renderOptions.gamut === 'p3' && external.colorSpace === 'display-p3') {
        const decoded = new Float32Array(data.length)
        const scale = (data instanceof Uint8Array || data instanceof Uint8ClampedArray) ? 1 / 255 : 1
        for (let index = 0; index < data.length; index += 4) {
          const [r, g, b] = displayP3ToSrgb([data[index] * scale, data[index + 1] * scale, data[index + 2] * scale])
          decoded[index] = r
          decoded[index + 1] = g
          decoded[index + 2] = b
          decoded[index + 3] = data[index + 3] * scale
        }
        data = decoded
      }
      textures[definition.externalTexture] = {
        width: external.width,
        height: external.height,
        data,
        filter: 'linear',
      }
    }
    if (definition.id === 'synth/remap') uniforms.data = remapUniformData(uniforms, renderOptions.width, renderOptions.height)
    bindExternalInputs(definition, uniforms, textures, renderOptions)
    return { uniforms, textures }
  }

  effectParams(step, renderOptions) {
    // An inherited seed (from a seed directive or a `_seed:` scope) is a DSL
    // value like an explicit argument: the render-level seed does not replace it.
    const inherited = step.inheritedSeeds?.includes('seed') ?? false
    const base = (!Object.hasOwn(step.params, 'seed') || step.explicitParams.includes('seed') || inherited)
      ? step.params
      : { ...step.params, seed: renderOptions.seed }
    return resolveEffectParameters(step.definition, base, renderOptions)
  }

  cachedCpuTexture(key) {
    const surface = this.cpuTextureCache.get(key)
    if (!surface) return null
    this.cpuTextureCache.delete(key)
    this.cpuTextureCache.set(key, surface)
    return surface
  }

  cacheCpuTexture(key, surface) {
    const bytes = surface.data.byteLength
    if (bytes > this.cpuTextureCacheByteLimit) return
    const previous = this.cpuTextureCache.get(key)
    if (previous) {
      this.cpuTextureCacheBytes -= previous.data.byteLength
      this.cpuTextureCache.delete(key)
    }
    this.cpuTextureCache.set(key, surface)
    this.cpuTextureCacheBytes += bytes
    while (this.cpuTextureCacheBytes > this.cpuTextureCacheByteLimit) {
      const oldestKey = this.cpuTextureCache.keys().next().value
      const oldest = this.cpuTextureCache.get(oldestKey)
      this.cpuTextureCache.delete(oldestKey)
      this.cpuTextureCacheBytes -= oldest.data.byteLength
    }
  }

  clearCpuTextureCache() {
    this.cpuTextureCache.clear()
    this.cpuTextureCacheBytes = 0
  }

  cpuTextureCacheStats() {
    return { entries: this.cpuTextureCache.size, bytes: this.cpuTextureCacheBytes, byteLimit: this.cpuTextureCacheByteLimit }
  }

  dispose() {
    this.clearCpuTextureCache()
    this.sinkManager.close()
  }

  resolveCanonicalFactory(definition, pass) {
    const key = `${definition.id}:${pass.program}`
    const factory = this.kernelFactories.get(key)
    if (typeof factory !== 'function') throw new Error(`Missing canonical CPU kernel "${key}" for pass "${pass.name}"`)
    return factory
  }

  passUniforms(pass, params, baseUniforms, effectId = null) {
    const uniforms = { ...baseUniforms }
    for (const [uniformName, source] of Object.entries(pass.uniforms ?? {})) {
      if (typeof source === 'string' && source in params) uniforms[uniformName] = params[source]
      else if (typeof source === 'string' && source in baseUniforms) uniforms[uniformName] = baseUniforms[source]
      else if (!(typeof source === 'string' && source === uniformName && uniformName in uniforms)) uniforms[uniformName] = source
    }
    // Pass-level compile-time defines (pointsRender/pointsBillboardRender's per-viewMode deposit
    // variants, reference 0ed489ec: `defines: {VIEW_MODE: viewMode, ...}` from the definition's
    // own `.flatMap()`). The reference bakes these in as #defines; this port declares them as
    // ordinary uniforms instead (see compile-glsl.js's runtimeDefines) and binds the literal
    // value here, at the same precedence as a pass.uniforms literal.
    for (const [name, value] of Object.entries(pass.defines ?? {})) uniforms[name] = value
    return withRotationRadians(effectId, uniforms)
  }

  canonicalDestination(definition, outputName, params, renderOptions, pass = null, resources = null) {
    const binding = resources?.get(outputName)
    if (binding instanceof TextureBinding && binding.surface) {
      const target = binding.surface
      const surface = this.pool.acquire(target.width, target.height)
      surface.format = target.format
      return surface
    }
    const texture = definition.textures[outputName] ?? {}
    const ctx = { params, width: renderOptions.width, height: renderOptions.height, resources }
    const width = textureDimension(texture.width, 'width', ctx)
    const height = textureDimension(texture.height, 'height', ctx)
    const surface = this.pool.acquire(width, height)
    surface.format = texture.format ?? 'rgba16f'
    return surface
  }

  canonicalTextures(definition, pass, resources) {
    const textures = {}
    for (const [uniformName, resourceName] of Object.entries(pass.inputs ?? {})) {
      let surface = textureSurface(resources.get(resourceName))
      // `selfTex`/`feedback` are reserved tokens (never a declared texture, never a pass
      // output) meaning "this same step's previous-iteration final outputTex". Outside an
      // iterated group (or on its first iteration) there is no prior output, so it resolves to
      // a permanently-zeroed placeholder — matching upstream's first-frame behavior. This is a
      // no-op for every one of the 167 pre-existing effects: none of them reference either name
      // (confirmed against the full snapshot), so this branch is structurally unreachable for
      // them and adds no allocation, no Map entry, and no extra pass to the fast path.
      if (!surface?.data && (resourceName === 'selfTex' || resourceName === 'feedback')) surface = this.emptySurface
      if (!surface?.data) throw new Error(`${definition.id} pass "${pass.name}" requires texture "${resourceName}"`)
      textures[uniformName] = surface
    }
    return textures
  }

  initializeCanonicalResources(definition, params, resources, renderOptions, owned) {
    const produced = new Set(definition.passes.filter((pass) => !pass.conditions).flatMap((pass) => Object.values(pass.outputs ?? {})))
    const consumed = new Set(definition.passes.flatMap((pass) => Object.values(pass.inputs ?? {})))
    for (const name of Object.keys(definition.textures)) {
      if (resources.has(name)) continue
      if (produced.has(name) && !(consumed.has(name) && name.startsWith('_'))) continue
      if (name === 'overlayTex' && ['filter/fibers', 'filter/scratches', 'filter/strayHair'].includes(definition.id)) {
        if (renderOptions.oneShot === 'initial') {
          const surface = this.canonicalDestination(definition, name, params, renderOptions)
          surface.clear()
          owned.add(surface)
          resources.set(name, surface)
          continue
        }
        const key = `${definition.id}:${renderOptions.width}x${renderOptions.height}:${params.seed}:${params.density}`
        let surface = this.cachedCpuTexture(key)
        if (!surface) {
          surface = renderCanonicalWormOverlay(definition.id, renderOptions.width, renderOptions.height, params)
          this.cacheCpuTexture(key, surface)
        }
        resources.set(name, surface)
        continue
      }
      const surface = this.canonicalDestination(definition, name, params, renderOptions, null, resources)
      surface.clear()
      owned.add(surface)
      resources.set(name, surface)
    }
  }

  replaceCanonicalResource(name, destination, resources, surfaces, owned) {
    const binding = resources.get(name)
    const previous = textureSurface(binding)
    if (binding instanceof TextureBinding) binding.surface = destination
    else resources.set(name, destination)
    if (previous && previous !== destination && owned.has(previous)) {
      let referenced = false
      for (const resource of resources.values()) if (textureSurface(resource) === previous) referenced = true
      if (!referenced) this.releaseTransient(previous, surfaces, owned)
    }
  }

  // MRT (`drawBuffers >= 2`) pixel loop: runs `kernel` once per pixel with a single
  // `4 * destinations.length` scratch buffer (pooled for the whole pass run, not per pixel)
  // and scatters each 4-float chunk into the destination Surface at the same list index.
  runCanonicalMrtPass({ kernel, destinations, uniforms = {}, textures = {}, time = 0, seed = 1, tileRows = 32, viewport = null }) {
    const start = performance.now()
    const width = destinations[0].width
    const height = destinations[0].height
    const inverseWidth = 1 / width
    const inverseHeight = 1 / height
    const uv = new Float32Array(2)
    const fragCoord = new Float32Array(2)
    const resolution = new Float32Array([width, height])
    const out = new Float32Array(4 * destinations.length)
    const context = { uv, fragCoord, resolution, time: Math.fround(time), seed: Math.fround(seed), uniforms, textures }
    let tiles = 0

    // Share `runPass`'s clamping so MRT and single-output passes agree on the
    // exact texel span a viewport covers (fractional, starving, or empty).
    const { rowStart, rowEnd, colStart, colEnd } = viewport
      ? viewportSpan(viewport, width, height)
      : { rowStart: 0, rowEnd: height, colStart: 0, colEnd: width }

    for (let yStart = rowStart; yStart < rowEnd; yStart += tileRows) {
      const yEnd = Math.min(yStart + tileRows, rowEnd)
      tiles += 1
      for (let y = yStart; y < yEnd; y += 1) {
        const fy = height - y - 0.5
        fragCoord[1] = fy
        uv[1] = fy * inverseHeight
        let destinationIndex = (y * width + colStart) * 4
        for (let x = colStart; x < colEnd; x += 1) {
          const fx = x + 0.5
          fragCoord[0] = fx
          uv[0] = fx * inverseWidth
          kernel(context, out)
          for (let chunk = 0; chunk < destinations.length; chunk += 1) {
            const data = destinations[chunk].data
            const base = chunk * 4
            data[destinationIndex] = out[base]
            data[destinationIndex + 1] = out[base + 1]
            data[destinationIndex + 2] = out[base + 2]
            data[destinationIndex + 3] = out[base + 3]
          }
          destinationIndex += 4
        }
      }
    }

    // A viewport can extend past the attachment, leaving the clamped span empty;
    // report that as zero covered texels instead of a negative product.
    return { pixels: Math.max(0, colEnd - colStart) * Math.max(0, rowEnd - rowStart), tiles, elapsedMs: performance.now() - start }
  }

  async runCanonicalMrtPassAsync({ kernel, destinations, uniforms = {}, textures = {}, time = 0, seed = 1, tileRows = 32, scheduler, viewport = null }) {
    const start = performance.now()
    const width = destinations[0].width
    const height = destinations[0].height
    const inverseWidth = 1 / width
    const inverseHeight = 1 / height
    const uv = new Float32Array(2)
    const fragCoord = new Float32Array(2)
    const resolution = new Float32Array([width, height])
    const out = new Float32Array(4 * destinations.length)
    const context = { uv, fragCoord, resolution, time: Math.fround(time), seed: Math.fround(seed), uniforms, textures }
    let tiles = 0

    const { rowStart, rowEnd, colStart, colEnd } = viewport
      ? viewportSpan(viewport, width, height)
      : { rowStart: 0, rowEnd: height, colStart: 0, colEnd: width }

    for (let yStart = rowStart; yStart < rowEnd; yStart += tileRows) {
      const yEnd = Math.min(yStart + tileRows, rowEnd)
      tiles += 1
      for (let y = yStart; y < yEnd; y += 1) {
        const fy = height - y - 0.5
        fragCoord[1] = fy
        uv[1] = fy * inverseHeight
        let destinationIndex = (y * width + colStart) * 4
        for (let x = colStart; x < colEnd; x += 1) {
          const fx = x + 0.5
          fragCoord[0] = fx
          uv[0] = fx * inverseWidth
          kernel(context, out)
          for (let chunk = 0; chunk < destinations.length; chunk += 1) {
            const data = destinations[chunk].data
            const base = chunk * 4
            data[destinationIndex] = out[base]
            data[destinationIndex + 1] = out[base + 1]
            data[destinationIndex + 2] = out[base + 2]
            data[destinationIndex + 3] = out[base + 3]
          }
          destinationIndex += 4
        }
      }
      await scheduler()
    }

    // A viewport can extend past the attachment, leaving the clamped span empty;
    // report that as zero covered texels instead of a negative product.
    return { pixels: Math.max(0, colEnd - colStart) * Math.max(0, rowEnd - rowStart), tiles, elapsedMs: performance.now() - start }
  }

  // Allocates one destination per MRT output name (location-ascending, per `factory.outputNames`).
  // Each destination is independently formatted (quantized on its own after the pass runs), but
  // all of one MRT pass's destinations are written by a single shared pixel loop (one `uv`/
  // `fragCoord`/`resolution`, one scatter stride derived from destination 0 — see
  // `runCanonicalMrtPass`/`Async`), so they MUST share identical width/height. Enforced here with
  // a descriptive throw naming every output's resolved size, rather than letting a mismatched
  // record silently scramble whichever destination is smaller. Shared by the sync/async pass loops.
  canonicalMrtDestinations(definition, pass, factory, params, renderOptions, owned, resources = null) {
    const destinations = factory.outputNames.map((outputVariable) => {
      const destinationName = pass.outputs?.[outputVariable]
      if (!destinationName) {
        throw new Error(`${definition.id} pass "${pass.name}" has no destination for output "${outputVariable}"`)
      }
      const surface = this.canonicalDestination(definition, destinationName, params, renderOptions, pass, resources)
      owned.add(surface)
      return { name: destinationName, surface }
    })
    assertMrtDestinationsShareDimensions(definition.id, pass.name, destinations)
    return destinations
  }

  // ---------------------------------------------------------------------------------------
  // Iteration groups
  //
  // `computeIterationGroups` (src/runtime/iteration.js) partitions one chain's steps into
  // groups; `render`/`renderAsync` run each group through `runIterationGroupSync`/`Async`
  // below. A non-iterated group (`group.iterated === false`, always exactly one step — see
  // `iteration.js`) takes the IDENTICAL path every step always took: a single call
  // to `runEffectSync`/`Async`, no schedule, no persistent per-iteration bookkeeping — this is
  // the zero-overhead fast path required for the 167 pre-existing effects.
  //
  // An iterated group (`group.iterated === true`) runs its ENTIRE pass graph — every step, in
  // order — `N` times in place, where `N` is the owning step's normalized
  // `params.iterationCount` (defaulting to 60 only as a defensive fallback; every real iterated
  // record's `iterationCount` param always carries an explicit default). Per Global Constraints:
  // iteration `i` of `N` binds `frame = i`, `deltaTime = 1/600`,
  // `time = wrap01(T - (N-1-i)/600)` where `T` is the last due grid time in 2.x.
  // ---------------------------------------------------------------------------------------

  runIterationGroupSync(group, groupInput, surfaces, owned, renderOptions, stats, chainResources) {
    if (!group.iterated) {
      let current = groupInput
      for (const step of group.steps) current = this.runEffectSync(step, current, surfaces, owned, renderOptions, stats, chainResources)
      return current
    }
    return this.runIteratedGroupSync(group, groupInput, surfaces, owned, renderOptions, stats, chainResources)
  }

  async runIterationGroupAsync(group, groupInput, surfaces, owned, renderOptions, stats, scheduler, chainResources) {
    if (!group.iterated) {
      let current = groupInput
      for (const step of group.steps) current = await this.runEffectAsync(step, current, surfaces, owned, renderOptions, stats, scheduler, chainResources)
      return current
    }
    return this.runIteratedGroupAsync(group, groupInput, surfaces, owned, renderOptions, stats, scheduler, chainResources)
  }

  // `iterationCount: 0` → group output is a clone of the group's input surface, or (when the
  // group starts the chain, i.e. has no input — a `kind: 'generator'` owning step) a zeroed
  // screen-sized surface. No pass runs; nothing is mutated. Shared by sync/async (no pixel loop).
  zeroIterationGroupOutput(group, groupInput, renderOptions, owned) {
    const cloneSurface = (input) => {
      if (!input) return null
      const surface = this.pool.acquire(input.width, input.height)
      surface.format = input.format
      surface.data.set(input.data)
      owned.add(surface)
      return surface
    }
    if (groupInput) {
      if (isChainBundle(groupInput)) {
        return {
          ...groupInput,
          image: cloneSurface(textureSurface(groupInput.image)),
          volume: cloneSurface(groupInput.volume),
          geometry: cloneSurface(groupInput.geometry),
          volumeSize: groupInput.volumeSize,
        }
      }
      return cloneSurface(groupInput)
    }
    const owner = group.steps[0]
    if (owner.definition.domain === 'volume-generator') {
      const params = this.effectParams(owner, renderOptions)
      const volume = this.canonicalDestination(owner.definition, owner.definition.outputTex3d, params, renderOptions)
      volume.clear()
      owned.add(volume)
      let geometry = null
      if (owner.definition.outputGeo && owner.definition.outputGeo !== 'inputGeo') {
        geometry = this.canonicalDestination(owner.definition, owner.definition.outputGeo, params, renderOptions)
        geometry.clear()
        owned.add(geometry)
      }
      return { image: null, volume, geometry, volumeSize: params.volumeSize ?? volume.width }
    }
    const surface = this.pool.acquire(renderOptions.width, renderOptions.height)
    surface.format = 'rgba16f'
    surface.clear()
    owned.add(surface)
    return surface
  }

  // One-time (per group run) per-step setup: normalized params — with the seed default applied
  // (same as the non-iterated path) and, for a step that JOINED a group owner (`ownerStateSize`
  // passed by the caller, `undefined` for the owner itself and for ungrouped/single-step groups),
  // its own `stateSize` forcibly overridden to the owner's normalized value whenever this step
  // declares a `stateSize` param at all — or when its own textures read the scope's stateSize
  // through an `inherit: true` dimension (a joining behavior's base-color memory).
  //
  // This mirrors upstream exactly: a joining points effect's own `stateSize` control is marked
  // `control:false` there (hidden — only the emitter's is a real, user-facing control), so
  // unconditional inheritance (no explicit-vs-default argument tracking) is the faithful
  // behavior, not a simplification. It has to apply here, before `params` is finalized, because
  // `params.stateSize` feeds BOTH this step's own uniform binding (`buildBindings`, via each
  // param's `uniform:` key — so a joining step's kernel-side agent-indexing math agrees with
  // whatever size its texture actually resolved to) AND — via the returned `params` object, read
  // back out by `groupTextureSpec` below — the size of any group-scoped texture this step itself
  // declares (e.g. `points/life`'s `global_life_data`). A size-only fix (patching
  // `groupTextureSpec` alone) would leave those two silently disagreeing behind a now-passing
  // dimension check.
  //
  // Also builds, if this step's pass graph ever reads the reserved `selfTex`/`feedback` token, a
  // dedicated persistent surface seeded to zero. That surface is never itself stored under its
  // pass-output name in `resources` (so it can never be recycled/released mid-run by
  // `replaceCanonicalResource`) — its contents are copied (memcpy, not reference swap) from each
  // iteration's real result at the end of that iteration, so a later pass within the SAME
  // iteration that also reads selfTex can never observe a pool-recycled buffer.
  initializeGroupStepState(step, ownerStateSize, inputBundle, renderOptions, owned) {
    const definition = step.definition
    const declaresStateSize = Object.hasOwn(step.params, 'stateSize')
    // A behavior whose own texture memory reads the scope's stateSize (its `inherit: true`
    // base-color dimension) sizes from the group's shared stateSize even when it declares no
    // `stateSize` global of its own (e.g. points/flock): the owner's value in a group, the same
    // synthetic fallback the un-declared particle-state textures use when none exists.
    const inheritsStateSize = ownerStateSize !== undefined && (declaresStateSize || declaresInheritedStateSizeTextures(definition))
    const inheritedStateSize = inheritsStateSize
      ? ownerStateSize
      : (!declaresStateSize && declaresInheritedStateSizeTextures(definition) ? PARTICLE_STATE_FALLBACK_SIZE : undefined)
    const sourceStep = inheritsStateSize || inheritedStateSize !== undefined
      ? { definition, params: { ...step.params, ...(inheritedStateSize !== undefined ? { stateSize: inheritedStateSize } : {}) }, explicitParams: step.explicitParams, inheritedSeeds: step.inheritedSeeds }
      : step
    const params = inheritVolumeSize(definition, this.effectParams(sourceStep, renderOptions), inputBundle, step, Boolean(renderOptions?.legacy1x))
    const usesSelfTex = (definition.passes ?? []).some((pass) =>
      Object.values(pass.inputs ?? {}).some((value) => value === 'selfTex' || value === 'feedback'))
    const resources = new Map()
    let selfTexSurface = null
    if (usesSelfTex) {
      selfTexSurface = this.canonicalDestination(definition, 'outputTex', params, renderOptions)
      selfTexSurface.clear()
      owned.add(selfTexSurface)
      resources.set('selfTex', selfTexSurface)
      resources.set('feedback', selfTexSurface)
    }
    return { step, definition, params, rawStep: sourceStep, resources, selfTexSurface }
  }

  // Oscillator and state params re-resolve against each iteration's own time and
  // frame, matching the state the kernels receive. Static params keep the values
  // established when the group starts.
  refreshIterationParams(state, inputBundle, iterationOptions) {
    let hasDynamicParams = false
    for (const value of Object.values(state.rawStep.params)) {
      if (isBoundValue(value) || isStateParameter(value)) {
        hasDynamicParams = true
        break
      }
    }
    if (!hasDynamicParams) return null
    return inheritVolumeSize(state.definition, this.effectParams(state.rawStep, iterationOptions), inputBundle, state.step, Boolean(iterationOptions?.legacy1x))
  }

  // Resolves the `{definition, params}` pair whose OWN `textures[name]` spec (and own, already
  // stateSize-inherited — see `initializeGroupStepState` — params) should size a group-scoped
  // particle-state texture: the first step (by its precomputed `stepStates` entry, in group
  // order) that declares it (e.g. `render/pointsEmit` for `global_xyz`/`global_vel`/
  // `global_rgba`, `points/life` for `global_life_data`, `render/pointsRender` for
  // `global_points_trail`), or — when nobody in the group declares it (a `points/*`/
  // `render/points*` effect used without an emitter) — a synthetic `{param:'stateSize',
  // default:256}` spec resolved against the REFERENCING step's own (also inherited) params.
  // Never the screen-size fallback.
  groupTextureSpec(name, stepStates, referencingState) {
    for (const candidateState of stepStates) {
      if (Object.prototype.hasOwnProperty.call(candidateState.definition.textures ?? {}, name)) {
        return { definition: candidateState.definition, params: candidateState.params }
      }
    }
    const fallbackDefinition = {
      textures: {
        [name]: {
          width: { param: 'stateSize', default: PARTICLE_STATE_FALLBACK_SIZE },
          height: { param: 'stateSize', default: PARTICLE_STATE_FALLBACK_SIZE },
          format: particleStateFallbackFormat(name),
        },
      },
    }
    return { definition: fallbackDefinition, params: referencingState.params }
  }

  // Lazily creates (zeroed, on first reference) a group-scoped `global_*` particle-state
  // texture. `groupResources` is shared by every step in the group and lives for the whole
  // group run (across all `N` iterations) — this is the mechanism that lets a particle chain
  // segment interleave respawn/move/deposit every tick instead of running each step to
  // completion in isolation.
  resolveGroupParticleTexture(name, stepStates, referencingState, groupResources, renderOptions, owned) {
    let surface = textureSurface(groupResources.get(name))
    if (surface) return surface
    const { definition, params } = this.groupTextureSpec(name, stepStates, referencingState)
    surface = this.canonicalDestination(definition, name, params, renderOptions)
    surface.clear()
    owned.add(surface)
    groupResources.set(name, surface)
    return surface
  }

  // Per-pass input resolution for the iterated-group pass loop: particle-state names route
  // through the shared `groupResources`; everything else (inputTex, `_`-prefixed/named scratch,
  // surface params, and the pre-seeded selfTex/feedback placeholder) comes from the step's own
  // persistent `state.resources`, exactly like the non-iterated path's `canonicalTextures`.
  groupInputTextures(definition, pass, state, stepStates, groupResources, renderOptions, owned) {
    const legacy1x = Boolean(renderOptions?.legacy1x)
    const textures = {}
    for (const [uniformName, resourceName] of Object.entries(pass.inputs ?? {})) {
      if (isGroupSharedParticleTex(definition, resourceName, legacy1x)) {
        textures[uniformName] = this.resolveGroupParticleTexture(resourceName, stepStates, state, groupResources, renderOptions, owned)
        continue
      }
      if (resourceName === 'global_accum' && groupResources.has(resourceName)) {
        textures[uniformName] = textureSurface(groupResources.get(resourceName))
        continue
      }
      let surface = textureSurface(state.resources.get(resourceName))
      if (!surface?.data && (resourceName === 'selfTex' || resourceName === 'feedback')) surface = this.emptySurface
      if (!surface?.data) throw new Error(`${definition.id} pass "${pass.name}" requires texture "${resourceName}"`)
      textures[uniformName] = surface
    }
    return textures
  }

  // Allocates a fresh destination for a pass output name: shared particle-state names are
  // sized via `groupTextureSpec`; private per-step state and everything else via the step's
  // own declared texture spec, exactly like the non-iterated path's `canonicalDestination`.
  // Always a brand-new pool surface (never reused in place) — the old value under this name
  // is released by `storeGroupOutput` below, same lifecycle as every other canonical pass output.
  groupOutputDestination(name, state, stepStates, renderOptions, owned, pass = null) {
    if (isGroupSharedParticleTex(state.definition, name, Boolean(renderOptions?.legacy1x))) {
      const { definition, params } = this.groupTextureSpec(name, stepStates, state)
      const surface = this.canonicalDestination(definition, name, params, renderOptions)
      owned.add(surface)
      return surface
    }
    const surface = this.canonicalDestination(state.definition, name, state.params, renderOptions, pass, state.resources)
    owned.add(surface)
    return surface
  }

  storeGroupOutput(name, surface, state, groupResources, surfaces, owned, legacy1x = false) {
    if (isGroupSharedParticleTex(state.definition, name, legacy1x) || name === 'global_accum') {
      this.replaceCanonicalResource(name, surface, groupResources, surfaces, owned)
    } else {
      this.replaceCanonicalResource(name, surface, state.resources, surfaces, owned)
    }
  }

  // Zero-fills (once; a harmless no-op every iteration after) every texture this step declares
  // that isn't a shared particle-state name and isn't already present in `resources` — dropping
  // the non-iterated path's "skip if some pass produces it" optimization, because that optimization
  // is unsafe for a self-referencing state texture (e.g. `synth/cellularAutomata`'s `update`
  // pass both reads AND writes `global_ca_state` in the same pass: on iteration 0 it must exist,
  // zeroed, before that first read). Ambiguity resolution: "create once, zero-filled, at
  // iteration 0" — satisfied whether the zero-fill happens once at setup or, as here, every
  // iteration (idempotent after the first, since `resources.has(name)` is then always true).
  ensureGroupScratchResources(definition, params, resources, renderOptions, owned) {
    const legacy1x = Boolean(renderOptions?.legacy1x)
    for (const name of Object.keys(definition.textures ?? {})) {
      if (isGroupSharedParticleTex(definition, name, legacy1x) || resources.has(name)) continue
      const surface = this.canonicalDestination(definition, name, params, renderOptions)
      surface.clear()
      owned.add(surface)
      resources.set(name, surface)
    }
  }

  seedTypedChainResources(definition, params, inputBundle, resources, renderOptions, owned, step = null, surfaces = null) {
    if (inputBundle.imageBinding) {
      for (const [name, resource] of resources) {
        if (resource === inputBundle.image) resources.set(name, inputBundle.imageBinding)
      }
    }
    for (const [name, { owner, users, binding }] of renderOptions.sharedStorage ?? []) {
      if (!users.has(definition)) continue
      if (!binding.surface) {
        const sizeParams = owner.definition === definition ? params : this.effectParams(owner, renderOptions)
        binding.surface = this.canonicalDestination(owner.definition, name, sizeParams, renderOptions, null, resources)
        binding.surface.clear()
        owned.add(binding.surface)
      }
      resources.set(name, binding)
    }
    for (const [, name] of agentTextureFields) {
      if (!Object.hasOwn(definition.textures, 'global_xyz') && !step?.inlineStarter && inputBundle[name]) resources.set(name, inputBundle[name])
      else resources.delete(name)
    }
    const isInlineStarter = Boolean(step?.inlineStarter && !renderOptions?.legacy1x)
    const authoredSet = isInlineStarter ? new Set(step.explicitParams ?? []) : null
    let inlineBoundVolume = false
    let inlineBoundGeo = false
    for (const name of definition.paramNames) {
      const type = definition.params[name].type
      if (type !== 'volume' && type !== 'geometry') continue
      if (isInlineStarter && authoredSet.has(name)) {
        const refName = params[name]
        const authoredSurface = typeof refName === 'string' && surfaces ? surfaces.get(refName) : null
        if (authoredSurface) {
          resources.set(name, authoredSurface)
          continue
        }
      }
      const input = type === 'volume'
        ? (isInlineStarter ? (!inlineBoundVolume ? inputBundle.volume : null) : inputBundle.volume)
        : (isInlineStarter ? (!inlineBoundGeo ? inputBundle.geometry : null) : inputBundle.geometry)
      if (input) {
        if (isInlineStarter) {
          if (type === 'volume') inlineBoundVolume = true
          else inlineBoundGeo = true
        }
        resources.set(name, input)
        continue
      }
      if (resources.has(name)) continue
      const outputName = type === 'volume' ? definition.outputTex3d : definition.outputGeo
      if (!outputName || !definition.textures?.[outputName]) {
        throw new Error(`${definition.id} parameter "${name}" requires a ${type} input`)
      }
      const surface = this.canonicalDestination(definition, outputName, params, renderOptions)
      surface.clear()
      owned.add(surface)
      resources.set(name, surface)
    }
  }

  groupMrtDestinations(definition, pass, factory, state, stepStates, renderOptions, owned) {
    const destinations = factory.outputNames.map((outputVariable) => {
      const destinationName = pass.outputs?.[outputVariable]
      if (!destinationName) throw new Error(`${definition.id} pass "${pass.name}" has no destination for output "${outputVariable}"`)
      return { name: destinationName, surface: this.groupOutputDestination(destinationName, state, stepStates, renderOptions, owned, pass) }
    })
    assertMrtDestinationsShareDimensions(definition.id, pass.name, destinations)
    return destinations
  }

  // Lightweight scalar context for hand-written scatter adapters (see scatter-registry.js) —
  // deliberately NOT the full `createCanonicalBindings` shape, which carries a lot of
  // GLSL-kernel-only scaffolding (renderScale/motion/tileOffset/...) an adapter has no use for.
  buildScatterBindings(destination, renderOptions) {
    const fullResolution = renderOptions.fullResolution ?? [renderOptions.width, renderOptions.height]
    const tileOffset = renderOptions.tileOffset ?? [0, 0]
    const aspect = fullResolution[0] / fullResolution[1]
    return {
      legacy1x: Boolean(renderOptions.legacy1x),
      time: Math.fround(renderOptions.time),
      frame: renderOptions.frame,
      deltaTime: renderOptions.deltaTime ?? 0,
      seed: Math.fround(renderOptions.seed),
      width: destination.width,
      height: destination.height,
      resolution: [destination.width, destination.height],
      fullResolution: [fullResolution[0], fullResolution[1]],
      tileOffset: [tileOffset[0], tileOffset[1]],
      aspect: Math.fround(aspect),
      viewGlobals: renderOptions.viewGlobals ?? null,
    }
  }

  // Releases every surface owned by the group's per-step resource maps and its shared
  // `groupResources`, except the surface being returned as the group's final output. Mirrors
  // the non-iterated path's own end-of-invocation cleanup loop, just applied across every step's
  // map (plus `groupResources`) instead of one. `groupResources` is ALWAYS fully released here
  // (never retained past one render() call) — particle state never survives beyond the group run
  // that owns it, matching the determinism/statelessness constraint.
  finishGroupResources(stepStates, groupResources, result, surfaces, owned, chainResources) {
    const retained = new Set(chainSurfaces(result))
    for (const state of stepStates) {
      for (const resource of new Set(state.resources.values())) {
        if (!retained.has(textureSurface(resource))) this.releaseTransient(textureSurface(resource), surfaces, owned)
      }
    }
    // The loop accumulator is chain-scoped: hand it to the chain's next loop
    // region instead of releasing it with the group's other scratch resources.
    const accum = groupResources.get('global_accum')
    if (chainResources && accum) {
      groupResources.delete('global_accum')
      chainResources.set('global_accum', accum)
    }
    for (const resource of new Set(groupResources.values())) {
      if (!retained.has(textureSurface(resource))) this.releaseTransient(textureSurface(resource), surfaces, owned)
    }
  }

  resolveGroupParticleSurfaces(stepStates, surfaces, currentImage) {
    const emitter = stepStates.find((state) => Object.hasOwn(state.definition.textures ?? {}, 'global_xyz'))
    if (!emitter) return null
    const forwarded = {}
    let any = false
    for (const name of ['heightTex', 'diffuseTex']) {
      if (emitter.definition.params[name]?.type !== 'surface') continue
      const value = emitter.params[name]
      if (value === null || value === undefined) continue
      const surface = value.kind === 'input' ? (currentImage ?? null) : (surfaces.get(value.name) ?? null)
      if (surface) {
        forwarded[name] = surface
        any = true
      }
    }
    return any ? forwarded : null
  }

  runIteratedGroupSync(group, groupInput, surfaces, owned, renderOptions, stats, chainResources) {
    // Upstream (shaders/src/runtime/pipeline.js render()) executes each pass exactly
    // resolveRepeatCount(pass) times per frame — there is no group-level multiplier.
    // For effects whose passes carry a `repeat` (synth/reactionDiffusion, synth/navierStokes,
    // synth3d/reactionDiffusion3d) the pass repeat IS the per-frame iteration count, so the
    // group loop must not multiply it again; the documented iterationCount:0 bypass
    // (zero passes run) is still honored. All other iterated effects keep the established
    // `iterationCount` group loop (filter/temporalAberration requires N=60).
    const owner = group.steps.find((step) => step.definition?.iterated) ?? group.steps[0]
    const requested = resolveGroupParameter(owner, 'iterationCount', renderOptions)
    const iterationCount = owner.definition.passes.some((pass) => pass.repeat)
      ? Math.min(requested ?? 1, 1)
      : requested
    const N = Number.isFinite(iterationCount) ? iterationCount : 60
    if (!(N > 0)) return this.zeroIterationGroupOutput(group, groupInput, renderOptions, owned)

    const groupResources = new Map()
    if (group.loop) {
      const inputImage = chainBundle(groupInput).image
      // Upstream scopes the loop accumulator by chain (a global that different
      // effects share keeps its chain scope), so a second loop region in the
      // same chain continues the first region's feedback surface instead of a
      // zeroed one. An inherited surface of the wrong size (cannot arise in one
      // chain's image stream, but guarded) is released and re-created.
      const inherited = chainResources?.get('global_accum')
      if (inherited && inputImage && (inherited.width !== inputImage.width || inherited.height !== inputImage.height)) {
        chainResources.delete('global_accum')
        this.releaseTransient(inherited, surfaces, owned)
      } else if (inherited) {
        chainResources.delete('global_accum')
        groupResources.set('global_accum', inherited)
      }
      if (!groupResources.has('global_accum')) {
        const accum = this.pool.acquire(inputImage?.width ?? renderOptions.width, inputImage?.height ?? renderOptions.height)
        accum.format = inputImage?.format ?? 'rgba16f'
        accum.clear()
        owned.add(accum)
        groupResources.set('global_accum', accum)
      }
    }
    const ownerStateSize = groupOwnerStateSize(group, renderOptions)
    const inputBundle = chainBundle(groupInput)
    const stepStates = group.steps.map((step, index) =>
      this.initializeGroupStepState(step, index === 0 ? undefined : ownerStateSize, inputBundle, renderOptions, owned))
    const particleSurfaces = this.resolveGroupParticleSurfaces(stepStates, surfaces, inputBundle.image)

    let lastGroupOutput = null
    for (let i = 0; i < N; i += 1) {
      const iterationOptions = {
        ...renderOptions,
        ...(particleSurfaces ? { particleSurfaces } : {}),
        frame: i,
        deltaTime: ITERATION_DELTA_TIME,
        time: iterationTime(renderOptions.time, N - 1 - i, renderOptions.legacy1x),
      }
      let stepInput = groupInput
      for (const state of stepStates) {
        stepInput = this.runGroupStepIterationSync(state, stepInput, stepStates, groupResources, surfaces, owned, iterationOptions, stats)
      }
      lastGroupOutput = stepInput
    }

    this.finishGroupResources(stepStates, groupResources, lastGroupOutput, surfaces, owned, chainResources)
    const retained = new Set(chainSurfaces(lastGroupOutput))
    for (const input of chainSurfaces(groupInput)) if (!retained.has(input)) this.releaseTransient(input, surfaces, owned)
    return lastGroupOutput
  }

  async runIteratedGroupAsync(group, groupInput, surfaces, owned, renderOptions, stats, scheduler, chainResources) {
    // Mirror of runIteratedGroupSync's pass-repeat rule (see its comment).
    const owner = group.steps.find((step) => step.definition?.iterated) ?? group.steps[0]
    const requested = resolveGroupParameter(owner, 'iterationCount', renderOptions)
    const iterationCount = owner.definition.passes.some((pass) => pass.repeat)
      ? Math.min(requested ?? 1, 1)
      : requested
    const N = Number.isFinite(iterationCount) ? iterationCount : 60
    if (!(N > 0)) return this.zeroIterationGroupOutput(group, groupInput, renderOptions, owned)

    const groupResources = new Map()
    if (group.loop) {
      const inputImage = chainBundle(groupInput).image
      // Chain-scoped accumulator, same as the sync path's comment above.
      const inherited = chainResources?.get('global_accum')
      if (inherited && inputImage && (inherited.width !== inputImage.width || inherited.height !== inputImage.height)) {
        chainResources.delete('global_accum')
        this.releaseTransient(inherited, surfaces, owned)
      } else if (inherited) {
        chainResources.delete('global_accum')
        groupResources.set('global_accum', inherited)
      }
      if (!groupResources.has('global_accum')) {
        const accum = this.pool.acquire(inputImage?.width ?? renderOptions.width, inputImage?.height ?? renderOptions.height)
        accum.format = inputImage?.format ?? 'rgba16f'
        accum.clear()
        owned.add(accum)
        groupResources.set('global_accum', accum)
      }
    }
    const ownerStateSize = groupOwnerStateSize(group, renderOptions)
    const inputBundle = chainBundle(groupInput)
    const stepStates = group.steps.map((step, index) =>
      this.initializeGroupStepState(step, index === 0 ? undefined : ownerStateSize, inputBundle, renderOptions, owned))
    const particleSurfaces = this.resolveGroupParticleSurfaces(stepStates, surfaces, inputBundle.image)

    let lastGroupOutput = null
    for (let i = 0; i < N; i += 1) {
      const iterationOptions = {
        ...renderOptions,
        ...(particleSurfaces ? { particleSurfaces } : {}),
        frame: i,
        deltaTime: ITERATION_DELTA_TIME,
        time: iterationTime(renderOptions.time, N - 1 - i, renderOptions.legacy1x),
      }
      let stepInput = groupInput
      for (const state of stepStates) {
        stepInput = await this.runGroupStepIterationAsync(state, stepInput, stepStates, groupResources, surfaces, owned, iterationOptions, stats, scheduler)
      }
      lastGroupOutput = stepInput
    }

    this.finishGroupResources(stepStates, groupResources, lastGroupOutput, surfaces, owned, chainResources)
    const retained = new Set(chainSurfaces(lastGroupOutput))
    for (const input of chainSurfaces(groupInput)) if (!retained.has(input)) this.releaseTransient(input, surfaces, owned)
    return lastGroupOutput
  }

  // Runs one step's full pass graph for a single iteration, reusing `state.resources` across
  // calls (never recreated) so `_`-prefixed/named scratch persists across iterations, and
  // routing particle-state names through the group-shared `groupResources`. Structurally mirrors
  // `runCanonicalEffectSync` (same three pass shapes: scatter/MRT/single-output); the divergences
  // are exactly the persistent-resources, group-routing, and selfTex bookkeeping described above.
  seedSkippedChainInputs(definition, inputBundle, resources) {
    const needed = new Set()
    for (const pass of definition.passes ?? []) {
      for (const resourceName of Object.values(pass.inputs ?? {})) needed.add(resourceName)
    }
    if (!inputBundle.image && needed.has('inputTex')) resources.set('inputTex', this.emptySurface)
    if (!inputBundle.volume && needed.has('inputTex3d')) resources.set('inputTex3d', this.emptySurface)
    if (!inputBundle.geometry && needed.has('inputGeo')) resources.set('inputGeo', this.emptySurface)
  }

  runGroupStepIterationSync(state, iterationInput, stepStates, groupResources, surfaces, owned, iterationOptions, stats) {
    if (state.step._skip === true) return iterationInput
    const definition = state.definition
    const inputBundle = chainBundle(iterationInput)
    const refreshedParams = this.refreshIterationParams(state, inputBundle, iterationOptions)
    if (refreshedParams) state.params = refreshedParams
    const bindings = this.buildBindings(definition, state.params, state.step.explicitParams, inputBundle.image, surfaces, iterationOptions, state.step)
    for (const [name, surface] of Object.entries(bindings.textures)) state.resources.set(name, surface)
    this.seedSkippedChainInputs(definition, inputBundle, state.resources)
    if (inputBundle.volume) state.resources.set('inputTex3d', inputBundle.volume)
    if (inputBundle.geometry) state.resources.set('inputGeo', inputBundle.geometry)
    this.seedTypedChainResources(definition, state.params, inputBundle, state.resources, iterationOptions, owned, state.step, surfaces)
    this.ensureGroupScratchResources(definition, state.params, state.resources, iterationOptions, owned)
    let lastOutput = null

    for (const pass of definition.passes) {
      if (!passIsActive(pass, bindings.uniforms, iterationOptions)) continue
      const repeat = resolveRepeatCount(pass, bindings.uniforms)
      if (!(repeat > 0)) continue

      if (pass.drawMode === 'points' || pass.drawMode === 'billboards') {
        const outputName = Object.values(pass.outputs ?? {})[0]
        if (!outputName) throw new Error(`${definition.id} pass "${pass.name}" has no fragment output`)
        const scatterKey = `${definition.id}:${pass.program}`
        const adapter = resolveScatterAdapter(scatterKey)
        if (typeof adapter !== 'function') throw new Error(`Missing CPU scatter adapter "${scatterKey}"`)
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const destination = this.groupOutputDestination(outputName, state, stepStates, iterationOptions, owned, pass)
          const inputs = this.groupInputTextures(definition, pass, state, stepStates, groupResources, iterationOptions, owned)
          const previous = textureSurface(isGroupSharedParticleTex(definition, outputName, Boolean(iterationOptions?.legacy1x)) ? groupResources.get(outputName) : state.resources.get(outputName))
          restorePassBackdrop(pass, destination, previous)
          const passUniformValues = this.passUniforms(pass, state.params, bindings.uniforms, definition.id)
          const scatterBindings = this.buildScatterBindings(destination, iterationOptions)
          const passStats = adapter({ pass, uniforms: passUniformValues, bindings: scatterBindings, inputs, destination, params: state.params })
          quantizeTexture(destination, destination.format)
          stats.passes += 1
          stats.pixels += passStats.pixels
          this.storeGroupOutput(outputName, destination, state, groupResources, surfaces, owned, Boolean(iterationOptions?.legacy1x))
          lastOutput = destination
        }
        continue
      }

      if (pass.drawMode === 'triangles') {
        const outputName = Object.values(pass.outputs ?? {})[0]
        if (!outputName) throw new Error(`${definition.id} pass "${pass.name}" has no fragment output`)
        const meshKey = `${definition.id}:${pass.program}`
        const adapter = resolveMeshAdapter(meshKey)
        if (typeof adapter !== 'function') throw new Error(`Missing CPU mesh adapter "${meshKey}"`)
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const destination = this.groupOutputDestination(outputName, state, stepStates, iterationOptions, owned, pass)
          const inputs = this.groupInputTextures(definition, pass, state, stepStates, groupResources, iterationOptions, owned)
          const previous = textureSurface(groupResources?.get(outputName) ?? state.resources.get(outputName))
          restorePassBackdrop(pass, destination, previous)
          const passUniformValues = this.passUniforms(pass, state.params, bindings.uniforms, definition.id)
          const scatterBindings = this.buildScatterBindings(destination, iterationOptions)
          const passStats = adapter({ pass, uniforms: passUniformValues, bindings: scatterBindings, inputs, destination, params: state.params, externalInputs: iterationOptions.externalInputs })
          quantizeTexture(destination, destination.format)
          stats.passes += 1
          stats.pixels += passStats.pixels
          this.storeGroupOutput(outputName, destination, state, groupResources, surfaces, owned, Boolean(iterationOptions?.legacy1x))
          lastOutput = destination
        }
        continue
      }

      const factory = this.resolveCanonicalFactory(definition, pass)
      if (pass.drawBuffers >= 2 && Array.isArray(factory.outputNames)) {
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const inputs = this.groupInputTextures(definition, pass, state, stepStates, groupResources, iterationOptions, owned)
          const passUniformValues = this.passUniforms(pass, state.params, bindings.uniforms, definition.id)
          const destinations = this.groupMrtDestinations(definition, pass, factory, state, stepStates, iterationOptions, owned)
          const surfaceList = destinations.map((entry) => entry.surface)
          const viewport = passViewportBox(pass, surfaceList[0].width, surfaceList[0].height, state.params, iterationOptions)
          if (viewport) for (const { name, surface } of destinations) restorePassBackdrop(pass, surface, textureSurface(groupResources?.get(name) ?? state.resources.get(name)))
          const kernel = bindCanonicalKernel(factory, {
            // Upstream binds the canvas size as `resolution` to every pass; the pixel loop
            // still covers the state-sized MRT destinations.
            width: iterationOptions.width,
            height: iterationOptions.height,
            time: iterationOptions.time,
            frame: iterationOptions.frame,
            deltaTime: iterationOptions.deltaTime,
            seed: iterationOptions.seed,
            uniforms: passUniformValues,
            textures: inputs,
            fullResolution: new Float32Array([iterationOptions.width, iterationOptions.height]),
            viewGlobals: iterationOptions.viewGlobals,
          })
          const passStats = this.runCanonicalMrtPass({
            kernel,
            destinations: surfaceList,
            uniforms: passUniformValues,
            textures: inputs,
            time: iterationOptions.time,
            seed: iterationOptions.seed,
            tileRows: this.tileRows,
            viewport,
          })
          for (const { name, surface } of destinations) {
            finishPixelAttachment(pass, name, surface, state.resources, viewport, groupResources)
            this.storeGroupOutput(name, surface, state, groupResources, surfaces, owned, Boolean(iterationOptions?.legacy1x))
          }
          stats.passes += 1
          stats.pixels += passStats.pixels
          lastOutput = surfaceList[surfaceList.length - 1]
        }
        continue
      }

      const outputName = Object.values(pass.outputs ?? {})[0]
      if (!outputName) throw new Error(`${definition.id} pass "${pass.name}" has no fragment output`)
      const viewport = passViewportBox(pass, iterationOptions.width, iterationOptions.height, state.params, iterationOptions)
      for (let iteration = 0; iteration < repeat; iteration += 1) {
        const destination = this.groupOutputDestination(outputName, state, stepStates, iterationOptions, owned, pass)
        if (viewport) restorePassBackdrop(pass, destination, textureSurface(groupResources?.get(outputName) ?? state.resources.get(outputName)))
        const inputs = this.groupInputTextures(definition, pass, state, stepStates, groupResources, iterationOptions, owned)
        const kernel = bindCanonicalKernel(factory, {
          width: destination.width,
          height: destination.height,
          time: iterationOptions.time,
          frame: iterationOptions.frame,
          deltaTime: iterationOptions.deltaTime,
          seed: iterationOptions.seed,
          uniforms: this.passUniforms(pass, state.params, bindings.uniforms, definition.id),
          textures: inputs,
          fullResolution: new Float32Array([iterationOptions.width, iterationOptions.height]),
          viewGlobals: iterationOptions.viewGlobals,
        })
        const passStats = runPass({ kernel, destination, time: iterationOptions.time, seed: iterationOptions.seed, tileRows: this.tileRows, viewport })
        finishPixelAttachment(pass, outputName, destination, state.resources, viewport, groupResources)
        stats.passes += 1
        stats.pixels += passStats.pixels
        this.storeGroupOutput(outputName, destination, state, groupResources, surfaces, owned, Boolean(iterationOptions?.legacy1x))
        lastOutput = destination
      }
    }

    const result = canonicalStepOutput(definition, state.params, iterationInput, state.resources, lastOutput, groupResources, Boolean(state.step.inlineStarter))
    if (state.selfTexSurface) {
      const resultImage = chainBundle(result).image
      assertSelfTexMatchesOutput(definition.id, resultImage, state.selfTexSurface)
      state.selfTexSurface.data.set(resultImage.data)
    }
    return result
  }

  async runGroupStepIterationAsync(state, iterationInput, stepStates, groupResources, surfaces, owned, iterationOptions, stats, scheduler) {
    if (state.step._skip === true) return iterationInput
    const definition = state.definition
    const inputBundle = chainBundle(iterationInput)
    const refreshedParams = this.refreshIterationParams(state, inputBundle, iterationOptions)
    if (refreshedParams) state.params = refreshedParams
    const bindings = this.buildBindings(definition, state.params, state.step.explicitParams, inputBundle.image, surfaces, iterationOptions, state.step)
    for (const [name, surface] of Object.entries(bindings.textures)) state.resources.set(name, surface)
    this.seedSkippedChainInputs(definition, inputBundle, state.resources)
    if (inputBundle.volume) state.resources.set('inputTex3d', inputBundle.volume)
    if (inputBundle.geometry) state.resources.set('inputGeo', inputBundle.geometry)
    this.seedTypedChainResources(definition, state.params, inputBundle, state.resources, iterationOptions, owned, state.step, surfaces)
    this.ensureGroupScratchResources(definition, state.params, state.resources, iterationOptions, owned)
    let lastOutput = null

    for (const pass of definition.passes) {
      if (!passIsActive(pass, bindings.uniforms, iterationOptions)) continue
      const repeat = resolveRepeatCount(pass, bindings.uniforms)
      if (!(repeat > 0)) continue

      if (pass.drawMode === 'points' || pass.drawMode === 'billboards') {
        const outputName = Object.values(pass.outputs ?? {})[0]
        if (!outputName) throw new Error(`${definition.id} pass "${pass.name}" has no fragment output`)
        const scatterKey = `${definition.id}:${pass.program}`
        const adapter = resolveScatterAdapter(scatterKey)
        if (typeof adapter !== 'function') throw new Error(`Missing CPU scatter adapter "${scatterKey}"`)
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const destination = this.groupOutputDestination(outputName, state, stepStates, iterationOptions, owned, pass)
          const inputs = this.groupInputTextures(definition, pass, state, stepStates, groupResources, iterationOptions, owned)
          const previous = textureSurface(isGroupSharedParticleTex(definition, outputName, Boolean(iterationOptions?.legacy1x)) ? groupResources.get(outputName) : state.resources.get(outputName))
          restorePassBackdrop(pass, destination, previous)
          const passUniformValues = this.passUniforms(pass, state.params, bindings.uniforms, definition.id)
          const scatterBindings = this.buildScatterBindings(destination, iterationOptions)
          const passStats = adapter({ pass, uniforms: passUniformValues, bindings: scatterBindings, inputs, destination, params: state.params })
          quantizeTexture(destination, destination.format)
          stats.passes += 1
          stats.pixels += passStats.pixels
          this.storeGroupOutput(outputName, destination, state, groupResources, surfaces, owned, Boolean(iterationOptions?.legacy1x))
          lastOutput = destination
        }
        continue
      }

      if (pass.drawMode === 'triangles') {
        const outputName = Object.values(pass.outputs ?? {})[0]
        if (!outputName) throw new Error(`${definition.id} pass "${pass.name}" has no fragment output`)
        const meshKey = `${definition.id}:${pass.program}`
        const adapter = resolveMeshAdapter(meshKey)
        if (typeof adapter !== 'function') throw new Error(`Missing CPU mesh adapter "${meshKey}"`)
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const destination = this.groupOutputDestination(outputName, state, stepStates, iterationOptions, owned, pass)
          const inputs = this.groupInputTextures(definition, pass, state, stepStates, groupResources, iterationOptions, owned)
          const previous = textureSurface(groupResources?.get(outputName) ?? state.resources.get(outputName))
          restorePassBackdrop(pass, destination, previous)
          const passUniformValues = this.passUniforms(pass, state.params, bindings.uniforms, definition.id)
          const scatterBindings = this.buildScatterBindings(destination, iterationOptions)
          const passStats = adapter({ pass, uniforms: passUniformValues, bindings: scatterBindings, inputs, destination, params: state.params, externalInputs: iterationOptions.externalInputs })
          quantizeTexture(destination, destination.format)
          stats.passes += 1
          stats.pixels += passStats.pixels
          this.storeGroupOutput(outputName, destination, state, groupResources, surfaces, owned, Boolean(iterationOptions?.legacy1x))
          lastOutput = destination
        }
        continue
      }

      const factory = this.resolveCanonicalFactory(definition, pass)
      if (pass.drawBuffers >= 2 && Array.isArray(factory.outputNames)) {
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const inputs = this.groupInputTextures(definition, pass, state, stepStates, groupResources, iterationOptions, owned)
          const passUniformValues = this.passUniforms(pass, state.params, bindings.uniforms, definition.id)
          const destinations = this.groupMrtDestinations(definition, pass, factory, state, stepStates, iterationOptions, owned)
          const surfaceList = destinations.map((entry) => entry.surface)
          const viewport = passViewportBox(pass, surfaceList[0].width, surfaceList[0].height, state.params, iterationOptions)
          if (viewport) for (const { name, surface } of destinations) restorePassBackdrop(pass, surface, textureSurface(groupResources?.get(name) ?? state.resources.get(name)))
          const kernel = bindCanonicalKernel(factory, {
            // Upstream binds the canvas size as `resolution` to every pass; the pixel loop
            // still covers the state-sized MRT destinations.
            width: iterationOptions.width,
            height: iterationOptions.height,
            time: iterationOptions.time,
            frame: iterationOptions.frame,
            deltaTime: iterationOptions.deltaTime,
            seed: iterationOptions.seed,
            uniforms: passUniformValues,
            textures: inputs,
            fullResolution: new Float32Array([iterationOptions.width, iterationOptions.height]),
            viewGlobals: iterationOptions.viewGlobals,
          })
          const passStats = await this.runCanonicalMrtPassAsync({
            kernel,
            destinations: surfaceList,
            uniforms: passUniformValues,
            textures: inputs,
            time: iterationOptions.time,
            seed: iterationOptions.seed,
            tileRows: this.tileRows,
            scheduler,
            viewport,
          })
          for (const { name, surface } of destinations) {
            finishPixelAttachment(pass, name, surface, state.resources, viewport, groupResources)
            this.storeGroupOutput(name, surface, state, groupResources, surfaces, owned, Boolean(iterationOptions?.legacy1x))
          }
          stats.passes += 1
          stats.pixels += passStats.pixels
          lastOutput = surfaceList[surfaceList.length - 1]
        }
        continue
      }

      const outputName = Object.values(pass.outputs ?? {})[0]
      if (!outputName) throw new Error(`${definition.id} pass "${pass.name}" has no fragment output`)
      const viewport = passViewportBox(pass, iterationOptions.width, iterationOptions.height, state.params, iterationOptions)
      for (let iteration = 0; iteration < repeat; iteration += 1) {
        const destination = this.groupOutputDestination(outputName, state, stepStates, iterationOptions, owned, pass)
        if (viewport) restorePassBackdrop(pass, destination, textureSurface(groupResources?.get(outputName) ?? state.resources.get(outputName)))
        const inputs = this.groupInputTextures(definition, pass, state, stepStates, groupResources, iterationOptions, owned)
        const kernel = bindCanonicalKernel(factory, {
          width: destination.width,
          height: destination.height,
          time: iterationOptions.time,
          frame: iterationOptions.frame,
          deltaTime: iterationOptions.deltaTime,
          seed: iterationOptions.seed,
          uniforms: this.passUniforms(pass, state.params, bindings.uniforms, definition.id),
          textures: inputs,
          fullResolution: new Float32Array([iterationOptions.width, iterationOptions.height]),
          viewGlobals: iterationOptions.viewGlobals,
        })
        const passStats = await runPassAsync({ kernel, destination, time: iterationOptions.time, seed: iterationOptions.seed, tileRows: this.tileRows, scheduler, viewport })
        finishPixelAttachment(pass, outputName, destination, state.resources, viewport, groupResources)
        stats.passes += 1
        stats.pixels += passStats.pixels
        this.storeGroupOutput(outputName, destination, state, groupResources, surfaces, owned, Boolean(iterationOptions?.legacy1x))
        lastOutput = destination
      }
    }

    const result = canonicalStepOutput(definition, state.params, iterationInput, state.resources, lastOutput, groupResources, Boolean(state.step.inlineStarter))
    if (state.selfTexSurface) {
      const resultImage = chainBundle(result).image
      assertSelfTexMatchesOutput(definition.id, resultImage, state.selfTexSurface)
      state.selfTexSurface.data.set(resultImage.data)
    }
    return result
  }

  runCanonicalEffectSync(step, current, surfaces, owned, renderOptions, stats, chainResources = null) {
    const inputBundle = chainBundle(current)
    const currentImage = inputBundle.image
    const params = inheritVolumeSize(step.definition, this.effectParams(step, renderOptions), inputBundle, step, Boolean(renderOptions?.legacy1x))
    const bindings = this.buildBindings(step.definition, params, step.explicitParams, currentImage, surfaces, renderOptions, step)
    const resources = new Map(Object.entries(bindings.textures))
    if (currentImage) resources.set('inputTex', currentImage)
    if (step.definition.loopRole === 'begin') {
      resources.set('global_accum', chainResources?.get('global_accum') ?? this.emptySurface)
    }
    if (inputBundle.volume) resources.set('inputTex3d', inputBundle.volume)
    if (inputBundle.geometry) resources.set('inputGeo', inputBundle.geometry)
    this.seedSkippedChainInputs(step.definition, inputBundle, resources)
    this.seedTypedChainResources(step.definition, params, inputBundle, resources, renderOptions, owned, step, surfaces)
    this.initializeCanonicalResources(step.definition, params, resources, renderOptions, owned)
    let lastOutput = null

    for (const pass of step.definition.passes) {
      if (!passIsActive(pass, bindings.uniforms, renderOptions)) continue
      const repeat = resolveRepeatCount(pass, bindings.uniforms)
      if (!(repeat > 0)) continue

      if (pass.drawMode === 'points' || pass.drawMode === 'billboards') {
        const outputName = Object.values(pass.outputs ?? {})[0]
        if (!outputName) throw new Error(`${step.definition.id} pass "${pass.name}" has no fragment output`)
        const scatterKey = `${step.definition.id}:${pass.program}`
        const adapter = resolveScatterAdapter(scatterKey)
        if (typeof adapter !== 'function') throw new Error(`Missing CPU scatter adapter "${scatterKey}"`)
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const destination = this.canonicalDestination(step.definition, outputName, params, renderOptions, pass, resources)
          owned.add(destination)
          const textures = this.canonicalTextures(step.definition, pass, resources)
          const previous = textureSurface(resources.get(outputName))
          restorePassBackdrop(pass, destination, previous)
          const passUniformValues = this.passUniforms(pass, params, bindings.uniforms, step.definition.id)
          const scatterBindings = this.buildScatterBindings(destination, renderOptions)
          const passStats = adapter({ pass, uniforms: passUniformValues, bindings: scatterBindings, inputs: textures, destination, params })
          quantizeTexture(destination, destination.format)
          stats.passes += 1
          stats.pixels += passStats.pixels
          this.replaceCanonicalResource(outputName, destination, resources, surfaces, owned)
          lastOutput = destination
        }
        continue
      }

      if (pass.drawMode === 'triangles') {
        const outputName = Object.values(pass.outputs ?? {})[0]
        if (!outputName) throw new Error(`${step.definition.id} pass "${pass.name}" has no fragment output`)
        const meshKey = `${step.definition.id}:${pass.program}`
        const adapter = resolveMeshAdapter(meshKey)
        if (typeof adapter !== 'function') throw new Error(`Missing CPU mesh adapter "${meshKey}"`)
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const destination = this.canonicalDestination(step.definition, outputName, params, renderOptions, pass, resources)
          owned.add(destination)
          const textures = this.canonicalTextures(step.definition, pass, resources)
          const previous = textureSurface(resources.get(outputName))
          restorePassBackdrop(pass, destination, previous)
          const passUniformValues = this.passUniforms(pass, params, bindings.uniforms, step.definition.id)
          const scatterBindings = this.buildScatterBindings(destination, renderOptions)
          const passStats = adapter({ pass, uniforms: passUniformValues, bindings: scatterBindings, inputs: textures, destination, params, externalInputs: renderOptions.externalInputs })
          quantizeTexture(destination, destination.format)
          stats.passes += 1
          stats.pixels += passStats.pixels
          this.replaceCanonicalResource(outputName, destination, resources, surfaces, owned)
          lastOutput = destination
        }
        continue
      }

      const factory = this.resolveCanonicalFactory(step.definition, pass)
      if (pass.drawBuffers >= 2 && Array.isArray(factory.outputNames)) {
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const textures = this.canonicalTextures(step.definition, pass, resources)
          const passUniformValues = this.passUniforms(pass, params, bindings.uniforms, step.definition.id)
          const destinations = this.canonicalMrtDestinations(step.definition, pass, factory, params, renderOptions, owned, resources)
          const surfaceList = destinations.map((entry) => entry.surface)
          const viewport = passViewportBox(pass, surfaceList[0].width, surfaceList[0].height, params, renderOptions)
          if (viewport) for (const { name, surface } of destinations) restorePassBackdrop(pass, surface, textureSurface(resources.get(name)))
          const kernel = bindCanonicalKernel(factory, {
            // Upstream binds the canvas size as `resolution` to every pass; the pixel loop
            // still covers the state-sized MRT destinations.
            width: renderOptions.width,
            height: renderOptions.height,
            time: renderOptions.time,
            frame: renderOptions.frame,
            deltaTime: renderOptions.deltaTime ?? 0,
            seed: renderOptions.seed,
            uniforms: passUniformValues,
            textures,
            fullResolution: new Float32Array([renderOptions.width, renderOptions.height]),
            viewGlobals: renderOptions.viewGlobals,
          })
          const passStats = this.runCanonicalMrtPass({
            kernel,
            destinations: surfaceList,
            uniforms: passUniformValues,
            textures,
            time: renderOptions.time,
            seed: renderOptions.seed,
            tileRows: this.tileRows,
            viewport,
          })
          for (const { name, surface } of destinations) {
            finishPixelAttachment(pass, name, surface, resources, viewport)
            this.replaceCanonicalResource(name, surface, resources, surfaces, owned)
          }
          stats.passes += 1
          stats.pixels += passStats.pixels
          lastOutput = surfaceList[surfaceList.length - 1]
        }
        continue
      }

      const outputName = Object.values(pass.outputs ?? {})[0]
      if (!outputName) throw new Error(`${step.definition.id} pass "${pass.name}" has no fragment output`)
      const viewport = passViewportBox(pass, renderOptions.width, renderOptions.height, params, renderOptions)
      for (let iteration = 0; iteration < repeat; iteration += 1) {
        const destination = this.canonicalDestination(step.definition, outputName, params, renderOptions, pass, resources)
        owned.add(destination)
        if (viewport) restorePassBackdrop(pass, destination, textureSurface(resources.get(outputName)))
        const textures = this.canonicalTextures(step.definition, pass, resources)
        const kernel = bindCanonicalKernel(factory, {
          width: destination.width,
          height: destination.height,
          time: renderOptions.time,
          frame: renderOptions.frame,
          deltaTime: renderOptions.deltaTime ?? 0,
          seed: renderOptions.seed,
          uniforms: this.passUniforms(pass, params, bindings.uniforms, step.definition.id),
          textures,
          fullResolution: new Float32Array([renderOptions.width, renderOptions.height]),
          viewGlobals: renderOptions.viewGlobals,
        })
        const passStats = runPass({ kernel, destination, time: renderOptions.time, seed: renderOptions.seed, tileRows: this.tileRows, viewport })
        finishPixelAttachment(pass, outputName, destination, resources, viewport)
        stats.passes += 1
        stats.pixels += passStats.pixels
        this.replaceCanonicalResource(outputName, destination, resources, surfaces, owned)
        lastOutput = destination
      }
    }

    const result = canonicalStepOutput(step.definition, params, current, resources, lastOutput, undefined, Boolean(step.inlineStarter))
    const retained = new Set(chainSurfaces(result))
    if (chainResources && step.definition.loopRole === 'end') {
      const accum = textureSurface(resources.get('global_accum'))
      if (accum) {
        const previousAccum = chainResources.get('global_accum')
        chainResources.set('global_accum', accum)
        if (previousAccum && previousAccum !== accum && !retained.has(previousAccum)) this.releaseTransient(previousAccum, surfaces, owned)
      }
    }
    if (chainResources?.has('global_accum')) retained.add(chainResources.get('global_accum'))
    for (const resource of new Set([...resources.values(), ...chainSurfaces(current)])) {
      if (!retained.has(textureSurface(resource))) this.releaseTransient(textureSurface(resource), surfaces, owned)
    }
    return result
  }

  async runCanonicalEffectAsync(step, current, surfaces, owned, renderOptions, stats, scheduler, chainResources = null) {
    const inputBundle = chainBundle(current)
    const currentImage = inputBundle.image
    const params = inheritVolumeSize(step.definition, this.effectParams(step, renderOptions), inputBundle, step, Boolean(renderOptions?.legacy1x))
    const bindings = this.buildBindings(step.definition, params, step.explicitParams, currentImage, surfaces, renderOptions, step)
    const resources = new Map(Object.entries(bindings.textures))
    if (currentImage) resources.set('inputTex', currentImage)
    if (step.definition.loopRole === 'begin') {
      resources.set('global_accum', chainResources?.get('global_accum') ?? this.emptySurface)
    }
    if (inputBundle.volume) resources.set('inputTex3d', inputBundle.volume)
    if (inputBundle.geometry) resources.set('inputGeo', inputBundle.geometry)
    this.seedSkippedChainInputs(step.definition, inputBundle, resources)
    this.seedTypedChainResources(step.definition, params, inputBundle, resources, renderOptions, owned, step, surfaces)
    this.initializeCanonicalResources(step.definition, params, resources, renderOptions, owned)
    let lastOutput = null

    for (const pass of step.definition.passes) {
      if (!passIsActive(pass, bindings.uniforms, renderOptions)) continue
      const repeat = resolveRepeatCount(pass, bindings.uniforms)
      if (!(repeat > 0)) continue

      if (pass.drawMode === 'points' || pass.drawMode === 'billboards') {
        const outputName = Object.values(pass.outputs ?? {})[0]
        if (!outputName) throw new Error(`${step.definition.id} pass "${pass.name}" has no fragment output`)
        const scatterKey = `${step.definition.id}:${pass.program}`
        const adapter = resolveScatterAdapter(scatterKey)
        if (typeof adapter !== 'function') throw new Error(`Missing CPU scatter adapter "${scatterKey}"`)
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const destination = this.canonicalDestination(step.definition, outputName, params, renderOptions, pass, resources)
          owned.add(destination)
          const textures = this.canonicalTextures(step.definition, pass, resources)
          const previous = textureSurface(resources.get(outputName))
          restorePassBackdrop(pass, destination, previous)
          const passUniformValues = this.passUniforms(pass, params, bindings.uniforms, step.definition.id)
          const scatterBindings = this.buildScatterBindings(destination, renderOptions)
          const passStats = adapter({ pass, uniforms: passUniformValues, bindings: scatterBindings, inputs: textures, destination, params })
          quantizeTexture(destination, destination.format)
          stats.passes += 1
          stats.pixels += passStats.pixels
          this.replaceCanonicalResource(outputName, destination, resources, surfaces, owned)
          lastOutput = destination
        }
        continue
      }

      if (pass.drawMode === 'triangles') {
        const outputName = Object.values(pass.outputs ?? {})[0]
        if (!outputName) throw new Error(`${step.definition.id} pass "${pass.name}" has no fragment output`)
        const meshKey = `${step.definition.id}:${pass.program}`
        const adapter = resolveMeshAdapter(meshKey)
        if (typeof adapter !== 'function') throw new Error(`Missing CPU mesh adapter "${meshKey}"`)
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const destination = this.canonicalDestination(step.definition, outputName, params, renderOptions, pass, resources)
          owned.add(destination)
          const textures = this.canonicalTextures(step.definition, pass, resources)
          const previous = textureSurface(resources.get(outputName))
          restorePassBackdrop(pass, destination, previous)
          const passUniformValues = this.passUniforms(pass, params, bindings.uniforms, step.definition.id)
          const scatterBindings = this.buildScatterBindings(destination, renderOptions)
          const passStats = adapter({ pass, uniforms: passUniformValues, bindings: scatterBindings, inputs: textures, destination, params, externalInputs: renderOptions.externalInputs })
          quantizeTexture(destination, destination.format)
          stats.passes += 1
          stats.pixels += passStats.pixels
          this.replaceCanonicalResource(outputName, destination, resources, surfaces, owned)
          lastOutput = destination
        }
        continue
      }

      const factory = this.resolveCanonicalFactory(step.definition, pass)
      if (pass.drawBuffers >= 2 && Array.isArray(factory.outputNames)) {
        for (let iteration = 0; iteration < repeat; iteration += 1) {
          const textures = this.canonicalTextures(step.definition, pass, resources)
          const passUniformValues = this.passUniforms(pass, params, bindings.uniforms, step.definition.id)
          const destinations = this.canonicalMrtDestinations(step.definition, pass, factory, params, renderOptions, owned, resources)
          const surfaceList = destinations.map((entry) => entry.surface)
          const viewport = passViewportBox(pass, surfaceList[0].width, surfaceList[0].height, params, renderOptions)
          if (viewport) for (const { name, surface } of destinations) restorePassBackdrop(pass, surface, textureSurface(resources.get(name)))
          const kernel = bindCanonicalKernel(factory, {
            // Upstream binds the canvas size as `resolution` to every pass; the pixel loop
            // still covers the state-sized MRT destinations.
            width: renderOptions.width,
            height: renderOptions.height,
            time: renderOptions.time,
            frame: renderOptions.frame,
            deltaTime: renderOptions.deltaTime ?? 0,
            seed: renderOptions.seed,
            uniforms: passUniformValues,
            textures,
            fullResolution: new Float32Array([renderOptions.width, renderOptions.height]),
            viewGlobals: renderOptions.viewGlobals,
          })
          const passStats = await this.runCanonicalMrtPassAsync({
            kernel,
            destinations: surfaceList,
            uniforms: passUniformValues,
            textures,
            time: renderOptions.time,
            seed: renderOptions.seed,
            tileRows: this.tileRows,
            scheduler,
            viewport,
          })
          for (const { name, surface } of destinations) {
            finishPixelAttachment(pass, name, surface, resources, viewport)
            this.replaceCanonicalResource(name, surface, resources, surfaces, owned)
          }
          stats.passes += 1
          stats.pixels += passStats.pixels
          lastOutput = surfaceList[surfaceList.length - 1]
        }
        continue
      }

      const outputName = Object.values(pass.outputs ?? {})[0]
      if (!outputName) throw new Error(`${step.definition.id} pass "${pass.name}" has no fragment output`)
      const viewport = passViewportBox(pass, renderOptions.width, renderOptions.height, params, renderOptions)
      for (let iteration = 0; iteration < repeat; iteration += 1) {
        const destination = this.canonicalDestination(step.definition, outputName, params, renderOptions, pass, resources)
        owned.add(destination)
        if (viewport) restorePassBackdrop(pass, destination, textureSurface(resources.get(outputName)))
        const textures = this.canonicalTextures(step.definition, pass, resources)
        const kernel = bindCanonicalKernel(factory, {
          width: destination.width,
          height: destination.height,
          time: renderOptions.time,
          frame: renderOptions.frame,
          deltaTime: renderOptions.deltaTime ?? 0,
          seed: renderOptions.seed,
          uniforms: this.passUniforms(pass, params, bindings.uniforms, step.definition.id),
          textures,
          fullResolution: new Float32Array([renderOptions.width, renderOptions.height]),
          viewGlobals: renderOptions.viewGlobals,
        })
        const passStats = await runPassAsync({ kernel, destination, time: renderOptions.time, seed: renderOptions.seed, tileRows: this.tileRows, scheduler, viewport })
        finishPixelAttachment(pass, outputName, destination, resources, viewport)
        stats.passes += 1
        stats.pixels += passStats.pixels
        this.replaceCanonicalResource(outputName, destination, resources, surfaces, owned)
        lastOutput = destination
      }
    }

    const result = canonicalStepOutput(step.definition, params, current, resources, lastOutput, undefined, Boolean(step.inlineStarter))
    const retained = new Set(chainSurfaces(result))
    if (chainResources && step.definition.loopRole === 'end') {
      const accum = textureSurface(resources.get('global_accum'))
      if (accum) {
        const previousAccum = chainResources.get('global_accum')
        chainResources.set('global_accum', accum)
        if (previousAccum && previousAccum !== accum && !retained.has(previousAccum)) this.releaseTransient(previousAccum, surfaces, owned)
      }
    }
    if (chainResources?.has('global_accum')) retained.add(chainResources.get('global_accum'))
    for (const resource of new Set([...resources.values(), ...chainSurfaces(current)])) {
      if (!retained.has(textureSurface(resource))) this.releaseTransient(textureSurface(resource), surfaces, owned)
    }
    return result
  }

  isRetained(surface, surfaces) {
    for (const retained of surfaces.values()) if (textureSurface(retained) === surface) return true
    return false
  }

  releaseTransient(surface, surfaces, owned) {
    if (!surface || !owned.has(surface) || this.isRetained(surface, surfaces)) return
    this.pool.release(surface)
    owned.delete(surface)
  }

  writeSurface(name, current, surfaces, owned) {
    const previous = surfaces.get(name)
    surfaces.set(name, current)
    if (previous && previous !== current && !this.isRetained(previous, surfaces) && owned.has(previous)) {
      this.pool.release(previous)
      owned.delete(previous)
    }
  }

  runEffectSync(step, current, surfaces, owned, renderOptions, stats, chainResources = null) {
    if (step._skip === true) return current
    if (step.definition.passes[0].program) return this.runCanonicalEffectSync(step, current, surfaces, owned, renderOptions, stats, chainResources)
    const inputWasBundle = isChainBundle(current)
    const inputBundle = chainBundle(current)
    const currentImage = inputBundle.image
    const params = this.effectParams(step, renderOptions)
    const bindings = this.buildBindings(step.definition, params, step.explicitParams, currentImage, surfaces, renderOptions, step)
    let passInput = currentImage
    for (const pass of step.definition.passes) {
      const destination = this.pool.acquire(renderOptions.width, renderOptions.height)
      owned.add(destination)
      const textures = { ...bindings.textures }
      if (passInput) textures.inputTex = passInput
      for (const [textureName, source] of Object.entries(pass.inputs ?? {})) {
        if (source === 'input') textures[textureName] = passInput
        else if (params[source]?.kind === 'surface') textures[textureName] = surfaces.get(params[source].name)
      }
      const passStats = runPass({
        kernel: this.resolveKernel(pass.kernel),
        destination,
        uniforms: { ...(renderOptions.viewGlobals ?? {}), ...bindings.uniforms, ...(pass.uniforms ?? {}) },
        textures,
        time: renderOptions.time,
        seed: renderOptions.seed,
        tileRows: this.tileRows,
      })
      stats.passes += 1
      stats.pixels += passStats.pixels
      if (passInput !== currentImage) this.releaseTransient(passInput, surfaces, owned)
      passInput = destination
    }
    const result = inputWasBundle ? { ...current, image: passInput } : passInput
    if (currentImage && !chainSurfaces(result).includes(currentImage)) this.releaseTransient(currentImage, surfaces, owned)
    return result
  }

  async runEffectAsync(step, current, surfaces, owned, renderOptions, stats, scheduler, chainResources = null) {
    if (step._skip === true) return current
    if (step.definition.passes[0].program) return this.runCanonicalEffectAsync(step, current, surfaces, owned, renderOptions, stats, scheduler, chainResources)
    const inputWasBundle = isChainBundle(current)
    const inputBundle = chainBundle(current)
    const currentImage = inputBundle.image
    const params = this.effectParams(step, renderOptions)
    const bindings = this.buildBindings(step.definition, params, step.explicitParams, currentImage, surfaces, renderOptions, step)
    let passInput = currentImage
    for (const pass of step.definition.passes) {
      const destination = this.pool.acquire(renderOptions.width, renderOptions.height)
      owned.add(destination)
      const textures = { ...bindings.textures }
      if (passInput) textures.inputTex = passInput
      for (const [textureName, source] of Object.entries(pass.inputs ?? {})) {
        if (source === 'input') textures[textureName] = passInput
        else if (params[source]?.kind === 'surface') textures[textureName] = surfaces.get(params[source].name)
      }
      const passStats = await runPassAsync({
        kernel: this.resolveKernel(pass.kernel),
        destination,
        uniforms: { ...(renderOptions.viewGlobals ?? {}), ...bindings.uniforms, ...(pass.uniforms ?? {}) },
        textures,
        time: renderOptions.time,
        seed: renderOptions.seed,
        tileRows: this.tileRows,
        scheduler,
      })
      stats.passes += 1
      stats.pixels += passStats.pixels
      if (passInput !== currentImage) this.releaseTransient(passInput, surfaces, owned)
      passInput = destination
    }
    const result = inputWasBundle ? { ...current, image: passInput } : passInput
    if (currentImage && !chainSurfaces(result).includes(currentImage)) this.releaseTransient(currentImage, surfaces, owned)
    return result
  }

  finish(plan, surfaces, owned, renderOptions, stats, startedAt) {
    const rendered = surfaces.get(plan.renderSurface)
    if (!rendered) throw new Error(`Surface ${plan.renderSurface} has not been written`)
    const resultSurface = rendered.clone()
    for (const surface of [...owned]) {
      this.pool.release(surface)
      owned.delete(surface)
    }
    stats.pool = this.pool.stats()
    return new RenderResult(resultSurface, {
      elapsedMs: performance.now() - startedAt,
      seed: renderOptions.seed,
      time: renderOptions.time,
      gamut: plan.gamut ?? null,
      shaders: plan.shaders ?? null,
      shadersEdition: plan.shadersEdition ?? null,
      stats,
    })
  }

  cleanup(owned) {
    for (const surface of [...owned]) {
      if (this.pool.inUse.has(surface)) this.pool.release(surface)
      owned.delete(surface)
    }
  }

  // Runs one compiled chain and returns its final value. A step's `inlineChains`
  // (chain arguments such as `tex: solid(color: #f00)`) run before the iteration
  // group that holds the step, and each writes the hidden surface that the step's
  // argument names. Upstream compiles those chains into steps directly ahead of the
  // consuming effect; they read nothing that the group itself writes.
  // The built-in surface I/O steps. read3d starts a chain bundle from a stored
  // volume and geometry; write3d stores the current bundle's volume and geometry
  // under its two names (`none` stores nothing) and passes the chain through, as
  // upstream's `_write3d` blits and passes through.
  acquireBlankSurface(renderOptions, owned) {
    const blank = this.pool.acquire(renderOptions.width, renderOptions.height)
    blank.format = 'rgba16f'
    blank.clear()
    owned.add(blank)
    return blank
  }

  runSurfaceIoStep(step, current, surfaces, owned, renderOptions) {
    if (step.kind === 'read') {
      const surface = surfaces.get(step.surface)
      if (!surface) throw new Error(`Surface ${step.surface} has not been written`)
      return surface
    }
    if (step.kind === 'write') {
      const image = chainBundle(current).image
      if (image) this.writeSurface(step.surface, image, surfaces, owned)
      else if (!surfaces.has(step.surface)) this.writeSurface(step.surface, this.acquireBlankSurface(renderOptions, owned), surfaces, owned)
      return current
    }
    if (step.kind === 'write3d') {
      const bundle = chainBundle(current)
      if (step.volume !== 'none' && bundle.volume) this.writeSurface(step.volume, bundle.volume, surfaces, owned)
      if (step.geometry !== 'none' && bundle.geometry) this.writeSurface(step.geometry, bundle.geometry, surfaces, owned)
      return current
    }
    const volume = surfaces.get(step.volume)
    if (!volume) throw new Error(`Surface ${step.volume} has not been written`)
    return { image: null, volume, geometry: surfaces.get(step.geometry) ?? null, volumeSize: volume.width }
  }

  beginChainStorage(chain, surfaces, renderOptions) {
    const sharedStorage = sharedStorageTargets(chain.steps, Boolean(renderOptions?.legacy1x))
    // The named-surface table retains a shared target between steps. The
    // binding itself is its private key, invisible to DSL surface names.
    for (const { binding } of sharedStorage.values()) surfaces.set(binding, binding)
    return { ...renderOptions, sharedStorage }
  }

  endChainStorage(sharedStorage, result, surfaces, owned) {
    if (!sharedStorage.size) return
    const retained = new Set(chainSurfaces(result))
    for (const { binding } of sharedStorage.values()) {
      surfaces.delete(binding)
      if (!retained.has(binding.surface)) this.releaseTransient(binding.surface, surfaces, owned)
    }
  }

  runChainSync(chain, surfaces, owned, renderOptions, stats) {
    // The chain-scoped resource map carries the loop accumulator across the
    // chain's loop regions, matching upstream's chain-scoped shared globals.
    // Each inline chain argument is its own chain scope (fresh map inside the
    // recursive call).
    const chainResources = new Map()
    renderOptions = this.beginChainStorage(chain, surfaces, renderOptions)
    let current = null
    for (const group of iterationGroups(chain, renderOptions)) {
      const only = group.steps.length === 1 ? group.steps[0] : null
      if (only && isSurfaceIo(only)) {
        current = this.runSurfaceIoStep(only, current, surfaces, owned, renderOptions)
      } else {
        for (const step of group.steps) {
          if (step._skip === true) continue
          for (const inline of step.inlineChains ?? []) {
            const value = this.runChainSync(inline.chain, surfaces, owned, renderOptions, stats)
            const image = chainBundle(value).image ?? this.acquireBlankSurface(renderOptions, owned)
            this.writeSurface(inline.surface, image, surfaces, owned)
          }
        }
        current = this.runIterationGroupSync(group, current, surfaces, owned, renderOptions, stats, chainResources)
      }
    }
    this.endChainStorage(renderOptions.sharedStorage, current, surfaces, owned)
    return current
  }

  async runChainAsync(chain, surfaces, owned, renderOptions, stats, scheduler) {
    // Chain-scoped resource map, mirroring runChainSync above.
    const chainResources = new Map()
    renderOptions = this.beginChainStorage(chain, surfaces, renderOptions)
    let current = null
    for (const group of iterationGroups(chain, renderOptions)) {
      const only = group.steps.length === 1 ? group.steps[0] : null
      if (only && isSurfaceIo(only)) {
        current = this.runSurfaceIoStep(only, current, surfaces, owned, renderOptions)
      } else {
        for (const step of group.steps) {
          if (step._skip === true) continue
          for (const inline of step.inlineChains ?? []) {
            const value = await this.runChainAsync(inline.chain, surfaces, owned, renderOptions, stats, scheduler)
            const image = chainBundle(value).image ?? this.acquireBlankSurface(renderOptions, owned)
            this.writeSurface(inline.surface, image, surfaces, owned)
          }
        }
        current = await this.runIterationGroupAsync(group, current, surfaces, owned, renderOptions, stats, scheduler, chainResources)
      }
    }
    this.endChainStorage(renderOptions.sharedStorage, current, surfaces, owned)
    return current
  }

  _resolveLegacyRenderer(source, options) {
    const requestedVersion = extractShadersPragma(source, options)
    if (requestedVersion === null) return null
    const hasExplicitOption = Object.hasOwn(options, 'legacyShadersProvider') || Object.hasOwn(options, 'legacyEditions')
    const provider = hasExplicitOption
      ? (options.legacyShadersProvider ?? options.legacyEditions ?? null)
      : this.legacyShadersProvider
    const edition = resolveLegacyEdition(requestedVersion, provider)
    if (!edition) {
      throw new Error(`No 1.x shader edition available to render 'shaders ${requestedVersion}'`)
    }
    const renderer = new CpuRenderer({
      registry: edition.registry,
      kernels: edition.kernels,
      kernelFactories: edition.kernelFactories,
      legacyShadersProvider: null,
      pool: this.pool,
      tileRows: this.tileRows,
      emptySurface: this.emptySurface,
      cpuTextureCacheByteLimit: this.cpuTextureCacheByteLimit,
    })
    return { edition, renderer }
  }

  render(source, options = {}) {
    if (!options._resolvedLegacyEdition) {
      const legacy = this._resolveLegacyRenderer(source, options)
      if (legacy) {
        const result = legacy.renderer.render(source, { ...options, _resolvedLegacyEdition: legacy.edition })
        this._configureSinks(result.width, result.height)
        this._submitToSinks(result, options.presentationTimestamp)
        return result
      }
    }
    const startedAt = performance.now()
    const renderOptions = assertRenderOptions(options)
    const plan = compileDsl(source, this.registry, options)
    assertNoControlFlow(plan)
    const viewGlobals = evaluateProgramViewGlobals(plan.camera, renderOptions)
    this._configureSinks(renderOptions.width, renderOptions.height)
    const chainOptions = { ...renderOptions, gamut: plan.gamut ?? null, legacy1x: Boolean(plan.shaders), viewGlobals }
    const surfaces = new Map(renderOptions.seedSurfaces ? Object.entries(renderOptions.seedSurfaces) : [])
    const owned = new Set()
    const stats = { passes: 0, pixels: 0 }
    try {
      for (const chain of plan.chains) this.runChainSync(chain, surfaces, owned, chainOptions, stats)
      const result = this.finish(plan, surfaces, owned, chainOptions, stats, startedAt)
      this._submitToSinks(result, options.presentationTimestamp)
      return result
    } finally {
      this.cleanup(owned)
    }
  }

  async renderAsync(source, options = {}) {
    if (!options._resolvedLegacyEdition) {
      const legacy = this._resolveLegacyRenderer(source, options)
      if (legacy) {
        const result = await legacy.renderer.renderAsync(source, { ...options, _resolvedLegacyEdition: legacy.edition })
        this._configureSinks(result.width, result.height)
        this._submitToSinks(result, options.presentationTimestamp)
        return result
      }
    }
    const startedAt = performance.now()
    const renderOptions = assertRenderOptions(options)
    const plan = compileDsl(source, this.registry, options)
    assertNoControlFlow(plan)
    const viewGlobals = evaluateProgramViewGlobals(plan.camera, renderOptions)
    this._configureSinks(renderOptions.width, renderOptions.height)
    const chainOptions = { ...renderOptions, gamut: plan.gamut ?? null, legacy1x: Boolean(plan.shaders), viewGlobals }
    const surfaces = new Map(renderOptions.seedSurfaces ? Object.entries(renderOptions.seedSurfaces) : [])
    const owned = new Set()
    const stats = { passes: 0, pixels: 0 }
    const scheduler = options.scheduler ?? (() => new Promise((resolve) => setTimeout(resolve, 0)))
    try {
      for (const chain of plan.chains) await this.runChainAsync(chain, surfaces, owned, chainOptions, stats, scheduler)
      const result = this.finish(plan, surfaces, owned, chainOptions, stats, startedAt)
      this._submitToSinks(result, options.presentationTimestamp)
      return result
    } finally {
      this.cleanup(owned)
    }
  }
}
