import * as THREE from 'three'
import { PHYSICS, FRAME, MATERIALS, ballX, railHalfSpanX, railY, baseY, groundY } from '../constants'

/** Analytic description of the cradle for the WebGPU path tracer. Mirrors
 *  Frame.jsx / NewtonCradle.jsx with spheres and capsules. */

export const PRIM_SPHERE = 0
export const PRIM_CAPSULE = 1
export const PRIM_FLOATS = 12 // 3 × vec4f

export const MAT = { FLOOR: 0, BALL: 1, FRAME: 2, STRING: 3 }

const STRING_RADIUS = 0.0005

function linear(hex) {
  const c = new THREE.Color(hex) // converted to linear working space
  return [c.r, c.g, c.b]
}

export function materialData() {
  const list = [MATERIALS.floor, MATERIALS.ball, MATERIALS.frame, MATERIALS.string]
  const data = new Float32Array(list.length * 8)
  list.forEach((m, i) => {
    data.set([...linear(m.color), 1, m.roughness, m.metalness, 0, 0], i * 8)
  })
  return data
}

function writePrim(data, i, type, a, b, radius, material) {
  const o = i * PRIM_FLOATS
  data[o + 0] = a[0]
  data[o + 1] = a[1]
  data[o + 2] = a[2]
  data[o + 3] = radius
  data[o + 4] = b[0]
  data[o + 5] = b[1]
  data[o + 6] = b[2]
  data[o + 7] = type
  data[o + 8] = material
}

function staticFramePrims() {
  const hx = railHalfSpanX()
  const ry = railY()
  const by = baseY()
  const rz = FRAME.RAIL_Z
  const bz = FRAME.BASE_Z
  const t = FRAME.TUBE_RADIUS
  const prims = []
  const tube = (a, b, r = t) => prims.push([PRIM_CAPSULE, a, b, r])
  const knob = (a, r) => prims.push([PRIM_SPHERE, a, a, r])

  for (const sz of [-1, 1]) {
    tube([-hx, ry, sz * rz], [hx, ry, sz * rz]) // top rails
    tube([-hx, by, sz * bz], [hx, by, sz * bz]) // base, long sides
  }
  for (const sx of [-1, 1]) {
    tube([sx * hx, by, -bz], [sx * hx, by, bz]) // base, short sides
    for (const sz of [-1, 1]) {
      tube([sx * hx, by, sz * bz], [sx * hx, ry, sz * rz]) // posts
      knob([sx * hx, ry, sz * rz], t * 1.45)
      knob([sx * hx, by, sz * bz], t * 1.45)
      tube([sx * hx, by - 0.008, sz * bz], [sx * hx, by - 0.002, sz * bz], t * 1.75) // feet
    }
  }
  return prims
}

/**
 * Packs balls (dynamic), strings (dynamic) and frame (static) into one
 * Float32Array. Balls and strings come first so per-frame updates only touch
 * the head of the buffer.
 */
export class CradleScene {
  constructor() {
    this.numBalls = PHYSICS.NUM_BALLS
    this.frame = staticFramePrims()
    this.numDynamic = this.numBalls * 3 // ball + front/back string
    this.count = this.numDynamic + this.frame.length
    this.data = new Float32Array(this.count * PRIM_FLOATS)
    this.frame.forEach(([type, a, b, r], k) => writePrim(this.data, this.numDynamic + k, type, a, b, r, MAT.FRAME))

    const pad = 0.03
    const hx = railHalfSpanX()
    this.boxMin = [-hx - pad, groundY() - pad, -FRAME.BASE_Z - pad]
    this.boxMax = [hx + pad, railY() + pad, FRAME.BASE_Z + pad]
  }

  /** @param {Float32Array} pos ball centres, xyz per ball */
  setBalls(pos) {
    const R = PHYSICS.BALL_RADIUS
    for (let i = 0; i < this.numBalls; i++) {
      const c = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]
      writePrim(this.data, i, PRIM_SPHERE, c, c, R, MAT.BALL)

      // string attach point on the ball surface, toward the pivot
      const px = ballX(i)
      const dx = px - c[0]
      const dy = PHYSICS.PIVOT_Y - c[1]
      const dl = Math.hypot(dx, dy) || 1
      const attach = [c[0] + (dx / dl) * R, c[1] + (dy / dl) * R, c[2]]
      writePrim(this.data, this.numBalls + i * 2, PRIM_CAPSULE, [px, PHYSICS.PIVOT_Y, FRAME.RAIL_Z], attach, STRING_RADIUS, MAT.STRING)
      writePrim(this.data, this.numBalls + i * 2 + 1, PRIM_CAPSULE, [px, PHYSICS.PIVOT_Y, -FRAME.RAIL_Z], attach, STRING_RADIUS, MAT.STRING)
    }
  }
}
