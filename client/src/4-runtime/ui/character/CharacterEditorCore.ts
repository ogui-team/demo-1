/**
 * CharacterEditorCore — one shared character creation editor.
 *
 * Owns a single `CharacterProfile` v3 and renders the class picker, name,
 * gender, hardcore flag, attribute allocation and appearance controls around a
 * small 3D avatar preview. Wrappers (the character gate, the character sheet,
 * and the customize screen) are thin shells over this core.
 *
 * The core never scrolls internally: the root is a fixed two-column grid with a
 * narrow side preview, collapsing to one column below 360px and leaving page
 * scroll as the only fallback. All mutation goes through setters that rebuild
 * the profile and fire `onChange(profile)`; `commit()` fires `onCommit(profile)`.
 *
 * @vitest-environment node
 */

import * as THREE from 'three';
import {
  createAvatarGroup,
  disposeAvatarGroup,
  normalizeAvatarAppearance,
  type AvatarAppearance,
} from '@engine/2-systems/gameplay/game/AvatarBuilder';
import {
  CHARACTER_CLASS_IDS,
  CHARACTER_CLASSES,
  type CharacterAppearance,
  type CharacterClassDefinition,
  type CharacterGender,
  type CharacterProfile,
  type FrontierArchetypeId,
  type FrontierJobId,
  type RaceId,
  type VocationId,
  sanitizeRaceId,
  sanitizeVocationId,
  deriveFrontierStats,
  getRemainingAttributePoints,
  type FrontierAttributeAllocation,
} from '@shared/contracts';

export interface CharacterEditorCoreOptions {
  sessionId: string;
  onChange?: (profile: CharacterProfile) => void;
  onCommit?: (profile: CharacterProfile) => void;
  sections?: {
    class?: boolean;
    attributes?: boolean;
    appearance?: boolean;
  };
  initialProfile?: CharacterProfile;
  /** Clock for `createdAtMs`. Defaults to `Date.now` (UI code, not simulation). */
  now?: () => number;
}

/** Preview canvas size in the wide (two-column) layout. */
const PREVIEW_SIZE_WIDE = 180;
/** Preview canvas size in the narrow (single-column) layout. */
const PREVIEW_SIZE_NARROW = 140;
/** Viewport width below which the core collapses to one column. */
const BREAKPOINT_NARROW = 360;

const ATTRIBUTE_KEYS: ReadonlyArray<keyof FrontierAttributeAllocation> = [
  'strength',
  'dexterity',
  'vitality',
  'energy',
];

const ATTRIBUTE_LABELS: Readonly<Record<keyof FrontierAttributeAllocation, string>> = {
  strength: 'STR',
  dexterity: 'DEX',
  vitality: 'VIT',
  energy: 'INT',
};

const APPEARANCE_FIELDS: ReadonlyArray<{ key: keyof CharacterAppearance; label: string }> = [
  { key: 'bodyColor', label: 'Body' },
  { key: 'accentColor', label: 'Accent' },
  { key: 'skinColor', label: 'Skin' },
  { key: 'legColor', label: 'Legs' },
  { key: 'boneColor', label: 'Bones' },
];

export class CharacterEditorCore {
  private readonly sessionId: string;
  private readonly onChange: ((profile: CharacterProfile) => void) | null;
  private readonly onCommit: ((profile: CharacterProfile) => void) | null;
  private readonly now: () => number;
  private readonly showClass: boolean;
  private readonly showAttributes: boolean;
  private readonly showAppearance: boolean;

  private profileClassId: string;
  private profileAllocation: FrontierAttributeAllocation;
  private profileGender: CharacterGender;
  private profileRaceId: RaceId;
  private profileVocationId: VocationId;
  private profileHardcore: boolean;
  private profileJobId: FrontierJobId;
  private profileName: string;
  private profileAppearance: CharacterAppearance;

  private dragging = false;
  private dragStartX = 0;
  private dragStartRotation = 0;
  private dragPointerId: number | null = null;

  private previewCanvas: HTMLCanvasElement | null = null;
  private previewRenderer: THREE.WebGLRenderer | null = null;
  private previewCamera: THREE.PerspectiveCamera | null = null;
  private previewScene: THREE.Scene | null = null;
  private previewAvatar: THREE.Group | null = null;
  private animationFrameId: number | null = null;

  private root: HTMLElement | null = null;
  private nameInput: HTMLInputElement | null = null;
  private hardcoreInput: HTMLInputElement | null = null;
  private classSelect: HTMLSelectElement | null = null;
  private genderButtons = new Map<CharacterGender, HTMLButtonElement>();
  private attrButtons = new Map<
    keyof FrontierAttributeAllocation,
    { plus: HTMLButtonElement; minus: HTMLButtonElement; value: HTMLDivElement }
  >();
  private appearanceInputs = new Map<keyof CharacterAppearance, HTMLInputElement>();
  private modelSelect: HTMLSelectElement | null = null;
  private textureSelect: HTMLSelectElement | null = null;
  private pointsLabel: HTMLDivElement | null = null;
  private statNodes = new Map<string, HTMLDivElement>();

  /** Stable references so the canvas listeners can be removed on detach. */
  private readonly canvasPointerDown = (event: PointerEvent) => this.onPointerDown(event);
  private readonly canvasPointerMove = (event: PointerEvent) => this.onPointerMove(event);
  private readonly canvasPointerUp = (event: PointerEvent) => this.onPointerUp(event);

  constructor(options: CharacterEditorCoreOptions) {
    this.sessionId = options.sessionId;
    this.onChange = options.onChange ?? null;
    this.onCommit = options.onCommit ?? null;
    this.showClass = options.sections?.class !== false;
    this.showAttributes = options.sections?.attributes !== false;
    this.showAppearance = options.sections?.appearance !== false;
    this.now = options.now ?? (() => Date.now());

    const initial = options.initialProfile;
    const definition = CHARACTER_CLASSES[initial?.classId ?? CHARACTER_CLASS_IDS[0]];
    this.profileClassId = initial?.classId ?? CHARACTER_CLASS_IDS[0];
    this.profileAllocation = initial
      ? { ...initial.allocation }
      : { ...definition.baseAllocation };
    this.profileGender = initial?.gender ?? 'neutral';
    this.profileRaceId = sanitizeRaceId(initial?.raceId);
    this.profileVocationId = sanitizeVocationId(initial?.vocationId);
    this.profileHardcore = initial?.hardcore ?? false;
    this.profileJobId = initial?.jobId ?? 'neutral';
    this.profileName = initial?.name?.trim() ?? definition.label;
    this.profileAppearance = initial
      ? { ...initial.appearance }
      : { ...definition.appearance };
  }

  /** The current profile. Rebuilt on every read so callers get a snapshot. */
  get profile(): CharacterProfile {
    return {
      version: 3,
      classId: this.profileClassId as FrontierArchetypeId,
      allocation: { ...this.profileAllocation },
      gender: this.profileGender,
      raceId: this.profileRaceId,
      vocationId: this.profileVocationId,
      hardcore: this.profileHardcore,
      jobId: this.profileJobId,
      name: this.profileName.trim().slice(0, 24),
      createdAtMs: this.now(),
      sessionId: this.sessionId,
      appearance: { ...this.profileAppearance },
    };
  }

  /** Safe lookup of a class definition by id; null for an unknown id. */
  private classDefinition(classId: string): CharacterClassDefinition | null {
    if (!(CHARACTER_CLASS_IDS as readonly string[]).includes(classId)) return null;
    return CHARACTER_CLASSES[classId as FrontierArchetypeId];
  }

  /** The DOM root. Built lazily on first `element` access. */
  get element(): HTMLElement | null {
    if (!this.root) this.root = this.buildDom();
    return this.root;
  }

  /** Set the character class. Re-bases allocation on the class default. */
  setClassId(classId: string): void {
    const definition = this.classDefinition(classId);
    if (!definition) return;
    if (this.profileClassId === classId) return;
    this.profileClassId = classId as FrontierArchetypeId;
    this.profileAllocation = { ...definition.baseAllocation };
    this.profileAppearance = { ...definition.appearance };
    this.refreshControls();
    this.emit();
  }

  setName(name: string): void {
    this.profileName = name.trim();
    if (this.nameInput) this.nameInput.value = this.profileName;
    this.emit();
  }

  setGender(gender: CharacterGender): void {
    if (this.profileGender === gender) return;
    this.profileGender = gender;
    this.refreshControls();
    this.emit();
  }

  setHardcore(hardcore: boolean): void {
    this.profileHardcore = hardcore === true;
    if (this.hardcoreInput) this.hardcoreInput.checked = this.profileHardcore;
    this.emit();
  }

  setAllocation(allocation: FrontierAttributeAllocation): void {
    this.profileAllocation = { ...allocation };
    this.refreshControls();
    this.emit();
  }

  /** Merge a partial appearance patch into the profile. */
  setAppearance(patch: Partial<CharacterAppearance>): void {
    this.profileAppearance = { ...this.profileAppearance, ...patch };
    this.refreshControls();
    this.emit();
  }

  /** Set a single appearance field. */
  setAppearanceField<K extends keyof CharacterAppearance>(key: K, value: CharacterAppearance[K]): void {
    this.setAppearance({ [key]: value });
  }

  /** Spend one attribute point (round-robin from the largest other pool). */
  private spendPoint(key: keyof FrontierAttributeAllocation): void {
    if (getRemainingAttributePoints(this.profileAllocation) <= 0) return;
    const source = this.findLargestOtherKey(key);
    if (!source) return;
    this.profileAllocation[source] = Math.max(0, this.profileAllocation[source] - 1);
    this.profileAllocation[key] += 1;
    this.refreshControls();
    this.emit();
  }

  /** Refund one attribute point, floored at the class base allocation. */
  private refundPoint(key: keyof FrontierAttributeAllocation): void {
    const definition = this.classDefinition(this.profileClassId);
    if (!definition) return;
    const base = definition.baseAllocation;
    if (this.profileAllocation[key] <= base[key]) return;
    this.profileAllocation[key] -= 1;
    this.refreshControls();
    this.emit();
  }

  private findLargestOtherKey(exclude: keyof FrontierAttributeAllocation): keyof FrontierAttributeAllocation | null {
    let best: keyof FrontierAttributeAllocation | null = null;
    let bestValue = -1;
    for (const key of ATTRIBUTE_KEYS) {
      if (key === exclude) continue;
      const value = this.profileAllocation[key];
      if (value > bestValue) {
        bestValue = value;
        best = key;
      }
    }
    return bestValue > 0 ? best : null;
  }

  private emit(): void {
    this.onChange?.(this.profile);
  }

  /** Commit the current profile to `onCommit`. */
  commit(): void {
    this.onCommit?.(this.profile);
  }

  /** Attach the 3D preview to a canvas element. Gracefully degrades when WebGL is unavailable. */
  attachPreview(canvas: HTMLCanvasElement): void {
    this.detachPreview();
    this.previewCanvas = canvas;
    canvas.width = PREVIEW_SIZE_WIDE;
    canvas.height = PREVIEW_SIZE_WIDE;

    try {
      this.previewRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
      this.previewRenderer.setSize(PREVIEW_SIZE_WIDE, PREVIEW_SIZE_WIDE, false);
      this.previewRenderer.setPixelRatio(1);

      this.previewScene = new THREE.Scene();
      this.previewScene.background = new THREE.Color(0x0b0b0b);
      this.previewCamera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
      this.previewCamera.position.set(0, 1.0, 4.2);
      this.previewCamera.lookAt(0, 0.9, 0);
      this.previewScene.add(new THREE.AmbientLight(0xffffff, 0.7));
      const light = new THREE.DirectionalLight(0xffffff, 1.1);
      light.position.set(2, 3, 4);
      this.previewScene.add(light);

      this.previewAvatar = createAvatarGroup(
        normalizeAvatarAppearance(this.profileAppearance),
        { includeHitbox: false },
      );
      this.previewScene.add(this.previewAvatar);
    } catch {
      // WebGL unavailable (e.g. headless test environment). The preview canvas
      // remains as a placeholder; drag/rotate are no-ops until a real context exists.
      this.previewRenderer = null;
      this.previewCamera = null;
      this.previewScene = null;
      this.previewAvatar = null;
    }

    canvas.addEventListener('pointerdown', this.canvasPointerDown);
    canvas.addEventListener('pointermove', this.canvasPointerMove);
    canvas.addEventListener('pointerup', this.canvasPointerUp);
    canvas.addEventListener('pointercancel', this.canvasPointerUp);

    this.startPreviewLoop();
  }

  /** Detach and dispose the 3D preview. */
  detachPreview(): void {
    this.stopPreviewLoop();
    if (this.previewAvatar) {
      if (this.previewScene) this.previewScene.remove(this.previewAvatar);
      disposeAvatarGroup(this.previewAvatar);
      this.previewAvatar = null;
    }
    if (this.previewCanvas) {
      this.previewCanvas.removeEventListener('pointerdown', this.canvasPointerDown);
      this.previewCanvas.removeEventListener('pointermove', this.canvasPointerMove);
      this.previewCanvas.removeEventListener('pointerup', this.canvasPointerUp);
      this.previewCanvas.removeEventListener('pointercancel', this.canvasPointerUp);
      this.previewCanvas = null;
    }
    this.previewRenderer = null;
    this.previewCamera = null;
    this.previewScene = null;
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  private startPreviewLoop(): void {
    if (this.animationFrameId !== null) return;
    const tick = () => {
      this.animationFrameId = requestAnimationFrame(tick);
      if (!this.previewActive) return;
      if (this.previewAvatar && !this.dragging) {
        this.previewAvatar.rotation.y = this.now() * 0.0008;
      }
      this.renderPreview();
    };
    this.animationFrameId = requestAnimationFrame(tick);
  }

  private stopPreviewLoop(): void {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  private get previewActive(): boolean {
    return !!(
      this.previewAvatar &&
      this.previewRenderer &&
      this.previewScene &&
      this.previewCamera
    );
  }

  private renderPreview(): void {
    if (!this.previewActive) return;
    this.previewRenderer!.render(this.previewScene!, this.previewCamera!);
  }

  private onPointerDown(event: PointerEvent): void {
    if (!this.previewAvatar) return;
    this.dragging = true;
    this.dragPointerId = event.pointerId;
    this.dragStartX = event.clientX;
    this.dragStartRotation = this.previewAvatar.rotation.y;
    try {
      this.previewCanvas?.setPointerCapture(event.pointerId);
    } catch {
      /* noop */
    }
  }

  private onPointerMove(event: PointerEvent): void {
    if (!this.dragging || !this.previewAvatar) return;
    this.previewAvatar.rotation.y =
      this.dragStartRotation + (event.clientX - this.dragStartX) * 0.01;
    this.renderPreview();
  }

  private onPointerUp(event: PointerEvent): void {
    if (!this.dragging) return;
    this.dragging = false;
    try {
      this.previewCanvas?.releasePointerCapture(event.pointerId);
    } catch {
      /* noop */
    }
    this.dragPointerId = null;
  }

  private buildDom(): HTMLElement {
    const root = document.createElement('div');
    root.id = 'character-editor-core';
    root.style.cssText = [
      'display:grid',
      'grid-template-columns:180px 1fr',
      'gap:12px',
      'align-items:start',
      'font-family:Georgia,serif',
      'color:#e8dcc2',
    ].join(';');

    const style = document.createElement('style');
    style.textContent = `
      #character-editor-core { grid-template-columns: 180px 1fr; }
      @media (max-width: ${BREAKPOINT_NARROW}px) {
        #character-editor-core { grid-template-columns: 1fr; }
      }
    `;
    root.appendChild(style);

    // ─── Preview column ───
    const previewCol = document.createElement('div');
    previewCol.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:8px;';
    const previewWrap = document.createElement('div');
    previewWrap.style.cssText = 'position:relative;';
    const canvas = document.createElement('canvas');
    canvas.width = PREVIEW_SIZE_WIDE;
    canvas.height = PREVIEW_SIZE_WIDE;
    canvas.style.cssText = [
      'width:180px',
      'height:180px',
      'background:#0b0b0b',
      'border:1px solid #4a3a20',
      'cursor:grab',
      'display:block',
    ].join(';');
    previewWrap.appendChild(canvas);
    previewCol.appendChild(previewWrap);

    const previewHint = document.createElement('div');
    previewHint.textContent = 'Drag to rotate';
    previewHint.style.cssText = 'font-size:10px;color:#9c8f74;';
    previewCol.appendChild(previewHint);
    root.appendChild(previewCol);

    // Attach the 3D preview when a canvas is present.
    this.attachPreview(canvas);

    // ─── Form column ───
    const form = document.createElement('div');
    form.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

    if (this.showClass) {
      form.appendChild(this.buildClassRow());
    }
    if (this.showAttributes) {
      form.appendChild(this.buildNameRow());
      form.appendChild(this.buildGenderRow());
      form.appendChild(this.buildHardcoreRow());
      form.appendChild(this.buildAttributesBlock());
    }
    if (this.showAppearance) {
      form.appendChild(this.buildAppearanceBlock());
    }

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;margin-top:6px;';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.style.cssText = this.buttonStyle(false);
    const commit = document.createElement('button');
    commit.type = 'button';
    commit.textContent = 'Commit';
    commit.style.cssText = this.buttonStyle(true);
    commit.addEventListener('click', () => this.commit());
    actions.appendChild(cancel);
    actions.appendChild(commit);
    form.appendChild(actions);

    root.appendChild(form);
    return root;
  }

  private buildClassRow(): HTMLElement {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
    const label = document.createElement('div');
    label.textContent = 'CLASS';
    label.style.cssText = 'font-size:11px;letter-spacing:1px;color:#9c8f74;';
    row.appendChild(label);

    const select = document.createElement('select');
    select.style.cssText = 'width:100%;padding:5px 8px;background:rgba(0,0,0,0.35);border:1px solid #4a3a20;color:#e8dcc2;font-family:Georgia,serif;font-size:12px;';
    for (const id of CHARACTER_CLASS_IDS) {
      const definition = CHARACTER_CLASSES[id];
      const option = document.createElement('option');
      option.value = id;
      option.textContent = definition.label;
      select.appendChild(option);
    }
    select.value = this.profileClassId as any;
    select.addEventListener('change', () => this.setClassId(select.value));
    this.classSelect = select;
    row.appendChild(select);
    return row;
  }

  private buildNameRow(): HTMLElement {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
    const label = document.createElement('div');
    label.textContent = 'NAME';
    label.style.cssText = 'font-size:11px;letter-spacing:1px;color:#9c8f74;';
    row.appendChild(label);

    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 24;
    input.value = this.profileName;
    input.style.cssText = 'padding:5px 8px;background:rgba(0,0,0,0.35);border:1px solid #4a3a20;color:#e8dcc2;font-family:Georgia,serif;font-size:12px;width:150px;';
    this.track(input, 'input', () => this.setName(input.value));
    this.nameInput = input;
    row.appendChild(input);
    return row;
  }

  private buildGenderRow(): HTMLElement {
    const row = document.createElement('div');
    row.style.cssText = 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;';
    const label = document.createElement('div');
    label.textContent = 'BUILD';
    label.style.cssText = 'font-size:11px;letter-spacing:1px;color:#9c8f74;grid-column:1/-1;';
    row.appendChild(label);

    const genders: CharacterGender[] = ['masculine', 'feminine', 'neutral', 'undead'];
    for (const gender of genders) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = gender.charAt(0).toUpperCase() + gender.slice(1);
      button.style.cssText = [
        'padding:6px 4px',
        'text-align:center',
        'cursor:pointer',
        'background:rgba(255,255,255,0.03)',
        'border:1px solid #4a3a20',
        'border-radius:4px',
        'color:#b3a68c',
        'font-family:Georgia,serif',
        'font-size:11px',
      ].join(';');
      if (gender === this.profileGender) {
        button.style.cssText += ';border-color:#f2d06b;background:rgba(242,208,107,0.12);color:#f2d06b;';
      }
      this.track(button, 'click', () => this.setGender(gender));
      row.appendChild(button);
      this.genderButtons.set(gender, button);
    }
    return row;
  }

  private buildHardcoreRow(): HTMLElement {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = this.profileHardcore;
    this.track(input, 'change', () => this.setHardcore(input.checked));
    this.hardcoreInput = input;
    row.appendChild(input);
    const text = document.createElement('span');
    text.textContent = 'Hardcore (permadeath)';
    text.style.cssText = 'font-size:11px;color:#e0d4b6;cursor:pointer;';
    row.appendChild(text);
    return row;
  }

  private buildAttributesBlock(): HTMLElement {
    const block = document.createElement('div');
    block.style.cssText = 'display:flex;flex-direction:column;gap:6px;border-top:1px solid #4a3a20;padding-top:6px;';
    const heading = document.createElement('div');
    heading.textContent = `ATTRIBUTES — ${getRemainingAttributePoints(this.profileAllocation)} POINTS`;
    heading.style.cssText = 'font-size:11px;letter-spacing:1px;color:#9c8f74;';
    block.appendChild(heading);

    for (const key of ATTRIBUTE_KEYS) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px;';
      const label = document.createElement('span');
      label.textContent = ATTRIBUTE_LABELS[key];
      label.style.cssText = 'font-size:11px;color:#a89b80;min-width:26px;';
      row.appendChild(label);

      const minus = document.createElement('button');
      minus.type = 'button';
      minus.textContent = '−';
      minus.style.cssText = [
        'width:20px', 'height:20px', 'line-height:1', 'padding:0',
        'background:#5c4322', 'color:#f4e8cc', 'border:1px solid #8a6a32',
        'border-radius:3px', 'cursor:pointer', 'font-family:Georgia,serif', 'font-size:12px',
      ].join(';');
      this.track(minus, 'click', () => this.refundPoint(key));
      row.appendChild(minus);

      const value = document.createElement('div');
      value.textContent = String(this.profileAllocation[key]);
      value.style.cssText = 'font-size:12px;color:#f2d06b;text-align:right;width:24px;font-variant-numeric:tabular-nums;';
      row.appendChild(value);

      const plus = document.createElement('button');
      plus.type = 'button';
      plus.textContent = '+';
      plus.style.cssText = [
        'width:20px', 'height:20px', 'line-height:1', 'padding:0',
        'background:#5c4322', 'color:#f4e8cc', 'border:1px solid #8a6a32',
        'border-radius:3px', 'cursor:pointer', 'font-family:Georgia,serif', 'font-size:12px',
      ].join(';');
      this.track(plus, 'click', () => this.spendPoint(key));
      row.appendChild(plus);

      block.appendChild(row);
      this.attrButtons.set(key, { plus, minus, value });
    }

    const points = document.createElement('div');
    points.textContent = `${getRemainingAttributePoints(this.profileAllocation)} point${
      getRemainingAttributePoints(this.profileAllocation) === 1 ? '' : 's'
    } remaining`;
    points.style.cssText = 'font-size:11px;color:#9c8f74;text-align:right;';
    block.appendChild(points);
    this.pointsLabel = points;

    const stats = document.createElement('div');
    stats.style.cssText = 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;margin-top:4px;';
    const derived = deriveFrontierStats(this.classDefinition(this.profileClassId)!, this.profileAllocation);
    const statDefs: Array<[string, string]> = [
      ['Health', String(derived.maxHealth)],
      ['Mana', String(derived.maxMana)],
      ['Speed', derived.moveSpeed.toFixed(2)],
      ['Damage', `${Math.round(derived.damageMultiplier * 100)}%`],
    ];
    for (const [key, value] of statDefs) {
      const box = document.createElement('div');
      box.style.cssText = 'padding:4px;background:rgba(255,255,255,0.04);border-radius:3px;';
      const k = document.createElement('div');
      k.textContent = key.toUpperCase();
      k.style.cssText = 'font-size:9px;color:#8d8570;letter-spacing:0.5px;';
      box.appendChild(k);
      const v = document.createElement('div');
      v.textContent = value;
      v.style.cssText = 'font-size:13px;color:#f7d15c;font-variant-numeric:tabular-nums;';
      box.appendChild(v);
      stats.appendChild(box);
      this.statNodes.set(key, v);
    }
    block.appendChild(stats);
    return block;
  }

  private buildAppearanceBlock(): HTMLElement {
    const block = document.createElement('div');
    block.style.cssText = 'display:flex;flex-direction:column;gap:6px;border-top:1px solid #4a3a20;padding-top:6px;';
    const heading = document.createElement('div');
    heading.textContent = 'APPEARANCE';
    heading.style.cssText = 'font-size:11px;letter-spacing:1px;color:#9c8f74;';
    block.appendChild(heading);

    const modelRow = document.createElement('div');
    modelRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const modelLabel = document.createElement('span');
    modelLabel.textContent = 'Model';
    modelLabel.style.cssText = 'font-size:11px;color:#9c8f74;min-width:44px;';
    const modelSelect = document.createElement('select');
    modelSelect.style.cssText = 'flex:1;padding:4px 6px;background:rgba(0,0,0,0.35);border:1px solid #4a3a20;color:#e8dcc2;font-family:Georgia,serif;font-size:11px;';
    for (const variant of ['operator', 'scout', 'heavy'] as const) {
      const option = document.createElement('option');
      option.value = variant;
      option.textContent = variant;
      modelSelect.appendChild(option);
    }
    modelSelect.value = this.profileAppearance.modelVariant;
    this.track(modelSelect, 'change', () =>
      this.setAppearanceField('modelVariant', modelSelect.value as any),
    );
    this.modelSelect = modelSelect;
    modelRow.appendChild(modelLabel);
    modelRow.appendChild(modelSelect);
    block.appendChild(modelRow);

    const textureRow = document.createElement('div');
    textureRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const textureLabel = document.createElement('span');
    textureLabel.textContent = 'Texture';
    textureLabel.style.cssText = 'font-size:11px;color:#9c8f74;min-width:44px;';
    const textureSelect = document.createElement('select');
    textureSelect.style.cssText = 'flex:1;padding:4px 6px;background:rgba(0,0,0,0.35);border:1px solid #4a3a20;color:#e8dcc2;font-family:Georgia,serif;font-size:11px;';
    for (const style of ['flat', 'checker', 'stripes', 'digital'] as const) {
      const option = document.createElement('option');
      option.value = style;
      option.textContent = style;
      textureSelect.appendChild(option);
    }
    textureSelect.value = this.profileAppearance.textureStyle;
    this.track(textureSelect, 'change', () =>
      this.setAppearanceField('textureStyle', textureSelect.value as any),
    );
    this.textureSelect = textureSelect;
    textureRow.appendChild(textureLabel);
    textureRow.appendChild(textureSelect);
    block.appendChild(textureRow);

    for (const field of APPEARANCE_FIELDS) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px;';
      const label = document.createElement('span');
      label.textContent = field.label;
      label.style.cssText = 'font-size:11px;color:#9c8f74;min-width:44px;';
      row.appendChild(label);

      const input = document.createElement('input');
      input.type = 'color';
      const appearance = this.profileAppearance;
      input.value = `#${(appearance[field.key] as number).toString(16).padStart(6, '0')}`;
      input.style.cssText = 'width:30px;height:22px;padding:0;border:none;background:none;cursor:pointer;';
      this.track(input, 'input', () => {
        const value = Number.parseInt(String(input.value).replace('#', ''), 16);
        this.setAppearanceField(field.key, value as any);
      });
      row.appendChild(input);
      this.appearanceInputs.set(field.key, input);
      block.appendChild(row);
    }

    return block;
  }

  private refreshControls(): void {
    if (this.classSelect) this.classSelect.value = this.profileClassId as any;
    if (this.modelSelect) this.modelSelect.value = this.profileAppearance.modelVariant;
    if (this.textureSelect) this.textureSelect.value = this.profileAppearance.textureStyle;
    for (const [gender, button] of this.genderButtons) {
      const active = gender === this.profileGender;
      button.style.cssText = active
        ? 'padding:6px 4px;text-align:center;cursor:pointer;background:rgba(242,208,107,0.12);border:1px solid #f2d06b;border-radius:4px;color:#f2d06b;font-family:Georgia,serif;font-size:11px;'
        : 'padding:6px 4px;text-align:center;cursor:pointer;background:rgba(255,255,255,0.03);border:1px solid #4a3a20;border-radius:4px;color:#b3a68c;font-family:Georgia,serif;font-size:11px;';
    }
    if (this.pointsLabel) {
      const remaining = getRemainingAttributePoints(this.profileAllocation);
      this.pointsLabel.textContent = `${remaining} point${remaining === 1 ? '' : 's'} remaining`;
    }
    if (this.nameInput) this.nameInput.value = this.profileName;
    if (this.hardcoreInput) this.hardcoreInput.checked = this.profileHardcore;
    for (const [key, { value }] of this.attrButtons) {
      value.textContent = String(this.profileAllocation[key]);
    }
    const derived = deriveFrontierStats(this.classDefinition(this.profileClassId)!, this.profileAllocation);
    const statValues: Record<string, string> = {
      Health: String(derived.maxHealth),
      Mana: String(derived.maxMana),
      Speed: derived.moveSpeed.toFixed(2),
      Damage: `${Math.round(derived.damageMultiplier * 100)}%`,
    };
    for (const [key, value] of Object.entries(statValues)) {
      const node = this.statNodes.get(key);
      if (node) node.textContent = value;
    }
    for (const [key, input] of this.appearanceInputs) {
      const appearance = this.profileAppearance;
      input.value = `#${(appearance[key] as number).toString(16).padStart(6, '0')}`;
    }
    // Rebuild the preview avatar when appearance changes.
    if (this.previewAvatar && this.previewScene) {
      this.previewScene.remove(this.previewAvatar);
      disposeAvatarGroup(this.previewAvatar);
      this.previewAvatar = createAvatarGroup(
        normalizeAvatarAppearance(this.profileAppearance),
        { includeHitbox: false },
      );
      this.previewScene.add(this.previewAvatar);
      this.renderPreview();
    }
  }

  private buttonStyle(primary: boolean): string {
    const base = [
      'padding:5px 12px', 'border:none', 'border-radius:3px',
      'cursor:pointer', 'font-family:Georgia,serif', 'font-size:12px',
    ].join(';');
    if (primary) return `${base};background:#8a6a32;color:#f4e8cc;`;
    return `${base};background:rgba(255,255,255,0.05);color:#b3a68c;border:1px solid #4a3a20;`;
  }

  /** Registers a listener and its inverse for `dispose()`. */
  private track(target: EventTarget, type: string, handler: EventListener): void {
    target.addEventListener(type, handler);
  }

  /** Remove the DOM and stop the preview loop. */
  destroy(): void {
    this.detachPreview();
    this.root?.remove();
    this.root = null;
  }
}
