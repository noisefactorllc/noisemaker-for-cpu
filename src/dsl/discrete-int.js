/**
 * Exact integer admission and coercion for `type: "int"` parameters.
 *
 * Values transported through 32-bit floats stay exact only while |n| < 2^24.
 * Non-finite inputs and values whose raw or binary64-rounded magnitude reaches
 * 2^24 are rejected rather than silently clamped. Valid values round via
 * binary64 `Math.round` (ties toward +Infinity), clamp to declared `[min, max]`,
 * and canonicalize `-0` to `+0`.
 */

export const DISCRETE_INT_LIMIT = 2 ** 24

export function isValidDiscreteIntBound(value) {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    Math.abs(value) < DISCRETE_INT_LIMIT
}

// A declared bound is usable as a clamp target only when it is already an exact
// discrete integer (`|bound| < 2^24`). A fractional bound (`min: 1.5`) or an
// out-of-precision bound (`max: 2^24`) has no exact integer target, so it is
// ignored rather than snapped or substituted: snapping would silently rewrite
// the declared window, and clamping to a bound the author never declared can
// move a value that already satisfies the remaining bound.
function discreteBounds(bounds) {
  // `null` declares no window at all, exactly like an absent argument; the
  // default parameter alone would destructure it and throw a TypeError instead
  // of coercing the value.
  const { min, max } = bounds ?? {}
  return {
    min: isValidDiscreteIntBound(min) ? min : undefined,
    max: isValidDiscreteIntBound(max) ? max : undefined,
  }
}

export function coerceDiscreteInt(raw, bounds) {
  return coerceInteger(raw, discreteBounds(bounds), false)
}

export function coerceEvaluatedDiscreteInt(raw, bounds) {
  return coerceInteger(raw, discreteBounds(bounds), true)
}

function coerceInteger(raw, bounds, validateClampedResult) {
  const { min, max } = bounds ?? {}
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return { ok: false, reason: 'non-finite' }
  }
  if (!validateClampedResult && Math.abs(raw) >= DISCRETE_INT_LIMIT) {
    return { ok: false, reason: 'out-of-precision' }
  }
  let rounded = Math.round(raw)
  if (!validateClampedResult && Math.abs(rounded) >= DISCRETE_INT_LIMIT) {
    return { ok: false, reason: 'out-of-precision' }
  }
  if (rounded === 0) rounded = 0

  let clamped = rounded
  if (typeof min === 'number' && Number.isFinite(min) && clamped < min) clamped = min
  if (typeof max === 'number' && Number.isFinite(max) && clamped > max) clamped = max
  if (validateClampedResult && Math.abs(clamped) >= DISCRETE_INT_LIMIT) {
    return { ok: false, reason: 'out-of-precision' }
  }
  if (clamped === 0) clamped = 0

  return {
    ok: true,
    rounded,
    value: clamped,
    outOfRange: clamped !== rounded,
  }
}
