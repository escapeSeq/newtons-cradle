import { useEffect, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { WebGPUPathTracer } from '../webgpu/WebGPUPathTracer'
import { RAYTRACING } from '../constants'

/**
 * Drives the WebGPU path tracer from inside the R3F tree. Registering a
 * useFrame with priority 1 stops R3F's own raster render, so the GPU only
 * does path tracing while this is mounted (until the tracer is ready we
 * render the raster view ourselves).
 */
export default function WebGPURaytracer({ canvasRef, ballPositionsRef, statusRef, onFail }) {
  const tracerRef = useRef(null)

  useEffect(() => {
    const canvas = canvasRef.current
    let cancelled = false
    let tracer = null

    WebGPUPathTracer.create(canvas)
      .then((t) => {
        tracer = t
        if (cancelled) return t.dispose()
        tracerRef.current = t
        canvas.classList.add('active')
        t.lost.then((info) => {
          if (!t.disposed) onFail?.(new Error(`WebGPU device lost: ${info.message}`))
        })
      })
      .catch((err) => {
        if (!cancelled) onFail?.(err)
      })

    return () => {
      cancelled = true
      canvas.classList.remove('active')
      tracerRef.current = null
      tracer?.dispose()
      if (statusRef.current) statusRef.current.textContent = ''
    }
  }, [canvasRef, statusRef, onFail])

  useFrame((state) => {
    const tracer = tracerRef.current
    if (!tracer) {
      state.gl.render(state.scene, state.camera)
      if (statusRef.current) statusRef.current.textContent = 'Starting WebGPU path tracer…'
      return
    }
    const target = state.controls?.target
    const focus = target ? state.camera.position.distanceTo(target) : 1
    const samples = tracer.render(state.camera, ballPositionsRef.current, focus)
    if (statusRef.current) {
      statusRef.current.textContent =
        samples >= RAYTRACING.MAX_SAMPLES
          ? `WebGPU path tracing · converged (${samples} spp)`
          : `WebGPU path tracing · ${samples} spp`
    }
  }, 1)

  return null
}
