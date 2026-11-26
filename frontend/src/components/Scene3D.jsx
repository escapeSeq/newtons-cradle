import { Suspense, useState, useRef } from 'react'
import { Environment, OrbitControls, ContactShadows, PerspectiveCamera } from '@react-three/drei'
import { Pathtracer, usePathtracer } from '@react-three/gpu-pathtracer'
import { useFrame } from '@react-three/fiber'
import { MOUSE } from 'three'
import NewtonCradle from './NewtonCradle'
import Frame from './Frame'
import WebGPURaytracer from './WebGPURaytracer'
import { VIEWPORT, PHYSICS, MATERIALS, LIGHTING, RAYTRACING, groundY } from '../constants'

/**
 * WebGL fallback: three-gpu-pathtracer rebuilds its BVH on every update(), so
 * we only call it while the user is posing a ball (physics is frozen in this
 * mode). Once still, samples accumulate and converge.
 */
function PathtracerMotionSync({ motionRef, statusRef }) {
  const { update, pathtracer } = usePathtracer()
  useFrame(() => {
    if (motionRef.current) update()
    if (statusRef.current) {
      statusRef.current.textContent = `WebGL path tracing (fallback) · ${Math.floor(pathtracer.samples)} spp`
    }
  })
  return null
}

function SceneContent({ pathTracing, rtMode, frozen, rtCanvasRef, statusRef, onWebGPUFail }) {
  const [dragging, setDragging] = useState(false)
  const motionRef = useRef(false)
  const ballPositionsRef = useRef(new Float32Array(PHYSICS.NUM_BALLS * 3))

  const webgpuTracing = pathTracing && rtMode === 'webgpu'
  const webglTracing = pathTracing && rtMode === 'webgl'

  const content = (
    <>
      <Environment files={LIGHTING.ENV_URL} environmentIntensity={LIGHTING.ENV_INTENSITY} />

      <ambientLight intensity={LIGHTING.AMBIENT} />
      <directionalLight
        position={LIGHTING.SUN_POSITION}
        intensity={LIGHTING.SUN_INTENSITY}
        color={LIGHTING.SUN_COLOR}
        castShadow
        shadow-mapSize={[2048, 2048]}
      />

      {/* The WebGL path tracer can't follow motion cheaply, so it freezes time. */}
      <NewtonCradle
        onDraggingChange={setDragging}
        motionRef={motionRef}
        ballPositionsRef={ballPositionsRef}
        frozen={frozen || webglTracing}
      />
      <Frame />
      {webglTracing && <PathtracerMotionSync motionRef={motionRef} statusRef={statusRef} />}
      {webgpuTracing && (
        <WebGPURaytracer
          canvasRef={rtCanvasRef}
          ballPositionsRef={ballPositionsRef}
          statusRef={statusRef}
          onFail={onWebGPUFail}
        />
      )}

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, groundY(), 0]} receiveShadow>
        <planeGeometry args={[6, 6]} />
        <meshPhysicalMaterial {...MATERIALS.floor} envMapIntensity={0.3} />
      </mesh>

      {!pathTracing && (
        <ContactShadows position={[0, groundY() + 0.002, 0]} opacity={0.5} scale={1.2} blur={2.2} far={0.5} />
      )}
    </>
  )

  return (
    <>
      <color attach="background" args={[LIGHTING.BACKGROUND]} />
      <PerspectiveCamera makeDefault position={VIEWPORT.position} fov={VIEWPORT.fov} />
      <OrbitControls
        makeDefault
        enabled={!dragging}
        // Left button is reserved for grabbing balls (-1 = no action).
        mouseButtons={{ LEFT: -1, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE }}
        enablePan={false}
        minDistance={VIEWPORT.minDistance}
        maxDistance={VIEWPORT.maxDistance}
        target={VIEWPORT.target}
        minAzimuthAngle={-Math.PI / 8}
        maxAzimuthAngle={Math.PI / 8}
        minPolarAngle={Math.PI / 2.4}
        maxPolarAngle={Math.PI / 1.9}
      />

      {rtMode === 'webgl' ? (
        <Pathtracer
          enabled={webglTracing}
          minSamples={8}
          samples={RAYTRACING.MAX_SAMPLES}
          bounces={RAYTRACING.MAX_BOUNCES}
          filteredGlossyFactor={RAYTRACING.FILTERED_GLOSSY}
          tiles={[1, 1]}
        >
          {content}
        </Pathtracer>
      ) : (
        content
      )}
    </>
  )
}

export default function Scene3D(props) {
  return (
    <Suspense fallback={null}>
      <SceneContent {...props} />
    </Suspense>
  )
}
