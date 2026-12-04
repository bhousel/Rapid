import type { Context } from '../../Context.ts';
import type { D3Selection } from 'd3-selection';
import type { FotoshiSourceImage, FotoshiSourcePlace } from '../../services/FotoshiService.ts';
import type { mountPhotoOcr } from '../../fotoshi/ocr.js';
import type { ZoomBehavior } from 'd3-zoom';

export interface FotoshiGalleryPhoto extends FotoshiSourceImage {
  id: PhotoID;
  displayURL?: string;
  thumbnailURL?: string;
  fotoshiURL?: string;
}

export interface FotoshiViewerPlace extends FotoshiSourcePlace {
  placeKey: string;
  overtureId?: string | null;
  images: FotoshiGalleryPhoto[];
}

export interface FotoshiViewerPhoto extends FotoshiGalleryPhoto {
  place: FotoshiViewerPlace;
}

export interface FotoshiViewerState {
  selectedImage: FotoshiViewerPhoto | null;
  isViewerOpen: boolean;
  photoKeysBound: boolean;
  photoFrame?: D3Selection;
  photoZoom?: ZoomBehavior<HTMLDivElement, number>;
  photoOcr?: ReturnType<typeof mountPhotoOcr>;
}

export interface FotoshiViewerBridge {
  stepPhoto(context: Context, delta: number): void;
  stepPlace(context: Context, delta: number): void;
  upgradeStageImage(): void;
  refreshPlaceReferences(): void;
  mountViewerTools(context: Context, $wrap: D3Selection, $stage: D3Selection, state: FotoshiViewerState, options: { isFotoshiPreview: boolean }): void;
}

/** Host capabilities shared by the provider's small UI components. */
export interface FotoshiUIOptions {
  t: (key: string, replacements?: Record<string, unknown>) => string;
  svgIcon: (href: string, klass?: string) => ($selection: D3Selection) => void;
  closeViewer: () => void;
  onEdit: (callback: () => void) => void;
  ocrEndpoint: string;
}
