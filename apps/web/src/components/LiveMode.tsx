/**
 * M3 live mode — the cue prompter + player the instructor runs a class against,
 * consuming the hardened run-payload (one fetch). A preflight screen resolves
 * every track to a connected provider before start; the class then runs
 * hands-free with official provider-authorized playback (D19,
 * ritmofit_dev_plan/provider-playback-implementation.md) — or prompter-only via
 * "Run without music", the pre-playback behavior.
 *
 * A single position store drives cues, countdowns, and the timeline. During
 * songs, official provider transport owns position. Only deliberate silence
 * gaps and explicit prompter-only runs accumulate host time. Preparation or
 * unverified playback holds teaching position. Playback failure is
 * a serious recoverable alert (retry / handoff / continue without music), never
 * a silent skip; handoff links live only inside that recovery surface. Two
 * views: Cue-by-Cue (one big current cue + what's next) and Full List (the
 * whole timeline). Intensity is redundantly encoded (color + label + filled
 * bars) per the accessibility rules — never color alone.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import type {
  MusicConnectionView,
  RunPayload,
  RunPayloadTrackEntry,
  Intensity,
  SegmentType,
  Provider,
} from '@ritmofit/shared';
import { useSpotifyActivation } from '../lib/use-spotify-activation.js';
import { SpotifyActivationAction } from './SpotifyActivationAction.js';
import { useProviderConnect } from '../lib/use-provider-connect.js';
import type { MusicKitInstance } from '../lib/musickit.js';
import { ProviderConnectAction } from './ProviderConnectAction.js';
import { listConnections } from '../lib/api.js';
import { errMessage } from '../lib/errors.js';
import { preflightPayload } from '../lib/playback/coordinator.js';
import { RuntimePlaybackCoordinator, type CoordinatorStatus } from '../lib/playback/runtime.js';
import { LivenessObserver, publishLivenessInspector } from '../lib/playback/liveness.js';
import { LIVE_PLAYBACK_ADAPTERS, PLAYBACK_ADAPTER_PROVIDERS } from '../lib/playback/registry.js';
import { PROVIDER_ORDER, providerHandoffHref, providerLabel } from '../lib/providers.js';
import { useWakeLock, type WakeLockStatus } from '../lib/use-wake-lock.js';
import { useOnline } from '../lib/use-online.js';
import { useVirtualClock, type ClockStore } from '../lib/use-virtual-clock.js';
import { playbackTimingEnabled, timingLine } from '../lib/playback/start-timing.js';
import { useLiveKeys } from '../lib/live-keys.js';
import { ConnectionsDialog } from './ConnectionsDialog.js';
import { ClassPulse } from './ClassPulse.js';
import { IntensityReadout } from './IntensityReadout.js';
import { LivePreflight } from './LivePreflight.js';
import { LiveTimeline } from './LiveTimeline.js';
import { SEGMENT_META, SegmentIcon } from './SegmentBand.js';
import { StatusLabel } from './SharedState.js';
import {
  CUE_INTENSITY_LABEL,
  formatCueDurationLabel,
  formatCueHoldCountdown,
} from '../lib/cue-list.js';

type View = 'cue' | 'list';

function fmt(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** A cue or move flattened onto the class-absolute timeline. */
export interface TimelineEvent {
  atMs: number; // absolute ms from class start
  kind: 'cue' | 'move';
  text: string;
  color: string | null;
  intensity: Intensity | null;
  beat: number | null;
  bar: number | null;
}

export interface ChoreographyQueueItem {
  event: TimelineEvent;
  state: 'current' | 'upcoming';
  /**
   * Upcoming rows: time until the row starts. Current row: time until the next row
   * starts (the hero Next countdown), or until the track ends when nothing follows.
   */
  untilMs: number | null;
  /** Zero-based track position when the row belongs to a later track, else null. */
  laterTrackIndex: number | null;
}

/** The first later track that carries choreography, so a track's last cue still has a next. */
export interface FollowingTrackEvents {
  index: number;
  events: TimelineEvent[];
  trackEndMs: number | null;
}

/** Stable empty reference so a track-less / pre-roll frame doesn't churn memos. */
const NO_EVENTS: TimelineEvent[] = [];

// In a flex column, auto margins share spare space and resolve to zero on
// overflow, keeping the first child at the reachable start of the scrollport.
const CENTER_WHEN_FITS = '[&>:first-child]:mt-auto [&>:last-child]:mb-auto';

/**
 * A column this wide or narrower is the phone column the teaching layout rejects.
 * Side by side is two equal columns from 1024px up (Cue-by-Cue padding 32px, gap
 * 24px), so 1024, 1280, and 1440 stay wider than this. 390 stacks.
 */
export const TEACHING_PHONE_WIDTH_PX = 430;
export const TEACHING_SIDE_BY_SIDE_MIN_PX = 1024;

/** Upcoming-column width at `viewportPx`, or null when the three regions stack. */
export function teachingUpcomingColumnPx(viewportPx: number): number | null {
  if (viewportPx < TEACHING_SIDE_BY_SIDE_MIN_PX) return null;
  return (viewportPx - 32 * 2 - 24) / 2;
}

/**
 * Glanceable hold. The cap stays larger than Track left (1.5rem), the Next-cue
 * gap (2.25rem), and the beat count (1.75rem). On a narrow teaching column the
 * size follows the card (`cqi`) so the seconds unit stays inside 320–390px.
 * Timing text is unchanged.
 */
export const TEACHING_COUNTDOWN_FONT_REM = 6.5;
/** Floor so the hold remains a larger clock than the next-cue gap (2.25rem). */
export const TEACHING_COUNTDOWN_MIN_REM = 2.75;
/** Share of the countdown's own content box. 18cqi fits `14.8s` inside 256px. */
export const TEACHING_COUNTDOWN_CQI = 18;

/**
 * Content width of the focal countdown at `viewportPx`: page padding, the
 * side-by-side split from 1024px, then the focal card padding.
 */
export function teachingCountdownContentPx(viewportPx: number): number {
  const sideBySide = viewportPx >= TEACHING_SIDE_BY_SIDE_MIN_PX;
  const pagePad = viewportPx >= 1024 ? 32 : viewportPx >= 640 ? 24 : 16;
  const cardPad = viewportPx >= 640 ? 32 : 16;
  const gap = sideBySide ? 24 : 0;
  const columns = sideBySide ? 2 : 1;
  return (viewportPx - pagePad * 2 - gap) / columns - cardPad * 2;
}

export function teachingCountdownFont(): string {
  return `clamp(${TEACHING_COUNTDOWN_MIN_REM}rem, ${TEACHING_COUNTDOWN_CQI}cqi, ${TEACHING_COUNTDOWN_FONT_REM}rem)`;
}
/** Next-cue gap. It stays a different clock from the hold. */
export const TEACHING_NEXT_GAP_FONT_REM = 2.25;
/** Beat count stays on the cue, under the hold countdown. */
export const TEACHING_BEAT_FONT_REM = 1.75;
export const TEACHING_TRACK_LEFT_FONT_REM = 1.5;

type TeachingCue = RunPayloadTrackEntry['cues'][number];

export interface TeachingHold {
  cue: TeachingCue;
  /** Milliseconds after the cue anchor. May run past `durationMs` once the hold ends. */
  intoMs: number;
  /** Time left in `durationMs`, floored at 0. Null when the hold length is unset. */
  remainingMs: number | null;
  /** Playhead along the `durationMs` scale, 0 at the anchor and 1 at the end. */
  fill: number | null;
}

/**
 * The last cue on this track whose anchor the playhead has reached. A later
 * anchor wins when an earlier hold runs past it. Position is not the hero key.
 */
export function teachingHoldAt(
  cues: readonly TeachingCue[],
  trackElapsedMs: number,
): TeachingHold | null {
  let cue: TeachingCue | null = null;
  for (const candidate of cues) {
    if (candidate.anchorMs > trackElapsedMs) continue;
    if (
      cue == null ||
      candidate.anchorMs > cue.anchorMs ||
      (candidate.anchorMs === cue.anchorMs && candidate.position >= cue.position)
    ) {
      cue = candidate;
    }
  }
  if (!cue) return null;
  const intoMs = trackElapsedMs - cue.anchorMs;
  if (cue.durationMs == null) return { cue, intoMs, remainingMs: null, fill: null };
  return {
    cue,
    intoMs,
    remainingMs: Math.max(0, cue.durationMs - intoMs),
    fill: Math.min(1, Math.max(0, intoMs / cue.durationMs)),
  };
}

/** Cues on this track whose anchors are still ahead, in teaching order. */
export function upcomingTeachingCues(
  cues: readonly TeachingCue[],
  trackElapsedMs: number,
): TeachingCue[] {
  return cues
    .filter((cue) => cue.anchorMs > trackElapsedMs)
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.anchorMs - b.anchorMs);
}

/**
 * Provider handoff links — recovery-surface only (plan: "not a primary or
 * casual fallback"). Rendered inside the playback-failure alert for rare
 * browser/session issues (stale provider auth, SDK load failure), never on the
 * normal prompter surfaces.
 */
function ProviderHandoffLinks({ entry }: { entry: RunPayloadTrackEntry }) {
  const refs = PROVIDER_ORDER.flatMap((provider) => {
    const ref = entry.providerRefs.find((candidate) => candidate.provider === provider);
    const href = providerHandoffHref(provider, ref?.providerUri ?? null);
    return href ? [{ provider, href }] : [];
  });
  if (refs.length === 0) return null;
  const trackTitle = entry.track.title?.trim();

  return (
    <nav
      className="flex flex-wrap gap-2"
      aria-label={`Open ${entry.track.title} in a music provider`}
    >
      {refs.map(({ provider, href }) => {
        const label = `Open in ${providerLabel(provider)}`;
        return (
          <a
            key={provider}
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label={trackTitle ? `${label} — ${trackTitle}` : undefined}
            className="inline-flex min-h-11 items-center rounded-control sm:rounded-pill border border-interactive px-4 py-2 font-ui text-sm font-semibold text-interactive transition-colors hover:bg-interactive/10 rf-focus-ring"
          >
            {label}
          </a>
        );
      })}
    </nav>
  );
}

/**
 * Index of the live track for a class-absolute time: the last track whose start
 * offset has been reached, or `0` before the first track's offset. Returns `-1`
 * only for an empty class. A primitive index (not a fresh object) so frame-rate
 * memos that depend on "which track" don't invalidate while the index is stable.
 */
export function trackIndexAt(payload: RunPayload, elapsedMs: number): number {
  if (payload.tracks.length === 0) return -1;
  let current = 0;
  payload.tracks.forEach((t, i) => {
    if ((t.startOffsetMs ?? 0) <= elapsedMs) current = i;
  });
  return current;
}

/**
 * Index of the last event at or before `t` (or `-1`), via binary search over the
 * `atMs`-sorted list. With ties it returns the last of the equal run, matching the
 * prior backward linear scan. The next event is simply the following index.
 */
export function lastAtOrBefore(events: TimelineEvent[], t: number): number {
  let lo = 0;
  let hi = events.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid]!.atMs <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * The glanceable run-of-show window for the active track. Every time is a countdown
 * derived from authored anchors: no second duration truth is persisted in the payload.
 */
export function choreographyQueueAt(
  events: TimelineEvent[],
  elapsedMs: number,
  trackEndMs: number | null,
  limit = 4,
  following: FollowingTrackEvents | null = null,
): ChoreographyQueueItem[] {
  if (limit <= 0) return [];
  const rows = [
    ...events.map((event) => ({ event, laterTrackIndex: null })),
    ...(following?.events ?? []).map((event) => ({ event, laterTrackIndex: following!.index })),
  ];
  if (rows.length === 0) return [];
  const currentIndex = lastAtOrBefore(events, elapsedMs);
  const firstIndex = Math.max(0, currentIndex);
  return rows.slice(firstIndex, firstIndex + limit).map(({ event, laterTrackIndex }, offset) => {
    const isCurrent = firstIndex + offset === currentIndex;
    // The current row ends where the next row starts, even across the lead-in into
    // the next track, so it always matches the hero Next countdown.
    const untilAtMs = isCurrent
      ? (rows[firstIndex + offset + 1]?.event.atMs ?? trackEndMs)
      : event.atMs;
    return {
      event,
      state: isCurrent ? 'current' : 'upcoming',
      untilMs: untilAtMs == null ? null : Math.max(0, untilAtMs - elapsedMs),
      laterTrackIndex,
    };
  });
}

/** The first track after `liveIndex` with any cue or move, or null at the end of the class. */
export function followingTrackEvents(
  payload: RunPayload,
  eventsByTrack: TimelineEvent[][],
  liveIndex: number,
): FollowingTrackEvents | null {
  if (liveIndex < 0) return null;
  for (let index = liveIndex + 1; index < payload.tracks.length; index++) {
    const events = eventsByTrack[index]!;
    if (events.length === 0) continue;
    const entry = payload.tracks[index]!;
    const durationMs = entry.track.durationMs;
    return {
      index,
      events,
      trackEndMs: durationMs == null ? null : (entry.startOffsetMs ?? 0) + durationMs,
    };
  }
  return null;
}

/**
 * Name the next song once only the final choreography anchor remains. With zero
 * or one action, use the last fifth of the track’s known playback duration.
 */
export function nextSongTitle(
  payload: RunPayload,
  events: TimelineEvent[],
  liveIndex: number,
  elapsedMs: number,
): string | null {
  if (liveIndex < 0) return null;
  const nextEntry = payload.tracks[liveIndex + 1];
  if (!nextEntry) return null;
  if (events.length <= 1) {
    const entry = payload.tracks[liveIndex]!;
    const duration = entry.track.durationMs;
    if (duration == null || duration <= 0) return null;
    const trackElapsedMs = elapsedMs - (entry.startOffsetMs ?? 0);
    return trackElapsedMs >= duration * 0.8 ? nextEntry.track.title : null;
  }
  const next = events[lastAtOrBefore(events, elapsedMs) + 1];
  const last = events[events.length - 1]!;
  return !next || next.atMs === last.atMs ? nextEntry.track.title : null;
}

/** All cues + moves of a track as class-absolute events, time-ordered. */
function eventsFor(entry: RunPayloadTrackEntry): TimelineEvent[] {
  const base = entry.startOffsetMs ?? 0;
  const cues: TimelineEvent[] = entry.cues.map((c) => ({
    atMs: base + c.anchorMs,
    kind: 'cue',
    text: c.text,
    color: c.color,
    intensity: null,
    beat: c.beat,
    bar: c.bar,
  }));
  const moves: TimelineEvent[] = entry.moves.map((m) => ({
    atMs: base + m.anchorMs,
    kind: 'move',
    text: m.name,
    color: null,
    intensity: m.intensity,
    beat: m.beat,
    bar: m.bar,
  }));
  return [...cues, ...moves].sort((a, b) => a.atMs - b.atMs);
}

/** Existing authored bar/beat truth, formatted without inventing a missing count. */
export function eventCount(event: TimelineEvent | null): string | null {
  if (!event || event.beat == null) return null;
  return event.bar == null ? String(event.beat) : `${event.bar}.${event.beat}`;
}

function sentence(text: string): string {
  return /[.!?]$/.test(text.trim()) ? text : `${text}.`;
}

/** The active section + the one after it, for the live energy-arc indicator. */
export interface LiveSection {
  type: SegmentType;
  /** The next section ahead (null when the current one runs to the class end). */
  next: { type: SegmentType; inMs: number } | null;
}

/**
 * The section band active at a class-absolute time: the last section whose start
 * has been reached, or `null` before the first section (a leading gap with no
 * band) or when the class has no sections. Defensively sorts by `startOffsetMs`
 * so an unordered payload still resolves correctly.
 */
export function liveSectionAt(
  sections: RunPayload['sections'],
  elapsedMs: number,
): LiveSection | null {
  if (sections.length === 0) return null;
  const sorted = [...sections].sort((a, b) => a.startOffsetMs - b.startOffsetMs);
  let idx = -1;
  sorted.forEach((s, i) => {
    if (s.startOffsetMs <= elapsedMs) idx = i;
  });
  if (idx < 0) return null; // before the first section
  const upcoming = sorted[idx + 1];
  return {
    type: sorted[idx]!.type,
    next: upcoming ? { type: upcoming.type, inMs: upcoming.startOffsetMs - elapsedMs } : null,
  };
}

/**
 * The compact live energy-arc indicator: a slim, full-width band under the header
 * naming the current section (icon + tint + label, never color alone) and, when a
 * later section is ahead, a muted countdown to it. View-independent (shows in both
 * Cue-by-Cue and Full List) so the instructor always knows where they are in the
 * arc. Static — no motion to gate under reduced-motion.
 */
function LiveSectionBar({ section }: { section: LiveSection }) {
  const meta = SEGMENT_META[section.type];
  // Accessible name comes from real text in reading order (sr-only framing + the
  // visible label/countdown), not a container `aria-label` — a name-replacing label
  // on this text-bearing element would mask the countdown from AT. Matches the
  // IntensityReadout pattern: icon decorative (aria-hidden), text carries meaning.
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-b border-interactive/15 px-6 py-2 [@media(max-height:480px)]:px-2 [@media(max-height:480px)]:py-0">
      <span className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          style={{ color: meta.tint }}
          className="[@media(max-height:480px)]:hidden"
        >
          <SegmentIcon type={section.type} />
        </span>
        <span className="truncate font-ui text-sm font-semibold text-text-secondary [@media(max-height:480px)]:text-xs">
          <span className="sr-only">Current section: </span>
          {meta.label}
        </span>
      </span>
      {section.next && (
        <span className="shrink-0 font-data text-xs text-text-tertiary">
          <span className="sr-only">Next: </span>
          {SEGMENT_META[section.next.type].label} in {fmt(section.next.inMs)}
        </span>
      )}
    </div>
  );
}

/** Presentation delay before a post-playback handover gap mounts recovery. */
const WAITING_PANEL_GRACE_MS = 2_000;

/**
 * Debug timing only (`?playback-timing=1`): one Live line, a no-op when timing
 * is off. Lines carry state names and positions only, never titles or ids.
 * RF-185 logs the timeline release decision; RF-186 logs the coordinator
 * status sequence and each Pause/Play activation, so a device run shows
 * which path put Live in Paused.
 */
function liveTimingLog(step: string, detail: () => string): void {
  if (!playbackTimingEnabled()) return;
  timingLine('[ritmo live]', step, detail());
}

/** How the primary transport button was activated, for the timing log (RF-186). */
function describeActivation(e: ReactMouseEvent<HTMLButtonElement>): string {
  const native = e.nativeEvent as MouseEvent & { pointerType?: string };
  // A missing pointerType says nothing about the input (a touch can arrive as
  // a plain MouseEvent click), so it is logged as unknown, never as mouse.
  const pointer = native.pointerType || (e.detail === 0 ? 'keyboard-or-programmatic' : 'unknown');
  const trusted = native.isTrusted ? 'trusted' : 'untrusted';
  return `click pointer=${pointer} ${trusted} x=${Math.round(e.clientX)} y=${Math.round(e.clientY)}`;
}

export function LiveMode({
  payload,
  onExit,
  beforeConnectionRedirect,
  connectionResult,
  onConnectionResultDismissed,
}: {
  payload: RunPayload;
  onExit: () => void;
  beforeConnectionRedirect?: (provider: Provider) => void;
  connectionResult?: { connected?: string; error?: string } | null;
  onConnectionResultDismissed?: () => void;
}) {
  // Two clock tiers (`lib/use-virtual-clock.ts`, SPC-18): `elapsedMs` is
  // throttled (~200ms) and drives everything below; `clockStore` is the raw,
  // frame-rate position handed to the timeline so it can subscribe directly
  // without forcing this whole subtree to re-render every animation frame. The
  // individual clock.* functions are destructured (not accessed as `clock.foo`)
  // so their stable identities can sit in effect/callback dependency arrays
  // without the wrapping object's own identity — which changes every render —
  // causing spurious re-subscriptions.
  const {
    elapsedMs,
    store: clockStore,
    tick: clockTick,
    syncPosition: clockSyncPosition,
    startSegment: clockStartSegment,
    endSegment: clockEndSegment,
    seek: clockSeek,
    previewSeek: clockPreviewSeek,
  } = useVirtualClock(payload.class.totalDurationMs);
  const [playing, setPlaying] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [view, setView] = useState<View>('cue');
  // Preflight gates class start (plan: "preflight every track before class
  // start"). An empty class has nothing to preflight — straight to the prompter.
  const [phase, setPhase] = useState<'preflight' | 'live'>(
    payload.tracks.length === 0 ? 'live' : 'preflight',
  );
  const [connections, setConnections] = useState<MusicConnectionView[] | null>(null);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);
  const [connectionsOpen, setConnectionsOpen] = useState(!!connectionResult);
  // Connection truth can change inside the recovery dialog. Re-enter the unknown
  // state for every refresh so preflight fails closed, and accept only the newest
  // completion so a late request cannot restore stale playback readiness.
  const connectionsRequestId = useRef(0);
  const [playback, setPlayback] = useState<CoordinatorStatus>({ kind: 'idle' });
  // Presentation-level recovery state survives a transport pause. The coordinator
  // truth can move from error -> paused, but the instructor still needs the cause
  // and recovery actions until playback succeeds or music is deliberately dismissed.
  const [playbackFailure, setPlaybackFailure] = useState<string | null>(null);
  // Null = prompter-only (no music started, or the instructor bailed out of a
  // playback failure). The coordinator is imperative on purpose: the rAF clock
  // drives it, and React state only mirrors its status for display.
  const coordinatorRef = useRef<RuntimePlaybackCoordinator | null>(null);
  // Keep entry controls visible while revealing teaching or urgent recovery.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const primaryButtonRef = useRef<HTMLButtonElement>(null);
  const teachingRef = useRef<HTMLDivElement>(null);
  const recoveryRef = useRef<HTMLElement>(null);
  const liveShellRef = useRef<HTMLDivElement>(null);
  const liveHeaderRef = useRef<HTMLDivElement>(null);
  const transportRef = useRef<HTMLDivElement>(null);
  const previousConnectionsOpen = useRef(connectionsOpen);
  const previousView = useRef(view);
  const restoreGuidanceFocus = useCallback(() => {
    const button = primaryButtonRef.current;
    if (button?.isConnected) button.focus({ preventScroll: true });
  }, []);

  const refreshConnections = useCallback(async () => {
    const requestId = ++connectionsRequestId.current;
    setConnections(null);
    setConnectionsError(null);
    try {
      const rows = await listConnections();
      if (requestId !== connectionsRequestId.current) return;
      setConnections(rows);
    } catch (e) {
      if (requestId !== connectionsRequestId.current) return;
      setConnectionsError(errMessage(e, 'the request failed.'));
    }
  }, []);
  useEffect(() => {
    void refreshConnections();
    return () => {
      // Prevent both success and failure writes after unmount (and invalidate the
      // first request during React Strict Mode's setup/cleanup replay).
      connectionsRequestId.current += 1;
    };
  }, [refreshConnections]);
  // Release the provider SDK/widget when the instructor exits Live Mode.
  useEffect(
    () => () => {
      coordinatorRef.current?.destroy();
    },
    [],
  );

  // Focus management for the full-screen takeover. LiveMode replaces the dashboard
  // (Dashboard unmounts behind it), so the control that opened it — and the preflight
  // Start/Run button the instructor activates — are gone, and focus would otherwise
  // fall to <body>. Nothing renders behind, so this is focus *placement*, not a trap:
  // land the instructor somewhere named on entry, then on their next control the
  // moment the class goes live. Follow-up, intentionally out of scope here (parent's
  // job): Dashboard's onExit/setLive(null) should restore focus to the control that
  // opened Live Mode.

  // On entry, focus the class-title heading so keyboard/SR users land on a named
  // element rather than <body>. Gated on the mount-time phase so the empty-class path
  // (which starts in 'live') never fires this and races the transport effect below.
  // Mount-only: the initial phase is read once at entry; the 'live' transition is
  // owned by the effect below, keyed on phase.
  useEffect(() => {
    if (phase === 'preflight') headingRef.current?.focus();
  }, []);

  const hasPlaybackFailure = playbackFailure != null;

  // Static preflight against the providers the player can actually drive.
  const preflight = useMemo(
    () =>
      connections
        ? preflightPayload(payload, connections, {
            now: Date.now(),
            availableProviders: PLAYBACK_ADAPTER_PROVIDERS,
          })
        : null,
    [connections, payload],
  );

  const requiresApple = !!preflight?.tracks.some(
    (track) => track.selection.status === 'playable' && track.selection.provider === 'apple_music',
  );
  const appleBrowser = useRef<MusicKitInstance | null>(null);
  const [appleAuthorized, setAppleAuthorized] = useState(false);
  const browserConnect = useProviderConnect({
    onPrepared: (instance) => {
      appleBrowser.current = instance;
      setAppleAuthorized(instance.isAuthorized);
      return instance.isAuthorized;
    },
    onConnected: async () => {
      setAppleAuthorized(appleBrowser.current?.isAuthorized === true);
      await refreshConnections();
    },
  });
  const requiresSpotify = !!preflight?.tracks.some(
    (track) => track.selection.status === 'playable' && track.selection.provider === 'spotify',
  );
  const spotifyActivation = useSpotifyActivation();
  const browserAuthorizationReady =
    (!requiresApple || appleAuthorized) && (!requiresSpotify || spotifyActivation.isReady());

  // Virtual time is reserved for prompter-only runs and deliberate gaps. See
  // `use-virtual-clock.ts` for the throttled-display / raw-store split (SPC-18).
  useEffect(() => {
    if (!playing || (coordinatorRef.current && playback.kind !== 'silence')) return;
    clockStartSegment();
    let raf = 0;
    const loop = () => {
      // A finger on the timeline holds the clock (RF-188): no host-time tick,
      // which would clamp the preview to the gap's end or run it on under a
      // held tap. The strip's watchdog can end the hold early (round 4).
      if (clockHeldRef.current) {
        raf = requestAnimationFrame(loop);
        return;
      }
      const capped = clockTick(
        playback.kind === 'silence' ? playback.untilMs : payload.class.totalDurationMs,
      );
      // Only intentional gaps use host time in music mode. Cap at the next
      // song's boundary so asynchronous preparation cannot advance teaching.
      // While a finger is down (even after the watchdog let the clock run),
      // the coordinator is not ticked: entering the track under the finger
      // would start the provider, and the release seek would start it again.
      // The release is the one provider entry (RF-188 round 4 review).
      if (!scrubbingRef.current) void coordinatorRef.current?.tick(capped);
      if (capped >= payload.class.totalDurationMs) {
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      clockEndSegment();
      cancelAnimationFrame(raf);
    };
    // clockStartSegment/clockTick/clockEndSegment are stable for a given
    // totalDurationMs (see use-virtual-clock.ts), so this only re-subscribes on
    // an actual play/pause or duration change, exactly as before.
  }, [
    playing,
    playback.kind,
    playback.kind === 'silence' ? playback.untilMs : null,
    payload.class.totalDurationMs,
    clockStartSegment,
    clockTick,
    clockEndSegment,
  ]);

  // Keep the studio screen awake while the class is running, and surface whether
  // it's actually holding so the instructor isn't guessing (the transport chip).
  const wakeStatus = useWakeLock(
    hasStarted && (playing || (!!coordinatorRef.current && playback.kind === 'error')),
  );

  /** Whether music is stopped on a failure. Then timeline strip input (taps,
   * drags, arrow keys) moves only the clock and never reaches the provider,
   * while a deliberate recovery resumes music: Next, Previous, Skip track and
   * a Full List row jump (jumpTo), and Retry (RF-185). */
  const inPlaybackError = useCallback(
    () => coordinatorRef.current?.getStatus().kind === 'error',
    [],
  );

  // RF-188: a finger on the timeline strip is two signals (round 4).
  // - Finger down (`scrubbing`), until the gesture really ends: the quiet
  //   "Seeking…" rail, the waiting panel kept quiet, and its reveal deferred.
  // - Clock held (`clockHeldRef`): the frame loop does not tick and provider
  //   position reports do not pull the clock back under the finger. The
  //   strip's no-event watchdog can end this early, so a lost release cannot
  //   stop the class clock.
  // The provider itself is left alone either way: one seek on release.
  const scrubbingRef = useRef(false);
  const [scrubbing, setScrubbing] = useState(false);
  const onScrubChange = useCallback((active: boolean) => {
    scrubbingRef.current = active;
    setScrubbing(active);
  }, []);
  const clockHeldRef = useRef(false);
  const onClockHoldChange = useCallback(
    (held: boolean) => {
      clockHeldRef.current = held;
      // The frame loop skipped its ticks while held. Bank the position the
      // hold left (as a pause does) and restart host time from now, so the
      // clock neither jumps ahead nor rewinds when it runs again.
      if (!held) {
        clockEndSegment();
        clockStartSegment();
      }
    },
    [clockEndSegment, clockStartSegment],
  );
  const syncPositionUnlessHeld = useCallback(
    (ms: number) => {
      if (!clockHeldRef.current) clockSyncPosition(ms);
    },
    [clockSyncPosition],
  );

  /** The one provider seek: arrow keys, a timeline release and the base of
   * jumpTo. Rebases the clock (both tiers) and re-cues provider playback at
   * the new position (a no-op while paused: the next resume enters at the
   * clock position anyway). In a playback error it moves the clock only, and
   * Retry resumes from there (RF-185). */
  const seek = useCallback(
    (ms: number) => {
      const clamped = clockSeek(ms);
      if (inPlaybackError()) {
        liveTimingLog('seek-held', () => `ms=${clamped} (playback error)`);
        return;
      }
      liveTimingLog('seek-sent', () => `ms=${clamped}`);
      void coordinatorRef.current?.seek(clamped);
    },
    [clockSeek, inPlaybackError],
  );

  /** Drag preview: moves only the raw clock tier (no LiveMode re-render) and
   * never the provider. Music keeps playing where it was until release, so a
   * drag cannot restart the provider adapter or raise "Waiting for music"
   * while the finger moves (RF-188; it used to send a throttled seek every
   * 200 ms, SPC-16). */
  const seekPreview = useCallback((ms: number) => void clockPreviewSeek(ms), [clockPreviewSeek]);

  /** Timeline pointer release or cancel at the gesture's final position: one
   * seek per gesture, so one tap starts one provider adapter (RF-108, RF-185). */
  const seekRelease = seek;

  /** Start hands-free: build the coordinator and begin playback at 0 (a user gesture). */
  const buildCoordinator = () => {
    // Observation only — it records what the provider reports and never acts on
    // it, so it cannot interrupt a class that is playing fine. Built per run so
    // each class gets its own buffer, and published for inspection afterwards
    // via `__rfLiveness.summary()`. See `lib/playback/liveness.ts`.
    const liveness = new LivenessObserver();
    publishLivenessInspector(liveness);
    const coordinator = new RuntimePlaybackCoordinator(payload, connections ?? [], {
      now: Date.now(),
      adapters: LIVE_PLAYBACK_ADAPTERS,
      availableProviders: PLAYBACK_ADAPTER_PROVIDERS,
      liveness,
      onPosition: syncPositionUnlessHeld,
      onStatus: (next) => {
        // Debug timing only (RF-186): the status sequence Live reacts to.
        liveTimingLog('status', () => next.kind);
        setPlayback(next);
        if (next.kind === 'error') {
          setPlaybackFailure(errMessage(next.error.message));
          setPlaying(false);
          clockSeek(clockStore.getSnapshot());
        }
        if (['paused', 'ended', 'idle', 'silence'].includes(next.kind))
          clockSeek(clockStore.getSnapshot());
        if (next.kind === 'ended') setPlaying(false);
        if (next.kind === 'playing') setPlaybackFailure(null);
      },
    });
    return coordinator;
  };

  const startClass = () => {
    if (!preflight?.ok) return;
    if (requiresApple && !appleBrowser.current?.isAuthorized) {
      setAppleAuthorized(false);
      return;
    }
    if (requiresSpotify && !spotifyActivation.isReady()) return;
    browserConnect.cancel();
    const coordinator = buildCoordinator();
    coordinatorRef.current = coordinator;
    setPhase('live');
    setHasStarted(true);
    setPlaying(true);
    void coordinator.start(0);
  };

  const togglePlay = (source: () => string = () => 'button') => {
    const next = !playing;
    const coordinator = coordinatorRef.current;
    // Debug timing only (RF-186): which activation paused or resumed, and how.
    liveTimingLog(
      next ? 'toggle-play' : 'toggle-pause',
      () => `${source()} status=${coordinator?.getStatus().kind ?? 'none'}`,
    );
    if (inPlaybackError()) {
      retryPlayback();
      return;
    }
    if (coordinator) {
      if (next) void coordinator.resume(clockStore.getSnapshot());
      else void coordinator.pause();
    }
    if (next) setHasStarted(true);
    setPlaying(next);
  };

  /** Retry from a playback failure: re-enter the segment at the clock position. */
  const retryPlayback = () => {
    setHasStarted(true);
    if (!playing) setPlaying(true);
    const held = clockStore.getSnapshot();
    coordinatorRef.current?.destroy();
    const coordinator = buildCoordinator();
    coordinatorRef.current = coordinator;
    setPlaybackFailure(null);
    void coordinator.resume(held);
  };

  /** A deliberate jump to a track: Next, Previous, Skip track and a Full List
   * row. In a playback error it is an explicit recovery like Retry, so it
   * resumes music at the new position: one resume. Otherwise it is one
   * discrete seek. Only the timeline strip (taps, drags, arrow keys)
   * moves the clock alone in an error (RF-185). */
  const jumpTo = (ms: number) => {
    const coordinator = coordinatorRef.current;
    if (!coordinator || !inPlaybackError()) {
      seek(ms);
      return;
    }
    const clamped = clockSeek(ms);
    setPlaying(true);
    void coordinator.resume(clamped);
  };

  /** Abandon playback but keep the class running (prompter + timers stay live). */
  const continueWithoutMusic = () => {
    coordinatorRef.current?.destroy();
    coordinatorRef.current = null;
    setPlayback({ kind: 'idle' });
    setPlaybackFailure(null);
    setHasStarted(true);
    setPlaying(true);
  };

  // Flatten + sort each track's cues/moves once per payload, not on every animation
  // frame. The frame-rate clock only changes *which* index we read, never these arrays.
  const eventsByTrack = useMemo(() => payload.tracks.map(eventsFor), [payload]);
  const liveIndex = useMemo(() => trackIndexAt(payload, elapsedMs), [payload, elapsedMs]);
  const live = useMemo(
    () => (liveIndex >= 0 ? { entry: payload.tracks[liveIndex]!, index: liveIndex } : null),
    [payload, liveIndex],
  );
  const events = liveIndex >= 0 ? eventsByTrack[liveIndex]! : NO_EVENTS;
  const following = useMemo(
    () => followingTrackEvents(payload, eventsByTrack, liveIndex),
    [payload, eventsByTrack, liveIndex],
  );
  // One binary search over the stable, pre-sorted array yields both current and next.
  // After the live track's last action, next is the first action of a later track.
  const { currentEvent, nextEvent } = useMemo(() => {
    const i = lastAtOrBefore(events, elapsedMs);
    return {
      currentEvent: i >= 0 ? events[i]! : null,
      nextEvent: i + 1 < events.length ? events[i + 1]! : (following?.events[0] ?? null),
    };
  }, [events, elapsedMs, following]);

  // A track with no entered duration occupies zero timeline width, so a per-track
  // countdown would read a misleading 0:00. Track whether we have a real window.
  const trackDurationMs = live ? live.entry.track.durationMs : null;
  const liveStartMs = live ? (live.entry.startOffsetMs ?? 0) : 0;
  const trackEndMs = liveStartMs + (trackDurationMs ?? 0);

  // Free-mode gaps: we're in silence either before the live track starts (leading
  // gap) or after it ends with a later track still ahead. trackIndexAt returns the
  // surrounding track in both cases, so derive the gap from its window.
  const nextEntry =
    liveIndex >= 0 && liveIndex + 1 < payload.tracks.length ? payload.tracks[liveIndex + 1] : null;
  const nextStartMs = nextEntry ? (nextEntry.startOffsetMs ?? 0) : null;
  const beforeLive = live != null && elapsedMs < liveStartMs;
  const afterLive = live != null && trackDurationMs != null && elapsedMs >= trackEndMs;
  const inGap = beforeLive || (afterLive && nextStartMs != null && elapsedMs < nextStartMs);
  const gap = inGap
    ? {
        untilMs: beforeLive ? liveStartMs : (nextStartMs ?? 0),
        nextTitle: beforeLive
          ? (live?.entry.track.title ?? null)
          : (nextEntry?.track.title ?? null),
      }
    : null;

  // Screen-reader announcement of the focal state. Built from stable values (cue
  // text, gap, end) — never the per-frame countdown — so it speaks once per change
  // rather than continuously. The live region below re-announces only when this
  // string actually changes.
  const section = useMemo(
    () => liveSectionAt(payload.sections, elapsedMs),
    [payload.sections, elapsedMs],
  );

  const ended = payload.class.totalDurationMs > 0 && elapsedMs >= payload.class.totalDurationMs;
  // Cue-by-Cue speaks the teaching cue, not a placed move that shares the timeline.
  const teachingHold =
    view === 'cue' && live && !gap
      ? teachingHoldAt(live.entry.cues, elapsedMs - (live.entry.startOffsetMs ?? 0))
      : null;
  let announcement = '';
  if (payload.tracks.length === 0) {
    announcement = '';
  } else if (ended) {
    announcement = "That's the class — great ride.";
  } else if (gap) {
    announcement = gap.nextTitle ? `Silence. Next track: ${gap.nextTitle}.` : 'Silence.';
  } else if (view === 'cue' && teachingHold) {
    announcement = `Cue: ${sentence(teachingHold.cue.text)}`;
  } else if (view === 'cue' && live) {
    announcement = `Track ${live.index + 1}: ${live.entry.track.title}.`;
  } else if (currentEvent) {
    announcement = `${currentEvent.kind === 'move' ? 'Move' : 'Cue'}: ${sentence(currentEvent.text)}`;
  } else if (live) {
    announcement = `Track ${live.index + 1}: ${live.entry.track.title}.`;
  }

  // Section/energy-arc transitions get their own *polite* region, separate from
  // the assertive cue stream above: a Climb→Sprint change is context, not a cue,
  // and must never interrupt the cue the instructor is acting on. The text is
  // derived only from the section type, so the DOM string changes solely at a
  // boundary — which is exactly when a live region re-announces. On-change only,
  // no per-frame churn. (The visible LiveSectionBar is not itself a live region.)
  const sectionAnnouncement = section ? `${SEGMENT_META[section.type].label} section.` : '';

  // Identity of the focal announcement — advances once per cue/track/gap/end change,
  // never per frame. It mirrors the `announcement` branches above but discriminates a
  // cue by its class-absolute time (`atMs`), not its text: two consecutive cues that
  // read verbatim the same ("Push!" → "Push!") share the same string yet have distinct
  // atMs, so the key still advances. That's what drives the ping-pong below to
  // re-announce a repeated cue. Per-frame elapsedMs never enters the key, so the
  // on-change-only discipline holds — no announcing on unrelated re-renders.
  const announcementKey =
    payload.tracks.length === 0
      ? ''
      : ended
        ? 'ended'
        : gap
          ? `gap:${gap.nextTitle ?? ''}`
          : view === 'cue' && teachingHold
            ? `teach:${liveIndex}:${teachingHold.cue.id}`
            : view === 'cue' && live
              ? `teach-track:${live.index}`
              : currentEvent
                ? `cue:${liveIndex}:${currentEvent.kind}:${currentEvent.atMs}`
                : live
                  ? `track:${live.index}`
                  : '';

  // Assertive live-region ping-pong. An aria-live region only re-announces when its
  // text content *changes*, so a single region stays silent when a cue repeats
  // verbatim. Instead we keep two persistent assertive regions and, on each identity
  // change, write the cue into the toggled slot while clearing the other: the target
  // goes '' → text, a real mutation the screen reader always speaks, even when the
  // words are identical. (This is the react-aria LiveAnnouncer technique; it relies on
  // the cleared region being silent, which mainstream SRs are for empty content.)
  const [announced, setAnnounced] = useState<{ text: string; slot: 0 | 1 }>({
    text: '',
    slot: 0,
  });
  useEffect(() => {
    // At-rest / empty class: nothing to say. Early-return keeps both slots empty and
    // silent rather than announcing a blank string.
    if (!announcement) return;
    setAnnounced((prev) => ({ text: announcement, slot: prev.slot === 0 ? 1 : 0 }));
    // Keyed on identity, not text: the effect fires once per focal change (including a
    // repeated-text cue), never per animation frame. `announcement` is read fresh here —
    // it changes in lockstep with the key, so the closure is never stale.
  }, [announcementKey]);

  const musicBlocked =
    !!coordinatorRef.current &&
    hasStarted &&
    ['idle', 'preparing', 'awaiting_authorization', 'buffering', 'error'].includes(playback.kind);
  const teachingPlaying = playing && !musicBlocked;
  const previousMusicBlocked = useRef(musicBlocked);
  // Confirmed playback makes the next gap a handover. enter() reports idle while
  // the previous adapter stops, then preparing and buffering until progress.
  // A failure clears the confirmation so retry still presents waiting immediately.
  const confirmedPlayingRef = useRef(false);
  if (playback.kind === 'playing') confirmedPlayingRef.current = true;
  if (playbackFailure != null) confirmedPlayingRef.current = false;
  const suppressWaitingPanel =
    musicBlocked &&
    playbackFailure == null &&
    (playback.kind === 'idle' || playback.kind === 'preparing' || playback.kind === 'buffering') &&
    confirmedPlayingRef.current;
  const waitingPanelDeadlineRef = useRef<number | null>(null);
  if (!suppressWaitingPanel) waitingPanelDeadlineRef.current = null;
  else if (waitingPanelDeadlineRef.current == null) {
    waitingPanelDeadlineRef.current = Date.now() + WAITING_PANEL_GRACE_MS;
  }
  // Re-render when the grace elapses so the deadline is compared again.
  const [waitingPanelNow, setWaitingPanelNow] = useState<number | null>(null);
  useEffect(() => {
    if (!suppressWaitingPanel) {
      setWaitingPanelNow(null);
      return;
    }
    const deadline = waitingPanelDeadlineRef.current;
    if (deadline == null) return;
    const timer = setTimeout(
      () => setWaitingPanelNow(deadline),
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [suppressWaitingPanel]);
  const waitingPanelHeld =
    suppressWaitingPanel &&
    waitingPanelDeadlineRef.current != null &&
    (waitingPanelNow == null || waitingPanelNow < waitingPanelDeadlineRef.current);
  const showRecoveryPanel = (musicBlocked || hasPlaybackFailure) && !waitingPanelHeld;
  // A finger on the timeline quiets "Waiting for music": the drag sends nothing
  // to the provider, and the release decides. The panel stays mounted and keeps
  // its space, so nothing reflows under the finger and the reveal effect (which
  // scrolls and focuses on a newly shown panel) never sees a gesture. A real
  // failure still shows (RF-188).
  const recoveryQuiet = scrubbing && !hasPlaybackFailure;
  // Account for actual chrome height, including wrapped status and section text.
  // In Full List the pinned recovery panel is chrome too: including its measured
  // height in scroll-padding keeps browser focus scrolling and scrollIntoView
  // from placing a row behind it.
  useLayoutEffect(() => {
    const shell = liveShellRef.current;
    const header = liveHeaderRef.current;
    const transport = transportRef.current;
    if (!shell || !header || !transport) return;
    const measure = () => {
      shell.style.setProperty('--live-top-height', `${header.offsetHeight}px`);
      shell.style.setProperty('--live-bottom-height', `${transport.offsetHeight}px`);
      shell.style.setProperty(
        '--live-recovery-height',
        view === 'list' && showRecoveryPanel
          ? `${recoveryRef.current?.offsetHeight ?? 0}px`
          : '0px',
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(transport);
    if (recoveryRef.current) observer.observe(recoveryRef.current);
    return () => observer.disconnect();
  }, [phase, showRecoveryPanel, view]);

  /**
   * Reveal recovery or teaching. Cue-by-Cue scrolls the revealed surface to the
   * top; Full List preserves its position and pins recovery while the shell's
   * measured scroll padding and each target's row-padding inset keep focused or
   * programmatically revealed rows fully below it.
   */
  const reveal = (needsRecovery: boolean, viewChanged: boolean) => {
    // The shell is the one scrollport, so scrolling the panel or the teaching
    // region to its start also takes a scrolled Full List back to row 1. In
    // Full List the panel pins under the header instead (see its className),
    // and the list stays where the instructor left it (RF-211).
    if (view !== 'list' || viewChanged) {
      const target = needsRecovery ? recoveryRef.current : teachingRef.current;
      target?.scrollIntoView?.({ block: 'start' });
    }
    // Switching views reveals their content while the selected tab retains focus.
    if (viewChanged) return;
    if (needsRecovery) {
      recoveryRef.current?.focus({ preventScroll: true });
    } else {
      primaryButtonRef.current?.focus({ preventScroll: true });
    }
  };
  /** A reveal held back while a finger was on the timeline (RF-188 round 3). */
  const deferredRevealRef = useRef<{ viewChanged: boolean } | null>(null);
  // Reveal entry and newly blocked playback, not every status update. Dialog
  // cleanup owns trigger restoration; only place focus if that trigger is gone.
  useEffect(() => {
    // Any newer state supersedes a reveal a gesture deferred: if music
    // recovered under the finger, release must not scroll or move focus.
    deferredRevealRef.current = null;
    const dialogWasOpen = previousConnectionsOpen.current;
    const becameReady = previousMusicBlocked.current && !musicBlocked;
    previousMusicBlocked.current = musicBlocked;
    const viewChanged = previousView.current !== view;
    previousView.current = view;
    previousConnectionsOpen.current = connectionsOpen;
    if (phase !== 'live' || connectionsOpen) return;
    // Handover grace keeps the teaching hold without mounting or focusing recovery.
    if (musicBlocked && !showRecoveryPanel) return;
    const needsRecovery = showRecoveryPanel;
    if (
      (dialogWasOpen || (becameReady && !needsRecovery)) &&
      document.activeElement !== document.body &&
      liveShellRef.current?.contains(document.activeElement)
    ) {
      return;
    }
    // Never scroll or move focus under a finger on the timeline: the release
    // runs the reveal once instead (RF-188 round 3).
    if (scrubbingRef.current) {
      deferredRevealRef.current = { viewChanged };
      return;
    }
    reveal(needsRecovery, viewChanged);
  }, [phase, musicBlocked, hasPlaybackFailure, connectionsOpen, view, showRecoveryPanel]);
  // The reveal a gesture deferred, run once on release against the state then.
  useEffect(() => {
    const deferred = deferredRevealRef.current;
    if (scrubbing || !deferred) return;
    deferredRevealRef.current = null;
    if (phase !== 'live' || connectionsOpen) return;
    if (musicBlocked && !showRecoveryPanel) return;
    reveal(showRecoveryPanel, deferred.viewChanged);
  }, [scrubbing, phase, connectionsOpen, musicBlocked, showRecoveryPanel]);
  const runState = ended
    ? 'Class complete'
    : musicBlocked
      ? 'Teaching paused · waiting for music'
      : teachingPlaying
        ? 'Now teaching'
        : !hasStarted
          ? 'Ready'
          : 'Paused';

  const previousTrack = () => {
    if (liveIndex <= 0) return;
    jumpTo(payload.tracks[liveIndex - 1]?.startOffsetMs ?? 0);
  };
  const nextTrack = () => {
    if (liveIndex < 0 || liveIndex >= payload.tracks.length - 1) return;
    jumpTo(payload.tracks[liveIndex + 1]?.startOffsetMs ?? 0);
  };
  // The preflight has no transport, so only Exit's key works there.
  useLiveKeys(
    phase === 'preflight'
      ? { exit: onExit }
      : {
          toggle: () => togglePlay(() => 'key'),
          previous: previousTrack,
          next: nextTrack,
          exit: onExit,
        },
  );

  // Live runs on bg-live (ink-950, darker than bg-base) for maximum AAA contrast
  // in a dim studio — and stays dark in both themes (02/04-layout).
  if (phase === 'preflight') {
    return (
      // The shell is the scrollport. A fixed flex column with a min-h-0 body
      // collapses that body to clientHeight 0 when a wrapped title makes the
      // header taller than the viewport, and a zero-height box cannot scroll.
      // The column grows with its content instead, so Start and Run without
      // music stay reachable. Exit stays in the header; the full title stays
      // in the heading.
      <div className="fixed inset-0 z-50 overflow-y-auto bg-bg-live">
        <div className="flex min-h-full flex-col">
          <header className="flex shrink-0 items-center justify-between bg-bg-raised/40 px-4 py-3 sm:px-6">
            {/* Scripted focus target on entry (tabIndex -1, not keyboard-reachable);
              outline suppressed so a mouse entry never shows a stray ring. */}
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="min-w-0 break-words font-display text-lg font-semibold text-text-primary focus:outline-none"
            >
              {payload.class.title}
            </h1>
            <button
              className="min-h-11 rounded-control sm:rounded-pill border border-interactive px-4 py-2 font-ui text-sm text-interactive rf-focus-ring"
              onClick={onExit}
            >
              Exit
            </button>
          </header>
          <div className={`flex flex-1 flex-col ${CENTER_WHEN_FITS}`}>
            <LivePreflight
              preflight={preflight}
              connectionsError={connectionsError}
              onRetryConnections={() => void refreshConnections()}
              onManageConnections={() => {
                browserConnect.cancel();
                setConnectionsOpen(true);
              }}
              onStart={startClass}
              browserAuthorizationReady={browserAuthorizationReady}
              authorizationLead={
                requiresApple && requiresSpotify
                  ? 'Check Apple Music and Spotify to start'
                  : requiresApple
                    ? 'Check Apple Music to start'
                    : requiresSpotify
                      ? 'Check Spotify to start'
                      : undefined
              }
              browserAuthorization={
                <>
                  {requiresSpotify && <SpotifyActivationAction flow={spotifyActivation} />}
                  {requiresApple ? (
                    <div className="flex flex-col gap-2">
                      <p className="font-ui text-sm text-text-secondary" role="status">
                        {appleAuthorized
                          ? 'Apple Music authorized in this browser. Playback availability is still unverified.'
                          : 'Apple Music needs a browser authorization check before Start. This check does not play music.'}
                      </p>
                      <ProviderConnectAction
                        provider="apple_music"
                        label={
                          appleAuthorized
                            ? 'Recheck Apple Music authorization'
                            : 'Check Apple Music authorization'
                        }
                        flow={browserConnect}
                      />
                    </div>
                  ) : null}
                </>
              }
              onRunWithoutMusic={() => {
                browserConnect.cancel();
                spotifyActivation.cancel();
                setPhase('live');
              }}
            />
          </div>
        </div>
        {connectionsOpen && (
          <ConnectionsDialog
            beforeRedirect={beforeConnectionRedirect}
            oauthResult={connectionResult}
            onClose={() => {
              setConnectionsOpen(false);
              onConnectionResultDismissed?.();
            }}
            onConnectionsChanged={() => void refreshConnections()}
          />
        )}
      </div>
    );
  }

  return (
    // The shell is the scrollport. A fixed flex column with a min-h-0 teaching
    // slot collapses that slot to clientHeight 0 when 200% zoom (600×304 CSS
    // pixels) makes the header and transport taller than the viewport, and a
    // zero-height box cannot scroll. The column grows with its content instead,
    // so teaching stays reachable. The compact dock follows either view without
    // forcing instructors through every Full List row to pause or change tracks.
    <div
      ref={liveShellRef}
      className="fixed inset-0 z-50 overflow-y-auto bg-bg-live scroll-pt-[calc(var(--live-top-height,0px)+var(--live-recovery-height,0px))] scroll-pb-[var(--live-bottom-height,0px)]"
    >
      <div className="flex min-h-full flex-col">
        {/* The advancing cue, spoken for screen readers — the prompter's core function.
          Visually hidden; the Cue-by-Cue card carries the same content on screen. Two
          assertive regions ping-pong (see `announced` above): the cue is written to one
          and the other cleared, so a verbatim-repeated cue still re-announces (a single
          region would stay unchanged and stay silent). Only one slot holds text at a
          time; the empty one is silent. */}
        <p className="sr-only" aria-live="assertive" aria-atomic="true">
          {announced.slot === 0 ? announced.text : ''}
        </p>
        <p className="sr-only" aria-live="assertive" aria-atomic="true">
          {announced.slot === 1 ? announced.text : ''}
        </p>
        {/* Section/energy-arc transitions, announced politely so they don't cut off
          the cue above. The visible band (LiveSectionBar) carries this on screen. */}
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {sectionAnnouncement}
        </p>
        <div ref={liveHeaderRef} className="sticky top-0 z-20 shrink-0 bg-bg-live">
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-interactive/20 px-4 py-3 sm:px-6 [@media(max-height:800px)_and_(max-width:639px)]:py-2 [@media(max-height:480px)]:px-2 [@media(max-height:480px)]:py-0.5">
            <div className="min-w-0 [@media(max-height:800px)_and_(max-width:639px)]:sr-only [@media(max-height:480px)]:sr-only">
              <p className="rf-eyebrow font-semibold text-text-tertiary">
                {runState}
                {live ? ` · Track ${live.index + 1} of ${payload.tracks.length}` : ''}
              </p>
              <h1 className="break-words font-display text-lg font-semibold text-text-primary">
                {payload.class.title}
              </h1>
              <p className="font-data text-xs text-text-tertiary">
                {fmt(elapsedMs)} / {fmt(payload.class.totalDurationMs)}
              </p>
            </div>
            <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end [@media(max-height:480px)_and_(max-width:390px)]:gap-1">
              <ViewToggle view={view} setView={setView} />
              {/* The full metadata remains available to AT; short screens retain
                  its timecode and completion state visually in the control bar. */}
              <p
                aria-hidden="true"
                className="hidden shrink-0 text-center font-data text-caption leading-tight text-text-tertiary [@media(max-height:800px)_and_(max-width:639px)]:block [@media(max-height:480px)]:block"
              >
                <span className="block [@media(min-width:480px)]:inline">{fmt(elapsedMs)}</span>
                <span className="block [@media(min-width:480px)]:inline">
                  {' / '}
                  {fmt(payload.class.totalDurationMs)}
                </span>
                {ended && <span className="block font-semibold text-text-primary">Complete</span>}
              </p>
              <button
                className="min-h-11 shrink-0 rounded-control border border-interactive px-3 py-2 font-ui text-sm text-interactive rf-focus-ring sm:rounded-pill"
                onClick={onExit}
              >
                End Class
              </button>
            </div>
          </header>

          {section && <LiveSectionBar section={section} />}
        </div>

        {showRecoveryPanel && (
          <section
            ref={recoveryRef}
            tabIndex={-1}
            aria-label="Playback recovery"
            role={playbackFailure ? 'alert' : 'status'}
            data-quiet={recoveryQuiet || undefined}
            className={`${recoveryQuiet ? 'invisible ' : ''}${view === 'list' ? 'sticky top-[var(--live-top-height,0px)] z-10 [@media(max-height:480px)]:max-h-[min(40dvh,calc(100dvh-var(--live-top-height,0px)-var(--live-bottom-height,0px)))] [@media(max-height:480px)]:overflow-y-auto ' : '[@media(max-height:480px)]:max-h-[calc(100dvh-var(--live-top-height,0px)-var(--live-bottom-height,0px))] [@media(max-height:480px)]:overflow-y-auto '}flex shrink-0 flex-col ${CENTER_WHEN_FITS} border-t border-state-caution/30 bg-bg-raised px-4 py-3 rf-focus-ring sm:px-6 [@media(max-height:480px)]:px-2 [@media(max-height:480px)]:py-2 [&>*]:shrink-0`}
          >
            <h2 className="font-ui text-sm font-semibold text-text-primary">
              {playbackFailure ? 'Playback stopped' : 'Waiting for music'}
            </h2>
            <p className="mt-1 font-ui text-xs text-text-secondary">
              {playbackFailure ??
                (playback.kind === 'awaiting_authorization'
                  ? 'Complete the provider authorization to continue.'
                  : 'Provider playback has not confirmed progress.')}
            </p>
            <p className="mt-1 font-ui text-xs text-state-caution">Teaching position is held.</p>
            {requiresSpotify && playbackFailure && !spotifyActivation.isReady() && (
              <SpotifyActivationAction flow={spotifyActivation} recovery />
            )}
            <div className="mt-2 grid grid-cols-2 gap-1 sm:flex sm:flex-wrap [@media(max-height:480px)]:mt-1 [@media(max-height:480px)_and_(min-width:480px)]:grid-cols-4">
              {playbackFailure && (
                <button
                  type="button"
                  onClick={retryPlayback}
                  className="min-h-11 rounded-control sm:rounded-pill border border-interactive/40 px-2 font-ui text-xs text-interactive rf-focus-ring"
                >
                  Retry playback
                </button>
              )}
              <button
                type="button"
                onClick={continueWithoutMusic}
                className="min-h-11 rounded-control sm:rounded-pill border border-interactive/40 px-2 font-ui text-xs text-interactive rf-focus-ring"
              >
                Continue without music
              </button>
              <button
                type="button"
                onClick={() => setConnectionsOpen(true)}
                className="min-h-11 rounded-control sm:rounded-pill px-2 font-ui text-xs text-interactive rf-focus-ring"
              >
                Manage music connection
              </button>
              {liveIndex >= 0 && liveIndex < payload.tracks.length - 1 && (
                <button
                  type="button"
                  onClick={() => jumpTo(payload.tracks[liveIndex + 1]!.startOffsetMs ?? 0)}
                  className="min-h-11 rounded-control sm:rounded-pill px-2 font-ui text-xs text-interactive rf-focus-ring"
                >
                  Skip track
                </button>
              )}
            </div>
            {playbackFailure &&
              live &&
              live.entry.providerRefs.some((ref) =>
                providerHandoffHref(ref.provider, ref.providerUri),
              ) && (
                <details className="mt-1">
                  <summary className="min-h-11 cursor-pointer rounded-control py-3 font-ui text-xs text-text-secondary rf-focus-ring">
                    Open in music app
                  </summary>
                  <ProviderHandoffLinks entry={live.entry} />
                </details>
              )}
          </section>
        )}
        <div ref={teachingRef} data-live-region="teaching" className="flex flex-1 flex-col">
          {view === 'cue' ? (
            <CueByCue
              payload={payload}
              live={live}
              currentEvent={currentEvent}
              nextEvent={nextEvent}
              events={events}
              following={following}
              elapsedMs={elapsedMs}
              trackEndMs={trackEndMs}
              trackHasDuration={trackDurationMs != null}
              classTotalMs={payload.class.totalDurationMs}
              playing={teachingPlaying}
              holding={musicBlocked || !!playbackFailure}
              hasStarted={hasStarted}
              gap={gap}
              onGuidanceFocusLost={restoreGuidanceFocus}
            />
          ) : (
            <FullList
              payload={payload}
              eventsByTrack={eventsByTrack}
              liveIndex={liveIndex}
              elapsedMs={elapsedMs}
              compactHeading={showRecoveryPanel}
              onSeek={jumpTo}
            />
          )}
        </div>
        <Transport
          playing={playing}
          musicBlocked={musicBlocked}
          hasPlaybackFailure={hasPlaybackFailure}
          transportRef={transportRef}
          onToggle={togglePlay}
          onReset={() => {
            setPlaying(false);
            setHasStarted(false);
            coordinatorRef.current?.destroy();
            if (coordinatorRef.current) coordinatorRef.current = buildCoordinator();
            setPlayback({ kind: 'paused' });
            setPlaybackFailure(null);
            clockSeek(0);
          }}
          liveIndex={liveIndex}
          onPreviousTrack={previousTrack}
          onNextTrack={nextTrack}
          payload={payload}
          clock={clockStore}
          onSeekPreview={seekPreview}
          onSeekCommit={seek}
          onSeekRelease={seekRelease}
          scrubbing={
            scrubbing &&
            playback.kind !== 'idle' &&
            playback.kind !== 'paused' &&
            playback.kind !== 'ended' &&
            coordinatorRef.current != null
          }
          onScrubChange={onScrubChange}
          onClockHoldChange={onClockHoldChange}
          onShowAllTracks={() => setView('list')}
          playback={coordinatorRef.current ? playback : null}
          wakeStatus={wakeStatus}
          primaryButtonRef={primaryButtonRef}
        />
        {connectionsOpen && (
          <ConnectionsDialog
            beforeRedirect={beforeConnectionRedirect}
            oauthResult={connectionResult}
            onClose={() => {
              setConnectionsOpen(false);
              onConnectionResultDismissed?.();
            }}
            onConnectionsChanged={() => void refreshConnections()}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The player rail chip: an always-explicit statement of what the music is
 * doing (glyph + label, never color alone). `status` is null in prompter-only
 * mode, which is itself stated — silence must be legible as a choice, not a
 * mystery, to an instructor mid-class.
 */
function PlaybackRail({
  status,
  seeking = false,
}: {
  status: CoordinatorStatus | null;
  /** A finger is on the timeline strip: one quiet state until release (RF-188). */
  seeking?: boolean;
}) {
  let text: string;
  // A failure keeps its own wording even under a finger.
  if (seeking && status?.kind !== 'error') {
    text = 'Seeking…';
  } else if (status == null) {
    text = 'Music off';
  } else {
    switch (status.kind) {
      case 'preparing':
        text = `Preparing ${providerLabel(status.provider)}…`;
        break;
      case 'awaiting_authorization':
        text = `Waiting for ${providerLabel(status.provider)} authorization…`;
        break;
      case 'buffering':
        text = `Waiting for ${providerLabel(status.provider)} playback…`;
        break;
      case 'playing':
        text = providerLabel(status.provider);
        break;
      case 'silence':
        text = 'Silence';
        break;
      case 'paused':
        text = 'Paused';
        break;
      case 'ended':
        text = 'Last song done';
        break;
      case 'error':
        text = 'Playback error';
        break;
      default:
        text = 'Music ready';
    }
  }
  const isError = status?.kind === 'error';
  const isWaiting = !seeking && status?.kind === 'awaiting_authorization';
  return (
    <p
      className={`flex min-w-0 items-center gap-1.5 font-data text-xs ${
        isError ? 'font-semibold text-state-danger' : 'text-text-tertiary'
      }`}
    >
      <span aria-hidden>{isError ? '⚠' : isWaiting ? '⏳' : '♪'}</span>
      <span className="sr-only">Playback: </span>
      <span className="min-w-0 truncate">{text}</span>
    </p>
  );
}

/**
 * Whether the screen is being kept awake — a glyph + label chip (never color
 * alone, 05/07) beside the player rail, so the instructor knows the studio
 * display won't dim mid-class. A polite live region announces the state, and a
 * transition to caution, once per change. Hidden at rest (`idle`): the wake lock
 * is only promised while the class runs, so there's nothing to state when
 * paused. Static — no motion to gate under reduced-motion.
 */
function WakeRail({ status }: { status: WakeLockStatus }) {
  if (status === 'idle') return null;
  const awake = status === 'awake';
  return (
    <p
      role="status"
      className={`flex min-w-0 items-center gap-1.5 font-data text-xs ${
        awake ? 'text-text-tertiary' : 'text-state-caution'
      }`}
    >
      <span aria-hidden>{awake ? '◉' : '⊘'}</span>
      <span className="sr-only">Display: </span>
      <span className="min-w-0 truncate">{awake ? 'Screen awake' : 'Screen may dim'}</span>
    </p>
  );
}

/**
 * A quiet glyph + label beside the music and screen chips while the browser has
 * no network. The class clock is local, so teaching continues; this only tells
 * the instructor why provider music or a later save may fail.
 */
function OfflineRail() {
  const online = useOnline();
  if (online) return null;
  return (
    <p
      role="status"
      className="flex min-w-0 items-center gap-1.5 font-data text-xs text-state-caution"
    >
      <span aria-hidden>⊘</span>
      <span className="sr-only">Network: </span>
      <span className="min-w-0 truncate">Offline</span>
    </p>
  );
}

const VIEW_TABS = ['cue', 'list'] as const;

function ViewToggle({ view, setView }: { view: View; setView: (v: View) => void }) {
  const tabRefs = useRef<Partial<Record<View, HTMLButtonElement | null>>>({});
  // Manual tabs: arrows and Home/End move focus only. Enter and Space select.
  // The selected tab stays the single Tab stop, so Tab still leaves the group.
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: View) => {
    const index = VIEW_TABS.indexOf(current);
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % VIEW_TABS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + VIEW_TABS.length) % VIEW_TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = VIEW_TABS.length - 1;
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setView(current);
      return;
    } else return;
    event.preventDefault();
    const nextView = VIEW_TABS[next];
    if (nextView !== undefined) tabRefs.current[nextView]?.focus();
  };

  return (
    <div
      className="flex rounded-pill border border-interactive/30 p-0.5 [@media(max-height:480px)]:p-0"
      role="tablist"
      aria-label="Prompter view"
      aria-orientation="horizontal"
    >
      {VIEW_TABS.map((v) => (
        <button
          key={v}
          ref={(node) => {
            tabRefs.current[v] = node;
          }}
          type="button"
          role="tab"
          aria-selected={view === v}
          tabIndex={view === v ? 0 : -1}
          onClick={() => setView(v)}
          onKeyDown={(event) => onKeyDown(event, v)}
          className={`min-h-11 rounded-pill px-3 py-2 font-ui text-sm rf-focus-ring ${
            view === v ? 'bg-interactive text-text-on-accent' : 'text-text-secondary'
          }`}
        >
          {v === 'cue' ? 'Cue-by-Cue' : 'Full List'}
        </button>
      ))}
    </div>
  );
}

/**
 * The focal card's vitals footer: current effort + a prominent tempo numeral.
 * The cue stays Live's visual hero (OD-02 / SPC-17); BPM is glanceable but
 * subordinate — not the 88px `data-hero` "screenshot" the older type scale
 * described. Pairing tempo with the cue makes the class's energy state one
 * object rather than a card buried in a side rail. The BPM readout still
 * carries the one on-beat pulse the rhythm system allows (10 §1–2) — a single
 * heartbeat while playing, needing a BPM to time the beat and removed under
 * reduced motion by CSS, so the cue stays steady. A missing tempo is stated on
 * the caution channel with its glyph (audit P0 #3; rhythm-system §1a), at caption
 * size so an absence never becomes the focal point (principle 3).
 */
function FocalVitals({ entry, playing }: { entry: RunPayloadTrackEntry; playing: boolean }) {
  const pulse = playing && entry.displayBpm != null;
  return (
    <div className="relative mt-4 flex shrink-0 flex-wrap items-end justify-between gap-x-6 gap-y-3 border-t border-interactive/10 pt-3 sm:mt-6 sm:pt-4 [@media(max-height:800px)_and_(max-width:639px)]:gap-x-2 [@media(max-height:800px)_and_(max-width:639px)]:gap-y-2">
      <div className="flex flex-col gap-1.5">
        <span className="rf-eyebrow text-text-tertiary">Effort</span>
        <IntensityReadout intensity={entry.intensity} />
      </div>
      {entry.displayBpm != null ? (
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2 [@media(max-height:800px)_and_(max-width:639px)]:gap-x-2">
          {/* Tempo stays subordinate to the actionable cue/count under pressure. */}
          <p
            className={`flex items-baseline ${pulse ? 'rf-beat-pulse' : ''}`}
            style={pulse ? ({ '--rf-bpm': entry.displayBpm } as CSSProperties) : undefined}
          >
            <span className="font-data text-2xl font-semibold text-text-secondary sm:text-3xl">
              {entry.displayBpm}
            </span>
            <span className="ml-2 font-data text-sm uppercase tracking-wide text-text-tertiary">
              BPM
            </span>
          </p>
          {entry.displayRpm != null && (
            <p className="flex items-baseline gap-1.5">
              <span className="font-data text-2xl font-semibold text-text-secondary">
                {entry.displayRpm}
              </span>
              <span className="font-data text-xs uppercase text-text-tertiary">RPM</span>
            </p>
          )}
          {entry.holdCount != null && (
            <p className="flex items-baseline gap-1.5">
              <span className="font-data text-2xl font-semibold text-text-secondary">
                {entry.holdCount}
              </span>
              <span className="font-data text-xs uppercase text-text-tertiary">
                {entry.holdCount === 1 ? 'Hold' : 'Holds'}
              </span>
            </p>
          )}
        </div>
      ) : (
        <p className="flex items-center gap-1.5 font-ui text-xs text-state-caution">
          <span aria-hidden>⊘</span>
          No BPM set
        </p>
      )}
    </div>
  );
}

function CueByCue({
  payload,
  live,
  currentEvent,
  nextEvent,
  events,
  following,
  elapsedMs,
  trackEndMs,
  trackHasDuration,
  classTotalMs,
  playing,
  holding,
  hasStarted,
  gap,
  onGuidanceFocusLost,
}: {
  payload: RunPayload;
  live: { entry: RunPayloadTrackEntry; index: number } | null;
  currentEvent: TimelineEvent | null;
  nextEvent: TimelineEvent | null;
  events: TimelineEvent[];
  following: FollowingTrackEvents | null;
  elapsedMs: number;
  trackEndMs: number;
  trackHasDuration: boolean;
  classTotalMs: number;
  playing: boolean;
  holding: boolean;
  hasStarted: boolean;
  /** Free-mode silence between tracks: a countdown to the next track. */
  gap: { untilMs: number; nextTitle: string | null } | null;
  onGuidanceFocusLost: () => void;
}) {
  if (!live) {
    return (
      <div className="flex min-h-full items-center justify-center p-8">
        <p className="font-ui text-text-tertiary">This class has no tracks yet.</p>
      </div>
    );
  }
  if (gap) {
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-8 p-6 text-center sm:p-10">
        <div className="flex flex-col items-center gap-2">
          <p className="rf-eyebrow text-text-tertiary">Silence</p>
          <p className="font-display text-[clamp(2.25rem,6vw,4.5rem)] font-semibold leading-[0.95] text-text-secondary">
            No track playing
          </p>
        </div>
        <div className="flex w-full max-w-md flex-col gap-3">
          <div className="rounded-card bg-bg-raised p-5 shadow-card">
            <p className="rf-eyebrow text-text-tertiary">Next track</p>
            <div className="mt-2 flex items-baseline justify-between gap-3">
              <p className="min-w-0 break-words font-display text-lg font-semibold text-text-primary">
                {gap.nextTitle ?? '—'}
              </p>
              <span
                className="shrink-0 font-data text-3xl text-interactive"
                aria-label="Time to next track"
              >
                {fmt(gap.untilMs - elapsedMs)}
              </span>
            </div>
          </div>
          <p className="font-data text-sm text-text-tertiary">
            Class ends in {fmt(classTotalMs - elapsedMs)}
          </p>
        </div>
      </div>
    );
  }
  const { entry } = live;
  const trackElapsedMs = elapsedMs - (entry.startOffsetMs ?? 0);
  const hold = teachingHoldAt(entry.cues, trackElapsedMs);
  const upcoming = upcomingTeachingCues(entry.cues, trackElapsedMs);
  const nextSong = nextSongTitle(payload, events, live.index, elapsedMs);
  // The queue can look past an unchoreographed song. Attribute the cue only when
  // it comes from beyond the immediate next song shown beneath the focal row.
  const laterCueSong =
    following && following.index > live.index + 1 && nextEvent === following.events[0]
      ? payload.tracks[following.index]!.track.title
      : null;
  const nextText = nextEvent ? nextEvent.text : 'End of track';
  const nextLabel = laterCueSong ? `${nextText} · ${laterCueSong}` : nextText;
  // "The drop" (design system 10 §5): the one big motion spend, rationed to All-Out
  // tracks. On each cue advance there, a plasma glow blooms behind the focal cue and
  // the cue text cross-fades in. Reduced motion degrades both to an instant swap (CSS).
  const isAllOut = entry.intensity === 'all_out';
  // At rest before playback begins (a paused mid-class has elapsed > 0) with no cue
  // at this instant: lead with the affirmative ready state + a class-shape mini-map
  // instead of "No cue set" (alive at rest, design system 05 §Live). Once playing —
  // or paused mid-class — the normal cue / no-cue prompter takes over. A placed move
  // never fills this gap.
  const showReadyHero = !hasStarted && elapsedMs === 0 && hold == null;
  const count = hold
    ? eventCount({
        atMs: (entry.startOffsetMs ?? 0) + hold.cue.anchorMs,
        kind: 'cue',
        text: hold.cue.text,
        color: hold.cue.color,
        intensity: null,
        beat: hold.cue.beat,
        bar: hold.cue.bar,
      })
    : null;
  // A cue without a stored hold, effort, or BPM drops that readout instead of
  // printing a placeholder at hero size.
  const countdownLabel =
    hold?.remainingMs == null ? null : formatCueHoldCountdown(hold.remainingMs);
  const effortLabel = hold?.cue.intensity ? CUE_INTENSITY_LABEL[hold.cue.intensity] : null;
  const pulse = Boolean(playing && hold?.cue.bpm != null);
  const countdownFont = teachingCountdownFont();
  const nextGapFont = `${TEACHING_NEXT_GAP_FONT_REM}rem`;
  const beatFont = `${TEACHING_BEAT_FONT_REM}rem`;
  return (
    <div
      data-teaching-layout="cue"
      className="flex min-h-full flex-col gap-4 p-4 sm:p-6 min-[1024px]:grid min-[1024px]:grid-cols-2 min-[1024px]:gap-6 min-[1024px]:p-8 [@media(max-height:480px)]:p-1"
    >
      {/* Hero — the current cue, its hold countdown, and the durationMs bar.
          Side by side with upcoming from 1024px. Stacks under that. */}
      <div
        data-live-region="focal"
        className="relative flex min-h-[42vh] flex-col overflow-hidden rounded-card bg-bg-raised p-4 shadow-card sm:p-8 min-[1024px]:min-h-0 [@media(max-height:480px)]:p-1"
      >
        {/* The drop's plasma bloom — keyed on the cue so it replays per advance. */}
        {isAllOut && hold && (
          <span
            key={hold.cue.text}
            aria-hidden
            className="rf-drop-bloom pointer-events-none absolute inset-0 rounded-card"
          />
        )}
        {/* The cue itself holds the center; the vitals footer pins to the bottom so
            the tempo numeral and the cue read as one state-object. */}
        <div className={`relative flex flex-1 flex-col ${CENTER_WHEN_FITS}`}>
          <p className="rf-eyebrow text-text-tertiary [@media(max-height:480px)]:leading-none">
            {showReadyHero ? 'First action' : 'Current cue'}
          </p>
          {hold ? (
            <>
              <p
                key={hold.cue.id}
                data-teaching="hero-name"
                className={`relative mt-3 line-clamp-2 shrink-0 break-words font-display [@media(max-height:480px)]:mt-1 ${holding ? 'text-2xl sm:text-[clamp(2.75rem,7vw,5.5rem)]' : 'text-[clamp(2.75rem,7vw,5.5rem)]'} font-semibold leading-[0.95] text-text-primary ${
                  isAllOut ? 'rf-drop-in' : ''
                }`}
                style={hold.cue.color ? { color: hold.cue.color } : undefined}
              >
                {hold.cue.text}
              </p>
              {countdownLabel != null && hold.cue.durationMs != null && (
                <>
                  <p
                    data-teaching="countdown"
                    className="relative mt-2 w-full min-w-0 max-w-full whitespace-nowrap font-data font-bold leading-none tracking-[-0.04em] text-text-primary [container-type:inline-size]"
                    data-countdown-size={countdownFont}
                    style={{ fontSize: countdownFont }}
                  >
                    {countdownLabel}
                  </p>
                  <div
                    data-teaching="hold-scale"
                    data-scale-ms={String(hold.cue.durationMs)}
                    className="relative mt-4 h-2 w-full overflow-hidden rounded-pill bg-interactive/15"
                  >
                    {hold.fill != null && (
                      <div
                        data-teaching="hold-playhead"
                        data-filled-ms={String(
                          Math.min(hold.cue.durationMs, Math.max(0, hold.intoMs)),
                        )}
                        className="absolute inset-y-0 left-0 bg-interactive"
                        style={{ width: `${hold.fill * 100}%` }}
                      />
                    )}
                  </div>
                </>
              )}
              {count && (
                <p
                  data-teaching="beat-count"
                  className="relative mt-3 shrink-0 font-data font-bold leading-none tracking-[-0.05em] text-text-primary"
                  style={{ fontSize: beatFont }}
                  aria-label={hold.cue.bar == null ? `Count ${count}` : `Bar and count ${count}`}
                >
                  {count}
                </p>
              )}
              {effortLabel && (
                <p data-teaching="hero-effort" className="relative mt-4 flex items-baseline gap-3">
                  <span className="rf-eyebrow text-text-tertiary">Effort</span>
                  <span className="font-data text-2xl font-semibold text-text-primary">
                    {effortLabel}
                  </span>
                </p>
              )}
              {hold.cue.bpm != null && (
                <p
                  data-teaching="hero-bpm"
                  className={`relative mt-3 flex items-baseline ${pulse ? 'rf-beat-pulse' : ''}`}
                  style={{ '--rf-bpm': String(hold.cue.bpm) } as CSSProperties}
                >
                  <span className="font-data text-3xl font-semibold text-text-secondary">
                    {hold.cue.bpm}
                  </span>
                  <span className="ml-2 font-data text-sm uppercase tracking-wide text-text-tertiary">
                    BPM
                  </span>
                </p>
              )}
            </>
          ) : showReadyHero ? (
            // Live at rest leads with the affirmative ready state, never absence
            // (design system 01 §3, 05 §Live: "'Ready — press play' beats 'No cue set'").
            // The next cue + BPM sit in the rail; the class-shape mini-map shows the arc.
            <>
              <p className="relative mt-3 font-display text-[clamp(2.25rem,5.5vw,4rem)] font-semibold leading-[0.95] text-text-primary">
                Press play to start
              </p>
              <p className="relative mt-4 flex min-w-0 items-baseline gap-2">
                <span aria-hidden className="shrink-0 font-data text-base text-text-tertiary">
                  ♫
                </span>
                <span className="break-words font-display text-[clamp(1.5rem,3.5vw,2.5rem)] font-semibold text-text-primary">
                  {entry.track.title}
                </span>
              </p>
            </>
          ) : (
            // No cue at this moment: never a bare dash. Name the state, then what's
            // playing, so the focal card stays meaningful across a dim room (audit P0
            // #3; prescription §8 "No cue set + current track"). Mirrors the assertive
            // screen-reader announcement, which already falls back to the track.
            <>
              <p className="relative mt-3 font-display text-[clamp(2.25rem,5.5vw,4rem)] font-semibold leading-[0.95] text-text-primary">
                Lead this track
              </p>
              <p className="relative mt-4 flex min-w-0 items-baseline gap-2">
                <span aria-hidden className="shrink-0 font-data text-base text-text-tertiary">
                  ♫
                </span>
                <span className="break-words font-display text-[clamp(1.5rem,3.5vw,2.5rem)] font-semibold text-text-primary">
                  {entry.track.title}
                </span>
              </p>
            </>
          )}
        </div>
        {/* What is coming, in the hero card rather than across the room in the
            rail. The current cue clamps to two lines so a long cue cannot push
            Next below the teaching card at a short viewport; the next-cue name
            wraps instead of truncating. The assertive announcement and Full List
            keep the full string. The flex-1 cue block still centres short cues. */}
        <div className="relative mt-4 flex min-w-0 shrink-0 items-start gap-3 border-t border-interactive/15 pt-3 sm:mt-6 sm:pt-4 [@media(max-height:480px)]:mt-1 [@media(max-height:480px)]:pt-1">
          <p className="shrink-0 rf-eyebrow text-text-tertiary">Next</p>
          <p className="min-w-0 flex-1 break-words font-display text-[clamp(1.25rem,2.5vw,1.875rem)] font-semibold text-text-secondary">
            {nextLabel}
          </p>
          {nextEvent && (
            <span
              className="shrink-0 font-data text-[clamp(1.5rem,3vw,2.25rem)] leading-none text-text-secondary"
              style={{ fontSize: nextGapFont }}
              role="timer"
              aria-label={laterCueSong ? `Time to next cue in ${laterCueSong}` : 'Time to next cue'}
            >
              {fmt(nextEvent.atMs - elapsedMs)}
            </span>
          )}
        </div>
        {nextSong != null && (
          <p
            data-teaching="next-song"
            className="relative mt-2 flex min-w-0 shrink-0 items-baseline gap-2 [@media(max-height:480px)]:mt-0.5"
          >
            <span className="shrink-0 rf-eyebrow text-text-tertiary">
              Next song<span className="sr-only">: </span>
            </span>
            <span className="min-w-0 break-words font-ui text-base font-semibold text-text-secondary [@media(max-height:480px)]:text-sm">
              {nextSong}
            </span>
          </p>
        )}
        {/* Track tempo and zone stay the no-cue footer. A teaching cue carries its
            own BPM and effort, and does not borrow the track readout. */}
        {hold == null && <FocalVitals entry={entry} playing={playing} />}
      </div>

      {upcoming.length > 0 && (
        <div
          data-teaching="upcoming"
          className="flex min-w-0 flex-col gap-3 rounded-card bg-bg-raised p-4 shadow-card sm:p-5 min-[1024px]:min-w-[431px]"
        >
          <p id="live-coming-up-heading" className="rf-eyebrow text-text-tertiary">
            Coming up
          </p>
          <ol
            aria-labelledby="live-coming-up-heading"
            tabIndex={0}
            className="flex min-h-11 flex-1 flex-col gap-3 rounded-control rf-focus-ring"
          >
            {upcoming.map((cue) => {
              const duration = formatCueDurationLabel(cue.durationMs);
              return (
                <li key={cue.id} data-teaching="upcoming-row" className="min-w-0">
                  <p className="truncate font-display text-lg font-semibold text-text-primary">
                    {cue.text}
                  </p>
                  {(cue.bpm != null || duration) && (
                    <p className="mt-1 font-data text-sm text-text-secondary">
                      {cue.bpm != null && <span data-teaching="upcoming-bpm">{cue.bpm}</span>}
                      {cue.bpm != null && duration && (
                        <span className="mx-2 text-text-tertiary" aria-hidden>
                          ·
                        </span>
                      )}
                      {duration && <span data-teaching="upcoming-duration">{duration}</span>}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* Timers, notes, and the gap queue stay under the teaching row. They are
          not the hold countdown. */}
      <div className="flex min-w-0 flex-col gap-3 min-[1024px]:col-span-2 min-[1024px]:gap-4">
        {/* Timers — track + class countdowns, the performance's running clock. */}
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-card bg-bg-raised p-4 shadow-card">
            <p className="rf-eyebrow text-text-tertiary">Track left</p>
            <p
              data-teaching="track-left"
              className="mt-1 font-data text-2xl text-text-primary"
              style={{ fontSize: `${TEACHING_TRACK_LEFT_FONT_REM}rem` }}
            >
              {trackHasDuration ? fmt(trackEndMs - elapsedMs) : '—'}
            </p>
            {!trackHasDuration && (
              <p className="mt-0.5 font-ui text-xs text-text-tertiary">No duration set</p>
            )}
          </div>
          <div className="rounded-card bg-bg-raised p-4 shadow-card">
            <p className="rf-eyebrow text-text-tertiary">Class left</p>
            <p className="mt-1 font-data text-2xl text-text-primary">
              {fmt(classTotalMs - elapsedMs)}
            </p>
          </div>
        </div>

        {(currentEvent || nextEvent) && (
          <FullGuidance
            currentEvent={currentEvent}
            nextEvent={nextEvent}
            nextLabel={nextLabel}
            onFocusLost={onGuidanceFocusLost}
          />
        )}

        {/* Track identity (+ any instructor notes). Provider handoff links left
            this card for the playback-failure recovery surface (D19). */}
        <div className="rounded-card bg-bg-raised p-4 shadow-card sm:p-5">
          <p className="rf-eyebrow text-text-tertiary">Track {live.index + 1}</p>
          <p className="mt-1 break-words font-display text-lg font-semibold text-text-primary">
            {entry.track.title}
          </p>
          <p className="truncate font-ui text-sm text-text-secondary">{entry.track.artist}</p>
          {entry.notes && (
            <div className="mt-3 border-t border-interactive/15 pt-3">
              <p className="rf-eyebrow text-text-tertiary">Notes</p>
              <p className="mt-1 whitespace-pre-wrap break-words font-ui text-sm text-text-secondary">
                {entry.notes}
              </p>
            </div>
          )}
        </div>

        <ClassPulse payload={payload} compact />

        <ChoreographyQueue
          events={events}
          following={following}
          elapsedMs={elapsedMs}
          trackEndMs={trackHasDuration ? trackEndMs : null}
        />

        {/* The rail used to end in a large void below the track card. What belongs
            there is the rest of the run of show — read-only, no seek, so nothing
            here can be fumbled mid-class. Full seeking stays in the run-of-show
            view behind its own control. */}
        <UpNextTracks payload={payload} liveIndex={live.index} />
      </div>
    </div>
  );
}

/**
 * Intent: let an instructor read complete authored instructions without seeking
 * or losing the teaching hero. The existing raised ink surface, quiet shadow,
 * subordinate UI type, data labels, and 4px spacing keep this a supporting control.
 */
function FullGuidance({
  currentEvent,
  nextEvent,
  nextLabel,
  onFocusLost,
}: {
  currentEvent: TimelineEvent | null;
  nextEvent: TimelineEvent | null;
  nextLabel: string;
  onFocusLost: () => void;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(
    () => () => {
      // Inspect focus before removal: after deletion, body focus no longer tells
      // us whether this disclosure or an unrelated control owned it.
      if (detailsRef.current?.contains(document.activeElement)) onFocusLost();
    },
    [onFocusLost],
  );

  return (
    <details ref={detailsRef} className="rounded-card bg-bg-raised shadow-card">
      <summary className="min-h-11 cursor-pointer rounded-control px-4 py-3 font-ui text-sm font-semibold text-text-secondary rf-focus-ring sm:px-5">
        Full guidance
      </summary>
      <div className="flex min-w-0 flex-col gap-4 border-t border-interactive/15 p-4 sm:p-5">
        {currentEvent && (
          <div>
            <p className="rf-eyebrow text-text-tertiary">
              {currentEvent.kind === 'move' ? 'Current move' : 'Current cue'}
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words font-ui text-sm text-text-secondary">
              {currentEvent.text}
            </p>
          </div>
        )}
        <div>
          <p className="rf-eyebrow text-text-tertiary">
            {nextEvent?.kind === 'move' ? 'Next move' : 'Next cue'}
          </p>
          <p className="mt-1 whitespace-pre-wrap break-words font-ui text-sm text-text-secondary">
            {nextLabel}
          </p>
        </div>
      </div>
    </details>
  );
}

/**
 * Intent: give a moving instructor the next few authored actions at one glance
 * without competing with the cue hero. Existing ink/bone/cyan tokens, quiet
 * raised surfaces, Sora/Azeret typography, and the 4px grid keep this a compact
 * performance instrument rather than a second player or an editable list.
 */
function ChoreographyQueue({
  events,
  following,
  elapsedMs,
  trackEndMs,
}: {
  events: TimelineEvent[];
  following: FollowingTrackEvents | null;
  elapsedMs: number;
  trackEndMs: number | null;
}) {
  const queue = choreographyQueueAt(events, elapsedMs, trackEndMs, 4, following);
  if (queue.length === 0) return null;
  const hasCurrent = queue[0]?.state === 'current';

  return (
    <div className="rounded-card bg-bg-raised p-4 shadow-card sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="rf-eyebrow text-text-tertiary">Choreography queue</p>
        <p className="font-data text-caption text-text-tertiary">Current + next</p>
      </div>
      <ol className="mt-3 flex flex-col gap-1" aria-label="Choreography queue">
        {queue.map(({ event, state, untilMs, laterTrackIndex }, index) => {
          const current = state === 'current';
          const upcomingIndex = index - (hasCurrent ? 1 : 0);
          const hasNext = index + 1 < queue.length;
          const timeLabel = !current
            ? 'Time until this starts'
            : hasNext
              ? 'Time until the next cue'
              : 'Time left in this track';
          const timeText =
            untilMs == null
              ? '—'
              : !current
                ? `in ${fmt(untilMs)}`
                : `${fmt(untilMs)} ${hasNext ? 'until next' : 'left'}`;
          return (
            <li
              key={`${event.kind}:${event.atMs}:${index}`}
              aria-current={current ? 'step' : undefined}
              className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-control px-3 py-2 ${
                current ? 'bg-interactive/10' : ''
              }`}
            >
              <span
                className={`font-data text-caption font-semibold uppercase ${
                  current ? 'text-interactive' : 'text-text-tertiary'
                }`}
              >
                {current ? 'Now' : upcomingIndex === 0 ? 'Next' : `+${upcomingIndex + 1}`}
              </span>
              <span className="min-w-0">
                <span className="block truncate font-ui text-sm font-semibold text-text-secondary">
                  {event.text}
                </span>
                <span className="block font-data text-caption uppercase text-text-tertiary">
                  {laterTrackIndex == null
                    ? event.kind
                    : `${event.kind} · Track ${laterTrackIndex + 1}`}
                </span>
              </span>
              <span
                className="shrink-0 font-data text-xs text-text-tertiary"
                aria-label={timeLabel}
              >
                {timeText}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * The tracks after this one, in order. Purely orientation: an instructor who
 * knows what is coming can shape the room for it. Deliberately not interactive —
 * the running surface should not carry a control that changes the class by
 * accident — and it renders nothing at all on the last track rather than
 * printing an empty shelf.
 */
function UpNextTracks({ payload, liveIndex }: { payload: RunPayload; liveIndex: number }) {
  const upcoming = payload.tracks.slice(liveIndex + 1, liveIndex + 4);
  if (upcoming.length === 0) return null;
  const remaining = payload.tracks.length - liveIndex - 1;
  return (
    <div className="rounded-card bg-bg-raised p-4 shadow-card sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <p className="rf-eyebrow text-text-tertiary">Up next</p>
        {remaining > upcoming.length && (
          <p className="font-data text-caption text-text-tertiary">{remaining} tracks left</p>
        )}
      </div>
      <ol className="mt-2 flex flex-col gap-2">
        {upcoming.map((next, offset) => (
          <li key={next.classTrackId} className="flex min-w-0 items-baseline gap-3">
            <span className="shrink-0 font-data text-xs text-text-tertiary">
              {liveIndex + offset + 2}
            </span>
            <span className="min-w-0 flex-1 truncate font-ui text-sm text-text-secondary">
              {next.track.title}
            </span>
            <span className="shrink-0 font-data text-xs text-text-tertiary">
              {next.track.durationMs != null ? fmt(next.track.durationMs) : '—'}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function FullList({
  payload,
  eventsByTrack,
  liveIndex,
  elapsedMs,
  compactHeading,
  onSeek,
}: {
  payload: RunPayload;
  eventsByTrack: TimelineEvent[][];
  liveIndex: number;
  elapsedMs: number;
  compactHeading: boolean;
  onSeek: (ms: number) => void;
}) {
  return (
    <section className="mx-auto w-full max-w-5xl p-4 sm:p-6 [@media(max-height:480px)]:p-2">
      <div
        className={`mb-4 flex flex-wrap items-end justify-between gap-3 ${
          compactHeading ? '[@media(max-height:480px)]:sr-only' : ''
        }`}
      >
        <div>
          <p className="rf-eyebrow text-text-tertiary">Run of show</p>
          <h2 className="mt-1 font-display text-2xl font-semibold text-text-primary">
            {liveIndex >= 0
              ? `Track ${liveIndex + 1} of ${payload.tracks.length}`
              : 'No current track'}
          </h2>
        </div>
        {liveIndex >= 0 && <StatusLabel kind="recovered" label="Current position" />}
      </div>

      <ol className="overflow-hidden rounded-card border border-border-subtle bg-bg-raised">
        {payload.tracks.map((t, i) => {
          const start = t.startOffsetMs ?? 0;
          const isLive = i === liveIndex;
          return (
            <li
              key={t.classTrackId}
              aria-current={isLive ? 'step' : undefined}
              className={`border-b border-border-subtle last:border-b-0 ${
                isLive ? 'border-l-2 border-l-interactive bg-interactive/5' : ''
              }`}
            >
              <div className="grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-4">
                <button
                  className="scroll-mt-3 grid min-h-11 min-w-0 grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-3 rounded-control text-left rf-focus-ring"
                  onClick={() => onSeek(start)}
                >
                  <span className="sr-only">Jump to track {i + 1}: </span>
                  <span className="font-data text-xs text-text-tertiary">{fmt(start)}</span>
                  <span className="flex h-9 w-9 items-center justify-center rounded-control bg-bg-base font-data text-sm text-text-secondary">
                    {i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="break-words font-display font-semibold text-text-primary">
                        {t.track.title}
                      </span>
                      {isLive && (
                        <span className="font-data text-caption font-semibold uppercase text-interactive">
                          ▶ Current
                        </span>
                      )}
                    </span>
                    <span className="block break-words font-ui text-sm text-text-secondary">
                      {t.track.artist}
                    </span>
                  </span>
                </button>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-[5.75rem] sm:justify-end sm:pl-0">
                  <span className="font-data text-xs text-text-tertiary">
                    {t.track.durationMs == null ? 'Duration unset' : fmt(t.track.durationMs)}
                  </span>
                  {t.displayBpm != null && (
                    <span className="font-data text-xs text-text-tertiary">{t.displayBpm} BPM</span>
                  )}
                  <IntensityReadout intensity={t.intensity} />
                </div>
              </div>
              {(t.notes ||
                eventsByTrack[i]!.length > 0 ||
                t.displayRpm != null ||
                t.holdCount != null) && (
                <div className="grid gap-2 border-t border-border-subtle px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <div className="min-w-0">
                    {t.notes && (
                      <p className="whitespace-pre-wrap break-words font-ui text-sm text-text-secondary">
                        <span className="mr-1 font-data text-caption uppercase text-text-tertiary">
                          Notes
                        </span>
                        {t.notes}
                      </p>
                    )}
                    {eventsByTrack[i]!.length > 0 && (
                      <ul
                        className="mt-2 flex flex-wrap gap-2"
                        aria-label={`Rehearsal marks for ${t.track.title}`}
                      >
                        {eventsByTrack[i]!.map((e, j) => {
                          const past = e.atMs <= elapsedMs && isLive;
                          return (
                            <li
                              key={j}
                              className={`inline-flex min-w-0 items-center gap-1.5 rounded-control border border-border-subtle px-2 py-1 font-ui text-xs ${
                                past ? 'text-text-tertiary line-through' : 'text-text-secondary'
                              }`}
                            >
                              <span className="shrink-0 font-data text-caption text-text-tertiary">
                                {fmt(e.atMs - start)} · {e.kind}
                              </span>
                              <span className="break-words">{e.text}</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 font-data text-xs text-text-tertiary sm:justify-end">
                    {t.displayRpm != null && <span>{t.displayRpm} RPM</span>}
                    {t.holdCount != null && (
                      <span>
                        {t.holdCount} {t.holdCount === 1 ? 'Hold' : 'Holds'}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
        {payload.tracks.length === 0 && (
          <li className="p-5 font-ui text-text-tertiary">This class has no tracks yet.</li>
        )}
      </ol>
    </section>
  );
}

function Transport({
  playing,
  musicBlocked,
  hasPlaybackFailure,
  onToggle,
  onReset,
  liveIndex,
  onPreviousTrack,
  onNextTrack,
  payload,
  clock,
  onSeekPreview,
  onSeekCommit,
  onSeekRelease,
  scrubbing,
  onScrubChange,
  onClockHoldChange,
  onShowAllTracks,
  playback,
  wakeStatus,
  primaryButtonRef,
  transportRef,
}: {
  playing: boolean;
  musicBlocked: boolean;
  hasPlaybackFailure: boolean;
  /** `source` describes the activation for the opt-in timing log (RF-186);
   * it is only called when timing is on. */
  onToggle: (source: () => string) => void;
  onReset: () => void;
  liveIndex: number;
  onPreviousTrack: () => void;
  onNextTrack: () => void;
  payload: RunPayload;
  /** The raw clock store, passed through to the timeline (SPC-18) — Transport
   * itself doesn't read it, so it stays out of Transport's own re-render path. */
  clock: ClockStore;
  onSeekPreview: (ms: number) => void;
  onSeekCommit: (ms: number) => void;
  onSeekRelease: (ms: number) => void;
  /** A finger is on the timeline strip (RF-188): the rail reads "Seeking…". */
  scrubbing: boolean;
  onScrubChange: (active: boolean) => void;
  /** The strip holds or releases the clock (the watchdog can release it early). */
  onClockHoldChange: (held: boolean) => void;
  /** Opens the Full List view, where every track is a full-size jump target. */
  onShowAllTracks: () => void;
  /** Coordinator status while music runs; null in prompter-only mode. */
  playback: CoordinatorStatus | null;
  /** Whether the screen wake lock is holding — surfaced beside the player rail. */
  wakeStatus: WakeLockStatus;
  /** Focused when the class goes live so start never strands focus on <body>. */
  primaryButtonRef: RefObject<HTMLButtonElement>;
  transportRef: RefObject<HTMLDivElement>;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  // A newly stopped track takes priority over an expanded short-screen dock.
  useEffect(() => {
    if (musicBlocked || hasPlaybackFailure) setMoreOpen(false);
  }, [musicBlocked, hasPlaybackFailure]);
  const previousTrack = liveIndex > 0 ? payload.tracks[liveIndex - 1] : null;
  const nextTrack = liveIndex >= 0 ? payload.tracks[liveIndex + 1] : null;
  return (
    <div
      ref={transportRef}
      className="sticky bottom-0 z-10 shrink-0 border-t border-interactive/15 bg-bg-raised px-4 py-3 sm:px-6 sm:py-4 [@media(max-height:480px)]:py-2 [@media(max-height:800px)_and_(max-width:639px)]:py-2"
      role="region"
      aria-label="Live transport"
    >
      <div className="grid min-w-0 grid-cols-3 gap-2 [@media(max-height:480px)]:grid-cols-4 [@media(max-height:800px)_and_(max-width:639px)]:grid-cols-4">
        <button
          className="min-h-11 rounded-control border border-interactive px-2 py-2 font-ui text-sm font-semibold text-interactive rf-focus-ring disabled:pointer-events-none disabled:opacity-40 sm:rounded-pill sm:px-4"
          onClick={onPreviousTrack}
          disabled={liveIndex <= 0}
          aria-label={
            previousTrack ? `Previous track, ${previousTrack.track.title}` : 'Previous track'
          }
        >
          <span aria-hidden>← </span>
          <span className="[@media(max-height:800px)_and_(max-width:390px)]:hidden">Previous</span>
        </button>
        <button
          ref={primaryButtonRef}
          className="min-h-11 rounded-control rf-btn-primary px-3 py-2 font-ui font-semibold text-text-on-accent sm:rounded-pill sm:px-6 [@media(max-height:480px)]:px-2 [@media(max-height:800px)_and_(max-width:639px)]:px-2"
          onClick={(e) => onToggle(() => describeActivation(e))}
        >
          {playing ? (
            musicBlocked ? (
              <>
                Pause start<span className="sr-only">, pause preparation</span>
              </>
            ) : (
              'Pause'
            )
          ) : playback?.kind === 'error' ? (
            'Retry music'
          ) : (
            'Play'
          )}
        </button>
        <button
          className="min-h-11 rounded-control border border-interactive px-2 py-2 font-ui text-sm font-semibold text-interactive rf-focus-ring disabled:pointer-events-none disabled:opacity-40 sm:rounded-pill sm:px-4"
          onClick={onNextTrack}
          disabled={liveIndex < 0 || liveIndex >= payload.tracks.length - 1}
          aria-label={nextTrack ? `Next track, ${nextTrack.track.title}` : 'Next track'}
        >
          <span className="[@media(max-height:800px)_and_(max-width:390px)]:hidden">Next</span>
          <span aria-hidden> →</span>
        </button>
        <button
          type="button"
          aria-expanded={moreOpen}
          aria-controls="live-transport-more"
          aria-label={moreOpen ? 'Less controls' : 'More controls'}
          onClick={() => setMoreOpen((open) => !open)}
          className="hidden min-h-11 rounded-control sm:rounded-pill border border-interactive px-2 py-2 font-ui text-xs text-interactive rf-focus-ring [@media(max-height:480px)]:block [@media(max-height:800px)_and_(max-width:639px)]:block"
        >
          {moreOpen ? 'Less' : 'More'}
        </button>
      </div>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <PlaybackRail status={playback} seeking={scrubbing} />
        <WakeRail status={wakeStatus} />
        <OfflineRail />
      </div>
      <div
        id="live-transport-more"
        className={`mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 [@media(max-height:480px)]:max-h-[calc(100dvh-var(--live-top-height,0px)-6rem)] [@media(max-height:800px)_and_(max-width:639px)]:max-h-[calc(100dvh-var(--live-top-height,0px)-6rem)] [@media(max-height:480px)]:overflow-y-auto [@media(max-height:800px)_and_(max-width:639px)]:overflow-y-auto ${moreOpen ? '' : '[@media(max-height:480px)]:hidden [@media(max-height:800px)_and_(max-width:639px)]:hidden'}`}
      >
        <button
          className="min-h-11 rounded-control border border-interactive px-3 py-2 font-ui text-sm text-interactive rf-focus-ring sm:rounded-pill sm:px-4"
          onClick={onReset}
        >
          Reset
        </button>
        <div className="col-span-full min-w-0">
          <LiveTimeline
            payload={payload}
            clock={clock}
            onSeekPreview={onSeekPreview}
            onSeekCommit={onSeekCommit}
            onSeekRelease={onSeekRelease}
            onScrubChange={onScrubChange}
            onClockHoldChange={onClockHoldChange}
            onShowAllTracks={onShowAllTracks}
          />
        </div>
      </div>
    </div>
  );
}
