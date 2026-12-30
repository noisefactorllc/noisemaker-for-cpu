#!/usr/bin/env node

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { tokenizeDsl } from '../../src/dsl/tokenize.js'
import { parseDsl } from '../../src/dsl/parser.js'
import { effectCatalog } from '../../src/effects/catalog.js'
import { createLegacy1xRegistry } from '../../src/effects/legacy-1x.js'

const scriptPath = fileURLToPath(import.meta.url)
const projectRoot = resolve(dirname(scriptPath), '..', '..')

function seedDefaults(effects) {
  return new Map(effects.filter((effect) => effect.params.seed).map((effect) => [effect.id, effect]))
}

// What a call's own arguments say about its seed slot (compiler.js
// effectArguments): `written` when the slot is already filled outside a `seed:`
// keyword, `open` when it is still unpinned and safe to fill, or `ambiguous` when
// a value cannot be placed without evaluating the program (a colour literal
// standing in for r/g/b, or a `let` name used as a positional).
//
// A keyword fills its own parameter and a positional fills the next one still
// open, so the seed's slot is reached only when enough positionals survive the
// keywords written ahead of it. A colour literal filling r/g/b absorbs one
// positional for three slots; ignoring that can only over-count positionals,
// which reports the seed as unpinned: the safe side, since the insertion is then
// simply written as a keyword.
//
// A `from(...)` wrapper changes which definition fills the slot, not how the
// compiler fills it: fromCall hands the inner call to effectArguments with its own
// mode, so keywords written ahead of the seed still consume no positional.
function seedSlot(args, target, resolveName = (value) => value) {
  if (target.paramNames.indexOf('seed') < 0) return 'open'
  const named = new Set(args.filter((arg) => arg.name !== null)
    .map((arg) => target.paramAliases?.[arg.name] ?? arg.name))
  const positional = args.filter((arg) => arg.name === null)
  let available = 0
  for (const arg of positional) {
    const value = resolveName(arg.value)
    const first = value[0]
    const binding = first?.type === 'identifier' && value.length === 1
      ? resolveName([first])
      : null
    // A `let` name stands in for a call, a colour or a number: only the compiler
    // knows which, and only a call would leave the seed slot open.
    if (Array.isArray(binding)) return 'ambiguous'
    if (value.length === 1 && first?.type === 'color') return 'ambiguous'
    available += 1
  }
  const r = target.paramNames.indexOf('r')
  const splat = r >= 0 && r < target.paramNames.indexOf('seed') &&
    target.params.r.type !== 'color' &&
    target.paramNames[r + 1] === 'g' && target.paramNames[r + 2] === 'b' && available > r
  for (let index = 0; index < target.paramNames.indexOf('seed'); index += 1) {
    if (named.has(target.paramNames[index])) continue
    if (available === 0) return 'open'
    if (index === r && splat) return 'ambiguous'
    available -= 1
  }
  return available > 0 ? 'written' : 'open'
}

// The token index just past a call's closing ')', or -1 when it never closes.
function afterCall(tokens, openIndex) {
  let depth = 0
  for (let cursor = openIndex; cursor < tokens.length; cursor += 1) {
    if (tokens[cursor].lexeme === '(') depth += 1
    else if (tokens[cursor].lexeme === ')' && --depth === 0) return cursor + 1
  }
  return -1
}

// Every call the parser resolved in an explicit namespace, keyed by the token index
// its name sits at. parser.js fromCall is the only place a Call gains a `namespace`
// (`from(ns, effect(...))` becomes that same call node); no other call has one, so
// this map is exactly the `from` overrides and needs no token-level re-derivation.
function namespacedCalls(program) {
  const found = new Map()
  const walk = (node) => {
    if (node == null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    if (node.kind === 'Call' && typeof node.namespace === 'string') found.set(node.loc.index, node.namespace)
    for (const value of Object.values(node)) if (value !== null && typeof value === 'object') walk(value)
  }
  walk(program)
  return found
}

function seededDefinitions(shaders) {
  return seedDefaults(shaders ? createLegacy1xRegistry(shaders.value).list() : effectCatalog)
}

export function pinDefaultSeeds(source, sourceName = '<dsl>') {
  const tokens = tokenizeDsl(source, { sourceName })
  const program = parseDsl(source, { sourceName })
  const { search, shaders } = program
  const definitions = seededDefinitions(shaders)
  const definitionOf = (namespace, name) => definitions.get(`${namespace}/${name}`)
  // `from(namespace, effect(...))` resolves the inner call in that one namespace
  // instead of the search order (parser.js fromCall), so a `from(synth3d, ...)`
  // call in a `search classicNoisedeck` program is a synth3d effect whose seed
  // still needs pinning. The parser already recorded that choice on the call node,
  // so the override is read from the AST rather than re-derived from tokens.
  const namespaceOverrides = namespacedCalls(program)
  // `let` names bound to a bare call: `let a = perlin()` then `noise(a)` passes
  // the partial itself, so the argument fills one slot (not a colour splat).
  const partialNames = new Set()
  const collectPartials = (node) => {
    if (node == null || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) collectPartials(child); return }
    if (node.kind === 'Binding' && node.value?.kind === 'Call') partialNames.add(node.name)
    for (const value of Object.values(node)) if (value !== null && typeof value === 'object') collectPartials(value)
  }
  collectPartials(program)
  const resolveName = (value) => {
    if (value.length !== 1) return value
    const token = value[0]
    if (token.type !== 'identifier' || !partialNames.has(token.lexeme)) return value
    return [{ type: 'partial', lexeme: token.lexeme }]
  }
  const insertions = []
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const call = tokens[index]
    const override = namespaceOverrides.get(call.index)
    const namespaces = override ? [override] : search
    const definition = call.type === 'identifier'
      ? namespaces.map((namespace) => definitionOf(namespace, call.lexeme)).find((value) => value !== undefined)
      : null
    if (definition == null || tokens[index + 1].lexeme !== '(') continue
    const open = tokens[index + 1]
    const end = afterCall(tokens, index + 1)
    if (end < 0) throw new Error(`${sourceName}: unterminated ${call.lexeme} call`)
    const argumentTokens = tokens.slice(index + 2, end - 1)
    let depth = 0
    let args = []
    let current = []
    for (const token of argumentTokens) {
      if (['(', '['].includes(token.lexeme)) depth += 1
      else if ([')', ']'].includes(token.lexeme)) depth -= 1
      if (token.lexeme === ',' && depth === 0) {
        args.push(current)
        current = []
        continue
      }
      current.push(token)
    }
    if (current.length > 0) args.push(current)
    const written = args.map((arg) => (arg[0]?.type === 'identifier' && arg[1]?.lexeme === ':'
      ? { name: arg[0].lexeme, value: arg.slice(2) }
      : { name: null, value: arg }))
    if (written.some((arg) => arg.name === 'seed')) continue
    // The seed's default comes from the definition that fills the slot: a `from`
    // wrapper pins the inner effect's default, not the outer call's.
    // The slot's verdict decides whether a `seed:` keyword is written. An
    // ambiguous value (colour splat, `let` name) is left alone rather than
    // guessed at; pinning it by keyword could contradict what the value fills.
    const slot = seedSlot(written, definition, resolveName)
    if (slot === 'written' || slot === 'ambiguous') continue
    const seed = definition.params.seed.default
    const text = argumentTokens.length > 0 ? `seed: ${seed}, ` : `seed: ${seed}`
    insertions.push({ index: open.index + 1, text })
    // The scan continues into the argument list: a seeded effect nested in an
    // argument (`noise(scale: perlin())`) inherits its seed too, and skipping to
    // the closing ')' would leave it unpinned and make a second pass insert more.
  }
  let output = source
  for (const insertion of insertions.sort((left, right) => right.index - left.index)) {
    output = output.slice(0, insertion.index) + insertion.text + output.slice(insertion.index)
  }
  return output
}

async function main() {
  const directory = resolve(projectRoot, 'parity', 'upstream-defaults')
  let changed = 0
  for (const name of (await readdir(directory)).filter((entry) => entry.endsWith('.dsl')).sort()) {
    const path = resolve(directory, name)
    const source = await readFile(path, 'utf8')
    const pinned = pinDefaultSeeds(source, name)
    if (pinned === source) continue
    await writeFile(path, pinned)
    changed += 1
  }
  process.stdout.write(`Pinned canonical default seeds in ${changed} parity fixtures\n`)
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  main().catch((error) => {
    process.stderr.write(`${error.stack ?? error.message}\n`)
    process.exitCode = 1
  })
}
