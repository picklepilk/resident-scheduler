// @vitest-environment jsdom
// useAction (busy, done, rest; drops a second run; failure resets and rethrows) and SmoothButton
// (busy disables + aria-busy + busy label, done shows done label, rest shows children).
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { SmoothButton } from './SmoothButton.jsx';
import { useAction } from '../lib/useAction.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root, host;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; vi.useRealTimers(); });

function mount(el) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root.render(el); });
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function Harness({ action, onError, doneMs }) {
  const { run, busy, done } = useAction(action, doneMs == null ? undefined : { doneMs });
  return (
    <SmoothButton busy={busy} done={done} busyLabel="Saving…" doneLabel="Saved"
      onClick={() => run().catch(e => onError?.(e))}>Save</SmoothButton>
  );
}

const button = () => host.querySelector('button');

describe('SmoothButton', () => {
  it('rests with its children and no aria-busy', () => {
    mount(<SmoothButton>Go</SmoothButton>);
    expect(button().textContent).toBe('Go');
    expect(button().disabled).toBe(false);
    expect(button().getAttribute('aria-busy')).toBeNull();
  });

  it('busy: disabled, aria-busy, spinner and busy label', () => {
    mount(<SmoothButton busy busyLabel="Sending…">Send</SmoothButton>);
    expect(button().disabled).toBe(true);
    expect(button().getAttribute('aria-busy')).toBe('true');
    expect(button().textContent).toBe('Sending…');
    expect(button().querySelector('svg.sux-spin')).not.toBeNull();
  });

  it('done: done label with the check, still clickable', () => {
    mount(<SmoothButton done doneLabel="Saved">Save</SmoothButton>);
    expect(button().textContent).toBe('Saved');
    expect(button().disabled).toBe(false);
    expect(button().querySelector('svg.sux-pop')).not.toBeNull();
  });
});

describe('useAction', () => {
  it('goes busy, then done, then back to rest', async () => {
    vi.useFakeTimers();
    const d = deferred();
    mount(<Harness action={() => d.promise} doneMs={1000} />);
    act(() => { button().click(); });
    expect(button().textContent).toBe('Saving…');
    await act(async () => { d.resolve(); await d.promise; });
    expect(button().textContent).toBe('Saved');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(button().textContent).toBe('Save');
  });

  it('drops a second run while the first is in flight', async () => {
    const d = deferred();
    const action = vi.fn(() => d.promise);
    let runRef;
    function Probe() { const a = useAction(action); runRef = a.run; return null; }
    mount(<Probe />);
    let second;
    await act(async () => { runRef(); second = runRef(); });
    expect(action).toHaveBeenCalledTimes(1);
    expect(await second).toBeUndefined();
    await act(async () => { d.resolve(); await d.promise; });
  });

  it('a failure returns to rest at once and rethrows to the caller', async () => {
    const d = deferred();
    const onError = vi.fn();
    mount(<Harness action={() => d.promise} onError={onError} />);
    act(() => { button().click(); });
    await act(async () => { d.reject(new Error('nope')); await d.promise.catch(() => {}); });
    expect(button().textContent).toBe('Save');
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'nope' }));
  });

  it('doneMs 0 skips the done state', async () => {
    const d = deferred();
    mount(<Harness action={() => d.promise} doneMs={0} />);
    act(() => { button().click(); });
    await act(async () => { d.resolve(); await d.promise; });
    expect(button().textContent).toBe('Save');
  });
});
