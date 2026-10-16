import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: false });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => {
    // Exercise native pointer lock despite the application's automation opt-out.
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    window.__lockTrace = [];
    const record = (kind, extra = {}) => window.__lockTrace.push({ kind, t: performance.now(), ...extra });
    const request = HTMLCanvasElement.prototype.requestPointerLock;
    HTMLCanvasElement.prototype.requestPointerLock = function (...args) {
      record('request', { stack: new Error().stack, active: navigator.userActivation.isActive });
      const result = request.apply(this, args);
      result?.then(() => record('granted'), error => record('rejected', { message: error.message }));
      return result;
    };
    const exit = document.exitPointerLock.bind(document);
    document.exitPointerLock = () => { record('exit', { stack: new Error().stack }); return exit(); };
    document.addEventListener('pointerlockchange', () => record('change', { locked: !!document.pointerLockElement }));
  });
  await page.goto('http://localhost:3000/?autostart=editor');
  await page.bringToFront();
  await page.waitForFunction(() => window.__Engine?.getEngineMode() === 'editor' && document.querySelector('.editor-dock-layout.is-active'), null, { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('transition-guard-overlay')?.style.display === 'none');
  for (let cycle = 1; cycle <= 2; cycle++) {
    await page.keyboard.press('p');
    await page.waitForFunction(() => window.__Engine.getEngineMode() === 'play' && window.lifecycleOrchestrator?.getPhase() === 'PLAY_ACTIVE', null, { timeout: 30000 });
    await page.waitForFunction(() => document.pointerLockElement === window.__Engine.getEngineRenderer().domElement, null, { timeout: 5000 });
    const before = await page.evaluate(() => {
      const controller = window.__Engine.getPlayController();
      window.__moveTrace = [];
      const router = window.__Engine.getInputRouter();
      for (const [label, target, method] of [
        ['router', router, 'handlePointerMove'],
        ['controller', controller, 'handlePointerMove'],
        ['ui-target', router, 'isUiTarget'],
        ['barrier', router, 'isPointerBarrierHit'],
        ['mode', router.gameModeHandler, 'handlePointerMove'],
      ]) {
        if (!target?.[method] || target[method].__traced) continue;
        const original = target[method];
        target[method] = function(event) {
          const result = original.call(this, event);
          const barriers = label === 'barrier' ? [...document.querySelectorAll('[data-pointer-barrier="true"]')].map(element => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return {
              id: element.id, className: element.className, tabIndex: element.tabIndex,
              visibility: style.visibility, display: style.display, pointerEvents: style.pointerEvents,
              hasOffsetParent: element.offsetParent !== null, rect: rect.toJSON(),
              containsCoordinates: rect.width > 0 && rect.height > 0 && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom,
            };
          }) : undefined;
          window.__moveTrace.push({ label, result, barriers, target: event.target?.id, clientX: event.clientX, clientY: event.clientY, movementX: event.movementX, movementY: event.movementY, rotation: controller.getViewRotation(), diagnostics: router.getDiagnostics(), guard: document.getElementById('transition-guard-overlay')?.style.display });
          return result;
        };
        target[method].__traced = true;
      }
      document.addEventListener('mousemove', event => window.__moveTrace.push({
        trusted: event.isTrusted, movementX: event.movementX, movementY: event.movementY,
        target: event.target?.id, lockedCanvas: document.pointerLockElement?.id,
        controllerLocked: controller.isMouseLocked(),
      }), { capture: true, once: true });
      return controller.getViewRotation();
    });
    await page.mouse.move(cycle === 1 ? 700 : 760, cycle === 1 ? 380 : 410);
    const result = await page.evaluate(({ before, cycle }) => ({ cycle, before, after: window.__Engine.getPlayController().getViewRotation(), locked: document.pointerLockElement === window.__Engine.getEngineRenderer().domElement, controllerLocked: window.__Engine.getPlayController().isMouseLocked(), movement: window.__moveTrace, focused: document.activeElement === window.__Engine.getEngineRenderer().domElement, trace: window.__lockTrace.splice(0) }), { before, cycle });
    console.log(JSON.stringify(result, null, 2));
    assert.ok(result.locked && result.controllerLocked && result.focused, `Cycle ${cycle}: canvas capture/focus missing`);
    assert.ok(result.movement.some(move => move.trusted && (move.movementX || move.movementY)), `Cycle ${cycle}: no native mouse delta`);
    assert.ok(result.after.x !== before.x || result.after.y !== before.y, `Cycle ${cycle}: mouse-look did not respond without a click`);
    const requestIndex = result.trace.findIndex(entry => entry.kind === 'request');
    assert.ok(requestIndex >= 0, `Cycle ${cycle}: missing capture request`);
    assert.ok(!result.trace.slice(requestIndex).some(entry => entry.kind === 'exit'), `Cycle ${cycle}: launch released pointer lock`);
    await page.keyboard.press('p');
    await page.waitForFunction(() => window.__Engine.getEngineMode() === 'editor' && document.getElementById('transition-guard-overlay')?.style.display === 'none', null, { timeout: 30000 });
  }
} finally {
  await browser.close();
}
