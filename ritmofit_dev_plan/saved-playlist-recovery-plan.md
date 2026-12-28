# Saved playlist recovery: one model for RF-308, RF-326 and RF-330

<!-- Claude Code, 2026-12-27, RF-331: approved by the owner the same day. No product code in this change. -->

**Status:** approved by the owner on December 27, 2026 (“Yes approved”), with all four recommendations below. No
task is Ready because of it.
**Baseline read:** `main` at `cd2d8ec8`, draft #929 at `539097bc`, draft #957 at `816366b8`.

## The problem

When some songs in a playlist import fail, recovering can add a song twice, add songs nobody chose
or show the wrong state. Two drafts tried to fix parts of this. Both ran out of corrections because
each fix moved the fault to another path.

The cause is one saved record per class and playlist (`OrderedImportSession`) that answers three
different questions:

| Question | Where the answer belongs |
| --- | --- |
| What did the instructor ask for? | A small record of that one import |
| What is in the class? | The class itself, read from the Worker |
| What does the playlist hold now? | The provider, read when the playlist opens |

It fails when any of the three changes on its own. The import message and Saved playlists also hold
separate copies of the record, so the last one to save wins.

## The model

1. **One record per import.** Tapping Import, Add or Start class creates a new record holding only
   the songs asked for. Each song gets a fixed placement ID. Later actions never rewrite another
   import's record. It also stores the account, and only that account sees it.
2. **The class decides what is "in class".** A row is marked from the class's own songs, matched by
   recording. The app never infers it from a saved import.
3. **The playlist is only a list to choose from.** It is shown as it is now and is never saved as
   something to finish.
4. **A song in an import is open or settled.** It settles when it is placed, when the class already
   has a copy the instructor didn't know about when choosing, or when the instructor drops it. Settled
   songs never reopen, so deleting a placed song cannot bring it back.
5. **Retry finishes one import's open songs and nothing else.** It confirms any uncertain write
   first, reads the class, settles what is already there and sends the rest.
6. **Every screen uses the same stored record.** The import message and Saved playlists read and
   update it by ID. Only one run per import can be active in a tab.

**A deliberate second copy still goes in.** When a chosen song is already in the class, its record saves
the placement IDs shown at that moment. Those copies never settle it. URL import does this today with
`confirmedPlacementIds`.

**Repeats count copy for copy.** If a playlist lists a recording twice, both copies import. If the
class already holds one, that accounts for one of them. When adding to a single plan block, only that
block's songs count, so a song used in another block can still be added, as today.

**This is close to what URL import already does.** It saves only the chosen songs and sends them to
`POST /classes/:id/tracks/import-guarded`. The Worker refuses a recording the class already has unless
that copy was confirmed. No API, schema or native contract change is needed.

## What the instructor sees

| Situation | Today on `main` | With this plan |
| --- | --- | --- |
| Song already in the class, seen in Saved playlists | Can say Add; one tap saves a second copy | Says "In class". A second copy is still possible through Choose songs or Search |
| Some songs failed | "Retry N remaining" counts every song not yet added, chosen or not | "2 songs weren't added", with Retry, Choose different songs and Dismiss |
| Failed song was then added from Search | Retry adds a second copy | Retry adds nothing and stops counting it as failed |
| Playlist changed since the import | Shows the old list while songs are unfinished | Shows the current list. Unfinished songs stay listed by title above it |
| Class was reordered | Asks to "Add remaining songs at end" | No question. Retried songs go at the end |
| Some of the playlist is already in the class | "Retry N remaining" | "Choose songs", which opens the picker and adds nothing by itself |
| Nothing from the playlist is in the class, 15 songs or fewer | One tap imports all | The same |

## Owner decisions

The owner accepted every recommendation in this table.

| # | Decision | Approved recommendation | What it costs |
| --- | --- | --- | --- |
| 1 | Where do songs added one at a time go? | At the end, in the order tapped, like Search | Today, tapping song 5 then song 2 puts 2 before 5. That ordering goes, and so does the "class order changed" question. A multi-song import still keeps playlist order |
| 2 | Does "Choose different songs" get a fresh limit of 15? | Yes. It closes the unfinished songs and starts a new import. This matches decision 10 in [the import design](playlist-import-blocks-design.md): the cap is per import, with no remaining-slot math | Changes RF-308's third line, which counts songs already placed. One of #929's two open faults was in that counting |
| 3 | What if the class can't be read? | Pause adding from Saved playlists, say "Couldn't check what's in this class" and offer Try again. Browsing still works | No adding from Saved playlists until the read works. Search is unaffected |
| 4 | What happens to drafts #929 and #957? | Close both, keep their branches and build from `main`. A parked draft still holds its task's claim | The recovery code in both is dropped. #957's Choose songs button, focus handling and their tests are reused |

## Build order

One PR per step. Each starts after the previous one merges, because all three change the same files.

### Step 1 · RF-330: the class decides, and each import has its own record

- Add `apps/web/src/lib/playlist-imports.ts` for the records, the class check and the single write path.
- Move the import message and Saved playlists to it **in the same PR**. Moving one at a time would
  leave two copies of the record, which is how #957's case A happened. Songs started from My likes
  share that message, so they move too.
- Leave URL import on its current code. Remove the parts of `ordered-import.ts` only the old path used.
- Show unfinished songs in Saved playlists with Retry and Dismiss.

Acceptance added to RF-330:

- Case A: with one song still failed, a new playlist song is added from Saved playlists, then the
  message's Retry runs. After reopening, every placed song says "In class" and none is saved twice.
- Case B: a placed song leaves the playlist and returns. It says "In class", with the import finished
  or unfinished.
- The message and Saved playlists show the same unfinished songs after either one retries.
- When a read finds songs the Builder isn't showing, the Builder refreshes without navigation. This is
  #929's stale Builder case, where it said the class had no music while 15 songs were saved.

### Step 2 · RF-308: retry only what was chosen, and allow a different choice

- Add Choose different songs, with the unfinished songs already ticked. Any that left the playlist are listed
  first, so confirming never drops one unseen.
- Prove RF-308's cases end to end: two of 18 placed, reordered and reopened sends nothing; one failure
  retries only that song, with song blocks, including after a reload.

RF-308's third line is now: "Offer Choose different songs with the unfinished songs preselected,
including any that left the playlist. An uncertain write is confirmed first. Confirming closes them and starts a new import with its own 15-song limit, in playlist order. Songs
already placed stay."

### Step 3 · RF-326: the Choose songs button

- Reuse from #957's branch: the dialog, button and focus code, `Dashboard.choose-songs.test.tsx` and the
  first test in `e2e/choose-songs-short-playlist.spec.ts`. RF-326's five acceptance lines stay as written.
- Keep `main`'s `onConfirm`, which passes only the chosen songs. Drop #957's `positions` and `session.chosen`.
- Don't reuse `Dashboard.chosen-import.test.tsx` or the other two browser tests. They cover the old recovery,
  and one adds songs while class details fail, which decision 3 rules out.
- Only the chosen songs reach the import record, so nothing in recovery needs to know a choice was made.

## How one write works

1. If this import has an uncertain write, send exactly that request again. The Worker answers from its
   receipt and never places it twice.
2. Read the class rows, then the class details that hold each song's provider reference. If they don't
   describe the same placements, read again. Skip the second read when the class is empty.
3. Settle open songs the class already has, not counting copies confirmed when the song was chosen. Also do
   this whenever the Builder loads class details, so an unfinished song added elsewhere settles early.
4. Find the remaining songs in the library, four at a time, as today.
5. Repeat steps 2 and 3, then write against that exact snapshot. Song-block imports use the guarded
   route, with this import's own IDs, the copies that settled its other songs and the confirmed copies as
   `allowedPlacementIds`. Writes without song blocks (single adds, adds to one block, some liked-song imports) use the
   ordinary route with the same check in the app, because the guarded route accepts only song blocks.
6. If the Worker says the class changed, read again and try once more. Then stop and offer Retry.

Dismiss and Choose different songs also start with step 1. If the uncertain write can't be confirmed, they
stop and say so, because the song may already be in the class. If the Worker answers 403 or 404, it
can't be confirmed now, so Dismiss then works with that warning.

## Testing

- Start each step with failing tests for its named cases, on `main`'s code. Case A can't duplicate there,
  because `main` hides new playlist songs while one is unfinished; its test fails on that instead.
- Step 1 adds a randomized test: imports, adds, retries, dismissals, deletes, reorders,
  playlist changes, lost responses and late commits in any order. The rules are no unasked copy, no
  return of a song the import saw placed and then deleted, and no order the Worker wouldn't produce today.
  Step 2 adds changed choices to the same test.
- Use the real Worker and local D1 in the browser checks at 390 and 1440 px, for 5 and 17 songs, with
  class details loaded, slow and refused.
- Tests that lock in the old recovery behavior are replaced and listed in the PR. For example,
  `ordered-import.test.ts` expects single adds in playlist order.

**Evidence so far.** A throwaway simulation of these rules passed ten named cases, including A, B,
RF-330's paths 1 and 3 and RF-308's retry cases. It also ran 100,000 random sequences with no broken
rule. Removing the class check or the snapshot check made it fail. It shows the rules are consistent;
it does not test the app, the Worker, Dismiss, Choose different songs or RF-330's path 2.

## Limits and risks

- **Records last for the browser tab,** as today. Closing the tab loses the Retry reminder, not songs.
- **An import left unfinished across the update loses its Retry.** Old records are ignored. Songs already
  placed still say "In class".
- **A duplicated tab has its own copy.** If a song is placed in one tab and then deleted, the other tab's
  Retry can put it back. This exists today; fixing it needs server-side records.
- **Class details can fail for reasons a retry won't fix.** Decision 3 then blocks Saved playlists for that
  class. URL import already depends on the same read.
- **The same song from another provider can still say Add.** If the library matches the two recordings, a tap
  adds nothing and the row changes to "In class". If it doesn't match them, they count as different songs.
- **The Worker groups songs in blocks ahead of songs without one.** A single add to a class with both can
  therefore move an unassigned song later. In a class with fixed start times, that add is refused every
  time. Both happen today and stay out of scope. The app must show the refusal, not offer an endless Retry.
- **A deleted song can return in one narrow case.** A song fails, is added from Search and is deleted, all
  before the app reads the class again. Retry then adds it, because the import never saw it placed.
- **The startup bundle is near its 180 kB limit.** #957 measured 176.67 kB. Step 1 must report its size.

## Considered and not recommended

- **Continue #957 with a merge before Retry saves.** Smallest change, but it keeps one record answering
  three questions. That would be a further design for the same record.
- **Store imports on the server.** It would survive closed tabs and cover duplicated ones, but needs a
  migration and new API for a rare case. This model can move there later.

## Out of scope

URL import, Search, rejected class creation, song preview, the rest of RF-138, and the iPhone and Mac apps.
Whether the native apps have similar faults was not checked.
