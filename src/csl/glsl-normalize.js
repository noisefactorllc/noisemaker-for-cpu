function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function runtimeDefineIn(expression, runtimeDefines) {
  return Object.keys(runtimeDefines).find((name) => new RegExp(`\\b${escapeRegExp(name)}\\b`).test(expression)) ?? null
}

// `withBraces: false` tracks block-comment state only. Directive lines are consumed by the
// preprocessor, so their braces (macro bodies, for instance) are not real scope, but a `/*`
// opened on one of them still carries into the lines that follow.
function countBraces(line, state, withBraces = true) {
  let delta = 0
  let index = 0
  let openedAt = -1
  while (index < line.length) {
    if (state.blockComment) {
      const end = line.indexOf('*/', index)
      if (end === -1) {
        // The comment runs past this line; a later line must not claim ownership of the opener.
        state.commentStart = openedAt
        return delta
      }
      state.blockComment = false
      openedAt = -1
      index = end + 2
      continue
    }
    if (line.startsWith('//', index)) {
      state.commentStart = -1
      return delta
    }
    if (line.startsWith('/*', index)) {
      state.blockComment = true
      openedAt = index
      index += 2
      continue
    }
    if (!withBraces) {
      index += 1
      continue
    }
    if (line[index] === '{') delta += 1
    else if (line[index] === '}') delta -= 1
    index += 1
  }
  state.commentStart = state.blockComment ? openedAt : -1
  return delta
}

// GLSL strips comments before it parses, so a declaration written inside one is comment text.
// Mask comment spans with spaces while keeping the line length identical, so a match offset found
// on the masked text still indexes the same position in the real line.
function maskComments(line, startInComment) {
  // The masked text is only a key for finding declarations: offsets are taken from it and the
  // replacement is spliced into the real line, so comment text survives in the output. A line
  // that begins with the `*/` closing an earlier comment therefore keeps that closer, which is
  // why a `<comment> */ out vec4 a;` declaration lowers without losing the `*/`.
  let masked = ''
  const blank = (count) => { masked += ' '.repeat(count) }
  let index = 0
  let inComment = startInComment
  while (index < line.length) {
    if (inComment) {
      const end = line.indexOf('*/', index)
      const stop = end === -1 ? line.length : end + 2
      blank(stop - index)
      inComment = end === -1
      index = stop
      continue
    }
    if (line.startsWith('//', index)) {
      blank(line.length - index)
      break
    }
    if (line.startsWith('/*', index)) {
      inComment = true
      blank(2)
      index += 2
      continue
    }
    masked += line[index]
    index += 1
  }
  return masked
}

// A GLSL `integer-constant` is spelled in decimal, hex, or octal, so `location = 0x10` is a
// location of 16. Returns the numeric value, or null when the token is not an integer constant.
function parseIntegerConstant(token) {
  // A leading 0 marks an octal constant in GLSL, as in C, so test that before plain digits.
  if (/^0[xX][0-9A-Fa-f]+$/.test(token)) return parseInt(token.slice(2), 16)
  if (/^0[0-7]+$/.test(token)) return parseInt(token, 8)
  if (/^\d+$/.test(token)) return Number(token)
  return null
}

// A macro body is stripped of comments before it expands, so `#define L 1 /* slot one */` still
// spells an integer constant. GLSL removes comments rather than replacing them with a space, so a
// token split by a comment rejoins (`1/*x*/0` is `10`); a `//` comment runs to the line end.
function stripCommentText(text) {
  let stripped = ''
  let index = 0
  while (index < text.length) {
    if (text.startsWith('//', index)) break
    if (text.startsWith('/*', index)) {
      const end = text.indexOf('*/', index + 2)
      index = end === -1 ? text.length : end + 2
      continue
    }
    stripped += text[index]
    index += 1
  }
  return stripped
}

// `layout(location = L)` may name a macro that expands to an integer constant, which is legal
// GLSL once expanded. Resolve identifiers through the collected macro table (bounded depth)
// instead of rejecting the spelling outright.
function resolveMacroInteger(token, macros, depth = 0) {
  const literal = parseIntegerConstant(token)
  if (literal !== null) return literal
  if (!/^[A-Za-z_]\w*$/.test(token) || depth >= 8) return null
  const value = macros.get(token)
  if (typeof value !== 'string') return null
  return resolveMacroInteger(stripCommentText(value).trim(), macros, depth + 1)
}

function expandMacros(source, macros) {
  let expanded = source
  for (let iteration = 0; iteration < 8; iteration += 1) {
    let changed = false
    for (const [name, value] of macros) {
      // A replacement string can spell `$&`/`$1`, which String.replace would expand as capture
      // references instead of emitting the macro's literal text.
      const next = expanded.replace(new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g'), () => value)
      if (next !== expanded) changed = true
      expanded = next
    }
    if (!changed) break
  }
  return expanded
}

function normalizeUnsigned(source) {
  const widths = [...new Set([...source.matchAll(/\buvec([234])\b/g)].map((match) => Number(match[1])))]
  const nonUnsignedNames = new Set([...source.matchAll(/\b(?:float|int|bool|[bi]?vec[234]|mat[234])\s+([A-Za-z_]\w*)\b/g)].map((match) => match[1]))
  const scalarNames = [...new Set([...source.matchAll(/\buint\s+([A-Za-z_]\w*)\b/g)].map((match) => match[1]))]
    .filter((name) => !nonUnsignedNames.has(name))
  let normalized = source
    .replace(/\bfloat\s*\(\s*uint\s*\(\s*0xffffffffu?\s*\)\s*\)/gi, '4294967295.0')
    .replace(/\bfloat\s*\(\s*0xffffffffu\s*\)/gi, '4294967295.0')
    .replace(/\buvec([234])\s*\(/g, 'cpu_uvec$1(')
    .replace(/\b(0x[\dA-Fa-f]+|\d+)u\b/g, '$1')
    .replace(/\buint\b/g, 'int')
    .replace(/\buvec([234])\b/g, 'vec$1')
  for (const name of scalarNames) {
    normalized = normalized
      .replace(new RegExp(`\\b${escapeRegExp(name)}\\s*\\*\\s*(0x[\\dA-Fa-f]+|\\d+)(?![\\d.])`, 'g'), `cpu_umul(${name}, $1)`)
      .replace(new RegExp(`(?<![\\w.])(0x[\\dA-Fa-f]+|\\d+)\\s*\\*\\s*\\b${escapeRegExp(name)}\\b`, 'g'), `cpu_umul($1, ${name})`)
  }
  if (normalized.includes('cpu_umul(')) normalized = `int cpu_umul(int left, int right) { return left * right; }\n${normalized}`
  if (widths.length > 0) {
    const helpers = widths.flatMap((width) => {
      const type = `vec${width}`
      const args = Array.from({ length: width }, (_, index) => `float v${index}`).join(', ')
      const values = Array.from({ length: width }, (_, index) => `v${index}`).join(', ')
      return [
        `${type} cpu_uvec${width}(float value) { return ${type}(value); }`,
        `${type} cpu_uvec${width}(${type} value) { return value; }`,
        `${type} cpu_uvec${width}(${args}) { return ${type}(${values}); }`,
      ]
    }).join('\n')
    normalized = `${helpers}\n${normalized}`
  }
  return normalized
}

function normalizeSignedIntegerVectors(source) {
  const widths = [...new Set([...source.matchAll(/\bivec([234])\b/g)].map((match) => Number(match[1])))]
  if (widths.length === 0) return source
  let normalized = source.replace(/\bivec([234])\s*\(/g, 'cpu_ivec$1(')
  const helpers = widths.flatMap((width) => {
    const type = `vec${width}`
    const args = Array.from({ length: width }, (_, index) => `float v${index}`).join(', ')
    const values = Array.from({ length: width }, (_, index) => `v${index}`).join(', ')
    return [
      `${type} cpu_ivec${width}(float value) { return ${type}(value); }`,
      `${type} cpu_ivec${width}(${type} value) { return value; }`,
      `${type} cpu_ivec${width}(${args}) { return ${type}(${values}); }`,
    ]
  }).join('\n')
  return `${helpers}\n${normalized}`
}

// glsl-transpiler crashes on a single-component swizzle applied directly to a texelFetch(...)
// call used as a nested expression (e.g. a vec4() constructor argument, reference 0ed489ec's
// points/heightGrid/glsl/agent.glsl: `vec4(0.0, 0.0, 0.0, texelFetch(velTex, coord, 0).w)`) --
// deep inside its vec4 type-descriptor handling (node_modules/glsl-transpiler/lib/types.js:
// `x.components[0].type` on an undefined `.components`). Assigning the call to a variable
// first avoids it, and so does bracket component access, which is semantically identical for a
// single component -- so rewrite the swizzle into an index rather than hoisting a statement
// (simpler, and safe in every syntactic position: assignment, return, ternary, or nested call).
// Applied unconditionally (not just where it crashes) since it's a no-op transform everywhere
// else in the catalog that already uses `texelFetch(...).<swizzle>` in a plain assignment.
const TEXEL_FETCH_SWIZZLE_INDEX = { a: 3, b: 2, g: 1, r: 0, w: 3, x: 0, y: 1, z: 2 }
function normalizeTexelFetchSwizzle(source) {
  return source.replace(
    /\btexelFetch\(((?:[^()]|\([^()]*\))*)\)\s*\.\s*([xyzwrgba])(?![A-Za-z0-9_])/g,
    (match, args, swizzle) => `texelFetch(${args})[${TEXEL_FETCH_SWIZZLE_INDEX[swizzle]}]`,
  )
}

function renameUniformShadows(source) {
  const uniforms = new Set([...source.matchAll(/\buniform\s+\w+\s+([A-Za-z_]\w*)/g)].map((match) => match[1]))
  if (uniforms.size === 0) return source
  const active = []
  const counts = new Map()
  const braceState = { blockComment: false }
  let depth = 0
  const declaration = /\b(?:const\s+)?(?:float|int|bool|vec[234]|ivec[234]|mat[234])\s+([A-Za-z_]\w*)\b/

  return source.split('\n').map((originalLine) => {
    let line = originalLine
    for (const item of active) line = line.replace(new RegExp(`\\b${escapeRegExp(item.name)}\\b`, 'g'), item.replacement)

    if (depth > 0) {
      const match = originalLine.match(declaration)
      const name = match?.[1]
      if (name && uniforms.has(name)) {
        const count = (counts.get(name) ?? 0) + 1
        counts.set(name, count)
        const replacement = `_local_${name}_${count}`
        const declarationOffset = line.indexOf(name, match.index)
        if (declarationOffset !== -1) {
          line = `${line.slice(0, declarationOffset)}${replacement}${line.slice(declarationOffset + name.length)}`
          active.push({ name, replacement, depth })
        }
      }
    }

    depth += countBraces(originalLine, braceState)
    for (let index = active.length - 1; index >= 0; index -= 1) {
      if (depth < active[index].depth) active.splice(index, 1)
    }
    return line
  }).join('\n')
}

export function normalizeCanonicalGlsl(source, options = {}) {
  if (typeof source !== 'string') {
    throw new TypeError(`canonical GLSL source must be a string, received ${source === null ? 'null' : typeof source}`)
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(`canonical GLSL options must be an object, received ${options === null ? 'null' : Array.isArray(options) ? 'array' : typeof options}`)
  }
  const sourceName = options.sourceName ?? '<canonical GLSL>'
  const runtimeDefines = options.runtimeDefines ?? {}
  // `#define` lookup and the emitted `uniform` declarations both read the define table, so a
  // non-object entry here would throw a bare TypeError mid-file instead of naming the argument.
  if (runtimeDefines === null || typeof runtimeDefines !== 'object' || Array.isArray(runtimeDefines)) {
    throw new TypeError(`canonical GLSL runtimeDefines must be an object, received ${runtimeDefines === null ? 'null' : Array.isArray(runtimeDefines) ? 'array' : typeof runtimeDefines}`)
  }
  const outputs = []
  const outputLocations = []
  // An implicit `out vec4 a;` takes the lowest slot no explicit `layout(location = ...)` claims,
  // so a bare output never collides with (or is rejected by) a later explicit location. Slots are
  // resolved after every declaration is seen, since an explicit one may come later in the file.
  // Two declarations are exclusive only when they diverge inside the same #if group. Separate
  // `#ifdef GL_ES ... #endif` blocks both execute, so their declarations are live together and
  // must not share a slot or be treated as one output.
  const pathsExclusive = (left, right) => left.some((node, index) => {
    const other = right[index]
    return other !== undefined && node.group === other.group && node.branch !== other.branch
  })
  const assignImplicitLocations = () => {
    for (const entry of outputLocations) {
      if (entry.location !== null) continue
      const taken = new Set(outputLocations
        .filter((other) => other !== entry && other.location !== null && !pathsExclusive(entry.path, other.path))
        .map((other) => other.location))
      let location = 0
      while (taken.has(location)) location += 1
      entry.location = location
    }
  }
  const varyings = []
  const macros = new Map()
  const stack = []
  let groupCounter = 0
  const braceState = { blockComment: false }
  let depth = 0

  const blockLoweredSource = source.replace(
    /layout\s*\([^)]*\)\s*uniform\s+[A-Za-z_]\w*\s*\{([\s\S]*?)\}\s*;/g,
    // CR-only shader sources are legal GLSL line breaks: split on them too so a
    // uniform-block member after a `\r` still gets its `uniform` prefix. Rejoin
    // with the body's own terminator so a `\r` source does not become an
    // accidental CRLF (which the LF normalization below would collapse).
    (_, body) => {
      const eol = body.match(/\r\n|\r|\n/)?.[0] ?? '\n'
      return body.split(/\r\n|\r|\n/).map((line) => {
        const trimmed = line.trim()
        return trimmed && !trimmed.startsWith('//') ? `uniform ${trimmed}` : line
      }).join(eol)
    },
  )

  // A `/*` that opens on a directive line and runs past it is stripped along with the directive
  // text, but the comment it starts still hides the lines it spans. Re-emitting the tail keeps
  // those lines commented; dropping the whole line would leak them back as live code and leave a
  // dangling `*/`.
  const withCommentTail = (line, replacement) => {
    if (!braceState.blockComment || braceState.commentStart < 0) return replacement
    const tail = line.slice(braceState.commentStart)
    return replacement === '' ? tail : `${replacement} ${tail}`
  }

  const normalizedLines = blockLoweredSource.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    // Directives are line-based, but a `#if`/`#endif` written inside a multi-line /* ... */
    // block is comment text, not a directive. Counting it would mangle the comment and leave
    // an unbalanced branch (reported below as an unterminated #if) on legal GLSL.
    const inBlockComment = braceState.blockComment
    if (!inBlockComment && /^\s*#version\b/.test(line)) {
      countBraces(line, braceState, false)
      return withCommentTail(line, '')
    }

    const ifMatch = inBlockComment ? null : line.match(/^\s*#(if|ifdef|ifndef)\s+(.+?)\s*$/)
    if (ifMatch) {
      const [, directive, expression] = ifMatch
      const plainName = expression.trim()
      const defineName = runtimeDefineIn(expression, runtimeDefines)
      countBraces(line, braceState, false)
      groupCounter += 1
      const groupId = groupCounter
      if (directive === 'ifdef' && plainName === 'GL_ES') {
        stack.push({ kind: 'platform', defineName: 'GL_ES', inner: false, group: groupId, branch: 0 })
        return withCommentTail(line, '')
      }
      if (directive === 'ifndef' && defineName && plainName === defineName) {
        stack.push({ kind: 'default', defineName, inner: false, group: groupId, branch: 0 })
        return withCommentTail(line, '')
      }
      if (defineName) {
        const condition = directive === 'ifdef' ? `${defineName} != 0` : directive === 'ifndef' ? `${defineName} == 0` : expression
        const branch = { kind: 'runtime', defineName, inner: depth > 0, group: groupId, branch: 0 }
        stack.push(branch)
        return withCommentTail(line, branch.inner ? `if (${condition}) {` : '')
      }
      stack.push({ kind: 'static', defineName: null, inner: false, group: groupId, branch: 0 })
      return line
    }

    const elifMatch = inBlockComment ? null : line.match(/^\s*#elif\s+(.+?)\s*$/)
    if (elifMatch) {
      const branch = stack.at(-1)
      if (!branch) throw new SyntaxError(`${sourceName}: unmatched #elif`)
      countBraces(line, braceState, false)
      branch.branch += 1
      if (branch.kind === 'runtime') return withCommentTail(line, branch.inner ? `} else if (${elifMatch[1]}) {` : '')
      return line
    }
    if (!inBlockComment && /^\s*#else\b/.test(line)) {
      const branch = stack.at(-1)
      if (!branch) throw new SyntaxError(`${sourceName}: unmatched #else`)
      countBraces(line, braceState, false)
      branch.branch += 1
      if (branch.kind !== 'static') return withCommentTail(line, branch.kind === 'runtime' && branch.inner ? '} else {' : '')
      return line
    }
    if (!inBlockComment && /^\s*#endif\b/.test(line)) {
      const branch = stack.pop()
      if (!branch) throw new SyntaxError(`${sourceName}: unmatched #endif`)
      countBraces(line, braceState, false)
      if (branch.kind === 'runtime') return withCommentTail(line, branch.inner ? '}' : '')
      return branch.kind === 'static' ? line : withCommentTail(line, '')
    }

    const defineMatch = inBlockComment ? null : line.match(/^\s*#define\s+([A-Za-z_]\w*)\s+(.+?)\s*$/)
    if (defineMatch) {
      const [, name, rawValue] = defineMatch
      const value = rawValue.replace(/\s*\/\/.*$/, '').trim()
      countBraces(line, braceState, false)
      // A `/*` that opens on this line and never closes turns the rest of the line into comment
      // text. GLSL strips comments before it reads directives, so the directive still takes
      // effect while the comment tail keeps hiding the lines it spans — dropping the line outright
      // would delete the opener and leave those lines as live code.
      if (braceState.blockComment && braceState.commentStart >= 0) {
        const head = line.slice(0, braceState.commentStart).replace(/^\s*#define\s+[A-Za-z_]\w*\s*/, '').trim()
        if (!stack.some((branch) => branch.kind === 'static') && !Object.hasOwn(runtimeDefines, name) && head !== '') {
          macros.set(name, head)
        }
        return line.slice(braceState.commentStart)
      }
      if (Object.hasOwn(runtimeDefines, name)) return ''
      if (stack.some((branch) => branch.kind === 'static')) return line
      macros.set(name, value)
      return ''
    }

    let normalized = line
    // Outputs declared in mutually exclusive branches of one #if are never live together, so a
    // repeated name or a reused location across `#ifdef GL_ES`/`#else` is legal and must not be
    // reported as a duplicate. Each declaration keeps the branch path it was seen under, and two
    // declarations are exclusive when their paths diverge at a shared #if.
    const branchPath = stack.map((branch) => ({ group: branch.group, branch: branch.branch }))
    const exclusiveWith = (path) => pathsExclusive(path, branchPath)
    const recordOutput = (name, explicitLocation) => {
      const existing = outputLocations.find((entry) => entry.name === name)
      if (existing) {
        if (!exclusiveWith(existing.path)) {
          throw new SyntaxError(`${sourceName}: duplicate output ${name}`)
        }
        // The same name in a sibling branch is one output, not two: keep a single entry, and let
        // an explicit location fill in a slot the other branch left implicit. The filled-in slot
        // faces the same clash check as a fresh declaration, since another live output may
        // already hold it.
        if (existing.location === null && explicitLocation !== undefined) {
          const clash = outputLocations.find(
            (entry) => entry !== existing && entry.location === explicitLocation && !exclusiveWith(entry.path),
          )
          if (clash) {
            throw new SyntaxError(`${sourceName}: duplicate output location ${explicitLocation} for ${name}`)
          }
          existing.location = explicitLocation
        }
        return
      }
      if (explicitLocation !== undefined) {
        const clash = outputLocations.find(
          (entry) => entry.location === explicitLocation && !exclusiveWith(entry.path),
        )
        if (clash) {
          throw new SyntaxError(`${sourceName}: duplicate output location ${explicitLocation} for ${name}`)
        }
      }
      outputs.push(name)
      outputLocations.push({ name, location: explicitLocation ?? null, path: branchPath })
    }
    // Match on the comment-masked line so a declaration that is comment text is never lowered or
    // recorded, then splice each replacement into the original line at the same offset.
    const replaceCode = (text, pattern, replacer) => {
      const codeText = maskComments(text, inBlockComment)
      let result = ''
      let cursor = 0
      for (const match of codeText.matchAll(pattern)) {
        // A `^\s*` pattern swallows the run before the keyword, and that run may hold comment
        // text in the real line (the `*/` closing an earlier block). Keep it, so lowering a
        // declaration written after a closer does not delete the closer.
        const lead = match[0].length - match[0].trimStart().length
        result += text.slice(cursor, match.index) + text.slice(match.index, match.index + lead) + replacer(...match, match.index)
        cursor = match.index + match[0].length
      }
      return result + text.slice(cursor)
    }
    normalized = replaceCode(normalized, /layout\s*\(([^)]*)\)\s*out\s+vec4\s+([A-Za-z_]\w*)\s*;/g, (_, layoutParams, name) => {
      const locationMatch = layoutParams.match(/\blocation\s*=\s*([0-9A-Za-z_.+-]+)/)
      if (!locationMatch) {
        recordOutput(name)
        return `vec4 ${name};`
      }
      // A macro may spell the location (`#define L 0`), which is legal once expanded. A decimal,
      // hex, or octal integer constant resolves here; anything else is a malformed location.
      const location = resolveMacroInteger(locationMatch[1], macros)
      // `(\d+)` alone silently truncated a malformed token (`location = 1e3` became 1).
      if (location === null) {
        const shown = locationMatch[1].length > 24 ? `${locationMatch[1].slice(0, 24)}...` : locationMatch[1]
        throw new SyntaxError(`${sourceName}: non-integer output location ${shown} for ${name}`)
      }
      if (!Number.isSafeInteger(location)) {
        // Keep the diagnostic readable: a huge digit run would otherwise repeat itself in full.
        const shown = locationMatch[1].length > 12 ? `${locationMatch[1].slice(0, 12)}...` : locationMatch[1]
        throw new SyntaxError(`${sourceName}: output location ${shown} for ${name} is out of range`)
      }
      recordOutput(name, location)
      return `vec4 ${name};`
    })
    normalized = replaceCode(normalized, /^\s*out\s+vec4\s+([A-Za-z_]\w*)\s*;/g, (_, name) => {
      recordOutput(name)
      return `vec4 ${name};`
    })
    normalized = replaceCode(normalized, /^\s*(?:flat\s+)?in\s+(vec[234])\s+([A-Za-z_]\w*)\s*;/g, (_, type, name) => {
      varyings.push({ name, type })
      return `${type} ${name};`
    })
    depth += countBraces(line, braceState)
    return normalized
  })

  if (stack.length > 0) {
    const branch = [...stack].reverse().find((item) => item.kind !== 'static') ?? stack.at(-1)
    throw new SyntaxError(`${sourceName}: unterminated #if${branch.defineName ? ` for runtime define ${branch.defineName}` : ''}`)
  }

  const declarations = Object.entries(runtimeDefines).map(([name, type]) => `uniform ${type} ${name};`)
  let declarationIndex = 0
  for (let index = 0; index < normalizedLines.length; index += 1) {
    if (/^\s*precision\b/.test(normalizedLines[index])) declarationIndex = index + 1
  }
  normalizedLines.splice(declarationIndex, 0, ...declarations)
  let normalizedSource = renameUniformShadows(normalizeSignedIntegerVectors(normalizeUnsigned(normalizeTexelFetchSwizzle(expandMacros(normalizedLines.join('\n'), macros))))
    .replace(/\b([biu]?vec[234]|mat[234]|float|int|bool)\s+([A-Za-z_]\w*)\s*\[(\d+)\]\s*=\s*\1\s*\[\]\s*\(/g, '$1 $2[$3] = $1[$3](')
    .replace(/\bfloat\s*\(\s*([A-Za-z_]\w*(?:\.[xyzwrgba])?)\s*\)/g, '($1)')
    .replace(/\bpacked\b/g, '_packed'))
  const shadowedBuiltins = new Set([...normalizedSource.matchAll(/\b(?:float|int|bool|vec[234]|ivec[234])\s+(min|max)\b/g)].map((match) => match[1]))
  for (const name of shadowedBuiltins) normalizedSource = normalizedSource.replace(new RegExp(`\\b${name}\\b(?!\\s*\\()`, 'g'), `_${name}`)

  assignImplicitLocations()

  return Object.freeze({
    source: normalizedSource.endsWith('\n') ? normalizedSource : `${normalizedSource}\n`,
    outputs: Object.freeze([...new Set(outputs)]),
    outputLocations: Object.freeze(outputLocations.map(
      ({ name, location }) => Object.freeze({ name, location }),
    )),
    varyings: Object.freeze(varyings),
    runtimeDefines: Object.freeze({ ...runtimeDefines }),
  })
}
