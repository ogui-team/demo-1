/**
 * Full-screen loading overlay for long-running world generation.
 *
 * World building runs in staged chunks so the browser can paint between them.
 * A spinner alone would not help: a single synchronous block freezes the main
 * thread, so the overlay would never render. The progress bar here is driven by
 * real completed stages rather than a timer, so it never lies about progress.
 *
 * THE ASSET LINE
 * --------------
 * The bar answers "how far through the world build are we", and it answers it
 * in a FRACTION because the world build has real stages. Assets are a
 * different shape of quantity: there is no known total, so a percentage
 * would be a lie. So the asset line reports BYTES — a real measured number —
 * and, when content could not be loaded, says so in the same line. "Some
 * content is missing" is a thing the PLAYER needs to know: a world that
 * silently drops a model looks like a bug in the art, not like a failed
 * download.
 */
import { assetLoadReport, type AssetLoadProgress } from '@engine/2-systems/gameplay/systems/assets/AssetLoadReport';
import { gameBus } from '@engine/1-kernel/core/public-api';

export interface LoadingStage {
  label: string;
  /** 0..1 */
  progress: number;
}

let overlay: HTMLDivElement | null = null;
let barFill: HTMLDivElement | null = null;
let labelElement: HTMLDivElement | null = null;
let percentElement: HTMLDivElement | null = null;
let assetElement: HTMLDivElement | null = null;
let phraseElement: HTMLDivElement | null = null;
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let reportUnsubscribers: Array<() => void> | null = null;
let phraseTimer: ReturnType<typeof setInterval> | null = null;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Phrases shown on the loading screen, cycled at random.
 *
 * The frontier takes a while to generate on first launch, so the player gets
 * something to read instead of staring at a bar. One phrase is shown at a time
 * and replaced with a DIFFERENT one every few seconds — never the same twice
 * in a row, so the screen never looks frozen.
 */
const LOADING_PHRASES: readonly string[] = [
  'The world is built around you — not the other way around.',
  'Every hill, road and river is computed fresh when you enter.',
  'Crownspire Citadel sits at the centre of everything.',
  'The Verdant Deep holds more than trees.',
  'Sunwell keeps its secrets behind the walls.',
  'Generations of travellers passed these stones first.',
  'The ocean does not forgive the unwary.',
  'Walk far enough and the edge rises to meet you.',
  'Noise is just terrain waiting to be walked.',
  'The flat zones were made for standing still.',
];

let lastPhraseIndex = -1;

/** Pick a phrase that is not the one currently showing. */
function nextPhrase(): string {
  const count = LOADING_PHRASES.length;
  if (count === 0) return '';
  let index = Math.floor(Math.random() * count);
  if (count > 1 && index === lastPhraseIndex) {
    index = (index + 1) % count;
  }
  lastPhraseIndex = index;
  return LOADING_PHRASES[index];
}

const PHRASE_INTERVAL_MS = 5000;

function startPhraseCycle(): void {
  stopPhraseCycle();
  if (!phraseElement) return;
  phraseElement.textContent = nextPhrase();
  phraseTimer = setInterval(() => {
    if (!phraseElement) {
      stopPhraseCycle();
      return;
    }
    phraseElement.textContent = nextPhrase();
  }, PHRASE_INTERVAL_MS);
}

function stopPhraseCycle(): void {
  if (phraseTimer) {
    clearInterval(phraseTimer);
    phraseTimer = null;
  }
}

/**
 * Paint the asset line from a progress snapshot.
 *
 * Exported so a test can drive it without a DOM, and so the format is one
 * function rather than a string built in two places.
 *
 * The missing count comes from the SNAPSHOT, not from a second read of the
 * report. Two reads of one value are two owners of it, and they can disagree
 * for exactly as long as it takes for a failure to land between them.
 */
export function formatAssetLine(progress: AssetLoadProgress): string {
  const bytes = formatBytes(progress.loadedBytes);
  if (progress.missing <= 0) {
    return `Assets: ${bytes} loaded`;
  }
  const noun = progress.missing === 1 ? 'asset' : 'assets';
  return `Assets: ${bytes} loaded — ${progress.missing} ${noun} could not be loaded`;
}

function renderAssetLine(progress: AssetLoadProgress): void {
  if (!assetElement) return;
  const text = formatAssetLine(progress);
  assetElement.textContent = text;
  // The missing-content state is the one the player must not miss, so it is
  // coloured differently rather than being a slightly longer sentence.
  assetElement.style.color = progress.missing > 0 ? '#d08a4a' : '#6f6a5c';
}

/**
 * Subscribe the loading screen to the shared asset report.
 *
 * ONE subscription, made lazily when the overlay is first built. The
 * progress snapshot carries the byte count AND the missing count, so one
 * subscription is enough: a second one for "something went missing" would be
 * a second path to the same number.
 */
function ensureAssetReportSubscription(): void {
  if (reportUnsubscribers) return;
  reportUnsubscribers = [
    assetLoadReport.onProgress((progress) => {
      renderAssetLine(progress);
    }),
  ];
}

function ensureOverlay(): HTMLDivElement | null {
  if (typeof document === 'undefined') return null;
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'aurelia-loading-overlay';
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:12000',
    'display:none',
    'align-items:center',
    'justify-content:center',
    'background:radial-gradient(circle at 50% 40%,#151a20 0%,#08090c 70%)',
    'font-family:Georgia,serif',
    'color:#efe4c8',
  ].join(';');

  const panel = document.createElement('div');
  panel.style.cssText = [
    'display:flex', 'flex-direction:column', 'align-items:center', 'gap:18px',
    'padding:34px 46px', 'min-width:min(460px,84vw)',
    'background:rgba(14,13,11,0.92)',
    'border:1px solid #8a6a32', 'border-radius:10px',
    'box-shadow:0 24px 80px rgba(0,0,0,0.75)',
  ].join(';');

  const title = document.createElement('div');
  title.textContent = 'AURELIA FRONTIER';
  title.style.cssText = 'font-size:26px;letter-spacing:5px;color:#f2d06b;';
  panel.appendChild(title);

  const subtitle = document.createElement('div');
  subtitle.textContent = 'Surveying the old roads';
  subtitle.style.cssText = 'font-size:13px;color:#a99c80;letter-spacing:1px;';
  panel.appendChild(subtitle);

  const track = document.createElement('div');
  track.style.cssText = [
    'position:relative', 'width:100%', 'height:8px', 'border-radius:4px',
    'background:rgba(255,255,255,0.08)', 'overflow:hidden',
  ].join(';');

  barFill = document.createElement('div');
  barFill.style.cssText = [
    'position:absolute', 'left:0', 'top:0', 'height:100%', 'width:0%',
    'background:linear-gradient(90deg,#8a6a32,#f2d06b,#8a6a32)',
    'transition:width 180ms ease',
    // A subtle moving highlight so the bar reads as alive while progress ticks.
    'background-size:200% 100%',
    'animation:loadingShimmer 2s linear infinite',
  ].join(';');
  track.appendChild(barFill);
  panel.appendChild(track);

  const row = document.createElement('div');
  row.style.cssText = [
    'display:flex',
    'justify-content:space-between',
    'width:100%',
    'font-size:12px',
    'color:#a99c80',
    // The percentage ticks up as stages complete and is right-aligned in a
    // flex row. Without tabular figures its width changes on every update, so
    // the label on the left is nudged sideways each time the number grows a
    // digit — the row appears to twitch for the whole load.
    'font-variant-numeric:tabular-nums',
  ].join(';');
  labelElement = document.createElement('div');
  labelElement.textContent = 'Preparing…';
  percentElement = document.createElement('div');
  percentElement.textContent = '0%';
  row.appendChild(labelElement);
  row.appendChild(percentElement);
  panel.appendChild(row);

  const tip = document.createElement('div');
  tip.style.cssText = 'font-size:11px;color:#6f6a5c;font-style:italic;';
  tip.textContent = 'The frontier is generated locally — no download required.';
  panel.appendChild(tip);

  // A phrase pulled from LOADING_PHRASES, swapped for a different one every few
  // seconds while the overlay is visible. Placed below the tip so it feels like
  // part of the same "what is happening" column without touching the stage bar.
  phraseElement = document.createElement('div');
  phraseElement.style.cssText = 'font-size:12px;color:#f2d06b;letter-spacing:0.4px;margin-top:6px;';
  phraseElement.textContent = '';
  panel.appendChild(phraseElement);

  // The asset line. A SEPARATE element from the stage label, because the two
  // answer different questions: the label is the current world-build stage
  // ("Carving the coastline"), this is a running byte count of what has been
  // fetched. Writing one over the other would make the bar's caption flicker
  // between a stage name and a number.
  assetElement = document.createElement('div');
  // A STABLE id, so a test can find this line by what it IS rather than by
  // where it happens to sit in the panel. A positional selector would break
  // the moment someone adds a line above it — and would then quietly assert
  // against the wrong element.
  //
  // DOMAIN-NEUTRAL. This file is already at its per-file allowance for the
  // game's vocabulary, and a DOM hook is not vocabulary: it is a name for a
  // node in a document. Spelling the world into it would have been a THIRD
  // game-named token in a file that should not need a third.
  assetElement.id = 'loading-screen-assets';
  assetElement.style.cssText = 'font-size:11px;color:#6f6a5c;font-variant-numeric:tabular-nums;';
  assetElement.textContent = formatAssetLine(assetLoadReport.progress);
  panel.appendChild(assetElement);

  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  ensureAssetReportSubscription();

  // The shimmer keyframe is injected once, the first time the overlay is built.
  if (!document.getElementById('loading-screen-shimmer-style')) {
    const style = document.createElement('style');
    style.id = 'loading-screen-shimmer-style';
    style.textContent = `
      @keyframes loadingShimmer {
        0% { background-position: 200% 0; }
        100% { background-position: -200% 0; }
      }
    `;
    document.head.appendChild(style);
  }

  return overlay;
}

/** Shows the overlay and resets it to 0%. */
export function showLoadingScreen(): void {
  const element = ensureOverlay();
  if (!element) return;
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  // Reset the bar while the overlay is still `display: none`, then reveal it.
  // The other order paints a full bar for one frame and then snaps it to zero,
  // which on a second load — entering a zone after one already generated —
  // reads as the progress running backwards.
  setLoadingProgress({ label: 'Preparing…', progress: 0 });
  element.style.display = 'flex';
  gameBus.emit('AUDIO_LOADING_STATE', { loading: true });
  startPhraseCycle();
}

/** Updates the bar and caption from a real completed-stage value. */
export function setLoadingProgress(stage: LoadingStage): void {
  const element = ensureOverlay();
  if (!element) return;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(stage.progress) ? stage.progress : 0));
  if (barFill) barFill.style.width = `${Math.round(clamped * 100)}%`;
  if (labelElement) labelElement.textContent = stage.label;
  if (percentElement) percentElement.textContent = `${Math.round(clamped * 100)}%`;
}

/** Hides the overlay immediately. */
export function hideLoadingScreen(): void {
  stopPhraseCycle();
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (overlay) overlay.style.display = 'none';
  gameBus.emit('AUDIO_LOADING_STATE', { loading: false });
}

/**
 * Hides the overlay after a short delay so the final frame is not hidden by a
 * flash of black right after generation finishes.
 */
export function hideLoadingScreenAfterDelay(delayMs = 220): void {
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    hideLoadingScreen();
    hideTimer = null;
  }, delayMs);
}

/**
 * Yields to the browser so the overlay can actually paint between stages.
 *
 * TWO frames, not one.
 *
 * The whole point of the staged world build is that the overlay becomes visible
 * between stages. A single `requestAnimationFrame` only guarantees that a
 * frame is *scheduled* — its callback runs at the start of the next frame,
 * before that frame is painted, and the work the caller does next still lands
 * in the same rendering opportunity. Chain four stages through that and the
 * entire sequence can complete before the first paint, which is precisely the
 * freeze this file exists to avoid: the overlay appears only after generation
 * has already finished.
 *
 * The second frame is what actually corresponds to the commit the browser did
 * in the first, so a caller that returns after this has seen its progress.
 *
 * THE TIMEOUT FALLBACK IS LOAD-BEARING, NOT DEFENSIVE DRESSING
 * -----------------------------------------------------------
 * `requestAnimationFrame` does not fire in a HIDDEN tab. The browser throttles
 * it to zero, and in some states suspends it entirely. This function is awaited
 * between every stage of a multi-second world build, so a hidden tab does not
 * merely render the overlay badly — it parks the build on stage one and the
 * frontier never finishes generating. There is no error, no rejection, and no
 * log line: the progress bar simply stops at whatever stage it reached.
 *
 * That is exactly the "stuck at 5%, Carving the coastline, forever" signature.
 * It is reproducible by switching tabs during the load, or by opening the game
 * in a background tab.
 *
 * So the frames are requested, but a timer guarantees resolution. The timer is
 * deliberately LONGER than two frames at any plausible frame rate (2 frames is
 * ~33 ms at 60 Hz) so that on a visible tab the real frames always win and the
 * paint semantics described above are preserved exactly. The timeout only ever
 * decides the outcome when the browser has told us it will not paint at all.
 */
export function yieldToFrame(): Promise<void> {
  // TWO frames with a guard, and the guard is what reconciles the two
  // concerns that used to look opposed:
  //
  //   - Loading must not couple to RENDER cost. These callbacks fire at the
  //     START of a frame, before the heavy scene is drawn, so waiting for them
  //     costs the browser's frame cadence, not the renderer's frame time. The
  //     old complaint (a single frame taking seconds stalling the bar at
  //     "50% Building Crownspire Citadel") was an UNBOUNDED wait; the 250 ms
  //     guard bounds it, so a slow frame can never park a stage.
  //   - A macrotask alone does not guarantee a paint. `setTimeout(0)` yields
  //     the event loop but the browser may run many tasks before it paints,
  //     so the staged overlay could still finish a whole build without ever
  //     being shown. The second frame is the one that corresponds to the
  //     paint the first frame's work committed.
  //
  // A hidden tab delivers no frames at all, and the guard resolves anyway.
  return new Promise<void>((resolve) => {
    let settled = false;
    let guard: ReturnType<typeof setTimeout> | undefined;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      if (guard !== undefined) clearTimeout(guard);
      resolve();
    };

    if (typeof requestAnimationFrame !== 'function') {
      // Non-browser environments (a worker, the test runner without a DOM).
      setTimeout(settle, 0);
      return;
    }

    guard = setTimeout(settle, 250);
    requestAnimationFrame(() => {
      requestAnimationFrame(settle);
    });
  });
}

/** True while the overlay is mounted and visible. */
export function isLoadingScreenVisible(): boolean {
  return overlay?.style.display === 'flex';
}
