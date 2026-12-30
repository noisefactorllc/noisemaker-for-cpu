import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createDefaultRegistry, kernels, kernelFactories } from '../src/effects/catalog.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { tokenizeDsl } from '../src/dsl/tokenize.js'

// The 21 stateful/particle effects added on top of the 167-effect baseline (see
// docs/EFFECTS.md's "CPU iteration divergence" section). Each has a checked-in default program
// at parity/upstream-defaults/<namespace>__<func>.dsl (seed-pinned, shared with the parity
// runner) — that fixture IS "the default program" this file renders.
const ITERATED = [
  'filter/convolutionFeedback',
  'filter/feedback',
  'filter/motionBlur',
  'filter/temporalAberration',
  'points/attractor',
  'points/buddhabrot',
  'points/dla',
  'points/flock',
  'points/flow',
  'points/hydraulic',
  'points/lenia',
  'points/life',
  'points/physarum',
  'points/physical',
  'render/pointsBillboardRender',
  'render/pointsEmit',
  'render/pointsRender',
  'synth/cellularAutomata',
  'synth/mnca',
  'synth/navierStokes',
  'synth/reactionDiffusion',
]

// Effects whose passes carry a `repeat` uniform (navierStokes pressure, reactionDiffusion
// simulate). Upstream (shaders/src/runtime/pipeline.js render(), resolveRepeatCount) executes
// those passes exactly `iterations` times per frame — there is NO group-level multiplier — so
// the CPU group's `iterationCount` is inert above 0 for these: the per-frame evolution is
// governed by the pass's `iterations` uniform instead.
const REPEAT_CARRIED = new Set(['synth/navierStokes', 'synth/reactionDiffusion'])

// Effects whose N=4 vs N=8 default-program output is empirically byte-identical at this file's
// test scale (16x16 or 8x8, stateSize 64, seed/time pinned by the fixture) — re-verified directly
// against the live catalog, not assumed. Two DIFFERENT, non-interchangeable reasons
// produce N=4-vs-N=8 byte-equality, and conflating them (as an earlier draft of this comment did)
// is itself a bug: only one of the two is genuine settling.
//
// `SETTLES_BY_N8`: the output is byte-identical from N=4 all the way through N=60 (re-verified) -
// these have genuinely reached a stable configuration:
const SETTLES_BY_N8 = new Set([
  'filter/feedback', // a delay-line/blend loop that stabilizes within a handful of frames.
])
// `render/pointsBillboardRender` used to settle here: its 40-pixel sprites saturated the
// canvas. Its fixture now draws density 0.1 at pointSize 4, so it measurably advances between
// N=4 and N=8 and takes the strict advancing branch.
// `points/physical`, `render/pointsEmit`, and `render/pointsRender` (all three share one fixture)
// used to be listed here as settled; after the generated `hash_uint` kernels were routed to the
// LCG body the pinned authority GLSL declares, their agent respawn sequences no longer freeze the
// output between N=4 and N=8, so they take the strict advancing branch.
//
// `PLATEAUS_BY_N8`: the output is NOT stable - N=4..8 is a deterministic plateau at THIS exact
// test scale, but iterating further resumes changing the output. This is a small-scale artifact,
// not evidence of settling. Do not describe this as "settled" or "converged" in code or docs.
// `points/lenia` used to plateau here (first differing at N=22) while its agent pass bound the
// state texture size as `resolution`; with the render size bound, as upstream does, it advances
// between N=4 and N=8 and takes the strict advancing branch.
// `points/flow`, `points/life`, and `points/physarum` used to plateau here too (byte-identical
// N=4..8, flow/life first differing at N=10 and physarum at N=11); after the generated
// `hash_uint` kernels were routed to the LCG body the pinned authority GLSL declares, all three
// measurably advance between N=4 and N=8, so they take the strict advancing branch.
const PLATEAUS_BY_N8 = new Set([])
const CONVERGES_BY_N8 = new Set([...SETTLES_BY_N8, ...PLATEAUS_BY_N8])

// `synth/cellularAutomata`, `synth/mnca`, and `synth/reactionDiffusion` size their internal
// simulation grid as `ceil(canvasSize / zoom)`. At this file's 16x16 canvas their own default
// `zoom` (32, 8, and 8 respectively) collapses that grid to 1x1 or 2x2 - `cellularAutomata`'s
// default is provably degenerate (re-verified: at zoom:32/16x16, every live cell dies after
// exactly one tick under its rule and the grid stays all-zero through iterationCount:60, at every
// seed tried - the N=4-vs-N=8 equality this produced was never simulation logic, it was
// mathematical extinction), and `reactionDiffusion`'s default 2x2 grid was ALSO the cause of a
// false N=4-vs-N=8 plateau (re-verified: it evolves normally at a larger 32x32 canvas). `zoom: 2`
// (an 8x8 grid at 16x16) restores a real, non-degenerate grid for all three - re-verified directly
// to evolve (N=4 differs from N=8) once applied. `mnca` was already correctly classified as
// evolving even at its own marginal 2x2 default grid, but gets the same override for consistency
// and a more representative test (240/256 nonzero pixels at zoom:2, vs. a barely-functional 2x2
// grid otherwise).
const ZOOM_OVERRIDE = new Map([
  ['synth/cellularAutomata', 2],
  ['synth/mnca', 2],
  ['synth/reactionDiffusion', 2],
])

// points/lenia (convolution search radius over its agent grid) and synth/navierStokes (a 30-step
// internal pressure-solve per rendered pixel, independent of iterationCount) are the most
// expensive of the 21 per rendered pixel, so they get the smallest canvas here to keep this file fast.
function sizeFor(id) {
  return id === 'points/lenia' || id === 'synth/navierStokes' ? 8 : 16
}

// Mirrors scripts/parity/pin-default-seeds.js's own token-scan-and-insert technique: locate the
// first `funcName(...)` call and insert `argName: value` as its first argument. A no-op (returns
// `source` unchanged) if the call already carries that argument explicitly, so a fixture's own
// authored value (e.g. points/buddhabrot's `pointsEmit(stateSize: 512)`) is never silently
// shadowed by a duplicate, contradictory argument.
function withNamedArg(source, funcName, argName, value) {
  const tokens = tokenizeDsl(source)
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const call = tokens[index]
    if (call.type !== 'identifier' || call.lexeme !== funcName || tokens[index + 1]?.lexeme !== '(') continue
    const open = tokens[index + 1]
    let depth = 0
    let closeIndex = -1
    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
      if (tokens[cursor].lexeme === '(') depth += 1
      else if (tokens[cursor].lexeme === ')' && --depth === 0) {
        closeIndex = cursor
        break
      }
    }
    if (closeIndex < 0) throw new Error(`${funcName}: unterminated call in fixture`)
    let argDepth = 0
    for (let cursor = index + 2; cursor < closeIndex; cursor += 1) {
      const token = tokens[cursor]
      if (['(', '['].includes(token.lexeme)) argDepth += 1
      else if ([')', ']'].includes(token.lexeme)) argDepth -= 1
      else if (argDepth === 0 && token.type === 'identifier' && token.lexeme === argName && tokens[cursor + 1]?.lexeme === ':') {
        return source
      }
    }
    const hasArgs = closeIndex > index + 2
    const insertText = hasArgs ? `${argName}: ${value}, ` : `${argName}: ${value}`
    return source.slice(0, open.index + 1) + insertText + source.slice(open.index + 1)
  }
  throw new Error(`Call "${funcName}(" not found in fixture source`)
}

// `render/pointsEmit` is the only definition that opens an iteration group (see
// src/runtime/iteration.js), so it is always the group owner whenever a fixture chains through
// it; only the owner's own `iterationCount` controls how many times the group runs
// (src/runtime/renderer.js's `runIteratedGroupSync`/`Async`: `N = group.steps[0].params.
// iterationCount`). Every non-particle fixture (filter/*, synth/*) forms its own single-step
// group, so its own call is the owner.
function ownerFuncFor(id, source) {
  return source.includes('pointsEmit(') ? 'pointsEmit' : id.split('/')[1]
}

function fixtureSource(id) {
  const name = id.replace('/', '__')
  return readFileSync(resolve('parity/upstream-defaults', `${name}.dsl`), 'utf8')
}

// Renders an iterated effect's checked-in default program with `iterationCount` overridden on
// the group owner (and `stateSize` floored to the DSL-enforced minimum of 64 for any
// `pointsEmit`-owned chain, keeping the whole file fast). Returns a COPY of the rendered bytes:
// `CpuRenderer` pools its surfaces, so a later `render()` call on the same renderer can recycle
// the exact buffer a previous result pointed at — every other determinism check in this codebase
// spreads/copies out for the same reason (see e.g. test/iterated-effects.test.js).
function renderDefault(renderer, id, { iterationCount, iterations } = {}) {
  let source = fixtureSource(id)
  const ownerFunc = ownerFuncFor(id, source)
  if (iterationCount !== undefined) source = withNamedArg(source, ownerFunc, 'iterationCount', iterationCount)
  if (iterations !== undefined) source = withNamedArg(source, ownerFunc, 'iterations', iterations)
  if (ownerFunc === 'pointsEmit') source = withNamedArg(source, 'pointsEmit', 'stateSize', 64)
  if (ZOOM_OVERRIDE.has(id)) source = withNamedArg(source, ownerFunc, 'zoom', ZOOM_OVERRIDE.get(id))
  const size = sizeFor(id)
  const result = renderer.render(source, { width: size, height: size, time: 0.25, seed: 1, oneShot: 'initial' })
  return Float32Array.from(result.surface.data)
}

function allFinite(data) {
  return data.every(Number.isFinite)
}

// Renders a default program the same way `renderDefault` does (same fixture, overrides, size,
// time and seed) and returns the executed-pass count from the render's stats — the observable
// for pass `repeat` machinery (see the navierStokes branch in the test below).
function passCount(renderer, id, opts = {}) {
  let source = fixtureSource(id)
  const ownerFunc = ownerFuncFor(id, source)
  if (opts.iterationCount !== undefined) source = withNamedArg(source, ownerFunc, 'iterationCount', opts.iterationCount)
  if (opts.iterations !== undefined) source = withNamedArg(source, ownerFunc, 'iterations', opts.iterations)
  if (ZOOM_OVERRIDE.has(id)) source = withNamedArg(source, ownerFunc, 'zoom', ZOOM_OVERRIDE.get(id))
  const size = sizeFor(id)
  return renderer.render(source, { width: size, height: size, time: 0.25, seed: 1, oneShot: 'initial' }).stats.passes
}

function nonZeroPixels(surface) {
  const { data, width, height } = surface
  let count = 0
  for (let index = 0; index < width * height; index += 1) {
    const base = index * 4
    if (data[base] !== 0 || data[base + 1] !== 0 || data[base + 2] !== 0) count += 1
  }
  return count
}

test('every iterated effect default program renders finite bytes and evolves with iterationCount', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  for (const id of ITERATED) {
    const zero = renderDefault(renderer, id, { iterationCount: 0 })
    const four = renderDefault(renderer, id, { iterationCount: 4 })
    const eight = renderDefault(renderer, id, { iterationCount: 8 })

    assert.ok(allFinite(zero), `${id} iterationCount:0 produced non-finite pixels`)
    assert.ok(allFinite(four), `${id} iterationCount:4 produced non-finite pixels`)
    assert.ok(allFinite(eight), `${id} iterationCount:8 produced non-finite pixels`)

    if (id === 'filter/temporalAberration') {
      // temporalAberration reads pre-shift history with default delays (0, 4, 8) and falls
      // back to the live rgba16f frame for unwritten slots (`slots[k] = (s.a < 0.5) ? cur : s`).
      // On iterationCount:4 (last read at frame 3), _h4 and _h8 are still empty, so N=4 matches
      // N=0. Each additional tick also regenerates the animated input. Verify N=8 differs once
      // the rgba8unorm _h4 history stage has filled.
      assert.deepEqual(zero, four, `${id} ramp-in at iterationCount:4 must fall back to the live frame`)
      assert.equal(
        passCount(renderer, id, { iterationCount: 4 }) - passCount(renderer, id, { iterationCount: 0 }),
        4 * 9 + 3,
        `${id} must execute every history pass and refresh the input after the first tick`,
      )
      assert.notDeepEqual(zero, eight, `${id} iterationCount:0 must differ from iterationCount:8 once _h4 fills`)
    } else {
      // N=0 is the documented bypass (a clone of the group's input, zero passes run — see
      // docs/EFFECTS.md); N=4 actually runs the simulation. These must differ for every remaining
      // iterated effect, with no exceptions - verified true across all of them.
      assert.notDeepEqual(zero, four, `${id} iterationCount:0 must differ from iterationCount:4 (the N=0 bypass must be observable)`)
    }

    if (CONVERGES_BY_N8.has(id)) {
      // Documented exception, not a silent skip - see SETTLES_BY_N8/PLATEAUS_BY_N8 above for the
      // measured, per-effect reason. Never say "converged" for a PLATEAUS_BY_N8 member: it hasn't.
      const reason = SETTLES_BY_N8.has(id)
        ? `${id} has genuinely settled (byte-identical from iterationCount:4 through :60, re-verified)`
        : `${id} is on a deterministic plateau at this test scale (byte-identical N=4..8, but resumes changing at a larger iterationCount or canvas - this is NOT settling)`
      assert.deepEqual(four, eight, reason)
    } else if (REPEAT_CARRIED.has(id)) {
      // Upstream semantics: the group loop is inert above 0 for these (the pass `repeat`
      // uniform is the per-frame multiplier), so N=4 and N=8 must be byte-identical — and the
      // `iterations` uniform must be the real, observable driver of per-frame evolution.
      // navierStokes' nsPressure is a single Jacobi step that converges at these scales — see
      // the branch below for how its repeat machinery is observed instead.
      if (id === 'synth/navierStokes') {
        // nsPressure is ONE Jacobi relaxation step repeated `iterations` times per frame, and
        // the pressure field measurably converges within 4 iterations at every tested scale
        // (8x8, 16x16, 32x32): iterations:8/:12/:40 render byte-identical to :4 through the
        // final dye pass. That byte-identity is convergence physics, not missing wiring — the
        // executed-pass count is the observable that proves the repeat consumes the uniform.
        const base = passCount(renderer, id, { iterationCount: 4, iterations: 4 })
        const more = passCount(renderer, id, { iterationCount: 4, iterations: 12 })
        assert.equal(more - base, 8, `${id} nsPressure pass must execute once per iterations unit`)
      } else {
        const it4 = renderDefault(renderer, id, { iterationCount: 4, iterations: 4 })
        const it12 = renderDefault(renderer, id, { iterationCount: 4, iterations: 12 })
        assert.ok(allFinite(it4) && allFinite(it12), `${id} iterations:4/:12 produced non-finite pixels`)
        assert.notDeepEqual(it4, it12, `${id} pass iterations uniform must drive per-frame evolution`)
      }
    } else {
      assert.notDeepEqual(four, eight, `${id} state must still be advancing between iterationCount:4 and iterationCount:8`)
    }

    assert.deepEqual(renderDefault(renderer, id, { iterationCount: 4 }), four, `${id} must be deterministic at a fixed iterationCount`)
  }
})

test('particle chain accumulates trails across iterations', () => {
  // perlin().pointsEmit(stateSize: 64).dla().pointsRender() at 16x16 (stateSize floored to the
  // DSL-enforced minimum of 64, not an illustrative 16 - see withNamedArg's doc comment
  // above): DLA (diffusion-limited aggregation) only ever accretes, so its stuck
  // population is monotonically non-decreasing in iteration count.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const program = (n) => `search synth, points, render\nperlin().pointsEmit(stateSize: 64, iterationCount: ${n}).dla().pointsRender().write(o0)\nrender(o0)`
  const one = renderer.render(program(1), { width: 16, height: 16, time: 0.25, seed: 1, oneShot: 'initial' })
  const eight = renderer.render(program(8), { width: 16, height: 16, time: 0.25, seed: 1, oneShot: 'initial' })

  assert.notDeepEqual([...eight.surface.data], [...one.surface.data], 'iterationCount 8 must differ from 1')
  assert.ok(nonZeroPixels(eight.surface) >= nonZeroPixels(one.surface), 'trail coverage must not shrink as iterationCount grows')
})

test('two particle pipelines in one chain do not share state', () => {
  // Two independent pointsEmit()...pointsRender() segments in ONE chain (no read/write boundary
  // between them): computeIterationGroups (src/runtime/iteration.js) closes the first particle
  // group and opens a second, independent one the moment it sees the second pointsEmit() declare
  // global_xyz again, even though the first group is still "open" (references the same particle-
  // state names). Changing ONLY the second segment's seed must change the output, proving the
  // second group's own groupResources are fresh rather than leaking/inheriting the first group's.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const program = (secondSeed) => `search synth, points, render
perlin(seed: 1).pointsEmit(seed: 1, stateSize: 64, iterationCount: 4).dla().pointsRender().pointsEmit(seed: ${secondSeed}, stateSize: 64, iterationCount: 4).dla().pointsRender().write(o0)
render(o0)`

  const a = renderer.render(program(2), { width: 16, height: 16, time: 0.25, seed: 1, oneShot: 'initial' })
  const b = renderer.render(program(9), { width: 16, height: 16, time: 0.25, seed: 1, oneShot: 'initial' })
  assert.notDeepEqual([...b.surface.data], [...a.surface.data], 'changing only the second pointsEmit seed must change the final output')

  const aAgain = renderer.render(program(2), { width: 16, height: 16, time: 0.25, seed: 1, oneShot: 'initial' })
  assert.deepEqual([...aAgain.surface.data], [...a.surface.data], 'two independent groups in one chain must still render deterministically')
})

test('a points sim effect with no upstream pointsEmit passes its input through unchanged', () => {
  // No pointsEmit ahead of a points/* effect means computeIterationGroups (src/runtime/
  // iteration.js) finds no group owner to seed global_xyz from - the sim falls back to a fresh,
  // zeroed particle-state texture (its own stateSize default, or 256 if it declares none - see
  // docs/EFFECTS.md's "points" section and PARTICLE_STATE_FALLBACK_SIZE in
  // src/runtime/renderer.js). A zeroed global_xyz means every agent's pos.w is 0, which upstream's
  // own agent shaders treat as dead: a dead agent neither moves nor deposits, so the whole pass
  // graph is a no-op and the step's output is simply its input, byte-for-byte - an actual
  // passthrough, not an approximation of inertness. Checked for two independent points effects
  // (one with no own stateSize param, one with) so the assertion isn't an accident of one
  // family's math.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const size = 8
  const renderOptions = { width: size, height: size, time: 0.25, seed: 1, oneShot: 'initial' }
  const base = renderer.render('search synth\nsolid(color: #58c).write(o0)\nrender(o0)', renderOptions)
  const baseBytes = Float32Array.from(base.surface.data)

  for (const func of ['flock', 'life']) {
    const program = `search points, synth\nsolid(color: #58c).${func}(iterationCount: 4).write(o0)\nrender(o0)`
    const result = renderer.render(program, renderOptions)
    assert.deepEqual(Float32Array.from(result.surface.data), baseBytes, `points/${func} with no upstream pointsEmit must pass its input through unchanged`)
  }
})

test('negative iterationCount takes the same no-op bypass as iterationCount:0', () => {
  // Break caught: a renderer that tests `iterationCount === 0` instead of `!(N > 0)` would run
  // the pass graph for a negative count, or (worse) skip the group without cloning its input.
  // Verified for a plain iterated effect (one pass per iteration) and for a repeat-carried one.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const renderOptions = { width: 8, height: 8, time: 0.25, seed: 1, oneShot: 'initial' }
  const runs = (source) => {
    const result = renderer.render(source, renderOptions)
    return { bytes: Float32Array.from(result.surface.data), passes: result.stats.passes }
  }
  // The filter must continue the generator's chain: a filter statement cannot open a chain on
  // its own ("filter filter/feedback requires an input" - src/dsl/compiler.js), so `noise()` and
  // the effect are one chain and the effect's output is compared against the bare generator.
  const program = (id, count, extra = '') =>
    `search synth, filter\nnoise(seed: 1).${id}(iterationCount: ${count}${extra}).write(o0)\nrender(o0)`

  const input = runs('search synth\nnoise(seed: 1).write(o0)\nrender(o0)')
  for (const [id, extra] of [['feedback', ''], ['navierStokes', ', iterations: 12'], ['reactionDiffusion', ', iterations: 8']]) {
    assert.deepEqual(runs(program(id, 0, extra)).bytes, input.bytes, `${id} iterationCount:0 must clone its input byte-for-byte`)
    const zero = runs(program(id, 0, extra))
    for (const negative of [-1, -7]) {
      const negativeRun = runs(program(id, negative, extra))
      assert.deepEqual(negativeRun.bytes, zero.bytes, `${id} iterationCount:${negative} must clone the input exactly like iterationCount:0`)
      assert.equal(negativeRun.passes, zero.passes, `${id} iterationCount:${negative} must run no group passes`)
    }
  }
})

test('iterationCount:1 on a repeat-carried effect still executes its full per-frame pass graph', () => {
  // The boundary the N=0 bypass sits next to: for effects whose passes carry `repeat`, the group
  // loop is clamped to one iteration, so N=1 must run the repeat machinery (many passes) rather
  // than short-circuit. Break caught: clamping with `Math.min(requested, 1)` before the `N > 0`
  // test would turn a clamped 1 into a bypass if the clamp were ever written as <= 0, deceiving
  // the "repeat carries the count" rule the main test above depends on.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const passCount = (id, count, iterations) => {
    let source = fixtureSource(id)
    source = withNamedArg(source, id.split('/')[1], 'iterationCount', count)
    source = withNamedArg(source, id.split('/')[1], 'iterations', iterations)
    const size = sizeFor(id)
    return renderer.render(source, { width: size, height: size, time: 0.25, seed: 1, oneShot: 'initial' }).stats.passes
  }
  for (const [id, iterations] of [['synth/navierStokes', 4], ['synth/reactionDiffusion', 4]]) {
    const bypassed = passCount(id, 0, iterations)
    const once = passCount(id, 1, iterations)
    assert.ok(once > bypassed, `${id} iterationCount:1 must run passes (got ${once}) beyond the N=0 bypass (${bypassed})`)
  }
})

test('a fractional iterationCount is rounded half-up by int coercion, not ceil()ed, before the group loop', () => {
  // `iterationCount` is a `type: "int"` param, so it never reaches the renderer fractionally:
  // src/dsl/discrete-int.js's coerceDiscreteInt applies binary64 Math.round (ties toward
  // +Infinity) at compile time, and the group loop then runs that integer count. The two
  // consequences this pins, both of which a `Math.ceil` at either layer would get wrong:
  //   * 0.4 rounds DOWN to 0, so it takes the documented N=0 bypass rather than running once.
  //     (Verified: 0.4 renders byte-identical to iterationCount:0, with the same 1-pass count.)
  //   * 0.5 rounds UP to 1 and 2.5 to 3, i.e. half-up ties.
  // 2.4 is asserted to equal 2 so the rounding is not read as "any fraction runs one extra".
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const renderOptions = { width: 8, height: 8, time: 0.25, seed: 1, oneShot: 'initial' }
  const run = (count) => {
    const result = renderer.render(
      `search synth, filter\nnoise(seed: 1).feedback(iterationCount: ${count}).write(o0)\nrender(o0)`,
      renderOptions,
    )
    return { bytes: Float32Array.from(result.surface.data), passes: result.stats.passes }
  }
  const zero = run(0)
  const fourth = run('0.4')
  assert.deepEqual(fourth.bytes, zero.bytes, 'iterationCount:0.4 must round to 0 and take the bypass')
  assert.equal(fourth.passes, zero.passes, 'iterationCount:0.4 must run no group passes')
  assert.equal(run('0.5').passes, run(1).passes, 'iterationCount:0.5 must round up to 1')
  assert.equal(run('2.5').passes, run(3).passes, 'iterationCount:2.5 must round up to 3')
  assert.equal(run('2.4').passes, run(2).passes, 'iterationCount:2.4 must round down to 2')
})

test('pointsEmit stateSize below the DSL minimum is floored, so 0, -4 and 63 all render as 64', () => {
  // The documented floor is 64 (docs/EFFECTS.md's particle-group section). Only 64 itself was
  // covered; a clamp applied after texture allocation, or one that lets 0 through, would change
  // the agent population. 65 is asserted to differ so the check cannot pass on a constant image.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const renderOptions = { width: 8, height: 8, time: 0.25, seed: 1, oneShot: 'initial' }
  const chain = (stateSize) => Float32Array.from(renderer.render(
    `search synth, points, render\nperlin(seed: 1).pointsEmit(stateSize: ${stateSize}, iterationCount: 2).dla().pointsRender(density: 0.1).write(o0)\nrender(o0)`,
    renderOptions,
  ).surface.data)
  const at64 = chain(64)
  for (const floored of [0, -4, 63]) {
    assert.deepEqual(chain(floored), at64, `stateSize:${floored} must floor to 64`)
  }
  assert.notDeepEqual(chain(65), at64, 'stateSize:65 must not coincide with the floored 64')

  // The clamp is applied AFTER the int is rounded, so the S002 warning reports the rounded
  // value, not the literal one: 63.4 is "got 63, clamped to 64", while 63.5 rounds up to 64 on
  // its own and is therefore in range with no warning at all despite also being written below
  // the 64 minimum. A clamp written before rounding would warn on 63.5 too.
  const registry = createDefaultRegistry()
  const diagnostics = (stateSize) => compileDsl(
    `search synth, points, render\nperlin(seed: 1).pointsEmit(stateSize: ${stateSize}, iterationCount: 1).write(o0)\nrender(o0)`,
    registry,
  ).diagnostics
  const warned = diagnostics('63.4')
  assert.deepEqual(warned.map((diagnostic) => diagnostic.code), ['S002'])
  assert.match(warned[0].message, /got 63, clamped to 64/)
  assert.deepEqual(diagnostics('63.5'), [], 'stateSize:63.5 rounds up to 64 and must not warn')
})

test('an iterationCount above the documented 0-10000 range clamps at compile time and warns S002', () => {
  // docs/EFFECTS.md gives iterationCount a range of 0-10000. The clamp is compile-time int
  // coercion (src/dsl/compiler.js -> coerceDiscreteInt), not a renderer-side check, so this is
  // asserted on the compiled plan instead of by rendering a 10000-iteration frame: the old
  // render-level form of this test cost ~54s and proved nothing the plan does not already show.
  // Break caught: dropping `max: 10000` from the param, or silently clamping without the S002
  // warning that tells an author their value was rewritten.
  const registry = createDefaultRegistry()
  const compiled = (count) => compileDsl(
    `search synth, filter\nnoise(seed: 1).feedback(iterationCount: ${count}).write(o0)\nrender(o0)`,
    registry,
  )
  const clamped = compiled(1000000)
  assert.equal(clamped.chains[0].steps[1].params.iterationCount, 10000, 'iterationCount above 10000 must clamp to the maximum')
  assert.deepEqual(clamped.diagnostics.map((diagnostic) => diagnostic.code), ['S002'])
  assert.match(clamped.diagnostics[0].message, /clamped to 10000/)
  // In range: no clamp, no warning. 10000 itself is the inclusive boundary and must stay legal.
  for (const inRange of [10000, 0, 60]) {
    const plan = compiled(inRange)
    assert.equal(plan.chains[0].steps[1].params.iterationCount, inRange, `iterationCount:${inRange} is in range and must be kept`)
    assert.deepEqual(plan.diagnostics, [], `iterationCount:${inRange} must not warn`)
  }
})

test('an int parameter past the exact-integer limit is rejected with S016 rather than silently wrapped', () => {
  // src/dsl/discrete-int.js admits only |n| < 2^24 because values transported through 32-bit
  // floats stop being exact above that. 2^24 exactly is the first rejected magnitude, and it
  // must be a hard S016 compile error - not a clamp, and not a wrap onto 10000 or 0, either of
  // which would render a frame the author never asked for. Just below the limit compiles (and
  // is clamped into range, which the test above covers).
  const registry = createDefaultRegistry()
  const source = (count) => `search synth, filter\nnoise(seed: 1).feedback(iterationCount: ${count}).write(o0)\nrender(o0)`
  assert.throws(() => compileDsl(source(16777216), registry), (error) => {
    assert.equal(error.code, 'S016')
    assert.match(error.message, /must round to an exact integer within \|value\| < 16777216/)
    return true
  })
  assert.throws(() => compileDsl(source(99999999), registry), (error) => error.code === 'S016')
  assert.equal(compileDsl(source(16777215), registry).chains[0].steps[1].params.iterationCount, 10000,
    '16777215 is still admissible and must clamp into range instead of throwing')
})

test('an iterationCount on a joining points step is ignored; only the group owner drives the loop', () => {
  // docs/EFFECTS.md ("Particle groups") states a joining step's `iterationCount` is ignored - the
  // group runs the owner's count. Only the owner's count was covered before, so a resolver that
  // picked `group.steps[last]` (or merged counts across the group) would slip through. The
  // joining step is probed above, at and below the owner's count so no clamp can pass by accident.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const renderOptions = { width: 16, height: 16, time: 0.25, seed: 1, oneShot: 'initial' }
  const run = (joined) => {
    const result = renderer.render(
      `search synth, points, render\nperlin(seed: 1).pointsEmit(stateSize: 64, iterationCount: 4).life(iterationCount: ${joined}).pointsRender(density: 0.1).write(o0)\nrender(o0)`,
      renderOptions,
    )
    return { bytes: Float32Array.from(result.surface.data), passes: result.stats.passes }
  }
  const baseline = run(4)
  for (const joined of [9, 0, -5]) {
    const other = run(joined)
    assert.deepEqual(other.bytes, baseline.bytes, `life iterationCount:${joined} must not change the owner-driven group output`)
    assert.equal(other.passes, baseline.passes, `life iterationCount:${joined} must not run extra passes`)
  }
  // Sanity guard: the owner's own count is still live, so the equality above cannot be vacuous.
  const ownerOne = renderer.render(
    'search synth, points, render\nperlin(seed: 1).pointsEmit(stateSize: 64, iterationCount: 1).life(iterationCount: 4).pointsRender(density: 0.1).write(o0)\nrender(o0)',
    renderOptions,
  )
  assert.notDeepEqual(Float32Array.from(ownerOne.surface.data), baseline.bytes, 'the group owner count must remain the observable driver')
})

test('a fractional pointsEmit stateSize is rounded half-up onto a whole agent grid, not truncated', () => {
  // `stateSize` is a `type: "int"` param, so coerceDiscreteInt (src/dsl/discrete-int.js) rounds
  // it half-up at compile time; the renderer only ever sees a whole grid. Truncation is the
  // tempting-but-wrong reading of "sizes a texture" - it would floor 64.9 onto 64. Verified:
  // chain(64.4) is byte-identical to chain(64), while chain(64.5) and chain(64.9) are
  // byte-identical to chain(65) and differ from chain(64). 63.5 -> 64 covers a tie that rounds
  // up onto the declared 64 floor rather than landing on 63 and being clamped back.
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 4 })
  const renderOptions = { width: 8, height: 8, time: 0.25, seed: 1, oneShot: 'initial' }
  const chain = (stateSize) => Float32Array.from(renderer.render(
    `search synth, points, render\nperlin(seed: 1).pointsEmit(stateSize: ${stateSize}, iterationCount: 2).dla().pointsRender(density: 0.1).write(o0)\nrender(o0)`,
    renderOptions,
  ).surface.data)
  const at64 = chain(64)
  const at65 = chain(65)
  assert.notDeepEqual(at65, at64, 'stateSize:65 must differ from stateSize:64 for this check to mean anything')
  assert.deepEqual(chain('64.4'), at64, 'stateSize:64.4 must round down onto 64')
  assert.deepEqual(chain('64.5'), at65, 'stateSize:64.5 must round up onto 65')
  assert.deepEqual(chain('64.9'), at65, 'stateSize:64.9 must round up onto 65, not truncate to 64')
  assert.deepEqual(chain('63.5'), at64, 'stateSize:63.5 must round up onto the 64 floor')
})
