// Progressive WebGPU path tracer for the Newton's cradle.
//
// The scene is entirely analytic (spheres, capsules and a ground plane), so
// moving balls only means rewriting a few floats: there is no BVH to rebuild,
// which is what lets this trace live while the cradle swings.

const PI = 3.14159265359;
const INF = 1e30;
const EPS = 1e-4;

const PRIM_SPHERE = 0u;
const PRIM_CAPSULE = 1u;
const MAT_FLOOR = 0u;

struct Uniforms {
  camPos: vec4f,   // xyz, aperture radius
  camRight: vec4f, // xyz * tan(fovX/2), focus distance
  camUp: vec4f,    // xyz * tan(fovY/2)
  camFwd: vec4f,   // xyz
  sunDir: vec4f,   // xyz toward the light, cos(angular radius)
  sunL: vec4f,     // rgb radiance of the sun disk
  bg: vec4f,       // rgb background seen by camera rays, w: env intensity
  ambient: vec4f,  // rgb constant added to the environment
  boxMin: vec4f,   // cradle bounds (prims are only tested inside)
  boxMax: vec4f,
  misc: vec4f,     // x: blend weight, y: ground y, z: glossy filter, w: firefly clamp
  dims: vec4u,     // width, height, frame seed, samples per pixel this dispatch
  counts: vec4u,   // number of prims, max bounces, floor material, 0
};

struct Prim {
  p0: vec4f, // a.xyz, radius
  p1: vec4f, // b.xyz (capsule end), type
  p2: vec4f, // material index
};

struct Material {
  color: vec4f,  // linear rgb
  params: vec4f, // x: roughness, y: metalness
};

@group(0) @binding(0) var<uniform> U: Uniforms;
@group(0) @binding(1) var<storage, read> prims: array<Prim>;
@group(0) @binding(2) var<storage, read> materials: array<Material>;
@group(0) @binding(3) var<storage, read_write> accum: array<vec4f>;
@group(0) @binding(4) var envTex: texture_2d<f32>;
@group(0) @binding(5) var envSampler: sampler;

// ---------------------------------------------------------------- random --
var<private> rngState: u32;

fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

// Full-period PCG: advance an LCG, then permute the output. (Iterating the
// hash on its own output can fall into short cycles, which never converge.)
fn rand() -> f32 {
  rngState = rngState * 747796405u + 2891336453u;
  let word = ((rngState >> ((rngState >> 28u) + 4u)) ^ rngState) * 277803737u;
  return f32((word >> 22u) ^ word) * (1.0 / 4294967296.0) * 0.99999994;
}

// ------------------------------------------------------------- intersect --
fn hitSphere(ro: vec3f, rd: vec3f, c: vec3f, r: f32) -> f32 {
  let oc = ro - c;
  let b = dot(oc, rd);
  let h = b * b - (dot(oc, oc) - r * r);
  if (h < 0.0) { return -1.0; }
  let s = sqrt(h);
  let t = -b - s;
  if (t > EPS) { return t; }
  return -1.0;
}

// Capsule = finite cylinder body (Inigo Quilez) ∪ two end-cap spheres.
fn hitCapsule(ro: vec3f, rd: vec3f, pa: vec3f, pb: vec3f, r: f32) -> f32 {
  let ba = pb - pa;
  let oa = ro - pa;
  let baba = dot(ba, ba);
  let bard = dot(ba, rd);
  let baoa = dot(ba, oa);
  let a = baba - bard * bard;
  var best = INF;
  if (a > 1e-12) {
    let b = baba * dot(rd, oa) - baoa * bard;
    let c = baba * dot(oa, oa) - baoa * baoa - r * r * baba;
    let h = b * b - a * c;
    if (h < 0.0) { return -1.0; } // misses the infinite cylinder, so the caps too
    let t = (-b - sqrt(h)) / a;
    let y = baoa + t * bard;
    if (t > EPS && y > 0.0 && y < baba) { best = t; }
  }
  let ta = hitSphere(ro, rd, pa, r);
  if (ta > 0.0) { best = min(best, ta); }
  let tb = hitSphere(ro, rd, pb, r);
  if (tb > 0.0) { best = min(best, tb); }
  return select(-1.0, best, best < INF);
}

fn safeInv(d: vec3f) -> vec3f {
  return 1.0 / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
}

fn hitBox(ro: vec3f, inv: vec3f, bmin: vec3f, bmax: vec3f) -> bool {
  let t0 = (bmin - ro) * inv;
  let t1 = (bmax - ro) * inv;
  let tmin = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z));
  let tmax = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
  return tmax >= max(tmin, 0.0);
}

fn hitPrim(i: u32, ro: vec3f, rd: vec3f) -> f32 {
  let p = prims[i];
  if (u32(p.p1.w) == PRIM_SPHERE) {
    return hitSphere(ro, rd, p.p0.xyz, p.p0.w);
  }
  return hitCapsule(ro, rd, p.p0.xyz, p.p1.xyz, p.p0.w);
}

struct Hit {
  t: f32,
  prim: i32, // -1 floor, -2 miss
};

fn trace(ro: vec3f, rd: vec3f) -> Hit {
  var best = Hit(INF, -2);

  // ground plane (finite 6 x 6 m square, like the raster scene)
  if (rd.y < 0.0) {
    let t = (U.misc.y - ro.y) / rd.y;
    let p = ro + rd * t;
    if (t > EPS && abs(p.x) < 3.0 && abs(p.z) < 3.0) {
      best = Hit(t, -1);
    }
  }

  if (hitBox(ro, safeInv(rd), U.boxMin.xyz, U.boxMax.xyz)) {
    for (var i = 0u; i < U.counts.x; i++) {
      let t = hitPrim(i, ro, rd);
      if (t > 0.0 && t < best.t) {
        best = Hit(t, i32(i));
      }
    }
  }
  return best;
}

fn occluded(ro: vec3f, rd: vec3f) -> bool {
  if (!hitBox(ro, safeInv(rd), U.boxMin.xyz, U.boxMax.xyz)) { return false; }
  for (var i = 0u; i < U.counts.x; i++) {
    if (hitPrim(i, ro, rd) > 0.0) { return true; }
  }
  return false;
}

fn primNormal(i: u32, p: vec3f) -> vec3f {
  let pr = prims[i];
  if (u32(pr.p1.w) == PRIM_SPHERE) {
    return normalize(p - pr.p0.xyz);
  }
  let pa = p - pr.p0.xyz;
  let ba = pr.p1.xyz - pr.p0.xyz;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return normalize(pa - h * ba);
}

// ----------------------------------------------------------- environment --
fn envRadiance(d: vec3f) -> vec3f {
  // three.js equirect convention; texture row 0 is the top of the image
  let u = atan2(d.z, d.x) / (2.0 * PI) + 0.5;
  let v = 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI;
  let c = textureSampleLevel(envTex, envSampler, vec2f(u, v), 0.0).rgb;
  return c * U.bg.w + U.ambient.rgb;
}

// ------------------------------------------------------------------ BRDF --
fn basis(n: vec3f) -> mat3x3f {
  let s = select(-1.0, 1.0, n.z >= 0.0);
  let a = -1.0 / (s + n.z);
  let b = n.x * n.y * a;
  let t = vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x);
  let bt = vec3f(b, s + n.y * n.y * a, -n.y);
  return mat3x3f(t, bt, n);
}

fn fresnel(f0: vec3f, c: f32) -> vec3f {
  return f0 + (1.0 - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0);
}

fn ggxD(noh: f32, a: f32) -> f32 {
  let a2 = a * a;
  let d = noh * noh * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d);
}

fn smithG1(nov: f32, a: f32) -> f32 {
  let a2 = a * a;
  return 2.0 * nov / (nov + sqrt(a2 + (1.0 - a2) * nov * nov));
}

// Heitz 2018, visible-normal sampling in the local (z-up) frame.
fn sampleVNDF(ve: vec3f, a: f32, u1: f32, u2: f32) -> vec3f {
  let vh = normalize(vec3f(a * ve.x, a * ve.y, ve.z));
  let lensq = vh.x * vh.x + vh.y * vh.y;
  var t1 = vec3f(1.0, 0.0, 0.0);
  if (lensq > 0.0) { t1 = vec3f(-vh.y, vh.x, 0.0) / sqrt(lensq); }
  let t2v = cross(vh, t1);
  let r = sqrt(u1);
  let phi = 2.0 * PI * u2;
  let p1 = r * cos(phi);
  let s = 0.5 * (1.0 + vh.z);
  let p2 = (1.0 - s) * sqrt(1.0 - p1 * p1) + s * r * sin(phi);
  let nh = p1 * t1 + p2 * t2v + sqrt(max(0.0, 1.0 - p1 * p1 - p2 * p2)) * vh;
  return normalize(vec3f(a * nh.x, a * nh.y, max(1e-6, nh.z)));
}

fn specProb(metal: f32) -> f32 {
  return mix(0.5, 1.0, metal);
}

// Full BRDF * cos for next-event estimation.
fn evalBRDF(n: vec3f, wo: vec3f, wi: vec3f, color: vec3f, metal: f32, a: f32) -> vec3f {
  let nol = dot(n, wi);
  let nov = max(dot(n, wo), 1e-4);
  if (nol <= 0.0) { return vec3f(0.0); }
  let h = normalize(wo + wi);
  let f0 = mix(vec3f(0.04), color, metal);
  let F = fresnel(f0, dot(wo, h));
  let spec = F * ggxD(max(dot(n, h), 0.0), a) * smithG1(nol, a) * smithG1(nov, a) / (4.0 * nov);
  let diff = color * (1.0 - metal) * (1.0 - F) / PI * nol;
  return spec + diff;
}

fn sampleCone(dir: vec3f, cosMax: f32) -> vec3f {
  let ct = mix(cosMax, 1.0, rand());
  let st = sqrt(max(0.0, 1.0 - ct * ct));
  let phi = 2.0 * PI * rand();
  return normalize(basis(dir) * vec3f(cos(phi) * st, sin(phi) * st, ct));
}

fn luminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

// ----------------------------------------------------------------- paths --
fn cameraRay(px: vec2f, ro: ptr<function, vec3f>, rd: ptr<function, vec3f>) {
  let w = f32(U.dims.x);
  let h = f32(U.dims.y);
  let ndc = vec2f((px.x / w) * 2.0 - 1.0, 1.0 - (px.y / h) * 2.0);
  let dir = normalize(U.camFwd.xyz + ndc.x * U.camRight.xyz + ndc.y * U.camUp.xyz);

  // thin lens depth of field
  let aperture = U.camPos.w;
  let focus = U.camRight.w;
  let focusPt = U.camPos.xyz + dir * (focus / dot(dir, U.camFwd.xyz));
  let r = aperture * sqrt(rand());
  let phi = 2.0 * PI * rand();
  let lens = r * (cos(phi) * normalize(U.camRight.xyz) + sin(phi) * normalize(U.camUp.xyz));
  *ro = U.camPos.xyz + lens;
  *rd = normalize(focusPt - *ro);
}

fn radiance(px: vec2f) -> vec3f {
  var ro: vec3f;
  var rd: vec3f;
  cameraRay(px, &ro, &rd);

  var L = vec3f(0.0);
  var beta = vec3f(1.0);
  var specularBounce = true; // camera rays / mirror-like bounces may see the sun disk
  var pathAlpha = 0.0;
  let sunDir = U.sunDir.xyz;
  let cosMax = U.sunDir.w;
  let clampMax = U.misc.w;

  for (var depth = 0u; depth <= U.counts.y; depth++) {
    let hit = trace(ro, rd);

    if (hit.prim == -2) {
      if (depth == 0u) {
        L += U.bg.rgb;
      } else {
        var e = envRadiance(rd);
        if (specularBounce && dot(rd, sunDir) > cosMax) { e += U.sunL.rgb; }
        var c = beta * e;
        if (depth > 1u) {
          let l = luminance(c);
          if (l > clampMax) { c *= clampMax / l; }
        }
        L += c;
      }
      break;
    }

    let p = ro + rd * hit.t;
    var n: vec3f;
    var matIdx: u32;
    if (hit.prim == -1) {
      n = vec3f(0.0, 1.0, 0.0);
      matIdx = U.counts.z;
    } else {
      n = primNormal(u32(hit.prim), p);
      matIdx = u32(prims[u32(hit.prim)].p2.x);
    }
    if (dot(n, rd) > 0.0) { n = -n; }

    let m = materials[matIdx];
    let color = m.color.rgb;
    let metal = m.params.y;
    // Path regularisation ("filtered glossy"): after a rough bounce, treat
    // later mirror-like surfaces as a bit rougher to kill caustic fireflies.
    let a = max(max(m.params.x * m.params.x, 1e-3), pathAlpha * U.misc.z);
    pathAlpha = max(pathAlpha, a);

    let wo = -rd;
    let origin = p + n * EPS * 4.0;
    let mirrorLike = a < 0.05;

    // Next-event estimation toward the sun for rough surfaces. Mirror-like
    // surfaces instead pick the sun up when a reflected ray lands in its disk.
    if (!mirrorLike) {
      let wi = sampleCone(sunDir, cosMax);
      if (dot(n, wi) > 0.0 && !occluded(origin, wi)) {
        let sunSolidAngle = 2.0 * PI * (1.0 - cosMax);
        var c = beta * evalBRDF(n, wo, wi, color, metal, a) * U.sunL.rgb * sunSolidAngle;
        let l = luminance(c);
        if (l > clampMax) { c *= clampMax / l; }
        L += c;
      }
    }

    // Sample the BRDF: pick specular or diffuse lobe.
    let tbn = basis(n);
    let woL = transpose(tbn) * wo;
    let f0 = mix(vec3f(0.04), color, metal);
    let ps = specProb(metal);
    var wi: vec3f;
    if (rand() < ps) {
      let hL = sampleVNDF(woL, a, rand(), rand());
      let wiL = reflect(-woL, hL);
      if (wiL.z <= 0.0) { break; }
      wi = tbn * wiL;
      let F = fresnel(f0, dot(woL, hL));
      beta *= F * smithG1(wiL.z, a) / ps;
    } else {
      let r = sqrt(rand());
      let phi = 2.0 * PI * rand();
      let wiL = vec3f(r * cos(phi), r * sin(phi), sqrt(max(0.0, 1.0 - r * r)));
      wi = tbn * wiL;
      let F = fresnel(f0, dot(n, wo));
      beta *= color * (1.0 - metal) * (1.0 - F) / (1.0 - ps);
    }
    specularBounce = mirrorLike;

    // Russian roulette
    if (depth > 3u) {
      let q = clamp(max(beta.r, max(beta.g, beta.b)), 0.05, 0.95);
      if (rand() > q) { break; }
      beta /= q;
    }

    ro = origin;
    rd = wi;
  }
  return L;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= U.dims.x || gid.y >= U.dims.y) { return; }
  let idx = gid.y * U.dims.x + gid.x;
  rngState = pcg(idx * 1973u + U.dims.z * 9277u + 26699u);

  var sum = vec3f(0.0);
  for (var s = 0u; s < U.dims.w; s++) {
    let jitter = vec2f(rand(), rand());
    let c = radiance(vec2f(gid.xy) + jitter);
    if (all(c == c)) { sum += c; } // drop NaNs
  }
  let sampleAvg = sum / f32(U.dims.w);
  let w = U.misc.x;
  accum[idx] = vec4f(mix(accum[idx].rgb, sampleAvg, w), 1.0);
}

