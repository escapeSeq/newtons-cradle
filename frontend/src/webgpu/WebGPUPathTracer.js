import * as THREE from 'three'
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js'
import { LIGHTING, RAYTRACING, groundY } from '../constants'
import { CradleScene, MAT, materialData } from './scene'
import pathtraceCode from './pathtrace.wgsl?raw'
import displayCode from './display.wgsl?raw'

const UNIFORM_WORDS = 52 // 13 × vec4 (see `Uniforms` in pathtrace.wgsl)

/** Resolves to true when the browser can give us a WebGPU adapter. */
export async function hasWebGPU() {
  try {
    return !!(navigator.gpu && (await navigator.gpu.requestAdapter()))
  } catch {
    return false
  }
}

async function compile(device, code, label) {
  const module = device.createShaderModule({ code, label })
  const info = await module.getCompilationInfo()
  const errors = info.messages.filter((m) => m.type === 'error')
  if (errors.length) {
    throw new Error(`${label}: ${errors.map((e) => `${e.lineNum}:${e.linePos} ${e.message}`).join('\n')}`)
  }
  return module
}

/**
 * Progressive path tracer running on WebGPU compute. It draws into its own
 * canvas (layered over the R3F one) and is fed the camera and ball positions
 * each frame. Accumulates while still; while the balls move it blends new
 * frames over old ones so the image stays clean without freezing physics.
 */
export class WebGPUPathTracer {
  static async create(canvas) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) throw new Error('WebGPU is not available')
    const device = await adapter.requestDevice()
    const tracer = new WebGPUPathTracer(canvas, device)
    await tracer.init()
    return tracer
  }

  constructor(canvas, device) {
    this.canvas = canvas
    this.device = device
    this.scene = new CradleScene()
    this.samples = 0
    this.spp = 2
    this.lastTime = 0
    this.lastCamera = new Float64Array(17)
    this.lastBalls = new Float32Array(this.scene.numBalls * 3)
    this.width = 0
    this.height = 0
    this.disposed = false
    this.lost = device.lost
  }

  async init() {
    const { device } = this
    this.context = this.canvas.getContext('webgpu')
    this.format = navigator.gpu.getPreferredCanvasFormat()
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' })

    this.uniformData = new ArrayBuffer(UNIFORM_WORDS * 4)
    this.uf = new Float32Array(this.uniformData)
    this.uu = new Uint32Array(this.uniformData)
    this.uniformBuffer = device.createBuffer({
      size: this.uniformData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    this.displayUniformData = new ArrayBuffer(32)
    this.displayUniformBuffer = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })

    this.primBuffer = device.createBuffer({
      size: this.scene.data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    })
    const mats = materialData()
    this.matBuffer = device.createBuffer({ size: mats.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
    device.queue.writeBuffer(this.matBuffer, 0, mats)

    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge',
    })

    const [ptModule, displayModule, envTexture] = await Promise.all([
      compile(device, pathtraceCode, 'pathtrace.wgsl'),
      compile(device, displayCode, 'display.wgsl'),
      this.loadEnvironment(),
    ])
    this.envTexture = envTexture

    this.computePipeline = await device.createComputePipelineAsync({
      layout: 'auto',
      compute: { module: ptModule, entryPoint: 'main' },
    })
    this.displayPipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module: displayModule, entryPoint: 'vsMain' },
      fragment: { module: displayModule, entryPoint: 'fsMain', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    })
  }

  async loadEnvironment() {
    const hdr = await new RGBELoader().setDataType(THREE.HalfFloatType).loadAsync(LIGHTING.ENV_URL)
    const { data, width, height } = hdr.image // Uint16Array RGBA half floats, row 0 = top
    const texture = this.device.createTexture({
      size: [width, height],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    })
    this.device.queue.writeTexture({ texture }, data, { bytesPerRow: width * 8 }, [width, height])
    hdr.dispose()
    return texture
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, RAYTRACING.MAX_DPR)
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr))
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr))
    if (w === this.width && h === this.height) return false
    this.width = this.canvas.width = w
    this.height = this.canvas.height = h

    this.accumBuffer?.destroy()
    this.accumBuffer = this.device.createBuffer({ size: w * h * 16, usage: GPUBufferUsage.STORAGE })
    this.computeBindGroup = this.device.createBindGroup({
      layout: this.computePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: this.primBuffer } },
        { binding: 2, resource: { buffer: this.matBuffer } },
        { binding: 3, resource: { buffer: this.accumBuffer } },
        { binding: 4, resource: this.envTexture.createView() },
        { binding: 5, resource: this.sampler },
      ],
    })
    this.displayBindGroup = this.device.createBindGroup({
      layout: this.displayPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.displayUniformBuffer } },
        { binding: 1, resource: { buffer: this.accumBuffer } },
      ],
    })
    const du = new Uint32Array(this.displayUniformData)
    const df = new Float32Array(this.displayUniformData)
    du[0] = w
    du[1] = h
    df[4] = 1 // exposure (matches R3F's default toneMappingExposure)
    this.device.queue.writeBuffer(this.displayUniformBuffer, 0, this.displayUniformData)
    return true
  }

  /** Records camera + ball state; returns { cameraChanged, ballsChanged }. */
  detectChanges(camera, balls) {
    const e = camera.matrixWorld.elements
    let cameraChanged = false
    // Small tolerance: OrbitControls damping keeps nudging the camera by
    // vanishing amounts long after it has visibly stopped.
    for (let i = 0; i < 16; i++) {
      if (Math.abs(this.lastCamera[i] - e[i]) > 1e-6) {
        cameraChanged = true
        this.lastCamera[i] = e[i]
      }
    }
    const lens = camera.fov * 1000 + camera.aspect
    if (this.lastCamera[16] !== lens) {
      cameraChanged = true
      this.lastCamera[16] = lens
    }
    let ballsChanged = false
    for (let i = 0; i < balls.length; i++) {
      if (Math.abs(this.lastBalls[i] - balls[i]) > 1e-7) {
        ballsChanged = true
        this.lastBalls[i] = balls[i]
      }
    }
    return { cameraChanged, ballsChanged }
  }

  /**
   * Trace and present one frame.
   * @param {THREE.PerspectiveCamera} camera
   * @param {Float32Array} balls ball centres (xyz per ball)
   * @param {number} focusDistance distance to the depth-of-field focal plane
   */
  render(camera, balls, focusDistance) {
    if (this.disposed) return this.samples
    const resized = this.resize()
    const { cameraChanged, ballsChanged } = this.detectChanges(camera, balls)

    // Adapt samples/pixel per dispatch to the frame budget.
    const now = performance.now()
    const frameMs = this.lastTime ? now - this.lastTime : 16
    this.lastTime = now
    if (frameMs < 20) this.spp = Math.min(this.spp + 1, 16)
    else if (frameMs > 30) this.spp = Math.max(this.spp - 1, 1)

    let weight
    if (resized || cameraChanged) {
      weight = 1
      this.samples = this.spp
    } else if (ballsChanged) {
      weight = Math.max(RAYTRACING.MOTION_BLEND, this.spp / (this.samples + this.spp))
      this.samples = this.spp
    } else if (this.samples >= RAYTRACING.MAX_SAMPLES) {
      return this.samples // converged: the canvas keeps showing the last frame
    } else {
      weight = this.spp / (this.samples + this.spp)
      this.samples += this.spp
    }

    if (ballsChanged || resized) {
      this.scene.setBalls(balls)
      this.device.queue.writeBuffer(this.primBuffer, 0, this.scene.data)
    }
    this.writeUniforms(camera, focusDistance, weight)

    const encoder = this.device.createCommandEncoder()
    const cpass = encoder.beginComputePass()
    cpass.setPipeline(this.computePipeline)
    cpass.setBindGroup(0, this.computeBindGroup)
    cpass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8))
    cpass.end()

    const rpass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.context.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    })
    rpass.setPipeline(this.displayPipeline)
    rpass.setBindGroup(0, this.displayBindGroup)
    rpass.draw(3)
    rpass.end()
    this.device.queue.submit([encoder.finish()])
    return this.samples
  }

  writeUniforms(camera, focusDistance, weight) {
    const f = this.uf
    const u = this.uu
    const e = camera.matrixWorld.elements
    const tanY = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom
    const tanX = tanY * (this.width / this.height)

    f.set([e[12], e[13], e[14], RAYTRACING.APERTURE], 0) // camPos
    f.set([e[0] * tanX, e[1] * tanX, e[2] * tanX, focusDistance], 4) // camRight
    f.set([e[4] * tanY, e[5] * tanY, e[6] * tanY, 0], 8) // camUp
    f.set([-e[8], -e[9], -e[10], 0], 12) // camFwd (camera looks down -Z)

    const sun = new THREE.Vector3(...LIGHTING.SUN_POSITION).normalize()
    const cosMax = Math.cos(LIGHTING.SUN_ANGULAR_RADIUS)
    const solidAngle = 2 * Math.PI * (1 - cosMax)
    const sunColor = new THREE.Color(LIGHTING.SUN_COLOR)
    const L = LIGHTING.SUN_INTENSITY / solidAngle
    f.set([sun.x, sun.y, sun.z, cosMax], 16)
    f.set([sunColor.r * L, sunColor.g * L, sunColor.b * L, 0], 20)

    const bg = new THREE.Color(LIGHTING.BACKGROUND)
    f.set([bg.r, bg.g, bg.b, LIGHTING.ENV_INTENSITY], 24)
    f.set([LIGHTING.AMBIENT, LIGHTING.AMBIENT, LIGHTING.AMBIENT, 0], 28)
    f.set([...this.scene.boxMin, 0], 32)
    f.set([...this.scene.boxMax, 0], 36)
    f.set([weight, groundY(), RAYTRACING.FILTERED_GLOSSY, RAYTRACING.FIREFLY_CLAMP], 40)

    u[44] = this.width
    u[45] = this.height
    u[46] = (Math.random() * 0xffffffff) >>> 0
    u[47] = this.spp
    u[48] = this.scene.count
    u[49] = RAYTRACING.MAX_BOUNCES
    u[50] = MAT.FLOOR
    u[51] = 0
    this.device.queue.writeBuffer(this.uniformBuffer, 0, this.uniformData)
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.context?.unconfigure()
    this.accumBuffer?.destroy()
    this.primBuffer?.destroy()
    this.matBuffer?.destroy()
    this.uniformBuffer?.destroy()
    this.displayUniformBuffer?.destroy()
    this.envTexture?.destroy()
    this.device.destroy()
  }
}
