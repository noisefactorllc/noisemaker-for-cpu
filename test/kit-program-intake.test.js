import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

import { decodePng } from '../src/node/png.js'
import { CpuRenderer, compileDsl, createDefaultRegistry, kernelFactories, kernels } from '../src/index.js'

// The intake test drives the same entry point the export kit ships:
// export-kit/kit.config.json maps bin/noisemaker-cpu.js to the kit's
// engine/bin/noisemaker-cpu.js and injects its program at inject.target.
const config = JSON.parse(await readFile(resolve('export-kit/kit.config.json'), 'utf8'))
const pkg = JSON.parse(await readFile(resolve('package.json'), 'utf8'))

const engineBin = config.subtrees.find((entry) => entry.to === 'engine/bin/noisemaker-cpu.js')

// Hoisted helper so the module-scope lookup stays guarded. Dereferencing
// `engineBin.from` directly throws TypeError while the file is still loading,
// which collects zero tests and hides the invariant that actually broke; the
// assertion names the missing subtree instead.
function resolveEntryPoint(entry) {
  assert.ok(entry, 'the kit must ship bin/noisemaker-cpu.js as its engine entry point')
  return resolve(entry.from)
}

const cli = resolveEntryPoint(engineBin)

function render(cliPath, programPath, outputPath) {
  return spawnSync(
    process.execPath,
    [cliPath, 'render', programPath, '--width', '2', '--height', '2', '--output', outputPath],
    { encoding: 'utf8' },
  )
}

test('the export kit targets a 2.x series and injects a DSL program file', () => {
  assert.match(String(config.series), /^2\./, 'the kit must export the 2.x series')
  assert.equal(config.inject.type, 'dsl-file')
  assert.equal(config.inject.target, 'program.dsl')
  assert.ok(engineBin, 'the kit must ship bin/noisemaker-cpu.js as its engine entry point')
  assert.equal(pkg.bin['noisemaker-cpu'], './bin/noisemaker-cpu.js')
  assert.ok(existsSync(cli), `missing export entry point ${cli}`)
})

test('an injected program renders green pixels through the exported CPU command', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-kit-intake-'))
  try {
    const program = [
      'search synth',
      'migration 12',
      'solid(color: #00ff00, _id: "paint").write(o0)',
      'render(o0)',
      '',
    ].join('\n')
    const programPath = join(dir, config.inject.target)
    const outputPath = join(dir, 'out.png')
    await writeFile(programPath, program)

    const result = render(cli, programPath, outputPath)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Rendered 2x2 CPU frame/)

    const image = decodePng(await readFile(outputPath))
    assert.equal(image.width, 2)
    assert.equal(image.height, 2)
    for (let pixel = 0; pixel < image.width * image.height; pixel += 1) {
      const offset = pixel * 4
      assert.deepEqual(
        Array.from(image.data.subarray(offset, offset + 4)),
        [0, 255, 0, 255],
        `pixel ${pixel} is not opaque green`,
      )
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a malformed injected program fails and writes no output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-kit-intake-'))
  try {
    const program = [
      'search synth',
      'shaders 99',
      'solid(color: #00ff00, _id: "paint").write(o0)',
      'render(o0)',
      '',
    ].join('\n')
    const programPath = join(dir, config.inject.target)
    const outputPath = join(dir, 'out.png')
    await writeFile(programPath, program)

    const result = render(cli, programPath, outputPath)
    assert.notEqual(result.status, 0, 'a malformed shaders directive must fail')
    assert.match(result.stderr, /99/)
    assert.equal(existsSync(outputPath), false, 'a failed render must not create output')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// The Deck 2.5 program a user downloads is search synth, points, render then a
// seed line, then a seeded particle chain. The seed must survive the intake.
const SEEDED_PROGRAM = [
  'search synth, points, render',
  'seed 7',
  'noise().pointsEmit(_id: "emit").life().pointsRender().write(o0)',
  'render(o0)',
  '',
].join('\n')

// The compile step is the CLI's own intake path (bin/noisemaker-cpu.js
// `render` reads the injected file and hands it to CpuRenderer, which calls
// compileDsl with the default catalog registry). Asserting on the plan checks
// the authored seed and the particle wiring without rasterizing the simulation,
// which runs far past any sane test budget at real canvas sizes.
test('the injected seeded particle program compiles with its authored seed and emitter', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-kit-seeded-'))
  try {
    const programPath = join(dir, config.inject.target)
    await writeFile(programPath, SEEDED_PROGRAM)
    const source = await readFile(programPath, 'utf8')
    assert.equal(source, SEEDED_PROGRAM, 'the injected file must carry the authored program verbatim')

    // Same compiler the CLI's renderDsl builds, without running any pass:
    // CpuRenderer compiles the source (renderer.js render()) with the default
    // registry, so this exercises the real CPU compile API at CLI intake.
    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
    const plan = compileDsl(source, renderer.registry, {})
    assert.deepEqual(plan.search, ['synth', 'points', 'render'], 'the authored search line must survive')
    assert.equal(plan.ast.seed?.value, 7, 'the authored seed 7 must reach the compiled plan')

    const steps = plan.chains.flatMap((chain) => chain.steps)
    const ops = steps.map((step) => plan.stepStateKeys[step.stepIndex]?.op ?? null).filter(Boolean)
    assert.deepEqual(ops, [
      'synth.noise',
      'render.pointsEmit',
      'points.life',
      'render.pointsRender',
    ])

    const emitKey = plan.elementKeys.emit
    assert.ok(emitKey, 'the emitter _id: "emit" must be a labelled element key')
    assert.equal(emitKey.op, 'render.pointsEmit')
    assert.equal(emitKey.key, 'id_emit@render.pointsEmit')
    const stateKeys = Object.values(emitKey.state)
    assert.deepEqual(stateKeys, [
      'global_xyz_id_emit@render.pointsEmit',
      'global_vel_id_emit@render.pointsEmit',
      'global_rgba_id_emit@render.pointsEmit',
    ])

    const emit = plan.stepStateKeys[1]
    assert.equal(emit.key, emitKey.key)
    assert.deepEqual(emit.state, emitKey.state, 'the emitter pass owns the labelled particle state')

    // Every downstream consumer must read the emitter's connection, by identity
    // and by key, so the pass linkage is explicit rather than positional.
    // points/life keeps its own chain-scoped global_life_data (observed key
    // global_life_data_chain_0), so only the particle channels are shared.
    for (const [index, channels] of [[2, ['global_rgba', 'global_vel', 'global_xyz']], [3, ['global_rgba', 'global_xyz']]]) {
      const pass = plan.stepStateKeys[index]
      assert.deepEqual(Object.keys(pass.shared).sort(), channels, `${pass.op} shares exactly the emitter's particle channels`)
      for (const chan of channels) {
        assert.equal(pass.shared[chan].ownerOp, 'render.pointsEmit', `${pass.op} must consume ${chan} from the emitter`)
        assert.equal(pass.shared[chan].ownerIdentity, 'emit')
        assert.equal(pass.shared[chan].ownerKey, emitKey.key)
        assert.equal(pass.shared[chan].key, emitKey.state[chan])
      }
    }
    assert.equal(plan.stepStateKeys[2].op, 'points.life')
    assert.equal(plan.stepStateKeys[3].op, 'render.pointsRender')
    assert.match(plan.stepStateKeys[3].state.global_points_trail, /^global_points_trail_/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the seeded particle program is refused when malformed, before any render', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-kit-seeded-'))
  try {
    const programPath = join(dir, config.inject.target)
    const outputPath = join(dir, 'out.png')
    await writeFile(programPath, SEEDED_PROGRAM.replace('seed 7', 'seed 7 8'))

    // The CLI parses the injected file before any pass runs, so a malformed
    // seed line is rejected at intake without rasterizing the simulation.
    const result = render(cli, programPath, outputPath)
    assert.notEqual(result.status, 0, 'a malformed seed line must fail')
    assert.match(result.stderr, /<dsl>:2:8: Expected effect or IO function name/)
    assert.equal(existsSync(outputPath), false, 'a rejected program must write no output')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
