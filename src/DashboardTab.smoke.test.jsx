// @vitest-environment jsdom
// Render smoke test: DashboardTab mounts with a realistic sample block without throwing.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { makeFixture } from './lib/__fixtures__/syntheticRoster.js';
import { DashboardTab } from './ResidentScheduler.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // jsdom lacks these; stubbed in case the module or render touches them.
  if (!window.matchMedia) {
    window.matchMedia = (q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {},
      addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false });
  }
  // jsdom does not implement element scrolling (block rail effect calls scroller.scrollTo).
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = function () {};
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
});

let root, host;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); root = host = null; });

function makeProps() {
    const fx = makeFixture('standard');
    const noop = () => {};
    return {
      block: fx.block, updateBlock: noop, updateBlockTracked: noop, allResidents: fx.allResidents,
      schedulableCount: fx.allResidents.length, ayConf: fx.ayConf, dayRules: fx.dayRules,
      issueCounts: { errors: 0, warns: 0, ackedBlocking: 0, restWarns: 0 },
      coverage: fx.coverage, blocksHistory: fx.blocksHistory || [], loadBlock: noop,
      toggleBlockPublished: noop, deleteBlockSnapshot: noop, setTab: noop,
      emRoster: fx.allResidents, setEmRoster: noop, setBlocksHistory: noop, ayData: {}, updateAyData: noop,
      moveGuard: null, appSettings: fx.appSettings, setAppSettings: noop, onSaveBlock: noop, onNewBlock: noop,
      showToast: noop, blockSaveState: null, onBlockReset: noop, deleteCurrentBlock: noop,
      currentSnapPublished: false, setImportLog: noop, importLog: [], onRequestSickCallCover: noop,
      viewer: null, stepHandlers: {}, liveSetup: null, onNavigateFix: noop, onPeekBlock: noop, peek: null,
    };
}

function mount(props) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => { root.render(<DashboardTab {...props} />); });
}

describe('DashboardTab smoke', () => {
  it('mounts with a sample block and renders non-empty DOM', () => {
    mount(makeProps());
    expect(host.innerHTML.length).toBeGreaterThan(0);
    expect(host.textContent.trim().length).toBeGreaterThan(0);
  });

  // Guards the 2026-10-18 crash (d74ae9f: DashboardTab referenced an undefined `peekBlock` and
  // threw on load) and the read-only peek panel it fed: render with a peeked block, same prop
  // shape the app builds for `peek`, and expect the panel's banner instead of a throw.
  it('mounts in peek mode and renders the read-only peek panel', () => {
    const props = makeProps();
    const peekBlock = { ...props.block, id: 'peek-sample', name: 'Peek Sample Block' };
    props.peek = {
      block: peekBlock, issueCounts: { errors: 0, warns: 0 }, schedulableCount: props.allResidents.length,
      residentCount: props.allResidents.length, shiftCount: 0, onMakeActive: () => {}, onBack: () => {},
    };
    mount(props);
    expect(host.textContent).toContain('Viewing read-only');
    expect(host.textContent).toContain('Peek Sample Block');
  });
});
