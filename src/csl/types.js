import { CslError } from './error.js'

const VECTOR_WIDTH = Object.freeze({ vec2: 2, vec3: 3, vec4: 4 })
const NUMERIC_TYPES = new Set(['int', 'float', 'vec2', 'vec3', 'vec4'])
const COMPONENT_BUILTINS = new Set([
  'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'floor', 'ceil', 'round', 'fract', 'sqrt', 'exp', 'log',
])
const MULTI_COMPONENT_BUILTINS = new Set(['min', 'max', 'mod', 'pow', 'clamp', 'mix', 'step', 'smoothstep'])
// A uniform initializer is emitted inline, so it can only see uniforms declared
// above it; a self-reference reaches its own `const` in its temporal dead zone.
const RESERVED_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype))

// Only own keys count: a bare lookup answered with an inherited
// Object.prototype member, so `typeWidth('toString')` returned a function and
// a user function of that name was mistaken for a vector constructor.
export function typeWidth(type) {
  return Object.hasOwn(VECTOR_WIDTH, type) ? VECTOR_WIDTH[type] : 1
}

function vectorType(width) {
  return width === 1 ? 'float' : `vec${width}`
}

function isNumeric(type) {
  return NUMERIC_TYPES.has(type)
}

function isScalar(type) {
  return type === 'float' || type === 'int' || type === 'bool'
}

function isAssignable(target, source) {
  if (target === source) return true
  if (target === 'float' && source === 'int') return true
  return false
}

function compatibleNumeric(left, right, node) {
  if (!isNumeric(left) || !isNumeric(right)) {
    throw new CslError(`Operator requires numeric operands, received ${left} and ${right}`, node.loc)
  }
  const lw = typeWidth(left)
  const rw = typeWidth(right)
  if (lw !== 1 && rw !== 1 && lw !== rw) {
    throw new CslError(`Vector widths do not match: ${left} and ${right}`, node.loc)
  }
  return vectorType(Math.max(lw, rw))
}

// `compatibleNumeric` only reports a width; integer arithmetic must keep the
// int type, otherwise every `int i; i += 1` would be read as an int target
// receiving a float result and be rejected.
function arithmeticResult(left, right, node) {
  const type = compatibleNumeric(left, right, node)
  return type === 'float' && left === 'int' && right === 'int' ? 'int' : type
}

class Scope {
  constructor(parent = null) {
    this.parent = parent
    this.bindings = new Map()
  }

  define(name, binding, location) {
    if (this.bindings.has(name)) throw new CslError(`Duplicate identifier "${name}"`, location)
    this.bindings.set(name, binding)
  }

  resolve(name) {
    return this.bindings.get(name) ?? this.parent?.resolve(name) ?? null
  }
}

function swizzleIndices(property) {
  const groups = ['xyzw', 'rgba', 'stpq']
  const group = groups.find((candidate) => [...property].every((char) => candidate.includes(char)))
  if (!group) return null
  return [...property].map((char) => group.indexOf(char))
}

function rootIdentifier(node) {
  let current = node
  while (current?.kind === 'MemberExpression' || current?.kind === 'IndexExpression') current = current.object
  return current?.kind === 'Identifier' ? current : null
}

function assertWritable(node) {
  if (!['Identifier', 'MemberExpression', 'IndexExpression'].includes(node.kind)) {
    throw new CslError('Assignment target must be a variable, vector component, or vector index', node.loc)
  }
  const root = rootIdentifier(node)
  if (!root) throw new CslError('Assignment target must originate from a variable', node.loc)
  if (root.binding?.constant) throw new CslError(`Cannot assign to constant "${root.name}"`, root.loc)
  if (node.kind === 'MemberExpression' && new Set(node.indices).size !== node.indices.length) {
    throw new CslError(`Cannot assign to swizzle with repeated components "${node.property}"`, node.loc)
  }
}

function alwaysReturns(statement) {
  switch (statement.kind) {
    case 'ReturnStatement':
      return true
    case 'BlockStatement':
      return statement.statements.some((child) => alwaysReturns(child))
    case 'IfStatement':
      return Boolean(statement.alternate) && alwaysReturns(statement.consequent) && alwaysReturns(statement.alternate)
    default:
      return false
  }
}

// Globals are checked against the whole global scope before codegen runs, so
// name lookup cannot police declaration order. Codegen emits each default
// inline, before the declaring name is bound, so a default may only read
// globals declared above it. Returning the uniforms and constants in source
// order lets codegen emit them that way and lets it report a forward read as a
// compile diagnostic instead of reaching a `const` in its temporal dead zone.
function globalOrder(ast) {
  return [...ast.uniforms, ...ast.constants]
    .map((node, order) => ({ node, order }))
    .sort((left, right) => {
      const a = Number.isInteger(left.node.loc?.index) ? left.node.loc.index : Infinity
      const b = Number.isInteger(right.node.loc?.index) ? right.node.loc.index : Infinity
      return a === b ? left.order - right.order : a - b
    })
    .map(({ node }) => node)
}

function walkNodes(root, visit) {
  // A typed identifier carries a `binding` back into the scope graph and a call
  // node carries the resolved `signature` (which points at the whole declaring
  // function), so this walk has to remember what it has seen or it re-enters a
  // cycle forever. Those two keys are resolution artifacts, not syntax, so they
  // are skipped: descending into a signature made a global's initializer look as
  // if it read every name in the called function's body.
  const seen = new Set()
  const pending = [root]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node || typeof node !== 'object' || seen.has(node)) continue
    seen.add(node)
    if (Array.isArray(node)) {
      pending.push(...node)
      continue
    }
    if (typeof node.kind === 'string') visit(node)
    for (const [key, value] of Object.entries(node)) {
      if (key === 'binding' || key === 'signature' || key === 'loc') continue
      if (value && typeof value === 'object') pending.push(value)
    }
  }
}

// A global default that reaches a function body resolves lazily: the body is
// only walked when it is called, so a body naming a global declared below the
// caller was accepted and then threw a raw ReferenceError at render time. The
// same holds one call deeper, so the direct reads are closed over the call graph
// before ordering is judged.
function globalReads(ast, order) {
  const rank = new Map(order.map((node, index) => [node.name, index]))
  // `ast.functionMap` is only installed after this check runs, so the declared
  // names come from the AST here; using the map dropped every edge and a read one
  // call deeper slipped through to a raw render-time ReferenceError.
  const declared = new Set(ast.functions.map((fn) => fn.name))
  const direct = new Map()
  const calls = new Map()
  for (const fn of ast.functions) {
    const names = new Set()
    walkNodes(fn.body, (node) => {
      if (isGlobalRead(node, rank)) names.add(node.name)
    })
    const callees = new Set(collectCalls(fn.body).filter((name) => declared.has(name)))
    direct.set(fn.name, names)
    calls.set(fn.name, callees)
  }
  const reach = (name, seen = new Set()) => {
    if (seen.has(name)) return new Set()
    seen.add(name)
    const out = new Set(direct.get(name) ?? [])
    for (const callee of calls.get(name) ?? []) for (const inherited of reach(callee, seen)) out.add(inherited)
    return out
  }
  return { rank, reach }
}

// A callee is resolved while typing: `callKind` says whether the call reaches a
// user function (`user`, with the declaring `signature`) or a builtin, cast or
// vector constructor. Matching the callee by spelling instead followed whatever
// user function shared that name, so `abs(-2.0)` in a default inherited the body
// of an unused `float abs() { return late; }` and was rejected as a forward
// reference to `late` although the call never reaches it.
function collectCalls(root) {
  const names = []
  walkNodes(root, (node) => {
    if (node.kind !== 'CallExpression' || node.callKind !== 'user') return
    const name = node.signature?.node?.name
    if (typeof name === 'string') names.push(name)
  })
  return names
}

// A parameter or local of the same name shadows a global, so the resolved
// binding — not the spelling — decides whether a body reads the global. Keying
// on the name alone rejected legal programs such as
// `float f(float k) { return k; }` with a `k` global declared further down,
// because the body's `k` is the parameter, not the global.
function isGlobalRead(node, rank) {
  if (node.kind !== 'Identifier' || !rank.has(node.name)) return false
  return node.binding?.kind === 'uniform' || node.binding?.kind === 'constant'
}

// A default is emitted inline, so it can only read globals already emitted. This
// reports that as a located compile diagnostic; without it the read landed on a
// `const` past its temporal dead zone and surfaced as a raw render-time
// ReferenceError, or silently as zero before globals were ordered by kind.
function assertGlobalOrder(ast, order) {
  const { rank, reach } = globalReads(ast, order)
  for (const [index, node] of order.entries()) {
    if (!node.initializer) continue
    const owner = node.kind === 'UniformDeclaration' ? 'uniform' : 'constant'
    walkNodes(node.initializer, (child) => {
      // Spelling alone is not a read: a builtin callee such as `abs` in
      // `abs(-2.0)` is never typed, so it carries no binding. Matching it by
      // name rejected legal programs that shadow a builtin with a later global.
      if (!isGlobalRead(child, rank)) return
      // `>=` also catches a default that reads its own name: that name is bound
      // only after its initializer, so it is a forward read of itself.
      if (rank.get(child.name) >= index) {
        throw new CslError(`Cannot initialize ${owner} "${node.name}" with forward reference "${child.name}"`, child.loc)
      }
    })
    for (const callee of collectCalls(node.initializer)) {
      for (const name of reach(callee)) {
        if (rank.get(name) >= index) {
          throw new CslError(
            `Cannot initialize ${owner} "${node.name}" with forward reference "${name}" reached through "${callee}"`,
            node.loc,
          )
        }
      }
    }
  }
}

export function checkCsl(ast) {
  const globalScope = new Scope()
  const functions = new Map()
  const uniforms = new Map()

  for (const [name, type] of [
    ['uv', 'vec2'],
    ['fragCoord', 'vec2'],
    ['resolution', 'vec2'],
    ['time', 'float'],
    ['seed', 'float'],
  ]) {
    globalScope.define(name, { kind: 'builtin-global', type, constant: true }, ast.loc)
  }

  for (const uniform of ast.uniforms) {
    if (uniform.type === 'void') throw new CslError('Uniform type cannot be void', uniform.loc)
    if (RESERVED_NAMES.has(uniform.name)) throw new CslError(`Uniform name "${uniform.name}" is reserved`, uniform.loc)
    const binding = { kind: 'uniform', type: uniform.type, constant: true, node: uniform }
    if (globalScope.bindings.get(uniform.name)?.kind === 'builtin-global') globalScope.bindings.set(uniform.name, binding)
    else globalScope.define(uniform.name, binding, uniform.loc)
    uniforms.set(uniform.name, binding)
  }

  for (const constant of ast.constants) {
    const binding = { kind: 'constant', type: constant.type, constant: true, node: constant }
    globalScope.define(constant.name, binding, constant.loc)
  }

  for (const fn of ast.functions) {
    if (functions.has(fn.name)) throw new CslError(`Duplicate function "${fn.name}"`, fn.loc)
    const signature = { kind: 'function', returnType: fn.returnType, params: fn.params.map((param) => param.type), node: fn }
    functions.set(fn.name, signature)
    globalScope.define(fn.name, signature, fn.loc)
  }

  const checkExpression = (node, scope) => {
    let type
    switch (node.kind) {
      case 'Literal':
        type = typeof node.value === 'boolean' ? 'bool' : /[.eE]/.test(node.raw) ? 'float' : 'int'
        break
      case 'Identifier': {
        const binding = scope.resolve(node.name)
        if (!binding || binding.kind === 'function') throw new CslError(`Unknown identifier "${node.name}"`, node.loc)
        node.binding = binding
        type = binding.type
        break
      }
      case 'UnaryExpression': {
        const argument = checkExpression(node.argument, scope)
        if (node.operator === '!') {
          if (argument !== 'bool') throw new CslError('Logical not requires bool', node.loc)
          type = 'bool'
        } else {
          if (!isNumeric(argument)) throw new CslError(`Unary ${node.operator} requires a numeric value`, node.loc)
          type = argument
        }
        break
      }
      case 'UpdateExpression': {
        const argument = checkExpression(node.argument, scope)
        assertWritable(node.argument)
        if (argument !== 'int' && argument !== 'float') throw new CslError(`${node.operator} requires a scalar variable`, node.loc)
        // Codegen can only rewrite a bare identifier in place; a component or
        // index target used to fail later as an unlocated codegen Error.
        if (node.argument.kind !== 'Identifier') throw new CslError(`${node.operator} requires a scalar variable, not a vector component`, node.loc)
        type = argument
        break
      }
      case 'BinaryExpression': {
        const left = checkExpression(node.left, scope)
        const right = checkExpression(node.right, scope)
        if (['&&', '||'].includes(node.operator)) {
          if (left !== 'bool' || right !== 'bool') throw new CslError(`${node.operator} requires bool operands`, node.loc)
          type = 'bool'
        } else if (['==', '!=', '<', '<=', '>', '>='].includes(node.operator)) {
          compatibleNumeric(left, right, node)
          if (!isScalar(left) || !isScalar(right)) throw new CslError('Vector comparisons are not supported in CSL v0.1', node.loc)
          type = 'bool'
        } else if (['&', '|', '^', '<<', '>>'].includes(node.operator)) {
          if (left !== 'int' || right !== 'int') throw new CslError(`${node.operator} requires int operands`, node.loc)
          type = 'int'
        } else {
          type = arithmeticResult(left, right, node)
        }
        break
      }
      case 'ConditionalExpression': {
        const test = checkExpression(node.test, scope)
        if (test !== 'bool') throw new CslError('Conditional test must be bool', node.test.loc)
        const consequent = checkExpression(node.consequent, scope)
        const alternate = checkExpression(node.alternate, scope)
        if (consequent === alternate) type = consequent
        else if (isNumeric(consequent) && isNumeric(alternate)) type = compatibleNumeric(consequent, alternate, node)
        else throw new CslError(`Conditional branches do not match: ${consequent} and ${alternate}`, node.loc)
        break
      }
      case 'MemberExpression': {
        const objectType = checkExpression(node.object, scope)
        const width = typeWidth(objectType)
        if (width === 1) throw new CslError(`Cannot swizzle ${objectType}`, node.loc)
        const indices = swizzleIndices(node.property)
        if (!indices || indices.length < 1 || indices.length > 4 || indices.some((index) => index >= width)) {
          throw new CslError(`Invalid ${objectType} swizzle "${node.property}"`, node.loc)
        }
        node.indices = indices
        type = indices.length === 1 ? 'float' : vectorType(indices.length)
        break
      }
      case 'IndexExpression': {
        const objectType = checkExpression(node.object, scope)
        const indexType = checkExpression(node.index, scope)
        if (typeWidth(objectType) === 1 || indexType !== 'int') throw new CslError('Vector indexing requires an int index', node.loc)
        type = 'float'
        break
      }
      case 'CallExpression': {
        if (node.callee.kind !== 'Identifier') throw new CslError('CSL calls require a named function', node.loc)
        const name = node.callee.name
        const argTypes = node.arguments.map((argument) => checkExpression(argument, scope))
        if (Object.hasOwn(VECTOR_WIDTH, name)) {
          const width = VECTOR_WIDTH[name]
          const components = argTypes.reduce((total, argType) => total + typeWidth(argType), 0)
          if (!(argTypes.length === 1 && isScalar(argTypes[0])) && components !== width) {
            throw new CslError(`${name} requires one scalar or ${width} total components`, node.loc)
          }
          if (argTypes.some((argType) => !isNumeric(argType))) throw new CslError(`${name} arguments must be numeric`, node.loc)
          node.callKind = 'constructor'
          type = name
          break
        }
        if (name === 'float' || name === 'int' || name === 'bool') {
          if (argTypes.length !== 1 || !isScalar(argTypes[0])) throw new CslError(`${name} requires one scalar`, node.loc)
          node.callKind = 'cast'
          type = name
          break
        }
        if (COMPONENT_BUILTINS.has(name)) {
          if (argTypes.length !== 1 || !isNumeric(argTypes[0])) throw new CslError(`${name} requires one numeric argument`, node.loc)
          node.callKind = 'builtin'
          type = argTypes[0] === 'int' ? 'float' : argTypes[0]
          break
        }
        if (MULTI_COMPONENT_BUILTINS.has(name)) {
          const expected = ['clamp', 'mix', 'smoothstep'].includes(name) ? 3 : 2
          if (argTypes.length !== expected) throw new CslError(`${name} requires ${expected} arguments`, node.loc)
          type = argTypes.reduce((result, argType) => compatibleNumeric(result, argType, node))
          node.callKind = 'builtin'
          break
        }
        if (name === 'atan') {
          if (argTypes.length < 1 || argTypes.length > 2) throw new CslError('atan requires one or two arguments', node.loc)
          type = argTypes.reduce((result, argType) => compatibleNumeric(result, argType, node))
          node.callKind = 'builtin'
          break
        }
        if (name === 'length') {
          if (argTypes.length !== 1 || !isNumeric(argTypes[0])) throw new CslError('length requires one numeric argument', node.loc)
          node.callKind = 'builtin'
          type = 'float'
          break
        }
        if (name === 'normalize') {
          if (argTypes.length !== 1 || typeWidth(argTypes[0]) === 1) throw new CslError('normalize requires a vector', node.loc)
          node.callKind = 'builtin'
          type = argTypes[0]
          break
        }
        if (name === 'dot' || name === 'distance') {
          if (argTypes.length !== 2 || typeWidth(argTypes[0]) === 1 || argTypes[0] !== argTypes[1]) {
            throw new CslError(`${name} requires two vectors of the same type`, node.loc)
          }
          node.callKind = 'builtin'
          type = 'float'
          break
        }
        if (name === 'texture') {
          if (argTypes.length !== 2 || argTypes[0] !== 'sampler2D' || argTypes[1] !== 'vec2') {
            throw new CslError('texture requires (sampler2D, vec2)', node.loc)
          }
          node.callKind = 'builtin'
          type = 'vec4'
          break
        }
        if (name === 'textureSize') {
          if (argTypes.length < 1 || argTypes.length > 2 || argTypes[0] !== 'sampler2D') {
            throw new CslError('textureSize requires sampler2D and optional level', node.loc)
          }
          // The level is GLSL's mip level, an int. Codegen drops the argument,
          // so a bool/float/vector level used to be accepted and ignored.
          if (argTypes.length === 2 && argTypes[1] !== 'int') {
            throw new CslError('textureSize requires sampler2D and an int level', node.loc)
          }
          node.callKind = 'builtin'
          type = 'vec2'
          break
        }
        const fn = functions.get(name)
        if (!fn) throw new CslError(`Unknown function "${name}"`, node.loc)
        if (argTypes.length !== fn.params.length) throw new CslError(`${name} requires ${fn.params.length} arguments`, node.loc)
        for (let i = 0; i < argTypes.length; i += 1) {
          if (!isAssignable(fn.params[i], argTypes[i])) {
            throw new CslError(`Argument ${i + 1} of ${name} requires ${fn.params[i]}, received ${argTypes[i]}`, node.arguments[i].loc)
          }
        }
        node.callKind = 'user'
        node.signature = fn
        type = fn.returnType
        break
      }
      case 'AssignmentExpression': {
        const left = checkExpression(node.left, scope)
        const right = checkExpression(node.right, scope)
        assertWritable(node.left)
        if (node.operator === '=') {
          if (!isAssignable(left, right)) throw new CslError(`Cannot assign ${right} to ${left}`, node.loc)
        } else {
          const result = arithmeticResult(left, right, node)
          // A width comparison alone let `int x; x += 0.5` through: the result
          // is `float` at width 1, equal to `int`, so the int target silently
          // held 1.5 afterwards. The result must also be assignable back.
          if (typeWidth(result) !== typeWidth(left) || !isAssignable(left, result)) {
            throw new CslError(`Compound assignment result ${result} does not fit ${left}`, node.loc)
          }
        }
        type = left
        break
      }
      default:
        throw new CslError(`Unsupported expression ${node.kind}`, node.loc)
    }
    node.resolvedType = type
    return type
  }

  const checkStatement = (statement, scope, returnType, loopDepth = 0) => {
    switch (statement.kind) {
      case 'BlockStatement': {
        const blockScope = new Scope(scope)
        for (const child of statement.statements) checkStatement(child, blockScope, returnType, loopDepth)
        break
      }
      case 'VariableDeclaration': {
        if (statement.type === 'void' || statement.type === 'sampler2D') throw new CslError(`Invalid local type ${statement.type}`, statement.loc)
        if (statement.initializer) {
          const initializer = checkExpression(statement.initializer, scope)
          if (!isAssignable(statement.type, initializer)) {
            throw new CslError(`Cannot initialize ${statement.type} with ${initializer}`, statement.loc)
          }
        }
        const binding = { kind: 'local', type: statement.type, constant: statement.constant, node: statement }
        statement.binding = binding
        scope.define(statement.name, binding, statement.loc)
        break
      }
      case 'ExpressionStatement':
        checkExpression(statement.expression, scope)
        break
      case 'IfStatement':
        if (checkExpression(statement.test, scope) !== 'bool') throw new CslError('if test must be bool', statement.test.loc)
        checkStatement(statement.consequent, new Scope(scope), returnType, loopDepth)
        if (statement.alternate) checkStatement(statement.alternate, new Scope(scope), returnType, loopDepth)
        break
      case 'ForStatement': {
        const forScope = new Scope(scope)
        if (statement.init?.kind === 'VariableDeclaration') checkStatement(statement.init, forScope, returnType, loopDepth)
        else if (statement.init) checkExpression(statement.init, forScope)
        if (statement.test && checkExpression(statement.test, forScope) !== 'bool') throw new CslError('for test must be bool', statement.test.loc)
        if (statement.update) checkExpression(statement.update, forScope)
        checkStatement(statement.body, forScope, returnType, loopDepth + 1)
        break
      }
      case 'ReturnStatement': {
        if (returnType === 'void' && statement.argument) throw new CslError('void function cannot return a value', statement.loc)
        if (returnType !== 'void' && !statement.argument) throw new CslError(`${returnType} function must return a value`, statement.loc)
        if (statement.argument) {
          const actual = checkExpression(statement.argument, scope)
          if (!isAssignable(returnType, actual)) throw new CslError(`Cannot return ${actual} from ${returnType} function`, statement.loc)
        }
        break
      }
      case 'BreakStatement':
      case 'ContinueStatement':
        if (loopDepth === 0) throw new CslError(`${statement.kind === 'BreakStatement' ? 'break' : 'continue'} used outside a loop`, statement.loc)
        break
      default:
        throw new CslError(`Unsupported statement ${statement.kind}`, statement.loc)
    }
  }

  // Both passes resolve against the whole global scope, so name lookup is not
  // what enforces declaration order; codegen is. A global only sees globals it
  // has already emitted, which is why the two passes must not require a
  // particular kind ordering — see the sort in codegen.
  for (const uniform of ast.uniforms) {
    if (uniform.initializer) {
      const actual = checkExpression(uniform.initializer, globalScope)
      if (!isAssignable(uniform.type, actual)) throw new CslError(`Cannot initialize ${uniform.type} uniform with ${actual}`, uniform.loc)
    }
  }

  for (const constant of ast.constants) {
    if (!constant.initializer) throw new CslError(`Constant "${constant.name}" requires an initializer`, constant.loc)
    const actual = checkExpression(constant.initializer, globalScope)
    if (!isAssignable(constant.type, actual)) throw new CslError(`Cannot initialize ${constant.type} constant with ${actual}`, constant.loc)
  }

  for (const fn of ast.functions) {
    const scope = new Scope(globalScope)
    for (const param of fn.params) {
      const binding = { kind: 'parameter', type: param.type, constant: false, node: param }
      param.binding = binding
      scope.define(param.name, binding, param.loc)
    }
    for (const statement of fn.body.statements) checkStatement(statement, scope, fn.returnType)
    if (fn.returnType !== 'void' && !alwaysReturns(fn.body)) {
      throw new CslError(`Function "${fn.name}" must return ${fn.returnType} on every path`, fn.loc)
    }
  }

  const main = functions.get('main')
  if (!main) throw new CslError('CSL program requires vec4 main()', ast.loc)
  if (main.returnType !== 'vec4') throw new CslError('main must return vec4', main.node.loc)
  if (main.params.length !== 0) throw new CslError('main must not declare parameters', main.node.loc)

  const order = globalOrder(ast)
  assertGlobalOrder(ast, order)
  ast.globalOrder = order
  ast.typed = true
  ast.uniformMap = uniforms
  ast.functionMap = functions
  return ast
}
