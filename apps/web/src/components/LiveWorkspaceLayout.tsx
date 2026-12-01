import type { ReactNode } from 'react';

/**
 * Stable shell shared by the lazy Live queue and its pending/recovery states.
 * Keeping the responsive header and queue grid outside the Live chunk prevents
 * the first-open fallback from changing shape when that chunk resolves.
 */
export function LiveWorkspaceLayout({
  controls,
  announcements,
  children,
}: {
  controls: ReactNode;
  announcements?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="font-display text-2xl font-semibold tracking-[-0.02em] text-text-primary">
            Teach a class
          </h2>
          <p className="mt-1 font-ui text-sm text-text-secondary">
            A class can run live when every track has a length. Press Preflight on the one you want.
          </p>
        </div>
        {controls}
      </div>
      {announcements}
      <div className="mt-4 grid gap-2 lg:grid-cols-2">{children}</div>
    </section>
  );
}
