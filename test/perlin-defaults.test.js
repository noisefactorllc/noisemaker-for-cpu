import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const goldenPath = join(projectRoot, 'parity/goldens/defaults/synth__perlin.graph.json')

// The checked-in golden records the catalog defaults twice: as uniform values and
// as the DIMENSIONS define for the define-only `dimensions` parameter.
function loadAuthority() {
  const golden = JSON.parse(readFileSync(goldenPath, 'utf8'))
  const pass = golden.passes.find((entry) => entry.effectKey === 'synth.perlin')
  assert.ok(pass, 'golden must contain the synth.perlin pass')

  const definition = createDefaultRegistry().get('synth', 'perlin')
  assert.ok(definition, 'registry must resolve synth/perlin')

  const byUniform = {}
  const defineOnly = {}
  const defaults = {}
  for (const name of definition.paramNames) {
    const param = definition.params[name]
    defaults[name] = param.default
    if (param.define) defineOnly[param.define] = param.default
    else if (param.uniform) byUniform[param.uniform] = param.default
  }

  assert.deepEqual(pass.uniforms, byUniform, 'golden uniforms must match catalog defaults')
  const { DIMENSIONS, ...restDefines } = pass.defines ?? {}
  assert.deepEqual(restDefines, {}, 'only the dim-map defines are expected in this golden')
  assert.deepEqual(defineOnly, { DIMENSIONS }, 'catalog must expose exactly the DIMENSIONS define')
  assert.equal(DIMENSIONS, defineOnly.DIMENSIONS, 'golden DIMENSIONS must match the catalog default')

  return { golden, definition, defaults }
}

function compileCall(authority, call) {
  const source = authority.golden.source.replace('perlin()', call)
  if (call !== 'perlin()') assert.notEqual(source, authority.golden.source, `source must contain the perlin() literal for ${call}`)
  return compileDsl(source, createDefaultRegistry()).chains[0].steps[0]
}

test('omitted perlin parameters compile to the checked-in catalog defaults', () => {
  const { golden, definition, defaults } = loadAuthority()
  const compiled = compileCall({ golden }, 'perlin()')

  const expected = {}
  for (const name of definition.paramNames) expected[name] = defaults[name]

  assert.deepEqual(compiled.params, expected, 'every catalog parameter must compile to its catalog default')
  assert.deepEqual(Object.keys(compiled.params).sort(), [...definition.paramNames].sort())
  assert.deepEqual(compiled.explicitParams, [], 'omitting parameters must not mark any as explicit')
})

test('explicit controls stay distinct from the omitted defaults', () => {
  const { golden, definition, defaults } = loadAuthority()
  const omitted = compileCall({ golden }, 'perlin()')
  const explicit = compileCall({ golden }, 'perlin(seed: 7, octaves: 3)')

  assert.deepEqual([...explicit.explicitParams].sort(), ['octaves', 'seed'])
  assert.equal(explicit.params.seed, 7)
  assert.equal(explicit.params.octaves, 3)

  for (const name of definition.paramNames) {
    if (name === 'seed' || name === 'octaves') continue
    assert.deepEqual(explicit.params[name], defaults[name], `unset ${name} must keep its catalog default`)
  }
  assert.notDeepEqual(explicit.params, omitted.params, 'explicit controls must not collapse onto the defaults')
})
