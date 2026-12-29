// Dependency-free half of the glsl-transpiler post-processing in
// compile-glsl.js. The transpiler itself is a dev-only package (`glsl-transpiler`)
// that is not installed in every environment, but these two rewrites operate on
// transpiled text and are verified without it, so they live in their own module
// and compile-glsl.js re-exports them unchanged.

// glsl-transpiler lowers whole-vector assignments (`lhs = expr;` and compound
// `lhs += expr;`) as `${right}.reduce((res,el,i)=>(res[i] ${operator} el, res), ${target})`
// without parenthesizing `right`. When `right` is a ternary (`cond ? a : b`,
// including chained ternaries), JavaScript's member-access precedence binds
// `.reduce(...)` to the final false branch only, so the true branch evaluates
// without writing `target`. Parenthesize any ternary right-hand side before
// `.reduce(...)` so both branches copy into `target`.
export const REDUCE_ASSIGN_MARKER = '.reduce((res,el,i)=>(res[i] '

export function hasTopLevelTernary(expression) {
  let depth = 0
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index]
    if (character === '"' || character === "'") {
      index += 1
      while (index < expression.length && expression[index] !== character) {
        if (expression[index] === '\\') index += 1
        index += 1
      }
      continue
    }
    if ('([{'.includes(character)) depth += 1
    else if (')]}'.includes(character)) depth -= 1
    else if (character === '?' && depth === 0) return true
  }
  return false
}

// Quote-aware bracket matcher. `open` must index an opening bracket.
export function matchingClose(text, open) {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const character = text[index]
    if (character === '"' || character === "'") {
      index += 1
      while (index < text.length && text[index] !== character) {
        if (text[index] === '\\') index += 1
        index += 1
      }
      continue
    }
    if ('([{'.includes(character)) depth += 1
    else if (')]}'.includes(character)) {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

// Pure half of the assign hook in compile-glsl.js: given the transpiled text of
// one assignment, return null when the text needs no rewrite, else the offset of
// the `.reduce(...)` suffix and the parenthesized replacement. The hook only
// supplies transpiler state, so this rule is verifiable without the dev-only
// `glsl-transpiler` package.
export function parenthesizedTernaryAssign(text, isTernaryNode = false) {
  const reduceIndex = text.lastIndexOf(REDUCE_ASSIGN_MARKER)
  if (reduceIndex <= 0) return null
  if (matchingClose(text, reduceIndex + '.reduce'.length) !== text.length - 1) return null
  const rightText = text.slice(0, reduceIndex)
  if (!isTernaryNode && !hasTopLevelTernary(rightText)) return null
  return { reduceIndex, rewritten: `(${rightText})${text.slice(reduceIndex)}` }
}

export function findUnparenthesizedTernaryReduces(source) {
  const found = []
  for (let index = source.indexOf(REDUCE_ASSIGN_MARKER); index >= 0; index = source.indexOf(REDUCE_ASSIGN_MARKER, index + 1)) {
    let depth = 0
    let cursor = index - 1
    let sawTernary = false
    while (cursor >= 0) {
      const character = source[cursor]
      if (character === '"' || character === "'") {
        cursor -= 1
        while (cursor >= 0) {
          if (source[cursor] === character) {
            let escapes = 0
            while (cursor - 1 - escapes >= 0 && source[cursor - 1 - escapes] === '\\') escapes += 1
            if (escapes % 2 === 0) break
          }
          cursor -= 1
        }
        cursor -= 1
        continue
      }
      if (')]}'.includes(character)) {
        depth += 1
      } else if ('([{'.includes(character)) {
        if (depth === 0) break
        depth -= 1
      } else if (depth === 0) {
        if (character === ';' || character === ',') break
        if (character === '?') sawTernary = true
      }
      cursor -= 1
    }
    if (sawTernary) {
      const end = matchingClose(source, index + '.reduce'.length)
      found.push({ index, snippet: source.slice(cursor + 1, end >= 0 ? end + 1 : index + REDUCE_ASSIGN_MARKER.length).trim() })
    }
  }
  return found
}

const SIMPLE_VECTOR_IDENT_RE = /^[A-Za-z_$][\w.$]*$/
const NON_VECTOR_IDENTIFIERS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'])

function stripBalancedOuterParens(expr) {
  let trimmed = expr.trim()
  while (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    let depth = 0
    let matchesEnd = true
    for (let i = 0; i < trimmed.length; i += 1) {
      const ch = trimmed[i]
      if (ch === '(') depth += 1
      else if (ch === ')') {
        depth -= 1
        if (depth === 0 && i < trimmed.length - 1) {
          matchesEnd = false
          break
        }
      }
    }
    if (!matchesEnd || depth !== 0) break
    trimmed = trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function splitTopLevelTernary(expr) {
  const source = stripBalancedOuterParens(expr)
  let depth = 0
  let qIndex = -1
  let nestedTernaries = 0
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    if ('([{'.includes(ch)) depth += 1
    else if (')]}'.includes(ch)) depth -= 1
    else if (depth === 0) {
      if (ch === '?') {
        if (qIndex === -1) qIndex = i
        else nestedTernaries += 1
      } else if (ch === ':' && qIndex !== -1) {
        if (nestedTernaries === 0) {
          return {
            cond: source.slice(0, qIndex).trim(),
            whenTrue: source.slice(qIndex + 1, i).trim(),
            whenFalse: source.slice(i + 1).trim(),
          }
        }
        nestedTernaries -= 1
      }
    }
  }
  return null
}

function copyTernaryInitializer(expr, targetName) {
  const parts = splitTopLevelTernary(expr)
  if (!parts) return null
  const copyArm = (arm, wrapNested) => {
    const nested = copyTernaryInitializer(arm, targetName)
    if (nested !== null) return wrapNested ? `(${nested})` : nested
    const unwrapped = stripBalancedOuterParens(arm)
    if (SIMPLE_VECTOR_IDENT_RE.test(unwrapped) && unwrapped !== targetName && !NON_VECTOR_IDENTIFIERS.has(unwrapped)) {
      return `(${unwrapped} instanceof Float32Array ? $runtime.copy(${unwrapped}) : ${unwrapped})`
    }
    return arm
  }
  const whenTrue = copyArm(parts.whenTrue, true)
  const whenFalse = copyArm(parts.whenFalse, false)
  if (whenTrue === parts.whenTrue && whenFalse === parts.whenFalse) return null
  return `${parts.cond} ? ${whenTrue} : ${whenFalse}`
}

// GLSL value semantics: `vecN v = u;` and `vecN v = cond ? a : b;` copy. The
// glsl-transpiler emits a bare alias (`var z = pos;` or `var result = cond ?
// sampleLayer(0, uv) : controlColor;`), so a subsequent component write
// destroys the aliased source (e.g., mandelbulb's `z[0] = ...` or mashup's
// in-place `mix(result, src, w)` corrupting `controlColor`). Scalars pass
// through untouched; vectors get a pool-backed copy.
export function copyAliasedVectorDeclarations(transpiled) {
  let depth = 0
  return transpiled.split('\n').map((line) => {
    let copied = line
    if (depth > 0) {
      copied = copied.replace(/var ([A-Za-z_$][\w$]*) = ([A-Za-z_$][\w.$]*);/g, (match, name, initializer) => {
        if (initializer === name) return match
        return `var ${name} = ${initializer} instanceof Float32Array ? $runtime.copy(${initializer}) : ${initializer};`
      })
      if (!copied.includes('instanceof Float32Array')) {
        const ternaryMatch = copied.match(/^(\s*)var ([A-Za-z_$][\w$]*) = ([^;]+);(\s*)$/)
        if (ternaryMatch && ternaryMatch[3].includes('?') && ternaryMatch[3].includes(':')) {
          const [, indent, name, rhs, trail] = ternaryMatch
          const rewritten = copyTernaryInitializer(rhs, name)
          if (rewritten !== null) copied = `${indent}var ${name} = ${rewritten};${trail}`
        }
      }
    }
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length
    return copied
  }).join('\n')
}
