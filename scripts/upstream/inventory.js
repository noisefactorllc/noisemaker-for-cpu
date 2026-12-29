#!/usr/bin/env node

import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { declaredRadiusParams, PORTABLE_FORMAT, PORTABLE_VERSION, validateTilingAndLoopMetadata } from '../../src/effects/definition.js'
import { assertPinnedSource, computeSourceManifest, PINNED_SOURCE_MANIFEST_DIGEST, PINNED_SOURCE_MANIFEST_PATH, PINNED_UPSTREAM_REVISION, sourceManifestDigest, sourcePaths } from './source-lock.js'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const referenceRoot = resolve(process.env.NM_REFERENCE_ROOT ?? resolve(projectRoot, '..', 'noisemaker'))
const effectsRoot = resolve(referenceRoot, 'shaders', 'effects')
const outputPath = resolve(projectRoot, 'src', 'effects', 'generated', 'upstream-snapshot.js')

// The reactive (MIDI/audio) and mesh (OBJ) effects are imported into the catalog and
// graded through host-fed external-input fixtures (the parity closure contract counts
// them as expected cases); see src/runtime/external-input.js for the CPU-side state.
const excluded = new Set([])
const renderAllowlist = new Set([
  'loopBegin',
  'loopEnd',
  'meshLoader',
  'meshRender',
  'pointsEmit',
  'pointsRender',
  'pointsBillboardRender',
  'render3d',
  'renderCubemap3d',
  'renderCubemapSurface',
  'renderLandscape3d',
  'renderLit3d',
])

// Stateful/particle effects (formerly excluded) now import with `iterated: true`.
// The CPU renderer re-runs their passes `iterationCount` times per frame (default 60);
// see `src/runtime/iteration.js` and `src/runtime/renderer.js` for the consumers.
const ITERATED = new Set([
  'filter/convolutionFeedback',
  'filter/feedback',
  'filter/motionBlur',
  'filter/temporalAberration',
  'filter3d/flow3d',
  'points/attractor',
  'points/buddhabrot',
  'points/dla',
  'points/flock',
  'points/flow',
  'points/hydraulic',
  'points/lenia',
  'points/life',
  'points/physarum',
  'points/physical',
  'render/loopBegin',
  'render/pointsBillboardRender',
  'render/pointsEmit',
  'render/pointsRender',
  'synth/cellularAutomata',
  'synth/mnca',
  'synth/navierStokes',
  'synth/reactionDiffusion',
  'synth3d/cellularAutomata3d',
  'synth3d/reactionDiffusion3d',
])

export function projectParam(param, stdEnums = {}) {
  const projected = {}
  for (const key of [
    'type', 'default', 'uniform', 'define', 'min', 'max', 'zero',
    'choices', 'enum', 'enumPath', 'colorModeUniform', 'cpuOnly',
    'unset', 'inheritsSeed', 'displayOrder', 'ui',
  ]) {
    if (param[key] !== undefined) projected[key] = param[key]
  }
  if (!projected.choices && projected.enum && stdEnums[projected.enum]) {
    projected.choices = Object.fromEntries(Object.entries(stdEnums[projected.enum]).map(([name, value]) => [name, value.value]))
  }
  return projected
}

function normalizeDefinitionPasses(definition) {
  if (Array.isArray(definition.passes)) return definition.passes
  if (definition.passes && typeof definition.passes === 'object') {
    return Object.entries(definition.passes).map(([name, pass]) => ({ name, ...pass }))
  }
  return []
}

function projectPass(pass) {
  // The volume MRT definitions call location 0 `color`, while all nine GLSL
  // programs declare it as `fragColor`. WebGL binds by location; the CPU
  // renderer binds by output name, so retain the shader name in the snapshot.
  const outputs = Object.fromEntries(Object.entries(pass.outputs ?? {}).map(([name, texture]) => [
    pass.drawBuffers >= 2 && name === 'color' ? 'fragColor' : name,
    texture,
  ]))
  const projected = {
    name: pass.name,
    program: pass.program,
    inputs: pass.inputs ?? {},
    outputs,
  }
  for (const key of ['uniforms', 'repeat', 'blend', 'clear', 'drawMode', 'count', 'countUniform', 'type', 'entryPoint', 'drawBuffers', 'conditions', 'viewport', 'defines', 'samplerTypes', 'storageTextures']) {
    if (pass[key] !== undefined) projected[key] = pass[key]
  }
  return projected
}

function projectTextures(textures = {}) {
  return Object.fromEntries(Object.entries(textures).map(([name, texture]) => [name, Object.fromEntries(
    ['width', 'height', 'depth', 'format', 'is3D', 'mipmaps', 'persistent', 'filter'].filter((key) => texture[key] !== undefined).map((key) => [key, texture[key]]),
  )]))
}

function inferKind(namespace, definition) {
  if (namespace === 'synth' || namespace === 'synth3d') return 'generator'
  if (namespace === 'filter3d') return 'filter'
  if (namespace === 'mixer') return 'mixer'
  // points/render effects thread the 2D chain through while mutating agent state, so they are
  // chain-position filters regardless of an optional sprite input (e.g.
  // render/pointsBillboardRender's `spriteTex`, a genuine `type: 'surface'` param); this keeps the
  // particle family uniform and visible in the browser demo's filter picker.
  if (namespace === 'points' || namespace === 'render') return 'filter'
  const textures = definition.textures ?? {}
  let hasInputs = false
  let external = false
  for (const pass of definition.passes ?? []) {
    for (const value of Object.values(pass.inputs ?? {})) {
      hasInputs = true
      if (typeof value !== 'string') continue
      if (value === 'inputTex' || value === 'outputTex') continue
      if (value.startsWith('_') || value.startsWith('global_')) continue
      if (value === 'selfTex' || value === 'feedback') continue
      // A fixed-numeric-size own texture (e.g. points/life's 8x8 forceMatrix lookup) is an
      // internal scratch/LUT buffer, not image-shaped data, so referencing it isn't a real
      // second input. A canvas- or state-relative own texture ("100%"/"input"/param-relative
      // width, e.g. filter/wormhole's wormhole_accum) is image-shaped and stays a real
      // reference; unlike the blanket "any own texture" exemption this rule doesn't also
      // exempt those, which is what previously flipped filter/wormhole and 17 others off
      // their shipped `mixer` classification. A genuine second-surface input (a `type: 'surface'`
      // param, e.g. classicNoisedeck/composite's `tex`) is NOT exempted either - that is exactly
      // what makes an effect a mixer rather than a filter.
      const texture = textures[value]
      if (texture && typeof texture.width === 'number' && typeof texture.height === 'number') continue
      external = true
    }
  }
  // Preserve the pre-existing rule: an effect whose passes take no inputs at all
  // (e.g. classicNoisedeck/fractal, .../noise) is a generator, not a filter.
  if (!hasInputs) return 'generator'
  return external ? 'mixer' : 'filter'
}

function inferDomain(id, namespace) {
  if (id === 'render/loopBegin') return 'loop-begin'
  if (id === 'render/loopEnd') return 'loop-end'
  if (namespace === 'synth3d') return 'volume-generator'
  if (namespace === 'filter3d') return 'volume-filter'
  if (id.startsWith('render/render')) return 'volume-renderer'
  return 'image'
}

const OUTPUT_KEYS = ['outputTex', 'outputTex3d', 'outputGeo', 'outputXyz', 'outputVel', 'outputRgba']

// A leading UTF-8 BOM (U+FEFF) is an encoding signature, not JSON text, and
// JSON.parse rejects it as an unexpected token. Editors on Windows write the
// upstream manifest/definition files with one, so drop it before parsing.
function parseJsonSource(text) {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
}

export async function loadDefinitionFromDirectory(rootDir, namespace, directoryName) {
  const dir = resolve(rootDir, namespace, directoryName)
  const jsPath = resolve(dir, 'definition.js')
  let definition = (await import(pathToFileURL(jsPath).href)).default
  if (typeof definition === 'function') definition = new definition()
  if (!definition) throw new Error(`${namespace}/${directoryName} has no default effect definition`)
  const jsonPath = resolve(dir, 'definition.json')
  if (existsSync(jsonPath)) {
    const jsonMeta = parseJsonSource(readFileSync(jsonPath, 'utf8'))
    const merged = { ...definition }
    for (const key of ['format', 'version', 'includes']) {
      if (merged[key] === undefined && jsonMeta[key] !== undefined) {
        merged[key] = jsonMeta[key]
      }
    }
    if (merged.starter === undefined && typeof definition.starter === 'boolean') {
      merged.starter = definition.starter
    }
    return merged
  }
  return definition
}

async function loadDefinition(namespace, directoryName) {
  return loadDefinitionFromDirectory(effectsRoot, namespace, directoryName)
}

export function sourceInventory(root = effectsRoot) {
  const manifest = parseJsonSource(readFileSync(resolve(root, 'manifest.json'), 'utf8'))
  const ids = Object.keys(manifest).sort()
  if (!ids.length) throw new Error('Empty upstream effect manifest')
  for (const id of ids) {
    if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid effect ID: ${id}`)
    if (!existsSync(resolve(root, id, 'definition.js'))) throw new Error(`Missing prepared definition for ${id}`)
  }
  return ids
}

const RECORD_METADATA_KEYS = ['starter', 'tiling', 'tilingReason', 'samplingRadius', 'loopLevel', 'cooperatingGroups', 'includes']

export function projectDefinitionRecord(id, namespace, directoryName, definition, stdEnums = {}) {
  if (definition.format !== undefined) {
    if (definition.format !== PORTABLE_FORMAT) {
      throw new TypeError(`${id}: unsupported definition format "${definition.format}"`)
    }
    if (definition.version !== PORTABLE_VERSION) {
      throw new TypeError(`${id}: unsupported portable definition version "${definition.version}"; supported: ${PORTABLE_VERSION}`)
    }
  }
  // Use the same declared-radius set as the runtime `EffectDefinition` path so a
  // radius `param` may name a key from either `params` or `globals`.
  const declaredParams = declaredRadiusParams(definition) ?? {}
  validateTilingAndLoopMetadata(definition, declaredParams)
  const normalizedPasses = normalizeDefinitionPasses(definition)
  const definitionForKind = Array.isArray(definition.passes) ? definition : { ...definition, passes: normalizedPasses }
  // Project `params` from the same merged set that validation used. Projecting only
  // `globals` would accept a definition whose radius `param` lives in `params` and
  // then emit a record that references an undeclared name, so a round-trip through
  // `new EffectDefinition(record)` would fail closed where the source succeeded.
  // `params` wins over `globals` on a name collision, matching `declaredRadiusParams`.
  const projectedParams = Object.fromEntries(
    Object.entries(declaredParams).map(([name, param]) => [name, projectParam(param, stdEnums)]),
  )
  const record = {
    id,
    directoryName,
    name: definition.name ?? definition.func ?? directoryName,
    namespace: definition.namespace ?? namespace,
    func: definition.func ?? directoryName,
    kind: inferKind(namespace, definitionForKind),
    domain: inferDomain(id, namespace),
    tags: definition.tags ?? [],
    description: definition.description ?? '',
    params: projectedParams,
    passes: normalizedPasses.map(projectPass),
    textures: projectTextures(definition.textures),
    externalTexture: definition.externalTexture ?? null,
    ...(definition.paramAliases ? { paramAliases: { ...definition.paramAliases } } : {}),
  }
  for (const key of OUTPUT_KEYS) {
    if (definition[key] !== undefined) record[key] = definition[key]
  }
  for (const key of RECORD_METADATA_KEYS) {
    if (definition[key] !== undefined) record[key] = definition[key]
  }
  if (id === 'render/loopBegin') record.loopRole = 'begin'
  if (id === 'render/loopEnd') record.loopRole = 'end'
  if (ITERATED.has(id)) {
    record.iterated = true
    record.params.iterationCount = { type: 'int', default: 60, min: 0, max: 10000, cpuOnly: true }
  }
  return record
}

export async function inventory(sourceEffectIds) {
  if (!existsSync(effectsRoot)) throw new Error(`No Noisemaker effect tree at ${effectsRoot}; set NM_REFERENCE_ROOT`)
  const { stdEnums } = await import(pathToFileURL(resolve(referenceRoot, 'shaders', 'src', 'lang', 'std_enums.js')).href)
  const records = []
  for (const id of sourceEffectIds) {
    const [namespace, directoryName] = id.split('/')
    if (namespace === 'render' && !renderAllowlist.has(directoryName)) continue
    if (excluded.has(id)) continue
    const definition = await loadDefinition(namespace, directoryName)
    records.push(projectDefinitionRecord(id, namespace, directoryName, definition, stdEnums))
  }
  records.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  return records
}

async function runCli() {
  const upstreamRevision = assertPinnedSource(referenceRoot)
  const sourceEffectIds = sourceInventory()
  const effectRecords = await inventory(sourceEffectIds)
  const manifest = computeSourceManifest(referenceRoot)
  const manifestDigest = sourceManifestDigest(manifest)
  if (manifestDigest !== PINNED_SOURCE_MANIFEST_DIGEST) {
    throw new Error(`Pinned source manifest digest mismatch: expected ${PINNED_SOURCE_MANIFEST_DIGEST}, received ${manifestDigest}. Regenerate the pin from the correct upstream revision (see source-lock.js).`)
  }
  const excludedEffects = {}
  const source = `// Generated by scripts/upstream/inventory.js. Do not edit.\n` +
    `export const UPSTREAM_REVISION = ${JSON.stringify(upstreamRevision)}\n` +
    `export const sourceEffectIds = Object.freeze(${JSON.stringify(sourceEffectIds, null, 2)})\n` +
    `export const excludedEffects = Object.freeze(${JSON.stringify(excludedEffects, null, 2)})\n` +
    `export const effectRecords = Object.freeze(${JSON.stringify(effectRecords, null, 2)})\n` +
    `export const eligibleEffectIds = Object.freeze(effectRecords.map((effect) => effect.id))\n`

  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, source)
  const manifestPath = resolve(projectRoot, 'scripts', 'upstream', PINNED_SOURCE_MANIFEST_PATH)
  await writeFile(manifestPath, JSON.stringify({ revision: upstreamRevision, paths: sourcePaths(manifest.some(entry => entry.path === 'hub.json')), entries: manifest }, null, 1) + '\n')
  console.log(`Imported ${effectRecords.length} eligible effects from Noisemaker ${upstreamRevision}`)
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (isMain) {
  await runCli()
}
