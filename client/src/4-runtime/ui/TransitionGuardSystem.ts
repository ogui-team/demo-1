export class TransitionGuardSystem {
  blockedUntil: number;
  isTransitioning: boolean;
  overlayContainer: HTMLDivElement | null;
  releaseTimer: number | null;
  safetyReleaseTimer: number | null;
  captureHandler: (event: Event) => void;
  hardResetHandler: () => void;

  constructor() {
    this.blockedUntil = 0;
    this.isTransitioning = false;
    this.overlayContainer = null;
    this.releaseTimer = null;
    this.safetyReleaseTimer = null;
    this.captureHandler = this.captureHandlerInternal.bind(this);
    this.hardResetHandler = this.hardResetHandlerInternal.bind(this);

    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    this.overlayContainer = document.createElement('div');
    this.overlayContainer.id = 'transition-guard-overlay';
    Object.assign(this.overlayContainer.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '5000',
      pointerEvents: 'auto',
      background: 'transparent',
      display: 'none',
    });
    document.body.appendChild(this.overlayContainer);

    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel']) {
      window.addEventListener(type, this.captureHandler, true);
    }
    window.addEventListener('ui:hard-reset-input-stack', this.hardResetHandler, true);
  }

  captureHandlerInternal(event: Event) {
    if (!this.isActive()) {
      return;
    }

    const target = event.target;
    if (target instanceof HTMLElement) {
      const isUiTarget = target.closest('[data-ui-root="true"], [data-ui-interactive="true"], .editor-dock-layout, #editor-menu, #gizmo-mode-indicator');
      if (!isUiTarget) {
        return;
      }
    }

    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') {
      event.stopImmediatePropagation();
    }
  }

  hardResetHandlerInternal() {
    this.releaseInputLock();
  }

  arm(durationMs = 500) {
    this.isTransitioning = true;
    this.blockedUntil = Date.now() + durationMs;
    if (this.overlayContainer) {
      this.overlayContainer.style.pointerEvents = 'auto';
      this.overlayContainer.style.display = 'block';
    }

    if (this.releaseTimer !== null) {
      window.clearTimeout(this.releaseTimer);
    }
    if (this.safetyReleaseTimer !== null) {
      window.clearTimeout(this.safetyReleaseTimer);
    }

    this.releaseTimer = window.setTimeout(() => {
      this.releaseInputLock();
    }, durationMs);
    this.safetyReleaseTimer = window.setTimeout(() => {
      this.releaseInputLock();
    }, 1000);

    if (typeof document !== 'undefined' && typeof document.exitPointerLock === 'function' && document.pointerLockElement) {
      document.exitPointerLock();
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ui:transition-guard', {
        detail: { durationMs },
      }));
    }
  }

  isActive() {
    return this.isTransitioning && Date.now() < this.blockedUntil;
  }

  releaseInputLock() {
    this.blockedUntil = 0;
    if (this.overlayContainer) {
      this.overlayContainer.style.pointerEvents = 'auto';
      this.overlayContainer.style.display = 'none';
    }
    this.isTransitioning = false;
    if (this.releaseTimer !== null) {
      window.clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    if (this.safetyReleaseTimer !== null) {
      window.clearTimeout(this.safetyReleaseTimer);
      this.safetyReleaseTimer = null;
    }
  }

  destroy() {
    if (typeof window === 'undefined') {
      return;
    }

    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'wheel']) {
      window.removeEventListener(type, this.captureHandler, true);
    }
    window.removeEventListener('ui:hard-reset-input-stack', this.hardResetHandler, true);
    this.releaseInputLock();

    if (this.overlayContainer) {
      this.overlayContainer.remove();
    }
  }
}