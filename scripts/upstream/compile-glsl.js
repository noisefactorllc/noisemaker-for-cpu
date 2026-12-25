#!/usr/bin/env node

import GLSL from 'glsl-transpiler'
import Descriptor from 'glsl-transpiler/lib/descriptor.js'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, extname, posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeCanonicalGlsl } from '../../src/csl/glsl-normalize.js'
import { GLSL_STDLIB_NAMES } from '../../src/csl/glsl-kernel.js'
import { computeStageIncludeDigest, resolveStageIncludes } from '../../src/csl/shader-includes.js'
import { UPSTREAM_REVISION, effectRecords } from '../../src/effects/generated/upstream-snapshot.js'
import { PINNED_UPSTREAM_REVISION, assertPinnedSource } from './source-lock.js'
import { stageVectorComponentWrites } from './vector-writes.js'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const referenceRoot = resolve(process.env.NM_REFERENCE_ROOT ?? resolve(projectRoot, '..', 'noisemaker'))
const effectsRoot = resolve(referenceRoot, 'shaders', 'effects')
const outputPath = resolve(projectRoot, 'src', 'effects', 'generated', 'glsl-coverage.js')
const kernelsPath = resolve(projectRoot, 'src', 'effects', 'generated', 'canonical-kernels.js')
const adapterDataPath = resolve(projectRoot, 'src', 'effects', 'generated', 'canonical-adapter-data.js')
// Keyed by `${effectId}:${program}` (program = GLSL filename minus extension) so a single
// program within a multi-program effect can be routed to a hand/CPU-side adapter without
// pulling its sibling programs (e.g. points/dla's agent/copyGrid/initGrid/passthrough) out of
// the transpiled path. The five scatter/vertex-paired programs below are `.frag` halves of a
// `.vert`+`.frag` gl.POINTS draw (vertex-stage scatter) — compile-glsl.js only ever reads
// `.glsl`/`.frag` files (never `.vert`), so without this explicit skip their `.frag` half would
// still be picked up and (incorrectly) sent through the fragment-kernel transpiler. These five
// dispatch through the renderer's separate scatter-adapter mechanism at render time (`drawMode:
// 'points'/'billboards'`, resolved via src/effects/cpu/scatter-registry.js), never through
// canonicalKernelFactories/canonicalAdapterFactories: their real implementations are hand-written
// CPU scatter adapters in src/effects/cpu/points-deposit.js and billboard-deposit.js, registered
// under these same keys in scatter-registry.js. Skipping them here (excluding them from
// transpilation) is what lets them carry `status: 'adapter'` in glsl-coverage.js rather than a
// missing-coverage gap.
const adapters = new Set([
  'classicNoisedeck/fractal:fractal',
  'filter/historicPalette:historicPalette',
  'filter/palette:palette',
  'filter3d/flow3d:deposit',
  'synth/julia:julia',
  'points/dla:depositGrid',
  'points/lenia:deposit',
  'points/physarum:deposit',
  'render/pointsRender:deposit',
  'render/pointsBillboardRender:deposit',
])

const SHARED_HASH_FUNCTIONS = Object.freeze([
  ['nm_hash_u32', 1],
  ['nm_hash_uvec2', 1],
  ['nm_hash_uvec3', 1],
  ['nm_hash_uvec4', 1],
  ['nm_pcg3d', 1],
  ['nm_hash_to_unorm', 1],
  ['nm_seed_u32', 1],
  ['nm_rand_u32', 2],
  ['nm_rand_f32', 2],
  ['nm_lattice_i32', 1],
  ['nm_lattice_ivec2', 1],
  ['nm_lattice_ivec3', 1],
  ['nm_cell_hash2', 2],
  ['nm_cell_hash3', 2],
])

// Names (not values) of every #define a program's body reads as an ordinary identifier: from
// effect-level globals declaring `define: 'MACRO'` (NOISE_TYPE, renderLandscape3d's own
// VIEW_MODE, ...) AND, as of reference 0ed489ec, from a pass's own `defines` override
// (pointsRender/pointsBillboardRender's per-viewMode deposit/depthKeys/depositDefocus variants -
// `defines: {VIEW_MODE: n, ...}` from the definition's `.flatMap()`, never on a global). Each
// gets declared as an ordinary `uniform` below (see normalizeCanonicalGlsl's `runtimeDefines`
// option), not resolved to a literal: a bare `#if MACRO == N` with no matching `#define` isn't
// eliminated by glsl-transpiler, it's carried through as a normal runtime `if` - so binding the
// value through $bindings at call time (see src/runtime/renderer.js) reproduces the reference's
// per-pass-variant selection without needing a separate compiled kernel per combination.
function runtimeDefines(record) {
  const defines = Object.fromEntries(Object.values(record.params).filter((param) => param.define).map((param) => [
    param.define,
    param.type === 'float' ? 'float' : 'int',
  ]))
  for (const pass of record.passes ?? []) {
    for (const [name, value] of Object.entries(pass.defines ?? {})) {
      if (!(name in defines)) defines[name] = Number.isInteger(value) ? 'int' : 'float'
    }
  }
  return defines
}

function parseVectorList(body, type, width) {
  const values = []
  const expression = new RegExp(`${type}\\s*\\(([^)]+)\\)`, 'g')
  for (const match of body.matchAll(expression)) {
    const vector = match[1].split(',').map((value) => Number(value.trim()))
    if (vector.length !== width || vector.some((value) => !Number.isFinite(value))) {
      throw new Error(`Unable to parse canonical ${type} value ${match[0]}`)
    }
    values.push(...vector)
  }
  return values
}

function parsePaletteEntries(source) {
  source = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const entries = []
  const entry = /\bPaletteEntry\s*\(\s*(vec4\([^)]*\)\s*,\s*vec4\([^)]*\)\s*,\s*vec4\([^)]*\)\s*,\s*vec4\([^)]*\))\s*\)/g
  for (const match of source.matchAll(entry)) entries.push(parseVectorList(match[1], 'vec4', 4))
  if (entries.length !== 55) throw new Error(`Expected 55 canonical cosine palettes, found ${entries.length}`)
  return entries
}

function parseHistoricPaletteEntries(source) {
  source = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const entries = []
  const entry = /\bHistoricPalette\s*\(\s*(vec3\([^)]*\)\s*,\s*vec3\([^)]*\)\s*,\s*vec3\([^)]*\)\s*,\s*vec3\([^)]*\)\s*,\s*vec3\([^)]*\))\s*\)/g
  for (const match of source.matchAll(entry)) entries.push(parseVectorList(match[1], 'vec3', 3))
  if (entries.length !== 21) throw new Error(`Expected 21 canonical historic palettes, found ${entries.length}`)
  return entries
}

// glsl-transpiler types only the GLSL ES 1.0 builtins. A call to an untyped one
// (GLSL ES 3.0's round, trunc, tanh, ...) gets no type, so `s * round(v)` is
// emitted as a scalar product and multiplies a number by an array: NaN for every
// component (classicNoisedeck shapes3d's and noise3d's `p -= s * round(p / s)`
// domain repetition). These are component-wise genType functions like floor; the
// stubs only carry that type, because the kernels call the runtime's stdlib.
const COMPONENT_WISE_ES3_BUILTINS = ['round', 'roundEven', 'trunc', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh']
for (const name of COMPONENT_WISE_ES3_BUILTINS) {
  if (GLSL.prototype.stdlib[name]) continue
  const typed = { [name]() {} }[name]
  typed.type = GLSL.prototype.stdlib.floor.type
  GLSL.prototype.stdlib[name] = typed
}

// GLSL float division as the Metal authority compiles it. Fast math lowers
// `a / b` to `a * rcp(b)` with the hardware reciprocal, which is not correctly
// rounded (src/csl/metal-division.js). glsl-transpiler emits a raw float64
// `/`, which decides texel and cell boundaries differently from the GPU at
// image sizes that are not powers of two. A float division whose divisor is a
// run-time value (a uniform, a texture size, or a value computed in main or a
// global) therefore calls `$runtime.fdiv`.
//
// The compiler folds every other divisor. A literal, a `const`, a define, or
// an expression of those becomes a correctly rounded reciprocal constant, and
// helper functions are inlined, so a divisor built from a helper's parameters
// or locals is folded wherever the call passes constants (noise's
// `map(value, 1.0, 100.0, ...)` folds `(outMax - outMin) / (inMax - inMin)`
// and fuses the rest). Those divisions keep the transpiler's float64 `/`,
// which follows the folded result more closely than a literal lowering.
//
// The transpiler's operand types are not GLSL types: normalizeCanonicalGlsl
// strips `float(name)` to `(name)`, `vec2(ivec)` keeps the ivec type, and an
// ivec component can come out typed float. GLSL ES 3.00 has no implicit
// int-to-float conversion, so a division is float when an operand shows float
// evidence (a float literal, a stripped cast, a name declared float in the
// enclosing scope, an expression with a float literal term, or a float type)
// and the two operands are not both integers (an integer literal, a name
// declared int or ivec in scope, or an integer type).
const FLOAT_DIVISION_TYPES = new Set(['float', 'vec2', 'vec3', 'vec4'])
const INTEGER_DIVISION_TYPES = new Set(['int', 'uint', 'ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4'])
const NUMERIC_LITERAL = /^[-+]?(?:\d*\.?\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?$/
const INTEGER_LITERAL = /^[-+]?\d+$/
const STRIPPED_FLOAT_CAST = /^\(\s*[A-Za-z_]\w*(?:\[\d+\])?\s*\)$/
const BARE_NAME = /^([A-Za-z_]\w*)(?:\[\d+\])?$/
const FLOAT_LITERAL_TERM = /(?<![\w.])(?:\d+\.\d*|\.\d+)(?:[eE][-+]?\d+)?(?![\w.])/
let divisionScope = null

function divisionScopeFor(defines, effectId) {
  return { defines: new Set(Object.keys(defines)), groupComponents: /^(tiles|vj)\//.test(effectId) }
}

// The transpiler's scope entry for a name visible in its current scope.
function scopeEntry(glsl, name) {
  let scope = glsl.scopes[glsl.currentScope]
  while (scope && scope[name] == null) scope = scope.__parentScope
  return scope?.[name] ?? null
}

function operandKind(glsl, operand) {
  const text = String(operand).trim()
  if (INTEGER_LITERAL.test(text)) return 'int'
  if (NUMERIC_LITERAL.test(text) || STRIPPED_FLOAT_CAST.test(text)) return 'float'
  const bare = text.match(BARE_NAME)
  const declared = bare && scopeEntry(glsl, bare[1])?.type
  // An integer expression holds a float literal only inside an int or ivec
  // conversion, which the transpiler emits as `|0` or a cpu_ivec call.
  if (!declared && FLOAT_LITERAL_TERM.test(text) && !/\|0|cpu_[iu]vec|trunc/.test(text)) return 'float'
  const type = declared || operand.type
  if (INTEGER_DIVISION_TYPES.has(type)) return 'int'
  if (FLOAT_DIVISION_TYPES.has(type)) return 'float'
  return null
}

// True when the divisor holds a run-time value after the compiler folds
// constants and inlines helpers; see the comment above. A name counts as
// run-time when it is a uniform, or a main or global variable whose
// initializer is run-time. Anything else that is not provably constant (a
// helper's parameters and locals, or a variable without an initializer)
// leaves the division unclassified, so it keeps the float64 `/`.
function divisorKind(glsl, text, names = new Map()) {
  if (NUMERIC_LITERAL.test(text.trim())) return 'constant'
  let kind = 'constant'
  for (const name of text.match(/[A-Za-z_][\w$]*/g) ?? []) {
    if (name === 'gl_FragCoord') {
      kind = 'runtime'
      continue
    }
    if (divisionScope.defines.has(name)) continue
    const entry = scopeEntry(glsl, name)
    if (!entry || entry.binding === 'const') continue
    if (entry.binding === 'uniform') {
      kind = 'runtime'
      continue
    }
    const scope = entry.scope?.__name
    if ((scope !== 'main' && scope !== 'global') || entry.value == null) return 'unknown'
    // A name already on the stack refers to itself; it is not provably anything.
    if (!names.has(name)) {
      names.set(name, 'unknown')
      names.set(name, divisorKind(glsl, String(entry.value), names))
    }
    const initializer = names.get(name)
    if (initializer === 'unknown') return 'unknown'
    if (initializer === 'runtime') kind = 'runtime'
  }
  return kind
}

const transpilerOperation = GLSL.prototype.processOperation
GLSL.prototype.processOperation = function processOperation(left, right, operator) {
  // Scalarizing a vector subtraction must keep the right component grouped.
  // Otherwise p - vec2(a + b) becomes p.x - a + b in the first lane.
  if (divisionScope?.groupComponents) {
    const group = operand => {
      if (!(operand?.components?.length > 1)) return operand
      return Descriptor(operand, {
        components: operand.components.map(part => / [+-] /.test(part) ? Descriptor('(' + part + ')', part) : part),
      })
    }
    if (operator === '-' || operator === '*' || operator === '/') right = group(right)
    if (operator === '*' || operator === '/') left = group(left)
  }
  const result = transpilerOperation.call(this, left, right, operator)
  if (operator !== '/' || !left || !divisionScope) return result
  const kinds = [operandKind(this, left), operandKind(this, right)]
  if (!kinds.includes('float') || (kinds[0] === 'int' && kinds[1] === 'int')) return result
  if (divisorKind(this, String(right)) !== 'runtime') return result
  const width = result.components?.length ?? 0
  const leftScalar = (left.components?.length ?? 1) === 1
  const rightScalar = (right.components?.length ?? 1) === 1
  if (width === 0 || width > 4 || (!leftScalar && left.components.length !== width) || (!rightScalar && right.components.length !== width)) return result
  const components = result.components.map((component, index) => {
    const dividend = leftScalar ? left : left.components[index]
    const divisor = rightScalar ? right : right.components[index]
    return Descriptor(`$runtime.fdiv(${dividend}, ${divisor})`, { complexity: component.complexity, optimize: component.optimize })
  })
  let main
  if (leftScalar && rightScalar) {
    main = `$runtime.fdiv(${left}, ${right})`
  } else if (rightScalar) {
    main = right.optimize
      ? `${left}.map(function (_) {return $runtime.fdiv(_, ${right});})`
      : `${left}.map(function (_) {return $runtime.fdiv(_, this);}, ${right})`
  } else if (leftScalar) {
    main = left.optimize
      ? `${right}.map(function (_) {return $runtime.fdiv(${left}, _);})`
      : `${right}.map(function (_) {return $runtime.fdiv(this, _);}, ${left})`
  } else {
    main = `vec${width}.divideMetal([], ${left}, ${right})`
  }
  return Descriptor(main, {
    components,
    type: result.type,
    complexity: result.complexity,
    include: leftScalar || rightScalar ? result.include : { [`vec${width}`]: 'divideMetal' },
    optimize: result.optimize,
  })
}

// glsl-transpiler lowers whole-vector assignments (`lhs = expr;` and compound
// `lhs += expr;`) as `${right}.reduce((res,el,i)=>(res[i] ${operator} el, res), ${target})`
// without parenthesizing `right`. When `right` is a ternary (`cond ? a : b`,
// including chained ternaries), JavaScript's member-access precedence binds
// `.reduce(...)` to the final false branch only, so the true branch evaluates
// without writing `target`. Parenthesize any ternary right-hand side before
// `.reduce(...)` so both branches copy into `target`.
const REDUCE_ASSIGN_MARKER = '.reduce((res,el,i)=>(res[i] '

function hasTopLevelTernary(expression) {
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

function matchingClose(text, open) {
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

const transpilerAssign = GLSL.prototype.transforms.assign
GLSL.prototype.transforms.assign = function assign(node) {
  const result = transpilerAssign.call(this, node)
  const text = String(result)
  const reduceIndex = text.lastIndexOf(REDUCE_ASSIGN_MARKER)
  if (reduceIndex <= 0) return result
  if (matchingClose(text, reduceIndex + '.reduce'.length) !== text.length - 1) return result
  const rightText = text.slice(0, reduceIndex)
  if (node.children[1]?.type !== 'ternary' && !hasTopLevelTernary(rightText)) return result
  return Descriptor(`(${rightText})${text.slice(reduceIndex)}`, {
    type: result.type,
    complexity: result.complexity,
    components: result.components,
    include: result.include,
    optimize: result.optimize,
  })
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

export function transpile(source, scope = null) {
  const preprocess = source.split('\n').some((line) => /^\s*#/.test(line))
  const compile = GLSL({
    version: '300 es',
    preprocess,
    optimize: true,
    includes: false,
    uniform: (name) => `$bindings[${JSON.stringify(name)}]`,
    varying: (name) => `$varyings[${JSON.stringify(name)}]`,
  })
  divisionScope = scope
  try {
    return compile(source)
  } finally {
    divisionScope = null
  }
}

// Names of the GLSL `uint NAME(uint ARG)` functions whose body is exactly the
// murmur-style finalizer: xor-shift 16, multiply 0x7feb352d, xor-shift 15,
// multiply 0x846ca68b, xor-shift 16, return. Both the compound (`x ^= x >> 16u;`)
// and the expanded (`v = v ^ (v >> 16u);`) spellings match.
const MURMUR_FINALIZER_STEPS = ['^>>16', '*0x7feb352d', '^>>15', '*0x846ca68b', '^>>16']
function murmurFinalizerFunctions(originalSource) {
  const names = new Set()
  const source = originalSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  for (const match of source.matchAll(/\buint\s+([A-Za-z_]\w*)\s*\(\s*uint\s+([A-Za-z_]\w*)\s*\)\s*\{([^{}]*)\}/g)) {
    const [, name, argument, body] = match
    const statements = body.split(';').map((statement) => statement.replace(/\s+/g, '')).filter(Boolean)
    if (statements.pop() !== `return${argument}`) continue
    const steps = statements.map((statement) => {
      const shift = statement.match(new RegExp(`^${argument}(?:\\^=|=${argument}\\^)\\(?${argument}>>(\\d+)u\\)?$`))
      if (shift) return `^>>${shift[1]}`
      const multiply = statement.match(new RegExp(`^${argument}(?:\\*=|=${argument}\\*)(0x[0-9A-Fa-f]+)u$`))
      return multiply ? `*${multiply[1].toLowerCase()}` : null
    })
    if (steps.length === MURMUR_FINALIZER_STEPS.length && steps.every((step, index) => step === MURMUR_FINALIZER_STEPS[index])) names.add(name)
  }
  return names
}

function lowerUnsignedJavaScript(transpiled, originalSource) {
  let lowered = transpiled.replace(
    /function (cpu_uvec([234])(?:_[A-Za-z0-9_]+)?) \([^)]*\) \{[\s\S]*?\n\};/g,
    (_, name, width) => {
      const params = ['a', 'b', 'c', 'd'].slice(0, Number(width)).join(', ')
      return `function ${name} (${params}) { return $runtime.stdlib.uvec${width}(${params}); };`
    },
  )
  lowered = lowered.replace(
    /function cpu_umul \([^)]*\) \{[\s\S]*?\n\};/,
    'function cpu_umul (left, right) { return $runtime.stdlib.umul(left, right); };',
  )
  lowered = lowered.replace(
    /function cpu_float \([^)]*\) \{[\s\S]*?\n\};/,
    'function cpu_float (value) { return $runtime.stdlib.float(value); };',
  )
  lowered = lowered.replace(
    /function (cpu_ivec([234])(?:_[A-Za-z0-9_]+)?) \([^)]*\) \{[\s\S]*?\n\};/g,
    (_, name, width) => {
      const params = ['a', 'b', 'c', 'd'].slice(0, Number(width)).join(', ')
      return `function ${name} (${params}) { return $runtime.stdlib.ivec${width}(${params}); };`
    },
  )
  const pcgFunctions = [...originalSource.matchAll(/\buvec3\s+(pcg|pcg3|pcg3d)\s*\(\s*uvec3\b/g)].map((match) => match[1])
  for (const name of new Set(pcgFunctions)) {
    lowered = lowered.replace(
      new RegExp(`function ${name} \\([^)]*\\) \\{[\\s\\S]*?\\n\\};`),
      `function ${name} (value) { return $runtime.stdlib.pcg3d(value); };`,
    )
  }
  // The xor-shift-multiply murmur-style finalizer is a scalar uint hash. Its
  // transpiled body uses JavaScript's signed `>>` and signed `^`, so every
  // intermediate value at or above 2^31 shifts ones into its high bits and the
  // hash diverges. Route each function whose GLSL body is this finalizer to the
  // exact runtime implementation, whatever its name: filter/texture declares it
  // as `hash_uint`, filter/spookyTicker as `hash_mix`.
  const murmurFinalizers = murmurFinalizerFunctions(originalSource)
  for (const name of murmurFinalizers) {
    const body = new RegExp(`function ${name} \\([^)]*\\) \\{[\\s\\S]*?\\n\\};`)
    if (!body.test(lowered)) throw new Error(`Unable to find the transpiled murmur finalizer ${name}`)
    lowered = lowered.replace(body, `function ${name} (value) { return $runtime.stdlib.hashUint(value); };`)
  }
  if (!murmurFinalizers.has('hash_uint') && /\buint\s+hash_uint\s*\(\s*uint\b/.test(originalSource) && /747796405/.test(originalSource)) {
    // A different pinned GLSL body shares the `hash_uint` name: the LCG-seeded
    // mix (render/pointsEmit init, the points/* agents, filter3d/flow3d).
    // Mapping it to the murmur implementation produced entirely different
    // agent sequences than the authority's bytes.
    lowered = lowered.replace(
      /function hash_uint \([^)]*\) \{[\s\S]*?\n\};/,
      'function hash_uint (value) { return $runtime.stdlib.hashUintLcg(value); };',
    )
  }
  lowered = lowered
    .replace(/var denom = 4294967295\.0;/g, 'var denom = cpu_float(4294967295.0);')
    .replace(/return _ \/ 4294967295\.0;/g, 'return cpu_float(cpu_float(_) / cpu_float(4294967295.0));')
    .replace(/\(([A-Za-z_$]\w*)\[(\d+)\]\) \/ denom/g, 'cpu_float(cpu_float($1[$2]) / denom)')
    .replace(/\(([A-Za-z_$]\w*)\[(\d+)\]\) \/ 4294967295\.0/g, 'cpu_float(cpu_float($1[$2]) / cpu_float(4294967295.0))')
  if (/\bcpu_float\s*\(/.test(lowered) && !/function cpu_float\s*\(/.test(lowered)) {
    lowered = `function cpu_float (value) { return $runtime.stdlib.float(value); };\n${lowered}`
  }
  lowered = lowerSharedHashLibrary(lowered, originalSource)
  return lowered
}

function lowerSharedHashLibrary(transpiled, originalSource) {
  let out = transpiled
  for (const [name, arity] of SHARED_HASH_FUNCTIONS) {
    if (!new RegExp(`\\b${name}\\s*\\(`).test(originalSource)) continue
    const params = arity === 1 ? 'a' : 'a, b'
    const pattern = new RegExp(`function ${name} \\([^)]*\\) \\{[\\s\\S]*?\\};`)
    if (!pattern.test(out)) continue
    // The procedural film shaders define a local hash with the same name
    // as the shared PCG helper. Match its body before routing shared calls.
    if (name === 'nm_hash_u32' && /uint h = \(x \^ \(x >> 15u\)\) \* 0x85ebca6bu;\s*return h \^ \(h >> 13u\);/.test(originalSource)) {
      out = out.replace(pattern, 'function nm_hash_u32 (x) { const h = Math.imul(x ^ (x >>> 15), 0x85ebca6b); return (h ^ (h >>> 13)) >>> 0; };')
        .replace('cell[0]|0 & 65535', '(cell[0]|0) & 65535')
        .replace(/cpu_float\((h0|hC) >> (\d+)\)/g, 'cpu_float($1 >>> $2)')
        .replace(/nm_seed_u32\(seed\) \* (\d+)/g, 'Math.imul(nm_seed_u32(seed), $1)')
      continue
    }
    out = out.replace(pattern, `function ${name} (${params}) { return $runtime.stdlib.${name}(${params}); };`)
  }
  return out
}

function lowerFloatLiterals(transpiled) {
  // JavaScript parses numeric literals as float64. GLSL highp decimal and
  // exponential literals are float32 values before they participate in an
  // operation. Emit the exact float32 value at build time so hot kernels keep
  // native arithmetic and do not need a Math.fround call for every constant.
  return transpiled.replace(
    /(?<![A-Za-z0-9_$.])(?:\d+\.\d*|\.\d+|\d+(?:\.\d*)?[eE][+-]?\d+)(?![A-Za-z0-9_$.])/g,
    (literal) => String(Math.fround(Number(literal))),
  )
}

function restoreScatterJitterUintSteps(transpiled, originalSource) {
  // scatterJitter.glsl (upstream 7aa54b54) derives the jitter offset in exact
  // integers: a PCG3D hash `h`, `uvec2 steps = ((h.xy >> uvec2(16u)) * (2u * r256)) >> uvec2(16u)`,
  // and `vec2 offset = vec2(ivec2(steps) - int(r256)) / 256.0`. Two transpiler
  // defects would silently corrupt it. The `h.xy` swizzle lowers to a float32
  // pool vector, which rounds h's full-range uint32 words before the shift, and
  // the int cast `int(r256)` of a uint-typed local lowers to nothing, so the
  // `- radius` recentering vanishes and offsets collapse into [0, radius).
  // Rebuild both: construct the swizzled pair through the exact unsigned
  // integer-vector constructor (full-range words, plain-array storage), keep
  // the shift/scale chain as emitted (with the source's 128 px radius cap every
  // product stays below 2^32, as the GLSL uint arithmetic does), and subtract
  // r256 in the float domain before the /256 (both forms hold the same small
  // integers exactly; the power-of-two divisor is exact in float32 and float64
  // alike). Every rewrite must find the transpiler's verbatim emission or the
  // build fails instead of shipping a silently miscompiled kernel.
  const offsetMatch = originalSource.match(/vec2 (\w+) = vec2\(ivec2\((\w+)\) - int\((\w+)\)\) \/ 256\.0;/)
  if (!offsetMatch) return transpiled
  const [, offset, steps, r256] = offsetMatch
  const hash = originalSource.match(/uvec3 (\w+) = (?:pcg3d|pcg3|pcg)\(/)?.[1]
  if (!hash) throw new Error('Scatter jitter uint-steps lowering: PCG3D hash declaration not found in source')
  // poolLocalVectors later rewrites plain `new Float32Array(...)` pool
  // allocations, so match both spellings here.
  const swizzleNeedle = new RegExp(`new (?:\\$runtime\\.Pooled)?Float32Array\\(\\[${hash}\\[0\\], ${hash}\\[1\\]\\]\\)`)
  if (!swizzleNeedle.test(transpiled)) {
    throw new Error(`Unable to restore scatter jitter uint steps: the ${hash}.xy swizzle emission was not found`)
  }
  let out = transpiled.replace(swizzleNeedle, () => `$runtime.stdlib.uvec2(${hash}[0], ${hash}[1])`)
  const offsetNeedle = new RegExp(
    `var ${offset} = cpu_ivec2_vec2\\(${steps}\\)\\.map\\(function \\(_\\) \\{return _;\\}\\)\\.map\\(function \\(_\\) \\{return _ \\/ 256(?:\\.0)?;\\}\\);`,
  )
  if (!offsetNeedle.test(out)) {
    throw new Error(`Unable to restore scatter jitter uint steps: the ${offset} emission was not found`)
  }
  // Subtract and divide as scalars over a plain array: cpu_ivec2(steps) is an
  // Int32Array and TypedArray.map preserves the element type, so chaining the
  // float division on it truncates each offset to a whole texel.
  out = out.replace(offsetNeedle, () =>
    `var ${offset} = [cpu_ivec2(${steps})[0] - ${r256}, cpu_ivec2(${steps})[1] - ${r256}].map(function (_) {return _ / 256;});`)
  return out
}

function restoreUnsignedIntegerArithmetic(transpiled, originalSource) {
  // The transpiler loses uvec type information when GLSL mixes uint vector
  // components with the bare operators (hash3/hash4-style LCG mixing), and
  // emits raw JS arithmetic: JS float64 cannot represent uint multiply-add
  // mod 2^32 once products exceed 2^53, `>>` is an arithmetic shift while
  // GLSL uint `>>` is logical, and float(uint) must convert the unsigned bit
  // pattern. Restore exact GLSL uint semantics statement-by-statement. Only
  // statements whose integer operands trace back to u-suffixed GLSL literals
  // (or same-vector component products) are rewritten; everything else keeps
  // its lowered form.
  const uintLiterals = new Set([...originalSource.matchAll(/\b(\d+)u\b/g)].map((m) => m[1]))
  if (uintLiterals.size === 0) return transpiled
  const uintExact = new Map([...uintLiterals].map((v) => [String(Math.fround(Number(v))), v]))
  const exact = (token) => uintLiterals.has(token) ? token : (uintExact.get(token) ?? null)
  let out = transpiled
  // The tile and VJ cell hashes cast each coordinate before multiplying.
  // A nested int cast otherwise binds the bitwise OR around the whole sum.
  if (uintLiterals.has('1597334677') && uintLiterals.has('3812015801')) {
    const hash = /var x = (?:\(id\[0\]\|0\)|id\[0\]\|0\|0) \* 1597334677 \+ (?:\(id\[1\]\|0\)|id\[1\]\|0\|0) \* 3812015801;\s*x = \(x \^ \(x >> 16\)\) \* 2246822519;\s*x = \(x \^ \(x >> 13\)\) \* 3266489917;\s*return \(cpu_float\(\(x \^ \(x >> 16\)\) & 16777215\)\) \/ 16777216;/
    if (!hash.test(out)) throw new Error('Unexpected cell hash lowering')
    out = out.replace(hash, [
      'var x = Math.imul(id[0], 1597334677) + Math.imul(id[1], 3812015801);',
      'x = Math.imul(x ^ (x >>> 16), 2246822519);',
      'x = Math.imul(x ^ (x >>> 13), 3266489917);',
      'return ((x ^ (x >>> 16)) & 16777215) / 16777216;',
    ].join('\n\t'))
  }
  // q[i] = q[i] * <uconst> + <uconst>  ->  q[i] = (umul(q[i], <uconst>) + <uconst>) >>> 0
  out = out.replace(/([A-Za-z_$]\w*)\[(\d+)\] = \1\[\2\] \* (\d+) \+ (\d+)/g, (m, name, i, a, b) => {
    const ua = exact(a)
    if (ua === null || exact(b) === null) return m
    return `${name}[${i}] = (cpu_umul(${name}[${i}], ${ua}) + ${b === ua ? b : exact(b)}) >>> 0`
  })
  // q[i] += q[j] * q[k]  ->  q[i] = (q[i] + umul(q[j], q[k])) >>> 0
  out = out.replace(/([A-Za-z_$]\w*)\[(\d+)\] \+= \1\[(\d+)\] \* \1\[(\d+)\]/g, (m, name, i, j, k) =>
    `${name}[${i}] = (${name}[${i}] + cpu_umul(${name}[${j}], ${name}[${k}])) >>> 0`)
  // q[i] ^= q[i] >> <n>  ->  q[i] = (q[i] ^ (q[i] >>> <n>)) >>> 0
  out = out.replace(/([A-Za-z_$]\w*)\[(\d+)\] \^= \1\[\2\] >> (\d+)/g, (m, name, i, n) =>
    `${name}[${i}] = (${name}[${i}] ^ (${name}[${i}] >>> ${n})) >>> 0`)
  // float(uint) of a component XOR chain converts the unsigned bit pattern.
  out = out.replace(/cpu_float\(\(\(q\[(\d+)\] \^ q\[(\d+)\]\) \^ q\[(\d+)\]\) \^ q\[(\d+)\]\)/g,
    'cpu_float((((q[$1] ^ q[$2]) ^ q[$3]) ^ q[$4]) >>> 0)')
  out = out.replace(/cpu_float\(\(q\[(\d+)\] \^ q\[(\d+)\]\) \^ q\[(\d+)\]\)/g,
    'cpu_float(((q[$1] ^ q[$2]) ^ q[$3]) >>> 0)')
  out = out.replace(/cpu_float\(\(q\[(\d+)\] \^ q\[(\d+)\]\)\)/g,
    'cpu_float(((q[$1] ^ q[$2])) >>> 0)')
  // Scalar uint state chains (filter/osd's and the agents' single-lane pcg):
  // `state = cpu_umul(x, 747796405) + 2891336453` must wrap mod 2^32 (the add
  // alone exceeds uint), the `(state >> (…))` shifts are logical, the
  // `* 277803737` product wraps through cpu_umul instead of a float64 multiply
  // that loses the low bits past 2^53, and the returned hash is the unsigned
  // bit pattern (a signed `word` makes `% 10` negative and the digit lookup
  // reads past the glyph table).
  out = out.replace(/(var )?([A-Za-z_$]\w*) = cpu_umul\(([A-Za-z_$][\w$]*), 747796405\) \+ 2891336453;/g,
    (m, v, name, operand) => `${v ?? ''}${name} = (cpu_umul(${operand}, 747796405) + 2891336453) >>> 0;`)
  out = out.replace(/(var )?([A-Za-z_$]\w*) = \(\(([A-Za-z_$][\w$]*) >> \(\(\3 >> 28\) \+ 4\)\) \^ \3\) \* 277803737;/g,
    (m, v, name, state) => `${v ?? ''}${name} = cpu_umul(((${state} >>> ((${state} >>> 28) + 4)) ^ ${state}) >>> 0, 277803737);`)
  out = out.replace(/(var )?([A-Za-z_$]\w*) = \(([A-Za-z_$][\w$]*) >> 22\) \^ \3;/g,
    (m, v, name, state) => `${v ?? ''}${name} = ((${state} >>> 22) ^ ${state}) >>> 0;`)
  out = out.replace(/return \(([A-Za-z_$]\w*) >> 22\) \^ \1;/g, (m, name) => `return ((${name} >>> 22) ^ ${name}) >>> 0;`)
  if (/cpu_umul\(/.test(out) && !/function cpu_umul\s*\(/.test(out)) {
    out = `function cpu_umul (left, right) { return $runtime.stdlib.umul(left, right); };\n${out}`
  }
  return out
}

function restoreCraquelureUintHash(transpiled, originalSource, effectId) {
  // filter/craquelure hashes in integers (upstream e3317b04): hash12 shifts the
  // pcg3d word with a uint `>> 8u` that the transpiler emits as a signed JS
  // `>>` (words >= 2^31 sign-extend into negative hashes), and hash22's
  // `pcg3d(...).xy >> uvec2(8u)` pools the full uint32 words into a pooled
  // Float32Array first - float32 spacing above 2^24 already loses the low bits
  // that the following shift needs, so the shift must see the exact words.
  // Every rewrite matches the transpiler's exact emission (pre-pooling form)
  // and is guarded by the upstream GLSL it translates, so a lowering change
  // fails the build instead of shipping a miscompiled kernel.
  if (effectId !== 'filter/craquelure') return transpiled
  const guards = [
    ['pcg3d(uvec3(uvec2(p), 0u)).x >> 8u', 'hash12 unsigned shift'],
    ['pcg3d(uvec3(uvec2(p), uint(seedVal))).xy >> uvec2(8u)', 'hash22 unsigned vector shift'],
    ['(gc + wob) / spacingPx', 'cell-space division'],
  ]
  for (const [needle, label] of guards) {
    if (!originalSource.includes(needle)) throw new Error(`craquelure source changed: ${label}`)
  }
  const rewrites = [
    ['return (cpu_float((pcg3d(cpu_uvec3(cpu_uvec2(p), 0))[0]) >> 8)) / 16777216;',
     'return (cpu_float((pcg3d(cpu_uvec3(cpu_uvec2(p), 0))[0]) >>> 8)) / 16777216;'],
    ['var h = vec2.rshift([], new Float32Array([0, 1].map(function (x, i) { return this[x]}, pcg3d(cpu_uvec3(cpu_uvec2(p), seedVal|0)))), cpu_uvec2(8));',
     'var h = vec2.rshift([], [0, 1].map(function (x, i) { return this[x] >>> 0 }, pcg3d(cpu_uvec3(cpu_uvec2(p), seedVal|0))), cpu_uvec2(8));'],
    // `p = (gc + wob) / spacingPx` divides by a run-time function parameter; the
    // Metal authority compiles it as `a * rcp(spacingPx)`, so route it through
    // $runtime.fdiv like every other run-time divisor (the generic fdiv
    // operation pass only recognizes main/global-scope divisors).
    ['var p = new Float32Array([(gc[0] + wob[0]) / spacingPx, (gc[1] + wob[1]) / spacingPx]);',
     'var p = new Float32Array([$runtime.fdiv(gc[0] + wob[0], spacingPx), $runtime.fdiv(gc[1] + wob[1], spacingPx)]);'],
  ]
  let out = transpiled
  for (const [before, after] of rewrites) {
    if (!out.includes(before)) throw new Error(`craquelure lowering changed: ${before}`)
    out = out.replace(before, after)
  }
  return out
}

function restoreStippleUintSemantics(transpiled, originalSource, effectId) {
  // filter/stipple is fixed-point uint arithmetic. The transpiler loses the
  // uint typing: it emits signed `>>` where GLSL shifts a uint (half of all
  // hash words are >= 2^31 and a signed shift sign-extends them), raw float
  // division where GLSL divides uints (uvec division truncates), and lowers
  // the pointillize cell-anchor multiply `(ivec2(g) - 1) * int(c256)` to a
  // map that returns 0. Every rewrite below matches the transpiler's exact
  // emission (pre-pooling form) and is guarded by the upstream GLSL it
  // translates, so a lowering change fails the build instead of shipping a
  // miscompiled kernel.
  if (effectId !== 'filter/stipple') return transpiled
  const guards = [
    ['.x >> 16u', 'hash16 unsigned shift'],
    ['(n - i * d) << uvec2(12u)) / d', 'vnoise fixed-point division'],
    ['(ivec2(g) - 1) * int(c256)', 'cell anchor multiply'],
    ['(uint(d - radius + aa) << 12u) / uint(2 * aa)', 'edge fixed-point'],
    ['1638u * (65535u - lum16(seedColor))', 'radius shift'],
  ]
  for (const [needle, label] of guards) {
    if (!originalSource.includes(needle)) throw new Error(`stipple source changed: ${label}`)
  }
  const rewrites = [
    ['return (pcg3d(cpu_uvec3(cell, s))[0]) >> 16;', 'return (pcg3d(cpu_uvec3(cell, s))[0]) >>> 16;'],
    ['return (unorm16(c[0]) * 13933 + unorm16(c[1]) * 46872 + unorm16(c[2]) * 4731) >> 16;', 'return (unorm16(c[0]) * 13933 + unorm16(c[1]) * 46872 + unorm16(c[2]) * 4731) >>> 16;'],
    ['return (((t * t) >> 12) * (12288 - cpu_umul(2, t))) >> 12;', 'return (((t * t) >>> 12) * (12288 - cpu_umul(2, t))) >>> 12;'],
    ['var i = new Float32Array([n[0] / d[0], n[1] / d[1]]);', 'var i = new Float32Array([Math.trunc(n[0] / d[0]), Math.trunc(n[1] / d[1])]);'],
    ['var f = vec2.divide([], (vec2.lshift([], (new Float32Array([n[0] - i[0] * d[0], n[1] - i[1] * d[1]])), cpu_uvec2(12))), d);', 'var f = new Float32Array([Math.trunc((((n[0] - i[0] * d[0]) << 12) >>> 0) / d[0]), Math.trunc((((n[1] - i[1] * d[1]) << 12) >>> 0) / d[1])]);'],
    ['var ab = ((hash16(i, s)) * (4096 - ux) + (hash16(vec2.add([], i, cpu_uvec2(1, 0)), s)) * ux) >> 12;', 'var ab = ((hash16(i, s)) * (4096 - ux) + (hash16(vec2.add([], i, cpu_uvec2(1, 0)), s)) * ux) >>> 12;'],
    ['var cd = ((hash16(vec2.add([], i, cpu_uvec2(0, 1)), s)) * (4096 - ux) + (hash16(vec2.add([], i, cpu_uvec2(1, 1)), s)) * ux) >> 12;', 'var cd = ((hash16(vec2.add([], i, cpu_uvec2(0, 1)), s)) * (4096 - ux) + (hash16(vec2.add([], i, cpu_uvec2(1, 1)), s)) * ux) >>> 12;'],
    ['return (ab * (4096 - uy) + cd * uy) >> 12;', 'return (ab * (4096 - uy) + cd * uy) >>> 12;'],
    ['var dk = max((grain * M[k] + 8192) >> 14, 1);', 'var dk = max((cpu_umul(grain, M[k]) + 8192) >>> 14, 1);'],
    ['v += (vnoise(n, cpu_uvec2(dk), s)) >> (k + 1|0);', 'v += (vnoise(n, cpu_uvec2(dk), s)) >>> (k + 1|0);'],
    ['var g = new Float32Array([$runtime.fdiv(center[0], c256), $runtime.fdiv(center[1], c256)]);', 'var g = new Float32Array([Math.trunc(center[0] / c256), Math.trunc(center[1] / c256)]);'],
    ['.map(function (_) {return $runtime.fdiv(_, c256);})', '.map(function (_) {return Math.trunc(_ / c256);})'],
    ['new Float32Array([(h[0] * 9) / 10, (h[1] * 9) / 10])', 'new Float32Array([Math.trunc((h[0] * 9) / 10), Math.trunc((h[1] * 9) / 10)])'],
    ['(cpu_ivec2_vec2(g).map(function (_) {return _ - 1;})).map(function (_) {return 0;})', '(cpu_ivec2_vec2(g).map(function (_) {return _ - 1;})).map(function (_) {return _ * c256;})'],
    ['var radius = 1434 + (1638 * (65535 - lum16(seedColor))) >> 16|0;', 'var radius = 1434 + ((1638 * (65535 - lum16(seedColor))) >>> 16);'],
    ['var t = d <= (radius - aa) ? 0 : (d >= (radius + aa) ? 4096 : ((d - radius + aa|0) << 12) / (2 * aa|0));', 'var t = d <= (radius - aa) ? 0 : (d >= (radius + aa) ? 4096 : Math.trunc((((d - radius + aa|0) << 12) >>> 0) / (2 * aa|0)));'],
    ['grain = (cpu_umul(g256, 92682) + 32768) >> 16;', 'grain = (cpu_umul(g256, 92682) + 32768) >>> 16;'],
    ['var amp = 78643 - ((cpu_umul(39322, l)) >> 16);', 'var amp = 78643 - ((cpu_umul(39322, l)) >>> 16);'],
    ['var clumpNoise = ((fbm(center, g256, s)) * (amp >> 2)) >> 14;', 'var clumpNoise = ((fbm(center, g256, s)) * (amp >>> 2)) >>> 14;'],
    // vnoise's hash22 pools the full uint32 pcg3d words before the
    // `>> uvec2(16u)`; a pooled Float32Array already loses the low bits above
    // 2^24, so shift the exact words: drop the pooled wrapper and force the
    // unsigned bit pattern in the map callback.
    ['var h = vec2.rshift([], new Float32Array([0, 1].map(function (x, i) { return this[x]}, pcg3d(cpu_uvec3(cpu_uvec2_vec2(vec2.add([], cpu_ivec2_vec2(g), cell)), s)))), cpu_uvec2(16));',
     'var h = vec2.rshift([], [0, 1].map(function (x, i) { return this[x] >>> 0 }, pcg3d(cpu_uvec3(cpu_uvec2_vec2(vec2.add([], cpu_ivec2_vec2(g), cell)), s))), cpu_uvec2(16));'],
  ]
  let out = transpiled
  for (const [before, after] of rewrites) {
    if (!out.includes(before)) throw new Error(`stipple lowering changed: ${before}`)
    out = out.replace(before, after)
  }
  return out
}

function restoreIntegerDivision(transpiled, originalSource, effectId) {
  // GLSL int/int division truncates toward zero; the transpiler loses int typing on
  // component-indexed operands (e.g. `int z = pixelCoord.y / volSize;` inside the volume
  // atlas mapping) and emits a raw float64 division, shifting every sampled coordinate.
  // Statement-level rewrites only: `vec[i] / intName`, `intName / intName`, and an int
  // declaration whose ternary branches each divide by an int name, where every name is a
  // provably int-typed GLSL identifier. The billboard depth-merge topology below has its
  // own source-checked exception. Integer casts (`float(x)`) and literals are left
  // untouched. An earlier note here said that filter/spookyTicker's M4/Metal authority
  // matched the untruncated lowering. That match came from its `hash_mix` uint hash,
  // which was then lowered with signed shifts. With the exact uint hash, truncation
  // matches the M4 captures within one byte at every measured size, 8x8 to 97x80
  // (test/fixtures/authority/spookyTicker-m4).
  const intNames = new Set()
  for (const m of originalSource.matchAll(/\buniform\s+int\s+([A-Za-z_$]\w*)/g)) intNames.add(m[1])
  for (const m of originalSource.matchAll(/\bint\s+([A-Za-z_$]\w*)\s*(?:=|;)/g)) intNames.add(m[1])
  for (const m of originalSource.matchAll(/\bivec[234]\s+([A-Za-z_$]\w*)/g)) intNames.add(m[1])
  // `int` function parameters are int-typed GLSL identifiers too: sample_glyph's
  // `int gx = localX / iScale;` (filter/osd) loses its row mapping when the
  // transpiler emits a raw float64 division for the parameter operands.
  for (const m of originalSource.matchAll(/\bint\s+([A-Za-z_$]\w*)\s*(?:,|\))/g)) intNames.add(m[1])
  if (intNames.size === 0) return transpiled
  let out = transpiled.replace(/var ([A-Za-z_$]\w*) = ([A-Za-z_$]\w*)\[(\d+)\] \/ ([A-Za-z_$]\w*);/g, (m, name, vec, idx, divisor) => {
    if (!intNames.has(divisor)) return m
    return `var ${name} = Math.trunc(${vec}[${idx}] / ${divisor});`
  })
  // Statement-level scalar/scalar form (synth3d/shape3d: `int z = yAtlas / volumeSize;` where
  // yAtlas is a scalar int local). Both operands are provably int-typed GLSL identifiers, so
  // GLSL truncates toward zero; the transpiler's raw float64 division shifted every volume
  // z-slice coordinate.
  out = out.replace(/var ([A-Za-z_$]\w*) = ([A-Za-z_$]\w*) \/ ([A-Za-z_$]\w*);/g, (m, name, dividend, divisor) => {
    if (!intNames.has(divisor) || !intNames.has(dividend)) return m
    if (dividend === divisor) return m
    return `var ${name} = Math.trunc(${dividend} / ${divisor});`
  })
  // Ternary form of an int declaration whose branches each divide by an int name
  // (filter/spookyTicker's floor-toward-negative cell index,
  // `int cellX = sx >= 0 ? sx / CELL_W : (sx - CELL_W + 1) / CELL_W;`). GLSL has no
  // implicit int/float conversion, so an int divisor makes each branch an int division.
  // A branch dividend is an int name or a parenthesized expression without nested calls.
  const intDividend = (dividend) => dividend.startsWith('(') || intNames.has(dividend)
  out = out.replace(
    /var ([A-Za-z_$]\w*) = ([^;?:]+) \? ([A-Za-z_$]\w*|\([^()]*\)) \/ ([A-Za-z_$]\w*) : ([A-Za-z_$]\w*|\([^()]*\)) \/ ([A-Za-z_$]\w*);/g,
    (m, name, condition, left, leftDivisor, right, rightDivisor) => {
      if (!intNames.has(name) || !intNames.has(leftDivisor) || !intNames.has(rightDivisor)) return m
      if (!intDividend(left) || !intDividend(right)) return m
      return `var ${name} = ${condition} ? Math.trunc(${left} / ${leftDivisor}) : Math.trunc(${right} / ${rightDivisor});`
    },
  )
  if (effectId.startsWith('tiles/') || effectId === 'vj/rootMemory') {
    // Keep the integer quotient inside a float cast or an address expression.
    for (const [, name, divisor] of originalSource.matchAll(/\b(\w+) \/ (\d+)\b(?!\.)/g)) {
      if (!intNames.has(name)) continue
      const division = new RegExp('\\b' + name + ' / ' + divisor + '\\b(?!\\.)', 'g')
      out = out.replace(division, 'Math.trunc($&)')
    }
  }
  if (effectId === 'synth/testPattern') {
    // The numbered checkerboard divides an int digit accumulator in place.
    // Raw JS `/=` leaves a fractional digit and drops glyph-table lookups.
    if (!originalSource.includes('int temp = number;') || !originalSource.includes('temp /= 10;')) {
      throw new Error('testPattern digit division source changed')
    }
    if (!out.includes('\ttemp /= 10;')) throw new Error('testPattern digit division lowering changed')
    out = out.replace('\ttemp /= 10;', '  temp = Math.trunc(temp / 10);')
  }
  if (effectId === 'render/pointsBillboardRender' && originalSource.includes('int start = (index / (2 * runLength)) * (2 * runLength);')) {
    // The merge run's start and binary-search midpoint are GLSL int expressions.
    // Leaving either fractional changes the partition and duplicates depth keys.
    const rewrites = [
      ['var start = (index / (2 * runLength)) * (2 * runLength);', 'var start = Math.trunc(index / (2 * runLength)) * (2 * runLength);'],
      ['var mid = (low + high) / 2;', 'var mid = Math.trunc((low + high) / 2);'],
    ]
    if (!originalSource.includes('int mid = (low + high) / 2;')) throw new Error('Billboard depth merge midpoint source changed')
    for (const [before, after] of rewrites) {
      if (!out.includes(before)) throw new Error(`Billboard depth merge lowering changed: ${before}`)
      out = out.replace(before, after)
    }
  }
  return out
}

// GLSL `uint(A) <op> uint(B)` flattens to the raw JS `A|0 <op> B|0`. `|` binds
// looser than every arithmetic and comparison operator, so the left cast's
// `|0` never closes at its own operand: the operator and the right operand
// merge into it (octaveWarp's `uint(abs(p.x) * 2.0) + uint(p.x < 0.0)`
// evaluated as the comparison `(abs(p.x) * 2 + p.x) < 0` — a 0/1 flag instead
// of a hash seed). Parenthesize each flattened cast unit so the emitted
// expression reproduces the GLSL tree. Only sources containing a both-cast
// pair are touched; literal left casts emit without `|0` and already parse
// correctly (the LCG constants), and every rewrite must find the transpiler's
// verbatim operand emission (component swizzles become indexed reads) or the
// build fails instead of shipping a silently miscompiled kernel.
function preserveUintCastOperands(transpiled, originalSource) {
  if (!/\buint\s*\(/.test(originalSource)) return transpiled
  const calls = []
  for (const open of originalSource.matchAll(/\buint\s*\(/g)) {
    let depth = 1
    let cursor = open.index + open[0].length
    while (cursor < originalSource.length && depth > 0) {
      if (originalSource[cursor] === '(') depth += 1
      else if (originalSource[cursor] === ')') depth -= 1
      cursor += 1
    }
    if (depth !== 0) break
    calls.push({ outerStart: open.index, innerStart: open.index + open[0].length, innerEnd: cursor - 1 })
  }
  const emitted = (expression) => expression.replace(/\.([xyzw])\b/g, (_, component) => `[${'xyzw'.indexOf(component)}]`)
  const escaped = (text) => text.replace(/[^A-Za-z0-9_ ]/g, (char) => `\\${char}`)
  const literal = (expression) => /^-?\s*\d+(?:\.\d+)?\s*$/.test(expression)
  let output = transpiled
  for (let index = 0; index + 1 < calls.length; index += 1) {
    const between = originalSource.slice(calls[index].innerEnd + 1, calls[index + 1].outerStart)
    const operator = between.match(/^\s*([+\-*/%])\s*$/)?.[1]
    if (!operator) continue
    const leftInner = originalSource.slice(calls[index].innerStart, calls[index].innerEnd)
    const rightInner = originalSource.slice(calls[index + 1].innerStart, calls[index + 1].innerEnd)
    index += 1
    if (literal(leftInner)) continue
    const left = emitted(leftInner)
    const right = emitted(rightInner)
    const rightUnit = literal(rightInner) ? right : `(${right}|0)`
    const needle = new RegExp(`(?<![A-Za-z0-9_.$)\\]])${escaped(left)}\\|0\\s*${escaped(operator)}\\s*${escaped(right)}(?:\\|0)?(?![A-Za-z0-9_.$])`)
    if (!needle.test(output)) {
      throw new Error(`Unable to preserve uint cast operands for GLSL \`uint(${leftInner}) ${operator} uint(${rightInner})\`: the flattened emission was not found`)
    }
    output = output.replace(needle, () => `(${left}|0) ${operator} ${rightUnit}`)
  }
  return output
}

function preserveIntCastPrecedence(transpiled) {
  const operatorAfterCast = /^(?:\s*)(?:[+\-*/%^]|<<|>>)/
  let output = transpiled
  for (let cast = output.indexOf('|0'); cast !== -1; cast = output.indexOf('|0', cast + 3)) {
    if (!operatorAfterCast.test(output.slice(cast + 2))) continue
    let start = cast - 1
    while (start >= 0 && /\s/.test(output[start])) start -= 1
    if (output[start] === ')' || output[start] === ']') {
      const close = output[start]
      const open = close === ')' ? '(' : '['
      let depth = 1
      start -= 1
      while (start >= 0 && depth > 0) {
        if (output[start] === close) depth += 1
        else if (output[start] === open) depth -= 1
        start -= 1
      }
      while (start >= 0 && /[A-Za-z0-9_$\.]/.test(output[start])) start -= 1
      start += 1
    } else {
      while (start >= 0 && /[A-Za-z0-9_$\.]/.test(output[start])) start -= 1
      start += 1
    }
    output = `${output.slice(0, start)}(${output.slice(start, cast + 2)})${output.slice(cast + 2)}`
    cast += 2
  }
  return output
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

// GLSL `vecN == vecN` is one bool, true when every component is equal; `!=` is
// true when any component differs. glsl-transpiler emits both as a component-wise
// `new Float32Array([a[0] == b[0], ...])`, an object that is always truthy, so every
// ternary and `if` on a vector comparison took its first branch: lensDistortion's
// tint never applied, the coalesce/refract/feedback dodge and burn blends always
// kept one input, colorLab's channel masks and render3d's first-voxel normal test
// were constant. Each such literal reduces to the scalar GLSL result. A bvec
// constructor (`bvec3(x == y, ...)`) keeps its array: the transpiler emits it with a
// `.map(bool)` suffix, and the `equal()`/`notEqual()` builtins are function calls.
function splitTopLevel(text) {
  const parts = []
  let depth = 0
  let begin = 0
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if ('([{'.includes(character)) depth += 1
    else if (')]}'.includes(character)) depth -= 1
    else if (character === ',' && depth === 0) {
      parts.push(text.slice(begin, index))
      begin = index + 1
    }
  }
  parts.push(text.slice(begin))
  return parts
}

function topLevelComparison(expression) {
  let depth = 0
  let found = null
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index]
    if ('([{'.includes(character)) depth += 1
    else if (')]}'.includes(character)) depth -= 1
    else if (depth === 0) {
      if ('?&|'.includes(character)) return null
      const pair = expression.slice(index, index + 2)
      if ((pair === '==' || pair === '!=') && expression[index + 2] !== '=') {
        if (found) return null
        found = pair
        index += 1
      }
    }
  }
  return found
}

function reduceVectorEquality(transpiled) {
  const marker = 'new Float32Array(['
  let output = ''
  let cursor = 0
  for (let start = transpiled.indexOf(marker); start >= 0; start = transpiled.indexOf(marker, cursor)) {
    const open = start + marker.length - 1
    let depth = 0
    let close = -1
    for (let index = open; index < transpiled.length; index += 1) {
      const character = transpiled[index]
      if ('([{'.includes(character)) depth += 1
      else if (')]}'.includes(character)) {
        depth -= 1
        if (depth === 0) {
          close = index
          break
        }
      }
    }
    const elements = close > open ? splitTopLevel(transpiled.slice(open + 1, close)) : []
    const operators = elements.map(topLevelComparison)
    const operator = operators[0]
    const reducible = elements.length >= 2 && transpiled[close + 1] === ')' &&
      !transpiled.startsWith('.map(', close + 2) &&
      (operator === '==' || operator === '!=') && operators.every((each) => each === operator)
    if (!reducible) {
      output += transpiled.slice(cursor, open + 1)
      cursor = open + 1
      continue
    }
    const joined = elements.map((element) => reduceVectorEquality(element.trim())).join(operator === '==' ? ' && ' : ' || ')
    output += `${transpiled.slice(cursor, start)}(${joined})`
    cursor = close + 2
  }
  return output + transpiled.slice(cursor)
}

function poolLocalVectors(transpiled) {
  let depth = 0
  return transpiled.split('\n').map((line) => {
    let pooled = line
    if (depth > 0) {
      pooled = pooled
        .replace(/new Float32Array/g, 'new $runtime.PooledFloat32Array')
        .replace(/([A-Za-z_$]\w*) = \1\.slice\(\);/g, '$1 = $runtime.copy($1);')
    }
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length
    return pooled
  }).join('\n')
}

function scalarizeNoise4dHash(transpiled) {
  const hash = transpiled.match(/^function hash4 \(p, k\) \{\n([\s\S]*?)^\};$/m)
  const vectorSetup = [
    '\tp = $runtime.copy(p);',
    '\tk = $runtime.copy(k);',
    '\tvar cpuSeedOffset = cpu_float((seed) * 0.10000000149011612);',
    '\tvar cpuLatticeOffset = new $runtime.PooledFloat32Array([k[0] + cpuSeedOffset, k[1] + cpuSeedOffset, k[2] + cpuSeedOffset, k[3] + cpuSeedOffset]);',
    '\tvar ps = new $runtime.PooledFloat32Array([p[0] + cpuLatticeOffset[0], p[1] + cpuLatticeOffset[1], p[2] + cpuLatticeOffset[2], p[3] + cpuLatticeOffset[3]]);',
    '\tvar q = cpu_uvec4_vec4(cpu_ivec4_vec4(new $runtime.PooledFloat32Array([ps[0] * 1000, ps[1] * 1000, ps[2] * 1000, ps[3] * 1000])).map(function (_) {return _ + 65536;}));',
    '',
  ].join('\n')
  if (!hash?.[1].startsWith(vectorSetup)) throw new Error('Noise3D hash4 quantization changed')

  // The input copies and intermediate Float32Array stores round separately.
  // The signed offset wraps again in the uint32 cast, so only its low 32 bits survive.
  const setup = [
    '\tvar cpuSeedOffset = cpu_float((seed) * 0.10000000149011612);',
    ...[0, 1, 2, 3].flatMap((lane) => [
      `\tvar lattice${lane} = cpu_float(cpu_float(k[${lane}]) + cpuSeedOffset);`,
      `\tvar point${lane} = cpu_float(cpu_float(p[${lane}]) + lattice${lane});`,
      `\tvar q${lane} = ((cpu_float(point${lane} * 1000) | 0) + 65536) >>> 0;`,
    ]),
  ]

  // Keep the mix expressions and their evaluation order, including reads of updated lanes.
  const mix = hash[1].slice(vectorSetup.length)
    .replace(/\bq\[([0-3])\]/g, 'q$1')
    .replace(/, q\);/g, ');')
  if (/\bq\b/.test(mix)) throw new Error('Noise3D hash4 mix changed')
  const scalarBody = `${setup.join('\n')}\n${mix}`.replace(/^\t/gm, '  ')
  return transpiled.replace(hash[0], `function hash4 (p, k) {\n${scalarBody}};`)
}

function preserveMedianUnsignedSemantics(transpiled) {
  // These helpers only read their uvec2 arguments. The transpiler's default
  // vec2 parameter copies would coerce the normalized unsigned arrays through
  // Float32Array and round their packed 32-bit ordering keys.
  const patterns = [
    /(function lessRecord \([^)]*\) \{\s*)a = a\.slice\(\);\s*b = b\.slice\(\);/,
    /(function unpackRecordRgb \([^)]*\) \{\s*)major = major\.slice\(\);/,
  ]
  let output = transpiled
  for (const pattern of patterns) {
    if (!pattern.test(output)) throw new Error('Unable to preserve median unsigned parameter values')
    output = output.replace(pattern, '$1')
  }
  // Both 16-bit half-word rotations operate on GLSL uint values. JavaScript's
  // arithmetic right shift sign-extends packed words whose high bit is set.
  for (const helper of ['packRecordMajor', 'unpackRecordRgb']) {
    const pattern = new RegExp(`function ${helper} \\([^)]*\\) \\{[\\s\\S]*?\\n\\};`)
    const match = output.match(pattern)
    if (!match) throw new Error(`Unable to find median ${helper} helper`)
    const shiftCount = [...match[0].matchAll(/ >> 16/g)].length
    if (shiftCount !== 1) throw new Error(`Expected one packed-word shift in median ${helper}, found ${shiftCount}`)
    output = output.replace(pattern, match[0].replace(' >> 16', ' >>> 16'))
  }
  return output
}

function preserveVectorAssignmentReads(source) {
  let assignmentIndex = 0
  return source.replace(
    /^(\s*)([A-Za-z_]\w*)\s*=\s*((?:[biu]?vec[234])\s*\([^;\n]*\)[^;\n]*)\s*;$/gm,
    (statement, indent, target, expression) => {
      if (!new RegExp(`\\b${target}\\.[xyzwrgba]`).test(expression)) return statement
      const type = expression.match(/^([biu]?vec[234])\s*\(/)?.[1]
      if (!type) return statement
      const temporary = `cpu_vector_assignment_${assignmentIndex++}`
      return `${indent}${type} ${temporary} = ${expression};\n${indent}${target} = ${temporary};`
    },
  )
}

function preserveMatrixSelfAssignments(source) {
  let assignmentIndex = 0
  return source.replace(
    /^(\s*)([A-Za-z_]\w*)\s*=\s*(mat([234])\s*\([^;\n]*\)\s*\*\s*\2)\s*;$/gm,
    (_, indent, target, expression, width) => {
      const temporary = `cpu_matrix_assignment_${assignmentIndex++}`
      return `${indent}vec${width} ${temporary} = ${expression};\n${indent}${target} = ${temporary};`
    },
  )
}

function preserveTextureScalarSwizzles(source) {
  const components = { r: 0, g: 1, b: 2, a: 3 }
  const used = new Set()
  const call = /\b(texture|texelFetch)\s*\(/g
  let cursor = 0
  let output = ''
  for (let match = call.exec(source); match; match = call.exec(source)) {
    const open = source.indexOf('(', match.index)
    let depth = 1
    let close = open + 1
    while (close < source.length && depth > 0) {
      if (source[close] === '(') depth += 1
      else if (source[close] === ')') depth -= 1
      close += 1
    }
    if (depth !== 0) throw new Error(`Unbalanced ${match[1]} call while preserving scalar swizzle`)
    const suffix = source.slice(close).match(/^\s*\.([rgba])\b/)
    if (!suffix) continue
    const helper = `cpu_${match[1]}_${suffix[1]}`
    used.add(`${match[1]}:${suffix[1]}`)
    output += source.slice(cursor, match.index) + helper + source.slice(open, close)
    cursor = close + suffix[0].length
    call.lastIndex = cursor
  }
  if (used.size === 0) return source
  output += source.slice(cursor)
  const helpers = [...used].map((entry) => {
    const [name, component] = entry.split(':')
    const index = components[component]
    if (name === 'texture') {
      return `float cpu_texture_${component}(sampler2D samplerValue, vec2 coordValue) { vec4 cpuSample = texture(samplerValue, coordValue); return cpuSample[${index}]; }`
    }
    return `float cpu_texelFetch_${component}(sampler2D samplerValue, ivec2 coordValue, int lodValue) { vec4 cpuSample = texelFetch(samplerValue, coordValue, lodValue); return cpuSample[${index}]; }`
  }).join('\n')
  return `${helpers}\n${output}`
}

function preserveFloatCasts(source) {
  if (!/\bfloat\s*\(/.test(source)) return source
  return `float cpu_float(float value) { return value; }\n${source.replace(/\bfloat\s*\(/g, 'cpu_float(')}`
}

function preserveScalarFloatDeclarations(source) {
  // A GLSL scalar declaration writes a float32 register. glsl-transpiler
  // otherwise leaves that local in a JavaScript float64, which is observably
  // wrong before fract/floor at large magnitudes.
  return source.replace(
    /^(\s*)((?:const\s+)?float\s+[A-Za-z_]\w*\s*=\s*)([^;\n]+);$/gm,
    (_, indent, declaration, expression) => `${indent}${declaration}float(${expression});`,
  )
}

function lowerPaletteStructArray(source) {
  const declaration = source.match(
    /const PaletteEntry PALETTES\[PALETTE_COUNT\] = PaletteEntry\[PALETTE_COUNT\]\(([\s\S]*?)\n\);/,
  )
  if (!declaration) throw new Error('Unable to locate canonical palette3d struct array')
  const entries = [...declaration[1].matchAll(
    /PaletteEntry\(\s*(vec4\([^)]*\))\s*,\s*(vec4\([^)]*\))\s*,\s*(vec4\([^)]*\))\s*,\s*(vec4\([^)]*\))\s*\)/g,
  )]
  if (entries.length !== 55) throw new Error(`Expected 55 canonical palette3d entries, found ${entries.length}`)
  const selectorNames = ['cpuPaletteAmp', 'cpuPaletteFreq', 'cpuPaletteOffset', 'cpuPalettePhase']
  const selectors = selectorNames.map((name, fieldIndex) =>
    `vec4 ${name}(int index) {\n` +
    entries.slice(0, -1).map((entry, index) => `    if (index == ${index}) return ${entry[fieldIndex + 1]};`).join('\n') +
    `\n    return ${entries.at(-1)[fieldIndex + 1]};\n}`,
  ).join('\n')
  return source
    .replace(/struct PaletteEntry \{[\s\S]*?\n\};\n/, '')
    .replace(declaration[0], selectors)
    .replace(
      'PaletteEntry entry = PALETTES[paletteIndex - 1];',
      'int cpuPaletteIndex = paletteIndex - 1;\n' +
      '    vec4 entryAmp = cpuPaletteAmp(cpuPaletteIndex);\n' +
      '    vec4 entryFreq = cpuPaletteFreq(cpuPaletteIndex);\n' +
      '    vec4 entryOffset = cpuPaletteOffset(cpuPaletteIndex);\n' +
      '    vec4 entryPhase = cpuPalettePhase(cpuPaletteIndex);',
    )
    .replaceAll('entry.amp', 'entryAmp')
    .replaceAll('entry.freq', 'entryFreq')
    .replaceAll('entry.offset', 'entryOffset')
    .replaceAll('entry.phase', 'entryPhase')
}

// glsl-transpiler distributes a whole-vector `==`/`!=` per component, and once
// that is combined with || or && no JavaScript form recovers the GLSL meaning:
// colorLab's `coord.xy == vec2(1.0) || coord.xy == vec2(3.0)` became
// `[(x == 1) || (x == 3), (y == 1) || (y == 3)]`, true for (1, 3). Every vector
// comparison in the catalog tests an identifier or swizzle against a vecN
// literal, so those become all(equal()) and any(notEqual()) before transpiling.
// reduceVectorEquality below still reduces any other comparison literal.
function lowerVectorEquality(source) {
  return source.replace(/\b([A-Za-z_]\w*(?:\.\w+)*)\s*(==|!=)\s*(vec[234]\s*\([^()]*\))/g, (match, left, operator, right) =>
    operator === '==' ? `all(equal(${left}, ${right}))` : `any(notEqual(${left}, ${right}))`)
}

// The seeded 3D hashes start with `p + float(seed) * 0.1`. In the lattice
// hashes (noise3d, cell3d) `ivec(p * 1000.0)` follows, so every
// input lands next to an integer multiple of 0.001 and the float32 rounding of
// that sum decides the word. The authority (ANGLE Metal on Apple M4) evaluates
// the sum in its own order:
// - the seed product is rounded to float32 before any add (it is one uniform
//   shared by every hash call, never fused into an fma);
// - the compile-time constants of the call (the noise corner offset, the
//   127.1/269.5/419.2 gradient offsets, cell3d's unrolled x neighbor offset)
//   fold in float32, then add to the seed term, and the lattice coordinate is
//   added last: R(base + R(R(constant) + seed term));
// - cell3d's y and z neighbor offsets behave as runtime loop values: they add
//   to the coordinate first, then the seed term: R(R(base + offset) + seed term).
// Float32 readbacks of the authority's hash outputs decode the words its
// noise3d and cell3d volumes use. With this model the CPU 16^3 volumes match the
// authority's vol0 readbacks within one 8-bit step for seeds 0-10, 13, 42, 50,
// 51 and 99. reactionDiffusion3d and cellularAutomata3d seed with a
// fract-based hash, lowered below.
function lowerSeededLatticeHashes(effectId, source) {
  const replaceOnce = (text, from, to) => {
    if (!text.includes(from)) throw new Error(`${effectId}: seeded lattice hash source changed (${from.split('\n')[0]})`)
    return text.replace(from, to)
  }
  if (effectId === 'synth3d/noise3d') {
    source = replaceOnce(source,
      'float hash4(vec4 p) {\n    vec4 ps = p + (seed) * 0.1;',
      'float hash4(vec4 p, vec4 k) {\n' +
      '    float cpuSeedOffset = float((seed) * 0.1);\n' +
      '    vec4 cpuLatticeOffset = k + cpuSeedOffset;\n' +
      '    vec4 ps = p + cpuLatticeOffset;')
    source = replaceOnce(source,
      'vec4 grad4(vec4 p) {\n    float h1 = hash4(p);\n    float h2 = hash4(p + 127.1);\n    float h3 = hash4(p + 269.5);\n    float h4 = hash4(p + 419.2);',
      'vec4 grad4(vec4 p, vec4 k) {\n    float h1 = hash4(p, k);\n    float h2 = hash4(p, k + 127.1);\n    float h3 = hash4(p, k + 269.5);\n    float h4 = hash4(p, k + 419.2);')
    let corners = 0
    source = source.replace(/grad4\(vec4\(i\.xyz, (iw[01])\) \+ (vec4\([01],[01],[01],0\))\)/g, (_, w, corner) => {
      corners += 1
      return `grad4(vec4(i.xyz, ${w}), ${corner})`
    })
    if (corners !== 16) throw new Error(`${effectId}: expected 16 noise4D corner hashes, found ${corners}`)
  }
  if (effectId === 'synth3d/cell3d') {
    source = replaceOnce(source,
      'vec3 hash3(vec3 p) {\n    p = p + (seed) * 0.1;',
      'vec3 hash3(vec3 base, vec3 neighbor) {\n' +
      '    float cpuSeedOffset = float((seed) * 0.1);\n' +
      '    vec3 cpuCellPos = base + neighbor;\n' +
      '    vec3 p = vec3(base.x + float(neighbor.x + cpuSeedOffset), cpuCellPos.y + cpuSeedOffset, cpuCellPos.z + cpuSeedOffset);')
    source = replaceOnce(source, 'vec3 randomOffset = hash3(cellPos);', 'vec3 randomOffset = hash3(i, neighbor);')
  }
  if (effectId === 'synth3d/reactionDiffusion3d' || effectId === 'synth3d/cellularAutomata3d') {
    // The seeding hash takes the voxel coordinate with no constant offset, so
    // only the rounded seed term applies. The shader reads only the returned
    // hash, and the authority sums (p.x + d) + (p.y + d) as (p.x + p.y) + (d + d),
    // rounding each step in float32. Float32 readbacks of the hash for every voxel
    // of a 32^3 volume (seeds 1, 2, 3, 7, 9, 13, 42) match this form exactly.
    source = replaceOnce(source,
      'float hash3(vec3 p) {\n' +
      '    p = p + (seed) * 0.1;\n' +
      '    p = fract(p * vec3(0.1031, 0.1030, 0.0973));\n' +
      '    p += dot(p, p.yxz + 33.33);\n' +
      '    return fract((p.x + p.y) * p.z);\n' +
      '}',
      'float hash3(vec3 p) {\n' +
      '    p = p + float((seed) * 0.1);\n' +
      '    p = fract(p * vec3(0.1031, 0.1030, 0.0973));\n' +
      '    float cpuHashDot = dot(p, p.yxz + 33.33);\n' +
      '    return fract(float(float(float(p.x + p.y) + float(cpuHashDot + cpuHashDot)) * float(p.z + cpuHashDot)));\n' +
      '}')
  }
  return source
}

function adaptCanonicalSource(effectId, source) {
  source = lowerVectorEquality(source)
  source = lowerSeededLatticeHashes(effectId, source)
  if (effectId === 'points/physical' && source.includes('float noise2D(')) {
    // The wandering lattice crosses zero as time advances. Metal saturates
    // negative float-to-uint conversions there, while JS bitwise casts wrap.
    const lattice = 'int n = int(i.x) + int(i.y) * 57;'
    if (!source.includes(lattice)) throw new Error('points/physical noise lattice changed')
    source = source.replace(lattice, `i = max(i, vec2(0.0));\n    ${lattice}`)
  }
  // Metal's fast math reassociates the mirror-wrap idiom
  // `mod(x + 1.0, 2.0) - 1.0` into `x - 2.0 * floor((x + 1.0) * 0.5)`, so
  // the `+ 1.0` never rounds the coordinate before the `- 1.0` cancels it
  // (filter/reverb's wrapped coordinates on the M4 matched this form for all
  // 192 measured values and the literal form for 124). The literal form
  // loses the low bits of x near 0 and moves its sampled texel at sizes that
  // are not powers of two.
  source = source.replace(
    /\bmod\(\s*([A-Za-z_]\w*(?:\.[xyzw]{1,4})?)\s*\+\s*1\.0\s*,\s*2\.0\s*\)\s*-\s*1\.0\b/g,
    '($1 - 2.0 * floor(($1 + 1.0) * 0.5))',
  )
  // glsl-transpiler flattens these common hash swizzles into scalar JS inside
  // one typed-array constructor, erasing the float32 operation boundaries
  // between the add and multiply. Explicit float casts retain the GLSL hash
  // result while still compiling to allocation-free Math.fround calls.
  source = source
    .replaceAll(
      'if (hit.dist > 0.0) {',
      'float cpuVoxelHitDist = hit.dist;\n        if (cpuVoxelHitDist > 0.0) {',
    )
    .replaceAll(
      'return fract((p3.x + p3.y) * p3.z);',
      'return fract(float(float(p3.x + p3.y) * p3.z));',
    )
    .replaceAll(
      'return fract((p3.xx + p3.yz) * p3.zy);',
      'return fract(vec2(float(float(p3.x + p3.y) * p3.z), float(float(p3.x + p3.z) * p3.y)));',
    )
  if (effectId === 'filter/extrude') {
    // The Metal compile keeps the block height scale `s` in float32 and
    // reassociates the top-face test `P - faceCenter`, with faceCenter =
    // imgCenter + (cellC - imgCenter) * s, into (P - imgCenter) -
    // (cellC - imgCenter) * s. On the centre row and column of an odd-sized
    // image P - imgCenter is 0, the face edge test is an exact tie, and the
    // literal form decides it differently (measured on the M4 for every pixel
    // of 41x23 and 41x41 frames).
    const scale = 'float s = 1.0 + h * (depth / 100.0) * 0.4;'
    const topHit = 'bool topHit = all(lessThanEqual(abs(P - faceCenter), faceHalf));'
    if (!source.includes(scale) || !source.includes(topHit)) throw new Error('filter/extrude block face source changed')
    source = source
      .replace(scale, 'float s = float(1.0 + h * (depth / 100.0) * 0.4);')
      .replace(topHit, 'bool topHit = all(lessThanEqual(abs((P - imgCenter) - (cellC - imgCenter) * s), faceHalf));')
  }
  if (effectId === 'render/renderLandscape3d') {
    source = source
      .replaceAll(
        'if (hit.distance < 0.0) return;',
        'float hitDist = hit.distance;\n        if (hitDist < 0.0) return;',
      )
      .replaceAll('if (hit.distance > distance)', 'if (hitDist > distance)')
      .replaceAll('hit.distance / 320.0', 'hitDist / 320.0')
      .replaceAll('hit.distance / (size * 4.0)', 'hitDist / (size * 4.0)')
  }
  source = source.replace(
    /^(\s*)i1 = \(x0\.x > x0\.y\) \? vec2\(1\.0, 0\.0\) : vec2\(0\.0, 1\.0\);$/gm,
    '$1if (x0.x > x0.y) { i1 = vec2(1.0, 0.0); } else { i1 = vec2(0.0, 1.0); }',
  )
  if (effectId === 'filter/median') {
    // Canonical normalization represents uvec2 declarations as vec2 plus
    // unsigned constructor helpers. Initialize the fixed record array through
    // that helper so packed uint keys do not get rounded by Float32Array.
    const majorRecordInitializer = Array.from({ length: 49 }, () => 'cpu_uvec2(0.0)').join(', ')
    source = source
      .replace(
        'vec2 majorRecords[49];',
        `vec2 majorRecords[49] = vec2[49](${majorRecordInitializer});`,
      )
      .replace(
        /float b = unpackHalf2x16\(blue\)\.x;/,
        'vec2 unpackedBlue = unpackHalf2x16(blue);\n    float b = unpackedBlue.x;',
      )
      .replace(
        /int medianIndex = 49 \/ 2;\s*int left = 0;\s*int right = 49 - 1;/,
        'int activeCount = (RADIUS * 2 + 1) * (RADIUS * 2 + 1);\n    int medianIndex = (activeCount - 1) >> 1;\n    int left = 0;\n    int right = activeCount - 1;',
      )
      .replace(
        'vec2 pivotMajor = majorRecords[medianIndex];',
        'vec2 pivotMajor = cpu_uvec2(majorRecords[medianIndex].x, majorRecords[medianIndex].y);',
      )
      .replace(
        'vec2 temporaryMajor = majorRecords[scanLeft];',
        'vec2 temporaryMajor = cpu_uvec2(majorRecords[scanLeft].x, majorRecords[scanLeft].y);',
      )
  }
  if (effectId === 'filter/outline') {
    source = source.replace(
      /samples\[idx\] = texelFetch\(valueTexture, ivec2\(sampleX, sampleY\), 0\)\.r;/,
      'vec4 sampleValue = texelFetch(valueTexture, ivec2(sampleX, sampleY), 0);\n            samples[idx] = sampleValue.r;',
    )
  }
  if (effectId === 'synth/curl') {
    source = source.replace(
      /curl = tanh\(curl \* intensity\) \* 0\.5 \+ 0\.5;/,
      'curl = vec3(tanh(curl.x * intensity) * 0.5 + 0.5, tanh(curl.y * intensity) * 0.5 + 0.5, tanh(curl.z * intensity) * 0.5 + 0.5);',
    )
  }
  if (effectId === 'synth/remap') {
    source = source.replace('getZonePack(zoneIdx, vertIdx / 2)', 'getZonePack(zoneIdx, vertIdx >> 1)')
  }
  if (effectId === 'render/pointsBillboardRender') {
    // glsl-transpiler attaches its vector-copy reducer only to the false arm
    // of this ternary, leaving outRGB unchanged when outAlpha is positive.
    source = source.replace(
      'outRGB = outAlpha > 0.0 ? outRGB_pre / outAlpha : vec3(0.0);',
      'if (outAlpha > 0.0) { outRGB = outRGB_pre / outAlpha; } else { outRGB = vec3(0.0); }',
    )
  }
  if (effectId === 'filter/smooth') {
    source = source.replace(
      'sum += texelFetch(inputTex, clamp(coord + cpu_ivec2(dx, dy), cpu_ivec2(0), maxC), 0) * w;',
      'vec4 weightedSample = texelFetch(inputTex, clamp(coord + cpu_ivec2(dx, dy), cpu_ivec2(0), maxC), 0);\n            sum += vec4(weightedSample.r * w, weightedSample.g * w, weightedSample.b * w, weightedSample.a * w);',
    )
  }
  if (effectId === 'synth/polygon') {
    source = source.replace(
      'float m = smoothstep(radius, radius - smoothing, d);',
      'float m = smoothing == 0.0 ? (d <= radius ? 1.0 : 0.0) : smoothstep(radius, radius - smoothing, d);',
    )
  }
  if (effectId === 'mixer/cellSplit') {
    source = source.replace(
      'if (cellId == nearestCell) continue;',
      'if (cellId.x == nearestCell.x && cellId.y == nearestCell.y) continue;',
    )
  }
  if (effectId === 'synth/newton') {
    source = source
      .replace('cHi = p.center.xy + vec2(centerHiX, centerHiY);', 'cHi = vec2(p.center.x, p.center.y) + vec2(centerHiX, centerHiY);')
      .replace('cLo = p.center.zw + vec2(centerLoX, centerLoY);', 'cLo = vec2(p.center.z, p.center.w) + vec2(centerLoX, centerLoY);')
  }
  if (effectId === 'classicNoisedeck/shapes3d') {
    // glsl-transpiler resolves `data.repeatSpacing` as the owning TransformData
    // struct when it participates directly in vector division. Copying the
    // scalar member to a local preserves the GLSL operation and its type.
    source = source.replaceAll(
      'p -= data.repeatSpacing * round(p / data.repeatSpacing);',
      'float cpuRepeatSpacing = data.repeatSpacing;\n        p -= cpuRepeatSpacing * round(p / cpuRepeatSpacing);',
    )
  }
  if (effectId === 'filter3d/palette3d') {
    // glsl-transpiler cannot lower a constant array of structs and silently
    // emits constant vec4 arrays as empty arrays. Selector functions retain
    // the same dynamic lookup and every canonical field value.
    source = lowerPaletteStructArray(source)
  }
  if (['render/render3d', 'render/renderCubemap3d', 'render/renderLit3d'].includes(effectId)) {
    // As with TransformData above, glsl-transpiler assigns the owning hit
    // struct's type to a scalar member used inside arithmetic. Typed locals
    // make the scalar boundary explicit without changing the raymarch.
    source = source
      .replaceAll(
        'result.dist = (tLo + tHi) * 0.5;\n            result.pos = ro + rd * result.dist;',
        'float cpuResultDist = (tLo + tHi) * 0.5;\n            result.dist = cpuResultDist;\n            result.pos = ro + rd * cpuResultDist;',
      )
      .replaceAll(
        'vec3 p = ro + rd * hit.dist;',
        'float cpuHitDist = hit.dist;\n            vec3 p = ro + rd * cpuHitDist;',
      )
      .replaceAll(
        'depth = hit.dist / MAX_DIST;',
        'float cpuHitDepth = hit.dist;\n            depth = cpuHitDepth / MAX_DIST;',
      )
  }
  if (effectId === 'filter/chrome' && source.includes('vec2 dirPx =')) {
    // Metal lowers `smoothness / 100.0` to float32 reciprocal multiplication
    // `float(smoothness) * float(1.0 / 100.0)`. At smoothness=40 this produces
    // radius=6.9999995 (6 taps instead of 7); verified across neighboring
    // smoothness values on Apple M4 ANGLE Metal.
    const ratio = 'mix(1.0, 16.0, smoothness / 100.0)'
    if (!source.includes(ratio)) throw new Error('filter/chrome blur radius source changed')
    source = source.replace(ratio, 'mix(1.0, 16.0, float(float(smoothness) * float(1.0 / 100.0)))')
  }
  if (effectId === 'filter/rotate') {
    // Metal lowers `-angle * TAU / 360.0` by folding the constant factor
    // `TAU * float(1.0 / 360.0)` before multiplying `-angle`.
    const radExpr = 'rotate2D(-angle * TAU / 360.0)'
    if (!source.includes(radExpr)) throw new Error('filter/rotate angle expression changed')
    source = source.replace(radExpr, 'rotate2D(float(-angle * float(TAU * float(1.0 / 360.0))))')
  }
  if (effectId === 'synth/noise') {
    const simplexX0 = 'vec2 x0 = uv - i + dot(i, C.xx);'
    const periodicLegacy = 'return map(cos(p * 6.28318530718), -1.0, 1.0, 0.0, 1.0);'
    const periodicFma = 'return cos(p * 6.28318530718) * 0.5 + 0.5;'
    const periodicFmaTau = 'return cos(p * TAU) * 0.5 + 0.5;'
    const periodicSrc = source.includes(periodicLegacy)
      ? periodicLegacy
      : (source.includes(periodicFma) ? periodicFma : (source.includes(periodicFmaTau) ? periodicFmaTau : null))
    const periodicDst = periodicSrc === periodicLegacy
      ? 'return map(cos(float(p * 6.28318530718)), -1.0, 1.0, 0.0, 1.0);'
      : 'return cos(float(p * 6.28318530718)) * 0.5 + 0.5;'
    const octave = [
      'vec3 generate_octave(vec2 st, vec2 freq, float s, float blend, float layer) {',
      '    vec3 color = vec3(0.0);',
      '    color.r = value(st, freq, s, blend);',
      '    color.g = value(st, freq, s + 10.0, blend);',
      '    color.b = value(st, freq, s + 20.0, blend);',
      '    return color;',
      '}',
    ].join('\n')
    const simplexMatch = source.match(/float simplexValue\(vec2 st, vec2 freq, float s, float blend\) \{[\s\S]*?\n\}/)
    const simplexRawMatch = source.match(/float simplexRaw\(vec2 st, vec2 freq, float s\) \{[\s\S]*?\n\}/)
    const simplexUv = '    vec2 uv = st * freq;\n    uv.x += s;'
    const legacySimplex = Boolean(simplexMatch && simplexMatch[0].includes(simplexX0) && simplexMatch[0].includes(simplexUv))
    const rawSimplex = Boolean(simplexRawMatch && simplexRawMatch[0].includes(simplexX0) && simplexRawMatch[0].includes(simplexUv) && simplexMatch)
    if ((!legacySimplex && !rawSimplex) || !periodicSrc || !source.includes(octave)) {
      throw new Error('synth/noise simplex/octave source changed')
    }
    // Match Apple Metal float32 lowering in simplex noise: round `uv - i` and
    // `p * TAU` to float32, and hoist the octave base x coordinate
    // `float(float(st.x * freq.x) + s)` across inlined RGB simplex calls while
    // keeping a single simplex body so the vector-write corpus stays unchanged.
    if (legacySimplex) {
      const simplexBody = simplexMatch[0]
      const simplexWithUvX = simplexBody
        .replace('float simplexValue(vec2 st, vec2 freq, float s, float blend) {', 'float simplexValueWithUvX(vec2 st, vec2 freq, float uvX, float blend) {')
        .replace(simplexUv, '    vec2 uv = vec2(uvX, float(st.y * freq.y));')
        .replace(simplexX0, 'vec2 x0 = vec2(float(uv.x - i.x), float(uv.y - i.y)) + dot(i, C.xx);')
      const simplexWrapper = [
        'float simplexValue(vec2 st, vec2 freq, float s, float blend) {',
        '    return simplexValueWithUvX(st, freq, float(float(st.x * freq.x) + s), blend);',
        '}',
      ].join('\n')
      source = source.replace(simplexBody, `${simplexWithUvX}\n${simplexWrapper}`)
    } else {
      const simplexRawBody = simplexRawMatch[0]
      const simplexRawWithUvX = simplexRawBody
        .replace('float simplexRaw(vec2 st, vec2 freq, float s) {', 'float simplexRawWithUvX(vec2 st, vec2 freq, float uvX) {')
        .replace(simplexUv, '    vec2 uv = vec2(uvX, float(st.y * freq.y));')
        .replace(simplexX0, 'vec2 x0 = vec2(float(uv.x - i.x), float(uv.y - i.y)) + dot(i, C.xx);')
      const simplexRawWrapper = [
        'float simplexRaw(vec2 st, vec2 freq, float s) {',
        '    return simplexRawWithUvX(st, freq, float(float(st.x * freq.x) + s));',
        '}',
        'float simplexValueWithUvX(vec2 st, vec2 freq, float uvX, float blend) {',
        '    return periodicFunction(map(simplexRawWithUvX(st, freq, uvX), -1.0, 1.0, 0.0, 1.0) - blend);',
        '}',
      ].join('\n')
      source = source.replace(simplexRawBody, `${simplexRawWithUvX}\n${simplexRawWrapper}`)
      // The raw simplex path also shares the rounded base coordinate across
      // the RGB octave. Adding the channel offset to the seed first changes it.
      const layer = `        vec3 layer = vec3(
            simplexRaw(st, baseFreq, octSeed),
            simplexRaw(st, baseFreq, octSeed + 10.0),
            simplexRaw(st, baseFreq, octSeed + 20.0)
        );`
      if (source.includes('vec3 multires(') && !source.includes(layer)) throw new Error('synth/noise raw octave source changed')
      source = source.replace(layer, `        float baseX = float(float(st.x * baseFreq.x) + octSeed);
        vec3 layer = vec3(
            simplexRawWithUvX(st, baseFreq, baseX),
            simplexRawWithUvX(st, baseFreq, float(baseX + 10.0)),
            simplexRawWithUvX(st, baseFreq, float(baseX + 20.0))
        );`)
    }
    source = source
      .replace(periodicSrc, periodicDst)
      .replace(octave, [
        'vec3 generate_octave(vec2 st, vec2 freq, float s, float blend, float layer) {',
        '    vec3 color = vec3(0.0);',
        '    if (NOISE_TYPE == 10) {',
        '        float baseX = float(float(st.x * freq.x) + s);',
        '        color.r = simplexValueWithUvX(st, freq, baseX, blend);',
        '        color.g = simplexValueWithUvX(st, freq, float(baseX + 10.0), blend);',
        '        color.b = simplexValueWithUvX(st, freq, float(baseX + 20.0), blend);',
        '        return color;',
        '    }',
        '    color.r = value(st, freq, s, blend);',
        '    color.g = value(st, freq, s + 10.0, blend);',
        '    color.b = value(st, freq, s + 20.0, blend);',
        '    return color;',
        '}',
      ].join('\n'))
      .replace('float base = map(75.0, 1.0, 100.0, 40.0, 1.0);', 'float base = 10.84848403930664;')
      .replace('float base = map(75.0, 1.0, 100.0, 6.0, 0.5);', 'float base = 1.8888888359069824;')
      .replace('float base = map(75.0, 1.0, 100.0, 20.0, 3.0);', 'float base = 7.292929649353027;')
  }
  if (effectId.startsWith('tiles/')) {
    // Keep both components of the cell id when concatenating the honeycomb
    // offset and the floor result. The transpiler treats floor as a scalar.
    source = source.replace(
      'return vec4(u, floor((q - u) * vec2(2.0, 1.15470054) + vec2(0.5)));',
      'vec2 cellId = floor((q - u) * vec2(2.0, 1.15470054) + vec2(0.5)); return vec4(u.x, u.y, cellId.x, cellId.y);',
    )
  }
  if (effectId === 'filter/pixelSort') {
    source = source.replace(
      'int sampleX = (s * width) / NUM_SAMPLES;',
      'int sampleX = int(floor(float(s * width) / float(NUM_SAMPLES)));',
    )
  }
  if (effectId === 'filter/dither') {
    // The pinned shader constants make FS_ERR_W exactly 18. glsl-transpiler
    // otherwise lowers this uninitialized fixed-size array to an empty JS array.
    const errorRowInitializer = Array.from({ length: 18 }, () => 'vec3(0.0)').join(', ')
    source = source
      .replace(
        'vec3 errRow[FS_ERR_W];',
        `vec3 errRow[18] = vec3[18](${errorRowInitializer});`,
      )
      .replace(
        'ivec2 blockOrigin = (cell / FS_BLOCK) * FS_BLOCK;',
        'ivec2 blockOrigin = ivec2(int(float(cell.x) / float(FS_BLOCK)) * FS_BLOCK, int(float(cell.y) / float(FS_BLOCK)) * FS_BLOCK);',
      )
      .replace('return bayer2x2[y & 1][x & 1];', 'return cpu_bayer2[(y & 1) * 2 + (x & 1)];')
      .replace('return bayer4x4[y & 3][x & 3];', 'return cpu_bayer4[(y & 3) * 4 + (x & 3)];')
    source = `const float cpu_bayer2[4] = float[4](0.0, 0.5, 0.75, 0.25);\n` +
      `const float cpu_bayer4[16] = float[16](0.0, 0.5, 0.125, 0.625, 0.75, 0.25, 0.875, 0.375, 0.1875, 0.6875, 0.0625, 0.5625, 0.9375, 0.4375, 0.8125, 0.3125);\n${source}`
  }
  if (effectId === 'filter/snow') {
    source = source
      .replace(
        'float dot_val = dot(scaled, scaled.yzx + vec3(33.33));',
        'float dot_val = float(scaled.x * float(scaled.y + 33.33) + float(scaled.y * float(scaled.z + 33.33) + float(scaled.z * float(scaled.x + 33.33))));',
      )
    source = preserveScalarFloatDeclarations(source)
  }
  if (effectId === 'filter/scatter' && source.includes('vec2 rnd = hash22(')) {
    // The authority rounds the seed term `float(seed) * 101.7` to float32 before it
    // adds the pixel coordinate, as the seeded volume hashes above do. One float64
    // rounding of the whole sum lands one float32 step away for 64,710 of 409,600
    // (seed 1-100, coordinate 0.5-4095.5) pairs, and the hash turns that step into a
    // different offset. Apple M4 coordinate-decode probes at 512x20 seed 7 and
    // 1024x12 seed 13 match every pixel only with the rounded seed term.
    // Normalization has already lowered `float(seed)` to `(seed)`.
    const seedTerm = 'hash22(hashCoord + (seed) * 101.7)'
    if (!source.includes(seedTerm)) throw new Error('Unable to find the canonical scatter seed term')
    source = source.replace(seedTerm, 'hash22(hashCoord + float((seed) * 101.7))')
  }
  if (effectId === 'synth/navierStokes' && source.includes('float hash11(float x) {')) {
    // nsSplat's hash11 seeds each vortex sign and radius. The authority evaluates
    // its argument, the scaled sine input, the sine and the 43758.5453 product in
    // float32 before fract; JavaScript scalars stay float64 there, which moves the
    // hashed values by whole float32 steps (1/256 at this magnitude).
    const hash = 'return fract(sin(x * 12.9898) * 43758.5453);'
    if (!source.includes(hash)) throw new Error('Unable to find the canonical navierStokes hash11 body')
    source = source.replace(hash, 'return fract(float(float(sin(float(float(x) * 12.9898))) * 43758.5453));')
  }
  if (effectId === 'synth/reactionDiffusion') {
    // glsl-transpiler's `optimize: true` constant folder emits a literal `NaN` in place of the
    // `a2`/`b2` locals when they reach `fragColor = vec4(a2, b2, 0.0, 1.0);` in rdFb.glsl — a
    // transpiler bug reproduced in isolation (renaming the identifiers alone, with no other
    // change, makes the bogus fold disappear), most likely the optimizer's `vecN`/`matN`-suffix
    // detection misfiring on any bare `<letter><digit>` identifier. rd.glsl's unrelated bicubic
    // helper also declares a local `b2`; renaming it too is free insurance against the same
    // landmine. Renaming is a pure syntactic dodge — every read and write moves together.
    source = source.replace(/\ba2\b/g, 'aNext').replace(/\bb2\b/g, 'bNext')
  }
  if (effectId === 'synth3d/cell3d') {
    // The same optimizer bug described above for reactionDiffusion folds the
    // h1/h2/h3 color locals to NaN. Descriptive names avoid its type-suffix
    // heuristic while preserving every expression and use.
    source = source
      .replace(/\bh1\b/g, 'cellHueOne')
      .replace(/\bh2\b/g, 'cellHueTwo')
      .replace(/\bh3\b/g, 'cellHueThree')
  }
  if (effectId === 'synth3d/flythrough3d') {
    // FractalResult contains exactly three floats. Lower it to a vec3 because
    // glsl-transpiler treats scalar struct members as the whole struct in
    // comparisons/arithmetic and corrupts struct-member assignments.
    source = source
      .replace(/struct FractalResult \{[\s\S]*?\n\};\n/, '')
      .replace(/\bFractalResult\b/g, 'vec3')
      .replace(/\.dist\b/g, '.x')
      .replace(/\.trap\b/g, '.y')
      .replace(/\.iterRatio\b/g, '.z')
  }
  return preserveFloatCasts(preserveTextureScalarSwizzles(preserveVectorAssignmentReads(preserveMatrixSelfAssignments(source))))
}

function factorySource(index, effectId, transpiled, normalized, originalSource) {
  if (effectId === 'vj/rootMemory' && originalSource.includes('float twigHit(')) {
    // Compare bud depth at the same precision as the twig's min(limit, depth).
    // Otherwise returning the limit can appear to be a nearer intersection.
    const depth = 'var d = depth - sqrt(disc);'
    if (!transpiled.includes(depth)) throw new Error('vj/rootMemory bud depth lowering target changed')
    transpiled = transpiled.replace(depth, 'var d = Math.fround(depth - sqrt(disc));')
  }
  if (effectId === 'tiles/smithFold' || effectId === 'tiles/oakHerringbone') {
    // The constant quarter-diagonal rotation fuses the sine term. The
    // variable rotation fuses the cosine term. A split product moves seams.
    const rotation = 'return new Float32Array([cos(a) * p[0] + sin(a) * -p[1], cos(a) * p[1] + sin(a) * p[0]]);'
    if (!transpiled.includes(rotation)) throw new Error(`${effectId} rot lowering target changed`)
    const rotated = effectId === 'tiles/smithFold'
      ? '$runtime.metalRotateMat2Vec2([c, s, -s, c], p)'
      : '$runtime.metalRotateMat2Vec2([-s, c, c, s], new Float32Array([p[1], p[0]]))'
    transpiled = transpiled.replace(rotation, `const c = cos(Math.fround(a)), s = sin(Math.fround(a)); return ${rotated};`)
  }
  if (effectId === 'filter/median') transpiled = preserveMedianUnsignedSemantics(transpiled)
  if (effectId === 'filter/halftone') {
    // A rounded dot product can move a diagonal fragment into the next
    // screen cell. Use the same Metal multiply-add order as filter/rotate.
    const rotation = 'return new Float32Array([co * v[0] + si * v[1], -si * v[0] + co * v[1]]);'
    if (!transpiled.includes(rotation)) throw new Error('filter/halftone rotate2D lowering target changed')
    transpiled = transpiled.replace(rotation, 'return $runtime.metalRotateMat2Vec2([co, -si, si, co], v);')
  }
  if (effectId === 'filter/rotate') {
    const rotCos = 'var c = cos(angle);'
    const rotSin = 'var s = sin(angle);'
    const rotMatMul = /uv\.map\(function \(x, i, v\) \{ var sum = 0; for \(var j = 0; j < 2; j\+\+\) \{sum \+= this\[j\*2\+i\] \* v\[j\]\} return sum; \}, (rotate2D\([^\n]+\))\)\.reduce\(\(res,el,i\)=>\(res\[i\] = el, res\), uv\);/
    if (!transpiled.includes(rotCos) || !transpiled.includes(rotSin) || !rotMatMul.test(transpiled)) {
      throw new Error('filter/rotate rotate2D lowering target changed')
    }
    transpiled = transpiled
      .replace(rotCos, 'var c = $runtime.metalCos(angle);')
      .replace(rotSin, 'var s = $runtime.metalSin(angle);')
      .replace(rotMatMul, '$runtime.metalRotateMat2Vec2($1, uv);')
  }
  if (effectId === 'render/renderLandscape3d') {
    transpiled = transpiled
      .replace(
        'atlasCoords(position).reduce((res,el,i)=>(res[i] = el, res), coords);',
        'coords = atlasCoords(position);',
      )
      .replace(
        '(coords[0] = candidateCoords[0], coords[1] = candidateCoords[1], coords);',
        'coords = candidateCoords;',
      )
  }
  transpiled = lowerUnsignedJavaScript(transpiled, originalSource)
  transpiled = restoreScatterJitterUintSteps(transpiled, originalSource)
  transpiled = preserveUintCastOperands(transpiled, originalSource)
  transpiled = lowerFloatLiterals(transpiled)
  transpiled = preserveIntCastPrecedence(transpiled)
  if (originalSource.includes('uint(abs(cell.x)) * 2u + uint(cell.x < 0)')) {
    transpiled = transpiled.replace(/\(abs\(cell\[(\d)\]\)\|0\) \* 2 \+ cell\[\1\] < 0\|0/g,
      '(abs(cell[$1])|0) * 2 + ((cell[$1] < 0)|0)')
  }
  transpiled = restoreUnsignedIntegerArithmetic(transpiled, originalSource)
  transpiled = restoreCraquelureUintHash(transpiled, originalSource, effectId)
  transpiled = restoreStippleUintSemantics(transpiled, originalSource, effectId)
  transpiled = restoreIntegerDivision(transpiled, originalSource, effectId)
  transpiled = reduceVectorEquality(transpiled)
  transpiled = copyAliasedVectorDeclarations(transpiled)
  if (effectId === 'synth/perlin') {
    // Metal fuses the lattice angle with the channel phase and the quintic
    // weight with the sample difference before the half-float texture write.
    const angle = 'var angle = (nm_hash_to_unorm(nm_hash_uvec3(foldIvec3(cpu_ivec3(cellI, 1))))) * TAU;'
    const offset = 'angle += timeAngle + channelOffset * TAU;'
    const timeAngle = 'var timeAngle = (time * speed) * TAU;'
    const gradient = 'cos(angle), sin(angle)'
    const interpolate = 'return a + quintic(x) * (b - a);'
    const fade = 'return ((t * t) * t) * (t * (t * 6 - 15) + 10);'
    for (const target of [angle, offset, timeAngle, gradient, interpolate, fade]) {
      if (!transpiled.includes(target)) throw new Error(`synth/perlin lowering target changed: ${target}`)
    }
    transpiled = transpiled
      .replace(timeAngle, 'var timeAngle = Math.fround(Math.fround(time * speed) * TAU);')
      .replace(angle, 'var phase = $runtime.fma32(channelOffset, TAU, timeAngle);')
      .replace(offset, 'var angle = $runtime.fma32(nm_hash_to_unorm(nm_hash_uvec3(foldIvec3(cpu_ivec3(cellI, 1)))), TAU, phase);')
      .replace(gradient, '$runtime.metalCos(angle), $runtime.metalSin(angle)')
      .replace(fade, 'return Math.fround(Math.fround(Math.fround(t * t) * t) * $runtime.fma32(t, $runtime.fma32(t, 6, -15), 10));')
      .replace(interpolate, 'return $runtime.fma32(quintic(x), Math.fround(b - a), a);')
  }
  // GLSL evaluates the whole right-hand side before writing any component.
  const collection = /^(tiles|vj)\//.test(effectId)
  if (effectId === 'tiles/goldenKiln') {
    // The split mutates the triangle vertices, never the constant rim.
    transpiled = transpiled.replace(/var ([bc]) = (rim\[[^\]]+\]);/g, 'var $1 = $runtime.copy($2);')
  }
  transpiled = stageVectorComponentWrites(transpiled, { compound: collection })
  transpiled = poolLocalVectors(transpiled)
  if (effectId === 'synth3d/noise3d') transpiled = scalarizeNoise4dHash(transpiled)
  const called = new Set([...transpiled.matchAll(/\b([A-Za-z_$]\w*)\s*\(/g)].map((match) => match[1]))
  const defined = new Set([...transpiled.matchAll(/function\s+([A-Za-z_$]\w*)\s*\(/g)].map((match) => match[1]))
  const stdlibNames = GLSL_STDLIB_NAMES.filter((name) =>
    !defined.has(name) && (
      called.has(name) ||
      new RegExp(`\\b${name}\\.`).test(transpiled) ||
      new RegExp(`\\.(?:map|forEach)\\(\\s*${name}\\s*\\)`).test(transpiled)
    ),
  )
  const varyingCopies = normalized.varyings.map(({ name }) => `  ${name}.set($runtime.varyings[${JSON.stringify(name)}])`).join('\n')
  // Location-ascending output names (MRT kernel contract, Global Constraints). A single-output
  // program's sole entry is always named "fragColor" in every canonical shader in this corpus,
  // so this path is byte-identical to the previous hardcoded `writeColor(fragColor, out)` emission.
  const outputNames = [...normalized.outputLocations].sort((left, right) => left.location - right.location).map((entry) => entry.name)
  const isMrt = outputNames.length > 1
  const writeOutputs = isMrt
    ? outputNames.map((name, outputIndex) => [0, 1, 2, 3]
      .map((component) => `    out[${outputIndex * 4 + component}] = ${name}[${component}]`)
      .join('\n')).join('\n') + '\n'
    : `    $runtime.writeColor(${outputNames[0] ?? 'fragColor'}, out)\n`
  return `function canonicalFactory${index}($bindings, $runtime) {\n` +
    (stdlibNames.length > 0 ? `  const { ${stdlibNames.join(', ')} } = $runtime.stdlib\n` : '') +
    `  const gl_FragCoord = $runtime.fragCoord\n` +
    transpiled.split('\n').map((line) => `  ${line}`).join('\n') + '\n' +
    `  return function canonicalKernel(context, out) {\n` +
    `    $runtime.beginPixel(context)\n` +
    (varyingCopies ? `${varyingCopies}\n` : '') +
    `    main()\n` +
    writeOutputs +
    `  }\n` +
    `}\n` +
    (/\b(?:dFdx|dFdy|fwidth)\s*\(/.test(originalSource) ? `canonicalFactory${index}.usesDerivatives = true\n` : '') +
    (isMrt ? `canonicalFactory${index}.outputNames = ${JSON.stringify(outputNames)}\n` : '')
}

async function loadSharedFileMap(root) {
  const sharedRoot = resolve(root, 'shaders', 'shared')
  const fileMap = new Map()
  if (!existsSync(sharedRoot)) return fileMap
  async function walk(directory) {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const fullPath = resolve(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
      } else if (entry.isFile()) {
        const rel = relative(sharedRoot, fullPath).split(/[/\\]/).join(posix.sep)
        fileMap.set(`shared/${rel}`, await readFile(fullPath, 'utf8'))
      }
    }
  }
  await walk(sharedRoot)
  return fileMap
}

export function transpileGlslStage({
  effectId,
  stagePath,
  source,
  declaredIncludes = [],
  fileMap = new Map(),
  runtimeDefines: stageRuntimeDefines = {},
  factoryIndex = 0,
}) {
  const included = resolveStageIncludes({
    stagePath,
    source,
    language: 'glsl',
    declaredIncludes,
    fileMap,
  })
  if (included.diagnostics.length > 0) {
    const summary = included.diagnostics.map((d) => `${d.code}: ${d.message}`).join('; ')
    throw new Error(`${stagePath} failed include resolution: ${summary}`)
  }
  const expanded = included.expanded
  const includeDigest = computeStageIncludeDigest({
    stagePath,
    sourceBytes: source,
    reachableIncludes: included.reachable,
    fileMap,
  })
  const rawNormalized = normalizeCanonicalGlsl(expanded, {
    sourceName: stagePath,
    runtimeDefines: stageRuntimeDefines,
  })
  const normalized = Object.freeze({
    ...rawNormalized,
    source: adaptCanonicalSource(effectId, rawNormalized.source),
  })
  const transpiled = transpile(normalized.source, divisionScopeFor(stageRuntimeDefines, effectId))
  const factory = factorySource(factoryIndex, effectId, transpiled, normalized, expanded)
  return {
    expanded,
    reachableIncludes: included.reachable,
    includeDigest,
    normalized,
    transpiled,
    factorySource: factory,
  }
}

async function runCli() {
  assertPinnedSource(referenceRoot)
  if (UPSTREAM_REVISION !== PINNED_UPSTREAM_REVISION) {
    throw new Error(`Generated effect snapshot revision mismatch: expected ${PINNED_UPSTREAM_REVISION}, received ${UPSTREAM_REVISION}`)
  }
  if (!existsSync(effectsRoot)) throw new Error(`No Noisemaker effect tree at ${effectsRoot}; set NM_REFERENCE_ROOT`)
  const sharedFileMap = await loadSharedFileMap(referenceRoot)

  const coverage = []
  const factories = []
  let paletteData = null
  let historicPaletteData = null
  for (const record of effectRecords) {
    const glslDirectory = resolve(effectsRoot, record.id, 'glsl')
    if (!existsSync(glslDirectory)) throw new Error(`${record.id} has no canonical GLSL directory`)
    const files = (await readdir(glslDirectory)).filter((file) => ['.glsl', '.frag'].includes(extname(file))).sort()
    if (files.length === 0) throw new Error(`${record.id} has no canonical fragment program`)
    const declaredIncludes = Array.isArray(record.includes) ? record.includes : []
    for (const file of files) {
      const program = file.slice(0, -extname(file).length)
      const sourceName = `${record.id}/glsl/${file}`
      const rawSource = await readFile(resolve(glslDirectory, file), 'utf8')
      const included = resolveStageIncludes({
        stagePath: `glsl/${file}`,
        source: rawSource,
        language: 'glsl',
        declaredIncludes,
        fileMap: sharedFileMap,
      })
      if (included.diagnostics.length > 0) {
        const summary = included.diagnostics.map((d) => `${d.code}: ${d.message}`).join('; ')
        throw new Error(`${sourceName} failed include resolution: ${summary}`)
      }
      const source = included.expanded
      if (record.id === 'filter/palette') paletteData = parsePaletteEntries(source)
      if (record.id === 'filter/historicPalette') historicPaletteData = parseHistoricPaletteEntries(source)
      const rawNormalized = normalizeCanonicalGlsl(source, { sourceName, runtimeDefines: runtimeDefines(record) })
      const normalized = Object.freeze({ ...rawNormalized, source: adaptCanonicalSource(record.id, rawNormalized.source) })
      let generatedBytes = 0
      let transpiled = ''
      const status = adapters.has(`${record.id}:${program}`) ? 'adapter' : 'generated'
      if (status === 'generated') {
        try {
          transpiled = transpile(normalized.source, divisionScopeFor(runtimeDefines(record), record.id))
          generatedBytes = Buffer.byteLength(transpiled)
        } catch (error) {
          throw new Error(`${sourceName} failed CPU transpilation: ${error.message}`, { cause: error })
        }
      }
      const coverageEntry = {
        effectId: record.id,
        program,
        file,
        status,
        // sha256 of the exact canonical source bytes this kernel was built from,
        // recorded so tests can tie the committed kernels to the pinned tree's
        // GLSL via scripts/upstream/pinned-source-manifest.json: if upstream GLSL
        // changes and the kernels are not regenerated, these hashes stop
        // matching the manifest and the suite fails instead of silently shipping
        // stale kernels.
        sourceSha256: createHash('sha256').update(rawSource).digest('hex'),
        sourceBytes: Buffer.byteLength(rawSource),
        normalizedBytes: Buffer.byteLength(normalized.source),
        generatedBytes,
      }
      if (included.reachable.length > 0) {
        coverageEntry.includes = included.reachable
        coverageEntry.includeDigest = computeStageIncludeDigest({
          stagePath: `glsl/${file}`,
          sourceBytes: rawSource,
          reachableIncludes: included.reachable,
          fileMap: sharedFileMap,
        })
      }
      coverage.push(coverageEntry)
      if (status === 'generated') {
        factories.push({ key: `${record.id}:${program}`, source: factorySource(factories.length, record.id, transpiled, normalized, source) })
      }
    }
  }

  const moduleSource = `// Generated by scripts/upstream/compile-glsl.js. Do not edit.\n` +
    `export const programCoverage = Object.freeze(${JSON.stringify(coverage, null, 2)})\n`
  await mkdir(dirname(outputPath), { recursive: true })
  await writeFile(outputPath, moduleSource)
  const kernelModuleSource = `// Generated by scripts/upstream/compile-glsl.js. Do not edit.\n` +
    factories.map((factory) => factory.source).join('\n') + '\n' +
    `export const canonicalKernelFactories = Object.freeze({\n` +
    factories.map((factory, index) => `  ${JSON.stringify(factory.key)}: canonicalFactory${index},`).join('\n') + '\n})\n'
  await writeFile(kernelsPath, kernelModuleSource)
  if (!paletteData || !historicPaletteData) throw new Error('Canonical adapter palette tables were not generated')
  const adapterDataModule = `// Generated by scripts/upstream/compile-glsl.js. Do not edit.\n` +
    `export const paletteData = Object.freeze(${JSON.stringify(paletteData)}.map((entry) => Object.freeze(entry)))\n` +
    `export const historicPaletteData = Object.freeze(${JSON.stringify(historicPaletteData)}.map((entry) => Object.freeze(entry)))\n`
  await writeFile(adapterDataPath, adapterDataModule)
  console.log(`Classified ${coverage.length} canonical programs: ${coverage.filter((item) => item.status === 'generated').length} generated, ${coverage.filter((item) => item.status === 'adapter').length} adapters`)
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (isMain) {
  await runCli()
}
