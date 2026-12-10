export function PlaylistCautionAlert({
  title,
  message,
  onOpenConnections,
}: {
  title?: string;
  message: string;
  onOpenConnections?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-control border border-state-caution/35 bg-state-caution/10 p-3 font-ui text-sm text-state-caution"
    >
      <div className="flex max-w-full items-start gap-1.5">
        <span aria-hidden="true" className="shrink-0">
          ⊘
        </span>
        <div className="min-w-0">
          {title && <div className="font-semibold">{title}</div>}
          <span>{message}</span>
        </div>
      </div>
      {onOpenConnections && (
        <button
          type="button"
          onClick={onOpenConnections}
          className="min-h-11 rounded-control sm:rounded-pill border border-state-caution/40 px-3 font-ui text-xs font-semibold text-state-caution rf-focus-ring"
        >
          Manage connections
        </button>
      )}
    </div>
  );
}
