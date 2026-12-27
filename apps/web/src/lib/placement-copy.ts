import type { RunPayload, RunPayloadTrackEntry } from '@ritmofit/shared';

type Placement = Pick<RunPayloadTrackEntry, 'cues' | 'moves'> & {
  track: Pick<RunPayloadTrackEntry['track'], 'title' | 'artist'>;
};

/**
 * Each cue and move as a comparable string. A copy gets new row IDs, and beat and bar only
 * follow the song's tempo. Everything else is copied as stored, and a move from someone
 * else's library keeps its name.
 */
const choreography = ({ cues, moves }: Placement) => [
  ...cues.map((c) =>
    JSON.stringify([
      'cue',
      c.anchorMs,
      c.text,
      c.color,
      c.durationMs,
      c.bpm,
      c.intensity,
      c.position,
    ]),
  ),
  ...moves.map((m) => JSON.stringify(['move', m.anchorMs, m.name, m.intensity])),
];

/**
 * True when `candidate` is the source's song with every one of its cues and moves (RF-325).
 * The song matches by title and artist, because copying a song from someone else's library
 * gives it a new track ID. Extra cues or moves are fine: nothing is missing.
 */
export function carriesPlacement(candidate: Placement, source: Placement): boolean {
  if (candidate.track.title !== source.track.title) return false;
  if (candidate.track.artist !== source.track.artist) return false;
  const left = choreography(candidate);
  return choreography(source).every((row) => {
    const at = left.indexOf(row);
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}

/** True when the class already holds a complete copy of that placement of `source`. */
export function placementArrived(kept: RunPayload, source: RunPayload, classTrackId: string) {
  const placement = source.tracks.find((entry) => entry.classTrackId === classTrackId);
  return !!placement && kept.tracks.some((entry) => carriesPlacement(entry, placement));
}
