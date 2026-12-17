/**
 * Immutable, edition-specific 1.x shader editions for `shaders 1`, `shaders 1.0`,
 * and `shaders 1.0.353` pragmas.
 *
 * Loads definitions, transpiled CPU kernels, and palette tables exclusively from
 * `src/effects/legacy-1x/` (generated directly from pinned 1.x git commits
 * `v1.5.48`, `v1.0.359`, and `v1.0.353`). Imports nothing from rolling
 * `src/effects/generated/` so 2.x catalog/kernel regenerations never alter or
 * overwrite bundled 1.x editions.
 */

import { EffectDefinition } from './definition.js'
import { EffectRegistry } from './registry.js'
import { createBitEffectsFactory } from './adapters/bit-effects-core.js'
import { legacyCrtFactory } from './adapters/crt.js'
import { fractalFactory } from './adapters/fractal.js'
import { juliaFactory } from './adapters/julia.js'
import { createHistoricPaletteFactory, createPaletteFactory } from './adapters/palette-core.js'
import { medianFactory } from './adapters/median.js'
import { pixelSortLuminanceFactory, reindexApplyFactory, reindexStatsFactory } from './adapters/f32-color.js'
import { remapFactory } from './adapters/remap.js'
import { legacySnowFactory } from './adapters/snow.js'
import {
  legacyEffectRecordsByHash,
  legacyHistoricPaletteTablesByHash,
  legacyPaletteTablesByHash,
} from './legacy-1x/catalog.js'
import { LEGACY_1X_EDITIONS, LEGACY_1X_LINE_RESOLUTIONS } from './legacy-1x/editions.js'
import { legacyKernelFactoriesByHash } from './legacy-1x/kernels.js'

export const BUNDLED_LEGACY_1X_RELEASES = LEGACY_1X_LINE_RESOLUTIONS
export const BUNDLED_LEGACY_1X_EDITIONS = LEGACY_1X_EDITIONS

const cachedBundledEditions = new Map()

function buildEditionAdapters(editionSpec, editionFactories) {
  const paletteTable = legacyPaletteTablesByHash[editionSpec.paletteDataHash]
  const historicPaletteTable = legacyHistoricPaletteTablesByHash[editionSpec.historicPaletteDataHash]
  const bitEffectsBase = editionFactories.get('classicNoisedeck/bitEffects:bitEffects')
  return {
    'classicNoisedeck/bitEffects:bitEffects': createBitEffectsFactory(bitEffectsBase),
    'classicNoisedeck/fractal:fractal': fractalFactory,
    'filter/crt:crt': legacyCrtFactory,
    'filter/historicPalette:historicPalette': createHistoricPaletteFactory(historicPaletteTable),
    'filter/median:median': medianFactory,
    'filter/palette:palette': createPaletteFactory(paletteTable),
    'filter/pixelSort:luminance': pixelSortLuminanceFactory,
    'filter/reindex:nmReindexApply': reindexApplyFactory,
    'filter/reindex:nmReindexStats': reindexStatsFactory,
    'filter/snow:snow': legacySnowFactory,
    'synth/julia:julia': juliaFactory,
    'synth/remap:remap': remapFactory,
  }
}

export function createLegacy1xRegistry(version = LEGACY_1X_LINE_RESOLUTIONS['1']) {
  const resolvedVersion = Object.hasOwn(LEGACY_1X_EDITIONS, version)
    ? version
    : LEGACY_1X_LINE_RESOLUTIONS[version]
  const spec = resolvedVersion ? LEGACY_1X_EDITIONS[resolvedVersion] : null
  if (!spec) {
    throw new RangeError(`Unknown bundled 1.x edition '${version}'`)
  }
  const definitions = Object.keys(spec.effects)
    .sort()
    .map((effectId) => new EffectDefinition(legacyEffectRecordsByHash[spec.effects[effectId]]))
  return new EffectRegistry(definitions)
}

function getBundledEdition(resolvedVersion) {
  let edition = cachedBundledEditions.get(resolvedVersion)
  if (!edition) {
    const spec = LEGACY_1X_EDITIONS[resolvedVersion]
    if (!spec) return null
    const factories = new Map()
    for (const [key, hash] of Object.entries(spec.kernels)) {
      factories.set(key, legacyKernelFactoriesByHash[hash])
    }
    const adapters = buildEditionAdapters(spec, factories)
    for (const [key, factory] of Object.entries(adapters)) {
      factories.set(key, factory)
    }
    edition = Object.freeze({
      resolvedVersion: spec.version,
      revision: spec.revision,
      sourceManifestDigest: spec.sourceManifestDigest,
      registry: createLegacy1xRegistry(spec.version),
      kernels: new Map(),
      kernelFactories: factories,
    })
    cachedBundledEditions.set(resolvedVersion, edition)
  }
  return edition
}

export function createBundledLegacy1xProvider(releases = LEGACY_1X_LINE_RESOLUTIONS) {
  return function bundledLegacy1xProvider(version) {
    if (!Object.hasOwn(releases, version)) return null
    return getBundledEdition(releases[version])
  }
}

export const defaultLegacyShadersProvider = createBundledLegacy1xProvider()
