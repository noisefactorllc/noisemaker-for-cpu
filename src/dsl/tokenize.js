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
  // A nested delimiter a scanner leaves open, with the closer it owes and the
  // location to report when that closer is never written.
  const unclosed = (lexeme, location) => new DslError(`Unclosed ${JSON.stringify(lexeme)}`, location, 'L001')

  // Upstream's lexer scans an arrow body (`() => expr`) as one FUNC token that
  // runs to the first top-level `,`, `;`, newline or closing delimiter, skipping
  // nested delimiters, quoted strings and comments. This tokenizer emits the
  // body's tokens normally, so the same walk here only records where the body
  // ends (`bodyEnd`) and rejects an empty body or a delimiter left open or
  // mismatched inside it, which upstream reports as L001.
  const scanArrowBody = (arrow, requiresBody) => {
    const stack = []
    let cursor = index
    // The scan runs ahead of the main loop, so it carries its own line/column:
    // a body may span lines through a triple-quoted string or block comment,
    // and an error after it must name the line its character is on.
    let scanLine = line
    let scanColumn = column
    // Where the body's last token or comment stops. Spacing after it is not
    // body text, so the span ends here whatever stopped the walk, rather than
    // at the character the walk stopped on (a CRLF's `\r` or the blanks before
    // a `,` would otherwise stay in the span).
    let lastSignificant = cursor
    let sawToken = false
    const here = () => ({ sourceName, line: scanLine, column: scanColumn, index: cursor })
    // Moves over one character of the body, keeping the scan's position exact.
    const walk = (count = 1) => {
      for (let step = 0; step < count; step += 1) {
        if (source[cursor] === '\n') {
          scanLine += 1
          scanColumn = 1
        } else scanColumn += 1
        cursor += 1
      }
    }
    while (cursor < source.length) {
      const char = source[cursor]
      // A lone CR ends the body like LF does: CR-only line endings are valid
      // DSL input, so `() => 1\r` must not run the body into the next line.
      if (char === '\n' || char === '\r') break
      if (/\s/.test(char)) {
        walk()
        continue
      }
      if (char === '/' && source[cursor + 1] === '/') {
        while (cursor < source.length && source[cursor] !== '\n' && source[cursor] !== '\r') walk()
        lastSignificant = cursor
        continue
      }
      if (char === '/' && source[cursor + 1] === '*') {
        const location = here()
        walk(2)
        while (cursor < source.length && !(source[cursor] === '*' && source[cursor + 1] === '/')) walk()
        if (cursor >= source.length) throw new DslError('Unterminated block comment', location, 'L003')
        walk(2)
        lastSignificant = cursor
        continue
      }
      // At depth 0 any closer belongs to whatever encloses the arrow — a call's
      // `)`, an array literal's `]`, a block's `}` — so it ends the body instead
      // of counting as a mismatch. Only a closer that the body itself opened can
      // be mismatched, and those are at depth > 0.
      if (stack.length === 0 && (char === ',' || char === ';' || char === ')' || char === ']' || char === '}')) {
        break
      }
      if (char === '"' && source[cursor + 1] === '"' && source[cursor + 2] === '"') {
        const location = here()
        const close = source.indexOf('"""', cursor + 3)
        if (close < 0) throw new DslError('Unterminated string', location, 'L002')
        const length = close + 3 - cursor
        walk(length)
        lastSignificant = cursor
        sawToken = true
        continue
      }
      if (char === '"' || char === "'") {
        const location = here()
        walk()
        while (cursor < source.length && source[cursor] !== char) {
          // An unclosed quote before the body's end (a newline, or the end of
          // input) is the same L002 the main loop reports for it.
          if (source[cursor] === '\n' || source[cursor] === '\r') throw new DslError('Unterminated string', location, 'L002')
          if (source[cursor] === '\\' && cursor + 1 < source.length) {
            walk()
            // `\` + CRLF continues the literal over both characters, exactly as
            // the main string rule treats it; line counting stays LF-driven.
            if (source[cursor] === '\r' && source[cursor + 1] === '\n') walk()
          }
          walk()
        }
        if (cursor >= source.length) throw new DslError('Unterminated string', location, 'L002')
        walk()
        lastSignificant = cursor
        sawToken = true
        continue
      }
      if (char === '(' || char === '[' || char === '{') {
        stack.push({ lexeme: char, location: here() })
      } else if (char === ')' || char === ']' || char === '}') {
        const expected = { ')': '(', ']': '[', '}': '{' }[char]
        const opened = stack.pop()
        if (opened?.lexeme !== expected) throw new DslError(`Mismatched ${JSON.stringify(char)}`, here(), 'L001')
      }
      sawToken = true
      walk()
      lastSignificant = cursor
    }
    // A body that ends (a newline or the end of input) with one of its own
    // delimiters still open never gets the closer it owes.
    if (stack.length > 0) throw unclosed(stack[stack.length - 1].lexeme, stack[stack.length - 1].location)
    // Only an arrow written as `() => ...` has a body to check; a bare `=>`
    // (which upstream never produces from a valid program) keeps lexing.
    if (!sawToken && requiresBody) throw new DslError('Expected a scalar function expression', arrow, 'L001')
    return lastSignificant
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
        if (source[index] === '\\') {
          // An escape stays a raw pair; `\` before CRLF continues the literal
          // over both characters, like `\` + LF, so line counting is LF-driven.
          value += advance()
          if (index < source.length) {
            const escaped = advance()
            value += escaped
            if (escaped === '\r' && source[index] === '\n') value += advance()
          }
          continue
        }
        // A bare CR or LF ends the line, so it cannot appear in a literal.
        if (source[index] === '\n' || source[index] === '\r') {
          throw new DslError('Unterminated string', location, 'L002')
        }
        value += advance()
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
      const arrow = location
      advance()
      advance()
      push('punctuation', '=>', arrow)
      // `) =>` opens a scalar function, whose body must not be empty.
      const previous = tokens[tokens.length - 2]
      const requiresBody = previous?.type === 'punctuation' && previous.lexeme === ')'
      tokens[tokens.length - 1].bodyEnd = scanArrowBody(arrow, requiresBody)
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
