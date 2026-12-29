import test from 'node:test'
import assert from 'node:assert/strict'

import { parseDsl } from '../src/dsl/parser.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { tokenizeCsl } from '../src/csl/tokenize.js'
import { formatDiagnostic, formatDiagnosticFrame } from '../src/diagnostic/format.js'

// noisemaker 2.x advances lines on LF only and counts a tab as one column
// (src/dsl/tokenize.js advance()), so CRLF advances once through its LF and the
// formatter must not expand tabs when it pads the caret line.
const dslFailure = (source) => {
  try {
    tokenizeDsl(source, { sourceName: 'prog.nm' })
  } catch (error) {
    return error
  }
  assert.fail('expected the DSL lexer to reject the source')
}

const cslFailure = (source) => {
  try {
    tokenizeCsl(source, { sourceName: 'shader.csl' })
  } catch (error) {
    return error
  }
  assert.fail('expected the CSL compiler to reject the source')
}

const shown = (frame) => frame.split('\n')

test('tabbed LF line: 1-based column and caret sit under the token', () => {
  const source = 'search synth\n\tnoise( @\nrender(o0)\n'
  const error = dslFailure(source)
  assert.equal(error.line, 2)
  assert.equal(error.column, 9)
  const diag = formatDiagnostic(error, source)
  assert.equal(diag.line, 2)
  assert.equal(diag.column, 9)
  assert.equal(diag.text, '\tnoise( @')
  assert.equal(diag.caretColumn, 9)
  assert.deepEqual(shown(formatDiagnosticFrame(error, source)), [
    'prog.nm:2:9: Unexpected character "@"',
    '2 | \tnoise( @',
    '  | \tnoise( ^',
  ])
  // The marker occupies the reported column of the source line itself.
  assert.equal(diag.lines[1][diag.lines[1].indexOf('| ') + 2 + (error.column - 1)], '@')
  assert.equal(diag.lines[2][diag.lines[2].indexOf('| ') + 2 + (error.column - 1)], '^')
})

test('tabbed CRLF line: the stray CR occupies no column and the caret still lines up', () => {
  const source = 'search synth\r\n\tnoise( @\r\nrender(o0)\r\n'
  const error = dslFailure(source)
  assert.equal(error.line, 2)
  assert.equal(error.column, 9)
  const diag = formatDiagnostic(error, source)
  assert.equal(diag.text, '\tnoise( @')
  assert.equal(diag.caretColumn, 9)
  assert.deepEqual(shown(formatDiagnosticFrame(error, source)), [
    'prog.nm:2:9: Unexpected character "@"',
    '2 | \tnoise( @',
    '  | \tnoise( ^',
  ])
})

test('inline tabs count as one column each', () => {
  const source = 'search\tsynth\nnoise(\t@\n'
  const error = dslFailure(source)
  assert.equal(error.line, 2)
  assert.equal(error.column, 8)
  const diag = formatDiagnostic(error, source)
  assert.equal(diag.caretColumn, 8)
  assert.equal(diag.lines[2], '  | noise(\t^')
})

test('CSL tabbed CRLF shader reports the tabbed line and a matching caret', () => {
  const source = 'shader main {\r\n\tresult = @;\r\n}\r\n'
  const error = cslFailure(source)
  const diag = formatDiagnostic(error, source)
  assert.equal(error.line, 2)
  assert.equal(error.column, 11)
  assert.equal(diag.line, 2)
  assert.equal(diag.column, 11)
  assert.equal(diag.text, '\tresult = @;')
  assert.equal(diag.caretColumn, 11)
  // The caret line carries only the prefix plus markers, so a tabbed prefix is
  // reproduced verbatim and the '^' lands under the offending '@'.
  assert.equal(diag.lines[2], '  | \tresult = ^')
})

test('EOF on a tabbed line points just past the last character', () => {
  const source = 'search synth\n\tnoise('
  let error
  try {
    parseDsl(source)
  } catch (caught) {
    error = caught
  }
  assert.ok(error, 'expected the DSL parser to reject the source')
  assert.equal(error.line, 2)
  const diag = formatDiagnostic(error, source)
  const text = 'noise('.length
  assert.equal(diag.column, text + 2)
  assert.equal(diag.caretColumn, text + 2)
  assert.equal(diag.lines[2].length, '  | \t'.length + text + 1)
  assert.equal(diag.lines[2].at(-1), '^')
})

// A newline-terminated source is the normal shape (every parity DSL/CSL file
// ends with one): the trailing empty field must not become display line 1.
test('empty source with a stated 1:1 position shows one empty line', () => {
  for (const source of ['', '\n', '\r\n']) {
    const diag = formatDiagnostic({ message: 'boom', line: 1, column: 1 }, source)
    assert.equal(diag.text, '', JSON.stringify(source))
    assert.deepEqual(diag.lines.slice(1), ['1 | ', '  | ^'], JSON.stringify(source))
  }
})

test('two-line LF source with one trailing newline: line 2 is the last line', () => {
  const source = 'search synth\n\tnoise()\n'
  const diag = formatDiagnostic({ message: 'boom', line: 2, column: 2 }, source)
  assert.equal(diag.text, '\tnoise()')
  assert.equal(diag.caretColumn, 2)
  assert.equal(diag.lines[2], '  | \t^')
})

test('EOF on a newline-terminated tabbed line keeps the frame under the header', () => {
  for (const eol of ['\n', '\r\n']) {
    const source = `search synth${eol}\tnoise(${eol}`
    let error
    try {
      parseDsl(source)
    } catch (caught) {
      error = caught
    }
    assert.ok(error, 'expected the DSL parser to reject the source')
    assert.equal(error.line, 3, JSON.stringify(eol))
    assert.equal(error.column, 1, JSON.stringify(eol))
    const diag = formatDiagnostic(error, source)
    // The frame must agree with the header it prints: the reported position is
    // line 3, and the trailing EOL really does open an empty line 3, so the
    // gutter shows 3 rather than sliding back to the previous tabbed line.
    assert.ok(diag.lines[0].startsWith('<dsl>:3:1: '), JSON.stringify(eol))
    assert.ok(diag.lines[0].includes('Expected DSL value'), JSON.stringify(eol))
    assert.equal(diag.line, 3, JSON.stringify(eol))
    assert.equal(diag.column, 1, JSON.stringify(eol))
    assert.equal(diag.text, '', JSON.stringify(eol))
    assert.equal(diag.caretColumn, 1, JSON.stringify(eol))
    assert.deepEqual(shown(formatDiagnosticFrame(error, source)), [
      '<dsl>:3:1: Expected DSL value',
      '3 | ',
      '  | ^',
    ], JSON.stringify(eol))
  }
})

test('lone CR at EOF is a counted column, not a stripped terminator', () => {
  const diag = formatDiagnostic({ message: 'boom', line: 1, column: 4 }, 'ab\r')
  assert.equal(diag.text, 'ab\r')
  assert.equal(diag.column, 4)
  assert.equal(diag.caretColumn, 4)
  const prefix = diag.lines[2].slice('  | '.length)
  assert.equal(prefix, 'ab ^')
  assert.equal(sourceText(diag).length, 3)
})

test('a mid-line control char is blanked in both frame lines so they stay aligned', () => {
  const source = 'search synth\rnoise( @'
  let error
  try {
    tokenizeDsl(source, { sourceName: 'prog.nm' })
  } catch (caught) {
    error = caught
  }
  assert.ok(error, 'expected the DSL lexer to reject the source')
  const diag = formatDiagnostic(error, source)
  // The lexer keeps the lone CR on line 1 as a column, so the '@' is on line 1.
  assert.equal(error.line, 1)
  assert.equal(error.column, 21)
  const text = sourceText(diag)
  assert.equal(text.includes('\r'), false)
  assert.equal(text.length, diag.text.length)
  assert.equal(text[caretIndex(diag)], '@')
  assert.equal(diag.caretColumn, error.column)
})

test('out-of-bounds tabbed CRLF reports clamp to the last text line', () => {
  const source = 'search synth\r\n\tnoise()\r\n'
  const diag = formatDiagnostic({ message: 'boom', line: 7, column: 3 }, source)
  assert.equal(diag.line, 2)
  assert.equal(diag.column, 3)
  assert.equal(diag.text, '\tnoise()')
  assert.deepEqual(diag.lines.slice(1), ['2 | \tnoise()', '  | \tn^'])
  // The header keeps the reported position, so it is visibly out of range.
  assert.equal(diag.lines[0], '<diagnostic>:7:3: boom')
})

test('a span marker stays in the tabbed line under CRLF', () => {
  const source = 'search synth\r\n\tnoise( @ tail\r\n'
  const diag = formatDiagnostic({ message: 'boom', line: 2, column: 9 }, source, { length: 3 })
  assert.equal(diag.lines[1], '2 | \tnoise( @ tail')
  assert.equal(diag.lines[2], '  | \tnoise( ^~~')
  const text = sourceText(diag)
  const span = diag.lines[2].slice('  | '.length)
  assert.equal(text[span.length - 3], '@')
  assert.equal(span.slice(-3), '^~~')
})

test('the location prefix is printed once even if the message names another one', () => {
  const source = 'search synth\n\tnoise( @ tail\n'
  const diag = formatDiagnostic({ message: 'prog.nm:9:9: boom', sourceName: 'prog.nm', line: 2, column: 9 }, source)
  assert.equal(diag.lines[0], 'prog.nm:2:9: boom')
  // A message carrying a different file name keeps its own text untouched.
  const other = formatDiagnostic({ message: '<no-such>:9:9: boom', line: 2, column: 9 }, source)
  assert.equal(other.lines[0], '<diagnostic>:2:9: <no-such>:9:9: boom')
})

test('the printed header line number always matches the gutter line number', () => {
  const cases = [
    ['search synth\n\tnoise(\n', parseDsl],
    ['search synth\r\n\tnoise(\r\n', parseDsl],
    ['search synth\n\tnoise(', parseDsl],
    ['search synth\r\n\tnoise(', parseDsl],
    ['shader main {\n\tresult = @;\n}\n', tokenizeCsl],
    ['shader main {\r\n\tresult = @;\r\n}\r\n', tokenizeCsl],
  ]
  for (const [source, run] of cases) {
    let error
    try {
      run(source)
    } catch (caught) {
      error = caught
    }
    assert.ok(error, JSON.stringify(source))
    const diag = formatDiagnostic(error, source)
    const headerLine = Number(diag.lines[0].split(':')[1])
    const gutterLine = Number(diag.lines[1].split(' | ')[0])
    assert.equal(gutterLine, headerLine, JSON.stringify(source))
    assert.equal(diag.line, headerLine, JSON.stringify(source))
    // The caret line is exactly as wide as the prefix plus the marker.
    assert.equal(diag.lines[2].length, diag.lines[2].indexOf('| ') + 2 + diag.caretColumn, JSON.stringify(source))
  }
})

test('out-of-bounds reports are clamped to the shown line without moving the header', () => {
  const source = 'search synth\n\tnoise()\n'
  const error = { message: 'prog.nm:9:99: boom', sourceName: 'prog.nm', line: 9, column: 99, name: 'DslError' }
  const frame = formatDiagnosticFrame(error, source)
  assert.deepEqual(shown(frame), [
    'prog.nm:9:99: boom',
    '2 | \tnoise()',
    '  | \tnoise()^',
  ])
  const diag = formatDiagnostic(error, source)
  assert.equal(diag.line, 2)
  assert.equal(diag.column, '\tnoise()'.length + 1)
  assert.equal(diag.caretColumn, diag.column)
  assert.equal(formatDiagnostic({ ...error, line: 0, column: -3 }, source).column, 1)
})

// Columns are UTF-16 code units, as advance() counts them, so a surrogate pair
// occupies two columns and the caret must not drift one unit per astral char.
const caretIndex = (diag) => diag.lines[2].slice(diag.lines[2].indexOf('| ') + 2).indexOf('^')
const sourceText = (diag) => diag.lines[1].slice(diag.lines[1].indexOf('| ') + 2)

test('non-BMP characters before the token do not drift the caret', () => {
  const source = 'search "😀😀" @ tail'
  const error = dslFailure(source)
  assert.equal(error.column, 15)
  const diag = formatDiagnostic(error, source)
  assert.equal(diag.column, 15)
  assert.equal(diag.caretColumn, 15)
  assert.equal(sourceText(diag)[caretIndex(diag)], '@')
  assert.equal(caretIndex(diag), error.column - 1)
  assert.deepEqual(shown(formatDiagnosticFrame(error, source)), [
    'prog.nm:1:15: Unexpected character "@"',
    '1 | search "😀😀" @ tail',
    '  | search "😀😀" ^',
  ])
})

test('leading tab, astral chars and CRLF combine without moving the caret', () => {
  const source = 'search synth\r\n\tsearch "😀" @\r\nrender(o0)\r\n'
  const error = dslFailure(source)
  assert.equal(error.line, 2)
  assert.equal(error.column, 14)
  const diag = formatDiagnostic(error, source)
  assert.equal(diag.text, '\tsearch "😀" @')
  assert.equal(diag.caretColumn, 14)
  assert.equal(sourceText(diag)[caretIndex(diag)], '@')
  assert.equal(diag.lines[2], '  | \tsearch "😀" ^')
})

test('out-of-bounds column clamps onto the astral line in code units', () => {
  const source = 'search "😀😀" @ tail\n'
  const error = { message: 'prog.nm:1:99: boom', sourceName: 'prog.nm', line: 1, column: 99 }
  const diag = formatDiagnostic(error, source)
  assert.equal(diag.column, diag.text.length + 1)
  assert.equal(diag.caretColumn, diag.text.length + 1)
  assert.equal(diag.lines[2].endsWith('^'), true)
  assert.equal(diag.lines[2].slice('  | '.length).length, diag.text.length + 1)
})

test('the public entry re-exports the formatter', async () => {
  const api = await import('../src/index.js')
  assert.equal(api.formatDiagnostic, formatDiagnostic)
  assert.equal(api.formatDiagnosticFrame, formatDiagnosticFrame)
})

test('zero or absent positions fall back to the first column of the first line', () => {
  const diag = formatDiagnostic({ message: 'plain boom' }, 'search synth\n')
  assert.equal(diag.line, 1)
  assert.equal(diag.column, 1)
  assert.deepEqual(diag.lines, ['<diagnostic>:1:1: plain boom', '1 | search synth', '  | ^'])
})
