import { afterEach, describe, expect, it, vi } from 'vitest';
import { EcrChannelTimeout, EcrIOException } from '../../src/channel/EcrChannel.js';
import { UsbAccessoryEcrChannel } from '../../src/channel/UsbAccessoryEcrChannel.js';
import { EcrConfig } from '../../src/EcrConfig.js';
import { EcrSessions } from '../../src/EcrSessions.js';
import { ConnectionLost, Unreachable } from '../../src/failure/Failure.js';
import { UsbCableLink } from '../../src/link/EcrLink.js';
import { type EcrResult, Failed } from '../../src/result/results.js';
import { NodeUsbAccessoryBus } from '../../src/usb/NodeUsbAccessoryBus.js';
import { type UsbAccessoryBus, type UsbPipe, UsbPlug } from '../../src/usb/UsbAccessoryBus.js';
import { TestKeys, useTempState } from '../support/keys.js';

/** The accessory handshake and framing, ported from the Windows SDK's UsbAccessoryEcrChannelTests, over a scripted bus. */
const stateDir = useTempState();

afterEach(() => {
  vi.useRealTimers();
});

function as<T>(value: unknown, type: abstract new (...args: never[]) => T): T {
  expect(value).toBeInstanceOf(type);
  return value as T;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Two-byte big-endian length, then the JSON. */
function frame(json: string): Buffer {
  const body = Buffer.from(json, 'utf8');
  const header = Buffer.alloc(2);
  header.writeUInt16BE(body.length, 0);
  return Buffer.concat([header, body]);
}

const bytes = (text: string): Buffer => Buffer.from(text, 'latin1');

class ScriptedBus implements UsbAccessoryBus {
  plugs: UsbPlug[] = [];
  opened: string[] = [];
  identity: string[] = [];
  /** null: answer whatever nonce was sent */
  answers: Buffer[] | null = null;
  written: Buffer = Buffer.alloc(0);
  openPipes = 0;
  speaks = true;
  writeFails = false;
  leavesAfterWrite = false;
  openFails: string | null = null;
  unavailableReason: string | null = null;

  async unavailable(): Promise<string | null> {
    return this.unavailableReason;
  }

  nothingPluggedIn(): string {
    return 'Nothing is plugged in. Connect the terminal with a USB cable.';
  }

  async list(): Promise<UsbPlug[]> {
    return this.plugs;
  }

  async open(plug: UsbPlug): Promise<UsbPipe> {
    if (this.openFails !== null) throw new EcrIOException(this.openFails);
    this.opened.push(plug.id);
    this.openPipes++;
    return new ScriptedPipe(this);
  }
}

class ScriptedPipe implements UsbPipe {
  private closed = false;

  constructor(private readonly bus: ScriptedBus) {}

  stillPresent(): boolean {
    return true;
  }

  async controlIn(_requestType: number, request: number): Promise<Uint8Array | null> {
    return request === 51 && this.bus.speaks ? Buffer.from([0x01, 0x00]) : null;
  }

  async controlOut(_requestType: number, request: number, _value: number, index: number, data: Uint8Array): Promise<number> {
    if (request === 52) {
      this.bus.identity[index] = Buffer.from(data).toString('utf8').replace(/\0+$/, '');
    } else if (request === 53) {
      this.bus.plugs = [new UsbPlug('aoa', 0x18d1, 0x2d00)];
    }
    return data.length;
  }

  async bulkRead(_maxBytes: number, timeoutMs: number): Promise<Uint8Array | null> {
    if (this.bus.answers === null) {
      if (this.bus.written.length === 0) return null;
      const json = this.bus.written.subarray(2).toString('utf8');
      this.bus.answers = [];
      return frame(json.slice(0, -1) + ',"ok":true}');
    }
    if (this.bus.written.length === 0 || this.bus.answers.length === 0) {
      await delay(Math.min(timeoutMs, 5));
      return null;
    }
    return this.bus.answers.shift()!;
  }

  async bulkWrite(data: Uint8Array): Promise<number> {
    if (this.bus.writeFails) return -1;
    this.bus.written = Buffer.concat([this.bus.written, data]);
    if (this.bus.leavesAfterWrite) this.bus.plugs = [];
    return data.length;
  }

  async discardStale(): Promise<void> {}

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.bus.openPipes--;
    }
  }
}

function aoaBus(): ScriptedBus {
  const bus = new ScriptedBus();
  bus.plugs.push(new UsbPlug('aoa', 0x18d1, 0x2d00));
  return bus;
}

function sale(bus: ScriptedBus): Promise<EcrResult> {
  const plan = EcrSessions.plan(new UsbCableLink(), new EcrConfig({ secureHashKey: TestKeys.WIFI, stateDirectory: stateDir(), autoInquireOnFailure: false, responseTimeout: 1.2 }));
  return EcrSessions.open('SER', plan, { usbChannel: () => new UsbAccessoryEcrChannel(bus) }).sale('1.000', 'ORDER-1');
}

describe('UsbAccessoryEcrChannel', () => {
  it('finds an accessory already on the bus reachable', async () => {
    expect(await new UsbAccessoryEcrChannel(aoaBus()).probe(1)).toBeNull();
  });

  it('says what is wrong on a probe', async () => {
    const nothing = new ScriptedBus();
    expect(await new UsbAccessoryEcrChannel(nothing).probe(1)).toBe('Nothing is plugged in. Connect the terminal with a USB cable.');

    const mouse = new ScriptedBus();
    mouse.speaks = false;
    mouse.plugs.push(new UsbPlug('mouse', 0x046d, 0xc077));
    expect(await new UsbAccessoryEcrChannel(mouse).probe(1)).toBe('A USB device is connected but it is not a terminal in accessory mode.');

    const locked = new ScriptedBus();
    locked.openFails = 'refused';
    locked.plugs.push(new UsbPlug('phone', 0x1234, 0x0001));
    expect(await new UsbAccessoryEcrChannel(locked).probe(1)).toBe('refused');

    const noFfi = new ScriptedBus();
    noFfi.unavailableReason = 'needs FFI';
    expect(await new UsbAccessoryEcrChannel(noFfi).probe(1)).toBe('needs FFI');
  });

  it('switches the terminal on a sale, then reads the matching answer', async () => {
    const bus = new ScriptedBus();
    bus.plugs.push(new UsbPlug('phone', 0x1234, 0x0001));

    const body = await new UsbAccessoryEcrChannel(bus).exchange('{"nonce":"abc"}', 2);

    expect(body.toString('utf8')).toBe('{"nonce":"abc","ok":true}');
    expect(bus.opened).toContain('phone');
    expect(bus.opened).toContain('aoa');
    expect(bus.identity).toEqual(['AmwalPay', 'EcrBridge', 'ECR requests over the cable', '1.0', 'https://amwal-pay.com', '0000000000000001']);
    expect(bus.written.equals(frame('{"nonce":"abc"}'))).toBe(true);
    expect(bus.written.subarray(0, 2).readUInt16BE(0)).toBe(15);
    expect(bus.openPipes, 'every pipe is closed again').toBe(0);
  });

  it('skips a stale answer until the nonce matches', async () => {
    const bus = aoaBus();
    bus.answers = [Buffer.concat([frame('{"nonce":"old"}'), frame('{"nonce":"mine","ok":true}')])];

    const body = await new UsbAccessoryEcrChannel(bus).exchange('{"nonce":"mine"}', 2);

    expect(body.toString('utf8')).toBe('{"nonce":"mine","ok":true}');
  });

  it('puts a frame split across reads back together', async () => {
    const bus = aoaBus();
    const whole = frame('{"nonce":"n","ok":true}');
    bus.answers = [whole.subarray(0, 1), whole.subarray(1, 6), whole.subarray(6)];

    const body = await new UsbAccessoryEcrChannel(bus).exchange('{"nonce":"n"}', 2);

    expect(body.toString('utf8')).toBe('{"nonce":"n","ok":true}');
  });

  it('opens the accessory interface before the composite parent', async () => {
    const bus = new ScriptedBus();
    bus.plugs.push(
      new UsbPlug('usb#vid_18d1&pid_2d01&mi_01', 0x18d1, 0x2d01),
      new UsbPlug('usb#vid_18d1&pid_2d01', 0x18d1, 0x2d01),
      new UsbPlug('usb#vid_18d1&pid_2d01&mi_00', 0x18d1, 0x2d01),
    );
    bus.answers = [frame('{"nonce":"n"}')];

    await new UsbAccessoryEcrChannel(bus).exchange('{"nonce":"n"}', 2);

    expect(bus.opened[0]).toBe('usb#vid_18d1&pid_2d01&mi_00');
  });

  it('reads no answer as a timeout', async () => {
    const bus = aoaBus();
    bus.answers = [];

    await expect(new UsbAccessoryEcrChannel(bus).exchange('{"nonce":"n"}', 0.05)).rejects.toBeInstanceOf(EcrChannelTimeout);
  });

  it('reads a terminal that leaves after the write as an unknown outcome', async () => {
    const bus = aoaBus();
    bus.answers = [];
    bus.leavesAfterWrite = true;

    const result = as(await sale(bus), Failed);

    expect(result.failure, 'the terminal may have acted on it').toBeInstanceOf(ConnectionLost);
    expect(result.failure.outcomeUnknown()).toBe(true);
  });

  it('reads a write that does not go through as an unknown outcome', async () => {
    const bus = aoaBus();
    bus.writeFails = true;

    const result = as(await sale(bus), Failed);

    expect(result.failure).toBeInstanceOf(ConnectionLost);
  });

  it('means nothing was sent when the terminal cannot be opened', async () => {
    const bus = aoaBus();
    bus.openFails = 'Could not open the terminal on the cable.';

    // 4 + 10 reconnect waits of 500 ms: only setTimeout is faked, and the
    // scripted bus resolves on microtasks, so nothing else needs real time.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const outcome: Promise<unknown> = new UsbAccessoryEcrChannel(bus).exchange('{"nonce":"n"}', 0.1).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(7000);
    const thrown = as(await outcome, EcrIOException);

    expect(thrown.message).toBe('Could not open the terminal on the cable.');
    expect(bus.written.length).toBe(0);
  });

  it('reports unavailable before anything is sent', async () => {
    const bus = new ScriptedBus();
    bus.unavailableReason = 'needs FFI';

    const result = as(await sale(bus), Failed);

    expect(result.failure).toBeInstanceOf(Unreachable);
    expect(result.failure.message).toContain('needs FFI');
  });

  it('serves a cable session from an accessory channel', () => {
    const plan = EcrSessions.plan(new UsbCableLink(), new EcrConfig({ secureHashKey: TestKeys.WIFI, stateDirectory: stateDir() }));
    const session = EcrSessions.open('SER', plan, { usbChannel: () => new UsbAccessoryEcrChannel(new ScriptedBus()) });

    expect(session.supportsSettlement()).toBe(true);
    expect(plan.connectionSummary()).toBe('USB cable');
  });

  it('reads configuration descriptors', () => {
    const configHeader = '\x09\x02\x20\x00\x02\x01\x00\x80\x32';
    const adb = '\x09\x04\x00\x00\x02\xFF\x42\x01\x00';
    const ethernet = '\x09\x04\x00\x00\x02\xFF\x06\x00\x00';
    expect(NodeUsbAccessoryBus.hasAdbInterface(bytes(configHeader + adb))).toBe(true);
    expect(NodeUsbAccessoryBus.hasAdbInterface(bytes(configHeader + ethernet)), 'USB ethernet must not be asked to switch').toBe(false);
    expect(NodeUsbAccessoryBus.hasAdbInterface(bytes('\x01'))).toBe(false);

    const interrupt = '\x07\x05\x83\x03\x40\x00\x01';
    const input = '\x07\x05\x84\x02\x00\x02\x00';
    const output = '\x07\x05\x02\x02\x00\x02\x00';
    const otherInterface = '\x09\x04\x01\x00\x02\xFF\x42\x01\x00\x07\x05\x85\x02\x00\x02\x00';
    expect(NodeUsbAccessoryBus.bulkEndpoints(bytes(configHeader + adb + interrupt + input + output + otherInterface))).toEqual([0x84, 0x02]);
    expect(NodeUsbAccessoryBus.bulkEndpoints(bytes('')), 'the usual pair when the device does not say').toEqual([0x81, 0x01]);
  });
});
