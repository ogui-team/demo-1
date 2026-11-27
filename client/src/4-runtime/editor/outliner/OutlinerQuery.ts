// File: client/src/4-runtime/editor/outliner/OutlinerQuery.ts
//
// Milestone 3 — outliner search/filter query engine. Token-based syntax:
//   name:foo  type:Mesh  has:Script  tag:Enemy  layer:Default  is:Visible
//   is:Locked  /regex/  bareword (name contains)
// Pure and case-insensitive except regex. No DOM.

export interface OutlinerEntity {
  id: string;
  name: string;
  type: string;
  tags?: string[];
  layer?: string;
  visible?: boolean;
  locked?: boolean;
  hasScript?: boolean;
}

export interface QueryToken {
  field: 'name' | 'type' | 'has' | 'tag' | 'layer' | 'is' | 'regex' | 'text';
  value: string;
}

const FIELD_ALIASES: Record<string, QueryToken['field']> = {
  name: 'name', type: 'type', has: 'has', tag: 'tag', layer: 'layer', is: 'is',
};

/** Parse a query string into tokens. Unknown `field:` prefixes become text. */
export function parseQuery(input: string): QueryToken[] {
  const tokens: QueryToken[] = [];
  const re = /(\/.*\/)|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(input)) !== null) {
    const raw = match[0];
    if (raw.startsWith('/') && raw.endsWith('/') && raw.length > 1) {
      tokens.push({ field: 'regex', value: raw.slice(1, -1) });
      continue;
    }
    const idx = raw.indexOf(':');
    if (idx > 0) {
      const field = FIELD_ALIASES[raw.slice(0, idx).toLowerCase()];
      if (field) { tokens.push({ field, value: raw.slice(idx + 1) }); continue; }
    }
    tokens.push({ field: 'text', value: raw });
  }
  return tokens;
}

function safeRegex(pattern: string): RegExp | null {
  try { return new RegExp(pattern, 'i'); } catch { return null; }
}

/** True when the entity satisfies EVERY token (AND semantics). */
export function matchEntity(entity: OutlinerEntity, tokens: QueryToken[]): boolean {
  const name = entity.name.toLowerCase();
  const type = entity.type.toLowerCase();
  const tags = (entity.tags ?? []).map((t) => t.toLowerCase());
  const layer = (entity.layer ?? '').toLowerCase();

  for (const token of tokens) {
    const value = token.value.toLowerCase();
    switch (token.field) {
      case 'name': if (!name.includes(value)) return false; break;
      case 'text': if (!name.includes(value)) return false; break;
      case 'type': if (type !== value) return false; break;
      case 'has':
        if (value === 'script' || value === 'scripts') { if (!entity.hasScript) return false; }
        else if (!(entity as unknown as Record<string, unknown>)[value]) return false;
        break;
      case 'tag': if (!tags.includes(value)) return false; break;
      case 'layer': if (layer !== value) return false; break;
      case 'is':
        if (value === 'visible') { if (entity.visible === false) return false; }
        else if (value === 'hidden') { if (entity.visible !== false) return false; }
        else if (value === 'locked') { if (!entity.locked) return false; }
        else if (value === 'unlocked') { if (entity.locked) return false; }
        break;
      case 'regex': {
        const re = safeRegex(token.value);
        if (re && !re.test(entity.name)) return false;
        break;
      }
    }
  }
  return true;
}

export function filterEntities(entities: readonly OutlinerEntity[], query: string): OutlinerEntity[] {
  const tokens = parseQuery(query);
  if (tokens.length === 0) return [...entities];
  return entities.filter((entity) => matchEntity(entity, tokens));
}