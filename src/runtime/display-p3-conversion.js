/**
 * The Display P3 color-space conversion between extended sRGB and Display P3.
 *
 * Mirrors upstream shaders/src/runtime/display-p3-conversion.js at 43a4fa4f:
 * - exportDisplayP3(rgb, { clampToSrgb }) converts a straight RGB pixel for frame export
 * - displayP3ToSrgb(rgb) converts straight Display P3 media into extended sRGB
 */

/**
 * Linear sRGB to linear Display P3, row by row. Both spaces have the D65
 * white point, so white maps to white.
 */
export const SRGB_TO_DISPLAY_P3 = Object.freeze([
  Object.freeze([0.8224621, 0.1775380, 0.0]),
  Object.freeze([0.0331941, 0.9668058, 0.0]),
  Object.freeze([0.0170827, 0.0723974, 0.9105199]),
])

/** The sRGB transfer function's constants. */
const DECODE_EDGE = 0.04045
const ENCODE_EDGE = 0.0031308
const LINEAR_SLOPE = 12.92
const OFFSET = 0.055
const SCALE = 1.055
const GAMMA = 2.4

/**
 * Decode the sRGB transfer function, extended to negative and over-range
 * values by its odd mirror: decode(-v) is -decode(v).
 * @param {number} value
 * @returns {number}
 */
export function decodeSrgb(value) {
  const magnitude = Math.abs(value)
  const linear = magnitude <= DECODE_EDGE ? magnitude / LINEAR_SLOPE : ((magnitude + OFFSET) / SCALE) ** GAMMA
  return Math.sign(value) * linear
}

/**
 * Encode with the sRGB transfer function, extended in the same way.
 * @param {number} value
 * @returns {number}
 */
export function encodeSrgb(value) {
  const magnitude = Math.abs(value)
  const encoded = magnitude <= ENCODE_EDGE ? magnitude * LINEAR_SLOPE : SCALE * magnitude ** (1 / GAMMA) - OFFSET
  return Math.sign(value) * encoded
}

/**
 * The inverse of a 3x3 matrix given row by row.
 * @param {number[][]} m
 * @returns {number[][]}
 */
export function invert3(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  return [
    [e * i - f * h, c * h - b * i, b * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b * g - a * h, a * e - b * d],
  ].map((row) => row.map((value) => value / det))
}

/** Linear Display P3 to linear sRGB, row by row: the inverse of SRGB_TO_DISPLAY_P3. */
export const DISPLAY_P3_TO_SRGB = Object.freeze(invert3(SRGB_TO_DISPLAY_P3).map((row) => Object.freeze(row)))

const apply3 = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
const clamp01 = (v) => Math.min(1, Math.max(0, v))

/**
 * The frame export conversion of one straight color, in JavaScript: clamp to
 * sRGB (unless the program declares `gamut p3`), decode the extended sRGB
 * curve, convert primaries to Display P3, encode, and clamp to 0 to 1.
 * @param {number[]} rgb - Straight extended sRGB, as frame export reads a surface
 * @param {object} [options]
 * @param {boolean} [options.clampToSrgb=true] - false for a program that declares `gamut p3`
 * @returns {number[]} Straight Display P3, 0 to 1
 */
export function exportDisplayP3(rgb, { clampToSrgb = true } = {}) {
  const first = clampToSrgb ? clamp01 : (c) => c
  return apply3(SRGB_TO_DISPLAY_P3, rgb.map((c) => decodeSrgb(first(c)))).map((c) => clamp01(encodeSrgb(c)))
}

/**
 * A Display P3 color back to sRGB, without a clamp: a color outside the sRGB
 * gamut gives values outside 0 to 1.
 * @param {number[]} rgb - Display P3, unpremultiplied
 * @returns {number[]} sRGB
 */
export function displayP3ToSrgb(rgb) {
  return apply3(DISPLAY_P3_TO_SRGB, rgb.map(decodeSrgb)).map(encodeSrgb)
}
