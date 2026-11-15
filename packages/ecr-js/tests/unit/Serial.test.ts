import { describe, expect, it } from 'vitest';
import { EcrIOException } from '../../src/channel/EcrChannel.js';
import { EcrFrames } from '../../src/channel/EcrFrames.js';
import { SerialEcrChannel } from '../../src/channel/SerialEcrChannel.js';
import { EcrConfig, type EcrConfigOptions } from '../../src/EcrConfig.js';
import type { EcrOpenedSession } from '../../src/EcrOpenedSession.js';
import { EcrSessions } from '../../src/EcrSessions.js';
import { InvalidArgumentException, LogicException } from '../../src/exception/errors.js';
import { ConnectionLost, Malformed, Timeout, Unreachable } from '../../src/failure/Failure.js';
import { SecureHash } from '../../src/internal/SecureHash.js';
import { LanLink, UsbCableLink } from '../../src/link/EcrLink.js';
import { Approved, Failed, Settled } from '../../src/result/results.js';
import type { SerialLine } from '../../src/serial/SerialLines.js';
import { SerialPortChoice, SerialPorts } from '../../src/serial/SerialPorts.js';
import { FakeSerialLine } from '../support/FakeSerialLine.js';
import { TestKeys, useTempState } from '../support/keys.js';
import { Wire } from '../support/wire.js';

/**
 * The USB cable: which COM port a terminal is on (ported from the Windows
 * SDK's SerialEcrChannelTests), and the same framed, signed exchange as Wi-Fi
 * over a scripted serial line.
 */
const stateDir = useTempState();

function as<T>(value: unknown, type: abstract new (...args: never[]) => T): T {
  expect(value).toBeInstanceOf(type);
  return value as T;
}

const bodyOf = (written: Buffer): string => written.subarray(EcrFrames.HEADER_BYTES).toString('utf8');

function cable(line: SerialLine, changes: EcrConfigOptions = {}): EcrOpenedSession {
  const plan = EcrSessions.plan(new UsbCableLink('COM8'), TestKeys.lan(stateDir(), { autoInquireOnFailure: false, ...changes }));
  return EcrSessions.open('TW1', plan, { usbChannel: () => new SerialEcrChannel('COM8', async () => line) });
}

describe('finding the port', () => {
  it('reads a write that fails as an unknown outcome, not nothing sent', async () => {
    const line: SerialLine = {
      async write(): Promise<void> {
        throw new EcrIOException('The terminal did not take the request on COM8');
      },
      async read(): Promise<Uint8Array> {
        return Buffer.alloc(0);
      },
      async close(): Promise<void> {},
    };
    const channel = new SerialEcrChannel('COM8', async () => line, async () => ['COM8']);
    const plan = EcrSessions.plan(new UsbCableLink('COM8'), new EcrConfig({ secureHashKey: TestKeys.WIFI, stateDirectory: stateDir(), autoInquireOnFailure: false }));

    const result = as(await EcrSessions.open('TW1', plan, { usbChannel: () => channel }).sale('1.000', 'ORDER-1'), Failed);

    expect(result.failure).toBeInstanceOf(ConnectionLost);
  });

  it('orders COM ports and offers the Android virtual port first in the picker', () => {
    const ports = SerialPorts.present([
      new SerialPortChoice('COM7', 'Intel(R) Active Management Technology - SOL (COM7)'),
      new SerialPortChoice('COM8', 'MediaTek USB VCOM (Android) (COM8)'),
      new SerialPortChoice('COM5', 'USB Serial Device (COM5)'),
      new SerialPortChoice('COM6', 'USB Serial Device (COM6)'),
      new SerialPortChoice('', ''),
      new SerialPortChoice('/dev/tty.T6', '/dev/tty.T6'),
      new SerialPortChoice('/dev/cu.T6', '/dev/cu.T6'),
      new SerialPortChoice('Bluetooth-Incoming-Port', 'Bluetooth-Incoming-Port'),
      new SerialPortChoice('wlan-debug', 'wlan-debug'),
    ]);

    expect(ports.map((p) => p.name)).toEqual(['COM5', 'COM6', 'COM7', 'COM8', '/dev/cu.T6']);
    expect(SerialPorts.preferred(ports)).toBe('COM8');
    expect(SerialPorts.present([new SerialPortChoice('COM10', ''), new SerialPortChoice('COM9', '')])[1]!.name).toBe('COM10');
  });

  it('opens the COM port Windows assigned now for a saved device serial', async () => {
    const ports = SerialPorts.present([
      new SerialPortChoice('COM3', 'MediaTek USB VCOM (Android) (COM3)', 'HF4349L000053'),
      new SerialPortChoice('COM8', 'USB Serial Device (COM8)', 'OTHER'),
      new SerialPortChoice('COM5', 'USB Serial Device (COM5)'),
    ]);

    const com3 = ports.find((p) => p.name === 'COM3')!;
    expect(com3.selection()).toBe('HF4349L000053');
    expect(SerialPorts.preferred(ports, 'hf4349l000053')).toBe('HF4349L000053');
    expect(await SerialPorts.resolve('HF4349L000053', ports)).toBe('COM3');
    expect(await SerialPorts.resolve('COM8', ports)).toBe('COM8');
    expect(await SerialPorts.resolve('not-plugged-in', ports)).toBe('');
    expect(await SerialPorts.resolve('COM9', ports)).toBe('COM9');
  });

  it('lists the devices plugged in now as the terminal list', async () => {
    const ports = [
      new SerialPortChoice('COM3', 'MediaTek USB VCOM (Android) (COM3)', 'HF4349L000053'),
      new SerialPortChoice('COM8', 'USB Serial Device (COM8)', 'OTHER'),
    ];

    const listed = await SerialPorts.listFor('HF4349L000053', 'HF4349L000053', ports);
    expect(listed.selected).toBe('HF4349L000053');
    expect(listed.ports).toHaveLength(2);

    const missing = await SerialPorts.listFor('ewrewrwer', '', ports);
    expect(missing.selected).toBe('HF4349L000053');
    expect(missing.ports).toHaveLength(2);
    expect(missing.ports.map((p) => p.name)).not.toContain('ewrewrwer');

    const typed = await SerialPorts.listFor('COM8', 'HF4349L000053', ports);
    expect(typed.selected).toBe('HF4349L000053');

    expect((await SerialPorts.listFor('', '', [])).selected).toBe('');
  });

  it('opens the COM port for the saved device on a sale', async () => {
    const ports = [
      new SerialPortChoice('COM3', 'MediaTek USB VCOM (Android) (COM3)', 'HF4349L000053'),
      new SerialPortChoice('COM8', 'USB Serial Device (COM8)', 'OTHER'),
    ];

    const learned = await SerialPorts.portFor('COM3', ports);
    expect(learned.port).toBe('COM3');
    expect(learned.remember).toBe('HF4349L000053');

    const followed = await SerialPorts.portFor('HF4349L000053', ports);
    expect(followed.port).toBe('COM3');
    expect(followed.remember).toBe('HF4349L000053');

    const gone = await SerialPorts.portFor('ewrewrwer', ports);
    expect(gone.port).toBe('');
    expect(gone.remember).toBe('ewrewrwer');
  });

  it('treats COM names and device paths as direct ports and a USB serial as not', () => {
    expect(SerialPorts.isDirectPort('COM8')).toBe(true);
    expect(SerialPorts.isDirectPort(' com12 ')).toBe(true);
    expect(SerialPorts.isDirectPort('/dev/ttyACM0')).toBe(true);
    expect(SerialPorts.isDirectPort('HF4349L000053')).toBe(false);
    expect(SerialPorts.isDirectPort('COMX')).toBe(false);
    expect(SerialPorts.isDirectPort('')).toBe(false);
    expect(new SerialPortChoice('COM8', ' ').label).toBe('COM8');
  });

  it('never throws listing this machine', async () => {
    for (const port of await SerialPorts.list()) {
      expect(port.name).not.toBe('');
    }
    expect(Array.isArray(await SerialPorts.presentNames())).toBe(true);
  });
});

describe('plan and session', () => {
  it('names the COM port on a USB plan and expects the Wi-Fi key', () => {
    const plan = EcrSessions.plan(new UsbCableLink('COM8'), TestKeys.lan(stateDir()));

    expect(plan.isReady()).toBe(true);
    expect(plan.connectionSummary()).toBe('COM8');
    expect(plan.usesUsbCable()).toBe(true);
    expect(plan.usesLan()).toBe(false);
    expect(plan.signingKeyLabel()).toBe(SecureHash.KEY_LABEL);

    const unchosen = EcrSessions.plan(new UsbCableLink(), TestKeys.unsigned(stateDir()));
    expect(unchosen.connectionSummary()).toBe('USB cable');
    expect(unchosen.issues()).toEqual(['Wi-Fi/CABLE secure hash key is not configured']);
  });

  it('needs a channel factory for a cable session, which then behaves as Wi-Fi', async () => {
    const plan = EcrSessions.plan(new UsbCableLink('COM8'), TestKeys.lan(stateDir()));

    const open = (): unknown => EcrSessions.open('TW1', plan);
    expect(open, 'a cable session without a channel must not open').toThrow(LogicException);
    expect(open).toThrow('USB cable sessions require a channel factory');

    const session = EcrSessions.open('TW1', plan, { usbChannel: () => new SerialEcrChannel('COM8') });
    expect(session.usesLocalTerminal()).toBe(true);
    expect(session.supportsReceipt()).toBe(true);
    expect(session.supportsSettlement()).toBe(true);
    expect(await session.checkReachability()).toBeNull();
    expect(session.terminalKey()).toBe('cable|com8|0');

    expect(() => EcrSessions.usbCableTerminal('TW1', EcrSessions.plan(new LanLink('h'), TestKeys.lan(stateDir())), new SerialEcrChannel('COM8')))
      .toThrow(InvalidArgumentException);
  });
});

describe('the exchange', () => {
  it('sends a signed sale down the cable and does not believe a leftover answer', async () => {
    const leftover = EcrFrames.wrap(Wire.signed(Wire.approval('0123456789abcdef0123456789abcdef', 'OLD-1'), TestKeys.WIFI));
    const line = new FakeSerialLine((written) => {
      const answer = EcrFrames.wrap(Wire.signed(Wire.approval(Wire.nonceOf(bodyOf(written)), 'ORD-1'), TestKeys.WIFI));
      // An answer to an earlier request arrives first, then this one's.
      return Buffer.concat([leftover, answer]);
    }, Buffer.from('\x00\x05junk', 'latin1'));
    const session = cable(line);

    const result = as(await session.sale('1.234', 'ORD-1'), Approved);

    expect(result.merchantReference).toBe('ORD-1');
    expect(line.writes).toBe(1);
    expect(line.closed, 'the port is closed after every exchange').toBe(true);
    const request = Wire.obj(bodyOf(line.written));
    expect(EcrFrames.bodyLength(line.written)).toBe(line.written.length - EcrFrames.HEADER_BYTES);
    expect(request.str('messageType')).toBe('SALE');
    expect(request.str('amount')).toBe('000000001234');
    expect(request.str('secureHash')).not.toBe('');
  });

  it('settles down the cable too', async () => {
    const line = new FakeSerialLine((written) => EcrFrames.wrap(Wire.signed(
      Wire.obj('{"success":true,"responseCode":"00","data":{"settlementStatus":"SETTLED","batchId":"9","netAmount":"000000001000"}}')
        .set('nonce', Wire.nonceOf(bodyOf(written))),
      TestKeys.WIFI,
    )));

    const settled = as(await cable(line).settlement(), Settled);

    expect(settled.netAmount).toBe('1.000');
  });

  it('reads no answer in time as a timeout with an unknown outcome', async () => {
    const line = new FakeSerialLine(() => Buffer.alloc(0));

    const result = as(await cable(line, { responseTimeout: 0.2 }).sale('1', 'ORD-2'), Failed);

    expect(result.failure).toBeInstanceOf(Timeout);
    expect(result.failure.outcomeUnknown()).toBe(true);
    expect(line.closed).toBe(true);
  });

  it('reads an empty frame as malformed and a lost port after the write as connection lost', async () => {
    const empty = as(await cable(new FakeSerialLine(() => Buffer.from([0, 0]))).sale('1', 'ORD-3'), Failed);
    expect(empty.failure).toBeInstanceOf(Malformed);

    const unplugged = as(await cable(new FakeSerialLine(() => EcrFrames.closed('response')), { guardFinancialOperations: false }).sale('1', 'ORD-4'), Failed);
    expect(unplugged.failure).toBeInstanceOf(ConnectionLost);
    expect(unplugged.failure.outcomeUnknown(), 'the request was written: the payment may have run').toBe(true);
  });

  it('reads a port that will not open as unreachable, with nothing sent', async () => {
    const channel = new SerialEcrChannel('COM8', FakeSerialLine.failingOpen("The port 'COM8' does not exist."));
    const plan = EcrSessions.plan(new UsbCableLink('COM8'), TestKeys.lan(stateDir(), { autoInquireOnFailure: false }));

    const result = as(await EcrSessions.open('TW1', plan, { usbChannel: () => channel }).sale('1', 'ORD-5'), Failed);

    expect(result.failure).toBeInstanceOf(Unreachable);
    expect(result.failure.outcomeUnknown()).toBe(false);
    expect(result.failure.message).toContain("The port 'COM8' does not exist.");
  });

  it('reads a port that fails before the write as unreachable, not lost', async () => {
    const line: SerialLine = {
      async write(): Promise<void> {
        throw new LogicException('must not be reached');
      },
      async read(): Promise<Uint8Array> {
        throw EcrFrames.closed('response');
      },
      async close(): Promise<void> {},
    };

    const result = as(await cable(line).sale('1', 'ORD-6'), Failed);

    expect(result.failure).toBeInstanceOf(Unreachable);
  });

  it('opens nothing without a port and the probe says why', async () => {
    let opened = false;
    const none = new SerialEcrChannel(' ', async (): Promise<SerialLine> => {
      opened = true;
      throw new LogicException('must not open');
    });

    expect(none.endpoint()).toBe('USB cable');
    expect(none.port()).toBe(0);
    expect(String(await none.probe(3))).toContain('has not assigned a COM port');
    const thrown: unknown = await none.exchange('{}', 1).catch((error: unknown) => error);
    expect(thrown, 'no port, no exchange').toBeInstanceOf(EcrIOException);
    expect((thrown as EcrIOException).message).toContain('has not assigned a COM port');
    expect(opened).toBe(false);

    const listed = new SerialEcrChannel('COM8', null, async () => ['COM3', 'com8']);
    expect(await listed.probe(3)).toBeNull();
    expect(listed.host()).toBe('COM8');

    const unlisted = new SerialEcrChannel('COM8', null, async () => ['COM3']);
    if (process.platform === 'win32') {
      expect(await unlisted.probe(3)).toBe('Windows is not listing COM8. Plug the terminal in. The COM number follows the device serial and can change.');
    } else {
      expect(await unlisted.probe(3)).toBeNull();
    }
  });
});
