import { EcrIOException } from '../channel/EcrChannel.js';
import { EcrFrames } from '../channel/EcrFrames.js';
import type { SerialLine } from './SerialLines.js';
import { SerialPorts } from './SerialPorts.js';

const WRITE_TIMEOUT_MS = 3000;

/** What this file uses of `serialport`, which stays an optional package. */
interface PortLike {
  open(callback: (error: Error | null) => void): void;
  close(callback: (error: Error | null) => void): void;
  set(options: { dtr: boolean; rts: boolean }, callback: (error: Error | null) => void): void;
  write(data: Uint8Array, callback: (error: Error | null | undefined) => void): boolean;
  drain(callback: (error: Error | null) => void): void;
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  on(event: 'close' | 'error', listener: (error?: Error | null) => void): unknown;
  isOpen: boolean;
}

type PortConstructor = new (options: Record<string, unknown>) => PortLike;

const NEEDS_PACKAGE = "USB cable needs the 'serialport' package: run npm install serialport on the server";

async function loadPortConstructor(): Promise<PortConstructor> {
  // Named through a variable so a till that never uses the cable does not need it.
  const name = 'serialport';
  let module: { SerialPort?: PortConstructor; default?: { SerialPort?: PortConstructor } };
  try {
    module = await import(name);
  } catch (error) {
    throw new EcrIOException(NEEDS_PACKAGE, { cause: error });
  }
  const constructor = module.SerialPort ?? module.default?.SerialPort;
  if (constructor === undefined) throw new EcrIOException(NEEDS_PACKAGE);
  return constructor;
}

function promised(run: (done: (error?: Error | null) => void) => void): Promise<void> {
  return new Promise((resolve, reject) => run((error) => (error ? reject(error) : resolve())));
}

/** A serial port opened through the `serialport` package: no handshake, DTR and RTS held on. */
export class NodeSerialLine implements SerialLine {
  private received: Buffer = Buffer.alloc(0);
  private closed = false;
  private wake: (() => void) | null = null;

  private constructor(
    private readonly serial: PortLike,
    private readonly portName: string,
  ) {
    serial.on('data', (chunk) => {
      this.received = this.received.length === 0 ? chunk : Buffer.concat([this.received, chunk]);
      this.notify();
    });
    const gone = (): void => {
      this.closed = true;
      this.notify();
    };
    serial.on('close', gone);
    serial.on('error', gone);
  }

  /** @throws EcrIOException the port could not be opened or set up; nothing was sent */
  static async open(port: string, baudRate = 115200): Promise<NodeSerialLine> {
    const Port = await loadPortConstructor();
    let serial: PortLike;
    try {
      serial = new Port({
        path: port,
        baudRate,
        dataBits: 8,
        parity: 'none',
        stopBits: 1,
        rtscts: false,
        xon: false,
        xoff: false,
        autoOpen: false,
      });
    } catch (error) {
      throw new EcrIOException(`Could not open ${port}: ${(error as Error).message}`, { cause: error });
    }
    const line = new NodeSerialLine(serial, port);
    try {
      await promised((done) => serial.open(done));
    } catch (error) {
      throw new EcrIOException(await NodeSerialLine.openFailure(port, error as Error), { cause: error });
    }
    try {
      // No handshake, DTR and RTS held on: what "MediaTek USB VCOM" expects.
      await promised((done) => serial.set({ dtr: true, rts: true }, done));
    } catch (error) {
      await line.close();
      throw new EcrIOException(`Could not set ${port} to ${baudRate} 8N1`, { cause: error });
    }
    return line;
  }

  /** Whether Windows lists the port tells the two usual causes apart. */
  private static async openFailure(port: string, error: Error): Promise<string> {
    if (process.platform !== 'win32') return `Could not open ${port}: ${error.message}`;
    const wanted = port.toLowerCase();
    const listed = (await SerialPorts.presentNames()).some((name) => name.toLowerCase() === wanted);
    return listed
      ? `Access to the port '${port}' is denied. Another program may have it open.`
      : `The port '${port}' does not exist.`;
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (bytes.length === 0) return;
    if (this.closed) throw new EcrIOException(`${this.portName} is closed`);
    const notTaken = `The terminal did not take the request on ${this.portName}`;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        (async () => {
          await promised((done) => this.serial.write(bytes, done));
          await promised((done) => this.serial.drain(done));
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new EcrIOException(notTaken)), WRITE_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      if (error instanceof EcrIOException) throw error;
      throw new EcrIOException(notTaken, { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  async read(maxBytes: number, timeout: number): Promise<Uint8Array> {
    if (this.received.length === 0 && !this.closed) await this.waitForBytes(timeout);
    if (this.received.length === 0) {
      // The request may already be with the terminal: the outcome is unknown.
      if (this.closed) throw EcrFrames.closed('response');
      return new Uint8Array(0);
    }
    const chunk = Buffer.from(this.received.subarray(0, maxBytes));
    this.received = this.received.subarray(chunk.length);
    return chunk;
  }

  async close(): Promise<void> {
    if (this.closed && !this.serial.isOpen) return;
    this.closed = true;
    if (!this.serial.isOpen) return;
    await promised((done) => this.serial.close(done)).catch(() => {});
    this.notify();
  }

  private waitForBytes(timeout: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, Math.max(1, Math.ceil(timeout * 1000)));
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  private notify(): void {
    this.wake?.();
  }
}
