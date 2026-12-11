import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { CpuRenderer, createDefaultRegistry, kernelFactories } from '../src/index.js'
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
