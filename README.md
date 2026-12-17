# Drumline Scribe

A browser app for writing marching battery sheet music (snare, tenors, basses 1–5, cymbals), playing it back, and transcribing it from a recording of a drumline.

## Run it

You need [Node.js](https://nodejs.org) 18 or newer. Nothing else needs installing.

```bash
npm start
```

Then open http://localhost:8080 in Chrome, Edge, Firefox or Safari. Microphone recording needs `localhost` or an `https://` address.

## Using it

1. **Your drums.** Choose the line-up (quads or quints, 3–5 basses, cymbals on or off). Then record or upload **one hit of each drum**. The transcriber listens for these exact sounds, and playback uses them too. If a drum has no recording, its built-in synthesized sound is used instead, and identification is less reliable.
2. **Transcribe a recording.** Upload a `.wav`, `.mp3` or `.m4a` of the drumline only, without the band. Enter the tempo if you know it. The app finds the beat and writes each hit to the nearest sixteenth or sextuplet.
   - Notes the transcriber was unsure about are shown in orange. Check them by ear.
   - If every beat is one sixteenth off, use **Beat lands ← / →**. If the first measure starts in the wrong place, use **Measure starts ← / →**.
3. **Edit** in the grid. Click a cell for a hit, click again for an accent (cymbals: again for a choke), and once more to clear it. Drag to paint several cells. Click a beat number to switch that beat between 16ths and sextuplets/triplets.
4. **Play, print, save.** Press Space to play or stop. Click a measure in the sheet music to play from there. **Print / PDF** prints only the sheet music. **Save** writes a `.drumline.json` file you can open later. **Export audio** writes a WAV.

The score and your recorded drum sounds are saved automatically in the browser.

### On a phone

The app works on phones. Four tabs at the bottom switch between **Sheet**, **Edit** (the grid), **Transcribe** and **Drums**. **New**, **Open**, **Save**, **Export audio**, **Print / PDF**, **Undo** and **Redo** are in the ☰ menu. In the grid, tap a cell to change it and swipe to scroll. Tap a measure in the sheet music to play from there.

On iPhone, Web Audio is silent while the ring/silent switch is set to silent. Turn the ringer on to hear playback.

## Notation

- **Snare:** single line.
- **Tenors:** spock above the staff, then drums 1–4 in the spaces from top to bottom. Drum 1 is the highest-pitched.
- **Basses:** bass 1 in the top space (highest-pitched) down to bass 5 below the staff (lowest).
- **Cymbals:** `x` noteheads; an `x` with a dot is a choke.

## How transcription works

All code is in `js/analysis.js`; it runs in a Web Worker.

1. **Finding hits.** Hits are found from sudden changes in the sound. A separate low-frequency detector catches a bass re-struck while it is still ringing.
2. **Identifying drums.** The sound just after each hit is explained as a mix of your recorded drum hits, so unisons and splits come out as several drums at once. The ringing from earlier hits is predicted and subtracted first, so it is not reported again.
3. **Finding the beat.** The app looks for the steady sixteenth-note grid that the hits line up with, and allows the tempo to drift slowly. The beat is placed where the heaviest hits fall.
4. **Writing notes.** Each beat is written as sixteenths or as sextuplets/triplets, whichever fits its hits better. Accents are hits clearly louder than that drum's usual level. A cymbal crash that dies away quickly is marked as a choke.

`npm test` renders known rhythms with synthesized drums, transcribes them and reports accuracy. Real recordings will do worse than these synthetic tests because of room echo, players not quite together, and drums that sound different from one hit to the next.

## Limits

- The app expects the drumline alone. Recordings with brass or pit will produce many wrong notes.
- Rhythms finer than sixteenths or sextuplets (for example 32nd-note diddles, flams, drags and rolls) are written at the nearest grid position. There are no grace notes or roll markings yet.
- When many drums hit at the same time, the quietest one is the most likely to be missed.
- Only quarter-note meters are supported (2/4 to 7/4), not 6/8 or 12/8. Tempo changes within a piece are followed, but the score shows a single tempo.
