import { useCallback, useEffect, useRef, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import Scene3D from './components/Scene3D'
import { hasWebGPU } from './webgpu/WebGPUPathTracer'
import './App.css'

function App() {
  const [pathTracing, setPathTracing] = useState(false)
  const [frozen, setFrozen] = useState(false)
  // 'detecting' → 'webgpu' (custom compute path tracer) or 'webgl' (fallback)
  const [rtMode, setRtMode] = useState('detecting')
  const rtCanvasRef = useRef(null)
  const statusRef = useRef(null)

  useEffect(() => {
    let alive = true
    hasWebGPU().then((ok) => alive && setRtMode(ok ? 'webgpu' : 'webgl'))
    return () => {
      alive = false
    }
  }, [])

  const onWebGPUFail = useCallback((err) => {
    console.error('WebGPU path tracer failed, falling back to WebGL:', err)
    setRtMode('webgl')
  }, [])

  const resetSimulation = () => {
    window.location.reload()
  }

  const subtitle =
    rtMode === 'webgpu'
      ? 'Hertzian contact physics · WebGPU path tracing'
      : rtMode === 'webgl'
        ? 'Hertzian contact physics · WebGL path tracing (no WebGPU)'
        : 'Hertzian contact physics'

  return (
    <div className="app">
      <header className="hud">
        <div>
          <h1>Newton Cradle</h1>
          <p className="subtitle">{subtitle}</p>
        </div>
        <div className="controls">
          <label className="toggle">
            <input
              type="checkbox"
              checked={pathTracing}
              disabled={rtMode === 'detecting'}
              onChange={(e) => setPathTracing(e.target.checked)}
            />
            Ray tracing
          </label>
          <label className="toggle" title="Stop time — pose balls by dragging, let the image converge">
            <input type="checkbox" checked={frozen} onChange={(e) => setFrozen(e.target.checked)} />
            Freeze
          </label>
          <button type="button" onClick={resetSimulation}>
            Reset
          </button>
        </div>
      </header>

      <Canvas
        shadows
        dpr={[1, 2]}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
      >
        <Scene3D
          pathTracing={pathTracing}
          rtMode={rtMode}
          frozen={frozen}
          rtCanvasRef={rtCanvasRef}
          statusRef={statusRef}
          onWebGPUFail={onWebGPUFail}
        />
      </Canvas>
      {/* WebGPU path tracer output, layered over the R3F canvas (input passes through). */}
      <canvas ref={rtCanvasRef} className="rt-canvas" />

      {pathTracing && <div ref={statusRef} className="samples" />}

      <footer className="hint">
        Drag a ball to pull it back and release · Right-drag to orbit
        {pathTracing && rtMode === 'webgl' && ' · Time is frozen while WebGL ray tracing'}
      </footer>
    </div>
  )
}

export default App
