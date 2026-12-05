import { GeoJSONStreamSplitter } from '../data/parsers/GeoJSONStreamSplitter.ts';
import { TRANSFER } from '../util/transfer.ts';

import type { Transferring } from '../util/transfer.ts';


/** Opens a stream on a dataset's file (`geojson:streamOpen`) */
export interface GeoJSONStreamOpenData {
  /** Names the stream in the requests that follow; every request about it must go to the same worker */
  streamID: string;
  /** The file, from the `DatabaseSystem` */
  blob?: Blob;
  /** Or its URL (absolute: the worker would resolve a relative one against its own script) */
  url?: string;
}

/** What opening a stream says (`geojson:streamOpen`) */
export interface GeoJSONStreamOpenResult {
  /** The file's size in bytes, or 0 if it isn't known */
  totalBytes: number;
}

/** Asks for the next batch of a stream's features (`geojson:streamNext`) */
export interface GeoJSONStreamNextData {
  streamID: string;
  /** The most features to give back */
  maxFeatures: number;
}

/** The next batch of a stream's features (`geojson:streamNext`) */
export interface GeoJSONStreamNextResult extends Transferring {
  /** The bytes of a JSON array of the features (UTF-8), if there were any */
  bytes?: Uint8Array;
  /** How many features are in `bytes` */
  count: number;
  /** The whole file, when it turned out not to be a FeatureCollection (it's parsed as it is) */
  whole?: Uint8Array;
  /** How many bytes of the file have been read */
  bytesRead: number;
  /** The file's size in bytes, or 0 if it isn't known */
  totalBytes: number;
  /** `true` when there are no more features */
  done: boolean;
}

/** Closes a stream (`geojson:streamClose`) */
export interface GeoJSONStreamCloseData {
  streamID: string;
}


/** A file being read */
interface GeoJSONStream {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  splitter: GeoJSONStreamSplitter;
  bytesRead: number;
  totalBytes: number;
  /** Whether the file has been read as far as it needs to be */
  isRead: boolean;
}

/**
 * The streams open in this worker (or on the main thread, without a worker). `WorkerSystem` sends
 * every request about a stream to the same worker (`DispatchOptions.affinity`).
 */
const streams = new Map<string, GeoJSONStream>();


/**
 * Opens a stream on a GeoJSON file, to read its features a batch at a time
 * (see "a GeoJSON file is read as a stream, in a worker" in `design/dataset-flow.md`).
 * @param data - The stream's ID, and its file or URL
 * @return The file's size, if it's known
 * @throws Error if the URL can't be fetched, or there's no file
 */
async function streamOpen(data: unknown): Promise<GeoJSONStreamOpenResult> {
  const { streamID, blob, url } = data as GeoJSONStreamOpenData;

  let stream: ReadableStream<Uint8Array>;
  let totalBytes = 0;
  if (blob) {
    stream = blob.stream();
    totalBytes = blob.size;
  } else if (url) {
    const response = await fetch(url);
    if (!response.ok || !response.body) {
      throw new Error(`${response.status} ${response.statusText}`);
    }
    stream = response.body;
    // (A compressed response's length isn't the length of what's read.)
    if (!response.headers.get('content-encoding')) {
      totalBytes = Number(response.headers.get('content-length')) || 0;
    }
  } else {
    throw new Error('No file or url');
  }

  streams.set(streamID, {
    reader: stream.getReader(),
    splitter: new GeoJSONStreamSplitter(),
    bytesRead: 0,
    totalBytes: totalBytes,
    isRead: false
  });
  return { totalBytes: totalBytes };
}


/**
 * Reads a stream's file until it has `maxFeatures` features (or the file ends), and gives them back.
 * Their bytes are transferred to the main thread, not copied.
 * @param data - The stream's ID, and how many features to give back
 * @return The batch
 * @throws Error if the stream isn't open here
 */
async function streamNext(data: unknown): Promise<GeoJSONStreamNextResult> {
  const { streamID, maxFeatures } = data as GeoJSONStreamNextData;
  const stream = streams.get(streamID);
  if (!stream) throw new Error(`No stream ${streamID}`);

  const splitter = stream.splitter;
  while (!stream.isRead && splitter.numReady < maxFeatures) {
    const { value, done } = await stream.reader.read();
    if (done) {
      stream.isRead = true;
    } else {
      stream.bytesRead += value.length;
      splitter.push(value);
      if (splitter.isDone) {   // the features array has ended: the rest of the file doesn't matter
        stream.isRead = true;
        stream.reader.cancel().catch(() => {});
      }
    }
  }

  const result: GeoJSONStreamNextResult = {
    count: 0,
    bytesRead: stream.bytesRead,
    totalBytes: stream.totalBytes,
    done: false
  };

  const batch = splitter.takeBatch(maxFeatures);
  if (batch) {
    result.bytes = batch.bytes;
    result.count = batch.count;
  }
  if (stream.isRead && !splitter.numReady) {
    result.done = true;
    if (!splitter.isFeatureCollection) {
      result.whole = splitter.wholeBytes() ?? undefined;
    }
  }

  const transfer = [result.bytes?.buffer, result.whole?.buffer].filter(Boolean) as ArrayBuffer[];
  if (transfer.length) result[TRANSFER] = transfer;
  return result;
}


/**
 * Closes a stream: stops reading its file, and forgets it.
 * @param data - The stream's ID
 */
function streamClose(data: unknown): void {
  const { streamID } = data as GeoJSONStreamCloseData;
  const stream = streams.get(streamID);
  if (!stream) return;
  streams.delete(streamID);
  if (!stream.isRead) {
    stream.reader.cancel().catch(() => {});
  }
}


/** Listeners provided by this file */
export const rapidDatasetListeners: ListenerRegistry = {
  'geojson:streamOpen': streamOpen,
  'geojson:streamNext': streamNext,
  'geojson:streamClose': streamClose
};
