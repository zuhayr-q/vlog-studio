# Vlog Studio

Watch a vlog, try suggested colors and edits while it plays, then export a finished copy. Everything runs on this Mac.

**Open it:** double-click `Vlog Studio.command`. It opens in your browser at http://127.0.0.1:8770. Keep the small Terminal window open while you edit, and close it when you're done.

1. **Pick a video.** Videos in your `Movies` folder (and in the Episode folders inside it) are listed. Set `VLOG_FOLDER` to use another folder. The first time, it looks through the whole video. You can watch and color as soon as the preview copy is ready.
2. **Color.** Point at a look to see it on the big picture, click to keep it. "Whole video" or "Only shot 3" says what you're changing. Hold C for the original, V for a before and after line. Fine-tune has the sliders.
3. **Edits.** Ideas come in groups. Do a whole group at once, or open it and go one by one: T plays it, A does it, S skips it. "Change my mind" takes a decision back. I and O mark your own cut, and you can drag a cut's edges on the timeline.
4. **Create.** Type what you want ("a big gold 27 when I blow out the candles"), watch it, then Add it or say what to change. Or add animations, a recap, music and captions by hand.
5. **Export.** Start with a short test. The new file is saved next to your original.

F finds any words people said. The pencil there fixes a misheard word in the captions.

## Good to know
- Your original video is only ever read. Exports always get a new name.
- Everything saves by itself. ⌘Z undoes.
- One browser tab edits a vlog at a time. Another tab can watch, and **Edit here** moves the editing over.
- You can move or rename the original. If Vlog Studio can't find it, it asks you to point to it.
- Only typing a request in **Create** sends anything out: your request, the words spoken and your list of edits go to Claude. Never the video or audio.
- Exports with animations or captions need Google Chrome on this Mac.
- The dark part on the timeline is what gets cut. "Clean up grain" shows in the export, not in the preview.
- `cache/` holds the preview copies and your saved edits. Deleting a folder in it deletes the edits for that video.

## For developers
Needs a Mac with Google Chrome, Node 22 or newer, ffmpeg, and the Mac's own `/usr/bin/python3` (Python 3.13 and newer won't work). Captions need `whisper-cli` from [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (`brew install whisper-cpp`) and its model file `ggml-large-v3-turbo-q5_0.bin` saved in `~/.cache/whisper.cpp/`. Typing a request in Create needs [Claude Code](https://claude.com/claude-code), signed in. Run the tests with `/usr/bin/python3 test_server.py`, and the same for `test_analyze.py`, `test_create.py` and `test_export.py`. Tests that need my own footage are skipped. `names.json` lists names the speech model mishears.

Light burns, sounds and music in `kit/` come from reels-edit (MIT license, included).

The Cinzel font is under the SIL Open Font License (`kit/fonts/OFL.txt`).
