import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

export function compareRgba8(actual, expected, tolerance = 2) {
  if (actual.length !== expected.length) throw new TypeError('Parity images must have matching RGBA lengths')
  let maxError = 0
  let totalError = 0
  let differingChannels = 0
  let channelsOverTolerance = 0
  let nonFiniteChannels = 0
  for (let index = 0; index < actual.length; index += 1) {
    const error = Math.abs(actual[index] - expected[index])
    // A NaN or infinite sample came from an unset or diverged render. NaN
    // compares false against the tolerance, so it would otherwise be counted
    // as differing and then silently pass the gate.
    if (!Number.isFinite(error)) {
      nonFiniteChannels += 1
      channelsOverTolerance += 1
      differingChannels += 1
      continue
    }
    if (error !== 0) differingChannels += 1
    if (error > tolerance) channelsOverTolerance += 1
    if (error > maxError) maxError = error
    totalError += error
  }
  return {
    exact: differingChannels === 0,
    pass: channelsOverTolerance === 0,
    maxError,
    meanError: totalError / actual.length,
    differingChannels,
    channelsOverTolerance,
  }
}

// Reference-image provenance. The retained goldens are the REFERENCE captures;
// UPSTREAM_REVISION is the CANDIDATE source/kernel pin and must never be reported as a
// capture revision. parity/goldens/provenance.json (regenerate with
// scripts/parity/write-provenance.js) maps each golden to its capture record; goldens
// recorded without one report provenance 'unknown'. The recorded sha256 is cross-checked
// against the file bytes so a regenerated golden cannot be silently relabeled.
export async function loadGoldenProvenance(goldenRoot) {
  const manifestPath = resolve(goldenRoot, 'provenance.json')
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    return new Map(Object.entries(manifest.goldens))
  } catch (error) {
    if (error.code === 'ENOENT') return new Map()
    throw error
  }
}

// A capture revision is only meaningful as a non-empty identifier: a blank or
// whitespace-only string is an absent record, not a label. Returning it verbatim
// would make `provenance === 'recorded'` disagree with the reported captureRevision.
export function normalizeCaptureRevision(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export async function goldenReference(goldenRoot, suite, name, provenance) {
  const key = `${suite}/${name}.golden.png`
  const root = resolve(goldenRoot)
  const goldenPath = resolve(root, key)
  // The golden key is derived from registry/effect ids; a traversal segment would
  // read and hash a file outside the golden tree and bind it to an unrelated record.
  if (!goldenPath.startsWith(root + sep)) {
    throw new TypeError(`Golden key ${JSON.stringify(key)} resolves outside ${root}`)
  }
  const sha256 = createHash('sha256').update(await readFile(goldenPath)).digest('hex')
  const entry = provenance.get(key)
  if (entry) {
    if (entry.sha256 !== sha256) {
      throw new Error(`Golden ${key} does not match its provenance record (recorded ${entry.sha256}, actual ${sha256}). Regenerate the capture record with scripts/parity/write-provenance.js and identify the capture revision — do not relabel the reference capture.`)
    }
    const captureRevision = normalizeCaptureRevision(entry.captureRevision)
    return {
      image: `parity/goldens/${key}`,
      sha256,
      captureRevision,
      provenance: captureRevision ? 'recorded' : 'unknown',
    }
  }
  return { image: `parity/goldens/${key}`, sha256, captureRevision: null, provenance: 'unknown' }
}

// Shared skip policy for the parity gate and the parity-summary entrypoint:
// remaining CPU-divergent simulation effects are explicit, preflighted skips.
// Graduated, 2026-10-01 M4/Metal campaign (automated job 3be6cc6a): the 3
// landscape/heightfield effects from reference 0ed489ec and 11 iterated effects
// (dla, flock, flow, hydraulic, life, physarum, physical, pointsEmit, pointsRender,
// temporalAberration, feedback) now have committed goldens captured byte-exact
// (feedback within ±2, max 1) and are graded.
// Iterated (CPU-only per-frame loop) effects whose fresh M4/Metal authority captures
// show real CPU divergence (the recorded sin-hash / feedback-chain / volume-iteration
// classes); every other iterated effect is graded against its committed golden.
// Empty since synth/navierStokes gained its 2026-10-17 M4/Metal golden.
export const ITERATED_SKIP_IDS = Object.freeze(new Set([]))

export function isSkippedEffect(definition) {
  return ITERATED_SKIP_IDS.has(definition.id)
}
