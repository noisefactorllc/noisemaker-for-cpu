import { coerceEvaluatedDiscreteInt } from '../dsl/discrete-int.js'

export function isParameterStateName(name) {
  return name === 'time' || name === 'frame' || name === 'seed' || name === 'deltaTime'
}

export function isStateParameter(value) {
  return value?.type === 'StateParameter' &&
    (isParameterStateName(value.name) || (value.expression !== undefined && typeof value.callSeed === 'number'))
}

const mathFunctions = Object.freeze({
  abs: Math.abs,
  ceil: Math.ceil,
  cos: Math.cos,
  floor: Math.floor,
  log: Math.log,
  max: Math.max,
  min: Math.min,
  round: Math.round,
  sin: Math.sin,
  sqrt: Math.sqrt,
})

function readFunctionState(name, state, callSeed) {
  switch (name) {
    case 'time': return state.time
    case 'frame': return state.frame
    case 'deltaTime': return state.deltaTime ?? 0
    case 'seed': return callSeed
    case 'resolution[0]': return state.width
    case 'resolution[1]': return state.height
    case 'Math.PI': return Math.PI
    default: throw new TypeError(`Unknown function state value '${name}'`)
  }
}

function evaluateFunction(expression, state, callSeed) {
  if (typeof expression === 'number' || typeof expression === 'boolean') return expression
  const evaluate = (operand) => evaluateFunction(operand, state, callSeed)
  if (expression.kind === 'identifier') return readFunctionState(expression.name, state, callSeed)
  if (expression.kind === 'unary') {
    const raw = evaluate(expression.argument)
    return expression.operator === '-' ? -raw : +raw
  }
  if (expression.kind === 'mathFunction' && Object.hasOwn(mathFunctions, expression.name)) {
    return mathFunctions[expression.name](...expression.args.map(evaluate))
  }
  if (expression.kind === 'binary') {
    const left = evaluate(expression.left)
    const right = evaluate(expression.right)
    switch (expression.operator) {
      case '+': return left + right
      case '-': return left - right
      case '*': return left * right
      case '/': return left / right
      case '%': return left % right
      case '<': return left < right
      case '>': return left > right
    }
  }
  throw new TypeError('Unsupported scalar function expression')
}

export function resolveStateParameter(value, state, param) {
  const current = value.expression === undefined
    ? readFunctionState(value.name, state, value.callSeed ?? 0)
    : evaluateFunction(value.expression, state, value.callSeed)
  if (param.type === 'bool' || param.type === 'boolean') return Boolean(current)
  if (param.type !== 'int' || state.legacy1x) return current
  const coerced = coerceEvaluatedDiscreteInt(current, param)
  if (!coerced.ok) {
    throw new RangeError(`Automation value for integer parameter must be finite and within |round(value)| < 2^24 (got ${current})`)
  }
  return coerced.value
}
