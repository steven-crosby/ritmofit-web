import { describe, expect, it } from 'vitest';
import { carriesPlacement } from './placement-copy.js';

type Placement = Parameters<typeof carriesPlacement>[0];

const cue = (over: Partial<Placement['cues'][number]> = {}): Placement['cues'][number] => ({
  id: 'source-cue',
  anchorMs: 1000,
  beat: 1,
  bar: 1,
  text: 'Breathe',
  color: null,
  durationMs: null,
  bpm: null,
  intensity: null,
  position: 0,
  ...over,
});
const move = (over: Partial<Placement['moves'][number]> = {}): Placement['moves'][number] => ({
  id: 'source-move',
  anchorMs: 2000,
  beat: 1,
  bar: 2,
  name: 'Climb',
  intensity: 'hard',
  ...over,
});
const placement = (over: Partial<Placement> = {}): Placement => ({
  track: { title: 'Anthem', artist: 'DJ Test' },
  cues: [cue()],
  moves: [move(), move({ id: 'source-move-2', name: 'Sprint' })],
  ...over,
});

describe('carriesPlacement', () => {
  it('matches a copy with new IDs, another beat grid, another row order and later additions', () => {
    const copy = placement({
      cues: [cue({ id: 'c1', beat: null, bar: null }), cue({ id: 'c2', text: 'Added later' })],
      moves: [move({ id: 'm2', name: 'Sprint' }), move({ id: 'm1', beat: null, bar: null })],
    });
    expect(carriesPlacement(copy, placement())).toBe(true);
  });

  it.each<[string, Partial<Placement>]>([
    ['another song', { track: { title: 'Other', artist: 'DJ Test' } }],
    ['another artist', { track: { title: 'Anthem', artist: 'Cover Band' } }],
    ['no choreography', { cues: [], moves: [] }],
    ['a missing cue', { cues: [] }],
    ['a missing move', { moves: [move()] }],
    ['a moved cue', { cues: [cue({ anchorMs: 1500 })] }],
    ['a changed move', { moves: [move(), move({ name: 'Sprint', intensity: 'easy' })] }],
  ])('rejects %s', (_label: string, over: Partial<Placement>) => {
    expect(carriesPlacement(placement(over), placement())).toBe(false);
  });

  it('needs as many identical moves as the source has', () => {
    const twice = placement({ moves: [move(), move({ id: 'again' })] });
    expect(carriesPlacement(placement({ moves: [move()] }), twice)).toBe(false);
  });
});
