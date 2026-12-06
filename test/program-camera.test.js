import test from 'node:test'
import assert from 'node:assert/strict'

import * as publicApi from '../src/index.js'
import { createCanonicalBindings } from '../src/csl/glsl-kernel.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { parseDsl } from '../src/dsl/parser.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const defaultRegistry = createDefaultRegistry()

function compileProgram(body, search = 'synth') {
  return compileDsl(`search ${search}\n${body}`, defaultRegistry)
}

function compileFailure(source, registry = defaultRegistry) {
  try {
    compileDsl(source, registry)
  } catch (error) {
    return error
  }
  assert.fail(`expected compile failure for:\n${source}`)
}

function assertCloseArray(actual, expected, tolerance = 1e-5, label = 'array') {
  assert.equal(actual.length, expected.length, `${label} length`)
  for (let i = 0; i < expected.length; i += 1) {
    assert.ok(
      Number.isFinite(actual[i]) && Math.abs(actual[i] - expected[i]) <= tolerance,
      `${label}[${i}]: expected ${expected[i]}, got ${actual[i]}`,
    )
  }
}

function createCameraProbeEnv() {
  const registry = new EffectRegistry()
  registry.register(new EffectDefinition({
    namespace: 'probe',
    func: 'glslCamera',
    kind: 'generator',
    passes: [{ name: 'main', program: 'glslCamera', outputs: { fragColor: 'outputTex' } }],
  }))
  registry.register(new EffectDefinition({
    namespace: 'probe',
    func: 'cslCamera',
    kind: 'generator',
    passes: [{ name: 'main', kernel: 'probe:cslCamera' }],
  }))

  let lastGlslBindings = null
  let lastCslUniforms = null
  let glslRenderCalls = 0
  let cslRenderCalls = 0

  const kernelFactories = new Map([
    ['probe/glslCamera:glslCamera', (bindings, runtime) => {
      glslRenderCalls += 1
      lastGlslBindings = {
        viewMatrix: Array.from(bindings.viewMatrix ?? []),
        projectionMatrix: Array.from(bindings.projectionMatrix ?? []),
        inverseViewProjection: Array.from(bindings.inverseViewProjection ?? []),
        viewPosition: Array.from(bindings.viewPosition ?? []),
        viewNear: bindings.viewNear,
        viewFar: bindings.viewFar,
        viewTanHalfFov: bindings.viewTanHalfFov,
        viewOrthoHeight: bindings.viewOrthoHeight,
      }
      const { matrixMult } = runtime.stdlib
      return (context, out) => {
        runtime.beginPixel(context)
        const origin = new Float32Array([0, 0, 0, 1])
        const inView = matrixMult(bindings.viewMatrix, origin)
        const inClip = matrixMult(bindings.projectionMatrix, inView)
        const backWorld = matrixMult(bindings.inverseViewProjection, inClip)
        out[0] = bindings.viewPosition[0]
        out[1] = bindings.viewPosition[1]
        out[2] = bindings.viewPosition[2]
        out[3] = backWorld[3] !== 0 ? backWorld[0] / backWorld[3] : 0
      }
    }],
  ])

  const kernels = new Map([
    ['probe:cslCamera', (context, out) => {
      if (context.fragCoord[0] === 0.5 && context.fragCoord[1] === 0.5) {
        cslRenderCalls += 1
        lastCslUniforms = {
          viewMatrix: Array.from(context.uniforms.viewMatrix ?? []),
          projectionMatrix: Array.from(context.uniforms.projectionMatrix ?? []),
          inverseViewProjection: Array.from(context.uniforms.inverseViewProjection ?? []),
          viewPosition: Array.from(context.uniforms.viewPosition ?? []),
          viewNear: context.uniforms.viewNear,
          viewFar: context.uniforms.viewFar,
          viewTanHalfFov: context.uniforms.viewTanHalfFov,
          viewOrthoHeight: context.uniforms.viewOrthoHeight,
        }
      }
      out[0] = context.uniforms.viewPosition?.[0] ?? 0
      out[1] = context.uniforms.viewPosition?.[1] ?? 0
      out[2] = context.uniforms.viewPosition?.[2] ?? 0
      out[3] = context.uniforms.viewTanHalfFov ?? 0
    }],
  ])

  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  return {
    registry,
    renderer,
    get lastGlslBindings() { return lastGlslBindings },
    get lastCslUniforms() { return lastCslUniforms },
    get glslRenderCalls() { return glslRenderCalls },
    get cslRenderCalls() { return cslRenderCalls },
  }
}

// ---------------------------------------------------------------------------
// Parse and defaults

test('a program with no camera statement receives the default program camera', () => {
  const plan = compileProgram('solid().write(o0)\nrender(o0)')
  assert.equal(plan.camera.source, 'default')
  assert.deepEqual(plan.camera.bound, [])
  assert.deepEqual(plan.camera.fields, {
    pos: [0, 0, 5],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fov: 60,
    height: 2,
    near: 0.1,
    far: 1000,
  })
  assert.equal(plan.ast.cameraStatements, undefined)
})

test('the program camera statement parses all keywords with arrays and vec3()', () => {
  const fromArray = compileProgram(
    'camera(pos: [0, 1, 6], target: [0, 0, 1], up: [1, 0, 0], fov: 45, height: 3, near: 0.5, far: 200)\nsolid().write(o0)\nrender(o0)',
  )
  assert.equal(fromArray.camera.source, 'statement')
  assert.deepEqual(fromArray.camera.bound, [])
  assert.deepEqual(fromArray.camera.fields, {
    pos: [0, 1, 6],
    target: [0, 0, 1],
    up: [1, 0, 0],
    fov: 45,
    height: 3,
    near: 0.5,
    far: 200,
  })
  assert.equal(fromArray.chains.length, 1)

  const fromVec3 = compileProgram(
    'camera(pos: vec3(0, 1, 6), target: vec3(0, 0, 1), up: vec3(1, 0, 0), fov: 45, height: 3, near: 0.5, far: 200)\nsolid().write(o0)\nrender(o0)',
  )
  assert.deepEqual(fromVec3.camera, fromArray.camera)

  const emptyCall = compileProgram('camera()\nsolid().write(o0)\nrender(o0)')
  assert.equal(emptyCall.camera.source, 'statement')
  assert.deepEqual(emptyCall.camera.bound, [])
  assert.deepEqual(emptyCall.camera.fields, {
    pos: [0, 0, 5],
    target: [0, 0, 0],
    up: [0, 1, 0],
    fov: 60,
    height: 2,
    near: 0.1,
    far: 1000,
  })

  const boundArray = compileProgram('camera(pos: [osc(type: oscKind.saw), 0, 5])\nsolid().write(o0)\nrender(o0)')
  assert.equal(boundArray.camera.source, 'statement')
  assert.deepEqual(boundArray.camera.bound, ['pos'])
})

test('camera statements respect directive ordering, let scoping, and ordinary identifier use', () => {
  const afterDirectives = compileProgram(
    'seed 7\ngamut p3\nlet f = 45\ncamera(fov: f)\nlet f = 0.5\nsolid(alpha: f).write(o0)\nrender(o0)',
  )
  assert.equal(afterDirectives.camera.source, 'statement')
  assert.equal(afterDirectives.camera.fields.fov, 45)
  assert.equal(afterDirectives.chains[0].steps[0].params.alpha, 0.5)

  const seedAfterCamera = compileFailure('search synth\ncamera(fov: 45)\nseed 7\nsolid().write(o0)')
  assert.equal(seedAfterCamera.code, 'P011')
  assert.match(seedAfterCamera.message, /must appear before other statements/)

  const gamutAfterCamera = compileFailure('search synth\ncamera(fov: 45)\ngamut p3\nsolid().write(o0)')
  assert.equal(gamutAfterCamera.code, 'P012')
  assert.match(gamutAfterCamera.message, /must appear before other statements/)

  const beforeLet = compileFailure('search synth\ncamera(fov: fovVal)\nlet fovVal = 45\nsolid().write(o0)')
  assert.equal(beforeLet.code, 'S003')
  assert.match(beforeLet.message, /Variable used before assignment: 'fovVal'/)

  const cameraAsLetName = compileProgram('let camera = 0.25\nsolid(alpha: camera).write(o0)\nrender(o0)')
  assert.equal(cameraAsLetName.camera.source, 'default')
  assert.equal(cameraAsLetName.chains[0].steps[0].params.alpha, 0.25)

  const cameraWriteChain = compileFailure('search synth\ncamera(fov: 45).write(o0)\nrender(o0)')
  assert.equal(cameraWriteChain.name, 'DslError')
  assert.equal(parseDsl('search synth\ncamera(fov: 45).write(o0)').cameraStatements, undefined)

  const cameraWithoutRender = compileFailure('search synth\ncamera(fov: 45)')
  assert.equal(cameraWithoutRender.name, 'DslError')
  assert.match(cameraWithoutRender.message, /No render surface specified/)

  const trailingCamera = compileProgram('solid().write(o0)\ncamera(fov: 50)\nrender(o0)')
  assert.equal(trailingCamera.camera.source, 'statement')
  assert.equal(trailingCamera.camera.fields.fov, 50)

  const seededAfterCamera = compileProgram('seed 1\ncamera(fov: 45)\nlet a = rand(0, 1)\nsolid(alpha: a).write(o0)\nrender(o0)')
  const seededWithoutCamera = compileProgram('seed 1\nlet a = rand(0, 1)\nsolid(alpha: a).write(o0)\nrender(o0)')
  assert.equal(seededAfterCamera.chains[0].steps[0].params.alpha, seededWithoutCamera.chains[0].steps[0].params.alpha)

  const seededBeforeCamera = compileProgram('seed 1\nlet fovDraw = rand(30, 60)\ncamera(fov: fovDraw)\nsolid().write(o0)\nrender(o0)')
  assert.ok(seededBeforeCamera.camera.fields.fov >= 30 && seededBeforeCamera.camera.fields.fov <= 60)
})

// ---------------------------------------------------------------------------
// Validation

test('a second camera statement or a camera statement inside a block is a compile error with location', () => {
  const duplicate = compileFailure('search synth\ncamera(fov: 30)\ncamera(fov: 40)\nsolid().write(o0)')
  assert.equal(duplicate.name, 'DslError')
  assert.equal(duplicate.code, 'S001')
  assert.equal(duplicate.line, 3)
  assert.equal(duplicate.column, 1)
  assert.match(duplicate.message, /one camera/)

  for (const [label, source, line, column] of [
    ['inside if block', 'search synth\nif (true) {\n  camera(fov: 30)\n}\nsolid().write(o0)', 3, 3],
    ['inside maybe block', 'search synth\nseed 1\nmaybe(1) {\n  camera(fov: 30)\n}\nsolid().write(o0)', 4, 3],
    ['inside part body', 'search synth\npart p {\n  camera(fov: 30)\n}\nuse(p)\nsolid().write(o0)', 3, 3],
  ]) {
    const error = compileFailure(source)
    assert.equal(error.name, 'DslError', label)
    assert.equal(error.code, 'S001', label)
    assert.equal(error.line, line, `${label} line`)
    assert.equal(error.column, column, `${label} column`)
    assert.match(error.message, /program statement/, label)
  }
})

test('camera statement enforces keyword, shape, range, and pos != target rules with locations', () => {
  const cases = [
    ['search synth\ncamera(45)\nsolid().write(o0)', /keyword arguments only/, 2, 8],
    ['search synth\ncamera(fov: 60, wobble: 1)\nsolid().write(o0)', /wobble/, 2, 17],
    ['search synth\ncamera(pos: [1, 2, 3], target: [1, 2, 3])\nsolid().write(o0)', /pos must not equal its target/, 2, 13],
    ['search synth\ncamera(pos: [0, 0, 0])\nsolid().write(o0)', /pos must not equal its target/, 2, 13],
    ['search synth\ncamera(pos: [0, 0, 5], target: [0, 0, 5.00000000001])\nsolid().write(o0)', /pos must not equal its target/, 2, 13],
    ['search synth\ncamera(target: [0, 0, 5])\nsolid().write(o0)', /pos must not equal its target/, 2, 16],
    ['search synth\ncamera(fov: 0)\nsolid().write(o0)', /fov must be between 0 and 179/, 2, 13],
    ['search synth\ncamera(fov: 180)\nsolid().write(o0)', /fov must be between 0 and 179/, 2, 13],
    ['search synth\ncamera(height: 0)\nsolid().write(o0)', /height must be greater than zero/, 2, 16],
    ['search synth\ncamera(near: 0)\nsolid().write(o0)', /near must be greater than zero/, 2, 14],
    ['search synth\ncamera(near: 5000)\nsolid().write(o0)', /far must be greater than near/, 2, 14],
    ['search synth\ncamera(near: 2, far: 1)\nsolid().write(o0)', /far must be greater than near/, 2, 22],
    ['search synth\ncamera(pos: [0, 1])\nsolid().write(o0)', /pos must contain exactly 3 values/, 2, 13],
    ['search synth\ncamera(pos: vec2(0, 1))\nsolid().write(o0)', /pos must contain exactly 3 values/, 2, 13],
    ['search synth\ncamera(pos: #ff0000)\nsolid().write(o0)', /pos must contain exactly 3 values/, 2, 13],
    ['search synth\ncamera(pos: osc(type: oscKind.saw))\nsolid().write(o0)', /takes three components/, 2, 13],
    ['search synth\ncamera(pos: [0, "a", 0])\nsolid().write(o0)', /finite numbers/, 2, 13],
    ['search synth\ncamera(fov: "60")\nsolid().write(o0)', /fov must be a finite number/, 2, 13],
  ]

  for (const [source, pattern, line, column] of cases) {
    const error = compileFailure(source)
    assert.equal(error.name, 'DslError', source)
    assert.match(error.message, pattern, source)
    assert.equal(error.line, line, `${source} line`)
    assert.equal(error.column, column, `${source} column`)
  }

  for (const body of [
    'camera(fov: 179, height: 0.01, near: 0.0001, far: 0.0002)\nsolid().write(o0)',
    'camera(pos: [200, 0, 0], far: 20000)\nsolid().write(o0)',
    'camera(pos: vec3(osc(type: oscKind.saw), 0, 0))\nsolid().write(o0)',
  ]) {
    const plan = compileProgram(body)
    assert.equal(plan.camera.source, 'statement', body)
  }
})

test('midi() and audio() in camera fields warn and leave defaults, while top-level vec3 binding is rejected', (t) => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const plan = compileProgram(
    'camera(pos: vec3(midi(channel: 1), 1, 5), fov: audio(band: audioBand.low))\nsolid().write(o0)\nrender(o0)',
  )
  assert.equal(warnings.mock.callCount(), 2)
  assert.deepEqual(plan.camera.fields.pos, [0, 1, 5])
  assert.equal(plan.camera.fields.fov, 60)
  assert.deepEqual(plan.camera.bound, [])

  const error = compileFailure('search synth\ncamera(pos: midi(channel: 1))\nsolid().write(o0)')
  assert.match(error.message, /takes three components/)
})

// ---------------------------------------------------------------------------
// Oscillator-driven pos across render times and bound VIEW_GLOBALS uniforms

test('createCanonicalBindings binds all VIEW_GLOBALS from the default camera when omitted', () => {
  const bindings = createCanonicalBindings({ width: 64, height: 32 })
  assert.equal(bindings.viewMatrix.length, 16)
  assert.equal(bindings.projectionMatrix.length, 16)
  assert.equal(bindings.inverseViewProjection.length, 16)
  assertCloseArray(bindings.viewPosition, [0, 0, 5], 1e-6, 'default viewPosition')
  assert.ok(Math.abs(bindings.viewNear - 0.1) < 1e-6)
  assert.ok(Math.abs(bindings.viewFar - 1000) < 1e-5)
  assert.ok(Math.abs(bindings.viewTanHalfFov - Math.tan(Math.PI / 6)) < 1e-6)
  assert.ok(Math.abs(bindings.viewOrthoHeight - 2) < 1e-6)
})

test('stateless render and renderAsync bind VIEW_GLOBALS for default, literal, and oscillator-driven cameras', async () => {
  const env = createCameraProbeEnv()

  // Default camera (no statement)
  const defaultGlsl = env.renderer.render('search probe\nglslCamera().write(o0)\nrender(o0)', { width: 8, height: 4, time: 0 })
  assertCloseArray(env.lastGlslBindings.viewPosition, [0, 0, 5], 1e-6, 'glsl default viewPosition')
  assert.ok(Math.abs(env.lastGlslBindings.viewNear - 0.1) < 1e-6)
  assert.ok(Math.abs(env.lastGlslBindings.viewFar - 1000) < 1e-5)
  assert.ok(Math.abs(env.lastGlslBindings.viewTanHalfFov - Math.tan(Math.PI / 6)) < 1e-6)
  assert.ok(Math.abs(env.lastGlslBindings.viewOrthoHeight - 2) < 1e-6)
  // Default viewMatrix translates world origin (0,0,0) to (0,0,-5) in view space.
  assertCloseArray(env.lastGlslBindings.viewMatrix.slice(12, 16), [0, 0, -5, 1], 1e-5, 'default view translation')
  // Round-trip world -> view -> clip -> world x-coordinate of origin is 0.
  assert.ok(Math.abs(defaultGlsl.surface.data[3]) < 1e-4)

  // Oscillator-driven pos and fov across render times
  const animatedProgram = [
    'search probe',
    'let sweep = osc(type: oscKind.saw)',
    'camera(pos: vec3(sweep, 1.5, 5), target: [0, 0, 0], fov: osc(type: oscKind.saw), height: 4, near: 0.25, far: 250)',
    'glslCamera().write(o0)',
    'render(o0)',
  ].join('\n')

  const seenPositions = []
  for (const t of [0.25, 0.5, 0.75, 0.25]) {
    const res = env.renderer.render(animatedProgram, { width: 8, height: 4, time: t })
    const expectedX = -100 + t * 200
    const expectedFov = 1 + t * 178
    const expectedTanHalfFov = Math.tan((expectedFov * Math.PI) / 360)

    assertCloseArray(env.lastGlslBindings.viewPosition, [expectedX, 1.5, 5], 1e-4, `glsl viewPosition at t=${t}`)
    assert.ok(Math.abs(env.lastGlslBindings.viewTanHalfFov - expectedTanHalfFov) < 1e-5, `viewTanHalfFov at t=${t}`)
    assert.ok(Math.abs(env.lastGlslBindings.viewNear - 0.25) < 1e-6)
    assert.ok(Math.abs(env.lastGlslBindings.viewFar - 250) < 1e-4)
    assert.ok(Math.abs(env.lastGlslBindings.viewOrthoHeight - 4) < 1e-6)
    assert.ok(Math.abs(res.surface.data[0] - expectedX) < 1e-4, `pixel output reflects pos.x at t=${t}`)
    assert.ok(Math.abs(res.surface.data[1] - 1.5) < 1e-4)
    assert.ok(Math.abs(res.surface.data[2] - 5) < 1e-4)
    seenPositions.push(env.lastGlslBindings.viewPosition.slice())
  }
  assert.notDeepEqual(seenPositions[0], seenPositions[1], 'oscillator moves viewPosition across render times')
  assert.notDeepEqual(seenPositions[1], seenPositions[2], 'oscillator continues moving across render times')
  assert.deepEqual(seenPositions[3], seenPositions[0], 'seeking back to t=0.25 reproduces the exact viewPosition')

  // Async render and custom/CSL kernel path receive the same bound VIEW_GLOBALS
  const animatedCsl = animatedProgram.replace('glslCamera()', 'cslCamera()')
  const asyncResult = await env.renderer.renderAsync(animatedCsl, { width: 8, height: 4, time: 0.75 })
  assertCloseArray(env.lastCslUniforms.viewPosition, [50, 1.5, 5], 1e-4, 'csl async viewPosition at t=0.75')
  assert.ok(Math.abs(env.lastCslUniforms.viewTanHalfFov - Math.tan((134.5 * Math.PI) / 360)) < 1e-5)
  assert.ok(Math.abs(asyncResult.surface.data[0] - 50) < 1e-4)
})

test('an evaluated camera that breaks a rule refuses the render before any pass executes', async () => {
  const env = createCameraProbeEnv()
  const degeneratePos = [
    'search probe',
    'camera(pos: vec3(osc(type: oscKind.saw), 0, 0), target: [0, 0, 0])',
    'glslCamera().write(o0)',
    'render(o0)',
  ].join('\n')

  const callsBefore = env.glslRenderCalls
  let sinkEvents = 0
  env.renderer.addSink({
    configure() { sinkEvents += 1 },
    submit() { sinkEvents += 1 },
    close() {},
  })
  assert.throws(
    () => env.renderer.render(degeneratePos, { width: 4, height: 4, time: 0.5 }),
    (error) => error instanceof RangeError && error.code === 'ERR_CAMERA_REFUSED' && error.time === 0.5,
  )
  assert.equal(env.glslRenderCalls, callsBefore, 'refused sync render runs zero passes')
  assert.equal(sinkEvents, 0, 'refused sync render neither configures nor submits to sinks')

  await assert.rejects(
    () => env.renderer.renderAsync(degeneratePos, { width: 4, height: 4, time: 0.5 }),
    (error) => error instanceof RangeError && error.code === 'ERR_CAMERA_REFUSED' && error.time === 0.5,
  )
  assert.equal(env.glslRenderCalls, callsBefore, 'refused async render runs zero passes')
  assert.equal(sinkEvents, 0, 'refused async render neither configures nor submits to sinks')

  // Valid times before and after still succeed cleanly.
  env.renderer.render(degeneratePos, { width: 4, height: 4, time: 0.25 })
  assertCloseArray(env.lastGlslBindings.viewPosition, [-50, 0, 0], 1e-4)

  const crossingClip = [
    'search probe',
    'camera(near: osc(type: oscKind.saw), far: 5000)',
    'glslCamera().write(o0)',
    'render(o0)',
  ].join('\n')
  assert.throws(
    () => env.renderer.render(crossingClip, { width: 4, height: 4, time: 0.75 }),
    (error) => error instanceof RangeError && error.code === 'ERR_CAMERA_REFUSED',
  )
})

test('no new public camera engine interface is exported from src/index.js or accepted as options.camera', () => {
  for (const name of [
    'WORLD',
    'ANGLES',
    'IMAGE',
    'IMAGE_COORD_GLSL',
    'IMAGE_COORD_WGSL',
    'CAMERA_FIELDS',
    'defaultProgramCamera',
    'validateProgramCamera',
    'ProgramCamera',
    'viewMatrix',
    'projectionMatrix',
    'toWebGPUClip',
    'VIEW_GLOBALS',
    'ViewContext',
    'resolveTile',
  ]) {
    assert.equal(Object.hasOwn(publicApi, name), false, `src/index.js must not export ${name}`)
  }

  const env = createCameraProbeEnv()
  env.renderer.render('search probe\ncamera(pos: [1, 2, 3])\nglslCamera().write(o0)\nrender(o0)', {
    width: 4,
    height: 4,
    time: 0,
    camera: { pos: [99, 99, 99], fov: 20 },
  })
  assertCloseArray(env.lastGlslBindings.viewPosition, [1, 2, 3], 1e-6, 'options.camera does not override statement camera')
})
