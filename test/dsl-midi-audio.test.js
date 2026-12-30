import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isAutomationValue } from '../src/runtime/automation.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const cli = resolve('bin/noisemaker-cpu.js')

test('VJ audio descriptors resolve to their silent minimum and manual controls keep their defaults', () => {
  const registry = createDefaultRegistry()
  const program = compileDsl(`search vj
afterimageCourt(bass: audio(low, 0.1, 1), mid: audio(band: audioBand.mid)).write(o0)
render(o0)`, registry)
  const { bass, mid, treble } = program.chains[0].steps[0].params
  assert.deepEqual([bass, mid, treble], [0.1, 0, registry.get('vj', 'afterimageCourt').params.treble.default])
})

for (const call of ['midi(channel: 1, min: 0.8)', 'audio(band: audioBand.low, min: 0.8)']) {
  test(`${call.split('(')[0]}() warns and leaves the offline parameter default`, { timeout: 15_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cpu-unsupported-input-'))
    try {
      const render = (source, name) => spawnSync(process.execPath, [cli, 'render', '-',
        '--width', '8', '--height', '8', '--seed', '1', '--time', '0.25',
        '--output', join(dir, name)], { encoding: 'utf8', input: source, timeout: 10_000 })
      const source = `search synth\nnoise(seed: 1, scaleX: ${call}).write(o0)\nrender(o0)`
      const ignored = render(source, 'ignored.png')
      const baseline = render('search synth\nnoise(seed: 1).write(o0)\nrender(o0)', 'baseline.png')
      assert.equal(ignored.status, 0, ignored.stderr)
      assert.equal(baseline.status, 0, baseline.stderr)
      assert.match(ignored.stderr, /Warning: (midi|audio)\(\) is unsupported in CPU ports; real-time input is unavailable/)
      assert.deepEqual(await readFile(join(dir, 'ignored.png')), await readFile(join(dir, 'baseline.png')))
      assert.equal(baseline.stderr, '')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test('an audio() minimum bound through a let still resolves to its silent minimum', (t) => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const program = compileDsl(`search vj
let floor = 0.22
afterimageCourt(bass: audio(low, floor)).write(o0)
render(o0)`, createDefaultRegistry())
  assert.deepEqual(program.diagnostics, [])
  assert.equal(warnings.mock.callCount(), 1)
  // The descriptor never becomes live automation offline: the bound minimum is used.
  assert.deepEqual(program.chains[0].steps[0].params.bass, 0.22)
})

for (const [source, message] of [
  ['noise(scaleX: audio()).write(o0)', /audio\(\) requires 'band' argument/],
  ['noise(scaleX: audio(nope: 1)).write(o0)', /audio\(\) unknown parameter 'nope'/],
  ['noise(scaleX: midi()).write(o0)', /midi\(\) requires 'channel' or 'zone' argument/],
  ['noise(scaleX: midi(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12)).write(o0)', /midi\(\) name, id, cc, nrpn, zone and members are keyword-only/],
]) {
  test(`unsupported input keeps its own validation: ${message.source}`, () => {
    assert.throws(
      () => compileDsl(`search synth\n${source}\nrender(o0)`, createDefaultRegistry()),
      (err) => err?.name === 'DslError' && message.test(err.message),
    )
  })
}

test('real-time descriptors are not CPU automation values', () => {
  assert.equal(isAutomationValue({ type: 'Midi' }), false)
  assert.equal(isAutomationValue({ type: 'Audio' }), false)
  assert.equal(isAutomationValue({ type: 'Oscillator' }), true)
})

for (const source of [
  'search synth\nlet rate = midi(channel: 1, min: 0.8)\nnoise(scaleX: rate).write(o0)\nrender(o0)',
  'search synth\nnoise(scaleX: osc(type: sine, speed: audio(band: low))).write(o0)\nrender(o0)',
]) {
  test('unsupported input in bindings or oscillator fields warns without creating live automation', (t) => {
    const warnings = t.mock.method(console, 'warn', () => {})
    const plan = compileDsl(source, createDefaultRegistry())
    assert.equal(warnings.mock.callCount(), 1)
    const value = plan.chains[0].steps[0].params.scaleX
    if (isAutomationValue(value)) assert.equal(value.speed, 1)
    else assert.equal(value, createDefaultRegistry().resolve('noise', ['synth']).params.scaleX.default)
  })
}
