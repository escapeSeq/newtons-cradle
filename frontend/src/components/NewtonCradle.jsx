import { useRef, memo, useEffect } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { PHYSICS, FRAME, MATERIALS, ballX } from '../constants'

const {
  NUM_BALLS,
  BALL_RADIUS: R,
  STRING_LENGTH: L,
  PIVOT_Y,
  GRAVITY,
  CONTACT_STIFFNESS: K,
  CONTACT_EXPONENT: EXP,
  CONTACT_DISSIPATION: DISS,
  AIR_DAMPING,
  BALL_MASS: M,
  TIMESTEP: H,
  MAX_STEPS_PER_FRAME,
} = PHYSICS

const G = -GRAVITY // positive magnitude (m/s^2)
const TWO_R = R * 2
const MAX_SWING = 1.4 // rad, clamp for dragging
const MOTION_EPS = 0.02 // rad/s below which a ball counts as "still"
const MAX_DRAG_OMEGA = 12 // rad/s, cap on the velocity a flick can impart
const INV_ML2 = 1 / (M * L * L) // contact torque -> angular acceleration

/**
 * Physically faithful Newton's cradle.
 *
 * Each ball is a simple pendulum (one DOF: swing angle θ about its own pivot).
 * Adjacent balls interact through a Hertzian contact spring, F = K·δ^1.5, with
 * Hunt–Crossley dissipation for a near-1 restitution. Integrated with a small
 * fixed time step (independent of frame rate) using semi-implicit
 * (symplectic) Euler so energy is well behaved. The balls hang with a tiny
 * gap and the contacts are steel-stiff, so momentum hops along the row as a
 * sequence of near-elastic equal-mass collisions: N balls in, N balls out,
 * with the middle balls staying put.
 */
function NewtonCradle({ onDraggingChange, motionRef, ballPositionsRef, frozen = false }) {
  const { camera, pointer, gl } = useThree()

  const ballRefs = useRef([])
  const lineFrontRefs = useRef([])
  const lineBackRefs = useRef([])

  const theta = useRef(new Float64Array(NUM_BALLS))
  const omega = useRef(new Float64Array(NUM_BALLS))
  const alpha = useRef(new Float64Array(NUM_BALLS))
  const dragIndex = useRef(null)
  const accumulator = useRef(0)

  const pivotX = useRef(Array.from({ length: NUM_BALLS }, (_, i) => ballX(i)))
  const raycaster = useRef(new THREE.Raycaster())
  const dragPlane = useRef(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0))
  const hitPoint = useRef(new THREE.Vector3())

  useEffect(() => {
    const onPointerUp = () => {
      if (dragIndex.current != null) {
        dragIndex.current = null
        gl.domElement.style.cursor = 'auto'
        onDraggingChange?.(false)
      }
    }
    window.addEventListener('pointerup', onPointerUp)
    return () => window.removeEventListener('pointerup', onPointerUp)
  }, [gl, onDraggingChange])

  useFrame((_, delta) => {
    const th = theta.current
    const om = omega.current
    const al = alpha.current
    const px = pivotX.current
    const dt = Math.min(delta, 1 / 30) // clamp to avoid blow-ups on frame hitches
    if (dt <= 0) return

    // --- Drag: drive the grabbed ball's angle straight from the pointer ---
    const di = dragIndex.current
    if (di != null) {
      raycaster.current.setFromCamera(pointer, camera)
      if (raycaster.current.ray.intersectPlane(dragPlane.current, hitPoint.current)) {
        let target = Math.atan2(hitPoint.current.x - px[di], PIVOT_Y - hitPoint.current.y)
        // Don't let the kinematic ball be shoved into its neighbours: the stiff
        // contact would turn that overlap into an enormous force.
        let lo = -MAX_SWING
        let hi = MAX_SWING
        if (di > 0) {
          const limitX = px[di - 1] + L * Math.sin(th[di - 1]) + TWO_R
          lo = Math.max(lo, Math.asin(Math.max(-1, Math.min(1, (limitX - px[di]) / L))))
        }
        if (di < NUM_BALLS - 1) {
          const limitX = px[di + 1] + L * Math.sin(th[di + 1]) - TWO_R
          hi = Math.min(hi, Math.asin(Math.max(-1, Math.min(1, (limitX - px[di]) / L))))
        }
        target = Math.max(lo, Math.min(hi, target))
        const w = (target - th[di]) / dt // so a flick imparts velocity on release
        om[di] = Math.max(-MAX_DRAG_OMEGA, Math.min(MAX_DRAG_OMEGA, w))
        th[di] = target
      }
    }

    // --- Integrate the pendulum chain with stiff Hertzian contacts ---
    // Frozen ("photo mode"): time stops, but a grabbed ball can still be posed.
    if (frozen) {
      accumulator.current = 0
      if (di == null) om.fill(0)
    }
    const h = H
    accumulator.current = Math.min(accumulator.current + dt, MAX_STEPS_PER_FRAME * H)
    const steps = frozen ? 0 : Math.floor(accumulator.current / H)
    accumulator.current -= steps * H
    for (let s = 0; s < steps; s++) {
      for (let i = 0; i < NUM_BALLS; i++) {
        al[i] = -(G / L) * Math.sin(th[i]) // gravity (per unit mass; mass cancels)
      }

      for (let i = 0; i < NUM_BALLS - 1; i++) {
        const j = i + 1
        const si = Math.sin(th[i])
        const ci = Math.cos(th[i])
        const sj = Math.sin(th[j])
        const cj = Math.cos(th[j])

        const cix = px[i] + L * si
        const ciy = PIVOT_Y - L * ci
        const cjx = px[j] + L * sj
        const cjy = PIVOT_Y - L * cj

        const dx = cjx - cix
        const dy = cjy - ciy
        const d = Math.hypot(dx, dy)
        if (d < 1e-9) continue

        const pen = TWO_R - d
        if (pen <= 0) continue

        const nx = dx / d
        const ny = dy / d

        // ball-center velocities = ω · L · (cosθ, sinθ)
        const vix = om[i] * L * ci
        const viy = om[i] * L * si
        const vjx = om[j] * L * cj
        const vjy = om[j] * L * sj

        const ddot = (vjx - vix) * nx + (vjy - viy) * ny // rate of change of separation
        const penRate = -ddot

        let F = K * Math.pow(pen, EXP) * (1 + DISS * penRate)
        if (F < 0) F = 0 // contacts only push

        const Fx = F * nx
        const Fy = F * ny

        // torque about each pivot: τ = R×F, R = (L·sinθ, -L·cosθ)
        const tauI = L * si * -Fy - -L * ci * -Fx
        const tauJ = L * sj * Fy - -L * cj * Fx
        al[i] += tauI * INV_ML2
        al[j] += tauJ * INV_ML2
      }

      for (let i = 0; i < NUM_BALLS; i++) {
        if (i === di) continue // dragged ball is kinematic this frame
        om[i] += al[i] * h
        om[i] -= AIR_DAMPING * om[i] * h
        th[i] += om[i] * h
      }
    }

    // --- Push state to the meshes / strings; report motion ---
    let moving = di != null
    for (let i = 0; i < NUM_BALLS; i++) {
      const si = Math.sin(th[i])
      const ci = Math.cos(th[i])
      const cx = px[i] + L * si
      const cy = PIVOT_Y - L * ci

      const mesh = ballRefs.current[i]
      if (mesh) mesh.position.set(cx, cy, 0)
      if (ballPositionsRef?.current) ballPositionsRef.current.set([cx, cy, 0], i * 3)
      if (!frozen && Math.abs(om[i]) > MOTION_EPS) moving = true

      // string attach point on the ball surface, toward the pivot
      const ddx = px[i] - cx
      const ddy = PIVOT_Y - cy
      const dl = Math.hypot(ddx, ddy) || 1
      const ax = cx + (ddx / dl) * R
      const ay = cy + (ddy / dl) * R

      const front = lineFrontRefs.current[i]
      const back = lineBackRefs.current[i]
      if (front) {
        front.geometry.setFromPoints([
          new THREE.Vector3(px[i], PIVOT_Y, FRAME.RAIL_Z),
          new THREE.Vector3(ax, ay, 0),
        ])
      }
      if (back) {
        back.geometry.setFromPoints([
          new THREE.Vector3(px[i], PIVOT_Y, -FRAME.RAIL_Z),
          new THREE.Vector3(ax, ay, 0),
        ])
      }
    }

    if (motionRef) motionRef.current = moving
  })

  const beginDrag = (index) => (e) => {
    e.stopPropagation()
    dragIndex.current = index
    omega.current[index] = 0
    gl.domElement.style.cursor = 'grabbing'
    onDraggingChange?.(true)
  }

  return (
    <group>
      {Array.from({ length: NUM_BALLS }, (_, i) => (
        <mesh
          key={i}
          ref={(el) => (ballRefs.current[i] = el)}
          position={[ballX(i), PIVOT_Y - L, 0]}
          castShadow
          receiveShadow
          onPointerDown={beginDrag(i)}
          onPointerOver={(e) => {
            e.stopPropagation()
            gl.domElement.style.cursor = 'grab'
          }}
          onPointerOut={() => {
            if (dragIndex.current == null) gl.domElement.style.cursor = 'auto'
          }}
        >
          <sphereGeometry args={[R, 32, 32]} />
          <meshPhysicalMaterial {...MATERIALS.ball} envMapIntensity={1.4} />
        </mesh>
      ))}

      {Array.from({ length: NUM_BALLS }, (_, i) => (
        <group key={`s${i}`}>
          <line ref={(el) => (lineFrontRefs.current[i] = el)}>
            <bufferGeometry />
            <lineBasicMaterial color={MATERIALS.string.color} transparent opacity={0.5} />
          </line>
          <line ref={(el) => (lineBackRefs.current[i] = el)}>
            <bufferGeometry />
            <lineBasicMaterial color={MATERIALS.string.color} transparent opacity={0.5} />
          </line>
        </group>
      ))}
    </group>
  )
}

export default memo(NewtonCradle)
