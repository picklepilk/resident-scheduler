import React, { useLayoutEffect, useRef } from 'react'; // classic JSX runtime under vitest

export function Spinner({ size = 14 }) {
  return (
    <svg className="sux-spin" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function DoneCheck({ size = 14 }) {
  return (
    <svg className="sux-pop" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="m3.5 8.4 3 3 6-6.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Skeleton block (`.sux-sk` owns colour + sweep). */
export function Sk({ w = '100%', h = 14, r = 6, style }) {
  return <div className="sux-sk" style={{ width: w, height: h, borderRadius: r, ...style }} />;
}

/** Announced once as loading; the blocks are hidden from assistive tech. */
export function Placeholders({ label = 'Loading', children }) {
  return (
    <div role="status" aria-label={label}>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

/**
 * Button that always answers: pressed (CSS), busy while its work runs (spinner, full strength,
 * aria-busy), done when it lands. Holds its resting width while busy/done so a label swap does not
 * shift neighbours. Pass the app's own classes via className; nothing visual is imposed.
 */
export function SmoothButton({ busy = false, done = false, busyLabel, doneLabel, disabled, children, type = 'button', ...rest }) {
  const ref = useRef(null);
  const restWidth = useRef(0);
  const held = busy || done;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (held) {
      if (restWidth.current) el.style.minWidth = `${restWidth.current}px`;
    } else {
      el.style.minWidth = '';
      restWidth.current = el.offsetWidth;
    }
  }, [held]);

  return (
    <button ref={ref} type={type} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <span className="sux-btn-inner"><Spinner />{busyLabel ?? children}</span>
        : done ? <span className="sux-btn-inner"><DoneCheck />{doneLabel ?? children}</span>
        : children}
    </button>
  );
}
