// The fixed-step simulation clock: exact grid steps across loop wraps,
// 24/30/60 Hz agreement, seek/reset/discontinuity behavior, loop duration
// changes, edit marks, and frame delta preservation across loop boundaries.
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CpuRenderer,
  EffectDefinition,
  EffectRegistry,
  STEPS_PER_SECOND,
  STEP_EPSILON,
  SimulationClock,
  jumpLimit,
  stepsPerLoop,
} from '../src/index.js'

function run(clock, times, options) {
  return times.map((t) => clock.advance(t, options).steps)
}

test('a loop of L seconds has round(60 L) steps, and the jump limit is min(30, ceil(N / 2))', () => {
  assert.equal(STEPS_PER_SECOND, 60)
  assert.equal(STEP_EPSILON, 1e-6)
  assert.equal(stepsPerLoop(10), 600)
  assert.equal(stepsPerLoop(30), 1800)
  assert.equal(stepsPerLoop(7.25), 435)
  assert.equal(stepsPerLoop(0.1), 6)
  assert.equal(stepsPerLoop(0.001), 1)
  assert.equal(jumpLimit(600), 30)
  assert.equal(jumpLimit(6), 3)
  assert.equal(new SimulationClock(10).stepSize, 1 / 600)
})

test('the first render is a start and runs one step at the grid step of its time', () => {
  const clock = new SimulationClock(10)
  const first = clock.advance(0)
  assert.deepEqual(first.steps, [0])
  assert.equal(first.start, true)
  assert.equal(first.deltaTime, 0)
  const later = new SimulationClock(10).advance(0.5)
  assert.deepEqual(later.steps, [300])
})

test('at 60 renders a second each render runs one step, and the step after time 0 is a step', () => {
  const clock = new SimulationClock(10)
  const steps = run(clock, Array.from({ length: 5 }, (_, k) => k / 60 / 10))
  assert.deepEqual(steps, [[0], [1], [2], [3], [4]])
})

test('across the wrap the steps continue with no reset and no odd step (L = 10 and L = 30)', () => {
  for (const L of [10, 30]) {
    const n = stepsPerLoop(L)
    const clock = new SimulationClock(L)
    const times = [n - 3, n - 2, n - 1, 0, 1, 2].map((k) => k / n)
    const steps = run(clock, times)
    assert.deepEqual(steps, [[n - 3], [n - 2], [n - 1], [n], [n + 1], [n + 2]], `L = ${L}`)
    const flat = steps.flat()
    for (let i = 1; i < flat.length; i += 1) {
      assert.equal(flat[i] - flat[i - 1], 1, `L = ${L}, step ${i}`)
    }
    assert.equal(clock.stepTime(n), 0)
  }
})

test('24, 30 and 60 renders a second show the same grid step at the same loop times', () => {
  const shown = (fps) => {
    const clock = new SimulationClock(10)
    const byTime = new Map()
    for (let k = 0; k <= fps * 10; k += 1) {
      const t = (k / (fps * 10)) % 1
      const { steps } = clock.advance(t)
      byTime.set(Math.round((k * 60) / fps * 1e6) / 1e6, clock.lastStep)
      assert.ok(steps.length <= 3, `fps ${fps}: ${steps.length} steps in one render`)
    }
    return byTime
  }
  const at24 = shown(24)
  const at30 = shown(30)
  const at60 = shown(60)
  assert.equal(at24.get(100), 100)
  assert.equal(at30.get(100), 100)
  assert.equal(at60.get(100), 100)
  let common = 0
  for (const [position, step] of at24) {
    if (at30.has(position)) {
      assert.equal(at30.get(position), step, `24/30 at ${position}`)
      common += 1
    }
    if (at60.has(position)) {
      assert.equal(at60.get(position), step, `24/60 at ${position}`)
      common += 1
    }
  }
  assert.ok(common > 0)
  const clock = new SimulationClock(10)
  const counts = run(clock, [0, 1, 2, 3, 4].map((k) => k / 240)).map((s) => s.length)
  assert.deepEqual(counts, [1, 2, 3, 2, 3])
})

test('a render at the same time runs no step', () => {
  const clock = new SimulationClock(10)
  clock.advance(0.25)
  assert.deepEqual(clock.advance(0.25).steps, [])
  assert.deepEqual(clock.advance(0.25 - 1e-12).steps, [])
})

test('a render within one tolerance of the last keeps its step instead of stepping backward', () => {
  // The tolerance is expressed in steps, so the boundary is reachable exactly:
  // `last - STEP_EPSILON / N`. At that time the grid step is the same one, and
  // the render must run no step rather than re-anchor on a one-step jump.
  for (const L of [10, 7.32, 3.3]) {
    const n = stepsPerLoop(L)
    const tolerance = STEP_EPSILON / n
    for (const base of [0.25, 1 / 3, 0.9]) {
      const clock = new SimulationClock(L)
      clock.advance(base)
      const step = clock.lastStep
      const repeat = clock.advance(base - tolerance)
      const at = `L = ${L}, base = ${base}`
      assert.deepEqual(repeat.steps, [], at)
      assert.equal(repeat.discontinuity, false, at)
      assert.equal(repeat.deltaTime, 0, at)
      assert.equal(clock.lastStep, step, at)
      assert.equal(clock.startPending, false, at)
    }
  }
  // Outside the tolerance the same backward render is a real jump: it re-anchors
  // and runs the one step it lands on.
  const clock = new SimulationClock(10)
  clock.advance(0.9)
  const jumped = clock.advance(0.9 - 2 * (STEP_EPSILON / 600))
  assert.equal(jumped.discontinuity, true)
  assert.deepEqual(jumped.steps, [539])
})

test('seek moves the clock without stepping and leaves a fresh start pending', () => {
  const clock = new SimulationClock(10)
  clock.advance(0.1)
  clock.seek(0.5)
  assert.equal(clock.lastStep, 300)
  assert.deepEqual(clock.advance(0.5).steps, [])
  assert.deepEqual(clock.advance(0.5 + 2 / 600).steps, [301, 302])
  const fresh = new SimulationClock(10)
  fresh.seek(0.5)
  assert.equal(fresh.startPending, true)
})

test('a jump of more than K steps is a discontinuity that re-anchors and runs one step', () => {
  const clock = new SimulationClock(10)
  clock.advance(0)
  assert.equal(clock.advance(30 / 600).steps.length, 30)
  const forward = clock.advance(0.5)
  assert.equal(forward.discontinuity, true)
  assert.deepEqual(forward.steps, [300])
  assert.equal(clock.stepsSinceStart, 1)
  const backward = clock.advance(0.25)
  assert.equal(backward.discontinuity, true)
  assert.deepEqual(backward.steps, [150])
  assert.equal(backward.deltaTime, 0)
})

test('non-integer 60*L durations, reset(), and loop duration changes behave cleanly', () => {
  for (const [duration, n] of [[7.33, 440], [7.32, 439]]) {
    assert.equal(Number.isInteger(60 * duration), false)
    const fractional = new SimulationClock(duration)
    assert.equal(fractional.stepsPerLoop, n)
    assert.equal(fractional.stepSize, 1 / n)
    const times = [n - 1, 0, 1].map((k) => k / n)
    assert.deepEqual(run(fractional, times), [[n - 1], [n], [n + 1]])
    assert.equal(fractional.nextStepTime((n - 1) / n), 0)
    assert.equal(fractional.nextStepTime(0), 1 / n)
  }

  const resettable = new SimulationClock(10)
  resettable.advance(0.1)
  resettable.advance(0.1 + 1 / 600)
  resettable.reset()
  const afterReset = resettable.advance(0.3)
  assert.equal(afterReset.start, true)
  assert.deepEqual(afterReset.steps, [180])
  assert.equal(resettable.stepsSinceStart, 1)

  const resized = new SimulationClock(10)
  resized.advance(0.5)
  resized.setLoopDuration(20)
  assert.equal(resized.seekPending, true)
  const afterResize = resized.advance(0)
  assert.equal(afterResize.seek, true)
  assert.deepEqual(afterResize.steps, [])
  assert.deepEqual(resized.advance(1 / 1200).steps, [1])

  const sameDuration = new SimulationClock(10)
  sameDuration.advance(0.5)
  sameDuration.setLoopDuration(10)
  assert.equal(sameDuration.seekPending, true)
  const afterSame = sameDuration.advance(0)
  assert.equal(afterSame.seek, true)
  assert.equal(afterSame.discontinuity, false)
})

test('edit marks advance only while stopped without pushing playback ahead', () => {
  const clock = new SimulationClock(10)
  clock.advance(0.2)
  clock.markEdit()
  const edit = clock.advance(0.2, { stopped: true })
  assert.equal(edit.edit, true)
  assert.deepEqual(edit.steps, [121])
  assert.deepEqual(clock.advance(0.2, { stopped: true }).steps, [])

  clock.markEdit()
  assert.deepEqual(clock.advance(0.2, { stopped: false }).steps, [])
  assert.deepEqual(clock.advance(0.2, { stopped: true }).steps, [])

  clock.markEdit()
  assert.deepEqual(clock.advance(0.2 + 2 / 600, { stopped: true }).steps, [121, 122])

  const paused = new SimulationClock(10)
  paused.advance(0.5)
  for (let i = 0; i < 120; i += 1) {
    paused.markEdit()
    assert.equal(paused.advance(0.5, { stopped: true }).steps.length, 1)
  }
  assert.equal(paused.lastStep, 300)
  assert.equal(paused.nextStepTime(0.5), 301 / 600)
  let ran = 0
  for (let k = 1; k <= 180; k += 1) ran += paused.advance(0.5 + k / 600, { stopped: false }).steps.length
  assert.equal(ran, 180)
})

test('deltaTime preserves frame deltas across loop boundaries and nextStepTime wraps cleanly', () => {
  const clock = new SimulationClock(10)
  clock.advance(599 / 600)
  const wrap = clock.advance(0)
  assert.ok(Math.abs(wrap.deltaTime - 1 / 600) < 1e-12)
  assert.deepEqual(wrap.steps, [600])
  const next = clock.advance(1 / 600)
  assert.ok(Math.abs(next.deltaTime - 1 / 600) < 1e-12)

  const shortClock = new SimulationClock(7.25)
  assert.equal(shortClock.nextStepTime(0.5), (Math.floor(0.5 * 435 + 1e-6) + 1) / 435)
  shortClock.advance(434 / 435)
  assert.equal(shortClock.nextStepTime(434 / 435), 0)
})

test('CpuRenderer preserves finite deltaTime across loop wraps and rejects non-finite deltaTime', () => {
  const registry = new EffectRegistry()
  registry.register(new EffectDefinition({
    namespace: 'synth',
    func: 'dtprobe',
    kind: 'generator',
    params: {},
    passes: [{ name: 'main', program: 'main', inputs: {}, outputs: { fragColor: 'outputTex' } }],
  }))
  const renderer = new CpuRenderer({
    registry,
    kernelFactories: {
      'synth/dtprobe:main': ($bindings) => (_ctx, out) => {
        out[0] = $bindings.deltaTime
        out[1] = $bindings.time
        out[2] = 0
        out[3] = 1
      },
    },
  })
  const clock = new SimulationClock(10)
  clock.advance(599 / 600)
  const wrap = clock.advance(0)
  const res = renderer.render('search synth\ndtprobe().write(o0)\nrender(o0)', {
    width: 1,
    height: 1,
    time: 0,
    deltaTime: wrap.deltaTime,
  })
  assert.ok(Math.abs(res.surface.data[0] - 1 / 600) < 1e-6)
  assert.throws(
    () => renderer.render('search synth\ndtprobe().write(o0)\nrender(o0)', { width: 1, height: 1, deltaTime: Number.NaN }),
    /deltaTime must be finite/,
  )
})
