/**
 * i18n — ONE owner of "what does this word say".
 *
 * WHY THIS MODULE IS IN 0-FOUNDATION
 * ----------------------------------
 * The same argument as `KeybindingStore`, and for the same reason: a mapping
 * that several layers read has to sit BELOW all of them.
 *
 *   - `HUDSystem` (2-systems) renders the health, ammo, round and horde lines.
 *   - `MainMenuRenderer` (4-runtime/ui) renders the menu's own chrome and the
 *     latest-updates panel.
 *   - `SettingsPanel` (4-runtime/ui, A5's file) will render the settings.
 *
 * A 4-runtime module cannot be imported by a 2-systems module — the layer
 * validator rejects that as an upward import — so a localisation core that
 * both of them read cannot live in either of their layers. It goes in the
 * bottom layer and imports nothing.
 *
 * WHY IT IS ONE FILE
 * ------------------
 * The lead may want this in `packages/shared-contracts/src/i18n/`, because the
 * server will eventually want the same keys. Moving it there is ONE FILE MOVE:
 *
 *   1. `git mv client/src/0-foundation/foundation/i18n.ts
 *           packages/shared-contracts/src/i18n/i18n.ts`
 *   2. add `export * from './i18n';` to `packages/shared-contracts/src/index.ts`
 *   3. change the import specifiers to `@shared/contracts`
 *
 * The module deliberately uses NO DOM types and NO client imports, so step 1
 * needs no other edit. The document root is reached through a structural type
 * (`DocumentRootLike`) rather than the DOM's `Document`, because
 * `shared-contracts` compiles without a DOM lib guarantee and a missing lib
 * would turn a one-file move into a rewrite.
 *
 * THE CONTRACT
 * ------------
 * - `t(key, params)` NEVER throws and never lies. A key that is not in the
 *   active locale falls back to the base locale, and a key that is in NEITHER
 *   renders a visible `⟨key⟩` marker AND is recorded in the diagnostics. The
 *   doctrine's black-hole rule: a fallback is only a fallback if the unknown
 *   input stays observable.
 * - An unknown LOCALE is refused, not silently replaced by the base locale.
 *   `setLocale('xx')` returns `false` and records the attempt. Swapping the
 *   player's language to one that does not exist is a bug, and answering it
 *   with "English, apparently" hides it.
 * - Every key in the table is read by real code. The guard that proves it is
 *   `test/client/engine/ui/LocalisationSlice.test.ts`, which compares the
 *   table against the `t('…')` calls in the panels that render them. A table
 *   with entries nothing renders is a table that lies.
 *
 * WHY THE FIRST SLICE IS SMALL
 * -----------------------------
 * Main menu, HUD and (by request) settings. A half-finished sweep over every
 * string in the engine is the same shape as a half-finished settings panel: a
 * control that reads nothing. This slice is finished — every key here has a
 * reader in the same commit — and the NEXT slice is a separate, deliberate
 * step.
 */

// ─── Types ──────────────────────────────────────────────────────────────

/**
 * Text direction. `rtl` is not decoration: it changes where a sentence starts,
 * and a layout that mirrors one side has to mirror the other.
 */
export type TextDirection = 'ltr' | 'rtl';

/** A language the engine can render in. */
export interface Locale {
  /** BCP-47-ish id, also the value written to `<html lang>`. */
  readonly id: string;
  /** The language's name in that language — what a language picker shows. */
  readonly name: string;
  /** Which way the text runs. */
  readonly dir: TextDirection;
}

/** Values interpolated into a `{placeholder}`. */
export type StringParams = Record<string, string | number>;

/** A table entry for one locale. */
export type StringEntries = Partial<Record<StringKey, string>>;

/**
 * Why a string could not be produced as asked.
 *
 * Recorded, never swallowed: each distinct cause is reported ONCE (the report
 * set is keyed by kind + key), because the HUD asks for the same label ten
 * times a second and an unbounded report list would be a leak with a
 * diagnostic on top.
 */
export interface StringDiagnostic {
  readonly kind: 'missing-key' | 'missing-parameter' | 'unknown-locale' | 'storage';
  readonly key: string;
  readonly detail: string;
}

/**
 * The document root, structurally.
 *
 * Deliberately not `Document`: this module must move to `shared-contracts`
 * without acquiring a DOM lib dependency, and the only thing it needs from a
 * document is the element that carries `lang` and `dir`.
 */
export interface DocumentRootLike {
  readonly documentElement: {
    setAttribute(name: string, value: string): void;
  } | null;
}

/** A storage that can hold the player's language choice. */
export interface LocaleStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

// ─── The strings ────────────────────────────────────────────────────────

/**
 * THE BASE TABLE. Every other locale falls back to this one, and the key
 * union is derived from it — so a typo in a `t()` call is a COMPILE error
 * rather than a runtime fallback that nobody notices.
 *
 * The namespaced prefixes are the panels that own the strings:
 *
 *   `common.*`  a word used by more than one panel
 *   `menu.*`    the main menu's own chrome
 *   `news.*`    the latest-updates panel
 *   `hud.*`     the in-game HUD
 *
 * A key that no panel reads is a key that lies, and the guard in
 * `test/client/engine/ui/LocalisationSlice.test.ts` fails the build for one.
 */
const EN_STRINGS = {
  'common.on': 'ON',
  'common.off': 'OFF',
  'common.run': 'RUN',

  'menu.close': 'Close menu (ESC)',
  'menu.version': 'NEXUS ENGINE {version} | High-Performance DOD',

  'news.updated': 'Updated {date}',
  'news.empty': 'No updates posted yet.',

  'hud.health': 'Health',
  'hud.reloading': 'Reloading',
  'hud.mana': 'Mana',
  'hud.satchel': 'Satchel',
  'hud.fps': 'FPS {fps}',
  'hud.editorMode': 'Editor Mode',
  'hud.entities': '{count} entities',
  'hud.spectatorMode': 'Spectator Mode',
  'hud.spectating': 'Spectating {name}',
  'hud.freeCamera': 'Free camera',
  'hud.wave': 'WAVE {wave}',
  'hud.horde': 'HORDE',
  'hud.round': 'ROUND {round}',
  'hud.killsLeft': '{kills} KILLS  ·  {left} LEFT',
  'hud.killsStatus': '{kills} KILLS  ·  {status}',
  'hud.enemiesRemaining': '{count} ENEMIES REMAINING',
  'hud.killsLimit': '{kills} / {limit} kills',
  'hud.levelMax': 'LV {level} · MAX',
  'hud.levelXp': 'LV {level} · {cur} / {max} XP',
  'hud.reserve': 'of {count} reserve',
  'hud.reserveInfinite': '∞ reserve',
  'hud.pickupGain': '+{count} {item}',
  'hud.pickupRefused': 'Pickup refused.',
  'hud.itemFallback': 'item',
  'hud.horde.start': 'Press Z to start Horde',
  'hud.horde.preparing': 'Preparing next wave',
  'hud.horde.active': 'Wave active',
  'hud.horde.ended': 'Horde ended',
  'hud.horde.victory': 'Victory! All waves cleared!',
  'hud.horde.launched': 'Horde launched',
  'hud.horde.nextWave': 'Next wave in {seconds}s',
} as const;

/**
 * The key union. Derived from the base table, so it is exactly the set of
 * keys that table has.
 */
export type StringKey = keyof typeof EN_STRINGS;

/**
 * German.
 *
 * Complete for this slice: a half-translated table is a table that silently
 * answers in two languages, and the fallback report would fire on every
 * string. The TYPE allows a partial table (so a future locale can arrive
 * incrementally), but the shipped ones are whole.
 */
const DE_STRINGS: StringEntries = {
  'common.on': 'AN',
  'common.off': 'AUS',
  'common.run': 'STARTEN',

  'menu.close': 'Menü schließen (ESC)',
  'menu.version': 'NEXUS ENGINE {version} | High-Performance DOD',

  'news.updated': 'Aktualisiert am {date}',
  'news.empty': 'Noch keine Updates veröffentlicht.',

  'hud.health': 'Gesundheit',
  'hud.reloading': 'Nachladen',
  'hud.mana': 'Mana',
  'hud.satchel': 'Rucksack',
  'hud.fps': 'FPS {fps}',
  'hud.editorMode': 'Editor-Modus',
  'hud.entities': '{count} Objekte',
  'hud.spectatorMode': 'Zuschauermodus',
  'hud.spectating': 'Zuschaut {name}',
  'hud.freeCamera': 'Freie Kamera',
  'hud.wave': 'WELLE {wave}',
  'hud.horde': 'HORDE',
  'hud.round': 'RUNDE {round}',
  'hud.killsLeft': '{kills} KILLS  ·  {left} ÜBRIG',
  'hud.killsStatus': '{kills} KILLS  ·  {status}',
  'hud.enemiesRemaining': '{count} GEGNER ÜBRIG',
  'hud.killsLimit': '{kills} / {limit} Abschüsse',
  'hud.levelMax': 'STUFE {level} · MAX',
  'hud.levelXp': 'STUFE {level} · {cur} / {max} EP',
  'hud.reserve': 'von {count} Reserve',
  'hud.reserveInfinite': '∞ Reserve',
  'hud.pickupGain': '+{count} {item}',
  'hud.pickupRefused': 'Aufnehmen verweigert.',
  'hud.itemFallback': 'Gegenstand',
  'hud.horde.start': 'Z drücken, um die Horde zu starten',
  'hud.horde.preparing': 'Nächste Welle wird vorbereitet',
  'hud.horde.active': 'Welle läuft',
  'hud.horde.ended': 'Horde beendet',
  'hud.horde.victory': 'Sieg! Alle Wellen geschafft!',
  'hud.horde.launched': 'Horde gestartet',
  'hud.horde.nextWave': 'Nächste Welle in {seconds}s',
};

/**
 * Arabic — the RIGHT-TO-LEFT path.
 *
 * `dir="rtl"` is a claim about the whole document, and a claim nobody
 * exercises is a claim nobody has tested. This locale exists so the RTL
 * branch is a thing that runs, not a thing that is described.
 */
const AR_STRINGS: StringEntries = {
  'common.on': 'تشغيل',
  'common.off': 'إيقاف',
  'common.run': 'تشغيل',

  'menu.close': 'إغلاق القائمة (ESC)',
  'menu.version': 'NEXUS ENGINE {version} | High-Performance DOD',

  'news.updated': 'تم التحديث {date}',
  'news.empty': 'لا توجد تحديثات بعد.',

  'hud.health': 'الصحة',
  'hud.reloading': 'إعادة تحميل',
  'hud.mana': 'مانا',
  'hud.satchel': 'الحقيبة',
  'hud.fps': 'FPS {fps}',
  'hud.editorMode': 'وضع المحرر',
  'hud.entities': '{count} كيان',
  'hud.spectatorMode': 'وضع المشاهدة',
  'hud.spectating': 'مشاهدة {name}',
  'hud.freeCamera': 'كاميرا حرة',
  'hud.wave': 'الموجة {wave}',
  'hud.horde': 'الغارة',
  'hud.round': 'الجولة {round}',
  'hud.killsLeft': '{kills} قتلة · {left} متبقية',
  'hud.killsStatus': '{kills} قتلة · {status}',
  'hud.enemiesRemaining': '{count} أعداء متبقون',
  'hud.killsLimit': '{kills} / {limit} قتلة',
  'hud.levelMax': 'المستوى {level} · الحد الأقصى',
  'hud.levelXp': 'المستوى {level} · {cur} / {max} خبرة',
  'hud.reserve': 'من {count} احتياطي',
  'hud.reserveInfinite': 'احتياطي ∞',
  'hud.pickupGain': '+{count} {item}',
  'hud.pickupRefused': 'تعذّر الالتقاط.',
  'hud.itemFallback': 'عنصر',
  'hud.horde.start': 'اضغط Z لبدء الغارة',
  'hud.horde.preparing': 'يجري تحضير الموجة التالية',
  'hud.horde.active': 'الموجة نشطة',
  'hud.horde.ended': 'انتهت الغارة',
  'hud.horde.victory': 'انتصار! تم إنهاء كل الموجات!',
  'hud.horde.launched': 'تم إطلاق الغارة',
  'hud.horde.nextWave': 'الموجة التالية بعد {seconds} ثانية',
};

/** The locale every other locale falls back to. */
const BASE_LOCALE_ID = 'en';

/** The base table, exported for the guard that compares it with its readers. */
export const BASE_STRINGS: Readonly<Record<StringKey, string>> = EN_STRINGS;

/**
 * The shipped translations, exported for the guard that compares them with
 * the base table.
 *
 * A half-translated table is a table that answers in two languages, and the
 * fallback report would fire on every string — so "is every key translated?"
 * is a question with an answer, and this is where the answer lives.
 */
export const DE_TABLE: Readonly<Record<string, string>> = DE_STRINGS;
export const AR_TABLE: Readonly<Record<string, string>> = AR_STRINGS;

// ─── The locales ────────────────────────────────────────────────────────

/**
 * The languages the engine ships with.
 *
 * `ar` is here for the RTL path: `dir="rtl"` is a claim about the whole
 * document, and a claim nobody exercises is a claim nobody has tested.
 */
export const LOCALES: readonly Locale[] = [
  { id: 'en', name: 'English', dir: 'ltr' },
  { id: 'de', name: 'Deutsch', dir: 'ltr' },
  { id: 'ar', name: 'العربية', dir: 'rtl' },
];

/** The locale every other locale falls back to. */
export const BASE_LOCALE: Locale = LOCALES.find((locale) => locale.id === BASE_LOCALE_ID) ?? LOCALES[0]!;

/** Where the player's language choice is persisted. */
export const LOCALE_STORAGE_KEY = 'nexus-locale-v1';

// ─── StringTable ────────────────────────────────────────────────────────

/**
 * The strings, per locale, and the resolution rules over them.
 *
 * A class, not a module-level map: the class is the thing under test, and a
 * helper bound to a module-level singleton cannot be tested honestly — a test
 * that builds its own table and asserts against the singleton is asserting
 * against an empty one.
 */
export class StringTable {
  private readonly baseLocaleId: string;
  private readonly tables = new Map<string, Map<string, string>>();
  private readonly diagnostics = new Map<string, StringDiagnostic>();
  private readonly diagnosticListeners = new Set<(diagnostic: StringDiagnostic) => void>();

  constructor(baseLocaleId: string = BASE_LOCALE_ID) {
    this.baseLocaleId = baseLocaleId;
  }

  /**
   * Add or replace a locale's entries.
   *
   * Whole-table replacement, not a merge: a locale that is re-registered with
   * fewer keys must LOSE the old ones, or a stale translation outlives the
   * key it belonged to.
   */
  register(localeId: string, entries: StringEntries): void {
    const table = new Map<string, string>();
    for (const [key, value] of Object.entries(entries)) {
      if (typeof value === 'string') table.set(key, value);
    }
    this.tables.set(localeId, table);
  }

  /** The locales this table holds. */
  get localeIds(): string[] {
    return Array.from(this.tables.keys());
  }

  /** Whether a locale carries an entry for a key. */
  has(localeId: string, key: string): boolean {
    return this.tables.get(localeId)?.has(key) ?? false;
  }

  /** The raw entry for a locale, with no fallback. */
  raw(localeId: string, key: string): string | undefined {
    return this.tables.get(localeId)?.get(key);
  }

  /**
   * Resolve a key, falling back to the base locale.
   *
   * `fallback` says whether the answer came from the locale that was asked
   * for or from the base — which is what makes an untranslated string
   * countable rather than invisible.
   */
  lookup(key: string, localeId: string): { text: string; localeId: string; fallback: boolean } | undefined {
    const direct = this.tables.get(localeId)?.get(key);
    if (direct !== undefined) return { text: direct, localeId, fallback: false };
    const base = this.tables.get(this.baseLocaleId)?.get(key);
    if (base !== undefined) return { text: base, localeId: this.baseLocaleId, fallback: true };
    return undefined;
  }

  /** Record a diagnostic. One per (kind, key): a repeat is not new information. */
  report(diagnostic: StringDiagnostic): void {
    const id = `${diagnostic.kind}:${diagnostic.key}`;
    if (this.diagnostics.has(id)) return;
    this.diagnostics.set(id, diagnostic);
    for (const listener of Array.from(this.diagnosticListeners)) listener(diagnostic);
  }

  /** Every diagnostic recorded so far. */
  get reports(): StringDiagnostic[] {
    return Array.from(this.diagnostics.values());
  }

  /** Forget the recorded diagnostics. */
  clearReports(): void {
    this.diagnostics.clear();
  }

  /** Listen for diagnostics. Returns the unsubscribe. */
  onDiagnostic(listener: (diagnostic: StringDiagnostic) => void): () => void {
    this.diagnosticListeners.add(listener);
    return () => {
      this.diagnosticListeners.delete(listener);
    };
  }
}

// ─── I18n ───────────────────────────────────────────────────────────────

/**
 * The live localisation state: the tables, the active locale, the listeners
 * that re-render when it changes, and the document's `lang`/`dir`.
 */
export class I18n {
  readonly table: StringTable;

  private current: Locale;
  private readonly localeList: readonly Locale[];
  private readonly listeners = new Set<(locale: Locale) => void>();
  private readonly storage: LocaleStorageLike | null;
  /**
   * Whether this instance owns the document's `lang`/`dir`.
   *
   * `false` for an instance that was built for one job (a test, a preview):
   * an instance that was told not to touch the document must not touch it
   * later either, when the language changes.
   */
  private readonly ownsDocument: boolean;

  constructor(options?: {
    baseLocaleId?: string;
    locales?: readonly Locale[];
    storage?: LocaleStorageLike | null;
    tables?: Record<string, StringEntries>;
    applyToDocument?: boolean;
  }) {
    const baseLocaleId = options?.baseLocaleId ?? BASE_LOCALE_ID;
    this.localeList = options?.locales ?? LOCALES;
    this.table = new StringTable(baseLocaleId);
    const tables = options?.tables ?? { en: EN_STRINGS, de: DE_STRINGS, ar: AR_STRINGS };
    for (const [localeId, entries] of Object.entries(tables)) {
      this.table.register(localeId, entries);
    }
    this.current = this.localeList.find((locale) => locale.id === baseLocaleId) ?? this.localeList[0]!;
    this.storage = options?.storage === undefined ? defaultStorage() : options.storage;
    this.ownsDocument = options?.applyToDocument !== false;

    if (this.ownsDocument) {
      this.applyDocumentLocale();
    }

    // A persisted language is applied at construction, not on first use: the
    // document's `lang`/`dir` has to be right from the first paint, and a
    // locale that only took effect after the first `t()` call would flash the
    // wrong direction.
    const persisted = this.readPersistedLocale();
    if (persisted !== null && persisted !== this.current.id) {
      this.setLocale(persisted);
    }
  }

  /** The active locale. */
  get locale(): Locale {
    return this.current;
  }

  /** The locales this instance can switch between. */
  get locales(): readonly Locale[] {
    return this.localeList;
  }

  /**
   * Switch language.
   *
   * Returns `false` for a locale this instance does not have — and records
   * the attempt. It does NOT fall back to the base locale, because a silent
   * fallback here would make a broken language picker look like a working
   * one.
   */
  setLocale(localeId: string): boolean {
    const next = this.localeList.find((locale) => locale.id === localeId);
    if (!next) {
      this.table.report({
        kind: 'unknown-locale',
        key: localeId,
        detail: `no locale "${localeId}" is registered; the active locale stays "${this.current.id}"`,
      });
      return false;
    }
    if (next.id === this.current.id) {
      this.applyDocumentLocale();
      return true;
    }
    this.current = next;
    this.persistLocale(next.id);
    this.applyDocumentLocale();
    for (const listener of Array.from(this.listeners)) listener(next);
    return true;
  }

  /**
   * Translate a key.
   *
   * The whole point of the module: one call, one meaning, one owner.
   */
  t(key: StringKey, params?: StringParams): string {
    const found = this.table.lookup(key, this.current.id);
    if (!found) {
      this.table.report({
        kind: 'missing-key',
        key,
        detail: `no entry for "${key}" in "${this.current.id}" or in the base locale "${this.table.localeIds[0] ?? '?'}"`,
      });
      return `⟨${key}⟩`;
    }
    if (found.fallback) {
      this.table.report({
        kind: 'missing-key',
        key,
        detail: `"${key}" is not translated in "${this.current.id}"; the base locale was used`,
      });
    }
    return interpolate(found.text, params, key, this.table);
  }

  /**
   * Listen for a language change. Returns the unsubscribe.
   *
   * A panel that renders a translated string and does NOT listen for the
   * change is a panel whose text is right until the player switches language,
   * which is the "correct until the first edge case" shape.
   */
  subscribe(listener: (locale: Locale) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Put the active locale on the document root.
   *
   * `lang` and `dir` are set on `<html>`, not on a panel: `dir` is inherited,
   * so a panel that set its own would fight every other panel, and `lang` is
   * what a screen reader and a browser's own hyphenation read.
   */
  applyDocumentLocale(documentRoot?: DocumentRootLike | null): void {
    if (!this.ownsDocument && documentRoot === undefined) return;
    const root = documentRoot ?? defaultDocumentRoot();
    if (!root) return;
    const element = root.documentElement;
    if (!element) return;
    element.setAttribute('lang', this.current.id);
    element.setAttribute('dir', this.current.dir);
  }

  /** The recorded diagnostics — the missing keys, parameters and locales. */
  get diagnostics(): StringDiagnostic[] {
    return this.table.reports;
  }

  /**
   * Back to the shipped state: the base locale, no persisted choice, no
   * recorded diagnostics.
   */
  reset(): void {
    this.current = this.localeList.find((locale) => locale.id === this.table.localeIds[0]) ?? this.localeList[0]!;
    try {
      this.storage?.removeItem(LOCALE_STORAGE_KEY);
    } catch (error) {
      this.table.report({ kind: 'storage', key: LOCALE_STORAGE_KEY, detail: `could not clear the stored locale: ${String(error)}` });
    }
    this.table.clearReports();
    this.applyDocumentLocale();
  }

  private readPersistedLocale(): string | null {
    if (!this.storage) return null;
    try {
      return this.storage.getItem(LOCALE_STORAGE_KEY);
    } catch (error) {
      this.table.report({ kind: 'storage', key: LOCALE_STORAGE_KEY, detail: `could not read the stored locale: ${String(error)}` });
      return null;
    }
  }

  private persistLocale(localeId: string): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(LOCALE_STORAGE_KEY, localeId);
    } catch (error) {
      this.table.report({ kind: 'storage', key: LOCALE_STORAGE_KEY, detail: `could not store the locale: ${String(error)}` });
    }
  }
}

// ─── Interpolation ──────────────────────────────────────────────────────

/**
 * Replace `{name}` with the parameter.
 *
 * A parameter that was not supplied leaves its placeholder IN THE OUTPUT and
 * is recorded — the same rule as a missing key: a broken substitution has to
 * be visible, not silently blank. A call with NO parameter object at all is
 * the same defect, so it is recorded too rather than skipping the check.
 */
function interpolate(template: string, params: StringParams | undefined, key: string, table: StringTable): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params?.[name];
    if (value === undefined) {
      table.report({
        kind: 'missing-parameter',
        key: `${key}.${name}`,
        detail: `no value for "{${name}}" in the parameters for "${key}"`,
      });
      return match;
    }
    return String(value);
  });
}

// ─── Environment ────────────────────────────────────────────────────────

function defaultDocumentRoot(): DocumentRootLike | null {
  if (typeof document === 'undefined') return null;
  return document as unknown as DocumentRootLike;
}

function defaultStorage(): LocaleStorageLike | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage as unknown as LocaleStorageLike;
  } catch {
    // Storage access throws outright when the browser has it disabled. A
    // language that cannot be remembered is still a working language, so this
    // is not worth a diagnostic — but it is worth not throwing at import.
    return null;
  }
}

// ─── The live instance ──────────────────────────────────────────────────

/**
 * The engine's one localisation instance.
 *
 * Created at import so that `<html lang dir>` is correct from the first
 * paint, and so that a panel constructed later reads the player's language
 * rather than the base one.
 */
export const i18n = new I18n();

/** Translate a key in the active locale. */
export function t(key: StringKey, params?: StringParams): string {
  return i18n.t(key, params);
}

/** Switch the active language. `false` for a locale that does not exist. */
export function setLocale(localeId: string): boolean {
  return i18n.setLocale(localeId);
}

/** The active locale. */
export function getLocale(): Locale {
  return i18n.locale;
}

/** The locales that can be selected. */
export function getLocales(): readonly Locale[] {
  return LOCALES;
}

/** Listen for a language change. Returns the unsubscribe. */
export function onLocaleChange(listener: (locale: Locale) => void): () => void {
  return i18n.subscribe(listener);
}

/** Put the active locale on the document root. */
export function applyDocumentLocale(documentRoot?: DocumentRootLike | null): void {
  i18n.applyDocumentLocale(documentRoot);
}

/** The recorded diagnostics — missing keys, parameters and locales. */
export function getStringDiagnostics(): StringDiagnostic[] {
  return i18n.diagnostics;
}
