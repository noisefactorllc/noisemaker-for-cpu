// Hand-ported CPU scatter adapters for the four 1-px "GL_POINTS" deposit vertex/fragment pairs:
//   points/dla:depositGrid          <- shaders/effects/points/dla/glsl/depositGrid.{vert,frag}
//   points/lenia:deposit            <- shaders/effects/points/lenia/glsl/deposit.{vert,frag}
//   points/physarum:deposit         <- shaders/effects/points/physarum/glsl/deposit.{vert,frag}
//   render/pointsRender:deposit     <- shaders/effects/render/pointsRender/glsl/deposit.{vert,frag}
// (pinned upstream clone; read-only reference, never modified by this repo)
//
// Each shader draws one point per agent (`gl_PointSize = 1.0`), so every surviving agent touches
// AT MOST one destination pixel. Adapter signature:
//   ({ pass, uniforms, bindings, inputs, destination, params }) => { pixels }
//
// Row addressing mirrors `src/effects/cpu/wormhole.js` and the established GLSL-kernel runtime
// convention (`src/csl/glsl-runtime.js#texelFetch`/`#texture`): CPU `Surface` storage is top-down
// (row 0 = image top); GLSL's `gl_VertexID`/`texelFetch` integer coordinates and NDC-derived
// viewport pixels are bottom-up (row 0 = image bottom). Converting either kind of "GL row" to a
// storage row is the same flip: `storageRow = height - 1 - glRow`. See `texelFetchAgent` and
// `scatterPointPixel` below, both centered on that one flip.
//
// Agent count: every adapter below loops `v` from 0 to `count = width * height` (the agent-state
// texture's own dimensions). Upstream itself assumes a square state texture almost everywhere:
// pointsRender's, pointsBillboardRender's, and physarum's deposit.vert compute
// `totalAgents = stateSize.x * stateSize.x`, and lenia's decodes `x = id % stateSize.x`,
// `y = id / stateSize.x` the same way; only dla's depositGrid.vert is dimension-general
// (`totalAgents = dims.x * dims.y`). `width * height` is exactly dla's own formula and is
// equivalent to the other four's only because every particle-state texture in the current catalog
// is square (`stateSize` sizes both dimensions the same) - it would diverge from upstream's own
// indexing for a hypothetical non-square state texture.

import { float16Truncate } from '../../runtime/texture-format.js'
import { ViewContext } from '../../runtime/view-context.js'

// `fract(float(gl_VertexID) * GOLDEN_RATIO_CONJUGATE)` is the golden-ratio low-discrepancy
// sequence upstream uses for density-based culling (`render/pointsRender`'s and
// `render/pointsBillboardRender`'s deposit.vert, byte-identical literal in both). Exported so
// `billboard-deposit.js` uses the exact same constant, never a re-typed copy that could drift.
export const GOLDEN_RATIO_CONJUGATE = 0.618033988749895

export function fract(value) {
  return value - Math.floor(value)
}

// `texelFetch(sampler, ivec2(x, y), 0)` on an agent-state texture (`xyzTex`/`velTex`/`rgbaTex`).
// Matches `GlslCpuRuntime#texelFetch` exactly (src/csl/glsl-runtime.js): clamp to bounds, then
// flip the GL (bottom-up) row into our top-down storage row. Real callers never go out of bounds
// (the scatter loop below only ever passes `sx = v % w`, `sy = floor(v / w)` for `v < w*h`), but
// the clamp is kept for parity with the runtime it mirrors.
export function texelFetchAgent(surface, sx, sy) {
  const width = surface.width
  const height = surface.height
  const x = sx < 0 ? 0 : sx >= width ? width - 1 : sx
  const shaderY = sy < 0 ? 0 : sy >= height ? height - 1 : sy
  const y = height - 1 - shaderY
  const offset = (y * width + x) * 4
  const data = surface.data
  return [data[offset], data[offset + 1], data[offset + 2], data[offset + 3]]
}

// clip-space `p` -> NDC = p.xy / p.w -> pixel = floor((ndc * 0.5 + 0.5) * extent - bias); discard when
// outside [0, extent) or w <= 0. `extent` is the DEPOSIT DESTINATION's own width/height (the
// framebuffer this point is actually rasterized into), not the agent-state texture's size.
// Returns the destination.data float offset for the touched pixel, or `null` when discarded.
//
// None of the five ported shaders ever varies `gl_Position.w` (always the literal `1.0`, for both
// kept and sentinel-culled points), so the `clipW <= 0` branch is unreachable through any of the
// adapters below; it is still implemented (not shortcut) because the rule is general, not specific
// to these five shaders' current authored values. See `test/scatter-adapters.test.js` for a direct
// unit check of both discard branches in isolation.
//
// NaN safety: a non-finite clip position (e.g. an agent whose
// state went NaN upstream) makes `glCol`/`glRow` NaN too, and every relational comparison against
// NaN is false — so the naive `<0 || >=extent` bounds check silently does NOT fire, and this would
// return a NaN offset instead of discarding. Every one of the four call sites only ever guards
// with `=== null`, so a NaN offset would flow straight into `data[NaN] += ...` (a typed-array
// no-op on write, but not an explicit, intentional discard). Checked explicitly, before the bounds
// check, so a non-finite position discards exactly like an out-of-range one.
export function scatterPointPixel(clipX, clipY, clipW, destWidth, destHeight, bias = 0) {
  if (!(clipW > 0)) return null
  const ndcX = clipX / clipW
  const ndcY = clipY / clipW
  const glCol = Math.floor((ndcX * 0.5 + 0.5) * destWidth - bias)
  const glRow = Math.floor((ndcY * 0.5 + 0.5) * destHeight - bias)
  if (!Number.isFinite(glCol) || !Number.isFinite(glRow)) return null
  if (glCol < 0 || glCol >= destWidth || glRow < 0 || glRow >= destHeight) return null
  const storageRow = destHeight - 1 - glRow
  return (storageRow * destWidth + glCol) * 4
}

// Shared clip-space CENTER computation, byte-identical between `render/pointsRender/glsl/
// deposit.vert` and `render/pointsBillboardRender/glsl/deposit.vert` (the two sources carry this
// exact block verbatim). `x`/`y`/`z` is the agent's raw `xyz.xyz` (pre-transform); returns
// `{clipX, clipY, cameraDepth, cameraDistance, projectedScale}`, or `null` when the point is
// behind the near plane in perspective view (viewMode 2) -- the caller must cull on `null`.
// clip.w is always 1 for both shaders, so NDC === clip here. cameraDepth/cameraDistance/
// projectedScale are only meaningful for viewMode != 0 (ortho/perspective); flat view returns the
// Shared clip-center / NDC projection for `render/pointsRender` and
// `render/pointsBillboardRender` (`deposit.vert`, viewMode 0=flat, 1=ortho,
// 2=perspective).
//
// `rotation` is in radians (the host converts the degree parameter once per
// pass submission in `renderer.js`); `translation` is in world units; `zoom`
// scales the projected image about its centre. The program camera supplies
// `viewMatrix`, `projectionMatrix`, `viewTanHalfFov`, `viewOrthoHeight` and
// `aspect` through `bindings.viewGlobals` (or falls back to the default camera
// when an adapter or helper is invoked standalone).
//
// Returns `{ clipX, clipY, cameraDepth, cameraDistance, projectedScale }` where
// `(clipX, clipY)` is the full-image NDC center, or `null` when perspective
// mode culls a particle with `cameraDepth <= 0.0025`.
export function resolveScatterView(uniforms, bindings, destWidth, destHeight) {
  const fullResolution = bindings?.fullResolution ?? [destWidth, destHeight]
  const tileOffset = bindings?.tileOffset ?? [0, 0]
  const fullWidth = fullResolution[0]
  const fullHeight = fullResolution[1]
  const aspect = bindings?.aspect ?? uniforms?.aspect ?? (fullWidth / fullHeight)
  let viewGlobals = bindings?.viewGlobals ?? null
  if (!viewGlobals) {
    if (uniforms?.viewMatrix && uniforms?.projectionMatrix) {
      viewGlobals = uniforms
    } else {
      const viewContext = new ViewContext()
      viewContext.latch(fullWidth, fullHeight, null)
      viewGlobals = viewContext.writeGlobals({}, 'webgl2')
    }
  }
  return {
    viewMatrix: viewGlobals.viewMatrix,
    projectionMatrix: viewGlobals.projectionMatrix,
    viewTanHalfFov: viewGlobals.viewTanHalfFov,
    viewOrthoHeight: viewGlobals.viewOrthoHeight,
    aspect,
    fullWidth,
    fullHeight,
    tileOffsetX: tileOffset[0] ?? 0,
    tileOffsetY: tileOffset[1] ?? 0,
  }
}

// Upstream `imageToClip(vec2 ndc)`: maps a point in full-image NDC onto this
// render target's clip space via `projectionMatrix` at view depth 1.
export function imageToClip(ndcX, ndcY, view) {
  const m = view.projectionMatrix
  const vx = ndcX * view.aspect * view.viewTanHalfFov
  const vy = ndcY * view.viewTanHalfFov
  const x = m[0] * vx + m[4] * vy - m[8] + m[12]
  const y = m[1] * vx + m[5] * vy - m[9] + m[13]
  const w = m[3] * vx + m[7] * vy - m[11] + m[15]
  return { x, y, w }
}

export function computeClipCenter(x, y, z, uniforms, destWidth, destHeight, bindings = null) {
  const viewMode = uniforms.viewMode | 0
  if (viewMode === 0) {
    // Flat / 2D: positions are normalized [0,1] across the full image.
    return { clipX: x * 2 - 1, clipY: y * 2 - 1, cameraDepth: 0, cameraDistance: 0, projectedScale: 1 }
  }

  const view = resolveScatterView(uniforms, bindings, destWidth ?? 1, destHeight ?? 1)
  const is2DSystem = viewMode === 1 && Math.abs(z) < 1.0 && x >= 0.0 && x <= 1.0 && y >= 0.0 && y <= 1.0
  let px = x
  let py = y
  let pz = z
  if (is2DSystem) {
    px = x - 0.5
    py = y - 0.5
    pz = 0.0
  }

  // Content to world: agent units over 40, rotated about X then Y then Z
  // (R = Rz * Ry * Rx, angles in radians), then translated in world units.
  const sx = px / 40.0
  const sy = py / 40.0
  const sz = pz / 40.0
  const rot = uniforms.rotation
  const rx = rot ? (rot[0] ?? 0) : 0
  const ry = rot ? (rot[1] ?? 0) : 0
  const rz = rot ? (rot[2] ?? 0) : 0

  const cosX = Math.cos(rx)
  const sinX = Math.sin(rx)
  const x1 = sx
  const y1 = sy * cosX - sz * sinX
  const z1 = sy * sinX + sz * cosX

  const cosY = Math.cos(ry)
  const sinY = Math.sin(ry)
  const x2 = x1 * cosY + z1 * sinY
  const y2 = y1
  const z2 = -x1 * sinY + z1 * cosY

  const cosZ = Math.cos(rz)
  const sinZ = Math.sin(rz)
  const trans = uniforms.translation
  const wx = x2 * cosZ - y2 * sinZ + (trans ? (trans[0] ?? 0) : 0)
  const wy = x2 * sinZ + y2 * cosZ + (trans ? (trans[1] ?? 0) : 0)
  const wz = z2 + (trans ? (trans[2] ?? 0) : 0)

  // World to camera view space via column-major viewMatrix.
  const vm = view.viewMatrix
  const vx = vm[0] * wx + vm[4] * wy + vm[8] * wz + vm[12]
  const vy = vm[1] * wx + vm[5] * wy + vm[9] * wz + vm[13]
  const vz = vm[2] * wx + vm[6] * wy + vm[10] * wz + vm[14]

  const cameraDepth = -vz
  const cameraDistance = Math.sqrt(vx * vx + vy * vy + vz * vz)
  const zoom = uniforms.zoom ?? 1
  let projectedScale = 1
  let ndcX
  let ndcY
  if (viewMode === 2) {
    if (cameraDepth <= 0.0025) return null
    ndcX = vx / (cameraDepth * view.viewTanHalfFov * view.aspect)
    ndcY = vy / (cameraDepth * view.viewTanHalfFov)
    projectedScale = (2.0 * zoom) / (view.viewTanHalfFov * 1.732050808 * cameraDepth)
  } else {
    const viewX = is2DSystem ? vx * 140.0 : vx
    const viewY = is2DSystem ? vy * 140.0 : vy
    ndcX = (2.0 * viewX) / (view.viewOrthoHeight * view.aspect)
    ndcY = (2.0 * viewY) / view.viewOrthoHeight
  }
  return { clipX: ndcX * zoom, clipY: ndcY * zoom, cameraDepth, cameraDistance, projectedScale }
}

// `points/dla:depositGrid` <- depositGrid.vert + depositGrid.frag.
// Only agents that "just stuck" this step (vel.y == 1.0) deposit; everything else (including the
// vertex shader's own `gl_VertexID >= totalAgents` guard, structurally unreachable here since the
// loop below never iterates past `count`) is a no-op skip. Blend: `['one','one']` additive.
export function dlaDepositGridAdapter({ uniforms, inputs, destination }) {
  const xyzTex = inputs.xyzTex
  const velTex = inputs.velTex
  const rgbaTex = inputs.rgbaTex
  const width = xyzTex.width
  const height = xyzTex.height
  const count = width * height
  const destWidth = destination.width
  const destHeight = destination.height
  const data = destination.data
  // energy: deposit range [0.5, 20] maps to energy [0.05, 2.0], per depositGrid.frag's comment.
  const energy = uniforms.deposit * 0.1
  let pixels = 0

  for (let v = 0; v < count; v += 1) {
    const sx = v % width
    const sy = Math.floor(v / width)
    // Read vel first (cheap early-exit): texelFetch has no side effects, so reordering the three
    // reads relative to the GLSL source (which reads xyz/vel/rgba unconditionally, then gates)
    // changes nothing observable - only skips the xyz/rgba reads when they'd be discarded anyway.
    const vel = texelFetchAgent(velTex, sx, sy)
    const justStuck = vel[1] // vel.y
    if (justStuck < 0.5) continue

    const xyz = texelFetchAgent(xyzTex, sx, sy)
    const clipX = xyz[0] * 2 - 1
    const clipY = xyz[1] * 2 - 1
    const offset = scatterPointPixel(clipX, clipY, 1, destWidth, destHeight)
    if (offset === null) continue

    const rgba = texelFetchAgent(rgbaTex, sx, sy)
    // Same non-finite discard rule as the other four deposit adapters: a diverged agent color
    // (or a diverged `deposit` uniform) is not drawable and must not poison the pixel.
    if (!Number.isFinite(rgba[0]) || !Number.isFinite(rgba[1]) || !Number.isFinite(rgba[2]) || !Number.isFinite(energy)) continue
    // fragColor = vec4(v_color * energy, energy) -- alpha is `energy` alone, NOT rgba.a * energy.
    data[offset] += rgba[0] * energy
    data[offset + 1] += rgba[1] * energy
    data[offset + 2] += rgba[2] * energy
    data[offset + 3] += energy
    pixels += 1
  }

  return { pixels }
}

// `points/lenia:deposit` <- deposit.vert + deposit.frag.
// Every alive agent deposits the SAME constant `(depositAmount, 0, 0, 1)` regardless of its own
// color (lenia's deposit.vert has no `rgbaTex` input at all, and deposit.frag ignores agent state
// entirely). Blend: `true` additive.
//
// `uniform vec2 resolution` is declared in deposit.vert but never referenced in the shader body,
// and (like pointsRender's, see below) is never bound by the pass's own `uniforms` map either -
// unbound and dead either way.
export function leniaDepositAdapter({ uniforms, inputs, destination }) {
  const xyzTex = inputs.xyzTex
  const width = xyzTex.width
  const height = xyzTex.height
  const count = width * height
  const destWidth = destination.width
  const destHeight = destination.height
  const data = destination.data
  const depositAmount = uniforms.depositAmount
  const halfFloatBlend = destination.format === 'rgba16f' || destination.format === 'rgba16float'
  let pixels = 0

  for (let v = 0; v < count; v += 1) {
    const sx = v % width
    const sy = Math.floor(v / width)
    const xyz = texelFetchAgent(xyzTex, sx, sy)
    if (xyz[3] < 0.5) continue // alive = xyz.w

    const clipX = xyz[0] * 2 - 1
    const clipY = xyz[1] * 2 - 1
    const offset = scatterPointPixel(clipX, clipY, 1, destWidth, destHeight)
    if (offset === null) continue
    // A diverged deposit amount is not drawable: discard the agent instead of adding
    // NaN/Infinity into the destination (same rule as the color-scaling adapters).
    if (!Number.isFinite(depositAmount)) continue

    // Additive blending writes back to the half-float attachment after every point.
    data[offset] = halfFloatBlend ? float16Truncate(data[offset] + depositAmount) : data[offset] + depositAmount
    data[offset + 1] += 0
    data[offset + 2] += 0
    data[offset + 3] = halfFloatBlend ? float16Truncate(data[offset + 3] + 1) : data[offset + 3] + 1
    pixels += 1
  }

  return { pixels }
}

// M4 rounds the point centre to a 1/256 pixel grid and covers the lower
// pixel on a boundary. The trail attachment rounds after each addition.
const POINT_HALF_SUBPIXEL = 0.5 / 256
function metalTrail(destination, bindings) {
  return !bindings?.legacy1x && (destination.format === 'rgba16f' || destination.format === 'rgba16float')
}

// A live agent whose stored color went non-finite (`NaN`/`+/-Infinity`, e.g. an effect whose
// own state diverged) would otherwise add it straight into the destination, turning every
// channel it touches non-finite; `+/-Infinity` can never be recovered by later writes while the
// plain `NaN` path also skips `float16Truncate`'s rounding. The point is then not drawable, so
// discard it exactly like an out-of-range position (the same explicit non-finite guard
// `scatterPointPixel` applies to the clip position) instead of poisoning the pixel.
function addTrailColor(data, offset, color, amount, half) {
  // The scale amount (`deposit`) is a uniform, not agent state, but a diverged one is just as
  // undrawable: `col * NaN` would turn an otherwise finite color non-finite at every touched
  // pixel, so the same discard rule covers it (lenia/dla guard their own amount uniforms too).
  if (!Number.isFinite(amount)) return false
  for (let i = 0; i < 4; i += 1) {
    if (!Number.isFinite(color[i])) return false
  }
  for (let i = 0; i < 4; i += 1) {
    const value = data[offset + i] + color[i] * amount
    data[offset + i] = half ? float16Truncate(value) : value
  }
  return true
}

// `points/physarum:deposit` <- deposit.vert + deposit.frag.
// Every alive agent deposits its own color scaled by the `deposit` uniform. Blend: `true` additive.
//
// `uniform vec2 resolution` is declared in deposit.vert but never referenced in the shader body
// and never bound by the pass's own `uniforms` map - unbound and dead. Same situation as
// lenia's and pointsRender's copy of this exact declaration (see their comments).
export function physarumDepositAdapter({ uniforms, bindings, inputs, destination }) {
  const half = metalTrail(destination, bindings)
  const xyzTex = inputs.xyzTex
  const rgbaTex = inputs.rgbaTex
  const width = xyzTex.width
  const height = xyzTex.height
  const count = width * height
  const destWidth = destination.width
  const destHeight = destination.height
  const data = destination.data
  const deposit = uniforms.deposit
  let pixels = 0

  for (let v = 0; v < count; v += 1) {
    const sx = v % width
    const sy = Math.floor(v / width)
    const pos = texelFetchAgent(xyzTex, sx, sy)
    if (pos[3] < 0.5) continue // alive = pos.w

    const clipX = pos[0] * 2 - 1
    const clipY = pos[1] * 2 - 1
    const offset = scatterPointPixel(clipX, clipY, 1, destWidth, destHeight, half ? POINT_HALF_SUBPIXEL : 0)
    if (offset === null) continue

    const col = texelFetchAgent(rgbaTex, sx, sy)
    if (!addTrailColor(data, offset, col, deposit, half)) continue
    pixels += 1
  }

  return { pixels }
}

// `render/pointsRender:deposit` <- deposit.vert + deposit.frag.
// Golden-ratio density cull (evaluated BEFORE reading agent state, same order as upstream), then
// alive check, then the shared flat/ortho clip-center transform. Agent color is deposited
// unscaled (`vColor = vec4(col.rgb, col.a)`; pointsRender has no `deposit` uniform). Blend: `true`
// additive.
//
// `uniform vec2 resolution` is declared in deposit.vert but never referenced in the shader body,
// and the pass's own `uniforms` map never binds it (see `render/pointsRender`'s catalog record) -
// an unbound uniform, defaulting to 0 per `createCanonicalBindings` convention, but dead code
// either way since nothing reads it.
export function pointsRenderDepositAdapter({ uniforms, bindings, inputs, destination }) {
  const half = metalTrail(destination, bindings)
  const xyzTex = inputs.xyzTex
  const rgbaTex = inputs.rgbaTex
  const width = xyzTex.width
  const height = xyzTex.height
  const count = width * height
  const destWidth = destination.width
  const destHeight = destination.height
  const data = destination.data
  const cullThreshold = uniforms.density / 100.0
  const view = resolveScatterView(uniforms, bindings, destWidth, destHeight)
  let pixels = 0

  for (let v = 0; v < count; v += 1) {
    const particleRandom = fract(Math.fround(v * Math.fround(GOLDEN_RATIO_CONJUGATE)))
    if (particleRandom > cullThreshold) continue // ported literally: cull on `>`, keep on `<=`

    const sx = v % width
    const sy = Math.floor(v / width)
    const pos = texelFetchAgent(xyzTex, sx, sy)
    if (pos[3] < 0.5) continue // alive = pos.w

    const center = computeClipCenter(pos[0], pos[1], pos[2], uniforms, destWidth, destHeight, bindings)
    if (center === null) continue
    const clip = imageToClip(center.clipX, center.clipY, view)
    const offset = scatterPointPixel(clip.x, clip.y, clip.w, destWidth, destHeight, half ? POINT_HALF_SUBPIXEL : 0)
    if (offset === null) continue

    const col = texelFetchAgent(rgbaTex, sx, sy)
    if (!addTrailColor(data, offset, col, 1, half)) continue
    pixels += 1
  }

  return { pixels }
}
