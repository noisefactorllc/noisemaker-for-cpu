import test from 'node:test'
import assert from 'node:assert/strict'

import { parseCsl } from '../src/csl/parser.js'

const SOURCE = `
uniform sampler2D inputTex;
uniform float amount = 0.5;

float pulse(float x) {
  return smoothstep(0.0, 1.0, x);
}

vec4 main() {
  vec4 color = texture(inputTex, uv);
  for (int i = 0; i < 2; i++) {
    color.rgb *= pulse(amount);
  }
  if (color.a > 0.0) {
    return color;
  } else {
    return vec4(0.0);
  }
}
`

test('CSL parser builds uniforms, functions, control flow, calls, and swizzles', () => {
  const ast = parseCsl(SOURCE, { sourceName: 'fixture.csl' })

  assert.equal(ast.kind, 'Program')
  assert.deepEqual(ast.uniforms.map(({ type, name }) => [type, name]), [
    ['sampler2D', 'inputTex'],
    ['float', 'amount'],
  ])
  assert.equal(ast.uniforms[1].initializer.value, 0.5)
  assert.deepEqual(ast.functions.map(({ returnType, name }) => [returnType, name]), [
    ['float', 'pulse'],
    ['vec4', 'main'],
  ])

  const main = ast.functions[1]
  assert.equal(main.body.statements[0].kind, 'VariableDeclaration')
  assert.equal(main.body.statements[1].kind, 'ForStatement')
  assert.equal(main.body.statements[2].kind, 'IfStatement')
  assert.equal(main.body.statements[1].body.statements[0].expression.left.property, 'rgb')
})

test('CSL parser observes arithmetic precedence and ternaries', () => {
  const ast = parseCsl('vec4 main() { float x = 1.0 + 2.0 * 3.0; return x > 3.0 ? vec4(x) : vec4(0.0); }')
  const [declaration, returned] = ast.functions[0].body.statements

  assert.equal(declaration.initializer.operator, '+')
  assert.equal(declaration.initializer.right.operator, '*')
  assert.equal(returned.argument.kind, 'ConditionalExpression')
})

test('CSL parser reports the precise token for invalid syntax', () => {
  assert.throws(
    () => parseCsl('vec4 main( { return vec4(0.0); }', { sourceName: 'bad.csl' }),
    /bad\.csl:1:12: Expected parameter type/,
  )
})

// Malformed input must always surface as a located CslError that names the
// token where recovery stopped, never as a bare TypeError or a swallowed
// failure. The columns point at the offending lexeme on a one-line program.
test('CSL parser locates malformed statements at the offending token', () => {
  const cases = [
    ['float f() { return 1.0;', /bad\.csl:1:24: Expected "\}" after block/],
    ['float f() { float x = 1.0 return x; }', /bad\.csl:1:27: Expected ";" after variable declaration/],
    ['float f() { x + 1 }', /bad\.csl:1:19: Expected ";" after expression/],
    ['float f() { return g(1.0; }', /bad\.csl:1:25: Expected "\)"/],
    ['float f() { return a ? 1.0; }', /bad\.csl:1:27: Expected ":" in conditional expression/],
    ['float f() { return a.; }', /bad\.csl:1:22: Expected member name after "\."/],
    ['float f() { else return 1.0; }', /bad\.csl:1:13: Expected expression/],
    ['float f() { } }', /bad\.csl:1:15: Expected function return type/],
  ]

  for (const [source, expected] of cases) {
    let error = null
    try {
      parseCsl(source, { sourceName: 'bad.csl' })
    } catch (caught) {
      error = caught
    }
    assert.ok(error, `${source} must be rejected`)
    assert.equal(error.name, 'CslError', source)
    assert.match(error.message, expected, source)
  }
})

// The 512 construct budget is shared by parentheses, call arguments and
// `if`/`for` bodies, so a braceless chain that would otherwise recurse once per
// statement stops at the construct that overflows and reports that token.
test('CSL parser bounds nesting with a located error instead of a RangeError', () => {
  const location = (fn) => {
    try {
      fn()
      return null
    } catch (caught) {
      return caught
    }
  }
  const ifChain = (n) => `float f() { ${'if (a) '.repeat(n)}return 1.0; }`
  const forChain = (n) => `float f() { ${'for (;;) '.repeat(n)}return 1.0; }`
  const parens = (n) => `float f() { return ${'('.repeat(n)}1.0${')'.repeat(n)}; }`

  // Within the budget the braceless chains parse normally.
  assert.equal(location(() => parseCsl(ifChain(511))), null, '511 ifs must parse')
  assert.equal(location(() => parseCsl(forChain(511))), null, '511 fors must parse')

  for (const [label, source, column] of [
    ['512 ifs', ifChain(512), 3590],
    ['20000 ifs', ifChain(20000), 3590],
    ['512 fors', forChain(512), 4612],
    ['512 parens', parens(512), 531],
  ]) {
    const error = location(() => parseCsl(source, { sourceName: 'deep.csl' }))
    assert.ok(error, `${label} must be rejected`)
    assert.ok(!(error instanceof RangeError), `${label}: ${error?.message}`)
    assert.equal(error.name, 'CslError', label)
    assert.match(error.message, /^deep\.csl:1:\d+: Nesting exceeds the maximum depth of 512$/, label)
    assert.equal(error.column, column, label)
    // The reported column is the opener of the construct that overflows.
    assert.match(source.slice(error.column - 1, error.column + 3), /^(if |for |\()/, label)
  }
})

// The budget also covers the constructs the braceless-chain test does not
// reach: chained assignments, prefix unary/update chains, array indices,
// ternary branches and call arguments. Each must stop at its own opener token
// with a located CslError, and the same source nested once less must parse.
test('CSL parser budgets assignments, unaries, indices, ternaries and calls', () => {
  const caught = (fn) => {
    try {
      fn()
      return null
    } catch (error) {
      return error
    }
  }
  const deep = [
    // [label, source, opener lexeme, column of the 512th opener, shallow twin]
    ['assignments', `float f() { ${'a = '.repeat(600)}a; }`, '= ', 2059, `float f() { ${'a = '.repeat(511)}a; }`],
    ['unary minus', `float f() { return ${'- '.repeat(700)}a; }`, '- ', 1042, `float f() { return ${'- '.repeat(511)}a; }`],
    ['prefix increment', `float f() { return ${'++ '.repeat(700)}a; }`, '++ ', 1553, `float f() { return ${'++ '.repeat(511)}a; }`],
    ['indices', `float f() { return a${'[a'.repeat(600)}${']'.repeat(600)}; }`, '[', 1043, `float f() { return a${'[a'.repeat(511)}${']'.repeat(511)}; }`],
    ['ternaries', `float f() { return ${'a ? a : '.repeat(600)}a; }`, '? ', 4110, `float f() { return ${'a ? a : '.repeat(511)}a; }`],
    ['call arguments', `float f() { return ${'g('.repeat(600)}1${')'.repeat(600)}; }`, '(', 1043, `float f() { return ${'g('.repeat(511)}1${')'.repeat(511)}; }`],
  ]

  for (const [label, source, opener, column, shallow] of deep) {
    assert.equal(caught(() => parseCsl(shallow)), null, `${label} at 511 must parse`)
    const error = caught(() => parseCsl(source, { sourceName: 'deep.csl' }))
    assert.ok(error, `${label} must be rejected`)
    assert.ok(!(error instanceof RangeError), `${label}: ${error?.message}`)
    assert.equal(error.name, 'CslError', label)
    assert.equal(error.column, column, label)
    assert.match(error.message, /^deep\.csl:1:\d+: Nesting exceeds the maximum depth of 512$/, label)
    // The column is the opener of the construct that overflows, not EOF or the
    // token that happened to follow it.
    assert.ok(
      source.startsWith(opener, error.column - 1),
      `${label}: column ${error.column} is ${JSON.stringify(source.slice(error.column - 1, error.column + 4))}`,
    )
  }
})

// A `for` initializer is a declaration only when the type name is followed by a
// name; a type name can equally open an expression (`vec4(0.0)`), so the init
// position needs the same shape test the statement position uses. Otherwise the
// constructor call is read as a declarator and blamed for a missing variable.
test('CSL parser tells a for-init declaration from an expression', () => {
  const initOf = (clause) => parseCsl(`vec4 main() { for (${clause}) { } return vec4(0.0); }`)
    .functions[0].body.statements[0].init

  // The same type keyword opens both shapes; only the name decides.
  const constructorCall = initOf('vec4(1.0); ;')
  assert.equal(constructorCall.kind, 'CallExpression')
  assert.equal(constructorCall.callee.name, 'vec4')
  assert.equal(initOf('vec4(1.0).rgb; ;').kind, 'MemberExpression')

  const declared = initOf('vec4 color = vec4(0.0); ;')
  assert.equal(declared.kind, 'VariableDeclaration')
  assert.equal(declared.name, 'color')
  // An uninitialized declaration and a `const` declaration both keep working,
  // and a bare assignment stays an expression.
  assert.equal(initOf('float f; ;').kind, 'VariableDeclaration')
  assert.equal(initOf('int i; ;').kind, 'VariableDeclaration')
  const constant = initOf('const int k = 1; ;')
  assert.equal(constant.kind, 'VariableDeclaration')
  assert.equal(constant.constant, true)
  assert.equal(initOf('i = 0; ;').kind, 'AssignmentExpression')
  // An empty init clause is still null rather than a stray expression.
  assert.equal(initOf('; ;'), null)
})

// `options` is optional in every public entry point, and a caller that passes an
// explicit `null` must get the same AST and the same placeholder source name.
test('CSL parser accepts a null options object', () => {
  const source = 'vec4 main() { for (vec4(1.0); ; ) { } return vec4(0.0); }'
  assert.deepEqual(parseCsl(source, null), parseCsl(source))

  let error = null
  try {
    parseCsl('vec4 main( { }', null)
  } catch (caught) {
    error = caught
  }
  assert.equal(error?.name, 'CslError')
  assert.match(error.message, /^<csl>:1:12: Expected parameter type$/)
})

// A numeric literal beyond the finite double range (`1e999`, or a 400-digit
// integer) has no representable value: the tokenizer accepts the lexeme, so the
// parser is where `Number()` yields `Infinity`. That must be a located
// CslError, not a `Literal` whose `value` is non-finite — codegen emits such a
// value as `Math.fround(null)`, so the shader would silently render 0 for every
// channel that used it instead of failing. The largest finite double and an
// underflow to zero are still ordinary literals.
test('CSL parser rejects non-finite numeric literals at their own token', () => {
  const literalOf = (source) => parseCsl(`vec4 main() { return vec4(${source}); }`)
    .functions[0].body.statements[0].argument.arguments[0]

  for (const [label, source] of [
    ['overflowing exponent', '1e999'],
    ['overlong integer', `1${'0'.repeat(400)}`],
    ['overflowing fractional exponent', '9.9e999'],
  ]) {
    let error = null
    try {
      parseCsl(`vec4 main() { return vec4(${source}); }`, { sourceName: 'num.csl' })
    } catch (caught) {
      error = caught
    }
    assert.ok(error, `${label} must be rejected`)
    assert.equal(error.name, 'CslError', `${label}: ${error?.message}`)
    assert.match(error.message, /^num\.csl:1:\d+: Numeric literal ".+" is out of range$/, label)
    // The location is the literal itself (column 27 of the one-line program),
    // not the enclosing `vec4(` call or EOF.
    assert.equal(error.column, 27, label)
    assert.ok(error.message.includes(`"${source}"`), label)
  }

  // Boundary: the largest finite double, a denormal and a plain literal all
  // stay finite, so they remain literals with the numeric value attached.
  const largest = literalOf('1.7976931348623157e308')
  assert.equal(largest.kind, 'Literal')
  assert.equal(largest.value, 1.7976931348623157e308)
  assert.equal(literalOf('0.0').value, 0)
  assert.equal(literalOf('1e-999').value, 0)
})
