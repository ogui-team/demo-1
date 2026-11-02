/**
 * DebugMenu: F6-toggled debug UI for runtime diagnostics and toggles
 * 
 * Features:
 * - Toggle collider visibility
 * - Toggle performance metrics
 * - Toggle physics debug visualization
 * - Quick diagnostics display
 */

// The only static import this module has.
//
// Everything else here reaches the engine through `window.__Engine` and friends,
// deliberately: this file is loaded very early and the toggle-event names are
// duplicated as string literals for the same reason. `three` is the exception
// because a collider box is real geometry — a plain object would satisfy a test
// and show nothing on screen, which is the exact shape of a bug that looks
// covered and is not. `three` imports nothing of ours, so there is no cycle.
import * as THREE from 'three';

interface DebugState {
  performanceMetricsVisible: boolean;
  physicsDebugVisible: boolean;
  runtimeMixerVisible: boolean;
  /**
   * True once static collider boxes exist in the scene.
   *
   * Tracks EXISTENCE, not on/off. The meshes themselves carry the visible flag,
   * and the scene is the only authority on whether they survived — a runtime
   * reload or a level swap can remove them behind this module's back, and a
   * boolean kept in sync by hand would then promise a toggle that has nothing to
   * toggle.
   */
  collidersVisible: boolean;
}

interface GraphicsSettings {
  debugLevel: number;
  pixelSize: number;
  colorBits: number;
  ditherEnabled: boolean;
}

let debugState: DebugState = {
  performanceMetricsVisible: false,
  physicsDebugVisible: false,
  runtimeMixerVisible: false,
  collidersVisible: false,
};

/**
 * Toggle event names shared with the SDK plugins. Duplicated as string literals
 * so this module stays free of runtime/plugin imports (it is loaded very early).
 */
const RUNTIME_MIXER_TOGGLE_EVENT = 'debug:toggle-runtime-mixer';function dispatchToggleEvent(name: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(name));
}

let graphicsSettings: GraphicsSettings = {
  debugLevel: 2,
  pixelSize: 4.0,
  colorBits: 5.0,
  ditherEnabled: true,
};

let debugMenuVisible = false;
let debugMenuElement: HTMLDivElement | null = null;
/**
 * Last-rendered value signature, or null to force the next render.
 *
 * `updateDebugMenuContent` replaces the whole panel's `innerHTML`, so calling it
 * unconditionally ten times a second destroyed the range inputs inside it while
 * they were being dragged. Comparing the values that actually appear in the
 * panel means a rebuild only happens when the panel would look different.
 *
 * Reset by `initDebugMenu` and whenever the menu is (re)opened, so a
 * re-initialised menu never renders empty because the state happens to match.
 */
let debugMenuSignature: string | null = null;

/**
 * The F6 and Escape key handlers, kept so a re-`init` can replace them.
 *
 * They were inline anonymous functions, which meant every call to
 * `initDebugMenu` added another pair. Two calls and F6 toggled twice per
 * press — so the menu never opened — and neither could ever be removed.
 */
let debugMenuKeyHandler: ((e: KeyboardEvent) => void) | null = null;
let debugMenuEscapeHandler: ((e: KeyboardEvent) => void) | null = null;

export function initDebugMenu(): void {
  removeLegacyColliderDebugMeshes();
  debugMenuSignature = null;

  // Tearing the previous instance down first.
  //
  // `initDebugMenu` is called on runtime start, so a restart — or a test, or a
  // hot reload — reached this point with the old element still on the page. The
  // assignment below replaced the `debugMenuElement` reference, orphaning that
  // node in the DOM where it stayed visible and unreachable, and a second menu
  // was appended next to it. Both panels were then driven by the same state, so
  // the ghost rendered whatever the live one did.
  destroyDebugMenu();

  // Create debug menu HTML
  debugMenuElement = document.createElement('div');
  debugMenuElement.id = 'debug-menu';
  debugMenuElement.style.cssText = `
    position: fixed;
    top: 10px;
    right: 10px;
    background: rgba(40, 40, 40, 0.95);
    color: #e8e8e8;
    border: 1px solid #555;
    font-family: "Consolas", "Monaco", "Courier New", monospace;
    font-size: 12px;
    padding: 12px;
    border-radius: 4px;
    max-width: 320px;
    z-index: 10000;
    display: none;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
  `;

  document.body.appendChild(debugMenuElement);

  // Listen for F6 key.
  //
  // The handler used to be an inline anonymous function added on every call to
  // `initDebugMenu`, so a second call registered a second F6 listener. Both
  // then fired, `toggleDebugMenu` ran twice per press, and the menu never
  // opened at all. The listener is now stored so a re-init can replace it
  // instead of stacking on it.
  if (debugMenuKeyHandler) {
    window.removeEventListener('keydown', debugMenuKeyHandler);
  }
  debugMenuKeyHandler = (e: KeyboardEvent) => {
    if (e.key === 'F6' || e.code === 'F6') {
      e.preventDefault();
      toggleDebugMenu();
    }
  };
  window.addEventListener('keydown', debugMenuKeyHandler);

  // Escape closes, matching every other overlay in the runtime. F6 alone left a
  // user who opened the menu with the keyboard no way to close it with one.
  if (debugMenuEscapeHandler) {
    window.removeEventListener('keydown', debugMenuEscapeHandler);
  }
  debugMenuEscapeHandler = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && debugMenuVisible) {
      e.preventDefault();
      toggleDebugMenu();
    }
  };
  window.addEventListener('keydown', debugMenuEscapeHandler);

  console.log('[DEBUG_MENU] Initialized - Press F6 to toggle');
}

function removeLegacyColliderDebugMeshes(): void {
  try {
    const Engine = (window as any).__Engine;
    const scene = Engine?.getEngineScene?.();
    if (!scene) return;

    const staleMeshes: THREE.Object3D[] = [];
    scene.traverse((obj: THREE.Object3D) => {
      if (obj.userData?.debugType === 'staticCollider') {
        staleMeshes.push(obj);
      }
    });

    for (const mesh of staleMeshes) {
      mesh.parent?.remove(mesh);
      (mesh as THREE.Mesh).geometry?.dispose?.();
      const mat = (mesh as THREE.Mesh).material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose?.());
      else (mat as THREE.Material)?.dispose?.();
    }

    if (staleMeshes.length > 0) {
      console.log(`[DEBUG_MENU] Removed ${staleMeshes.length} legacy static collider debug meshes`);
    }
  } catch (err) {
    console.warn('[DEBUG_MENU] Failed to remove legacy collider debug meshes', err);
  }
}

/**
 * Shows the world's static collider boxes, or hides them if they are already up.
 *
 * Two modes, in this order, and the order is the behaviour rather than an
 * implementation detail:
 *
 * 1. Boxes already in the scene get their `visible` flipped. This is the path a
 *    second press takes, and it reads the SCENE rather than a boolean this
 *    module keeps — a level swap or a reload can remove the meshes without
 *    telling us, and a stale flag would then report "visible" for boxes that
 *    are gone.
 * 2. Nothing in the scene, so build the boxes from the collision authority. The
 *    authority is the source of truth for the layout; the boxes are a view of it
 *    and are deliberately not kept in sync, because a debug overlay that tracks
 *    the world is a second owner of the world's truth.
 *
 * `halfExtents` is a HALF-extent, so the box is twice it. Getting that wrong
 * produces boxes at exactly half size, which is visible on screen and easy to
 * mistake for a physics bug.
 */
export function toggleColliders(): void {
  try {
    const Engine = (window as any).__Engine;
    const scene = Engine?.getEngineScene?.() as THREE.Scene | undefined;
    if (!scene) {
      pushDebugLog('Engine scene unavailable — cannot show colliders.', 'error');
      return;
    }

    const existing: THREE.Object3D[] = [];
    scene.traverse((obj: THREE.Object3D) => {
      if (obj?.userData?.debugType === 'staticCollider') existing.push(obj);
    });

    if (existing.length > 0) {
      const nextVisible = !existing[0].visible;
      for (const mesh of existing) mesh.visible = nextVisible;
      debugState.collidersVisible = nextVisible;
      pushDebugLog(
        `Static colliders ${nextVisible ? 'VISIBLE' : 'HIDDEN'} (${existing.length} ${existing.length === 1 ? 'box' : 'boxes'})`,
      );
      updateDebugMenuContent();
      return;
    }

    const systemContext = Engine?.getSystemContext?.();
    const collisionAuthority = systemContext?.systems?.clientCollisionAuthoritySystem;
    if (!collisionAuthority?.getStaticLayout) {
      pushDebugLog('Collision authority unavailable — cannot read the static layout.', 'error');
      return;
    }

    const layout = collisionAuthority.getStaticLayout();
    const boxes = layout?.boxes ?? [];
    if (boxes.length === 0) {
      pushDebugLog('Collision authority reports no static boxes.', 'warn');
      return;
    }

    for (const box of boxes) {
      const geometry = new THREE.BoxGeometry(
        box.halfExtents.x * 2,
        box.halfExtents.y * 2,
        box.halfExtents.z * 2,
      );
      const material = new THREE.MeshBasicMaterial({
        color: 0xff6600,
        transparent: true,
        opacity: 0.25,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(box.position.x, box.position.y, box.position.z);
      mesh.name = `static_collider_${box.id}`;
      mesh.renderOrder = -2;
      mesh.visible = true;
      // The tag `removeLegacyColliderDebugMeshes` and the branch above both look
      // for. Without it the boxes are invisible to every later call: the next
      // press would find nothing, rebuild the whole set, and this would be a
      // button that only ever draws.
      mesh.userData.debugType = 'staticCollider';
      scene.add(mesh);
    }

    debugState.collidersVisible = true;
    pushDebugLog(`Static colliders VISIBLE (${boxes.length} ${boxes.length === 1 ? 'box' : 'boxes'})`);
    updateDebugMenuContent();
  } catch (err) {
    console.error('[DEBUG_MENU] toggleColliders error:', err);
    pushDebugLog('Failed to toggle colliders.', 'error');
  }
}

export function toggleDebugMenu(): void {
  debugMenuVisible = !debugMenuVisible;
  if (debugMenuElement) {
    debugMenuElement.style.display = debugMenuVisible ? 'block' : 'none';
    if (debugMenuVisible) {
      // Release pointer lock so the mouse cursor works on the debug buttons.
      if (document.pointerLockElement) {
        document.exitPointerLock();
      }
      // Force a fresh render. The signature guard in
      // `updateDebugMenuContent` would otherwise consider the panel already
      // correct and leave the previous session's content in place — including
      // any value that changed while the menu was closed.
      debugMenuSignature = null;
      updateDebugMenuContent();
    }
  }
}

function getHordeDebugInfo(): { hp: number; maxHp: number; registeredIds: string[]; localPlayerId: string; inventoryItems: string[] } {
  const Engine = (window as any).__Engine;
  const ds = (globalThis as any).__dummyEnemySystem;
  const localPlayerId: string = ds?.localPlayerId ?? '—';

  // Try to read health via HealthSystem from bootstrapState
  const bs = (window as any).__bootstrapState;
  const healthSystem = bs?.systems?.healthSystem;
  let hp = -1;
  let maxHp = -1;
  const registeredIds: string[] = [];

  if (healthSystem) {
    // Collect all registered IDs via iterating components map if exposed
    const comps: Map<string, any> | undefined = healthSystem['components'];
    if (comps) {
      for (const [id, comp] of comps) {
        registeredIds.push(id);
        if (id === localPlayerId || id.startsWith('player_') || id.startsWith('local_')) {
          hp = Math.round(comp.hp ?? -1);
          maxHp = Math.round(comp.maxHp ?? -1);
        }
      }
    }
  }

  const invMgr = Engine?.getInventoryGridManager?.();
  const inventoryItems = invMgr?.getInventory()?.items?.map((i: { itemId: string }) => i.itemId) ?? [];

  return { hp, maxHp, registeredIds, localPlayerId, inventoryItems };
}

export function updateDebugMenuContent(): void {
  if (!debugMenuElement) return;

  const horde = getHordeDebugInfo();
  const hpColor = horde.hp < 0 ? '#888' : horde.hp < 30 ? '#f44' : horde.hp < 60 ? '#fa0' : '#4f4';
  const idList = horde.registeredIds.length ? horde.registeredIds.join(', ') : '(none)';

  // Bails out when nothing that appears in the menu has changed.
  //
  // The FPS readout is deliberately NOT part of the signature. It moves every
  // single tick, and including it would make every signature unique, which
  // puts this function back where it started: ten wholesale `innerHTML` rebuilds
  // a second. The panel then updates on the next tick after anything actually
  // changes, which for a debug menu is immediate enough — the live numbers
  // settle one frame behind instead of the controls being unusable.
  const signature = [
    graphicsSettings.debugLevel,
    graphicsSettings.pixelSize,
    graphicsSettings.colorBits,
    graphicsSettings.ditherEnabled,
    horde.hp,
    horde.maxHp,
    horde.localPlayerId,
    horde.registeredIds.length,
    horde.inventoryItems.length,
    // The log is part of the rendered panel, so a new message has to count as
    // a change. Without this the log would only ever appear the next time
    // something else happened to change.
    debugLogLines.length,
    debugLogLines.length > 0 ? debugLogLines[debugLogLines.length - 1]?.text : '',
  ].join('|');

  if (debugMenuSignature === signature) return;
  debugMenuSignature = signature;

  // Read after the guard: this is the most expensive read in the function, and
  // on the ticks that render nothing there is no reason to perform it.
  const loopStats = (window as any).__Engine?.getGameLoopStats?.() ?? null;
  const fpsEstimate = loopStats?.fps != null ? Math.round(loopStats.fps) : '—';

  // GPU timer + frame cost breakdown (optional diagnostics). These reads are
  // cheap and guarded, so a missing renderer or an unsupported timer just
  // shows "n/a" instead of breaking the panel.
  const gpuReading = (window as any).__Engine?.getGpuTimerReading?.() ?? null;
  const gpuMs = gpuReading?.supported === true ? Number(gpuReading.gpuMs.toFixed(2)) : 'n/a';
  const gpuFps = gpuReading?.supported === true && gpuReading.impliedFps > 0 ? Math.round(gpuReading.impliedFps) : 'n/a';

  const frameCost = (window as any).__Engine?.getFrameCostBreakdown?.() ?? null;
  const topCost = frameCost?.breakdown?.[0];
  const topCostLabel = topCost ? `${topCost.name} ${topCost.avgMs.toFixed(2)}ms` : '—';

  debugMenuElement.innerHTML = `
    <div style="margin-bottom: 10px; border-bottom: 1px solid #555; padding-bottom: 8px;">
      <strong style="color: #fff;">DEBUG MENU (F6)</strong>
    </div>
    
    <!-- Graphics Settings Section -->
    <div style="margin-bottom: 10px; padding-bottom: 8px; border-bottom: 1px solid #555;">
      <div style="color: #0f0; font-weight: bold; margin-bottom: 6px;">GRAPHICS</div>
      
      <div style="margin-bottom: 6px; font-size: 11px; color: #aaa;">Level: <strong style="color: #fff;">${graphicsSettings.debugLevel}</strong></div>
      <div style="display: flex; gap: 3px; margin-bottom: 6px;">
        ${[0, 1, 2, 3, 4].map(level => `
          <button type="button" style="cursor: pointer; padding: 3px 6px; background: ${graphicsSettings.debugLevel === level ? '#4a4' : '#2a2a2a'}; border: 1px solid ${graphicsSettings.debugLevel === level ? '#4f4' : '#555'}; border-radius: 2px; font-size: 10px; color: ${graphicsSettings.debugLevel === level ? '#000' : '#888'}; font-weight: bold;" onclick="window.__debugSetGraphicsLevel(${level})">
            ${level}
          </button>
        `).join('')}
      </div>
      
      <div style="margin-bottom: 4px;">
        <label style="font-size: 11px; color: #aaa;">Pixel Size: <strong style="color: #fff;">${graphicsSettings.pixelSize.toFixed(1)}</strong></label>
        <input type="range" min="1" max="10" step="0.5" value="${graphicsSettings.pixelSize}" onchange="window.__debugSetPixelSize(this.value)" style="width: 100%; cursor: pointer;">
      </div>
      
      <div style="margin-bottom: 4px;">
        <label style="font-size: 11px; color: #aaa;">Color Bits: <strong style="color: #fff;">${graphicsSettings.colorBits.toFixed(1)}</strong></label>
        <input type="range" min="1" max="8" step="0.5" value="${graphicsSettings.colorBits}" onchange="window.__debugSetColorBits(this.value)" style="width: 100%; cursor: pointer;">
      </div>

      <div style="cursor: pointer; padding: 4px 6px; background: ${graphicsSettings.ditherEnabled ? '#4a4a4a' : '#2a2a2a'}; border: 1px solid ${graphicsSettings.ditherEnabled ? '#777' : '#555'}; border-radius: 2px; font-size: 11px;" onclick="window.__debugToggleDither()">
        <span style="color: ${graphicsSettings.ditherEnabled ? '#4f4' : '#888'};">[${graphicsSettings.ditherEnabled ? '✓' : ' '}]</span> Dithering
      </div>
    </div>
    
    <div style="margin-bottom: 6px;">
      <div style="cursor: pointer; padding: 6px; background: #2a2a2a; border: 1px solid #555; border-radius: 3px; font-weight: bold; color: #0f0;" onclick="window.__debugSpawnHealthPacks()" onmouseenter="this.style.background='#4a4a4a'" onmouseleave="this.style.background='#2a2a2a'">
        ▶ SPAWN 500 HEALTH PACKS
      </div>
    </div>

    <div style="margin-bottom: 6px;">
      <div style="cursor: pointer; padding: 4px 6px; background: ${debugState.collidersVisible ? '#1a4a4a' : '#2a2a2a'}; border: 1px solid ${debugState.collidersVisible ? '#366' : '#555'}; border-radius: 2px; font-size: 11px; color: ${debugState.collidersVisible ? '#8ff' : '#999'};" onclick="window.__debugToggleColliders()">
        <span style="color: ${debugState.collidersVisible ? '#4f4' : '#888'};">[${debugState.collidersVisible ? '✓' : ' '}]</span> Static Colliders
      </div>
    </div>

    <!-- HORDE DEBUG Section -->
    <div style="margin-bottom: 10px; padding-bottom: 8px; border-bottom: 1px solid #555; border-top: 1px solid #555; padding-top: 8px; margin-top: 8px;">
      <div style="color: #f80; font-weight: bold; margin-bottom: 6px;">HORDE DEBUG</div>

      <div style="font-size: 11px; margin-bottom: 6px; background: #1a1a1a; border-radius: 3px; padding: 5px;">
        <div>HP: <strong style="color:${hpColor}">${horde.hp < 0 ? '?' : horde.hp + ' / ' + horde.maxHp}</strong></div>
        <div style="color:#777; word-break:break-all;">localPlayerId: <span style="color:#aaa">${horde.localPlayerId}</span></div>
        <div style="color:#777; word-break:break-all;">health IDs: <span style="color:#aaa; font-size:10px">${idList}</span></div>
        <div style="color:#777; word-break:break-all;">inventory: <span style="color:#aaa; font-size:10px">${horde.inventoryItems.join(', ') || '(empty)'}</span></div>
      </div>

      <div style="display:flex; gap:4px; margin-bottom:5px; flex-wrap:wrap;">
        <div style="cursor:pointer; padding:4px 7px; background:#3a1a1a; border:1px solid #933; border-radius:3px; font-size:11px; color:#f88;" onclick="window.__debugApplyDamage(10)">-10 HP</div>
        <div style="cursor:pointer; padding:4px 7px; background:#3a1a1a; border:1px solid #933; border-radius:3px; font-size:11px; color:#f88;" onclick="window.__debugApplyDamage(25)">-25 HP</div>
        <div style="cursor:pointer; padding:4px 7px; background:#3a1a1a; border:1px solid #933; border-radius:3px; font-size:11px; color:#f88;" onclick="window.__debugApplyDamage(50)">-50 HP</div>
        <div style="cursor:pointer; padding:4px 7px; background:#1a3a1a; border:1px solid #393; border-radius:3px; font-size:11px; color:#8f8;" onclick="window.__debugHealFull()">HEAL</div>
      </div>

      <div style="display:flex; gap:4px; margin-bottom:5px; flex-wrap:wrap;">
        <div style="cursor:pointer; padding:4px 7px; background:#2a1a3a; border:1px solid #639; border-radius:3px; font-size:11px; color:#c8f;" onclick="window.__debugForceHordeInventory()">Force Horde Inv</div>
        <div style="cursor:pointer; padding:4px 7px; background:#2a1a3a; border:1px solid #639; border-radius:3px; font-size:11px; color:#c8f;" onclick="window.__debugForceRegisterPlayer()">Fix HP Reg</div>
      </div>

      <div style="display:flex; gap:4px; flex-wrap:wrap;">
        <div style="cursor:pointer; padding:4px 7px; background:#1a2a3a; border:1px solid #369; border-radius:3px; font-size:11px; color:#8cf;" onclick="window.__debugSpawnOneDummy()">+1 Zombie</div>
        <div style="cursor:pointer; padding:4px 7px; background:#2a2a1a; border:1px solid #663; border-radius:3px; font-size:11px; color:#ff8;" onclick="window.__debugKillAllDummies()">Kill All</div>
      <div style="cursor: pointer; padding: 4px 6px; background: #1a3a3a; border: 1px solid #363; border-radius: 3px; font-size: 11px; color: #8ff;" onclick="window.__debugStartHorde()">Start Horde</div>
      </div>
    </div>

    <!-- DEBUG MODULES Section -->
    <div style="margin-bottom: 10px; padding-bottom: 8px; border-top: 1px solid #555; padding-top: 8px; margin-top: 8px;">
      <div style="color: #6cf; font-weight: bold; margin-bottom: 6px;">DEBUG MODULES</div>

      <div style="display:flex; gap:4px; margin-bottom:5px; flex-wrap:wrap;">
        <div style="cursor:pointer; padding:4px 7px; background:${debugState.runtimeMixerVisible ? '#1a4a4a' : '#1a1a1a'}; border:1px solid #366; border-radius:3px; font-size:11px; color:${debugState.runtimeMixerVisible ? '#8ff' : '#999'};" onclick="window.__debugToggleRuntimeMixer()">Runtime Mixer</div>
      </div>
    </div>

    <div style="margin-top: 10px; padding-top: 8px; border-top: 1px solid #555; font-size: 11px; color: #999;">
      <div>FPS: <span style="color: #aaa;">${fpsEstimate}</span> · frame: <span style="color: #aaa;">${loopStats?.lastFrameMs != null ? loopStats.lastFrameMs.toFixed(1) + 'ms' : '—'}</span> · dropped: <span style="color: #aaa;">${loopStats?.droppedFrameCount ?? '—'}</span></div>
      <div>GPU: <span style="color: #aaa;">${gpuMs}ms</span> · implied: <span style="color: #aaa;">${gpuFps}fps</span> · top: <span style="color: #aaa;">${topCostLabel}</span></div>
    </div>

    <!-- Log output: the only place failures are reported in the interface. -->
    <div style="margin-top: 10px; border-top: 1px solid #555; padding-top: 8px;">
      <div style="color: #0f0; font-weight: bold; margin-bottom: 6px; font-size: 10px; letter-spacing: 1px;">LOG</div>
      ${debugLogLines.length === 0
        ? '<div style="font-size: 10px; color: #666;">(no messages yet)</div>'
        : debugLogLines.map((entry) => {
            const color = entry.level === 'error' ? '#ff6b6b' : entry.level === 'warn' ? '#e0b060' : '#9ad09a';
            const marker = entry.level === 'error' ? '✕' : entry.level === 'warn' ? '!' : '·';
            return `<div style="font-size: 10px; color: ${color}; line-height: 1.5;">${marker} ${entry.text}</div>`;
          }).join('')}
    </div>
  `;
}

// ── In-panel log ─────────────────────────────────────────────────────────────

/**
 * Appends a line to the menu's own output area.
 *
 * The menu reported failures exclusively through native `alert()` calls. That is
 * the worst possible channel for a tool that is already a floating panel: the
 * dialog belongs to the browser, not the application, it cannot be styled, it
 * steals focus, and it blocks the game loop until dismissed — so a routine
 * "system not ready yet" message froze the game to tell the user something they
 * could read more comfortably in the panel they were already looking at.
 *
 * The log keeps the same information and adds a history, so a failure that
 * scrolled past is still there.
 */
const DEBUG_LOG_LIMIT = 12;
const debugLogLines: Array<{ text: string; level: 'info' | 'warn' | 'error' }> = [];

function pushDebugLog(text: string, level: 'info' | 'warn' | 'error' = 'info'): void {
  debugLogLines.push({ text, level });
  while (debugLogLines.length > DEBUG_LOG_LIMIT) {
    debugLogLines.shift();
  }
  // The level still goes to the console, so a developer watching devtools sees
  // the same severity the panel is showing.
  if (level === 'error') console.error(`[DEBUG_MENU] ${text}`);
  else if (level === 'warn') console.warn(`[DEBUG_MENU] ${text}`);
}

export function togglePerformanceMetrics(): void {
  try {
    debugState.performanceMetricsVisible = !debugState.performanceMetricsVisible;
    pushDebugLog(
      `Performance metrics ${debugState.performanceMetricsVisible ? 'VISIBLE' : 'HIDDEN'}`,
    );
    updateDebugMenuContent();
  } catch (err) {
    console.error('[DEBUG_MENU] togglePerformanceMetrics error:', err);
  }
}

export function togglePhysicsDebug(): void {
  try {
    debugState.physicsDebugVisible = !debugState.physicsDebugVisible;
    pushDebugLog(`Physics debug ${debugState.physicsDebugVisible ? 'VISIBLE' : 'HIDDEN'}`);
    updateDebugMenuContent();
  } catch (err) {
    console.error('[DEBUG_MENU] togglePhysicsDebug error:', err);
  }
}

export function spawnHealthPacks(): void {
  console.log('[DEBUG_SPAWN] Starting health pack spawn...');
  
  try {
    // Get InventorySystem which is exposed globally
    const inventorySystem = (window as any).__InventorySystem;
    
    if (!inventorySystem) {
      console.error('[DEBUG_SPAWN] InventorySystem not available.');
      pushDebugLog('InventorySystem not ready. Make sure game is fully loaded.', 'error');
      return;
    }

    if (!inventorySystem.spawnPickup) {
      console.error('[DEBUG_SPAWN] spawnPickup method not found on InventorySystem');
      pushDebugLog('spawnPickup method unavailable.', 'error');
      return;
    }

    console.log('[DEBUG_SPAWN] Using InventorySystem.spawnPickup()...');
    const startTime = performance.now();

    // Spawn 500 health packs in grid formation around origin (16, 1, 16)
    // Grid spacing is 2.0 units per cell, so sqrt(500) ≈ 22x22 grid
    const gridSize = Math.ceil(Math.sqrt(500));
    const spacing = 2.0;
    const baseX = 16;
    const baseY = 1;
    const baseZ = 16;
    const offset = (gridSize * spacing) / 2;
    
    let spawnedCount = 0;
    
    for (let i = 0; i < gridSize && spawnedCount < 500; i++) {
      for (let j = 0; j < gridSize && spawnedCount < 500; j++) {
        const x = baseX - offset + (i * spacing);
        const y = baseY + (j % 3); // Vary height slightly to avoid z-fighting
        const z = baseZ - offset + (j * spacing);
        
        try {
          inventorySystem.spawnPickup('health_small', { x, y, z });
          spawnedCount++;
        } catch (err) {
          console.warn(`[DEBUG_SPAWN] Failed to spawn health pack at (${x}, ${y}, ${z}):`, err);
        }
      }
    }

    const duration = performance.now() - startTime;
    console.log(`[DEBUG_SPAWN] ✓ Complete! Spawned ${spawnedCount}/500 health packs in ${duration.toFixed(1)}ms`, {
      spawnedCount,
      totalAttempted: 500,
      durationMs: duration.toFixed(1),
    });
    // Reported in the panel as well: a spawn that partially failed is exactly
    // the outcome the user needs to see, and it is not something a console
    // line in a scrolled-away devtools tab communicates.
    pushDebugLog(
      spawnedCount === 500
        ? `Spawned 500 health packs in ${duration.toFixed(1)}ms`
        : `Spawned ${spawnedCount}/500 health packs — ${500 - spawnedCount} failed`,
      spawnedCount === 500 ? 'info' : 'warn',
    );

  } catch (err) {
    console.error('[DEBUG_SPAWN] Error spawning health packs:', err);
    pushDebugLog(`Spawn failed: ${err}`, 'error');
  }
  
  updateDebugMenuContent();
}

export function spawnBiteArmy(): void {
  console.log('[DEBUG_SPAWN] Starting bite army spawn (DUMMY ARMY)...');
  
  try {
    // Get DummyEnemySystem which is exposed in constructor
    const dummyEnemySystem = (globalThis as any).__dummyEnemySystem;
    
    if (!dummyEnemySystem) {
      console.error('[DEBUG_SPAWN] DummyEnemySystem not available. Available globals:', 
        Object.keys(window as any).filter(k => k.startsWith('__')).slice(0, 10)
      );
      pushDebugLog('Dummy spawn system not ready. Make sure game is fully loaded.', 'error');
      return;
    }

    if (!dummyEnemySystem.spawnArmy) {
      console.error('[DEBUG_SPAWN] spawnArmy method not found on DummyEnemySystem');
      pushDebugLog('Spawn method unavailable.', 'error');
      return;
    }

    console.log('[DEBUG_SPAWN] Using DummyEnemySystem.spawnArmy()...');
    const startTime = performance.now();

    // Spawn 500 dummies in grid formation around origin (16, 1, 16)
    // Grid spacing is 2.0 units per cell, so sqrt(500) ≈ 22x22 grid
    const handles = dummyEnemySystem.spawnArmy(
      500,
      { x: 16, y: 1, z: 16 },
      2.0  // spacing between entities
    );

    const duration = performance.now() - startTime;
    console.log(`[DEBUG_SPAWN] ✓ Complete! Spawned ${handles.length}/500 bites in ${duration.toFixed(1)}ms`, {
      spawnedCount: handles.length,
      totalAttempted: 500,
      durationMs: duration.toFixed(1),
    });

    // Enable idle-bob animation
    if (dummyEnemySystem.setIdleBobActive) {
      dummyEnemySystem.setIdleBobActive(true);
      console.log('[DEBUG_SPAWN] Idle-Bob animation enabled');
    }

    pushDebugLog(
      handles.length === 500
        ? `Spawned 500 dummies in ${duration.toFixed(1)}ms`
        : `Spawned ${handles.length}/500 dummies`,
      handles.length === 500 ? 'info' : 'warn',
    );
    
  } catch (err) {
    console.error('[DEBUG_SPAWN] Error spawning army:', err);
    pushDebugLog(`Spawn failed: ${err}`, 'error');
  }
  
  updateDebugMenuContent();
}


// Expose functions to window for onclick handlers
(window as any).__debugToggleMetrics = togglePerformanceMetrics;
(window as any).__debugTogglePhysics = togglePhysicsDebug;
(window as any).__debugSpawnBiteArmy = spawnBiteArmy;
(window as any).__debugSpawnHealthPacks = spawnHealthPacks;
(window as any).__debugMenuUpdateContent = updateDebugMenuContent;
(window as any).__graphicsSettings = graphicsSettings;

// Graphics settings handlers
//
// The mirror object is still updated, because it is what the menu renders from
// and what `__graphicsSettings` is read by elsewhere. But it is no longer the
// ONLY thing these do: three of the four handlers used to write a field into a
// local object and nothing else, so the slider moved, the panel reported the new
// value, and the renderer never changed. A control that reads as working and is
// not.
(window as any).__debugSetGraphicsLevel = (level: number) => {
  graphicsSettings.debugLevel = level;
  const config = (window as any).__debugGraphicsConfig;
  if (config) {
    config.setDebugLevel(level);
  }
  updateDebugMenuContent();
};

(window as any).__debugSetPixelSize = (value: string) => {
  const parsed = parseFloat(value);
  if (!Number.isFinite(parsed)) return;
  graphicsSettings.pixelSize = parsed;
  (window as any).__graphicsSettings = graphicsSettings;
  // `EngineRuntimeApi` exposes no pipeline pixel-size setter, so the value is
  // applied the same way the level slider applies its own: through the debug
  // graphics config, which is what `__debugSetGraphicsLevel` already drives.
  // A `setEnginePipelinePixelSize` call was tried here and does not exist.
  const config = (window as any).__debugGraphicsConfig;
  if (config?.setPixelSize) {
    config.setPixelSize(parsed);
  } else {
    console.warn('[DebugMenu] Pixel size: no debug graphics config available, mirror updated only');
  }
  updateDebugMenuContent();
};

(window as any).__debugSetColorBits = (value: string) => {
  const parsed = parseFloat(value);
  if (!Number.isFinite(parsed)) return;
  graphicsSettings.colorBits = parsed;
  (window as any).__graphicsSettings = graphicsSettings;
  Engine.setEnginePipelineColorBits?.(parsed);
  updateDebugMenuContent();
};

(window as any).__debugToggleDither = () => {
  graphicsSettings.ditherEnabled = !graphicsSettings.ditherEnabled;
  (window as any).__graphicsSettings = graphicsSettings;
  // Dithering is a 0..1 intensity on the pipeline, while the panel's control is
  // a boolean. The enable state is mapped to the two ends of that range so the
  // button and the renderer cannot disagree about what "on" means.
  Engine.setEnginePipelineDithering?.(graphicsSettings.ditherEnabled ? 1 : 0);
  updateDebugMenuContent();
};

// Auto-update debug menu every 100ms when visible.
//
// The refresh is SUSPENDED while the user is interacting with a widget inside
// the menu.
//
// This function replaces the menu's entire `innerHTML` every tick. That means
// the range inputs inside it are destroyed and rebuilt ten times a second, and
// an in-progress drag is cancelled mid-gesture: the thumb snaps back to wherever
// the rebuild put it and the release lands on a detached element, so the value
// never commits. It also drops focus, hover states and text selection.
//
// Rebuilding the panel incrementally instead of wholesale is the real fix, and
// it is a large change to a file that currently has no component structure at
// all. Until then, not refreshing while the user is inside the menu turns a
// broken control into a control that only updates in a slightly stale way —
// which is the better trade, and the one a user cannot tell is broken.
function isDebugMenuInteractionActive(): boolean {
  if (!debugMenuElement || !debugMenuElement.contains(document.activeElement)) {
    return false;
  }
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  // Any focused widget means the user is here. Also covers a drag that began
  // before focus landed, because a pointerdown on an input focuses it first.
  return active.matches('input, select, textarea, button, [contenteditable="true"]');
}

/**
 * Handle of the 10 Hz refresh, kept so it can be stopped.
 *
 * The interval used to be created at module scope and its return value thrown
 * away, so nothing in the file could ever clear it. A second `initDebugMenu()`
 * — from a re-initialised runtime, a test, or a hot reload — added another one
 * on top, and both ran for the life of the page.
 */
let debugMenuRefreshHandle: ReturnType<typeof Engine.timer.setInterval> | null = null;

/** Stops the refresh and removes every listener this module installed. */
export function destroyDebugMenu(): void {
  if (debugMenuRefreshHandle !== null) {
    Engine.timer.clearInterval(debugMenuRefreshHandle);
    debugMenuRefreshHandle = null;
  }
  if (debugMenuKeyHandler) {
    window.removeEventListener('keydown', debugMenuKeyHandler);
    debugMenuKeyHandler = null;
  }
  if (debugMenuEscapeHandler) {
    window.removeEventListener('keydown', debugMenuEscapeHandler);
    debugMenuEscapeHandler = null;
  }
  if (debugMenuElement) {
    debugMenuElement.remove();
    debugMenuElement = null;
  }
  // The collider boxes are OUR meshes, so they are our leak: `destroyDebugMenu`
  // runs on every runtime restart, and a debug overlay that leaves a box per
  // static collider behind is invisible until someone counts the draw calls.
  // `removeLegacyColliderDebugMeshes` finds them by the same tag it was written
  // to clean up, which is exactly why `toggleColliders` sets it.
  removeLegacyColliderDebugMeshes();
  debugState.collidersVisible = false;
  debugMenuVisible = false;
  debugMenuSignature = null;
}

function startDebugMenuRefresh(): void {
  if (debugMenuRefreshHandle !== null) return;
  debugMenuRefreshHandle = Engine.timer.setInterval(() => {
    if (debugMenuVisible && debugMenuElement && !isDebugMenuInteractionActive()) {
      updateDebugMenuContent();
    }
  }, 100);
}

startDebugMenuRefresh();

// ── HORDE DEBUG ACTIONS ───────────────────────────────────────────────────

(window as any).__debugApplyDamage = (amount: number) => {
  const bs = (window as any).__bootstrapState;
  const hs = bs?.systems?.healthSystem;
  const ds = (globalThis as any).__dummyEnemySystem;
  const targetId = ds?.localPlayerId;
  if (!hs || !targetId) {
    console.warn('[DebugMenu] Cannot apply damage — healthSystem or localPlayerId not ready. bs=', bs, 'ds=', ds);
    return;
  }
  const result = hs.applyDamage(targetId, { amount, type: 'debug', sourceId: 'debug_menu' });
  console.log(`[DebugMenu] Applied ${amount} dmg to "${targetId}" → effective=${result}`);
  updateDebugMenuContent();
};

(window as any).__debugHealFull = () => {
  const bs = (window as any).__bootstrapState;
  const hs = bs?.systems?.healthSystem;
  const ds = (globalThis as any).__dummyEnemySystem;
  const targetId = ds?.localPlayerId;
  if (!hs || !targetId) { console.warn('[DebugMenu] Cannot heal — not ready'); return; }
  const comp = hs['components']?.get(targetId);
  if (comp) { comp.hp = comp.maxHp; comp.isDead = false; hs['_syncToState']?.(targetId); hs['_notify']?.(); }
  console.log(`[DebugMenu] Healed "${targetId}" to full`);
  updateDebugMenuContent();
};

(window as any).__debugForceRegisterPlayer = () => {
  const bs = (window as any).__bootstrapState;
  const hs = bs?.systems?.healthSystem;
  const ds = (globalThis as any).__dummyEnemySystem;
  const targetId = ds?.localPlayerId;
  if (!hs || !targetId) { console.warn('[DebugMenu] Not ready'); return; }
  if (!hs.get?.(targetId)) {
    hs.register(targetId, { maxHp: 100, armor: 0, revivable: true });
    console.log(`[DebugMenu] Registered "${targetId}" in HealthSystem`);
  } else {
    console.log(`[DebugMenu] "${targetId}" already registered`);
  }
  updateDebugMenuContent();
};

(window as any).__debugForceHordeInventory = () => {
  const Engine = (window as any).__Engine;
  const igm = Engine?.getInventoryGridManager?.();
  const ds = (globalThis as any).__dummyEnemySystem;
  const playerId = ds?.localPlayerId ?? 'local_freeplay_player';
  if (!igm) { console.warn('[DebugMenu] InventoryGridManager not ready'); return; }
  igm.initOffline(playerId, ['debug_fireball', 'weapon_shotgun', 'weapon_pistol'])
    .then(() => { console.log('[DebugMenu] Horde inventory forced'); updateDebugMenuContent(); });
};

(window as any).__debugSpawnOneDummy = () => {
  const ds = (globalThis as any).__dummyEnemySystem;
  if (!ds?.spawnRandomDummy) { console.warn('[DebugMenu] DummyEnemySystem not ready'); return; }
  const Engine = (window as any).__Engine;
  const em = Engine?.getEntityManager?.();
  const localEnt = em?.getEntities?.()?.find?.((e: { hasComponent?: (name: string) => boolean }) => e.hasComponent?.('localPlayer'));
  const pos = localEnt?.getComponent?.('position') ?? { x: 5, y: 1, z: 5 };
  // The Z is passed. `ds` is `any`, so a missing argument here produced no
  // compile error at all — it produced `undefined + offsetZ`, i.e. a mob spawned
  // at `z = NaN`: invisible, unpathable, and holding a kernel dense slot for
  // the rest of the session, with nothing logged. The two-argument call looked
  // correct because the X offset was applied and there was no reason to look at
  // the third parameter.
  ds.spawnRandomDummy(pos.x ?? 5, pos.y ?? 1, pos.z ?? 5);
  console.log('[DebugMenu] Spawned 1 zombie');
  updateDebugMenuContent();
};

(window as any).__debugKillAllDummies = () => {
  const ds = (globalThis as any).__dummyEnemySystem;
  if (!ds) { console.warn('[DebugMenu] DummyEnemySystem not ready'); return; }
  const active: unknown[] = ds.getActiveDummies?.() ?? [];
  active.forEach((d: unknown) => ds['killDummy']?.((d as { handle?: unknown })?.handle));
  console.log(`[DebugMenu] Killed ${active.length} dummies`);
  updateDebugMenuContent();
};

(window as any).__debugStartHorde = () => {
  const glc = (window as any).__gameLaunchCoordinator;
  if (glc?.startHorde) { glc.startHorde(); }
  else { console.warn('[DebugMenu] gameLaunchCoordinator.startHorde not available'); }
};

(window as any).__debugToggleColliders = () => {
  toggleColliders();
};

(window as any).__debugToggleRuntimeMixer = () => {
  debugState.runtimeMixerVisible = !debugState.runtimeMixerVisible;
  dispatchToggleEvent(RUNTIME_MIXER_TOGGLE_EVENT);
  updateDebugMenuContent();
  console.log(`[DebugMenu] Runtime Mixer ${debugState.runtimeMixerVisible ? 'requested ON' : 'requested OFF'}`);
};
