// The transcript with misheard lines put right. server.py's fix_words() does exactly the same for the export and for ideas.
export function fixWords(a, fixes) {
  if (!a || !fixes?.length) return a;
  let words = [...(a.words || [])], lines = [...(a.lines || [])];
  for (const f of fixes) {
    const inside = x => { const m = (x.start + x.end) / 2; return f.start <= m && m < f.end; }, next = f.text.split(/\s+/).filter(Boolean), old = words.filter(inside);
    if (old.length) {
      let put;
      if (next.length === old.length) put = old.map((w, i) => ({ ...w, text: next[i] }));
      else {
        let at = old[0].start; const span = old[old.length - 1].end - at, size = next.reduce((n, t) => n + t.length + 1, 0);
        put = next.map(text => { const n = span * (text.length + 1) / size, w = { start: at, end: at + n, text }; at += n; return w; });
      }
      const i = words.indexOf(old[0]); words = [...words.slice(0, i).filter(w => !inside(w)), ...put, ...words.slice(i).filter(w => !inside(w))];
    }
    const hit = lines.filter(inside); lines = lines.filter(l => !hit.includes(l) || l === hit[0]).map(l => l === hit[0] ? { ...l, text: f.text } : l);
  }
  return { ...a, words, lines };
}
