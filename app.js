import { buildLUT, NEUTRAL, PRESETS, LUT_GLSL } from '/grade.js';
import * as C from '/app.create.js';   // Create: ideas, graphics, montages, music and captions
import * as E from '/app.edits.js';    // Edits: groups and one idea at a time. Also Find words
import { fixWords } from '/words.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const { data, ...p } = props, e = document.createElement(tag); for (const [k, v] of Object.entries(p)) k === 'role' || k.startsWith('aria-') ? e.setAttribute(k, v) : e[k] = v; if (data) Object.assign(e.dataset, data); e.append(...some(kids)); return e; };
const some = kids => [kids].flat(5).filter(k => k != null && k !== false && k !== '');
const icon = n => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + n); s.setAttribute('aria-hidden', 'true'); s.append(u); return s; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const copy = x => JSON.parse(JSON.stringify(x));
const key = x => x && typeof x === 'object' ? Array.isArray(x) ? '[' + x.map(key) + ']' : '{' + Object.keys(x).sort().map(k => k + ':' + key(x[k])) + '}' : JSON.stringify(x);
const clock = (t, tenths) => { t = Math.max(0, tenths ? Math.floor(t * 10 + .001) / 10 : Math.round(t)); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = Math.floor(t % 60); return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0') + (tenths ? '.' + Math.floor(t * 10 + .001) % 10 : ''); };
const secs = d => d < 9.95 ? d.toFixed(1) + ' sec' : d < 60 ? Math.round(d) + ' sec' : clock(d);

async function api(path, body, opt = {}) {
  let r;
  try { r = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...opt } : opt); }
  catch { throw Object.assign(new Error("Can't reach Vlog Studio. Is its window still open?"), { offline: true }); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong.'), { status: r.status, confirm: d.confirm });
  return d;
}
let toastTimer;
/** A short message. `undoable`: with an Undo button, for what was just changed. */
function toast(msg, undoable) {
  $('toast').replaceChildren(el('span', { textContent: msg }), ...(undoable ? [el('button', { type: 'button', textContent: 'Undo', onclick: undo })] : []));
  $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), undoable ? 6000 : 3800);
}
const btn = (text, cls, onclick, k, more = {}) => el('button', { type: 'button', className: 'btn ' + cls, onclick, ...more }, text, k && el('kbd', { textContent: k }));
/** Rebuild a part of the page only when what it shows has changed, and keep the keyboard and the scrolling where they were. */
function fill(n, k, make) {
  if (n.k === k) return; n.k = k;
  const a = document.activeElement, f = n.contains(a) && (a.id || a.dataset.f), top = n.scrollTop;
  n.replaceChildren(...some(make())); n.scrollTop = top;
  if (f) [...n.querySelectorAll('[id], [data-f]')].find(x => x.id === f || x.dataset.f === f)?.focus({ preventScroll: true });
}
/** The buttons at the bottom of the panel. */
const dock = (k, ...buttons) => fill($('dock'), page + k, () => buttons);

// ---------- what's open ----------

let id = null;            // project id
let visit = 0;            // goes up every time a project is opened or left, so late answers can be ignored
let P = null;             // project.json
let A = null;             // analysis.json, or a stand-in until it's ready
let ready = false;        // the real analysis is here
let job = null;
let knownIntro = null;
let lost = false;         // the original file can't be found
let dur = 0;
let raw = null;           // the analysis as it was heard; A has the fixed words in it
let tab = 'color', page = 'color', scope = 'all', sel = null;    // page: the step, or 'words' or 'captions' on top of it
let hover = null;         // {shot, grade}: a look that's being pointed at
let trial = null;         // {kind, cuts, volume, look, until}: a suggestion being tried
let split = null, showOriginal = false, markIn = null;
const blank = () => ({ duration: dur, fps: 30, peaks: [], shots: [], words: [], lines: [], grades: [], suggestions: [] });

// ---------- changes, undo and saving ----------

let undos = [], redos = [], lastState = '';
/** Make a change that can be undone. */
function change(fn, msg) { if (locked()) return refresh(); fn(P); commit(); if (msg) toast(msg, true); }
function locked() { if (editing) return false; toast('This vlog is open in another tab. Press Edit here to change it.'); return true; }
function commit() {
  const now = JSON.stringify(P);
  if (now === lastState) return;
  undos.push(lastState); if (undos.length > 300) undos.shift();
  redos = []; lastState = now;
  changed();
}
function step(from, to) {
  if (locked()) return; flush(); if (!from.length) return;
  to.push(JSON.stringify(P));
  lastState = from.pop(); P = JSON.parse(lastState); $('toast').classList.remove('on');
  changed();
}
const undo = () => step(undos, redos), redo = () => step(redos, undos);
function changed() { stopTrial(); touch(); refresh(); }
/** The project as it's shown: with the idea in it while one is waiting for a yes or no. */
const live = () => C.withIdea(P);

const Save = { tab: '', copy: '', gen: 0, stale: false, seq: 0, rev: 0, busy: false, dirty: false, timer: 0, waiting: [] };
/** The project with every list in it. An older one has no graphics, montages or music, and undoing back to that has to say "none". */
const whole = (p = P) => ({ graphics: [], montages: [], music: [], caption_style: null, word_fixes: [], ...p });
// Unsaved work is kept in this browser until the save has worked. Every tab has its own copy, so one tab never removes another's.
const nook = () => `vlog-${id}-${Save.copy}`;
function tuck(refused) {
  try { localStorage.setItem(nook(), JSON.stringify({ rev: Save.rev, tab: Save.tab, seq: Save.seq + 1, at: Date.now(), refused, project: whole() })); Save.tucked = true; } catch { Save.tucked = false; }
}
const untuck = (k = nook()) => { try { localStorage.removeItem(k); } catch { } };
/** Is a control halfway through a change: shown, but not counted as a change yet? */
const pending = () => !!P && editing && JSON.stringify(P) !== lastState;
/** Finish what a control is halfway through, so that saving, leaving or handing over never drops it. */
function flush() { if (!P || !editing) return; C.settle(); dragFrom = null; commit(); }
function touch() { Save.dirty = true; Save.gen++; tuck(); showSaved(); clearTimeout(Save.timer); Save.timer = setTimeout(pump, 350); }
function showSaved(err) {
  $('saved').textContent = !editing ? 'View only' : err ? 'Not saved' : Save.dirty || Save.busy ? 'Saving…' : 'Saved'; $('saved').classList.toggle('bad', !!err && editing);
  $('unsaved').hidden = !err || !editing; if (err) $('unsaved').querySelector('span').textContent = "Your last change isn't saved yet. " + err;
}
async function pump() {
  if (Save.busy || !Save.dirty || !P) return;
  Save.busy = true; Save.dirty = false; clearTimeout(Save.timer);
  const v = visit; let err;
  try { const r = await api('project/' + id, { project: whole(), rev: Save.rev, tab: Save.tab, seq: ++Save.seq }); if (v === visit) Save.rev = r.rev; }
  catch (e) { err = e; }
  if (v !== visit) return;
  Save.busy = false;
  if (err) Save.dirty = true;
  if (err?.status === 409) {                   // another tab has it, or saved something newer: never write over that
    tellWaiting(err); setEditing(false); tuck(true); Save.copy = newId(); Save.dirty = false; Save.stale = true; await reload(); return;
  }
  if (!Save.dirty) untuck(); else if (!err) tuck();
  showSaved(err && (err.offline ? "Check that the Vlog Studio window is still open. I'll keep trying." : err.message));
  if (Save.dirty) Save.timer = setTimeout(pump, err ? 2000 : 0);
  if (err || !Save.dirty) tellWaiting(err);
}
function tellWaiting(err) { Save.waiting.splice(0).forEach(w => err ? w.no(err) : w.yes()); }
/** Resolves once everything is saved, and fails if that didn't work or the project was left. */
function saved() { flush(); return Save.dirty || Save.busy ? new Promise((yes, no) => { Save.waiting.push({ yes, no }); pump(); }) : Promise.resolve(); }
function lastSave() {                          // the page is going away: one quick try, and the copy in this browser as a backup
  if (!P || !editing) return;
  flush();
  const quick = (path, body) => api(path, body, { keepalive: true }).then(() => { }, () => { });
  if (Save.dirty || Save.busy) quick('project/' + id, { project: whole(), rev: Save.rev, tab: Save.tab, seq: ++Save.seq, last: true });
  else quick('edit/' + id, { tab: Save.tab, release: true });
}
addEventListener('pagehide', lastSave);
addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
addEventListener('beforeunload', e => { if (P && editing && (Save.dirty || Save.busy) && !Save.tucked) e.preventDefault(); });

// ---------- one tab edits at a time ----------

let editing = false, taking = false, beatTimer = 0, spare = null;     // spare: unsaved work found in this browser, waiting for a yes or no
function setEditing(on) {
  if (!on && editing) flush();
  editing = on; document.body.classList.toggle('viewing', !on);
  if (!on) { stopTrial(); dragFrom = null; hover = null; startCut(null); }
  $('other').hidden = on || !P; showSaved(); if (P) refresh();
}
/** Ask the server, every two seconds, whether this tab may edit. */
async function beat() {
  if (!id || beat.busy === visit) return;
  clearTimeout(beatTimer); beat.busy = visit;
  const v = visit, was = editing;
  try {
    const r = await api('edit/' + id, { tab: Save.tab, take: taking }); if (v !== visit) return;
    if (r.editing && r.wanted && was) {        // another tab asked to take over: save first, then let go
      await saved(); if (v !== visit) return;
      await api('edit/' + id, { tab: Save.tab, release: true }); if (v !== visit) return;
      setEditing(false); $('other').querySelector('span').textContent = 'You moved to another tab. This one only shows it.';
    } else {
      if ((r.rev !== Save.rev || Save.stale) && !Save.dirty && !Save.busy) await reload(); if (v !== visit) return;
      if (r.editing && !was && (Save.stale || Save.rev < r.rev)) { /* not before the newest copy is here */ }
      else if (r.editing !== was || $('other').hidden !== r.editing) { setEditing(r.editing); if (taking && r.editing) toast('You can edit here now.'); }
      if (r.editing && !editing) { /* try again at the next beat */ }
      else if (r.editing) { taking = false; $('editHere').disabled = false; $('editHere').textContent = 'Edit here'; if (!was) bringBack(); }
      else if (was) toast('This vlog is now being edited in another tab.');
    }
  } catch (e) { if (v !== visit) return; if (e.status === 404) return showHome(); } finally { if (beat.busy === v) beat.busy = 0; }
  if (v !== visit) return;
  beatTimer = setTimeout(beat, taking ? 400 : editing || beat.slow ? 2000 : 500); beat.slow = true;
}
$('editHere').onclick = () => { taking = true; $('editHere').disabled = true; $('editHere').textContent = 'Saving the other tab…'; beat(); };
/** Show the newest saved copy, unless something was changed here while it was on its way. */
async function reload() {
  const v = visit, g = Save.gen; let d; try { d = await api('project/' + id); } catch { return; } if (v !== visit) return;
  if (g !== Save.gen || Save.dirty || Save.busy || pending()) return;
  P = d.project; Save.stale = false; Save.rev = d.rev; Save.by = d.by; Save.seen = d.by?.seen; Save.dirty = false; lastState = JSON.stringify(P); undos = []; redos = []; refresh(); showSaved();
}
/** Work this browser kept because a save didn't get through. */
function bringBack() {
  if (Save.dirty || Save.busy || pending()) return;
  const found = [];
  try {
    for (const k of Object.keys(localStorage)) if ((k === 'vlog-' + id || k.startsWith(`vlog-${id}-`)) && k !== nook()) {
      let s = null; try { s = JSON.parse(localStorage.getItem(k)); } catch { }
      if (!s?.project) continue;
      const mine = whole({ ...s.project, source: P.source, print: P.print });
      if (key(mine) === key(whole()) || (!s.refused && Save.seen?.[s.tab] >= s.seq)) untuck(k);       // it did get through
      else found.push({ k, s, mine });
    }
  } catch { }
  const f = found.sort((a, b) => (b.s.at || 0) - (a.s.at || 0))[0]; if (!f) return;                  // the newest one; the others wait for their turn
  const use = () => { spare = null; $('kept').hidden = true; if (locked()) return false; change(p => { Object.assign(p, f.mine); }); if (Save.tucked || !Save.dirty) untuck(f.k); return true; };
  if (f.s.rev === Save.rev || (!f.s.refused && f.s.tab === Save.by?.tab)) { if (use()) toast('Brought back changes that hadn\'t been saved.'); return; }
  spare = { use, k: f.k }; $('kept').hidden = false;
}
$('keptYes').onclick = () => { if (spare?.use()) toast('Brought back. Undo switches back.'); };
$('keptNo').onclick = () => { const k = spare?.k; spare = null; $('kept').hidden = true; if (k) untuck(k); bringBack(); };

const order = l => l.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
const newId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---------- cuts, volume and color at a moment ----------

let joined = [];          // every active cut, overlaps joined
function findCuts() {
  const all = [...(P ? live().cuts : []), ...(trial?.cuts || [])].map(c => [Math.max(0, c.start), Math.min(dur, c.end)]).filter(c => c[1] > c[0]).sort((a, b) => a[0] - b[0]);
  joined = []; C.staleCaptions();
  for (const c of all) { const l = joined[joined.length - 1]; if (l && c[0] <= l[1] + .001) l[1] = Math.max(l[1], c[1]); else joined.push(c); }
}
const cutLength = () => joined.reduce((n, c) => n + c[1] - c[0], 0);
function gainAt(t) {
  if (show && !show.m.voice) return 0;
  const db = [...live().volume, ...(trial?.volume || [])].reduce((n, v) => t >= v.start && t < v.end ? n + v.db : n, 0);
  return 10 ** (clamp(db, -40, 20) / 20);   // the same limits as DB_MIN and DB_MAX in export.py
}
function shotAt(t) {
  const s = A?.shots || []; let a = 0, b = s.length - 1;
  while (a < b) { const m = (a + b + 1) >> 1; if (s[m].start <= t + .499 / (A.fps || 30)) a = m; else b = m - 1; }
  return s[a] || null;
}
const gradeNow = shot => (shot && live().shot_grades[shot.id]) || live().grade;
const gradeOf = shot => hover && (!hover.shot || hover.shot === shot?.id) ? hover.grade : trial?.look && shot?.id === trial.look.shot ? trial.look.grade : gradeNow(shot);
/** A moment well inside a shot. */
const inside = s => s.start + Math.min(4, (s.end - s.start) / 2);
/** The moment its small picture shows. */
const middle = s => (s.start + s.end) / 2;

// ---------- picture: video through a 3D color table on the graphics chip ----------

const vids = [$('va'), $('vb')]; let cur = 0;
const V = () => vids[cur];
const view = $('view'); let gl = null, G = null, picTime = 0, hasPic = false;
const N = 33;

function startGL() {
  gl = view.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  if (!gl) { $('frame').classList.add('plain'); toast("This browser can't show colors live. Export still works."); return; }
  const make = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, make(gl.VERTEX_SHADER, `#version 300 es
    uniform float flip; out vec2 uv;
    void main(){ vec2 q = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.); uv = q * .5 + .5; if (flip > .5) uv.y = 1. - uv.y; gl_Position = vec4(q, 0., 1.); }`));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; precision highp sampler3D;
    uniform sampler2D pic; uniform sampler3D lut; uniform float split; uniform vec3 zoom; in vec2 uv; out vec4 color;
    ${LUT_GLSL}
    void main(){ vec3 c = texture(pic, zoom.xy + (uv - zoom.xy) / zoom.z).rgb; color = vec4(uv.x < split ? c : gradeLUT(lut, c), 1.); }`));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { if (gl.isContextLost()) return; console.error(gl.getProgramInfoLog(p)); $('frame').classList.add('plain'); return; }
  gl.useProgram(p);
  gl.uniform1i(gl.getUniformLocation(p, 'pic'), 0); gl.uniform1i(gl.getUniformLocation(p, 'lut'), 1);
  const pic = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, pic);
  for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const small = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, small); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 144, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, small, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const still = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, still);
  for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.bindTexture(gl.TEXTURE_2D, pic);
  G = { pic, still, split: gl.getUniformLocation(p, 'split'), flip: gl.getUniformLocation(p, 'flip'), zoom: gl.getUniformLocation(p, 'zoom'), fbo, luts: new Map(), px: new Uint8Array(256 * 144 * 4) };
  hasPic = false; gl.uniform3f(G.zoom, .5, .5, 1);
}
view.addEventListener('webglcontextlost', e => { e.preventDefault(); G = null; $('frame').classList.add('plain'); });
view.addEventListener('webglcontextrestored', () => { $('frame').classList.remove('plain'); startGL(); tinted.clear(); draw(true); paintLooks(); paint(); });

function useLUT(grade) {
  const k = key(grade); let t = G.luts.get(k);
  gl.activeTexture(gl.TEXTURE1);
  if (t) { G.luts.delete(k); G.luts.set(k, t); gl.bindTexture(gl.TEXTURE_3D, t); }
  else {
    t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, N, N, N, 0, gl.RGB, gl.FLOAT, buildLUT(grade, N));
    for (const [n, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, n, v);
    G.luts.set(k, t);
    if (G.luts.size > 48) { const [old, tex] = G.luts.entries().next().value; gl.deleteTexture(tex); G.luts.delete(old); }
  }
  gl.activeTexture(gl.TEXTURE0);
}
/** Draw the picture. `fresh`: take a new frame from the video; otherwise recolor the one we have. */
function draw(fresh, time) {
  if (!G || !P) return;
  const act = C.pictureAt(), v = act.hold == null ? V() : holdOn(act.hold);     // a freeze-frame shows one moment, a punch-in zooms
  if (act.hold != null && draw.held === act.hold) fresh = false;
  if (act.hold == null && draw.held != null) { draw.held = null; fresh = true; }
  if (fresh && v && v.readyState >= 2 && v.videoWidth) {
    if (view.width !== v.videoWidth || view.height !== v.videoHeight) { view.width = v.videoWidth; view.height = v.videoHeight; }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v);
    if (act.hold != null) { draw.held = act.hold; picTime = act.hold; } else picTime = time ?? v.currentTime;
    hasPic = true;
  }
  C.paintGraphics();
  if (!hasPic) return;
  const shot = shotAt(picTime);
  useLUT(gradeOf(shot));
  gl.uniform1f(G.split, showOriginal ? 2 : split ?? -1); gl.uniform1f(G.flip, 1); gl.uniform3f(G.zoom, act.x, act.y, act.zoom);
  gl.viewport(0, 0, view.width, view.height); gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (shot !== draw.shot) { draw.shot = shot; setTimeout(newShot); }
}
/** The player that has the frozen moment on screen, or null while the spare one goes to get it. */
function holdOn(t) {
  if (!V().seeking && Math.abs(V().currentTime - t) < .06) return V();
  const s = vids[1 - cur]; lined = null;
  if (Math.abs(s.currentTime - t) > .01) { s.pause(); s.currentTime = t; return null; }
  return s.seeking ? null : s;
}
/** Paint small pictures through the same colors as the big one: `source` in `grade`, onto a 256x144 canvas. */
function small(ctx, source, grade) {
  if (!G) { if (source) ctx.drawImage(source, 0, 0, 256, 144); return; }
  if (source) { gl.bindTexture(gl.TEXTURE_2D, G.still); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source); }
  gl.bindFramebuffer(gl.FRAMEBUFFER, G.fbo); gl.viewport(0, 0, 256, 144); gl.uniform1f(G.split, -1); gl.uniform1f(G.flip, 0); gl.uniform3f(G.zoom, .5, .5, 1);
  useLUT(grade); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 256, 144, gl.RGBA, gl.UNSIGNED_BYTE, G.px);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(G.px), 256, 144), 0, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); if (source) gl.bindTexture(gl.TEXTURE_2D, G.pic);
}
const frames = new Set(), stills = new Set();  // small pictures on the page: of the frame on screen, and of shots
const smallCanvas = () => el('canvas', { width: 256, height: 144 });
/** A small picture of the frame on screen, in the colors `grade()` gives. */
function framePic(grade) { const c = smallCanvas(); frames.add({ c, ctx: c.getContext('2d'), grade }); return el('span', { className: 'pic', style: 'display:block' }, c); }
/** A small picture of a shot, in the video's colors or the ones `grade()` gives. */
function shotPic(shot, grade = () => gradeNow(shot)) { const c = smallCanvas(), s = { c, ctx: c.getContext('2d'), shot, grade, k: '' }; stills.add(s); paintStill(s); return el('span', { className: 'pic', style: 'display:block' }, c); }
function paintStill(s) { const img = s.shot && P && thumb(s.shot); if (!img) return; const g = s.grade(), k = key(g); if (s.k === k) return; s.k = k; small(s.ctx, img, g); }
let stillsDue = 0;
function paintStills() { clearTimeout(stillsDue); stillsDue = setTimeout(() => { for (const s of stills) if (s.c.isConnected) paintStill(s); else stills.delete(s); }, 30); }
function newShot() {              // get the next shot's color ready before it's needed
  if (!P) return;
  const i = A.shots.indexOf(draw.shot), n = A.shots[i + 1];
  if (G && n) useLUT(gradeOf(n));
  if (page === 'color') showColor();
}
for (const v of vids) {
  const onFrame = (_, m) => { if (v === V()) draw(true, m.mediaTime); v.requestVideoFrameCallback(onFrame); };
  v.requestVideoFrameCallback?.(onFrame);
  v.addEventListener('loadeddata', () => { if (v === V()) { draw(true); paintLooks(); } });
  v.addEventListener('ended', () => { if (v === V()) pause(); });
  v.addEventListener('pause', () => { if (v === V() && playing && !v.ended) { setTimeout(() => { if (v === V() && playing && v.paused) setPlaying(false); }, 80); } });
  v.addEventListener('seeked', () => {
    if (v !== V()) { if (C.pictureAt().hold != null) draw(true); return; }
    if (wanted != null) { const t = wanted; wanted = null; if (Math.abs(t - v.currentTime) > .001) { v.currentTime = t; return; } }
    draw(true); paintLooks(); moved();
    setTimeout(() => { if (v === V() && !v.seeking && !playing) draw(true); }, 90);   // Safari says it's there a moment before the picture is
  });
}

// ---------- playing: skips cuts and changes volume the way the export will ----------

let show = null;          // a montage on screen: {m, segs: [{start, end, at}], i, length, back}
let playing = false, wanted = null, audio = null, gains = [], lined = null;   // lined: where the spare player is waiting
function startAudio() {
  if (audio) { audio.resume(); return; }
  audio = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  const spare = vids[1 - cur], quiet = () => { if (spare !== V()) spare.pause(); };       // Safari only lets a video play by itself later if a click has started it once
  spare.muted = true; spare.play().then(quiet, () => { }).finally(() => { spare.muted = false; });
  gains = vids.map(v => { const g = audio.createGain(); g.gain.value = 0; audio.createMediaElementSource(v).connect(g).connect(audio.destination); return g; });
}
function setGains(now) {
  if (!audio) return;
  gains.forEach((g, i) => { const to = i === cur ? gainAt(V().currentTime) : 0; if (g.to !== to || now) { g.to = to; g.gain.setTargetAtTime(to, audio.currentTime, .006); } });
}
function setPlaying(on) {
  playing = on; $('play').replaceChildren(icon(on ? 'pause' : 'play')); $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  if (on) requestAnimationFrame(loop); else { C.hush(); vids.forEach(v => v.pause()); lined = null; moved(); paintLooks(); }
}
async function play() {
  if (!V().src || playing) return;
  startAudio();
  if (show) { if (showTime() >= show.length - .06) seekShow(0); }
  else {
  let t = now();
  if (t >= dur - .05) t = 0;
  const c = skipping() && joined.find(c => t >= c[0] - .02 && t < c[1] - .001);
  if (c) t = c[1] >= dur - .05 ? 0 : c[1];
  if (Math.abs(t - now()) > .001) seek(t, true);
  }
  C.warmUp(); setGains(true); setPlaying(true);
  try { await V().play(); } catch (e) { if (e.name !== 'AbortError') { setPlaying(false); toast("The video wouldn't play. Try reloading the page."); } }
}
function pause() { stopTrial(); setPlaying(false); }
const toggle = () => playing ? pause() : play();
const now = () => wanted ?? V().currentTime;
const skipping = () => trial?.kind !== 'inside' && (trial?.cuts?.length || $('skipCuts').checked);
function seek(t, keep) {
  if (!keep) { stopTrial(); show = null; badge(); }
  t = clamp(t, 0, Math.max(0, dur - .04)); lined = null;
  const v = V();
  if (v.seeking) wanted = t; else v.currentTime = t;
  moved();
}
function tick() {
  if (!playing) return;
  const v = V(), t = v.currentTime;
  if (trial && !v.seeking && (show ? showTime() : t) >= trial.until) { const next = trial.next; stopTrial(); if (next) return next(); setPlaying(false); return; }
  if (show) { if (!v.seeking) stepShow(t); }
  else if (!v.seeking && skipping()) {
    const c = joined.find(c => c[1] > t + .001);
    if (c && t >= c[0] - .03) jump(c[1]);
    else if (c && c[0] - t < 3) lineUp(c[1]);
  }
  setGains(); C.syncSound();
}
// A montage plays its clips from the original, in order, the way cuts are skipped.
const showTime = () => { const s = show.segs[show.i]; return s.at + clamp(now() - s.start, 0, s.end - s.start); };
function startShow(m, from = 0) {
  if (playing) setPlaying(false);
  const back = show ? show.back : now(); let at = 0;
  const segs = m.clips.map(c => { const s = { start: c.start, end: Math.min(c.end, dur), at }; at += s.end - s.start; return s; }).filter(s => s.end > s.start);
  if (!segs.length) return false;
  show = { m, segs, i: 0, length: at, back }; badge(); seekShow(from); return true;
}
function seekShow(t) {
  t = clamp(t, 0, show.length - .02); show.i = Math.max(0, show.segs.findLastIndex(s => s.at <= t)); const s = show.segs[show.i];
  seek(s.start + t - s.at, true);
}
function endShow() { if (!show) return; const b = show.back; if (playing) setPlaying(false); show = null; badge(); seek(b); refresh(); }
function stepShow(t) {
  const s = show.segs[show.i], n = show.segs[show.i + 1];
  if (t >= s.end - .03) { if (!n) { if (trial?.next) return trial.next(); stopTrial(); endShow(); return; } show.i++; jump(n.start); }
  else if (n && s.end - t < 3) lineUp(n.start);
}
function badge() {
  const text = showOriginal ? 'Original' : hover ? 'Trying a look' : show ? `Montage: ${show.m.name}` : trial?.label || (C.waiting() ? 'Preview, not added yet' : '');
  $('badge').textContent = text; $('badge').hidden = !text;
}
function lineUp(t) {                // wait at the far side of the next cut, so the join plays without a gap
  if (lined === t || t >= dur - .05) return;
  const s = vids[1 - cur]; s.pause(); s.currentTime = t; lined = t;
}
function jump(t) {
  if (t >= dur - .05) { pause(); return; }
  const s = vids[1 - cur], old = V();
  if (lined === t && !s.seeking && s.readyState >= 3) {
    cur = 1 - cur; lined = null; vids.forEach((v, i) => v.classList.toggle('on', i === cur));
    s.play().catch(() => { }); setGains(true); setTimeout(() => { if (old !== V()) old.pause(); }, 40);
  } else { lined = null; old.currentTime = t; }
}
const byFrame = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
function loop() { if (!playing) return; tick(); if (!playing) return; if (!byFrame) draw(true); else if (C.acting()) draw(); else C.paintGraphics(); moved(); requestAnimationFrame(loop); }
// A hidden tab gets too few turns to skip cuts on time, so it doesn't play.
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (playing) pause(); } else if (id) beat(); });
setInterval(() => { tick(); if (playing && page === 'color' && !document.hidden) paintLooks(); }, 900);
$('va').classList.add('on');

function stopTrial() { if (!trial) return; trial = null; badge(); findCuts(); setGains(); draw(); if (page === 'edits') E.showEdits(); }
/** Play one stretch, then do `next`. */
function playPart(from, until, next) { if (playing) setPlaying(false); trial = { until: Math.min(until, show ? show.length : dur - .05), next, label: '' }; badge(); show ? seekShow(from) : seek(Math.max(0, from), true); play(); }
/** Play an idea the way it would be. `cutOnly`: play just the part that would go. Pressing again stops it. */
function tryIt(s, cutOnly) {
  const same = playing && trial?.kind && trial.id === s.id && (trial.kind === 'inside') === !!cutOnly; if (playing) { stopTrial(); setPlaying(false); } if (same) return; show = null;
  const [a, b] = cutSpan(s), on = status(s) === 'accepted'; let from = Math.max(0, a - 2), until = b + 2, t = { kind: s.kind, id: s.id };
  if (cutOnly) { t.kind = 'inside'; from = a; until = b; t.label = 'This part would go'; }
  else if (s.kind === 'cut') { t.cuts = on ? [] : [{ start: a, end: b }]; if (on) t.cuts = [{ start: a, end: b }]; t.label = 'Playing with the cut'; }
  else if (s.kind === 'volume') { if (!on) t.volume = [{ start: a, end: b, db: s.action.db }]; until = Math.min(b, a + 6); t.label = 'Playing with the new volume'; }
  else if (s.kind === 'look') { t.look = { shot: s.action.shot, grade: corrected(s) }; from = a; until = Math.min(b, a + 6); t.label = 'Playing with the new color'; }
  else { from = a; until = Math.min(b, a + 6); t.label = 'Playing the moment'; }
  trial = { ...t, until: Math.min(until, dur - .05) }; findCuts(); badge();
  seek(from, true); play(); if (page === 'edits') E.showEdits();
}

// ---------- everything that follows the playhead ----------

function moved(follow = true) {
  const t = now();
  $('clock').replaceChildren(clock(show ? showTime() : t, true), el('span', { textContent: ' / ' + clock(show ? show.length : dur) })); C.movedTo(t);
  $('detail').setAttribute('aria-valuenow', t.toFixed(1)); $('detail').setAttribute('aria-valuetext', clock(t));
  C.paintCaptions();
  placeHeads(t, follow); if (!playing && page === 'export') showExport();
}

// ---------- color panel ----------

const SLIDERS = [
  ['Light'], ['exposure', 'Brightness', 'Darker', 'Brighter'], ['contrast', 'Contrast', 'Softer', 'Punchier'], ['highlights', 'Bright areas', 'Calmer', 'Brighter'], ['shadows', 'Dark areas', 'Deeper', 'Lifted'],
  ['Color'], ['warmth', 'Warmer / Cooler', 'Cooler', 'Warmer'], ['tint', 'Green / Pink', 'Greener', 'Pinker'], ['saturation', 'All colors', 'Less', 'More'], ['vibrance', 'Boost dull colors', 'Less', 'More'],
  ['Finish'], ['fade', 'Soft, faded blacks', 'Deeper', 'Faded'], ['denoise', 'Clean up grain (shows in the export)', '', ''], ['strength', 'Amount of the whole look', '', '']];
const FIXED = ['denoise', 'strength'];   // 0..100, the same for every shot
const inputs = {};
let dragFrom = null;
const shotNow = () => shotAt(hasPic ? picTime : now());
const shotScope = () => scope === 'shot' && A.shots.length > 0;
const gradeShown = () => shotScope() ? P.shot_grades[shotNow().id] || P.grade : P.grade;

for (const [k, name, lo, hi] of SLIDERS) {
  if (!name) { $('sliders').append(el('h3', { textContent: k })); continue; }
  const min = FIXED.includes(k) ? 0 : -100, zero = NEUTRAL[k];
  const input = el('input', { type: 'range', id: 's-' + k, min, max: 100, step: 1, title: 'Double-click to reset' }), out = el('output');
  input.style.setProperty('--z', (zero - min) / (100 - min) * 100 + '%');
  if (k === 'denoise' || k === 'strength') input.style.setProperty('--z', '0%');
  const set = v => {
    if (locked()) return showSlider(k);
    dragFrom ||= copy(P);
    if (shotScope()) { const s = shotNow().id; P.shot_grades[s] = { ...(dragFrom.shot_grades[s] || dragFrom.grade), [k]: v }; }
    else {                                // whole video: shots with their own color move by the same amount
      const move = v - dragFrom.grade[k];
      P.grade = { ...dragFrom.grade, [k]: v };
      for (const [s, g] of Object.entries(dragFrom.shot_grades)) P.shot_grades[s] = { ...g, [k]: FIXED.includes(k) ? v : clamp(g[k] + move, -100, 100) };
    }
    hover = null; stopTrial(); C.stale(); draw(); showSlider(k);
  };
  const done = () => { if (dragFrom) { dragFrom = null; commit(); } };
  input.addEventListener('input', () => set(+input.value));
  input.addEventListener('change', done);
  input.addEventListener('dblclick', () => { set(zero); done(); });
  inputs[k] = { input, out, min };
  $('sliders').append(el('div', { className: 'sl' }, Object.assign(el('label', { textContent: name }), { htmlFor: 's-' + k }), out, input, lo ? el('div', { className: 'ends' }, el('small', { textContent: lo }), el('small', { textContent: hi })) : null));
}
$('sliders').append(el('p', { className: 'dim', textContent: 'Double-click a slider to reset it.', style: 'margin-top:8px' }));
function showSlider(k) {
  const v = Math.round(gradeShown()[k]), { input, out, min } = inputs[k];
  input.value = v; input.style.setProperty('--p', (v - min) / (100 - min) * 100 + '%'); out.textContent = min < 0 && v > 0 ? '+' + v : v;
}

const looks = () => {
  const out = [{ id: 'original', name: 'Original', why: 'No color changes', grade: { ...NEUTRAL } }, ...(A?.grades || [])], names = new Set(out.map(g => g.name.toLowerCase()));
  return [...out, ...PRESETS.filter(p => !names.has(p.name.toLowerCase()))];
};
const lookFor = (g, shot) => ({ ...NEUTRAL, ...(shot && g.shot_grades?.[shot.id] || g.grade) });
let cards = [];
function buildLooks() {
  const own = new Set((A?.grades || []).map(g => g.id));
  cards = [...looks()].sort((a, b) => (a.id === 'original') - (b.id === 'original')).map(g => {
    const grade = () => lookFor(g, shotNow()), name = el('b'), b = el('button', { type: 'button', className: 'look', title: g.why || '', data: { look: g.id } }, framePic(grade), name);
    const point = on => { const next = on ? { shot: shotNow()?.id, grade: grade() } : null; if (!hover && !next) return; hover = next; badge(); draw(); };
    b.onpointerenter = e => { if (e.pointerType !== 'touch') point(true); }; b.onpointerleave = b.onblur = () => point(false); b.onfocus = () => { if (b.matches(':focus-visible')) point(true); };
    b.onclick = () => {
      hover = null; badge(); if (locked()) return draw();
      const one = shotScope(), shot = shotNow()?.id;
      change(p => one ? wearOne(p, g, shot) : wear(p, g), `${g.name} is on ${one ? `shot ${shotNumber()}` : 'the whole video'}.`);
      draw();
    };
    return { g, b, name, best: own.has(g.id) };
  });
  const best = cards.filter(c => c.best); $('looksLab').hidden = $('looks').hidden = !best.length;
  $('looks').replaceChildren(...best.map(c => c.b)); $('moreLooks').replaceChildren(...cards.filter(c => !c.best).map(c => c.b)); paintLooks();
}
/** The frame on screen, in each small picture that shows it. */
function paintLooks() {
  if (!G || !hasPic || !P) return;
  for (const f of frames) { if (!f.c.isConnected) { frames.delete(f); continue; } if (f.c.offsetParent) small(f.ctx, null, f.grade()); }
}
/** Clear frames to judge a look by: spread over the video, without the nearly black ones. */
function judges() {
  if (!A) return [];
  if (judges.of === A) return judges.list;
  const ok = (A?.shots || []).filter(s => s.luma >= .06 && s.end - s.start > .6), list = [];
  for (let i = 0; i < 5; i++) { const l = ok.filter(s => middle(s) >= dur * i / 5 && middle(s) < dur * (i + 1) / 5).sort((a, b) => b.luma - a.luma); if (l[0]) list.push(l[0]); }
  for (const s of [...ok].sort((a, b) => b.end - b.start - a.end + a.start)) if (list.length < 5 && !list.includes(s)) list.push(s);
  judges.of = A; return judges.list = list.sort((a, b) => a.start - b.start);
}
const clearest = () => [...judges()].sort((a, b) => b.luma - a.luma)[0];
const shotNumber = (s = shotNow()) => A.shots.indexOf(s) + 1;
/** Is exactly this look on, with the fixes that were decided? */
function worn(g) { if (key(P.grade) !== key(lookFor(g))) return false; const p = { grade: P.grade, shot_grades: {}, decisions: { ...P.decisions } }; wear(p, g); return key(p.shot_grades) === key(P.shot_grades) && key(p.decisions) === key(P.decisions); }
function wornOne(g, shot) { const p = { grade: P.grade, shot_grades: {}, decisions: { ...P.decisions } }; wearOne(p, g, shot); return key(p.shot_grades[shot]) === key(gradeShown()); }
/** What the color is called: a look, a look with a few sliders moved, the person's own mix, or null: nothing picked yet. */
function colorName() {
  const g = lookNow(), plain = key(P.grade) === key(NEUTRAL); if (plain) return Object.keys(P.shot_grades).length ? { name: 'Your own mix', why: 'Some shots have their own color.' } : null;
  if (g) return { ...g, own: !worn(g) && Object.keys(P.shot_grades).some(k => key(P.shot_grades[k]) !== key(lookFor(g, { id: k })) && !fixes(P, k).some(s => P.decisions[s.id] === 'accepted')) };
  const near = looks().map(g => [g, Object.keys(NEUTRAL).filter(k => Math.round(lookFor(g)[k]) !== Math.round(P.grade[k])).length]).filter(x => x[0].id !== 'original' && x[1] <= 3).sort((a, b) => a[1] - b[1])[0];
  return near ? { ...near[0], own: true } : { name: 'Your own mix', why: 'Pick a look to start over, or keep fine-tuning.' };
}
function showColor() {
  if (!P || page !== 'color') return;
  if (cards.length) showDock();
  if (dragFrom) return;
  const shot = shotNow(), own = shot && P.shot_grades[shot.id], shots = A.shots.length, n = shotNumber(shot), look = colorName(), fix = shot && fixes(P, shot.id)[0], fixed = fix && status(fix);
  $('lookName').textContent = look ? look.name + (look.own ? ', your version' : '') : 'Start here: pick a look';
  $('lookWhy').textContent = look ? (look.why || 'Every shot in the same style.').replace(/ Each shot.*/, '') : 'Point at one to see it on the big picture. Click to keep it. Edits come next.';
  const dark = shot && shot.luma < .06 && clearest();
  $('darkTip').hidden = !dark;
  if (dark) fill($('darkTip'), JSON.stringify([shot.id, fixed, look?.name, editing]), () => [el('span', { textContent: 'This shot is so dark that the looks come out almost the same. Judge by a brighter one.' }),
    el('div', { className: 'chips', style: 'margin:0' }, btn('Show a brighter shot', 'small', () => seek(middle(clearest())), null, { id: 'brighter' }), fix && !fixed && btn('Fix this shot', 'small', () => change(p => put(p, fix, true), `Shot ${n} is handled.`), null, { id: 'fixShot', disabled: !editing })),
    fixed && fixed !== 'rejected' && el('span', { className: 'dim', textContent: fixed === 'auto' ? `${look?.name || 'Your color'} already handles this shot.` : 'This shot is handled.' })]);
  const j = judges(); $('judge').hidden = j.length < 2;
  fill($('judge'), JSON.stringify([id, j.map(s => s.id), shot?.id]), () => j.map(s => el('button', { type: 'button', 'aria-pressed': String(s === shot), 'aria-label': 'Judge by the shot at ' + clock(s.start), title: 'Judge by this shot', data: { f: 'j' + s.id }, onclick: () => seek(middle(s)) }, shotPic(s))));
  $('scopeShot').disabled = !shots; if (!shots) scope = 'all'; $('scopeShot').textContent = shots ? `Only shot ${n}` : 'Only this shot';
  $('scopeAll').setAttribute('aria-checked', scope === 'all'); $('scopeShot').setAttribute('aria-checked', scope === 'shot'); $('scopeAll').tabIndex = scope === 'all' ? 0 : -1; $('scopeShot').tabIndex = scope === 'shot' ? 0 : -1;
  const note = $('scopeNote'); note.hidden = scope !== 'shot';
  if (scope === 'shot') {
    const g = lookNow(), matched = own && g?.shot_grades?.[shot.id] && key(own) === key(lookFor(g, shot));
    fill(note, JSON.stringify([n, shots, !!own, matched, g?.name]), () => [`Shot ${n} of ${shots}. ${matched ? `Adjusted by ${g.name} to match the rest.` : own ? 'It has its own color. ' : 'It follows the whole video.'}`,
      own && !matched && el('button', { type: 'button', className: 'link', textContent: 'Match the whole video', onclick: () => change(p => { const g = lookNow(p); if (g?.shot_grades?.[shot.id]) p.shot_grades[shot.id] = lookFor(g, shot); else delete p.shot_grades[shot.id]; for (const s of fixes(p, shot.id)) if (p.decisions[s.id] === 'accepted') delete p.decisions[s.id]; }, `Shot ${n} matches the rest again.`) })]);
  }
  for (const k in inputs) showSlider(k);
  const first = cards.find(c => c.best);
  for (const c of cards) {
    const on = shotScope() ? wornOne(c.g, shot.id) : c.g.id === 'original' ? !look && !!undos.length : worn(c.g), tag = !look && c === first;
    c.b.setAttribute('aria-pressed', on); if (c.k !== [on, tag] + '') { c.k = [on, tag] + ''; c.name.replaceChildren(...some([c.g.name, on ? icon('check') : tag && el('span', { className: 'tag', textContent: 'Suggested' })])); }
  }
  paintStills();
}
const showDock = () => dock('color' + !!colorName(), compare, splitBtn, colorName() && btn('Next: Edits', 'primary big', () => setTab('edits')));
$('scopeAll').onclick = () => { scope = 'all'; showColor(); };
$('scopeShot').onclick = () => { scope = 'shot'; showColor(); };
$('scopeAll').parentNode.addEventListener('keydown', e => { if (/^Arrow(Left|Right)$/.test(e.key) && !$('scopeShot').disabled) { e.preventDefault(); e.stopPropagation(); (scope === 'all' ? $('scopeShot') : $('scopeAll')).click(); (scope === 'all' ? $('scopeAll') : $('scopeShot')).focus(); } });

function original(on) { if (showOriginal === on) return; showOriginal = on; badge(); draw(); }
// These two stay the same buttons all the time, so holding one is never interrupted.
const compare = btn('Original', 'big', null, 'C', { id: 'compare', title: 'Hold to see the original (C)' }), splitBtn = btn('Split', 'big', () => setSplit(split == null ? .5 : null), 'V', { id: 'splitBtn', title: 'Original on the left, your color on the right (V)' });
compare.addEventListener('pointerdown', e => { e.target.setPointerCapture(e.pointerId); original(true); });
for (const n of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) compare.addEventListener(n, () => original(false));
compare.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); original(true); } });
compare.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); original(false); } });

function setSplit(v) { split = v == null ? null : clamp(v, .02, .98); $('split').hidden = split == null; splitBtn.setAttribute('aria-pressed', split != null); if (split != null) { $('split').style.left = split * 100 + '%'; $('split').setAttribute('aria-valuenow', Math.round(split * 100)); } draw(); }
drag($('split'), e => { const r = $('frame').getBoundingClientRect(); setSplit((e.clientX - r.left) / r.width); });
$('split').addEventListener('keydown', e => { const d = { ArrowLeft: -.02, ArrowRight: .02 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); setSplit(split + d); } });
function drag(node, move, up, down) {
  node.addEventListener('pointerdown', e => { if (e.button || down?.(e) === false) return; node.setPointerCapture(e.pointerId); node.dragging = true; move(e); });
  node.addEventListener('pointermove', e => { if (node.dragging) move(e); });
  for (const n of ['pointerup', 'pointercancel']) node.addEventListener(n, e => { if (node.dragging) { node.dragging = false; up?.(e); } });
}

// ---------- edits panel ----------

const own = c => c.from === 'manual' || c.from === 'make';
const trims = new Map();      // where an undecided cut was nudged to
const cutSpan = s => { const c = s.kind === 'cut' && P.cuts.find(c => c.from === s.id); return c ? [c.start, c.end] : trims.get(s.id) || s.action?.cut || [s.start, s.end]; };
const known = new Map();      // status of each color suggestion, until something changes
/** accepted, rejected, auto (the chosen look already does it), or undefined: not decided. */
function status(s) {
  if (P.decisions[s.id] || s.kind !== 'look') return P.decisions[s.id];
  if (!known.has(s.id)) {
    const shot = s.action.shot, own = P.shot_grades[shot], gap = (a, b) => Object.keys(NEUTRAL).map(k => Math.round((a[k] ?? NEUTRAL[k]) - (b[k] ?? NEUTRAL[k]))).join();
    known.set(s.id, own && (A.grades.some(g => g.shot_grades?.[shot] && gap(own, P.grade) === gap(g.shot_grades[shot], g.grade)) || key({ ...NEUTRAL, ...own }) === key({ ...NEUTRAL, ...s.action.grade })) ? 'auto' : undefined);
  }
  return known.get(s.id);
}
const lookNow = (p = P) => looks().find(g => key(lookFor(g)) === key(p.grade));
/** A color suggestion as an adjustment on top of a look (`g`), or of the person's own mix. The suggestion was worked out against the first look. */
function corrected(s, p = P, g = lookNow(p)) {
  const shot = { id: s.action.shot }, whole = { ...NEUTRAL, ...s.action.grade }, base = A.grades[0] && lookFor(A.grades[0]), on = g ? lookFor(g) : p.grade;
  if (g?.shot_grades?.[shot.id]) return lookFor(g, shot);                  // this look was made with the fix in it
  if (key(on) === key(NEUTRAL) || !base) return whole;
  return Object.fromEntries(Object.keys(NEUTRAL).map(k => [k, k === 'strength' ? on[k] : clamp(on[k] + whole[k] - base[k], FIXED.includes(k) ? 0 : -100, 100)]));
}
const fixes = (p, shot) => A.suggestions.filter(s => s.kind === 'look' && (!shot || s.action.shot === shot));
/** Put a look on the whole video. Fixes that were accepted go on top; skipped ones stay out; Original means no color at all. */
function wear(p, g) {
  p.grade = lookFor(g); p.shot_grades = Object.fromEntries(Object.keys(g.shot_grades || {}).map(k => [k, lookFor(g, { id: k })]));
  for (const s of fixes(p)) {
    if (p.decisions[s.id] === 'rejected') delete p.shot_grades[s.action.shot];
    else if (p.decisions[s.id] === 'accepted') { if (g.id === 'original') delete p.decisions[s.id]; else p.shot_grades[s.action.shot] = corrected(s, p, g); }
  }
}
/** Put a look on one shot. An accepted fix goes on top, and a skipped one stays out. */
function wearOne(p, g, shot) {
  const fix = fixes(p, shot).find(s => p.decisions[s.id] === 'accepted');
  p.shot_grades[shot] = lookFor(g, fixes(p, shot).some(s => p.decisions[s.id] === 'rejected') ? null : { id: shot });
  if (fix) { if (g.id === 'original') delete p.decisions[fix.id]; else p.shot_grades[shot] = corrected(fix, p, g); }
}
/** This shot's color if the fix weren't there. */
const without = s => ['accepted', 'auto'].includes(status(s)) ? P.grade : gradeNow({ id: s.action.shot });
/** Every idea, with cuts where they are now. */
function ideas() { return shown ||= order(A.suggestions.map(s => { if (s.kind !== 'cut') return s; const [start, end] = cutSpan(s); return { ...s, start, end }; })); }
let shown = null;

function put(p, s, yes) {                  // the one place a suggestion turns into an edit
  p.cuts = p.cuts.filter(c => c.from !== s.id); p.volume = p.volume.filter(v => v.from !== s.id);
  if (s.kind === 'look') { const g = lookNow(p), shot = s.action.shot, own = !yes && yes !== false && g?.shot_grades?.[shot]; if (own) p.shot_grades[shot] = lookFor(g, { id: shot }); else if (p.decisions[s.id] === 'accepted' || status(s) === 'auto') delete p.shot_grades[shot]; }
  if (yes == null) { delete p.decisions[s.id]; return; }
  p.decisions[s.id] = yes ? 'accepted' : 'rejected';
  if (!yes) return;
  if (s.kind === 'cut') { const [a, b] = trims.get(s.id) || s.action?.cut || [s.start, s.end]; p.cuts = order([...p.cuts, { id: 'c-' + s.id, start: a, end: b, from: s.id }]); }
  if (s.kind === 'volume') p.volume = order([...p.volume, { id: 'v-' + s.id, start: s.start, end: s.end, db: s.action.db, from: s.id }]);
  if (s.kind === 'look') p.shot_grades[s.action.shot] = corrected(s, p);
}
function removeCut(i) { change(p => { p.cuts = p.cuts.filter(c => c.id !== i); }, 'Cut put back.'); if (sel === i) choose(null); }
/** Mark one idea or cut as the chosen one, or none. */
function choose(i) { sel = i; paint(); }
function openCut(c) { if (own(c)) return E.pickOwn(c, true); const s = A.suggestions.find(s => s.id === c.from); if (s) E.pick(s, true); }
function nudge(s, side, by) {
  if (locked()) return; let [a, b] = cutSpan(s);
  if (side === 'start') a = clamp(a + by, 0, b - .05); else b = clamp(b + by, a + .05, dur);
  if (P.cuts.some(c => c.from === s.id)) change(p => { const c = p.cuts.find(c => c.from === s.id); c.start = a; c.end = b; order(p.cuts); });
  else { trims.set(s.id, [a, b]); refresh(); }
  seek(side === 'start' ? a : b);
}

/** Start marking a cut at a time, or forget about it (null). */
function startCut(t) {
  markIn = t; const on = t != null, b = $('markIn'); b.setAttribute('aria-pressed', on);
  b.children[1].textContent = on ? 'End the cut' : 'Start a cut'; b.lastElementChild.textContent = on ? 'O' : 'I'; b.title = on ? 'End the cut at the playhead (O). Esc cancels.' : 'Start a cut at the playhead (I)'; paint();
}
function setIn() { if (locked() || !dur) return; if (show) endShow(); startCut(now()); toast('Go to where the cut should end, then press O. Esc cancels.'); }
function setOut() {
  if (locked()) return;
  if (markIn == null) return toast('Press I where the cut should start first.');
  const a = Math.min(markIn, now()), b = Math.max(markIn, now());
  if (b - a < .05) return toast('Move a little further first, then press O.');
  const c = { id: newId(), start: a, end: b, from: 'manual' };
  startCut(null); change(p => { p.cuts = order([...p.cuts, c]); }, `Cut ${secs(b - a)}.`); E.pickOwn(c, true);
}
$('markIn').onclick = () => markIn == null ? setIn() : setOut();
/** A montage of the best moments, about 30 seconds, without asking anybody. */
function makeRecap() {
  if (locked()) return; const l = E.moments().filter(s => status(s) !== 'rejected'), clips = []; let long = 0;
  for (const s of [...l].sort((a, b) => (status(b) === 'accepted') - (status(a) === 'accepted') || b.confidence - a.confidence)) {
    if (long >= 28) break; let end = Math.min(s.end, s.start + 5); const w = A.words.find(w => w.start < end && w.end > end); if (w) end = Math.min(dur, w.end + .1);      // never stop inside a word
    if (clips.some(c => s.start < c.end && end > c.start)) continue; clips.push({ start: s.start, end }); long += end - s.start;
  }
  if (!clips.length) return toast('There are no best moments to use yet.');
  const m = { id: newId(), name: 'Recap', clips: clips.sort((a, b) => a.start - b.start), transition: 'flash', title: '', music: 'kit/music/bed-upbeat.wav', music_db: -16, voice: true, use: 'front', graphics: [] };
  change(p => { (p.montages ||= []).push(m); }, `${secs(long)} recap added to the start.`); C.openMontage(m.id);
}

/** Save, then start a job for this same project. If it was left meanwhile, nothing is sent. */
async function send(what, body) {
  const v = visit, pid = id;
  try { await saved(); if (v !== visit) return; const j = await api(what + '/' + pid, body); if (v === visit) setJob(j); } catch (e) { if (v === visit) toast(e.message); }
}
// ---------- timeline ----------

const detail = $('detail'), over = $('overview'), dc = detail.querySelector('canvas'), oc = over.querySelector('canvas');
let pps = 20, view0 = 0, W = 1000, paintDue = false, edge = null; const thumbs = new Map();
const maxStart = () => Math.max(0, dur - W / pps);
const X = t => (t - view0) * pps;
function setZoom(v, about = now()) {
  const fit = W / Math.max(1, dur), top = Math.max(160, fit * 2), x = X(about);
  pps = fit * (top / fit) ** (v / 100); $('zoom').value = v;
  view0 = clamp(about - (x >= 0 && x <= W ? x : W / 2) / pps, 0, maxStart()); paint();
}
$('zoom').oninput = () => setZoom(+$('zoom').value);
function placeHeads(t, follow) {
  if (!dur) return;
  const x = X(t);
  if (follow && !detail.dragging && (x < 0 || x > W * (playing ? .85 : 1))) { view0 = clamp(t - W / pps * (playing ? .15 : .5), 0, maxStart()); paint(); }
  detail.querySelector('.head').style.transform = `translateX(${X(t)}px)`;
  over.querySelector('.head').style.transform = `translateX(${t / dur * W}px)`;
  const w = over.querySelector('.window'); w.style.width = Math.max(6, Math.min(1, W / pps / dur) * W) + 'px'; w.style.transform = `translateX(${view0 / dur * W}px)`;
}
function paint() { if (!paintDue) { paintDue = true; requestAnimationFrame(() => { paintDue = false; if (P && dur) { paintDetail(); paintOver(); placeHeads(now()); } }); } }
function fit(c) { const r = c.parentNode.getBoundingClientRect(), d = devicePixelRatio || 1, w = Math.round(r.width * d), h = Math.round(r.height * d); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } const g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height); return [g, r.width, r.height]; }
new ResizeObserver(() => { W = detail.clientWidth || W; if (dur) { view0 = clamp(view0, 0, maxStart()); paint(); } }).observe(detail);
function thumb(shot) {
  const k = id + shot.id; let i = thumbs.get(k);
  if (!i) { i = new Image(); thumbs.set(k, i); i.onload = () => { paint(); paintStills(); }; if (shot.thumb) i.src = `/media/${id}/${shot.thumb}`; }
  return i.complete && i.naturalWidth ? i : null;
}
const tinted = new Map();     // shot -> its picture in the colors it has now
/** At most a few new ones each time, so a slider or a scroll never waits for them. */
function tint(shot, budget) {
  const img = thumb(shot); if (!img) return null; let t = tinted.get(shot.id); const g = gradeNow(shot), k = id + key(g);
  if (t?.k !== k) {
    if (budget.n < 1 || dragFrom) { budget.more = true; return t?.c || img; }
    budget.n--; if (!t) tinted.set(shot.id, t = { c: smallCanvas() }); t.k = k; small(t.c.getContext('2d'), img, g);
  }
  return t.c;
}
let hatch;
function stripes(g) {
  if (!hatch) { const c = el('canvas', { width: 8, height: 8 }), h = c.getContext('2d'); h.strokeStyle = 'rgba(255,255,255,.2)'; h.lineWidth = 1.2; h.beginPath(); for (const o of [-8, 0, 8]) { h.moveTo(o - 1, 9); h.lineTo(o + 9, -1); } h.stroke(); hatch = c; }
  return g.createPattern(hatch, 'repeat');
}
/** The sound as bars. `gain`: how much louder or quieter it's set at a time. `lit`: which part to show bright. */
function wave(g, w, y, h, t0, perPx, gain = () => 1, lit = () => false) {
  const p = A.peaks; if (!p.length) return;
  const loud = A.loud ||= Math.max(.02, [...p].sort((a, b) => a - b)[Math.floor(p.length * .995)]);
  for (let x = 0; x < w; x += 3) {
    const s = t0 + x * perPx, a = Math.floor(s * 10), b = Math.max(a + 1, Math.floor((t0 + (x + 3) * perPx) * 10)); let m = 0;
    for (let i = a; i < b && i < p.length; i++) if (p[i] > m) m = p[i];
    const k = Math.max(1, Math.min(1, Math.sqrt(m / loud) * gain(s)) * h); g.fillStyle = lit(s) ? '#f1f1f1' : '#808080'; g.fillRect(x, y + (h - k) / 2, 2, k);
  }
}
const RULER = 18, VIDEO = 48, WORDS = 88, SOUND = 106, ADDED = 142;      // where each row starts, see app.css
const clip = (g, text, room) => { if (g.measureText(text).width <= room) return text; let n = Math.floor(text.length * room / g.measureText(text).width); while (n > 2 && g.measureText(text.slice(0, n).trimEnd() + '…').width > room) n--; return n > 2 ? text.slice(0, n).trimEnd() + '…' : ''; };
function paintDetail() {
  const [g, w, h] = fit(dc), t1 = view0 + w / pps, font = '-apple-system, sans-serif', project = live();
  const step = [.1, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => s * pps > 74) || 1200;
  g.font = '11px ' + font; g.textBaseline = 'middle';
  for (let t = Math.floor(view0 / step) * step; t < t1; t += step) { g.fillStyle = '#b0b0b0'; g.fillText(clock(t, step < 1), X(t) + 5, 8); g.fillStyle = '#4a4a4a'; g.fillRect(Math.round(X(t)), 0, 1, 15); }
  const budget = { n: 3, more: false };
  for (const s of A.shots) {
    if (s.end < view0 || s.start > t1) continue;
    const a = X(s.start), b = X(s.end), left = Math.max(0, a), pic = tint(s, budget), tw = 71;
    g.fillStyle = '#262626'; g.fillRect(a, VIDEO, b - a, 58); g.save(); g.beginPath(); g.rect(a, VIDEO, b - a, 58); g.clip();
    if (pic) g.drawImage(pic, left + 2, VIDEO, tw, 40);
    if (b - left > 210) { g.fillStyle = '#b0b0b0'; g.font = '12px ' + font; g.fillText(`Shot ${A.shots.indexOf(s) + 1}, ${secs(s.end - s.start)}`, left + 83, VIDEO + 32); }
    g.restore(); if (a > 0) { g.fillStyle = '#141414'; g.fillRect(Math.round(a), VIDEO, 2, 58); }
  }
  if (budget.more) setTimeout(paint, 40);
  const vol = project.volume, near = vol.filter(v => v.end > view0 && v.start < t1), at = t => near.reduce((n, v) => t >= v.start && t < v.end ? n + v.db : n, 0);
  wave(g, w, SOUND, 34, view0, 1 / pps, t => near.length ? 10 ** (at(t) / 20) : 1, t => near.some(v => t >= v.start && t < v.end));
  g.fillStyle = '#cfcfcf'; g.font = '11.5px ' + font;
  if (pps > 2) for (let i = 0; i < A.lines.length; i++) {          // what's said, with neighbouring lines joined until there's room to read
    const l = A.lines[i]; let end = l.end, text = l.text.trim();
    while (A.lines[i + 1] && A.lines[i + 1].start - end < 1.5 && (end - l.start) * pps < 130) { i++; end = A.lines[i].end; text += ' ' + A.lines[i].text.trim(); }
    if (end < view0 || l.start > t1) continue;
    const a = Math.max(0, X(l.start)), room = X(end) - 10 - a; if (room > 30) g.fillText(clip(g, text, room), a + 3, WORDS + 9);
  }
  const box = (a, b, on, maybe) => {
    const x = X(a), wide = Math.max(3, (b - a) * pps), col = on ? '#5aa7f0' : '#bdbdbd';
    g.fillStyle = maybe ? 'rgba(12,12,12,.35)' : 'rgba(12,12,12,.82)'; g.fillRect(x, VIDEO, wide, 92); if (!maybe) { g.fillStyle = stripes(g); g.fillRect(x, VIDEO, wide, 92); }
    if (maybe) { g.strokeStyle = col; g.lineWidth = 2; g.setLineDash([5, 4]); g.strokeRect(x + 1, VIDEO + 1, Math.max(1, wide - 2), 90); g.setLineDash([]); return; }
    g.fillStyle = col; for (const e of [x, x + wide - 2]) { g.fillRect(e, VIDEO, 2, 92); if (on || wide > 40) { g.beginPath(); g.roundRect(e - 2, VIDEO + 34, 6, 24, 3); g.fill(); } }
    if (wide > 64) { const t = secs(b - a); g.font = '600 12px ' + font; const tw = g.measureText(t).width; g.fillStyle = '#0f0f0f'; g.beginPath(); g.roundRect(x + wide / 2 - tw / 2 - 6, VIDEO + 37, tw + 12, 18, 4); g.fill(); g.fillStyle = '#f1f1f1'; g.fillText(t, x + wide / 2 - tw / 2, VIDEO + 46.5); }
  };
  for (const c of project.cuts) if (c.end > view0 && c.start < t1) box(c.start, c.end, sel === c.id || sel === c.from);
  const s = ideas().find(s => s.id === sel); if (s?.kind === 'cut' && status(s) !== 'accepted') box(s.start, s.end, true, true);
  if (markIn != null) box(Math.min(markIn, now()), Math.max(markIn, now()) + 2 / pps, true, true);
  g.font = '600 12px ' + font;
  for (const kind of ['music', 'graphics']) {
    const chosen = C.picked(kind);
    for (const s of [...(project[kind] || [])].sort((a, b) => (a.id === chosen) - (b.id === chosen))) {
      if (s.end < view0 || s.start > t1) continue;
      const a = X(s.start), b = Math.max(a + 24, X(s.end)), on = s.id === chosen, idea = C.waiting() && key(P[kind]?.find(x => x.id === s.id)) !== key(s), music = kind === 'music', from = Math.max(0, a), name = C.nameOf(kind, s);
      g.fillStyle = music ? '#4a4a4a' : '#dcdcdc'; g.beginPath(); g.roundRect(a, ADDED, b - a, 21, 6); g.fill();
      if (on || idea) { g.strokeStyle = '#5aa7f0'; g.lineWidth = 2; if (idea) g.setLineDash([5, 3]); g.stroke(); g.setLineDash([]); }
      g.fillStyle = music ? '#f1f1f1' : '#141414'; g.fillText(music ? '♪' : 'T', from + 8, ADDED + 11);
      if (b - from > 60) g.fillText(clip(g, name, b - from - 32), from + 23, ADDED + 11);
      else if (!music) { g.fillStyle = '#f1f1f1'; g.fillText(clip(g, name, 110), b + 6, ADDED + 11); }
    }
  }
  $('gfxNone').hidden = !!(project.graphics?.length || project.music?.length); paintMarks(t1);
}
const marks = new Map();      // idea -> its button on the timeline
const markIcon = s => ({ cut: 'cut', highlight: 'star', look: 'color', volume: s.action?.db > 0 ? 'up' : 'down' })[s.kind];
function paintMarks(t1) {
  let edge = -99; const seen = new Set();
  for (const s of ideas()) {
    if (Math.max(s.end, s.start + 26 / pps) < view0 || s.start > t1) continue;
    const span = s.kind === 'volume' || s.kind === 'cut', star = s.kind === 'highlight', st = status(s); let x = X(s.start); if (x < 2 && span) x = 2;
    if (!star && x < edge + 2 && x > edge - 28) x = edge + 2; const w = span ? Math.max(26, X(s.end) - x) : 26; if (!star) edge = x + 26;
    let m = marks.get(s.id); seen.add(s.id);
    if (!m) { m = { b: el('button', { type: 'button', tabIndex: -1, data: { id: s.id }, onpointerdown: e => e.stopPropagation(), onclick: () => E.pick(s, true) }) }; marks.set(s.id, m); $('marks').append(m.b); }
    m.b.style.left = x + 'px'; m.b.style.width = w + 'px';
    const k = [st, s.id === sel, w > 76, w > 50, w > 76 && span && secs(s.end - s.start)].join(); if (m.k === k) continue; m.k = k;
    m.b.className = `mark ${{ cut: 'cutm', highlight: 'starm', volume: 'vol', look: 'lk' }[s.kind]} ${{ accepted: 'yes', auto: 'yes', rejected: 'no' }[st] || 'todo'}${s.id === sel ? ' on' : ''}`;
    m.b.title = s.title + (st ? st === 'rejected' ? ' (skipped)' : ' (done)' : ''); m.b.setAttribute('aria-label', `${clock(s.start)}, ${m.b.title}`);
    m.b.replaceChildren(...some([icon(markIcon(s)), w > 76 && el('span', { textContent: s.kind === 'cut' ? `Cut ${secs(s.end - s.start)}` : s.action.db > 0 ? 'Louder' : 'Quieter' }), st && st !== 'rejected' && w > 50 && icon('check')]));
  }
  for (const [i, m] of marks) if (!seen.has(i)) { m.b.remove(); marks.delete(i); }
}
function paintOver() {
  const [g, w, h] = fit(oc), k = w / dur;
  wave(g, w, 4, h - 8, 0, 1 / k);
  g.fillStyle = '#0d0d0d'; for (const c of joined) g.fillRect(c[0] * k, 0, Math.max(2, (c[1] - c[0]) * k), h);
  g.fillStyle = '#f1f1f1'; for (const s of ideas()) if (s.kind !== 'highlight' && !status(s)) g.fillRect(s.start * k, 0, 2, 4);
  for (const x of live().graphics || []) g.fillRect(x.start * k, h - 4, 4, 4);
}
const timeAt = e => clamp(view0 + (e.clientX - detail.getBoundingClientRect().left) / pps, 0, dur);
function edgeAt(e) {
  const r = detail.getBoundingClientRect(), x = e.clientX - r.left; if (e.clientY - r.top < VIDEO || e.clientY - r.top > ADDED) return null;
  let best = null, near = 12;
  for (const c of P.cuts) for (const side of ['start', 'end']) { const d = Math.abs(X(c[side]) - x) - (sel === c.id || sel === c.from ? 1.5 : 0); if (d < near) { near = d; best = { id: c.id, side, from: c.from }; } }
  const s = sel && ideas().find(s => s.id === sel);
  if (s && s.kind === 'cut' && status(s) !== 'accepted') for (const side of ['start', 'end']) if (Math.abs(X(s[side]) - x) < near) best = { accept: s, side };
  return best;
}
drag(detail, e => {
  if (bar) return dragBar(e);
  const t = timeAt(e);
  if (!edge) return seek(t);
  if (!editing) return;
  if (edge.accept) { put(P, edge.accept, true); edge = { id: 'c-' + edge.accept.id, side: edge.side, from: edge.accept.id }; }
  const c = P.cuts.find(c => c.id === edge.id); if (!c) return;
  c[edge.side] = edge.side === 'start' ? Math.min(t, c.end - .05) : Math.max(t, c.start + .05);
  C.stale(); shown = null; findCuts(); showLength(); seek(c[edge.side]); paint();
}, () => { if (bar) { const went = bar.going; bar = null; if (went && editing) commit(); } if (edge) { edge = null; if (editing) { order(P.cuts); commit(); } } }, e => {
  if (!P) return false;
  bar = barAt(e); if (bar) { if (playing) pause(); C.pick(bar.kind, bar.id); return; }
  edge = editing ? edgeAt(e) : null;
  if (edge) { if (playing) pause(); if (!edge.accept) { const c = P.cuts.find(c => c.id === edge.id); openCut(c); } }
});
detail.addEventListener('pointermove', e => { if (detail.dragging || !P) return; const b = barAt(e); detail.style.cursor = b ? (b.side === 'move' ? 'grab' : 'ew-resize') : edgeAt(e) ? 'ew-resize' : ''; detail.title = b ? C.nameOf(b.kind, b.item) : ''; });
detail.addEventListener('wheel', e => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) return setZoom(clamp(+$('zoom').value - e.deltaY * .4, 0, 100), timeAt(e));
  view0 = clamp(view0 + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / pps, 0, maxStart()); paint();
}, { passive: false });
drag(over, e => { const r = over.getBoundingClientRect(); seek((e.clientX - r.left) / r.width * dur); });

/** The graphic or music under the pointer, and which part of it. Graphics lie on top of music. */
function barAt(e) {
  const r = detail.getBoundingClientRect(), x = e.clientX - r.left; if (e.clientY - r.top < ADDED) return null;
  for (const kind of ['graphics', 'music']) {
    const chosen = C.picked(kind), s = [...(live()[kind] || [])].reverse().sort((a, b) => (b.id === chosen) - (a.id === chosen)).find(s => x >= X(s.start) - 3 && x <= Math.max(X(s.start) + 24, X(s.end)) + 3); if (!s) continue;
    const a = X(s.start), b = X(s.end), side = b - a < 24 ? 'move' : x < a + 7 ? 'start' : x > b - 7 ? 'end' : 'move';
    return { kind, id: s.id, side, grab: view0 + x / pps - s.start, x: e.clientX, item: s };
  }
  return null;
}
let bar = null;
function dragBar(e) {
  const s = P[bar.kind]?.find(s => s.id === bar.id); if (!editing || !s || (!bar.going && Math.abs(e.clientX - bar.x) < 4)) return;
  bar.going = true; const t = timeAt(e), len = s.end - s.start;
  if (bar.side === 'move') { s.start = clamp(t - bar.grab, 0, dur - len); s.end = s.start + len; } else if (bar.side === 'start') s.start = clamp(t, 0, s.end - .2); else s.end = clamp(t, s.start + .2, dur);
  C.stale(); seek(bar.side === 'end' ? s.end - .05 : s.start + Math.min(.6, len / 2)); C.showItem(); paint();
}

// ---------- export ----------

// The four steps, and the pages that open on top of them.
const TABS = [['color', 'tabColor', 'paneColor'], ['edits', 'tabEdits', 'paneEdits'], ['create', 'tabCreate', 'paneCreate'], ['export', 'tabExport', 'paneExport']], OVER = [['captions', 'paneCaptions'], ['words', 'paneWords']];
const working = () => !!job && ['queued', 'running'].includes(job.state), exporting = () => job?.kind === 'export' && working();
function setTab(t, keep) {
  if (!keep) { E.close(); C.closeAll(); } if (hover) { hover = null; badge(); draw(); }
  tab = page = t; showSteps(); showPage(); for (const [n, , p] of TABS) if (n === t && !keep) $(p).scrollTop = 0; remember();
}
let below = null;              // the page to go back to, when Find words was opened from Captions
function openPage(n) { below = n === 'words' && page === 'captions' ? page : null; if (hover) { hover = null; badge(); draw(); } page = n; showSteps(); showPage(); $(OVER.find(x => x[0] === n)[1]).scrollTop = 0; }
function closePage() { page = page === 'words' && below || tab; below = null; showSteps(); showPage(); }
/** Show the open page, and only what changed on it. */
function showPage() {
  if (!P) return;
  for (const [n, , p] of TABS) $(p).hidden = page !== n; for (const [n, p] of OVER) $(p).hidden = page !== n;
  $('findBtn').setAttribute('aria-pressed', page === 'words'); C.showCreate();
  ({ color: () => { showColor(); paintLooks(); }, edits: E.showEdits, create: () => { }, export: showExport, captions: C.showCaptions, words: E.showWords })[page]();
}
const minutes = s => s < 60 ? 'Less than a minute' : `About ${Math.max(1, Math.round(s / 60))} min`;
/** The line under each step. */
function showSteps() {
  if (!P) return; const n = E.togo(), more = (P.graphics?.length || 0) + (P.montages?.length || 0) + (P.music?.length || 0) + !!P.captions;
  const left = job?.left, notes = { color: colorName()?.name || 'Pick a look', edits: !ready && !E.todo().length ? working() ? 'Soon' : 'None yet' : !E.todo().length ? 'None' : n ? `${n} to go` : 'All done', create: more ? `${more} added` : 'Nothing yet',
    export: exporting() ? left == null ? 'Working' : left < 60 ? 'Under 1 min' : `${Math.round(left / 60)} min left` : fresh && job?.state === 'done' ? 'Done' : fresh && job?.state === 'failed' ? "Didn't work" : dur ? clock(outLength()) : '' };
  for (const [k, b] of TABS) { $(b).setAttribute('aria-selected', tab === k); $(b).tabIndex = tab === k ? 0 : -1; $(b).lastElementChild.textContent = notes[k]; }
  $('tabExport').classList.toggle('busy', !!exporting()); $('tabExport').style.setProperty('--done', (job?.pct || 0) + '%');
}
for (const [n, b] of TABS) $(b).onclick = () => setTab(n);
$('tabs').addEventListener('keydown', e => { if (/^Arrow(Left|Right)$/.test(e.key)) { e.preventDefault(); e.stopPropagation(); const i = TABS.findIndex(x => x[0] === tab), n = TABS[(i + (e.key === 'ArrowLeft' ? 3 : 1)) % 4]; setTab(n[0]); $(n[1]).focus(); } });
const base = p => p.split('/').pop();

let chrome = true;            // Google Chrome is on this Mac: exports need it for animations and captions
const needsChrome = () => P.captions || P.graphics?.length || front().some(m => m.graphics?.length || m.title || m.transition === 'leak');
/** Seconds an export of the whole video takes, from the last real one. A quick draft has a measured start value; full quality has none until it was tried. */
const takes = q => { const s = speeds[q]?.time ?? (q === 'draft' ? .265 : null); return s && s * outLength() + (P.captions ? .06 * outLength() : 0) + .45 * (P.graphics?.length || 0); };
let lengths = {}, speeds = {}, fresh = false, lastSent = null;   // lengths: seconds of each intro. speeds: how fast this Mac really exports. fresh: an export ended while this page was open
const montageLength = m => m.clips.reduce((n, c) => n + c.end - c.start, 0), front = () => (P.montages || []).filter(m => m.use === 'front' && m.clips.length);
const outLength = () => dur - cutLength() + (P.intro ? lengths[P.intro] || 0 : 0) + front().reduce((n, m) => n + montageLength(m), 0);
const size = b => b > 9.5e8 ? `${(b / 1e9).toFixed(b < 9.5e9 ? 1 : 0)} GB`.replace('.0 ', ' ') : `${Math.max(1, Math.round(b / 1e6))} MB`;
/** Export one of: test, draft, final. */
async function makeIt(kind) { pause(); if (locked()) return; await send('export', lastSent = kind === 'test' ? { quality: 'final', ...testPiece() } : { quality: kind }); }
function showExport() {
  if (!P || page !== 'export') return;
  const pane = $('paneExport'), j = job?.kind === 'export' ? job : null, about = j?.about || {}, what = about.what ? 'montage' : about.part ? 'test piece' : about.quality === 'draft' ? 'quick draft' : 'vlog', first = clearest() || A.shots[0];
  if (exporting()) {
    fill(pane, 'busy' + what, () => [first && shotPic(first), el('h2', { style: 'margin:16px 0 4px', textContent: `Making your ${what}` }), el('p', { className: 'dim', id: 'exportMsg' }), el('div', { className: 'bar', style: 'margin-top:16px', role: 'progressbar', 'aria-label': 'Export' }, el('i')), el('p', { className: 'dim', style: 'margin-top:8px', id: 'exportStep' })]);
    $('exportMsg').textContent = `${j.left != null ? minutes(j.left) + ' left. ' : ''}You can keep watching, or do something else while Vlog Studio stays open.`; $('exportStep').textContent = j.msg;
    pane.querySelector('.bar i').style.width = j.pct + '%'; pane.querySelector('.bar').setAttribute('aria-valuenow', Math.round(j.pct));
    return dock('busy', btn('Stop', 'big', async () => { await cancel(); toast('Stopping. Your edits are safe.'); }, null, { id: 'exportStop' }));
  }
  if (fresh && j?.state === 'done') {
    fill(pane, 'done' + j.result.path, () => el('div', { className: 'finish', style: 'justify-items:stretch;padding:0' }, first && shotPic(first), el('span', { className: 'dot', style: 'justify-self:center;margin-top:-36px;position:relative' }, icon('check')), el('h2', { style: 'font-size:22px', textContent: `Your ${what} is ready` }),
      el('p', { className: 'dim', textContent: `${about.seconds ? clock(about.seconds) + ' long, saved' : 'Saved'} next to your original.` }), el('p', { className: 'madeit', textContent: base(j.result.path) })));
    return dock('done', btn('Keep editing', 'big', () => { fresh = false; showSteps(); showExport(); }, null, { id: 'exportBack' }), btn('Show in Finder', 'primary big', reveal, null, { id: 'reveal' }));
  }
  const off = !chrome && needsChrome() || !ready || working() || lost || !editing, n = E.togo(), done = E.used() + P.cuts.filter(own).length, more = (P.graphics?.length || 0) + (P.montages?.length || 0) + (P.music?.length || 0), failed = j && ['failed', 'stopped'].includes(j.state) && fresh !== null && j, parts = [...front().map(m => [m.name, montageLength(m), A.shots.length && shotAt(m.clips[0].start)]), P.intro && ['Intro', lengths[P.intro] || 10], ['Your vlog', dur - cutLength(), first]].filter(Boolean);
  const intro = P.intro || knownIntro, name = p => p === knownIntro ? 'Ishq-e-Be-Sabab drama intro' : base(p).replace(/\.[^.]+$/, ''), at = clock(now()), s = speeds.final, stuck = !chrome && needsChrome(), last = !fresh && j?.state === 'done' && j.result?.path;
  const k = JSON.stringify([off, stuck, n, done, more, failed?.error, failed?.state, parts, intro, P.intro, P.captions, P.caption_style?.id, at, speeds, last, dur, outLength()]);
  fill(pane, k, () => [el('h2', { textContent: 'Finish your video' }),
    failed && el('div', { className: 'tip', role: 'alert' }, el('b', { textContent: failed.state === 'stopped' ? 'The last export was stopped before it finished' : "The export didn't work" }), el('span', { textContent: `${failed.error || 'Vlog Studio was closed.'} Your edits are safe.` }), btn('Try again', 'small', () => { const { quality, start, end, what } = failed.about || {}; pause(); if (!locked()) send('export', lastSent || (quality ? { quality, ...(what ? { what } : {}), ...(start != null ? { start, end } : {}) } : { quality: 'draft' })); }, null, { id: 'exportAgain', disabled: off })),
    stuck && el('div', { className: 'tip', role: 'alert', id: 'noChrome' }, el('b', { textContent: 'Google Chrome is needed first' }), el('span', { textContent: "Animations and captions are drawn with it, and it isn't on this Mac. Install Chrome and reload this page, or take them out." })),
    el('div', { className: 'order' }, parts.map(([name, , shot]) => el('span', { style: `flex:${name === 'Your vlog' ? 4 : 1.2}` }, name === 'Intro' ? el('span', { className: 'introcard', textContent: 'Intro' }) : shot && shotPic(shot)))),
    el('p', { className: 'dim' }, el('span', { textContent: parts.map((p, i) => i ? p[0].replace(/^(Your|Intro)/, x => x.toLowerCase()) : p[0]).join(', then ') }), el('b', { className: 'num', textContent: clock(outLength()) })),
    el('label', { className: 'opt' }, el('span', {}, el('b', { textContent: 'Intro' }), el('small', { textContent: P.intro ? `${name(P.intro)}${lengths[P.intro] ? ', ' + secs(lengths[P.intro]) : ''}` : 'Plays before your vlog' })), el('input', { id: 'intro', type: 'checkbox', className: 'switch', disabled: !editing, checked: !!P.intro, onchange: e => { if (e.target.checked && !intro) { e.target.checked = false; return pickIntro(); } change(p => { p.intro = p.intro ? null : intro; }); } })),
    (P.intro || !intro) && el('button', { type: 'button', className: 'link', id: 'introPick', style: 'margin-top:8px', textContent: P.intro ? 'Use a different intro…' : 'Choose an intro…', onclick: pickIntro }), C.captionRow('capExport'),
    el('p', { className: 'sumup' }, `${clock(outLength())} long, ${done || !more ? E.many(done, 'edit') + ', ' : ''}${more ? E.many(more, 'fun thing') + ' added, ' : ''}${P.intro ? 'intro on' : 'no intro'}, ${P.captions ? 'captions on' : 'no captions'}. `, n > 0 && [`${E.many(n, 'idea')} not used. `, el('button', { type: 'button', className: 'link', textContent: 'See them', onclick: () => setTab('edits') })]),
    el('div', { className: 'makes' }, [['test', 'Try a short test first', `15 seconds from ${at} in full quality${P.intro || front().length ? `, without ${[P.intro && 'the intro', front().length && 'the montage at the start'].filter(Boolean).join(' or ')}` : ''}`], ['draft', 'Quick draft', `The whole video, smaller and faster to make${dur ? `. ${minutes(takes('draft'))}` : ''}`]].map(([k, b, s]) => el('button', { type: 'button', className: 'make', id: 'make-' + k, disabled: off, onclick: () => makeIt(k) }, el('span', {}, el('b', { textContent: b }), el('small', { textContent: s })), icon('go')))),
    el('p', { className: 'dim', style: 'margin-top:12px', textContent: !ready ? "Exporting is ready once I've looked through the whole video." : (s ? `Full quality takes ${minutes(takes('final')).toLowerCase()} and ${size(s.bytes * outLength())}. ` : 'The short test also shows how long full quality will take on this Mac. ') + 'Saved next to your original, which stays as it is.' }),
    last && el('p', { className: 'dim madeit', style: 'margin-top:8px;font-weight:400' }, `Last one: ${base(last)}. `, el('button', { type: 'button', className: 'link', textContent: 'Show in Finder', onclick: reveal }))]);
  dock('main' + off, btn('Export full quality', 'primary big', () => makeIt('final'), null, { id: 'exportGo', disabled: off }));
}
const reveal = () => api('reveal/' + id, {}).catch(e => toast(e.message));
async function pickIntro() {
  if (locked()) return; const at = visit; let r; try { r = await api('choose', { what: 'intro' }); } catch (e) { toast(e.message); } if (at !== visit || !r?.path) return;
  lengths[r.path] = r.length; change(p => { p.intro = r.path; });
}
function testPiece() {                       // 15 seconds of what you'd hear, from the playhead
  const c = joined.find(c => now() >= c[0] && now() < c[1]); let a = Math.max(0, c ? c[1] : now()), t, left; if (dur - a < 5) a = Math.max(0, dur - 15); t = a; left = 15;
  while (left > 0 && t < dur) { const c = joined.find(c => c[1] > t + .001); if (c && c[0] <= t) { t = c[1]; continue; } const n = Math.min(left, (c ? c[0] : dur) - t); t += n; left -= n; }
  return { start: a, end: Math.min(t, dur) };
}
async function exportMontage(mid, quality) { pause(); setTab('export'); await send('export', { what: mid, quality }); }
async function cancel() { const v = visit; try { const j = await api('cancel/' + id, {}); if (v === visit) setJob(j); } catch (e) { toast(e.message); } }

// ---------- background work ----------

let polling = 0, failures = 0;
function setJob(j) {
  if (j?.state === 'none') j = null;
  const was = job; job = j; const busy = j && ['queued', 'running'].includes(j.state), over = was && ['queued', 'running'].includes(was.state) && !busy;
  const w = $('working'), show = !!j && j.kind !== 'export' && (busy || j.kind === 'analyze' && j.state !== 'done' && !ready);
  w.hidden = !show || !V().src;
  if (show) {
    $('workMsg').textContent = busy ? `Looking for ideas in your video. ${j.msg}` : j.state === 'failed' ? "I couldn't finish looking through this video. " + (j.error || '') : 'Looking through this video was stopped.';
    $('workBtn').textContent = busy ? 'Stop' : 'Carry on'; $('workBtn').onclick = busy ? cancel : resume;
    w.querySelector('i').style.width = j.pct + '%'; w.querySelector('.bar').hidden = !busy;
  }
  showWait(); showSteps(); showPage();
  clearTimeout(polling); if (busy) polling = setTimeout(poll, 600);
  if (over) finished(j);
}
async function poll() {
  const pid = id, v = visit;
  try { const j = await api('job/' + pid); if (v !== visit) return; failures = 0; if (j.kind === 'analyze' && (!V().src || !A.grades.length)) await load(true); if (v === visit) setJob(j); }
  catch { if (v === visit) polling = setTimeout(poll, Math.min(5000, 600 * ++failures)); }
}
async function finished(j) {
  if (!j) return; const v = visit;
  if (j.kind === 'analyze' && j.state === 'done') { await load(true); if (v !== visit) return; if (ready) toast(E.todo().length ? `Ready. ${E.many(E.todo().length, 'idea')} to look at in Edits.` : 'Ready. Every step works now.'); }
  if (j.kind === 'export' && ['done', 'failed'].includes(j.state)) { fresh = true; if (j.state === 'done' && page !== 'export') toast('Your export is ready. Open Export to see it.'); if (j.state === 'failed' && page !== 'export') toast("The export didn't work. Open Export to see why."); showSteps(); showPage(); api('project/' + id).then(d => { if (v === visit) { speeds = d.speeds || {}; showPage(); } }, () => { }); }
}
$('findIt').onclick = async () => {
  const v = visit, pid = id;
  try { const { path } = await api('choose', { what: 'video' }); if (path && v === visit) await useFile(path); } catch (e) { toast(e.message); }
};
/** Use this file as the project's original. When it can't be told for certain that it's the one, ask. */
async function useFile(path, sure) {
  const v = visit, pid = id; $('sure').hidden = true;
  try { await api('open', { path, expect: pid, sure }); await load(true); const j = await api('job/' + pid); if (v !== visit) return; setJob(j); toast('Found it.'); }
  catch (e) { if (v !== visit) return; if (!e.confirm) return toast(e.message); $('sure').querySelector('span').textContent = e.message; $('sureYes').onclick = () => useFile(path, true); $('sure').hidden = false; }
}
$('sureNo').onclick = () => { $('sure').hidden = true; };
async function resume() { if (lost) return $('findIt').click(); const v = visit, pid = id; try { await api('open', { path: P.source, expect: pid }); const j = await api('job/' + pid); if (v === visit) setJob(j); } catch (e) { toast(e.message); } }
function showWait() {
  const none = !V().src; $('wait').hidden = !none; $('panel').inert = none && page !== 'export'; $('bottom').inert = none; $('bottom').classList.toggle('waiting', none); if (!none) return;
  const busy = working();
  $('waitMsg').textContent = busy ? 'Getting your video ready' : job?.state === 'failed' ? "I couldn't look through this video" : 'This video still needs to be looked through';
  $('wait').querySelector('i').style.width = (job?.pct || 0) + '%';
  $('wait').querySelector('.bar').hidden = !busy;
  $('waitNote').textContent = busy ? `${job.msg}. Soon you can watch and pick a look. Ideas for cuts, sound and moments come after that.` : job?.error || '';
  $('waitBtn').textContent = busy ? 'Stop' : job?.state === 'failed' ? 'Try again' : 'Carry on'; $('waitBtn').onclick = busy ? cancel : resume;
}

// ---------- opening ----------

/** Get the project. `again`: only pick up new analysis, and keep what's on screen. */
async function load(again) {
  const pid = id, v = visit, d = await api('project/' + pid); if (v !== visit) return;
  if (!again) { P = d.project; Save.rev = d.rev; Save.by = d.by; Save.seen = d.by?.seen; lastState = JSON.stringify(P); undos = []; redos = []; knownIntro = d.known_intro; showSaved(); }
  lengths = { ...lengths, ...d.lengths }; speeds = d.speeds || {}; chrome = d.chrome !== false;
  const before = JSON.parse(lastState); for (const p of [P, before]) { p.source = d.project.source; p.print = d.project.print; } lastState = JSON.stringify(before); lost = d.missing; $('lost').hidden = !lost;
  const first = !A?.grades.length && !!d.analysis; ready = !!d.analysis && !d.analysis.partial; raw = d.analysis || raw || blank(); A = heard();
  if (d.analysis) dur = A.duration;
  if (d.proxy_ready && !V().src) {
    vids.forEach(v => { v.src = `/media/${pid}/proxy.mp4`; }); showWait();
    vids[0].addEventListener('loadedmetadata', () => { if (v !== visit) return; if (!d.analysis) { dur = A.duration = raw.duration = vids[0].duration; } $('frame').style.setProperty('--ar', vids[0].videoWidth / vids[0].videoHeight); setZoom(startZoom()); goBack(); refresh(); }, { once: true });
  }
  if (first || !again) { buildLooks(); draw.shot = undefined; if (dur) setZoom(startZoom()); }
  C.loaded(d, again);
  if (!again) setJob(d.job);
  refresh();
}
/** The analysis with the misheard words put right. A new object only when the fixes changed. */
function heard() { const k = JSON.stringify(P?.word_fixes || []); if (heard.raw === raw && heard.k === k && heard.a) return heard.a; heard.raw = raw; heard.k = k; return heard.a = fixWords(raw, P?.word_fixes); }
const startZoom = () => { const f = W / Math.max(1, dur), top = Math.max(160, f * 2); return clamp(Math.log(W / Math.min(136, dur) / f) / Math.log(top / f) * 100, 0, 100); };
function showLength() { const cut = cutLength(); $('length').replaceChildren(...(dur ? [clock(dur) + (cut > .05 ? ' now ' : ''), cut > .05 ? el('b', { textContent: clock(dur - cut) }) : ''] : [])); }
function refresh() {
  if (!P) return;
  A = heard(); C.stale(); shown = null; known.clear(); findCuts(); lined = null; badge();
  $('undo').disabled = !editing || !undos.length; $('redo').disabled = !editing || !redos.length;
  for (const k in inputs) inputs[k].input.disabled = !editing;
  $('detail').setAttribute('aria-valuemax', Math.round(dur));
  if (sel && !P.cuts.some(c => c.id === sel) && !A.suggestions.some(s => s.id === sel)) sel = null;
  showLength(); showSteps(); draw(); showPage(); setGains(); paint(); paintStills(); moved(false);
}
// Where they left off: the step and the moment, kept in this browser.
const place = pid => { try { return JSON.parse(localStorage.getItem('vlogplace-' + pid)) || {}; } catch { return {}; } };
function remember() { if (!id || !V().src || !goBack.done) return; try { localStorage.setItem('vlogplace-' + id, JSON.stringify({ tab, t: Math.round((show ? show.back : now()) * 10) / 10 })); } catch { } }
function goBack() { const t = place(id).t, c = clearest(); goBack.done = true; if (t > 0 && t < dur) seek(t); else if (c) seek(middle(c)); }
addEventListener('pagehide', remember); setInterval(() => { if (id && !document.hidden) remember(); }, 5000);
async function open(pid, step) {
  if (!await close()) return;
  id = pid; visit++; Save.tab = Math.random().toString(36).slice(2); Save.copy = Save.tab; Save.stale = false; Save.seq = 0; location.hash = pid; const v = visit;
  $('home').hidden = true; $('studio').hidden = false; W = detail.clientWidth; goBack.done = false; fresh = false;
  const last = place(pid).tab; tab = page = step || (TABS.some(x => x[0] === last) ? last : 'color');
  try { await load(); if (v !== visit) return; $('other').querySelector('span').textContent = 'Open in another tab. This one only shows it.'; $('name').textContent = document.title = base(P.source).replace(/\.[^.]+$/, ''); document.title += ' · Vlog Studio'; if (!ready && !job && !lost) resume(); beat.slow = false; await beat(); }
  catch (e) { if (v !== visit) return; await showHome(); $('homeError').textContent = e.message; }
}
/** Leave the project, but only once everything is saved. False: it couldn't be saved, so stay. */
async function close() {
  if (!id) return true;
  setPlaying(false); stopTrial(); remember(); const v = visit;
  if (P && editing) {
    try { await saved(); } catch (e) { if (v === visit && editing) { toast("Your last change isn't saved yet, so I'm staying here. " + e.message); return false; } }
    if (v !== visit) return false;
    await api('edit/' + id, { tab: Save.tab, release: true }).catch(() => { }); if (v !== visit) return false;
  }
  flush();                                     // changed in the last instant: it's kept in this browser
  visit++; clearTimeout(polling); clearTimeout(beatTimer); clearTimeout(Save.timer); tellWaiting(new Error('You left that video.'));
  C.left(); E.reset(); show = hover = null; startCut(null);
  id = P = A = raw = job = sel = spare = lastSent = null; ready = editing = taking = fresh = false; dur = 0; view0 = 0; hasPic = false; scope = 'all'; wanted = null; Save.dirty = Save.busy = false; page = tab = 'color';
  trims.clear(); tinted.clear(); thumbs.clear(); for (const m of marks.values()) m.b.remove(); marks.clear(); frames.clear(); stills.clear(); cards = [];
  for (const n of ['paneEdits', 'paneExport', 'paneCaptions', 'judge', 'dock', 'darkTip', 'scopeNote']) { $(n).k = null; $(n).replaceChildren(); }
  vids.forEach(v => { v.removeAttribute('src'); v.load(); }); setSplit(null); for (const n of ['badge', 'other', 'kept', 'unsaved', 'lost', 'sure', 'working']) $(n).hidden = true;
  return true;
}
/** How far along a project is, worked out the same way as when it's open. */
function progress(d) {
  [id, P, A] = [d.project.id, d.project, d.analysis || blank()]; dur = A.duration; known.clear(); shown = null;
  const l = E.todo(), look = colorName(), out = { look: look?.name, ideas: l.length, togo: E.togo(), added: (P.graphics?.length || 0) + (P.montages?.length || 0) + (P.music?.length || 0) + !!P.captions, shot: clearest() || A.shots[0], ready: !!d.analysis && !d.analysis.partial };
  const s = out.shot, first = A.grades[0]; out.pic = s && { url: `/media/${id}/${s.thumb}`, grade: look ? P.shot_grades[s.id] || P.grade : first ? lookFor(first, s) : P.grade };
  known.clear(); shown = null; judges.of = null; E.reset(); id = P = A = null; dur = 0; return out;
}
async function showHome() {
  if (!await close()) return;
  history.replaceState(null, '', '/'); document.title = 'Vlog Studio'; $('studio').hidden = true; $('home').hidden = false; $('homeError').textContent = '';
  const v = visit; let d; try { d = await api('projects'); } catch (e) { $('homeError').textContent = e.message; return; } if (v !== visit) return;
  const card = (name, note, pic, go) => { const p = el('span', { className: 'pic' }); if (pic) p.style.backgroundImage = `url("${pic}")`; else p.append(icon('film')); return el('button', { type: 'button', className: 'vid', onclick: go }, p, el('span', {}, el('b', { textContent: name }), el('small', { textContent: note }))); };
  const top = d.projects.find(p => p.ready && !p.missing), rest = d.projects.filter(p => p !== top);
  $('folder').hidden = !d.suggested.length; $('suggested').replaceChildren(...d.suggested.map(s => card(s.name, 'Not opened yet', null, () => openPath(s.path))));
  $('recent').hidden = !rest.length;
  $('projects').replaceChildren(...rest.map(p => el('li', {}, card(p.name, p.missing ? "I can't find this video. Open it to show me where it went." : [p.duration && clock(p.duration), p.ready ? 'Ready to edit' : ['queued', 'running'].includes(p.job) ? 'Being looked through' : 'Not finished yet'].filter(Boolean).join(', '), p.thumb && `/media/${p.id}/${p.thumb}`, () => open(p.id)))));
  $('resume').replaceChildren(); if (!top) return;
  let s; try { const x = await api('project/' + top.id); if (v !== visit || id) return; s = progress(x); } catch (e) { console.error(e); return $('resume').replaceChildren(card(top.name, 'Ready to edit', top.thumb && `/media/${top.id}/${top.thumb}`, () => open(top.id))); }
  const next = !s.look && s.ideas - s.togo === 0 ? 'color' : s.togo ? 'edits' : !s.look ? 'color' : !s.added ? 'create' : 'export', began = s.look || s.togo < s.ideas || s.added, c = smallCanvas();
  const li = (done, k, text) => el('li', { className: done ? 'done' : next === k ? 'now' : '' }, el('span', { className: 'dot' }, done && icon('check')), text);
  if (s.pic) { const i = new Image(); i.onload = () => small(c.getContext('2d'), i, s.pic.grade); i.src = s.pic.url; }
  const last = place(top.id).tab, go = began && TABS.some(x => x[0] === last) ? last : next;
  $('resume').replaceChildren(el('div', { className: 'hero' }, el('div', { className: 'pic' }, c), el('div', {}, el('h3', { textContent: top.name }), el('p', { className: 'dim', textContent: `${clock(top.duration)}, ${began ? 'pick up where you left off' : 'ready to edit'}` }),
    el('ul', { className: 'path' }, li(!!s.look, 'color', s.look ? s.look + (/mix/.test(s.look) ? '' : ' look') : 'Pick a look'), s.ideas > 0 && li(!s.togo, 'edits', s.togo ? `Go through the edits, ${s.togo} to go` : 'Edits done'), li(s.added > 0, 'create', s.added ? `${s.added} fun ${s.added === 1 ? 'thing' : 'things'} added` : 'Add something fun'), li(false, 'export', 'Export')),
    btn(began ? 'Keep editing' : 'Start editing', 'primary big', () => open(top.id, go), null, { id: 'resumeGo' }))));
}
async function openPath(path) { try { await open((await api('open', { path })).id); } catch (e) { $('homeError').textContent = e.message; } }
$('choose').onclick = async () => { $('homeError').textContent = ''; $('choose').disabled = true; try { const { path } = await api('choose', { what: 'video' }); if (path) await openPath(path); } catch (e) { $('homeError').textContent = e.message; } $('choose').disabled = false; };
$('toHome').onclick = showHome;

// ---------- keys and buttons ----------

$('undo').onclick = undo; $('redo').onclick = redo; $('play').onclick = toggle; $('prev').onclick = () => E.hop(-1); $('next').onclick = () => E.hop(1);
$('skipCuts').onchange = () => { lined = null; }; $('gfxNone').onpointerdown = e => e.stopPropagation(); $('gfxNone').onclick = () => setTab('create'); $('findBtn').onclick = () => page === 'words' ? closePage() : E.openWords();
const KEYS = [['Space', 'Play or pause'], ['A', 'Do it'], ['S', 'Skip'], ['T', 'Play the idea'], ['↑ ↓', 'Previous or next idea'], ['← →', 'One frame'], ['⇧ ← →', 'One second'], ['I O', 'Start and end a cut'], ['Esc', 'Go back, or cancel a cut'], ['Delete', 'Put a cut back'], ['F', 'Find words'], ['C', 'Hold for the original'], ['V', 'Split view'], ['1 to 4', 'Color, Edits, Create, Export'], ['⌘Z ⇧⌘Z', 'Undo, redo']];
$('keys').append(...KEYS.flatMap(([k, t]) => [el('span', {}, el('kbd', { textContent: k })), el('span', { textContent: t })]));
const keysOpen = on => { $('keys').hidden = !on; $('keysBtn').setAttribute('aria-expanded', on); };
$('keysBtn').onclick = () => keysOpen($('keys').hidden);
document.addEventListener('pointerdown', e => { if (!e.target.closest('#keys, #keysBtn')) keysOpen(false); });
/** Escape: always one step back. */
function escape(typing) {
  if (!$('keys').hidden) return keysOpen(false);
  if (markIn != null) { startCut(null); return toast('Cut canceled.'); }
  if (page === 'words') { if (!E.wordsBack()) closePage(); return; }
  if (typing) return document.activeElement.blur();
  if (page === 'captions') return closePage();
  if (page === 'edits' && E.back()) return; C.back();
}
addEventListener('keydown', e => {
  if (!P || $('studio').hidden || e.isComposing) return;
  const a = document.activeElement, typing = a.matches('input:not([type=range], [type=checkbox], [type=radio], [type=color]), textarea, select'), k = e.key.toLowerCase();
  if (e.key === 'Escape') return escape(typing);
  if ((e.metaKey || e.ctrlKey) && k === 'f') { e.preventDefault(); return E.openWords(); }
  if (typing) return;
  if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); if (dragFrom) return; e.shiftKey ? redo() : undo(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === ' ') {
    if (a.matches('button, input, summary') && a.matches(':focus-visible') && a.type !== 'range') return;   // reached with Tab: let it do its own thing
    e.preventDefault(); if (a.matches('button')) a.blur(); if (!e.repeat) toggle(); return;
  }
  if (/^arrow/.test(k)) {
    if (a.matches('input[type=range], input[type=radio]')) return;
    e.preventDefault();
    if (k === 'arrowup' || k === 'arrowdown') { E.hop(k === 'arrowup' ? -1 : 1); if (a.closest('#list')) $('list')?.querySelector('[tabindex="0"]')?.focus({ preventScroll: false }); return; }
    if (playing) pause(); return seek(now() + (k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / (A.fps || 30)));
  }
  if (e.repeat) return;
  if (k === 'backspace' || k === 'delete') {
    if (page === 'create' && C.removePicked()) return e.preventDefault(); if (page !== 'edits' || !sel) return;
    const c = P.cuts.find(c => c.id === sel || c.from === sel); if (!c) return; e.preventDefault();
    if (own(c)) return removeCut(c.id); const s = A.suggestions.find(s => s.id === c.from); if (s) change(p => put(p, s, null), 'Cut put back.'); return;
  }
  const chosen = () => page === 'edits' && sel && A.suggestions.find(s => s.id === sel);
  const act = { t: () => chosen() ? tryIt(chosen()) : toast('Open a group in Edits first, then press T.'), a: () => E.decide(true, true), s: () => E.decide(false, true), i: setIn, o: setOut, f: E.openWords, c: () => original(true), v: () => setSplit(split == null ? .5 : null), '?': () => $('keysBtn').click(), 1: () => setTab('color'), 2: () => setTab('edits'), 3: () => setTab('create'), 4: () => setTab('export') }[k];
  if (act) { e.preventDefault(); act(); }
});
addEventListener('keyup', e => { if (e.key.toLowerCase() === 'c') original(false); });
addEventListener('blur', () => original(false));

// A mouse click shouldn't leave a button holding the keyboard: Space always plays.
addEventListener('click', e => { if (e.detail > 0 && document.activeElement.matches('button')) document.activeElement.blur(); });

// A scrollbar that takes room gets it from the panel's edge, so nothing inside shifts.
{ const d = el('div', { style: 'position:absolute;visibility:hidden;width:60px;height:20px;overflow-y:scroll;scrollbar-width:thin' }); document.body.append(d); document.documentElement.style.setProperty('--sb', Math.min(14, d.offsetWidth - d.clientWidth) + 'px'); d.remove(); }
C.init();
startGL();
const start = location.hash.slice(1); /^[0-9a-f]{12}$/.test(start) ? open(start) : showHome();

export { $, el, icon, btn, fill, dock, api, toast, clamp, copy, key, clock, secs, order, newId, id, visit, P, A, raw, ready, job, dur, tab, page, sel, editing, playing, show, trial, audio, joined, vids, cur, picTime,
  locked, change, commit, saved, refresh, live, seek, now, play, pause, toggle, startAudio, startShow, seekShow, showTime, endShow, playPart, skipping, shotAt, thumb, setTab, showPage, showSteps, openPage, closePage, paint, draw, lineUp,
  working, own, status, cutSpan, put, corrected, without, lookNow, looks, wear, wearOne, tryIt, stopTrial, choose, removeCut, nudge, cutLength, inside, framePic, shotPic, small, paintLooks, wave, fit, makeRecap, judges, drag, base, badge, exportMontage };
