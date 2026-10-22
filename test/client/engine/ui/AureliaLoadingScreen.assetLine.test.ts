// @vitest-environment happy-dom
/**
 * The loading screen's asset line.
 *
 * WHY BYTES AND NOT A PERCENTAGE
 * ------------------------------
 * The world-gen bar reports a FRACTION, and it can: the build has real
 * stages, and the fraction is the count of completed stages over the count
 * of stages. Assets have no such total — the client does not know how many
 * bytes it is going to fetch, because the frontier is generated and the
 * models are whatever the pack contains. A percentage there would be a
 * number with no denominator, and the loading screen's own rule is that it
 * never lies about progress. So the asset line reports BYTES: a real
 * measured quantity.
 *
 * AND THE MISSING COUNT, ON THE SAME LINE
 * ---------------------------------------
 * "Some content is missing" is a thing the PLAYER has to be told. A world
 * that silently drops a model reads as a bug in the art, not as a failed
 * download.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  formatAssetLine,
  hideLoadingScreen,
  showLoadingScreen,
  setLoadingProgress,
} from '@engine/4-runtime/ui/AureliaLoadingScreen';
import { assetLoadReport } from '@engine/gameplay/systems/assets/AssetLoadReport';
import { gameBus } from '@engine/core/public-api';

const PROGRESS = { loadedBytes: 0, completed: 0, missing: 0, requested: 0 };

describe('the asset line format', () => {
  it('reports BYTES, never a percentage', () => {
    const line = formatAssetLine({ ...PROGRESS, loadedBytes: 2 * 1024 * 1024 });
    expect(line).toBe('Assets: 2.0 MB loaded');
    expect(line).not.toContain('%');
  });

  it('reports kilobytes below a megabyte', () => {
    expect(formatAssetLine({ ...PROGRESS, loadedBytes: 64 * 1024 })).toBe('Assets: 64 KB loaded');
  });

  it('says nothing about missing content when nothing is missing', () => {
    expect(formatAssetLine(PROGRESS)).not.toContain('could not be loaded');
  });

  it('names the missing count, in the singular and in the plural', () => {
    expect(formatAssetLine({ ...PROGRESS, missing: 1 })).toContain('1 asset could not be loaded');
    expect(formatAssetLine({ ...PROGRESS, missing: 3 })).toContain('3 assets could not be loaded');
  });
});

describe('the asset line on the screen', () => {
  beforeEach(() => {
    // The report is reset, but the OVERLAY IS NOT: the module keeps one
    // overlay for the life of the page, and wiping `document.body` would
    // leave the module holding a DETACHED element — the next `showLoadingScreen()`
    // would hand that detached element back and nothing would appear on the
    // screen at all.
    assetLoadReport.reset();
  });

  it('shows the bytes that have been loaded', () => {
    showLoadingScreen();
    assetLoadReport.recordRequest();
    assetLoadReport.recordSuccess(5 * 1024 * 1024);

    const line = document.getElementById('loading-screen-assets');
    expect(line).not.toBeNull();
    expect(line!.textContent).toContain('5.0 MB');
  });

  it('shows the missing count once content is missing', () => {
    showLoadingScreen();
    assetLoadReport.recordRequest();
    assetLoadReport.recordFailure({
      key: 'model-x',
      url: '/models/model-x.glb',
      kind: 'model',
      reason: '404',
      attempts: 1,
      terminal: true,
    });

    const line = document.getElementById('loading-screen-assets');
    expect(line!.textContent).toContain('1 asset could not be loaded');
  });

  it('does NOT overwrite the world-gen stage label', () => {
    showLoadingScreen();
    setLoadingProgress({ label: 'Carving the coastline', progress: 0.42 });
    assetLoadReport.recordRequest();
    assetLoadReport.recordSuccess(1024);

    // The stage and the byte count are DIFFERENT questions, so they are
    // different elements. Writing one over the other would make the bar's
    // caption flicker between a stage name and a number.
    const overlay = document.getElementById('aurelia-loading-overlay');
    expect(overlay!.textContent).toContain('Carving the coastline');
    expect(overlay!.textContent).toContain('Assets:');
  });

  it('publishes loading lifecycle so audio can remain silent until the overlay hides', () => {
    const states: boolean[] = [];
    const unsubscribe = gameBus.on('AUDIO_LOADING_STATE', ({ loading }) => states.push(loading));

    showLoadingScreen();
    expect(states).toEqual([true]);

    hideLoadingScreen();
    expect(states).toEqual([true, false]);
    unsubscribe();
  });
});
