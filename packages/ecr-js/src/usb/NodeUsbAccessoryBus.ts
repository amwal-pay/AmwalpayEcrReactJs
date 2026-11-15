import { EcrIOException } from '../channel/EcrChannel.js';
import type { UsbAccessoryBus, UsbPipe } from './UsbAccessoryBus.js';
import { UsbPlug } from './UsbAccessoryBus.js';

const ERROR_ACCESS = -3;
const ERROR_NO_DEVICE = -4;
const ERROR_NOT_SUPPORTED = -12;
const TRANSFER_TIMED_OUT = 2;
const TRANSFER_NO_DEVICE = 5;
const DRAIN_TIMEOUT_MS = 50;
const MAX_DRAIN_BYTES = 262144;

const COULD_NOT_OPEN_WINDOWS = 'Could not open the terminal on the cable. Install the USB driver Amwal provides for this terminal, then try again.';
const NEEDS_PACKAGE = "USB accessory needs the 'usb' package, version 2: run npm install usb@2 on the server";

type Callback<T> = (error: UsbError | undefined, result: T) => void;

interface UsbError extends Error {
  errno?: number;
}

/** What this file uses of `usb` 2.x, which stays an optional package. */
interface NativeEndpoint {
  timeout: number;
  transfer(lengthOrData: number | Buffer, callback: Callback<Buffer> | Callback<number>): void;
}

interface NativeInterface {
  claim(): void;
  release(callback: (error?: Error) => void): void;
  endpoint(address: number): NativeEndpoint | undefined;
}

interface NativeDevice {
  busNumber: number;
  deviceAddress: number;
  timeout: number;
  deviceDescriptor: { idVendor: number; idProduct: number; bDeviceClass: number };
  configDescriptor?: unknown;
  open(defaultConfig?: boolean): void;
  close(): void;
  interface(index: number): NativeInterface;
  setConfiguration(value: number, callback: (error?: Error) => void): void;
  setAutoDetachKernelDriver(enable: boolean): void;
  controlTransfer(requestType: number, request: number, value: number, index: number, dataOrLength: number | Buffer, callback: Callback<Buffer | number>): void;
}

interface NativeUsb {
  getDeviceList(): NativeDevice[];
}

function controlTransfer(device: NativeDevice, requestType: number, request: number, value: number, index: number, dataOrLength: number | Buffer, timeoutMs: number): Promise<Buffer | number | null> {
  return new Promise((resolve) => {
    device.timeout = Math.max(timeoutMs, 1);
    try {
      device.controlTransfer(requestType, request, value, index, dataOrLength, (error, result) => resolve(error ? null : result));
    } catch {
      resolve(null);
    }
  });
}

/**
 * Opens the terminal through the `usb` package (libusb), on Windows, macOS and
 * Linux. The package is loaded at run time, so a till that never uses the cable
 * does not need it installed. On Windows the terminal must already have the
 * WinUSB driver Amwal provides: libusb can open nothing else.
 */
export class NodeUsbAccessoryBus implements UsbAccessoryBus {
  private native: NativeUsb | null = null;
  private loadError: string | null = null;
  private loaded = false;

  async unavailable(): Promise<string | null> {
    await this.ensureLoaded();
    return this.loadError;
  }

  nothingPluggedIn(): string {
    return 'Nothing is plugged in. Connect the terminal with a USB cable.';
  }

  async list(): Promise<UsbPlug[]> {
    await this.ensureLoaded();
    if (this.native === null) return [];
    const plugs: UsbPlug[] = [];
    for (const device of this.devices()) {
      const { idVendor, idProduct, bDeviceClass } = device.deviceDescriptor;
      const id = plugId(device);
      if (isAccessory(idVendor, idProduct)) {
        plugs.push(new UsbPlug(id, idVendor, idProduct));
      } else if (mightBeTerminal(idVendor, bDeviceClass) && await mayBeAndroid(device)) {
        plugs.push(new UsbPlug(id, idVendor, idProduct));
      }
    }
    return plugs;
  }

  async open(plug: UsbPlug): Promise<UsbPipe> {
    await this.ensureLoaded();
    if (this.native === null) throw new EcrIOException(this.loadError ?? this.nothingPluggedIn());
    const device = this.devices().find((candidate) => plugId(candidate) === plug.id);
    if (device === undefined) throw new EcrIOException(couldNotOpen(ERROR_NO_DEVICE, 'gone'));

    const accessory = isAccessory(plug.vendorId, plug.productId);
    try {
      device.open(accessory);
    } catch (error) {
      throw new EcrIOException(couldNotOpen((error as UsbError).errno ?? 0, (error as Error).message), { cause: error });
    }
    if (!accessory) return new NodeUsbPipe(device, null, null, null);

    try {
      try {
        device.setAutoDetachKernelDriver(true);
      } catch {
        // Not offered on Windows or macOS, where no kernel driver has to be moved.
      }
      if (device.configDescriptor === undefined) {
        await new Promise<void>((resolve, reject) => device.setConfiguration(1, (error) => (error ? reject(error) : resolve())));
      }
      const iface = device.interface(0);
      iface.claim();
      const [input, output] = NodeUsbAccessoryBus.bulkEndpoints(await readConfig(device) ?? Buffer.alloc(0));
      const inPipe = iface.endpoint(input);
      const outPipe = iface.endpoint(output);
      if (inPipe === undefined || outPipe === undefined) {
        throw new Error('the accessory interface has no bulk pipes');
      }
      return new NodeUsbPipe(device, iface, inPipe, outPipe);
    } catch (error) {
      try {
        device.close();
      } catch {
        // Already gone.
      }
      throw new EcrIOException(`Could not claim the terminal on the cable (${(error as Error).message}).`, { cause: error });
    }
  }

  /**
   * A terminal that has not switched yet still looks like an ordinary Android
   * device. Its accessory interface is not there yet; the ADB interface is
   * (class 255, subclass 66). USB ethernet uses class 255 as well, with a
   * different subclass, and must not be asked to switch.
   */
  static hasAdbInterface(config: Uint8Array): boolean {
    let offset = 0;
    while (offset + 1 < config.length) {
      const length = config[offset]!;
      if (length < 2 || offset + length > config.length) break;
      if (config[offset + 1] === 4 && length >= 7 && config[offset + 5] === 0xff && config[offset + 6] === 0x42) return true;
      offset += length;
    }
    return false;
  }

  /** The bulk IN and OUT endpoints of interface 0, or the usual pair when a configuration descriptor does not say. */
  static bulkEndpoints(config: Uint8Array): [number, number] {
    let input = 0x81;
    let output = 0x01;
    let offset = 0;
    let iface = -1;
    while (offset + 1 < config.length) {
      const length = config[offset]!;
      if (length < 2 || offset + length > config.length) break;
      const type = config[offset + 1]!;
      if (type === 4 && length >= 5) iface = config[offset + 2]!;
      if (type === 5 && length >= 5 && iface === 0 && (config[offset + 3]! & 0x03) === 2) {
        const address = config[offset + 2]!;
        if ((address & 0x80) !== 0) input = address;
        else output = address;
      }
      offset += length;
    }
    return [input, output];
  }

  private devices(): NativeDevice[] {
    try {
      return this.native!.getDeviceList();
    } catch (error) {
      throw new EcrIOException(`Could not list USB devices (${(error as Error).message}).`, { cause: error });
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    // Named through a variable so a till that never uses the cable does not need it.
    const name = 'usb';
    try {
      const module = await import(name) as { usb?: NativeUsb; default?: { usb?: NativeUsb } };
      const native = module.usb ?? module.default?.usb;
      if (typeof native?.getDeviceList !== 'function') {
        this.loadError = NEEDS_PACKAGE;
        return;
      }
      this.native = native;
    } catch {
      this.loadError = NEEDS_PACKAGE;
    }
  }
}

/** A device opened through the `usb` package. */
class NodeUsbPipe implements UsbPipe {
  private closed = false;
  private present = true;

  constructor(
    private readonly device: NativeDevice,
    private readonly iface: NativeInterface | null,
    private readonly input: NativeEndpoint | null,
    private readonly output: NativeEndpoint | null,
  ) {}

  stillPresent(): boolean {
    return this.present;
  }

  async controlIn(requestType: number, request: number, value: number, index: number, length: number, timeoutMs: number): Promise<Uint8Array | null> {
    const result = await controlTransfer(this.device, requestType, request, value, index, length, timeoutMs);
    return result === null || typeof result === 'number' ? null : result;
  }

  async controlOut(requestType: number, request: number, value: number, index: number, data: Uint8Array, timeoutMs: number): Promise<number> {
    const result = await controlTransfer(this.device, requestType, request, value, index, Buffer.from(data), timeoutMs);
    return result === null ? -1 : data.length;
  }

  bulkRead(maxBytes: number, timeoutMs: number): Promise<Uint8Array | null> {
    const pipe = this.input;
    if (pipe === null) return Promise.resolve(null);
    return new Promise((resolve) => {
      pipe.timeout = Math.max(timeoutMs, 1);
      (pipe.transfer as (length: number, callback: Callback<Buffer>) => void)(maxBytes, (error, data) => {
        if (!error) resolve(data);
        else if (error.errno === TRANSFER_TIMED_OUT && data?.length > 0) resolve(data);
        else {
          this.note(error);
          resolve(null);
        }
      });
    });
  }

  bulkWrite(bytes: Uint8Array, timeoutMs: number): Promise<number> {
    const pipe = this.output;
    if (pipe === null) return Promise.resolve(-1);
    return new Promise((resolve) => {
      pipe.timeout = Math.max(timeoutMs, 1);
      (pipe.transfer as (data: Buffer, callback: Callback<number>) => void)(Buffer.from(bytes), (error, written) => {
        if (!error) resolve(written);
        else if (error.errno === TRANSFER_TIMED_OUT && written > 0) resolve(written);
        else {
          this.note(error);
          resolve(-1);
        }
      });
    });
  }

  async discardStale(): Promise<void> {
    let dropped = 0;
    while (dropped <= MAX_DRAIN_BYTES) {
      const read = await this.bulkRead(16384, DRAIN_TIMEOUT_MS);
      if (read === null || read.length === 0) break;
      dropped += read.length;
    }
    this.present = true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.iface !== null) {
      await new Promise<void>((resolve) => {
        try {
          this.iface!.release(() => resolve());
        } catch {
          resolve();
        }
      });
    }
    try {
      this.device.close();
    } catch {
      // Already gone.
    }
  }

  private note(error: UsbError): void {
    if (error.errno === TRANSFER_NO_DEVICE || error.errno === ERROR_NO_DEVICE) this.present = false;
  }
}

/** Whether to offer this device: an Android one, or one that cannot be asked (it is then for open() to say why). */
async function mayBeAndroid(device: NativeDevice): Promise<boolean> {
  try {
    device.open(false);
  } catch {
    return true;
  }
  try {
    const config = await readConfig(device);
    return config === null || NodeUsbAccessoryBus.hasAdbInterface(config);
  } finally {
    try {
      device.close();
    } catch {
      // Already gone.
    }
  }
}

/** GET_DESCRIPTOR(configuration 0), or null when the device will not say. */
async function readConfig(device: NativeDevice): Promise<Buffer | null> {
  const header = await controlTransfer(device, 0x80, 6, 0x0200, 0, 4, 1000);
  if (header === null || typeof header === 'number' || header.length < 4) return null;
  const total = header[2]! | (header[3]! << 8);
  if (total < 9 || total > 4096) return null;
  const config = await controlTransfer(device, 0x80, 6, 0x0200, 0, total, 1000);
  return config !== null && typeof config !== 'number' && config.length >= 9 ? config : null;
}

function plugId(device: NativeDevice): string {
  return `${device.busNumber}:${device.deviceAddress}`;
}

function mightBeTerminal(vendor: number, deviceClass: number): boolean {
  if (vendor === 0x05ac || deviceClass === 9) return false;
  return deviceClass === 0 || deviceClass === 0xff || deviceClass === 0xef;
}

function isAccessory(vendor: number, product: number): boolean {
  return vendor === 0x18d1 && [0x2d00, 0x2d01, 0x2d04, 0x2d05].includes(product);
}

function couldNotOpen(errno: number, description: string): string {
  if (errno === ERROR_NO_DEVICE) return 'The terminal is no longer on the cable.';
  if (process.platform === 'win32' && (errno === ERROR_ACCESS || errno === ERROR_NOT_SUPPORTED)) return COULD_NOT_OPEN_WINDOWS;
  if (errno === ERROR_ACCESS) return 'Could not open the terminal on the cable. This machine refused access to the USB device.';
  return `Could not open the terminal on the cable (${description}).`;
}
