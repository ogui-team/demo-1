/**
 * scripts/generate-skill-gallery.cjs
 *
 * Generates docs/skill-gallery.html — a static visual catalogue of all 300
 * marathon tome skills. Data is read exclusively from the built
 * shared-contracts dist (single source of truth): MARATHON_SPEC drives every
 * card; nothing is hand-typed, so the gallery cannot drift from the contracts.
 *
 * NOTE: the embedded browser script deliberately uses string concatenation
 * (no template literals) because it lives inside this file's own template
 * literal — a backtick inside would terminate the outer string early.
 */

const path = require('path');
const fs = require('fs');

const { MARATHON_SPEC, MARATHON_SKILL_DEFINITIONS, MARATHON_ELEMENT_COLOR, MARATHON_ELEMENT_SYMBOL } =
  require(path.resolve(__dirname, '../packages/shared-contracts/dist/gameplay/tome-marathon.js'));

const outPath = path.resolve(__dirname, '../docs/skill-gallery.html');

// Delivery type -> label + icon SVG (concatenated, no backticks in browser script)
const DELIVERY_INFO = {
  area:       { label: 'AoE',       icon: '<circle cx="12" cy="12" r="6" fill="none" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="12" r="2" fill="#fff"/>' },
  projectile: { label: 'Projectile', icon: '<path d="M4 4 L12 12 L20 4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>' },
  summon:     { label: 'Summon',    icon: '<circle cx="8" cy="12" r="2" fill="#fff"/><circle cx="12" cy="8" r="2" fill="#fff"/><circle cx="16" cy="12" r="2" fill="#fff"/><circle cx="12" cy="16" r="2" fill="#fff"/>' },
  self:       { label: 'Self',      icon: '<circle cx="12" cy="9" r="3" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M12 12 L12 18" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>' },
  hitscan:    { label: 'Hitscan',   icon: '<path d="M4 12 L20 12" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/><path d="M12 4 L12 20" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>' },
};

// Archetype -> glyph SVG path content (16x16 viewBox)
const ARCHETYPE_GLYPH = {
  blocker:   '<path d="M4 4 h8 v8 h-8 z" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M4 12 h8" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>',
  enclosure: '<rect x="4" y="4" width="8" height="8" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M4 4 l8 8 M12 4 l-8 8" stroke="#fff" stroke-width="1.5"/>',
  trap:      '<path d="M4 12 l4-8 l4 8" fill="none" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="8" r="2" fill="#fff"/>',
  cloud:     '<ellipse cx="8" cy="8" rx="5" ry="4" fill="none" stroke="#fff" stroke-width="1.5"/><circle cx="4" cy="10" r="2" fill="#fff"/><circle cx="12" cy="10" r="2" fill="#fff"/>',
  tether:    '<circle cx="6" cy="6" r="2" fill="#fff"/><circle cx="10" cy="10" r="2" fill="#fff"/><path d="M8 8 l2 2" stroke="#fff" stroke-width="1.5"/>',
  sentry:    '<circle cx="12" cy="6" r="3" fill="#fff"/><rect x="10" y="9" width="4" height="5" fill="#fff"/>',
  clone:     '<rect x="5" y="4" width="6" height="8" fill="none" stroke="#fff" stroke-width="1.5"/><rect x="7" y="6" width="6" height="8" fill="none" stroke="#fff" stroke-width="1.5"/>',
  portal:    '<path d="M6 4 h4 v8 H6 z" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M6 4 l4 4 M10 4 l-4 4" stroke="#fff" stroke-width="1.5"/>',
  seal:      '<rect x="6" y="5" width="4" height="6" rx="1" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M8 5 l0 3 M10 7 l-2 0" stroke="#fff" stroke-width="1.5"/>',
  swarm:     '<circle cx="7" cy="7" r="1.5" fill="#fff"/><circle cx="11" cy="7" r="1.5" fill="#fff"/><circle cx="9" cy="11" r="1.5" fill="#fff"/><circle cx="7" cy="11" r="1.5" fill="#fff"/><circle cx="11" cy="11" r="1.5" fill="#fff"/>',
};

const defById = new Map(MARATHON_SKILL_DEFINITIONS.map((d) => [d.id, d]));

// ── Build spec JSON (plain data, safe to embed) ──
const specRows = MARATHON_SPEC.map((s) => {
  const def = defById.get(s.skillId);
  return {
    n: s.n,
    skillId: s.skillId,
    name: s.name,
    tomeItemId: s.tomeItemId,
    element: s.element,
    archetype: s.archetype,
    phase: s.phase,
    mechanic: s.mechanic,
    minLevel: s.minLevel,
    minAttribute: s.minAttribute,
    minAttributeValue: s.minAttributeValue,
    def: def ? {
      base: {
        castTimeMs: def.base.castTimeMs,
        manaCost: def.base.manaCost,
        cooldownMs: def.base.cooldownMs,
        damage: Math.round(def.base.damage),
        range: def.base.range,
      },
      delivery: { type: def.delivery.type },
    } : null,
  };
});

// ── Browser script (NO template literals — plain concatenation only) ──
const browserScript = `
var SPEC = __SPEC_JSON__;
var DELIVERY = __DELIVERY_JSON__;
var GLYPH = __GLYPH_JSON__;
var COLOR = __COLOR_JSON__;
var SYMBOL = __SYMBOL_JSON__;

var grid = document.getElementById('grid');
var emptyEl = document.getElementById('empty');
var totalEl = document.getElementById('total');
var searchInput = document.getElementById('search');
var activeFilters = {};

function esc(str) {
  return String(str).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function statRow(label, value) {
  return '<div class="stat"><div class="stat-label">' + esc(label) + '</div><div class="stat-value">' + esc(String(value)) + '</div></div>';
}

function glyphSvg(kind) {
  return '<svg class="glyph" viewBox="0 0 16 16" aria-hidden="true">' + (GLYPH[kind] || '') + '</svg>';
}

function deliverySvg(kind) {
  var info = DELIVERY[kind] || { icon: '' };
  return '<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true">' + info.icon + '</svg>';
}

function badge(text, cls) {
  return '<span class="badge ' + cls + '">' + esc(text) + '</span>';
}

function buildCard(s) {
  var base = (s.def && s.def.base) || {};
  var del = (s.def && s.def.delivery) || {};
  var elemColor = COLOR[s.element] || '#666666';
  var deliveryKey = del.type || 'area';
  var dInfo = DELIVERY[deliveryKey] || { label: deliveryKey };
  var tierLevels = [1, 6, 12, 18, 24, 30];
  var tierSegs = '';
  for (var i = 0; i < tierLevels.length; i++) {
    tierSegs += '<div class="tier-seg done" title="Tier ' + (i + 1) + ' — skill level ' + tierLevels[i] + '"></div>';
  }
  var stats = [
    ['Damage', Math.round(base.damage || 0)],
    ['Mana', base.manaCost || 0],
    ['Cooldown', ((base.cooldownMs || 0) / 1000).toFixed(1) + 's'],
    ['Cast', ((base.castTimeMs || 0) / 1000).toFixed(2) + 's'],
    ['Range', (base.range || 0) + ' m'],
    ['Min level', s.minLevel],
    ['Attribute', (s.minAttribute || '—') + ': ' + (s.minAttributeValue || '—')],
    ['Delivery', dInfo.label]
  ];
  var statHtml = '';
  for (var j = 0; j < stats.length; j++) statHtml += statRow(stats[j][0], stats[j][1]);

  return '<article class="card" style="--element-color:' + elemColor + '"'
    + ' data-phase="' + s.phase + '"'
    + ' data-element="' + esc(s.element) + '"'
    + ' data-archetype="' + esc(s.archetype) + '"'
    + ' data-mechanic="' + esc(s.mechanic) + '"'
    + ' data-delivery="' + deliveryKey + '">'
    + '<div class="card-head">'
    + '<div><p1>' + esc(s.name) + '</p1>'
    + '<p2>#' + s.n + ' &middot; ' + esc(s.skillId) + '</p2>'
    + '<p2>' + esc(s.tomeItemId) + '</p2></div>'
    + '<div class="element-chip"><span class="element-sym" style="background:' + elemColor + '"></span>' + esc(s.element) + '</div>'
    + '</div>'
    + '<div class="meta">'
    + badge('Phase ' + s.phase, 'phase-' + s.phase)
    + badge(s.mechanic, 'mech ' + s.mechanic)
    + badge(deliveryKey, 'mech delivery')
    + '</div>'
    + '<div class="icons">'
    + glyphSvg(s.archetype)
    + deliverySvg(deliveryKey)
    + '<span class="icon-label">' + esc(s.archetype) + ' &middot; ' + dInfo.label + '</span>'
    + '</div>'
    + '<div class="stat-row">' + statHtml + '</div>'
    + '<div class="tier-bar" title="Evolution tiers at skill levels 1 / 6 / 12 / 18 / 24 / 30">' + tierSegs + '</div>'
    + '</article>';
}

function cardMatches(s, q) {
  if (q && s.name.toLowerCase().indexOf(q) < 0
    && s.skillId.toLowerCase().indexOf(q) < 0
    && s.tomeItemId.toLowerCase().indexOf(q) < 0) return false;
  if (activeFilters.phase && String(s.phase) !== activeFilters.phase) return false;
  if (activeFilters.element && s.element !== activeFilters.element) return false;
  if (activeFilters.mechanic && s.mechanic !== activeFilters.mechanic) return false;
  if (activeFilters.delivery && (!s.def || s.def.delivery.type !== activeFilters.delivery)) return false;
  return true;
}

function render() {
  var q = searchInput.value.trim().toLowerCase();
  var shown = 0;
  var html = '';
  for (var i = 0; i < SPEC.length; i++) {
    if (cardMatches(SPEC[i], q)) {
      html += buildCard(SPEC[i]);
      shown++;
    }
  }
  grid.innerHTML = html;
  emptyEl.style.display = shown ? 'none' : 'block';
  totalEl.textContent = shown === SPEC.length ? String(SPEC.length) : (shown + ' of ' + SPEC.length);
}

function setFilter(kind, value, el) {
  var chips = document.querySelectorAll('.chip[data-filter="' + kind + '"]');
  for (var i = 0; i < chips.length; i++) chips[i].classList.remove('active');
  el.classList.add('active');
  if (value === 'all') delete activeFilters[kind];
  else activeFilters[kind] = value;
  render();
}

var chips = document.querySelectorAll('.chip');
for (var ci = 0; ci < chips.length; ci++) {
  (function (el) {
    el.addEventListener('click', function () { setFilter(el.getAttribute('data-filter'), el.getAttribute('data-value'), el); });
  })(chips[ci]);
}
searchInput.addEventListener('input', render);

function clearFilters() {
  activeFilters = {};
  searchInput.value = '';
  var act = document.querySelectorAll('.chip.active');
  for (var i = 0; i < act.length; i++) act[i].classList.remove('active');
  var allBtn = document.querySelector('.chip[data-filter="phase"][data-value="all"]');
  if (allBtn) allBtn.classList.add('active');
  render();
}
var clearBtn = document.getElementById('clear-filters');
if (clearBtn) clearBtn.addEventListener('click', clearFilters);

render();
`;

// ── Page shell (template literal is safe here: browser script has no backticks) ──
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Tome Marathon — 300 Skill Gallery</title>
<style>
  :root { --bg: #0b0c10; --panel: #12141c; --panel-2: #181b26; --line: #2a2f3c; --text: #e8eaee; --muted: #8a909c; --accent: #c084fc; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  body { padding: 24px; }
  header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
  h1 { font-size: 1.5rem; margin: 0; letter-spacing: -0.02em; }
  .count { color: var(--muted); font-size: 0.875rem; }
  .toolbar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; align-items: center; }
  .toolbar .group-label { color: var(--muted); font-size: 0.8rem; margin-right: 2px; }
  input { background: var(--panel-2); border: 1px solid var(--line); color: var(--text); padding: 6px 10px; border-radius: 6px; font-size: 0.875rem; outline: none; min-width: 220px; }
  input:focus { border-color: var(--accent); }
  .chip { display: inline-flex; align-items: center; padding: 4px 10px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel-2); color: var(--muted); font-size: 0.78rem; cursor: pointer; user-select: none; }
  .chip.active { border-color: var(--accent); color: var(--text); background: #2a1f3a; }
  .chip:hover { border-color: #444; color: var(--text); }
  #clear-filters { margin-left: auto; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 14px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-left: 3px solid var(--element-color, #333); border-radius: 10px; padding: 14px; position: relative; transition: transform 0.1s, border-color 0.1s; }
  .card:hover { transform: translateY(-2px); border-color: #3d414f; }
  .card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
  p1 { display: block; margin: 0 0 4px 0; font-size: 1.05rem; font-weight: 700; }
  .p2 { margin: 2px 0 0 0; color: var(--muted); font-size: 0.72rem; letter-spacing: 0.03em; }
  .meta { display: flex; gap: 6px; flex-wrap: wrap; margin: 10px 0 8px 0; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 0.68rem; font-weight: 700; border: 1px solid transparent; }
  .badge.phase-1 { background: #1b2a3a; color: #6fb3d2; border-color: #2d4a5f; }
  .badge.phase-2 { background: #2d2a3a; color: #c084fc; border-color: #4a3a5f; }
  .badge.phase-3 { background: #3a2d2a; color: #f4a261; border-color: #5f3a3a; }
  .badge.mech { background: #1c1f28; color: var(--muted); border-color: var(--line); }
  .badge.mech.foundation { background: #1b2a3a; color: #6fb3d2; border-color: #2d4a5f; }
  .badge.mech.linked-nodes { background: #232338; color: #a0a0f0; border-color: #3a3a5a; }
  .badge.mech.moving-spawn { background: #22331f; color: #8fbf8f; border-color: #3a5a3a; }
  .badge.mech.two-stage { background: #33321f; color: #d4b46a; border-color: #5a5a3a; }
  .badge.mech.terrain-shift { background: #232338; color: #b0a0f0; border-color: #3a3a5a; }
  .badge.mech.mega-construct { background: #33321f; color: #e0c46a; border-color: #5a5a3a; }
  .badge.mech.chain-trigger { background: #33231f; color: #f48c8c; border-color: #5a3a3a; }
  .badge.mech.delivery { background: #1c1f28; color: var(--muted); border-color: var(--line); }
  .stat-row { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 6px 10px; margin-top: 10px; border-top: 1px solid var(--line); padding-top: 10px; font-size: 0.72rem; color: var(--muted); }
  .stat { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .stat-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .stat-value { color: var(--text); font-weight: 700; font-variant-numeric: tabular-nums; }
  .tier-bar { display: flex; gap: 4px; margin-top: 10px; height: 6px; border-radius: 3px; overflow: hidden; }
  .tier-seg { flex: 1; background: var(--element-color, #444); opacity: 0.85; }
  .tier-seg:nth-child(2) { opacity: 0.7; }
  .tier-seg:nth-child(3) { opacity: 0.58; }
  .tier-seg:nth-child(4) { opacity: 0.46; }
  .tier-seg:nth-child(5) { opacity: 0.34; }
  .tier-seg:nth-child(6) { opacity: 0.22; }
  .empty { text-align: center; color: var(--muted); padding: 40px; font-size: 1rem; }
  .glyph { width: 20px; height: 20px; flex: none; }
  .icons { display: flex; gap: 10px; align-items: center; margin: 8px 0 0 0; }
  .icon-label { color: var(--muted); font-size: 0.7rem; text-transform: capitalize; }
  .element-chip { display: inline-flex; align-items: center; gap: 6px; font-size: 0.72rem; font-weight: 700; border: 1px solid var(--line); border-radius: 6px; padding: 3px 8px; background: #161822; flex: none; text-transform: capitalize; }
  .element-sym { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }
  .footer { margin-top: 24px; color: var(--muted); font-size: 0.78rem; border-top: 1px solid var(--line); padding-top: 12px; }
</style>
</head>
<body>
<header>
  <h1>Tome Marathon — Skill Gallery</h1>
  <span class="count"><span id="total">300</span> skills &middot; 10 elements &middot; 10 archetypes &middot; 3 phases</span>
</header>

<div class="toolbar">
  <input id="search" type="text" placeholder="Search name / id / tome id&hellip;"/>
  <span class="group-label">Phase</span>
  <button class="chip active" data-filter="phase" data-value="all">All</button>
  <button class="chip" data-filter="phase" data-value="1">1</button>
  <button class="chip" data-filter="phase" data-value="2">2</button>
  <button class="chip" data-filter="phase" data-value="3">3</button>
  <span class="group-label">Element</span>
  <button class="chip" data-filter="element" data-value="fire">Fire</button>
  <button class="chip" data-filter="element" data-value="frost">Frost</button>
  <button class="chip" data-filter="element" data-value="nature">Nature</button>
  <button class="chip" data-filter="element" data-value="shadow">Shadow</button>
  <button class="chip" data-filter="element" data-value="holy">Holy</button>
  <button class="chip" data-filter="element" data-value="arcane">Arcane</button>
  <button class="chip" data-filter="element" data-value="void">Void</button>
  <button class="chip" data-filter="element" data-value="lightning">Lightning</button>
  <button class="chip" data-filter="element" data-value="blood">Blood</button>
  <button class="chip" data-filter="element" data-value="earth">Earth</button>
  <span class="group-label">Mechanic</span>
  <button class="chip" data-filter="mechanic" data-value="foundation">Foundation</button>
  <button class="chip" data-filter="mechanic" data-value="linked-nodes">Linked Nodes</button>
  <button class="chip" data-filter="mechanic" data-value="moving-spawn">Moving Spawn</button>
  <button class="chip" data-filter="mechanic" data-value="two-stage">Two-Stage</button>
  <button class="chip" data-filter="mechanic" data-value="terrain-shift">Terrain Shift</button>
  <button class="chip" data-filter="mechanic" data-value="mega-construct">Mega Construct</button>
  <button class="chip" data-filter="mechanic" data-value="chain-trigger">Chain Trigger</button>
  <span class="group-label">Delivery</span>
  <button class="chip" data-filter="delivery" data-value="area">AoE</button>
  <button class="chip" data-filter="delivery" data-value="projectile">Projectile</button>
  <button class="chip" data-filter="delivery" data-value="summon">Summon</button>
  <button class="chip" data-filter="delivery" data-value="self">Self</button>
  <button class="chip" data-filter="delivery" data-value="hitscan">Hitscan</button>
  <button class="chip" id="clear-filters">Clear filters</button>
</div>

<div id="empty" class="empty" style="display:none">No skills match the current filters.</div>
<div class="grid" id="grid"></div>

<footer class="footer">
  Generated from <code>packages/shared-contracts/src/gameplay/tome-marathon.ts</code> via
  <code>scripts/generate-skill-gallery.cjs</code> — the contracts are the single source of truth;
  this gallery is derived data and must be regenerated, never hand-edited.
  Evolution tiers: every skill has a 6-node graph at skill levels 1 / 6 / 12 / 18 / 24 / 30.
</footer>

<script>
${browserScript
  .replace('__SPEC_JSON__', JSON.stringify(specRows))
  .replace('__DELIVERY_JSON__', JSON.stringify(DELIVERY_INFO))
  .replace('__GLYPH_JSON__', JSON.stringify(ARCHETYPE_GLYPH))
  .replace('__COLOR_JSON__', JSON.stringify(MARATHON_ELEMENT_COLOR))
  .replace('__SYMBOL_JSON__', JSON.stringify(MARATHON_ELEMENT_SYMBOL))}
</script>
</body>
</html>`;

fs.writeFileSync(outPath, html, 'utf8');
console.log('Wrote ' + outPath + ' — ' + MARATHON_SPEC.length + ' skills');
