/**
 * 4-runtime/diagnostics/hub/hubUi.ts
 *
 * Phase 3 — Hub UI mounting & gatekeeping.
 *
 * Vanilla DOM only (no frameworks, no canvas — keeps clear of the WebGL
 * pipeline). Zero-alloc updates: cell nodes are created once and textContent
 * is updated in place; no innerHTML churn while polling.
 *
 * Mount lifecycle:
 * - Gated strictly behind ?debug=hub (bootstrap wires the dynamic import).
 * - Ctrl+Shift+D toggles the panel.
 * - dispose() removes every listener, node and timer — teardown-integrity
 *   requirement: 0 leftover listeners on window/document.
 *
 * The CI surface lives on window.__diagnosticsHub (pure data in/out), never
 * on the DOM: Playwright reads getSnapshot()/runChecks(), the UI is only a
 * consumer.
 */

import { readRuntimeDiagnosticSnapshot, createHubSnapshotPoller, type RuntimeDiagnosticSnapshot } from './hubSnapshot';
import { runHubChecks, checkFrameAdvance, checkClockAdvance, type CheckResult, type DeltaSample } from './hubChecks';
import { mountDiagnosticsHubApi, getDiagnosticsHubApi } from './hubApi';

const POLL_INTERVAL_MS = 500;
const HUB_ID = 'diagnostics-hub-root';

export interface HubApi {
  getSnapshot(): RuntimeDiagnosticSnapshot;
  runChecks(): { snapshot: RuntimeDiagnosticSnapshot; results: CheckResult[] };
  dispose(): void;
}

let hubInstance: { api: HubApi; dispose(): void } | null = null;

export function mountDiagnosticsHub(): HubApi | null {
  if (document.getElementById(HUB_ID) !== null) return null;
  if (hubInstance) return hubInstance.api;

  // ── DOM skeleton (created once) ──────────────────────────────────────────
  const root = document.createElement('div');
  root.id = HUB_ID;
  root.style.cssText = [
    'position:fixed',
    'top:10px',
    'left:10px',
    'width:340px',
    'max-height:80vh',
    'overflow:auto',
    'background:rgba(12,12,14,0.96)',
    'border:1px solid #3a3a44',
    'color:#d8d8e0',
    'font:11px/1.5 "Courier New",monospace',
    'padding:10px 12px',
    'z-index:11000',
    'box-sizing:border-box',
  ].join(';');

  const header = document.createElement('div');
  header.style.cssText = 'color:#8ff;font-weight:bold;letter-spacing:1px;margin-bottom:6px;';
  header.textContent = 'DIAGNOSTICS HUB (Ctrl+Shift+D)';
  root.appendChild(header);

  const tabRow = document.createElement('div');
  tabRow.style.cssText = 'display:flex;gap:4px;margin-bottom:8px;border-bottom:1px solid #333;padding-bottom:6px;';
  root.appendChild(tabRow);

  const TABS = ['Overview', 'Loop', 'Network', 'Input', 'Tests'] as const;
  const tabContents = new Map<string, HTMLDivElement>();
  const tabButtons: HTMLButtonElement[] = [];

  for (const tab of TABS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = tab;
    button.style.cssText = 'padding:3px 8px;background:#1c1c22;border:1px solid #3a3a44;color:#9a9aa4;cursor:pointer;font:inherit;';
    button.addEventListener('click', () => selectTab(tab));
    tabRow.appendChild(button);
    tabButtons.push(button);

    const content = document.createElement('div');
    content.style.display = 'none';
    root.appendChild(content);
    tabContents.set(tab, content);
  }

  // ── zero-alloc cell renderers ─────────────────────────────────────────────
  interface Cell { row: HTMLDivElement; value: HTMLSpanElement; status?: HTMLSpanElement }
  const cells = new Map<string, Cell>();

  function kvCell(container: HTMLDivElement, key: string): Cell {
    let cell = cells.get(key);
    if (!cell) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:space-between;gap:8px;';
      const label = document.createElement('span');
      label.textContent = `${key}:`;
      label.style.color = '#77778a';
      const value = document.createElement('span');
      value.style.color = '#c8c8d4';
      row.appendChild(label);
      row.appendChild(value);
      container.appendChild(row);
      cell = { row, value };
      cells.set(key, cell);
    }
    return cell;
  }

  function renderKV(container: HTMLDivElement, key: string, value: string): void {
    const cell = kvCell(container, key);
    if (cell.value.textContent !== value) cell.value.textContent = value;
  }

  function renderCheckRow(container: HTMLDivElement, result: CheckResult): void {
    const key = `check:${result.id}`;
    let cell = cells.get(key);
    if (!cell) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:6px;align-items:baseline;justify-content:space-between;';
      const status = document.createElement('span');
      status.style.fontWeight = 'bold';
      const label = document.createElement('span');
      label.style.cssText = 'flex:1;color:#b8b8c4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      row.appendChild(status);
      row.appendChild(label);
      container.appendChild(row);
      cell = { row, value: label, status };
      cells.set(key, cell);
    }
    const text = result.status === 'pass' ? 'PASS' : result.status === 'fail' ? 'FAIL' : '····';
    if (cell.status && cell.status.textContent !== text) {
      cell.status.textContent = text;
      cell.status.style.color = result.status === 'pass' ? '#4f4' : result.status === 'fail' ? '#f44' : '#888';
    }
    if (cell.value.textContent !== result.label) cell.value.textContent = result.label;
  }

  function selectTab(tab: string): void {
    for (const [name, content] of tabContents) {
      content.style.display = name === tab ? 'block' : 'none';
    }
    tabButtons.forEach((button, index) => {
      const active = TABS[index] === tab;
      button.style.background = active ? '#2c3a2c' : '#1c1c22';
      button.style.color = active ? '#8f8' : '#9a9aa4';
    });
  }

  function fmt(value: number | null | undefined, suffix = ''): string {
    if (value === null || value === undefined) return '—';
    const rounded = Math.abs(value) >= 100 ? Math.round(value) : Number(value.toFixed(2));
    return `${rounded}${suffix}`;
  }

  // ── tab renderers ──────────────────────────────────────────────────────────
  function renderOverview(container: HTMLDivElement, s: RuntimeDiagnosticSnapshot, results: CheckResult[]): void {
    const pass = results.filter((r) => r.status === 'pass').length;
    const fail = results.filter((r) => r.status === 'fail').length;
    renderKV(container, 'appState', s.boot.appState ?? '—');
    renderKV(container, 'lifecyclePhase', s.boot.lifecyclePhase ?? '—');
    renderKV(container, 'checks', `${pass} pass / ${fail} fail`);
    renderKV(container, 'heapMB', fmt(s.resourceUsage.jsHeapMb));
    renderKV(container, 'entities', fmt(s.entities.count));
  }

  function renderLoop(container: HTMLDivElement, s: RuntimeDiagnosticSnapshot): void {
    renderKV(container, 'running', String(s.loop.running));
    renderKV(container, 'frameIndex', fmt(s.loop.frameIndex));
    renderKV(container, 'fps', fmt(s.loop.fps));
    renderKV(container, 'frameMs', fmt(s.loop.lastFrameMs, 'ms'));
    renderKV(container, 'updateMs', fmt(s.loop.lastUpdateMs, 'ms'));
    renderKV(container, 'renderMs', fmt(s.loop.lastRenderMs, 'ms'));
    renderKV(container, 'dropped', fmt(s.loop.droppedFrameCount));
    renderKV(container, 'engineTime', fmt(s.clock.engineTimeNow));
    renderKV(container, 'shimActive', String(s.clock.determinismShimActive));
  }

  function renderNetwork(container: HTMLDivElement, s: RuntimeDiagnosticSnapshot): void {
    renderKV(container, 'exposed', String(s.network.mpRuntimeExposed));
    renderKV(container, 'connected', String(s.network.connected));
    renderKV(container, 'inGame', String(s.network.inGame));
    renderKV(container, 'playerId', s.network.playerId ?? '—');
    renderKV(container, 'roomId', s.network.roomId ?? '—');
    renderKV(container, 'pingMs', fmt(s.network.pingMs));
    renderKV(container, 'pktsIn/s', fmt(s.network.packetsInPerSec));
    renderKV(container, 'pktsOut/s', fmt(s.network.packetsOutPerSec));
  }

  function renderInput(container: HTMLDivElement, s: RuntimeDiagnosticSnapshot): void {
    renderKV(container, 'context', s.input.context ?? '—');
    renderKV(container, 'inputEnabled', String(s.input.inputEnabled));
    renderKV(container, 'gateRemainingMs', fmt(s.input.inputGateRemainingMs, 'ms'));
    renderKV(container, 'pointerLocked', String(s.input.pointerLocked));
    renderKV(container, 'pcEnabled', String(s.input.playControllerEnabled));
    renderKV(container, 'pcBoundEntity', s.input.playControllerBoundEntityId ?? '—');
    renderKV(container, 'pressedKeys', fmt(s.input.pressedKeyCount));
    renderKV(container, 'totalKeyDown', fmt(s.input.totalKeyDownCount));
  }

  function renderTests(container: HTMLDivElement, results: CheckResult[]): void {
    for (const result of results) renderCheckRow(container, result);
  }

  // ── poll cycle ────────────────────────────────────────────────────────────
  let previousSnapshot: RuntimeDiagnosticSnapshot | null = null;
  let previousCaptureWallMs = 0;

  function refresh(): void {
    const snapshot = readRuntimeDiagnosticSnapshot();
    const wallNow = Date.now();
    const results = runHubChecks(snapshot);

    if (previousSnapshot) {
      const delta: DeltaSample = {
        before: previousSnapshot,
        after: snapshot,
        elapsedMs: previousCaptureWallMs ? wallNow - previousCaptureWallMs : 0,
      };
      results.push(checkFrameAdvance(delta));
      results.push(checkClockAdvance(delta));
    }

    renderOverview(tabContents.get('Overview') as HTMLDivElement, snapshot, results);
    renderLoop(tabContents.get('Loop') as HTMLDivElement, snapshot);
    renderNetwork(tabContents.get('Network') as HTMLDivElement, snapshot);
    renderInput(tabContents.get('Input') as HTMLDivElement, snapshot);
    renderTests(tabContents.get('Tests') as HTMLDivElement, results);

    previousSnapshot = snapshot;
    previousCaptureWallMs = wallNow;
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  const keyHandler = (event: KeyboardEvent): void => {
    if (event.ctrlKey && event.shiftKey && (event.code === 'KeyD' || event.key.toLowerCase() === 'd')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (root.style.display === 'none') {
        root.style.display = 'block';
        refresh();
      } else {
        root.style.display = 'none';
      }
    }
  };

  function disposeHub(): void {
    poller.dispose();
    document.removeEventListener('keydown', keyHandler, true);
    root.remove();
    cells.clear();
    previousSnapshot = null;
    hubInstance = null;
    // Release the shared data surface mounted alongside the UI.
    getDiagnosticsHubApi()?.dispose();
  }

  const api: HubApi = {
    getSnapshot: () => readRuntimeDiagnosticSnapshot(),
    runChecks: () => {
      const snapshot = readRuntimeDiagnosticSnapshot();
      return { snapshot, results: runHubChecks(snapshot) };
    },
    dispose: disposeHub,
  };

  document.addEventListener('keydown', keyHandler, true);
  document.body.appendChild(root);

  const poller = createHubSnapshotPoller(() => {
    if (root.style.display !== 'none') refresh();
  }, POLL_INTERVAL_MS);

  selectTab('Overview');
  refresh();

  hubInstance = { api, dispose: disposeHub };
  // The CI data surface is mounted by the same link — UI and API share one
  // window.__diagnosticsHub instance (single source of truth).
  mountDiagnosticsHubApi();
  console.log('[DiagnosticsHub] Mounted — Ctrl+Shift+D toggles; window.__diagnosticsHub is the CI surface');
  return api;
}

export function disposeDiagnosticsHub(): void {
  hubInstance?.dispose();
}
