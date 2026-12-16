import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Runs one async action for one control: `busy` while it runs, `done` for a moment after, then
 * rest. A second run while one is in flight is dropped. A failure resets to rest at once and
 * rethrows, so the caller reports it (inline if the control is still visible, else a toast).
 */
export function useAction(action, { doneMs = 1200 } = {}) {
  const [state, setState] = useState('idle');
  const actionRef = useRef(action);
  const running = useRef(false);
  const mounted = useRef(true);

  useEffect(() => { actionRef.current = action; }, [action]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const run = useCallback(async (...args) => {
    if (running.current) return undefined;
    running.current = true;
    setState('busy');
    try {
      const result = await actionRef.current(...args);
      if (mounted.current) {
        setState(doneMs > 0 ? 'done' : 'idle');
        if (doneMs > 0) window.setTimeout(() => { if (mounted.current) setState('idle'); }, doneMs);
      }
      return result;
    } catch (error) {
      if (mounted.current) setState('idle');
      throw error;
    } finally {
      running.current = false;
    }
  }, [doneMs]);

  return { run, busy: state === 'busy', done: state === 'done' };
}
