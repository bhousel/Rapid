/**
 * Type declarations for aes-js
 * This library has no @types package for v3. Only what `modules/util/aes.ts` uses is declared.
 */
declare module 'aes-js' {
  type Bytes = Uint8Array | number[];

  interface Codec {
    toBytes(text: string): Bytes;
    fromBytes(bytes: Bytes): string;
  }

  const aesjs: {
    ModeOfOperation: {
      ctr: new (key: Bytes) => { encrypt(bytes: Bytes): Uint8Array; decrypt(bytes: Bytes): Uint8Array };
    };
    utils: { hex: Codec; utf8: Codec };
  };
  export default aesjs;
}
