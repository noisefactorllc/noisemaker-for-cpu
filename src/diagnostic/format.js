// Source-line diagnostic rendering: a numbered source line plus a caret line
// under the reported 1-based column. Columns are counted in UTF-16 code units,
// exactly as the lexers' `advance()` in src/dsl/tokenize.js and
// src/csl/tokenize.js count them: a tab is one unit, a lone CR is one unit, and
// a non-BMP character is two, so the caret line must be built from the same
// prefix text as the source line (tabs preserved, control chars blanked) rather
// than from `' '.repeat(column - 1)`, which drifts on tabbed and non-BMP lines.
const isControl = (char) => char < ' ' || char === '\u007f'

// One output char per input code unit, so widths and offsets stay comparable
// with the reported columns. Surrogate halves pass through untouched.
const displayText = (text) => {
  let out = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    out += char === '\t' ? '\t' : isControl(char) ? ' ' : char
  }
  return out
}

// One entry per line the lexers can report: `'a\n'` is two lines, because
// `advance()` bumps the line counter on the LF and EOF is then at line 2.
// Dropping that last empty field would let a `2:1` header point past the frame.
const splitLines = (source) => {
  const lines = String(source).split('\n')
  // A trailing CR is only a CRLF terminator when an LF followed it; a lone CR at
  // EOF is a column of its own, as `advance()` counts it.
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (lines[i].endsWith('\r')) lines[i] = lines[i].slice(0, -1)
  }
  return lines
}

// Only a report past the end of the source is clamped, and then to the last line
// that has visible text, so a wrong position never invents a line that does not
// exist. A reported line the source really has is shown as reported: the trailing
// newline opens a real, empty last line that EOF positions legitimately name.
const lastTextLine = (lines) => {
  for (let i = lines.length - 1; i > 0; i -= 1) if (lines[i] !== '') return i + 1
  return 1
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Every lexer error message already starts with `name:line:column: `. The header
// reprints that position, so strip the embedded copy under any line/column, not
// just the one being displayed, and never print the location twice.
const stripPrefix = (message, sourceName, line, column) => {
  if (typeof message !== 'string') return message
  const prefix = `${sourceName}:${line}:${column}: `
  if (message.startsWith(prefix)) return message.slice(prefix.length)
  const anyPosition = new RegExp(`^${escapeRegExp(sourceName)}:\\d+:\\d+: `)
  return message.replace(anyPosition, '')
}

export function formatDiagnostic(error, source, options = {}) {
  if (error === null || typeof error !== 'object') throw new TypeError('diagnostic must be an error object')
  const lines = splitLines(source)

  const sourceName = error.sourceName ?? options.sourceName ?? '<diagnostic>'
  const reportedLine = Number.isInteger(error.line) ? error.line : 1
  const reportedColumn = Number.isInteger(error.column) ? error.column : 1
  const message = stripPrefix(error.message, sourceName, reportedLine, reportedColumn)

  // Only lines the source actually lacks are clamped; callers keep the raw values.
  const line = reportedLine >= 1 && reportedLine <= lines.length ? reportedLine : Math.min(Math.max(reportedLine, 1), lastTextLine(lines))
  const text = lines[line - 1]
  const column = Math.min(Math.max(reportedColumn, 1), text.length + 1)
  const length = Math.max(1, Number.isInteger(options.length) ? options.length : 1)

  const prefix = displayText(text.slice(0, column - 1))
  const markers = length > 1 ? `^${'~'.repeat(length - 1)}` : '^'
  const gutter = String(line)
  const pad = ' '.repeat(gutter.length)

  return {
    line,
    column,
    sourceName,
    text,
    caretColumn: prefix.length + 1,
    lines: [
      `${sourceName}:${reportedLine}:${reportedColumn}: ${message}`,
      `${gutter} | ${displayText(text)}`,
      `${pad} | ${prefix}${markers}`,
    ],
  }
}

export function formatDiagnosticFrame(error, source, options = {}) {
  return formatDiagnostic(error, source, options).lines.join('\n')
}
