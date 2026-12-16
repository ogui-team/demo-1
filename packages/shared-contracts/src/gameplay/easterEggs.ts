/**
 * E25: ten world easter eggs (shared contract).
 *
 * Each egg is a deterministic world position/trigger with a one-time per-account
 * reward, optional night window and optional conditional trigger (e.g. fast
 * passage). Text lives in the i18n dictionaries (DE/EN), never inline.
 */

export type EggTrigger = 'proximity' | 'fast_passage' | 'time_of_day' | 'interaction' | 'session_count';

export interface EasterEgg {
  readonly id: string;
  readonly position: readonly [number, number, number];
  readonly trigger: EggTrigger;
  readonly radiusM: number;
  readonly nightWindow?: { readonly startHour: number; readonly endHour: number };
  readonly requiresSessionCount?: number;
  readonly requiresRole?: string;
  readonly rewardGold: number;
  readonly rewardItemId?: string;
  readonly buff?: { readonly id: string; readonly seconds: number };
  readonly textDe: string;
  readonly textEn: string;
}

export const EASTER_EGGS: readonly EasterEgg[] = [
  { id: 'egg_sunwell_stone', position: [0, 0, 0], trigger: 'interaction', radiusM: 4, rewardGold: 25, textDe: 'Der Grabstein flüstert: ein Segen.', textEn: 'The gravestone whispers a blessing.' },
  { id: 'egg_iron_ridge_monument', position: [1200, 0, -800], trigger: 'proximity', radiusM: 25, rewardGold: 40, textDe: 'Das Denkmal erinnert einen Stern.', textEn: 'The monument remembers a star.' },
  { id: 'egg_drowned_boathook', position: [-140, 320, -4.2], trigger: 'proximity', radiusM: 8, rewardGold: 50, rewardItemId: 'tide_toast', buff: { id: 'undead_blessing', seconds: 300 }, textDe: 'Das Boot liegt still in der Tiefe.', textEn: 'The boat rests still in the deep.' },
  { id: 'egg_karl_golem', position: [300, 0, 500], trigger: 'interaction', radiusM: 6, rewardGold: 30, textDe: 'Karl dreht sich dreimal und flüstert.', textEn: 'Karl turns three times and whispers.' },
  { id: 'egg_gate_flash', position: [800, 0, 200], trigger: 'fast_passage', radiusM: 12, rewardGold: 15, textDe: 'Der Blitz hinter dem Tor.', textEn: 'The flash behind the gate.' },
  { id: 'egg_midnight_penner', position: [-600, 0, 600], trigger: 'time_of_day', radiusM: 20, nightWindow: { startHour: 0, endHour: 0.333 }, rewardGold: 60, buff: { id: 'king_of_the_pen', seconds: 1800 }, textDe: 'Der Penner trifft sich mitten in der Nacht.', textEn: 'The penner meets in the dead of night.' },
  { id: 'egg_tavern_oll_dialog', position: [100, 0, 150], trigger: 'interaction', radiusM: 5, rewardGold: 20, textDe: 'Der Wirt ölt seinen Automaten.', textEn: 'The tavern keeper oils his automaton.' },
  { id: 'egg_training_dummy', position: [400, 0, 0], trigger: 'session_count', radiusM: 10, requiresSessionCount: 100, rewardGold: 35, textDe: 'Die Trainingspuppe brüllt nach Applaus.', textEn: 'Training dummy bellows for applause.' },
  { id: 'egg_skeleton_bard', position: [0, 0, -1200], trigger: 'interaction', radiusM: 7, rewardGold: 45, buff: { id: 'good_humor', seconds: 600 }, textDe: 'Der Skelett-Barde tanzt im Fluss.', textEn: 'The skeleton bard dances in the river.' },
  { id: 'egg_world_edge', position: [0, 0, 4850], trigger: 'proximity', radiusM: 30, rewardGold: 35, textDe: 'Das Ende der Welt: eine letzte Truhe.', textEn: 'The edge of the world: one last chest.' },
];

export const EASTER_EGG_BY_ID: ReadonlyMap<string, EasterEgg> = new Map(EASTER_EGGS.map((e) => [e.id, e]));

export const EASTER_EGG_COUNT = EASTER_EGGS.length;

export function eggInNightWindow(egg: EasterEgg, hour: number): boolean {
  if (!egg.nightWindow) return true;
  const { startHour, endHour } = egg.nightWindow;
  if (startHour <= endHour) return hour >= startHour && hour < endHour;
  // overnight window (e.g. 22:00-02:00)
  return hour >= startHour || hour < endHour;
}
