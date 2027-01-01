// Shared color math. The preview and the export both use the LUT built here, so they match.
// Pure ES module: no DOM, runs in Chrome and node. RGB in and out is display Rec.709, 0..1.
//
// Preview notes: upload buildLUT() as RGB32F/RGB16F, size^3, red = x, green = y, blue = z.
// ffmpeg blends the LUT tetrahedrally, so use LUT_GLSL below (with NEAREST filtering) rather than
// the GPU's own linear blend to get the same pixels as the export.

const KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'warmth', 'tint', 'saturation', 'vibrance', 'fade', 'denoise', 'strength'];
const GAMMA = 2.2;                       // display code <-> linear light
const GREY = Math.pow(0.18, 1 / GAMMA);  // mid-grey, the contrast pivot
const KNEE = 0.55;                       // brighter than this, extra exposure rolls off
const LR = 0.2126, LG = 0.7152, LB = 0.0722;

export const NEUTRAL = Object.freeze({ exposure: 0, contrast: 0, highlights: 0, shadows: 0, warmth: 0, tint: 0, saturation: 0, vibrance: 0, fade: 0, denoise: 0, strength: 100 });

const look = (id, name, why, g) => Object.freeze({ id, name, why, grade: Object.freeze({ ...NEUTRAL, ...g }) });
export const PRESETS = Object.freeze([
  look('natural', 'Natural', 'A gentle lift so faces are easier to see, with true colors.', { exposure: 46, contrast: 10, shadows: 14, highlights: -18, vibrance: 14 }),
  look('bright', 'Bright and clean', 'Opens up dark rooms while keeping lamps and windows under control.', { exposure: 66, contrast: 18, shadows: 18, highlights: -26, vibrance: 16, denoise: 30 }),
  look('warm-night', 'Warm night', 'Golden and cozy, made for restaurants, candles and night drives.', { exposure: 50, contrast: 18, shadows: 8, highlights: -18, warmth: 38, vibrance: 12 }),
  look('cool-crisp', 'Cool and crisp', 'Takes the orange out of indoor lights and adds some punch.', { exposure: 52, contrast: 26, shadows: 12, highlights: -12, warmth: -36, vibrance: 14 }),
  look('soft-film', 'Soft film', 'Softer blacks and calmer colors, like an old home movie.', { exposure: 48, contrast: -4, shadows: 6, highlights: -26, warmth: 10, saturation: -14, fade: 26 }),
  look('rich', 'Rich color', 'Deeper blacks and fuller color for party shots.', { exposure: 58, contrast: 34, shadows: 12, highlights: -10, saturation: 14, vibrance: 26 }),
]);

const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function clean(grade) {
  const g = {};
  for (const k of KEYS) {
    const raw = grade && grade[k], v = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    g[k] = Number.isFinite(v) ? clamp(v, k === 'denoise' || k === 'strength' ? 0 : -100, 100) : NEUTRAL[k];
  }
  return g;
}

/** True when the grade leaves every color exactly as it was (denoise is separate). */
export function isNeutral(grade) {
  const g = clean(grade);
  return g.strength === 0 || KEYS.every(k => k === 'denoise' || k === 'strength' || g[k] === 0);
}

function setup(grade) {
  const c = clean(grade), s = {};
  for (const k of KEYS) s[k] = c[k] / 100;
  // Warmth and tint are gains in linear light, scaled so grey keeps its brightness.
  let r = Math.pow(2, 0.55 * s.warmth + 0.18 * s.tint), g = Math.pow(2, 0.04 * s.warmth - 0.22 * s.tint), b = Math.pow(2, -0.75 * s.warmth + 0.18 * s.tint);
  const y = LR * r + LG * g + LB * b;
  r = Math.pow(r / y, 1 / GAMMA); g = Math.pow(g / y, 1 / GAMMA); b = Math.pow(b / y, 1 / GAMMA);
  // A linear-light gain of 2^stops is a plain multiply of the display code by 2^(stops/gamma).
  const k = Math.pow(2, 3 * s.exposure / GAMMA);
  return {
    gr: r * k, gg: g * k, gb: b * k,
    top: k * Math.max(r, g, b),                 // where pure white lands before the shoulder
    con: Math.pow(2, 0.9 * s.contrast),
    sh: s.shadows * (s.shadows > 0 ? 1.3 : 0.7),
    hi: s.highlights * (s.highlights > 0 ? 0.7 : 1.1), dim: s.highlights < 0 ? -0.1 * s.highlights : 0,
    crush: s.fade < 0 ? -0.6 * s.fade : 0, lift: s.fade > 0 ? 0.16 * s.fade : 0,
    sat: 1 + s.saturation, vib: s.vibrance, mix: s.strength,
  };
}

// One smooth curve that always rises: shoulder, highlights, shadows, contrast, deeper blacks.
function tone(p, x) {
  if (p.top > 1 && x > KNEE) {
    const m = (p.top - KNEE) / (1 - KNEE), t = (x - KNEE) / (p.top - KNEE);
    x = KNEE + (1 - KNEE) * m * t / (1 + (m - 1) * t);
  }
  if (p.hi) x = 1 - (1 - x) * (1 - p.hi * x * x * x) - p.dim * x * x * x * x;
  if (p.sh) { const u = 1 - x; x = x * (1 + p.sh * u * u * u); }
  if (p.con !== 1) {
    if (x < GREY) { const t = x / GREY; x = GREY * t / (t + p.con * (1 - t)); }
    else { const t = (x - GREY) / (1 - GREY); x = GREY + (1 - GREY) * p.con * t / (1 + (p.con - 1) * t); }
  }
  if (p.crush) { const u = 1 - x, u3 = u * u * u; x = x * (1 - p.crush * u3 * u3); }
  return x;
}

// r,g,b: balanced values. tr,tg,tb: the same values through tone(). or,og,ob: the originals.
function finish(p, r, g, b, tr, tg, tb, or, og, ob, out, i) {
  // Scaling all three channels together keeps hue steady (dark skin does not turn orange or red).
  // Bright areas lean towards per-channel, so lamps roll off to white as they do on film.
  let hi = r, th = tr;
  if (g > hi) { hi = g; th = tg; }
  if (b > hi) { hi = b; th = tb; }
  const w = 0.25 + 0.5 * th * th, q = hi > 0 ? (1 - w) * th / hi : 0;
  r = r * q + tr * w; g = g * q + tg * w; b = b * q + tb * w;

  if (p.sat !== 1 || p.vib !== 0) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d > 1e-7) {
      let s = p.sat;
      if (p.vib !== 0) {
        let v = 1 - d / max;                                  // muted colors get more, strong ones less
        if (r === max && g >= b) {                            // orange hues are skin: go easy
          const h = (g - b) / d;
          v *= 1 - 0.7 * smooth(0, 0.3, h) * (1 - smooth(0.6, 1, h));
        }
        s *= 1 + p.vib * 0.9 * v;
      }
      const y = LR * r + LG * g + LB * b;
      if (s > 1) {                                            // ease into the edge of the color range, never clip
        let room = y / (y - min) - 1;
        if (max > y) room = Math.min(room, (1 - y) / (max - y) - 1);
        room = Math.max(room, 0);
        s = 1 + (s - 1) * room / (room + (s - 1));
      }
      r = y + (r - y) * s; g = y + (g - y) * s; b = y + (b - y) * s;
    }
  }
  const l = p.lift, m = p.mix;
  out[i] = clamp(or + (l + (1 - l) * r - or) * m, 0, 1);
  out[i + 1] = clamp(og + (l + (1 - l) * g - og) * m, 0, 1);
  out[i + 2] = clamp(ob + (l + (1 - l) * b - ob) * m, 0, 1);
}

/** Grade one color. */
export function apply(grade, rgb) {
  if (isNeutral(grade)) return [rgb[0], rgb[1], rgb[2]];
  const p = setup(grade), [x, y, z] = rgb.map(v => clamp(v, 0, 1)), out = [0, 0, 0];
  const r = x * p.gr, g = y * p.gg, b = z * p.gb;
  finish(p, r, g, b, tone(p, r), tone(p, g), tone(p, b), x, y, z, out, 0);
  return out;
}

/** size^3 RGB triples, red changing fastest. */
export function buildLUT(grade, size = 33) {
  const out = new Float32Array(size * size * size * 3), n = size - 1, neutral = isNeutral(grade), p = setup(grade);
  const axis = gain => { const v = new Float64Array(size), t = new Float64Array(size); for (let i = 0; i < size; i++) { v[i] = i / n * gain; t[i] = tone(p, v[i]); } return [v, t]; };
  const [rv, rt] = axis(p.gr), [gv, gt] = axis(p.gg), [bv, bt] = axis(p.gb);
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++, i += 3) {
    if (neutral) { out[i] = r / n; out[i + 1] = g / n; out[i + 2] = b / n; }
    else finish(p, rv[r], gv[g], bv[b], rt[r], gt[g], bt[b], r / n, g / n, b / n, out, i);
  }
  return out;
}

/** Look a color up in a LUT exactly as ffmpeg's lut3d=interp=tetrahedral does. */
export function sampleLUT(lut, rgb, size = 33) {
  const n = size - 1, p = rgb.map(v => clamp(v, 0, 1) * n), lo = p.map(Math.floor), f = p.map((v, i) => v - lo[i]);
  const order = [0, 1, 2].sort((a, b) => f[b] - f[a]), at = lo.slice(), out = [0, 0, 0];
  const add = w => { const i = (at[0] + size * (at[1] + size * at[2])) * 3; for (let c = 0; c < 3; c++) out[c] += w * lut[i + c]; };
  let prev = 1;
  for (const a of order) { if (prev > f[a]) add(prev - f[a]); prev = f[a]; if (at[a] < n) at[a]++; }
  if (prev > 0) add(prev);
  return out;
}

/** GLSL ES 3.00: vec3 gradeLUT(sampler3D lut, vec3 rgb), the same blend as the export. */
export const LUT_GLSL = `
vec3 gradeLUT(highp sampler3D lut, highp vec3 rgb) {
  int n = textureSize(lut, 0).x - 1;
  highp vec3 p = clamp(rgb, 0.0, 1.0) * float(n);
  ivec3 a = min(ivec3(p), ivec3(n - 1)), d = a + 1, i, j;
  highp vec3 f = p - vec3(a);
  highp float x, y, z;
  if (f.r > f.g) {
    if (f.g > f.b)      { i = ivec3(d.r, a.g, a.b); j = ivec3(d.r, d.g, a.b); x = f.r; y = f.g; z = f.b; }
    else if (f.r > f.b) { i = ivec3(d.r, a.g, a.b); j = ivec3(d.r, a.g, d.b); x = f.r; y = f.b; z = f.g; }
    else                { i = ivec3(a.r, a.g, d.b); j = ivec3(d.r, a.g, d.b); x = f.b; y = f.r; z = f.g; }
  } else {
    if (f.b > f.g)      { i = ivec3(a.r, a.g, d.b); j = ivec3(a.r, d.g, d.b); x = f.b; y = f.g; z = f.r; }
    else if (f.b > f.r) { i = ivec3(a.r, d.g, a.b); j = ivec3(a.r, d.g, d.b); x = f.g; y = f.b; z = f.r; }
    else                { i = ivec3(a.r, d.g, a.b); j = ivec3(d.r, d.g, a.b); x = f.g; y = f.r; z = f.b; }
  }
  return (1.0 - x) * texelFetch(lut, a, 0).rgb + (x - y) * texelFetch(lut, i, 0).rgb
       + (y - z) * texelFetch(lut, j, 0).rgb + z * texelFetch(lut, d, 0).rgb;
}`;
