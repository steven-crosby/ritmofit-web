/**
 * Choose up to 15 songs from a playlist that is longer than one import,
 * or from a shorter playlist that already contains songs on the class.
 * Unless restoring a selection, the first 15 songs not already in the class start checked.
 * Songs already on the class stay unchecked until she opts in. The 16th
 * check is refused, and only that refusal shows the cap sentence. Fifteen
 * selected is allowed. Confirm returns the chosen occurrence ids in source order.
 *
 * `DifferentSongsPicker` is the same list for an unfinished import (RF-308). Its unfinished
 * songs start checked, and the ones that left the playlist come first.
 */
import { useId, useState } from 'react';
import { PLAYLIST_SONG_BLOCK_CAP } from '@ritmofit/shared';
import type { DifferentSong } from '../lib/playlist-imports.js';
import { Dialog } from './Dialog.js';

export interface PlaylistSongPickerItem {
  id: string;
  /** 1-based position in the source playlist, or null once the song left it. */
  position: number | null;
  title: string;
  artist: string;
  durationMs: number | null;
  /** Already placed on this class. Shown, and left unchecked until she opts in. */
  alreadyInClass?: boolean;
}

/** First `cap` songs that are not already on the class, in source order. */
export function defaultCheckedPlaylistIds(
  items: readonly Pick<PlaylistSongPickerItem, 'id' | 'alreadyInClass'>[],
  cap = PLAYLIST_SONG_BLOCK_CAP,
): string[] {
  const ids: string[] = [];
  for (const item of items) {
    if (ids.length >= cap) break;
    if (item.alreadyInClass) continue;
    ids.push(item.id);
  }
  return ids;
}

function formatSongDuration(durationMs: number | null): string {
  if (durationMs == null) return 'Duration unknown';
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

export function PlaylistSongPicker({
  items,
  mode,
  initialSelectedIds,
  note,
  onConfirm,
  onCancel,
}: {
  items: PlaylistSongPickerItem[];
  mode: 'create' | 'import';
  initialSelectedIds?: readonly string[];
  /** What confirming does beyond adding the checked songs. */
  note?: string;
  onConfirm: (ids: string[]) => void;
  onCancel: () => void;
}) {
  const [selected, setSelected] = useState(() =>
    initialSelectedIds
      ? items
          .filter((item) => initialSelectedIds.includes(item.id))
          .slice(0, PLAYLIST_SONG_BLOCK_CAP)
          .map((item) => item.id)
      : defaultCheckedPlaylistIds(items),
  );
  const [refused, setRefused] = useState(false);
  const capId = useId();
  const orderedIds = items.filter((item) => selected.includes(item.id)).map((item) => item.id);
  const count = orderedIds.length;
  const songCount = `${count} ${count === 1 ? 'song' : 'songs'}`;
  const confirmLabel = mode === 'create' ? `Create class from ${songCount}` : `Import ${songCount}`;

  const toggle = (id: string) => {
    setSelected((current) => {
      if (current.includes(id)) {
        setRefused(false);
        return current.filter((row) => row !== id);
      }
      if (current.length >= PLAYLIST_SONG_BLOCK_CAP) {
        setRefused(true);
        return current;
      }
      setRefused(false);
      return [...current, id];
    });
  };

  return (
    <Dialog
      onClose={onCancel}
      label="Choose songs"
      panelClassName="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col gap-3 overflow-hidden rounded-card bg-bg-raised p-6 shadow-overlay"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-semibold text-text-primary">
            Choose up to 15 songs
          </h2>
          <p role="status" className="mt-1 font-ui text-xs text-text-secondary">
            {count} of {PLAYLIST_SONG_BLOCK_CAP} selected. Songs stay in playlist order.
          </p>
          {note && <p className="mt-1 font-ui text-xs text-text-secondary">{note}</p>}
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-11 shrink-0 rounded-control sm:rounded-pill border border-interactive/30 px-3 font-ui text-xs text-text-secondary"
        >
          Cancel
        </button>
      </div>
      {refused && (
        <p id={capId} role="alert" className="font-ui text-sm text-text-secondary">
          Choose at most 15 songs.
        </p>
      )}
      <div
        role="group"
        aria-label="Playlist songs"
        aria-describedby={refused ? capId : undefined}
        className="max-h-80 overflow-y-auto"
      >
        {items.map((item) => (
          <label
            key={item.id}
            className="flex min-h-11 items-start gap-2 border-b border-border-subtle px-2 py-3"
            style={{ contentVisibility: 'auto', minHeight: '2.75rem' }}
          >
            <input
              type="checkbox"
              checked={selected.includes(item.id)}
              onChange={() => toggle(item.id)}
              aria-label={`${item.position == null ? '' : `${item.position}. `}${item.title}${
                item.position == null ? ', no longer in this playlist' : ''
              }${item.alreadyInClass ? ', already in class' : ''}`}
              className="rf-focus-ring mt-1 shrink-0 scroll-my-3"
            />
            <span className="mt-0.5 shrink-0 font-data text-xs text-text-tertiary">
              {item.position ?? '–'}
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block font-ui text-sm text-text-primary">{item.title}</span>
              <span className="block font-ui text-xs text-text-secondary">{item.artist}</span>
              <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-data text-xs text-text-secondary">
                  {formatSongDuration(item.durationMs)}
                </span>
                {item.position == null && (
                  <span className="font-ui text-xs text-text-secondary">
                    No longer in this playlist
                  </span>
                )}
                {item.alreadyInClass && (
                  <span className="rounded-pill border border-border-subtle px-2 font-ui text-[11px] leading-5 text-text-tertiary">
                    Already in class
                  </span>
                )}
              </span>
            </span>
          </label>
        ))}
      </div>
      <button
        type="button"
        disabled={count === 0}
        onClick={() => onConfirm(orderedIds)}
        className="min-h-11 rounded-control sm:rounded-pill rf-btn-primary px-3 font-ui text-sm font-semibold text-text-on-accent disabled:opacity-40"
      >
        {confirmLabel}
      </button>
    </Dialog>
  );
}

export function DifferentSongsPicker({
  songs,
  onConfirm,
  onCancel,
}: {
  songs: readonly DifferentSong[];
  onConfirm: (chosen: DifferentSong[]) => void;
  onCancel: () => void;
}) {
  return (
    <PlaylistSongPicker
      mode="import"
      note="Unfinished songs you uncheck won’t be added. Songs already in the class stay."
      items={songs.map(({ id, position, candidate, alreadyInClass }) => ({
        id,
        position: position == null ? null : position + 1,
        title: candidate.title,
        artist: candidate.artist,
        durationMs: candidate.durationMs,
        alreadyInClass,
      }))}
      initialSelectedIds={songs.filter((song) => song.unfinished).map((song) => song.id)}
      onConfirm={(ids) => onConfirm(songs.filter((song) => ids.includes(song.id)))}
      onCancel={onCancel}
    />
  );
}
