/**
 * TASER 7 Tactile Button & WebXR DOM-Overlay Input Helper
 * Ensures 0ms touch/pointer response, clean deduplication, and W3C WebXR
 * `beforexrselect` guarding (including Text-node normalization).
 */

export const INTERACTIVE_XR_SELECTOR =
  '#main-container, .taser-device, .sim-controls, #btn-place-xr, #btn-back-menu, .modal-overlay, #fail-overlay, #tactical-error-banner, button, .btn, .action-btn, .safety-container, .safety-switch, #safety-switch, .safety-label, #safety-label, .warning-btn-wrapper, .warning-btn, #warn-left, #warn-right, #btn-scenario, #btn-stealth';

export function resolveEventElement(rawTarget) {
  if (!rawTarget) return null;
  if (rawTarget.nodeType === 3) {
    return rawTarget.parentElement || null;
  }
  return rawTarget;
}

export function installBeforeXRSelectGuards(rootDoc = (typeof document !== 'undefined' ? document : null)) {
  if (!rootDoc || typeof rootDoc.addEventListener !== 'function') return false;
  if (rootDoc.__taserBeforeXrSelectBound) return false;
  rootDoc.__taserBeforeXrSelectBound = true;

  rootDoc.addEventListener('beforexrselect', (e) => {
    const targetEl = resolveEventElement(e.target);
    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest(INTERACTIVE_XR_SELECTOR)) {
      e.preventDefault();
    }
  }, true);

  const overlayContainers = [
    typeof rootDoc.getElementById === 'function' ? rootDoc.getElementById('main-container') : null,
    typeof rootDoc.getElementById === 'function' ? rootDoc.getElementById('btn-place-xr') : null,
    typeof rootDoc.getElementById === 'function' ? rootDoc.getElementById('btn-back-menu') : null,
    typeof rootDoc.getElementById === 'function' ? rootDoc.getElementById('fail-overlay') : null,
    ...(typeof rootDoc.querySelectorAll === 'function' ? Array.from(rootDoc.querySelectorAll('.modal-overlay')) : [])
  ];

  for (const node of overlayContainers) {
    if (node && (!node.dataset || !node.dataset.xrSelectGuarded)) {
      if (node.dataset) node.dataset.xrSelectGuarded = '1';
      node.addEventListener('beforexrselect', (ev) => {
        ev.preventDefault();
      });
    }
  }
  return true;
}

export function bindTactileButton(elementOrId, callback, options = {}) {
  const rootDoc = options.document || (typeof document !== 'undefined' ? document : null);
  const el = typeof elementOrId === 'string'
    ? (rootDoc && typeof rootDoc.getElementById === 'function' ? rootDoc.getElementById(elementOrId) : null)
    : elementOrId;
  if (!el) return null;

  const isXrAction = !!options.xrAction;
  const useClick = !!options.useClick || options.triggerOn === 'click';
  const preventDefaultOnDown = !!options.preventDefaultOnDown;
  const getAudio = typeof options.getAudio === 'function' ? options.getAudio : () => options.audio || null;
  const isXRPresenting = typeof options.isXRPresenting === 'function' ? options.isXRPresenting : () => false;
  let lastActionTs = 0;

  if (!el.dataset || !el.dataset.xrSelectGuarded) {
    if (el.dataset) el.dataset.xrSelectGuarded = '1';
    el.addEventListener('beforexrselect', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
  }

  if (el.dataset && !el.dataset.origHtml) {
    el.dataset.origHtml = el.innerHTML;
  }

  const showLoadingFeedback = () => {
    if (options.loadingText) {
      if (el.dataset && !el.dataset.origHtml) el.dataset.origHtml = el.innerHTML;
      el.innerHTML = `${options.loadingText}<span>Initierar session, vänta ett ögonblick...</span>`;
      if (el.classList) el.classList.add('is-loading');
    }
  };

  const clearPress = () => {
    if (el.classList) el.classList.remove('active-press');
  };
  el.addEventListener('pointerup', clearPress);
  el.addEventListener('pointercancel', clearPress);
  el.addEventListener('pointerleave', clearPress);

  if (isXrAction || useClick) {
    let firedInCurrentGesture = false;
    let downX = 0;
    let downY = 0;
    let pointerActive = false;

    const triggerAction = (e) => {
      const now = Date.now();
      if (now - lastActionTs < 350) return;
      lastActionTs = now;
      pointerActive = false;
      clearPress();
      showLoadingFeedback();

      const audio = getAudio();
      if (audio && typeof audio.init === 'function') audio.init();
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try { navigator.vibrate(16); } catch (_) {}
      }

      try {
        callback(e);
      } catch (err) {
        console.error('Tactile button error on', el.id, err);
      }
    };

    const onGestureDown = (x, y) => {
      firedInCurrentGesture = false;
      pointerActive = true;
      downX = x;
      downY = y;
      if (el.classList) el.classList.add('active-press');
      if (isXrAction) showLoadingFeedback();
    };

    el.addEventListener('touchstart', (e) => {
      const t = e.touches && e.touches[0];
      onGestureDown(t ? t.clientX : 0, t ? t.clientY : 0);
    }, { passive: true });

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.pointerType !== 'touch') {
        onGestureDown(e.clientX || 0, e.clientY || 0);
      } else if (!pointerActive) {
        onGestureDown(e.clientX || 0, e.clientY || 0);
      }
    });

    el.addEventListener('touchend', (e) => {
      if (!firedInCurrentGesture) {
        firedInCurrentGesture = true;
        if (e.cancelable) e.preventDefault();
        triggerAction(e);
      }
    }, { passive: false });

    el.addEventListener('pointerup', (e) => {
      if (!firedInCurrentGesture) {
        firedInCurrentGesture = true;
        triggerAction(e);
      }
    });

    el.addEventListener('pointercancel', (e) => {
      if (pointerActive && !firedInCurrentGesture) {
        const dist = Math.hypot((e.clientX || downX) - downX, (e.clientY || downY) - downY);
        if (dist < 22) {
          firedInCurrentGesture = true;
          triggerAction(e);
          return;
        }
      }
      pointerActive = false;
      clearPress();
      if (el.dataset && el.dataset.origHtml) {
        el.innerHTML = el.dataset.origHtml;
        if (el.classList) el.classList.remove('is-loading');
      }
    });

    el.addEventListener('click', (e) => {
      if (!firedInCurrentGesture) {
        firedInCurrentGesture = true;
        triggerAction(e);
      }
    });
    return el;
  }

  let handledOnDown = false;
  let clearHandledTimer = null;

  const fireAction = (e, fromDown = false) => {
    const now = Date.now();
    if (!fromDown && handledOnDown) {
      handledOnDown = false;
      if (clearHandledTimer) {
        clearTimeout(clearHandledTimer);
        clearHandledTimer = null;
      }
      return;
    }
    if (now - lastActionTs < 220) {
      return;
    }
    lastActionTs = now;
    if (fromDown) {
      handledOnDown = true;
      if (clearHandledTimer) clearTimeout(clearHandledTimer);
      clearHandledTimer = setTimeout(() => {
        handledOnDown = false;
        clearHandledTimer = null;
      }, 1500);
    }

    const audio = getAudio();
    if (audio && typeof audio.init === 'function') {
      audio.init();
    }

    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(14); } catch (_) {}
    }

    if (el.classList) el.classList.add('active-press');
    setTimeout(clearPress, 160);

    try {
      callback(e);
    } catch (err) {
      console.error('Tactile button error on', el.id, err);
    }
  };

  el.addEventListener('touchstart', (e) => {
    e.stopPropagation();
    fireAction(e, true);
  }, { passive: true });

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (preventDefaultOnDown && e.cancelable && !isXRPresenting()) {
      e.preventDefault();
    }
    e.stopPropagation();
    fireAction(e, true);
  });

  el.addEventListener('click', (e) => {
    e.stopPropagation();
    fireAction(e, false);
  });

  return el;
}
