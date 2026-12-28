// Shader-source preflight and comment stripping must treat CR-only (`\r`) and
// CRLF (`\r\n`) line endings exactly like LF (`\n`). This is shader source
// text handling only -- the DSL lexer keeps its own LF-only line semantics
// (see test_diagnostic_locations.js:10-11) and is deliberately not covered here.
import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeCanonicalGlsl } from '../src/csl/glsl-normalize.js'
import { resolveStageIncludes, scanIncludeDirectives } from '../src/csl/shader-includes.js'

const EOLS = [
  ['LF', '\n'],
  ['CR', '\r'],
  ['CRLF', '\r\n'],
]

// Rewrite every LF in `text` to the given terminator.
const withEol = (text, eol) => text.split('\n').join(eol)

const SHARED = 'shared/cr.glsl'
const SHARED_SOURCE = '// shared helper\nfloat cr_helper(float x) {\n    return x * 2.0;\n}\n'
const fileMap = () => new Map([[SHARED, SHARED_SOURCE]])

const STAGE = [
  '// stage banner',
  '/* block comment',
  '   spanning lines */',
  '#version 300 es',
  'precision highp float;',
  `#include "${SHARED}"`,
  '// #include "shared/commented.glsl"',
  'layout(std140) uniform Globals {',
  '    float scale;',
  '    // inner note',
  '    float bias;',
  '};',
  'uniform sampler2D srcTex;',
  'out vec4 fragColor;',
  'float linearize(float v) { // trailing',
  '    /* inline */ return v * 2.0;',
  '}',
  'void main() {',
  '    fragColor = vec4(linearize(scale) + bias);',
  '}',
].join('\n')

function scan(eol) {
  return scanIncludeDirectives(withEol(STAGE, eol), 'glsl', 'glsl/cr.glsl')
}

function expand(eol) {
  return resolveStageIncludes({
    stagePath: 'glsl/cr.glsl',
    source: withEol(STAGE, eol),
    language: 'glsl',
    declaredIncludes: [SHARED],
    fileMap: fileMap(),
  })
}

test('CR-only and CRLF // comments strip identically to LF in shader preflight', () => {
  const lf = scan('\n')

  // Baseline: the active view drops the banner, both block-comment lines, the
  // trailing `// trailing`, and keeps the real code on each line.
  assert.deepEqual(lf.directives, [{ lineNumber: 6, target: SHARED, eol: '\n' }])
  assert.deepEqual(lf.diagnostics, [])
  assert.equal(lf.lines[0].active, '')
  assert.equal(lf.lines[6].active, '')
  assert.equal(lf.lines[7].active, 'layout(std140) uniform Globals {')
  assert.equal(lf.lines[14].active, 'float linearize(float v) { ')
  assert.equal(lf.lines[15].active, '     return v * 2.0;')

  for (const [name, eol] of EOLS.slice(1)) {
    const other = scan(eol)
    assert.equal(other.lines.length, lf.lines.length, `${name} line count`)
    assert.deepEqual(other.directives, [{ lineNumber: 6, target: SHARED, eol }], `${name} directives`)
    assert.deepEqual(other.diagnostics, [], `${name} diagnostics`)
    for (let i = 0; i < lf.lines.length; i += 1) {
      assert.equal(other.lines[i].lineNumber, lf.lines[i].lineNumber, `${name} lineNumber ${i}`)
      assert.equal(other.lines[i].body, lf.lines[i].body, `${name} body ${i}`)
      assert.equal(other.lines[i].active, lf.lines[i].active, `${name} active ${i}`)
    }
  }
})

test('CR-only and CRLF include expansion matches LF, including commented-out includes', () => {
  const lf = expand('\n')
  assert.deepEqual(lf.diagnostics, [])
  assert.deepEqual(lf.reachable, [SHARED])
  assert.equal(lf.expanded.includes(`#include "${SHARED}"`), false)
  assert.equal(lf.expanded.includes('float cr_helper(float x)'), true)
  // The commented-out include must never be resolved or diagnosed.
  assert.equal(lf.expanded.includes('commented.glsl'), true) // stays as a comment

  for (const [name, eol] of EOLS.slice(1)) {
    const other = expand(eol)
    assert.deepEqual(other.diagnostics, [], `${name} diagnostics`)
    assert.deepEqual(other.reachable, lf.reachable, `${name} reachable`)
    // Expansion preserves each source's own terminators (stage bytes stay CR or
    // CRLF, include bytes keep their LF), so compare with all EOLs unified.
    assert.equal(other.expanded.replace(/\r\n|\r/g, '\n'), lf.expanded, `${name} expanded bytes`)
  }
})

test('CR-only and CRLF uniform-block, version header, and entry point detection match LF', () => {
  const lf = normalizeCanonicalGlsl(withEol(STAGE, '\n'))

  // Version header is stripped; uniform block members become real uniforms so
  // uniform/binding detection sees scale and bias; void main survives.
  assert.equal(lf.source.includes('#version'), false)
  assert.match(lf.source, /^uniform float scale;$/m)
  assert.match(lf.source, /^uniform float bias;$/m)
  assert.deepEqual(lf.outputs, ['fragColor'])
  assert.equal(lf.source.includes('void main'), true)

  for (const [name, eol] of EOLS.slice(1)) {
    const other = normalizeCanonicalGlsl(withEol(STAGE, eol))
    assert.equal(other.source, lf.source, `${name} normalized source`)
    assert.deepEqual(other.outputs, lf.outputs, `${name} outputs`)
    assert.deepEqual(other.outputLocations, lf.outputLocations, `${name} outputLocations`)
    assert.deepEqual(other.varyings, lf.varyings, `${name} varyings`)
  }
})

test('CR-only and CRLF // comments do not hide uniforms or WGSL entry points', () => {
  const glsl = '// note\n#version 300 es\nuniform float gain; // trailing\nvoid main() {}\n'
  const lf = normalizeCanonicalGlsl(glsl)
  assert.match(lf.source, /uniform float gain;/)
  for (const [name, eol] of EOLS.slice(1)) {
    assert.equal(normalizeCanonicalGlsl(withEol(glsl, eol)).source, lf.source, `${name} uniform survives`)
  }

  const wgsl = '// note\n// #include "shared/x.wgsl"\n@fragment\nfn main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }\n'
  const base = scanIncludeDirectives(wgsl, 'wgsl', 'wgsl/cr.wgsl')
  assert.deepEqual(base.directives, [])
  for (const [name, eol] of EOLS.slice(1)) {
    const other = scanIncludeDirectives(withEol(wgsl, eol), 'wgsl', 'wgsl/cr.wgsl')
    assert.deepEqual(other.directives, [], `${name} wgsl directives`)
    assert.equal(other.lines.length, base.lines.length, `${name} wgsl lines`)
    for (let i = 0; i < base.lines.length; i += 1) {
      assert.equal(other.lines[i].active, base.lines[i].active, `${name} wgsl active ${i}`)
    }
    // CR-only `enable` in an included WGSL file is still caught as forbidden.
    const forbidden = scanIncludeDirectives(withEol('// note\nenable f16;\n', eol), 'wgsl', 'wgsl/inc.wgsl', { isIncluded: true })
    assert.deepEqual(forbidden.diagnostics.map((d) => d.code), ['forbidden-include-directive'], `${name} forbidden enable`)
  }
})
