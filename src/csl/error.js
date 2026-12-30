// Diagnostic header format: `name:line:column: message`. A location is the
// token position threaded through the CSL lexer, parser and checker, always
// `{ sourceName, line, column }` with a 1-based line and column. The header is
// what a user reads, so it must stay printable for any location a caller can
// hand in: a hostile or polluted `Object.prototype` must not supply a position,
// and a missing, non-finite or out-of-range coordinate must fall back instead
// of rendering `null` or `NaN` where a position belongs.
const DEFAULT_SOURCE_NAME = '<csl>'

// Only an own data property counts. Inherited properties come from the
// prototype chain, which a caller's or a dependency's mutation can poison, and
// a primitive location has none at all.
function ownField(source, key) {
  if (source === null || typeof source !== 'object') return undefined
  return Object.hasOwn(source, key) ? source[key] : undefined
}

// Positions are positive integers by construction. Anything else (`null`,
// `undefined`, `NaN`, `Infinity`, negatives, fractions, strings) is not a
// position and is replaced by 1 so the header keeps its shape.
function coordinate(value) {
  return Number.isInteger(value) && value >= 1 ? value : 1
}

function sourceLabel(value) {
  return typeof value === 'string' && value !== '' ? value : DEFAULT_SOURCE_NAME
}

// Assignment honors a non-writable inherited property and throws, so a polluted
// `Object.prototype` could turn a diagnostic into a `TypeError`. `name` survives
// that only because `SyntaxError.prototype.name` shadows the pollution; these
// other fields have no such shield. Defining plain own data properties instead
// matches what assignment would have produced on a clean prototype.
function defineField(target, key, value) {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true })
}

export class CslError extends SyntaxError {
  constructor(message, location = {}) {
    const sourceName = sourceLabel(ownField(location, 'sourceName'))
    const line = coordinate(ownField(location, 'line'))
    const column = coordinate(ownField(location, 'column'))
    super(`${sourceName}:${line}:${column}: ${message}`)
    defineField(this, 'name', 'CslError')
    defineField(this, 'sourceName', sourceName)
    defineField(this, 'line', line)
    defineField(this, 'column', column)
    // Drop the frames that only build the header: this file and the native
    // SyntaxError constructor. The stack still starts at the `CslError: ...`
    // line and still names the code that raised the diagnostic.
    if (typeof Error.captureStackTrace === 'function') Error.captureStackTrace(this, CslError)
  }
}
