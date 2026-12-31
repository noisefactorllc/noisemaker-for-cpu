import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeCanonicalGlsl } from '../src/csl/glsl-normalize.js'

test('canonical GLSL normalization preserves ES3 outputs, varyings, and tagged uint constructors', () => {
  const normalized = normalizeCanonicalGlsl(`#version 300 es
precision highp float;
layout(location = 0) out vec4 fragColor;
flat in vec2 vUv;
uniform uint seed;
uvec3 hash(uvec3 value) { return value * 1664525u + 0x9E3779B9u; }
void main() { fragColor = vec4(vUv, float(hash(uvec3(seed)).x), 1.0); }
`)

  assert.deepEqual(normalized.outputs, ['fragColor'])
  assert.deepEqual(normalized.varyings, [{ name: 'vUv', type: 'vec2' }])
  assert.doesNotMatch(normalized.source, /#version|layout\s*\(|\buint\b|\buvec3\b|\d+u\b/)
  assert.match(normalized.source, /vec4 fragColor;/)
  assert.match(normalized.source, /vec2 vUv;/)
  assert.match(normalized.source, /vec3 hash\(vec3 value\)/)
  assert.match(normalized.source, /cpu_uvec3\(seed\)/)
  assert.match(normalized.source, /1664525 \+ 0x9E3779B9/)
})

test('canonical GLSL normalization lowers define-controlled function branches to runtime dispatch', () => {
  const normalized = normalizeCanonicalGlsl(`#ifdef GL_ES
precision highp float;
#endif
#ifndef MODE
#define MODE 0
#endif
#define TAU 6.28318530718
out vec4 fragColor;

#if MODE == 1
float enabledValue() { return TAU; }
#endif

void main() {
#if MODE == 1
  fragColor = vec4(enabledValue());
#elif MODE == 2
  fragColor = vec4(0.5);
#else
  fragColor = vec4(0.0);
#endif
}
`, { runtimeDefines: { MODE: 'int' } })

  assert.match(normalized.source, /uniform int MODE;/)
  assert.match(normalized.source, /float enabledValue\(\)/)
  assert.match(normalized.source, /if \(MODE == 1\) \{/)
  assert.match(normalized.source, /\} else if \(MODE == 2\) \{/)
  assert.match(normalized.source, /\} else \{/)
  assert.doesNotMatch(normalized.source, /#(?:if|elif|else|endif|define)/)
  assert.doesNotMatch(normalized.source, /\bTAU\b/)
  assert.match(normalized.source, /return 6\.28318530718;/)
})

test('canonical GLSL normalization reports unterminated preprocessor branches with source names', () => {
  assert.throws(
    () => normalizeCanonicalGlsl('#if MODE == 1\nvoid main() {}', { sourceName: 'broken.glsl', runtimeDefines: { MODE: 'int' } }),
    /broken\.glsl: unterminated #if for runtime define MODE/,
  )
})

test('object macros exclude trailing comments before expansion', () => {
  const normalized = normalizeCanonicalGlsl('#define PAIRS 32 // slots per zone\nint n = PAIRS + 1;\n')
  assert.match(normalized.source, /int n = 32 \+ 1;/)
  assert.doesNotMatch(normalized.source, /slots per zone \+ 1/)
})

test('ES3 inferred array constructors and std140 blocks lower to parser-compatible declarations', () => {
  const normalized = normalizeCanonicalGlsl(`
const ivec2 OFFSETS[2] = ivec2[](ivec2(-1), ivec2(1));
layout(std140) uniform RemapUniforms {
  vec4 data[267];
};
`)
  assert.match(normalized.source, /ivec2 OFFSETS\[2\] = ivec2\[2\]\(/)
  assert.match(normalized.source, /uniform vec4 data\[267\];/)
  assert.doesNotMatch(normalized.source, /std140|RemapUniforms/)
})

test('valid GLSL identifiers that collide with the JS transpiler grammar are made safe', () => {
  const normalized = normalizeCanonicalGlsl('vec4 packed = vec4(1.0);\nreturn packed.xy;\n')
  assert.match(normalized.source, /vec4 _packed = vec4/)
  assert.match(normalized.source, /return _packed\.xy/)
})

test('locals named like GLSL builtins do not shadow generated helper calls', () => {
  const normalized = normalizeCanonicalGlsl('float max = max(1.0, 2.0);\nfloat min = min(max, 3.0);\n')
  assert.match(normalized.source, /float _max = max\(1\.0, 2\.0\)/)
  assert.match(normalized.source, /float _min = min\(_max, 3\.0\)/)
})

test('locals that shadow uniforms retain GLSL declaration-point scope', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float before = alpha;
  float alpha = 0.5;
  float after = alpha;
}
`)
  assert.match(normalized.source, /float before = alpha;/)
  assert.match(normalized.source, /float _local_alpha_1 = 0\.5;/)
  assert.match(normalized.source, /float after = _local_alpha_1;/)
})

test('a local shadowing a shadowed uniform in a nested block rebinds to the innermost local', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha = 0.5;
  {
    float alpha = 0.25;
    float use = alpha;
  }
  float after = alpha;
}
`)
  // The inner declaration must be renamed positionally: applying the outer mapping
  // first would either compound the name (`_local__local_alpha_2_1`, not a valid
  // GLSL identifier) or leave `use` bound to the outer local.
  assert.doesNotMatch(normalized.source, /_local__local/)
  assert.match(normalized.source, /float _local_alpha_1 = 0\.5;/)
  assert.match(normalized.source, /float _local_alpha_2 = 0\.25;/)
  assert.match(normalized.source, /float use = _local_alpha_2;/)
  assert.match(normalized.source, /float after = _local_alpha_1;/)
})

test('a self-referencing shadow initializer still reads the shadowed binding', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha = alpha * 2.0;
  float after = alpha;
}
`)
  // GLSL binds the initializer to the outer uniform; only the declarator and later
  // references take the local name.
  assert.match(normalized.source, /float _local_alpha_1 = alpha \* 2\.0;/)
  assert.doesNotMatch(normalized.source, /_local_alpha_1 = _local_alpha_1/)
  assert.match(normalized.source, /float after = _local_alpha_1;/)
})

test('a nested self-referencing shadow initializer reads the outer local', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha = 0.5;
  {
    float alpha = alpha * 2.0;
    float use = alpha;
  }
}
`)
  assert.doesNotMatch(normalized.source, /_local__local/)
  assert.match(normalized.source, /float _local_alpha_1 = 0\.5;/)
  assert.match(normalized.source, /float _local_alpha_2 = _local_alpha_1 \* 2\.0;/)
  assert.match(normalized.source, /float use = _local_alpha_2;/)
})

test('a swizzle self-referencing shadow keeps the uniform in its initializer', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform vec4 col;
void main() {
  vec4 col = col.xyzw;
  vec4 after = col;
}
`)
  assert.match(normalized.source, /vec4 _local_col_1 = col\.xyzw;/)
  assert.match(normalized.source, /vec4 after = _local_col_1;/)
})

test('a use preceding a same-line shadowing declaration keeps the shadowed binding', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float t = alpha; float alpha = 2.0; float u = alpha;
}
`)
  // Only tokens after the declarator may bind to the new local; a whole-line
  // rewrite would also send `t` to `_local_alpha_1`, which is undeclared there.
  assert.match(normalized.source, /float t = alpha; float _local_alpha_1 = 2\.0; float u = _local_alpha_1;/)
})

test('a block closed on the declaration line does not capture later same-line uses', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  { float alpha = 2.0; } float after = alpha;
}
`)
  // `after` is outside the block, so it still reads the uniform: renaming must
  // end at the closing brace's offset, not at the end of the line.
  assert.match(normalized.source, /\{ float _local_alpha_1 = 2\.0; \} float after = alpha;/)
})

test('a use before a same-line nested declaration keeps the outer local', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha = 1.0;
  { float use = alpha; float alpha = 2.0; }
}
`)
  assert.doesNotMatch(normalized.source, /_local__local/)
  assert.match(normalized.source, /float _local_alpha_1 = 1\.0;/)
  assert.match(normalized.source, /\{ float use = _local_alpha_1; float _local_alpha_2 = 2\.0; \}/)
})

test('three nested shadows each bind to the innermost live declaration', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha = 1.0;
  { float alpha = 2.0;
    { float alpha = 3.0; float u = alpha; }
    float v = alpha; }
  float w = alpha;
}
`)
  assert.doesNotMatch(normalized.source, /_local__local/)
  assert.match(normalized.source, /{ float _local_alpha_3 = 3\.0; float u = _local_alpha_3; }/)
  assert.match(normalized.source, /float v = _local_alpha_2; \}/)
  assert.match(normalized.source, /float w = _local_alpha_1;/)
})

test('shadow renames skip identifiers inside same-line comments', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  /* float alpha = 9.0; */ float t = alpha; // alpha stays external
}
`)
  assert.match(normalized.source, /\/\* float alpha = 9\.0; \*\/ float t = alpha;/)
  assert.match(normalized.source, /\/\/ alpha stays external/)
})

test('a call argument comma does not end a shadow initializer', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha = max(1.0, alpha);
  float after = alpha;
}
`)
  // Commas at paren depth 0 split declarators; commas inside a call are argument
  // separators and leave the declarator unresolved, so the argument keeps reading
  // the outer uniform instead of the not-yet-initialized local.
  assert.match(normalized.source, /float _local_alpha_1 = max\(1\.0, alpha\);/)
  assert.match(normalized.source, /float after = _local_alpha_1;/)
})

test('a multi-line shadow initializer keeps reading the outer binding', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha =
    alpha * 2.0;
  float after = alpha;
}
`)
  // The pending declarator must survive the newline; committing per line would
  // rewrite the continuation to the local, which is uninitialized at that point.
  assert.match(normalized.source, /float _local_alpha_1 =\n    alpha \* 2\.0;/)
  assert.match(normalized.source, /float after = _local_alpha_1;/)
})

test('a second declarator on the same statement binds to the first local', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha = max(1.0, alpha), beta = alpha;
  float after = alpha;
}
`)
  // `beta`'s initializer follows the first declarator's `,` at depth 0, where the
  // new local is already in scope. A stale pending entry left the outer uniform here.
  assert.match(normalized.source, /float _local_alpha_1 = max\(1\.0, alpha\), beta = _local_alpha_1;/)
  assert.match(normalized.source, /float after = _local_alpha_1;/)
})

test('a swizzle member separated by whitespace is not renamed', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform vec4 col;
void main() {
  vec4 col = col .xyzw;
  vec4 after = col;
}
`)
  assert.match(normalized.source, /vec4 _local_col_1 = col \.xyzw;/)
  assert.match(normalized.source, /vec4 after = _local_col_1;/)
})

test('scalar float casts lower without producing transpiler NaN literals', () => {
  const normalized = normalizeCanonicalGlsl(`
int x0 = 3;
uint channel = 7u;
float fx = float(x0);
float offset = float(channel) * 2.0;
`)
  assert.match(normalized.source, /float fx = \(x0\);/)
  assert.match(normalized.source, /float offset = \(channel\) \* 2\.0;/)
})

test('unsigned scalar products lower to exact uint32 multiplication helpers', () => {
  const normalized = normalizeCanonicalGlsl('uint bits = floatBitsToUint(1.0);\nuint mixed = bits * 374761393u;\n')
  assert.match(normalized.source, /cpu_umul\(bits, 374761393\)/)
})

test('an assignment to a uniform at column 0 is not a declarator', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  alpha = 1.0;
  float t = alpha;
}
`)
  // A line-anchored type head made `alpha = 1.0;` look like a declaration, so the
  // following line read a local that was never declared.
  assert.match(normalized.source, /\n  alpha = 1\.0;\n/)
  assert.match(normalized.source, /float t = alpha;/)
  assert.doesNotMatch(normalized.source, /_local_alpha/)
})

test('a wrapped expression continuation is not a declarator', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float t = alpha +
alpha * 2.0;
}
`)
  assert.match(normalized.source, /float t = alpha \+\nalpha \* 2\.0;/)
  assert.doesNotMatch(normalized.source, /_local_alpha/)
})

test('a shadow declared after a qualifier, comment, label, or else is renamed', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  highp float alpha = 1.0;
  float a = alpha;
  /* keep */ float alpha = 0.5;
  float b = alpha;
  switch (1) { case 0: float alpha = 0.25; }
  if (a > 0.0) {} else float alpha = 2.0;
  float c = alpha;
}
`)
  assert.match(normalized.source, /highp float _local_alpha_1 = 1\.0;/)
  assert.match(normalized.source, /float a = _local_alpha_1;/)
  assert.match(normalized.source, /\/\* keep \*\/ float _local_alpha_2 = 0\.5;/)
  assert.match(normalized.source, /float b = _local_alpha_2;/)
  assert.match(normalized.source, /case 0: float _local_alpha_3 = 0\.25;/)
  assert.match(normalized.source, /else float _local_alpha_4 = 2\.0;/)
  // The else body is one unbraced statement, so its declarator is out of scope
  // here: `c` must read the last declaration still live, `_local_alpha_2`.
  assert.match(normalized.source, /float c = _local_alpha_2;/)
})

test('a for-init shadow ends with the loop statement', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (float alpha = 0.0; alpha < 1.0; alpha += 0.1) { float t = alpha; }
  float after = alpha;
}
`)
  // The loop's declarator is out of scope after the statement, so `after` still
  // reads the uniform; brace-only pruning leaked the local past the loop.
  assert.match(normalized.source, /for \(float _local_alpha_1 = 0\.0; _local_alpha_1 < 1\.0; _local_alpha_1 \+= 0\.1\) \{ float t = _local_alpha_1; \}/)
  assert.match(normalized.source, /float after = alpha;/)
})

test('a struct member that shares a uniform name is not renamed', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
struct S { float alpha; };
void main() {
  float t = alpha;
}
`)
  // A field is not a local: renaming it changes the struct's layout while the
  // following use keeps reading the uniform.
  assert.match(normalized.source, /struct S \{ float alpha; \};/)
  assert.match(normalized.source, /float t = alpha;/)
  assert.doesNotMatch(normalized.source, /_local_alpha/)
})

test('a struct tag without a body does not turn the next block into a field list', () => {
  // `struct S;`, `struct S g;`, and `struct S *p;` end at their `;`: the tag is
  // not followed by its body. Treating the next `{` as a field list made
  // `void main() {` a struct body and suppressed every shadow rename in it.
  for (const prelude of ['struct S;', 'struct S g;', 'struct S *p;', 'struct S a, b;']) {
    const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
${prelude}
void main() {
  float alpha = 1.0;
  float t = alpha;
}
`)
    assert.match(normalized.source, new RegExp(prelude.replace(/[*]/g, '\\*')), `${prelude} is preserved`)
    assert.match(normalized.source, /float _local_alpha_1 = 1\.0;/, `${prelude} keeps the shadow renamed`)
    assert.match(normalized.source, /float t = _local_alpha_1;/, `${prelude} rebinds the use`)
  }
})

test('a struct body still shields its fields from shadow renaming', () => {
  // The tag cancels only on a real body terminator, so the field list keeps a
  // field named like the uniform while a later local of that name is renamed.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
struct S { float alpha; } s;
void main() {
  struct T { float alpha; };
  float alpha = 2.0;
  float t = alpha;
  float u = s.alpha;
}
`)
  assert.match(normalized.source, /struct S \{ float alpha; \} s;/)
  assert.match(normalized.source, /struct T \{ float alpha; \};/)
  assert.match(normalized.source, /float _local_alpha_1 = 2\.0;/)
  assert.match(normalized.source, /float t = _local_alpha_1;/)
  assert.match(normalized.source, /float u = s\.alpha;/)
})

test('a braced for body binds its first declaration before the statement ends', () => {
  // A body declarator commits at its own `;`, not at the loop's pop: committing
  // late left `float t = alpha;` reading the uniform on the same line.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (int i = 0; i < 4; i++) { float alpha = 1.0; float t = alpha; }
  float u = alpha;
}
`)
  assert.match(normalized.source, /for \(int i = 0; i < 4; i\+\+\) \{ float _local_alpha_1 = 1\.0; float t = _local_alpha_1; \}/)
  assert.match(normalized.source, /float u = alpha;/)
})

test('an unbraced for body declaration does not leak past the loop', () => {
  // Without a brace the loop's artificial scope is the only owner of the body
  // declarator, so it must exist before the body's `;` pop.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (int i = 0; i < 4; i++) float alpha = 1.0;
  float t = alpha;
}
`)
  assert.match(normalized.source, /for \(int i = 0; i < 4; i\+\+\) float _local_alpha_1 = 1\.0;/)
  assert.match(normalized.source, /float t = alpha;/)
})

test('a multi-line for-init shadow keeps binding inside its body', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (float alpha = 0.0;
       alpha < 1.0; alpha += 0.1) {
    float t = alpha;
  }
  float u = alpha;
}
`)
  assert.match(normalized.source, /for \(float _local_alpha_1 = 0\.0;/)
  assert.match(normalized.source, /_local_alpha_1 < 1\.0; _local_alpha_1 \+= 0\.1\) \{/)
  assert.match(normalized.source, /float t = _local_alpha_1;/)
  assert.match(normalized.source, /float u = alpha;/)
})

test('a struct-typed parameter or return does not turn the function body into a field list', () => {
  // Only whitespace may sit between a struct tag and its field list. In
  // `void f(struct S a)` the tag was followed by the parameter's type and name,
  // yet the tag stayed pending, so the function's `{` opened a field-list scope
  // that suppressed every shadow rename in the body — the local silently
  // redeclared the uniform instead of becoming a distinct local.
  const cases = [
    ['struct S { float alpha; };\nvoid f(struct S a) {', 'a struct-typed parameter'],
    ['void f(struct S) {', 'a bare tag parameter'],
    ['struct S { float alpha; };\nstruct S f() {', 'a struct-typed return'],
  ]
  for (const [head, label] of cases) {
    const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
${head}
  float alpha = 1.0;
  float u = alpha;
}
`)
    assert.match(normalized.source, /float _local_alpha_1 = 1\.0;/, `${label} keeps the shadow renamed`)
    assert.match(normalized.source, /float u = _local_alpha_1;/, `${label} rebinds the use`)
  }
})

test('a named struct declarator still shields a field that shares a uniform name', () => {
  // Closing the field list re-arms the tag, so the declarator after it is a
  // declaration (`struct S { ... } alpha;`), and the field inside stays a field.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
struct S { float alpha; } alpha;
void main() {
  float t = alpha;
}
`)
  assert.match(normalized.source, /struct S \{ float alpha; \} alpha;/)
  assert.match(normalized.source, /float t = alpha;/)
  assert.doesNotMatch(normalized.source, /_local_alpha/)
})

test('a later declarator in the same statement is renamed too', () => {
  // The statement's type governs every declarator in its list: leaving the
  // second one unrenamed made it a redeclaration of the uniform's name.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float x = 0.0, alpha = 2.0;
  alpha += 0.5;
  float t = alpha;
}
`)
  assert.match(normalized.source, /float x = 0\.0, _local_alpha_1 = 2\.0;/)
  assert.match(normalized.source, /_local_alpha_1 \+= 0\.5;/)
  assert.match(normalized.source, /float t = _local_alpha_1;/)
})

test('a later declarator in a for-init list is renamed and ends with the loop', () => {
  // The init declarator list sits one paren level inside the head's `(`, where a
  // comma is still a declarator separator rather than an argument comma.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (int i = 0, alpha = 1; i < 2; i++) { float t = alpha; }
  float u = alpha;
}
`)
  assert.match(normalized.source, /for \(int i = 0, _local_alpha_1 = 1; i < 2; i\+\+\) \{ float t = _local_alpha_1; \}/)
  assert.match(normalized.source, /float u = alpha;/)
})

test('a braced for body keeps its shadow after the first statement ends', () => {
  // The `;` that ends the loop is the unbraced body's; inside a braced body it
  // only ends a statement. Popping the loop scope there left every statement
  // after the body's first `;` reading the uniform while the header read the
  // local.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (float alpha = 0.0; alpha < 1.0; alpha += 0.1) {
    float k = 0.0;
    alpha += 1.0;
    float t = alpha;
  }
  float u = alpha;
}
`)
  assert.match(normalized.source, /for \(float _local_alpha_1 = 0\.0; _local_alpha_1 < 1\.0; _local_alpha_1 \+= 0\.1\) \{/)
  assert.match(normalized.source, /^    _local_alpha_1 \+= 1\.0;$/m)
  assert.match(normalized.source, /float t = _local_alpha_1;/)
  assert.match(normalized.source, /float u = alpha;/)
})

test('a braced for body with no statement ends with the loop', () => {
  // `bodyDepth` is the depth inside the body, so the body's `}` closes at
  // `bodyDepth - 1`. Comparing the two kept the loop's artificial scope live
  // past a body that declares nothing (`{ // nothing }`).
  for (const body of ['{ // nothing\n  }', '{ float k = 0.0; }']) {
    const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (float alpha = 0.0; alpha < 1.0; alpha += 0.1) ${body}
  float u = alpha;
}
`)
    assert.match(normalized.source, /for \(float _local_alpha_1 = 0\.0; _local_alpha_1 < 1\.0; _local_alpha_1 \+= 0\.1\) \{/)
    assert.match(normalized.source, /float u = alpha;/, `${body} does not leak past the loop`)
  }
})

test('an unbraced if, while, or else body declaration does not leak past the statement', () => {
  // GLSL scopes a declaration to the block that holds it; an unbraced body is not
  // a block, so `if (c) float alpha = 1.0;` cannot declare `alpha` afterwards.
  // Keeping the mapping renamed the next statement's use to a variable that is
  // out of scope there, so the shader referenced an undeclared local.
  const bodies = [
    ['if (true) float alpha = 1.0;', 'if'],
    ['while (false) float alpha = 1.0;', 'while'],
    ['if (true) {} else float alpha = 1.0;', 'else'],
    ['do float alpha = 1.0; while (false);', 'do'],
  ]
  for (const [statement, label] of bodies) {
    const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  ${statement}
  float u = alpha;
}
`)
    assert.match(normalized.source, /float _local_alpha_1 = 1\.0;/, `${label} body still renames the declarator`)
    assert.match(normalized.source, /float u = alpha;/, `${label} body does not leak past the statement`)
  }
})

test('a braced if body keeps its shadow for every statement in the block', () => {
  // The unbraced-body close must not fire at a `;` inside a brace body: there the
  // scope belongs to the block and lasts until its `}`.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  if (true) {
    float alpha = 1.0;
    float t = alpha;
  }
  float u = alpha;
}
`)
  assert.match(normalized.source, /float _local_alpha_1 = 1\.0;/)
  assert.match(normalized.source, /float t = _local_alpha_1;/)
  assert.match(normalized.source, /float u = alpha;/)
})

test('a loop whose unbraced body is another loop ends both scopes at the body statement', () => {
  // The outer body never gets a `{`, so the inner loop's `{` must not be mistaken
  // for the outer body's: doing so left the outer artificial scope live after the
  // loop and renamed the following use to a variable declared only in the header.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (int i = 0; i < 2; i++) for (int j = 0; j < 2; j++) { float v = alpha; }
  float u = alpha;
}
`)
  assert.match(normalized.source, /float v = alpha;/)
  assert.match(normalized.source, /float u = alpha;/)
})

test('an outer for-init shadow ends with a nested unbraced inner loop', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  for (float alpha = 0.0; alpha < 2.0; alpha += 1.0) for (int j = 0; j < 2; j++) { float v = alpha; }
  float u = alpha;
}
`)
  assert.match(normalized.source, /for \(float _local_alpha_1 = 0\.0;/)
  assert.match(normalized.source, /float v = _local_alpha_1;/)
  assert.match(normalized.source, /float u = alpha;/)
})

test('a precision-qualified or multi-declarator uniform still shadows a local', () => {
  // The name of a uniform was read as the token right after the type, so a
  // precision qualifier (`uniform highp float alpha;`) or a declarator list
  // (`uniform float a, alpha;`) never entered the uniform set. A local
  // redeclaring that name was then left untouched — the silently conflicting
  // declaration the whole renaming pass exists to prevent.
  const uniforms = [
    'uniform highp float alpha;',
    'uniform mediump vec3 alpha;',
    'uniform lowp int alpha;',
    'layout(location = 0) uniform highp float alpha;',
    'uniform float a, alpha;',
    'uniform float arr[4], alpha;',
  ]
  for (const declaration of uniforms) {
    const normalized = normalizeCanonicalGlsl(`
${declaration}
void main() {
  float alpha = 1.0;
  float t = alpha;
}
`)
    assert.match(normalized.source, /float _local_alpha_1 = 1\.0;/, `${declaration} renames the local`)
    assert.match(normalized.source, /float t = _local_alpha_1;/, `${declaration} rebinds the use`)
  }
})

test('a uniform-block field is not a shadowable uniform', () => {
  // `uniform Block { float alpha; } b;` declares a block instance, not a
  // uniform named `alpha`: the `{` must disqualify the match so the field is
  // not treated as a uniform a local could shadow.
  const normalized = normalizeCanonicalGlsl(`
uniform Block { float alpha; } b;
void main() {
  float alpha = 1.0;
}
`)
  assert.match(normalized.source, /float alpha = 1\.0;/)
  assert.doesNotMatch(normalized.source, /_local_alpha/)
})

test('a shadow initializer never reads a later declarator of its own list', () => {
  // `float alpha = 1.0, beta = alpha;` binds `beta` to the new local, while the
  // first declarator's own initializer still reads the uniform. Reading the
  // second one positionally would rebind a use that GLSL resolves to the local.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float alpha = alpha, beta = alpha;
  float t = alpha;
}
`)
  assert.match(normalized.source, /float _local_alpha_1 = alpha, beta = _local_alpha_1;/)
  assert.match(normalized.source, /float t = _local_alpha_1;/)
})

test('a declarator after a struct field list is renamed', () => {
  // `struct S { int a; } alpha;` declares `alpha`, but the tag-ready flag was
  // armed at the field list's opening brace and cleared there before any
  // declarator read it, so this one redeclared the uniform unrenamed. The flag
  // belongs to the closing brace, and the declarator it introduces is renamed
  // in place rather than only marking the *next* name.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  struct S { int a; } alpha;
  alpha = 1.0;
}
`)
  assert.match(normalized.source, /struct S \{ int a; \} _local_alpha_1;/)
  assert.match(normalized.source, /_local_alpha_1 = 1\.0;/)
  // A field list's own fields stay fields: only the declarator after it is a name.
  assert.match(normalizeCanonicalGlsl(`
uniform float alpha;
struct S { float alpha; } s;
`).source, /struct S \{ float alpha; \} s;/)
})

test('a comma after a struct field list keeps naming declarators', () => {
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  struct S { int a; } alpha, beta;
}
`)
  assert.match(normalized.source, /struct S \{ int a; \} _local_alpha_1, beta;/)
})

test('a brace initializer is a value, not a block', () => {
  // Reading `= {` as a block made the initializer's comma a declarator
  // separator, so a *use* of the uniform inside the value was rewritten to a
  // name nothing declares (`float v[2] = {_local_alpha_1, 1.0}` with no local).
  const useOnly = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float v[2] = {alpha, 1.0};
}
`)
  assert.match(useOnly.source, /float v\[2\] = \{alpha, 1\.0\};/)
  assert.doesNotMatch(useOnly.source, /_local_alpha/)
  // The declarator list still continues after a value closes, so a later
  // declarator is renamed and the statement's type survives the `}`.
  const list = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float v[2] = {1.0, 2.0}, alpha = 3.0;
  float t = alpha;
}
`)
  assert.match(list.source, /float v\[2\] = \{1\.0, 2\.0\}, _local_alpha_1 = 3\.0;/)
  assert.match(list.source, /float t = _local_alpha_1;/)
  // A nested value re-opens the same way, and a shadow's own initializer still
  // reads the uniform on its right-hand side.
  const nested = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  float m[2][2] = {{1.0, 2.0}, {3.0, 4.0}}, alpha = 5.0;
  float alpha2 = alpha;
}
`)
  assert.match(nested.source, /float m\[2\]\[2\] = \{\{1\.0, 2\.0\}, \{3\.0, 4\.0\}\}, _local_alpha_1 = 5\.0;/)
  assert.match(nested.source, /float alpha2 = _local_alpha_1;/)
})

test('an assignment after a block opens is not read as a declarator', () => {
  // `declType` survived the `{` that opened the function body, so the `void` of
  // `void main()` was still the statement's type when the body's own top-level
  // `,` arrived. That comma then looked like a declarator separator and the
  // assignment target was renamed to `_local_alpha_1`, an identifier nothing
  // declares. A block starts a fresh statement list, so the type must not carry.
  const assign = normalizeCanonicalGlsl(`
uniform float alpha;
void main() { doThing(1.0), alpha = 2.0; }
`)
  assert.match(assign.source, /doThing\(1\.0\), alpha = 2\.0;/)
  assert.doesNotMatch(assign.source, /_local_alpha/)
  // Same for a comma-expression use and for a nested block.
  const use = normalizeCanonicalGlsl(`
uniform float alpha;
void main() { foo(), alpha; }
`)
  assert.doesNotMatch(use.source, /_local_alpha/)
  const nestedBlock = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  { doThing(1.0), alpha = 2.0; }
}
`)
  assert.doesNotMatch(nestedBlock.source, /_local_alpha/)
  // Clearing the type at the brace must not disable renaming inside the block.
  const shadow = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
  { }
  float alpha = 1.0;
  float u = alpha;
}
`)
  assert.match(shadow.source, /float _local_alpha_1 = 1\.0;/)
  assert.match(shadow.source, /float u = _local_alpha_1;/)
})

test('a shadow inside a preprocessor branch renames its uses without a phantom if head', () => {
  // `#if defined(FOO)` used to be tokenized as code: `if` pushed a statement head whose
  // head paren was the phantom `(`, the `)` of `defined(FOO)` marked the head after-head,
  // and the declarator's `;` then closed that unbraced body and dropped the scope the
  // mapping was committed to. The declaration was still rewritten, so every later use
  // read a name nothing declared — a compile error rather than the harmless old output.
  const directiveForms = ['#if defined(FOO)', '#ifdef FOO', '#if !defined(FOO) && defined(BAR)', '#if (1)']
  for (const directive of directiveForms) {
    const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
${directive}
  float alpha = 1.0;
  float inside = alpha;
#endif
  float after = alpha;
}
`)
    // GLSL's preprocessor adds no scope: the branch body joins the enclosing block, so
    // the local stays visible after `#endif` and both uses bind to the renamed local.
    // The directive itself passes through untouched; only the scope bookkeeping changed.
    assert.ok(normalized.source.split('\n').includes(directive))
    assert.match(normalized.source, /float _local_alpha_1 = 1\.0;/)
    assert.match(normalized.source, /float inside = _local_alpha_1;/)
    assert.match(normalized.source, /float after = _local_alpha_1;/)
  }
  // An `#else` branch shadows the same way, and a later `#endif` does not release it.
  const elseBranch = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
#if defined(FOO)
  float other = 0.0;
#else
  float alpha = 1.0;
#endif
  float use = alpha;
}
`)
  assert.match(elseBranch.source, /float _local_alpha_1 = 1\.0;/)
  assert.match(elseBranch.source, /float use = _local_alpha_1;/)
  // Nested conditionals leave the head stack and paren depth balanced.
  const nested = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
#if A
#if B
  float alpha = 1.0;
#endif
  float use = alpha;
#endif
  float after = alpha;
}
`)
  assert.match(nested.source, /float _local_alpha_1 = 1\.0;/)
  assert.match(nested.source, /float use = _local_alpha_1;/)
  assert.match(nested.source, /float after = _local_alpha_1;/)
  // A macro body's parentheses and commas are not code tokens either.
  const macro = normalizeCanonicalGlsl(`
uniform float alpha;
#define APPLY(a, b) max(a, b)
void main() {
  float alpha = APPLY(1.0, 2.0);
  float use = alpha;
}
`)
  assert.match(macro.source, /float _local_alpha_1 = APPLY\(1\.0, 2\.0\);/)
  assert.match(macro.source, /float use = _local_alpha_1;/)
})

test('a lowered runtime branch keeps the shadow inside its generated block', () => {
  // A runtime define re-emits `if (MODE == 1) { ... }`, so the branch really is a block:
  // the local must not bind past the generated closing brace.
  const normalized = normalizeCanonicalGlsl(`
uniform float alpha;
void main() {
#if MODE == 1
  float alpha = 1.0;
  float inside = alpha;
#endif
  float after = alpha;
}
`, { runtimeDefines: { MODE: 'int' } })
  assert.match(normalized.source, /if \(MODE == 1\) \{/)
  assert.match(normalized.source, /float _local_alpha_1 = 1\.0;/)
  assert.match(normalized.source, /float inside = _local_alpha_1;/)
  assert.match(normalized.source, /float after = alpha;/)
})

// A numeric literal's letters are part of the number, not names. Reading them as
// identifiers rewrote `2.5f` into `2.5_local_f_1` whenever a local shadowed a
// uniform called `f`, and the same for an exponent whose text matched `e3`/`e5`/`e`
// — output that is not a number in any GLSL dialect.
test('a float suffix or exponent letter is never renamed as a shadowed uniform', () => {
  const source = (uniform, lines) => normalizeCanonicalGlsl(`
uniform float ${uniform};
void main() {
  float ${uniform} = 1.0;
${lines.map((line) => `  float ${line};`).join('\n')}
}
`).source
  const literalLines = (normalized) => normalized.split('\n').filter((line) => /^\s+float [a-z] = /.test(line)).map((line) => line.trim())
  // `f` is a plausible uniform name ("frequency"); the suffix is the defect's clearest shape.
  assert.deepEqual(literalLines(source('f', ['a = 2.5f', 'b = -1.0f', 'c = f'])), [
    'float a = 2.5f;', 'float b = -1.0f;', 'float c = _local_f_1;',
  ])
  // A uniform whose own name spells an exponent (`e3`) or its `e` matched `1.0e3`, `1e5`, `.5e3`.
  assert.deepEqual(literalLines(source('e3', ['a = 1.0e3', 'b = .5e3', 'c = 1e3'])), [
    'float a = 1.0e3;', 'float b = .5e3;', 'float c = 1e3;',
  ])
  assert.deepEqual(literalLines(source('e5', ['a = 1e5', 'b = 1024u', 'c = e5'])), [
    // `normalizeUnsigned` strips the `u` suffix before this pass, so 1024u arrives as 1024.
    'float a = 1e5;', 'float b = 1024;', 'float c = _local_e5_1;',
  ])
  // The sign of an exponent is literal text too: `1.0e-5` must keep its `-5`.
  assert.deepEqual(literalLines(source('e', ['a = 1.0e-5', 'b = 1.0E+5', 'c = 0x1f', 'd = e'])), [
    'float a = 1.0e-5;', 'float b = 1.0E+5;', 'float c = 0x1f;', 'float d = _local_e_1;',
  ])
})

test('a single-letter shadow still renames its uses on both sides of the declaration', () => {
  // Guards the literal rule from over-reach: `f` is a name when it is not part of a number.
  const normalized = normalizeCanonicalGlsl(`
uniform float f;
void main() {
  float f = 2.5f;
  float g = f * 1.0e3;
  float h = 0.5f;
}
`).source
  assert.match(normalized, /float _local_f_1 = 2\.5f;/)
  assert.match(normalized, /float g = _local_f_1 \* 1\.0e3;/)
  assert.match(normalized, /float h = 0\.5f;/)
})
