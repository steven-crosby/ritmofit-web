# 09 — Class Builder Guidelines

The class builder is the heart of the web app and the place the design system earns its keep. It's where
"playlist building + choreography as one act" becomes real.

## Layout: timeline-first, energy ribbon on top, detail on the side

```
┌───────────────────────────────────────────────┬─────────────────────┐
│  CLASS HEADER  (title · template · duration)   │   DETAIL EDITOR      │
├───────────────────────────────────────────────┤   (selected track)   │
│  ENERGY RIBBON  ╱‾‾╲      ╱‾‾‾╲   ╱╲           │                      │
│                ╱    ╲____╱     ╲_╱  ╲___        │   Intensity (zones)  │
│  TIMELINE  ── playhead ──────────────────────  │   Moves              │
│  [ block ][ block ][block][ block ]            │   Cues (anchored)    │
│   cue▲   move◆      cue▲                        │   Display BPM (mono) │
├───────────────────────────────────────────────┤   Duration           │
│  TRACK LIST                                     │                      │
│  ▤ Baianá        Bakermat        122 BPM  ⋮⋮    │   [Preview in …]     │
│  ▤ Shake It      TroyBoi         155 BPM  ⋮⋮    │                      │
│  ▤ Con Calma     Daddy Yankee     94 BPM  ⋮⋮    │                      │
└───────────────────────────────────────────────┴─────────────────────┘
```

Main column = energy ribbon + timeline + ordered track list. Right = the selected track's editor. Keep it
a **creative workstation, not a DAW** — no Adobe-Premiere density yet. A dense mode can come later.

The class title is an unboxed workbench heading: title + actions, then operational metrics, then the
readiness panel, then a quiet save/provider line. The ribbon is the first contained product artifact. At
1180px and below, the class archive collapses into a compact toolbar with count, active-class select, and
inline “+ Add from Library” action; it must not become a large preamble before the work.

Readiness is the builder spine. The header should answer "what shape have I built, and can I take it
live?" before it asks the instructor to fill fields. When all required run data is present, the all-clear
state is affirmative: **Class shape ready · take it live**.

**Mobile recomposes; it does not compress.** At phone widths the three regions stack into one legible
column (header → readiness → class-shape workbench → track list → inspector) — never the desktop
three-pane squeezed sideways. No horizontal overflow and no overlapping controls at 390px (and 320px) is
a **P0 acceptance gate**, verified by the [responsive Playwright spec](../e2e/narrow-width.spec.ts).
See the [browser smoke guide](../apps/web/smoke/README.md) for the command and viewport matrix.
Touch targets stay ≥44px.

## Class creation — pick a template first (D21)

A new class starts from a **template**, not a blank. The create-class entry point offers exactly **Cycle,
Pilates, and HIIT** and **requires a pick** before the class is created (Pilates maps to the stored
`sculpt` enum for now — display-only, no migration). Copy-class and Songs-by-Move are exempt: they derive
from an existing source, so they may create an untemplated class. The template names the discipline the
builder and move library speak in; it is scoped display language over the schema-honest enum (principle
11, [`README.md`](./README.md)).

## The energy ribbon (the signature planning view)

Pinned above the timeline: the class's **intensity over time** as a continuous area graph. This is the
view that makes Ritmo Studio feel like a rhythm tool instead of a track list.

- **Height encodes zone**; gradient color (copper → ember → plasma at peaks) reinforces. Reads in
  grayscale (see [`07-accessibility.md`](./07-accessibility.md)).
- **Derived (hybrid), no new schema:** the **baseline** is each track's `class_tracks.intensity`,
  positioned along the timeline by `position` / derived `start_offset_ms`; where **placed moves** carry
  their own intensity (`class_track_moves.intensity` at `anchor_ms`), the curve is **refined** within
  that track. (Note: `anchor_ms` lives on cues/placed-moves, _not_ on `class_tracks` — the baseline
  comes from the per-track value, the detail from the placements.) Editing either reshapes the ribbon
  immediately.
- It's the most shareable artifact in the product: an instructor can see and screenshot the _shape_ of
  their class. Full spec: [`10-rhythm-system.md`](./10-rhythm-system.md) §4.
- A class with tracks is never allowed to show a dead flat slab just because the instructor has not
  authored every zone. Render a derived provisional staircase/arc from the existing track order,
  duration, sections, intensity, and placed-move intensity; mark it with caution + icon + `auto`, and
  offer **Auto-shape** / refine controls near the ribbon. The instructor edits from a useful draft, not a
  blank.
- **Shares the timeline's selection:** the selected track's ribbon segment carries a faint cyan column +
  base bar — the same cyan the timeline block and song row use — so the arc, the time axis, and the track
  list read as **one workbench**, not three separate widgets. Cyan is interaction only, never intensity,
  so it can't be misread as a zone. The ribbon is sized as the workbench hero (taller than a peer card).

## Song row — eliminate noise (the explicit brief)

StructClub's album art is too large and tells the instructor little about _how to use_ a track. So:

- **Album art is small** (44pt) — a creative trigger, not a focal point.
- **BPM is visually weighted**, in the **Azeret Mono data face** — the value instructors plan against.
- Title (`body-strong`) + artist (`body` secondary), truncated cleanly.
- Intensity shown as **zone bars + number** once assigned (not color alone).
- Drag grip for reorder; whole row is the selection target.
- The currently-playing row's indicator carries the **subtle on-beat pulse** — nothing else in the row
  moves.
- No redundant metadata, no oversized artwork, no decorative chrome. Every element earns its place.
- Default rows are transparent with subtle separators; selected rows use a neutral raised fill. Cyan is
  reserved for playback and focus, not a full selection enclosure.

## What to preserve from StructClub

Song cards, BPM visibility, class sections, movement/cue language, live-class readability, playlist import
workflow, overall simplicity — all kept.

## What to clearly improve

- **Less disjointed playlist building** — building the playlist _is_ building the class; no separate
  import step in the mental model.
- **Better desktop planning** — side-by-side ribbon + timeline + editor, keyboard workflows, room to
  audition.
- **Stronger SoundCloud support** — a first-class provider, not an afterthought.
- **Better visual hierarchy** — BPM/structure/energy-shape forward, artwork quiet.
- **Less fragile provider connection** — clear connected/disconnected states, never a dead end.
- **Cleaner, more alive live mode** — maximum-contrast, glanceable, minimal chrome, on the beat.

## Cues vs moves (separate concepts)

Reflect the schema: **cues** and **moves** are distinct, both anchored to a `class_track` by `anchor_ms`
(+ optional beat/bar). On the timeline they get **distinct shapes/icons**, not just colors. The detail
editor edits them in separate sections. (Beat-snapping of `anchor_ms` is a flagged future extension of the
tempo system — not v1.) The cue-color picker draws from the tag palette and **excludes the plasma range**
(see [`02-color-system.md`](./02-color-system.md)) — plasma stays rationed to peak affect.

**Moves come from a library.** A placed move (`class_track_moves`) references a reusable move from the
**move library** (`moves`, grouped by the `template` enum: cycle / hiit / sculpt / tread), a personal
**user move** (`user_moves`), or a one-off `name_override` — see [`mockups/moves.html`](./mockups/moves.html).
The inspector **types each placed move by its template** and shows its own intensity; moves stay **icon +
label led and color-neutral** (token `color.move.tint`), so a move never competes with the copper cue
channel or the intensity ramp. This is where the product's _movement-first_ claim becomes concrete instead
of one generic marker.

## Intensity in context

Zone display (Zone 1–4 + None; Build/Push/Attack/All Out) backed by the fixed enum. Zone number + bars +
name in the editor; number + bars on compact rows. The selected editor option uses a neutral fill plus a
3px cyan bottom indicator, while `aria-pressed` and the textual summary carry state. All-Out shows the
plasma glow in Live and at ribbon peaks.

## Segments

Segments band the timeline with icon + label and a quiet tint, _under_ the energy ribbon. Existing
`segmentType` keys retain their schema-honest fallbacks (Warm-up, Climb, Sprint, Recovery, Cool-down).
A reviewed discipline template or instructor-authored section name may override the visible label. The
band supports class structure and must not compete with the intensity ribbon.

If the instructor has tracks but no authored sections, show auto-banded provisional structure (warm-up →
build/peak → release) derived from track order, duration, intensity, and any `class_sections` already
present. Mark it `auto`, make it editable, and document the assumptions. Do not create new persisted
section types from a visual mockup.

## Inspector — score, don't fill

The selected-track inspector opens on **Essentials**:

- Intensity, with zone number + bars + label.
- BPM, confirmed or provisional, in the data face.
- One-tap cue entry and the current clip/window summary.
- Creator note, if present.

Long-tail fields sit under a collapsed **Advanced** disclosure: cadence/RPM, holds, trim start/end,
downbeat, detailed notes, and provider/debug metadata. Advanced fields are still important; they are not
the first impression. The common act should feel like scoring the class, not completing a record.

Essentials carry their own plain-language help, because a field label names a column, not an act: the
zone summary glosses the selected zone ("Selected: Z2 Push — steady working effort"), the BPM field
says what an empty box falls back to, and the clip window says what a blank end means.

**Commit by control type.** Scoring is the act the inspector exists for, so a **discrete choice that
cannot be half-entered — the intensity zone — commits on the click** and confirms itself beside its
own control (`Saving…` → `✓ Saved`); a failed write puts the stored zone back rather than leaving a
value that never landed. **Typed fields** (BPM, duration, clip window, notes, the advanced tail) need
validation and can move the class clock, so they commit deliberately: **Save**, **Enter** from any
single-line field, or **⌘/Ctrl+S** within the field block. The panel states that typed status in
words — `Nothing typed to save.` / `Unsaved typing` (caution) / `Saved.` — and Save stays disabled
while there is nothing to commit. Never make the instructor visit a button to record a single click.

## Readiness — is the class ready to run?

Before an instructor is on stage, the builder header answers one question plainly: **is this class ready
to run, and if not, what's missing?** Readiness is derived from the run-payload (no new schema) across
four dimensions, each mapped to something the instructor must trust:

- **Duration** — the class clock. The one _hard_ gate: Live can't start until every track has a length
  (mirrors the existing run guard, `duration.ts`). Marked `Blocks Live`.
- **Tempo** — display BPM drives the beat pulse and tempo identity ([`10-rhythm-system.md`](./10-rhythm-system.md)
  §1–2). Confirmed BPM is ready. Provisional BPM is useful but marked `auto` on the caution channel.
  Missing BPM turns the pulse off; readiness names the next action instead of making absence the headline.
- **Cues & moves** — the instructor's guidance. Without any, Live is a bare prompter.
- **Music** — a provider link per track so Live can play audio; without one the class runs prompter-only.
  Builder readiness asks only "does the track carry a provider reference?" — the stronger
  _connected-and-playable_ check is Live preflight's job (`LivePreflight.tsx`), kept distinct so the two
  never contradict.

Rules:

- Only **Duration** blocks Run live. The other three are **attention** states — the class can still run,
  and the instructor sees exactly what's incomplete instead of discovering it mid-class.
- Encode state by **glyph + word + severity, never color alone**: the label itself names the state
  ("set" / "missing" / "needed"). Warnings use the **caution channel only** — no new accent, and never
  plasma (see [`02-color-system.md`](./02-color-system.md), 10 §10).
- **Say it in the instructor's words, and name the consequence.** Readiness copy may not lean on
  internal shorthand: not "pulse off" (the **Class Pulse** chart sits on the same screen, so the word
  points at the wrong object — say "Live shows no beat"), and not "bare prompter" / "prompter only"
  (a mode the instructor has never been shown — say what Live will and won't do). The panel also
  names what it is checking, and the click-to-fix chips are introduced as the job they do
  ("Open to add BPM:", "Open to link music:", "Open to set length:") so the same track title
  on two rows is two acts, not a duplicate chip. Any overflow is a real control, never a dead
  count. Missing BPM uses the same words everywhere — "No BPM set" — in the header stats, the
  readiness tempo row, and the track-stack chip.
- Ready dimensions stay quiet (one line). Anything needing attention expands with its impact and
  **click-to-fix track chips** that jump the inspector to the track that needs work. Choreography
  has no flagged track, so that row offers **Write the first cue** — it opens the first track
  and puts the caret in its cue box.
- Placement: in the class header, directly under the summary metrics — the first thing read after the
  title and the last check before Run live. Implemented as `ClassReadinessSummary` from the pure
  `readiness.ts` derivation.

## States that matter here

- **No class open (resting workspace):** not an empty panel. Show the readiness/next-step surface and the
  **music-discovery shell** (provider shelves, liked/saved cards, playlists, search) so the instructor can
  browse and convert curiosity into a class (D21; [`11-library-guidelines.md`](./11-library-guidelines.md)).
  Alive at rest (principle 8).
- **Empty class:** "Start with a track. Shape the room from there." — an invitation with a clear path
  to Library, search, or import.
- **Tracks added, no hand shaping:** derived class shape + auto-banded sections + an Auto-shape refine
  action.
- **All green:** "Class shape ready · take it live." The primary action is Run live.
- **Provider disconnected:** explain what broke and how to reconnect; never a silent failure.
- **Unsaved/unsynced:** caution state (amber + icon), with the save confirmation microinteraction on
  resolve.
- **Reordering:** lifted card; positions settle with `snap`.
- **Playing:** subtle on-beat pulse on the row indicator; ribbon playhead tracks position.

## Avoid

Huge album art in the timeline · dense spreadsheet-only design · unnecessary decoration · the two-orb
background gradient · plasma at rest outside the Zone 4 ribbon peak · red/green-only state meanings · complex collaboration UI
in v1 · marketplace/team features in v1.
