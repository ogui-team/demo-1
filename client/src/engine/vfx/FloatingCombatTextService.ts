/**
 * FloatingCombatTextService — GPU billboard combat text (damage, heal, crit).
 *
 * PURPOSE
 * -------
 * Combat numbers float above units without any DOM elements. Each digit is a
 * quad instanced from a glyph atlas, so a whole damage string ("124 CRIT") is
 * one InstancedMesh draw call. The text drifts upward in a gentle arc, scales
 * up on crits, and fades out over its lifetime.
 *
 * DESIGN
 * ------
 * - Glyph atlas: a single canvas texture with digits 0–9, '.', ',', ' ', and
 *   '!' laid out in a grid. Each glyph has a known UV cell.
 * - One InstancedMesh per active text, capacity = max string length.
 * - Per-instance data encodes position + scale + colour + alpha; per-instance
 *   UV offset selects the glyph cell from the atlas.
 * - All instances are registered with the GPUResourceManager so a scene reset
 *   releases the atlas texture and every InstancedMesh.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** One floating text instance. */
interface FloatingText {
  readonly mesh: THREE.InstancedMesh;
  readonly geometry: THREE.InstancedBufferGeometry;
  /** Per-instance transform: [x, y, z, scale] × capacity. */
  readonly transform: Float32Array;
  /** Per-instance colour+alpha: [r, g, b, alpha] × capacity. */
  readonly colorAlpha: Float32Array;
  /** Per-instance glyph UV: [u, v, width, height] × capacity. */
  readonly glyphUv: Float32Array;
  readonly capacity: number;
  /** Seconds remaining before this text is retired. */
  ttl: number;
  /** World position of the text's anchor. */
  readonly position: THREE.Vector3;
  /** Current vertical offset from anchor (arc). */
  offsetY: number;
  /** Whether this is a crit (bigger scale, brighter). */
  crit: boolean;
}

/** Result of spawning a text. */
export interface CombatTextHandle {
  readonly id: number;
  /** Immediately dismiss the text. */
  dismiss(): void;
}

/** Glyph cell in the atlas. */
interface GlyphCell {
  readonly u: number;
  readonly v: number;
  readonly width: number;
  readonly height: number;
}

/** Characters supported by the glyph atlas. */
const GLYPHS = '0123456789.,! ';

/** Default colours. */
const COLOR_NORMAL = 0xffffff;
const COLOR_CRIT = 0xffdd44;
const COLOR_HEAL = 0x44ff88;

/** Configuration for the combat text service. */
export interface FloatingCombatTextConfig {
  /** Atlas size in pixels (square). Default 512. */
  atlasSize?: number;
  /** Glyph cell size in pixels. Default 64. */
  glyphSize?: number;
  /** Maximum concurrent texts. Default 32. */
  maxConcurrent?: number;
  /** Seconds a text lives. Default 1.6. */
  lifetime?: number;
  /** Upward drift speed, m/s. Default 2. */
  driftSpeed?: number;
  /** Arc height at the peak of the drift. Default 0.8. */
  arcHeight?: number;
  /** Base scale. Default 1. */
  baseScale?: number;
  /** Crit scale multiplier. Default 1.6. */
  critScale?: number;
}

/** Build a glyph atlas canvas texture. Digits are laid out in a single row. */
function buildGlyphAtlas(config: Required<FloatingCombatTextConfig>): THREE.Texture {
  const size = config.atlasSize;
  const glyph = config.glyphSize;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[FloatingCombatTextService] no 2d context');

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';

  const cellPx = glyph * 0.7;
  const cols = Math.floor(size / glyph);
  for (let i = 0; i < GLYPHS.length; i++) {
    const ch = GLYPHS[i];
    const cx = (i % cols) * glyph + glyph / 2;
    const cy = Math.floor(i / cols) * glyph + glyph / 2;
    ctx.font = `${cellPx}px sans-serif`;
    ctx.fillText(ch, cx, cy);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/** UV cell for a glyph character. */
function glyphCell(ch: string, config: Required<FloatingCombatTextConfig>): GlyphCell | null {
  const idx = GLYPHS.indexOf(ch);
  if (idx < 0) return null;
  const cols = Math.floor(config.atlasSize / config.glyphSize);
  const col = idx % cols;
  const row = Math.floor(idx / cols);
  const g = config.glyphSize;
  const s = config.atlasSize;
  return {
    u: col * g / s,
    v: row * g / s,
    width: g / s,
    height: g / s,
  };
}

/**
 * FloatingCombatTextService — owns the glyph atlas and the text pool.
 *
 * Call `spawn(text, position, options)` to show a combat number, then let the
 * service's `update(dt)` advance all texts each frame.
 */
export class FloatingCombatTextService {
  private readonly scene: THREE.Scene;
  private readonly manager: GPUResourceManager | null;
  private readonly config: Required<FloatingCombatTextConfig>;

  /** The glyph atlas texture. */
  private readonly atlas: THREE.Texture;
  /** UV cells per glyph char. */
  private readonly cells = new Map<string, GlyphCell | null>();

  /** All texts, active or retired. */
  private readonly texts: FloatingText[] = [];
  /** Active text handles, by id. */
  private readonly active = new Map<number, FloatingText>();
  /** Next unique id. */
  private nextId = 0;

  private disposed = false;

  constructor(
    config: FloatingCombatTextConfig = {},
    manager: GPUResourceManager | null = null,
  ) {
    const scene = getScene();
    if (!scene) throw new Error('[FloatingCombatTextService] scene not initialized');

    this.scene = scene;
    this.manager = manager ?? null;
    this.config = {
      atlasSize: config.atlasSize ?? 512,
      glyphSize: config.glyphSize ?? 64,
      maxConcurrent: config.maxConcurrent ?? 32,
      lifetime: config.lifetime ?? 1.6,
      driftSpeed: config.driftSpeed ?? 2,
      arcHeight: config.arcHeight ?? 0.8,
      baseScale: config.baseScale ?? 1,
      critScale: config.critScale ?? 1.6,
    };

    this.atlas = buildGlyphAtlas(this.config);
    if (this.manager) {
      this.manager.registerTexture('combat_text_atlas', this.atlas);
    }

    // Pre-compute glyph cells.
    for (const ch of GLYPHS) {
      this.cells.set(ch, glyphCell(ch, this.config));
    }
  }

  /**
   * Spawn a floating combat text.
   *
   * @param text — the string to render (digits, '.', ',', '!', spaces).
   * @param position — world position anchor (e.g. the unit's head).
   * @param options — crit, heal, color override.
   * @returns a handle to dismiss the text early.
   */
  spawn(
    text: string,
    position: { x: number; y: number; z: number },
    options: {
      /** Whether this is a critical hit (bigger, brighter). */
      crit?: boolean;
      /** Whether this is a heal (green tint). */
      heal?: boolean;
      /** Explicit colour override. */
      color?: number;
      /** Seconds the text lives. Defaults to config lifetime. */
      lifetime?: number;
    } = {},
  ): CombatTextHandle {
    if (this.disposed) {
      return { id: -1, dismiss: () => {} };
    }

    const textObj = this.allocateText(text.length);
    textObj.ttl = options.lifetime ?? this.config.lifetime;
    textObj.offsetY = 0;
    textObj.crit = options.crit ?? false;
    textObj.position.set(position.x, position.y, position.z);

    const color = options.color ?? (options.heal ? COLOR_HEAL : options.crit ? COLOR_CRIT : COLOR_NORMAL);
    const scale = options.crit ? this.config.baseScale * this.config.critScale : this.config.baseScale;

    const r = ((color >> 16) & 0xff) / 255;
    const g = ((color >> 8) & 0xff) / 255;
    const b = (color & 0xff) / 255;

    // Build per-instance data: one quad per character.
    const transform = textObj.transform;
    const colorAlpha = textObj.colorAlpha;
    const instanceCount = text.length;
    for (let i = 0; i < instanceCount; i++) {
      const o = i * 4;
      transform[o] = position.x;
      transform[o + 1] = position.y;
      transform[o + 2] = position.z;
      transform[o + 3] = scale;

      colorAlpha[o] = r;
      colorAlpha[o + 1] = g;
      colorAlpha[o + 2] = b;
      colorAlpha[o + 3] = 1;
    }

    // Write glyph UV offsets into the per-instance attribute.
    this.writeGlyphUVs(textObj, text);

    // Upload initial data.
    this.uploadInstanceData(textObj);

    const id = this.nextId++;
    this.active.set(id, textObj);
    this.scene.add(textObj.mesh);
    textObj.mesh.count = instanceCount;

    return {
      id,
      dismiss: () => {
        this.retire(id);
      },
    };
  }

  /** Advance all texts by `dt`. Call once per frame from the render/update channel. */
  update(dt: number): void {
    if (this.disposed) return;

    for (const [id, text] of this.active) {
      text.ttl -= dt;

      // Arc: ascend then descend.
      const lifePct = 1 - text.ttl / this.config.lifetime;
      const arc = Math.sin(lifePct * Math.PI) * this.config.arcHeight;
      text.offsetY = arc;

      // Fade out in the last 40%.
      let alpha = 1;
      if (lifePct > 0.6) {
        alpha = 1 - (lifePct - 0.6) / 0.4;
      }
      alpha = Math.max(0, Math.min(1, alpha));

      const scale = text.crit
        ? this.config.baseScale * this.config.critScale * (1 + 0.3 * Math.sin(lifePct * 10))
        : this.config.baseScale;

      const transform = text.transform;
      const colorAlpha = text.colorAlpha;
      const instanceCount = text.capacity;
      for (let i = 0; i < instanceCount; i++) {
        const o = i * 4;
        transform[o] = text.position.x;
        transform[o + 1] = text.position.y + text.offsetY;
        transform[o + 2] = text.position.z;
        transform[o + 3] = scale;

        colorAlpha[o + 3] = alpha;
      }

      this.uploadInstanceData(text);

      if (text.ttl <= 0) {
        this.retire(id);
      }
    }
  }

  /** Retire a text and return it to the pool. */
  private retire(id: number): void {
    const text = this.active.get(id);
    if (!text) return;
    this.active.delete(id);
    text.mesh.visible = false;
    text.mesh.count = 0;
  }

  /** Allocate a text from the pool, creating one if necessary. */
  private allocateText(maxChars: number): FloatingText {
    // Reuse a retired text if any has enough capacity.
    for (const text of this.texts) {
      if (!this.active.has(text.mesh.userData.textId as number) && text.capacity >= maxChars) {
        return text;
      }
    }

    const text = this.buildText(maxChars);
    this.texts.push(text);
    return text;
  }

  /** Build a new InstancedMesh text. */
  private buildText(maxChars: number): FloatingText {
    // Geometry: one unit quad, instanced.
    const geometry = new THREE.InstancedBufferGeometry();
    const pos = new Float32Array([
      -0.5, -0.5, 0,
       0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5,  0.5, 0,
    ]);
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));

    const uvs = new Float32Array([
      0, 1,
      1, 1,
      1, 0,
      0, 1,
      1, 0,
      0, 0,
    ]);
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

    // Per-instance transform: [x, y, z, scale].
    const transform = new Float32Array(maxChars * 4);
    const transformAttr = new THREE.InstancedBufferAttribute(transform, 4);
    transformAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceTransform', transformAttr);

    // Per-instance colour+alpha: [r, g, b, alpha].
    const colorAlpha = new Float32Array(maxChars * 4);
    const colorAlphaAttr = new THREE.InstancedBufferAttribute(colorAlpha, 4);
    colorAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceColorAlpha', colorAlphaAttr);

    // Per-instance glyph UV: [u, v, width, height].
    const glyphUv = new Float32Array(maxChars * 4);
    const glyphUvAttr = new THREE.InstancedBufferAttribute(glyphUv, 4);
    glyphUvAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceGlyphUv', glyphUvAttr);

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      vertexShader: FCT_VERT,
      fragmentShader: FCT_FRAG,
      uniforms: {
        uAtlas: { value: this.atlas },
      },
    });

    const mesh = new THREE.InstancedMesh(geometry, material, maxChars);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.count = 0;

    const id = this.nextId++;
    mesh.userData.textId = id;

    const text: FloatingText = {
      mesh,
      geometry,
      transform,
      colorAlpha,
      glyphUv,
      capacity: maxChars,
      ttl: 0,
      position: new THREE.Vector3(),
      offsetY: 0,
      crit: false,
    };

    if (this.manager) {
      this.manager.registerMaterial(`fct_${id}`, material);
    }

    return text;
  }

  /** Write glyph UV offsets into the per-instance attribute. */
  private writeGlyphUVs(text: FloatingText, str: string): void {
    const attr = text.geometry.attributes.instanceGlyphUv as THREE.InstancedBufferAttribute;
    const array = attr.array as Float32Array;
    for (let i = 0; i < str.length; i++) {
      const cell = this.cells.get(str[i]);
      const o = i * 4;
      if (cell) {
        array[o] = cell.u;
        array[o + 1] = cell.v;
        array[o + 2] = cell.width;
        array[o + 3] = cell.height;
      } else {
        array[o] = 0;
        array[o + 1] = 0;
        array[o + 2] = 0;
        array[o + 3] = 0;
      }
    }
    attr.needsUpdate = true;
  }

  /** Upload per-instance data to the GPU attributes. */
  private uploadInstanceData(text: FloatingText): void {
    const transformAttr = text.geometry.attributes.instanceTransform as THREE.InstancedBufferAttribute;
    const colorAttr = text.geometry.attributes.instanceColorAlpha as THREE.InstancedBufferAttribute;
    (transformAttr.array as Float32Array).set(text.transform);
    (colorAttr.array as Float32Array).set(text.colorAlpha);
    transformAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
  }

  /** How many texts are currently active. */
  get activeCount(): number {
    return this.active.size;
  }

  /** Dispose every text and the atlas. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.atlas.dispose();
    for (const text of this.texts) {
      if (text.mesh.parent) text.mesh.parent.remove(text.mesh);
      text.geometry.dispose();
      const mat = text.mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    }
    this.texts.length = 0;
    this.active.clear();
  }
}

/** Vertex shader: billboard quad facing the camera, with per-instance data. */
const FCT_VERT = /* glsl */ `
attribute vec4 instanceTransform; // x, y, z, scale
attribute vec4 instanceColorAlpha; // r, g, b, alpha
attribute vec4 instanceGlyphUv;   // u, v, width, height
uniform sampler2D uAtlas;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vColor;
void main() {
  // Billboard: face the camera using modelViewMatrix rotation columns.
  vec3 right = mat3(modelViewMatrix)[0];
  vec3 up = mat3(modelViewMatrix)[1];
  vec3 pos = instanceTransform.xyz;
  float scale = instanceTransform.w;
  // Build a quad centered at pos, facing camera.
  vec3 offset = right * position.x * scale + up * position.y * scale;
  vec4 worldPos = modelViewMatrix * vec4(pos + offset, 1.0);
  gl_Position = projectionMatrix * worldPos;

  vUv = uv * instanceGlyphUv.zw + instanceGlyphUv.xy;
  vAlpha = instanceColorAlpha.w;
  vColor = instanceColorAlpha.rgb;
}
`;

/** Fragment shader: sample the glyph atlas, tint by colour. */
const FCT_FRAG = /* glsl */ `
uniform sampler2D uAtlas;
varying vec2 vUv;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float glyph = texture2D(uAtlas, vUv).r;
  if (glyph < 0.5) discard;
  gl_FragColor = vec4(vColor, vAlpha * glyph);
}
`;
