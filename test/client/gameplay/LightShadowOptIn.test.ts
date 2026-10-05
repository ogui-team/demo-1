/**
 * A light must ASK for a shadow, and a point light must never.
 *
 * THE COST THIS LOCKS
 * -------------------
 * `WebGLRenderer.render` calls `shadowMap.render(shadowsArray, …)` every frame, and
 * `WebGLShadowMap` then walks the scene once PER shadow-casting light — or SIX times
 * for a `PointLight`, because `PointLightShadow.getViewportCount()` is 6 (six cube
 * faces). Each of those walks is a full-scene depth render of every object with
 * `castShadow`, at the light's own resolution, with a 500 m far plane when
 * `light.distance` is 0.
 *
 * So the number of shadow-casting POINT lights in the scene is a multiplier on the
 * most expensive thing the renderer does, and it is invisible in the code that
 * creates them: a component carrying `castShadow: true` looks like a boolean.
 *
 * That is how `AbilitySystem` ended up spawning a six-cube-face shadow map per
 * fireball in flight, while the fireball's own mesh three lines above carried
 * `castShadow: false` and the two sibling projectile lights both opted out.
 *
 * TWO INSTRUMENTS, ON PURPOSE
 * ---------------------------
 * `AbilitySystem` is a 4,900-line class with a deep dependency graph, so asserting
 * on a spawned fireball's light component would mostly be asserting on the harness.
 * The invariant worth locking is a property of the whole source tree, and that is
 * what the scan below checks: **no point light in the client opts into a shadow.**
 * It enumerates every call site rather than grepping for one string, so adding a new
 * projectile light that casts shadows fails here.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  createPointLightComponent,
  createSpotLightComponent,
} from '@engine/2-systems/gameplay/systems/components/LightComponent';

const CLIENT_SRC = path.resolve(process.cwd(), 'client/src');

function collectSourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, found);
    } else if (entry.isFile() && full.endsWith('.ts') && !full.endsWith('.d.ts')) {
      found.push(full);
    }
  }
  return found;
}

/**
 * Every `create<Kind>LightComponent({ … })` override block in the tree.
 *
 * Balanced-brace scan from the `{` after the call, so an override that merely
 * *mentions* `castShadow` in a comment or a sibling call cannot be mistaken for one
 * that sets it. A regex over the whole file could not tell those apart, and a test
 * that cannot tell them apart passes on the wrong answer.
 */
function overrideBlocks(source: string, factoryName: string): Array<{ call: string; body: string }> {
  const blocks: Array<{ call: string; body: string }> = [];
  const pattern = new RegExp(`${factoryName}\\s*\\(\\s*\\{`, 'g');
  let match = pattern.exec(source);
  while (match !== null) {
    const open = source.indexOf('{', match.index);
    let depth = 0;
    let close = -1;
    for (let i = open; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close !== -1) {
      const line = source.slice(0, match.index).split('\n').length;
      blocks.push({ call: `line ${line}`, body: source.slice(open, close + 1) });
    }
    match = pattern.exec(source);
  }
  return blocks;
}

const files = collectSourceFiles(CLIENT_SRC);
const pointCallSites = files.flatMap((file) =>
  overrideBlocks(fs.readFileSync(file, 'utf8'), 'createPointLightComponent').map((block) => ({
    file: path.relative(process.cwd(), file).split(path.sep).join('/'),
    ...block,
  })),
);

describe('light shadow opt-in', () => {
  it('finds the point-light call sites — a scan that silently matches nothing is not a pass', () => {
    // `AGENTS.md` §3: a source-scanning test whose region extraction matches nothing
    // passes on ANY input, including the bug. Assert the extraction found something.
    expect(files.length).toBeGreaterThan(100);
    expect(pointCallSites.length).toBeGreaterThanOrEqual(3);
  });

  it('no point light in the client opts into a shadow', () => {
    const offenders = pointCallSites
      .filter((site) => /castShadow\s*:\s*true/.test(site.body))
      .map((site) => `${site.file} ${site.call}`);

    expect(
      offenders,
      'A shadow-casting PointLight is SIX cube faces — six full-scene depth passes '
      + 'per frame. If one of these genuinely needs to cast, it needs a comment saying '
      + 'what it buys, because the cost is invisible from the component.',
    ).toEqual([]);
  });

  it('a point light with no explicit castShadow builds a non-shadowing light', () => {
    // The default is the whole defence. A caller who forgets the field must get the
    // cheap thing, not six cube faces.
    expect(createPointLightComponent().data.castShadow).toBe(false);
    expect(createPointLightComponent({ intensity: 2 }).data.castShadow).toBe(false);
    expect(createPointLightComponent({ castShadow: true }).data.castShadow).toBe(true);
  });

  it('a spot light with no explicit castShadow builds a non-shadowing light', () => {
    // One pass rather than six, so far less dangerous — but the same principle, and
    // leaving the two factories disagreeing is how the next expensive default creeps
    // back in.
    expect(createSpotLightComponent().data.castShadow).toBe(false);
    expect(createSpotLightComponent({ castShadow: true }).data.castShadow).toBe(true);
  });

  it('keeps the defaults at false when an override supplies unrelated fields', () => {
    // `...overrides` is spread LAST, so an override wins — which means a caller can
    // only ever turn shadows ON deliberately, never by accident through field order.
    const component = createPointLightComponent({ color: 0xff8800, distance: 14, decay: 2 });
    expect(component.data.castShadow).toBe(false);
    expect(component.data.color).toBe(0xff8800);
  });
});