/**
 * Format a number without rounding and without exponent notation, which is
 * not part of the DSL's numeric literal grammar. A value that is not finite
 * has no literal, so it is written as the division that the parser folds
 * back to the same value.
 *
 * Port of noisemaker shaders/src/lang/unparser.js `formatLosslessNumber`.
 */
export function formatDslNumber(value) {
  if (Number.isNaN(value)) return '0 / 0'
  if (value === Infinity) return '1 / 0'
  if (value === -Infinity) return '-1 / 0'
  if (Object.is(value, -0)) return '-0'
  const text = String(value)
  if (!/[eE]/.test(text)) return text

  const [coefficient, exponentText] = text.toLowerCase().split('e')
  const exponent = Number(exponentText)
  const negative = coefficient.startsWith('-')
  const unsigned = negative ? coefficient.slice(1) : coefficient
  const [integerPart, fractionPart = ''] = unsigned.split('.')
  const digits = integerPart + fractionPart
  const decimalIndex = integerPart.length + exponent
  const sign = negative ? '-' : ''

  if (decimalIndex <= 0) {
    return `${sign}0.${'0'.repeat(-decimalIndex)}${digits}`
  }
  if (decimalIndex >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decimalIndex - digits.length)}`
  }
  return `${sign}${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`
}
