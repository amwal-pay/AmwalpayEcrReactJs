import { NodeUsbAccessoryBus } from '../usb/NodeUsbAccessoryBus.js';
import type { UsbAccessoryBus, UsbPipe, UsbPlug } from '../usb/UsbAccessoryBus.js';
import { AnswerFrames, nonceOf } from './CableFrames.js';
import { EcrChannelTimeout, EcrIOException, type EcrChannel } from './EcrChannel.js';
import { EcrFrames } from './EcrFrames.js';

const AOA_VENDOR = 0x18d1;
const AOA_PRODUCTS = [0x2d00, 0x2d01, 0x2d04, 0x2d05];
const GET_PROTOCOL = 51;
const SEND_STRING = 52;
const START = 53;
const PROTOCOL_TIMEOUT_MS = 500;
const CONTROL_TIMEOUT_MS = 2000;
const WRITE_TIMEOUT_MS = 3000;
const RECONNECT_ATTEMPTS = 30;
const RECONNECT_INTERVAL_MS = 500;
const READ_SIZE = 16384;
const PRESENCE_CHECK_MS = 1000;

/** Must match `usb_accessory_filter.xml` in the POS app, or Android hands the cable to nobody. */
const IDENTITY = [
  'AmwalPay',
  'EcrBridge',
  'ECR requests over the cable',
  '1.0',
  'https://amwal-pay.com',
  '0000000000000001',
];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Reaches the terminal down a USB cable with Android Open Accessory, with no IP
 * and no COM port anywhere: the alternate host path to {@link SerialEcrChannel},
 * for a terminal that speaks accessory mode.
 *
 * This till is the USB host and the terminal is the accessory. Ask the terminal
 * what protocol it speaks, say who is calling, then tell it to switch. It drops
 * off the bus and comes back under Google's ids with one bulk pipe each way, and
 * those two pipes are the whole link.
 *
 * Bytes only. Signing, checking the answer and deciding what a response code
 * means stay in {@link EcrTerminal}, the same as Wi-Fi. Needs the optional `usb`
 * package; on Windows the device must have the WinUSB driver Amwal provides.
 */
export class UsbAccessoryEcrChannel implements EcrChannel {
  private readonly bus: UsbAccessoryBus;

  /** @param bus Default: {@link NodeUsbAccessoryBus}. */
  constructor(bus: UsbAccessoryBus | null = null) {
    this.bus = bus ?? new NodeUsbAccessoryBus();
  }

  endpoint(): string {
    return 'USB cable';
  }

  host(): string {
    return this.endpoint();
  }

  port(): number {
    return 0;
  }

  async probe(_timeout: number): Promise<string | null> {
    const unavailable = await this.bus.unavailable();
    if (unavailable !== null && unavailable !== '') return unavailable;
    try {
      return await this.findProblem();
    } catch (error) {
      if (error instanceof EcrIOException) return error.message;
      throw error;
    }
  }

  async exchange(body: string, timeout: number): Promise<Buffer> {
    const unavailable = await this.bus.unavailable();
    if (unavailable !== null && unavailable !== '') throw new EcrIOException(unavailable);
    // Framed first: a request too large for a frame is a local error.
    const packet = EcrFrames.wrap(body);
    const pipe = await this.openAccessory();
    try {
      await pipe.discardStale();
      const written = await pipe.bulkWrite(packet, WRITE_TIMEOUT_MS);
      if (written < packet.length) {
        // Some of it may have gone out. "Closed the connection" makes this an
        // unknown outcome: never report it as "nothing was sent".
        throw new EcrIOException(`The terminal closed the connection after ${Math.max(0, written)} of ${packet.length} bytes`);
      }
      return await this.readFrame(pipe, timeout, nonceOf(body));
    } finally {
      await pipe.close();
    }
  }

  private async findProblem(): Promise<string | null> {
    const plugs = await this.bus.list();
    if (orderedAccessories(plugs).length !== 0) return null;
    let openProblem: string | null = null;
    let opened = false;
    for (const plug of plugs) {
      if (isAccessory(plug)) continue;
      try {
        if (await this.speaksAccessory(plug)) return null;
        opened = true;
      } catch (error) {
        if (!(error instanceof EcrIOException)) throw error;
        openProblem ??= error.message;
      }
    }
    if (plugs.length === 0) return this.bus.nothingPluggedIn();
    if (!opened && openProblem !== null) return openProblem;
    return 'A USB device is connected but it is not a terminal in accessory mode.';
  }

  private async readFrame(pipe: UsbPipe, timeout: number, expectedNonce: string): Promise<Buffer> {
    const frames = new AnswerFrames(expectedNonce);
    const deadline = performance.now() + timeout * 1000;
    let nextPresenceCheck = performance.now() + PRESENCE_CHECK_MS;

    for (;;) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new EcrChannelTimeout('the terminal did not answer in time');
      const chunk = await pipe.bulkRead(READ_SIZE, Math.ceil(Math.min(remaining, PRESENCE_CHECK_MS)));
      if (chunk === null) {
        if (performance.now() >= nextPresenceCheck) {
          nextPresenceCheck = performance.now() + PRESENCE_CHECK_MS;
          if (!pipe.stillPresent() || orderedAccessories(await this.listAfterWrite()).length === 0) {
            throw new EcrIOException(
              'The terminal closed the connection: it left accessory mode and nothing on the cable is listening. Check that its ECR mode is still USB cable.',
            );
          }
        }
        // A pipe that fails at once must not spin until the next presence check.
        await sleep(1);
        continue;
      }
      if (chunk.length === 0) continue;
      const answer = frames.push(chunk);
      if (answer !== null) return answer;
    }
  }

  /**
   * The bus could not be listed while waiting for an answer: the request is out,
   * so that is a lost connection, not a terminal that was never reached.
   */
  private async listAfterWrite(): Promise<UsbPlug[]> {
    try {
      return await this.bus.list();
    } catch (error) {
      if (!(error instanceof EcrIOException)) throw error;
      throw new EcrIOException('The terminal closed the connection: ' + error.message);
    }
  }

  /**
   * Opens the accessory pipes. Windows can list the composite parent and each
   * interface separately; the accessory is interface 0, and a parent that is
   * not WinUSB is skipped.
   */
  private async openAccessory(): Promise<UsbPipe> {
    let last: EcrIOException | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const opened = await this.tryCandidates(orderedAccessories(await this.bus.list()));
        if (opened !== null) return opened;
        break;
      } catch (error) {
        if (!(error instanceof EcrIOException)) throw error;
        last = error;
        await sleep(RECONNECT_INTERVAL_MS);
      }
    }

    await this.switchIntoAccessoryMode();
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const opened = await this.tryCandidates(orderedAccessories(await this.bus.list()));
        if (opened !== null) return opened;
      } catch (error) {
        if (!(error instanceof EcrIOException)) throw error;
        last = error;
      }
      await sleep(RECONNECT_INTERVAL_MS);
    }

    throw last ?? new EcrIOException('The terminal did not come back in accessory mode. Check the cable and that the POS app is on USB cable mode.');
  }

  private async tryCandidates(candidates: UsbPlug[]): Promise<UsbPipe | null> {
    let last: EcrIOException | null = null;
    for (const plug of candidates) {
      try {
        return await this.bus.open(plug);
      } catch (error) {
        if (!(error instanceof EcrIOException)) throw error;
        last = error;
      }
    }
    if (last !== null) throw last;
    return null;
  }

  private async switchIntoAccessoryMode(): Promise<void> {
    let openProblem: string | null = null;
    let opened = false;
    for (const plug of await this.bus.list()) {
      if (isAccessory(plug)) continue;
      let started: boolean;
      try {
        started = await this.startAccessory(plug);
      } catch (error) {
        if (!(error instanceof EcrIOException)) throw error;
        openProblem ??= error.message;
        continue;
      }
      opened = true;
      if (!started) continue;
      for (let attempt = 0; attempt < RECONNECT_ATTEMPTS; attempt++) {
        await sleep(RECONNECT_INTERVAL_MS);
        if (orderedAccessories(await this.bus.list()).length !== 0) return;
      }
    }
    if (!opened && openProblem !== null) throw new EcrIOException(openProblem);
  }

  /** Whether this device answers the accessory protocol request. */
  private async speaksAccessory(plug: UsbPlug): Promise<boolean> {
    const pipe = await this.bus.open(plug);
    try {
      return (await protocolVersion(pipe)) >= 1;
    } finally {
      await pipe.close();
    }
  }

  /** Tells a device that speaks accessory mode to switch. False when it does not. */
  private async startAccessory(plug: UsbPlug): Promise<boolean> {
    const pipe = await this.bus.open(plug);
    try {
      if ((await protocolVersion(pipe)) < 1) return false;
      for (const [index, text] of IDENTITY.entries()) {
        await pipe.controlOut(0x40, SEND_STRING, 0, index, Buffer.from(text + '\0', 'utf8'), CONTROL_TIMEOUT_MS);
      }
      await pipe.controlOut(0x40, START, 0, 0, Buffer.alloc(0), CONTROL_TIMEOUT_MS);
      return true;
    } finally {
      await pipe.close();
    }
  }
}

async function protocolVersion(pipe: UsbPipe): Promise<number> {
  const version = await pipe.controlIn(0xc0, GET_PROTOCOL, 0, 0, 2, PROTOCOL_TIMEOUT_MS);
  if (version === null || version.length < 2) return 0;
  return version[0]! | (version[1]! << 8);
}

function isAccessory(plug: UsbPlug): boolean {
  return plug.vendorId === AOA_VENDOR && AOA_PRODUCTS.includes(plug.productId);
}

/** Accessory interfaces first (MI_00), then the composite parent, then any other interface. */
function orderedAccessories(plugs: UsbPlug[]): UsbPlug[] {
  return plugs.filter(isAccessory).sort((a, b) => accessoryRank(a.id) - accessoryRank(b.id));
}

function accessoryRank(id: string): number {
  const path = id.toLowerCase();
  if (path.includes('mi_00')) return 0;
  return path.includes('mi_') ? 2 : 1;
}
