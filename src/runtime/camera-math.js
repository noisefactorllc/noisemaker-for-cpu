// Pure right-handed camera matrix math matching upstream shaders/src/scene/{math,linalg}.js.
const multiplyScratch = new Float64Array(16)
const inverseScratch = new Float64Array(32)
const LOOK_EYE = new Float32Array(3)
const LOOK_CENTER = new Float32Array(3)
const LOOK_UP = new Float32Array(3)

export function degToRad(deg) {
  return deg * Math.PI / 180
}

export const mat4 = {
  create() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  },
  identity(out) {
    for (let i = 0; i < 16; i += 1) out[i] = i % 5 === 0 ? 1 : 0
    return out
  },
  multiply(out, a, b) {
    for (let col = 0; col < 4; col += 1) {
      for (let row = 0; row < 4; row += 1) {
        multiplyScratch[col * 4 + row] =
          a[row] * b[col * 4] +
          a[4 + row] * b[col * 4 + 1] +
          a[8 + row] * b[col * 4 + 2] +
          a[12 + row] * b[col * 4 + 3]
      }
    }
    for (let i = 0; i < 16; i += 1) out[i] = multiplyScratch[i]
    return out
  },
  invert(out, a) {
    const m = inverseScratch
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 8; col += 1) {
        m[row * 8 + col] = col < 4 ? a[col * 4 + row] : Number(col - 4 === row)
      }
    }
    for (let col = 0; col < 4; col += 1) {
      let pivot = col
      for (let row = col + 1; row < 4; row += 1) {
        if (Math.abs(m[row * 8 + col]) > Math.abs(m[pivot * 8 + col])) pivot = row
      }
      if (!m[pivot * 8 + col]) return null
      if (pivot !== col) {
        for (let j = 0; j < 8; j += 1) {
          const v = m[pivot * 8 + j]
          m[pivot * 8 + j] = m[col * 8 + j]
          m[col * 8 + j] = v
        }
      }
      const factor = m[col * 8 + col]
      for (let j = 0; j < 8; j += 1) m[col * 8 + j] /= factor
      for (let row = 0; row < 4; row += 1) {
        if (row === col) continue
        const scale = m[row * 8 + col]
        for (let j = 0; j < 8; j += 1) m[row * 8 + j] -= scale * m[col * 8 + j]
      }
    }
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 4; col += 1) out[col * 4 + row] = m[row * 8 + col + 4]
    }
    return out
  },
  perspective(out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2)
    out.fill(0)
    out[0] = f / aspect
    out[5] = f
    out[11] = -1
    if (far != null && far !== Infinity) {
      const inv = 1 / (near - far)
      out[10] = (far + near) * inv
      // `2 * far` alone overflows to Infinity for a large-but-finite far
      // (e.g. 1e308), so `out[14]` became -Infinity even though far, near and
      // the matrix were otherwise valid. Carry far through the bounded
      // `far * inv` ratio instead: `2 * near * (far / (near - far))`. Same
      // -0.2 * (far - near) / ... value, and bit-identical in float32 for
      // ordinary cameras.
      out[14] = 2 * near * (far * inv)
    } else {
      out[10] = -1
      out[14] = -2 * near
    }
    return out
  },
  frustum(out, left, right, bottom, top, near, far) {
    const rl = 1 / (right - left)
    const tb = 1 / (top - bottom)
    const nf = 1 / (near - far)
    out.fill(0)
    out[0] = 2 * near * rl
    out[5] = 2 * near * tb
    out[8] = (right + left) * rl
    out[9] = (top + bottom) * tb
    out[10] = (far + near) * nf
    out[11] = -1
    // Same large-but-finite far overflow as mat4.perspective: fold `2 * far`
    // into the bounded `far * nf` ratio (`2 * near * (far / (near - far))`).
    out[14] = 2 * near * (far * nf)
    return out
  },
  lookAt(out, eye, center, up) {
    let zx = eye[0] - center[0]
    let zy = eye[1] - center[1]
    let zz = eye[2] - center[2]
    if (Math.abs(zx) < 1e-6 && Math.abs(zy) < 1e-6 && Math.abs(zz) < 1e-6) return mat4.identity(out)
    let n = 1 / Math.sqrt(zx * zx + zy * zy + zz * zz)
    zx *= n
    zy *= n
    zz *= n
    let xx = up[1] * zz - up[2] * zy
    let xy = up[2] * zx - up[0] * zz
    let xz = up[0] * zy - up[1] * zx
    n = Math.sqrt(xx * xx + xy * xy + xz * xz)
    n = n ? 1 / n : 0
    xx *= n
    xy *= n
    xz *= n
    let yx = zy * xz - zz * xy
    let yy = zz * xx - zx * xz
    let yz = zx * xy - zy * xx
    n = Math.sqrt(yx * yx + yy * yy + yz * yz)
    n = n ? 1 / n : 0
    yx *= n
    yy *= n
    yz *= n
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0
    out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0
    out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2])
    out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2])
    out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2])
    out[15] = 1
    return out
  },
}

export function viewUp(out, eye, center, up) {
  const fx = Math.fround(center[0]) - Math.fround(eye[0])
  const fy = Math.fround(center[1]) - Math.fround(eye[1])
  const fz = Math.fround(center[2]) - Math.fround(eye[2])
  let ux = Math.fround(up[0])
  let uy = Math.fround(up[1])
  let uz = Math.fround(up[2])
  const given = ux !== 0 || uy !== 0 || uz !== 0
  if (!given) uy = 1
  const cx = fy * uz - fz * uy
  const cy = fz * ux - fx * uz
  const cz = fx * uy - fy * ux
  const alongUp = cx === 0 && cy === 0 && cz === 0 && (fx !== 0 || fy !== 0 || fz !== 0)
  if (!alongUp) {
    out[0] = given ? up[0] : 0
    out[1] = given ? up[1] : 1
    out[2] = given ? up[2] : 0
    return out
  }
  const alongZ = ux === 0 && uy === 0
  out[0] = 0
  out[1] = alongZ ? 1 : 0
  out[2] = alongZ ? 0 : (fx * ux + fy * uy + fz * uz < 0 ? -1 : 1)
  return out
}

export function lookAtMatrix(out, eye, center, up) {
  for (let i = 0; i < 3; i += 1) {
    LOOK_EYE[i] = eye[i]
    LOOK_CENTER[i] = center[i]
    LOOK_UP[i] = up[i]
  }
  mat4.lookAt(out, LOOK_EYE, LOOK_CENTER, viewUp(LOOK_UP, LOOK_EYE, LOOK_CENTER, LOOK_UP))
  return out
}

export function perspectiveMatrix(out, fovDeg, aspect, near, far) {
  mat4.perspective(out, degToRad(fovDeg), aspect, near, far)
  return out
}

export function tileFrustumMatrix(out, fovDeg, near, far, tile) {
  const top = near * Math.tan(degToRad(fovDeg) * 0.5)
  const right = top * (tile.fullWidth / tile.fullHeight)
  const left = -right + 2 * right * (tile.x / tile.fullWidth)
  const tileRight = -right + 2 * right * ((tile.x + tile.width) / tile.fullWidth)
  const bottom = -top + 2 * top * (tile.y / tile.fullHeight)
  const tileTop = -top + 2 * top * ((tile.y + tile.height) / tile.fullHeight)
  mat4.frustum(out, left, tileRight, bottom, tileTop, near, far)
  return out
}

export function orthographicMatrix(out, height, aspect, near, far) {
  const top = height / 2
  const right = top * aspect
  out.fill(0)
  out[0] = 1 / right
  out[5] = 1 / top
  out[10] = -2 / (far - near)
  out[14] = -(far + near) / (far - near)
  out[15] = 1
  return out
}

export function tileOrthographicMatrix(out, height, near, far, tile) {
  const top = height / 2
  const right = top * (tile.fullWidth / tile.fullHeight)
  const left = -right + 2 * right * (tile.x / tile.fullWidth)
  const tileRight = -right + 2 * right * ((tile.x + tile.width) / tile.fullWidth)
  const bottom = -top + 2 * top * (tile.y / tile.fullHeight)
  const tileTop = -top + 2 * top * ((tile.y + tile.height) / tile.fullHeight)
  out.fill(0)
  out[0] = 2 / (tileRight - left)
  out[5] = 2 / (tileTop - bottom)
  out[10] = -2 / (far - near)
  out[12] = -(tileRight + left) / (tileRight - left)
  out[13] = -(tileTop + bottom) / (tileTop - bottom)
  out[14] = -(far + near) / (far - near)
  out[15] = 1
  return out
}
