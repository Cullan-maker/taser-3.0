import test from 'node:test';
import assert from 'node:assert/strict';
import { ModeLifecycleManager, AppMode } from '../js/lifecycle.js';

function createMockDOM() {
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return !!force;
      },
      contains: (c) => set.has(c),
      values: () => Array.from(set)
    };
  };

  const listeners = new Map();
  const makeTarget = () => ({
    dataset: {},
    classList: makeClassList(),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    }
  });

  const mainContainer = makeTarget();
  const simControls = makeTarget();
  const doc = {
    hidden: false,
    documentElement: makeTarget(),
    body: makeTarget(),
    getElementById: (id) => (id === 'main-container' ? mainContainer : null),
    querySelector: (sel) => (sel === '.sim-controls' ? simControls : null),
    addEventListener(type, fn) {
      if (!listeners.has(`doc:${type}`)) listeners.set(`doc:${type}`, new Set());
      listeners.get(`doc:${type}`).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(`doc:${type}`)) listeners.get(`doc:${type}`).delete(fn);
    },
    dispatch(type) {
      const fns = listeners.get(`doc:${type}`);
      if (fns) fns.forEach((fn) => fn());
    }
  };
  const win = {
    addEventListener(type, fn) {
      if (!listeners.has(`win:${type}`)) listeners.set(`win:${type}`, new Set());
      listeners.get(`win:${type}`).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(`win:${type}`)) listeners.get(`win:${type}`).delete(fn);
    },
    dispatch(type) {
      const fns = listeners.get(`win:${type}`);
      if (fns) fns.forEach((fn) => fn());
    }
  };

  return { doc, win, mainContainer, simControls };
}

test('ModeLifecycleManager serializes concurrent async transitions via mutex', async () => {
  const { doc, win } = createMockDOM();
  const lm = new ModeLifecycleManager({ document: doc, window: win });
  const events = [];

  const p1 = lm.runExclusive('live-ai', async ({ isStale }) => {
    events.push('start-1');
    await new Promise((r) => setTimeout(r, 30));
    events.push(`end-1:stale=${isStale()}`);
    return 1;
  });

  const p2 = lm.runExclusive('webxr', async ({ isStale }) => {
    events.push('start-2');
    await new Promise((r) => setTimeout(r, 10));
    events.push(`end-2:stale=${isStale()}`);
    return 2;
  });

  const results = await Promise.all([p1, p2]);
  assert.deepEqual(results, [1, 2]);
  assert.deepEqual(events, [
    'start-1',
    'end-1:stale=true',
    'start-2',
    'end-2:stale=false'
  ]);
  assert.equal(lm.isTransitioning, false);
  lm.unbindLifecycleEvents();
});

test('ModeLifecycleManager atomically swaps data-app-mode and legacy classes without leftovers', () => {
  const { doc, win, mainContainer, simControls } = createMockDOM();
  const lm = new ModeLifecycleManager({ document: doc, window: win });

  lm.setMode(AppMode.LIVE_AI);
  assert.equal(doc.body.dataset.appMode, 'live-ai');
  assert.equal(doc.body.classList.contains('live-ai-active'), true);
  assert.equal(doc.body.classList.contains('webxr-mode'), false);
  assert.equal(mainContainer.classList.contains('live-ar-active'), true);

  lm.setMode(AppMode.WEBXR_PLACING);
  assert.equal(doc.body.dataset.appMode, 'webxr-placing');
  assert.equal(doc.body.classList.contains('webxr-mode'), true);
  assert.equal(doc.body.classList.contains('xr-placing'), true);
  assert.equal(doc.body.classList.contains('live-ai-active'), false);
  assert.equal(mainContainer.classList.contains('ar-combat-mode'), true);
  assert.equal(mainContainer.classList.contains('live-ar-active'), false);

  lm.setMode(AppMode.WEBXR_COMBAT);
  assert.equal(doc.body.dataset.appMode, 'webxr-combat');
  assert.equal(doc.body.classList.contains('xr-placing'), false);
  assert.equal(doc.body.classList.contains('webxr-mode'), true);
  assert.equal(simControls.classList.contains('ar-combat-mode'), true);

  lm.setMode(AppMode.STANDARD);
  assert.equal(doc.body.dataset.appMode, 'standard');
  assert.deepEqual(doc.body.classList.values(), []);
  lm.unbindLifecycleEvents();
});

test('ModeLifecycleManager invokes background, foreground, and unload hooks cleanly', () => {
  const { doc, win } = createMockDOM();
  let bgCount = 0;
  let fgCount = 0;
  let unloadCount = 0;

  const lm = new ModeLifecycleManager({
    document: doc,
    window: win,
    onBackground: () => { bgCount++; },
    onForeground: () => { fgCount++; },
    onUnload: () => { unloadCount++; }
  });

  doc.hidden = true;
  doc.dispatch('visibilitychange');
  assert.equal(bgCount, 1);
  assert.equal(fgCount, 0);

  doc.hidden = false;
  doc.dispatch('visibilitychange');
  assert.equal(fgCount, 1);

  win.dispatch('pagehide');
  assert.equal(unloadCount, 1);

  lm.unbindLifecycleEvents();
});
