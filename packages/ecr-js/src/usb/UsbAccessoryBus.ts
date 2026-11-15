/** One USB device or interface on the bus. `id` is what the bus opens it by. */
export class UsbPlug {
  constructor(
    readonly id: string,
    readonly vendorId: number,
    readonly productId: number,
  ) {}
}

/** An opened USB device: its control pipe, and one bulk pipe each way. */
export interface UsbPipe {
  /** False once the device is known to have left the bus. */
  stillPresent(): boolean;

  /** @returns the bytes the device sent, or null when the transfer failed */
  controlIn(requestType: number, request: number, value: number, index: number, length: number, timeoutMs: number): Promise<Uint8Array | null>;

  /** @returns the bytes transferred, or -1 when the transfer failed */
  controlOut(requestType: number, request: number, value: number, index: number, data: Uint8Array, timeoutMs: number): Promise<number>;

  /** @returns the bytes read, possibly none, or null when the pipe timed out or failed */
  bulkRead(maxBytes: number, timeoutMs: number): Promise<Uint8Array | null>;

  /** @returns the bytes written, or -1 when the pipe timed out or failed */
  bulkWrite(bytes: Uint8Array, timeoutMs: number): Promise<number>;

  /** Drops whatever an earlier exchange left in the pipe. */
  discardStale(): Promise<void>;

  close(): Promise<void>;
}

/** The USB bus of this machine, as {@link UsbAccessoryEcrChannel} needs it. */
export interface UsbAccessoryBus {
  /** Why this process cannot open a cable, or null when it can try. */
  unavailable(): Promise<string | null>;

  /** What to tell the operator when {@link list} is empty. */
  nothingPluggedIn(): string;

  /** @throws EcrIOException */
  list(): Promise<UsbPlug[]>;

  /** @throws EcrIOException */
  open(plug: UsbPlug): Promise<UsbPipe>;
}
