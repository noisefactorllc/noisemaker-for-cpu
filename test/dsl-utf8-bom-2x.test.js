import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { compileDsl } from '../src/dsl/compiler.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'
import { compileCsl } from '../src/csl/compiler.js'
import { tokenizeCsl } from '../src/csl/tokenize.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { loadDefinitionFromDirectory, sourceInventory } from '../scripts/upstream/inventory.js'

// A leading UTF-8 BOM (U+FEFF) is what a Windows editor or a `utf8` write with
// BOM produces. Every text intake must consume it as an encoding signature: the
// lexers must report the first real token at 1:1, and the JSON loaders for the
// upstream manifest/definition files must not fail on it, since JSON.parse
// rejects a BOM with "Unexpected token".

const BOM = '\uFEFF'

const registry = createDefaultRegistry()

test('DSL tokenizer treats a leading BOM as trivia', () => {
  assert.deepEqual(tokenizeDsl(BOM, { sourceName: 'bom.dsl' }).map((token) => token.type), ['eof'])

  const visible = tokenizeDsl(`${BOM}search synth`, { sourceName: 'bom.dsl' })
    .filter((token) => token.type !== 'eof')
  assert.deepEqual(visible.map((token) => `${token.type}:${token.lexeme}`), [
    'keyword:search',
    'identifier:synth',
  ])
  // The BOM is not source text, so it must not shift the first token's column.
  assert.equal(visible[0].line, 1)
  assert.equal(visible[0].column, 1)
})

test('a BOM leaves every token position identical to the unprefixed input', () => {
  // `index` is the raw string offset, so it necessarily shifts by the BOM's one
  // code unit; line and column must not move for any token.
  const positions = (tokens) => tokens.map(({ type, lexeme, line, column }) => `${type}:${lexeme}:${line}:${column}`)
  const dsl = 'search synth\nseed 3\n// note\nsolid(color: #00ff00, _id: "p").write(o0)\nrender(o0)\n'
  assert.deepEqual(positions(tokenizeDsl(`${BOM}${dsl}`)), positions(tokenizeDsl(dsl)))
  assert.equal(tokenizeDsl(`${BOM}${dsl}`)[tokenizeDsl(dsl).length - 1].index, tokenizeDsl(dsl).at(-1).index + 1)

  const csl = 'uniform float gain = 0.5;\n// note\nvec4 main() { return vec4(gain); }\n'
  assert.deepEqual(positions(tokenizeCsl(`${BOM}${csl}`)), positions(tokenizeCsl(csl)))
  assert.deepEqual(positions(tokenizeCsl(BOM)), ['eof::1:1'])
})

test('DSL compiler accepts a BOM-prefixed program', () => {
  const source = `${BOM}search synth\nseed 3\nsolid(color: #00ff00, _id: "paint").write(o0)\nrender(o0)\n`
  const compiled = compileDsl(source, registry)
  assert.ok(compiled.chains.length >= 1)
  assert.equal(compiled.chains[0].steps[0].definition.id, 'synth/solid')
})

test('DSL compiler still rejects the same program without a search directive', () => {
  assert.throws(() => compileDsl(`${BOM}seed 3\nrender(o0)`, registry), /search/i)
})

test('CSL tokenizer and compiler accept a BOM-prefixed shader', () => {
  const tokens = tokenizeCsl(`${BOM}uniform float gain = 0.5;`, { sourceName: 'bom.csl' })
  assert.deepEqual(tokens.slice(0, 3).map((token) => `${token.type}:${token.lexeme}`), [
    'keyword:uniform',
    'keyword:float',
    'identifier:gain',
  ])
  assert.equal(tokens[0].line, 1)
  assert.equal(tokens[0].column, 1)

  const compiled = compileCsl(
    `${BOM}uniform float gain = 0.5;\nvec4 main() { return vec4(gain); }`,
    { sourceName: 'bom.csl' },
  )
  assert.equal(typeof compiled.runPixel, 'function')
})

test('upstream JSON loaders accept BOM-prefixed manifest and definition files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'noisemaker-bom-upstream-'))
  try {
    const effectDir = join(root, 'synth', 'demo')
    mkdirSync(effectDir, { recursive: true })
    writeFileSync(join(root, 'manifest.json'), `${BOM}${JSON.stringify({ 'synth/demo': { title: 'Demo' } })}\n`)
    writeFileSync(join(effectDir, 'definition.js'), 'export default { id: "synth/demo" }\n')
    writeFileSync(join(effectDir, 'definition.json'), `${BOM}${JSON.stringify({ format: 'noisemaker-portable-effect', version: 2, includes: [] })}\n`)

    assert.deepEqual(sourceInventory(root), ['synth/demo'])
    const definition = await loadDefinitionFromDirectory(root, 'synth', 'demo')
    assert.equal(definition.id, 'synth/demo')
    assert.equal(definition.format, 'noisemaker-portable-effect')
    assert.equal(definition.version, 2)
    assert.deepEqual(definition.includes, [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
