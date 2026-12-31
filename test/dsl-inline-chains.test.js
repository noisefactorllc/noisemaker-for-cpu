import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'
import { PINNED_UPSTREAM_REVISION } from '../scripts/upstream/source-lock.js'

// GAP-046. The pinned authority grammar allows a chain as an argument value
// (`Expr ::= Chain | ...`). Upstream's validator compiles a chain in a surface
// argument into its own steps ahead of the consuming effect and binds the
// argument to that temporary surface. The port compiles the chain to a hidden
// surface that is written before the consuming effect runs.

const cli = resolve('bin/noisemaker-cpu.js')
const SIZE = 8
const TIME = 0.25
const fixture = JSON.parse(await readFile(new URL('./fixtures/authority-case-programs.json', import.meta.url), 'utf8'))
const manifest = JSON.parse(await readFile(new URL('../scripts/upstream/pinned-source-manifest.json', import.meta.url), 'utf8'))

// Each pair is [inline form, the same program with each chain written to an
// unused surface and read back].
const PAIRS = [
  // A one-call chain.
  [
    'search synth, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, mixer\nsolid(color: #ff0000).write(o1)\nnoise(seed: 1).blendMode(blendTex: read(o1), mode: screen).write(o0)\nrender(o0)\n',
  ],
  // A multi-call chain.
  [
    'search synth, filter, mixer\nnoise(seed: 1).blendMode(blendTex: noise(seed: 2).invert(), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, filter, mixer\nnoise(seed: 2).invert().write(o1)\nnoise(seed: 1).blendMode(blendTex: read(o1), mode: screen).write(o0)\nrender(o0)\n',
  ],
  // Two inline arguments in one call.
  [
    'search synth, mixer\nnoise(seed: 1).alphaMask(blendTex: solid(color: #ff0000), baseTex: solid(color: #0000ff, alpha: 0.25)).write(o0)\nrender(o0)\n',
    'search synth, mixer\nsolid(color: #ff0000).write(o1)\nsolid(color: #0000ff, alpha: 0.25).write(o2)\nnoise(seed: 1).alphaMask(blendTex: read(o1), baseTex: read(o2)).write(o0)\nrender(o0)\n',
  ],
  // Positional arguments.
  [
    'search synth, mixer\nnoise(seed: 1).blendMode(solid(color: #00ff00), screen).write(o0)\nrender(o0)\n',
    'search synth, mixer\nsolid(color: #00ff00).write(o1)\nnoise(seed: 1).blendMode(read(o1), screen).write(o0)\nrender(o0)\n',
  ],
  // A chain inside a chain argument.
  [
    'search synth, filter, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000).blendMode(blendTex: noise(seed: 3), mode: multiply), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, filter, mixer\nnoise(seed: 3).write(o2)\nsolid(color: #ff0000).blendMode(blendTex: read(o2), mode: multiply).write(o1)\nnoise(seed: 1).blendMode(blendTex: read(o1), mode: screen).write(o0)\nrender(o0)\n',
  ],
  // A partial binding called in a chain argument, and a partial that holds a
  // chain argument. A partial resolves its arguments where it is called.
  [
    'search synth, mixer\nlet red = solid(color: #ff0000)\nnoise(seed: 1).blendMode(blendTex: red(), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, mixer\nsolid(color: #ff0000).write(o1)\nnoise(seed: 1).blendMode(blendTex: read(o1), mode: screen).write(o0)\nrender(o0)\n',
  ],
  [
    'search synth, mixer\nlet tint = blendMode(blendTex: solid(color: #ff0000), mode: screen)\nnoise(seed: 1).tint().write(o0)\nnoise(seed: 2).tint().write(o1)\nrender(o0)\n',
    'search synth, mixer\nsolid(color: #ff0000).write(o2)\nnoise(seed: 1).blendMode(blendTex: read(o2), mode: screen).write(o0)\nrender(o0)\n',
  ],
  // A partial that holds an automation value.
  [
    'search synth\nlet tuned = noise(seed: 1, scaleX: osc(type: oscKind.sine, min: 0.25, max: 0.75, speed: 0))\ntuned().write(o0)\nrender(o0)\n',
    'search synth\nnoise(seed: 1, scaleX: 25.75).write(o0)\nrender(o0)\n',
  ],
  // Three levels of nesting: a chain argument inside a chain argument inside a
  // chain argument. Each level keeps its own hidden surface.
  [
    'search synth, filter, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000).blendMode(blendTex: solid(color: #0000ff).invert(), mode: add), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, filter, mixer\nsolid(color: #0000ff).invert().write(o3)\nsolid(color: #ff0000).blendMode(blendTex: read(o3), mode: add).write(o2)\nnoise(seed: 1).blendMode(blendTex: read(o2), mode: screen).write(o0)\nrender(o0)\n',
  ],
  // Chain arguments of a volume generator.
  [
    'search synth, filter, synth3d, render\nheightmap3d(heightTex: solid(color: #00ff00).invert(), tex: solid(color: #ff0000), volumeSize: x16).renderLandscape3d().write(o0)\nrender(o0)\n',
    'search synth, filter, synth3d, render\nsolid(color: #00ff00).invert().write(o1)\nsolid(color: #ff0000).write(o2)\nheightmap3d(heightTex: read(o1), tex: read(o2), volumeSize: x16).renderLandscape3d().write(o0)\nrender(o0)\n',
  ],
]

const REJECTED = [
  // Upstream 9fed01d1 diagnoses non-effect elements in a chain argument.
  ['search synth, filter, mixer\nnoise().write(o1).blendMode(blendTex: read(o1).invert()).write(o0)\n', /Chain for argument 'blendTex'/],
  ['search synth, filter, mixer\nnoise().blendMode(blendTex: noise().subchain("x") { .invert() }).write(o0)\n', /Chain for argument 'blendTex'/],
  // write() is only allowed in statement context. The port reports it with the
  // existing message for a name that cannot be a chain element.
  ['search synth, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000).write(o1), mode: screen).write(o0)\nrender(o0)\n', /Expected effect or IO function name/],
  // A chain argument must produce its own image.
  ['search filter, mixer, synth\nnoise(seed: 1).blendMode(blendTex: invert(), mode: screen).write(o0)\nrender(o0)\n', /filter\/invert requires an input/],
  // An effect that the search order does not resolve.
  ['search synth, mixer\nnoise(seed: 1).blendMode(blendTex: wobble(), mode: screen).write(o0)\nrender(o0)\n', /Unknown effect "wobble"/],
]

function renderBytes(source) {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  return Buffer.from(renderer.render(source, { width: SIZE, height: SIZE, time: TIME, seed: 1 }).toRgba8())
}

test('the committed authority case programs are the parity-case.json files of the pinned manifest', () => {
  assert.equal(fixture.revision, PINNED_UPSTREAM_REVISION)
  const expected = manifest.entries.filter((entry) => entry.path.endsWith('/parity-case.json'))
  assert.equal(expected.length, 403)
  assert.deepEqual(fixture.cases.map(({ path }) => path), expected.map(({ path }) => path))
  for (const [index, { content }] of fixture.cases.entries()) {
    const bytes = Buffer.from(content, 'utf8')
    assert.equal(bytes.length, expected[index].size, expected[index].path)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected[index].sha256, expected[index].path)
  }
})

test('all authority case programs compile with compileDsl', () => {
  const registry = createDefaultRegistry()
  const failures = []
  for (const { path, content } of fixture.cases) {
    try {
      compileDsl(JSON.parse(content).dsl, registry, { sourceName: path })
    } catch (error) {
      failures.push(`${path}: ${error.message}`)
    }
  }
  assert.deepEqual(failures, [])
})

test('the eight authority case programs with chain arguments render through the ESM API', () => {
  const inline = fixture.cases.filter(({ content }) => /(Tex|tex): (solid|testPattern)\(/.test(JSON.parse(content).dsl))
  assert.equal(inline.length, 8)
  for (const { path, content } of inline) {
    const result = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
      .render(JSON.parse(content).dsl, { width: SIZE, height: SIZE, time: TIME, seed: 1 })
    assert.equal(result.width, SIZE, path)
  }
})

test('a chain argument renders the same RGBA bytes as the chain written to an unused surface and read back', () => {
  for (const [inline, flat] of PAIRS) assert.deepEqual(renderBytes(inline), renderBytes(flat), inline)
})

test('the async renderer renders a chain argument to the same bytes as the sync renderer', async () => {
  for (const [inline] of PAIRS.slice(0, 3)) {
    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
    const result = await renderer.renderAsync(inline, { width: SIZE, height: SIZE, time: TIME, seed: 1, scheduler: async () => {} })
    assert.deepEqual(Buffer.from(result.toRgba8()), renderBytes(inline), inline)
  }
})

test('the CLI renders a chain argument program to the same PNG as the two-statement form', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-inline-'))
  try {
    const args = ['render', '-', '--width', String(SIZE), '--height', String(SIZE), '--time', String(TIME), '--output']
    for (const [index, [inline, flat]] of PAIRS.slice(0, 3).entries()) {
      const first = spawnSync(process.execPath, [cli, ...args, join(dir, `${index}-inline.png`)], { encoding: 'utf8', input: inline })
      const second = spawnSync(process.execPath, [cli, ...args, join(dir, `${index}-flat.png`)], { encoding: 'utf8', input: flat })
      assert.equal(first.status, 0, first.stderr)
      assert.equal(second.status, 0, second.stderr)
      assert.deepEqual(await readFile(join(dir, `${index}-inline.png`)), await readFile(join(dir, `${index}-flat.png`)), inline)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// A starter reached through a chain argument still receives the surface the
// argument was authored with, and an implicit one is bound to the chain's own
// incoming image. Compared against the same chain written to an unused surface.
const FORWARDING_PAIRS = [
  // Authored surface argument on the nested starter.
  [
    'search synth, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000).channelCombine(gTex: solid(color: #00ff00)), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, mixer\nsolid(color: #ff0000).channelCombine(gTex: solid(color: #00ff00)).write(o1)\nnoise(seed: 1).blendMode(blendTex: read(o1), mode: screen).write(o0)\nrender(o0)\n',
    null,
  ],
  // A mixer starter that consumes the image its chain arrived with.
  [
    'search synth, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000).mashup(), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, mixer\nsolid(color: #ff0000).mashup().write(o1)\nnoise(seed: 1).blendMode(blendTex: read(o1), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, mixer\nnoise(seed: 1).blendMode(blendTex: mashup(), mode: screen).write(o0)\nrender(o0)\n',
  ],
  // An implicit starter inside a starter's own chain argument, two levels deep:
  // noise(seed: 2).mashup() must consume the second-level image, not the one
  // the outer chain arrived with.
  [
    'search synth, filter, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000).blendMode(blendTex: noise(seed: 2).mashup(), mode: add), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, filter, mixer\nnoise(seed: 2).mashup().write(o2)\nsolid(color: #ff0000).blendMode(blendTex: read(o2), mode: add).write(o1)\nnoise(seed: 1).blendMode(blendTex: read(o1), mode: screen).write(o0)\nrender(o0)\n',
    'search synth, filter, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000).blendMode(blendTex: mashup(), mode: add), mode: screen).write(o0)\nrender(o0)\n',
  ],
]

test('parameter forwarding into a nested inline starter matches the written-out chain', () => {
  for (const [inline, flat, unbound] of FORWARDING_PAIRS) {
    assert.deepEqual(renderBytes(inline), renderBytes(flat), inline)
    // Where an unbound form exists, the pair must differ from it: otherwise the
    // parity above holds without the forwarded image.
    if (unbound) assert.notDeepEqual(renderBytes(inline), renderBytes(unbound), inline)
  }
})

test('a chain argument that the authority rejects still fails', () => {
  const registry = createDefaultRegistry()
  for (const [source, error] of REJECTED) assert.throws(() => compileDsl(source, registry), error, source)
})

// A 2D starter is a plain image effect, so its replacement of the current
// volume drops volume availability: a volume renderer later in the chain has
// no volume input. Line 2 column 34 is the renderLandscape3d call of that
// replaced chain. The same chain without the 2D replacement still compiles.
test('a 2D replacement drops the volume a later volume renderer needs', () => {
  const registry = createDefaultRegistry()
  const replaced = 'search synth, synth3d, render\nnoise3d(volumeSize: x16).solid().renderLandscape3d().write(o0)\nrender(o0)\n'
  assert.throws(
    () => compileDsl(replaced, registry),
    (error) => {
      assert.match(error.message, /volume renderer render\/renderLandscape3d requires a volume input/)
      assert.match(error.message, /:2:34:/)
      return true
    },
    replaced,
  )
  assert.doesNotThrow(() => compileDsl(
    'search synth, synth3d, render\nnoise3d(volumeSize: x16).renderLandscape3d().write(o0)\nrender(o0)\n',
    registry,
  ))
})

test('the pinned case programs match the manifest digests and, when NM_REFERENCE_ROOT is available, the reference verdicts', async () => {
  // Offline the pinned manifest still carries a digest for every case program, so
  // the recorded bytes can be checked against the pin without a checkout.
  const manifestDigests = new Map(manifest.entries.map((entry) => [entry.path, entry.sha256]))
  for (const { path, content } of fixture.cases) {
    assert.equal(manifestDigests.get(path), createHash('sha256').update(content).digest('hex'), path)
  }
  const root = process.env.NM_REFERENCE_ROOT
  if (!root) return
  const reference = await loadReferenceCompiler(root)
  for (const { path, content } of fixture.cases) {
    const live = join(root, path)
    assert.equal(existsSync(live), true, path)
    assert.equal(await readFile(live, 'utf8'), content, path)
    assert.equal(reference.compile(JSON.parse(content).dsl).accepted, true, path)
  }
  for (const pair of PAIRS) for (const source of pair) assert.equal(reference.compile(source).accepted, true, source)
  for (const [source] of REJECTED) assert.equal(reference.compile(source).accepted, false, source)
})

// Hidden surfaces come from one program-wide counter. A nested argument is
// compiled before the argument that holds it, so the innermost surface takes
// the lower number, and two arguments of one call are numbered left to right.
// Both properties are what keeps sibling temporaries from colliding.
test('hidden chain-argument surfaces are numbered uniquely in compile order', () => {
  const registry = createDefaultRegistry()
  const surfaces = (source) => {
    const found = []
    const walk = (chains) => {
      for (const chain of chains) {
        for (const step of chain.steps) {
          for (const inline of step.inlineChains ?? []) {
            found.push(inline.surface)
            walk([inline.chain])
          }
        }
      }
    }
    walk(compileDsl(source, registry).chains)
    return found
  }

  const nested = surfaces('search synth, filter, mixer\nnoise(seed: 1).blendMode(blendTex: solid(color: #ff0000).blendMode(blendTex: noise(seed: 2).invert(), mode: add), mode: screen).write(o0)\nrender(o0)\n')
  assert.deepEqual(nested, ['inline:1', 'inline:0'])
  assert.equal(new Set(nested).size, nested.length)

  const siblings = surfaces('search synth, mixer\nnoise(seed: 1).alphaMask(blendTex: solid(color: #ff0000), baseTex: solid(color: #0000ff)).write(o0)\nrender(o0)\n')
  assert.deepEqual(siblings, ['inline:0', 'inline:1'])
  assert.equal(new Set(siblings).size, siblings.length)

  // The counter belongs to the program, not to one statement: a second statement
  // continues the numbering, so surfaces across statements never collide either.
  const statements = surfaces('search synth, mixer\nnoise(seed: 1).alphaMask(blendTex: solid(color: #ff0000)).write(o0)\nnoise(seed: 2).alphaMask(blendTex: solid(color: #0000ff)).write(o1)\nrender(o0)\n')
  assert.deepEqual(statements, ['inline:0', 'inline:1'])
  assert.equal(new Set(statements).size, statements.length)
})

// A volume or geometry reference is resolved on its own names only. read3d and
// write3d accept a bare identifier that begins no chain, so a name inherited from
// Object.prototype is the case that reaches volumeTargetName(): it must be refused
// as a surface rather than bound to an inherited property. Each program below
// compiles through to a chain when the Object.hasOwn(Object.prototype, name) guard
// is removed, binding the inherited name as the volume/geometry, so the test fails
// on the missing diagnostic instead of passing for an unrelated reason. `kind` is
// refused by RESERVED_TARGET_NAMES on the same path as a second pin.
test('a volume or geometry name that shadows an inherited or reserved property is refused', () => {
  const registry = createDefaultRegistry()
  for (const name of ['hasOwnProperty', '__proto__', 'constructor', 'kind']) {
    assert.throws(
      () => compileDsl(`search synth, synth3d, render\nread3d(${name}, geo0).render3d().write(o0)\nrender(o0)\n`, registry),
      new RegExp(`Expected surface reference - '${name}' is not a volume or geometry target`),
      name,
    )
    assert.throws(
      () => compileDsl(`search synth, synth3d, render\nnoise3d(volumeSize: x16).write3d(vol0, ${name}).render3d().write(o0)\nrender(o0)\n`, registry),
      new RegExp(`Expected surface reference - '${name}' is not a volume or geometry target`),
      name,
    )
    assert.throws(
      () => compileDsl(`search synth, synth3d, render\nread3d(vol0, ${name}).render3d().write(o0)\nrender(o0)\n`, registry),
      new RegExp(`Expected surface reference - '${name}' is not a volume or geometry target`),
      name,
    )
  }
  // Control: a real surface name on the same paths compiles, so each refusal above
  // comes from the name and not from the shape of the program.
  const ok = compileDsl('search synth, synth3d, render\nnoise3d(volumeSize: x16).write3d(vol0, geo0).render3d().write(o0)\nrender(o0)\n', registry)
  assert.deepEqual(
    ok.chains[0].steps.map((step) => step.kind),
    ['effect', 'write3d', 'effect', 'write'],
  )
  const read = compileDsl('search synth, synth3d, render\nread3d(vol0, geo0).render3d().write(o0)\nrender(o0)\n', registry)
  assert.deepEqual(
    read.chains[0].steps.map((step) => [step.kind, step.volume ?? null, step.geometry ?? null]),
    [['read3d', 'vol0', 'geo0'], ['effect', null, null], ['write', null, null]],
  )
})
