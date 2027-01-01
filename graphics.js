// Everything drawn on top of the picture. The live preview and the export run this same code, so they match.
//
//   draw(ctx, W, H, item, t)    t = seconds since the item appeared. Pass real pixel sizes and an untransformed canvas;
//                               it does not clear the canvas, so several items can share one.
//   clock(item, cuts, time)     -> {t, dur} or null: where an item is at a source time, skipping removed footage.
//                               Then draw(ctx, W, H, {...item, dur}, t).
//   picture(item, t)            -> {hold, scale, x, y} or null: what freeze and zoom do to the picture itself.
//   camera([[item, t], ...])    -> the same for everything on at once. Use this one: it settles overlapping zooms and freezes.
//                               hold: keep showing the item's first visible frame. scale (never under 1) grows around x,y (0..1).
//   montageItems(montage)       -> its title, joins and own graphics as items in montage seconds. Draw these over a montage.
//   assets() / use(name, image) / load(base)   call `await load('/kit/')` once in a browser; it fetches the font and film burns.
//   soundDb, speech, musicCurve, curveAt    how loud effects and music are. An item's sound starts when the item appears.
//   box(item, W, H), makeRoom(cues, items, W, H)    moves captions out of the way of titles, tags and labels.
//   TEMPLATES                   what can be made, for the gallery and the planner.
//
// An item is {id, type, start, end, text, params, sound}. x,y are the middle of the graphic, 0..1 of the frame.
// In text, *stars* around a word give it the accent color (word-pop, freeze).

// ---------- timing ----------
const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const ramp = (t, a, len) => clamp((t - a) / Math.max(len, 1e-6));
const lerp = (a, b, k) => a + (b - a) * k;
const EASE = {
  linear: k => k,
  out: k => 1 - Math.pow(1 - k, 4),                       // arrive fast, settle softly
  in: k => k * k * k,
  inout: k => k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2,
  back: k => { const c = 1.9; return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2); },
  bounce: k => k === 0 || k === 1 ? k : Math.pow(2, -9 * k) * Math.sin((k * 9 - .75) * 2 * Math.PI / 3) + 1,
};
function random(seed) {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9 | 0; let x = h; x = Math.imul(x ^ (x >>> 13), 3266489909); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
}

// ---------- drawing helpers ----------
const FONTS = {
  sans: (s, w = 700) => `${w} ${s}px "Avenir Next", "Helvetica Neue", sans-serif`,
  tight: (s, w = 800) => `${w} ${s}px "Avenir Next Condensed", "Avenir Next", sans-serif`,
  serif: (s, w = 400) => `${w} ${s}px Baskerville, "Times New Roman", serif`,
  gold: (s, w = 600) => `${w} ${s}px Cinzel, Baskerville, serif`,
  hand: (s, w = 700) => `${w} ${s}px "Bradley Hand", Noteworthy, cursive`,
  script: (s, w = 700) => `${w} ${s}px "Snell Roundhand", cursive`,
  mono: (s, w = 700) => `${w} ${s}px Menlo, monospace`,
  emoji: s => `${s}px "Apple Color Emoji"`,
};
const INK = '#14151a', PARTY = ['#ffcf4a', '#ff6b6b', '#5cc8ff', '#7ee0a1', '#c79bff', '#ffffff'];
/** A drawing surface to work on. Older Safari has no OffscreenCanvas. */
function surface(w, h) {
  if (typeof OffscreenCanvas === 'function') { const g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true }); if (g) return g; }
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c.getContext('2d', { willReadFrequently: true });
}
const boards = new Map(), images = new Map();
function board(name, W, H) {
  const key = name + W + 'x' + H;
  let c = boards.get(key);
  if (!c) { if (boards.size > 24) boards.clear(); c = surface(Math.max(1, Math.ceil(W)), Math.max(1, Math.ceil(H))); boards.set(key, c); }
  c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.shadowColor = 'transparent';
  c.clearRect(0, 0, c.canvas.width, c.canvas.height);
  return c;
}
function hex(color, alpha = 1) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(color).trim());
  if (!m) return `rgba(255,255,255,${alpha})`;
  const h = m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1], n = parseInt(h, 16);
  return `rgba(${n >> 16},${n >> 8 & 255},${n & 255},${alpha})`;
}
function light(color) { const m = hex(color).match(/\d+/g).map(Number); return (m[0] * .3 + m[1] * .59 + m[2] * .11) > 150; }
function shade(color, k) { const m = hex(color).match(/\d+/g).map(Number), to = k > 0 ? 255 : 0; return `rgb(${m.slice(0, 3).map(v => Math.round(lerp(v, to, Math.abs(k)))).join()})`; }
function shadow(ctx, color, blur, y = 0, x = 0) { ctx.shadowColor = color; ctx.shadowBlur = blur; ctx.shadowOffsetX = x; ctx.shadowOffsetY = y; }
const plain = ctx => shadow(ctx, 'transparent', 0);
function around(ctx, x, y, scale, turn, body) { ctx.save(); ctx.translate(x, y); if (turn) ctx.rotate(turn); ctx.scale(scale, scale); body(); ctx.restore(); }
function pill(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2)); ctx.beginPath();
  if (ctx.roundRect) return ctx.roundRect(x, y, w, h, r);
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
const bare = s => s.replace(/\*/g, '');
/** Break text into lines, shrinking it until it fits. */
const RTL = /[\u0590-\u08ff]/;   // Urdu: the first word goes on the right
const BODY = 43.5, TITLE = 58;      // smallest readable sizes, for a frame whose short side is 1080
const marks = t => typeof Intl !== 'undefined' && Intl.Segmenter ? [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(t)].map(x => x.segment) : [...t];
const fitted = new Map();
/** Fit text into lines. It shrinks to `least` first; then it gets more lines (up to `wide` across and `high` in total),
 *  a word too long for a line is split, and only text that still doesn't fit ends in an ellipsis. */
function block(ctx, text, font, size, maxW, maxLines = 2, lead = 1.08, { least = 0, high = Infinity, wide = maxW } = {}) {
  const key = [text, font(size), maxW, maxLines, lead, least, high, wide, ctx.letterSpacing].join('|'); let b = fitted.get(key);
  if (!b) { if (fitted.size > 300) fitted.clear(); fitted.set(key, b = fit(ctx, text, font, size, maxW, maxLines, lead, least, high, wide)); }
  ctx.font = font(b.size); return b;
}
function fit(ctx, text, font, start, maxW, maxLines, lead, least, high, wide) {
  const words = String(text).replace(/\s+/g, ' ').trim().split(' '), floor = Math.min(start, least), measure = l => ctx.measureText(bare(l)).width;
  const wrap = (words, max) => { const lines = []; let line = ''; for (const w of words) { const next = line ? line + ' ' + w : w; if (line && measure(next) > max) { lines.push(line); line = w; } else line = next; } lines.push(line); return lines; };
  const done = (lines, size, long) => { if (long) lines = lines.map(l => RTL.test(l) ? '\u200f' + l + '\u200f' : l);   // keeps emoji at the ends of Urdu lines on the right side
    const widths = lines.map(measure); return { lines, widths, size, long, w: Math.max(...widths), h: lines.length * size * lead, lead: size * lead }; };
  for (let size = start; size >= floor; size *= .94) {
    ctx.font = font(size); const lines = wrap(words, maxW); let best = Math.max(...lines.map(measure));
    if (lines.length > maxLines || best > maxW) continue;
    // two lines read better when they are about the same length
    if (lines.length === 2) for (let i = 1; i < words.length; i++) { const a = words.slice(0, i).join(' '), b = words.slice(i).join(' '), m = Math.max(measure(a), measure(b)); if (m < best - 1) { best = m; lines[0] = a; lines[1] = b; } }
    return done(lines, size, false);
  }
  ctx.font = font(floor); const huge = new Set(words.filter(w => measure(w) > wide));
  // a word that can't fit even at the smallest size is cut into pieces; each piece fills a line
  const split = () => words.flatMap(w => { if (!huge.has(w)) return [w]; const star = w.includes('*') ? '*' : '', out = []; let part = ''; for (const m of marks(bare(w))) { if (part && measure(part + m) > wide) { out.push(star + part + star); part = m; } else part += m; } return [...out, star + part + star]; });
  for (let n = maxLines + 1; n * floor * lead <= high && n < 60; n++) for (let size = start; size >= floor; size *= .94) {
    if (n * size * lead > high) continue;
    ctx.font = font(size); const parts = split(); let lines = wrap(parts, wide); if (lines.length > n) continue;
    if (!huge.size) for (let max = wide * .96; max > wide * .5; max *= .96) { const even = wrap(parts, max); if (even.length > lines.length || even.some(l => measure(l) > max)) break; lines = even; }
    return done(lines, size, true);
  }
  ctx.font = font(floor); const lines = wrap(split(), wide).slice(0, Math.max(1, Math.floor(high / (floor * lead)))), last = marks(lines.pop()), end = '…';
  while (last.length > 1 && measure(last.join('').trimEnd() + end) > wide) last.pop();
  return done([...lines, last.join('').trimEnd() + end], floor, true);
}
/** Middle of a w by h box near x,y that stays inside the safe margins. */
function settle(c, w, h, x = c.p.x, y = c.p.y) {
  const mx = c.W * .05, my = c.H * .05;
  return [w > c.W - 2 * mx ? c.W / 2 : clamp(x * c.W, mx + w / 2, c.W - mx - w / 2), h > c.H - 2 * my ? c.H / 2 : clamp(y * c.H, my + h / 2, c.H - my - h / 2)];
}
let taken = null;    // where the last graphic with words was placed, for box()
function spot(c, w, h, x, y) { const at = settle(c, w, h, x, y); taken = { x: (at[0] - w / 2) / c.W, y: (at[1] - h / 2) / c.H, w: w / c.W, h: h / c.H }; return at; }
/** Soft dark cloud, so text reads on a bright wall without a hard box. */
function cloud(ctx, x, y, w, h, alpha) {
  ctx.save(); ctx.translate(x, y); ctx.scale(w, h);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  for (let i = 0; i <= 8; i++) g.addColorStop(i / 8, `rgba(8,10,14,${alpha * Math.pow(Math.cos(i / 8 * Math.PI / 2), 1.6)})`);
  ctx.fillStyle = g; ctx.fillRect(-1, -1, 2, 2); ctx.restore();
}
function goldFill(ctx, top, h) {
  const g = ctx.createLinearGradient(0, top, h * .12, top + h);
  for (const [a, c] of [[0, '#fff4d8'], [.24, '#fff0cc'], [.4, '#e6cb95'], [.51, '#a98452'], [.58, '#f7e6bd'], [.74, '#c9a468'], [.9, '#f3dcaa'], [1, '#d9b878']]) g.addColorStop(a, c);
  return g;
}
/** Raised gold letters, like the title in their intro. */
function goldText(ctx, text, x, y, size) {
  const d = Math.max(1, size * .035);
  ctx.save(); ctx.lineJoin = 'round';
  shadow(ctx, 'rgba(0,0,0,.7)', size * .16, size * .06);
  ctx.fillStyle = '#4a2f12'; ctx.fillText(text, x + d, y + d); plain(ctx);
  for (let i = 5; i > 0; i--) { ctx.fillStyle = i > 3 ? '#4f3214' : '#7d5526'; ctx.fillText(text, x + d * i / 5, y + d * i / 5); }
  ctx.fillStyle = goldFill(ctx, y - size * .74, size * .8); ctx.fillText(text, x, y);
  ctx.lineWidth = Math.max(.6, size * .009); ctx.strokeStyle = 'rgba(255,248,226,.6)'; ctx.strokeText(text, x, y);
  ctx.restore();
}
/** Bold letters with a dark edge, readable on anything. */
function edged(ctx, text, x, y, size, color) {
  ctx.save(); ctx.lineJoin = 'round'; ctx.miterLimit = 2;
  const dark = light(color);
  shadow(ctx, 'rgba(0,0,0,.45)', size * .18, size * .07);
  ctx.lineWidth = size * .17; ctx.strokeStyle = dark ? INK : '#ffffff'; ctx.strokeText(text, x, y); plain(ctx);
  ctx.fillStyle = color; ctx.fillText(text, x, y); ctx.restore();
}
function heart(ctx, s) { ctx.beginPath(); ctx.moveTo(0, s * .42); ctx.bezierCurveTo(-s * .62, 0, -s * .5, -s * .48, -s * .22, -s * .44); ctx.bezierCurveTo(-s * .08, -s * .42, 0, -s * .3, 0, -s * .2); ctx.bezierCurveTo(0, -s * .3, s * .08, -s * .42, s * .22, -s * .44); ctx.bezierCurveTo(s * .5, -s * .48, s * .62, 0, 0, s * .42); ctx.closePath(); }
function star(ctx, s, thin = .13) { ctx.beginPath(); for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2, b = a + Math.PI / 4; ctx[i ? 'lineTo' : 'moveTo'](Math.sin(a) * s, -Math.cos(a) * s); ctx.quadraticCurveTo(Math.sin(b) * s * thin * .6, -Math.cos(b) * s * thin * .6, Math.sin(a + Math.PI / 2) * s, -Math.cos(a + Math.PI / 2) * s); } ctx.closePath(); }
/** Draw the first k (0..1) of a wobbly line through points. */
function inkLine(ctx, pts, k, width, color) {
  if (k <= 0) return;
  const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1])), all = seg.reduce((a, b) => a + b, 0); let left = all * k;
  ctx.beginPath(); ctx.moveTo(...pts[0]);
  for (let i = 0; i < seg.length && left > 0; i++) { const f = Math.min(1, left / seg[i]); ctx.lineTo(lerp(pts[i][0], pts[i + 1][0], f), lerp(pts[i][1], pts[i + 1][1], f)); left -= seg[i]; }
  ctx.lineCap = ctx.lineJoin = 'round';
  shadow(ctx, 'rgba(0,0,0,.55)', width * 1.4, width * .3); ctx.lineWidth = width; ctx.strokeStyle = color; ctx.stroke(); plain(ctx);
}
const wobble = (seed, n, amp) => { const r = random(seed); return Array.from({ length: n }, () => [(r() - .5) * amp, (r() - .5) * amp]); };
/** Shared in and out: a runs 0..1 on the way in, z 0..1 on the way out. Short items move faster. */
function life(c, inn = .45, out = .3) { const f = Math.min(1, c.dur / (inn + out + .5)); return { a: ramp(c.t, 0, inn * f), z: EASE.in(ramp(c.t, c.dur - out * f, out * f)), f }; }

// ---------- templates ----------
const num = (label, def, min, max) => ({ label, type: 'number', default: def, min, max });
const col = (label, def) => ({ label, type: 'color', default: def });
const pick = (label, def, options) => ({ label, type: 'choice', default: def, options });
const words = (label, def = '') => ({ label, type: 'text', default: def });
const XY = (x, y) => ({ x: num('Across', x, 0, 1), y: num('Down', y, 0, 1) });
const SIZE = num('Size', 1, .4, 2.5);

export const TEMPLATES = {};
const DRAW = {}, STILL = {};
function add(name, label, group, length, text, params, sound, fn, still) { TEMPLATES[name] = { label, group, length, text, params, sound }; DRAW[name] = fn; if (still) STILL[name] = still; }

add('word-pop', 'Big word pop', 'Words', 2, 'LET\'S *GO*', { ...XY(.5, .82), size: SIZE, color: col('Color', '#ffffff'), accent: col('Accent', '#ffd23f'), style: pick('Style', 'edge', ['edge', 'soft', 'block']) }, 'sfx/pop-1.wav', c => {
  const { ctx, p, t } = c, b = block(ctx, c.text, s => FONTS.sans(s, 900), 132 * c.u * p.size, c.W * .86, 2, 1.12, { least: TITLE * c.u, high: c.H * .88 }), [cx, cy] = spot(c, b.w, b.h), { z, f } = life(c, .5, .22);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.font = FONTS.sans(b.size, 900);
  let n = 0; const beat = Math.min(.075, c.dur * .45 / c.text.split(/\s+/).length);   // long text still finishes arriving in time
  if (p.style === 'soft') cloud(ctx, cx, cy, b.w * .75, b.h * 1.1, .5 * ramp(t, 0, .25) * (1 - z));
  b.lines.forEach((line, i) => {
    let x = cx - b.widths[i] / 2; const y = cy - b.h / 2 + b.lead * i + b.size * .87, gap = ctx.measureText(' ').width;
    for (const raw of line.split(' ')) {
      const w = bare(raw), wide = ctx.measureText(w).width, at = RTL.test(line) ? 2 * cx - x - wide : x, k = ramp(t, n * beat * f, .42 * f), color = raw.includes('*') ? p.accent : p.color;
      if (k > 0) {
        ctx.save(); ctx.globalAlpha = clamp(k * 5) * (1 - z);
        around(ctx, at + wide / 2, y - b.size * .35, lerp(.45, 1, EASE.back(k)) * (1 - z * .12), (1 - EASE.out(k)) * (n % 2 ? .07 : -.07), () => {
          if (p.style === 'block') { ctx.fillStyle = raw.includes('*') ? p.accent : INK; pill(ctx, -wide / 2 - gap * .42, -b.size * .53, wide + gap * .84, b.size * 1.06, b.size * .16); shadow(ctx, 'rgba(0,0,0,.35)', b.size * .15, b.size * .05); ctx.fill(); plain(ctx); ctx.fillStyle = raw.includes('*') ? (light(p.accent) ? INK : '#fff') : p.color; ctx.fillText(w, -wide / 2, b.size * .35); }
          else if (p.style === 'soft') { shadow(ctx, 'rgba(0,0,0,.6)', b.size * .14, b.size * .03); ctx.fillStyle = color; ctx.fillText(w, -wide / 2, b.size * .35); }
          else edged(ctx, w, -wide / 2, b.size * .35, b.size, color);
        }); ctx.restore();
      }
      x += wide + gap; n++;
    }
  });
});

add('drama-title', 'Drama title', 'Titles', 5, 'Ishq-e-Be-Sabab', { sub: words('Line under it', 'Starring you'), urdu: words('Urdu line on top'), ...XY(.5, .77), size: SIZE }, 'sfx/impact-2.wav', c => {
  const { ctx, p, t, W, H, u } = c, b = block(ctx, c.text.toUpperCase(), s => FONTS.gold(s, 600), 104 * u * p.size, W * .84, 2, 1.3, { least: TITLE * u, high: H * .87 - ((p.sub ? 72 : 0) + (p.urdu ? 118 : 0)) * u * p.size }), z = EASE.inout(ramp(t, c.dur - .6, .6)), f = Math.min(1, c.dur / 3.4);
  const sub = p.sub ? 34 * u * p.size : 0, urdu = p.urdu ? 62 * u * p.size : 0, high = b.h + (sub ? sub * 2.1 : 0) + urdu * 1.9, wide = Math.max(b.w, 200 * u), [cx, cy] = spot(c, wide, high);
  cloud(ctx, cx, cy, wide * .82, high * 1.15, .6 * EASE.inout(ramp(t, 0, .8 * f)) * (1 - z));
  const o = board('title', W, H); o.textAlign = 'center'; o.textBaseline = 'alphabetic';
  let y = cy - high / 2;
  if (urdu) { o.font = `700 ${urdu}px "Noto Nastaliq Urdu", "Geeza Pro"`; o.direction = 'rtl'; goldText(o, p.urdu, cx, y + urdu * 1.05, urdu); o.direction = 'ltr'; y += urdu * 1.9; }
  o.font = FONTS.gold(b.size, 600);
  o.save(); o.translate(0, y); o.scale(1, 1.16);
  b.lines.forEach((l, i) => goldText(o, l, cx, (b.lead * i + b.size * .92) / 1.16 * 1.02, b.size)); o.restore();
  // a glint that crosses the letters once
  const g = EASE.inout(ramp(t, 1.15 * f, 1.1 * f)), gx = cx - wide * .75 + wide * 1.5 * g;
  if (g > 0 && g < 1) { o.globalCompositeOperation = 'source-atop'; const s = o.createLinearGradient(gx - b.size * .8, 0, gx + b.size * .8, b.size * .5); s.addColorStop(0, 'rgba(255,255,255,0)'); s.addColorStop(.5, 'rgba(255,253,240,.75)'); s.addColorStop(1, 'rgba(255,255,255,0)'); o.fillStyle = s; o.fillRect(0, y - b.size * .2, W, b.h + b.size * .3); }
  // letters appear from left to right behind a soft edge
  const k = EASE.inout(ramp(t, .05, 1.2 * f)), m0 = cx - wide * .58, edge = wide * .22, m = m0 + (wide * 1.16 + edge) * k;
  o.globalCompositeOperation = 'destination-in'; const m1 = o.createLinearGradient(m - edge, 0, m, 0); m1.addColorStop(0, '#000'); m1.addColorStop(1, 'transparent'); o.fillStyle = m1; o.fillRect(0, 0, W, H);
  ctx.save(); ctx.globalAlpha = 1 - z; const s = 1 + .025 * clamp(t / c.dur); ctx.translate(cx, cy); ctx.scale(s, s); ctx.translate(-cx, -cy); ctx.drawImage(o.canvas, 0, 0);
  if (sub) {
    const e = EASE.out(ramp(t, .85 * f, .8 * f)), sy = y + b.h + sub * 1.25;
    ctx.globalAlpha = e * (1 - z); ctx.font = FONTS.serif(sub, 600); ctx.textAlign = 'center'; ctx.letterSpacing = sub * .05 + 'px';
    const text = p.sub.toUpperCase(), sw = Math.min(ctx.measureText(text).width, W * .7), arm = 90 * u * p.size * e;
    shadow(ctx, 'rgba(0,0,0,.75)', sub * .3, sub * .06); ctx.fillStyle = '#fbeab8'; ctx.fillText(text, cx, sy + (1 - e) * sub * .4, W * .7); ctx.letterSpacing = '0px';
    for (const d of [-1, 1]) { const a = cx + d * (sw / 2 + sub * .7), line = ctx.createLinearGradient(a, 0, a + d * arm, 0); line.addColorStop(0, '#e6cb95'); line.addColorStop(1, 'rgba(230,203,149,0)'); ctx.fillStyle = line; ctx.fillRect(Math.min(a, a + d * arm), sy - sub * .34, arm, Math.max(1, 2.2 * u)); }
    plain(ctx);
  }
  ctx.restore();
});

add('chapter', 'Chapter title', 'Titles', 3.5, 'The birthday dinner', { kicker: words('Small line above'), ...XY(.3, .72), size: SIZE, color: col('Color', '#ffffff'), accent: col('Accent', '#ffcf4a') }, 'sfx/whoosh_soft.wav', c => {
  const { ctx, p, t, u } = c, { z, f } = life(c, .9, .35), b = block(ctx, c.text, s => FONTS.sans(s, 700), 84 * u * p.size, c.W * .6, 2, 1.12, { least: TITLE * u, high: c.H * .88 - 48 * u * p.size, wide: Math.max(c.W * .6, 810 * u) }), ks = p.kicker ? 27 * u * p.size : 0;
  const bar = 7 * u * p.size, pad = 30 * u * p.size, w = b.w + pad + bar, h = b.h + ks * 1.75, [cx, cy] = spot(c, w, h), x = cx - w / 2, y = cy - h / 2;
  cloud(ctx, cx, cy, w * .85, h * 1.35, .58 * EASE.out(ramp(t, 0, .5 * f)) * (1 - z));
  ctx.save(); ctx.globalAlpha = 1 - z; ctx.translate(-z * 26 * u, 0); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  const g = EASE.out(ramp(t, 0, .55 * f)); ctx.fillStyle = p.accent; pill(ctx, x, y + h * (1 - g) / 2, bar, h * g, bar / 2); ctx.fill();
  const rise = (text, yy, size, at, color) => { const k = EASE.out(ramp(t, at * f, .6 * f)); if (k <= 0) return; ctx.save(); ctx.beginPath(); ctx.rect(x + bar + pad * .6, yy - size * 1.05, c.W, size * 1.4); ctx.clip(); ctx.globalAlpha *= clamp(k * 1.6); shadow(ctx, 'rgba(0,0,0,.5)', size * .14, size * .03); ctx.fillStyle = color; ctx.fillText(text, x + bar + pad, yy + (1 - k) * size * 1.1); ctx.restore(); };
  if (ks) { ctx.font = FONTS.sans(ks, 700); ctx.letterSpacing = ks * .14 + 'px'; rise(p.kicker.toUpperCase(), y + ks * .95, ks, .16, p.accent); ctx.letterSpacing = '0px'; }
  ctx.font = FONTS.sans(b.size, 700); b.lines.forEach((l, i) => rise(l, y + ks * 1.75 + b.lead * i + b.size * .84, b.size, .24 + i * .09, p.color));
  ctx.restore();
});

add('lower-third', 'Name tag', 'Titles', 4, 'Your name', { sub: words('Second line'), ...XY(.2, .74), size: SIZE, accent: col('Accent', '#ffcf4a'), theme: pick('Panel', 'dark', ['dark', 'light']) }, 'sfx/swish-1.wav', c => {
  const { ctx, p, t, u } = c, { z, f } = life(c, .7, .32), b = block(ctx, c.text, s => FONTS.sans(s, 700), 66 * u * p.size, c.W * .5, 2, 1.08, { least: BODY * u, high: c.H * .88 - 100 * u * p.size, wide: Math.max(c.W * .5, 810 * u) }), ss = 34 * u * p.size; ctx.font = FONTS.sans(ss, 500);
  const sw = p.sub ? Math.min(ctx.measureText(p.sub).width, c.W * .5) : 0, pad = 30 * u * p.size, tab = 9 * u * p.size, w = Math.max(b.w, sw) + pad * 2 + tab, high = b.size * 1.1 + b.lead * (b.lines.length - 1), h = high + (sw ? ss * 1.5 : 0) + pad * 1.15, [cx, cy] = spot(c, w, h), x = cx - w / 2, y = cy - h / 2;
  const k = EASE.out(ramp(t, 0, .55 * f)), open = k * (1 - z); if (open <= 0) return;
  ctx.save(); pill(ctx, x, y, Math.max(tab, w * open), h, 14 * u * p.size); shadow(ctx, 'rgba(0,0,0,.35)', 26 * u, 8 * u); ctx.fillStyle = p.theme === 'light' ? 'rgba(250,249,246,.96)' : 'rgba(18,19,24,.88)'; ctx.fill(); plain(ctx); ctx.clip();
  ctx.fillStyle = p.accent; ctx.fillRect(x, y, tab, h);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  const say = (text, size, w8, yy, at, color) => { const e = EASE.out(ramp(t, at * f, .5 * f)); ctx.globalAlpha = e; ctx.font = FONTS.sans(size, w8); ctx.fillStyle = color; ctx.fillText(text, x + tab + pad + (1 - e) * -34 * u, yy, Math.max(c.W * .5, b.w + 1)); };
  b.lines.forEach((l, i) => say(l, b.size, 700, y + pad * .5 + b.size * .92 + b.lead * i, .16 + i * .06, p.theme === 'light' ? INK : '#ffffff')); if (sw) say(p.sub, ss, 500, y + pad * .5 + high + ss * 1.08, .24, p.theme === 'light' ? 'rgba(20,21,26,.72)' : 'rgba(255,255,255,.78)');
  ctx.restore();
});

add('place', 'Place tag', 'Titles', 3.5, 'Boston, MA', { ...XY(.16, .12), size: SIZE, accent: col('Pin', '#ff5a5f') }, 'sfx/pop-2.wav', c => {
  const { ctx, p, t, u } = c, { z, f } = life(c, .7, .3), b = block(ctx, c.text, s => FONTS.sans(s, 700), 44 * u * p.size, c.W * .6, 1, 1.2, { least: BODY * u, high: c.H * .85, wide: Math.max(c.W * .6, 810 * u) }), one = b.size * 1.85, more = b.lead * (b.lines.length - 1), h = one + more, r = one * .5, w = b.w + one * 1.5, [cx, cy] = spot(c, w, h), x = cx - w / 2;
  const drop = ramp(t, 0, .5 * f), k = EASE.out(ramp(t, .22 * f, .5 * f)), open = lerp(one, w, k) * (1 - z * .06);
  ctx.save(); ctx.globalAlpha = clamp(t * 12) * (1 - z);
  if (k > 0) { pill(ctx, x, cy - h / 2, open, h, r); shadow(ctx, 'rgba(0,0,0,.3)', 22 * u, 6 * u); ctx.fillStyle = 'rgba(18,19,24,.84)'; ctx.fill(); plain(ctx); ctx.save(); ctx.clip(); ctx.font = FONTS.sans(b.size, 700); ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff'; ctx.globalAlpha *= clamp(k * 1.5 - .3); b.lines.forEach((l, i) => ctx.fillText(l, x + one * .98 - (1 - k) * 20 * u, cy - more / 2 + b.lead * i + b.size * .05)); ctx.restore(); }
  const py = cy - more / 2 - (1 - EASE.bounce(drop)) * one * 1.1, s = one * .3; ctx.translate(x + one * .55, py + s * .95); ctx.beginPath(); ctx.moveTo(0, 0); ctx.bezierCurveTo(-s * .2, -s * .5, -s * .78, -s * .85, -s * .78, -s * 1.35); ctx.arc(0, -s * 1.35, s * .78, Math.PI, 0); ctx.bezierCurveTo(s * .78, -s * .85, s * .2, -s * .5, 0, 0); shadow(ctx, 'rgba(0,0,0,.35)', 8 * u, 2 * u); ctx.fillStyle = p.accent; ctx.fill(); plain(ctx); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, -s * 1.33, s * .3, 0, 7); ctx.fill(); ctx.restore();
});

add('date', 'Date stamp', 'Titles', 4, 'DEC 29 2026', { ...XY(.84, .9), size: SIZE, color: col('Color', '#ff9a3c'), style: pick('Style', 'film', ['film', 'clean']) }, null, c => {
  const { ctx, p, t, u } = c, film = p.style === 'film', size = (film ? 42 : 40) * u * p.size, z = ramp(t, c.dur - .25, .25), text = c.text; ctx.font = film ? FONTS.mono(size, 700) : FONTS.sans(size, 600); ctx.letterSpacing = size * (film ? .02 : .08) + 'px';
  const b = ctx.measureText(text).width <= c.W * .9 ? { lines: [text], w: ctx.measureText(text).width } : block(ctx, text, s => film ? FONTS.mono(s, 700) : FONTS.sans(s, 600), size, c.W * .88, 1, 1.2, { least: BODY * u, high: c.H * .88 }), w = b.w, row = size * 1.2, [cx, mid] = spot(c, w, row * b.lines.length), cy = mid - row * (b.lines.length - 1) / 2; ctx.save(); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  if (film) { // typed on a character at a time, with the glow old cameras burned in
    let n = Math.ceil(ramp(t, .1, Math.min(.7, c.dur * .3)) * b.lines.join('').length); ctx.globalAlpha = 1 - z; b.lines.forEach((l, i) => { const show = l.slice(0, Math.max(0, n)), y = cy + row * i; n -= l.length; shadow(ctx, 'rgba(0,0,0,.6)', size * .12, size * .04); ctx.fillStyle = shade(p.color, -.25); ctx.fillText(show, cx - w / 2, y);
      shadow(ctx, hex(p.color, .9), size * .42); ctx.fillStyle = shade(p.color, .28); ctx.fillText(show, cx - w / 2, y); });
  } else { const k = EASE.out(ramp(t, 0, .5)); ctx.globalAlpha = k * (1 - z); shadow(ctx, 'rgba(0,0,0,.65)', size * .3, size * .05); ctx.fillStyle = p.color; b.lines.forEach((l, i) => ctx.fillText(l, cx - w / 2, cy + row * i + (1 - k) * size * .4)); }
  ctx.letterSpacing = '0px'; ctx.restore();
}, (c, z) => c.p.style === 'film' && c.t > .9 && c.t < c.dur - .3 ? 'on' : null);

add('count-up', 'Count-up number', 'Words', 3, 'years old', { from: num('From', 0, -1e6, 1e6), to: num('To', 27, -1e6, 1e6), before: words('Before the number'), after: words('After the number'), ...XY(.5, .74), size: SIZE, style: pick('Style', 'gold', ['gold', 'bold']), color: col('Color', '#ffffff') }, 'sfx/riser-2.wav', c => {
  const { ctx, p, t, u } = c, { a, z, f } = life(c, .35, .3), run = Math.min(1.25, c.dur * .45), k = EASE.out(ramp(t, .08, run)), whole = Number.isInteger(p.from) && Number.isInteger(p.to), v = lerp(p.from, p.to, t > run ? 1 : k);
  const fmt = n => p.before + (whole ? Math.round(n) : n.toFixed(1)).toLocaleString('en-US') + p.after, text = fmt(v), gold = p.style === 'gold', font = s => gold ? FONTS.gold(s, 700) : FONTS.sans(s, 900);
  let size = 250 * u * p.size; ctx.font = font(size); const full = Math.max(ctx.measureText(fmt(p.to)).width, 1); if (full > c.W * .85) { size *= c.W * .85 / full; } ctx.font = font(size);
  const w = ctx.measureText(fmt(p.to)).width, ls = c.text ? 44 * u * p.size : 0; ctx.font = FONTS.sans(ls, 700); const label = !ls || ctx.measureText(c.text).width <= c.W * .85 ? { lines: [c.text], w: 0 } : block(ctx, c.text, s => FONTS.sans(s, 700), ls, c.W * .85, 1, 1.15, { least: BODY * u, high: c.H * .87 - size }); ctx.font = font(size);
  const h = size * .95 + ls * 1.5 + ls * 1.15 * (label.lines.length - 1), [cx, cy] = spot(c, Math.max(w, label.w), h), y = cy - h / 2 + size * .8, land = ramp(t, run, .4);
  const s = lerp(.8, 1, EASE.out(a)) * (1 + .1 * Math.sin(Math.PI * clamp(land * 1.6)) * (land < 1 ? 1 : 0));
  cloud(ctx, cx, cy, Math.max(w, 260 * u) * .85, h * .95, .5 * EASE.out(a) * (1 - z));
  ctx.save(); ctx.globalAlpha = clamp(a * 2) * (1 - z); ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  if (land > 0 && land < 1) { const r = random('ring' + c.seed); for (let i = 0; i < 14; i++) { const g = i / 14 * 6.283 + r() * .4, d = lerp(.42, .62 + r() * .3, EASE.out(land)) * Math.max(w, h); around(ctx, cx + Math.cos(g) * d, y - size * .36 + Math.sin(g) * d * .62, 1, 0, () => { ctx.globalAlpha = (1 - land) * (1 - z); star(ctx, (12 + r() * 16) * u); ctx.fillStyle = '#fff3cf'; ctx.fill(); }); } ctx.globalAlpha = 1 - z; }
  around(ctx, cx, y - size * .36, s, 0, () => gold ? goldText(ctx, text, 0, size * .36, size) : edged(ctx, text, 0, size * .36, size, p.color));
  if (ls) { const e = EASE.out(ramp(t, run * .7, .5)); ctx.globalAlpha = e * (1 - z); ctx.font = FONTS.sans(ls, 700); shadow(ctx, 'rgba(0,0,0,.7)', ls * .3, ls * .05); ctx.fillStyle = gold ? '#fbeab8' : '#fff'; label.lines.forEach((l, i) => ctx.fillText(l, cx, y + ls * 1.45 + ls * 1.15 * i + (1 - e) * ls * .5)); }
  ctx.restore();
});

add('confetti', 'Confetti', 'Party', 4, null, { amount: num('How much', 1, .2, 2.5), from: pick('Comes from', 'corners', ['corners', 'top']), color: pick('Colors', 'party', ['party', 'gold', 'pastel']) }, 'sfx/pop-3.wav', c => {
  const { ctx, W, H, u, p, t } = c, r = random(c.seed), n = Math.round(190 * p.amount), cols = { party: PARTY, gold: ['#ffe9a8', '#e8b84a', '#c9973a', '#fff6dc', '#f3d27a'], pastel: ['#ffd1dc', '#c9e4ff', '#d8f5d0', '#fff0c2', '#e5d4ff'] }[p.color], fade = 1 - ramp(t, c.dur - .5, .5);
  ctx.save();
  for (let i = 0; i < n; i++) {
    const side = i % 2 ? 1 : 0, late = p.from === 'top' ? r() * c.dur * .55 : r() * .22, q = t - late, speed = r(), ang = (.92 + r() * .5), drag = 1.5 + r() * 1.1, size = (14 + r() * 17) * u, hue = cols[Math.floor(r() * cols.length)], spin = 5 + r() * 9, ph = r() * 6.28, sway = (12 + r() * 26) * u, x0 = r(), kind = r(), fall = (190 + r() * 170) * u;
    if (q <= 0) continue;
    let x, y;
    if (p.from === 'top') { x = x0 * W + Math.sin(q * 2 + ph) * sway; y = -30 * u + fall * q * 1.15; }
    else { const v = (1500 + speed * 2100) * u, g = (1 - Math.exp(-drag * q)) / drag; x = (side ? W + 10 * u : -10 * u) + (side ? -1 : 1) * Math.cos(ang) * v * g * (W / H > 1 ? 1.25 : .6) + Math.sin(q * 2.4 + ph) * sway * clamp(q); y = H * .98 - Math.sin(ang) * v * g + fall * Math.max(0, q - .35) * (1 - Math.exp(-q)); }
    if (y > H + 30 * u || y < -60 * u) continue;
    const flip = Math.cos(q * spin + ph); ctx.save(); ctx.translate(x, y); ctx.rotate(ph + q * spin * .35); ctx.scale(1, Math.abs(flip) * .9 + .1); ctx.globalAlpha = fade; ctx.fillStyle = flip > 0 ? hue : shade(hue, -.28);
    if (kind < .62) ctx.fillRect(-size / 2, -size * .32, size, size * .64); else if (kind < .85) { ctx.beginPath(); ctx.arc(0, 0, size * .4, 0, 7); ctx.fill(); } else { ctx.lineWidth = size * .24; ctx.strokeStyle = ctx.fillStyle; ctx.lineCap = 'round'; ctx.beginPath(); for (let j = 0; j <= 8; j++) ctx.lineTo((j / 8 - .5) * size * 2.4, Math.sin(j * 1.5 + q * 6) * size * .34); ctx.stroke(); }
    ctx.restore();
  }
  ctx.restore();
});

add('hearts', 'Floating hearts', 'Party', 4, null, { amount: num('How many', 1, .2, 2.5), color: col('Color', '#ff4d6d'), where: pick('Where', 'sides', ['sides', 'everywhere', 'left', 'right']), size: SIZE }, 'sfx/chime.wav', c => {
  const { ctx, W, H, u, p, t } = c, r = random(c.seed), n = Math.round(22 * p.amount); ctx.save();
  for (let i = 0; i < n; i++) {
    const at = (i < 5 ? i * .06 : r() * Math.max(.2, c.dur - 1.7)), long = 1.9 + r() * 1.1, q = (t - at) / long, a = r(), s = (34 + r() * r() * 88) * u * p.size, ph = r() * 6.28, tone = (r() - .5) * .3, side = p.where === 'left' ? 0 : p.where === 'right' ? 1 : i % 2;
    if (q <= 0 || q >= 1) continue;
    const x = (p.where === 'everywhere' ? .06 + a * .88 : side ? .8 + a * .15 : .05 + a * .15) * W + Math.sin(q * 5 + ph) * 24 * u, y = H * (1.03 - Math.pow(q, .72) * (.72 + a * .25)), pop = EASE.back(clamp(q * 5));
    ctx.save(); ctx.translate(x, y); ctx.rotate(Math.sin(q * 6 + ph) * .2); ctx.scale(pop, pop); ctx.globalAlpha = clamp((1 - q) * 3.2) * (1 - ramp(t, c.dur - .3, .3));
    const base = shade(p.color, tone), g = ctx.createRadialGradient(-s * .16, -s * .22, s * .03, 0, 0, s * .62); g.addColorStop(0, shade(p.color, .62)); g.addColorStop(.35, base); g.addColorStop(1, shade(p.color, -.28));
    heart(ctx, s); shadow(ctx, 'rgba(60,0,15,.4)', s * .18, s * .06); ctx.fillStyle = g; ctx.fill(); plain(ctx); ctx.restore();
  }
  ctx.restore();
});

add('sparkles', 'Sparkles', 'Party', 3, null, { ...XY(.5, .5), size: num('Spread', 1, .2, 2.5), amount: num('How many', 1, .2, 2.5), color: col('Color', '#fff1b8') }, 'sfx/chime.wav', c => {
  const { ctx, W, H, u, p, t } = c, r = random(c.seed), n = Math.round(38 * p.amount); ctx.save();
  for (let i = 0; i < n; i++) {
    const a = r() * 6.283, d = .72 + r() * .55, at = i < 6 ? i * .05 : r() * Math.max(.1, c.dur - .8), long = .55 + r() * .55, q = (t - at) / long, s = (16 + r() * r() * 52) * u, turn = r() * .3;
    if (q <= 0 || q >= 1) continue;
    const k = Math.sin(Math.PI * Math.pow(q, .7)), x = clamp(p.x * W + Math.cos(a) * d * 400 * u * p.size, W * .03, W * .97), y = clamp(p.y * H + Math.sin(a) * d * 300 * u * p.size - q * 14 * u, H * .03, H * .97);
    ctx.save(); ctx.translate(x, y); ctx.rotate(turn * (q - .5)); ctx.globalAlpha = clamp(k * 1.4);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, s * .95); g.addColorStop(0, hex(p.color, .6)); g.addColorStop(.35, hex(p.color, .16)); g.addColorStop(1, hex(p.color, 0)); ctx.fillStyle = g; ctx.fillRect(-s, -s, 2 * s, 2 * s);
    star(ctx, s * k); ctx.fillStyle = p.color; ctx.fill(); star(ctx, s * k * .55); ctx.fillStyle = '#fff'; ctx.fill(); ctx.restore();
  }
  ctx.restore();
});

add('balloons', 'Balloons', 'Party', 5, null, { amount: num('How many', 1, .2, 2.5), color: pick('Colors', 'party', ['party', 'gold', 'pink', 'blue']), where: pick('Where', 'sides', ['sides', 'everywhere']), size: SIZE }, 'sfx/whoosh_soft.wav', c => {
  const { ctx, W, H, u, p, t } = c, r = random(c.seed), n = Math.round(12 * p.amount), cols = { party: ['#ff5d6c', '#ffc53d', '#41b8f0', '#58cf8e', '#b583f5'], gold: ['#e9bd55', '#f5dc94', '#cf9d3a', '#f7f1e2'], pink: ['#ff8fab', '#ffc2d1', '#fb6f92', '#fff0f3'], blue: ['#4895ef', '#9bd1ff', '#3a6ed8', '#eaf5ff'] }[p.color], long = c.dur * .78; ctx.save();
  for (let i = 0; i < n; i++) {
    const at = i / n * c.dur * .24 + r() * .12, q = (t - at) / long, a = r(), s = (92 + r() * 58) * u * p.size, ph = r() * 6.28, hue = cols[i % cols.length], x0 = p.where === 'everywhere' ? .06 + (i + .5) / n * .88 : i % 2 ? .79 + a * .17 : .04 + a * .17;
    if (q <= 0 || q >= 1) continue;
    const x = x0 * W + Math.sin(t * 1.2 + ph) * 20 * u, y = lerp(H + s * 1.3, -s * 2.6, Math.pow(q, .8)), tilt = Math.sin(t * 1.2 + ph + .9) * .09;
    ctx.save(); ctx.translate(x, y); ctx.rotate(tilt);
    ctx.beginPath(); ctx.moveTo(0, s * .66); ctx.bezierCurveTo(Math.sin(t * 2 + ph) * 16 * u, s * 1.1, -Math.sin(t * 2 + ph) * 18 * u, s * 1.5, Math.sin(t * 1.6 + ph) * 12 * u, s * 2); ctx.lineWidth = 2.4 * u; ctx.strokeStyle = 'rgba(255,255,255,.65)'; shadow(ctx, 'rgba(0,0,0,.4)', 3 * u); ctx.stroke(); plain(ctx);
    const g = ctx.createRadialGradient(-s * .17, -s * .25, s * .04, 0, -s * .02, s * .72); g.addColorStop(0, shade(hue, .58)); g.addColorStop(.32, hue); g.addColorStop(.8, shade(hue, -.22)); g.addColorStop(1, shade(hue, -.36));
    ctx.beginPath(); ctx.moveTo(0, s * .62); ctx.bezierCurveTo(-s * .28, s * .5, -s * .5, s * .15, -s * .5, -s * .1); ctx.bezierCurveTo(-s * .5, -s * .42, -s * .27, -s * .6, 0, -s * .6); ctx.bezierCurveTo(s * .27, -s * .6, s * .5, -s * .42, s * .5, -s * .1); ctx.bezierCurveTo(s * .5, s * .15, s * .28, s * .5, 0, s * .62); shadow(ctx, 'rgba(0,0,0,.28)', s * .14, s * .05); ctx.fillStyle = g; ctx.fill(); plain(ctx);
    ctx.beginPath(); ctx.moveTo(-s * .06, s * .69); ctx.lineTo(s * .06, s * .69); ctx.lineTo(0, s * .59); ctx.fillStyle = shade(hue, -.3); ctx.fill();
    ctx.save(); ctx.translate(-s * .2, -s * .3); ctx.rotate(-.6); ctx.beginPath(); ctx.ellipse(0, 0, s * .07, s * .14, 0, 0, 7); ctx.fillStyle = 'rgba(255,255,255,.6)'; ctx.fill(); ctx.restore(); ctx.restore();
  }
  ctx.restore();
});

add('emoji-burst', 'Emoji burst', 'Party', 2.5, '🎂🎉🥳', { ...XY(.5, .86), size: SIZE, amount: num('How many', 1, .2, 2.5), style: pick('Style', 'sides', ['sides', 'burst', 'rain', 'float']) }, 'sfx/pop-3.wav', c => {
  const { ctx, W, H, u, p, t } = c, set = typeof Intl !== 'undefined' && Intl.Segmenter ? [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(c.text || '🎉')].map(s => s.segment).filter(s => s.trim()) : [...c.text], r = random(c.seed), n = Math.round(22 * p.amount); ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let i = 0; i < n; i++) {
    const e = set[i % set.length], s = (58 + r() * 58) * u * p.size, a = -Math.PI / 2 + (r() - .5) * 1.9, v = (900 + r() * 900) * u, spin = (r() - .5) * 3, x0 = r(), at = p.style === 'burst' || p.style === 'sides' ? r() * .16 : r() * c.dur * .6, q = t - at, ph = r() * 6.28; if (q <= 0) continue;
    let x, y, turn = spin * q, alpha = 1 - ramp(t, c.dur - .35, .35);
    if (p.style === 'sides') { const d = i % 2 ? 1 : -1; x = W * (.5 + d * .37) + (Math.cos(a) * .42 + d * .02) * v * q; y = H * 1.02 + Math.sin(a) * v * 1.12 * q + 900 * u * q * q; } else if (p.style === 'burst') { x = p.x * W + Math.cos(a) * v * q * 1.15; y = p.y * H + Math.sin(a) * v * q + 900 * u * q * q; } else if (p.style === 'rain') { x = (.04 + x0 * .92) * W; y = -s + (430 + v * .25) * q; turn = Math.sin(q * 2 + ph) * .35; } else { x = (.05 + x0 * .9) * W + Math.sin(q * 2 + ph) * 26 * u; y = H + s - (330 + v * .12) * q; turn = Math.sin(q * 2 + ph) * .2; }
    if (y > H + s * 2 || y < -s * 2) continue;
    ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x, y); ctx.rotate(turn); const k = p.style === 'burst' || p.style === 'sides' ? EASE.back(ramp(q, 0, .3)) : 1; ctx.scale(k, k); ctx.font = FONTS.emoji(s); shadow(ctx, 'rgba(0,0,0,.3)', s * .1, s * .04); ctx.fillStyle = '#000'; ctx.fillText(e, 0, s * .06); ctx.restore();
  }
  ctx.restore();
});

add('note-arrow', 'Handwritten note', 'Point at things', 3.5, 'look at his face', { ...XY(.24, .26), tx: num('Points at, across', .44, 0, 1), ty: num('Points at, down', .46, 0, 1), size: SIZE, color: col('Color', '#ffffff') }, 'sfx/scribble-2.wav', c => {
  const { ctx, W, H, u, p, t } = c, { z, f } = life(c, 1, .25), b = block(ctx, c.text, s => FONTS.hand(s, 700), 74 * u * p.size, W * .4, 2, 1.05, { least: BODY * u, high: H * .85, wide: Math.max(W * .4, 600 * u) }), [cx, cy] = spot(c, b.w, b.h), jig = Math.floor(t * 7) % 3, off = wobble('n' + jig, 1, 1.8 * u)[0];
  const write = EASE.inout(ramp(t, 0, .6 * f)), o = board('note', W, H); o.font = FONTS.hand(b.size, 700); o.textAlign = 'center'; o.textBaseline = 'alphabetic'; o.lineJoin = 'round';
  b.lines.forEach((l, i) => { const y = cy - b.h / 2 + b.lead * i + b.size * .8; shadow(o, 'rgba(0,0,0,.75)', b.size * .16, b.size * .03); o.lineWidth = b.size * .055; o.strokeStyle = p.color; o.strokeText(l, cx, y); plain(o); o.fillStyle = p.color; o.fillText(l, cx, y); });
  o.globalCompositeOperation = 'destination-in'; const x0 = cx - b.w / 2 - b.size * .4, m = x0 + (b.w + b.size * 1.2) * write, g = o.createLinearGradient(m - b.size * .4, 0, m, 0); g.addColorStop(0, '#000'); g.addColorStop(1, 'transparent'); o.fillStyle = g; o.fillRect(0, 0, W, H);
  ctx.save(); ctx.globalAlpha = 1 - z; ctx.translate(...off); ctx.translate(cx, cy); ctx.rotate(-.045); ctx.translate(-cx, -cy); ctx.drawImage(o.canvas, 0, 0); ctx.restore();
  // the arrow leaves the note's nearest side and curves to the target
  const tx = clamp(p.tx, .03, .97) * W, ty = clamp(p.ty, .03, .97) * H, dx = tx - cx, dy = ty - cy, flat = Math.abs(dx) / (b.w / 2 + 1) > Math.abs(dy) / (b.h / 2 + 1), sx = flat ? cx + Math.sign(dx) * (b.w / 2 + 22 * u) : cx + clamp(dx, -b.w * .3, b.w * .3), sy = flat ? cy + b.h * .1 : cy + Math.sign(dy) * (b.h / 2 + 16 * u), far = Math.hypot(tx - sx, ty - sy);
  if (far < 60 * u) return;
  const bend = far * .24 * (dx * dy >= 0 ? -1 : 1), nx = -(ty - sy) / far, ny = (tx - sx) / far, mx = (sx + tx) / 2 + nx * bend, my = (sy + ty) / 2 + ny * bend, wob = wobble('a' + jig, 25, 2.4 * u), pts = Array.from({ length: 25 }, (_, i) => { const k = i / 24, a = (1 - k) * (1 - k), d = 2 * k * (1 - k), e = k * k; return [a * sx + d * mx + e * tx + wob[i][0], a * sy + d * my + e * ty + wob[i][1]]; });
  ctx.save(); ctx.globalAlpha = 1 - z; const lw = 8 * u * Math.sqrt(p.size); inkLine(ctx, pts, EASE.inout(ramp(t, .5 * f, .42 * f)), lw, p.color);
  const dir = Math.atan2(ty - my, tx - mx), hk = EASE.out(ramp(t, .9 * f, .16 * f)), hl = 40 * u * Math.sqrt(p.size); if (hk > 0) for (const s of [-1, 1]) inkLine(ctx, [[tx, ty], [tx - Math.cos(dir + s * .55) * hl, ty - Math.sin(dir + s * .55) * hl]], hk, lw, p.color); ctx.restore();
}, c => c.t > 1.2 && c.t < c.dur - .3 ? 'j' + Math.floor(c.t * 7) % 3 : null);

add('circle', 'Circle something', 'Point at things', 3, null, { ...XY(.5, .5), size: SIZE, wide: num('Width', 1.25, .4, 3), color: col('Color', '#ff3b3b') }, 'sfx/marker-1.wav', c => {
  const { ctx, W, H, u, p, t } = c, { z } = life(c, .7, .2), ry = 150 * u * p.size, rx = ry * p.wide, jig = Math.floor(t * 7) % 3, r = random(c.seed), tilt = -.06 + r() * .05, wob = wobble('c' + jig, 97, 2.6 * u), pts = Array.from({ length: 97 }, (_, i) => { const k = i / 96, a = -2.2 + k * 6.283 * 1.13, g = 1.04 - .09 * k + .025 * Math.sin(k * 9); return [p.x * W + Math.cos(a + tilt) * rx * g + wob[Math.floor(i / 3)][0], p.y * H + Math.sin(a) * ry * g + wob[Math.floor(i / 3)][1]]; });
  ctx.save(); ctx.globalAlpha = 1 - z; inkLine(ctx, pts, EASE.inout(ramp(t, 0, .55 * Math.min(1, c.dur / 1.5))), 10 * u * Math.sqrt(p.size), p.color); ctx.restore();
}, c => c.t > .7 && c.t < c.dur - .25 ? 'j' + Math.floor(c.t * 7) % 3 : null);

add('subscribe', 'Subscribe nudge', 'YouTube', 4.5, 'Your name', { sub: words('Small line', 'Thanks for watching'), ...XY(.22, .72), size: SIZE, color: col('Button', '#ff2f3d') }, 'sfx/pop-2.wav', c => {
  const { ctx, p, t, u } = c, { z, f } = life(c, .5, .32), s = u * p.size, pad = 24 * s, av = 80 * s, nm = 36 * s, sm = 23 * s; ctx.font = FONTS.sans(nm, 700); const over = ctx.measureText(c.text).width > 330 * s, name = over ? block(ctx, c.text, q => FONTS.sans(q, 700), Math.max(nm, BODY * u), 330 * s, 1, 1.15, { least: BODY * u, high: c.H * .8, wide: Math.max(330 * s, Math.min(700 * u, c.W * .88 - 438 * s)) }) : { lines: [c.text], size: nm, lead: 0, w: 0 }, more = name.lead * (name.lines.length - 1), h = 128 * s + more, nw = over ? name.w : ctx.measureText(c.text).width; ctx.font = FONTS.sans(sm, 500); const tw = Math.max(nw, p.sub ? Math.min(ctx.measureText(p.sub).width, 330 * s) : 0), bw = 200 * s, bh = 62 * s, w = pad * 4 + av + tw + bw + 62 * s, [cx, cy] = spot(c, w, h);
  const k = EASE.back(ramp(t, 0, .5 * f)), press = ramp(t, 1.45 * f, .13), done = ramp(t, 1.58 * f, .3), x = cx - w / 2;
  ctx.save(); ctx.globalAlpha = clamp(t * 9) * (1 - z); ctx.translate(0, (1 - k) * 60 * s + z * 40 * s);
  pill(ctx, x, cy - h / 2, w, h, 30 * s); shadow(ctx, 'rgba(0,0,0,.35)', 34 * s, 10 * s); ctx.fillStyle = 'rgba(252,251,249,.98)'; ctx.fill(); plain(ctx);
  const g = ctx.createLinearGradient(x + pad, cy - av / 2, x + pad + av, cy + av / 2); g.addColorStop(0, '#2b2d3a'); g.addColorStop(1, '#5b5f78'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x + pad + av / 2, cy, av / 2, 0, 7); ctx.fill(); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = FONTS.sans(40 * s, 700); ctx.fillText([...c.text][0]?.toUpperCase() || '', x + pad + av / 2, cy + 2 * s);
  ctx.textAlign = 'left'; ctx.fillStyle = INK; ctx.font = FONTS.sans(name.size, 700); name.lines.forEach((l, i) => ctx.fillText(l, x + pad * 2 + av, cy - more / 2 + name.lead * i - (p.sub ? 16 * s : 0))); if (p.sub) { ctx.fillStyle = 'rgba(20,21,26,.6)'; ctx.font = FONTS.sans(sm, 500); ctx.fillText(p.sub, x + pad * 2 + av, cy + more / 2 + 22 * s, 330 * s); }
  const bx = x + pad * 3 + av + tw + bw / 2, sq = 1 - .08 * Math.sin(Math.PI * press) + .05 * Math.sin(Math.PI * done);
  around(ctx, bx, cy, sq, 0, () => { pill(ctx, -bw / 2, -bh / 2, bw, bh, bh / 2); ctx.fillStyle = done > 0 ? '#e6e6ea' : p.color; ctx.fill(); ctx.textAlign = 'center'; ctx.fillStyle = done > 0 ? INK : '#fff'; ctx.font = FONTS.sans(27 * s, 700); ctx.fillText(done > 0 ? 'Subscribed' : 'Subscribe', 0, 1.5 * s); });
  // the bell rings once it's clicked
  const swing = done > 0 ? Math.sin((t - 1.58 * f) * 26) * .42 * Math.exp(-(t - 1.58 * f) * 2.6) : 0; around(ctx, bx + bw / 2 + 40 * s, cy - 17 * s, done > 0 ? lerp(.7, 1, EASE.back(done)) : .7, swing, () => { const q = 17 * s; ctx.globalAlpha *= lerp(.35, 1, done); ctx.fillStyle = INK; ctx.beginPath(); ctx.moveTo(-q, q * 1.7); ctx.bezierCurveTo(-q * .7, q * 1.2, -q * .85, 0, -q * .7, -q * .1); ctx.bezierCurveTo(-q * .55, -q * .9, q * .55, -q * .9, q * .7, -q * .1); ctx.bezierCurveTo(q * .85, 0, q * .7, q * 1.2, q, q * 1.7); ctx.closePath(); ctx.fill(); ctx.beginPath(); ctx.arc(0, q * 1.95, q * .3, 0, 7); ctx.fill(); });
  const arrive = EASE.inout(ramp(t, .75 * f, .6 * f)), leave = EASE.in(ramp(t, 2.1 * f, .4)); if (arrive > 0 && leave < 1) { around(ctx, bx + lerp(190 * s, 34 * s, arrive) + leave * 90 * s, cy + lerp(150 * s, 12 * s, arrive) + leave * 120 * s, s * 1.35 * (1 - .14 * Math.sin(Math.PI * press)), -.12, () => { ctx.globalAlpha *= clamp(arrive * 3) * (1 - leave); ctx.beginPath(); for (const [a, b] of [[0, 0], [0, 34], [8, 27], [13.5, 39], [19.5, 36], [14, 24.5], [25, 24]]) ctx.lineTo(a, b); ctx.closePath(); ctx.lineJoin = 'round'; shadow(ctx, 'rgba(0,0,0,.4)', 6 * s, 2 * s); ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.stroke(); plain(ctx); ctx.fillStyle = INK; ctx.fill(); }); }
  ctx.restore();
});

add('progress', 'Progress bar', 'YouTube', 30, null, { edge: pick('Where', 'bottom', ['bottom', 'top']), size: num('Thickness', 1, .4, 3), color: col('Color', '#ffcf4a') }, null, c => {
  const { ctx, W, H, u, p } = c, h = Math.max(2, Math.round(9 * u * p.size)), y = p.edge === 'top' ? 0 : H - h, w = Math.round(W * clamp(c.t / c.dur)); ctx.save(); ctx.fillStyle = 'rgba(0,0,0,.38)'; ctx.fillRect(0, y, W, h); ctx.fillStyle = p.color; ctx.fillRect(0, y, w, h); ctx.restore();
}, c => 'w' + Math.round(c.W * clamp(c.t / c.dur)));

add('light-leak', 'Light leak', 'Film', 3, null, { strength: num('Strength', .6, .1, 1), color: pick('Color', 'warm', ['warm', 'pink', 'gold']) }, null, c => {
  const { ctx, W, H, p, t } = c, k = Math.sin(Math.PI * clamp(t / c.dur)), r = random(c.seed), tones = { warm: [[255, 122, 40], [255, 70, 40], [255, 190, 90]], pink: [[255, 90, 130], [255, 150, 110], [230, 80, 190]], gold: [[255, 196, 92], [255, 160, 50], [255, 226, 160]] }[p.color]; ctx.save();
  for (let i = 0; i < 5; i++) { const rgb = tones[i % 3], side = i % 2, x = (side ? 1.04 - .1 * r() : -.04 + .1 * r()) * W + (side ? -1 : 1) * W * (.12 + .16 * r()) * t / c.dur, y = (r() * 1.1 - .05 + (r() - .5) * .3 * t / c.dur) * H, w = W * (.2 + r() * .15), h = H * (.5 + r() * .5), a = p.strength * k * (.5 + r() * .35) * (.9 + .1 * Math.sin(t * 4 + i * 2)); ctx.save(); ctx.translate(x, y); ctx.rotate((r() - .5) * .8); ctx.scale(w, h); const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1); for (let j = 0; j <= 8; j++) { const q = j / 8, warm = 1 - q; g.addColorStop(q, `rgba(${rgb[0]},${Math.round(lerp(rgb[1], 235, warm * warm * .55))},${Math.round(lerp(rgb[2], 200, warm * warm * .5))},${a * Math.pow(Math.cos(q * Math.PI / 2), 1.7)})`); } ctx.fillStyle = g; ctx.fillRect(-1, -1, 2, 2); ctx.restore(); }
  ctx.restore();
});

const BURNS = {};                        // name -> {frames, peak}: filled in below
add('film-burn', 'Film burn', 'Film', .6, null, { look: pick('Look', 'mix', ['mix', '02', '20', '33', '37', '40', '43', '44']) }, 'sfx/whoosh-1.wav', c => {
  const names = Object.keys(BURNS), name = c.p.look === 'mix' ? names[Math.floor(random(c.seed)() * names.length)] : c.p.look, b = BURNS[name], im = images.get('burn-' + name); if (!im) return;
  // the brightest moment always lands at 45% of its length, which is where a montage puts the join
  const k = clamp(c.t / c.dur), at = k < .45 ? k / .45 * b.peak : b.peak + (k - .45) / .55 * (b.frames - 1 - b.peak), i = Math.floor(at), mix = at - i, w = im.width / 6, h = im.height / 3, tall = c.H > c.W;
  const o = board('burn', w, h); o.globalCompositeOperation = 'lighter';
  for (const [n, a] of [[i, 1 - mix], [Math.min(i + 1, b.frames - 1), mix]]) if (a > 0) { o.globalAlpha = a; o.drawImage(im, n % 6 * w, Math.floor(n / 6) * h, w, h, 0, 0, w, h); }
  c.ctx.save(); c.ctx.imageSmoothingQuality = 'high'; if (tall) { c.ctx.translate(c.W, 0); c.ctx.rotate(Math.PI / 2); c.ctx.drawImage(o.canvas, 0, 0, c.H, c.W); } else c.ctx.drawImage(o.canvas, 0, 0, c.W, c.H); c.ctx.restore();
});

add('flash', 'Flash', 'Film', .4, null, { color: col('Color', '#ffffff'), strength: num('Strength', .95, .1, 1) }, 'sfx/shutter.wav', c => {
  const k = c.t / c.dur, a = k < .12 ? k / .12 * .6 + .4 : Math.pow(1 - (k - .12) / .88, 2.4); c.ctx.save(); c.ctx.fillStyle = hex(c.p.color, clamp(a) * c.p.strength); c.ctx.fillRect(0, 0, c.W, c.H); c.ctx.restore();
});
add('dip', 'Dip to black', 'Film', .5, null, { color: col('Color', '#000000') }, null, c => {
  const k = Math.abs(clamp(c.t / c.dur) - .5) * 2; c.ctx.save(); c.ctx.fillStyle = hex(c.p.color, 1 - EASE.inout(k)); c.ctx.fillRect(0, 0, c.W, c.H); c.ctx.restore();
});

add('freeze', 'Freeze frame', 'Picture', 2.5, '*Your name*, 27', { ...XY(.5, .78), size: SIZE, accent: col('Accent', '#ffd23f'), push: num('Slow push in', .06, 0, .4), focus_x: num('Push toward, across', .5, 0, 1), focus_y: num('Push toward, down', .4, 0, 1) }, 'sfx/shutter.wav', c => {
  const { ctx, W, H, u, p, t } = c, { z, f } = life(c, .5, .2); ctx.save(); const flash = Math.pow(1 - ramp(t, 0, .32), 2.2); ctx.globalAlpha = 1 - z;
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .45, W / 2, H / 2, Math.hypot(W, H) * .56); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${.42 * EASE.out(ramp(t, 0, .4))})`); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  if (c.text) { // a paper label slapped on after the shutter
    const b = block(ctx, c.text, s => FONTS.tight(s, 800), 88 * u * p.size, W * .8, 2, 1.1, { least: TITLE * u, high: H * .82 }), pad = b.size * .38, w = b.w + pad * 2.2, h = b.h + pad * .9, [cx, cy] = spot(c, w, h), k = ramp(t, .2 * f, .34 * f);
    if (k > 0) around(ctx, cx, cy, lerp(1.45, 1, EASE.out(k)), lerp(.05, -.03, EASE.out(k)), () => { ctx.globalAlpha *= clamp(k * 4); shadow(ctx, 'rgba(0,0,0,.45)', 26 * u, 9 * u); ctx.fillStyle = '#fbf9f3'; ctx.fillRect(-w / 2, -h / 2, w, h); plain(ctx); ctx.font = FONTS.tight(b.size, 800); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; b.lines.forEach((l, i) => { let x = -b.widths[i] / 2; const y = -b.h / 2 + b.lead * i + b.size * .86, parts = l.split(' '); for (const raw of parts) { const s = bare(raw), wide = ctx.measureText(s).width, at = RTL.test(l) ? -x - wide : x; if (raw.includes('*')) { ctx.fillStyle = p.accent; ctx.fillRect(at - b.size * .05, y - b.size * .42, (wide + b.size * .1) * EASE.out(ramp(t, .48 * f, .35 * f)), b.size * .5); } ctx.fillStyle = INK; ctx.fillText(s, at, y); x += wide + ctx.measureText(' ').width; } }); });
  }
  ctx.globalAlpha = flash; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); ctx.restore();
}, c => c.t > 1 && c.t < c.dur - .22 ? 'on' : null);

add('zoom', 'Punch-in zoom', 'Picture', 2, null, { ...XY(.5, .4), amount: num('How close', 1.35, 1.02, 3), style: pick('Style', 'punch', ['punch', 'slow']) }, 'sfx/whoosh_soft.wav', () => { });

// ---------- custom scenes: pictures described as data, never as code ----------
/* params.scene = {"layers":[ up to 40, drawn in order:
 {"kind":"text|emoji|rect|ellipse|line|star|heart|particles",
  "text":"","font":"sans|tight|serif|gold|hand|script|mono","weight":700,"edge":true,     text (gold = the raised gold look)
  "x":.5,"y":.5,        middle, 0..1 of the frame        "size":.1       text, emoji, star, heart: height, 0..1 of the frame height
  "w":.3,"h":.1         rect and ellipse, 0..1           "x2":.6,"y2":.5  line end
  "color":"#fff","stroke":"#000","line":.004,"round":.02,"opacity":1,"rotation":0 (degrees),"scale":1,
  "start":0,"end":3,    seconds, default the whole item (0.2 s fades at both ends unless "fade":0)
  "keys":[{"t":0,"x":..,"y":..,"scale":..,"rotation":..,"opacity":..,"ease":"out|in|inout|back|bounce|linear"}, up to 20],
  "draw":.6             line, ellipse: seconds to draw it on
  particles: "shape":"dot|heart|star|emoji|confetti","text":"🎉","count":40,"spread":360 (degrees),"direction":-90,"speed":.6,"gravity":.6,"life":1.5,"size":.03,"colors":["#.."],"rate":"burst|stream"}]} */
const KINDS = ['text', 'emoji', 'rect', 'ellipse', 'line', 'star', 'heart', 'particles'];
const n1 = (v, d, a, b) => { v = v === null || v === undefined || v === '' ? NaN : Number(v); return Number.isFinite(v) ? clamp(v, a, b) : d; };
const color1 = (v, d) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v)) ? String(v) : d;
/** A safe copy of a scene: known fields only, numbers in range. */
export function cleanScene(scene, dur = 60) {
  const list = Array.isArray(scene?.layers) ? scene.layers : [];
  return { layers: list.filter(l => l && KINDS.includes(l.kind)).slice(0, 40).map(l => ({
    kind: l.kind, text: String(l.text ?? '').slice(0, 200), font: FONTS[l.font] && l.font !== 'emoji' ? l.font : 'sans', weight: n1(l.weight, 700, 100, 900), edge: l.edge !== false,
    x: n1(l.x, .5, -.5, 1.5), y: n1(l.y, .5, -.5, 1.5), x2: n1(l.x2, .6, -.5, 1.5), y2: n1(l.y2, .5, -.5, 1.5), w: n1(l.w, .3, 0, 2), h: n1(l.h, .1, 0, 2), size: n1(l.size, l.kind === 'particles' ? .03 : .1, .005, 1),
    color: color1(l.color, '#ffffff'), stroke: color1(l.stroke, ''), line: n1(l.line, .004, 0, .1), round: n1(l.round, 0, 0, .5), opacity: n1(l.opacity, 1, 0, 1), rotation: n1(l.rotation, 0, -3600, 3600), scale: n1(l.scale, 1, 0, 10),
    start: n1(l.start, 0, 0, 600), end: n1(l.end, dur, 0, 600), fade: n1(l.fade, .2, 0, 3), draw: n1(l.draw, 0, 0, 10),
    keys: (Array.isArray(l.keys) ? l.keys : []).filter(k => k && Number.isFinite(Number(k.t))).slice(0, 20).map(k => { const o = { t: n1(k.t, 0, 0, 600), ease: EASE[k.ease] ? k.ease : 'inout' }; for (const [f, a, b] of [['x', -.5, 1.5], ['y', -.5, 1.5], ['scale', 0, 10], ['rotation', -3600, 3600], ['opacity', 0, 1]]) if (k[f] !== undefined) o[f] = n1(k[f], undefined, a, b); return o; }).sort((a, b) => a.t - b.t),
    shape: ['dot', 'heart', 'star', 'emoji', 'confetti'].includes(l.shape) ? l.shape : 'dot', count: Math.round(n1(l.count, 40, 1, 200)), spread: n1(l.spread, 360, 0, 360), direction: n1(l.direction, -90, -360, 360), speed: n1(l.speed, .6, 0, 4), gravity: n1(l.gravity, .6, -4, 4), life: n1(l.life, 1.5, .1, 20), colors: (Array.isArray(l.colors) ? l.colors : []).map(x => color1(x, '')).filter(Boolean).slice(0, 12), rate: l.rate === 'stream' ? 'stream' : 'burst',
  })) };
}
add('custom', 'Something else', 'Words', 3, null, { scene: { label: 'Scene', type: 'scene', default: { layers: [] } } }, null, c => {
  const { ctx, W, H, t } = c, U = Math.min(W, H);
  cleanScene(c.p.scene, c.dur).layers.forEach((l, index) => {
    const q = t - l.start; if (q < 0 || t > l.end) return;
    const v = { x: l.x, y: l.y, scale: l.scale, rotation: l.rotation, opacity: l.opacity };
    for (const f in v) { const ks = l.keys.filter(k => k[f] !== undefined); if (!ks.length) continue; const i = ks.findIndex(k => k.t > q); v[f] = i === 0 ? ks[0][f] : i < 0 ? ks[ks.length - 1][f] : lerp(ks[i - 1][f], ks[i][f], EASE[ks[i].ease]((q - ks[i - 1].t) / Math.max(ks[i].t - ks[i - 1].t, 1e-6))); }
    ctx.save(); ctx.globalAlpha = clamp(v.opacity * (l.fade ? Math.min(ramp(q, 0, l.fade), 1 - ramp(t, l.end - l.fade, l.fade)) : 1));
    const s = l.size * U, paint = () => { ctx.fillStyle = l.color; ctx.fill(); if (l.stroke) { ctx.lineWidth = l.line * U; ctx.strokeStyle = l.stroke; ctx.stroke(); } };
    if (l.kind === 'particles') {
      const r = random(c.seed + index), cols = l.colors.length ? l.colors : [l.color];
      for (let i = 0; i < l.count; i++) {
        const born = l.rate === 'stream' ? i / l.count * Math.max(.1, l.end - l.start - l.life) : r() * .08, a = (l.direction + (r() - .5) * l.spread) * Math.PI / 180, sp = l.speed * U * (.45 + r() * .75), z = s * (.6 + r() * .8), spin = (r() - .5) * 8, age = q - born; r(); if (age <= 0 || age > l.life) continue;
        const d = (1 - Math.exp(-1.6 * age)) / 1.6; ctx.save(); ctx.translate(v.x * W + Math.cos(a) * sp * d, v.y * H + Math.sin(a) * sp * d + l.gravity * U * age * age / 2); ctx.rotate(l.shape === 'emoji' || l.shape === 'heart' ? spin * age * .15 : spin * age); ctx.globalAlpha *= clamp((l.life - age) / (l.life * .3)); ctx.fillStyle = cols[i % cols.length];
        if (l.shape === 'emoji') { ctx.font = FONTS.emoji(z * 1.6); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; const set = [...l.text].filter(x => x.trim() && x !== '\ufe0f'); ctx.fillText(set[i % Math.max(1, set.length)] || '✨', 0, 0); } else { if (l.shape === 'heart') heart(ctx, z); else if (l.shape === 'star') star(ctx, z); else if (l.shape === 'confetti') { ctx.beginPath(); ctx.rect(-z / 2, -z * .3, z, z * .6 * Math.abs(Math.cos(age * 7 + i))); } else { ctx.beginPath(); ctx.arc(0, 0, z / 2, 0, 7); } ctx.fill(); } ctx.restore();
      }
    } else if (l.kind === 'line') {
      const k = l.draw ? EASE.inout(ramp(q, 0, l.draw)) : 1, dx = (v.x - l.x) * W, dy = (v.y - l.y) * H; ctx.beginPath(); ctx.moveTo(l.x * W + dx, l.y * H + dy); ctx.lineTo(lerp(l.x, l.x2, k) * W + dx, lerp(l.y, l.y2, k) * H + dy); ctx.lineCap = 'round'; ctx.lineWidth = Math.max(1, l.line * U); ctx.strokeStyle = l.color; if (k > 0) ctx.stroke();
    } else around(ctx, v.x * W, v.y * H, Math.max(v.scale, 1e-4), v.rotation * Math.PI / 180, () => {
      if (l.kind === 'text') { const b = block(ctx, l.text, z => FONTS[l.font](z, l.weight), s, W * .9, 3, 1.08, { least: BODY * U / 1080, high: H * .88 }); if (b.long || l.text.length > 80) { const m = Math.max(v.scale, 1e-4), at = settle({ W, H, p: v }, b.w * m, b.h * m); ctx.translate((at[0] - v.x * W) / m, (at[1] - v.y * H) / m); } ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.font = FONTS[l.font](b.size, l.weight); b.lines.forEach((x, i) => { const y = -b.h / 2 + b.lead * i + b.size * .84; if (l.font === 'gold') goldText(ctx, bare(x), 0, y, b.size); else if (l.edge) edged(ctx, bare(x), 0, y, b.size, l.color); else { ctx.fillStyle = l.color; ctx.fillText(bare(x), 0, y); } }); }
      else if (l.kind === 'emoji') { ctx.font = FONTS.emoji(s); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#000'; ctx.fillText(l.text || '✨', 0, s * .06); }
      else if (l.kind === 'rect') { pill(ctx, -l.w * W / 2, -l.h * H / 2, l.w * W, l.h * H, l.round * U); paint(); }
      else if (l.kind === 'ellipse') { ctx.beginPath(); ctx.ellipse(0, 0, l.w * W / 2, l.h * H / 2, 0, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (l.draw ? EASE.inout(ramp(q, 0, l.draw)) : 1)); if (l.draw) { ctx.lineCap = 'round'; ctx.lineWidth = Math.max(1, l.line * U); ctx.strokeStyle = l.stroke || l.color; ctx.stroke(); } else paint(); }
      else { l.kind === 'star' ? star(ctx, s / 2, .3) : heart(ctx, s); paint(); }
    });
    ctx.restore();
  });
});

// ---------- the interface ----------
/** Settings filled in from the template and kept in range. */
export function settings(item) {
  const spec = TEMPLATES[item.type]?.params || {}, own = item.params || {}, p = {};
  for (const k in spec) { const s = spec[k], v = own[k]; p[k] = s.type === 'number' ? n1(v, s.default, s.min, s.max) : s.type === 'color' ? color1(v, s.default) : s.type === 'choice' ? (s.options.includes(v) ? v : s.default) : s.type === 'scene' ? v || s.default : v === undefined || v === null ? s.default : String(v).slice(0, 200); }
  return p;
}
const length = item => Math.max(.05, Number(item.dur ?? item.end - item.start) || TEMPLATES[item.type]?.length || 1);
function context(ctx, W, H, item, t) { const text = item.text === undefined || item.text === null ? TEMPLATES[item.type].text ?? '' : String(item.text).slice(0, 300); return { ctx, W, H, u: Math.min(W, H) / 1080, p: settings(item), text, t, dur: length(item), seed: item.type + (item.seed ?? item.id ?? '') }; }

export function draw(ctx, W, H, item, t) {
  const fn = DRAW[item.type]; if (!fn || t < 0 || t >= length(item)) return;
  const c = context(ctx, W, H, item, t);
  if (TEMPLATES[item.type].text && !c.text.trim() && !['count-up', 'freeze', 'emoji-burst'].includes(item.type)) return;
  ctx.save(); try { fn(c); } finally { ctx.restore(); }
}
/** The area a graphic's words take up once it has settled, {x,y,w,h} in 0..1 of the frame, or null when it has none. */
export function box(item, W, H) { taken = null; draw(surface(4, 4), W, H, item, length(item) / 2); return taken; }
/** Captions that step aside for words already on screen. `items` is [{item, start, end}] in the same seconds as the cues
 *  (the item with its `dur`). Pass the result to drawCaptions(); it keeps each caption still for as long as it shows. */
export function makeRoom(cues, items, W, H) {
  const measure = i => { try { return box(i.item, W, H); } catch { return null; } };   // better a caption in its usual place than none
  const boxes = items.map(i => ({ ...i, box: measure(i) })).filter(i => i.box);
  return cues.map(c => { const near = boxes.filter(b => b.start < c.end && b.end > c.start).map(b => b.box); return near.length ? { ...c, avoid: near } : c; });
}
/** Frames with the same key look the same, so the export draws them once. Null means every frame differs. */
export function still(item, t, W, H) { return STILL[item.type]?.(context(null, W, H, item, t)) ?? null; }

/** The one rule for zooms and freezes that overlap, for the preview and the export. `on` is [[item, t], ...], everything
 *  showing right now, in any order. Returns null, or {hold, scale, x, y}: the scales multiply and the focus points blend, so
 *  the picture never jumps, and `hold` is the item whose first frame stays up (the freeze that started first) or null. */
export function camera(on) {
  const moves = on.map(([item, t]) => ({ item, t, p: picture(item, t) })).filter(m => m.p).sort((a, b) => Math.abs(b.t - a.t) > 1e-4 ? b.t - a.t : String(a.item.id) < String(b.item.id) ? -1 : 1);
  if (!moves.length) return null;
  let { scale, x, y } = moves[0].p;
  for (const { p } of moves.slice(1)) { const s = scale * p.scale, k = s > 1 + 1e-9 ? (p.scale - 1) / (s - 1) : 0; x += (p.x - x) * k; y += (p.y - y) * k; scale = s; }
  return { hold: moves.find(m => m.p.hold)?.item ?? null, scale: Math.min(scale, 6), x, y };
}
export function picture(item, t) {
  if (t < 0 || t >= length(item) || (item.type !== 'zoom' && item.type !== 'freeze')) return null;
  const p = settings(item), d = length(item);
  if (item.type === 'freeze') return { hold: true, scale: 1 + p.push * (1 - Math.pow(1 - clamp(t / d), 2)), x: p.focus_x, y: p.focus_y };
  const inn = p.style === 'slow' ? 1 : Math.min(.3, d * .3), k = p.style === 'slow' ? EASE.inout(clamp(t / d)) : EASE.out(ramp(t, 0, inn)) * (1 - EASE.inout(ramp(t, d - Math.min(.35, d * .3), Math.min(.35, d * .3))));
  return { hold: false, scale: 1 + (p.amount - 1) * k, x: p.x, y: p.y };
}

export function clock(item, cuts, time) {
  if (time < item.start || time >= item.end) return null;
  const list = (cuts || []).map(c => [Math.max(item.start, c.start), Math.min(item.end, c.end)]).filter(c => c[1] > c[0]).sort((a, b) => a[0] - b[0]);
  let gone = 0, before = 0, at = item.start;
  for (const [a, b] of list) { const s = Math.max(a, at); if (b <= s) continue; if (time >= s && time < b) return null; gone += b - s; if (b <= time) before += b - s; at = b; }
  const dur = item.end - item.start - gone; return dur > 0 ? { t: time - item.start - before, dur } : null;
}

export function montageItems(m) {
  const items = [], clips = m.clips || []; let at = 0;
  clips.forEach((c, i) => {
    at += c.end - c.start; if (i === clips.length - 1) return;
    const joint = (type, len, lead) => { const a = Math.max(0, at - len * lead); items.push({ id: `${m.id}-join${i}`, type, start: a, end: a + len, text: null, params: {}, sound: null }); };
    if (m.transition === 'flash') joint('flash', .36, .08); else if (m.transition === 'dip') joint('dip', .5, .5); else if (m.transition === 'leak') joint('film-burn', .62, .45);
  });
  if (m.title) items.push({ id: `${m.id}-title`, type: 'drama-title', start: .15, end: Math.min(at, 3.6), text: m.title, params: { sub: '' }, sound: null });
  return [...items, ...(m.graphics || [])].filter(g => g.end > g.start);
}

// ---------- sound, shared by the preview and the export ----------
// Peak level of each effect in kit/, so a soft pop and a loud boom end up equally present.
const PEAKS = { boom: -1, chime: -18, 'ding-1': -24, 'ding-2': -11, 'impact-1': -3, 'impact-2': -6, 'marker-1': -4, 'marker-2': -4, 'pop-1': -18, 'pop-2': -16, 'pop-3': -18, 'riser-1': -5, 'riser-2': -10, rustle: -6, 'scribble-1': -4, 'scribble-2': -4, shutter: -2, 'swish-1': -9, 'swish-2': -2, thump: -5, 'tick-1': -17, 'tick-2': -19, 'tick-3': -10, whoosh_soft: -12, 'whoosh-1': -12, 'whoosh-2': -14 };
/** Decibels to play an item's sound at. */
export function soundDb(path) { const m = /(?:^|\/)sfx\/([\w-]+)\.wav$/.exec(path || ''); return m && m[1] in PEAKS ? clamp(-12 - PEAKS[m[1]], -14, 8) : -8; }
/** When people talk, on the finished timeline: [[start, end], ...]. Give it words from caption_styles.js retime(). */
export function speech(list) {
  const out = [];
  for (const w of [...list].sort((a, b) => a.start - b.start)) { const l = out[out.length - 1]; if (l && w.start - l[1] < 1) l[1] = Math.max(l[1], w.end); else out.push([w.start, w.end]); }
  return out;
}
/** Music volume as [[time, gain], ...] with straight lines between, on the finished timeline.
 *  It fades in and out, and with `duck` it drops 11 dB under talking. Tracks that are too short start again. */
export function musicCurve({ start, end, db = -18, duck = true }, talking = []) {
  const len = Math.max(.01, end - start), a = start + Math.min(.4, len / 4), b = end - Math.min(1.5, len / 3), top = Math.pow(10, clamp(db, -60, 6) / 20), low = Math.pow(10, -11 / 20);
  const fade = t => t <= start || t >= end ? 0 : t < a ? (t - start) / (a - start) : t > b ? (end - t) / (end - b) : 1, zones = duck ? talking.filter(z => z[1] + .7 > start && z[0] - .25 < end) : [];
  const drop = t => { for (const [x, y] of zones) { if (t < x - .25) break; if (t < x) return 1 - (1 - low) * (t - x + .25) / .25; if (t <= y) return low; if (t < y + .7) return low + (1 - low) * (t - y) / .7; } return 1; };
  const times = new Set([start, a, b, end]); for (const [x, y] of zones) for (const t of [x - .25, x, y, y + .7]) if (t > start && t < end) times.add(t);
  return [...times].sort((x, y) => x - y).map(t => [t, top * fade(t) * drop(t)]);
}
export function curveAt(curve, t) { if (!curve.length || t < curve[0][0] || t > curve[curve.length - 1][0]) return 0; for (let i = 1; i < curve.length; i++) if (t <= curve[i][0]) { const [a, x] = curve[i - 1], [b, y] = curve[i]; return b > a ? lerp(x, y, (t - a) / (b - a)) : y; } return 0; }

for (const [name, frames, peak] of [['02', 13, 6], ['20', 13, 5], ['33', 17, 8], ['37', 17, 11], ['40', 18, 4], ['43', 18, 12], ['44', 17, 5]]) BURNS[name] = { frames, peak };
export function assets() { return [{ kind: 'font', name: 'Cinzel', path: 'fonts/Cinzel.ttf', weight: '400 900' }, ...Object.keys(BURNS).map(n => ({ kind: 'image', name: 'burn-' + n, path: `burns/sheets/burn-${n}.webp` }))]; }
export function use(name, image) { images.set(name, image); }
/** Browser only: fetch the font and burns under `base`. */
export async function load(base = '/kit/') {
  await Promise.all(assets().map(async a => { const url = typeof base === 'function' ? base(a.path) : base + a.path; if (a.kind === 'font') { const f = new FontFace(a.name, `url(${url})`, { weight: a.weight }); await f.load(); (globalThis.document?.fonts || globalThis.fonts).add(f); } else use(a.name, await createImageBitmap(await (await fetch(url)).blob())); }));
  fitted.clear();   // the new font has other widths
}
