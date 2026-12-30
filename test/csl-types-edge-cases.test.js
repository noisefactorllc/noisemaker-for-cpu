// Guards for src/csl/types.js: builtin names must be looked up as own
// properties, a compound assignment may not quietly narrow an int target, and
// textureSize's optional level argument must be an int.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileCsl } from '../src/csl/compiler.js'
import { parseCsl } from '../src/csl/parser.js'
import { checkCsl, typeWidth } from '../src/csl/types.js'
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

const check = (source) => checkCsl(parseCsl(source))

// typeWidth is a lookup on a plain object, so an inherited Object.prototype
// name used to answer with a function instead of the scalar width 1.
test('typeWidth reports the scalar width for a name it does not know', () => {
  assert.equal(typeWidth('vec3'), 3)
  assert.equal(typeWidth('float'), 1)
  for (const name of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
    assert.equal(typeWidth(name), 1, name)
  }
})

// Vector constructors are matched by name, so an inherited `toString`/
// `constructor` member made a user function of that name uncallable: the
// checker reported `toString requires one scalar or function toString() {
// [native code] } total components` instead of calling the declaration.
test('a user function named after a prototype member is still callable', () => {
  for (const name of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
    const source = `
      float ${name}() { return 0.75; }
      vec4 main() { return vec4(${name}(), 0.0, 0.0, 1.0); }
    `
    assert.deepEqual(render(source), [0.75, 0, 0, 1], name)
  }
})

// With the constructor branch no longer claiming the name, an undeclared
// `toString` reaches the user-function lookup and keeps its located message.
test('calling an undeclared prototype-named function is a located CslError', () => {
  assert.throws(
    () => compileCsl('vec4 main() { return vec4(toString(), 0.0, 0.0, 1.0); }'),
    (error) => error instanceof CslError && /Unknown function "toString"/.test(error.message) && error.line === 1,
  )
})

// `x = 0.5` is rejected for an int target, but `x += 0.5` used to pass because
// only the vector width was compared: the variable then held 1.5 while being
// declared int, and a later int shift/divide consumed a fraction.
test('compound assignment cannot narrow an int target from a float operand', () => {
  for (const operator of ['+=', '-=', '*=', '/=']) {
    assert.throws(
      () => compileCsl(`vec4 main() { int x = 1; x ${operator} 0.5; return vec4(float(x), 0.0, 0.0, 1.0); }`),
      (error) => error instanceof CslError && /does not fit int/.test(error.message),
      operator,
    )
  }
})

// The same-int and widening forms stay accepted, including vector broadcast.
test('compound assignment keeps the int and widening forms', () => {
  assert.deepEqual(render('vec4 main() { int x = 1; x += 2; return vec4(float(x), 0.0, 0.0, 1.0); }'), [3, 0, 0, 1])
  assert.deepEqual(render('vec4 main() { int x = 5; x /= 2; return vec4(float(x), 0.0, 0.0, 1.0); }'), [2, 0, 0, 1])
  assert.deepEqual(render('vec4 main() { float f = 1.5; f += 2; return vec4(f, 0.0, 0.0, 1.0); }'), [3.5, 0, 0, 1])
  assert.deepEqual(render('vec4 main() { vec2 v = vec2(1.0); v += 2.0; return vec4(v, 0.0, 1.0); }'), [3, 3, 0, 1])
})

// textureSize takes an optional mip level, which GLSL defines as an int. A
// bool, float or vector level was accepted even though codegen drops it.
test('textureSize rejects a non-int level and keeps the int and 1-arg forms', () => {
  for (const level of ['0.5', 'true', 'vec2(1.0)', '-1.0']) {
    assert.throws(
      () => compileCsl(`uniform sampler2D tex;\nvec4 main() { return vec4(textureSize(tex, ${level}), 0.0, 1.0); }`),
      (error) => error instanceof CslError && /textureSize requires sampler2D and an int level/.test(error.message),
      level,
    )
  }
  assert.equal(check('uniform sampler2D tex;\nvec4 main() { return vec4(textureSize(tex, 0), 0.0, 1.0); }').typed, true)
  assert.equal(check('uniform sampler2D tex;\nvec4 main() { return vec4(textureSize(tex), 0.0, 1.0); }').typed, true)
})
