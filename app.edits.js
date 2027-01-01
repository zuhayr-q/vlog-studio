// The Edits step: ideas in groups, then one at a time. Also Find words.
import * as app from '/app.js';                // app.js loads this file too, so app.x only works inside functions
const $ = id => document.getElementById(id);

let group = null;                              // the group that's open
let finished = null;                           // the group that was just finished
let autoplay = true;                           // play the next idea by itself after deciding
let list = [], of = null;                      // the groups of this video

// ---------- groups ----------

const LOOKS = {
  'Take some orange out of this shot': ['Take some orange out', n => `${many(n, 'shot')} lit by warm lamps`, n => `${many(n, 'shot')} less orange`],
  'Warm this shot up': ['Warm up the cold shots', n => `${many(n, 'shot')} in colder light`, n => `${many(n, 'shot')} warmer`],
  'Brighten this shot': ['Brighten the darker shots', n => many(n, 'shot'), n => `${many(n, 'shot')} brighter`],
  'Handle this very dark shot gently': ['Handle the very dark shots', () => 'So they stay free of grain', n => `${many(n, 'dark shot')} handled`]
};
const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const lasts = l => l.reduce((n, s) => { const [a, b] = app.cutSpan(s); return n + b - a; }, 0);
export function groups() {
  if (of === app.A) return list;
  of = app.A; const all = [...app.A.suggestions].sort((a, b) => a.start - b.start), out = [], fix = n => n === 1 ? 'Fix it' : `Fix all ${n}`;
  const add = (id, icon, items, title, sub, done, all, extra) => { if (items.length) out.push({ id, icon, items, title, sub, done, all, extra }); };
  const looks = all.filter(s => s.kind === 'look'), size = t => looks.filter(s => s.title === t).length;
  for (const t of [...new Set(looks.map(s => s.title))].sort((a, b) => size(b) - size(a))) {          // the biggest group first
    const l = all.filter(s => s.kind === 'look' && s.title === t); let [title, sub, done] = LOOKS[t] || [t, n => many(n, 'shot'), n => `${n} color ${n === 1 ? 'fix' : 'fixes'} made`];
    if (/very dark/.test(t) && l.length === 1) { title = l[0].start < 1 ? 'Handle the dark opening' : 'Handle the very dark shot'; sub = () => 'So it stays free of grain'; done = () => l[0].start < 1 ? 'Dark opening handled' : 'Dark shot handled'; }
    add('look:' + t, 'color', l, title, sub, done, fix);
  }
  const sound = all.filter(s => s.kind === 'volume'), up = sound.filter(s => s.action.db > 0).length;
  add('sound', 'up', sound, 'Even out the talking', () => [up && `${up} quiet up`, sound.length - up && `${sound.length - up} loud down`].filter(Boolean).join(', '), n => `${many(n, 'part')} evened out`, fix);
  add('silence', 'cut', all.filter(s => s.kind === 'cut' && s.confidence >= .8), 'Cut the clear silences', (n, l) => `${many(n, 'spot')}, ${app.secs(lasts(l))} in all`, (n, l) => `${many(n, 'silence')} cut, ${app.secs(lasts(l))}`, n => n === 1 ? 'Cut it' : `Cut all ${n}`);
  add('check', 'cut', all.filter(s => s.kind === 'cut' && s.confidence < .8), 'Cuts to check', n => `${many(n, 'spot')} to watch first`, (n, l) => `${many(n, 'cut')} made, ${app.secs(lasts(l))}`);
  add('moments', 'star', all.filter(s => s.kind === 'highlight'), 'Best moments', (n, l) => `${n - l.filter(s => app.status(s) === 'rejected').length} ready for a recap`, n => `${n} ready for a recap`, null, true);
  if (group) group = out.find(g => g.id === group.id) || null; if (finished) finished = out.find(g => g.id === finished.id) || null;
  return list = out;
}
const TODO = () => groups().filter(g => !g.extra), left = l => l.filter(s => !app.status(s)), yes = l => l.filter(s => ['accepted', 'auto'].includes(app.status(s)));
export const todo = () => TODO().flatMap(g => g.items);
export const togo = () => left(todo()).length;
export const used = () => yes(todo()).length;
export const moments = () => groups().find(g => g.id === 'moments')?.items || [];
const groupOf = s => groups().find(g => g.items.some(x => x.id === s.id)), nextGroup = () => TODO().find(g => left(g.items).length), current = () => group && group.items.find(s => s.id === app.sel);
export const reviewing = () => !!group && app.page === 'edits' && !!current();

// ---------- deciding ----------

/** Open an idea. `stay`: leave the playhead where it is. */
export function pick(s, stay) {
  if (app.playing) app.pause(); const g = groupOf(s); if (!g) return;
  group = g; finished = null; app.choose(s.id); if (app.show) app.endShow();
  if (!stay) app.seek(s.kind === 'look' ? app.inside(app.A.shots.find(x => x.id === s.action.shot) || s) : app.cutSpan(s)[0] - 2);
  app.page === 'edits' ? showEdits() : app.setTab('edits', true); $('paneEdits').scrollTop = 0;
}
export function hop(d) {
  const l = (group && app.tab === 'edits' ? group.items : [...app.A.suggestions].sort((a, b) => a.start - b.start)); if (!l.length) return;
  const i = l.findIndex(s => s.id === app.sel); pick(i < 0 ? l.find(s => s.start >= app.now()) || l[0] : l[app.clamp(i + d, 0, l.length - 1)]);
}
/** A or S, or the buttons. It stops the clip, decides, and moves on. Doing it again changes nothing. */
export function decide(accept, byKey) {
  if (app.locked()) return; const s = reviewing() && current();
  if (!s) return app.toast('Open a group in Edits first, then press A or S.');
  if (byKey) { const p = $('paneEdits'), h = p.querySelector('.idea h3')?.getBoundingClientRect(); if (h && h.bottom < p.getBoundingClientRect().top) { p.scrollTop = 0; return app.toast('This is the one. Press again to decide.'); } }
  const v = accept ? 'accepted' : 'rejected'; if (app.status(s) === v || accept && app.status(s) === 'auto') return app.toast(accept ? 'Already done. "Change my mind" takes it back.' : 'Already skipped. "Change my mind" takes it back.');
  if (app.playing) app.pause();
  const g = group; app.change(p => app.put(p, s, accept));
  const i = g.items.indexOf(s), n = [...g.items.slice(i + 1), ...g.items.slice(0, i)].find(x => !app.status(x));
  if (n) { pick(n); if (autoplay) app.tryIt(n); } else finish(g);
}
function finish(g) { finished = g; group = null; app.choose(null); showEdits(); $('paneEdits').scrollTop = 0; }
function doAll(g) {
  if (app.locked()) return; const l = left(g.items), inside = group === g; if (app.playing) app.pause();
  app.change(p => l.forEach(s => app.put(p, s, true)), g.done(l.length, l) + '.'); if (inside) finish(g);
}
/** Back out one step. False when there's nothing open. */
export function back() { if (!group && !finished && !app.sel) return false; close(); showEdits(); return true; }
export function close() { group = finished = null; app.choose(null); app.stopTrial(); }
export function reset() { group = finished = of = null; list = []; page = null; }
export function pickOwn(c, stay) { group = finished = null; app.choose(c.id); if (!stay) app.seek(c.start - 2); app.page === 'edits' ? showEdits() : app.setTab('edits', true); }

// ---------- the panel ----------

const rhead = (title, go, ...more) => app.el('div', { className: 'rhead' }, app.el('button', { className: 'icon', 'aria-label': 'Back', title: 'Back (Esc)', type: 'button', data: { f: 'back' }, onclick: go }, app.icon('back')), app.el('h2', { textContent: title }), ...more);
export { rhead, many };
export function showEdits() {
  if (app.page !== 'edits' || !app.P) return;
  const { el, icon, btn, P, A } = app, G = groups();
  if (group && !current()) group = null;
  const looking = !app.ready && app.working(), k = JSON.stringify([group?.id, finished?.id, app.sel, app.ready, looking, app.editing, app.trial?.kind, A.suggestions.map(s => app.status(s)), P.cuts, app.lookNow()?.name, G.length]);
  if (!app.ready && !A.suggestions.length || !todo().length && !P.cuts.length && !moments().length) {
    app.fill($('paneEdits'), 'none' + looking, () => [el('h2', { textContent: looking ? 'Ideas are on their way' : app.ready ? 'Nothing to suggest here' : 'No ideas yet' }),
      el('p', { className: 'dim', textContent: looking ? "I'm still going through the sound and the talking. Pick a look while you wait." : (app.ready ? 'This one already flows well. ' : '') + 'To cut a part yourself, press I where it should start and O where it should end.' }),
      el('p', { style: 'margin-top:16px' }, btn(looking ? 'Pick a look' : 'Add something fun', '', () => app.setTab(looking ? 'color' : 'create')))]);
    return app.dock('none');
  }
  if (group) return showReview(k); if (finished) return showFinished(k);
  const all = todo(), done = all.length - left(all).length, open = TODO().filter(g => left(g.items).length), next = open[0], cut = app.cutLength(), mom = groups().find(g => g.id === 'moments');
  app.fill($('paneEdits'), k, () => [
    el('h2', { textContent: !next ? 'Every idea is decided' : done ? `${many(open.length, 'quick decision')} left` : `${many(all.length, 'idea')}, ${many(open.length, 'quick decision')}` }),
    el('p', { className: 'dim', textContent: next ? 'Do a whole group at once, or open it to see each one.' : 'Open a group to change your mind.' }),
    all.length > 0 && el('div', { className: 'tally', role: 'progressbar', 'aria-label': 'Ideas decided', 'aria-valuemin': 0, 'aria-valuemax': all.length, 'aria-valuenow': done }, TODO().map(g => el('span', { style: `flex:${g.items.length}` }, el('i', { style: `width:${(1 - left(g.items).length / g.items.length) * 100}%` })))),
    el('div', { className: 'sums' }, el('span', { textContent: `${done} of ${all.length} decided` }), el('span', { textContent: cut > .05 ? `${app.secs(cut)} shorter` : '' })),
    el('ul', { className: 'groups', id: 'groups' }, TODO().map(g => {
      const o = left(g.items), y = yes(g.items), by = !o.length && g.items.every(s => app.status(s) === 'auto'), n = g.items.length;
      return el('li', { className: o.length ? '' : 'done', data: { id: g.id } }, el('button', { className: 'open', type: 'button', data: { f: 'g' + g.id }, onclick: () => pick(o[0] || g.items[0]) }, icon(o.length ? g.icon : 'check'),
        el('span', {}, el('b', { textContent: o.length ? g.title : y.length ? g.done(y.length, y) : g.title + ': skipped' }), o.length || by ? el('small', { textContent: by ? `Your ${app.lookNow()?.name || 'color'} look already does this` : o.length < n ? `${o.length} of ${n} left` : g.sub(n, g.items) }) : null)),
        by ? null : o.length ? g.all ? btn(o.length < n ? `Do the last ${o.length}` : g.all(n), 'small', () => doAll(g), null, { data: { f: 'all' + g.id }, disabled: !app.editing }) : btn('Look', 'small', () => pick(o[0]), null, { data: { f: 'look' + g.id } }) : el('button', { className: 'link', type: 'button', textContent: 'Change', 'aria-label': 'Change: ' + g.title, onclick: () => pick(g.items[0]) }));
    })),
    P.cuts.some(app.own) && [el('h3', { className: 'lab', textContent: 'Cuts you made' }), el('ul', { className: 'groups', id: 'ownCuts' }, P.cuts.filter(app.own).map(c => el('li', { className: c.id === app.sel ? 'on' : '', data: { id: c.id } },
      el('button', { className: 'open', type: 'button', data: { f: 'c' + c.id }, onclick: () => pickOwn(c) }, icon('cut'), el('span', {}, el('b', { className: 'num', textContent: `${app.clock(c.start)}, ${app.secs(c.end - c.start)}` }), el('small', { textContent: c.from === 'make' ? 'From an idea you asked for' : c.id === app.sel ? 'Drag its edges on the timeline' : '' }))),
      btn('Put back', 'small', () => app.removeCut(c.id), null, { disabled: !app.editing }))))],
    mom && [el('h3', { className: 'lab', textContent: 'Best moments' }), el('ul', { className: 'groups' }, el('li', { data: { id: 'moments' } }, el('button', { className: 'open', type: 'button', data: { f: 'gmoments' }, onclick: () => pick(mom.items[0]) }, icon('star'), el('span', {}, el('b', { textContent: mom.sub(mom.items.length, mom.items) }), el('small', { textContent: 'Only used in recaps' }))), btn('See them', 'small', () => pick(mom.items[0]))))]]);
  app.dock(next ? 'next' + next.id + !!done : 'create', next ? btn(`${done ? 'Next' : 'Start'}: ${next.title.toLowerCase()}`, 'primary big', () => pick(left(next.items)[0]), null, { id: 'nextGroup' }) : btn('Next: Create', 'primary big', () => app.setTab('create')));
}
function showFinished(k) {
  const { el, icon, btn } = app, g = finished, y = yes(g.items), n = nextGroup(), sk = g.items.length - y.length - left(g.items).length, go = togo();
  app.fill($('paneEdits'), k, () => [rhead(g.title, back), el('div', { className: 'finish' }, el('span', { className: 'dot' }, icon('check')), el('h2', { textContent: y.length ? g.done(y.length, y) : 'All skipped' }),
    el('p', { className: 'dim', textContent: `${sk && y.length ? `${sk} skipped. ` : ''}${go ? `${go} of ${todo().length} ideas to go.` : 'That was the last group.'}` }), g.extra && y.length > 0 && btn('Make a recap from these', '', () => app.makeRecap()))]);
  app.dock('done' + n?.id, n ? btn(`Next: ${n.title.toLowerCase()}`, 'primary big', () => pick(left(n.items)[0]), null, { id: 'nextGroup' }) : btn('Next: Create', 'primary big', () => app.setTab('create')));
}
function said(t, dir) {
  const l = dir < 0 ? app.A.lines.findLast(l => l.end <= t + .5) : app.A.lines.find(l => l.start >= t - .5), s = l?.text.trim();
  return !l || Math.abs((dir < 0 ? l.end : l.start) - t) > 12 ? 'Nobody talks' : `“${s.length <= 78 ? s : dir < 0 ? '…' + s.slice(-74) : s.slice(0, 74) + '…'}”`;
}
const DO = s => ({ cut: 'Cut it', volume: s.action?.db > 0 ? 'Turn it up' : 'Turn it down', look: 'Fix it', highlight: 'Keep it' })[s.kind];
function showReview(k) {
  const { el, icon, btn, clock, secs } = app, g = group, s = current(), st = app.status(s), n = left(g.items).length, span = app.cutSpan(s), kind = app.trial?.kind;
  app.fill($('paneEdits'), k + span, () => {
    const show = el('div', { className: 'show' });
    if (s.kind === 'cut') show.append(el('p', { textContent: said(span[0], -1) }), el('div', { className: 'gap' }, icon('cut'), secs(span[1] - span[0]) + ' out'), el('p', { textContent: said(span[1], 1) }));
    if (s.kind === 'look') { const shot = s.action.shot; show.className = 'show ba'; show.append(el('div', {}, app.framePic(() => app.without(s)), el('small', { textContent: st && st !== 'rejected' ? 'Without' : 'Now' })), el('div', {}, app.framePic(() => app.corrected(s)), el('small', { textContent: 'Fixed' }))); show.dataset.shot = shot; }
    if (s.kind === 'volume') {
      const a = Math.max(0, s.start - 6), b = Math.min(app.dur, s.end + 6), c1 = el('canvas'), c2 = el('canvas'); show.append(el('div', { className: 'levels' }, 'Now', c1, 'New', c2));
      requestAnimationFrame(() => { for (const [c, db] of [[c1, 0], [c2, s.action.db]]) { if (!c.isConnected) return; const [g, w, h] = app.fit(c, c); app.wave(g, w, 0, h, a, (b - a) / w, x => (x >= s.start && x < s.end ? 10 ** (db / 20) : 1) * .5, x => x >= s.start && x < s.end); } });
    }
    if (s.kind === 'highlight') show.append(app.shotPic(app.shotAt(s.start)), el('p', { style: 'margin-top:10px', textContent: said(s.start, 1) }));
    const nudge = s.kind === 'cut' && el('div', { className: 'nudge' }, ['start', 'end'].map((side, i) => el('span', {}, el('span', { className: 'num', textContent: `${i ? 'Ends' : 'Starts'} ${clock(span[i], true)}` }), el('span', { style: 'flex:none' }, [[-.1, '−', 'earlier'], [.1, '+', 'later']].map(([by, t, w]) => el('button', { type: 'button', textContent: t, data: { f: side + w }, 'aria-label': `${i ? 'Ends' : 'Starts'} a little ${w}`, onclick: () => app.nudge(s, side, by) }))))));
    return [rhead(g.title, back, g.all && n > 1 && btn(n < g.items.length ? `Do the last ${n}` : g.all(n), 'small', () => doAll(g), null, { data: { f: 'all' }, disabled: !app.editing })),
      g.items.length > 1 && el('div', { className: 'pips' }, g.items.map((x, i) => { const st = app.status(x); return el('button', { type: 'button', tabIndex: -1, className: x === s ? 'on' : st === 'rejected' ? 'no' : st ? 'yes' : '', title: `${clock(x.start)} ${x.title}`, 'aria-label': `${i + 1} of ${g.items.length}, ${clock(x.start)}, ${st === 'rejected' ? 'skipped' : st ? 'done' : 'not decided'}`, onclick: () => pick(x) }, el('i')); })),
      el('div', { className: 'idea', data: { id: s.id, status: st || '' } }, el('h3', { textContent: s.title }), el('p', { className: 'dim', textContent: (s.why || '') + (g.extra ? " It's for recaps and doesn't change the video." : '') }), show, nudge,
        el('div', { className: 'plays' }, btn(kind && kind !== 'inside' ? 'Stop' : s.kind === 'cut' ? 'Play the join' : 'Play it', '', () => app.tryIt(s), 'T', { data: { f: 'try' } }), s.kind === 'cut' && btn(kind === 'inside' ? 'Stop' : "Watch what's cut", '', () => app.tryIt(s, true), null, { data: { f: 'inside' } })),
        el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: autoplay, data: { f: 'auto' }, onchange: e => { autoplay = e.target.checked; } }), 'Play each one by itself')),
      st && el('p', { className: 'left' }, st === 'auto' ? `Your ${app.lookNow()?.name || 'color'} look already does this.` : [st === 'accepted' ? 'Done. ' : 'Skipped. ', el('button', { className: 'link', type: 'button', textContent: 'Change my mind', data: { act: 'back', f: 'back2' }, onclick: () => app.change(p => app.put(p, s, null)) })]),
      g.items.length > 1 && el('div', { className: 'queue' }, el('h3', { className: 'num', textContent: `${g.items.indexOf(s) + 1} of ${g.items.length}` }), el('ol', { id: 'list' }, g.items.map(x => { const st = app.status(x); return el('li', { data: { id: x.id } }, el('button', { type: 'button', className: 'row', tabIndex: x === s ? 0 : -1, data: { f: x === s ? 'row' : '' }, 'aria-current': String(x === s), onclick: () => pick(x) }, el('time', { textContent: clock(x.start) }), el('span', { textContent: x.title }), st && icon(st === 'rejected' ? 'x' : 'check'))); })))];
  }); app.paintLooks();
  app.dock('review' + s.id + st + app.editing, btn(g.extra ? 'Leave it out' : 'Skip', 'big', () => decide(false), 'S', { id: 'no', disabled: st === 'rejected' || !app.editing }), btn(DO(s), 'primary big', () => decide(true), 'A', { id: 'yes', disabled: st === 'accepted' || st === 'auto' || !app.editing }));
}

// ---------- Find words ----------

let page = null, editLine = null;              // page: the parts that stay while the list changes
export function openWords() { editLine = null; app.openPage('words'); $('find').focus(); $('find').select(); }
export function showWords() {
  const { el, icon, btn, clock, A } = app, pane = $('paneWords');
  if (!page) {
    page = { find: el('input', { type: 'text', id: 'find', placeholder: 'cake, candles, love you', 'aria-label': 'Find words people say', oninput: () => { editLine = null; showWords(); }, onkeydown: e => { if (e.key === 'Enter') pane.querySelector('.lines .row')?.click(); } }), note: el('p', { className: 'dim', style: 'margin-top:8px', role: 'status' }), lines: el('ol', { className: 'lines' }) };
    pane.replaceChildren(rhead('Find words', app.closePage), page.find, page.note, page.lines);
  }
  const f = page.find.value.trim().toLowerCase(), hits = f ? A.lines.filter(l => l.text.toLowerCase().includes(f)) : A.lines, near = f ? 0 : Math.max(0, A.lines.findIndex(l => l.end >= app.now()) - 1), l = hits.slice(near, near + 80), many = hits.length;
  page.note.textContent = !A.lines.length ? app.ready ? 'I didn\'t hear anybody talk in this video.' : 'The words show up here once I\'ve listened to the whole video.' : f ? many ? `Said in ${many === 1 ? 'one place' : many + ' places'}${many > 80 ? '. Here are the first 80.' : ''}` : 'Nobody says that. Try one word, or how it might have been misheard.' : 'From where you are now. The pencil fixes a misheard word in the captions.';
  app.fill(page.lines, JSON.stringify([l.map(x => [x.start, x.text]), editLine, app.editing]), () => l.map(x => {
    if (editLine === x.start) {
      const i = el('input', { type: 'text', value: x.text, 'aria-label': 'Fix the words', data: { f: 'ed' }, onkeydown: e => { if (e.key === 'Enter') save(x, i.value); } });
      return el('li', { className: 'ed' }, i, btn('Save', 'small primary', () => save(x, i.value)));
    }
    return el('li', {}, el('button', { className: 'row', type: 'button', onclick: () => { if (app.playing) app.pause(); app.seek(x.start); } }, el('time', { textContent: clock(x.start) }), el('span', { textContent: x.text })), el('button', { className: 'icon', type: 'button', disabled: !app.editing, 'aria-label': 'Fix the words at ' + clock(x.start), title: 'Fix the words', onclick: () => { editLine = x.start; showWords(); page.lines.querySelector('.ed input').focus(); } }, icon('pen')));
  }));
  app.dock('words', btn('Done', 'primary big', app.closePage));
}
function save(l, text) {
  if (app.locked()) return; text = text.trim().replace(/\s+/g, ' '); editLine = null; const heard = app.raw.lines.find(x => x.start === l.start)?.text.trim();
  if (text && text !== l.text) app.change(p => { p.word_fixes = (p.word_fixes || []).filter(f => f.start !== l.start); if (text !== heard) p.word_fixes.push({ start: l.start, end: l.end, text }); p.word_fixes.sort((a, b) => a.start - b.start); }, 'Words fixed.');
  showWords();
}
/** Escape inside Find words: first stop fixing a line, then leave. */
export function wordsBack() { if (editLine == null) return false; editLine = null; showWords(); return true; }
