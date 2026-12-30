import assert from 'node:assert/strict'
import test from 'node:test'

import { createDefaultRegistry, effectCatalog, kernelFactories, kernels } from '../src/effects/catalog.js'
import { eligibleEffectIds } from '../src/effects/generated/upstream-snapshot.js'
import { registerScatterAdapter, resolveScatterAdapter } from '../src/effects/cpu/scatter-registry.js'
import { registerMeshAdapter, resolveMeshAdapter } from '../src/effects/cpu/mesh-render.js'
import { parseOBJ, packMeshDataForTextures } from '../src/runtime/external-input.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { Surface } from '../src/runtime/surface.js'

function call(effect, args = []) {
  return `${effect.func}(${args.map(([name, value]) => `${name}: ${JSON.stringify(value)}`).join(', ')})`
}

function hasArg(args, name) {
  return args.some(([candidate]) => candidate === name)
}

// Detects an effect (points/heightGrid, reference 0ed489ec) that reads a particle-state global
// (global_xyz/vel/rgba/points_trail) as an input before any of its OWN passes writes it - unlike
// the self-sufficient agent sims (physarum, flock, ...), it can only run chained after an
// upstream render/pointsEmit() that already created that state.
function needsParticlePipeline(effect) {
  const written = new Set()
  for (const pass of effect.passes) {
    for (const input of Object.values(pass.inputs ?? {})) {
      if (/^global_(xyz|vel|rgba|points_trail)$/.test(input) && !written.has(input)) return true
    }
    for (const output of Object.values(pass.outputs ?? {})) written.add(output)
  }
  return false
}

function smokeProgram(effect, suppliedArgs = []) {
  const args = [...suppliedArgs]
  if (effect.iterated && !hasArg(args, 'iterationCount')) args.push(['iterationCount', effect.domain === 'image' ? 4 : 1])
  if (effect.params.volumeSize && !hasArg(args, 'volumeSize')) args.push(['volumeSize', 2])
  if (effect.id === 'synth3d/flythrough3d' && !hasArg(args, 'type')) args.push(['type', 1])

  if (needsParticlePipeline(effect)) {
    return `search points, render, synth\nsolid(color: #58c).pointsEmit(stateSize: x64).${call(effect, args)}.write(o0)\nrender(o0)`
  }

  if (effect.domain === 'loop-begin' || effect.domain === 'loop-end') {
    const beginArgs = effect.domain === 'loop-begin' ? args : [['iterationCount', 2]]
    const endArgs = effect.domain === 'loop-end' ? args : []
    return `search render, synth\nsolid(color: #58c).${call(
      effect.domain === 'loop-begin' ? effect : { func: 'loopBegin' }, beginArgs,
    )}.${call(effect.domain === 'loop-end' ? effect : { func: 'loopEnd' }, endArgs)}.write(o0)\nrender(o0)`
  }

  if (effect.domain.startsWith('volume-')) {
    const search = 'search synth3d, filter3d, render'
    if (effect.domain === 'volume-generator') {
      return `${search}\n${call(effect, args)}.render3d(volumeSize: 2).write(o0)\nrender(o0)`
    }
    if (effect.domain === 'volume-filter') {
      return `${search}\nnoise3d(volumeSize: 2).${call(effect, args)}.render3d(volumeSize: 2).write(o0)\nrender(o0)`
    }
    return `${search}\nnoise3d(volumeSize: 2).${call(effect, args)}.write(o0)\nrender(o0)`
  }

  const search = effect.namespace === 'synth' ? 'search synth' : `search ${effect.namespace}, synth`
  if (effect.kind === 'generator') return `${search}\n${call(effect, args)}.write(o0)\nrender(o0)`
  return `${search}\nsolid(color: #58c).write(o0)\nread(o0).${call(effect, args)}.write(o1)\nrender(o1)`
}

function choiceProgram(effect, name, value) {
  return smokeProgram(effect, [[name, value]])
}

// A tiny deterministic OBJ fixture (tetrahedron with explicit normals) parsed and packed
// through the same external-input module the renderer consumes.
function defaultMeshFixture() {
  const obj = [
    'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 0 0 1',
    'vn 0 0 1', 'vn 0 -1 0', 'vn -1 0 0', 'vn 0.5773503 0.5773503 0.5773503',
    'f 1//1 3//1 2//1', 'f 1//2 2//2 4//2', 'f 1//3 4//3 3//3', 'f 2//4 3//4 4//4',
    '',
  ].join('\n')
  const parsed = parseOBJ(obj)
  const packed = packMeshDataForTextures(parsed.positions, parsed.normals, parsed.uvs, 256, 256)
  return { ...packed, texWidth: 256, texHeight: 256 }
}

test('default catalog contains the exact canonical coverage set', () => {
  assert.deepEqual(effectCatalog.map((effect) => effect.id), eligibleEffectIds)
  assert.equal(createDefaultRegistry().list().length, 403)
  assert.equal(kernelFactories.size, 808)
  assert.ok(kernels.size >= 33)
  for (const effect of effectCatalog) {
    for (const pass of effect.passes) {
      const key = `${effect.id}:${pass.program}`
      // Vertex-stage scatter passes (`drawMode: 'points'|'billboards'`) are dispatched through
      // the hand-written adapter registry, never through a transpiled fragment kernel - they
      // rasterize a variable point/quad count rather than filling every destination pixel once
      // (see src/effects/cpu/scatter-registry.js). Triangle-draw passes (`drawMode: 'triangles'`,
      // render/meshRender) go through the hand-written CPU rasterizer in mesh-render.js the
      // same way. Every other pass has a generated or hand-adapted entry in kernelFactories.
      if (pass.drawMode === 'points' || pass.drawMode === 'billboards') {
        assert.equal(typeof resolveScatterAdapter(key), 'function', key)
      } else if (pass.drawMode === 'triangles') {
        assert.equal(typeof resolveMeshAdapter(key), 'function', key)
      } else {
        assert.equal(typeof kernelFactories.get(key), 'function', key)
      }
    }
  }
})

test('dispatch registries reject prototype keys and non-own entries', () => {
  const passKeys = new Set(effectCatalog.flatMap((effect) => effect.passes.map((pass) => `${effect.id}:${pass.program}`)))
  // No kernel entry may be registered that no pass can ever request. Vertex-stage
  // programs are registered in the scatter/mesh registries, not here, so every
  // kernelFactory key must correspond to a real `${effectId}:${program}` pass.
  for (const key of kernelFactories.keys()) {
    assert.ok(passKeys.has(key), key)
  }
  // Lookups must not fall through to Object.prototype members.
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(resolveScatterAdapter(name), undefined, name)
    assert.equal(resolveMeshAdapter(name), undefined, name)
    assert.equal(kernelFactories.get(name), undefined, name)
  }
  assert.equal(resolveMeshAdapter(''), undefined)
  assert.throws(() => registerScatterAdapter('', () => {}), TypeError)
  assert.throws(() => registerMeshAdapter('  ', 'not-a-function'), TypeError)
})

test('OBJ parsing keeps its index, cap, and winding boundaries', () => {
  // A quad fans into two triangles with the reversed (CCW) winding upstream expects.
  const quad = parseOBJ('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n')
  assert.equal(quad.vertexCount, 6)
  assert.deepEqual([...quad.positions], [0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0])

  // Out-of-range, zero, and negative indices fill with the documented defaults rather
  // than reading undefined into the Float32Array (which would yield NaN geometry).
  const bad = parseOBJ('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 1\nf 1/1/1 99//2 0/0/0\nf -3 -2 -1\n')
  assert.equal(bad.vertexCount, 6)
  assert.ok(bad.positions.every(Number.isFinite), 'positions must stay finite')
  assert.ok(bad.uvs.every(Number.isFinite), 'uvs must stay finite')
  assert.deepEqual([...bad.positions], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  assert.deepEqual([...bad.normals], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])

  // Packing truncates at the texture capacity and marks only packed texels valid.
  const packed = packMeshDataForTextures(
    new Float32Array([1, 1, 1, 2, 2, 2, 3, 3, 3]),
    new Float32Array([0, 0, 1, 0, 1, 0, 1, 0, 0]),
    new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6]),
    2, 1,
  )
  assert.equal(packed.vertexCount, 2)
  assert.deepEqual([...packed.positionData], [1, 1, 1, 1, 2, 2, 2, 1])
  assert.deepEqual([...packed.uvData], [Math.fround(0.1), Math.fround(0.2), 0, 0, Math.fround(0.3), Math.fround(0.4), 0, 0])
  const empty = packMeshDataForTextures([], [], [], 2, 2)
  assert.equal(empty.vertexCount, 0)
  assert.deepEqual([...empty.positionData].filter((_, index) => index % 4 === 3), [0, 0, 0, 0])
})

test('every eligible canonical effect renders finite default pixels', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 2 })
  const external = new Surface(2, 2)
  external.clear([0.2, 0.4, 0.6, 1])
  // Deterministic default external inputs for the mesh effects: a small triangle-soup
  // OBJ parsed and packed exactly like the upstream loadOBJFromURL path (the reactive
  // effects need no inputs — silent MIDI/audio zero state is their default).
  const meshData = defaultMeshFixture()
  for (const effect of effectCatalog) {
    // Iterated effects default iterationCount to 60; override to a small fixed value so this
    // sweep stays fast, and render at 16x16 (rather than 2x2) so their pass graphs - some of
    // which allocate particle-state textures independent of the render surface - exercise a
    // realistic canvas.
    const size = effect.iterated ? 16 : 2
    const result = renderer.render(smokeProgram(effect), {
      width: size,
      height: size,
      seed: 3,
      time: 0.25,
      externalTextures: { imageTex: external, textTex: external },
      externalInputs: { meshData },
    })
    assert.equal(result.width, size, effect.id)
    assert.ok(result.surface.data.every(Number.isFinite), `${effect.id} produced non-finite pixels`)
  }
})

test('every compile-time shader choice executes through the CPU backend', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories, tileRows: 1 })
  const external = new Surface(2, 2)
  external.clear([0.2, 0.4, 0.6, 1])
  let choices = 0
  for (const effect of effectCatalog) {
    for (const [name, param] of Object.entries(effect.params)) {
      if (!param.define || !param.choices) continue
      for (const value of Object.values(param.choices)) {
        if (value === null) continue
        const result = renderer.render(choiceProgram(effect, name, value), {
          width: 2,
          height: 2,
          seed: 3,
          time: 0.25,
          externalTextures: { imageTex: external, textTex: external },
        })
        assert.equal(result.toRgba8().length, 16, `${effect.id} ${name}=${value}`)
        choices += 1
      }
    }
  }
  const expectedChoices = effectCatalog.reduce((total, effect) => total + Object.values(effect.params)
    .filter((param) => param.define && param.choices)
    .reduce((subtotal, param) => subtotal + Object.values(param.choices).filter((value) => value !== null).length, 0), 0)
  assert.equal(choices, expectedChoices)
})
