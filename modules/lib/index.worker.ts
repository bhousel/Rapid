import { rapidDatasetListeners } from './RapidDataset.worker.ts';

/** Listeners provided by this file */
export const libListeners: ListenerRegistry = {
  ...rapidDatasetListeners
};
