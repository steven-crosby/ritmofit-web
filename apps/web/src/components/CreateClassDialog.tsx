/**
 * Isolated create-class dialog. Scaffold is the primary path; empty creation
 * stays available as a quiet alternative. Playlist, likes, copy, and
 * Songs-by-Move keep their existing empty/legacy create calls.
 */
import { useMemo, useRef, useState } from 'react';
import { generateScaffold, type Class } from '@ritmofit/shared';
import { createClass } from '../lib/api.js';
import {
  DEFAULT_SCAFFOLD_DURATION,
  SCAFFOLD_DISCIPLINES,
  SCAFFOLD_DURATIONS,
  scaffoldRecipeId,
  type ScaffoldDiscipline,
  type ScaffoldDuration,
} from '../lib/class-scaffold.js';
import { useAsyncAction } from '../lib/use-async-action.js';
import { Dialog } from './Dialog.js';
import { INTENSITY_LABEL, IntensityReadout } from './IntensityReadout.js';

const MINUTE_MS = 60_000;

// Focus once on insertion, even when Enter submitted from above a long preview.
function focusFailure(node: HTMLParagraphElement | null) {
  node?.focus();
}

/**
 * Which path the instructor asked for. The dialog serves both, and leads with
 * the one she chose. Switching paths changes the panel — it does not submit
 * while the heading still describes the other path.
 */
export type CreateClassMode = 'scaffold' | 'empty';

export function CreateClassDialog({
  mode: initialMode = 'scaffold',
  discipline: initialDiscipline = null,
  onClose,
  onCreated,
  onError,
}: {
  mode?: CreateClassMode;
  discipline?: ScaffoldDiscipline | null;
  onClose: () => void;
  onCreated: (cls: Class, dismissed?: boolean) => void;
  onError: (msg: string | null) => void;
}) {
  const [mode, setMode] = useState<CreateClassMode>(initialMode);
  const emptyFirst = mode === 'empty';
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [discipline, setDiscipline] = useState<ScaffoldDiscipline | null>(initialDiscipline);
  const [duration, setDuration] = useState<ScaffoldDuration>(DEFAULT_SCAFFOLD_DURATION);
  const [failure, setFailure] = useState<string | null>(null);
  const { busy, run } = useAsyncAction((message) => {
    // A dismissed request still reports to the page. An open dialog owns its
    // failure so it never leaves an obsolete notice behind on dismissal.
    if (message === null || !titleRef.current) onError(message);
    if (titleRef.current) setFailure(message);
  });
  const [missing, setMissing] = useState<'title' | 'discipline' | null>(null);
  const trimmed = title.trim();
  // The recipe cannot be swapped after creation, so show exactly what it will
  // create — the same generator the API persists from.
  const preview = useMemo(
    () =>
      !emptyFirst && discipline != null
        ? generateScaffold(scaffoldRecipeId(discipline, duration)).blocks
        : null,
    [emptyFirst, discipline, duration],
  );

  // The buttons stay operable so a click always answers. A disabled submit is
  // both a dead end (nothing happens, nothing is said) and invisible to the
  // keyboard, because a disabled button leaves the tab order entirely.
  const create = (mode: 'scaffold' | 'empty') => {
    if (busy) return;
    setFailure(null);
    if (!trimmed) {
      setMissing('title');
      titleRef.current?.focus();
      return;
    }
    if (discipline == null) {
      setMissing('discipline');
      return;
    }
    setMissing(null);
    void run(async () => {
      const cls =
        mode === 'scaffold'
          ? await createClass({
              mode: 'scaffold',
              title: trimmed,
              recipeId: scaffoldRecipeId(discipline, duration),
            })
          : await createClass({
              mode: 'empty',
              title: trimmed,
              template: discipline,
              targetDurationMs: duration * MINUTE_MS,
            });
      if (!titleRef.current) {
        onCreated(cls, true);
        return;
      }
      onCreated(cls);
      onClose();
    });
  };

  return (
    <Dialog
      onClose={onClose}
      label="Create a class"
      initialFocusRef={titleRef}
      panelClassName="flex max-h-[min(720px,100dvh)] w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-panel bg-bg-raised p-4 shadow-lifted motion-reduce:transition-none sm:p-6"
    >
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="rf-eyebrow">New class</p>
          <h2 className="mt-1 font-display text-lg font-semibold text-text-primary">
            {emptyFirst ? 'Start with an empty class' : 'Start from a teaching plan'}
          </h2>
          <p className="mt-1 font-ui text-sm leading-5 text-text-secondary">
            {emptyFirst
              ? 'No blocks — you build the run of show yourself.'
              : 'Ritmo lays out the blocks. You add the music.'}
          </p>
        </div>
        <button
          type="button"
          className="min-h-11 rounded-control px-2 font-ui text-sm text-text-tertiary hover:text-text-primary rf-focus-ring"
          onClick={onClose}
          aria-label="Close create class dialog"
        >
          ✕
        </button>
      </header>

      <form
        className="flex flex-col gap-4"
        // The dialog owns its own validation copy and focus placement, so the
        // native bubble must not pre-empt it (and silently swallow the submit).
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          create(mode);
        }}
      >
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="new-class-title"
            className="font-ui text-xs font-semibold text-text-secondary"
          >
            Class title
          </label>
          <input
            ref={titleRef}
            id="new-class-title"
            className={`min-h-11 rounded-control border bg-bg-sunken px-3 font-ui text-sm text-text-primary rf-focus-ring ${
              missing === 'title' ? 'border-state-danger' : 'border-border'
            }`}
            placeholder="Saturday ride"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              if (missing === 'title') setMissing(null);
            }}
            required
            aria-required="true"
            aria-invalid={missing === 'title'}
            aria-describedby="new-class-title-help"
            maxLength={200}
            autoComplete="off"
          />
          {missing === 'title' ? (
            <span
              id="new-class-title-help"
              role="alert"
              className="flex items-center gap-1 font-ui text-xs text-state-danger"
            >
              <span aria-hidden>!</span> Name the class so you can find it again.
            </span>
          ) : (
            <span id="new-class-title-help" className="font-ui text-xs text-text-tertiary">
              Needed — you can rename it later.
            </span>
          )}
        </div>

        <fieldset className="flex flex-col gap-1.5">
          <legend className="font-ui text-xs font-semibold text-text-secondary">Discipline</legend>
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="Class discipline"
            aria-describedby="new-class-scaffold-summary"
          >
            {SCAFFOLD_DISCIPLINES.map(({ value, label }) => {
              const selected = discipline === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setDiscipline(value);
                    if (missing === 'discipline') setMissing(null);
                  }}
                  className={`min-h-11 rounded-pill border px-3 font-ui text-sm rf-focus-ring ${
                    selected
                      ? 'border-interactive bg-interactive/15 font-semibold text-text-primary'
                      : 'border-border text-text-secondary hover:text-text-primary'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-1.5">
          <legend className="font-ui text-xs font-semibold text-text-secondary">
            Class length
          </legend>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Class length">
            {SCAFFOLD_DURATIONS.map((minutes) => {
              const selected = duration === minutes;
              return (
                <button
                  key={minutes}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setDuration(minutes)}
                  className={`min-h-11 rounded-pill border px-3 font-ui text-sm rf-focus-ring ${
                    selected
                      ? 'border-interactive bg-interactive/15 font-semibold text-text-primary'
                      : 'border-border text-text-secondary hover:text-text-primary'
                  }`}
                >
                  {minutes} min
                </button>
              );
            })}
          </div>
        </fieldset>

        <p
          id="new-class-scaffold-summary"
          role={missing === 'discipline' ? 'alert' : undefined}
          className={`font-ui text-sm leading-5 ${
            missing === 'discipline' ? 'text-state-danger' : 'text-text-secondary'
          }`}
        >
          {missing === 'discipline' ? (
            <>
              <span aria-hidden>! </span>Choose a discipline to create your class.
            </>
          ) : emptyFirst ? (
            `Creates an empty ${duration}-minute class.`
          ) : preview ? (
            `Creates ${preview.length} editable blocks totaling ${duration} minutes.`
          ) : (
            'Choose a discipline to see the plan.'
          )}
        </p>

        {preview && (
          <ol
            aria-label="Teaching plan preview"
            className="flex flex-col divide-y divide-border-subtle rounded-card border border-border-subtle bg-bg-sunken"
          >
            {preview.map((block) => (
              <li
                key={block.recipeBlockKey}
                className="flex min-h-9 items-center gap-2 px-3 py-1.5 font-ui text-sm"
              >
                <span className="w-4 shrink-0 font-data text-xs text-text-tertiary">
                  {block.position + 1}
                </span>
                <span className="min-w-0 flex-1 break-words text-text-primary">{block.label}</span>
                <span className="shrink-0 font-data text-xs text-text-secondary">
                  {block.targetDurationMs / MINUTE_MS} min
                </span>
                {/* Phones keep the zone word (the non-color encoding) and drop the
                    bars so block names stay whole at 320px. */}
                <span className="w-14 shrink-0 font-data text-xs uppercase tracking-wide text-text-secondary sm:hidden">
                  {INTENSITY_LABEL[block.intensity]}
                </span>
                <span className="hidden w-20 shrink-0 sm:inline-flex">
                  <IntensityReadout intensity={block.intensity} />
                </span>
              </li>
            ))}
          </ol>
        )}

        {failure !== null && (
          <p
            role="alert"
            ref={focusFailure}
            tabIndex={-1}
            className="rounded-control font-ui text-sm text-state-danger [overflow-wrap:anywhere] rf-focus-ring"
          >
            {failure.trim() || 'Could not create the class.'}
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <button
            type="submit"
            aria-disabled={busy}
            className="min-h-11 rounded-control sm:rounded-pill rf-btn-primary px-4 font-ui text-sm font-semibold text-text-on-accent aria-disabled:opacity-40 motion-reduce:transition-none"
          >
            {busy ? 'Creating…' : emptyFirst ? 'Create empty class' : 'Create class'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setFailure(null);
              setMode(emptyFirst ? 'scaffold' : 'empty');
            }}
            className="min-h-11 rounded-control sm:rounded-pill px-3 font-ui text-sm text-text-tertiary hover:text-text-secondary disabled:opacity-40 rf-focus-ring"
          >
            {emptyFirst ? 'Use a teaching plan instead' : 'Start empty instead'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
