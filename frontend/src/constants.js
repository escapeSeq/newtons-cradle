export const PHYSICS = {
  BALL_RADIUS: 0.026,
  /** Solid steel sphere of radius 26 mm: 7850 kg/m³ · 4/3·π·r³ ≈ 0.58 kg. */
  BALL_MASS: 0.58,
  STRING_LENGTH: 0.34,
  NUM_BALLS: 5,
  PIVOT_Y: 1.5,
  GRAVITY: -9.81,
  /** A tiny (0.2 mm, invisible at this scale) gap between resting balls, as in
   *  real cradles. With stiff steel contacts the impact is over long before
   *  the gap closes, so the momentum hops ball-to-ball as a clean sequence of
   *  equal-mass elastic collisions and exactly as many balls leave as came in.
   *  With zero gap the pulse disperses and the middle balls start to wobble. */
  BALL_GAP: 0.0002,
  /** Hertzian sphere-sphere contact stiffness: F = k·δ^EXP (N/m^1.5). Steel on
   *  steel is ~1e10; 1e9 keeps impacts sub-millisecond (shorter than the gap
   *  closing time) while staying stable at the fixed TIMESTEP below. */
  CONTACT_STIFFNESS: 1e9,
  CONTACT_EXPONENT: 1.5,
  /** Hunt–Crossley dissipation: F = k·δ^EXP·(1 + DISS·δ̇). Restitution is
   *  emergent, roughly e ≈ 1 − DISS·v_impact (0 = perfectly elastic). */
  CONTACT_DISSIPATION: 0.00001,
  /** Light air drag on each swing (∝ angular velocity, 1/s) so the cradle
   *  slowly winds down over many swings, as a real one does. */
  AIR_DAMPING: 0.03,
  /** Fixed physics step (s). Decoupled from the display frame rate so the
   *  stiff contacts behave identically at 30, 60 or 144 Hz. */
  TIMESTEP: 1 / 72000,
  /** Cap on steps per rendered frame (≈ 1/30 s) to avoid a spiral of death. */
  MAX_STEPS_PER_FRAME: 2400,
}

/** Classic chrome tube-frame dimensions (round bent tubing). */
export const FRAME = {
  TUBE_RADIUS: 0.0065,
  RAIL_Z: 0.16,
  BASE_Z: 0.215,
  OVERHANG_X: 0.055,
  BASE_DROP: 0.07,
}

export function ballSpacing() {
  return PHYSICS.BALL_RADIUS * 2 + PHYSICS.BALL_GAP
}

/** Half-length of the top rails / base along X (extends past the outer balls). */
export function railHalfSpanX() {
  return ((PHYSICS.NUM_BALLS - 1) * ballSpacing()) / 2 + FRAME.OVERHANG_X
}

/** Top-rail height — equals the swing pivot so the V-strings pivot correctly. */
export function railY() {
  return PHYSICS.PIVOT_Y
}

export function baseY() {
  return PHYSICS.PIVOT_Y - PHYSICS.STRING_LENGTH - PHYSICS.BALL_RADIUS - FRAME.BASE_DROP
}

/** Floor level — aligned with the underside of the frame's feet. */
export function groundY() {
  return baseY() - 0.01
}

export function ballX(index) {
  const spacing = ballSpacing()
  const center = (PHYSICS.NUM_BALLS - 1) / 2
  return (index - center) * spacing
}

export function restingBallPosition(index) {
  return [ballX(index), PHYSICS.PIVOT_Y - PHYSICS.STRING_LENGTH, 0]
}

/** Resting ball-row height — good orbit target for a head-on cradle view */
export function cradleCenterY() {
  return PHYSICS.PIVOT_Y - PHYSICS.STRING_LENGTH
}

export const VIEWPORT = {
  target: [0, PHYSICS.PIVOT_Y - PHYSICS.STRING_LENGTH * 0.55, 0],
  position: [0.16, PHYSICS.PIVOT_Y - PHYSICS.STRING_LENGTH * 0.42, 0.98],
  fov: 38,
  minDistance: 0.5,
  maxDistance: 1.9,
}

/** Surface materials, shared by the raster view and the WebGPU path tracer. */
export const MATERIALS = {
  ball: { color: '#c8ccd4', roughness: 0.05, metalness: 1 },
  frame: { color: '#dfe3e8', roughness: 0.05, metalness: 1 },
  /** Dark, slightly glossy floor: soft reflections of the cradle, no mirror. */
  floor: { color: '#101018', roughness: 0.55, metalness: 0.1 },
  string: { color: '#15171c', roughness: 0.9, metalness: 0 },
}

/** Warehouse HDRI — chrome only looks as good as what it reflects, and this
 *  one gives the balls rich structure. Same file as drei's `warehouse` preset,
 *  loaded by URL so the raster view and the WebGPU path tracer share it. */
export const LIGHTING = {
  ENV_URL:
    'https://raw.githack.com/pmndrs/drei-assets/456060a26bbeb8fdf79326f224b6d99b8bcce736/hdri/empty_warehouse_01_1k.hdr',
  ENV_INTENSITY: 1.2,
  AMBIENT: 0.15,
  BACKGROUND: '#0a0c12',
  SUN_POSITION: [4, 8, 3],
  SUN_INTENSITY: 1.2,
  SUN_COLOR: '#fff0d4',
  /** Angular radius of the key light (rad): bigger = softer shadows. */
  SUN_ANGULAR_RADIUS: 0.06,
}

/** Path tracer settings (WebGPU path; the WebGL fallback uses the same bounces). */
export const RAYTRACING = {
  MAX_BOUNCES: 10,
  MAX_SAMPLES: 2048,
  /** Raise later mirror bounces' roughness after a rough one (kills fireflies). */
  FILTERED_GLOSSY: 0.5,
  FIREFLY_CLAMP: 20,
  /** Thin-lens depth of field, focused on the middle ball. */
  APERTURE: 0.0035,
  /** Max per-pixel resolution multiplier (caps work on high-DPI screens). */
  MAX_DPR: 1.5,
  /** While the cradle moves, blend new frames over old ones with at least this
   *  weight: a short, motion-blur-like trail instead of raw 1-frame noise. */
  MOTION_BLEND: 0.45,
}
