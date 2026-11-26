# Newton Cradle

A React-based 3D Newton's cradle with **physically faithful pendulum-chain dynamics**, **PBR chrome materials**, and optional **GPU path tracing**.

![Newton Cradle screenshot](screenshots/screenshot.png)

## Features

- **Physics**: Five 0.58 kg steel pendulum balls hanging with a 0.2 mm gap, interacting through stiff Hertzian contacts (nonlinear `F = k·δ^1.5`) with Hunt–Crossley dissipation. Symplectic Euler on a fixed 1/72000 s timestep (independent of frame rate) resolves each sub-millisecond impact, so momentum hops along the row as near-elastic collisions — N balls in, N balls out, middle balls at rest.
- **Rendering**: Chrome balls and tube frame via Three.js `MeshPhysicalMaterial` with warehouse HDRI reflections.
- **WebGPU path tracing**: A custom WebGPU compute path tracer (`src/webgpu/`) that intersects the cradle analytically (spheres, capsules, floor), so moving balls cost nothing to update and it traces live while the cradle swings. GGX chrome with 10 bounces, soft key-light shadows, depth of field, path regularisation against fireflies, and progressive accumulation up to 2048 spp when still. Browsers without WebGPU fall back to `three-gpu-pathtracer` on WebGL (which freezes time, since it rebuilds its BVH on every change).
- **Classic tube frame**: Polished chrome bent-tube cradle with V-string suspension, resting on the ground.
- **Interactive**: Grab and pull any ball along its pendulum arc, release to drive the chain, orbit camera, toggle ray tracing, reset.

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and [Docker Compose](https://docs.docker.com/compose/)

For local development without Docker: Node.js 18+.

## Getting Started

From the project root:

```bash
docker-compose up --build
```

On Windows, you can also double-click `start.bat` or run it from a terminal — it does the same thing.

Open **http://localhost:4000** in a WebGL2-capable browser (WebGPU — e.g. recent Chrome/Edge/Safari — for the fast path tracer).

Stop with `Ctrl+C` or:

```bash
docker-compose down
```

### Local development (no Docker)

```bash
cd frontend
npm install
npm run dev
```

## Controls

| Action | Control |
|--------|---------|
| Grab / pull a ball | Left-click + drag on a ball |
| Orbit camera | Right-click + drag |
| Zoom | Mouse wheel |
| Ray tracing | Toggle in the header (WebGPU when available, WebGL fallback otherwise) |
| Freeze | Stop time to pose balls and let the ray-traced image fully converge |
| Reset | Reset button |

## Technology Stack

- **React** + **Vite**
- **Three.js** + **React Three Fiber** + **Drei**
- **@react-three/gpu-pathtracer** — optional GPU path tracing
- Custom pendulum-chain integrator with Hertzian contacts (see `NewtonCradle.jsx`)

## Project Structure

```
newtons-cradle/
├── docker-compose.yml
├── start.bat              # Windows shortcut for docker-compose up --build
├── README.md
└── frontend/
    ├── Dockerfile         # Production (nginx)
    ├── Dockerfile.dev     # Development (Vite HMR)
    ├── src/
    │   ├── components/    # Scene3D, NewtonCradle, Frame
    │   ├── constants.js   # Physics + frame parameters
    │   └── App.jsx        # HUD, ray-tracing toggle
    └── ...
```

## Production Build

Switch `docker-compose.yml` to use `Dockerfile` instead of `Dockerfile.dev`, update the port mapping to `"8080:80"` (or similar), then:

```bash
docker-compose up --build
```

Or build locally:

```bash
cd frontend
npm run build
npm run preview
```

## Troubleshooting

- **Port in use**: Change `"4000:3000"` in `docker-compose.yml`
- **Black screen**: Ensure WebGL2 is enabled in your browser
- **Physics tuning**: Contact stiffness, ball gap, dissipation, air damping, timestep, and frame dimensions live in `frontend/src/constants.js`
- **Auto reload**: The dev server does a full page reload on any source change (so the simulation restarts with the new code). In Docker this relies on file polling, already enabled in `vite.config.js`
- **Ray tracing slow or noisy**: While the cradle moves, frames are blended for a short motion trail; tick **Freeze** for a clean converged image. Tracer settings (bounces, aperture, samples) live in `RAYTRACING` in `frontend/src/constants.js`

## License

MIT
