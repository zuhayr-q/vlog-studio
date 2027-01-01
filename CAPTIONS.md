# Caption styles

Open demo.html and choose the sibling caption_styles.js if the browser blocks
local module imports. No server or dependencies are required. Pause to scrub
a still frame. Playback cycles through the styles, then changes background.
Run `node test.mjs` with Node 26.

## Integration

```js
import { STYLES, group, drawCaptions } from './caption_styles.js'
const style = 'highlight'
const params = { words: 4, position: 'bottom', accent: '#bcff63' }
const cues = group(transcript, { style, params })
const avoid = [{ x: .3, y: .65, w: .4, h: .25 }]
// Call on each preview or export frame, using media time in seconds.
drawCaptions(ctx, ctx.canvas.width, ctx.canvas.height, cues, t, style, params, { avoid })
```

Use a dedicated, unclipped transparent 2D canvas with default compositing.
Each draw clears the bitmap. STYLES holds labels, defaults and control bounds.
Size is in pixels at a 1080 px short edge. Regroup when changing style or
word count. Pass finite start and end times in seconds and a text string.
The renderer expects sorted non-overlapping cues as returned by group.

Use normalized face rectangles. For moving faces, set each cue's `avoid`
array to all boxes encountered during that cue. This overrides options.avoid.
Keep boxes and settings fixed throughout a cue. Per-frame detections alone
cannot guarantee stable placement in a stateless renderer. Prefer a few
merged boxes for speed. If no clear area fits, placement minimizes overlap.

For a project, let the shared helpers build the cues so the preview and the export agree:

```js
// kept: [{start, end}] of source seconds left after cuts, or a montage's clips. separate: true for a montage.
const cues = cuesFor(analysis, kept, { style, params, separate: false })   // times are on the finished timeline
// graphics.js: captions step aside for titles, name tags and labels. items: [{item (with dur), start, end}], same seconds.
const shown = makeRoom(cues, items, W, H)                                   // draw these
captionKey(shown, t, style)   // '' nothing showing, null moving, otherwise equal keys draw equal pictures
```

## Limits and verification

Clean, karaoke, highlight and drama preview the whole cue with future words
dimmed, per the review. This overrides the original 80 ms lead limit.
Pop, big, ink and neon reveal at onset and center each visible row.
Placement uses the complete cue so the anchor stays fixed as words appear.
Cues target 560 ms and hold 180 ms past speech when space permits.
The next cue takes priority. Simultaneous cues share time and may start late.

Pop, ink and neon favor balanced groups and keep common English connectors
with the next word. Pauses, punctuation, the word cap and the 36-character
budget can force short groups. Very long tokens compress to fit.
Row direction follows the majority of letter-bearing words, with ties
decided by the first. Canvas shapes each token separately.

Use matching system fonts in preview and export. Ink prefers Bradley Hand.
Drama adds spacing where supported. Dark falloff works on transparent
overlays without sampling video. Soft shadows and glow use offscreen canvases
(up to 180 entries or 12 million pixels). Oversized masks are skipped.
Node tests check drawing commands and geometry, including cache reuse.
Rendering in Chrome and the export are checked by test_export.py. The key-reuse
check is in test_captions.mjs. 60 fps playback in the preview remains unverified.
