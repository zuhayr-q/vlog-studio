// Draws graphics.js items to transparent pictures for the export, in a private headless Chrome.
//   node graphics.mjs render < job.json
//     {"W":1920,"H":1080,"fps":[30000,1001],"dir":"/work","items":[{"item":{...,"dur":2},"from":0,"to":60}]}
//     from/to are the item's own frames. Writes <dir>/g<item>-<frame>.png, prints progress lines "P done all", then one JSON line:
//     [{"crop":[x,y,w,h]|null,"picture":[[frame,hold,scale,x,y],...]|null}]
//     An entry may instead be {"captions":{analysis,kept,separate,style,params,items},"from":0,"to":900} in finished-timeline frames.
//   node graphics.mjs plan < plan.json     no Chrome: {"montages":[..],"sounds":[path..],"music":[{track,analysis,kept}]} ->
//     {"montages":[items..],"sounds":[dB..],"music":[curve..]}
// Chrome is driven through a pipe and quits by itself when this process goes away, however that happens.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, linkSync, rmSync, mkdtempSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as G from './graphics.js';
import * as C from './caption_styles.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.VLOG_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** Run `work(pages)` with `count` blank pages, each with run(expression) -> value. Always closes Chrome and its profile. */
export async function withChrome(dir, count, work) {
  if (!existsSync(CHROME)) throw new Error('Google Chrome is needed to draw graphics, and it is not installed.');
  const profile = mkdtempSync(join(dir, 'chrome-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-background-networking',
    '--disable-component-update', '--use-mock-keychain', '--password-store=basic', '--force-color-profile=srgb', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const gone = new Promise(r => chrome.once('exit', r)), waiting = new Map();
  writeFileSync(join(dir, 'chrome.pid'), chrome.pid + '\n' + profile);
  let id = 0, rest = '', dead = null;
  const fail = why => { dead ??= new Error(why); for (const w of waiting.values()) w.no(dead); waiting.clear(); };
  chrome.once('error', e => fail(e.message)); chrome.once('exit', () => fail('Chrome stopped early.')); chrome.stdio[3].on('error', () => { });
  chrome.stdio[4].setEncoding('utf8').on('data', d => {
    rest += d; const parts = rest.split('\0'); rest = parts.pop();
    for (const p of parts) { const m = JSON.parse(p), w = waiting.get(m.id); if (w) { waiting.delete(m.id); m.error ? w.no(new Error(m.error.message)) : w.ok(m.result); } }
  });
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
    if (dead) return no(dead);
    const n = ++id, timer = setTimeout(() => { waiting.delete(n); no(new Error('Chrome stopped answering.')); }, 90000);
    waiting.set(n, { ok: v => { clearTimeout(timer); ok(v); }, no: e => { clearTimeout(timer); no(e); } });
    chrome.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + '\0');
  });
  try {
    const pages = await Promise.all(Array.from({ length: count }, async () => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true }), { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      return { run: async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; } };
    }));
    return await work(pages);
  } finally {
    if (!dead) send('Browser.close').catch(() => { });
    const slow = setTimeout(() => chrome.kill('SIGKILL'), 3000);
    await gone; clearTimeout(slow);
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); rmSync(join(dir, 'chrome.pid'), { force: true });
  }
}

const url = (path, type) => `data:${type};base64,${readFileSync(path).toString('base64')}`;
/** Load graphics.js and its font and pictures into a page. */
export async function prepare(page, burns = true) {
  const files = Object.fromEntries(G.assets().filter(a => burns || a.kind === 'font').map(a => [a.path, url(join(HERE, 'kit', a.path), a.kind === 'font' ? 'font/ttf' : 'image/webp')]));
  await page.run(`(async () => {
    const files = ${JSON.stringify(files)}; globalThis.G = await import(${JSON.stringify(url(join(HERE, 'graphics.js'), 'text/javascript'))}); globalThis.C = await import(${JSON.stringify(url(join(HERE, 'caption_styles.js'), 'text/javascript'))}); globalThis.held = {};
    const paint = (c, W, H, item, t) => { if (item.held !== undefined) { const h = held[item.held]; C.drawCaptions(c, W, H, h.cues, t, h.style, h.params); } else { c.clearRect(0, 0, W, H); G.draw(c, W, H, item, t); } };
    await G.load(p => files[p] || ${JSON.stringify(files['fonts/Cinzel.ttf'])}).catch(e => { if (${burns}) throw e; });
    const text = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result.split(',')[1]); f.readAsDataURL(b); });
    globalThis.reach = (item, W, H, times) => { const s = 6, w = Math.ceil(W / s), h = Math.ceil(H / s), c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true }); let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (const t of times) { paint(c, w, h, item, t); const d = c.getImageData(0, 0, w, h).data; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
      return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1].map(v => v * s); };
    globalThis.shoot = async (item, W, H, crop, times) => { const [x, y, w, h] = crop, c = globalThis.big ??= new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true }), o = new OffscreenCanvas(w, h), oc = o.getContext('2d', { willReadFrequently: true }), out = [];
      for (const t of times) { paint(c, W, H, item, t); oc.clearRect(0, 0, w, h); oc.drawImage(c.canvas, -x, -y); out.push(await text(await o.convertToBlob({ type: 'image/png' }))); } return out; };
  })()`);
}

/** A fully transparent PNG. */
function empty(w, h) {
  const part = (type, data) => { const b = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(crc32(b)); return Buffer.concat([n, b, c]); }, head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(Buffer.alloc((w * 4 + 1) * h))), part('IEND', Buffer.alloc(0))]);
}

async function render(job) {
  const { W, H, dir } = job, rate = job.fps[0] / job.fps[1], name = (k, f) => join(dir, `g${k}-${String(f).padStart(6, '0')}.png`);
  const list = job.items.map(({ item, captions, from, to, at = 0, part }, k) => {
    const frames = [], seen = new Map(), copies = []; let pic = null;
    if (captions) {   // only the moments that change are drawn; frames with nothing on them share one empty picture
      const { analysis, kept, separate, style, params, items = [] } = captions, cues = C.cuesFor(analysis, kept, { style, params, separate }), shown = []; let blank = null;
      for (let f = from; f < to; f++) {
        const key = C.captionKey(cues, f / rate + 1e-6, style), last = shown[shown.length - 1];
        if (key !== '') { if (last && last[1] === f) last[1]++; else shown.push([f, f + 1]); }
        if (key !== null && seen.has(key)) copies.push([f, seen.get(key)]); else { if (key !== null) seen.set(key, f); if (key === '') blank = f; else frames.push(f); }
      }
      return { k, item: { held: k }, held: { cues, style, params, items }, frames, blank, copies, pic, shown, crop: null };
    }
    for (let f = from; f < to; f++) {
      const t = f / rate + 1e-6, p = G.picture(item, t); if (p) {   // what the picture does with everything that is on in this part of the video; hold is the entry whose frame stays up
        const on = job.items.flatMap((o, i) => o.item && (o.part ?? i) === (part ?? k) && f + at >= o.from + (o.at || 0) && f + at < o.to + (o.at || 0) ? [[{ ...o.item, id: (o.item.id ?? '') + '', entry: i }, (f + at - (o.at || 0)) / rate + 1e-6]] : []), c = G.camera(on);
        (pic ??= []).push([f, c.hold ? c.hold.entry : -1, c.scale, c.x, c.y]);
      }
      const key = G.still(item, t, W, H); if (key !== null && seen.has(key)) copies.push([f, seen.get(key)]); else { if (key !== null) seen.set(key, f); frames.push(f); }
    }
    return { k, item, frames: item.type === 'zoom' ? [] : frames, copies, pic, crop: null };
  });
  const all = list.reduce((n, l) => n + l.frames.length, 0); let done = 0;
  if (all) await withChrome(dir, Math.min(4, Math.ceil(all / 25)), async pages => {
    const burns = list.some(l => l.item.type === 'film-burn'), jobs = [];
    await Promise.all(pages.map(async p => { await prepare(p, burns); for (const l of list) if (l.held) await p.run(`{ const h = ${JSON.stringify(l.held)}; h.cues = G.makeRoom(h.cues, h.items, ${W}, ${H}); held[${l.k}] = h; } 0`); }));
    let next = 0;
    await Promise.all(pages.map(async p => { while (next < list.length) { const l = list[next++]; if (!l.frames.length) continue;
      let box = null; for (let i = 0; i < l.frames.length; i += 60) { const b = await p.run(`reach(${JSON.stringify(l.item)},${W},${H},${JSON.stringify(l.frames.slice(i, i + 60).map(f => f / rate + 1e-6))})`); if (b) box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : b; }
      if (!box) continue;
      const x = Math.max(0, box[0] - 18) & ~1, y = Math.max(0, box[1] - 18) & ~1, x1 = Math.min(W, box[2] + 18), y1 = Math.min(H, box[3] + 18); l.crop = [x, y, (x1 - x + 1) & ~1, (y1 - y + 1) & ~1];
      for (let i = 0; i < l.frames.length; i += 6) jobs.push([l, l.frames.slice(i, i + 6)]); } }));
    let at = 0;
    await Promise.all(pages.map(async p => { while (at < jobs.length) { const [l, frames] = jobs[at++], got = await p.run(`shoot(${JSON.stringify(l.item)},${W},${H},${JSON.stringify(l.crop)},${JSON.stringify(frames.map(f => f / rate + 1e-6))})`);
      got.forEach((b, i) => writeFileSync(name(l.k, frames[i]), Buffer.from(b, 'base64'), { flag: 'wx' })); done += frames.length; console.log('P', done, all); } }));
  });
  for (const l of list) if (l.crop && l.blank != null) writeFileSync(name(l.k, l.blank), empty(l.crop[2], l.crop[3]), { flag: 'wx' });
  for (const l of list) if (l.crop) for (const [f, of] of l.copies) linkSync(name(l.k, of), name(l.k, f));
  return list.map(l => ({ crop: l.crop, picture: l.pic, shown: l.shown || null }));
}

const plan = p => ({ montages: (p.montages || []).map(G.montageItems), sounds: (p.sounds || []).map(G.soundDb),
  music: (p.music || []).map(m => G.musicCurve(m.track, m.track.duck === false ? [] : G.speech(C.retime(C.wordsOf(m.analysis), m.kept).flat()))) });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    console.log(JSON.stringify(process.argv[2] === 'plan' ? plan(input) : await render(input)));
  } catch (e) { console.error(String(e.message || e).split('\n')[0]); process.exit(1); }
}
