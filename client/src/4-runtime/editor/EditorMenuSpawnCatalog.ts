import type { EditorSpawnEntry } from './EditorMenu';

export interface EditorMenuSpawnCatalogContext {
  menuElement: HTMLElement | null;
  selectedSpawnCategory: string;
  setSelectedSpawnCategory: (value: string) => void;
  spawnButtonStyle: string;
  getSpawnEntries: () => EditorSpawnEntry[];
  translateSpawnCategory: (category: string) => string;
  disposePreviewRenderers: () => void;
  createPreviewRenderer: (canvas: HTMLCanvasElement, entry: EditorSpawnEntry) => void;
  startPreviewLoop: () => void;
  spawnObject: (type: string) => void;
}

export function getSpawnEntries(context: EditorMenuSpawnCatalogContext): EditorSpawnEntry[] {
  return context.getSpawnEntries();
}

export function translateSpawnCategory(category: string): string {
  if (category.endsWith('/Foliage') || category.endsWith('/Flora')) {
    return 'Tropical Horror/Flora';
  }
  switch (category) {
    case 'Primitives': return 'Geometry';
    case 'Surfaces': return 'Geometry';
    case 'Structures': return 'Worldbuilding';
    case 'Logic': return 'Logic';
    case 'Templates': return 'Templates';
    default: return category;
  }
}

export function getSpawnCategories(context: EditorMenuSpawnCatalogContext): string[] {
  const categoryOrder = [
    'All',
    'Geometry',
    'Worldbuilding',
    'Logic',
    'Templates',
    'Spawnpoints',
    'Weapons',
    'Healthkits',
    'Enemy Spawners',
    'Tropical Horror',
    'Tropical Horror/Flora',
    'Misc',
  ];
  const categories = new Map<string, boolean>();
  for (const category of categoryOrder) {
    categories.set(category, true);
  }
  for (const entry of getSpawnEntries(context)) {
    const path = translateSpawnCategory(entry.category);
    let current = '';
    for (const segment of path.split('/').map((segment) => (typeof segment === 'string' ? segment : '').trim()).filter(Boolean)) {
      current = current ? `${current}/${segment}` : segment;
      categories.set(current, true);
    }
  }
  return [...categories.keys()];
}

export function renderSpawnCategories(context: EditorMenuSpawnCatalogContext): void {
  const categoryContainer = context.menuElement?.querySelector('#editor-spawn-categories') as HTMLElement | null;
  const searchInput = context.menuElement?.querySelector('#editor-spawn-search') as HTMLInputElement | null;
  if (!categoryContainer || !searchInput) return;

  const categories = getSpawnCategories(context);
  categoryContainer.innerHTML = categories.map((category) => {
    const depth = category.split('/').length - 1;
    const label = category.split('/').slice(-1)[0];
    return `
      <button class="editor-spawn-category-btn" data-category="${category}" style="
        width:100%;text-align:left;padding:10px 12px;
        padding-left:${12 + depth * 12}px;
        border-radius:10px;border:1px solid rgba(90,90,90,0.35);
        background:${context.selectedSpawnCategory === category ? 'rgba(130,142,159,0.18)' : 'transparent'};
        color:${context.selectedSpawnCategory === category ? '#e0e0e0' : '#b0b0b0'};
        font-family:'Courier New',Courier,monospace;font-size:11px;cursor:pointer;
        letter-spacing:0.4px;
      ">
        ${label}
      </button>
    `;
  }).join('');

  categoryContainer.querySelectorAll('.editor-spawn-category-btn').forEach((button) => {
    button.addEventListener('click', () => {
      const category = (button as HTMLElement).getAttribute('data-category');
      if (!category) return;
      context.setSelectedSpawnCategory(category);
      renderSpawnCatalog(context, searchInput.value);
    });
  });
}

export function renderSpawnCatalog(context: EditorMenuSpawnCatalogContext, filterText: string = ''): void {
  const catalog = context.menuElement?.querySelector('#editor-spawn-catalog') as HTMLElement | null;
  const summary = context.menuElement?.querySelector('#editor-spawn-summary') as HTMLElement | null;
  if (!catalog || !summary) return;

  if (context.menuElement?.style.display === 'none') {
    context.disposePreviewRenderers();
    return;
  }

  context.disposePreviewRenderers();
  renderSpawnCategories(context);

  const query = (typeof filterText === 'string' ? filterText : '').trim().toLowerCase();
  const entries = getSpawnEntries(context)
    .filter((entry) => {
      const entryCategory = translateSpawnCategory(entry.category);
      if (context.selectedSpawnCategory !== 'All') {
        if (entryCategory === context.selectedSpawnCategory) {
          // keep exact match
        } else if (!entryCategory.startsWith(`${context.selectedSpawnCategory}/`)) {
          return false;
        }
      }
      if (!query) return true;
      const haystack = `${entry.id} ${entry.label} ${entry.category} ${entry.description ?? ''}`.toLowerCase();
      return haystack.includes(query);
    })
    .sort((left, right) => left.label.localeCompare(right.label));

  if (entries.length === 0) {
    catalog.innerHTML = '<div style="padding:12px;border:1px dashed rgba(80,80,80,0.4);color:#585858;font-size:11px;">No items found in this category.</div>';
    summary.textContent = `0 items in ${context.selectedSpawnCategory}`;
    return;
  }

  catalog.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;">
      ${entries.map((entry) => {
        const accent = entry.accentColor ?? '#5a5a5a';
        const categoryLabel = translateSpawnCategory(entry.category);
        return `
        <button class="editor-spawn-btn" data-type="${entry.id}" style="${context.spawnButtonStyle}border-color:${entry.accentColor ?? 'rgba(90,90,90,0.45)'}55;display:flex;flex-direction:column;gap:10px;min-height:210px;">
          <div style="position:relative;width:100%;height:120px;overflow:hidden;border-radius:12px;background:linear-gradient(135deg, ${accent}22 0%, rgba(9,9,9,0.98) 72%);border:1px solid ${accent}55;">
            <canvas data-spawn-preview="${entry.id}" width="260" height="120" style="width:100%;height:100%;display:block;background:transparent;"></canvas>
            <div style="position:absolute;top:8px;right:8px;color:${accent};font-size:9px;letter-spacing:1.4px;text-transform:uppercase;opacity:0.85;">
              ${categoryLabel}
            </div>
            <div style="position:absolute;left:8px;bottom:8px;right:8px;color:#f2f2f2;font-size:10px;line-height:1.2;text-shadow:0 0 10px rgba(0,0,0,0.8);">
              ${entry.label}
            </div>
          </div>
          <span style="font-size:9px;color:#b3b3b3;letter-spacing:0.35px;line-height:1.4;white-space:normal;min-height:42px;">${entry.description ?? entry.id}</span>
        </button>
      `;
      }).join('')}
    </div>
  `;

  summary.textContent = `${entries.length} item${entries.length === 1 ? '' : 's'} in ${context.selectedSpawnCategory}`;

  catalog.querySelectorAll('canvas[data-spawn-preview]').forEach((canvas) => {
    const entryId = (canvas as HTMLCanvasElement).dataset.spawnPreview;
    if (!entryId) return;
    const entry = entries.find((item) => item.id === entryId);
    if (!entry) return;
    context.createPreviewRenderer(canvas as HTMLCanvasElement, entry);
  });

  catalog.querySelectorAll('.editor-spawn-btn').forEach((button) => {
    button.addEventListener('click', () => {
      const type = (button as HTMLElement).getAttribute('data-type');
      if (type) context.spawnObject(type);
    });
  });

  if (context.menuElement?.style.display !== 'none') {
    context.startPreviewLoop();
  }
}

export function spawnObject(context: EditorMenuSpawnCatalogContext, type: string): void {
  context.spawnObject(type);
}
