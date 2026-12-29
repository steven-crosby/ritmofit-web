/**
 * The songs that playlist imports asked for and haven't added (RF-330). It reads the same
 * records as the import message, so a Retry or Dismiss in either place shows in both.
 */
import { openSongs, type PlaylistImport } from '../lib/playlist-imports.js';

const SHOWN_TITLES = 5;

export function UnfinishedImports({
  imports,
  busyId,
  disabled,
  onRetry,
  onDismiss,
}: {
  imports: readonly PlaylistImport[];
  /** The import being retried or dismissed. */
  busyId: string | null;
  disabled: boolean;
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  return imports.map((record) => {
    const songs = openSongs(record);
    const count = songs.length === 1 ? '1 song' : `${songs.length} songs`;
    const source = record.sourcePlaylist ? ` from ${record.sourcePlaylist.name}` : '';
    const busy = busyId === record.id;
    return (
      <section
        key={record.id}
        aria-label={`Unfinished import${source}`}
        className="flex min-w-0 flex-col items-start gap-2 rounded-control border border-state-caution/40 p-3 font-ui text-xs text-text-secondary"
      >
        <p role="status" className="font-semibold text-text-primary [overflow-wrap:anywhere]">
          {record.pending
            ? `We couldn’t confirm whether ${count}${source} ${songs.length === 1 ? 'was' : 'were'} added.`
            : `${count}${source} ${songs.length === 1 ? 'wasn’t' : 'weren’t'} added.`}
        </p>
        <ul aria-label="Songs not added" className="min-w-0 [overflow-wrap:anywhere]">
          {songs.slice(0, SHOWN_TITLES).map((song) => (
            <li key={song.id}>
              {song.candidate.title} · {song.candidate.artist}
            </li>
          ))}
          {songs.length > SHOWN_TITLES && <li>and {songs.length - SHOWN_TITLES} more</li>}
        </ul>
        {record.error && !busy && (
          <p role="alert" className="text-state-danger [overflow-wrap:anywhere]">
            {record.error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={disabled}
            aria-busy={busy}
            aria-label={`Retry ${count}${source}`}
            onClick={() => onRetry(record.id)}
            className="min-h-11 rounded-control rf-btn-primary px-3 font-semibold text-text-on-accent rf-focus-ring disabled:opacity-50 sm:rounded-pill"
          >
            {busy ? 'Working…' : 'Retry'}
          </button>
          <button
            type="button"
            disabled={disabled}
            aria-label={`Dismiss ${count}${source}`}
            onClick={() => onDismiss(record.id)}
            className="min-h-11 rounded-control border border-interactive/30 px-3 text-text-secondary hover:text-text-primary rf-focus-ring disabled:opacity-50 sm:rounded-pill"
          >
            Dismiss
          </button>
        </div>
      </section>
    );
  });
}
