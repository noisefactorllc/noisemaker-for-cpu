import assert from 'node:assert/strict'
import test from 'node:test'

import { CpuRenderer, createDefaultRegistry, kernels, kernelFactories } from '../src/index.js'
import { emptyMeshData, packMeshDataForTextures, parseOBJ, positionsAsPackedTexels } from '../src/runtime/external-input.js'
import { externalDataSurface } from '../src/runtime/external-textures.js'
import { Surface } from '../src/runtime/surface.js'

// 4 triangles = 12 vertices = 36 xyz floats, and 36 % 4 === 0. A packer that
// guesses the channel layout from `length % 4` decodes these as packed RGBA
// texels and silently keeps 9 vertices instead of 12.
const FOUR_TRIANGLE_OBJ = [
  'v -1 -1 0', 'v 1 -1 0', 'v 1 1 0', 'v -1 1 0',
  'f 1//1 2//1 3//1', 'f 1//1 3//1 4//1', 'f 1//1 2//1 3//1', 'f 1//1 3//1 4//1',
  '',
].join('\n')

test('packing xyz tuples whose float count is a multiple of four keeps every vertex', () => {
  const parsed = parseOBJ(FOUR_TRIANGLE_OBJ)
  assert.equal(parsed.vertexCount, 12)
  assert.equal(parsed.positions.length % 4, 0)

  const packed = packMeshDataForTextures(parsed.positions, parsed.normals, parsed.uvs, 256, 256)
  assert.equal(packed.vertexCount, 12)
  for (let v = 0; v < parsed.vertexCount; v++) {
    assert.deepEqual(
      [...packed.positionData.slice(v * 4, v * 4 + 3)],
      [...parsed.positions.slice(v * 3, v * 3 + 3)],
      `vertex ${v}`,
    )
    assert.equal(packed.positionData[v * 4 + 3], 1, `vertex ${v} is marked live`)
  }
})

test('packed RGBA texels round-trip only when the layout is named explicitly', () => {
  const parsed = parseOBJ(FOUR_TRIANGLE_OBJ)
  const packed = packMeshDataForTextures(parsed.positions, parsed.normals, parsed.uvs, 256, 256)

  const repacked = packMeshDataForTextures(packed.positionData, packed.normalData, packed.uvData, 256, 256, 'rgba')
  assert.equal(repacked.vertexCount, packed.vertexCount)
  assert.deepEqual([...repacked.positionData], [...packed.positionData])
  assert.deepEqual([...repacked.normalData], [...packed.normalData])

  assert.throws(() => packMeshDataForTextures([], [], [], 4, 4, 'rgba8'), /layout must be 'xyz' or 'rgba'/)
})

test('a mesh without UVs packs zero UVs instead of throwing', () => {
  const positions = [-1, -1, 0, 1, -1, 0, -1, 1, 0]
  const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1]
  const packed = packMeshDataForTextures(positions, normals, undefined, 4, 1)
  assert.equal(packed.vertexCount, 3)
  assert.deepEqual([...packed.uvData.slice(0, 8)], [0, 0, 0, 0, 0, 0, 0, 0])
  assert.equal(packed.positionData[3], 1, 'w flag marks a live vertex')
})

// UVs are 2 floats/vertex in the parseOBJ tuple layout and 4 in the packed RGBA
// layout. Decoding packed uvData at stride 2 keeps u,v of vertex 0 and then
// reads vertex 1 as (v0, 0), so every other UV silently collapses to zero.
test('an already-packed uvData channel is decoded at its own stride', () => {
  const obj = ['v -1 -1 0', 'v 1 -1 0', 'v -1 1 0', 'vt 0 0', 'vt 1 0', 'vt 0 1', 'f 1/1 2/2 3/3', ''].join('\n')
  const parsed = parseOBJ(obj)
  const packed = packMeshDataForTextures(parsed.positions, parsed.normals, parsed.uvs, 4, 1)
  assert.deepEqual([...packed.uvData.slice(0, 12)], [0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0])

  const mixedUv = positionsAsPackedTexels({
    positions: parsed.positions, normals: parsed.normals, uvData: packed.uvData, texWidth: 4, texHeight: 1,
  })
  assert.deepEqual([...mixedUv.uvData.slice(0, 12)], [...packed.uvData.slice(0, 12)])

  // Same trap for normals: packed positions with xyz normals must not shift.
  const mixedNormals = positionsAsPackedTexels({
    positionData: packed.positionData, normals: parsed.normals, texWidth: 4, texHeight: 1,
  })
  assert.deepEqual([...mixedNormals.normalData.slice(0, 9)], [...packed.normalData.slice(0, 9)])

  assert.throws(() => packMeshDataForTextures(parsed.positions, parsed.normals, [], 4, 1, 'xyz', 3), /uvStride must be 2 or 4/)
  assert.throws(() => packMeshDataForTextures(parsed.positions, parsed.normals, [], 4, 1, 'xyz', 2, 2), /normalStride must be 3 or 4/)
})

// The mirror of the case above: packed positionData/normalData arriving with a
// tuple `uvs` channel. Returning the 2-floats-per-vertex tuple as `uvData` gives
// the renderer a 6-float array where it binds texWidth*texHeight RGBA texels, so
// binding it yields zero UV texels and throws nothing.
test('packed positions with tuple uvs are packed, not passed through', () => {
  const positions = [-1, -1, 0, 1, -1, 0, -1, 1, 0]
  const normals = [0, 0, 1, 0, 0, 1, 0, 0, 1]
  const uvs = [0, 0, 1, 0, 0, 1]
  const packed = packMeshDataForTextures(positions, normals, uvs, 4, 2)

  const mixed = positionsAsPackedTexels({
    positionData: packed.positionData, normalData: packed.normalData, uvs, texWidth: 4, texHeight: 2,
  })
  assert.equal(mixed.uvData.length, 4 * 2 * 4, 'uvData must fill the bound texture, not the tuple length')
  assert.deepEqual([...mixed.uvData.slice(0, 12)], [...packed.uvData.slice(0, 12)])
  assert.equal(mixed.vertexCount, 3)
  assert.deepEqual([...mixed.positionData], [...packed.positionData])

  // An already-packed uvData channel is still passed through untouched.
  const passthrough = positionsAsPackedTexels({
    positionData: packed.positionData, normalData: packed.normalData, uvData: packed.uvData, texWidth: 4, texHeight: 2,
  })
  assert.deepEqual([...passthrough.uvData], [...packed.uvData])

  // Both texWidth and texHeight default together, so the array the renderer binds
  // is always texWidth*texHeight*4 for either fallback.
  const onlyWidth = positionsAsPackedTexels({ positions, normals, uvs, texWidth: 4 })
  assert.equal(onlyWidth.positionData.length, 4 * 256 * 4)
  assert.equal(onlyWidth.uvData.length, 4 * 256 * 4)
})

// A channel shorter than the position list used to read `undefined` past its end,
// and the Float32Array store turned that into NaN — visible as a NaN texel once
// the channel is bound as an rgba32f data texture.
test('channels shorter than the position list pack zeros, never NaN', () => {
  const positions = [-1, -1, 0, 1, -1, 0, -1, 1, 0]
  const packed = packMeshDataForTextures(positions, new Float32Array([0, 0, 1]), new Float32Array([0, 0, 1, 0]), 4, 1)
  assert.equal(packed.vertexCount, 3)
  for (const [name, channel] of Object.entries({ positionData: packed.positionData, normalData: packed.normalData, uvData: packed.uvData })) {
    assert.ok(channel.every(Number.isFinite), `${name} must not contain NaN: ${[...channel].slice(0, 12)}`)
  }
  assert.deepEqual([...packed.normalData.slice(0, 9)], [0, 0, 1, 0, 0, 0, 0, 0, 0])
  // uv tuples run out after vertex 1, so vertex 2 packs (0, 0) instead of NaN.
  assert.deepEqual([...packed.uvData.slice(0, 9)], [0, 0, 0, 0, 1, 0, 0, 0, 0])

  // A partial position triple keeps the vertex count floor-based and pads with zeros.
  const partial = positionsAsPackedTexels({ positions: new Float32Array([0, 0, 0, 1, 1, 1, 2, 2]), normals: new Float32Array(6), texWidth: 4, texHeight: 1 })
  assert.equal(partial.vertexCount, 2)
  assert.deepEqual([...partial.positionData.slice(0, 8)], [0, 0, 0, 1, 1, 1, 1, 1])
  assert.ok(partial.uvData.every(Number.isFinite))
})

test('positionsAsPackedTexels decodes by key, not by array length', () => {
  const parsed = parseOBJ(FOUR_TRIANGLE_OBJ)
  const fromXyz = positionsAsPackedTexels({ positions: parsed.positions, normals: parsed.normals, texWidth: 256, texHeight: 256 })
  assert.equal(fromXyz.positionData.length, 256 * 256 * 4)
  assert.deepEqual([...fromXyz.positionData.slice(0, 8)], [-1, -1, 0, 1, 1, 1, 0, 1])

  assert.throws(() => positionsAsPackedTexels({ normals: parsed.normals }), /must provide a positions array/)
  assert.throws(() => positionsAsPackedTexels({ positions: parsed.positions }), /must provide a normals array/)
})

test('the empty mesh is all-zero texels with no live vertices', () => {
  const empty = emptyMeshData(4, 2)
  assert.equal(empty.vertexCount, 0)
  assert.equal(empty.positionData.length, 4 * 2 * 4)
  assert.ok(empty.positionData.every((value) => value === 0))
  assert.deepEqual([...empty.uvData], Array(4 * 2 * 4).fill(0))
})

// The renderer binds `global_mesh0_uvs` at texWidth*texHeight (`externalDataSurface`
// then throws `undefined is not iterable` on a missing array). A packed mesh that
// never had a UV channel used to pass `undefined` straight through, so the bind
// crashed for exactly the meshes the packing path exists to support.
test('a packed mesh without a UV channel still yields bindable zero UV texels', () => {
  const positions = new Float32Array([-1, -1, 0, 1, 1, -1, 0, 1, -1, 1, 0, 1])
  const normals = new Float32Array([0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0])
  const out = positionsAsPackedTexels({ positionData: positions, normalData: normals, texWidth: 4, texHeight: 2 })
  assert.ok(out.uvData instanceof Float32Array, 'uvData must be an array, not undefined')
  assert.equal(out.uvData.length, 4 * 2 * 4)
  assert.ok(out.uvData.every((value) => value === 0))
  assert.equal(out.vertexCount, 3)
  // The array the renderer actually binds must not throw.
  const surface = externalDataSurface(Surface, out.uvData, 4, 2, 'rgba32f')
  assert.equal((surface.data ?? surface.rows).length, 4 * 2 * 4)

  // An explicit packed uvData channel is still passed through untouched.
  const packedUv = new Float32Array(4 * 2 * 4).fill(0.25)
  const kept = positionsAsPackedTexels({ positionData: positions, normalData: normals, uvData: packedUv, texWidth: 4, texHeight: 2 })
  assert.equal(kept.uvData, packedUv)
})

test('meshRender accepts xyz-tuple and packed-texel meshData with no data textures bound', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const dsl = 'search render\nmeshLoader().meshRender().write(o0)\nrender(o0)'
  const parsed = parseOBJ(['v -1 -1 0', 'v 1 -1 0', 'v -1 1 0', 'f 1//1 2//1 3//1', ''].join('\n'))
  const packed = packMeshDataForTextures(parsed.positions, parsed.normals, parsed.uvs, 64, 1)

  const xyzResult = renderer.render(dsl, { width: 8, height: 8, externalInputs: { meshData: parsed } })
  const texelResult = renderer.render(dsl, { width: 8, height: 8, externalInputs: { meshData: { ...packed, texWidth: 64, texHeight: 1 } } })
  const emptyResult = renderer.render(dsl, { width: 8, height: 8 })
  assert.equal(xyzResult.surface.width, 8)
  assert.deepEqual(texelResult.surface.data, xyzResult.surface.data, 'both meshData layouts rasterize identically')
  // No mesh: every texel has w = 0, so nothing is rasterized over the background.
  assert.equal(new Set(emptyResult.surface.data).size, 3, 'background rgb only, no rasterized texels')
})
