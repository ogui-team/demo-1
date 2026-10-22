// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AureliaCharacterSelect } from '@engine/4-runtime/ui/AureliaCharacterSelect';
import {
  FRONTIER_PROFILE_STORAGE_KEY,
  type FrontierArchetypeId,
  type ICharacterProfile,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierContracts';

/**
 * The bridge between the two class systems is a SHARED contract, and this file
 * needs to make it answer "this class has no presented counterpart" - which
 * none of the three current classes does.
 *
 * So the bridge is mocked at the module boundary, and ONLY the one lookup is
 * replaced: every other export is the real one, and the real function still
 * answers for every id this mock does not hide. The case under test is the
 * SCREEN's handling of a null presentation, not the bridge's arithmetic.
 */
const bridgeState = vi.hoisted(() => ({ hiddenClasses: [] as string[] }));

vi.mock('@engine/2-systems/gameplay/systems/frontier/FrontierContracts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/gameplay/systems/frontier/FrontierContracts')>();
  return {
    ...actual,
    tropicalArchetypeForFrontier: (id: FrontierArchetypeId) =>
      bridgeState.hiddenClasses.includes(id) ? null : actual.tropicalArchetypeForFrontier(id),
  };
});

interface Harness {
  values: Map<string, unknown>;
  store: { get(path: string): unknown; set(path: string, value: unknown): void };
}

function makeHarness(): Harness {
  const values = new Map<string, unknown>();
  return {
    values,
    store: {
      get: (path) => values.get(path),
      set: (path, value) => {
        values.set(path, value);
      },
    },
  };
}

function writeProfile(overrides: Partial<ICharacterProfile> = {}): void {
  const profile: ICharacterProfile = {
    version: 2,
    name: 'Wayfarer',
    archetypeId: 'vanguard',
    allocation: { strength: 10, dexterity: 10, vitality: 10, energy: 10 },
    hardcore: false,
    jobId: 'neutral',
    gender: 'neutral',
    createdAtMs: 1_700_000_000_000,
    sessionId: 'test-session',
    ...overrides,
  };
  window.localStorage.setItem(FRONTIER_PROFILE_STORAGE_KEY, JSON.stringify(profile));
}

function readProfile(): ICharacterProfile | null {
  const raw = window.localStorage.getItem(FRONTIER_PROFILE_STORAGE_KEY);
  return raw === null ? null : (JSON.parse(raw) as ICharacterProfile);
}

function screenRoot(): HTMLElement {
  const root = document.querySelector<HTMLElement>('#aurelia-character-select');
  if (root === null) throw new Error('the character gate did not mount');
  return root;
}

function classOptions(root: HTMLElement): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('[data-archetype-id]'));
}

function buttonWithText(root: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
    .find((candidate) => candidate.textContent?.trim() === text);
  if (button === undefined) throw new Error(`no button labelled "${text}"`);
  return button;
}

describe('AureliaCharacterSelect - one class system', () => {
  beforeEach(() => {
    window.localStorage.clear();
    bridgeState.hiddenClasses = [];
    document.body.innerHTML = '';
  });

  it('offers the CLASS ids, and the one the character has is the enabled one', async () => {
    writeProfile({ archetypeId: 'vanguard' });
    const harness = makeHarness();
    const select = new AureliaCharacterSelect(harness.store, null);
    const completion = select.open({ confirmExistingCharacter: true });
    const root = screenRoot();

    // THE OPTIONS CARRY THE FRONTIER IDS. They used to carry the tropical ones,
    // so the screen compared a frontier character against tropical options and
    // could never tell whether the character it was showing was the option the
    // player was looking at.
    const options = classOptions(root);
    expect(options.map((option) => option.dataset.archetypeId)).toEqual(['vanguard', 'ranger', 'arcanist']);

    const vanguard = options.find((option) => option.dataset.archetypeId === 'vanguard');
    expect(vanguard?.disabled).toBe(false);
    expect(options.find((option) => option.dataset.archetypeId === 'ranger')?.disabled).toBe(true);
    expect(options.find((option) => option.dataset.archetypeId === 'arcanist')?.disabled).toBe(true);

    buttonWithText(root, 'JOIN WORLD').click();
    await expect(completion).resolves.toMatchObject({ archetypeId: 'vanguard' });
  });

  it('says JOIN WORLD in the hub flow, and YOUR CHARACTER above the slot', async () => {
    writeProfile({ archetypeId: 'ranger' });
    const harness = makeHarness();
    const select = new AureliaCharacterSelect(harness.store, null);
    const completion = select.open({ confirmExistingCharacter: true });
    const root = screenRoot();

    expect(root.textContent).toContain('YOUR CHARACTER');
    expect(root.textContent).toContain('JOIN WORLD');
    expect(root.textContent).not.toContain('ENTER WITH THIS CHARACTER');

    buttonWithText(root, 'JOIN WORLD').click();
    await expect(completion).resolves.toMatchObject({ archetypeId: 'ranger' });
  });

  it('writes the PRESENTED id into the state paths the five readers read', async () => {
    writeProfile({ archetypeId: 'vanguard' });
    const harness = makeHarness();
    const select = new AureliaCharacterSelect(harness.store, null);
    const completion = select.open({ confirmExistingCharacter: true });

    // `DriftBombLocalController`, `MultiplayerRuntimeCoordinator`, `GameModeManager`,
    // `PlayerStats` and `PlayerState` all resolve these paths as TROPICAL ids.
    // A frontier id here resolves to nothing and falls back to the default class,
    // so the player's chosen class would be replaced by another class exactly
    // where it was supposed to take effect.
    expect(harness.values.get('lobby.localPlayer.archetype')).toBe('obsidian-ravager');
    expect(harness.values.get('player.local.archetype')).toBe('obsidian-ravager');
    expect(harness.values.get('players.local.archetype')).toBe('obsidian-ravager');

    buttonWithText(screenRoot(), 'JOIN WORLD').click();
    await expect(completion).resolves.toMatchObject({ archetypeId: 'vanguard' });
  });

  it('keeps the state path on the PRESENTATION when the class changes', async () => {
    const harness = makeHarness();
    const select = new AureliaCharacterSelect(harness.store, null);
    const completion = select.open();
    screenRoot().querySelector<HTMLElement>('.aurelia-slot')!.click();

    const arcanist = classOptions(screenRoot()).find((option) => option.dataset.archetypeId === 'arcanist');
    expect(arcanist).toBeDefined();
    arcanist!.click();

    // 'arcanist' is presented as 'tattered-shaman' - the class id must NOT reach
    // the state paths.
    expect(harness.values.get('lobby.localPlayer.archetype')).toBe('tattered-shaman');
    expect(harness.values.get('player.local.archetype')).toBe('tattered-shaman');
    expect(harness.values.get('player.local.archetype')).not.toBe('arcanist');

    buttonWithText(screenRoot(), 'CREATE CHARACTER').click();
    buttonWithText(screenRoot(), 'ENTER THE FRONTIER').click();
    await expect(completion).resolves.toMatchObject({ archetypeId: 'arcanist' });
  });

  it('offers an empty slot when there is no character, and shows the character once created', async () => {
    const harness = makeHarness();
    const select = new AureliaCharacterSelect(harness.store, null);
    const completion = select.open();

    // NO CHARACTER: an empty slot, and no class list to pick from blindly.
    const emptyRoot = screenRoot();
    expect(emptyRoot.textContent).toContain('CREATE CHARACTER');
    expect(emptyRoot.textContent).toContain('NO CHARACTER YET');
    expect(classOptions(emptyRoot)).toHaveLength(0);
    expect(emptyRoot.textContent).toContain('CHOOSE A CLASS');

    // Clicking the slot opens the creation view.
    screenRoot().querySelector<HTMLElement>('.aurelia-slot')!.click();
    const creatingRoot = screenRoot();
    expect(creatingRoot.textContent).toContain('CHOOSE YOUR PATH');
    expect(classOptions(creatingRoot)).toHaveLength(3);
    expect(classOptions(creatingRoot).every((option) => option.disabled === false)).toBe(true);

    // Creating writes the sheet ONCE and shows the character.
    buttonWithText(creatingRoot, 'CREATE CHARACTER').click();
    const characterRoot = screenRoot();
    expect(characterRoot.textContent).toContain('YOUR CHARACTER');
    expect(characterRoot.textContent).toContain('COMMITTED');
    expect(characterRoot.textContent).toContain('Vanguard');

    // THE PERSISTED SHEET CARRIES THE FRONTIER ID.
    expect(readProfile()?.archetypeId).toBe('vanguard');
    expect(readProfile()?.archetypeId).not.toBe('obsidian-ravager');

    // ... and the state paths carry the presented one.
    expect(harness.values.get('player.local.archetype')).toBe('obsidian-ravager');

    // A committed character is locked to its class.
    const options = classOptions(characterRoot);
    expect(options.find((option) => option.dataset.archetypeId === 'vanguard')?.disabled).toBe(false);
    expect(options.find((option) => option.dataset.archetypeId === 'ranger')?.disabled).toBe(true);

    buttonWithText(characterRoot, 'ENTER THE FRONTIER').click();
    await expect(completion).resolves.toMatchObject({ archetypeId: 'vanguard' });
  });

  it('degrades a class with no presented counterpart instead of crashing', async () => {
    // 'vanguard' is a real class with no presentation. The screen must still be
    // usable, must SAY so, and must not quietly become a different class.
    bridgeState.hiddenClasses = ['vanguard'];
    writeProfile({ archetypeId: 'vanguard' });
    const harness = makeHarness();
    const select = new AureliaCharacterSelect(harness.store, null);
    const completion = select.open({ confirmExistingCharacter: true });
    const root = screenRoot();

    expect(root.textContent).toContain('YOUR CHARACTER');
    expect(root.textContent).toContain('has no ritual presentation yet');

    // The class is still offered, and still the enabled one.
    const options = classOptions(root);
    expect(options.find((option) => option.dataset.archetypeId === 'vanguard')?.disabled).toBe(false);
    expect(options.find((option) => option.dataset.archetypeId === 'ranger')?.disabled).toBe(true);

    // The readers still get a VALID presented id, and the result says the class
    // has no presentation - which is not the same thing as a different class.
    expect(harness.values.get('player.local.archetype')).toBe('obsidian-ravager');
    buttonWithText(root, 'JOIN WORLD').click();
    await expect(completion).resolves.toMatchObject({ archetypeId: 'vanguard', presentationId: null });
  });
});
