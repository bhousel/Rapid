/**
 * A worker listener's result can say which of its buffers to transfer to the main thread instead
 * of copying them: an array of them under this key (`result[TRANSFER] = [buffer, …]`). The worker
 * passes them to `postMessage`. A property keyed by a symbol isn't part of the message, and on
 * the main thread (where a listener can run when there's no worker) it's ignored.
 */
export const TRANSFER: unique symbol = Symbol('transfer');

/** A result that may name buffers to transfer (see `TRANSFER`) */
export interface Transferring {
  [TRANSFER]?: Transferable[];
}
