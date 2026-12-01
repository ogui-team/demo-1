/**
 * GridSpawnLibrary
 * 
 * Grid-based spawn library displaying prefabs as visual cards with thumbnails.
 * Supports drag-and-drop and click-to-spawn.
 */

import * as THREE from 'three';
import { addPreviewGround, addStandardPreviewLights, buildRenderDataPreview, createPreviewCamera, fitPreviewCameraToObject, pendingPreviewAssetKey } from '../preview/RenderDataPreview';
import { loadGltfModel } from '@engine/2-systems/gameplay/systems/assets/GltfModelCache';
import type { SpawnLibraryMetadata } from '../SpawnLibraryMetadata';
import { normalizeSpawnEntry } from '../SpawnLibraryMetadata';

/**
 * Filter buckets shown in the category bar.
 *
 * `PrefabCatalogCategory` (the producer, in `PrefabSystem`) is the authority on
 * what a prefab IS; these are the coarse lanes the library groups them into for
 * browsing. They are deliberately fewer than the source categories — a designer
 * wants "Structures" not "Structures_Set / Structures / Landmarks" — but every
 * source category must land somewhere sensible.
 */
export type SpawnLibraryCategory =
  | 'all'
  | 'primitives'
  | 'structures'
  | 'props'
  | 'foliage'
  | 'pickup'
  | 'enemies'
  | 'fx'
  | 'spawns'
  | 'logic';

/**
 * A node in the left sidebar tree.
 *
 * `children` is only populated for folder nodes; a leaf node's `ids` holds the
 * prefabs it shows. `id` doubles as the tree selection key, so clicking stores
 * exactly this string and `filterAndRender` matches against it.
 */
interface LibraryTreeNode {
  /** Stable identity, e.g. `folder:structures`, `leaf:enemies`, `all`. */
  readonly id: string;
  /** Display text in the sidebar. */
  readonly label: string;
  /** Optional glyph rendered before the label (folder icon, leaf dot). */
  readonly glyph?: string;
  readonly children?: readonly LibraryTreeNode[];
  /** Prefab ids a leaf node shows. Null for folder nodes. */
  readonly ids?: readonly string[];
}

/**
 * The curated packs the sidebar gives a folder of their own.
 *
 * Both are FLAT at the producer — the temple pack and the tropical pack are
 * each just more `'Props'`/`'Enemies'` entries — so without a rule here they
 * are indistinguishable from barrels and crates in the flat lanes.
 *
 * ORDER IS OWNERSHIP. `prop_altar_sacrificial_sun` matches both the temple
 * rule and the tropical `prop_altar_` rule; the first match wins, so an entry
 * belongs to exactly ONE folder. Without that, the same altar would be listed
 * in two places and the counts would disagree with the grid.
 *
 * A new pack is one line and one `assetKey`/id prefix — no changes to the
 * producer, and no hard-coded id list.
 */
const LIBRARY_PACKS: ReadonlyArray<{ readonly id: string; readonly label: string; readonly test: RegExp }> = [
  {
    id: 'temple',
    label: 'Temples',
    // The altar id is spelled OUT IN FULL. A `prop_altar_sacrificial` prefix
    // looks equivalent and is not: it also matches the tropical pack's
    // `prop_altar_sacrificial_obsidian`, which then appears in BOTH folders
    // with counts that disagree with the grid. An anchored id costs one
    // character more and does what it says.
    test: /^(?:prop_temple_|prop_altar_sacrificial_sun|prop_shrine_jade_totem|prop_fountain_blood)/,
  },
  {
    id: 'tropical',
    label: 'Tropical Horror',
    test: /^(?:prop|enemy)_(?:altar|tree_bleeding_palm|vine_strangler|plant_flytrap|mushroom_bioluminescent|log_swamp_rot|briar_barrier|fungus_glow_cluster|palm_cursed|shrub_thorn_mire|fern_shadow|tangle_root|liana_cord|carnivorous_fern|swamp_lichen_spire|nightbloom_orchid|spore_pillar|venom_ivy_tangle|fungi_oil_puddle|bog_reed_stalk|rattle_pod|twisted_stalk|corrupted_large_mushroom|mask_|chime_bone|drum_ritual|effigy_straw|stake_bleeding|fetish_wreath|twig_idol|bone_garland|spear_rune|pendant_spirit|shrine_bone_ring|pouch_talismans|lantern_goat|scroll_voodoo|brazier_hellfire|plinth_aftermath|rattle_spirit|panther_shadow|mud_golem|witch_doctor|swamp_banshee|spider_venomous|jungle_slug|jungle_stalker|leech_swarm|tusked_brute)/,
  },
  {
  {
    // Avramania Free Collection (CC0)
    id: 'avramania',
    label: 'Avramania',
    test: /^mdvl_/,
  },
  {
    // Gorgious medieval pack (CC0)
    id: 'blendswap',
    label: 'Medieval',
    test: /^(?:castle_|medieval_|windmill)/,
  },
  {
    // CC0 import pack
    id: 'cc0',
    label: 'CC0 Imports',
    test: /^cc0_/,
  }
  },
];

/** Which pack owns this entry, or null for the flat lanes. First match wins. */
function entryPack(entry: SpawnLibraryMetadata): string | null {
  const id = String(entry.id ?? '');
  for (const pack of LIBRARY_PACKS) {
    if (pack.test.test(id)) return pack.id;
  }
  return null;
}

function isTropicalHorrorEntry(entry: SpawnLibraryMetadata): boolean {
  return entryPack(entry) === 'tropical';
}

interface CategoryRule {
  readonly label: string;
  readonly test: RegExp;
}

const CATEGORY_ORDER: ReadonlyArray<readonly [Exclude<SpawnLibraryCategory, 'all'>, CategoryRule]> = [
  ['primitives', { label: 'Primitives', test: /^(?:primitives|surfaces|templates)$/i }],
  ['structures', { label: 'Structures', test: /structures|landmarks|structure|room|building|arch|decor/i }],
  ['props', { label: 'Props', test: /^props?$|setdressing|^prop_/i }],
  ['foliage', { label: 'Foliage', test: /foliage|vegetation|veget|plant|tree|mushroom/i }],
  ['enemies', { label: 'Enemies', test: /enemies?|enemy|dummy|npc/i }],
  ['fx', { label: 'FX', test: /^(?:fx|effects?)$|vfx|torch|light/i }],
  ['pickup', { label: 'Pickups', test: /pickups?|weapon|item|tome|accessor|ring/i }],
  ['spawns', { label: 'Spawns', test: /spawns?|spawner/i }],
  ['logic', { label: 'Logic', test: /logic|navigation|navmesh|trigger|volume|gate/i }],
];

/**
 * Bucket a catalog entry for the category bar.
 *
 * THE CATCH-ALL IS THE WHOLE PROBLEM. This used to end in `return 'whitebox'`,
 * so every category it did not recognise became whitebox — and with only five
 * buckets defined, that swallowed all 24 enemies, all 23 FX prefabs, every
 * spawner and the navmesh. They appeared filed next to `dust2_template` and
 * `plane`, which reads as "these are throwaway blockout", not "these are
 * content". A catch-all that dumps unknown values into a category users dislike
 * makes bad data look like bad UI.
 *
 * So the fallback is now `'props'` — the honest "some sort of authored thing" —
 * and it is deliberately the LARGEST, least pejorative bucket rather than the
 * one that collects discards. Enemies and FX each got a real arm.
 */
function normalizeCategory(category: unknown): Exclude<SpawnLibraryCategory, 'all'> {
  const value = String(category ?? '').trim();
  if (!value) return 'props';

  // EXACT match on a known source category first. Cheap, and it means the
  // producer's own classification is never second-guessed by a regex.
  for (const [bucket, rule] of CATEGORY_ORDER) {
    if (rule.test.test(value)) return bucket;
  }
  return 'props';
}

export interface GridSpawnLibraryOptions {
  entries: SpawnLibraryMetadata[];
  onSpawn: (prefabId: string) => void;
  onDragStart?: (prefabId: string) => void;
  onDragEnd?: (prefabId: string) => void;
}

export class GridSpawnLibrary {
  private readonly root: HTMLDivElement;
  private readonly searchInput: HTMLInputElement;
  private readonly categoryBar: HTMLDivElement;
  /**
   * The file-system-like column on the left.
   *
   * The category bar above was a single ROW of pills — fine for nine coarse
   * buckets, but every new collection (tropical horror, biome packs) had to
   * fight for horizontal space, and a user could not see the whole taxonomy at
   * once. A sidebar tree keeps the full hierarchy visible, groups things into
   * named folders, and lets the special collections (currently Tropical Horror)
   * live beside the normal lanes instead of being flattened into them.
   */
  private readonly sidebar: HTMLDivElement;
  /** Which tree node is selected. `null` means the "All Assets" root. */
  private treeSelection: string | null = null;
  /** Expanded/collapsed state of each folder node, keyed by node id. */
  /**
   * Folders the user has explicitly COLLAPSED.
   *
   * This is a "collapsed" set rather than an "expanded" set on purpose: the
   * first version added `folder:tropical` to an expanded set on every rebuild,
   * so the default-expand re-ran each render and silently undid the user's
   * collapse the moment they clicked anything. Defaulting to expanded and
   * recording only the user's deviations makes the state one-directional.
   */
  private readonly treeCollapsed: Set<string> = new Set();
  private readonly grid: HTMLDivElement;
  private entries: SpawnLibraryMetadata[] = [];
  private filteredEntries: SpawnLibraryMetadata[] = [];
  private readonly options: GridSpawnLibraryOptions;
  private selectedCategory: SpawnLibraryCategory = 'all';
  private categories: Map<Exclude<SpawnLibraryCategory, 'all'>, SpawnLibraryMetadata[]> = new Map();
  private readonly previewCache: Map<string, string> = new Map();
  /**
   * Cards waiting on a model that has not loaded yet, keyed by entry id.
   *
   * A thumbnail is rendered ONCE, when the card is created. A model prop's
   * `.glb` is not in `GltfModelCache` at that moment, so the card fell back to
   * its glyph and — with nothing to re-render it — stayed a glyph for the whole
   * session while the world drew the model. One subscription per card, released
   * when the load lands.
   */
  private readonly pendingPreviewRefreshes: Set<string> = new Set();
  private previewRendererCanvas: HTMLCanvasElement | null = null;
  private previewRenderer: THREE.WebGLRenderer | null = null;
  /**
   * The lit stage every thumbnail is rendered on, built once.
   *
   * Lights and ground were the reason this used to be per-card: `renderPreview`
   * built a fresh `THREE.Scene`, added a hemisphere + three directional lights
   * and a 20x20 ground plane, rendered one object into it, then tore the whole
   * scene down. Nothing in that varies between cards — `addStandardPreviewLights`
   * and `addPreviewGround` take no arguments — so a library of thirty entries
   * allocated and disposed thirty identical stages on every rebuild (search,
   * category switch, `setEntries`). Only the preview OBJECT differs per card, so
   * that is the only thing that gets built and disposed now.
   */
  private staticPreviewScene: THREE.Scene | null = null;
  private staticPreviewCamera: THREE.PerspectiveCamera | null = null;
  private readonly hoverAnimationHandles: Map<HTMLCanvasElement, number> = new Map();
  /** Canvases whose hovered preview is waiting on a model to land. */
  private readonly hoverPreviewRefreshes: Set<HTMLCanvasElement> = new Set();
  private readonly hoverPreviewScenes: Map<HTMLCanvasElement, {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    object: THREE.Object3D;
    lastFrameTime: number;
  }> = new Map();
  private readonly listenerController = new AbortController();
  private readonly listenerOptions: AddEventListenerOptions = { signal: this.listenerController.signal };
  /** Set to a prefab id while a card drag session is active; the click handler
   * skips spawning when this is set so click-to-spawn and drag-to-place don't
   * both fire for one card interaction (the card is both draggable="true" and
   * clickable). */
  private draggingCardId: string | null = null;

  constructor(options: GridSpawnLibraryOptions) {
    this.options = options;
    this.entries = options.entries ?? [];

    // Root container.
    //
    // THE ROOT DOES NOT OWN THE PANEL'S LAYOUT. It is a full-size box, and the
    // two-column arrangement lives in `columns` below - an element this file
    // owns end to end.
    //
    // It used to be `flex-direction:row` HERE, with the tree and the main
    // column as its two children. That was correct against this file. But the
    // panel is hosted by `TabbedBottomPanel`, whose `selectTab` stamps
    // `flexDirection = 'column'` onto whatever it hosts so that every tab
    // stacks its own content, and the stamp silently undid the row.
    //
    // What that looked like on screen: the tree (hundreds of pixels of rows in
    // a 220px bottom dock) took the whole height of the column, and the asset
    // grid - the panel's RIGHT-HAND FIELD - was pushed to a height of ZERO and
    // clipped away by the root's `overflow:hidden`. The playtest reported it
    // verbatim: *"the spawn library doesnt show anything in the right hand
    // field, only the left is propagated with primitives structures etc."*
    //
    // Every card was in the DOM the whole time. The panel's own layout must
    // not depend on a host not touching it, so the row moved one level down.
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'height:100%',
      'display:flex',
      'gap:0',
      'box-sizing:border-box',
      'overflow:hidden',
      'background:var(--suite-bg-1)',
      'color:var(--suite-fg-0)',
    ].join(';');

    // The two columns: the category tree on the left, the asset inventory on
    // the right.
    //
    // `min-height:0` says what has to be true: this element may shrink to the
    // dock's height instead of to its content's. The tree is hundreds of
    // pixels of rows and the bottom dock is 220px, so "this box is as tall as
    // its content" is exactly the defect. `overflow:hidden` zeroes the
    // automatic minimum size too; `min-height:0` states the intent rather than
    // leaving it to a side-effect of the overflow rule.
    const columns = document.createElement('div');
    columns.dataset.spawnLibraryColumns = 'true';
    columns.style.cssText = [
      'flex:1 1 auto',
      'min-width:0',
      'min-height:0',
      'display:flex',
      'flex-direction:row',
      'gap:0',
      'box-sizing:border-box',
      'overflow:hidden',
    ].join(';');

    // ── Left sidebar: the file-system-like navigation column ──────────────
    this.sidebar = document.createElement('div');
    this.sidebar.dataset.uiInteractive = 'true';
    // The tree region of the panel. Named so a test (and a human reading the
    // DOM) can point at it without guessing which of the panel's two columns
    // is which.
    this.sidebar.dataset.spawnLibraryTree = 'true';
    this.sidebar.style.cssText = [
      'width:180px',
      'min-width:180px',
      'flex:0 0 auto',
      'display:flex',
      'flex-direction:column',
      'overflow-y:auto',
      'overflow-x:hidden',
      'border-right:1px solid var(--suite-border)',
      'background:var(--suite-bg-0)',
      'padding:8px 6px',
      'box-sizing:border-box',
      'gap:2px',
    ].join(';');

    // Main column: search bar on top, grid below.
    const mainColumn = document.createElement('div');
    mainColumn.style.cssText = [
      'flex:1 1 auto',
      'min-width:0',
      'display:flex',
      'flex-direction:column',
      'gap:8px',
      'padding:10px',
      'box-sizing:border-box',
      'overflow:hidden',
    ].join(';');

    // Search bar
    this.searchInput = document.createElement('input');
    this.searchInput.type = 'search';
    this.searchInput.placeholder = 'Search assets...';
    this.searchInput.autocomplete = 'off';
    this.searchInput.spellcheck = false;
    this.searchInput.style.cssText = [
      'height:32px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-0)',
      'color:var(--suite-fg-0)',
      'padding:0 8px',
      'outline:none',
      'flex:0 0 auto',
      'font-size:12px',
    ].join(';');
    this.searchInput.dataset.uiInteractive = 'true';
    this.searchInput.addEventListener('input', () => void this.filterAndRender(), this.listenerOptions);
    this.searchInput.addEventListener('keydown', (event) => event.stopPropagation(), this.listenerOptions);

    // Category navigation bar
    this.categoryBar = document.createElement('div');
    this.categoryBar.style.cssText = [
      'display:flex',
      'gap:4px',
      'flex-wrap:wrap',
      'overflow-x:auto',
      'padding-bottom:4px',
      'flex:0 0 auto',
    ].join(';');
    this.categoryBar.dataset.uiInteractive = 'true';

    // Grid container
    this.grid = document.createElement('div');
    // The right-hand field: the filtered inventory of the selected category's
    // assets. Named for the same reason as the tree - it is the region the
    // playtest reported as "shows nothing", and a test has to be able to
    // point at it directly.
    this.grid.dataset.spawnLibraryGrid = 'true';
    this.grid.style.cssText = [
      'display:grid',
      'grid-template-columns:repeat(auto-fill, minmax(100px, 1fr))',
      'gap:8px',
      'flex:1 1 auto',
      'overflow-y:auto',
      'padding-right:4px',
    ].join(';');
    this.grid.dataset.uiInteractive = 'true';

    // categoryBar is retained as a hidden element so external code that
    // queries it (tests, style overrides) keeps working; the visual navigation
    // now lives entirely in the sidebar.
    this.categoryBar = document.createElement('div');
    this.categoryBar.style.cssText = 'display:none';
    this.categoryBar.dataset.uiInteractive = 'true';

    mainColumn.append(this.searchInput, this.categoryBar, this.grid);
    columns.append(this.sidebar, mainColumn);
    this.root.append(columns);
    this.rebuildCategories();
    this.filterAndRender();
  }

  getElement(): HTMLElement {
    if (!this.root) throw new Error('[GridSpawnLibrary] Root element not initialized');
    return this.root;
  }

  setEntries(entries: SpawnLibraryMetadata[] | null | undefined): void {
    if (!entries) entries = [];
    try {
      // Normalize every entry on ingestion so downstream code (search tokens,
      // category grouping, card rendering, drag payloads) can read fields
      // without guards. The canonical shape lives in SpawnLibraryMetadata.ts.
      this.entries = [...entries].map((entry) => normalizeSpawnEntry(entry));
      this.rebuildCategories();
      this.filterAndRender();
    } catch (error) {
      console.error('[GridSpawnLibrary.setEntries] Error:', error);
    }
  }

  private rebuildCategories(): void {
    try {
      this.categories.clear();

      // Group entries into the stable editor categories. Catalog categories from
      // gameplay remain visible on each card, while filtering uses the broad
      // authoring categories requested by the dock.
      if (Array.isArray(this.entries)) {
        for (const entry of this.entries) {
          if (!entry) continue;
          const category = normalizeCategory(entry.category);
          const catList = this.categories.get(category) ?? [];
          catList.push(entry);
          this.categories.set(category, catList);
        }
      }

      this.rebuildSidebarTree();

      if (!this.categoryBar) return;
      this.categoryBar.replaceChildren?.();

      const allBtn = this.createCategoryButton(`All (${this.entries.length})`, 'all', this.selectedCategory === 'all');
      if (allBtn && this.categoryBar) this.categoryBar.appendChild(allBtn);

      // DERIVED FROM THE DATA, in CATEGORY_ORDER, skipping empty buckets.
      //
      // This used to be a hardcoded four-row list ending in `whitebox`, which is
      // how 149 of 180 entries ended up behind one button while nine other
      // genres were unreachable except through the search box. Building it from
      // `CATEGORY_ORDER` means a new bucket appears automatically once anything
      // lands in it, and an empty one costs no row — so the bar always matches
      // what the catalog actually contains.
      for (const [category, rule] of CATEGORY_ORDER) {
        const entries = this.categories.get(category) ?? [];
        if (entries.length === 0) continue;
        const btn = this.createCategoryButton(
          `${rule.label} (${entries.length})`,
          category,
          this.selectedCategory === category,
        );
        if (btn && this.categoryBar) this.categoryBar.appendChild(btn);
      }
    } catch (error) {
      console.error('[GridSpawnLibrary.rebuildCategories] Error:', error);
    }
  }

  /**
   * Build the left sidebar tree from the current entries.
   *
   * The taxonomy is derived from `CATEGORY_ORDER` (the same authority the
   * hidden button bar uses) so the two can never disagree, plus ONE extra
   * first-class folder: Tropical Horror. That pack is flat `'Props'` at the
   * producer, so without this arm it would be buried among barrels — the whole
   * reason the sidebar exists.
   *
   * Folder nodes carry `children` and no `ids`; leaves carry `ids`. A folder
   * click shows everything beneath it, which is why `folder:*` selection
   * filters by prefix in `filterAndRender`.
   */
  private rebuildSidebarTree(): void {
    if (!this.sidebar) return;
    this.sidebar.replaceChildren?.();

    // Bucket by owning pack ONCE, so the flat lanes can exclude every pack's
    // entries without re-testing each rule, and so no entry can be counted
    // twice (first match wins in `entryPack`).
    const byPack = new Map<string, SpawnLibraryMetadata[]>();
    for (const pack of LIBRARY_PACKS) byPack.set(pack.id, []);
    for (const entry of this.entries) {
      const pack = entryPack(entry);
      if (pack) byPack.get(pack)!.push(entry);
    }

    const children: LibraryTreeNode[] = [];

    // "All Assets" is the implicit root selection — a leaf with everything,
    // so it shows a count of the full library.
    children.push({ id: 'all', label: `All Assets (${this.entries.length})`, glyph: '' });

    for (const pack of LIBRARY_PACKS) {
      const packEntries = byPack.get(pack.id) ?? [];
      if (packEntries.length === 0) continue;
      // Inside a pack the props/enemies split is the same idiom the flat lanes
      // use — it keeps the file-system feel without new vocabulary. The enemies
      // lane only appears when the pack actually HAS enemies, so a props-only
      // pack does not show an empty row.
      const props = packEntries.filter((entry) => !/^enemy_/.test(String(entry.id)));
      const enemies = packEntries.filter((entry) => /^enemy_/.test(String(entry.id)));
      const subChildren: LibraryTreeNode[] = [
        { id: `leaf:${pack.id}_props`, label: `Props (${props.length})`, glyph: '', ids: props.map((entry) => entry.id) },
      ];
      if (enemies.length > 0) {
        subChildren.push({
          id: `leaf:${pack.id}_enemies`,
          label: `Enemies (${enemies.length})`,
          glyph: '',
          ids: enemies.map((entry) => entry.id),
        });
      }
      children.push({
        id: `folder:${pack.id}`,
        label: `${pack.label} (${packEntries.length})`,
        glyph: '',
        children: subChildren,
      });
    }

    // The normal lanes, in CATEGORY_ORDER, skipping empty buckets — identical
    // to the old button bar's rule, so nothing becomes unreachable.
    for (const [category, rule] of CATEGORY_ORDER) {
      const entries = (this.categories.get(category) ?? []).filter((entry) => entryPack(entry) === null);
      if (entries.length === 0) continue;
      children.push({
        id: `leaf:${category}`,
        label: `${rule.label} (${entries.length})`,
        glyph: '',
        ids: entries.map((entry) => entry.id),
      });
    }

    for (const node of children) {
      this.sidebar.appendChild(this.createTreeNode(node, 0));
    }
  }

  /** Render one tree node (and its children, when expanded) into the sidebar. */
  private createTreeNode(node: LibraryTreeNode, depth: number): HTMLElement {
    const row = document.createElement('div');
    row.dataset.treeNode = node.id;
    row.dataset.uiInteractive = 'true';
    const isSelected = this.treeSelection === node.id
      || (this.treeSelection === null && node.id === 'all');
    const isFolder = Array.isArray(node.children);
    // Expanded unless the user collapsed it. Default-expanded folders therefore
    // survive any number of rebuilds, and a collapse persists too.
    const isExpanded = isFolder && !this.treeCollapsed.has(node.id);

    row.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:6px',
      'height:26px',
      'padding:0 6px',
      'padding-left:' + (6 + depth * 12) + 'px',
      'border-radius:4px',
      'cursor:pointer',
      'font-size:12px',
      'user-select:none',
      'white-space:nowrap',
      'overflow:hidden',
      'text-overflow:ellipsis',
      'background:' + (isSelected ? 'color-mix(in srgb, var(--suite-accent) 25%, transparent)' : 'transparent'),
      'color:' + (isSelected ? 'var(--suite-accent)' : 'var(--suite-fg-0)'),
      'font-weight:' + (isSelected ? 'bold' : 'normal'),
    ].join(';');

    // Chevron for folders; a spacer keeps leaves aligned with folder labels.
    const chevron = document.createElement('span');
    chevron.style.cssText = [
      'width:10px',
      'flex:0 0 auto',
      'font-size:9px',
      'text-align:center',
      'opacity:0.7',
      'transition:transform 120ms ease',
      'transform:' + (isExpanded ? 'rotate(90deg)' : 'rotate(0deg)'),
    ].join(';');
    chevron.textContent = isFolder ? '>' : '';
    row.appendChild(chevron);

    const label = document.createElement('span');
    label.textContent = node.label;
    label.style.cssText = 'overflow:hidden;text-overflow:ellipsis;';
    row.appendChild(label);

    row.addEventListener('click', () => {
      if (isFolder) {
        // A folder click toggles expansion AND selects the folder (showing
        // everything beneath it), which is what a file manager does. The
        // collapsed state is the only thing recorded, so the next rebuild
        // renders exactly what the user asked for.
        if (this.treeCollapsed.has(node.id)) {
          this.treeCollapsed.delete(node.id);
        } else {
          this.treeCollapsed.add(node.id);
        }
        this.treeSelection = node.id;
      } else {
        this.treeSelection = node.id;
      }
      this.rebuildSidebarTree();
      this.filterAndRender();
    }, this.listenerOptions);

    row.addEventListener('mouseenter', () => {
      if (!isSelected) row.style.background = 'color-mix(in srgb, var(--suite-fg-0) 8%, transparent)';
    }, this.listenerOptions);

    row.addEventListener('mouseleave', () => {
      if (!isSelected) row.style.background = 'transparent';
    }, this.listenerOptions);

    const fragment = document.createDocumentFragment();
    fragment.appendChild(row);
    if (isFolder && isExpanded && node.children) {
      for (const child of node.children) {
        fragment.appendChild(this.createTreeNode(child, depth + 1));
      }
    }
    // Return a wrapper so both the row and its children travel as one node.
    const wrapper = document.createElement('div');
    wrapper.appendChild(fragment);
    return wrapper;
  }

  private createCategoryButton(label: string, category: SpawnLibraryCategory, isActive: boolean): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.dataset.uiInteractive = 'true';
    btn.style.cssText = [
      'height:24px',
      'padding:0 10px',
      'border:1px solid ' + (isActive ? 'var(--suite-fg-0)' : 'var(--suite-border)'),
      'background:' + (isActive ? 'color-mix(in srgb, var(--suite-accent) 30%, transparent)' : 'var(--suite-bg-0)'),
      'color:' + (isActive ? 'var(--suite-accent)' : 'var(--suite-fg-0)'),
      'border-radius:4px',
      'cursor:pointer',
      'font-size:11px',
      'font-weight:' + (isActive ? 'bold' : 'normal'),
      'transition:all 150ms ease',
      'white-space:nowrap',
      'flex-shrink:0',
    ].join(';');

    btn.addEventListener('click', () => {
      this.selectedCategory = category;
      // The bar is hidden now, but it must stay a FUNCTIONAL alias of the
      // sidebar rather than an inert control that silently does nothing — a
      // hidden button that appears to work and does not is worse than one that
      // is gone. Selecting the matching tree node keeps both inputs in sync.
      this.treeSelection = category === 'all' ? null : `leaf:${category}`;
      this.rebuildSidebarTree();
      this.filterAndRender();
    }, this.listenerOptions);

    btn.addEventListener('mouseenter', () => {
      if (!isActive) {
        btn.style.borderColor = 'var(--suite-fg-0)';
      }
    }, this.listenerOptions);

    btn.addEventListener('mouseleave', () => {
      if (!isActive) {
        btn.style.borderColor = 'var(--suite-border)';
      }
    }, this.listenerOptions);

    return btn;
  }

  /**
   * Ids owned by a `<pack>_props` / `<pack>_enemies` leaf node, resolved from
   * the live entries.
   *
   * The subtree is rebuilt on every selection change, so the ids could be read
   * from the tree itself — but the tree is a DOM structure, and going through
   * it for a filter would make the grid depend on render state. Resolving from
   * the entry list keeps the data path authoritative.
   */
  private collectLeafIds(key: string): string[] {
    for (const pack of LIBRARY_PACKS) {
      const lane = `${pack.id}_`;
      if (!key.startsWith(lane)) continue;
      const enemiesOnly = key === `${pack.id}_enemies`;
      return this.entries
        .filter((entry) => entryPack(entry) === pack.id && /^enemy_/.test(String(entry.id)) === enemiesOnly)
        .map((entry) => entry.id);
    }
    return [];
  }

  private async filterAndRender(): Promise<void> {
    try {
      // Safe query extraction
      let query = '';
      if (this.searchInput) {
        const val = this.searchInput.value;
        if (typeof val === 'string') {
          query = val.trim().toLowerCase();
        }
      }
      
      // Get source entries based on the sidebar tree selection.
      //
      // The old code read `selectedCategory` (the button-bar state). The
      // sidebar is now the authority; `selectedCategory` is still kept in sync
      // for anything external that reads it, but the visible filter is the
      // tree node, so a pack folder and its leaves can each drive the grid.
      let sourceEntries: SpawnLibraryMetadata[] = [];
      const selection = this.treeSelection ?? 'all';
      const byId = new Map(this.entries.map((entry) => [entry.id, entry]));
      if (selection === 'all') {
        sourceEntries = Array.isArray(this.entries) ? this.entries : [];
      } else if (selection.startsWith('folder:')) {
        // A folder shows everything beneath it — the pack's own entries, which
        // the flat lanes exclude.
        const prefix = selection.slice('folder:'.length);
        if (LIBRARY_PACKS.some((pack) => pack.id === prefix)) {
          sourceEntries = this.entries.filter((entry) => entryPack(entry) === prefix);
        } else {
          sourceEntries = this.categories.get(prefix as Exclude<SpawnLibraryCategory, 'all'>) ?? [];
        }
      } else if (selection.startsWith('leaf:')) {
        const key = selection.slice('leaf:'.length);
        const packLane = LIBRARY_PACKS.map((pack) => `${pack.id}_`).some((lane) => key.startsWith(lane));
        if (packLane) {
          const ids = this.collectLeafIds(key);
          sourceEntries = ids.map((id) => byId.get(id)).filter((entry): entry is SpawnLibraryMetadata => entry !== undefined);
        } else {
          // `this.categories` holds EVERY entry the producer filed here, packs
          // included — the sidebar already excluded them from this lane's label,
          // so filtering from the raw bucket showed entries the tree claims are
          // not there. Exclude them here too.
          const hasPacks = this.entries.some((entry) => entryPack(entry) !== null);
          const bucket = this.categories.get(key as Exclude<SpawnLibraryCategory, 'all'>) ?? [];
          sourceEntries = hasPacks ? bucket.filter((entry) => entryPack(entry) === null) : bucket;
        }
      }

      // Filter by search query
      this.filteredEntries = (Array.isArray(sourceEntries) ? sourceEntries : []).filter((entry) => {
        if (!entry) return false;
        if (query.length === 0) return true;
        const searchTokens = [
          entry.id,
          entry.prefabId,
          entry.entityType,
          entry.label,
          entry.category,
          entry.description,
          ...(entry.tags ?? []),
          ...(entry.aliases ?? []),
        ];
        return searchTokens.some((token) => String(token ?? '').toLowerCase().includes(query));
      });

      if (!this.grid) return;
      // Stop any hover render loop before detaching the cards it animates —
      // otherwise filtering while a card is hovered leaves a perpetual rAF loop.
      for (const canvas of [...this.hoverAnimationHandles.keys()]) this.stopHoverAnimation(canvas);
      // The preview cache is a render cache; drop it so a removed/changed card
      // cannot replay a stale (or 404) frame.
      this.previewCache.clear();
      this.grid.replaceChildren?.();

      if (this.filteredEntries.length === 0) {
        const empty = document.createElement('div');
        empty.textContent = 'No assets found.';
        empty.style.cssText = 'grid-column:1/-1;padding:20px;text-align:center;color:var(--suite-fg-2);font-size:12px;';
        if (this.grid) this.grid.appendChild(empty);
        return;
      }

      // Render cards in small batches, yielding to the browser between batches
      // so the editor doesn't freeze when the library holds hundreds of entries.
      const BATCH_SIZE = 12;
      for (let i = 0; i < this.filteredEntries.length; i += BATCH_SIZE) {
        const batch = this.filteredEntries.slice(i, i + BATCH_SIZE);
        for (const entry of batch) {
          if (!entry) continue;
          const card = this.createCard(entry);
          if (card && this.grid) this.grid.appendChild(card);
        }
        if (i + BATCH_SIZE < this.filteredEntries.length) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
    } catch (error) {
      console.error('[GridSpawnLibrary.filterAndRender] Error:', error);
    }
  }

  private previewObserver: IntersectionObserver | null = null;
  private readonly previewTargets = new WeakMap<HTMLElement, { canvas: HTMLCanvasElement; entry: SpawnLibraryMetadata }>();

  /**
   * Render a card's 3D preview only once it scrolls into view.
   *
   * Eagerly rendering every card loaded a .glb per card (~384) during editor
   * bootstrap — a multi-minute main-thread stall. The observer unobserves each
   * card after its first intersection, so each preview is built at most once.
   */
  private observePreview(card: HTMLElement, canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    if (typeof IntersectionObserver === 'undefined') {
      this.renderPreview(canvas, entry);
      return;
    }
    if (!this.previewObserver) {
      this.previewObserver = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const target = e.target as HTMLElement;
          const payload = this.previewTargets.get(target);
          this.previewObserver?.unobserve(target);
          this.previewTargets.delete(target);
          if (payload && target.isConnected) {
            this.renderPreview(payload.canvas, payload.entry);
          }
        }
      }, { rootMargin: '200px' });
    }
    this.previewTargets.set(card, { canvas, entry });
    this.previewObserver.observe(card);
  }

  private createCard(entry: SpawnLibraryMetadata): HTMLElement {
    const card = document.createElement('div');
    card.dataset.uiInteractive = 'true';
    // The card's identity in the grid DOM. Without it a card is anonymous and
    // no filter, test or external integration can say WHICH prefab a square is.
    card.dataset.prefabId = entry.prefabId ?? entry.id;
    card.setAttribute('draggable', 'true');
    card.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:4px',
      'padding:6px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-0)',
      'border-radius:4px',
      'cursor:grab',
      'transition:all 150ms ease',
      'user-select:none',
    ].join(';');

    card.addEventListener('mouseenter', () => {
      card.style.background = 'var(--suite-bg-2)';
      card.style.borderColor = 'var(--suite-fg-1)';
      if (entry.previewRenderData) {
        this.startHoverAnimation(canvas, entry);
      }
    }, this.listenerOptions);

    card.addEventListener('mouseleave', () => {
      card.style.background = 'var(--suite-bg-0)';
      card.style.borderColor = 'var(--suite-border)';
      this.stopHoverAnimation(canvas);
      if (entry.previewRenderData) {
        this.renderPreview(canvas, entry);
      }
    }, this.listenerOptions);

    // Thumbnail canvas for 3D preview
    const thumbnailContainer = document.createElement('div');
    thumbnailContainer.style.cssText = [
      'width:100%',
      'aspect-ratio:1/1',
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'background:linear-gradient(135deg, #1a1a1a 0%, #2a2a2a 100%)',
      'border:1px solid var(--suite-border-soft)',
      'border-radius:2px',
      'position:relative',
      'overflow:hidden',
    ].join(';');

    const canvas = document.createElement('canvas');
    canvas.width = 100;
    canvas.height = 100;
    canvas.style.cssText = 'width:100%;height:100%;display:block;';
    thumbnailContainer.appendChild(canvas);

    // Render the placeholder thumbnail immediately, but defer the EXPENSIVE 3D
    // preview until the card is actually visible. Eagerly rendering every card
    // loaded a .glb per card (~384 of them) during editor bootstrap — a
    // multi-minute main-thread stall. The IntersectionObserver renders a card's
    // preview only as it scrolls into view.
    if (entry.previewRenderData) {
      this.renderThumbnail(canvas, entry);
      this.observePreview(card, canvas, entry);
    } else {
      this.renderThumbnail(canvas, entry);
    }

    // Label
    const label = document.createElement('div');
    label.textContent = entry.label;
    label.style.cssText = [
      'font-size:11px',
      'color:var(--suite-fg-0)',
      'font-weight:500',
      'text-align:center',
      'white-space:nowrap',
      'overflow:hidden',
      'text-overflow:ellipsis',
    ].join(';');

    // Category badge
    const category = document.createElement('div');
    category.textContent = entry.category;
    category.style.cssText = [
      'font-size:9px',
      'color:var(--suite-fg-2)',
      'text-align:center',
      'text-transform:uppercase',
      'letter-spacing:0.05em',
    ].join(';');

    // Click handler — skips if this click was part of a drag session, since
    // drag-to-place will handle the spawn instead (avoiding double-spawn).
    card.addEventListener('click', () => {
      if (this.draggingCardId === entry.id) return;
      this.options.onSpawn(entry.prefabId ?? entry.id);
    }, this.listenerOptions);

    // Drag handlers
    card.addEventListener('dragstart', (e) => {
      const prefabId = entry.prefabId ?? entry.id;
      this.draggingCardId = prefabId;
      // `defaultScale` and `colliderType` are deliberately NOT here.
      //
      // Both used to be, and neither could ever arrive. `finishPlacementSession`
      // forwards only `prefabId` and the cursor position to `ItemSpawnService.spawnAt`,
      // which has no parameter for either — and a stage further down, even a
      // forwarded `scale` would not have survived: `placePrefab` fills
      // `overrides.scale` from that call site, so `PrefabSystem.toSpawnDef` took its
      // `?? { x: 1, y: 1, z: 1 }` fallback on every spawn-library placement.
      //
      // `defaultScale` additionally had no source to be non-trivial: both
      // producers wrote the literal `{ x: 1, y: 1, z: 1 }` and the prefab schema
      // has no such field. Applying it would have written unit scale over unit
      // scale. `colliderType` is likewise a readout, not an input — the real
      // collider is built from `prefab.collider` inside `PrefabSystem`, so the
      // behaviour was already correct and the field was a duplicate of it.
      //
      // A payload field nobody reads reads as a contract the receiver honours.
      // It does not, and the next person to rely on it would have shipped a
      // silent no-op.
      const payload = {
        prefabId,
        id: prefabId,
        label: entry.label,
        category: entry.category,
        entityType: entry.entityType,
        assetUrl: entry.assetUrl ?? null,
      };
      card.dataset.dragging = 'true';
      card.style.cursor = 'grabbing';
      card.style.borderColor = 'var(--suite-accent)';
      this.options.onDragStart?.(prefabId);
      window.dispatchEvent(new CustomEvent('editor:spawn-library-drag-start', {
        detail: payload,
        bubbles: true,
        composed: true,
      }));
      if (e.dataTransfer) {
        e.dataTransfer.setData('EDITOR_SPAWN_PREFAB', prefabId);
        e.dataTransfer.setData('application/x-editor-prefab', prefabId);
        e.dataTransfer.setData('application/json', JSON.stringify(payload));
        e.dataTransfer.setData('text/plain', prefabId);
        e.dataTransfer.effectAllowed = 'copy';
        // Set a drag image
        try {
          const dragImage = new Image();
          dragImage.src = canvas.toDataURL();
          e.dataTransfer.setDragImage(dragImage, 50, 50);
        } catch (err) {
          // Fallback if canvas toDataURL fails
        }
      }
    }, this.listenerOptions);

    card.addEventListener('dragend', () => {
      const prefabId = entry.prefabId ?? entry.id;
      if (this.draggingCardId === prefabId) this.draggingCardId = null;
      delete card.dataset.dragging;
      card.style.cursor = 'grab';
      card.style.borderColor = 'var(--suite-border)';
      this.options.onDragEnd?.(prefabId);
      window.dispatchEvent(new CustomEvent('editor:spawn-library-drag-end', {
        detail: { prefabId },
        bubbles: true,
        composed: true,
      }));
    }, this.listenerOptions);

    card.append(thumbnailContainer, label, category);
    return card;
  }

  private renderPreview(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    const renderData = entry.previewRenderData;

    // WAIT PATH — a `custom` body whose `.glb` is still on its way.
    // `buildRenderDataPreview` returns the red 404 placeholder for this state
    // and kicks the load off, so draw it and subscribe to the same cache the
    // world draws from: when the load lands, `refreshPreviewWhenModelLands`
    // re-renders this card and the 404 turns into the real model without
    // waiting for the hover loop. The stale frame is dropped first — a card
    // that drew the 404 while waiting must not replay it once the model is
    // in, and the cache must not serve the wait state.
    if (renderData && pendingPreviewAssetKey(renderData)) {
      this.previewCache.delete(entry.id);
      this.renderPreviewFrame(canvas, entry, false);
      this.refreshPreviewWhenModelLands(canvas, entry);
      return;
    }

    const cachedDataUrl = this.previewCache.get(entry.id);
    if (cachedDataUrl) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const image = new Image();
      image.onload = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      };
      image.src = cachedDataUrl;
      return;
    }

    this.renderPreviewFrame(canvas, entry);
  }

  /**
   * Draw one preview object through the shared stage and blit the frame onto
   * the card. The single 3D-render path for a card; the WAIT handling around
   * it lives in `renderPreview`, because which state applies is decided by
   * `pendingPreviewAssetKey` at the top of that function.
   */
  private renderPreviewFrame(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata, cacheable = true): void {
    const cacheKey = entry.id;
    const renderData = entry.previewRenderData;
    if (!renderData) {
      this.renderThumbnail(canvas, entry);
      return;
    }

    const previewObject = buildRenderDataPreview(renderData);
    if (!previewObject) {
      // MISS (no asset key, or a load that already failed): draw the glyph,
      // then subscribe so the card redraws if the model lands later.
      this.renderThumbnail(canvas, entry);
      this.refreshPreviewWhenModelLands(canvas, entry);
      return;
    }

    // Renderer first, then the stage: the stage camera is sized from the shared
    // renderer's canvas, so the two have to be resolved in that order. Doing it
    // this way also keeps a single detach-and-dispose pair per early exit instead
    // of one per failure branch.
    const rendererReady = this.ensureSharedPreviewRenderer(canvas.width, canvas.height)
      && this.previewRenderer !== null;
    if (!rendererReady) {
      this.disposeScene(previewObject);
      this.renderThumbnail(canvas, entry);
      return;
    }
    this.ensureStaticPreviewStage();

    const scene = this.staticPreviewScene;
    const camera = this.staticPreviewCamera;
    if (!scene || !camera) {
      this.disposeScene(previewObject);
      this.renderThumbnail(canvas, entry);
      return;
    }

    previewObject.rotation.set(-0.18, 0.25, 0);
    scene.add(previewObject);
    fitPreviewCameraToObject(camera, previewObject);
    this.previewRenderer!.render(scene, camera);

    // THE MISSING BLIT.
    //
    // `render()` draws into the SHARED preview renderer's canvas — never into the
    // card's own `<canvas>` that `createCard` just appended to the grid. So this
    // function produced a correct frame, cached it, and left the card showing the
    // container's dark gradient. Nothing painted the shared canvas into the card
    // until the SECOND call for that entry, which found the cache and drew it
    // through an `Image`.
    //
    // The second call only ever happened on `mouseleave`, because `mouseenter`
    // starts the hover animation — whose tick loop DOES blit (see
    // `startHoverAnimation`). That is the whole of "the assets only load when I
    // hover over them": hover was not loading anything, it was the first code
    // path that ever copied the frame onto the card. The hover loop is the only
    // place that had this line, and it is exactly the same line.
    this.blitPreviewToCard(canvas);

    try {
      const dataUrl = this.previewRendererCanvas?.toDataURL('image/png');
      if (dataUrl && cacheable) {
        this.previewCache.set(cacheKey, dataUrl);
      }
    } catch (error) {
      // Ignore preview caching failures
    }
    // Evicted rather than torn down: the stage is shared with every other card,
    // so only the object that was just rendered may be released. Detaching
    // before disposing is what keeps the shared stage drawable.
    scene.remove(previewObject);
    this.disposeScene(previewObject);
  }

  /**
   * Re-renders one card's thumbnail once the model it is waiting on lands.
   *
   * The card drew its 404 placeholder while waiting; this is the wait, not a
   * retry timer: one subscription per card, gone when the load settles, and
   * the card is not touched if it has since been removed from the DOM.
   */
  private refreshPreviewWhenModelLands(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    const renderData = entry.previewRenderData;
    if (!renderData) return;
    const assetKey = pendingPreviewAssetKey(renderData);
    if (!assetKey) return;
    if (this.pendingPreviewRefreshes.has(entry.id)) return;
    this.pendingPreviewRefreshes.add(entry.id);
    void loadGltfModel(assetKey).then(() => {
      this.pendingPreviewRefreshes.delete(entry.id);
      // A card scrolled out or filtered away is not re-rendered: its canvas is
      // detached, and drawing into it would be work nobody can see.
      if (!canvas.isConnected) return;
      // The frame cached while waiting is the 404; drop it so the re-render
      // below cannot replay it against the model that just landed.
      this.previewCache.delete(entry.id);
      this.renderPreview(canvas, entry);
    });
  }

  /**
   * Copy the shared preview renderer's current frame onto one card's canvas.
   *
   * The ONE place that performs this copy. Both callers — the static first
   * render and the hover animation's tick — draw the same frame the same way,
   * and having it written out twice is how the static one came to be missing.
   */
  private blitPreviewToCard(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext('2d');
    const source = this.previewRendererCanvas;
    if (!ctx || !source) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  }

  /**
   * The shared lit stage, built on first use.
   *
   * Requires `ensureSharedPreviewRenderer` to have succeeded first: the camera
   * aspect is derived from the shared renderer's canvas, which is the same 100x100
   * size `createCard` gives every card, so it cannot drift from the card canvases
   * the thumbnails are drawn into.
   */
  private ensureStaticPreviewStage(): void {
    // `&&`, not `||`: both halves are written and nulled together, so a partial
    // state should not be possible — but if one ever were set alone, `||` would
    // treat the pair as ready and skip the rebuild, leaving the caller to fall
    // back to flat thumbnails forever. Rebuilding on either one missing is the
    // only version that self-heals.
    if (this.staticPreviewScene && this.staticPreviewCamera) {
      return;
    }
    const source = this.previewRendererCanvas;
    if (!source) {
      return;
    }
    const scene = new THREE.Scene();
    addStandardPreviewLights(scene);
    addPreviewGround(scene);
    this.staticPreviewScene = scene;
    this.staticPreviewCamera = createPreviewCamera(source);
  }

  private startHoverAnimation(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    if (this.hoverAnimationHandles.has(canvas)) return;
    const renderData = entry.previewRenderData;
    if (!renderData) return;
    if (!this.ensureSharedPreviewRenderer(canvas.width, canvas.height)) return;

    let preview = this.hoverPreviewScenes.get(canvas);
    if (!preview) {
      const scene = new THREE.Scene();
      const camera = createPreviewCamera(canvas);
      addStandardPreviewLights(scene);
      addPreviewGround(scene);

      const previewObject = buildRenderDataPreview(renderData);
      if (!previewObject) return;
      previewObject.rotation.set(-0.18, 0.25, 0);
      scene.add(previewObject);
      fitPreviewCameraToObject(camera, previewObject);

      preview = {
        scene,
        camera,
        object: previewObject,
        lastFrameTime: performance.now(),
      };
      this.hoverPreviewScenes.set(canvas, preview);
    }
    // WAIT PATH: the hover scene was built while the `.glb` was still on its
    // way and shows the 404 placeholder — subscribe so the hovered card swaps
    // to the real model while it stays hovered.
    this.refreshHoverWhenModelLands(canvas, entry);

    const tick = (timestamp: number) => {
      const currentPreview = this.hoverPreviewScenes.get(canvas);
      if (!currentPreview) {
        this.hoverAnimationHandles.delete(canvas);
        return;
      }
      const dt = Math.max(0, Math.min(0.1, (timestamp - currentPreview.lastFrameTime) / 1000));
      currentPreview.lastFrameTime = timestamp;
      currentPreview.object.rotation.y += dt * 0.4;
      currentPreview.object.rotation.y %= Math.PI * 2;

      if (!this.ensureSharedPreviewRenderer(canvas.width, canvas.height)) {
        this.hoverAnimationHandles.delete(canvas);
        return;
      }
      const sharedRenderer = this.previewRenderer;
      if (!sharedRenderer) {
        this.hoverAnimationHandles.delete(canvas);
        return;
      }
      sharedRenderer.render(currentPreview.scene, currentPreview.camera);

      this.blitPreviewToCard(canvas);

      const handle = requestAnimationFrame(tick);
      this.hoverAnimationHandles.set(canvas, handle);
    };

    const handle = requestAnimationFrame(tick);
    this.hoverAnimationHandles.set(canvas, handle);
  }

  private stopHoverAnimation(canvas: HTMLCanvasElement): void {
    const handle = this.hoverAnimationHandles.get(canvas);
    if (handle != null) {
      cancelAnimationFrame(handle);
      this.hoverAnimationHandles.delete(canvas);
    }
    this.hoverPreviewRefreshes.delete(canvas);
    const preview = this.hoverPreviewScenes.get(canvas);
    if (preview) {
      this.disposeScene(preview.scene);
      this.hoverPreviewScenes.delete(canvas);
    }
  }

  /**
   * Swaps the hovered preview's object once the model it was waiting on lands.
   *
   * The hover scene is cached per canvas while it runs, so without this the
   * 404 placeholder would stay under the pointer until it was left. One
   * subscription per canvas, released on settle, and dropped again by
   * `stopHoverAnimation`.
   */
  private refreshHoverWhenModelLands(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    const renderData = entry.previewRenderData;
    if (!renderData) return;
    const assetKey = pendingPreviewAssetKey(renderData);
    if (!assetKey) return;
    if (this.hoverPreviewRefreshes.has(canvas)) return;
    this.hoverPreviewRefreshes.add(canvas);
    void loadGltfModel(assetKey).then(() => {
      this.hoverPreviewRefreshes.delete(canvas);
      const preview = this.hoverPreviewScenes.get(canvas);
      if (!preview) return;
      // Detach-then-dispose, like `disposeScene` requires: the old object is
      // the 404 placeholder drawn while waiting.
      preview.scene.remove(preview.object);
      this.disposeScene(preview.object);
      const fresh = buildRenderDataPreview(renderData);
      if (!fresh) return;
      fresh.rotation.set(-0.18, 0.25, 0);
      preview.scene.add(fresh);
      preview.object = fresh;
      fitPreviewCameraToObject(preview.camera, fresh);
    });
  }

  /**
   * Release the GPU resources under `object`.
   *
   * Takes an `Object3D`, not a `Scene`, because it is now called on individual
   * preview objects as they leave the shared static stage — and `clear()` only
   * exists on `Scene`. Detaching the child from a shared stage is the caller's
   * job (`stage.remove(object)`) and must happen FIRST: disposing an object that
   * is still parented to a scene that is still on screen would release buffers
   * the renderer is about to draw.
   */
  private disposeScene(object: THREE.Object3D): void {
    object.traverse((child) => {
      if (!(child instanceof THREE.Mesh) || child.userData.sharedAssetInstance === true) return;
      child.geometry?.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) {
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) value.dispose();
        }
        material.dispose();
      }
    });
    if (object instanceof THREE.Scene) {
      object.clear();
    }
  }

  private renderThumbnail(canvas: HTMLCanvasElement, entry: SpawnLibraryMetadata): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const backgroundColor = entry.accentColor ?? '#202020';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.arc(canvas.width * 0.5, canvas.height * 0.44, canvas.width * 0.26, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(canvas.width * 0.3, canvas.height * 0.55, canvas.width * 0.4, canvas.height * 0.15);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(canvas.width * 0.3, canvas.height * 0.55, canvas.width * 0.4, canvas.height * 0.15);

    const glyph = entry.glyph?.trim();
    if (glyph) {
      ctx.fillStyle = '#ffffff';
      ctx.font = `${Math.round(canvas.height * 0.35)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(glyph, canvas.width * 0.5, canvas.height * 0.42);
    }
  }

  private drawWall(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.fillRect(20, 40, 60, 30);
    ctx.fill();
    
    // Border
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 1;
    ctx.strokeRect(20, 40, 60, 30);
  }

  private drawSphere(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(50, 50, 25, 0, Math.PI * 2);
    ctx.fill();
    
    // Highlight
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.beginPath();
    ctx.arc(42, 40, 8, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawCone(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(50, 20);
    ctx.lineTo(30, 75);
    ctx.lineTo(70, 75);
    ctx.closePath();
    ctx.fill();
    
    // Border
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  private drawWeapon(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(42, 20, 16, 60);
    
    // Stock
    ctx.fillStyle = 'rgba(100, 100, 100, 0.8)';
    ctx.fillRect(35, 50, 8, 20);
  }

  private drawCube(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(30, 35, 40, 40);
    
    // 3D effect
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.fillRect(30, 35, 40, 8);
  }

  private drawCylinder(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(50, 40, 15, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    
    ctx.fillRect(35, 40, 30, 30);
    
    ctx.beginPath();
    ctx.ellipse(50, 70, 15, 10, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawDoor(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(38, 15, 24, 70);
    
    // Handle
    ctx.fillStyle = 'rgba(200, 150, 0, 0.8)';
    ctx.beginPath();
    ctx.arc(58, 50, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawPlatform(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.fillRect(15, 55, 70, 15);
    
    // Border
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.strokeRect(15, 55, 70, 15);
  }

  private ensureSharedPreviewRenderer(width: number, height: number): boolean {
    if (this.previewRenderer && this.previewRendererCanvas) {
      if (this.previewRendererCanvas.width !== width || this.previewRendererCanvas.height !== height) {
        this.previewRendererCanvas.width = width;
        this.previewRendererCanvas.height = height;
        this.previewRenderer.setSize(width, height, false);
      }
      return true;
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.style.display = 'none';
    document.body.appendChild(canvas);

    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setClearColor(0x090909, 1);
    renderer.setSize(width, height, false);
    // Pinned to 1, not `window.devicePixelRatio`.
    //
    // This renderer's output is read back with `toDataURL()` and drawn into a
    // 2D canvas whose BACKING STORE is also 100x100 (`canvas.width = 100` on the
    // card). Scaling up the WebGL side to 2x/3x quadruples or nonuples the fill
    // cost for every card on every rebuild, and the extra samples are thrown away
    // the moment they are downsampled into that fixed 100x100 target. The card's
    // CSS size may be wider than 100px, but that upscale happens in the compositor
    // from the 2D canvas — a sharper source cannot help, because the source it is
    // resized from never got any sharper.
    renderer.setPixelRatio(1);

    this.previewRendererCanvas = canvas;
    this.previewRenderer = renderer;
    return true;
  }

  private drawOctahedron(ctx: CanvasRenderingContext2D, color: string): void {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(50, 20);
    ctx.lineTo(75, 50);
    ctx.lineTo(50, 80);
    ctx.lineTo(25, 50);
    ctx.closePath();
    ctx.fill();
    
    ctx.strokeStyle = 'rgba(255,255,255,0.3)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  destroy(): void {
    this.listenerController.abort();
    this.previewObserver?.disconnect();
    this.previewObserver = null;
    for (const handle of this.hoverAnimationHandles.values()) {
      cancelAnimationFrame(handle);
    }
    this.hoverAnimationHandles.clear();
    for (const preview of this.hoverPreviewScenes.values()) {
      this.disposeScene(preview.scene);
    }
    this.hoverPreviewScenes.clear();
    this.hoverPreviewRefreshes.clear();

    if (this.previewRenderer) {
      this.previewRenderer.dispose();
      this.previewRenderer = null;
    }
    if (this.previewRendererCanvas && this.previewRendererCanvas.parentElement) {
      this.previewRendererCanvas.parentElement.removeChild(this.previewRendererCanvas);
      this.previewRendererCanvas = null;
    }
    // The shared stage owns a 20x20 ground mesh plus four lights, so it holds GPU
    // buffers for as long as the library lives. `disposeScene` clears it (a Scene
    // is an Object3D, and the `instanceof` guard inside handles the `clear()`),
    // and both halves are dropped together so `ensureStaticPreviewStage` rebuilds
    // cleanly if this object is ever reused after `destroy`.
    //
    // The HOVER scenes are left alone deliberately: one per hovered card, built on
    // `mouseenter` and torn down on `mouseleave`. Those need their own scene for
    // the same reason the static one does — the object has to STAY in the scene
    // across animation frames — and there is at most one card under the pointer.
    if (this.staticPreviewScene) {
      this.disposeScene(this.staticPreviewScene);
      this.staticPreviewScene = null;
    }
    this.staticPreviewCamera = null;

    if (this.searchInput) {
      this.searchInput.replaceChildren?.();
    }
    if (this.sidebar) {
      this.sidebar.replaceChildren?.();
    }
    if (this.categoryBar) {
      this.categoryBar.replaceChildren?.();
    }
    if (this.grid) {
      this.grid.replaceChildren?.();
    }
    this.categories.clear();
    this.entries = [];
    this.filteredEntries = [];
    if (this.root?.parentElement) {
      this.root.parentElement.removeChild(this.root);
    }
  }
}
