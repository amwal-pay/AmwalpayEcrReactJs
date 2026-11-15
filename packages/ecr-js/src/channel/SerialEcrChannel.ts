import { NetText } from '../internal/NetText.js';
import { SerialLines, type SerialLine } from '../serial/SerialLines.js';
import { SerialPorts } from '../serial/SerialPorts.js';
import { AnswerFrames, nonceOf } from './CableFrames.js';
import { EcrChannelTimeout, EcrIOException, type EcrChannel } from './EcrChannel.js';
import { EcrFrames } from './EcrFrames.js';

const NOT_ASSIGNED = 'Windows has not assigned a COM port to this terminal. Plug it in. The COM number follows the device serial and can change.';

/**
 * The terminal on the USB virtual serial port the operating system assigned to
 * the cable.
 *
 * The line is 115200 baud, 8 data bits, no parity, 1 stop bit, which is what
 * "MediaTek USB VCOM (Android)" enumerates as. The bytes are the same framed
 * messages as Wi-Fi. The port is opened for each exchange and closed after it,
 * as the Windows SDK does.
 *
 * Needs the optional `serialport` package; without it a sale is `Unreachable`
 * and nothing is sent.
 */
export class SerialEcrChannel implements EcrChannel {
  static readonly BAUD_RATE = 115200;

  private readonly portName: string;
  private readonly openLine: (port: string) => Promise<SerialLine>;
  private readonly presentNames: () => Promise<string[]>;

  /**
   * @param portName `COM8`, or a device path such as `/dev/ttyACM0`.
   * @param open Opens the port. Default: {@link SerialLines.open}.
   * @param presentNames The port names plugged in now. Default: {@link SerialPorts.presentNames}.
   */
  constructor(
    portName: string,
    open: ((port: string) => Promise<SerialLine>) | null = null,
    presentNames: (() => Promise<string[]>) | null = null,
  ) {
    this.portName = NetText.trim(portName);
    this.openLine = open ?? ((port) => SerialLines.open(port, SerialEcrChannel.BAUD_RATE));
    this.presentNames = presentNames ?? (() => SerialPorts.presentNames());
  }

  endpoint(): string {
    return this.portName !== '' ? this.portName : 'USB cable';
  }

  host(): string {
    return this.endpoint();
  }

  port(): number {
    return 0;
  }

  async probe(_timeout: number): Promise<string | null> {
    if (this.portName === '') return NOT_ASSIGNED;

    // Do not open the COM port here. Opening it and closing it drops DTR,
    // and the terminal's USB gadget treats that as a hangup. The sale that
    // follows is then written while the terminal has stopped reading.
    // exchange() opens the port and keeps it open for the write and the answer.
    let names: string[];
    try {
      names = await this.presentNames();
    } catch {
      return null;
    }
    const wanted = this.portName.toLowerCase();
    if (names.some((name) => name.toLowerCase() === wanted)) return null;
    if (process.platform !== 'win32') return null;
    return `Windows is not listing ${this.portName}. Plug the terminal in. The COM number follows the device serial and can change.`;
  }

  async exchange(body: string, timeout: number): Promise<Buffer> {
    if (this.portName === '') throw new EcrIOException(NOT_ASSIGNED);
    // Framed first: a request too large for a frame is a local error, and
    // must not be reported as an answer that never came.
    const packet = EcrFrames.wrap(body);

    const line = await this.openLine(this.portName);
    try {
      try {
        await SerialEcrChannel.discardStale(line);
      } catch (error) {
        if (!(error instanceof EcrIOException)) throw error;
        // Nothing has been written yet: the terminal cannot have acted,
        // so this must not read as a lost answer.
        throw new EcrIOException(`${this.portName} stopped answering before the request was sent`);
      }
      try {
        await line.write(packet);
      } catch (error) {
        if (!(error instanceof EcrIOException)) throw error;
        // Bytes may have left: an unknown outcome, never "nothing was sent".
        throw new EcrIOException('The terminal closed the connection while taking the request: ' + error.message, { cause: error });
      }
      return await SerialEcrChannel.readFrame(line, timeout, nonceOf(body));
    } finally {
      await line.close();
    }
  }

  /** Drops whatever an earlier exchange left in the port, so it cannot be read as this answer. */
  private static async discardStale(line: SerialLine): Promise<void> {
    const until = performance.now() + 1000;
    while (performance.now() < until && (await line.read(256, 0.05)).length !== 0) {
      // keep draining
    }
  }

  /** Reads frames until one answers this request. */
  private static async readFrame(line: SerialLine, timeout: number, expectedNonce: string): Promise<Buffer> {
    const frames = new AnswerFrames(expectedNonce);
    const deadline = performance.now() + timeout * 1000;
    for (;;) {
      const remaining = (deadline - performance.now()) / 1000;
      if (remaining <= 0) throw new EcrChannelTimeout('the terminal did not answer in time');
      const chunk = await line.read(4096, remaining);
      if (chunk.length === 0) continue;
      const answer = frames.push(chunk);
      if (answer !== null) return answer;
    }
  }
}
