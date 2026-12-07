/**
 * Bundled isolated 1.x shader edition for `shaders 1`, `shaders 1.0`, and
 * `shaders 1.0.353` pragmas.
 *
 * Constructs dedicated EffectDefinition instances and isolated registries/maps
 * from the port's pinned 1.x catalog and CPU kernels so compiling or rendering
 * a 1.x pragma program never shares mutable registry state or EffectDefinition
 * objects with the 2.x catalog.
 */

import { EffectDefinition } from './definition.js'
import { EffectRegistry } from './registry.js'
import { effectRecords } from './generated/upstream-snapshot.js'
import { kernels } from './generated/kernels.js'
import { canonicalKernelFactories } from './generated/canonical-kernels.js'
import { canonicalAdapterFactories } from './adapters/index.js'

export const BUNDLED_LEGACY_1X_REVISION = '15e79dca902a194f26ce4fd2f2fc78da602f5c1b'

export const BUNDLED_LEGACY_1X_RELEASES = Object.freeze({
  '1': '1.5.48',
  '1.5': '1.5.48',
  '1.5.48': '1.5.48',
  '1.0': '1.0.353',
  '1.0.353': '1.0.353',
})

let cachedBundledCatalog = null
let cachedBundledKernels = null
let cachedBundledKernelFactories = null
const cachedBundledEditions = new Map()

function getBundledLegacy1xCatalog() {
  if (!cachedBundledCatalog) {
    cachedBundledCatalog = Object.freeze(effectRecords.map((spec) => new EffectDefinition(spec)))
  }
  return cachedBundledCatalog
}

function getBundledLegacy1xKernels() {
  if (!cachedBundledKernels) {
    cachedBundledKernels = new Map(Object.entries(kernels))
  }
  return cachedBundledKernels
}

function getBundledLegacy1xKernelFactories() {
  if (!cachedBundledKernelFactories) {
    cachedBundledKernelFactories = new Map(Object.entries({
      ...canonicalKernelFactories,
      ...canonicalAdapterFactories,
    }))
  }
  return cachedBundledKernelFactories
}

export function createLegacy1xRegistry() {
  return new EffectRegistry(getBundledLegacy1xCatalog())
}

function getBundledEdition(resolvedVersion) {
  let edition = cachedBundledEditions.get(resolvedVersion)
  if (!edition) {
    edition = Object.freeze({
      resolvedVersion,
      revision: BUNDLED_LEGACY_1X_REVISION,
      registry: createLegacy1xRegistry(),
      kernels: getBundledLegacy1xKernels(),
      kernelFactories: getBundledLegacy1xKernelFactories(),
    })
    cachedBundledEditions.set(resolvedVersion, edition)
  }
  return edition
}

export function createBundledLegacy1xProvider(releases = BUNDLED_LEGACY_1X_RELEASES) {
  return function bundledLegacy1xProvider(version) {
    if (!Object.hasOwn(releases, version)) return null
    return getBundledEdition(releases[version])
  }
}

export const defaultLegacyShadersProvider = createBundledLegacy1xProvider()
