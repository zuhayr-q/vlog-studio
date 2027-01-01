// Create: typed ideas, graphics by hand, montages, music and captions, and drawing and playing them live.
import { NEUTRAL } from '/grade.js';
import * as app from '/app.js';                // app.js loads this file first, so app.x only works inside functions
import { openWords } from '/app.edits.js';
const $ = id => document.getElementById(id);

let cap = null, cues = null;                   // caption_styles.js, and the captions of the finished video
let gfx = null, T = {};                        // graphics.js and its templates
let sounds = {};                               // path -> {url, name, kind}
let idea = null;                               // a proposal waiting for a yes or no: {note, ops}
let shownAs = null;                            // the project with the idea in it
let last = null;                               // the last answer, so "make it bigger" knows what "it" is
let mjob = null, mtimer = 0, since = 0, stopped = null;                   // the idea being worked out
let chosen = null;                             // {kind: 'graphics' | 'music', id, inside: montage id or null}
let openId = null;                             // the montage being looked at
let atOn = true;
let under = 'Add';                             // Add, Montages or Music: what's open under the box

// ---------- ideas in the project ----------

export const waiting = () => !!idea?.ops.length;
export const stale = () => { shownAs = null; cues = null; forget(); };
export const staleCaptions = () => { cues = null; forget(); };
export function withIdea(P) {
  if (!P || !waiting()) return P;
  if (!shownAs) { idea.ops = ownIds(P, idea); shownAs = app.copy(P); try { apply(shownAs, idea.ops); } catch (e) { console.error(e); shownAs = P; } }
  return shownAs;
}
const listOf = (p, name) => p[name] ||= [];
function putIn(list, item, i = item.id) { const n = list.findIndex(x => x.id === i); if (n < 0) list.push(app.copy(item)); else list[n] = { ...app.copy(item), id: i }; }
/** The idea's changes with ids that nothing in the project has, so adding never replaces something that's there. `idea.ids` keeps which became which. */
function ownIds(P, idea) {
  const lists = ['graphics', 'montages', 'music', 'cuts', 'volume'], taken = new Set([...lists.flatMap(k => P[k] || []), ...(P.montages || []).flatMap(m => m.graphics || [])].map(x => x.id)), ids = idea.ids = {};
  const free = i => { let n = 2, x = i; while (taken.has(x)) x = `${i}-${n++}`; taken.add(x); if (x !== i) ids[i] = x; return x; };
  return app.copy(idea.from).map(o => {
    if (o.montage && ids[o.montage]) o.montage = ids[o.montage];
    if (/^(add_|cut$)/.test(o.op) || (o.op === 'volume' && !o.id && o.item)) {
      delete o.id; o.item.id = free(o.item.id || app.newId()); if (o.op === 'add_montage') for (const g of o.item.graphics || []) g.id = free(g.id || app.newId());
    } else if (ids[o.id]) o.id = ids[o.id];
    return o;
  });
}
const drop = (list, i) => { const n = list.findIndex(x => x.id === i); if (n >= 0) list.splice(n, 1); };
/** The one place an idea turns into edits. */
function apply(p, ops) {
  for (const o of ops) {
    const g = () => { if (!o.montage) return listOf(p, 'graphics'); const m = listOf(p, 'montages').find(m => m.id === o.montage); return m ? listOf(m, 'graphics') : []; };
    switch (o.op) {
      case 'add_graphic': case 'change_graphic': putIn(g(), o.item, o.id || o.item.id); break;
      case 'remove_graphic': drop(g(), o.id); break;
      case 'add_montage': case 'change_montage': putIn(listOf(p, 'montages'), o.item, o.id || o.item.id); break;
      case 'remove_montage': drop(listOf(p, 'montages'), o.id); break;
      case 'add_music': putIn(listOf(p, 'music'), o.item); break;
      case 'remove_music': drop(listOf(p, 'music'), o.id); break;
      case 'cut': putIn(p.cuts, { from: 'make', ...o.item }); break;
      case 'uncut': drop(p.cuts, o.id); delete p.decisions[o.from]; break;
      case 'volume': {
        const old = p.volume.find(v => v.id === o.id);
        if (o.item) putIn(p.volume, { from: 'make', ...o.item }, o.id || o.item.id); else { drop(p.volume, o.id); if (old) delete p.decisions[old.from]; }
        break;
      }
      case 'captions': p.captions = !!o.on; if (o.on && o.style) p.caption_style = { id: o.style, params: p.caption_style?.id === o.style ? p.caption_style.params : {}, ...(o.params ? { params: o.params } : {}) }; break;
      case 'look': {
        const g = app.looks().find(g => g.id === o.look) || { id: o.look, grade: { ...NEUTRAL, ...o.grade }, shot_grades: o.shot_grades || {} };
        if (o.shot) app.wearOne(p, g, o.shot); else app.wear(p, g);          // the same as clicking the look in Color: fixes that were skipped stay out
      }
    }
  }
  for (const k of ['cuts', 'volume', 'graphics', 'music']) if (p[k]) app.order(p[k]);
}
/** Where to look to see one change: {from, to, montage}. */
function spanOf(o) {
  const P = app.P, now = app.now(), at = (s, before = 1, after = 1) => s && { from: Math.max(0, s.start - before), to: s.end + after }, by = l => (l || []).find(x => x.id === o.id);
  if (/graphic$/.test(o.op)) {
    const m = o.montage && app.live().montages?.find(m => m.id === o.montage), s = o.item || by(o.montage ? P.montages?.find(m => m.id === o.montage)?.graphics : P.graphics);
    return s && { ...at(s, 1, .6), montage: m || null };
  }
  if (o.op === 'add_montage' || o.op === 'change_montage') return { from: 0, to: 1e9, montage: app.live().montages.find(m => m.id === (o.id || o.item.id)) };
  if (o.op === 'remove_montage') return null;
  if (/music$/.test(o.op)) { const s = o.item || by(P.music); return s && { from: Math.max(0, s.start - 1), to: Math.min(s.end + 1, s.start + 10) }; }
  if (o.op === 'cut') return at(o.item, 2, 2);
  if (o.op === 'uncut') return at(by(P.cuts));
  if (o.op === 'volume') return at(o.item || by(P.volume));
  const s = o.shot && app.A.shots.find(s => s.id === o.shot); return s ? { from: s.start, to: Math.min(s.end, s.start + 5) } : { from: now, to: now + 5 };
}
function playOps(ops) {
  const parts = [];
  for (const s of ops.map(spanOf).filter(Boolean).sort((a, b) => !!a.montage - !!b.montage || a.from - b.from)) {
    const l = parts[parts.length - 1]; if (l && !l.montage && !s.montage && s.from <= l.to) l.to = Math.max(l.to, s.to); else parts.push(s);
  }
  const go = i => {
    const s = parts[i], next = parts[i + 1] ? () => go(i + 1) : null; if (!s) return;
    if (s.montage) { if (!app.startShow(s.montage)) return next?.(); } else if (app.show) app.endShow();
    app.playPart(s.from, s.to, next);
  };
  if (parts.length) go(0); else app.toast("There's nothing to play for that one.");
}

const ideaOf = (r, ask) => ({ ask, note: String(r.note || ''), from: r.ops || [], ops: r.ops || [], ids: {} });
function setIdea(r, ask) { last = idea = ideaOf(r, ask); stale(); app.refresh(); }
/** Yes or no: either way the idea is dealt with, so don't offer it again after a reload. */
function doneWith() { const { ask } = idea; if (app.show) app.endShow(); idea = null; stale(); app.api('cancel/' + app.id, { what: 'make', ask }).catch(() => { }); }
function addIt() {
  if (app.locked()) return;
  const ops = idea.ops = ownIds(app.P, idea), n = ops.length, m = ops.find(o => /^(add|change)_montage$/.test(o.op)), g = ops.length === 1 && /^(add|change)_graphic$/.test(ops[0].op) && ops[0];
  if (app.playing) app.pause(); doneWith();
  if (m) { openId = m.id || m.item.id; under = 'Montages'; }
  if (g) { openId = g.montage || null; chosen = { kind: 'graphics', id: g.id || g.item.id, inside: g.montage || null }; }
  app.change(p => apply(p, ops)); app.refresh(); app.toast(n === 1 ? 'Added.' : `${n} changes added.`, true); $('paneCreate').scrollTop = 0;
}

const OPS = { graphic: 'text', montage: 'film', music: 'note', cut: 'cut', uncut: 'cut', volume: 'up', captions: 'cc', look: 'color' };
function showIdea() {
  const box = $('idea'); box.hidden = !idea; if (!idea) { box.k = null; return; }
  const { el, icon, btn } = app;
  app.fill(box, JSON.stringify(idea) + app.editing, () => [idea.note && el('p', { textContent: idea.note }),
    waiting() && el('ul', { className: 'plainlist' }, idea.ops.map(o => el('li', {}, el('button', { className: 'line', type: 'button', title: 'Play this one', onclick: () => playOps([o]) }, icon(OPS[o.op.split('_').pop()] || 'text'), el('span', { textContent: o.label || o.op.replace('_', ' ') }), icon('play'))))),
    waiting() ? [el('div', { className: 'two' }, btn('Play', '', () => playOps(idea.ops), null, { id: 'ideaPlay' }), btn('Add it', 'primary', addIt, null, { id: 'ideaAdd', disabled: !app.editing })),
      el('div', { className: 'two' }, btn('Change it', 'small', () => $('wish').focus(), null, { id: 'ideaChange' }), btn('No thanks', 'small', () => { last = null; doneWith(); app.refresh(); }, null, { id: 'ideaNo' }))]
      : btn('OK', 'small', () => { doneWith(); app.refresh(); }, null, { id: 'ideaNo' })]);
}

// ---------- asking ----------

const EXAMPLES = ['30-second recap', 'Undo my last two cuts'];
const busy = () => ['queued', 'running'].includes(mjob?.state);
async function ask(e) {
  e.preventDefault(); const wish = $('wish').value.trim(), v = app.visit, pid = app.id; if (!wish) return $('wish').focus();
  if (app.locked() || busy() || !app.ready) return;
  const at = atOn ? app.show ? null : app.now() : null;
  if (app.playing) app.pause();
  const ask = app.newId(); mjob = { state: 'queued', ask }; since = Date.now(); showCreate();       // every request has its own name, so its answer is never taken for another's
  try { await app.saved(); if (v !== app.visit) return; const j = await app.api('make/' + pid, { wish, at, ask, previous: last?.ask, ids: last?.ids }); follow(stopped === ask ? await app.api('cancel/' + pid, { what: 'make', ask }) : j); }
  catch (e) { if (v === app.visit) { mjob = null; showCreate(); app.toast(e.message); } }
}
function follow(j) {
  clearTimeout(mtimer); mjob = j?.state === 'none' ? null : j; const v = app.visit, ask = mjob?.ask;
  if (busy()) mtimer = setTimeout(async () => { let n = mjob; try { n = await app.api(`job/${app.id}?make`); } catch { } if (v === app.visit && busy() && mjob.ask === ask) { if (n.ask !== ask) n = null; follow(n); if (n && !busy()) answered(n); } }, 500);
  showCreate();
}
function answered(j) {
  if (j.state === 'done' && j.result) { $('wish').value = ''; chosen = null; setIdea(j.result, j.ask); if (app.page !== 'create') app.toast('Your idea is ready in Create.'); $('idea').scrollIntoView({ block: 'nearest' }); }
  else if (j.state !== 'canceled') app.toast("That didn't work: " + (j.error || 'it was stopped.'));
}

// ---------- drawing graphics over the picture ----------

const NONE = { hold: null, zoom: 1, x: .5, y: .5 };
let joints = null;                             // a montage's title, joins and graphics, worked out once per version of it
/** What's on screen now: [item, seconds into it]. Footage that's cut out doesn't count. */
function onScreen(which = () => true) {
  if (!app.P || !gfx) return [];
  let list, t, cuts = [];
  if (app.show) { if (joints?.m !== app.show.m) joints = { m: app.show.m, list: gfx.montageItems(app.show.m) }; list = joints.list; t = app.showTime(); }
  else { list = app.live().graphics || []; t = app.now(); if (app.skipping()) cuts = app.joined.map(c => ({ start: c[0], end: c[1] })); }
  const out = [];
  for (const s of list) { if (t < s.start || t >= s.end || !which(s)) continue; const c = gfx.clock(s, cuts, t); if (c) out.push([{ ...s, dur: c.dur }, c.t]); }
  return out;
}
const PICTURE = new Set(['zoom', 'freeze']);
/** Freeze-frames and punch-ins change the picture itself. */
export function pictureAt() {
  const on = onScreen(s => PICTURE.has(s.type)); if (!on.length) return NONE;
  const c = gfx.camera(on);                                          // the export uses the same rule
  return c ? { hold: c.hold ? sourceOf(c.hold.start) : null, zoom: c.scale, x: c.x, y: c.y } : NONE;
}
/** The first moment that's still in the video, in the original's time. */
function sourceOf(t) {
  if (app.show) { const g = app.show.segs.findLast(s => s.at <= t + .001) || app.show.segs[0]; return g.start + t - g.at; }
  const c = app.skipping() && app.joined.find(c => t >= c[0] && t < c[1]); return c ? c[1] : t;
}
export const acting = () => pictureAt() !== NONE;

let painted = false;
export function paintGraphics() {
  const c = $('gfx'), on = onScreen();
  if (!on.length) { if (painted) { painted = false; c.getContext('2d').clearRect(0, 0, c.width, c.height); } return; }
  const r = $('frame').getBoundingClientRect(), w = Math.min(1920, Math.round(r.width * (devicePixelRatio || 1))), h = Math.round(w * r.height / r.width);
  if (!w || !h) return;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d'); g.clearRect(0, 0, w, h); painted = true;
  for (const [s, t] of on) paintOne(g, w, h, s, t);
}
function paintOne(g, w, h, s, t) { try { gfx.draw(g, w, h, s, t); } catch (e) { if (!paintOne.told) { paintOne.told = true; console.error(e); } } }

// ---------- captions ----------

const styleOf = p => ({ id: 'clean', params: {}, ...p?.caption_style });
let capKey = '';
export function paintCaptions() {
  const c = $('capt'), P = app.P && app.live(); if (!cap) return;
  let t = null; const show = app.show;
  if (P?.captions && app.A && (!show || show.m.voice)) {
    if (!cues || cues.m !== (show?.m || null)) {
      const { id, params } = styleOf(P); let at = 0; const kept = [];
      if (show) kept.push(...show.segs); else { for (const [a, b] of app.joined) { if (a > at) kept.push({ start: at, end: a }); at = b; } if (at < app.dur) kept.push({ start: at, end: app.dur }); }
      cues = { m: show?.m || null, id, params, list: cap.cuesFor(app.A, kept, { style: id, params, separate: !!show }) }; capKey = '';
      if (gfx) cues.list = gfx.makeRoom(cues.list, titles(P, show), 1920, 1080);          // step aside for words that are already on the picture, like the export does
    }
    const n = app.now(); t = show ? app.showTime() : app.joined.some(c => n >= c[0] && n < c[1]) ? null : n - app.joined.reduce((k, c) => k + Math.max(0, Math.min(n, c[1]) - c[0]), 0);
  }
  const state = t == null ? '' : cap.captionKey(cues.list, t, cues.id), r = $('frame').getBoundingClientRect(), w = Math.min(1920, Math.round(r.width * (devicePixelRatio || 1))), h = Math.round(w * r.height / r.width), k = state + w;
  if (state !== null && k === capKey) return; capKey = state === null ? null : k; if (!w || !h) return;
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext('2d'); if (!state && state !== null) return g.clearRect(0, 0, w, h);
  cap.drawCaptions(g, w, h, cues.list, t, cues.id, cues.params);
}
/** Graphics on the finished timeline, for makeRoom(). */
function titles(P, show) {
  if (show) return gfx.montageItems(show.m).map(g => ({ item: { ...g, dur: g.end - g.start }, start: g.start, end: g.end }));
  const cuts = app.joined.map(c => ({ start: c[0], end: c[1] })), early = t => t - app.joined.reduce((n, c) => n + Math.max(0, Math.min(t, c[1]) - c[0]), 0), out = [];
  for (const g of P.graphics || []) { const start = early(g.start), end = early(g.end); if (end - start > .03) out.push({ item: { ...g, dur: end - start }, start, end }); }
  return cuts && out;
}
const SAMPLE = ['Look', 'at', 'this'];
/** Three words said near the playhead, for the style pictures. */
function sampleWords() {
  const l = cap.wordsOf(app.A), t = app.now(), i = max(0, l.findIndex(w => w.end > t)), three = l.slice(i, i + 3).map(w => w.text.replace(/[.,?!]+$/, ''));
  return (three.length === 3 ? three : SAMPLE).map((text, k) => ({ text, start: .1 + k * .38, end: .42 + k * .38 }));
}
/** The row that opens Captions, in Create and in Export. */
export function captionRow(id) {
  const { el, icon, P } = app;
  return el('button', { type: 'button', className: 'capbar', id, onclick: () => app.openPage('captions') }, capRowParts());
}
const capRowParts = () => { const { el, icon, P } = app; return [icon('cc'), el('b', { textContent: 'Captions' }), el('span', { className: 'dim', textContent: P.captions ? cap?.STYLES[styleOf(P).id]?.label || 'On' : `Off. ${cap ? Object.keys(cap.STYLES).length : 8} styles` }), icon('go')]; };
const SIZES = { clean: 150, drama: 165, ink: 190, neon: 165, big: 260 };
let samples = [];                              // the style pictures: {id, words, g, on}
function sampleFrame(c, t) { const big = c.id === 'big'; cap.drawCaptions(c.g, 480, 270, c.list, t ?? (big ? .35 : 1.05), c.id, { size: SIZES[c.id] || 150, position: 'center' }); }
export function showCaptions() {
  const P = app.P, pane = $('paneCaptions'); if (!P || app.page !== 'captions') return; const { el, icon, btn } = app;
  if (!cap) return app.fill(pane, 'none', () => el('p', { className: 'dim', textContent: 'Getting the caption styles…' }));
  const now = styleOf(P), spec = cap.STYLES[now.id]?.params || {}, val = n => now.params[n] ?? spec[n].default, pos = 'position' in spec;
  const set = (fn, msg) => app.change(p => { p.captions = true; p.caption_style = app.copy(styleOf(p)); fn(p.caption_style); }, msg);
  const words = sampleWords(), k = JSON.stringify([P.captions, now, app.editing, app.shotAt(app.now())?.id]);
  if (pane.k !== k) samples = [];
  app.fill(pane, k, () => {
    const card = ([id, st]) => {
      const c = el('canvas', { className: 'cap', width: 480, height: 270 }), s = { id, g: c.getContext('2d'), list: cap.group(words, { style: id, params: { words: id === 'big' ? 1 : 3 } }), on: 0 }, on = P.captions && id === now.id, pic = app.framePic(() => app.live().shot_grades[app.shotAt(app.picTime)?.id] || app.live().grade); pic.append(c); samples.push(s); sampleFrame(s);
      const b = el('button', { type: 'button', className: 'look', id: 'cap-' + id, 'aria-pressed': String(on), disabled: !app.editing, onclick: () => set(x => { if (x.id !== id) { const p = x.params.position; x.id = id; x.params = p && cap.STYLES[id].params.position ? { position: p } : {}; } }) }, pic, el('b', {}, st.label, on && icon('check')));
      const go = () => { if (matchMedia('(prefers-reduced-motion: reduce)').matches) return; const n = ++s.on, t0 = performance.now(), run = () => { if (n !== s.on) return; sampleFrame(s, (performance.now() - t0) / 1000 % 1.7); requestAnimationFrame(run); }; run(); }, stop = () => { s.on++; sampleFrame(s); };
      b.onpointerenter = go; b.onpointerleave = b.onblur = stop; b.onfocus = () => { if (b.matches(':focus-visible')) go(); }; return b;
    };
    const live = (n, v) => { if (!app.P.caption_style) app.P.caption_style = app.copy(now); app.P.caption_style.params[n] = v; cues = null; capKey = ''; paintCaptions(); };
    const control = ([n, p]) => {
      const v = val(n), label = { Uppercase: 'ALL CAPS' }[p.label] || p.label;
      if (p.type === 'range') { const pct = p.max > 30; return slider(n === 'words' ? 'Words at a time' : label, v, p, v => live(n, v), v => pct ? percent(v / p.default) : round(v), 1); }
      if (p.type === 'boolean') return toggle(label, v, on => set(s => { s.params[n] = on; }), 'capp-' + n);
      if (p.type === 'select') return box(label, choice(p.options.map(o => [o, o[0].toUpperCase() + o.slice(1)]), v, v => set(s => { s.params[n] = v; }), 'capp-' + n));
      return box(label, dots(v, 'capp-' + n, c => set(s => { s.params[n] = c; }), c => live(n, c)));
    };
    const open = pane.querySelector('details')?.open;
    return [app.el('div', { className: 'rhead' }, el('button', { type: 'button', className: 'icon', 'aria-label': 'Back', title: 'Back (Esc)', onclick: app.closePage }, icon('back')), el('h2', { textContent: 'Captions' }), el('input', { id: 'captions', type: 'checkbox', className: 'switch', 'aria-label': 'Captions on the video', checked: P.captions, disabled: !app.editing, onchange: e => app.change(p => { p.captions = e.target.checked; }) })),
      el('p', { className: 'dim', textContent: P.captions ? 'On for the whole video. Press play to see them on the big picture.' : 'Pick a style to put the words people say on the picture.' }),
      el('div', { className: 'styles', id: 'capStyles' }, Object.entries(cap.STYLES).map(card)),
      btn('Fix a misheard word…', 'wide', openWords, null, { id: 'capFix', style: 'margin-top:18px' }),
      pos && el('div', { style: 'margin-top:18px' }, el('h3', { style: 'margin-bottom:8px', textContent: 'Where they sit' }), el('div', { className: 'seg', role: 'radiogroup', 'aria-label': 'Where they sit' }, ['top', 'center', 'bottom'].map(v => el('button', { type: 'button', role: 'radio', data: { f: 'pos' + v }, textContent: { top: 'Top', center: 'Middle', bottom: 'Bottom' }[v], 'aria-checked': String(val('position') === v), onclick: () => set(s => { s.params.position = v; }) })))),
      el('details', { open: !!open }, el('summary', {}, 'Fine-tune', icon('go')), el('div', { className: 'fieldset', id: 'capSet', style: 'margin:4px 0 8px' }, Object.entries(spec).filter(([n]) => n !== 'position' && !(n === 'words' && now.id === 'big')).map(control)))];
  });
  app.paintLooks();
  app.dock('captions', btn('Play', 'big', app.toggle, null, { id: 'capPlay' }), btn('Done', 'primary big', app.closePage, null, { id: 'capDone' }));
}

// ---------- music and sound effects ----------

// Short effects are decoded and kept, up to a limit. Songs, and long files used as an effect, are streamed: a decoded song takes about 100 MB.
const bufs = new Map(), voices = new Map();    // path -> decoded effect, 'long', null (won't play) or a promise; key -> what's playing
const SMALL = 1 << 20, ROOM = 48 << 20, bytes = b => b instanceof AudioBuffer ? b.length * b.numberOfChannels * 4 : 0;
let players = [];                              // for streaming: {el, g, path, busy}
const full = p => p && !p.startsWith('/') && !p.startsWith('kit/') ? 'kit/' + p : p;
function buffer(path) {
  path = full(path); const b = bufs.get(path);
  if (b === undefined && app.audio && sounds[path]) bufs.set(path, decode(path).then(x => { bufs.delete(path); bufs.set(path, x); let sum = 0; for (const [k, b] of [...bufs].reverse()) if ((sum += bytes(b)) > ROOM && k !== path) bufs.delete(k); }, () => { bufs.set(path, null); cantPlay(path); }));
  return b instanceof AudioBuffer || b === 'long' ? b : null;
}
async function decode(path) {
  const stop = new AbortController(), r = await fetch(sounds[path].url, { signal: stop.signal }); if (!r.ok) throw new Error();
  if (+r.headers.get('Content-Length') > SMALL) { stop.abort(); return 'long'; }
  return app.audio.decodeAudioData(await r.arrayBuffer());
}
const cantPlay = path => app.toast(`I couldn't play "${nameOfSound(path)}".`);
function player() {
  const el = new Audio(), g = app.audio.createGain(), p = { el, g, path: null, busy: false }; el.preload = 'auto'; g.gain.value = 0; app.audio.createMediaElementSource(el).connect(g).connect(app.audio.destination);
  el.onerror = () => { if (p.path && !p.bad) { p.bad = true; cantPlay(p.path); } }; players.push(p); return p;
}
/** Start or steer a streamed sound. True while it should be kept. */
function stream(w) {
  const ctx = app.audio, path = full(w.path); let v = voices.get(w.k);
  if (v && (!v.p || v.path !== path)) { end(v); voices.delete(w.k); v = null; }
  if (!v) {
    if (!sounds[path]) return false;
    const p = players.find(p => !p.busy && p.path === path) || players.find(p => !p.busy) || player(); p.busy = true;
    if (p.path !== path) { p.path = path; p.bad = false; p.el.src = sounds[path].url; }
    p.el.loop = !!w.loop; p.el.playbackRate = 1; v = { p, path, level: 0, at: 0 }; voices.set(w.k, v);
  }
  const { el, g } = v.p; if (v.p.bad || el.readyState < 1) return true;
  const long = isFinite(el.duration) && el.duration, pos = w.loop && long ? w.pos % long : w.pos; if (long && pos >= long) return false;
  let off = el.currentTime - pos; if (w.loop && long) off -= Math.round(off / long) * long;      // seconds ahead of the picture
  if (!v.on) { v.on = true; v.at = ctx.currentTime; el.currentTime = pos; el.play().catch(() => { }); }
  else if (!el.seeking) {                      // after a slow frame it catches up without a jump; only a real seek or a long stall moves it
    if (Math.abs(off) > .7 && ctx.currentTime - v.at > .8) { v.at = ctx.currentTime; el.currentTime = pos; }
    const rate = Math.abs(off) > .7 || Math.abs(off) < (el.playbackRate === 1 ? .06 : .02) ? 1 : 1 - app.clamp(off * .2, -.03, .03); if (Math.abs(el.playbackRate - rate) > .002) el.playbackRate = rate;
  }
  if (Math.abs(v.level - w.level) > .002) { v.level = w.level; g.gain.setTargetAtTime(w.level, ctx.currentTime, .04); }
  return true;
}
const nameOfSound = p => p ? sounds[full(p)]?.name || app.base(p).replace(/\.[^.]+$/, '') : 'None';
/** Seconds of finished video between two source times. */
const between = (a, b) => b - a - (app.skipping() ? app.joined.reduce((n, c) => n + Math.max(0, Math.min(b, c[1]) - Math.max(a, c[0])), 0) : 0);
let curves = new Map(), keptNow = null;       // how loud each song is over time, worked out by the same code as the export
const forget = () => { curves.clear(); keptNow = null; };
/** What's left of the video, in playing order. */
function kept() {
  if (app.show) return app.show.segs;
  if (!keptNow) { let at = 0; keptNow = []; for (const [a, b] of app.skipping() ? app.joined : []) { if (a > at) keptNow.push({ start: at, end: a }); at = b; } if (at < app.dur) keptNow.push({ start: at, end: app.dur }); }
  return keptNow;
}
/** Loudness (0..) of a song at a time on the finished timeline. */
function loudness(k, track, at) {
  const about = JSON.stringify([track, app.skipping()]); let c = curves.get(k);
  if (c?.about !== about) { c = { about, curve: gfx.musicCurve(track, track.duck && cap ? gfx.speech(cap.retime(cap.wordsOf(app.A), kept()).flat()) : []) }; curves.set(k, c); }
  return gfx.curveAt(c.curve, at);
}
/** Everything that should be heard now: {k, path, pos (seconds into it), level, loop}. */
function wanted() {
  if (!gfx) return [];
  const out = [], t = app.now(), sfx = (s, pos) => { if (s.sound && pos >= 0 && pos < 12) out.push({ k: s.id, path: s.sound, pos, level: 10 ** (gfx.soundDb(s.sound) / 20) }); };
  const song = (k, path, track, at) => out.push({ k, path, pos: at - track.start, loop: true, level: loudness(k, track, at) });
  if (app.show) {
    const m = app.show.m, at = app.showTime();
    if (m.music) song(m.id, m.music, { start: 0, end: app.show.length, db: m.music_db, duck: m.voice }, at);
    for (const s of m.graphics || []) sfx(s, at - s.start);
    return out;
  }
  const done = between(0, t);
  for (const s of app.live().music || []) if (t >= s.start && t < s.end) song(s.id, s.path, { start: between(0, s.start), end: between(0, s.end), db: s.db, duck: s.duck }, done);
  for (const s of app.live().graphics || []) if (t >= s.start && t < s.start + 12 && between(s.start, s.end) > .03) sfx(s, between(s.start, t));
  return out;
}
/** Get the sounds ready when play is clicked: Safari only lets a player start by itself later if a click has touched it once. */
export function warmUp() {
  if (!gfx || !app.audio) return;
  while (players.length < 3) { const { el } = player(); el.play().catch(() => { }); el.pause(); }
  const p = app.show ? app.show.m : app.live(); for (const x of (p.graphics || []).slice(0, 16)) if (x.sound) buffer(x.sound);
}
export function syncSound() {
  if (!app.audio || !app.playing || app.vids[app.cur].seeking) return;
  const ctx = app.audio, keep = new Set();
  for (const w of wanted()) {
    const b = w.loop ? 'long' : buffer(w.path); if (!b) continue;
    if (b === 'long') { if (stream(w)) keep.add(w.k); continue; }
    if (w.pos >= b.duration) continue;
    keep.add(w.k); let v = voices.get(w.k);
    if (v && (v.path !== w.path || Math.abs(v.pos + ctx.currentTime - v.when - w.pos) > .5)) { end(v); v = null; }
    if (!v) {
      const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = b; g.gain.value = 0; src.connect(g).connect(ctx.destination); src.start(0, w.pos);
      v = { src, g, path: w.path, pos: w.pos, when: ctx.currentTime, level: w.level }; voices.set(w.k, v); g.gain.setTargetAtTime(w.level, ctx.currentTime, .01);
    } else if (Math.abs(v.level - w.level) > .002) { v.level = w.level; v.g.gain.setTargetAtTime(w.level, ctx.currentTime, .04); }
  }
  for (const [k, v] of voices) if (!keep.has(k)) { end(v); voices.delete(k); }
}
function end(v) {
  const t = app.audio.currentTime, { p } = v; (p || v).g.gain.setTargetAtTime(0, t, .015);
  if (p) setTimeout(() => { p.el.pause(); p.busy = false; }, 100); else try { v.src.stop(t + .1); } catch { }
}
export function hush() { for (const v of voices.values()) end(v); voices.clear(); }

// ---------- the panel ----------

export const picked = kind => chosen?.kind === kind && !chosen.inside ? chosen.id : null;
export function pick(kind, id, inside = null) { chosen = id && { kind, id, inside }; if (id && !inside) openId = null; app.page === 'create' ? showCreate() : app.setTab('create', true); app.paint(); if (id) $('paneCreate').scrollTop = 0; }
export function openMontage(i) { chosen = null; openId = i; under = 'Montages'; app.page === 'create' ? showCreate() : app.setTab('create', true); $('paneCreate').scrollTop = 0; }
/** Back to the front page of Create. */
export function closeAll() { stopPlacing(); if (openId || chosen?.inside) { if (app.show) app.endShow(); } chosen = openId = null; app.paint(); }
const listIn = (p, c) => c.kind === 'music' ? p.music : c.inside ? p.montages?.find(m => m.id === c.inside)?.graphics : p.graphics;
const chosenItem = (p = app.P) => chosen && p ? (listIn(p, chosen) || []).find(x => x.id === chosen.id) : null;
const montage = (p = app.P) => openId && p?.montages?.find(m => m.id === openId);
const editItem = fn => app.change(p => { const s = chosenItem(p); if (s) fn(s, p); });
const editMontage = fn => app.change(p => { const m = montage(p); if (m) fn(m); });
export function nameOf(kind, s) { return kind === 'music' ? nameOfSound(s.path) : (s.text || '').replace(/\*/g, '') || T[s.type]?.label || 'Graphic'; }
export function removePicked() { if (!chosenItem() || app.locked()) return false; const c = chosen; chosen = null; app.change(p => drop(listIn(p, c), c.id), 'Removed.'); return true; }
/** Escape: one step back. */
export function back() {
  if (stopPlacing()) return true;
  if (app.page !== 'create') return false;
  if (chosen) { const inside = chosen.inside; chosen = null; if (!inside && app.show) app.endShow(); } else if (openId) { openId = null; if (app.show) app.endShow(); } else return false;
  $('paneCreate').scrollTop = 0; showCreate(); app.paint(); return true;
}

/** A montage field that's being typed in only counts once it's left. Count it now. */
export function settle() { const a = document.activeElement; if (a?.matches?.('#mName, #mTitle')) a.onchange(); }
export function movedTo(t) {
  if (app.page !== 'create') return showGrab();
  const c = $('atChip'), text = atOn ? 'at ' + app.clock(t) : 'Use this moment';
  if (c.said !== text) { c.said = text; c.replaceChildren(text, ...(atOn ? [app.icon('x')] : [])); c.classList.toggle('off', !atOn); c.setAttribute('aria-label', atOn ? `About ${app.clock(t)}. Click to leave the time out.` : `Say it's about ${app.clock(t)}`); }
  $('addHint').textContent = `Click one to add it at ${app.clock(t)}.`; $('musicHint').textContent = `Click one to start it at ${app.clock(t)}.`;
  showGrab();
}
export function showCreate() {
  if (app.page !== 'create' || !app.P) { $('grab').hidden = true; return; }
  const making = busy(); if (chosen && !chosenItem()) chosen = null; if (openId && !montage()) openId = null;
  const item = !idea && chosenItem(), m = !idea && !item && montage(), inside = !!item || !!m, wish = !!$('wish').value.trim();
  $('asking').hidden = inside; $('editor').hidden = !inside; $('shelf').hidden = inside || !!idea;
  $('making').hidden = !making; if (making) { const n = Math.round((Date.now() - since) / 1000); $('makingMsg').textContent = n > 45 ? `Still going, ${n} seconds so far…` : n > 9 ? 'Still working. Something drawn just for you can take half a minute…' : 'Working it out…'; }
  $('makeBtn').disabled = making || !app.ready || !app.editing || !wish; $('makeBtn').textContent = making ? 'Working…' : waiting() ? 'Send' : 'Make it'; $('wish').disabled = making;
  $('wish').placeholder = waiting() ? 'Make it bigger, or a bit later' : app.ready ? 'A big gold 27 when I blow out the candles' : "Ready once I've listened to the whole video";
  $('wishLabel').textContent = waiting() ? 'What should change?' : 'Tell me what you want';
  $('examples').hidden = making || !!idea || wish;
  showIdea();
  if (item) showItem(item); else if (m) showMontage(m); else {
    $('editor').k = $('editor').go = null; showShelf();
    app.dock('create' + !!idea, app.btn('Next: Export', idea ? 'big' : 'primary big', () => app.setTab('export')));
  }
  $('atChip').said = null; movedTo(app.now());
}

const { min, max, round } = Math;
const box = (label, ...kids) => app.el('div', { className: 'set' }, app.el('span', { textContent: label }), ...kids);
function stepper(label, text, less, more) {
  const { el } = app, b = (t, w, fn) => { const x = el('button', { type: 'button', textContent: t, onclick: fn, id: `${label}-${w}` }); x.setAttribute('aria-label', `${label} ${w}`); return x; };
  return el('span', { className: 'step' }, b('−', 'less', less), el('output', { textContent: text }), b('+', 'more', more));
}
const head = title => app.el('div', { className: 'rhead' }, app.el('button', { className: 'icon', type: 'button', id: 'editorBack', title: 'Back (Esc)', 'aria-label': 'Back', onclick: back }, app.icon('back')), app.el('h2', { textContent: title }));
const toggle = (text, on, fn, id) => app.el('label', { className: 'opt flat' }, app.el('b', { textContent: text }), app.el('input', { type: 'checkbox', className: 'switch', id, checked: on, disabled: !app.editing, onchange: e => fn(e.target.checked) }));
function choice(options, value, fn, id) { const s = app.el('select', { id, onchange: () => fn(s.value) }, ...options.map(([value, textContent]) => app.el('option', { value, textContent }))); s.value = value; return s; }
function soundChoice(value, kind, none, fn, id) {
  value = full(value) || ''; const l = Object.entries(sounds).filter(([, s]) => (s.kind === kind || s.kind === 'mine') && !s.missing).map(([p, s]) => [p, s.name]);
  if (value && !l.some(x => x[0] === value)) l.push([value, nameOfSound(value)]);
  const s = choice([...(none ? [['', none]] : []), ...l, ['?', 'Choose a file…']], value, async v => { if (v === '?') { v = await pickSound(); if (!v) { s.value = value; return; } } fn(v || null); }, id); return s;
}
async function pickSound() { const v = app.visit; try { const r = await app.api('choose', { what: 'music' }); if (v !== app.visit || !r.path) return null; sounds[r.path] = { url: r.url, name: r.name, kind: 'mine' }; return r.path; } catch (e) { app.toast(e.message); return null; } }
/** A slider that shows its effect while it moves and counts as one change. */
function slider(label, value, spec, set, show = v => v, step = spec.max - spec.min > 20 ? 1 : .01) {
  const { el } = app, out = el('output', { textContent: show(value) }), i = el('input', { type: 'range', min: spec.min, max: spec.max, step, value }), fill = () => { const k = (i.value - spec.min) / (spec.max - spec.min) * 100 + '%'; i.style.setProperty('--p', k); i.style.setProperty('--z', '0%'); };
  i.id = 'sl-' + label.replace(/\W+/g, '-').toLowerCase(); fill();
  i.oninput = () => { if (!app.editing) return; set(+i.value); fill(); out.textContent = show(+i.value); stale(); app.draw(); app.paint(); showGrab(); }; i.onchange = () => { if (!app.locked()) app.commit(); };
  return el('div', { className: 'sl' }, el('label', { textContent: label, htmlFor: i.id }), out, i);
}
const percent = v => round(v * 100) + '%', loudName = v => v <= -40 ? 'Barely there' : v < -26 ? 'Very quiet' : v < -20 ? 'Quiet' : v < -13 ? 'Soft' : v < -7 ? 'Clear' : 'Loud', NAMES = { '#ffffff': 'White', '#ffcf4a': 'Gold', '#ff6b6b': 'Coral', '#ff4d9d': 'Pink', '#5cc8ff': 'Sky', '#7ee0a1': 'Mint', '#111111': 'Black' }, COLORS = ['#ffffff', '#ffcf4a', '#ff6b6b', '#ff4d9d', '#5cc8ff', '#7ee0a1', '#111111'];
/** Colors to click, plus any color. `live` shows it while the Mac's color window is being dragged in. */
function dots(value, id, pickIt, live) {
  const { el } = app, own = el('input', { type: 'color', value, title: 'Any color', id });
  own.oninput = () => { if (app.editing) live(own.value); }; own.onchange = () => { if (!app.locked()) app.commit(); };
  return el('div', { className: 'dots' }, ...COLORS.map(c => { const b = el('button', { type: 'button', style: `background:${c}`, onclick: () => pickIt(c) }); b.title = NAMES[c]; b.setAttribute('aria-label', NAMES[c]); b.setAttribute('aria-pressed', c === value); return b; }), own);
}
const lengthOf = m => m.clips.reduce((n, c) => n + c.end - c.start, 0);
const inShow = () => { if (!app.show) app.startShow(app.P.montages.find(m => m.id === chosen.inside)); };

/** Settings of the chosen graphic or music. */
export function showItem(s = chosenItem()) {
  if (!s) return;
  const { el, clock } = app, ed = $('editor'), k = JSON.stringify([s, chosen, app.editing]); if (ed.k === k) return;
  const focus = document.activeElement?.closest?.('#editor') && document.activeElement.id; ed.k = k;
  const dur = chosen.inside ? lengthOf(app.P.montages.find(m => m.id === chosen.inside)) : app.dur, music = chosen.kind === 'music', t = T[s.type], unit = music ? 1 : .1;
  const when = box('When', el('div', { className: 'times' }, el('span', {}, 'Starts', stepper('Start', clock(s.start, true), () => editItem(s => { const d = min(unit, s.start); s.start -= d; s.end -= d; }), () => editItem(s => { const d = min(unit, dur - s.end); s.start += d; s.end += d; }))),
    el('span', {}, 'Stays', stepper('Length', app.secs(s.end - s.start), () => editItem(s => { s.end = max(s.start + .2, s.end - unit); }), () => editItem(s => { s.end = min(dur, s.end + unit); })))));
  const parts = [];
  if (music) parts.push(box('Song', soundChoice(s.path, 'music', null, v => editItem(s => { s.path = v; }), 'songPick')), slider('Volume', s.db, { min: -40, max: 0 }, v => { chosenItem().db = v; }, loudName),
    toggle('Get quieter while someone talks', s.duck, on => editItem(s => { s.duck = on; }), 'itemDuck'), when);
  else {
    const vals = gfx.settings(s);
    if (t?.text != null) { const i = el('input', { id: 'itemText', className: 'text', value: s.text ?? t.text, maxLength: 200 }); i.setAttribute('aria-label', 'Words'); typing(i, v => { chosenItem().text = v; }); parts.push(box(s.type === 'emoji-burst' ? 'Emoji' : 'Words', i, room(i), ...(s.type === 'word-pop' || s.type === 'freeze' ? [el('small', { textContent: 'Put *stars* around a word to color it.' })] : []))); }
    for (const [n, p] of Object.entries(t?.params || {})) {
      if (n === 'x' || n === 'y' || p.type === 'scene') continue;
      const set = v => { chosenItem().params[n] = v; };
      if (p.type === 'text') { const i = el('input', { id: 'p-' + n, className: 'text', value: vals[n], maxLength: 200 }); i.setAttribute('aria-label', p.label); typing(i, set); parts.push(box(p.label, i, room(i))); }
      else if (p.type === 'choice') parts.push(box(p.label, choice(p.options.map(o => [o, /^\d+$/.test(o) ? 'Burn ' + o : o[0].toUpperCase() + o.slice(1)]), vals[n], v => editItem(s => { s.params[n] = v; }), 'p-' + n)));
      else if (p.type === 'color') {
        parts.push(box(p.label, dots(vals[n], 'p-' + n, c => editItem(s => { s.params[n] = c; }), c => { set(c); stale(); app.draw(); })));
      } else parts.push(slider(p.label, vals[n], p, set, p.max > 20 ? undefined : percent));
    }
    parts.push(when, box('Sound', soundChoice(s.sound, 'sfx', 'No sound', v => editItem(s => { s.sound = v; }), 'soundPick')));
  }
  const here = app.show ? app.showTime() : app.now(), move = !chosen.inside && app.btn('Move to the playhead', '', () => { const t = app.now(); editItem(s => { const d = s.end - s.start; s.start = min(t, dur - .3); s.end = min(dur, s.start + d); }); app.toast(`Moved to ${clock(t)}.`, true); }, null, { id: 'itemMove', disabled: !app.editing });
  parts.push(el('div', { className: 'two', style: 'margin:0' + (move ? '' : ';grid-template-columns:1fr') }, move, app.btn('Remove', '', removePicked, null, { id: 'itemRemove', disabled: !app.editing })));
  ed.replaceChildren(head(music ? nameOfSound(s.path) : t?.label || 'Graphic'), el('p', { className: 'dim', textContent: music ? 'Drag its ends on the timeline to make it longer or shorter.' : t?.params.x ? 'Drag it on the picture to move it.' : 'It fills the whole picture.' }), el('div', { className: 'fieldset' }, parts)); if (focus) $(focus)?.focus({ preventScroll: true });
  app.dock('item' + chosen.id, app.btn('Play', 'big', () => { const s = chosenItem(); if (chosen.inside) inShow(); app.playPart(max(0, s.start - 1), min(s.end + .6, s.start + 12)); }, null, { id: 'itemPlay' }), app.btn('Done', 'primary big', back, null, { id: 'itemDone' }));
  if (ed.go !== chosen) {                      // just picked: go to where it can be seen
    ed.go = chosen; const at = s.start + (music ? 0 : min(1, (s.end - s.start) * .45));
    if (!app.playing) { if (chosen.inside) { inShow(); app.seekShow(at); } else if (app.show || app.now() < s.start || app.now() >= s.end || (!music && app.now() < at)) app.seek(at); }
  }
}
/** Says how much room is left once a text gets long. */
function room(i) {
  const s = app.el('small', { className: 'room' }), say = () => { const n = i.value.length, m = i.maxLength; s.hidden = n < Math.min(60, m * .6); s.textContent = n >= m ? `That's all that fits: ${m} characters.` : `${n} of ${m} characters. Long text comes out small.`; };
  i.addEventListener('input', say); say(); return s;
}
/** Typing shows at once; leaving the field or a short pause counts as one change. */
function typing(i, set) {
  i.oninput = () => { if (!app.editing) return; set(i.value); $('editor').k = JSON.stringify([chosenItem(), chosen, app.editing]); stale(); app.draw(); app.paint(); showGrab(); clearTimeout(i.t); i.t = setTimeout(() => { if (app.P && app.editing) app.commit(); }, 700); };
  i.onchange = () => { clearTimeout(i.t); if (app.editing) app.commit(); }; i.onkeydown = e => { if (e.key === 'Enter') i.blur(); };
}

function showMontage(m) {
  const { el, clock, icon, btn } = app, ed = $('editor'), working = app.working(), k = JSON.stringify([m, app.editing, app.ready, working]), length = lengthOf(m), alone = m.use !== 'front';
  app.dock('montage' + [m.id, alone, working, app.editing, !!m.clips.length], btn('Play', 'big', () => { app.startShow(montage()); app.play(); }, null, { id: 'mPlay', disabled: !m.clips.length }),
    alone ? btn('Export it', 'primary big', () => app.exportMontage(m.id, 'final'), null, { id: 'mExport', disabled: !m.clips.length || !app.ready || !app.editing || working }) : btn('Done', 'primary big', back, null, { id: 'mDone' }));
  if (ed.k === k) return;
  const swap = (a, b) => { if (b < 0 || b >= m.clips.length || a === b) return; editMontage(m => { m.clips.splice(b, 0, ...m.clips.splice(a, 1)); }); };
  let at = 0;
  app.fill(ed, k, () => {
    const clips = m.clips.map((c, i) => {
      const from = at, l = app.A.lines.filter(l => l.end > c.start + .2 && l.start < c.end - .2).map(l => l.text.trim()).join(' '); at += c.end - c.start;
      const li = el('li', { draggable: app.editing, tabIndex: 0, data: { f: 'clip' + i }, title: 'Drag to reorder, or press ⌥↑ and ⌥↓' }, icon('grip'), app.shotPic(app.shotAt(c.start)),
        el('button', { type: 'button', className: 'ct', title: 'Play from here', onclick: () => { app.startShow(montage(), from); app.play(); } }, el('span', { textContent: l ? `“${l}”` : 'No talking' }), el('small', { className: 'num', textContent: `${clock(c.start)}, ${app.secs(c.end - c.start)}` })),
        el('button', { type: 'button', className: 'icon', id: `clip${i}x`, 'aria-label': `Take out clip ${i + 1}, from ${clock(c.start)}`, title: 'Take it out', disabled: !app.editing, onclick: () => editMontage(m => { m.clips.splice(i, 1); }) }, icon('x')));
      li.ondragstart = e => { e.dataTransfer.setData('text/plain', 'clip' + i); e.dataTransfer.effectAllowed = 'move'; }; li.ondragover = e => { e.preventDefault(); li.classList.add('over'); }; li.ondragleave = () => li.classList.remove('over');
      li.ondrop = e => { e.preventDefault(); li.classList.remove('over'); const a = /^clip(\d+)$/.exec(e.dataTransfer.getData('text/plain')); if (a) swap(+a[1], i); };
      li.onkeydown = e => { const d = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (d && e.altKey) { e.preventDefault(); e.stopPropagation(); swap(i, i + d); ed.querySelector(`[data-f="clip${i + d}"]`)?.focus(); } };
      return li;
    });
    const name = el('input', { type: 'text', id: 'mName', value: m.name, maxLength: 80, onchange: () => editMontage(m => { m.name = name.value.trim() || 'Montage'; }), onkeydown: e => { if (e.key === 'Enter') name.blur(); } }), title = el('input', { type: 'text', id: 'mTitle', value: m.title, maxLength: 120, placeholder: 'None', onchange: () => editMontage(m => { m.title = title.value; }), onkeydown: e => { if (e.key === 'Enter') title.blur(); } });
    const field = (label, input) => el('label', {}, el('span', { textContent: label }), input, room(input));
    return [head(m.name), el('p', { className: 'dim', textContent: `${m.clips.length} ${m.clips.length === 1 ? 'clip' : 'clips'}, ${app.secs(length)}. ${m.clips.length > 1 ? 'Drag to reorder.' : ''}` }), el('ol', { className: 'clips' }, clips),
      btn('Add 4 seconds from the playhead', 'small wide', () => { const t = app.show ? app.show.back : app.now(); editMontage(m => { m.clips.push({ start: t, end: min(app.dur, t + 4) }); }); }, null, { id: 'mAdd', style: 'margin-top:8px', disabled: !app.editing }),
      el('div', { className: 'fieldset' }, box('Music', soundChoice(m.music, 'music', 'No music', v => editMontage(m => { m.music = v; }), 'mMusic')), m.music && slider('Music volume', m.music_db, { min: -40, max: 0 }, v => { montage().music_db = v; }, loudName),
        el('div', {}, el('span', { className: 'fl', textContent: 'Where it goes' }), el('div', { className: 'seg', role: 'radiogroup', 'aria-label': 'Where it goes' }, [['front', 'Start of the vlog'], ['separate', 'Its own video']].map(([v, x]) => el('button', { type: 'button', role: 'radio', textContent: x, id: 'mUse-' + v, 'aria-checked': String(m.use === v), onclick: () => editMontage(m => { m.use = v; }) })))),
        toggle('Keep the voices', m.voice, on => editMontage(m => { m.voice = on; }), 'mVoice'), field('Title on screen', title), box('Between clips', choice([['cut', 'Straight cut'], ['flash', 'Flash'], ['dip', 'Dip to black'], ['leak', 'Film burn']], m.transition, v => editMontage(m => { m.transition = v; }), 'mJoin')), field('Name', name),
        m.graphics?.length > 0 && box('On screen', el('ul', { className: 'plainlist' }, m.graphics.map(g => el('li', {}, el('button', { className: 'line', type: 'button', onclick: () => pick('graphics', g.id, m.id) }, el('span', { textContent: nameOf('graphics', g) }), el('small', { textContent: clock(g.start) }), icon('go')))))),
        el('div', { className: 'two', style: 'margin:0' }, btn('Quick draft of it', 'small', () => app.exportMontage(m.id, 'draft'), null, { id: 'mDraft', title: 'Export just this montage, smaller and faster to make', disabled: !m.clips.length || !app.ready || !app.editing || working }),
          btn('Delete this montage', 'small', () => { if (app.locked()) return; const i = m.id; openId = null; if (app.show) app.endShow(); app.change(p => drop(p.montages, i), 'Montage deleted.'); }, null, { id: 'mDelete', disabled: !app.editing })))];
  });
}

function showShelf() {
  const { el, clock, icon, btn } = app, P = app.P, ms = P.montages || [], tunes = P.music || [], gs = P.graphics || [], n = app.A.suggestions.filter(s => s.kind === 'highlight' && app.status(s) !== 'rejected').length;
  for (const n of ['Add', 'Montages', 'Music']) { const on = under === n; $('under' + n).setAttribute('aria-selected', on); $('under' + n).tabIndex = on ? 0 : -1; $('shelf' + n).hidden = !on; }
  app.fill($('capOpen'), JSON.stringify([P.captions, P.caption_style?.id, !!cap]), capRowParts); if (!shotBehind()) buildGallery.k = null; else if (under === 'Add') buildGallery();
  const k = JSON.stringify([ms, tunes, gs, n, app.editing, Object.keys(sounds).length, !!gfx, under]), shelf = $('shelf'); if (shelf.k === k) return; shelf.k = k;
  const line = (title, note, fn, pic) => el('button', { type: 'button', className: 'mon' + (pic ? '' : ' plain'), onclick: fn }, pic, el('span', {}, el('b', { textContent: title }), el('small', { textContent: note })), icon('go'));
  $('graphics').replaceChildren(...gs.map(g => { const t = T[g.type]?.label || 'Graphic', name = nameOf('graphics', g); return line(name === t ? t : `${t}: ${name}`, `${clock(g.start)}, stays ${app.secs(g.end - g.start)}`, () => pick('graphics', g.id)); }));
  $('montages').replaceChildren(...ms.map(m => line(m.name, `${m.clips.length} ${m.clips.length === 1 ? 'clip' : 'clips'}, ${app.secs(lengthOf(m))}. ${m.use === 'front' ? 'Plays first in the vlog' : 'Its own video'}`, () => openMontage(m.id), m.clips[0] && app.shotPic(app.shotAt(m.clips[0].start)))));
  $('newMontage').replaceChildren(...(n ? [el('h3', { textContent: ms.length ? 'Make another' : 'Turn your best moments into a recap' }), el('p', { className: 'dim', textContent: `Uses the ${n === 1 ? 'best moment' : n + ' best moments'} in your video. You choose which stay.` }), btn('Make a 30-second recap', '', app.makeRecap, null, { id: 'recap', disabled: !app.editing })]
    : [el('h3', { textContent: 'Make a montage' }), el('p', { className: 'dim', textContent: 'Type what you want in the box above, for example "a montage of the food". Or start an empty one and add clips from the playhead.' }), btn('Start an empty one', '', () => { const t = app.now(), i = app.newId(); app.change(p => listOf(p, 'montages').push({ id: i, name: 'Montage', clips: [{ start: t, end: min(app.dur, t + 4) }], transition: 'cut', title: '', music: null, music_db: -16, voice: true, use: 'separate', graphics: [] })); openMontage(i); }, null, { id: 'recap', disabled: !app.editing })]));
  $('tunes').replaceChildren(...tunes.map(s => line(nameOfSound(s.path), `${clock(s.start)} to ${clock(s.end)}`, () => pick('music', s.id))));
  $('songs').replaceChildren(...Object.entries(sounds).filter(([, s]) => (s.kind === 'music' || s.kind === 'mine') && !s.missing).map(([p, s]) => el('button', { type: 'button', className: 'make', disabled: !app.editing, onclick: () => addMusic(p) }, el('span', {}, el('b', { textContent: s.name }), el('small', { textContent: 'Gets quieter when somebody talks' })), icon('note'))), btn('Use my own song…', '', async () => { const p = await pickSound(); if (p) { shelf.k = null; addMusic(p); } }, null, { id: 'ownSong', disabled: !app.editing }));
}
const DEMO = { flash: .1, dip: .25, 'film-burn': .22, 'count-up': 2.4 };       // the moment that shows best in the gallery
const WORDS = new Set(['word-pop', 'drama-title', 'chapter', 'lower-third', 'place', 'count-up']);      // shown big and in the middle, to be readable that small
const SHELVES = [['Words', ['Words', 'Titles']], ['Party', ['Party']], ['Pointers and extras', ['Point at things', 'YouTube']], ['Film effects', ['Film', 'Picture']]];
let backdrop = null;                           // {c, k}: a clear frame of this video, behind the samples
/** The picture behind the samples, in the video's colors. Null until it's loaded. */
function shotBehind() {
  if (!app.P) return null;                        // the home page: no video, no picture
  const shot = app.judges()[0] || app.A?.shots[0]; if (!shot) return gfx ? { none: true } : null;
  const img = app.thumb(shot), grade = app.P.shot_grades[shot.id] || app.P.grade, k = shot.id + app.key(grade); if (!img) return null;
  if (backdrop?.k !== k) { backdrop = { k, c: app.el('canvas', { width: 256, height: 144 }) }; app.small(backdrop.c.getContext('2d'), img, grade); } return backdrop;
}
/** The gallery, drawn by the same code as the video. */
function buildGallery() {
  if (!gfx) return; const back = shotBehind(), key = back?.k || 'plain'; if (buildGallery.k === key) return; buildGallery.k = key;
  const { el } = app;
  const tile = ([type, t]) => {
    const c = el('canvas', { width: 256, height: 144 }), g = c.getContext('2d'), item = { id: 'demo', type, start: 0, end: type === 'progress' ? 8 : t.length, text: t.text, params: { ...(PICTURE.has(type) || !t.params.size ? {} : { size: min(t.params.size.max, WORDS.has(type) ? 2 : 1.5) }), ...(WORDS.has(type) && t.params.y ? { x: .5, y: .5 } : {}) } }; let on = 0;
    const frame = s => {
      const p = PICTURE.has(type) && gfx.picture(item, s) || { scale: 1, x: .5, y: .5 };
      g.fillStyle = '#3a3a3a'; g.fillRect(0, 0, 256, 144); if (back?.c) { g.save(); g.translate(p.x * 256 * (1 - p.scale), p.y * 144 * (1 - p.scale)); g.scale(p.scale, p.scale); g.drawImage(back.c, 0, 0); g.restore(); }
      paintOne(g, 256, 144, item, s);
    }, rest = () => frame(DEMO[type] ?? min(1.6, item.end * .5)); rest();
    const b = el('button', { className: 'tile', type: 'button', title: `Add ${t.label.toLowerCase()} at the playhead`, data: { type }, onclick: () => add(type) }, el('span', { className: 'pic' }, c), t.label);
    const go = () => { if (matchMedia('(prefers-reduced-motion: reduce)').matches) return; const s = performance.now(), n = ++on, run = () => { if (n !== on) return; frame((performance.now() - s) / 1000 % (item.end + .4)); requestAnimationFrame(run); }; run(); };
    b.onpointerenter = go; b.onpointerleave = b.onblur = () => { on++; rest(); }; b.onfocus = () => { if (b.matches(':focus-visible')) go(); }; return b;
  };
  const all = Object.entries(T).filter(([n]) => n !== 'custom'), shelfOf = l => all.filter(([, t]) => l.includes(t.group));
  $('gallery').replaceChildren(...SHELVES.flatMap(([title, l]) => { const some = shelfOf(l); return some.length ? [el('h3', { className: 'cat', textContent: title }), el('div', { className: 'tiles' }, some.map(tile))] : []; }));
}
/** These point at something, so the spot comes first. */
const SPOT = { circle: 'Click what you want to circle', 'note-arrow': 'Click what the note should point at' };
let placing = null;
function stopPlacing() { if (!placing) return false; placing.remove(); placing = null; return true; }
function askSpot(type) {
  if (app.playing) app.pause(); stopPlacing(); const { el, btn } = app, done = (x, y) => { stopPlacing(); add(type, { x: Math.min(.97, max(.03, x)), y: Math.min(.95, max(.05, y)) }); };
  placing = el('div', { id: 'place', tabIndex: 0, role: 'button', 'aria-label': SPOT[type] + '. Enter uses the middle.' }, el('p', {}, SPOT[type], btn('Cancel', 'small', e => { e.stopPropagation(); stopPlacing(); })));
  placing.onclick = e => { const r = placing.getBoundingClientRect(); done((e.clientX - r.x) / r.width, (e.clientY - r.y) / r.height); };
  placing.onkeydown = e => { if (e.key === 'Enter' && e.target === placing) { e.preventDefault(); e.stopPropagation(); done(.5, .5); } };
  $('frame').append(placing); placing.focus({ preventScroll: true });
}
function add(type, spot) {
  if (app.locked() || !app.dur) return;
  if (app.show) app.endShow(); if (SPOT[type] && !spot) return askSpot(type); stopPlacing(); if (app.playing) app.pause();
  const t = T[type], start = min(app.now(), app.dur - .3), s = { id: app.newId(), type, start, end: min(app.dur, start + t.length), text: t.text ?? '', params: !spot ? {} : type === 'circle' ? spot : { tx: spot.x, ty: spot.y, x: spot.x > .5 ? spot.x - .24 : spot.x + .24, y: spot.y > .4 ? spot.y - .22 : spot.y + .22 }, sound: full(t.sound) || null };
  chosen = { kind: 'graphics', id: s.id, inside: null }; app.change(p => { listOf(p, 'graphics').push(s); app.order(p.graphics); }, `${t.label} added at ${app.clock(start)}.`); $('paneCreate').scrollTop = 0;
}
function addMusic(path) {
  if (app.locked()) return; if (app.show) app.endShow();
  const s = { id: app.newId(), path, start: app.now(), end: min(app.dur, app.now() + 60), db: -18, duck: true }; if (s.end - s.start < .5) return app.toast('Move away from the end of the video first.');
  chosen = { kind: 'music', id: s.id, inside: null }; app.change(p => { listOf(p, 'music').push(s); app.order(p.music); }, `${nameOfSound(path)} music added.`); $('paneCreate').scrollTop = 0;
}

// ---------- moving a graphic on the picture ----------

let measured = null;
/** Where a graphic really is, 0..1 of the frame, found by drawing it small and looking. */
function bounds(s) {
  const k = JSON.stringify([s.type, s.text, s.params, s.end - s.start]); if (measured?.k === k) return measured.b;
  const w = 240, h = 135, c = app.el('canvas', { width: w, height: h }), g = c.getContext('2d', { willReadFrequently: true }); paintOne(g, w, h, s, (s.end - s.start) * .5);
  const d = g.getImageData(0, 0, w, h).data; let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 60) { x0 = min(x0, x); x1 = max(x1, x + 1); y0 = min(y0, y); y1 = max(y1, y + 1); }
  const p = gfx.settings(s), b = x1 > x0 ? [x0 / w, y0 / h, x1 / w, y1 / h] : [p.x - .08, p.y - .1, p.x + .08, p.y + .1]; measured = { k, b }; return b;
}
function showGrab() {
  const g = $('grab'), s = !idea && app.page === 'create' && gfx && chosen?.kind === 'graphics' && chosenItem(), t = !s ? 0 : chosen.inside ? (app.show ? app.showTime() : -1) : app.show ? -1 : app.now();
  if (!s || app.playing || !app.editing || !T[s.type]?.params.x || t < s.start || t >= s.end) { g.hidden = true; return; }
  const [a, b, c, d] = bounds(s), pad = .012; g.hidden = false;
  Object.assign(g.style, { left: (a - pad) * 100 + '%', top: (b - pad) * 100 + '%', width: (c - a + pad * 2) * 100 + '%', height: (d - b + pad * 2) * 100 + '%' });
}

// ---------- starting ----------

export function init() {
  $('make').onsubmit = ask; $('wish').oninput = showCreate; $('wish').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('make').requestSubmit(); } };
  $('atChip').onclick = () => { atOn = !atOn; $('atChip').said = null; movedTo(app.now()); };
  $('makingStop').onclick = async () => { stopped = mjob?.ask; const v = app.visit; try { const j = await app.api('cancel/' + app.id, { what: 'make', ask: stopped }); if (v === app.visit && j.ask === mjob?.ask) follow(j); } catch (e) { app.toast(e.message); } };
  $('examples').append(...EXAMPLES.map(t => app.el('button', { className: 'chip', type: 'button', textContent: t, onclick: () => { $('wish').value = t; $('wish').focus(); showCreate(); } })));
  for (const n of ['Add', 'Montages', 'Music']) { $('under' + n).onclick = () => { under = n; $('shelf').k = null; showCreate(); }; }
  $('under').addEventListener('keydown', e => { if (!/^Arrow(Left|Right)$/.test(e.key)) return; e.preventDefault(); e.stopPropagation(); const l = ['Add', 'Montages', 'Music']; under = l[(l.indexOf(under) + (e.key === 'ArrowLeft' ? 2 : 1)) % 3]; showCreate(); $('under' + under).focus(); });
  $('capOpen').onclick = () => app.openPage('captions');
  import('/caption_styles.js').then(m => { cap = m; paintCaptions(); if (app.P) app.refresh(); }, e => console.error(e));
  let from = null;
  app.drag($('grab'), e => {
    const s = chosenItem(); if (!s || !from || !app.editing) return; const r = $('frame').getBoundingClientRect(), dx = (e.clientX - from.x) / r.width, dy = (e.clientY - from.y) / r.height; if (!dx && !dy && !from.went) return; from.went = true;
    for (const [n, d] of [['x', dx], ['y', dy], ['tx', dx], ['ty', dy]]) if (T[s.type].params[n]) s.params[n] = round(app.clamp(from.p[n] + d, 0, 1) * 1000) / 1000;
    stale(); app.draw(); showGrab();
  }, () => { from = null; if (app.editing) app.commit(); }, e => { const s = chosenItem(); if (!s || app.locked()) return false; from = { x: e.clientX, y: e.clientY, p: gfx.settings(s) }; });
  import('/graphics.js').then(async m => {
    await m.load('/kit/').catch(e => console.error(e)); gfx = m; T = m.TEMPLATES; buildGallery(); if (app.P) app.refresh();
  }).catch(e => { console.error(e); $('gallery').textContent = "The graphics didn't load. Try reloading the page."; });
}
export function loaded(d, again) {
  sounds = d.sounds || {}; $('shelf').k = null; backdrop = null; if (again) return;
  if (['queued', 'running'].includes(d.make?.state)) { since = Date.now(); follow(d.make); } else if (d.make?.state === 'done' && d.make.result) { last = idea = ideaOf(d.make.result, d.make.ask); stale(); }
}
export function left() { stopPlacing(); clearTimeout(mtimer); hush(); bufs.clear(); idea = last = mjob = chosen = openId = shownAs = joints = null; atOn = true; under = 'Add'; backdrop = null; $('editor').k = $('editor').go = $('shelf').k = null; $('wish').value = ''; $('grab').hidden = true; cues = null; capKey = ''; $('capt').getContext('2d').clearRect(0, 0, 9999, 9999); }
