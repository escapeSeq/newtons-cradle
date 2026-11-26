// Tone-maps the path tracer's accumulation buffer onto the canvas.

struct VSOut {
  @builtin(position) pos: vec4f,
};

@vertex
fn vsMain(@builtin(vertex_index) vi: u32) -> VSOut {
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u)) * 2.0 - 1.0;
  var o: VSOut;
  o.pos = vec4f(p, 0.0, 1.0);
  return o;
}

struct DisplayUniforms {
  dims: vec4u, // width, height, 0, 0
  tone: vec4f, // x: exposure
};

@group(0) @binding(0) var<uniform> D: DisplayUniforms;
@group(0) @binding(1) var<storage, read> image: array<vec4f>;

// three.js ACESFilmicToneMapping, so the traced image matches the raster one
fn rrtOdt(v: vec3f) -> vec3f {
  let a = v * (v + 0.0245786) - 0.000090537;
  let b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}

fn aces(cIn: vec3f) -> vec3f {
  let inMat = mat3x3f(
    vec3f(0.59719, 0.07600, 0.02840),
    vec3f(0.35458, 0.90834, 0.13383),
    vec3f(0.04823, 0.01566, 0.83777));
  let outMat = mat3x3f(
    vec3f(1.60475, -0.10208, -0.00327),
    vec3f(-0.53108, 1.10813, -0.07276),
    vec3f(-0.07367, -0.00605, 1.07602));
  var c = cIn * D.tone.x / 0.6;
  c = inMat * c;
  c = rrtOdt(c);
  c = outMat * c;
  return clamp(c, vec3f(0.0), vec3f(1.0));
}

fn toSRGB(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3f(0.0031308));
}

@fragment
fn fsMain(in: VSOut) -> @location(0) vec4f {
  let x = min(u32(in.pos.x), D.dims.x - 1u);
  let y = min(u32(in.pos.y), D.dims.y - 1u);
  let c = image[y * D.dims.x + x].rgb;
  return vec4f(toSRGB(aces(max(c, vec3f(0.0)))), 1.0);
}
