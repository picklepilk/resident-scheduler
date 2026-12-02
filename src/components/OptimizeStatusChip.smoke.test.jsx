// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

const pollMock = vi.fn();
vi.mock('../lib/solverJobs.js', () => ({ pollSolveJob: (...a) => pollMock(...a) }));
import OptimizeStatusChip from './OptimizeStatusChip.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, host;
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
function mount(props = {}) {
  host = document.createElement('div'); document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<OptimizeStatusChip pollMs={5000} {...props}/>));
}
const setJob = j => localStorage.setItem('res_long_solve_job', JSON.stringify(j));
beforeEach(() => {
  const store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k), clear: () => store.clear(),
  });
  pollMock.mockReset();
});
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; });

describe('OptimizeStatusChip', () => {
  it('renders nothing without a job and does not poll', async () => {
    mount(); await flush();
    expect(host.querySelector('[data-testid="optimize-status-chip"]')).toBeNull();
    expect(pollMock).not.toHaveBeenCalled();
  });

  it('shows step, machine, time left and improvements while running; click opens', async () => {
    setJob({ jobId: 'j1', machineName: 'PicklePower', solverTargetUrl: 'http://x' });
    pollMock.mockResolvedValue({ status: 'running', progress: { stage: 3, stages: 6, stageName: 'rank', elapsed: 60, budget: 432, best: 10 } });
    const onOpen = vi.fn(); const onStatus = vi.fn();
    mount({ onOpen, onStatus }); await flush();
    const text = host.textContent;
    expect(text).toContain('Optimizing on PicklePower');
    expect(text).toContain('Step 3 of 6: Rule priority');
    expect(text).toContain('6:12 left');
    expect(text).toContain('Optimizing 3/6'); // compact variant
    expect(host.querySelector('[data-testid="optimize-chip-live"]').textContent).toContain('Filling every shift to its minimum');
    expect(onStatus).toHaveBeenLastCalledWith({ state: 'running', stepIndex: 2, stepCount: 6 });
    act(() => host.querySelector('button.tri-optimize-chip').click());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('falls back to positional stage on an old host', async () => {
    setJob({ jobId: 'j1', usingLocal: true });
    pollMock.mockResolvedValue({ status: 'running', progress: { stage: 2, stages: 5, elapsed: 1, budget: 60 } });
    mount(); await flush();
    expect(host.textContent).toContain('Optimizing on this computer');
    expect(host.textContent).toContain('Step 2 of 5: Blocking warnings');
  });

  it('shows finished text and reports done', async () => {
    setJob({ jobId: 'j1' });
    pollMock.mockResolvedValue({ status: 'done', result: {}, progress: { stage: 6, stages: 6 } });
    const onStatus = vi.fn();
    mount({ onStatus }); await flush();
    expect(host.textContent).toContain('Optimize finished · Review');
    expect(onStatus).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'done' }));
  });

  it('shows neutral text for a lost job and can dismiss it', async () => {
    setJob({ jobId: 'j1' });
    pollMock.mockResolvedValue({ lost: true });
    mount(); await flush();
    expect(host.textContent).toContain('Optimize run was lost');
    act(() => host.querySelector('.tri-optimize-chip-x').click());
    expect(host.querySelector('[data-testid="optimize-status-chip"]')).toBeNull();
  });

  it('polls the first running machine of a best-of job', async () => {
    setJob({ jobId: 'a', jobs: [{ jobId: 'a', name: 'Mac', url: 'u1' }, { jobId: 'b', name: 'PicklePower', url: 'u2' }] });
    pollMock.mockImplementation(async id => id === 'a'
      ? { status: 'done', result: {}, progress: { stage: 6, stages: 6 } }
      : { status: 'running', progress: { stage: 5, stages: 6, elapsed: 10, budget: 100 } });
    mount(); await flush();
    expect(pollMock).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('Optimizing on PicklePower');
    expect(host.textContent).toContain('Step 5 of 6');
  });
});
