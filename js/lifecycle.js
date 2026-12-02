/**
 * TASER 7 Central Mode & Lifecycle Manager
 * Serializes async mode transitions (standard / live-ai / webxr-placing / webxr-combat / vr)
 * with a re-entrant-safe mutex, synchronizes canonical `data-app-mode` attributes + legacy classes,
 * and pauses/cleans up cameras, timers, and XR resources on visibilitychange / pagehide.
 */

export const AppMode = Object.freeze({
  STANDARD: 'standard',
  LIVE_AI: 'live-ai',
  WEBXR_PLACING: 'webxr-placing',
  WEBXR_COMBAT: 'webxr-combat',
  VR: 'vr'
});

const MODE_CLASS_MAP = Object.freeze({
  [AppMode.STANDARD]: [],
  [AppMode.LIVE_AI]: ['ar-active', 'live-ai-active', 'live-ar-active'],
  [AppMode.WEBXR_PLACING]: ['ar-active', 'webxr-mode', 'ar-combat-mode', 'xr-placing'],
  [AppMode.WEBXR_COMBAT]: ['ar-active', 'webxr-mode', 'ar-combat-mode'],
  [AppMode.VR]: ['vr-active']
});

const ALL_MANAGED_MODE_CLASSES = Object.freeze([
  'ar-active',
  'webxr-mode',
  'ar-combat-mode',
  'xr-placing',
  'live-ai-active',
  'live-ar-active',
  'camera-active'
]);

export class ModeLifecycleManager {
  constructor(options = {}) {
    this.doc = options.document || (typeof document !== 'undefined' ? document : null);
    this.win = options.window || (typeof window !== 'undefined' ? window : null);
    this.onBackground = typeof options.onBackground === 'function' ? options.onBackground : null;
    this.onForeground = typeof options.onForeground === 'function' ? options.onForeground : null;
    this.onUnload = typeof options.onUnload === 'function' ? options.onUnload : null;

    this.currentMode = options.initialMode || AppMode.STANDARD;
    this.isTransitioning = false;
    this.isPageHidden = !!(this.doc && this.doc.hidden);
    this._transitionQueue = Promise.resolve();
    this._transitionGen = 0;
    this._bound = false;

    this._onVisibilityChange = this._handleVisibilityChange.bind(this);
    this._onPageHide = this._handlePageHide.bind(this);

    this.syncDocumentMode(this.currentMode, { preserveVR: this.currentMode === AppMode.VR });
    if (options.autoBind !== false) {
      this.bindLifecycleEvents();
    }
  }

  getTransitionGeneration() {
    return this._transitionGen;
  }

  /**
   * Serializes asynchronous mode transitions so a slow camera stop or WebXR teardown
   * never races with a newly triggered mode switch.
   */
  runExclusive(label, taskFn) {
    const gen = ++this._transitionGen;
    const execute = async () => {
      this.isTransitioning = true;
      try {
        return await taskFn({ gen, isStale: () => gen !== this._transitionGen });
      } finally {
        if (gen === this._transitionGen) {
          this.isTransitioning = false;
        }
      }
    };

    const next = this._transitionQueue.then(execute, execute);
    // Keep queue chain alive even if a single transition rejects
    this._transitionQueue = next.catch(() => {});
    return next;
  }

  /**
   * Atomically updates canonical `data-app-mode` and keeps legacy body/html/panel classes in sync.
   */
  setMode(mode, options = {}) {
    const validMode = Object.values(AppMode).includes(mode) ? mode : AppMode.STANDARD;
    this.currentMode = validMode;
    this.syncDocumentMode(validMode, options);
    return validMode;
  }

  syncDocumentMode(mode, options = {}) {
    if (!this.doc) return;
    const html = this.doc.documentElement;
    const body = this.doc.body;
    const nextClasses = MODE_CLASS_MAP[mode] || [];
    const targets = [html, body].filter(Boolean);

    for (const el of targets) {
      if (el.dataset) {
        el.dataset.appMode = mode;
      } else if (typeof el.setAttribute === 'function') {
        el.setAttribute('data-app-mode', mode);
      }

      if (el.classList) {
        if (!options.preserveVR && mode !== AppMode.VR) {
          for (const cls of ALL_MANAGED_MODE_CLASSES) {
            el.classList.remove(cls);
          }
          for (const cls of nextClasses) {
            el.classList.add(cls);
          }
        }
      }
    }

    if (mode !== AppMode.VR && typeof this.doc.getElementById === 'function') {
      const mainContainer = this.doc.getElementById('main-container');
      const simControls = typeof this.doc.querySelector === 'function'
        ? this.doc.querySelector('.sim-controls')
        : null;
      const isLive = mode === AppMode.LIVE_AI;
      const isCombatXR = mode === AppMode.WEBXR_PLACING || mode === AppMode.WEBXR_COMBAT;

      if (mainContainer && mainContainer.classList) {
        mainContainer.classList.toggle('live-ar-active', isLive);
        mainContainer.classList.toggle('ar-combat-mode', isCombatXR);
      }
      if (simControls && simControls.classList) {
        simControls.classList.toggle('live-ar-active', isLive);
        simControls.classList.toggle('ar-combat-mode', isCombatXR);
      }
    }
  }

  bindLifecycleEvents() {
    if (this._bound) return;
    this._bound = true;
    if (this.doc && typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener('visibilitychange', this._onVisibilityChange);
    }
    if (this.win && typeof this.win.addEventListener === 'function') {
      this.win.addEventListener('pagehide', this._onPageHide);
      this.win.addEventListener('beforeunload', this._onPageHide);
    }
  }

  unbindLifecycleEvents() {
    if (!this._bound) return;
    this._bound = false;
    if (this.doc && typeof this.doc.removeEventListener === 'function') {
      this.doc.removeEventListener('visibilitychange', this._onVisibilityChange);
    }
    if (this.win && typeof this.win.removeEventListener === 'function') {
      this.win.removeEventListener('pagehide', this._onPageHide);
      this.win.removeEventListener('beforeunload', this._onPageHide);
    }
  }

  _handleVisibilityChange() {
    const hidden = !!(this.doc && this.doc.hidden);
    if (hidden === this.isPageHidden) return;
    this.isPageHidden = hidden;

    if (hidden) {
      if (this.onBackground) {
        try { this.onBackground(); } catch (err) { console.warn('[Lifecycle] onBackground error:', err); }
      }
    } else {
      if (this.onForeground) {
        try { this.onForeground(); } catch (err) { console.warn('[Lifecycle] onForeground error:', err); }
      }
    }
  }

  _handlePageHide() {
    if (this.onUnload) {
      try { this.onUnload(); } catch (err) { console.warn('[Lifecycle] onUnload error:', err); }
    }
  }
}
