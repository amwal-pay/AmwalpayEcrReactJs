import { NodeSerialLine } from './NodeSerialLine.js';

/**
 * An open serial port: raw bytes in and out, nothing else. Framing, the answer
 * deadline and the nonce match belong to {@link SerialEcrChannel}, so a test can
 * stand in for the port with a script.
 */
export interface SerialLine {
  /**
   * Writes every byte of `bytes`, or throws.
   *
   * @throws EcrIOException the port would not take the bytes
   */
  write(bytes: Uint8Array): Promise<void>;

  /**
   * Returns the bytes available, up to `maxBytes`, waiting at most `timeout`
   * seconds for the first one. Empty when nothing arrived in time.
   *
   * @throws EcrIOException the port went away
   */
  read(maxBytes: number, timeout: number): Promise<Uint8Array>;

  /** Closes the port. Safe to call twice. */
  close(): Promise<void>;
}

/** Opens a serial port at 115200 baud, 8 data bits, no parity, 1 stop bit, with DTR and RTS on. */
export class SerialLines {
  /**
   * `COM8` on Windows, a device path such as `/dev/ttyACM0` elsewhere.
   *
   * @throws EcrIOException the port could not be opened; nothing was sent
   */
  static open(port: string, baudRate = 115200): Promise<SerialLine> {
    return NodeSerialLine.open(port, baudRate);
  }
}
