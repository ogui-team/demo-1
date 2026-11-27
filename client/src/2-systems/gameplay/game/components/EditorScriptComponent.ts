/**
 * EditorScriptComponent
 * =====================
 * The DATA half of author-written scripting: a list of scripts attached to an
 * entity, each carrying its own source.
 *
 * WHY THE SOURCE IS INLINE
 * ────────────────────────
 * The obvious alternative is to store a library NAME and resolve it from a
 * shared library, the way Unity references a `.cs` asset by GUID. That is the
 * better model for a project with an asset pipeline. This engine has two save
 * paths (`SaveLoadManager` and `TitanContentPipeline`), a localStorage asset
 * store that a user can clear at any moment, and no map-export format that
 * carries extra files. A map that references a script it cannot find is a map
 * that silently does nothing when someone else opens it.
 *
 * So a script is copied onto the entity when it is attached. The library is a
 * source of templates to attach FROM, not a runtime dependency. The tradeoff is
 * stated plainly: editing a library script does not retroactively update
 * entities that already attached it — the editor offers "re-apply to selection"
 * for that, which is an explicit action rather than a hidden one.
 *
 * This is the same serialization contract as `objectBehavior`: plain JSON, no
 * functions, so `SaveLoadManager.serializeComponent` carries it and
 * `EditorAuthorityCoordinator` can diff it for undo.
 */

/** One script attached to an entity. */
export interface EditorScriptEntry {
  /** Library name this was attached from, shown in the inspector. */
  name: string;
  /** The JavaScript source. Executed through `ScriptingSystem.attachSource`. */
  source: string;
  /** When false the entry is kept but not run. */
  enabled: boolean;
  /**
   * Per-instance overrides for the script's declared `params` (speed, damage,
   * rise, targetId, …). Absent = use the script's own defaults. Written by the
   * inspector's per-param controls and merged into the live instance on attach.
   */
  params?: Record<string, unknown>;
}

export interface EditorScriptComponentData {
  type: 'editorScript';
  scripts: EditorScriptEntry[];
}

/** Component name. Single owner of the string — nothing else spells it out. */
export const EDITOR_SCRIPT_COMPONENT = 'editorScript';

export function createEditorScriptComponent(scripts: EditorScriptEntry[] = []): EditorScriptComponentData {
  return { type: 'editorScript', scripts: scripts.map(cloneEntry) };
}

/**
 * Normalize whatever is in `component.data.scripts` into a safe list.
 *
 * Drops entries that cannot be run (no source) and coerces `enabled` to a real
 * boolean. Unknown extra keys on an entry are preserved, because a future field
 * must not be silently deleted by an older editor opening the map.
 */
export function normalizeEditorScripts(raw: unknown): EditorScriptEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: EditorScriptEntry[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const source = typeof record.source === 'string' ? record.source : '';
    if (source.trim().length === 0) continue;
    const name = typeof record.name === 'string' && record.name.trim().length > 0
      ? record.name.trim()
      : 'script';
    const normalized: EditorScriptEntry = { ...record, name, source, enabled: record.enabled !== false };
    // `params` is a plain-object override map; keep it only when it really is one.
    if (normalized.params && typeof normalized.params === 'object' && !Array.isArray(normalized.params)) {
      normalized.params = { ...normalized.params };
    } else {
      delete normalized.params;
    }
    out.push(normalized);
  }
  return out;
}

function cloneEntry(entry: EditorScriptEntry): EditorScriptEntry {
  return {
    name: entry.name,
    source: entry.source,
    enabled: entry.enabled !== false,
    ...(entry.params ? { params: { ...entry.params } } : {}),
  };
}
