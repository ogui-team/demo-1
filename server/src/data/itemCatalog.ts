/**
 * Item Catalog
 *
 * Re-export shell. The canonical definition now lives in
 * `@shared/contracts` so the client can import the same data without
 * crossing the client/server boundary.
 */
export type { ItemCategory } from '@shared/contracts';
export type { CatalogItem } from '@shared/contracts';
export { ITEM_CATALOG, CATALOG_MAP } from '@shared/contracts';
export { GOLD_ITEM_ID, GOLD_ITEM_IDS, isGoldItemId } from '@shared/contracts';
