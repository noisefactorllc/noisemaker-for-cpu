// `seed N` is a program-level directive: every effect that inherits `seed`
// draws its own value from it. `_seed: K` scopes the draws of one element and
// of its nested arguments only, so a sibling's values never depend on it.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = await createDefaultRegistry()

const effects = (source) => compileDsl(source, registry).chains
  .flatMap((chain) => chain.steps.filter((step) => step.kind === 'effect'))
const values = (source) => effects(source).map((step) => [step.params.seed, step.params.scaleX ?? null])

// Sibling programs: effect i carries `_seed:` only when i === scoped, and
// `extra` appends more unscoped siblings after it.
const siblings = ({ count, scoped, seed, extra = 0 }) => {
  const lines = ['search synth', 'seed 5']
  for (let i = 0; i < count + extra; i += 1) {
    lines.push(i === scoped
      ? `noise(_seed: ${seed}, scaleX: rand(1, 100)).write(o${i})`
      : `noise(scaleX: rand(1, 100)).write(o${i})`)
  }
  return lines.join('\n')
}

test('seed N is inherited by every effect that inherits seed', () => {
  const steps = effects(`search synth, filter
seed 5
noise().write(o0)
gabor().write(o1)
curl().write(o2)
noise().corrupt().write(o3)`)
  assert.deepEqual(steps.map((step) => step.definition.func), ['noise', 'gabor', 'curl', 'noise', 'corrupt'])
  for (const step of steps) {
    assert.ok(step.inheritedSeeds.includes('seed'), `${step.definition.id} inherits seed`)
    assert.ok(Number.isInteger(step.params.seed), `${step.definition.id} has a seed draw`)
  }
  // The same directive seeds the same effects identically on every compile.
  assert.deepEqual(effects(`search synth, filter
seed 5
noise().write(o0)
gabor().write(o1)
curl().write(o2)
noise().corrupt().write(o3)`).map((step) => step.params.seed), steps.map((step) => step.params.seed))
})

test('seed 0 is still a directive and inherits distinct draws', () => {
  const [a, b] = effects('search synth\nseed 0\nnoise().write(o0)\nnoise().write(o1)')
  assert.ok(a.inheritedSeeds.includes('seed'))
  assert.ok(b.inheritedSeeds.includes('seed'))
  assert.notEqual(a.params.seed, b.params.seed)
})

test('a sibling _seed does not shift another sibling draw', () => {
  for (const count of [2, 3]) {
    for (let scoped = 0; scoped < count; scoped += 1) {
      const base = values(siblings({ count, scoped, seed: 9 }))
      for (const seed of [0, 8, 11, 100, 4294967295]) {
        const changed = values(siblings({ count, scoped, seed }))
        for (let i = 0; i < count; i += 1) {
          if (i === scoped) continue
          assert.deepEqual(changed[i], base[i], `sibling ${i} unaffected by _seed ${seed} on ${scoped}`)
        }
      }
      const grown = values(siblings({ count, scoped, seed: 9, extra: 2 }))
      for (let i = 0; i < count; i += 1) {
        assert.deepEqual(grown[i], base[i], `sibling ${i} unaffected by extra siblings`)
      }
    }
  }
})

test('_seed isolates nested argument chains too', () => {
  const source = (inner) => `search synth, filter
seed 5
noise(_seed: 9, scaleX: rand(1, 100)).corrupt(_seed: ${inner}, intensity: rand(0, 1)).write(o0)
noise(scaleX: rand(1, 100)).write(o1)`
  const base = values(source(3))
  for (const inner of [5, 17]) {
    const changed = values(source(inner))
    assert.deepEqual(changed[0], base[0], 'outer element keeps its own scope')
    assert.deepEqual(changed[2], base[2], 'later sibling unaffected')
  }
})

test('an explicit seed argument wins over the _seed scope', () => {
  const [step] = effects('search synth\nseed 5\nnoise(_seed: 9, seed: 3, scaleX: 7).write(o0)')
  assert.equal(step.params.seed, 3)
})

test('compiles are repeatable and renderer output is isolated', () => {
  // The sibling draws into o1 and o0 renders the unscoped element, so editing
  // the `_seed:` line or adding siblings must not change o0's pixels.
  const source = `search synth
seed 5
noise(scaleX: rand(1, 100)).write(o0)
noise(_seed: 9, scaleX: rand(1, 100)).write(o1)
render(o0)`
  const render = (text) => Buffer.from(new CpuRenderer({ registry, kernels, kernelFactories })
    .render(text, { width: 16, height: 16, time: 0, seed: 1 }).toRgba8())
  const first = render(source)
  assert.ok(first.equals(render(source)), 'repeatable')
  assert.ok(first.equals(render(source.replace('_seed: 9', '_seed: 11'))), 'sibling seed change')
  assert.ok(first.equals(render(`${source.slice(0, -'render(o0)'.length)}noise(_seed: 9).write(o2)\nrender(o0)`)), 'extra sibling')
  // The scoped element itself is seeded by its own `_seed:`, so rendering it
  // does change when that scope is removed or re-seeded.
  const scoped = source.replace('render(o0)', 'render(o1)')
  const scopedFirst = render(scoped)
  assert.ok(scopedFirst.equals(render(scoped)), 'scoped repeatable')
  assert.ok(!scopedFirst.equals(render(scoped.replace('_seed: 9, ', ''))), 'scope does change its own element')
  assert.ok(!scopedFirst.equals(render(scoped.replace('_seed: 9', '_seed: 11'))), 'own seed changes its element')
})

test('_seed never reaches a kernel uniform', () => {
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const plan = compileDsl(`search synth, filter
seed 5
noise(_seed: 9, scaleX: rand(1, 100)).corrupt(_seed: 3, intensity: rand(0, 1)).write(o0)
noise(scaleX: rand(1, 100)).write(o1)
render(o0)`, registry)
  const steps = plan.chains.flatMap((chain) => chain.steps).filter((step) => step.kind === 'effect')
  assert.ok(steps.some((step) => step._seed !== undefined), 'the scope is compiled')
  for (const step of steps) {
    const { uniforms } = renderer.buildBindings(step.definition, step.params, step.explicitParams, null, new Map(),
      { width: 4, height: 4, time: 0, seed: 1, externalTextures: {} }, step)
    assert.deepEqual(Object.keys(uniforms).filter((name) => /^_seed/.test(name)), [])
    assert.equal(JSON.stringify(uniforms).includes('_seed'), false)
    assert.ok(!Object.hasOwn(uniforms, '_seed'))
    // `_seed` is compiled step metadata (like `_id:`), never a parameter value.
    assert.ok(!Object.hasOwn(step.params, '_seed'))
    assert.equal(JSON.stringify(step.params).includes('_seed'), false)
    assert.equal(JSON.stringify(step.explicitParams).includes('_seed'), false)
    // The only `_seed` the plan keeps is that metadata field itself.
    const metadata = JSON.parse(JSON.stringify({ ...step, definition: undefined }))
    for (const [key, value] of Object.entries(metadata)) {
      if (key === '_seed') continue
      assert.equal(JSON.stringify(value).includes('_seed'), false, `_seed leaks through step.${key}`)
    }
    if (step._seed !== undefined) assert.ok(Number.isInteger(step._seed))
  }
  // Nothing else in the compiled plan carries a `_seed` key.
  const cloned = JSON.parse(JSON.stringify(plan, (key, value) => (key === 'definition' ? undefined : value)))
  const leaks = []
  const walk = (node, path) => {
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      const next = `${path}.${key}`
      // A step's own `_seed:` metadata is the compiled scope, not a leak.
      const isStepScope = key === '_seed' && node.kind === 'effect'
      if (key === '_seed' && !isStepScope) leaks.push(next)
      walk(value, next)
    }
  }
  walk(cloned, 'plan')
  assert.deepEqual(leaks, [])
})
