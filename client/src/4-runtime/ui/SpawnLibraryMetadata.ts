import type { PreviewRenderData } from './preview/RenderDataPreview';

export interface SpawnLibraryMetadata {
  id: string;
  label: string;
  category: string;
  description?: string;
  glyph?: string;
  accentColor?: string;
  previewRenderData?: PreviewRenderData;
}
