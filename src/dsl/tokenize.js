import { DslError } from './error.js'

// `subchain` is reserved as in upstream's lexer (RESERVED_KEYWORDS), so it can
// only open a subchain block after a '.' in a chain.
// Upstream's lexer also reserves the control-flow words.
const KEYWORDS = new Set(['search', 'let', 'render', 'write', 'write3d', 'true', 'false', 'subchain', 'if', 'elif', 'else', 'break', 'continue', 'return'])
const PUNCTUATION = new Set(['(', ')', '[', ']', '{', '}', ',', '.', ':', '=', ';'])
const OPERATORS = new Set(['+', '-', '*', '/', '%', '<', '>'])

export function tokenizeDsl(source, options = {}) {
  if (typeof source !== 'string') throw new TypeError('DSL source must be a string')
  const sourceName = options.sourceName ?? '<dsl>'
  const tokens = []
  // A leading UTF-8 BOM (U+FEFF) is encoding signature, not program text: skip
  // it without advancing line/column so the first token stays at 1:1.
  let index = source.charCodeAt(0) === 0xfeff ? 1 : 0
  let line = 1
  let column = 1
  let commentBefore = false

  const start = () => ({ sourceName, line, column, index })
  const advance = () => {
    const char = source[index++]
    if (char === '\n') {
      line += 1
      column = 1
    } else column += 1
    return char
  }
  const push = (type, lexeme, location, value = undefined) => {
    const token = { type, lexeme, value, ...location }
    // Comments stay out of the public token shape but delimit return values
    // and branch attachment, as upstream's COMMENT tokens do.
    if (commentBefore) Object.defineProperty(token, 'commentBefore', { value: true })
    tokens.push(token)
    commentBefore = false
  }

  while (index < source.length) {
    const char = source[index]
    if (/\s/.test(char)) {
      advance()
      continue
    }
    if (char === '/' && source[index + 1] === '/') {
      commentBefore = true
      // A lone `\r` ends a line comment like `\n` does, so a CR-only program
      // does not have everything after its first comment swallowed. Line and
      // column counting stay LF-only (see advance()).
      while (index < source.length && source[index] !== '\n' && source[index] !== '\r') advance()
      continue
    }
    if (char === '/' && source[index + 1] === '*') {
      commentBefore = true
      const location = start()
      advance()
      advance()
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) advance()
      // Upstream's lexer reports an unterminated block comment as L003 at the
      // opening `/*`, the way L002 marks an unterminated string.
      if (index >= source.length) throw new DslError('Unterminated block comment', location, 'L003')
      advance()
      advance()
      continue
    }

    const location = start()
    if (char === '#') {
      // Upstream only recognizes `#` plus exactly 3, 6, or 8 hex digits that are
      // not followed by an identifier character. Anything else never reaches a
      // color token: its hex run is not a match, so the `#` is a stray character
      // and the lexer reports L001 at it. `#123g` fails as a unit rather than
      // splitting into a color plus an identifier.
      let lexeme = advance()
      while (/[0-9a-fA-F]/.test(source[index] ?? '')) lexeme += advance()
      const followedByIdentifierChar = /[A-Za-z0-9_]/.test(source[index] ?? '')
      if (followedByIdentifierChar || ![4, 7, 9].includes(lexeme.length)) {
        throw new DslError(`Unexpected character ${JSON.stringify(char)}`, location, 'L001')
      }
      push('color', lexeme, location)
      continue
    }
    // A triple-quoted string (upstream `String ::= '"""' .* '"""'`) may span lines.
    // Upstream's lexer keeps its content raw, without escape processing, and its
    // unparser writes a multi-line string in this form.
    if (char === '"' && source[index + 1] === '"' && source[index + 2] === '"') {
      const end = source.indexOf('"""', index + 3)
      if (end < 0) throw new DslError('Unterminated string', location, 'L002')
      const value = source.slice(index + 3, end)
      while (index < end + 3) advance()
      push('string', value, location, value)
      continue
    }
    if (char === '"' || char === "'") {
      const quote = advance()
      let value = ''
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\n') throw new DslError('Unterminated string', location, 'L002')
        if (source[index] === '\\' && index + 1 < source.length) {
          value += advance() + advance()
        } else {
          value += advance()
        }
      }
      if (index >= source.length) throw new DslError('Unterminated string', location, 'L002')
      advance()
      push('string', value, location, value)
      continue
    }
    if (/\d/.test(char) || (char === '.' && /\d/.test(source[index + 1] ?? ''))) {
      let lexeme = ''
      while (/\d/.test(source[index] ?? '')) lexeme += advance()
      if (source[index] === '.' && /\d/.test(source[index + 1] ?? '')) {
        lexeme += advance()
        while (/\d/.test(source[index] ?? '')) lexeme += advance()
      }
      push('number', lexeme, location, Number(lexeme))
      continue
    }
    if (/[A-Za-z_]/.test(char)) {
      let lexeme = advance()
      while (/[A-Za-z0-9_]/.test(source[index] ?? '')) lexeme += advance()
      const type = /^o\d+$/.test(lexeme) ? 'surface' : KEYWORDS.has(lexeme) ? 'keyword' : 'identifier'
      push(type, lexeme, location)
      continue
    }
    if (char === '=' && source[index + 1] === '>') {
      push('punctuation', advance() + advance(), location)
      continue
    }
    if (PUNCTUATION.has(char)) {
      advance()
      push('punctuation', char, location)
      continue
    }
    if (OPERATORS.has(char)) {
      advance()
      push('operator', char, location)
      continue
    }
    throw new DslError(`Unexpected character ${JSON.stringify(char)}`, location, 'L001')
  }
  tokens.push({ type: 'eof', lexeme: '', sourceName, line, column, index })
  return tokens
}
