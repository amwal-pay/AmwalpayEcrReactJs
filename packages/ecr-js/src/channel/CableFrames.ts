import { Json } from '../json/Json.js';
import { EcrIOException } from './EcrChannel.js';
import { EcrFrames } from './EcrFrames.js';

/** The `nonce` a message carries, or empty when it has none or cannot be read. @internal */
export function nonceOf(body: string | Uint8Array): string {
  if (body.length === 0) return '';
  try {
    const nonce = Json.parseObject(body).get('nonce');
    return typeof nonce === 'string' ? nonce : '';
  } catch {
    return '';
  }
}

/**
 * Collects a cable's bytes into the frame that answers this request. A frame
 * carrying another request's nonce is an answer left over from an earlier
 * exchange: skipped, not believed.
 *
 * @internal
 */
export class AnswerFrames {
  private pending: Buffer = Buffer.alloc(0);

  constructor(private readonly expectedNonce: string) {}

  /**
   * @returns the answer's body, or null when it has not arrived yet
   * @throws EcrIOException the terminal announced an empty message
   */
  push(chunk: Uint8Array): Buffer | null {
    this.pending = this.pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.pending, chunk]);
    while (this.pending.length >= EcrFrames.HEADER_BYTES) {
      const length = EcrFrames.bodyLength(this.pending);
      if (length <= 0) throw new EcrIOException('Terminal returned an empty message');
      if (this.pending.length < EcrFrames.HEADER_BYTES + length) return null;
      const frame = Buffer.from(this.pending.subarray(EcrFrames.HEADER_BYTES, EcrFrames.HEADER_BYTES + length));
      this.pending = this.pending.subarray(EcrFrames.HEADER_BYTES + length);
      if (this.expectedNonce === '') return frame;
      const answered = nonceOf(frame);
      if (answered === '' || answered === this.expectedNonce) return frame;
    }
    return null;
  }
}
