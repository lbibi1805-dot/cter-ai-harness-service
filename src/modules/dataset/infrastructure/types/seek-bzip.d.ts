declare module 'seek-bzip' {
  /** Output sink: the decoder calls writeByte for every decoded byte. */
  export class Stream {
    writeByte(byte: number): void;
  }
  export function decode(input: Buffer | Uint8Array, output?: Stream | Buffer): Buffer;
}
