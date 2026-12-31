import { DslError } from './error.js'
import { findLast } from './find-last.js'
import { RANDOM_FUNCTIONS } from './random.js'
import { tokenizeDsl } from './tokenize.js'

const MAX_SEED = 4294967295
const SHADERS_VERSION_RE = /^1(?:\.(?:0|[1-9][0-9]*)){0,2}$/
// The value grammar descends recursively through parentheses, array brackets,
// unary chains and call arguments, so a program can nest deeper than the call
// stack holds. The budget is the canonical 2.x one: 512 nesting constructs
// parse, 513 is a located syntax error at the construct that overflows.
const MAX_VALUE_NESTING = 512

// Names that are a live signal rather than a `let`: the state values the
// runtime exposes and the scene iterator the member references are written
// against. W26 D25.4 signal builders (`map(x, inMin, inMax, outMin, outMax,
// clamp:)`, `snoise(x, y, z, seed: N)`) take a signal expression, so
// `map(time, 0, 1, -2, 2)`, `map(i / 4, 0, 1, 0.2, 1.0, clamp: true)` and
// `snoise(x, y, z, seed: 42)` are canonical 2.x source, written without an
// `expr()` wrapper. A bare state or iterator name is therefore an arithmetic
// operand, like a member reference (`i.index / 2`): the operation is kept
// deferred rather than folded or refused. A `let` name is not on this list and
// stays refused (`n + 1` is `Expected number`), which is the rule
// test/dsl-let-order.test.js pins.
//
// The list is the compiler's closed STATE_VALUES set (compiler.js: the names
// that reach the runtime as state, `time`/`frame`/`mouse`/`resolution`/`seed`/
// `a`..`b2`/`a1`/`a2`/`u1`..`u4`/`s1`/`s2`/`deltaTime`) plus `i`, the iterator
// the scene grammar writes `i.index`/`i.count` against. `index` and `count` are
// deliberately absent: only those dotted members exist (the compiler has no
// bare state of either name), so `map(index / 4, ...)` and `map(count / 4, ...)`
// keep refusing `index`/`count` rather than inventing a signal for them.
// A name declared by any `let` shadows the signal and stays refused; see
// collectLetNames/Parser.letNames.
const SIGNAL_NAMES = new Set(['time', 'frame', 'mouse', 'resolution', 'seed',
  'a', 'a1', 'a2', 'u1', 'u2', 'u3', 'u4', 's1', 's2', 'b1', 'b2', 'deltaTime',
  'i'])

// Every name the program declares with `let`, in one pass over the token
// stream: `let` is a reserved keyword (tokenize.js KEYWORDS), so `let` followed
// by an identifier is a declaration wherever it is written — top level, part
// body, control-flow body. The set is program-wide on purpose, so a `let` that
// shadows a state or iterator name shadows it for every signal builder in the
// source, in either statement order (`let a = 2` then `map(a / 2, ...)`, and
// `map(a / 2, ...)` then `let a = 2`, are both refused). The direction it can
// err in is refusing a name the source also binds somewhere, never accepting a
// signal name the source rebound; a program that binds `a` and reads the audio
// state `a` is ambiguous source and stays refused as it was before this rule.
function collectLetNames(tokens) {
  const names = new Set()
  for (let index = 0; index + 1 < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.type === 'keyword' && token.lexeme === 'let' && tokens[index + 1].type === 'identifier') {
      names.add(tokens[index + 1].lexeme)
    }
  }
  return names
}

// The signal builders whose argument list takes a signal expression. Only
// their arguments widen the arithmetic operand rule below; every other call
// keeps the grammar's scalar-operand rule.
const SIGNAL_BUILDERS = new Set(['map', 'snoise'])

function isSignalName(node) {
  return node?.kind === 'identifier' && !node.name.includes('.') && SIGNAL_NAMES.has(node.name)
}

// Whether a value already holds a live signal, so a larger expression built
// over it is not foldable either. A live signal inside a signal-builder
// argument reaches here as an unresolved identifier (`cos(time)` keeps the
// call), so the operand rule has to look inside calls, vectors and array
// literals and not only at the top node.
function holdsSignal(node, letNames) {
  if (node == null || typeof node !== 'object') return false
  if (isSignalName(node)) return !letNames.has(node.name)
  if (Array.isArray(node)) return node.some((element) => holdsSignal(element, letNames))
  if (node.kind === 'binary') return holdsSignal(node.left, letNames) || holdsSignal(node.right, letNames)
  if (node.kind === 'unary') return holdsSignal(node.argument, letNames)
  if (node.kind === 'Call' || node.kind === 'Chain' || node.kind === 'Subchain' || node.kind === 'vector') {
    return (node.args ?? node.calls ?? node.values ?? []).some((entry) => holdsSignal(entry?.value ?? entry, letNames))
  }
  return false
}

// A dotted name is a member reference (`i.index`, the per-instance iterator
// members of the scene-composition grammar), never a folded literal, so
// arithmetic on one is kept as an operation: `1.7 * cos(i.index / i.count)`.
function isMemberReference(node) {
  return node?.kind === 'identifier' && node.name.includes('.')
}

// Whether a value holds a member reference anywhere, so that a call reading one
// (`cos(i.index / i.count)`) is itself no longer foldable.
function holdsMemberReference(node) {
  if (node == null || typeof node !== 'object') return false
  if (isMemberReference(node)) return true
  if (node.kind === 'binary') return holdsMemberReference(node.left) || holdsMemberReference(node.right)
  if (node.kind === 'unary') return holdsMemberReference(node.argument)
  if (node.kind === 'vector') return (node.values ?? []).some(holdsMemberReference)
  if (node.kind === 'Call') return (node.args ?? []).some((arg) => holdsMemberReference(arg.value))
  if (node.kind === 'Chain') return (node.calls ?? []).some(holdsMemberReference)
  if (node.kind === 'Subchain') return (node.body ?? []).some(holdsMemberReference)
  return false
}

// Upstream's parser defers an arithmetic operation when an operand is a random
// call, a member reference (or a call reading one), or another deferred
// arithmetic node (isDeferred, toNumber).
function isDeferred(node) {
  return node != null && typeof node === 'object' &&
    ((node.kind === 'Call' && (RANDOM_FUNCTIONS.has(node.name) || holdsMemberReference(node))) ||
      node.kind === 'binary' || node.kind === 'unary' || isMemberReference(node) ||
      ((node.kind === 'Chain' || node.kind === 'Subchain') && holdsMemberReference(node)))
}

function toNumber(node, loc) {
  if (typeof node !== 'number') throw new DslError('Expected number', node?.loc ?? loc)
  return node
}

// Upstream's parser checks every midi() and audio() call where it is written
// (transformMidiInvocation, transformAudioInvocation), read or not.
const AUTOMATION_SIGNATURES = {
  midi: { order: ['channel', 'mode', 'min', 'max', 'sensitivity'], keywordOnly: ['name', 'id', 'cc', 'nrpn', 'zone', 'members'] },
  audio: { order: ['band', 'min', 'max'], keywordOnly: ['channel', 'name', 'id'] },
}

function checkAutomationCall(call) {
  const { order, keywordOnly } = AUTOMATION_SIGNATURES[call.name]
  const fail = (message) => { throw new DslError(`${call.name}() ${message}`, call.loc) }
  const positional = call.args.filter((arg) => arg.name === null)
  if (positional.length > order.length) fail(`${keywordOnly.join(', ').replace(/, ([^,]*)$/, ' and $1')} are keyword-only`)
  const named = new Map(call.args.filter((arg) => arg.name !== null).map((arg) => [arg.name, arg.value]))
  const valid = [...order, ...keywordOnly]
  for (const name of named.keys()) if (!valid.includes(name)) fail(`unknown parameter '${name}'. Valid: ${valid.join(', ')}`)
  const free = order.filter((name) => !named.has(name))
  if (positional.length > free.length) fail('has an excess positional argument')
  const given = new Set([...named.keys(), ...free.slice(0, positional.length)])
  if (call.name === 'midi') {
    if (!given.has('channel') && !named.has('zone')) fail("requires 'channel' or 'zone' argument")
    if (given.has('channel') && named.has('zone')) fail("'channel' and 'zone' are mutually exclusive")
    if (named.has('members') && !named.has('zone')) fail("'members' requires 'zone'")
  } else if (!given.has('band')) fail("requires 'band' argument")
  if (named.has('id') && !named.has('name')) fail("'id' requires readable 'name'")
  if (call.name === 'audio' && named.has('name') && !named.has('channel')) fail("selected device requires both 'name' and 'channel'")
  for (const name of ['name', 'id']) {
    if (!named.has(name)) continue
    if (typeof named.get(name) !== 'string') fail(`'${name}' requires a quoted string`)
    if (named.get(name).length === 0) fail(`'${name}' must not be empty`)
  }
}

function location(token) {
  return { sourceName: token.sourceName, line: token.line, column: token.column, index: token.index }
}

// A top-level single camera(...) call with no write() declares the program's
// camera and draws nothing. A camera(...) chain with a write() stays an
// ordinary chain.
export function isProgramCameraStatement(chain) {
  return chain?.kind === 'Chain' && chain.calls?.length === 1 &&
    chain.calls[0]?.kind === 'Call' && chain.calls[0].name === 'camera' && !chain.calls[0].namespace
}

function parseColor(lexeme) {
  let hex = lexeme.slice(1)
  if (hex.length === 3) hex = [...hex].map((char) => char + char).join('')
  const values = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
  if (hex.length === 8) values.push(Number.parseInt(hex.slice(6, 8), 16) / 255)
  // Keep the public array representation while distinguishing a hex colour
  // from an array literal when binding scalar r/g/b parameters.
  Object.defineProperty(values, 'kind', { value: 'color' })
  return values
}

const VALUE_PRECEDENCE = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 }
const FUNCTION_PRECEDENCE = { ...VALUE_PRECEDENCE, '%': 2, '<': 0, '>': 0 }
const DELIMITER_CLOSERS = new Set([')', ']', '}'])

class Parser {
  constructor(tokens, source = '') {
    this.tokens = tokens
    // The program text, so a gap between two tokens can be inspected for the
    // comment that sits in it (branch attachment) without widening the token
    // shape the lexer publishes.
    this.source = source
    this.current = 0
    // How many nesting constructs (parentheses, array brackets, unary
    // operators, argument lists) are open right now. One budget, one counter:
    // an enclosing call is a construct like any other.
    this.valueNesting = 0
    // How many signal-builder argument lists (map(), snoise()) are open right
    // now. Inside one, a bare state or iterator name is a signal expression,
    // so it is a valid arithmetic operand (see parseValueExpression).
    this.signalBuilderDepth = 0
    // Every name the program binds with `let` (see collectLetNames). A `let`
    // shadows a state or iterator name (`let a = 2`, `let i = 4`,
    // `let time = 2`), so a signal operand that names one stays refused as it
    // was before this rule existed.
    this.letNames = collectLetNames(tokens)
    this.parsingPartLetExpression = false
    this.partLetExpressionStart = null
  }

  // Every construct that recurses into the value grammar passes through here,
  // so the recursion is bounded by a budget instead of by the call stack. The
  // error is located at the construct that overflows and is a plain DslError,
  // never an uncaught RangeError.
  enterValueNesting(token) {
    if (this.valueNesting >= MAX_VALUE_NESTING) {
      throw new DslError(`Nesting exceeds the maximum depth of ${MAX_VALUE_NESTING}`, location(token))
    }
    this.valueNesting += 1
  }

  leaveValueNesting() { this.valueNesting -= 1 }

  // Runs one nesting construct's descent under the budget, so the counter is
  // restored even when the descent throws a parse error.
  bounded(token, body) {
    this.enterValueNesting(token)
    try { return body() } finally { this.leaveValueNesting() }
  }

  // An argument list nests on the same counter: it makes the parser recurse
  // (a call inside a call argument) and it encloses the values written in it,
  // so `noise(1)` already spends one unit of the shared budget. A flat chain
  // (`noise().blur().blur()`) opens one argument list at a time and so stays
  // within the budget however long it is.
  boundedCall(token, body) {
    return this.bounded(token, body)
  }

  peek(offset = 0) { return this.tokens[Math.min(this.current + offset, this.tokens.length - 1)] }
  previous() { return this.tokens[this.current - 1] }
  atEnd() { return this.peek().type === 'eof' }
  // A string token's lexeme is its content, so a string never matches punctuation,
  // an operator or a keyword: `text(")")` holds the string ")".
  check(lexeme) { return this.peek().type !== 'string' && this.peek().lexeme === lexeme }
  match(...lexemes) {
    if (this.peek().type === 'string' || !lexemes.includes(this.peek().lexeme)) return false
    this.current += 1
    return true
  }
  // A closing delimiter that is owed but not written (P002) is told apart from a
  // closing delimiter that does not match the one open (P001): both report at
  // the token where the closer was expected.
  consume(lexeme, message = `Expected ${JSON.stringify(lexeme)}`) {
    if (!this.check(lexeme)) {
      const token = this.peek()
      const closing = DELIMITER_CLOSERS.has(lexeme)
      throw new DslError(message, location(token), closing ? (DELIMITER_CLOSERS.has(token.lexeme) ? 'P001' : 'P002') : undefined)
    }
    return this.tokens[this.current++]
  }
  identifier(message = 'Expected identifier') {
    const token = this.peek()
    if (token.type !== 'identifier') {
      throw new DslError(message, location(token), DELIMITER_CLOSERS.has(token.lexeme) ? 'P001' : undefined)
    }
    this.current += 1
    return token
  }

  // `search` namespace lists are the one place a reserved keyword can legitimately name a
  // catalog namespace: `render` is both the `render(oN)` directive keyword (see KEYWORDS in
  // tokenize.js) and the real namespace owning `pointsEmit`/`pointsRender`/
  // `pointsBillboardRender`. Accepting the keyword token here — and ONLY here — lets
  // `search ..., render` resolve those effects without de-keywording `render` globally, which
  // would break the top-level `render(oN)` directive's own dispatch (`this.match('render')` in
  // `parseProgram`, unchanged below).
  searchNamespace(message = 'Expected namespace after search') {
    const token = this.peek()
    if (token.type === 'identifier' || (token.type === 'keyword' && token.lexeme === 'render')) {
      this.current += 1
      return token
    }
    throw new DslError(message, location(token), 'P004')
  }

  parseProgram() {
    const ast = { kind: 'DslProgram', search: [], shaders: null, seed: null, gamut: null, migration: null, bindings: [], chains: [], parts: [], render: null, loc: location(this.peek()) }
    // `;` is a statement separator, so separators written before the leading
    // `search` are empty statements, not statements that push `search` out of
    // its leading position.
    while (this.match(';')) continue
    if (this.match('search')) {
      for (;;) {
        const namespace = this.searchNamespace()
        ast.search.push(namespace.lexeme)
        if (!this.check(',')) break
        const comma = this.peek()
        this.current += 1
        // A namespace after a comma must be written on that comma's own line, so
        // a comma that trails its line cannot reach across the newline to claim
        // the next statement's head as a namespace: `search synth,` followed by
        // `noise().write(o0)` is a trailing-comma diagnostic, not a silent
        // second namespace. A comma that itself opens the next line still
        // continues the list, since the comma is the written continuation mark.
        if (this.peek().line !== comma.line) {
          throw new DslError('Expected namespace after search', location(this.peek()), 'P004')
        }
      }
      this.match(';')
    }
    while (!this.atEnd()) {
      if (this.match(';')) continue
      if (this.atShadersDirective()) {
        this.parseShadersDirective(ast)
        continue
      }
      if (this.atSeedDirective()) {
        this.parseSeedDirective(ast)
        continue
      }
      if (this.atGamutDirective()) {
        this.parseGamutDirective(ast)
        continue
      }
      if (this.atMigrationDirective()) {
        this.parseMigrationDirective(ast)
        continue
      }
      // Upstream: `part <name> {` declares a part, at the top level only.
      if (this.atPartDecl()) {
        const part = this.parsePartDecl()
        Object.defineProperty(part, 'planIndex', { value: ast.chains.length, enumerable: false, writable: true, configurable: true })
        ast.parts.push(part)
        continue
      }
      if (this.atMaybe() && !this.maybeBodyIsTail()) {
        ast.chains.push(this.parseMaybeStatement())
        this.match(';')
        continue
      }
      if (this.atControlFlow()) {
        ast.chains.push(this.parseControlFlow())
        this.match(';')
        continue
      }
      if (this.match('let')) {
        const binding = this.parseBinding(this.previous(), false)
        // Upstream 9cc041d0: statement order matters. A let's planIndex is the
        // number of chain statements written before it; a chain sees only the
        // lets declared at or before its own index. Non-enumerable so the AST
        // shape (and its JSON form) stays unchanged.
        Object.defineProperty(binding, 'planIndex', { value: ast.chains.length, enumerable: false, writable: true, configurable: true })
        ast.bindings.push(binding)
      } else if (this.match('render')) {
        if (ast.render) throw new DslError('Program may only declare one render surface', location(this.previous()), 'P005')
        const start = this.previous()
        this.consume('(')
        ast.render = this.parseSurface()
        ast.render.loc = location(start)
        this.consume(')')
        this.match(';')
      } else if (this.check('search')) {
        // Upstream: `search` is the leading directive only. A second one, or one
        // written after any other statement, is rejected here rather than being
        // parsed as a chain and reported as an unknown effect.
        throw new DslError(ast.search.length ? 'Only one search directive is allowed per program' : "'search' directive must appear before other statements", location(this.peek()), 'P004')
      } else {
        const chain = this.parseChain()
        this.match(';')
        if (isProgramCameraStatement(chain)) {
          Object.defineProperty(chain, 'planIndex', { value: ast.chains.length, enumerable: false, writable: true, configurable: true })
          Object.defineProperty(chain, 'varsBefore', { value: ast.bindings.length, enumerable: false, writable: true, configurable: true })
          Object.defineProperty(chain, 'partsBefore', { value: ast.parts.length, enumerable: false, writable: true, configurable: true })
          if (!ast.cameraStatements) ast.cameraStatements = []
          ast.cameraStatements.push(chain)
        } else {
          ast.chains.push(chain)
        }
      }
    }
    return ast
  }

  // Upstream: `shaders` begins the shaders directive only where a statement
  // could not begin. A call (`shaders(`) or a chain (`shaders.`) is not a directive.
  atShadersDirective() {
    const token = this.peek()
    if (token.type !== 'identifier' || token.lexeme !== 'shaders') return false
    const next = this.peek(1)
    return !(next.type === 'punctuation' && (next.lexeme === '(' || next.lexeme === '.'))
  }

  // Whether a line break separates two tokens. Line/column counting is LF-only
  // (see advance() in tokenize.js), so a CR-only program reports every token on
  // line 1 and a lone CR line ending is visible only in the raw source between
  // two tokens. The shaders directive reads that gap instead of comparing line
  // numbers, so a CR ends the directive exactly like LF and CRLF do — the
  // tolerance `seed`, `gamut`, and `migration` already have, since they never
  // compare line numbers. A CR inside a `/* ... */` comment is not a line
  // ending there either: a block comment absorbs one whole, as line counting
  // holds, so the gap is scanned with comments skipped.
  sameSourceLine(left, right) {
    if (!this.source || right.index < left.index) return left.line === right.line
    const end = right.index
    for (let at = left.index + left.lexeme.length; at < end;) {
      const char = this.source[at]
      if (char === '\n' || char === '\r') return false
      if (char === '/' && this.source[at + 1] === '*') {
        const close = this.source.indexOf('*/', at + 2)
        if (close < 0) return false
        // A block comment absorbs a lone CR whole, but an LF inside it advances
        // the line, exactly as line counting holds.
        if (this.source.slice(at, close + 2).includes('\n')) return false
        at = close + 2
        continue
      }
      if (char === '/' && this.source[at + 1] === '/') {
        // The terminator of a line comment is not part of it: stop before it so
        // the CR or LF is seen as the line break it is.
        while (at < end && this.source[at] !== '\n' && this.source[at] !== '\r') at += 1
        continue
      }
      at += 1
    }
    return true
  }

  // Upstream parseShadersDirective: `shaders 1`, `shaders 1.0`, or `shaders 1.0.353`,
  // once, after the search directive and before every statement, in any order
  // with migration, gamut, and seed. Enforces zero-gap same-line adjacency.
  parseShadersDirective(ast) {
    const start = this.tokens[this.current++]
    if (ast.shaders !== null) {
      throw new DslError('Only one shaders directive is allowed per program', location(start), 'P014')
    }
    if (ast.chains.length || ast.bindings.length || ast.parts.length || ast.cameraStatements?.length || ast.render) {
      throw new DslError("'shaders' directive must appear before other statements", location(start), 'P014')
    }
    if (ast.search.length === 0) {
      throw new DslError("'shaders' directive must follow the search directive", location(start), 'P014')
    }
    const first = this.peek()
    if (first.type !== 'number' || !this.sameSourceLine(start, first)) {
      throw new DslError('The shaders version must be a 1.x version', location(first), 'P014')
    }
    let prev = this.tokens[this.current++]
    let version = prev.lexeme
    while (
      this.peek().type === 'number' &&
      this.peek().lexeme.startsWith('.') &&
      this.sameSourceLine(prev, this.peek()) &&
      this.peek().column === prev.column + prev.lexeme.length
    ) {
      prev = this.tokens[this.current++]
      version += prev.lexeme
    }
    const trailing = this.peek()
    if (
      trailing.type !== 'eof' &&
      this.sameSourceLine(start, trailing) &&
      !(trailing.type === 'punctuation' && trailing.lexeme === ';')
    ) {
      throw new DslError(`Unexpected token '${trailing.lexeme}' in shaders directive`, location(trailing), 'P014')
    }
    if (!SHADERS_VERSION_RE.test(version)) {
      throw new DslError(`The shaders version '${version}' must be a 1.x version`, location(first), 'P014')
    }
    ast.shaders = { value: version, loc: location(start) }
    while (this.match(';')) continue
  }

  // Upstream: `seed` begins the seed directive only where a statement could not
  // begin. A call (`seed(`) or a chain (`seed.`) is not a directive.
  atSeedDirective() {
    const token = this.peek()
    if (token.type !== 'identifier' || token.lexeme !== 'seed') return false
    const next = this.peek(1)
    return !(next.type === 'punctuation' && (next.lexeme === '(' || next.lexeme === '.'))
  }

  // The lexer ends a number literal at its last digit, so a malformed literal
  // such as `1e`, `1e-3`, or `1.2.3` leaves its tail behind as a separate token
  // that starts exactly where the digits stop. Report that tail in place: a
  // directive that consumed only the digits would otherwise accept a truncated
  // number and let the leftover token (or the next line) parse as a statement.
  rejectAdjacentNumberTail(number, directive, code) {
    const next = this.peek()
    if (next.type === 'eof' || next.line !== number.line) return
    if (next.type === 'punctuation' && next.lexeme === ';') return
    if (next.column !== number.column + number.lexeme.length) return
    throw new DslError(`Unexpected token '${next.lexeme}' in ${directive} directive`, location(next), code)
  }

  // Upstream parseSeedDirective: `seed <uint32>`, once, after the search
  // directive and before every statement.
  parseSeedDirective(ast) {
    const start = this.tokens[this.current++]
    if (ast.seed) throw new DslError('Only one seed directive is allowed per program', location(start), 'P011')
    if (ast.chains.length || ast.bindings.length || ast.parts.length || ast.cameraStatements?.length || ast.render) {
      throw new DslError("'seed' directive must appear before other statements", location(start), 'P011')
    }
    if (ast.search.length === 0) throw new DslError("'seed' directive must follow the search directive", location(start), 'P011')
    const value = this.peek()
    if (value.type !== 'number' || !/^[0-9]+$/.test(value.lexeme) || Number(value.lexeme) > MAX_SEED) {
      throw new DslError('The seed must be a whole number from 0 to 4294967295', location(value), 'P011')
    }
    this.current += 1
    this.rejectAdjacentNumberTail(value, 'seed', 'P011')
    ast.seed = { value: Number(value.lexeme), loc: location(start) }
    while (this.match(';')) continue
  }

  // Upstream: `gamut` begins the gamut directive only where a statement could
  // not begin. A call (`gamut(`) or a chain (`gamut.`) is not a directive.
  atGamutDirective() {
    const token = this.peek()
    if (token.type !== 'identifier' || token.lexeme !== 'gamut') return false
    const next = this.peek(1)
    return !(next.type === 'punctuation' && (next.lexeme === '(' || next.lexeme === '.'))
  }

  // Upstream parseGamutDirective: `gamut p3`, once, after the search directive
  // and before every statement (before or after seed).
  parseGamutDirective(ast) {
    const start = this.tokens[this.current++]
    if (ast.gamut !== null) throw new DslError('Only one gamut directive is allowed per program', location(start), 'P012')
    if (ast.chains.length || ast.bindings.length || ast.parts.length || ast.cameraStatements?.length || ast.render) {
      throw new DslError("'gamut' directive must appear before other statements", location(start), 'P012')
    }
    if (ast.search.length === 0) throw new DslError("'gamut' directive must follow the search directive", location(start), 'P012')
    const value = this.peek()
    if (value.type !== 'identifier' || value.lexeme !== 'p3') {
      throw new DslError('The gamut must be p3', location(value), 'P012')
    }
    this.current += 1
    ast.gamut = { value: 'p3', loc: location(start) }
    while (this.match(';')) continue
  }

  // Upstream: `migration` begins the migration directive only where a statement
  // could not begin. A call (`migration(`) or a chain (`migration.`) is not a directive.
  atMigrationDirective() {
    const token = this.peek()
    if (token.type !== 'identifier' || token.lexeme !== 'migration') return false
    const next = this.peek(1)
    return !(next.type === 'punctuation' && (next.lexeme === '(' || next.lexeme === '.'))
  }

  // Upstream parseMigrationDirective: `migration <revision>`, once, after the
  // search directive and before every statement (in any order with seed and gamut).
  parseMigrationDirective(ast) {
    const start = this.tokens[this.current++]
    if (ast.migration !== null) throw new DslError('Only one migration directive is allowed per program', location(start), 'P013')
    if (ast.chains.length || ast.bindings.length || ast.parts.length || ast.cameraStatements?.length || ast.render) {
      throw new DslError("'migration' directive must appear before other statements", location(start), 'P013')
    }
    if (ast.search.length === 0) throw new DslError("'migration' directive must follow the search directive", location(start), 'P013')
    const value = this.peek()
    if (value.type !== 'number' || !/^[0-9]+$/.test(value.lexeme) || Number(value.lexeme) < 1 || Number(value.lexeme) > MAX_SEED) {
      throw new DslError('The migration revision must be a whole number from 1 to 4294967295', location(value), 'P013')
    }
    this.current += 1
    this.rejectAdjacentNumberTail(value, 'migration', 'P013')
    ast.migration = { value: Number(value.lexeme), loc: location(start) }
    while (this.match(';')) continue
  }

  parseBinding(start, inPartBody = false) {
    const name = this.identifier('Expected binding name after let')
    this.rejectBindingComment()
    this.consume('=')
    this.rejectBindingComment()
    // A binding whose value never arrives (`let x =` then the next statement) is
    // P001 at the token that should have started the expression, not an uncoded
    // value diagnostic further down.
    const afterEq = this.peek()
    if (afterEq.type === 'eof' || (afterEq.type === 'keyword' && afterEq.lexeme !== 'true' && afterEq.lexeme !== 'false')) {
      throw new DslError("Expected expression after '='", location(afterEq), 'P001')
    }
    const previousPartLetExpression = this.parsingPartLetExpression
    const previousPartLetExpressionStart = this.partLetExpressionStart
    this.parsingPartLetExpression = inPartBody
    this.partLetExpressionStart = inPartBody ? this.current : null
    let value
    try {
      // A random call or vector constructor starts a value, which arithmetic may follow.
      const valueCallStart = RANDOM_FUNCTIONS.has(this.peek().lexeme) || ['vec2', 'vec3', 'vec4'].includes(this.peek().lexeme)
      if (this.peek().type === 'identifier' && this.peek(1).lexeme === '(' && !valueCallStart) {
        value = this.toUse(this.parseCall())
        // A use on its own is a one-element chain, as upstream holds it.
        if (value.kind === 'Use' && (!this.isPunctuation('.') || this.isPartLetTailDot())) {
          value = { kind: 'Chain', calls: [value], loc: value.loc }
        }
        if (value.name === 'midi' || value.name === 'audio') checkAutomationCall(value)
        // A let's call continues across '.', except when a newline-leading dot
        // starts a chain-tail statement in a part body.
        if (this.isPunctuation('.') && !this.isPartLetTailDot()) {
          value = this.parseExpressionChain(value)
        } else if (value.kind === 'Call' && value.name === 'read3d') {
          // A read3d() in a let is a Read3D value node (upstream substitutes the
          // node where the let is used), so its `_id:` stays on the node as
          // metadata for the compiler to reject where the value is used.
          const idArg = findLast(value.args, (arg) => arg.name === '_id')
          const targets = value.args.filter((arg) => arg.name !== '_id' && arg.name !== '_skip')
          if ((targets.length === 1 || targets.length === 2) &&
              targets.every((target) => target.value?.kind === 'identifier')) {
            value = { kind: 'read3d', name: targets[0].value.name, loc: targets[0].value.loc }
            if (targets.length === 2) value.geo = targets[1].value.name
            if (idArg) Object.defineProperty(value, 'valueId', { value: { value: idArg.value, loc: idArg.loc ?? value.loc } })
          }
        }
      } else value = this.parseValueExpression()
    } finally {
      this.parsingPartLetExpression = previousPartLetExpression
      this.partLetExpressionStart = previousPartLetExpressionStart
    }
    // The program-wide set already holds this name (collectLetNames), so a
    // self-reference (`let i = i`) is shadowed too and every later signal
    // builder sees it.
    this.letNames.add(name.lexeme)
    this.match(';')
    return { kind: 'Binding', name: name.lexeme, value, loc: location(start) }
  }

  // A comment is not whitespace between the binding name and its `=` or value:
  // upstream reads those as adjacent tokens, so a comment before either is P001
  // on the token it precedes. (A comment straight after `let` stays accepted:
  // `let/*c*/x=1` is pinned by test/dsl-block-comment-sep-2x.test.js.)
  rejectBindingComment() {
    const token = this.peek()
    if (!token.commentBefore) return
    const message = token.type === 'punctuation' && token.lexeme === '='
      ? "Expected '='"
      : 'Expected DSL value'
    throw new DslError(message, location(token), 'P001')
  }

  parseChain() {
    const first = this.toUse(this.parseCall())
    const calls = [first, ...this.parseChainTail()]
    return { kind: 'Chain', calls, loc: first.loc }
  }

  // `part` and `maybe` are not keywords: `part <name> {` and `maybe(` begin
  // these forms only where nothing else can (upstream isPartDeclStart, isMaybeStart).
  atPartDecl() {
    return this.peek().type === 'identifier' && this.peek().lexeme === 'part' &&
      this.peek(1).type === 'identifier' && this.peek(2).type === 'punctuation' && this.peek(2).lexeme === '{'
  }

  atMaybe(offset = 0) {
    return this.peek(offset).type === 'identifier' && this.peek(offset).lexeme === 'maybe' &&
      this.peek(offset + 1).type === 'punctuation' && this.peek(offset + 1).lexeme === '('
  }

  // Whether the block after `maybe(...)` is a chain tail: its first token is '.'.
  maybeBodyIsTail(offset = 0) {
    let index = this.current + offset + 1
    let depth = 0
    for (; index < this.tokens.length; index += 1) {
      const token = this.tokens[index]
      if (token.type === 'punctuation' && token.lexeme === '(') depth += 1
      else if (token.type === 'punctuation' && token.lexeme === ')' && --depth === 0) break
    }
    const open = this.tokens[index + 1]
    const first = this.tokens[index + 2]
    return open?.type === 'punctuation' && open.lexeme === '{' && first?.type === 'punctuation' && first.lexeme === '.'
  }

  // `use(part, name: value, ...)` (upstream toUse): one part, or pick() of parts.
  toUse(call) {
    if (call.kind !== 'Call' || call.name !== 'use') return call
    const positional = call.args.filter((arg) => arg.name === null)
    if (positional.length !== 1) {
      throw new DslError('use() takes one part, and its other arguments by name', call.loc)
    }
    return { kind: 'Use', target: positional[0].value, args: call.args.filter((arg) => arg.name !== null), loc: call.loc }
  }

  // The '.' elements and maybe tails that continue a chain.
  parseChainTail() {
    const calls = []
    while (true) {
      if (this.atMaybe() && this.maybeBodyIsTail()) {
        calls.push(this.parseMaybeTail())
        continue
      }
      if (!this.isPunctuation('.')) break
      this.current += 1
      if (this.atSubchain()) calls.push(this.parseSubchain())
      else if (this.peek().lexeme === 'write3d' && this.peek().type === 'keyword') calls.push(this.parseWrite3d())
      else if (this.atMaybe()) calls.push(this.parseMaybeTail())
      else calls.push(this.toUse(this.parseCall(true)))
    }
    return calls
  }

  parseMaybeProbability() {
    const start = this.tokens[this.current++]
    this.consume('(')
    const probability = this.parseValueExpression()
    this.consume(')')
    return { start, probability }
  }

  parseMaybeTail() {
    const { start, probability } = this.parseMaybeProbability()
    this.consume('{')
    const body = this.parseChainTail()
    this.consume('}')
    return { kind: 'MaybeTail', probability, body, loc: location(start) }
  }

  // `maybe(p) { statements }`: lets, chains, uses and nested maybes.
  parseMaybeStatement() {
    const { start, probability } = this.parseMaybeProbability()
    return { kind: 'Maybe', probability, body: this.parseBlock(false), loc: location(start) }
  }

  // A block's statements in order. A part body may also hold chain fragments.
  parseBlock(part) {
    this.consume('{')
    const body = []
    while (!this.check('}')) {
      // A block brace left owed at end of input is P001, like every other
      // delimiter closer the grammar still expects here.
      if (this.atEnd()) throw new DslError("Expect '}'", location(this.peek()), 'P001')
      if (this.match(';')) continue
      if (part && (this.isPunctuation('.') || (this.atMaybe() && this.maybeBodyIsTail()))) {
        const start = this.peek()
        body.push({ kind: 'ChainTail', calls: this.parseChainTail(), loc: location(start) })
      } else if (this.atMaybe() && !this.maybeBodyIsTail()) {
        body.push(this.parseMaybeStatement())
      } else if (this.atControlFlow()) {
        body.push(this.parseControlFlow())
      } else if (this.match('let')) {
        body.push(this.parseBinding(this.previous(), part))
      } else {
        body.push(this.parseChain())
      }
      this.match(';')
    }
    this.consume('}')
    return body
  }

  // Upstream's control flow: `if (c) { } elif (c) { } else { }`, `break`,
  // `continue` and `return [value]`. Upstream reserves these names.
  atControlFlow() {
    const token = this.peek()
    return token.type === 'keyword' && ['if', 'break', 'continue', 'return'].includes(token.lexeme)
  }

  parseCondition() {
    // A control-flow condition without its '(' is a P001 at the token that
    // should have opened the group, not an uncoded diagnostic.
    if (!this.check('(')) {
      throw new DslError("Expect '('", location(this.peek()), 'P001')
    }
    this.consume('(')
    const condition = this.parseValueExpression()
    this.consume(')')
    return condition
  }

  // A branch keyword continues the chain when nothing intervenes but a comment
  // that trails the `if` (`} // c` then `elif`, or `} /*c*/ elif`). A comment on
  // a line of its own opens a new statement, so the branch there is stray and
  // reported, which is how the surrounding statements read.
  branchFollows(lexeme) {
    const token = this.peek()
    if (token.type !== 'keyword' || token.lexeme !== lexeme) return false
    if (!token.commentBefore) return true
    // The comment run begins in the gap after the block's `}`. Only blanks
    // between that brace and the first `/` make the comment trail the block
    // (`} // c` / `} /*c*/`); a newline first means the comment owns its line.
    const previous = this.tokens[this.current - 1]
    const gap = this.source.slice(previous.index + previous.lexeme.length, token.index)
    return /^[ \t]*\/[/*]/.test(gap)
  }

  parseControlFlow() {
    const start = this.tokens[this.current++]
    const loc = location(start)
    if (start.lexeme === 'break') return { kind: 'Break', loc }
    if (start.lexeme === 'continue') return { kind: 'Continue', loc }
    if (start.lexeme === 'return') {
      // Match upstream's exprStartTokens without crossing a comment.
      const next = this.peek()
      const hasValue = !next.commentBefore && (
        ['number', 'string', 'color', 'identifier', 'surface'].includes(next.type) ||
        (next.type === 'keyword' && ['true', 'false'].includes(next.lexeme)) ||
        (next.type === 'operator' && ['+', '-'].includes(next.lexeme)) ||
        (next.type === 'punctuation' && ['(', '[', '{'].includes(next.lexeme)))
      return hasValue ? { kind: 'Return', value: this.parseValueExpression(), loc } : { kind: 'Return', loc }
    }
    const condition = this.parseCondition()
    const then = this.parseBlock(false)
    const elif = []
    while (this.branchFollows('elif')) {
      this.current += 1
      const branchCondition = this.parseCondition()
      elif.push({ condition: branchCondition, then: this.parseBlock(false) })
    }
    let otherwise = null
    if (this.branchFollows('else')) {
      this.current += 1
      otherwise = this.parseBlock(false)
    }
    return { kind: 'If', condition, then, elif, else: otherwise, loc }
  }

  parsePartDecl() {
    const start = this.tokens[this.current++]
    const name = this.identifier().lexeme
    return { kind: 'PartDecl', name, body: this.parseBlock(true), loc: location(start) }
  }

  // Port of upstream parseWriteCall for write3d: two positional references, a
  // volume and a geometry (`write3d(vol0, geo0)`), each an identifier or a surface.
  parseWrite3d() {
    const name = this.consume('write3d')
    this.consume('(')
    const reference = () => {
      const token = this.peek()
      if (token.type === 'surface') return this.parseSurface()
      if (token.type !== 'identifier') throw new DslError('Expected surface reference', location(token))
      this.current += 1
      return { kind: 'identifier', name: token.lexeme, loc: location(token) }
    }
    const volume = reference()
    this.consume(',')
    const geometry = reference()
    const args = [volume, geometry].map((value) => ({ name: null, value, loc: value.loc }))
    this.parseIoElementId(args)
    this.consume(')')
    return { kind: 'Call', name: 'write3d', args, argMode: 'positional', loc: location(name) }
  }

  // Built-in I/O accepts one metadata keyword after its positional targets.
  // An ordinary effect call still requires either positionals or keywords.
  parseIoElementId(args) {
    if (!this.check(',') || this.peek(1).type !== 'identifier' || this.peek(1).lexeme !== '_id' ||
        this.peek(2).type !== 'punctuation' || this.peek(2).lexeme !== ':') return false
    this.current += 3
    const start = this.peek()
    args.push({ name: '_id', value: this.parseValueExpression(), loc: location(start) })
    return true
  }

  atSubchain() {
    return this.peek().type === 'keyword' && this.peek().lexeme === 'subchain'
  }

  isPunctuation(lexeme) {
    return this.peek().type === 'punctuation' && this.peek().lexeme === lexeme
  }

  isPartLetTailDot(index = this.current) {
    if (!this.parsingPartLetExpression) return false
    const dot = this.tokens[index]
    if (dot?.type !== 'punctuation' || dot.lexeme !== '.') return false
    const previous = this.tokens[index - 1]
    if (dot.line <= (previous?.line ?? dot.line)) return false
    let delimiterDepth = 0
    for (let cursor = this.partLetExpressionStart; cursor < index; cursor += 1) {
      const token = this.tokens[cursor]
      if (token?.type !== 'punctuation') continue
      if (token.lexeme === '(' || token.lexeme === '[' || token.lexeme === '{') delimiterDepth += 1
      else if (token.lexeme === ')' || token.lexeme === ']' || token.lexeme === '}') delimiterDepth -= 1
    }
    return delimiterDepth === 0
  }

  // A chain in a value position (upstream parseChain in its 'expression' context).
  // It may hold subchain blocks, and it cannot hold write() or write3d().
  parseExpressionChain(first) {
    const calls = [first]
    while (this.isPunctuation('.') && !this.isPartLetTailDot()) {
      this.current += 1
      if (this.atSubchain()) {
        calls.push(this.parseSubchain())
        continue
      }
      const call = this.parseCall()
      // Upstream allows write() and write3d() only in statement context.
      if (call.name === 'write' || call.name === 'write3d') throw new DslError('Expected effect or IO function name', call.loc)
      calls.push(this.toUse(call))
    }
    return { kind: 'Chain', calls, loc: first.loc }
  }

  // Port of upstream parseSubchainCall: `subchain(name: "...", id: "...") { .a() .b() }`.
  // A single leading string is shorthand for `name`. Unknown keys, duplicate keys and
  // a missing ',' between keys are upstream warnings (P008-P010): the program still
  // compiles, an unknown key's value is discarded and the last duplicate wins. The
  // body holds one or more '.'-prefixed calls and cannot hold write(), write3d() or
  // another subchain, which upstream's lexer reserves as keywords.
  parseSubchain() {
    const start = this.tokens[this.current++]
    this.consume('(')
    const meta = { name: null, id: null }
    const diagnostics = []
    const seen = new Set()
    // Whether the token just read is a keyword value with no ',' behind it, the
    // only shape a trailing comment run can follow.
    let afterKeywordValue = false
    if (this.peek().type === 'string') {
      meta.name = this.tokens[this.current++].value
    } else {
      while (this.peek().type === 'identifier' && this.peek(1).lexeme === ':') {
        const keyToken = this.identifier()
        const key = keyToken.lexeme
        this.consume(':')
        // Every key requires a value. Only an absent value is reported here:
        // ')' and ',' cannot start one, and reporting them where they sit
        // keeps the argument from being dropped silently. Any other token
        // ends the arguments, so the closing ')' check below reports it.
        if (this.check(')') || this.check(',')) throw new DslError('Expected DSL value', location(this.peek()))
        // The value must be a string literal; anything else is a hard error (P006)
        // at the value token rather than a silently dropped argument. The message
        // stays the one the closing ')' check would give, so only the code moves.
        if (this.peek().type !== 'string') {
          throw new DslError('Expected ")"', location(this.peek()), 'P006')
        }
        const value = this.tokens[this.current++].value
        if (key !== 'name' && key !== 'id') {
          diagnostics.push(Object.freeze({
            code: 'P008',
            severity: 'warning',
            message: `Unknown subchain argument '${key}' at line ${keyToken.line} col ${keyToken.column}. Valid keys: name, id. The value is discarded.`,
          }))
        } else if (seen.has(key)) {
          diagnostics.push(Object.freeze({
            code: 'P009',
            severity: 'warning',
            message: `Duplicate subchain argument '${key}' at line ${keyToken.line} col ${keyToken.column}. The last value wins.`,
          }))
        } else {
          seen.add(key)
        }
        if (key === 'name' || key === 'id') meta[key] = value
        afterKeywordValue = !this.match(',')
        if (afterKeywordValue && this.peek().type === 'identifier' && this.peek(1).lexeme === ':') {
          const next = this.peek()
          diagnostics.push(Object.freeze({
            code: 'P010',
            severity: 'warning',
            message: `Missing ',' between subchain arguments at line ${next.line} col ${next.column}`,
          }))
        }
      }
    }
    this.consumeSubchainCloser(afterKeywordValue)
    this.consume('{')
    // The body holds at least one `.effect()`. An empty block and a body call
    // written without its leading '.' are hard errors (P006) reported where the
    // body element should have started; a body whose '}' is owed at EOF is
    // reported as the unclosed brace it is (P001).
    const body = []
    do {
      if (this.atEnd()) throw new DslError('Expected "}"', location(this.peek()), 'P001')
      // Consumed here rather than by consume() so a missing dot is P006 instead
      // of the P002 an unexpected token would otherwise carry.
      if (!this.check('.')) throw new DslError('Expected "."', location(this.peek()), 'P006')
      this.current += 1
      const call = this.parseCall()
      if (call.name === 'write' || call.name === 'write3d') throw new DslError('Expected effect or IO function name', call.loc)
      body.push(call)
    } while (!this.check('}'))
    this.consume('}')
    return {
      kind: 'Subchain',
      name: meta.name || null,
      id: meta.id || null,
      body,
      ...(diagnostics.length > 0 ? { diagnostics: Object.freeze(diagnostics) } : {}),
      loc: location(start),
    }
  }

  // The closing ')' of a subchain's argument list. Upstream blames it on the
  // first comment of a run that trails the last argument when nothing but that
  // run stands between the argument and EOF: a comment is no token, so
  // consume(')') would otherwise blame the EOF token's own position, which a
  // line comment moves to the end of its line. Only a keyword value with no
  // ',' after it can be followed by such a run (a positional string is read as
  // the name and a ',' opens another argument), so calling this with the flag
  // clear keeps every other shape at the token where the ')' was expected.
  consumeSubchainCloser(afterKeywordValue = false) {
    const token = this.peek()
    if (this.check(')')) return this.tokens[this.current++]
    const index = afterKeywordValue ? this.trailingCommentStart() : null
    if (index !== null) {
      throw new DslError('Expected ")"',
        { ...location(token), ...this.positionAt(index), index }, 'P002')
    }
    throw new DslError('Expected ")"', location(token),
      DELIMITER_CLOSERS.has(token.lexeme) ? 'P001' : 'P002')
  }

  // The source index of the first comment in a run that trails the value just
  // read when that run is all that is left, or null. A run that still leaves a
  // token (the brace of a body, a closer) blames that token instead, so it
  // keeps the list end.
  trailingCommentStart() {
    if (this.peek().type !== 'eof') return null
    const startsComment = (cursor) => this.source[cursor] === '/'
      && (this.source[cursor + 1] === '/' || this.source[cursor + 1] === '*')
    // Blank space of any kind, newlines included, stands between the value and
    // the run: the comment is what follows the argument, not what shares its
    // line, so a run that opens on a later line still names its own first
    // character rather than the end of its line.
    const skipSpace = (cursor) => {
      while (cursor < this.source.length && /\s/.test(this.source[cursor])) cursor += 1
      return cursor
    }
    let cursor = skipSpace(this.argumentEnd(this.previous()))
    if (!startsComment(cursor)) return null
    const first = cursor
    while (startsComment(cursor)) {
      if (this.source[cursor + 1] === '/') {
        while (cursor < this.source.length && this.source[cursor] !== '\n' && this.source[cursor] !== '\r') cursor += 1
      } else {
        const close = this.source.indexOf('*/', cursor + 2)
        // An unterminated block comment is the lexer's L003, not this gap.
        if (close < 0) return null
        cursor = close + 2
      }
      while (cursor < this.source.length && /\s/.test(this.source[cursor])) cursor += 1
    }
    return cursor >= this.source.length ? first : null
  }

  // A source index as the lexer names positions: lines break on LF and a column
  // counts UTF-16 code units from the line's first character. Used to name a
  // character inside a gap the lexer never tokenized. A leading BOM is encoding
  // signature, so it costs no column (see tokenize.js).
  positionAt(index) {
    let line = 1
    let column = 1
    for (let cursor = 0; cursor < index; cursor += 1) {
      if (this.source[cursor] === '\n') {
        line += 1
        column = 1
      } else column += 1
    }
    if (line === 1 && this.source.charCodeAt(0) === 0xfeff) column -= 1
    return { line, column }
  }

  // Where a token's source text ends. A string token's lexeme is its value, not
  // its source text, so its literal is measured from its own opening quote: a
  // `"..."`/`'...'` closes on its quote (two characters on for an escape) and a
  // `"""..."""` adds three on each side.
  argumentEnd(token) {
    if (token.type !== 'string') return token.index + token.lexeme.length
    if (this.source.startsWith('"""', token.index)) return token.index + token.lexeme.length + 6
    const quote = this.source[token.index]
    let cursor = token.index + 1
    while (cursor < this.source.length) {
      if (this.source[cursor] === '\\') cursor += 2
      else if (this.source[cursor] === quote) return cursor + 1
      else cursor += 1
    }
    return cursor
  }

  parseCall(allowWrite = false) {
    // `elif`/`else` are reserved words, so neither can open a statement: a
    // branch keyword with no `if` in front of it is P001, not an uncoded name.
    if (this.peek().type === 'keyword' && ['elif', 'else'].includes(this.peek().lexeme)) {
      throw new DslError('Expected effect or IO function name', location(this.peek()), 'P001')
    }
    const name = allowWrite && this.peek().type === 'keyword' && this.check('write')
      ? this.tokens[this.current++]
      : this.identifier('Expected effect or IO function name')
    this.consume('(')
    return this.boundedCall(name, () => this.parseCallArguments(name))
  }

  parseCallArguments(name) {
    // A signal builder's arguments are signal expressions, not scalars, so a
    // bare state or iterator name in them is an arithmetic operand (a `let`
    // name stays refused, as everywhere else).
    if (SIGNAL_BUILDERS.has(name.lexeme)) this.signalBuilderDepth += 1
    try {
      return this.parseOwnCallArguments(name)
    } finally {
      if (SIGNAL_BUILDERS.has(name.lexeme)) this.signalBuilderDepth -= 1
    }
  }

  parseOwnCallArguments(name) {
    const args = []
    let mode = null
    // Upstream's parseCall accepts mixed positional and keyword arguments in
    // every ordinary call (`allowMixed = true`).
    if (!this.check(')')) {
      do {
        const isNamed = this.peek().type === 'identifier' && this.peek(1).lexeme === ':'
        if (name.lexeme === 'write' && isNamed && this.peek().lexeme === '_id') {
          throw new DslError('write() requires a positional surface before _id', location(this.peek()))
        }
        const nextMode = isNamed ? 'named' : 'positional'
        mode = mode && mode !== nextMode ? 'mixed' : nextMode
        let argName = null
        let nameLoc = null
        if (isNamed) {
          const keyToken = this.identifier()
          argName = keyToken.lexeme
          nameLoc = location(keyToken)
          this.consume(':')
        }
        const start = this.peek()
        const argEntry = { name: argName, value: this.parseValueExpression(), loc: location(start) }
        if (nameLoc) Object.defineProperty(argEntry, 'nameLoc', { value: nameLoc, enumerable: false })
        args.push(argEntry)
        if (mode === 'positional' && name.lexeme === 'write') {
          this.parseIoElementId(args)
          break
        }
        if (mode === 'positional' && (name.lexeme === 'read' || name.lexeme === 'read3d') && this.parseIoElementId(args)) {
          this.match(',')
          break
        }
      } while (this.match(',') && !this.check(')'))
    }
    this.consume(')')
    // Named intermediate surfaces (`write(tex0)`, `read(tex: tex1)`) name their
    // target with an identifier rather than an o0..o7 surface token.
    if (name.lexeme === 'read' || name.lexeme === 'write') {
      for (const arg of args) {
        if (arg.name === '_id') continue
        const surface = namedSurface(arg.value)
        if (surface !== arg.value) arg.value = surface
      }
    }
    const call = { kind: 'Call', name: name.lexeme, args, argMode: mode, loc: location(name) }
    return call.name === 'from' ? this.fromCall(call) : call
  }

  // Port of upstream transformFromInvocation: `from(namespace, effect(...))` is the
  // effect call, resolved in that one namespace instead of the search order. It
  // takes exactly two positional arguments, an identifier and one call; upstream's
  // read(), read3d(), osc(), midi() and audio() nodes are not Call nodes. Any
  // other from(...) stays a call named `from`, which no namespace defines, so the
  // compiler rejects it as an unknown effect.
  fromCall(call) {
    if (call.argMode !== 'positional' || call.args.length !== 2) return call
    const [namespace, target] = call.args.map((arg) => arg.value)
    const inner = target?.kind === 'Chain' && target.calls.length === 1 ? target.calls[0] : null
    if (namespace?.kind !== 'identifier' || inner?.kind !== 'Call' || ['read', 'read3d', 'write', 'write3d'].includes(inner.name)) {
      return call
    }
    return { ...inner, namespace: namespace.name }
  }

  // Inside a signal builder's arguments a bare state (`time`) or scene iterator
  // (`i`) name is a signal expression, so an operation over one is kept
  // deferred like a member reference; outside one the operand rule is
  // unchanged, and a `let` name is never a signal. A part body is not an
  // exception: `part ring { let p = map(time / 4, 0, 1) }` is the same signal
  // expression as the top-level form, so the rule does not consult
  // `parsingPartLetExpression` (that flag only steers a chain-tail `.`).
  signalOperandOpen() { return this.signalBuilderDepth > 0 }

  isSignalOperand(...nodes) {
    return this.signalOperandOpen() && nodes.some((node) => holdsSignal(node, this.letNames))
  }

  parseValueExpression(minPrecedence = 0, functionBody = false) {
    let left = this.parseValueUnary(functionBody)
    const precedence = functionBody ? FUNCTION_PRECEDENCE : VALUE_PRECEDENCE
    while (this.peek().type === 'operator' && precedence[this.peek().lexeme] >= minPrecedence) {
      const operator = this.tokens[this.current++]
      const opLoc = location(operator)
      const right = this.bounded(operator, () => this.parseValueExpression(precedence[operator.lexeme] + 1, functionBody))
      if (functionBody || isDeferred(left) || isDeferred(right) || this.isSignalOperand(left, right)) {
        left = { kind: 'binary', operator: operator.lexeme, left, right, loc: opLoc }
        continue
      }
      const l = toNumber(left, opLoc)
      const r = toNumber(right, opLoc)
      // A zero divisor is kept as an operation instead of folding: upstream's
      // constant fold would raise, so `x % 0` stays a deferred Binary node
      // rather than collapsing to NaN.
      if (operator.lexeme === '%' && r === 0) {
        left = { kind: 'binary', operator: '%', left, right, loc: opLoc }
        continue
      }
      // `%` is the truncating remainder (`math.fmod`), which is what JavaScript's
      // `%` computes: -7 % 3 is -1, not the floored 2.
      left = operator.lexeme === '+' ? l + r : operator.lexeme === '-' ? l - r
        : operator.lexeme === '*' ? l * r : operator.lexeme === '%' ? l % r : l / r
    }
    return left
  }

  parseValueUnary(functionBody) {
    if (this.match('+', '-')) {
      const operator = this.previous()
      const opLoc = location(operator)
      const argument = this.bounded(operator, () => this.parseValueUnary(functionBody))
      // A signal operand (`-i` inside a signal builder) is deferred like a
      // member reference, so the unary keeps the operation rather than folding
      // its operand to a number.
      if (functionBody || (operator.lexeme === '-' && (isDeferred(argument) || this.isSignalOperand(argument)))) {
        return { kind: 'unary', operator: operator.lexeme, argument, loc: opLoc }
      }
      return operator.lexeme === '-' ? -toNumber(argument, opLoc) : argument
    }
    return this.parseValuePrimary(functionBody)
  }

  parseFunctionIdentifier() {
    const token = this.tokens[this.current++]
    let name = token.lexeme
    if (name === 'resolution' && this.match('[')) {
      const index = this.peek()
      if (index.type !== 'number' || ![0, 1].includes(index.value)) {
        throw new DslError('Expected resolution index 0 or 1', location(index))
      }
      this.current += 1
      this.consume(']')
      name += `[${index.value}]`
    } else if (this.match('.')) {
      const member = this.peek()
      if (member.type !== 'identifier') throw new DslError('Expected function member name', location(member))
      this.current += 1
      if (name === 'Math' && this.match('(')) {
        return this.boundedCall(token, () => {
          const args = []
          if (!this.check(')')) {
            do args.push(this.parseValueExpression(0, true))
            while (this.match(','))
          }
          this.consume(')')
          return { kind: 'mathFunction', name: member.lexeme, args, loc: location(token) }
        })
      }
      name += `.${member.lexeme}`
    }
    return { kind: 'identifier', name, loc: location(token) }
  }

  parseValuePrimary(functionBody) {
    const token = this.peek()
    if (!functionBody && this.isPunctuation('(') && this.peek(1).type === 'punctuation' &&
        this.peek(1).lexeme === ')' && this.peek(2).lexeme === '=>') {
      this.current += 3
      return { kind: 'function', expression: this.parseValueExpression(0, true), loc: location(token) }
    }
    if (functionBody) {
      if (token.type === 'identifier') return this.parseFunctionIdentifier()
      if (this.match('(')) {
        const value = this.parseValueExpression(0, true)
        this.consume(')')
        return value
      }
      if (token.type !== 'number' && !(token.type === 'keyword' && ['true', 'false'].includes(token.lexeme))) {
        throw new DslError('Expected a scalar function expression', location(token))
      }
    }
    if (token.type === 'number') {
      this.current += 1
      return token.value
    }
    if (token.type === 'string') {
      this.current += 1
      return token.value
    }
    if (token.lexeme === 'true' || token.lexeme === 'false') {
      this.current += 1
      return token.lexeme === 'true'
    }
    if (token.type === 'color') {
      this.current += 1
      return parseColor(token.lexeme)
    }
    if (token.type === 'surface') return this.parseSurface()
    if (this.check('{')) this.rejectUnclosedBrace()
    if (this.match('[')) {
      const open = this.previous()
      return this.bounded(open, () => {
        const values = []
        if (!this.check(']')) {
          do values.push(this.parseValueExpression())
          while (this.match(',') && !this.check(']'))
        }
        this.consume(']')
        return values
      })
    }
    if (this.match('(')) {
      const open = this.previous()
      return this.bounded(open, () => {
        const value = this.parseValueExpression()
        this.consume(')')
        return value
      })
    }
    if (token.type === 'identifier') {
      this.current += 1
      const name = token.lexeme
      // `Math.PI` is the one numeric constant of upstream's grammar
      // (`NumberExpr ::= Number | 'Math.PI' | ...`).
      if (name === 'Math' && this.isPunctuation('.') && this.peek(1).type === 'identifier' && this.peek(1).lexeme === 'PI') {
        this.current += 2
        return Math.PI
      }
      // A `read3d(vol0)` or `read3d(vol0, geo0)` in a value position is a
      // Read3D value node, as upstream's parser builds it; its `_id:` stays on
      // the node as metadata for the compiler to reject where the value is used
      // (upstream keeps it on the node). A chain tail (`read3d(...).render3d()`)
      // still starts a chain.
      if ((name === 'read' || name === 'read3d') && this.isPunctuation('(')) {
        this.current -= 1
        const call = this.parseCall()
        if (this.isPunctuation('.') && !this.isPartLetTailDot()) return this.parseExpressionChain(call)
        const idArg = findLast(call.args, (arg) => arg.name === '_id')
        const targets = call.args.filter(arg => arg.name !== '_id' && arg.name !== '_skip')
        if (name === 'read3d') {
          const valueRead3d = (targets.length === 1 || targets.length === 2) &&
            targets.every((target) => target.value?.kind === 'identifier')
          if (valueRead3d) {
            const volume = { kind: 'read3d', name: targets[0].value.name, loc: targets[0].value.loc }
            if (targets.length === 2) volume.geo = targets[1].value.name
            if (idArg) Object.defineProperty(volume, 'valueId', { value: { value: idArg.value, loc: idArg.loc ?? call.loc } })
            return volume
          }
          return this.parseExpressionChain(call)
        }
        // A bare `texN` identifier is a named intermediate surface, so read(texN)
        // reads it exactly like read(oN) reads an output surface.
        const target = namedSurface(targets[0]?.value)
        if (targets.length !== 1 || target?.kind !== 'surface') {
          throw new DslError('Expected surface reference', call.loc)
        }
        if (targets[0].name !== null && !['surface', 'tex'].includes(targets[0].name)) {
          throw new DslError('read() surface argument must be named "surface" or "tex"', targets[0].loc)
        }
        const surface = { ...target }
        Object.defineProperty(surface, 'fromRead', { value: true })
        if (idArg) Object.defineProperty(surface, 'valueId', { value: { value: idArg.value, loc: idArg.loc ?? call.loc } })
        return surface
      }
      if (['vec2', 'vec3', 'vec4'].includes(name) && this.match('(')) {
        return this.boundedCall(token, () => {
          const values = []
          if (!this.check(')')) {
            do values.push(this.parseValueExpression())
            while (this.match(',') && !this.check(')'))
          }
          this.consume(')')
          return { kind: 'vector', width: Number(name.at(-1)), values, loc: location(token) }
        })
      }
      // Oscillators are offline values, and random calls resolve when the
      // program compiles. Parse MIDI/audio calls only so the compiler can warn
      // and ignore these unsupported real-time inputs.
      if ((name === 'osc' || name === 'midi' || name === 'audio' || RANDOM_FUNCTIONS.has(name)) && this.isPunctuation('(')) {
        this.current -= 1
        const call = this.parseCall()
        if (name === 'midi' || name === 'audio') checkAutomationCall(call)
        return call
      }
      // Any other call in a value position starts a chain argument
      // (upstream `Expr ::= Chain`), for example `tex: solid(color: #f00)`.
      if (this.isPunctuation('(')) {
        this.current -= 1
        return this.parseExpressionChain(this.parseCall())
      }
      let path = name
      // A member segment may be a keyword, as upstream's memberTokenTypes allows.
      while (this.isPunctuation('.') && !this.isPartLetTailDot()) {
        this.current += 1
        const member = this.peek()
        // Upstream's memberTokenTypes: identifiers, output references and
        // every keyword but search.
        const accepted = member.type === 'identifier' || member.type === 'surface' || (member.type === 'keyword' && member.lexeme !== 'search')
        if (!accepted) throw new DslError('Expected enum member', location(member))
        this.current += 1
        path += `.${member.lexeme}`
      }
      return { kind: 'identifier', name: path, loc: location(token) }
    }
    throw new DslError('Expected DSL value', location(token), DELIMITER_CLOSERS.has(token.lexeme) ? 'P001' : undefined)
  }

  // `{` in a value position opens no value: it is either a dict literal the
  // grammar lacks (report at the brace) or a brace left open where the value
  // ended (report where its closer was owed, P001).
  rejectUnclosedBrace() {
    const open = this.current
    const expectedCloser = { '(': ')', '[': ']', '{': '}' }
    const stack = []
    for (let cursor = open; cursor < this.tokens.length; cursor += 1) {
      const token = this.tokens[cursor]
      if (token.type !== 'punctuation') continue
      if (token.lexeme === '(' || token.lexeme === '[' || token.lexeme === '{') {
        stack.push(token.lexeme)
        continue
      }
      if (!DELIMITER_CLOSERS.has(token.lexeme)) continue
      const closer = expectedCloser[stack.pop()]
      if (closer !== undefined && token.lexeme !== closer) {
        throw new DslError(`Expected ${JSON.stringify(closer)}`, location(token), 'P001')
      }
      if (stack.length === 0) break
    }
    // A `{ ... }` that closes itself is still a dict literal the grammar lacks.
    throw new DslError('Expected DSL value', location(this.tokens[open]), DELIMITER_CLOSERS.has(this.tokens[open].lexeme) ? 'P001' : undefined)
  }

  parseSurface() {
    const token = this.peek()
    if (token.type !== 'surface') throw new DslError('Expected surface reference', location(token))
    this.current += 1
    const index = Number(token.lexeme.slice(1))
    if (index < 0 || index > 7) throw new DslError('Surface reference must be o0 through o7', location(token), 'L004')
    // The index is what the reference means, so the name is rebuilt from it: a
    // padded `o00`/`o07` names the same surface as `o0`/`o7` instead of becoming
    // a second, unreachable slot that `render(o0)` can never see.
    return { kind: 'surface', name: `o${index}`, loc: location(token) }
  }
}

// A named intermediate surface is a bare `texN` identifier used by write()/read().
// Only that spelling is promoted, so `write(state)` stays an argument error and a
// named surface can never collide with an o0..o7 output reference.
export const NAMED_SURFACE_NAME = /^tex([1-9]\d*|0)$/

function namedSurface(value) {
  if (value?.kind !== 'identifier' || !NAMED_SURFACE_NAME.test(value.name)) return value
  return { kind: 'surface', name: value.name, loc: value.loc, named: true }
}

export function parseDsl(source, options = {}) {
  return new Parser(tokenizeDsl(source, options), source).parseProgram()
}
