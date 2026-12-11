// Iteration-group computation for the CPU renderer's stateful/particle effects.
//
// Pure and side-effect-free: `computeIterationGroups` only reads the particle-state texture name
// pattern (`PARTICLE_STATE_PATTERN` below) off each step's `definition`/`params`; it never
// touches surfaces, the pool, or render options. Kept separate
// from `renderer.js` so the grouping algorithm is independently unit-testable (see
// `test/iterated-effects.test.js`).

// `render/pointsEmit` (the only definition that declares `global_xyz` itself) opens and owns a
// particle group; any subsequent step whose pass graph references one of these names joins the
// open group. A texture that is merely `global_`-prefixed by convention (e.g.
// `synth/reactionDiffusion`'s private `global_rd_state`) does NOT match this pattern — it stays
// ordinary per-step scratch, never shared across steps.
export const PARTICLE_STATE_PATTERN = /^global_(xyz|vel|rgba|life_data)$|^global_.*_trail$|^global_[a-z]+_base_color$/
const particleInputs = new Set(['inputXyz', 'inputVel', 'inputRgba'])

export function isParticleStateName(name) {
  return typeof name === 'string' && PARTICLE_STATE_PATTERN.test(name)
}

// Upstream's synthetic per-simulation-tick step: 1/60s over its canonical 10s wraparound loop.
const STEPS_PER_LOOP = 600
export const ITERATION_DELTA_TIME = 1 / STEPS_PER_LOOP

// A CPU render reconstructs the requested history ending at the last due
// grid step. Compute each index independently so a loop wrap retains its phase.
export function iterationTime(time, remaining, legacy1x) {
  if (legacy1x) return wrap01(time - remaining * ITERATION_DELTA_TIME)
  const index = Math.floor(time * STEPS_PER_LOOP + 1e-6) - remaining
  return ((index % STEPS_PER_LOOP) + STEPS_PER_LOOP) % STEPS_PER_LOOP / STEPS_PER_LOOP
}

export function wrap01(value) {
  return ((value % 1) + 1) % 1
}

// The built-in surface I/O steps: read/write for images, read3d/write3d for a
// volume and its geometry.
export function isSurfaceIo(step) {
  return step.kind === 'read' || step.kind === 'write' || step.kind === 'read3d' || step.kind === 'write3d'
}

function isAnimatedImageGenerator(step) {
  const definition = step.definition
  return definition?.kind === 'generator' && definition.domain === 'image' && !definition.iterated &&
    Object.hasOwn(step.params, 'speed') && step.params.speed !== 0
}

function declaresXyz(step) {
  return Object.prototype.hasOwnProperty.call(step.definition.textures ?? {}, 'global_xyz')
}

function referencesParticleState(step) {
  for (const pass of step.definition.passes ?? []) {
    for (const value of Object.values(pass.inputs ?? {})) {
      if (particleInputs.has(value) || isParticleStateName(value)) return true
    }
    for (const value of Object.values(pass.outputs ?? {})) {
      if (particleInputs.has(value) || isParticleStateName(value)) return true
    }
  }
  return false
}

// Groups a chain's steps for iterated execution.
//
// - A step declaring `global_xyz` in its own `definition.textures` (only `render/pointsEmit`)
//   always closes whatever group is currently open and OPENS a new one that it owns — even if
//   the immediately preceding step was itself an open particle group (two `pointsEmit()` calls
//   in one chain therefore open two independent groups, never one merged group).
// - While a particle group is open, a step joins it iff any of its OWN pass inputs/outputs
//   reference a particle-state name; otherwise it closes the group.
// - `read`/`write` steps are always boundaries: they close any open group and pass through as
//   their own single-step, non-iterated group entry. The renderer recognizes these by
//   `steps[0].kind` and runs its existing read/write handling instead of the iteration-group
//   executor.
//
// Returns `[{ steps: [...], iterated: boolean }]`. A group's `iterated` flag is simply the
// group-opening/owning step's own `definition.iterated` — true for every particle group (only
// `render/pointsEmit` can open one, and it is always in the iterated set) and for single-step
// groups formed from any of the 21 iterated effects; false for read/write boundaries and for
// every other (today-unchanged, single-iteration) effect.
export function computeIterationGroups(steps, { legacy1x = false, iterationCount = (step) => step.params.iterationCount } = {}) {
  const groups = []
  let openGroup = null
  let openLoop = null

  const closeOpenGroup = () => {
    if (!openGroup) return
    groups.push({ steps: openGroup.steps, iterated: openGroup.iterated })
    openGroup = null
  }

  // Image feedback, particles and loops consume the generator at each
  // simulation step. A zero-step group must keep its ordinary input.
  const withAnimatedInput = (steps) => {
    const previous = groups.at(-1)
    if (previous?.steps.length !== 1 || previous.iterated || !isAnimatedImageGenerator(previous.steps[0]) ||
        !(iterationCount(steps[0]) > 0)) return steps
    groups.pop()
    return [previous.steps[0], ...steps]
  }

  const emitNonLoopStep = (step, forceNonIterated = false) => {
    if (step.kind === 'effect' && step._skip === true) return
    if (declaresXyz(step)) {
      closeOpenGroup()
      openGroup = { steps: withAnimatedInput([step]), iterated: step.definition.iterated === true }
      return
    }
    if (openGroup && referencesParticleState(step)) {
      openGroup.steps.push(step)
      return
    }
    // The authority re-runs animated noise3d before every flow3d tick.
    const previous = groups.at(-1)
    if (!openGroup && step.definition?.id === 'filter3d/flow3d' && iterationCount(step) > 0 &&
        previous?.steps.length === 1 && previous.steps[0].definition?.id === 'synth3d/noise3d' &&
        previous.steps[0].params.speed !== 0) {
      groups.pop()
      groups.push({ steps: [previous.steps[0], step], iterated: true })
      return
    }
    closeOpenGroup()
    const iterated = !forceNonIterated && step.definition.iterated === true
    const imageHistory = !legacy1x && iterated && step.definition.domain === 'image'
    groups.push({ steps: imageHistory ? withAnimatedInput([step]) : [step], iterated })
  }

  for (const step of steps) {
    if (openLoop) {
      if (isSurfaceIo(step)) throw new Error('Loop iteration group cannot cross a read/write boundary')
      if (step.definition?.loopRole === 'begin') throw new Error('Nested loop iteration groups are not supported')
      if (step.definition?.loopRole === 'end') {
        const endSkipped = step._skip === true
        if (!openLoop.beginSkipped && !endSkipped) {
          openLoop.steps.push(step)
          groups.push({ steps: legacy1x ? openLoop.steps : withAnimatedInput(openLoop.steps), iterated: true, loop: true })
        } else {
          // If either loop marker is skipped, no loop iteration group forms;
          // remaining unskipped steps run normally without loop ownership.
          const unskipped = endSkipped ? openLoop.steps : [...openLoop.steps, step]
          for (const member of unskipped) emitNonLoopStep(member, Boolean(member.definition?.loopRole))
        }
        openLoop = null
        continue
      }
      if (step.kind === 'effect' && step._skip === true) continue
      openLoop.steps.push(step)
      continue
    }
    if (isSurfaceIo(step)) {
      closeOpenGroup()
      groups.push({ steps: [step], iterated: false })
      continue
    }
    if (step.definition?.loopRole === 'end') throw new Error('loopEnd has no matching loopBegin')
    if (step.definition?.loopRole === 'begin') {
      closeOpenGroup()
      openLoop = { beginSkipped: step._skip === true, steps: step._skip === true ? [] : [step] }
      continue
    }
    emitNonLoopStep(step)
  }
  if (openLoop) throw new Error('loopBegin has no matching loopEnd')
  closeOpenGroup()
  return groups
}
