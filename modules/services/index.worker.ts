import { osmServiceListeners } from './OsmService.worker.ts';
import { vectorTileServiceListeners } from './VectorTileService.worker.ts';

/** Listeners provided by this file */
export const serviceListeners: ListenerRegistry = {
  ...osmServiceListeners,
  ...vectorTileServiceListeners,
};
