// CPU external-input state for the reactive (MIDI/audio) effects.
//
// Parity closure contract: `synth/roll`, `synth/scope` and `synth/spectrum` are
// counted as expected parity cases, so the port needs the external-input state the
// authority pipeline feeds them. This module mirrors the rendering-relevant subset
// of the upstream `MidiState`/`AudioState` (shaders/src/runtime/external-input.js):
// per-channel key velocities and gate, CC/pitch-bend/pressure storage, the 24-PPQ
// clock counter, and the packed 128x16 note-grid texture the `roll` kernel samples.
// It is deliberately deterministic: no Web MIDI ports, no timing — fixtures feed
// raw message bytes through `handleMessage` exactly like the authority harness does.
//
// `parseOBJ`/`packMeshDataForTextures` port the upstream obj-parser (same file
// layout, same fan triangulation with reversed winding, same RGBA texture packing)
// so `render/meshLoader`/`render/meshRender` consume identical mesh-texture data.

const UNROUTED = 0

export class MidiChannelState {
  constructor() {
    this.key = 0
    this.velocity = 0
    this.gate = 0
    this.keys = new Uint8Array(128)
    this.cc = new Uint8Array(128)
    this.pitchBend = 8192
    this.pressure = 0
    this.polyPressure = new Uint8Array(128)
    this.program = 0
  }

  noteOn(key, velocity) {
    this.key = key
    this.velocity = velocity
    this.gate = 1
    this.keys[key] = velocity
  }

  noteOff(key) {
    this.gate = 0
    if (key === undefined) {
      this.keys.fill(0)
      return
    }
    this.keys[key] = 0
    this.polyPressure[key] = 0
  }

  controlChange(controller, value) {
    if (!Number.isInteger(controller) || controller < 0 || controller > 127 ||
        !Number.isInteger(value) || value < 0 || value > 127) return
    this.cc[controller] = value
    if (controller === 120 || controller === 123) {
      this.gate = 0
      this.keys.fill(0)
    } else if (controller === 121) {
      for (let cc = 0; cc < 128; cc++) this.cc[cc] = cc === 11 ? 127 : 0
      this.pitchBend = 8192
      this.pressure = 0
      this.polyPressure.fill(0)
    }
  }

  reset() {
    this.key = 0
    this.velocity = 0
    this.gate = 0
    this.keys.fill(0)
    this.cc.fill(0)
    this.pitchBend = 8192
    this.pressure = 0
    this.polyPressure.fill(0)
    this.program = 0
  }
}

export class MidiState {
  constructor() {
    this.channels = {}
    for (let i = 1; i <= 16; i++) this.channels[i] = new MidiChannelState()
    // MIDI clock pulse count (24 PPQ)
    this.clockCount = 0
    // Note grid texture data: 128 keys x 16 channels x RGBA. Row order matches the
    // upstream upload: row 0 is channel 1, R = velocity (0-1), G = gate, B = A = 0.
    this.noteGrid = new Float32Array(128 * 16 * 4)
  }

  getChannel(channel) {
    if (!Number.isInteger(channel) || channel < 1 || channel > 16) return null
    return this.channels[channel]
  }

  updateNoteGrid() {
    for (let ch = 0; ch < 16; ch++) {
      const keys = this.channels[ch + 1].keys
      const rowOffset = ch * 128 * 4
      for (let k = 0; k < 128; k++) {
        const v = keys[k]
        const offset = rowOffset + k * 4
        this.noteGrid[offset] = v > 0 ? v / 127 : 0 // R: velocity
        this.noteGrid[offset + 1] = v > 0 ? 1 : 0 // G: gate
        // B and A stay 0
      }
    }
  }

  reset() {
    for (let i = 1; i <= 16; i++) this.channels[i].reset()
    this.clockCount = 0
    this.noteGrid.fill(0)
  }

  /**
   * Process a raw MIDI message: [status, data1, data2]. Mirrors the upstream
   * routing for the message types that reach rendered state; unknown status
   * bytes are ignored (UNROUTED marker only aids debugging).
   * @param {Uint8Array|number[]} data
   * @returns {number} 0 when routed, -1 when the status byte is unhandled
   */
  handleMessage(data) {
    if (!data || data.length < 1) return UNROUTED
    const status = data[0]
    if (status === 0xf8) {
      this.clockCount++
      return 0
    }
    if (status === 0xff) {
      this.reset()
      return 0
    }
    const key = data[1]
    const velocity = data[2]
    const channel = (status & 0x0f) + 1
    const messageType = status & 0xf0
    if (messageType === 0xf0) return -1
    if (!Number.isInteger(key) || key < 0 || key > 127) return -1
    if (messageType !== 0xd0 && (!Number.isInteger(velocity) || velocity < 0 || velocity > 127)) return -1
    const channelState = this.getChannel(channel)
    if (!channelState) return -1
    if (messageType === 0x90 && velocity > 0) {
      channelState.noteOn(key, velocity)
      return 0
    }
    if (messageType === 0x80 || (messageType === 0x90 && velocity === 0)) {
      channelState.noteOff(key)
      return 0
    }
    if (messageType === 0xa0) {
      channelState.polyPressure[key] = velocity
      return 0
    }
    if (messageType === 0xb0) {
      channelState.controlChange(key, velocity)
      return 0
    }
    if (messageType === 0xc0) {
      channelState.program = key
      return 0
    }
    if (messageType === 0xd0) {
      channelState.pressure = key
      return 0
    }
    if (messageType === 0xe0) {
      channelState.pitchBend = key | (velocity << 7)
      return 0
    }
    return -1
  }
}

/**
 * Audio analysis state for the reactive synth effects. Upstream feeds the
 * pipeline 128-float waveform and spectrum arrays normalized to 0-1; fixtures
 * construct this state directly with deterministic arrays.
 */
export class AudioState {
  constructor() {
    this.waveform = new Float32Array(128)
    this.spectrum = new Float32Array(128)
  }

  setWaveform(values) {
    if (values.length !== 128) throw new RangeError('audio waveform requires exactly 128 samples')
    this.waveform.set(values)
  }

  setSpectrum(values) {
    if (values.length !== 128) throw new RangeError('audio spectrum requires exactly 128 bins')
    this.spectrum.set(values)
  }
}

/**
 * Parse Wavefront OBJ text into de-indexed triangle-soup vertex data.
 * Port of the upstream obj-parser `parseOBJ`: fan triangulation for faces with
 * more than three vertices, reversed winding (OBJ CW to GL CCW), per-face normal
 * fallback when a vertex carries no `vn` reference.
 */
export function parseOBJ(objText) {
  const rawPositions = []
  const rawNormals = []
  const rawUVs = []
  const positions = []
  const normals = []
  const uvs = []

  const lines = objText.split('\n')
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    const cmd = parts[0]
    if (cmd === 'v') {
      rawPositions.push([parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0, parseFloat(parts[3]) || 0])
    } else if (cmd === 'vn') {
      rawNormals.push([parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0, parseFloat(parts[3]) || 0])
    } else if (cmd === 'vt') {
      rawUVs.push([parseFloat(parts[1]) || 0, parseFloat(parts[2]) || 0])
    } else if (cmd === 'f') {
      const faceVerts = []
      for (let i = 1; i < parts.length; i++) {
        const indices = parts[i].split('/')
        const vIdx = parseInt(indices[0], 10) - 1
        const vtIdx = indices[1] ? parseInt(indices[1], 10) - 1 : -1
        const vnIdx = indices[2] ? parseInt(indices[2], 10) - 1 : -1
        faceVerts.push({ vIdx, vtIdx, vnIdx })
      }
      // Fan triangulation, reversed winding: OBJ CW to OpenGL CCW.
      for (let i = 1; i < faceVerts.length - 1; i++) {
        addVertex(faceVerts[0])
        addVertex(faceVerts[i + 1])
        addVertex(faceVerts[i])
      }
    }
  }

  function addVertex(v) {
    if (v.vIdx >= 0 && v.vIdx < rawPositions.length) positions.push(...rawPositions[v.vIdx])
    else positions.push(0, 0, 0)
    if (v.vnIdx >= 0 && v.vnIdx < rawNormals.length) normals.push(...rawNormals[v.vnIdx])
    else normals.push(0, 0, 1)
    if (v.vtIdx >= 0 && v.vtIdx < rawUVs.length) uvs.push(...rawUVs[v.vtIdx])
    else uvs.push(0, 0)
  }

  // If no normals were provided, compute smooth vertex normals: exact port of the
  // upstream obj-parser computeFaceNormals (per-triangle face normals averaged by
  // position key, rounded to 1e-4 to merge duplicate vertices).
  if (rawNormals.length === 0 && positions.length > 0) computeFaceNormals(positions, normals)

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    vertexCount: positions.length / 3,
  }
}

/**
 * Normalize a positions/normals channel to the parseOBJ xyz layout (3 floats per
 * vertex). `stride` names the layout of the incoming channel explicitly: 3 for
 * the parseOBJ xyz tuple layout, 4 for the packed RGBA data-texture layout used
 * by `packMeshDataForTextures`/`emptyMeshData` (xyz + w flag). The stride is
 * never inferred from the length: a mesh whose xyz float count is a multiple of
 * four (4 triangles = 36 floats) would otherwise be silently decoded as packed
 * texels and lose a quarter of its vertices.
 */
export function positionsAsXyz(channel, label = 'positions', stride = 3) {
  if (channel == null) return null
  if (!Array.isArray(channel) && !ArrayBuffer.isView(channel)) {
    throw new TypeError(`meshData must provide a ${label} array (positionData/normalData packed texels)`)
  }
  if (stride === 3) return channel
  if (stride !== 4) throw new RangeError(`meshData ${label} stride must be 3 or 4`)
  const vertexCount = Math.floor(channel.length / 4)
  const xyz = new Float32Array(vertexCount * 3)
  for (let i = 0; i < vertexCount; i++) {
    xyz[i * 3] = channel[i * 4]
    xyz[i * 3 + 1] = channel[i * 4 + 1]
    xyz[i * 3 + 2] = channel[i * 4 + 2]
  }
  return xyz
}

/**
 * Resolve `externalInputs.meshData` to the packed RGBA texel layout the mesh
 * rasterizer and the mesh data textures both consume.
 *
 * Two key sets exist and each names its own layout: `positionData`/`normalData`
 * are already-packed texels (4 floats/vertex), while `positions`/`normals` are
 * the parseOBJ xyz tuples (3 floats/vertex). Detecting the layout from the
 * array length is wrong — a mesh with 4 triangles has 36 xyz floats, and
 * 36 % 4 === 0 — so the key decides. Normalization runs whenever either channel
 * is not already packed texels.
 */
export function positionsAsPackedTexels(meshData = {}) {
  const rawPositions = meshData.positions ?? meshData.positionData
  const rawNormals = meshData.normals ?? meshData.normalData
  for (const [label, array] of [['positions', rawPositions], ['normals', rawNormals]]) {
    if (!Array.isArray(array) && !ArrayBuffer.isView(array)) {
      throw new TypeError(`meshData must provide a ${label} array (positionData/normalData packed texels)`)
    }
  }
  const packedPositions = meshData.positions == null
  const packedNormals = meshData.normals == null
  const texWidth = meshData.texWidth
  const texHeight = meshData.texHeight
  if (packedPositions && packedNormals) {
    // Packed positions with a tuple `uvs` channel is the mirror of the packed
    // `uvData` case below: passing the tuple array through as `uvData` hands the
    // renderer a 2-float-per-vertex array where it binds texWidth*texHeight
    // RGBA texels, so every UV past vertex 0 reads as zero. Pack it here.
    if (meshData.uvs != null && meshData.uvData == null) {
      const repacked = packMeshDataForTextures(
        rawPositions, rawNormals, meshData.uvs, texWidth ?? 256, texHeight ?? 256, 'rgba', 2, 4,
      )
      return { ...repacked, texWidth, texHeight }
    }
    const uvData = meshData.uvData ?? meshData.uvs
    // A packed mesh with no UV channel at all (the parseOBJ path that never saw a
    // `vt`) must still yield a `uvData` texel array: the renderer binds it at
    // texWidth*texHeight for `global_mesh0_uvs`, and passing `undefined` through
    // makes `externalDataSurface` throw `undefined is not iterable`. Pad zeros.
    const zeroUv = uvData == null
      ? new Float32Array((texWidth ?? 256) * (texHeight ?? 256) * 4)
      : uvData
    return {
      positionData: rawPositions,
      normalData: rawNormals,
      uvData: zeroUv,
      // Same shape as the packed branches: live leading texels, capped at capacity.
      vertexCount: liveTexelCount(rawPositions, (texWidth ?? 256) * (texHeight ?? 256)),
      texWidth,
      texHeight,
    }
  }
  // The UV channel names its own layout: `uvData` is packed texels (4 floats per
  // vertex), `uvs` is the parseOBJ tuple layout (2 floats per vertex). Reusing
  // the position layout here silently zeroed every UV but the first two texels
  // whenever xyz positions arrived with an already-packed `uvData` channel.
  const packedUv = meshData.uvs == null && meshData.uvData != null
  const packed = packMeshDataForTextures(
    rawPositions,
    rawNormals,
    meshData.uvs ?? meshData.uvData,
    texWidth ?? 256,
    texHeight ?? 256,
    packedPositions ? 'rgba' : 'xyz',
    packedUv ? 4 : 2,
    packedNormals ? 4 : 3,
  )
  return { ...packed, texWidth, texHeight }
}

/**
 * Pack triangle-soup mesh data into texture-sized RGBA arrays.
 * Port of the upstream obj-parser `packMeshDataForTextures`: one texel per
 * vertex, position w = 1 marks a valid vertex (remaining texels keep w = 0).
 * texWidth/texHeight come from the upstream mesh-texture convention (256x256).
 * `layout` states the incoming channel layout: 'xyz' (3 floats/vertex, the
 * parseOBJ tuple layout, default) or 'rgba' (already-packed texels, 4 floats
 * per vertex). Callers that receive an unknown shape must name it rather than
 * let the packer infer it from the array length. `uvStride` (2 or 4) and
 * `normalStride` (3 or 4) override per channel for callers that mix layouts;
 * they default to the layout implied by `layout`.
 */
export function packMeshDataForTextures(packedPositions, packedNormals, uvs, texWidth, texHeight, layout = 'xyz', uvStride = null, normalStride = null) {
  if (layout !== 'xyz' && layout !== 'rgba') throw new RangeError(`packMeshDataForTextures layout must be 'xyz' or 'rgba'`)
  const stride = layout === 'rgba' ? 4 : 3
  // Normals name their own layout too: a caller may pass packed positions with
  // xyz normals (or the reverse). Default: same layout as positions.
  const nStride = normalStride ?? stride
  if (nStride !== 3 && nStride !== 4) throw new RangeError(`packMeshDataForTextures normalStride must be 3 or 4`)
  // UVs are 2 floats per vertex in the parseOBJ tuple layout and 4 in the packed
  // RGBA layout, so the caller names it (`uvStride`) instead of reusing `layout`:
  // xyz positions can arrive with an already-packed `uvData` channel.
  const uvTuple = uvStride ?? (layout === 'rgba' ? 4 : 2)
  if (uvTuple !== 2 && uvTuple !== 4) throw new RangeError(`packMeshDataForTextures uvStride must be 2 or 4`)
  if (uvs != null && !Array.isArray(uvs) && !ArrayBuffer.isView(uvs)) {
    throw new TypeError('meshData must provide a uvs/uvData array')
  }
  const positions = positionsAsXyz(packedPositions, 'positions', stride)
  const normals = packedNormals == null ? packedNormals : positionsAsXyz(packedNormals, 'normals', nStride)
  const maxVertices = texWidth * texHeight
  // Already-packed texels keep their own w flags: a repack must not resurrect the
  // dead tail texels (w = 0) as live vertices. xyz tuples always yield live vertices.
  const liveVertices = layout === 'rgba'
    ? liveTexelCount(packedPositions, maxVertices)
    : Math.min(Math.floor(positions.length / 3), maxVertices)
  const pixelCount = texWidth * texHeight
  const positionData = new Float32Array(pixelCount * 4)
  const normalData = new Float32Array(pixelCount * 4)
  const uvData = new Float32Array(pixelCount * 4)
  for (let i = 0; i < liveVertices; i++) {
    const pi = i * 4
    const vi3 = i * 3
    // A channel shorter than the position list reads `undefined` past its end;
    // the typed-array store would turn that into NaN, which a bound rgba32f data
    // texture then exposes as a NaN texel. Missing components default to zero.
    positionData[pi] = positions[vi3] ?? 0
    positionData[pi + 1] = positions[vi3 + 1] ?? 0
    positionData[pi + 2] = positions[vi3 + 2] ?? 0
    positionData[pi + 3] = layout === 'rgba' ? packedPositions[pi + 3] ?? 0 : 1.0
    normalData[pi] = normals?.[vi3] ?? 0
    normalData[pi + 1] = normals?.[vi3 + 1] ?? 0
    normalData[pi + 2] = normals?.[vi3 + 2] ?? (normals ? 0 : 1)
    normalData[pi + 3] = 0.0
    uvData[pi] = uvs?.[i * uvTuple] ?? 0
    uvData[pi + 1] = uvs?.[i * uvTuple + 1] ?? 0
    uvData[pi + 2] = 0.0
    uvData[pi + 3] = 0.0
  }
  for (let i = liveVertices; i < pixelCount; i++) positionData[i * 4 + 3] = 0.0
  return { positionData, normalData, uvData, vertexCount: liveVertices }
}

// Number of leading texels (capped at the texture capacity) whose w flag is live.
function liveTexelCount(packedPositions, maxVertices) {
  const texels = Math.min(Math.floor(packedPositions.length / 4), maxVertices)
  let live = texels
  while (live > 0 && packedPositions[(live - 1) * 4 + 3] === 0) live -= 1
  return live
}

/**
 * The mesh a program samples before any OBJ upload. Upstream creates each
 * mesh surface as zero-filled 256x256 rgba32f textures (pipeline.js
 * createSurfaces), so every vertex has w = 0 and no triangle is drawn.
 */
export function emptyMeshData(texWidth = 256, texHeight = 256) {
  return { ...packMeshDataForTextures([], [], [], texWidth, texHeight, 'rgba'), texWidth, texHeight }
}

/**
 * Smooth vertex normals for un-normalized OBJ files: exact port of the upstream
 * obj-parser computeFaceNormals (face normals from reversed-winding triangles,
 * averaged per rounded position key, threshold 1e-4).
 */
function computeFaceNormals(positions, normals) {
  const vertexCount = positions.length / 3
  const triangleCount = vertexCount / 3
  const faceNormals = new Float32Array(triangleCount * 3)
  for (let tri = 0; tri < triangleCount; tri++) {
    const i0 = tri * 9
    const i1 = i0 + 3
    const i2 = i0 + 6
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2]
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2]
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2]
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az
    let nx = e1y * e2z - e1z * e2y
    let ny = e1z * e2x - e1x * e2z
    let nz = e1x * e2y - e1y * e2x
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (len > 0.0001) {
      nx /= len
      ny /= len
      nz /= len
    } else {
      nx = 0
      ny = 0
      nz = 1
    }
    faceNormals[tri * 3] = nx
    faceNormals[tri * 3 + 1] = ny
    faceNormals[tri * 3 + 2] = nz
  }
  const posToNormal = new Map()
  const round = (v) => Math.round(v * 10000) / 10000
  for (let v = 0; v < vertexCount; v++) {
    const px = positions[v * 3]
    const py = positions[v * 3 + 1]
    const pz = positions[v * 3 + 2]
    const key = `${round(px)},${round(py)},${round(pz)}`
    const triIdx = Math.floor(v / 3)
    if (!posToNormal.has(key)) posToNormal.set(key, { nx: 0, ny: 0, nz: 0, count: 0 })
    const acc = posToNormal.get(key)
    acc.nx += faceNormals[triIdx * 3]
    acc.ny += faceNormals[triIdx * 3 + 1]
    acc.nz += faceNormals[triIdx * 3 + 2]
    acc.count++
  }
  for (const acc of posToNormal.values()) {
    const len = Math.sqrt(acc.nx * acc.nx + acc.ny * acc.ny + acc.nz * acc.nz)
    if (len > 0.0001) {
      acc.nx /= len
      acc.ny /= len
      acc.nz /= len
    } else {
      acc.nx = 0
      acc.ny = 0
      acc.nz = 1
    }
  }
  for (let v = 0; v < vertexCount; v++) {
    const px = positions[v * 3]
    const py = positions[v * 3 + 1]
    const pz = positions[v * 3 + 2]
    const key = `${round(px)},${round(py)},${round(pz)}`
    const acc = posToNormal.get(key)
    normals[v * 3] = acc.nx
    normals[v * 3 + 1] = acc.ny
    normals[v * 3 + 2] = acc.nz
  }
}