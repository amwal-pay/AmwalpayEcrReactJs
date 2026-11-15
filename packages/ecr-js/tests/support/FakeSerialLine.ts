import { EcrIOException } from '../../src/channel/EcrChannel.js';
import type { SerialLine } from '../../src/serial/SerialLines.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A scripted serial port. Before the request is written it hands out `stale`
 * (bytes an earlier exchange left behind); after it, the script's answer for
 * the bytes written, `chunkBytes` at a time, as a USB VCOM delivers them. An
 * answer that is an Error is thrown from the read instead.
 */
export class FakeSerialLine implements SerialLine {
  written: Buffer = Buffer.alloc(0);
  writes = 0;
  closed = false;
  private pending: Buffer;
  private answered = false;

  constructor(
    private readonly answer: (written: Buffer) => Uint8Array | Error,
    stale: Uint8Array = Buffer.alloc(0),
    private readonly chunkBytes = 3,
  ) {
    this.pending = Buffer.from(stale);
  }

  async write(bytes: Uint8Array): Promise<void> {
    this.written = Buffer.concat([this.written, bytes]);
    this.writes++;
  }

  async read(maxBytes: number, timeout: number): Promise<Uint8Array> {
    if (this.writes > 0 && !this.answered) {
      this.answered = true;
      const reply = this.answer(this.written);
      if (reply instanceof Error) throw reply;
      this.pending = Buffer.concat([this.pending, reply]);
    }
    if (this.pending.length === 0) {
      await sleep(Math.min(timeout, 0.01) * 1000);
      return Buffer.alloc(0);
    }
    const chunk = this.pending.subarray(0, Math.min(maxBytes, this.chunkBytes));
    this.pending = this.pending.subarray(chunk.length);
    return chunk;
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  static failingOpen(message: string): (port: string) => Promise<SerialLine> {
    return async () => {
      throw new EcrIOException(message);
    };
  }
}
