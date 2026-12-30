import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { CpuRenderer, compileDsl, createDefaultRegistry, kernelFactories } from '../src/index.js'
import { readPng } from '../src/node/png.js'
import { compareRgba8 } from '../scripts/parity/lib.js'
import { pinDefaultSeeds } from '../scripts/parity/pin-default-seeds.js'

test('parity fixture normalization makes canonical effect seed defaults explicit', () => {
  assert.equal(pinDefaultSeeds('search synth\nnoise().write(o0)'), 'search synth\nnoise(seed: 1).write(o0)')
  assert.equal(pinDefaultSeeds('search synth\nperlin(scale: 100).write(o0)'), 'search synth\nperlin(seed: 0, scale: 100).write(o0)')
  assert.equal(pinDefaultSeeds('search synth\nnoise(seed: 9).write(o0)'), 'search synth\nnoise(seed: 9).write(o0)')
  assert.equal(pinDefaultSeeds('search classicNoisedeck\nshaders 1\nsplat().write(o0)'), 'search classicNoisedeck\nshaders 1\nsplat(seed: 1).write(o0)')
  assert.equal(pinDefaultSeeds('search classicNoisedeck\nshaders 1\nnoise3d().write(o0)'), 'search classicNoisedeck\nshaders 1\nnoise3d(seed: 1).write(o0)')
  assert.equal(pinDefaultSeeds('search synth3d\nnoise3d().write(o0)'), 'search synth3d\nnoise3d(seed: 0).write(o0)')
})

// A seeded effect nested in an argument inherits its default like a chained one, so the
// normalizer has to reach it; otherwise the fixture keeps an inherited seed and a second
// pass inserts what the first skipped.
test('parity fixture normalization pins seeded effects nested in arguments', () => {
  assert.equal(pinDefaultSeeds('search synth\nnoise(scale: perlin()).write(o0)'), 'search synth\nnoise(seed: 1, scale: perlin(seed: 0)).write(o0)')
  assert.equal(
    pinDefaultSeeds('search synth\nfrom(classicNoisedeck, bitEffects(tiles: noise(scaleX: perlin())))'),
    'search synth\nfrom(classicNoisedeck, bitEffects(seed: 63, tiles: noise(seed: 1, scaleX: perlin(seed: 0))))',
  )
  const pinned = pinDefaultSeeds('search synth\nnoise().from(mixer, coalesce(blendTex: noise(scaleX: perlin())))')
  assert.equal(pinned, 'search synth\nnoise(seed: 1).from(mixer, coalesce(blendTex: noise(seed: 1, scaleX: perlin(seed: 0))))')
  assert.equal(pinDefaultSeeds(pinned), pinned, 'normalization is idempotent')
})

// A seeded effect reached through a positional argument list still gets pinned: the
// seed is written as a keyword, which keeps every positional on its own parameter
// (compiler.js effectArguments). `perlin(100)` binds 100 to scale, so the pinned
// `perlin(seed: 0, 100)` compiles that argument list to the same parameters.
test('parity fixture normalization pins a nested seeded effect with positional arguments', async () => {
  assert.equal(pinDefaultSeeds('search synth\nperlin(100).write(o0)'), 'search synth\nperlin(seed: 0, 100).write(o0)')
  assert.equal(
    pinDefaultSeeds('search synth\nnoise(scaleX: perlin(100)).write(o0)'),
    'search synth\nnoise(seed: 1, scaleX: perlin(seed: 0, 100)).write(o0)',
  )
  assert.equal(
    pinDefaultSeeds('search synth\nnoise(type: 1, scaleX: perlin(100))'),
    'search synth\nnoise(seed: 1, type: 1, scaleX: perlin(seed: 0, 100))',
  )
  const pinned = pinDefaultSeeds('search synth\nfrom(synth, noise(scaleX: perlin(100))).write(o0)')
  assert.equal(pinned, 'search synth\nfrom(synth, noise(seed: 1, scaleX: perlin(seed: 0, 100))).write(o0)')
  assert.equal(pinDefaultSeeds(pinned), pinned, 'normalization is idempotent')
  // The seed keyword does not shift the positional next to it, so the pinned program
  // compiles to the very parameters the unpinned one did.
  const steps = (source) => compileDsl(source, createDefaultRegistry()).chains[0].steps
  const unpinned = 'search synth\nfrom(synth, noise(scaleX: perlin(100))).write(o0)'
  assert.deepEqual(steps(pinned).map((step) => step.params), steps(unpinned).map((step) => step.params))
})

// A call whose seed a positional already fills must be left alone: perlin's seed is
// its ninth parameter, so nine positionals set it and a tenth fill is impossible.
test('parity fixture normalization leaves a positionally seeded call alone', () => {
  for (const source of [
    'search synth\nperlin(1, 2, 3, 4, 5, 6, 7, 8, 9).write(o0)',
    'search synth\nperlin(1, 2, 3, 4, 5, 6, 7, 8, 9, speed: 2).write(o0)',
    'search synth\nperlin(speed: 2, 1, 2, 3, 4, 5, 6, 7, 8, 9).write(o0)',
  ]) assert.equal(pinDefaultSeeds(source), source)
})

// `from(namespace, effect(...))` resolves in that one namespace, not the search order, so
// the seed has to come from the wrapper's namespace.
test('parity fixture normalization seeds from() calls in the wrapper namespace', () => {
  assert.equal(pinDefaultSeeds('search synth\nfrom(classicNoisedeck, bitEffects()).write(o0)'), 'search synth\nfrom(classicNoisedeck, bitEffects(seed: 63)).write(o0)')
  assert.equal(pinDefaultSeeds('search classicNoisedeck\nshaders 1\nfrom(synth3d, noise3d()).write(o0)'), 'search classicNoisedeck\nshaders 1\nfrom(synth3d, noise3d(seed: 0)).write(o0)')
  assert.equal(pinDefaultSeeds('search synth\nfrom(synth3d, noise3d()).write(o0)'), 'search synth\nfrom(synth3d, noise3d(seed: 0)).write(o0)')
})

// fromCall rewrites the call node in place wherever it sits, so a `from(...)` that is
// not the statement head (a chain tail, an argument value) still resolves the inner
// call in the wrapper's namespace. Re-deriving the wrapper from tokens missed both
// shapes: `mixer/coalesce` has no seed at all, so the token rule silently pinned the
// search-order `synth/noise` default, and the nested wrapper was skipped entirely.
test('parity fixture normalization reads the from() namespace from the parsed call', () => {
  // A chain tail: the inner call is `mixer/coalesce`, which declares no seed, so
  // nothing is pinned. Reading the override from the search order pinned noise(1).
  assert.equal(
    pinDefaultSeeds('search synth\nnoise().from(mixer, coalesce(blendTex: noise())).write(o0)'),
    'search synth\nnoise(seed: 1).from(mixer, coalesce(blendTex: noise(seed: 1))).write(o0)',
  )
  // The same program with a seeded effect behind the tail wrapper: synth3d wins.
  assert.equal(
    pinDefaultSeeds('search synth\nnoise().from(synth3d, noise3d())'),
    'search synth\nnoise(seed: 1).from(synth3d, noise3d(seed: 0))',
  )
  // A from(...) nested as an argument value pins the inner call's own default.
  assert.equal(
    pinDefaultSeeds('search synth\nx(a: from(synth3d, noise3d()))'),
    'search synth\nx(a: from(synth3d, noise3d(seed: 0)))',
  )
  // A from(...) whose second argument is itself a from(...) keeps the outer namespace,
  // exactly as fromCall rewrites it (the inner call node inherits the outer namespace).
  assert.equal(
    pinDefaultSeeds('search synth\nfrom(a, from(b, noise3d()))'),
    'search synth\nfrom(a, from(b, noise3d()))',
  )
  // A from(...) that fromCall leaves as a plain call (three positionals) is not
  // rewritten, so `noise3d` is not in any namespace's seeded list.
  assert.equal(
    pinDefaultSeeds('search synth\nfrom(synth3d, noise3d(), 1)'),
    'search synth\nfrom(synth3d, noise3d(), 1)',
  )
})

test('every checked-in upstream parity fixture pins all canonical seed defaults', async () => {
  const directory = resolve('parity/upstream-defaults')
  for (const name of (await readdir(directory)).filter((entry) => entry.endsWith('.dsl'))) {
    const source = await readFile(resolve(directory, name), 'utf8')
    assert.equal(pinDefaultSeeds(source, name), source, `${name} has an inherited seed`)
  }
})

test('shaders 1 retains the classic fixtures that moved or left the current catalog', async () => {
  const registry = createDefaultRegistry()
  const renderer = new CpuRenderer({ registry, kernelFactories })
  const current = new Set(registry.list().map((effect) => effect.id.replace('/', '__')))
  const fixtures = await readdir(resolve('parity/upstream-defaults'))
  for (const file of fixtures.filter((file) => file.startsWith('classicNoisedeck__') && file.endsWith('.dsl'))) {
    const name = file.slice(0, -4)
    if (current.has(name)) continue
    const program = await readFile(resolve('parity/upstream-defaults', file), 'utf8')
    const source = program.replace('\n', '\nshaders 1\n')
    const golden = await readPng(resolve('parity/goldens/classic', `${name}.golden.png`))
    const actual = renderer.render(source, { width: 8, height: 8, time: 0.25, seed: 1, oneShot: 'initial' }).toRgba8()
    assert.equal(compareRgba8(actual, golden.data, 2).pass, true, file)
  }
})
