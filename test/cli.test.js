import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

import { decodePng, encodePng } from '../src/node/png.js'
import { effectCatalog } from '../src/effects/catalog.js'

const cli = resolve('bin/noisemaker-cpu.js')

function run(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', ...options })
}

function hasFfmpeg() {
  const probe = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' })
  return !probe.error && probe.status === 0
}

test('CLI prints help and the effect catalog', () => {
  const help = run(['--help'])
  const effects = run(['effects'])

  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /Usage: noisemaker-cpu/)
  assert.match(help.stdout, /render PROGRAM/)
  assert.doesNotMatch(help.stdout, /waveform|spectrum/i)
  assert.equal(effects.status, 0, effects.stderr)
  assert.match(effects.stdout, /synth\/noise/)
  assert.match(effects.stdout, /filter\/blur/)
  // The reactive and mesh trees are imported with the catalog, so the
  // `effects` listing covers the full 210-effect inventory.
  assert.match(effects.stdout, /synth\/scope/)
  assert.match(effects.stdout, /synth\/spectrum/)
  assert.match(effects.stdout, /synth\/roll/)
  assert.match(effects.stdout, /render\/meshRender/)
})

test('CLI renders DSL files and stdin to deterministic PNGs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const program = 'search synth, filter\nnoise(scaleX: 8, scaleY: 8, seed: 3).vignette().write(o0)\nrender(o0)\n'
    const programPath = join(dir, 'program.dsl')
    const fileOut = join(dir, 'file.png')
    const stdinOut = join(dir, 'stdin.png')
    await writeFile(programPath, program)

    const fromFile = run(['render', programPath, '--width', '8', '--height', '6', '--seed', '3', '--output', fileOut])
    const fromStdin = run(['render', '-', '--width=8', '--height=6', '--seed=3', '--output', stdinOut], { input: program })
    assert.equal(fromFile.status, 0, fromFile.stderr)
    assert.equal(fromStdin.status, 0, fromStdin.stderr)
    assert.match(fromFile.stdout, /Rendered 8x6 CPU frame/)
    assert.deepEqual(await readFile(fileOut), await readFile(stdinOut))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI effect command accepts parameters and syntax errors exit non-zero', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const output = join(dir, 'noise.png')
    const effect = run(['effect', 'noise', '--width', '4', '--height', '4', '--param', 'scaleX=4', '--param', 'scaleY=4', '--output', output])
    const bad = run(['render', '-'], { input: 'this is not DSL' })

    assert.equal(effect.status, 0, effect.stderr)
    assert.equal((await readFile(output)).subarray(1, 4).toString('ascii'), 'PNG')
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /Unknown effect|Missing required search|Expected/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI effect command renders single- and multi-surface mixers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    for (const name of ['mixer/alphaMask', 'mixer/channelCombine']) {
      const output = join(dir, `${name.split('/')[1]}.png`)
      const result = run(['effect', name, '--width=4', '--height=4', '--output', output])
      assert.equal(result.status, 0, `${name}: ${result.stderr}`)
      assert.equal((await readFile(output)).subarray(1, 4).toString('ascii'), 'PNG')
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI effect command renders a filter-kind effect with a surface param via the filter branch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    // render/pointsBillboardRender carries a `tex` (spriteTex) surface param but classifies
    // `kind: 'filter'` (every points/render-namespace effect does - see inferKind in
    // scripts/upstream/inventory.js), so bin/noisemaker-cpu.js's effect-mode auto-wiring takes
    // the single-input branch (`solid().${func}().write(o0)`) and never synthesizes a secondary
    // oN surface for `tex`; the param falls back to its own schema default ("none") instead.
    // iterationCount is pinned to 1 to keep this fast - the filter-vs-mixer wiring under test
    // doesn't depend on how many iterations run. Pins that this renders successfully rather
    // than erroring or hanging.
    const output = join(dir, 'billboard.png')
    const result = run(['effect', 'render/pointsBillboardRender', '--width=4', '--height=4', '--param', 'iterationCount=1', '--output', output])
    assert.equal(result.status, 0, result.stderr)
    const decoded = decodePng(await readFile(output))
    assert.deepEqual([decoded.width, decoded.height], [4, 4])
    assert.ok(decoded.data.every(Number.isFinite))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI effect command auto-wires every volume and loop domain into a renderable program', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const nonImageEffects = effectCatalog.filter((effect) => effect.domain !== 'image')
    assert.equal(nonImageEffects.length, 17)
    for (const effect of nonImageEffects) {
      const output = join(dir, `${effect.id.replace('/', '__')}.png`)
      const args = ['effect', effect.id, '--width=2', '--height=2', '--output', output]
      if (effect.params.volumeSize) args.push('--param', 'volumeSize=2')
      if (effect.params.iterationCount) args.push('--param', 'iterationCount=1')
      if (effect.id === 'synth3d/flythrough3d') args.push('--param', 'type=1')
      const result = run(args)
      assert.equal(result.status, 0, `${effect.id}: ${result.stderr}`)
      const decoded = decodePng(await readFile(output))
      assert.deepEqual([decoded.width, decoded.height], [2, 2], effect.id)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI rejects out-of-range numeric options and the render pixel cap', () => {
  const cases = [
    [['effect', 'noise', '--width', '0'], /width must be a positive integer/],
    [['effect', 'noise', '--width', '8.5'], /width must be a positive integer/],
    [['effect', 'noise', '--width', '8px'], /width must be a positive integer/],
    [['effect', 'noise', '--height', '0'], /height must be a positive integer/],
    [['effect', 'noise', '--time=1e999'], /time must be finite/],
    [['effect', 'noise', '--seed=1.5'], /seed must be an integer/],
    [['animate', 'synth/curl', '--frame-count=0'], /frame-count must be a positive integer/],
    [['animate', 'synth/curl', '--fps=0'], /fps must be a positive integer/],
    [['animate', 'synth/curl', '--speed=1e999'], /speed must be finite/],
  ]
  for (const [args, pattern] of cases) {
    const result = run(args)
    assert.notEqual(result.status, 0, args.join(' '))
    assert.match(result.stderr, pattern, args.join(' '))
  }

  // 4097 x 4096 = 16,781,312 pixels, just past the documented 16,777,216 cap.
  for (const [width, height] of [['4097', '4096'], ['4096', '4097']]) {
    const result = run(['effect', 'synth/solid', '--width', width, '--height', height])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /render exceeds the 16,777,216 pixel CLI limit/)
  }

  // Accept side of the same boundary: exactly 16,777,216 pixels (4096 x 4096)
  // must clear the cap check. `csl` is used because its argument parsing runs
  // before any shader is read, so an empty stdin still proves the cap passed -
  // only the shader diagnostic follows. A real 4096x4096 render is deliberately
  // not attempted here (memory/time), and compare against the 1-pixel-over run
  // above to show the cap is what separated them.
  const atCap = run(['csl', '-', '--width=4096', '--height=4096'], { input: '' })
  assert.notEqual(atCap.status, 0)
  assert.doesNotMatch(atCap.stderr, /pixel CLI limit/)
  assert.match(atCap.stderr, /CSL program requires vec4 main\(\)/)
})

test('CLI rejects malformed options and assignments with actionable diagnostics', () => {
  const cases = [
    [['effect', 'noise', '-x'], /Unknown option "-x"/],
    [['effect', 'noise', '--nope=1'], /Unknown option "--nope"/],
    [['effect', 'noise', '--height'], /Option --height requires a value/],
    [['effect', 'noise', '--param', 'scaleX'], /Expected NAME=VALUE, received "scaleX"/],
    [['apply', 'filter/invert'], /apply requires an input file/],
    [['frobnicate'], /Unknown command "frobnicate"/],
  ]
  for (const [args, pattern] of cases) {
    const result = run(args)
    assert.notEqual(result.status, 0, args.join(' '))
    assert.match(result.stderr, pattern, args.join(' '))
  }

  // Option lookup uses the own-key set only: inherited prototype names are not
  // numeric options, so they must be reported as unknown instead of being
  // accepted (previously `--constructor=1` parsed as a numeric value and rendered).
  for (const key of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
    const result = run(['effect', 'synth/solid', '--width=2', '--height=2', `--${key}=1`])
    assert.notEqual(result.status, 0, `--${key}`)
    assert.match(result.stderr, new RegExp(`Unknown option "--${key}"`), `--${key}`)
  }
})

test('CLI volume auto-wiring rejects prototype-named volumeSize choices', () => {
  // volumeSize choices live in a plain object. Resolving an inherited key there
  // used to emit a function's source into the generated DSL, surfacing as an
  // unrelated parser error ("Expected )"); the effect parameter must instead be
  // left for the DSL's own enum diagnostic.
  for (const value of ['x.constructor', 'x.__proto__', 'x.toString']) {
    const result = run(['effect', 'filter3d/palette3d', '--width=1', '--height=1', '--param', `volumeSize=${value}`, '--output', 'unused.png'])
    assert.notEqual(result.status, 0, value)
    assert.match(result.stderr, /Cannot resolve enum value for 'volumeSize'/, value)
    assert.doesNotMatch(result.stderr, /Expected "\)"/, value)
  }
})

test('CLI csl rejects mistyped uniforms and malformed texture bindings', () => {
  const shader = 'uniform int n; uniform bool b; uniform vec3 v; uniform sampler2D tex; vec4 main() { return vec4(1.0); }'
  const cases = [
    [['--uniform', 'n=1.5'], /CSL uniform "n" must be an integer/],
    [['--uniform', 'b=1'], /CSL uniform "b" must be boolean/],
    [['--uniform', 'v=[1,2]'], /CSL uniform "v" must be a vec3 JSON array/],
    [['--uniform', 'tex=1'], /CSL sampler "tex" must be supplied with --texture/],
    [['--uniform', 'missing=1'], /Unknown CSL uniform "missing"/],
    [['--texture', 'tex='], /Expected NAME=FILE, received "tex="/],
    [['--texture', '=/tmp/x.png'], /Expected NAME=FILE, received "=\/tmp\/x.png"/],
  ]
  for (const [extra, pattern] of cases) {
    const result = run(['csl', '-', ...extra], { input: shader })
    assert.notEqual(result.status, 0, extra.join(' '))
    assert.match(result.stderr, pattern, extra.join(' '))
  }
})

test('CLI apply rejects non-image domains with a direct command-level diagnostic', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const input = join(dir, 'input.png')
    await writeFile(input, encodePng({ width: 1, height: 1, data: Uint8Array.of(0, 0, 0, 255) }))
    const result = run(['apply', 'filter3d/palette3d', input])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /apply only supports image-domain effects/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI csl command parses typed uniforms and named sampler textures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const input = join(dir, 'input.png')
    const colorShader = join(dir, 'color.csl')
    const sampleShader = join(dir, 'sample.csl')
    const colorOutput = join(dir, 'color.png')
    const sampleOutput = join(dir, 'sample.png')
    await writeFile(input, encodePng({ width: 1, height: 1, data: Uint8Array.of(64, 128, 255, 255) }))
    await writeFile(colorShader, 'uniform vec3 color; uniform bool enabled; vec4 main() { return vec4(enabled ? color : vec3(0.0), 1.0); }')
    await writeFile(sampleShader, 'uniform sampler2D inputTex; vec4 main() { return texture(inputTex, uv); }')

    const color = run(['csl', colorShader, '--width=1', '--height=1', '--uniform', 'color=[1,0.5,0]', '--uniform', 'enabled=true', '--output', colorOutput])
    assert.equal(color.status, 0, color.stderr)
    assert.deepEqual([...decodePng(await readFile(colorOutput)).data], [255, 128, 0, 255])

    const sample = run(['csl', sampleShader, '--width=1', '--height=1', '--texture', `inputTex=${input}`, '--output', sampleOutput])
    assert.equal(sample.status, 0, sample.stderr)
    assert.deepEqual([...decodePng(await readFile(sampleOutput)).data], [64, 128, 255, 255])

    const unknown = run(['csl', colorShader, '--width=1', '--height=1', '--uniform', 'missing=1', '--output', colorOutput])
    assert.notEqual(unknown.status, 0)
    assert.match(unknown.stderr, /Unknown CSL uniform "missing"/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI renders reactive effects with default silent external state and rejects audio options', () => {
  // The reactive effects are catalog members; with no external state they
  // render their silent default (zero waveform/spectrum, empty note grid).
  for (const effect of ['synth/scope', 'synth/spectrum', 'synth/roll']) {
    const result = run(['effect', effect, '--width=4', '--height=4'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Rendered 4x4/)
  }
  const waveform = run(['effect', 'synth/noise', '--waveform', 'samples.json'])
  assert.notEqual(waveform.status, 0)
  assert.match(waveform.stderr, /Unknown option "--waveform"/)
})

test('CLI loads PNG input and named external textures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const input = join(dir, 'input.png')
    const output = join(dir, 'output.png')
    const program = join(dir, 'media.dsl')
    await writeFile(input, encodePng({
      width: 2,
      height: 2,
      data: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255),
    }))
    await writeFile(program, 'search synth\nmedia(imageSize: [2, 2]).write(o0)\nrender(o0)\n')

    const result = run(['render', program, '--width=2', '--height=2', '--input', input, '--texture', `textTex=${input}`, '--output', output])
    assert.equal(result.status, 0, result.stderr)
    assert.equal((await readFile(output)).subarray(1, 4).toString('ascii'), 'PNG')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI generate renders a generator and apply filters an input at its dimensions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const gen = join(dir, 'gen.png')
    const out = join(dir, 'out.png')
    const generated = run(['generate', 'synth/curl', '--width', '12', '--height', '10', '--seed', '1', '--output', gen])
    assert.equal(generated.status, 0, generated.stderr)
    assert.match(generated.stdout, /^synth\/curl/m) // echoes the resolved effect id
    const source = decodePng(await readFile(gen))
    assert.deepEqual([source.width, source.height], [12, 10])

    const applied = run(['apply', 'filter/invert', gen, '--output', out])
    assert.equal(applied.status, 0, applied.stderr)
    const inverted = decodePng(await readFile(out))
    assert.deepEqual([inverted.width, inverted.height], [12, 10]) // output tracks the input dimensions
    for (let i = 0; i < source.data.length; i += 4) {
      for (let channel = 0; channel < 3; channel += 1) assert.equal(inverted.data[i + channel], 255 - source.data[i + channel])
      assert.equal(inverted.data[i + 3], source.data[i + 3]) // alpha preserved
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI --effect random pools exclude iterated, external-texture, and non-image effects', async () => {
  // Deterministic pool check, not a statistical one: an iterated effect defaults iterationCount
  // to 60 and can take tens of seconds to minutes at real canvas sizes (see "CPU iteration
  // divergence" in docs/EFFECTS.md), so `random` must never be ABLE to select one - not just be
  // unlikely to. External-texture effects (synth/media, filter/text) are excluded for the mirror
  // reason: `random` binds no image, so picking one exits nonzero. Re-derive pickEffect's own pool
  // predicate against the real catalog and assert every candidate satisfies it.
  // External-input effects (reactive synth/roll|scope|spectrum, mesh render/meshLoader|
  // meshRender) are excluded too: the CLI binds no MIDI, audio or mesh input, so a random
  // pick would show only silent-input or empty-mesh output.
  for (const kind of ['generator', 'filter']) {
    const excluded = effectCatalog.filter((effect) => effect.kind === kind && effect.iterated === true)
    assert.ok(excluded.length > 0, `expected at least one iterated ${kind} effect to exclude (catalog drift?)`)
    const pool = effectCatalog.filter(
      (effect) => effect.kind === kind && effect.domain === 'image' && !effect.iterated && !effect.externalTexture
        && !['synth/roll', 'synth/scope', 'synth/spectrum', 'render/meshLoader', 'render/meshRender'].includes(effect.id),
    )
    assert.ok(pool.length > 0, `expected a non-empty random pool for kind "${kind}"`)
    assert.ok(pool.every((effect) => effect.iterated !== true), `random pool for kind "${kind}" must exclude every iterated effect`)
    assert.ok(pool.every((effect) => !effect.externalTexture), `random pool for kind "${kind}" must exclude every external-texture effect`)
    assert.ok(pool.every((effect) => effect.domain === 'image'), `random pool for kind "${kind}" must only contain image-domain effects`)
    assert.ok(
      pool.every((effect) => !['synth/roll', 'synth/scope', 'synth/spectrum', 'render/meshLoader', 'render/meshRender'].includes(effect.id)),
      `random pool for kind "${kind}" must exclude every external-input effect`,
    )
  }
  // synth/media is a generator requiring imageTex: it was reachable by `generate random` before
  // this exclusion and exited 1 whenever it came up.
  assert.equal(effectCatalog.find((effect) => effect.id === 'synth/media')?.externalTexture, 'imageTex')
  assert.equal(effectCatalog.find((effect) => effect.id === 'synth3d/noise3d')?.domain, 'volume-generator')

  // End-to-end: exercise the real CLI dispatch (bin/noisemaker-cpu.js's pickEffect), not just the
  // catalog data above. Small canvas keeps this fast; `--effect random` can genuinely land on any
  // pool member, so a handful of repeats gives real (if not exhaustive) coverage of the wiring.
  const iteratedIds = new Set(effectCatalog.filter((effect) => effect.iterated === true).map((effect) => effect.id))
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const gen = join(dir, 'gen.png')
    for (let i = 0; i < 8; i += 1) {
      const generated = run(['generate', 'random', '--width', '4', '--height', '4', '--output', gen])
      assert.equal(generated.status, 0, generated.stderr)
      const id = generated.stdout.split('\n')[0].trim()
      assert.ok(!iteratedIds.has(id), `generate random must never pick an iterated effect, picked "${id}"`)
    }
    const base = run(['generate', 'synth/solid', '--width', '4', '--height', '4', '--output', gen])
    assert.equal(base.status, 0, base.stderr)
    for (let i = 0; i < 8; i += 1) {
      const out = join(dir, 'out.png')
      const result = run(['apply', 'random', gen, '--output', out])
      assert.equal(result.status, 0, result.stderr)
      const id = result.stdout.split('\n')[0].trim()
      assert.ok(!iteratedIds.has(id), `apply random must never pick an iterated effect, picked "${id}"`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI run renders DSL from stdin and apply rejects a generator id', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const out = join(dir, 'run.png')
    const program = 'search synth\nsolid(color: #336699).write(o0)\nrender(o0)\n'
    const rendered = run(['run', '--width', '4', '--height', '4', '--output', out], { input: program })
    assert.equal(rendered.status, 0, rendered.stderr)
    assert.deepEqual([...decodePng(await readFile(out)).data.slice(0, 4)], [0x33, 0x66, 0x99, 0xff])

    // apply seeds its input as o0 and reads it, so a generator id can't begin the chain.
    const bad = run(['apply', 'synth/solid', out])
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /must begin a chain|requires an input/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI animate keeps frames when ffmpeg is unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    const frames = join(dir, 'frames')
    // Empty PATH hides ffmpeg; --save-frames makes the fallback keep frames and exit 0.
    const result = run(
      ['animate', 'synth/curl', '--width', '8', '--height', '8', '--frame-count', '2', '--seed', '1', '--save-frames', frames],
      { env: { ...process.env, PATH: '' } },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /ffmpeg not found/)
    assert.equal((await readFile(join(frames, 'frame_0000.png'))).subarray(1, 4).toString('ascii'), 'PNG')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI animate defaults its output to animation.mp4', { skip: !hasFfmpeg() }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    // No --filename: must default to animation.mp4 (never art.png), written into cwd.
    const result = run(['animate', 'synth/curl', '--width', '8', '--height', '8', '--frame-count', '3', '--seed', '1'], { cwd: dir })
    assert.equal(result.status, 0, result.stderr)
    assert.ok((await readFile(join(dir, 'animation.mp4'))).length > 0)
    assert.equal(existsSync(join(dir, 'art.png')), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// Every exported kit ships the kit README template. Its "cannot render" section
// names each external-input effect, and the render command runs each of them.
test('kit README names the external-input effects, and the render command runs each', async () => {
  const template = await readFile(resolve('export-kit/kit/README.template.md'), 'utf8')
  const section = template.split('## What this port cannot render')[1].split('\n## ')[0]
  const named = [...section.matchAll(/^- (.*)$/gm)].flatMap((line) => [...line[1].matchAll(/`([a-z0-9]+\/[A-Za-z0-9]+)`/g)].map((match) => match[1]))
  const external = ['synth/roll', 'synth/scope', 'synth/spectrum', 'render/meshLoader', 'render/meshRender']
  assert.deepEqual([...named].sort(), [...external].sort())
  assert.doesNotMatch(section, /cannot render \w+ effects/, 'the render command refuses no effect')
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    for (const id of external) {
      const fixture = resolve(`parity/upstream-defaults/${id.replace('/', '__')}.dsl`)
      const result = run(['render', fixture, '--width', '8', '--height', '8', '--output', join(dir, 'out.png')])
      assert.equal(result.status, 0, `${id}: exit ${result.status} ${result.stderr}`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// The upstream pipeline creates mesh0 as zero-filled textures, so the pinned
// authority renders these fixture programs with no mesh loaded and no error.
// Authority readback (WebGL2, ANGLE Metal, 16x16, time 0.25): one RGBA value each.
test('CLI renders the mesh fixture programs with no mesh loaded, as the authority does', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'noisemaker-cpu-'))
  try {
    for (const [fixture, rgba] of [['render__meshRender', [25, 25, 38, 255]], ['render__meshLoader', [128, 128, 128, 255]]]) {
      const output = join(dir, `${fixture}.png`)
      const result = run(['render', resolve(`parity/upstream-defaults/${fixture}.dsl`), '--width', '16', '--height', '16', '--output', output])
      assert.equal(result.status, 0, `${fixture}: ${result.stderr}`)
      const png = decodePng(await readFile(output))
      assert.equal(png.width, 16)
      assert.equal(png.height, 16)
      const values = new Set()
      for (let i = 0; i < png.data.length; i += 4) values.add(Array.from(png.data.subarray(i, i + 4)).join(','))
      assert.deepEqual([...values], [rgba.join(',')], fixture)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
