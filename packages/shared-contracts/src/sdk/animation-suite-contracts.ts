/**
 * Animation Suite Exchange Contract
 *
 * Versioned payload shape for the two-way bridge between this engine and the
 * external monster/enemy animation suite ("aistudio"):
 *
 *   engine  →  suite  : export payload  (enemy/prefab catalog, model registry,
 *                          rest transforms)
 *   suite   →  engine : import payload  (per-enemy animation assignments:
 *                          idle / walk / attack / cast clips + playback)
 *
 * The suite authors the actual clips against each model key; this contract
 * only names them and wires them to prefabs so the engine's AnimationSystem
 * can play them on spawn. Nothing here touches the scene graph or three.js,
 * so the contract stays independent of the client and server layers.
 */

export const ANIMATION_SUITE_CONTRACT_VERSION = '1.0.0';

export interface AnimationSuiteVector3 {
  x: number;
  y: number;
  z: number;
}

export interface AnimationSuiteRestTransform {
  position: AnimationSuiteVector3;
  rotation: AnimationSuiteVector3;
  scale: AnimationSuiteVector3;
}

/** One catalog entry the suite shows in its enemy/prop browser. */
export interface AnimationSuiteEnemyEntry {
  id: string;
  label: string;
  category: string;
  tags: string[];
  accentColor: string;
  assetUrl: string | null;
  modelKey: string | null;
  /** Rest transform authored on the prefab (base pose the suite returns to on pause). */
  rest: AnimationSuiteRestTransform;
  gameplay?: { hp?: number; speed?: number; aiType?: string };
}

/** One registered model the suite can target with clips. */
export interface AnimationSuiteModelEntry {
  key: string;
  path: string | null;
  type: 'model';
  loaded: boolean;
  variants: number;
  /** Authored clip names on the model (idle, walk, attack, cast, ...). Empty for procedural models. */
  clipNames: string[];
}

/** One authored clip the suite can assign to a state. */
export interface AnimationSuiteClip {
  id: string;
  name: string;
  loop: boolean;
  speed: number;
  duration: number;
  trackCount: number;
}

/** Per-enemy animation assignment authored in the suite and imported back. */
export interface AnimationSuiteEnemyAssignment {
  idle?: string;
  walk?: string;
  attack?: string;
  cast?: string;
  speed?: number;
  loop?: boolean;
}

export interface AnimationSuiteExportPayload {
  version: string;
  engineVersion: string;
  generatedAt: number;
  enemies: AnimationSuiteEnemyEntry[];
  models: AnimationSuiteModelEntry[];
  clipLibrary: AnimationSuiteClip[];
}

export interface AnimationSuiteImportPayload {
  version: string;
  engineVersion: string;
  assignments: Record<string, AnimationSuiteEnemyAssignment>;
}

export interface AnimationSuiteImportResult {
  accepted: boolean;
  applied: number;
  rejected: Array<{ enemyId: string; reason: string }>;
  errors: string[];
}

/** The animation component fields the engine applies to a living entity. */
export interface AnimationSuiteAppliedAnimation {
  clip: string;
  speed: number;
  loop: boolean;
  blendTime: number;
}

export const DEFAULT_ANIMATION_SUITE_APPLIED_ANIMATION: AnimationSuiteAppliedAnimation = {
  clip: '',
  speed: 1,
  loop: true,
  blendTime: 0.2,
};
