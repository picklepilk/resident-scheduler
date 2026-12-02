// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import OptimizeCompareModal from './OptimizeCompareModal.jsx';
import OptimizeMenuSection from './OptimizeMenuSection.jsx';
import { OPTIMIZE_FOCUS } from '../lib/optimizeFocus.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, host;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; });
function mount(el) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(el));
}
const chips = () => [...host.querySelectorAll('[data-testid^="focus-chip-"]')];

describe('optimize focus chips', () => {
  it('menu section shows one pressed-state chip per focus and reports toggles', () => {
    const onFocusChange = vi.fn();
    mount(<OptimizeMenuSection focus={['keep']} onFocusChange={onFocusChange}/>);
    expect(chips().map(c => c.getAttribute('aria-pressed'))).toEqual(OPTIMIZE_FOCUS.map(f => String(f.id === 'keep')));
    expect(chips()[0].getAttribute('title')).toBe(OPTIMIZE_FOCUS[0].help);
    act(() => chips()[0].click());
    expect(onFocusChange).toHaveBeenCalledWith(['runs', 'keep']);
  });
  it('menu section without onFocusChange shows no chips', () => {
    mount(<OptimizeMenuSection/>);
    expect(chips().length).toBe(0);
  });
  it('modal: Accept and optimize again calls its handler; Accept and Discard unchanged', () => {
    const onAccept = vi.fn(), onDiscard = vi.fn(), onAcceptAndOptimize = vi.fn(), onFocusChange = vi.fn();
    mount(<OptimizeCompareModal open machineName="Mac" rows={[]} focus={['runs']} onFocusChange={onFocusChange}
      onAccept={onAccept} onDiscard={onDiscard} onAcceptAndOptimize={onAcceptAndOptimize}/>);
    expect(chips()[0].getAttribute('aria-pressed')).toBe('true');
    act(() => chips()[1].click());
    expect(onFocusChange).toHaveBeenCalledWith(['runs', 'coverage']);
    const again = host.querySelector('[data-testid="accept-and-optimize"]');
    expect(again.textContent).toBe('Accept and optimize again');
    act(() => again.click());
    expect(onAcceptAndOptimize).toHaveBeenCalledTimes(1);
    expect(onAccept).not.toHaveBeenCalled();
    const byText = t => [...host.querySelectorAll('button')].find(b => b.textContent === t);
    act(() => byText('Accept').click());
    act(() => byText('Discard').click());
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });
  it('modal without the new props looks as before', () => {
    mount(<OptimizeCompareModal open rows={[]} onAccept={() => {}} onDiscard={() => {}}/>);
    expect(chips().length).toBe(0);
    expect(host.querySelector('[data-testid="accept-and-optimize"]')).toBeNull();
  });
});
