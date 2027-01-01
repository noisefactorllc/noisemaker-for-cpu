// Pure-CPU, deterministic guards for src/csl/codegen.js: prototype-inherited
// uniform names, uniform declaration order, non-finite numeric literals, and
// located compile errors.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileCsl } from '../src/csl/compiler.js'
import { generateKernelSource } from '../src/csl/codegen.js'
import { parseCsl } from '../src/csl/parser.js'
import { checkCsl } from '../src/csl/types.js'
import { CslError } from '../src/csl/error.js'

function context(uniforms = {}, textures = {}) {
  return {
    uv: new Float32Array([0.25, 0.75]),
    fragCoord: new Float32Array([0.5, 0.5]),
    resolution: new Float32Array([4, 4]),
    time: 0,
    seed: 1,
    uniforms,
    textures,
  }
}

function render(source, uniforms = {}) {
  const out = new Float32Array(4)
  compileCsl(source).runPixel(context(uniforms), out)
  return [...out]
}

const uniformSource = (name) => `
  uniform float ${name} = 0.75;
  vec4 main() { return vec4(${name}, 0.0, 0.0, 1.0); }
`

// Uniform reads are emitted as an own-property test. `x === undefined` also
// matched Object.prototype members ("toString", "constructor"), leaking a
// function into the kernel instead of the declared default.
test('uniform reads use an own-property test, not a bare undefined check', () => {
  const generated = compileCsl(uniformSource('amount')).generatedSource
  assert.match(generated, /Object\.hasOwn\(\$uniforms, "amount"\) && \$uniforms\["amount"\] !== undefined \? \$uniforms\["amount"\] : Math\.fround\(0\.75\)/)
  assert.doesNotMatch(generated, /\$uniforms\["amount"\] === undefined/)
})

// Inherited names can never be bound: `__proto__` silently resolved to the
// declared default and a sampler2D name reached the runtime as a non-surface.
test('uniform names inherited from Object.prototype are rejected with a located CslError', () => {
  for (const name of ['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__']) {
    assert.throws(
      () => compileCsl(uniformSource(name)),
      (error) => error instanceof CslError && /is reserved/.test(error.message) && error.line === 2,
      `uniform ${name}`,
    )
  }
  assert.throws(
    () => compileCsl('uniform sampler2D toString;\nvec4 main() { return texture(toString, uv); }'),
    (error) => error instanceof CslError && /is reserved/.test(error.message),
  )
})

test('own uniform values still win, including zero, and explicit undefined falls back', () => {
  const source = uniformSource('amount')
  assert.deepEqual(render(source, { amount: 0.5 }), [0.5, 0, 0, 1])
  assert.deepEqual(render(source, { amount: 0 }), [0, 0, 0, 1])
  assert.deepEqual(render(source, { amount: undefined }), [0.75, 0, 0, 1])
  assert.deepEqual(render(source), [0.75, 0, 0, 1])
  // A caller-supplied inherited property on an ordinary name is never read.
  const inherited = { __proto__: { amount: 0.5 } }
  assert.equal(Object.hasOwn(inherited, 'amount'), false)
  assert.deepEqual(render(source, inherited), [0.75, 0, 0, 1])
})

// Global defaults are inlined into their own declaration, so a default may only
// read globals declared above it. A self-reference used to emit a `const` read
// inside its own temporal dead zone (ReferenceError at render time), a forward
// reference emitted an unbound name that evaluated to zero, and a constant that
// read a later global slipped through as a raw ReferenceError. All three are now
// a located diagnostic; a global declared earlier is legal and keeps working.
test('global initializers may not depend on themselves or a later global', () => {
  for (const [source, line] of [
    ['uniform float a = a;\nvec4 main() { return vec4(a, 0.0, 0.0, 1.0); }', 1],
    ['uniform float a = b;\nuniform float b = 0.5;\nvec4 main() { return vec4(a, 0.0, 0.0, 1.0); }', 1],
    ['uniform float a = k;\nconst float k = 2.0;\nvec4 main() { return vec4(a, 0.0, 0.0, 1.0); }', 1],
    ['const float j = k;\nconst float k = 2.0;\nvec4 main() { return vec4(j, 0.0, 0.0, 1.0); }', 1],
    ['float getv() { return base; }\nconst float scaled = getv();\nconst float base = 3.0;\nvec4 main() { return vec4(scaled, 0.0, 0.0, 1.0); }', 2],
  ]) {
    assert.throws(
      () => compileCsl(source),
      (error) => error instanceof CslError && /initialized|Cannot initialize|forward reference/.test(error.message) && error.line === line,
      source.split('\n')[0],
    )
  }
  // A reference to an earlier uniform keeps working and stays override-aware.
  const chained = 'uniform float a = 0.5;\nuniform float b = a;\nvec4 main() { return vec4(b, 0.0, 0.0, 1.0); }'
  assert.deepEqual(render(chained), [0.5, 0, 0, 1])
  assert.deepEqual(render(chained, { a: 0.25 }), [0.25, 0, 0, 1])
  assert.deepEqual(render(chained, { b: 0.125 }), [0.125, 0, 0, 1])
  // A constant declared above a uniform is a legal default for it.
  const ordered = 'const float base = 3.0;\nuniform float amt = base * 2.0;\nvec4 main() { return vec4(amt, 0.0, 0.0, 1.0); }'
  assert.deepEqual(render(ordered), [6, 0, 0, 1])
  assert.deepEqual(render(ordered, { amt: 7 }), [7, 0, 0, 1])
})

// JSON.stringify renders Infinity as null, so an overflowing literal used to be
// emitted as Math.fround(null): the kernel read back 0 instead of failing. The
// parser rejects a literal past the finite double range and codegen rejects a
// non-finite resolved value, so accept either located message.
function isNonFiniteLiteralError(error) {
  return error instanceof CslError && /is not finite|is out of range/.test(error.message) && Number.isInteger(error.line)
}

test('non-finite numeric literals are rejected at compile time with a CslError', () => {
  for (const literal of ['1e999', '-1e999', '1e400']) {
    assert.throws(
      () => compileCsl(`vec4 main() { return vec4(${literal}, 0.0, 0.0, 1.0); }`),
      isNonFiniteLiteralError,
      `literal ${literal}`,
    )
  }
  assert.throws(
    () => compileCsl('uniform float u = 1e999;\nvec4 main() { return vec4(u, 0.0, 0.0, 1.0); }'),
    isNonFiniteLiteralError,
  )
  // Finite literals still compile, including one that only overflows float32.
  assert.deepEqual(render('vec4 main() { return vec4(1e39, 0.5, 0.0, 1.0); }'), [Infinity, 0.5, 0, 1])
  assert.deepEqual(render('vec4 main() { return vec4(1.5, 0.5, 0.0, 1.0); }'), [1.5, 0.5, 0, 1])
  // Negative zero must survive the float32 round trip unchanged.
  assert.equal(Object.is(render('vec4 main() { return vec4(-0.0, 0.0, 0.0, 1.0); }')[0], -0), true)
})

// Codegen is also called directly, so it must reject a name it cannot resolve
// instead of interpolating `null` into the kernel (which evaluated to zero).
test('codegen rejects an identifier it cannot resolve', () => {
  const ast = checkCsl(parseCsl('vec4 main() { return vec4(1.0); }'))
  ast.functions[0].body.statements[0].argument = {
    kind: 'Identifier',
    name: 'ghost',
    loc: { line: 7, column: 3 },
  }
  assert.throws(
    () => generateKernelSource(ast),
    (error) => error instanceof CslError && /Unknown identifier "ghost"/.test(error.message) && error.line === 7,
  )
})

// `++`/`--` can only be emitted on a bare identifier; a component target used
// to escape as an unlocated codegen Error instead of a compiler diagnostic.
test('incrementing a vector component is a located CslError', () => {
  for (const target of ['v.x++', 'v[0]--']) {
    assert.throws(
      () => compileCsl(`vec4 main(){ vec4 v = vec4(0.0); ${target}; return v; }`),
      (error) => error instanceof CslError && /not a vector component/.test(error.message) && error.line === 1,
      target,
    )
  }
  // Whole-vector and component compound assignment stay supported.
  assert.deepEqual(render('vec4 main(){ vec4 v = vec4(0.0); v.x += 1.0; return v; }'), [1, 0, 0, 0])
  assert.deepEqual(render('vec4 main(){ int i = 1; i++; return vec4(float(i), 0.0, 0.0, 0.0); }'), [2, 0, 0, 0])
})

test('an unresolvable identifier is a located CslError', () => {
  assert.throws(
    () => compileCsl('vec4 main() { return vec4(missingName, 0.0, 0.0, 1.0); }'),
    (error) => error instanceof CslError && /missingName/.test(error.message) && error.line === 1,
  )
})
