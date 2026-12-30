import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeCanonicalGlsl } from '../src/csl/glsl-normalize.js'

// Edge-case guards for the canonical GLSL preprocessor pass. Every case here is pure CPU and
// deterministic: no transpiler, no GPU, no fixtures.

test('directive-looking text inside a multi-line block comment is left alone', () => {
  const normalized = normalizeCanonicalGlsl(`/*
#if MODE == 1
#endif
*/
float x = 1.0;
`, { runtimeDefines: { MODE: 'int' } })

  // The commented-out branch must not be lowered, closed, or reported as unterminated.
  assert.match(normalized.source, /#if MODE == 1/)
  assert.match(normalized.source, /#endif/)
  assert.match(normalized.source, /float x = 1\.0;/)
  assert.match(normalized.source, /uniform int MODE;/)
})

test('a lone commented-out #if does not raise a false unterminated-branch error', () => {
  const normalized = normalizeCanonicalGlsl('/*\n#if MODE == 1\n*/\nfloat x = 1.0;\n', {
    runtimeDefines: { MODE: 'int' },
  })
  assert.match(normalized.source, /float x = 1\.0;/)
})

test('commented-out #version, #define, and #else survive unchanged', () => {
  const normalized = normalizeCanonicalGlsl('/*\n#version 300 es\n#define K 9\n#else\n*/\nint x = K;\n')
  assert.match(normalized.source, /#version 300 es/)
  assert.match(normalized.source, /#define K 9/)
  assert.match(normalized.source, /#else/)
  assert.doesNotMatch(normalized.source, /int x = 9;/)
})

test('a block comment opened on a dropped directive line keeps the lines it spans hidden', () => {
  // The unclosed `/*` makes the rest of the #define comment text, which swallows the #else too.
  const normalized = normalizeCanonicalGlsl('#define A 1 /* note\n#else\n*/\nint x = A;\n')
  assert.match(normalized.source, /int x = 1/)
  assert.match(normalized.source, /\/\* note\n#else\n\*\//)
  assert.doesNotMatch(normalized.source, /unmatched/)

  // Braces inside a directive are not real scope, so this must not look like an open block.
  const versioned = normalizeCanonicalGlsl('#version 300 es /* {\n*/\nint x;\n')
  assert.match(versioned.source, /int x;/)
})

test('real directives still lower when block comments are balanced around them', () => {
  const normalized = normalizeCanonicalGlsl('/* note */\n#ifdef GL_ES\nprecision highp float;\n#endif\nint x;\n')
  assert.doesNotMatch(normalized.source, /#ifdef|#endif/)
  assert.match(normalized.source, /precision highp float;/)
})

test('an orphan #else/#elif/#endif reports a named SyntaxError instead of passing through', () => {
  for (const [source, pattern] of [
    ['#else\nfloat x = 1.0;\n', /broken\.glsl: unmatched #else/],
    ['#elif A\nfloat x = 1.0;\n', /broken\.glsl: unmatched #elif/],
    ['#endif\n', /broken\.glsl: unmatched #endif/],
  ]) {
    assert.throws(() => normalizeCanonicalGlsl(source, { sourceName: 'broken.glsl' }), pattern)
  }
})

test('output locations reject a non-integer location instead of truncating it', () => {
  assert.throws(
    () => normalizeCanonicalGlsl('layout(location = 1e3) out vec4 a;\n', { sourceName: 'a.glsl' }),
    /a\.glsl: non-integer output location 1e3 for a/,
  )
})

test('distinct and implicit output locations keep their assigned slots', () => {
  const normalized = normalizeCanonicalGlsl(
    'layout(location = 2) out vec4 c;\nlayout(location = 0) out vec4 a;\nlayout(location = 1) out vec4 b;\n',
  )
  assert.deepEqual(normalized.outputLocations, [
    { name: 'c', location: 2 },
    { name: 'a', location: 0 },
    { name: 'b', location: 1 },
  ])
})

test('macro values are inserted literally, without regex replacement patterns', () => {
  const normalized = normalizeCanonicalGlsl('#define DOLLAR $&\nint x = DOLLAR;\n')
  assert.match(normalized.source, /int x = \$&;/)
})

test('macro and define names that collide with Object.prototype are expanded, not ignored', () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const normalized = normalizeCanonicalGlsl(`#define ${name} 7\nint y = ${name};\n`)
    assert.match(normalized.source, new RegExp(`int y = 7;`), `${name} expands`)
  }
})

test('a runtime define named __proto__ is declared rather than dropped', () => {
  const runtimeDefines = JSON.parse('{"__proto__": "int"}')
  const normalized = normalizeCanonicalGlsl('void main() {}\n', { runtimeDefines })
  assert.match(normalized.source, /uniform int __proto__;/)
})

test('non-string sources and non-object options fail with a typed message', () => {
  assert.throws(() => normalizeCanonicalGlsl(null), {
    name: 'TypeError',
    message: 'canonical GLSL source must be a string, received null',
  })
  assert.throws(() => normalizeCanonicalGlsl(42), {
    name: 'TypeError',
    message: 'canonical GLSL source must be a string, received number',
  })
  assert.throws(() => normalizeCanonicalGlsl('int x;\n', null), {
    name: 'TypeError',
    message: 'canonical GLSL options must be an object, received null',
  })
})

test('empty input yields an empty, frozen, well-formed result', () => {
  const normalized = normalizeCanonicalGlsl('')
  assert.equal(normalized.source, '\n')
  assert.deepEqual(normalized.outputs, [])
  assert.deepEqual(normalized.outputLocations, [])
  assert.deepEqual(normalized.varyings, [])
  assert.equal(Object.isFrozen(normalized), true)
})

test('repeated calls do not leak macro state between invocations', () => {
  const first = normalizeCanonicalGlsl('#define A 1\nint q = A;\n')
  const second = normalizeCanonicalGlsl('#define A 2\nint q = A;\n')
  assert.match(first.source, /int q = 1;/)
  assert.match(second.source, /int q = 2;/)
})

test('an implicit output never collides with an explicit location 0 in either order', () => {
  const explicitFirst = normalizeCanonicalGlsl('layout(location = 0) out vec4 a;\nout vec4 b;\n')
  assert.deepEqual(explicitFirst.outputLocations, [
    { name: 'a', location: 0 },
    { name: 'b', location: 1 },
  ])

  // Declared out of order: the bare output must still avoid the slot 0 claimed further down.
  const implicitFirst = normalizeCanonicalGlsl('out vec4 b;\nlayout(location = 0) out vec4 a;\n')
  assert.deepEqual(implicitFirst.outputLocations, [
    { name: 'b', location: 1 },
    { name: 'a', location: 0 },
  ])
})

test('outputs in mutually exclusive platform branches are legal, not duplicates', () => {
  const explicit = normalizeCanonicalGlsl(
    '#ifdef GL_ES\nlayout(location = 0) out vec4 fragColor;\n#else\nlayout(location = 0) out vec4 fragColor;\n#endif\n',
  )
  assert.deepEqual(explicit.outputs, ['fragColor'])
  assert.deepEqual(explicit.outputLocations, [{ name: 'fragColor', location: 0 }])

  const implicit = normalizeCanonicalGlsl('#ifdef GL_ES\nout vec4 a;\n#else\nout vec4 a;\n#endif\n')
  assert.deepEqual(implicit.outputs, ['a'])
  assert.deepEqual(implicit.outputLocations, [{ name: 'a', location: 0 }])

  // Two bare outputs in different branches only ever exist one at a time, so both may take slot 0.
  const split = normalizeCanonicalGlsl('#ifdef GL_ES\nout vec4 a;\n#else\nout vec4 b;\n#endif\n')
  assert.deepEqual(split.outputLocations, [
    { name: 'a', location: 0 },
    { name: 'b', location: 0 },
  ])
})

test('a macro-named output location resolves through the macro table', () => {
  const normalized = normalizeCanonicalGlsl('#define L 1\nlayout(location = L) out vec4 fragColor;\n')
  assert.deepEqual(normalized.outputLocations, [{ name: 'fragColor', location: 1 }])

  // A macro that does not name an integer is still rejected, as a bare identifier would be.
  assert.throws(
    () => normalizeCanonicalGlsl('#define L 1e3\nlayout(location = L) out vec4 fragColor;\n', { sourceName: 'm.glsl' }),
    /m\.glsl: non-integer output location L for fragColor/,
  )
})

test('a hex output location is a legal GLSL integer constant, not a malformed token', () => {
  // `layout-qualifier-id: location = integer-constant` admits hex: 0x10 is 16, not rejected.
  assert.deepEqual(
    normalizeCanonicalGlsl('layout(location = 0x2) out vec4 a;\n').outputLocations,
    [{ name: 'a', location: 2 }],
  )
  assert.deepEqual(
    normalizeCanonicalGlsl('layout(location = 0X1F) out vec4 a;\n').outputLocations,
    [{ name: 'a', location: 31 }],
  )
  // The same spelling reaches a hex value through a macro, which is legal once expanded.
  assert.deepEqual(
    normalizeCanonicalGlsl('#define L 0x10\nlayout(location = L) out vec4 a;\n').outputLocations,
    [{ name: 'a', location: 16 }],
  )
  // A leading 0 is octal in GLSL, as in C, so 010 and 8 are the same slot.
  assert.deepEqual(
    normalizeCanonicalGlsl('layout(location = 010) out vec4 a;\n').outputLocations,
    [{ name: 'a', location: 8 }],
  )
  assert.throws(
    () => normalizeCanonicalGlsl('layout(location = 010) out vec4 a;\nlayout(location = 8) out vec4 b;\n'),
    /duplicate output location 8 for b/,
  )
  // Hex still has to be a well-formed constant, so a bare prefix stays an error.
  assert.throws(
    () => normalizeCanonicalGlsl('layout(location = 0x) out vec4 a;\n', { sourceName: 'h.glsl' }),
    /h\.glsl: non-integer output location 0x for a/,
  )
})

test('an out-of-range location echoes the token as written, not a parsed number', () => {
  assert.throws(
    () => normalizeCanonicalGlsl('layout(location = 0xFFFFFFFFFFFFFFFFFF) out vec4 a;\n', { sourceName: 'hx.glsl' }),
    /hx\.glsl: output location 0xFFFFFFFFFF\.\.\. for a is out of range/,
  )
})

test('a location too large to be an exact integer is rejected instead of becoming Infinity', () => {
  assert.throws(
    () => normalizeCanonicalGlsl(`layout(location = ${'9'.repeat(400)}) out vec4 a;\n`, { sourceName: 'big.glsl' }),
    /big\.glsl: output location 999999999999\.\.\. for a is out of range/,
  )
  // The last exactly representable safe integer still passes through unchanged.
  const ok = normalizeCanonicalGlsl('layout(location = 2147483647) out vec4 a;\n')
  assert.deepEqual(ok.outputLocations, [{ name: 'a', location: 2147483647 }])
})

test('a sibling-branch fill-in still faces the duplicate-location check', () => {
  // `c` is unconditional and holds slot 1; the `#else` branch then gives slot 1 to `a`, which
  // survives the sibling merge of the bare `a` above. Both are live, so this must be rejected
  // rather than emitted as two MRT destinations writing the same slot.
  assert.throws(
    () => normalizeCanonicalGlsl(
      'layout(location = 1) out vec4 c;\n#ifdef GL_ES\nout vec4 a;\n#else\nlayout(location = 1) out vec4 a;\n#endif\n',
    ),
    /duplicate output location 1 for a/,
  )
  // Same collision seen from the other declaration order.
  assert.throws(
    () => normalizeCanonicalGlsl(
      '#ifdef GL_ES\nout vec4 a;\n#else\nlayout(location = 1) out vec4 a;\n#endif\nlayout(location = 1) out vec4 c;\n',
    ),
    /duplicate output location 1 for c/,
  )
  // A free slot still merges, so the guard does not reject legal sibling-branch declarations.
  const merged = normalizeCanonicalGlsl(
    '#ifdef GL_ES\nout vec4 a;\n#else\nlayout(location = 1) out vec4 a;\n#endif\nlayout(location = 2) out vec4 c;\n',
  )
  assert.deepEqual(merged.outputs, ['a', 'c'])
  assert.deepEqual(merged.outputLocations, [{ name: 'a', location: 1 }, { name: 'c', location: 2 }])
})

test('out/in declarations written inside block comments are not live', () => {
  // A commented-out MRT output must not push a single-output shader onto the MRT path.
  const layout = normalizeCanonicalGlsl('/*\nlayout(location = 1) out vec4 gNormal;\n*/\nlayout(location = 0) out vec4 fragColor;\n')
  assert.deepEqual(layout.outputs, ['fragColor'])
  assert.deepEqual(layout.outputLocations, [{ name: 'fragColor', location: 0 }])
  assert.match(layout.source, /\/\*\nlayout\(location = 1\) out vec4 gNormal;\n\*\//)

  const bare = normalizeCanonicalGlsl('/*\nout vec4 gNormal;\n*/\nout vec4 fragColor;\n')
  assert.deepEqual(bare.outputs, ['fragColor'])
  assert.deepEqual(bare.outputLocations, [{ name: 'fragColor', location: 0 }])

  const varying = normalizeCanonicalGlsl('/*\nin vec2 uv;\n*/\nout vec4 fragColor;\n')
  assert.deepEqual(varying.varyings, [])

  // A trailing `//` comment is comment text too, and the live declaration beside it still lowers.
  const trailing = normalizeCanonicalGlsl('out vec4 a; // out vec4 b;\n')
  assert.deepEqual(trailing.outputs, ['a'])
  assert.deepEqual(trailing.outputLocations, [{ name: 'a', location: 0 }])

  // A whole-line comment must not hide the real declaration that follows it on the next line.
  const span = normalizeCanonicalGlsl('layout(location = 0) out vec4 a; /*\n*/\nout vec4 b;\n')
  assert.deepEqual(span.outputLocations, [{ name: 'a', location: 0 }, { name: 'b', location: 1 }])
})

test('bare outputs share no slot, so an unannotated shader numbers them 0, 1, 2', () => {
  const normalized = normalizeCanonicalGlsl('out vec4 a;\nout vec4 b;\nout vec4 c;\n')
  assert.deepEqual(normalized.outputLocations, [
    { name: 'a', location: 0 },
    { name: 'b', location: 1 },
    { name: 'c', location: 2 },
  ])
})

test('separate #if blocks are not exclusive, so their outputs stay distinct', () => {
  // Both `#ifdef GL_ES ... #endif` blocks run on the same platform, so neither output can hide
  // the other behind a branch that never executes.
  assert.throws(
    () => normalizeCanonicalGlsl('#ifdef GL_ES\nout vec4 a;\n#endif\n#ifdef GL_ES\nout vec4 a;\n#endif\n'),
    /duplicate output a/,
  )
  assert.throws(
    () => normalizeCanonicalGlsl(
      '#ifdef GL_ES\nlayout(location = 0) out vec4 a;\n#endif\n#ifdef GL_ES\nlayout(location = 0) out vec4 b;\n#endif\n',
    ),
    /duplicate output location 0 for b/,
  )
  // Two live implicit outputs still take different slots rather than sharing slot 0.
  const distinct = normalizeCanonicalGlsl('#ifdef GL_ES\nout vec4 a;\n#endif\n#ifdef GL_ES\nout vec4 b;\n#endif\n')
  assert.deepEqual(distinct.outputLocations, [
    { name: 'a', location: 0 },
    { name: 'b', location: 1 },
  ])
})

test('a block comment opened on a dropped directive line keeps its opener', () => {
  // The `/*` must survive so the lines it spans stay commented out.
  const versioned = normalizeCanonicalGlsl('#version 300 es /* note\nint hidden;\n*/\nint x;\n')
  assert.match(versioned.source, /\/\* note\nint hidden;\n\*\//)
  assert.match(versioned.source, /int x;/)

  const ended = normalizeCanonicalGlsl('#ifdef GL_ES\n#endif /* note\nint hidden;\n*/\nint x;\n')
  assert.match(ended.source, /\/\* note\nint hidden;\n\*\//)
  assert.match(ended.source, /int x;/)
  assert.doesNotMatch(ended.source, /#ifdef|#endif/)
})

test('a duplicate declaration is rejected however deeply the branches nest', () => {
  assert.throws(
    () => normalizeCanonicalGlsl('layout(location = 0) out vec4 a;\nlayout(location = 0) out vec4 b;\n'),
    /duplicate output location 0 for b/,
  )
  assert.throws(
    () => normalizeCanonicalGlsl('out vec4 a;\nout vec4 a;\n'),
    /duplicate output a/,
  )
  // Nested branches are exclusive only where their paths actually diverge.
  assert.throws(
    () => normalizeCanonicalGlsl('#ifdef GL_ES\nout vec4 a;\n#ifdef GL_ES\nout vec4 a;\n#endif\n#endif\n'),
    /duplicate output a/,
  )
})

test('a declaration after a closing block comment keeps the closer', () => {
  // Masking blanks the `*/` for the match key, but the splice must leave the real line's leading
  // comment text in place: dropping it would reopen the comment over the rest of the shader.
  const output = normalizeCanonicalGlsl('/*\n * hdr\n */ out vec4 fragColor;\nvoid main() {}\n')
  assert.match(output.source, /\*\/ vec4 fragColor;/)
  assert.equal((output.source.match(/\*\//g) ?? []).length, 1)
  assert.deepEqual(output.outputLocations, [{ name: 'fragColor', location: 0 }])

  const varying = normalizeCanonicalGlsl('/*\n * hdr\n */ flat in vec2 vUv;\n')
  assert.match(varying.source, /\*\/ vec2 vUv;/)
  assert.deepEqual(varying.varyings, [{ name: 'vUv', type: 'vec2' }])

  const located = normalizeCanonicalGlsl('/*\n */ layout(location = 3) out vec4 g;\n')
  assert.match(located.source, /\*\/ vec4 g;/)
  assert.deepEqual(located.outputLocations, [{ name: 'g', location: 3 }])
})

test('a macro location may carry a comment, which is stripped before it expands', () => {
  // GLSL strips comments before the macro expands, so this define still spells an integer.
  assert.deepEqual(
    normalizeCanonicalGlsl('#define L 1 /* slot one */\nlayout(location = L) out vec4 o;\n').outputLocations,
    [{ name: 'o', location: 1 }],
  )
  assert.deepEqual(
    normalizeCanonicalGlsl('#define L 1 // one\nlayout(location = L) out vec4 o;\n').outputLocations,
    [{ name: 'o', location: 1 }],
  )
  // Comments are removed, not replaced by a space, so a token broken by one rejoins.
  assert.deepEqual(
    normalizeCanonicalGlsl('#define L 1/* ten */0\nlayout(location = L) out vec4 o;\n').outputLocations,
    [{ name: 'o', location: 10 }],
  )
})

test('array and missing define tables are rejected or defaulted, never read as objects', () => {
  assert.throws(() => normalizeCanonicalGlsl('void main() {}\n', []), {
    name: 'TypeError',
    message: 'canonical GLSL options must be an object, received array',
  })
  assert.throws(() => normalizeCanonicalGlsl('void main() {}\n', { runtimeDefines: [] }), {
    name: 'TypeError',
    message: 'canonical GLSL runtimeDefines must be an object, received array',
  })
  // An explicit null falls back to the empty table, as an omitted option does.
  assert.equal(normalizeCanonicalGlsl('void main() {}\n', { runtimeDefines: null }).source, 'void main() {}\n')
})

