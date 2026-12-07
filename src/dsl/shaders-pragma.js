/**
 * 1.x `shaders` pragma parsing and isolated legacy edition resolution.
 *
 * A 2.x program may declare `shaders 1`, `shaders 1.0`, or `shaders 1.0.353`
 * after `search` and before the first statement. Floating major (`1`) and
 * minor (`1.0`) declarations resolve to the latest matching 1.x release while
 * exact patch declarations (`1.0.353`) pin a single release. Every resolved
 * legacy edition carries its own isolated EffectRegistry and kernel factories
 * so compiling or rendering a 1.x program never mutates 2.x registries.
 */

import { parseDsl } from './parser.js'

export const SHADERS_PRAGMA_PATTERN = /^1(?:\.(?:0|[1-9][0-9]*)){0,2}$/

export function isLegacy1xEdition(versionOrPlan) {
  const version = typeof versionOrPlan === 'string'
    ? versionOrPlan
    : (versionOrPlan && typeof versionOrPlan === 'object' ? versionOrPlan.shaders : null)
  return typeof version === 'string' && SHADERS_PRAGMA_PATTERN.test(version)
}

export function parseShadersPragma(version) {
  if (typeof version !== 'string' || !SHADERS_PRAGMA_PATTERN.test(version)) {
    throw new RangeError(`Invalid shaders pragma version '${version}': expected 1, 1.0, or 1.0.353`)
  }
  const parts = version.split('.')
  const precision = parts.length === 1 ? 'major' : parts.length === 2 ? 'minor' : 'patch'
  return Object.freeze({
    version,
    precision,
    pathSegment: `/${version}/`,
  })
}

export function extractShadersPragma(source, options = {}) {
  if (typeof source !== 'string' || !/\bshaders\b/.test(source)) return null
  const ast = parseDsl(source, options)
  return ast.shaders ? ast.shaders.value : null
}

export function resolveLegacyEdition(version, provider) {
  const parsed = parseShadersPragma(version)
  if (!provider) return null
  let supplied = null
  if (typeof provider === 'function') {
    supplied = provider(version, parsed)
  } else if (provider instanceof Map) {
    supplied = provider.get(version) ?? provider.get('*') ?? null
  } else if (typeof provider === 'object') {
    supplied = Object.hasOwn(provider, version)
      ? provider[version]
      : (Object.hasOwn(provider, '*') ? provider['*'] : null)
  }
  if (!supplied || typeof supplied !== 'object' || !supplied.registry) return null
  const resolvedVersion = typeof supplied.resolvedVersion === 'string' && supplied.resolvedVersion.length > 0
    ? supplied.resolvedVersion
    : version
  return Object.freeze({
    requestedVersion: version,
    resolvedVersion,
    precision: parsed.precision,
    pathSegment: parsed.pathSegment,
    ...(typeof supplied.revision === 'string' ? { revision: supplied.revision } : {}),
    ...(typeof supplied.sourceManifestDigest === 'string' ? { sourceManifestDigest: supplied.sourceManifestDigest } : {}),
    registry: supplied.registry,
    kernelFactories: supplied.kernelFactories ?? new Map(),
    kernels: supplied.kernels ?? new Map(),
  })
}
