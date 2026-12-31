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

const GLSL_TYPE_WORDS = new Set([
  'void', 'bool', 'int', 'uint', 'float',
  'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4',
  'bvec2', 'bvec3', 'bvec4', 'mat2', 'mat3', 'mat4', 'sampler2D', 'samplerCube',
])
// Precision and storage qualifiers that may precede a declaration's type.
const GLSL_QUALIFIERS = new Set(['const', 'highp', 'mediump', 'lowp', 'in', 'out', 'inout', 'flat', 'smooth', 'centroid'])
// One whole numeric literal: optional hex integer (whose `p` exponent and digits are
// not identifiers either), else a digit run with an optional fraction and exponent,
// then the single-letter type suffix. `1` in `1e5` and `1e3` prefix-match as well.
const NUMBER_LITERAL = /^(?:0[xX][\dA-Fa-f]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:[uU]?[lL]?|[fFhH])?/

function renameUniformShadows(source) {
  // Collect every declarator name, not just the one right after the type. A
  // precision qualifier (`uniform highp float alpha;`) and a declarator list
  // (`uniform float a, alpha;`) both put the name where `\w+\s+(\w+)` did not
  // look, so a local redeclaring it was left unrenamed — a silent conflict.
  // A `{` disqualifies the match: a uniform block's fields are not uniforms.
  const uniforms = new Set()
  for (const match of source.matchAll(/\buniform\s+([^;{}]+);/g)) {
    for (const [partIndex, part] of match[1].split(',').entries()) {
      const ids = part.replace(/\[[^\]]*\]/g, ' ').match(/[A-Za-z_]\w*/g)
      // The head of the statement needs a type word before its name; a later
      // comma part is a bare declarator (`uniform float a, alpha;`).
      if (ids && ids.length > (partIndex === 0 ? 1 : 0)) uniforms.add(ids.at(-1))
    }
  }
  if (uniforms.size === 0) return source
  const counts = new Map()
  const braceState = { blockComment: false }
  let depth = 0
  // One record per live scope. Brace scopes pop at their `}`, `artificial` scopes
  // model a for-init declarator (visible to the condition and body, gone after the
  // loop), and `struct` scopes hold fields, which shadow nothing.
  const scopes = [{ depth: 0, closed: false, struct: false, mappings: new Map() }]
  const openScope = (options) => {
    const scope = { depth, closed: false, struct: false, mappings: new Map(), ...options }
    scopes.push(scope)
    return scope
  }
  const dropScope = (scope) => {
    const at = scopes.indexOf(scope)
    if (at !== -1) scopes.splice(at, 1)
  }
  const closeScopesAbove = (atDepth) => {
    while (scopes.length > 1 && scopes.at(-1).depth > atDepth) scopes.pop()
  }
  // A declarator stays pending until its statement ends: its own initializer still
  // reads the outer binding (`float alpha = alpha * 2.0;`), later references bind
  // to the new local, and a multi-line initializer keeps that rule.
  let pending = null
  let parenDepth = 0
  // One stack of statement heads: a `for` head (its init declarator must outlive
  // the head's `(`) and an `if` / `while` / `else` / `do` head, whose body may be a
  // single unbraced statement. A body declarator must die at that statement's `;`:
  // `if (c) float alpha = 1.0;` cannot declare `alpha` after the statement, so
  // keeping the mapping there renamed later uses to a variable out of scope.
  const heads = []
  const pushHead = (options) => {
    const head = { headParen: null, afterHead: false, bodyDepth: null, scope: null, ...options }
    heads.push(head)
    // A head opens a new statement, so a pending deferred close belongs to
    // whatever that statement's body was (`else` continues the `if` instead).
    deferredClose = false
    return head
  }
  // Declarator detection is token state, not a column-anchored pattern: a statement
  // may open with qualifiers or a block comment (`highp float alpha`,
  // `/* k */ float alpha`, `case 0: float alpha`, `else float alpha`). Anchoring at
  // column 0 made `alpha = 1.0;` look like a declarator and leaked the mapping onto
  // the following line.
  const NONE = 0
  const TYPE = 1
  const NAME = 2
  const TAG = 3
  let declState = NONE
  // Set after a struct tag; the next `{` opens a field list rather than a block.
  // A tag is not necessarily followed by its body (`struct S;`, `struct S g;`,
  // `void f(struct S a)`), so any terminator that ends the statement or the
  // declarator list cancels it. Leaving it set made the *next* `{` — typically
  // `void main() {` — a field list, which suppressed every later shadow rename.
  let structBodyPending = false
  // The type word of the statement being read, so a later declarator in the same
  // statement (`float x = 0.0, alpha = 2.0;`) still names a declaration. A local
  // left unrenamed there is a redeclaration of the uniform's name further down.
  let declType = null
  // A complete `struct S { ... }` list may still be followed by declarators
  // (`struct S { float a; } s;`), whose types vary, so remember that the next
  // name in the statement is a declarator whatever its type. Armed at the `}`
  // that closes a field list: arming it at the opening `{` cleared the flag
  // before any declarator could read it, so `struct S { int a; } alpha;` left
  // `alpha` unrenamed and redeclared the uniform.
  let structTypeReady = false
  // A `{` that starts a value (`float v[2] = {1.0, alpha}`) is not a block.
  // Reading it as one made its `,` a declarator separator, so the *use* of
  // `alpha` in the initializer was renamed to an identifier nothing declares.
  const inInitializerScope = () => scopes.some((scope) => scope.initializer)
  // Set by a bare `=` (and by a `,` or `{` while already inside a value), so the
  // `{` that follows opens a value rather than a block. Cleared by the `)`/`]`
  // that ends an expression, so `if ((x = f()) > 0) {` stays a block.
  let sawAssign = false
  const afterMemberDot = (text) => /(?:\.[ \t]*)$/.test(text)
  const commitPending = () => {
    if (!pending) return
    pending.scope.mappings.set(pending.name, pending.replacement)
    pending = null
  }
  // A statement head owns an artificial scope until its body starts. That covers
  // a for-init declarator (visible to the condition, increment, and body) and an
  // unbraced body (`if (c) float alpha = 1.0;`), whose declarator dies at the
  // statement's `;` and must not leak into the enclosing block.
  const declarationScope = () => {
    const head = heads.at(-1)
    if (head && (!head.afterHead || head.bodyDepth === null)) {
      head.scope ??= openScope({ artificial: true })
      return head.scope
    }
    return scopes.at(-1)
  }
  // A `;` (or a body brace) ends any unbraced body still open: the innermost head
  // whose body has started but whose first `{` has not. Heads nest, so a chain of
  // unbraced bodies (`for (a) for (b) float alpha = 1.0;`) closes together.
  // An `if` body may continue with `else`, so closing stops there and the
  // ancestors wait for the token after the body (`deferredClose`).
  let deferredClose = false
  const closeUnbracedBodies = () => {
    deferredClose = false
    while (heads.length > 0) {
      const head = heads.at(-1)
      if (!head.afterHead || head.bodyDepth !== null) return
      if (head.scope) dropScope(head.scope)
      heads.pop()
      if (head.kind === 'if') {
        deferredClose = true
        return
      }
    }
  }
  const flushDeferredClose = (next) => {
    if (deferredClose && next !== 'else') closeUnbracedBodies()
  }
  // A `}` that finished a body also finishes the unbraced bodies that body was
  // the whole statement of. `kind` is the kind that just closed: an `if` body may
  // be continued by an `else`, so the walk stops above it.
  const closeSurroundingUnbracedBody = (kind) => {
    // The body that just closed may itself be the whole statement of an enclosing
    // unbraced body (`for (a) if (b) { ... }`), so that chain closes here too. An
    // `if` body may still be continued by `else`, so an enclosing unbraced body
    // waits for the token after it (`deferredClose`). Returning here without
    // deferring left the enclosing `for` head live past its own loop.
    if (kind === 'if') {
      deferredClose = heads.some((head) => head.afterHead && head.bodyDepth === null)
      return
    }
    closeUnbracedBodies()
  }
  const inStructBody = () => scopes.some((scope) => scope.struct)
  // A preprocessor line is not C-like code. `#if defined(FOO)` must not push an `if`
  // head: its `)` would look like a condition closer, and the next `;` (the shadowed
  // declarator) would then end that phantom statement and drop the scope the mapping
  // was committed to — leaving uses bound to a name nothing declares. A `#define`
  // body's parentheses and commas are likewise neither a call nor a declarator list.
  // GLSL's preprocessor does not introduce a scope, so a declarator inside a branch
  // belongs to the enclosing block and stays visible after `#endif`, as before.
  const DIRECTIVE_LINE = /^\s*#/
  // Advance block-comment state across a line whose tokens are not read, so a `/*`
  // opened on a directive still hides the lines it spans and a `*/` on one closes it.
  const advanceCommentState = (line) => {
    let at = 0
    while (at < line.length) {
      if (braceState.blockComment) {
        const end = line.indexOf('*/', at)
        if (end === -1) return
        braceState.blockComment = false
        at = end + 2
        continue
      }
      if (line.startsWith('//', at)) return
      if (line.startsWith('/*', at)) {
        braceState.blockComment = true
        at += 2
        continue
      }
      at += 1
    }
  }
  const lookup = (token) => {
    for (let index = scopes.length - 1; index >= 0; index -= 1) {
      const scope = scopes[index]
      if (scope.closed) continue
      const replacement = scope.mappings.get(token)
      if (replacement) return replacement
    }
    return null
  }

  return source.split('\n').map((originalLine) => {
    let out = ''
    let index = 0
    // A preprocessor line never feeds the code tokenizer: its `#if`/`#ifdef` would be
    // read as an `if` statement head, and a macro body's `(`/`,` are not code tokens
    // either. Pass it through untouched, keeping only the comment state it changes.
    if (!braceState.blockComment && DIRECTIVE_LINE.test(originalLine)) {
      advanceCommentState(originalLine)
      return originalLine
    }
    while (index < originalLine.length) {
      if (braceState.blockComment) {
        const end = originalLine.indexOf('*/', index)
        if (end === -1) {
          out += originalLine.slice(index)
          index = originalLine.length
          continue
        }
        braceState.blockComment = false
        out += originalLine.slice(index, end + 2)
        index = end + 2
        continue
      }
      if (originalLine.startsWith('//', index)) {
        out += originalLine.slice(index)
        index = originalLine.length
        continue
      }
      if (originalLine.startsWith('/*', index)) {
        braceState.blockComment = true
        out += '/*'
        index += 2
        continue
      }
      const char = originalLine[index]
      // A deferred close waits for the token after the `if` body it belongs to.
      // Whitespace does not end it, and `else` continues that `if` instead, so
      // every other token has to settle it — not just a `{`. Leaving it for the
      // next brace kept an enclosing unbraced `for` head (and its for-init scope)
      // alive past the statement, so a later use read the shadowed local.
      if (deferredClose && char !== ' ' && char !== '\t' && !/^else\b/.test(originalLine.slice(index))) {
        flushDeferredClose(char)
      }
      if (char === '(') {
        parenDepth += 1
        declState = NONE
        // A field list is never inside a parameter list: `void f(struct S a)`
        // has no body after the tag.
        structBodyPending = false
        structTypeReady = false
        // `declType` deliberately survives: `float x = max(1.0, 2.0), alpha = 3.0;`
        // still has a second declarator of the statement's type, and the `,` that
        // splits it sits back at depth 0.
        out += char
        index += 1
        continue
      }
      if (char === ')') {
        const head = heads.at(-1)
        if (head && head.headParen !== null && !head.afterHead && parenDepth === head.headParen) head.afterHead = true
        parenDepth = Math.max(0, parenDepth - 1)
        declState = NONE
        // A `)` ends whatever value a `=` inside the parentheses opened, unless a
        // `,` after it starts the next value (`{{1,2},{...}}` closes and reopens).
        if (!inInitializerScope()) sawAssign = false
        // `void f(struct S)` — the tag closed with the parameter list, so no
        // field list can follow it.
        structBodyPending = false
        out += char
        index += 1
        continue
      }
      if (char === '{') {
        // `float v[2] = {1.0, alpha}` — a value, not a block. Its `,` separates
        // values rather than declarators, and its identifiers are uses.
        const initializer = sawAssign || inInitializerScope()
        commitPending()
        flushDeferredClose('{')
        depth += 1
        const head = heads.at(-1)
        // Any `{` after the head opens the body; only the first one sets the depth.
        if (head && head.afterHead && head.bodyDepth === null) head.bodyDepth = depth
        openScope({ struct: !initializer && structBodyPending, initializer })
        structBodyPending = false
        sawAssign = false
        declState = NONE
        // A block starts a new statement list, so the enclosing statement's type
        // word no longer governs anything: `void main() { doThing(1.0), alpha = 2.0; }`
        // kept `void` and read that top-level `,` as a declarator separator,
        // renaming an assignment into an undeclared `_local_alpha_1`.
        if (!initializer) declType = null
        out += char
        index += 1
        continue
      }
      if (char === '}') {
        commitPending()
        // The scope closing here decides whether a struct tag is now complete.
        const closing = scopes.at(-1)
        depth = Math.max(0, depth - 1)
        closeScopesAbove(depth)
        const head = heads.at(-1)
        // `bodyDepth` is the depth *inside* the body, so a body brace that closes
        // here leaves the enclosing depth one below it. Comparing against `depth`
        // directly never matched, which kept the loop's artificial scope live
        // after a body with no statement of its own (`{ // nothing }`).
        if (head && head.bodyDepth !== null && head.bodyDepth > depth) {
          if (head.scope) dropScope(head.scope)
          heads.pop()
          // The body that just closed may itself have been an unbraced body's
          // whole statement (`for (a) for (b) { } ...`), so close that body too —
          // but not across an `if` that an `else` may still continue.
          closeSurroundingUnbracedBody(head.kind)
        }
        // A field list closed: `struct S { ... }` is complete, and declarators may
        // still follow it (`struct S { float a; } s;`), so arm the tag for them.
        // Closing any other brace ends a waiting tag instead.
        if (closing?.struct) structTypeReady = true
        structBodyPending = false
        // A value's `}` is not a statement end: the declarator list continues
        // (`float v[2] = {1.0}, alpha = 2.0;`), so the statement's type must
        // survive for the next declarator.
        if (!closing?.initializer) {
          declState = NONE
          declType = null
          sawAssign = false
        }
        out += char
        index += 1
        continue
      }
      if (char === ';') {
        // Only an unbraced body ends at this `;`. In a braced body the same `;`
        // just ends one statement, so closing the head here left later statements
        // of the body reading the uniform while the header read the local.
        // A body declaration before this `;` belongs to the head's artificial
        // scope: commit it before the close, or the mapping lands one statement
        // late and the first use in the body reads the uniform.
        commitPending()
        closeUnbracedBodies()
        structBodyPending = false
        structTypeReady = false
        sawAssign = false
        declState = NONE
        declType = null
        out += char
        index += 1
        continue
      }
      if (char === ',') {
        // A comma at paren depth 0 splits declarators; inside a call it is an
        // argument separator and leaves the declarator unresolved. A for-init
        // declarator list sits just inside the head's `(`, one level deeper.
        const head = heads.at(-1)
        const splitsDeclarators = !inInitializerScope() && (parenDepth === 0
          || (head !== undefined && !head.afterHead && parenDepth === head.headParen))
        if (splitsDeclarators) {
          commitPending()
          // `struct S a, b;` — the body can no longer follow the tag.
          structBodyPending = false
          // The statement's type still governs the next declarator, and so does
          // a struct tag whose field list just closed (`struct S { ... } s, t;`).
          if (structTypeReady) declState = NAME
          else declState = declType ? NAME : NONE
          sawAssign = false
          out += char
          index += 1
          continue
        }
        // A `,` inside a value ends one initializer: a later `{` there is a value
        // again, and a `=` inside it is not the statement's `=`.
        sawAssign = sawAssign && inInitializerScope() ? false : sawAssign
        declState = NONE
        out += char
        index += 1
        continue
      }
      // A numeric literal is one token, including the letters that spell its type
      // suffix and its exponent: the `f` of `2.5f`, the `e3` of `1.0e3`, the `e-5`
      // of `1.0e-5`, the `u` of `1024u`. Matching identifiers at any offset read
      // those letters as names, so a literal whose text matched a shadowed uniform
      // was rewritten into `2.5_local_f_1` — not a number in any GLSL dialect. The
      // scan runs before the identifier token and only when a digit (or a `.` that
      // starts a fraction) actually opens one, so `v.x` stays a member access.
      const opensNumber = /[0-9]/.test(char) || (char === '.' && /[0-9]/.test(originalLine[index + 1] ?? ''))
      const number = opensNumber ? NUMBER_LITERAL.exec(originalLine.slice(index)) : null
      if (number) {
        out += number[0]
        index += number[0].length
        // Not whitespace, so a tag waiting for its field list is settled, exactly
        // as the digit that opened the literal settled it before.
        if (structBodyPending) structBodyPending = false
        continue
      }
      const identifier = /^[A-Za-z_]\w*/.exec(originalLine.slice(index))
      if (!identifier) {
        if (char === ':') declState = NONE
        if (char === '?') {
          // A ternary's `:` closes a declarator without ending its initializer.
          declState = NONE
        }
        if (char === '=') {
          // `==`, `<=`, `!=`, `+=` and friends are not a declarator initializer,
          // and a `=` inside an existing initializer does not open a new one.
          const previous = out.at(-1)
          const next = originalLine[index + 1]
          const bare = next !== '=' && previous !== '=' && previous !== '!' && previous !== '<' && previous !== '>'
            && !/[+\-*/%&|^]/.test(previous)
          if (bare) sawAssign = true
          declState = NONE
        }
        if (char === '+' || char === '-' || char === '*' || char === '/' || char === '%') {
          declState = NONE
          sawAssign = false
        }
        // `struct S;`, `struct S *p;`: punctuation ends the tag's statement.
        // Whitespace does not — `struct S {` keeps its pending body.
        if (structBodyPending && char !== ' ' && char !== '\t') structBodyPending = false
        out += char
        index += 1
        continue
      }
      const token = identifier[0]
      index += token.length
      // A member after `.` is a field or swizzle, never the shadowed binding.
      if (afterMemberDot(out)) {
        out += token
        declState = NONE
        continue
      }
      if (declState === TAG) {
        out += token
        declState = TYPE
        // `struct S { ... }`: only whitespace or a comment may sit between the
        // tag and its field list, so the pending body is cleared by every other
        // token. In `void f(struct S a)` the parameter name `a` is a type, not a
        // declarator, and keeping the tag made the function's `{` a field list,
        // which suppressed every shadow rename in the body.
        structBodyPending = true
        continue
      }
      if (structTypeReady) {
        // `struct S { float a; } s;` — the declarator's type is the tag, so this
        // name is declared even though no type word precedes it. Handle it as the
        // declarator now: arming `declState = NAME` only named the *next* token,
        // so this declarator was never renamed and redeclared the uniform.
        structTypeReady = false
        structBodyPending = false
        declType = 'struct'
        declState = NONE
        const renamable = depth > 0 && uniforms.has(token) && !inStructBody()
        if (renamable) {
          const count = (counts.get(token) ?? 0) + 1
          counts.set(token, count)
          const replacement = `_local_${token}_${count}`
          pending = { name: token, replacement, scope: declarationScope() }
          out += replacement
        } else {
          out += token
        }
        continue
      }
      if (declState === NAME) {
        declState = NONE
        // The name is not a type; a `struct S { ... } T` continuation is settled.
        structBodyPending = false
        const renamable = depth > 0 && uniforms.has(token) && !inStructBody()
        if (renamable) {
          const count = (counts.get(token) ?? 0) + 1
          counts.set(token, count)
          const replacement = `_local_${token}_${count}`
          pending = { name: token, replacement, scope: declarationScope() }
          out += replacement
        } else {
          out += token
        }
        continue
      }
      if (token === 'struct') {
        declState = TAG
        structTypeReady = false
        declType = null
        out += token
        continue
      }
      if (token === 'for') {
        pushHead({ kind: 'for', headParen: parenDepth + 1 })
        out += token
        declState = NONE
        continue
      }
      if (token === 'if' || token === 'while' || token === 'switch') {
        // A condition head: its unbraced body is one statement, which ends at a
        // `;`. `switch` shares the shape so a `case`-level body `;` closes it.
        pushHead({ kind: token, headParen: parenDepth + 1 })
        out += token
        declState = TYPE
        continue
      }
      if (token === 'else' || token === 'do') {
        // No condition of their own: the body starts at the next token. An `else`
        // that no open body was waiting for closes nothing, and one that the body
        // was waiting for keeps the `if` head as its parent.
        if (token === 'else') flushDeferredClose('else')
        pushHead({ kind: token, afterHead: true })
        out += token
        declState = TYPE
        continue
      }
      if (GLSL_TYPE_WORDS.has(token)) {
        out += token
        // The next identifier in the statement is the declarator.
        declState = NAME
        declType = token
        structTypeReady = false
        continue
      }
      if (GLSL_QUALIFIERS.has(token)) {
        out += token
        declState = TYPE
        structTypeReady = false
        continue
      }
      // Any other identifier ends a waiting tag: in `struct S a` this token is
      // the declarator's type, so no field list can follow.
      structBodyPending = false
      const replacement = lookup(token)
      out += replacement ?? token
    }
    // Deliberately no commit here: `float a =\n  a * 2.0;` must keep resolving `a`
    // to the outer binding until the statement's `;` arrives.
    return out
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
