import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { NetText } from '../internal/NetText.js';

const run = promisify(execFile);

const ENUM_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Enum';
const SERIALCOMM_KEY = 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM';

/**
 * One serial device the operating system may assign a COM port. `name` is the
 * port assigned right now. `deviceSerial` is the USB serial Plug and Play
 * remembers, and {@link selection} is what the till stores.
 */
export class SerialPortChoice {
  /** Device Manager text when Windows has it, otherwise the name. */
  readonly label: string;

  /**
   * @param name The COM port assigned at this moment, such as `COM3` or `/dev/ttyACM0`.
   * @param deviceSerial USB serial from the Plug and Play instance. Empty when the device
   *        has no serial and the COM port follows the USB socket instead.
   */
  constructor(
    readonly name: string,
    label: string,
    readonly deviceSerial: string = '',
  ) {
    this.label = NetText.isBlank(label) ? name : label;
  }

  /** Stable identity to save: the device serial when it has one, otherwise the COM name. */
  selection(): string {
    return this.deviceSerial !== '' ? this.deviceSerial : this.name;
  }

  toJSON(): { name: string; label: string; deviceSerial: string; selection: string } {
    return { name: this.name, label: this.label, deviceSerial: this.deviceSerial, selection: this.selection() };
  }
}

/** The ports to show for one terminal, and the row to select. `ports` is only what is plugged in on this call. */
export class ConnectedPorts {
  /** @param selected The {@link SerialPortChoice.selection} to store on the terminal. */
  constructor(
    readonly ports: SerialPortChoice[],
    readonly selected: string,
  ) {}
}

/**
 * The COM port to open for a saved cable, and the identity to store so the
 * next sale follows the device when Windows assigns a different COM number.
 */
export class SerialPortBinding {
  /**
   * @param port COM port to open now. Empty when that device is unplugged.
   * @param remember USB serial when the device has one, otherwise the saved COM name.
   */
  constructor(
    readonly port: string,
    readonly remember: string,
  ) {}
}

/**
 * COM ports this computer can open. Windows labels come from Device Manager,
 * so "MediaTek USB VCOM (Android) (COM8)" can be told apart from the other
 * USB serial devices. The macOS call-in twin is hidden, and COM numbers are
 * ordered numerically.
 *
 * Every method that looks at the machine takes an optional `ports` list, so a
 * till (or a test) can pass a list it already has.
 */
export class SerialPorts {
  /**
   * Ports for the terminal form. `saved` is the identity already stored.
   * `terminalSerial` wins when it equals a plugged-in USB serial, so the row
   * follows that terminal.
   *
   * @param ports Null: what is plugged in now.
   */
  static async listFor(saved: string, terminalSerial: string, ports: SerialPortChoice[] | null = null): Promise<ConnectedPorts> {
    const listed = (ports ?? await SerialPorts.list()).filter((port) => port instanceof SerialPortChoice);

    const selected = NetText.trim(saved);
    const serial = NetText.trim(terminalSerial);
    let byTerminal: SerialPortChoice | null = null;
    let bySaved: SerialPortChoice | null = null;
    for (const port of listed) {
      if (serial !== '' && port.deviceSerial !== '' && same(port.deviceSerial, serial)) byTerminal = port;
      if (selected !== '' && (same(port.selection(), selected) || same(port.name, selected) || same(port.deviceSerial, selected))) {
        bySaved = port;
      }
    }

    const match = byTerminal ?? bySaved;
    return new ConnectedPorts(listed, match !== null ? match.selection() : SerialPorts.preferred(listed, serial));
  }

  /**
   * The COM port a sale opens for `saved`, and what to store afterwards.
   *
   * @param ports Null: what is plugged in now.
   */
  static async portFor(saved: string, ports: SerialPortChoice[] | null = null): Promise<SerialPortBinding> {
    const known = ports ?? await SerialPorts.list();
    const key = NetText.trim(saved);
    const live = await SerialPorts.resolve(key, known);
    if (live === '') return new SerialPortBinding('', key);
    if (!SerialPorts.isDirectPort(key)) return new SerialPortBinding(live, key);
    for (const port of known) {
      if (port instanceof SerialPortChoice && same(port.name, live) && port.deviceSerial !== '') {
        return new SerialPortBinding(live, port.deviceSerial);
      }
    }
    return new SerialPortBinding(live, key);
  }

  /**
   * Serial devices plugged in right now. Asked of the operating system on
   * every call. A COM port remembered from an earlier plug is not included.
   */
  static async list(): Promise<SerialPortChoice[]> {
    const live = new Map<string, string>();
    for (const raw of await SerialPorts.presentNames()) {
      const name = NetText.trim(raw);
      if (name !== '') live.set(name.toLowerCase(), name);
    }

    const described = await SerialPorts.described();
    if (described.length === 0) {
      return SerialPorts.present([...live.values()].map((name) => new SerialPortChoice(name, name)));
    }

    const matched: SerialPortChoice[] = [];
    const describedNames = new Set<string>();
    for (const port of described) {
      if (port.name === '') continue;
      describedNames.add(port.name.toLowerCase());
      if (live.has(port.name.toLowerCase())) matched.push(port);
    }
    for (const [lower, name] of live) {
      if (!describedNames.has(lower)) matched.push(new SerialPortChoice(name, name));
    }
    return SerialPorts.present(matched);
  }

  /** The port names the operating system lists right now, without labels. Empty when they cannot be read. */
  static async presentNames(): Promise<string[]> {
    if (process.platform === 'win32') {
      const names: string[] = [];
      for (const line of await registryLines([SERIALCOMM_KEY])) {
        const m = /^\s+\S.*\s+REG_SZ\s+(\S+)\s*$/.exec(line);
        if (m !== null) names.push(m[1]!);
      }
      return names;
    }
    if (process.platform === 'darwin') {
      return deviceEntries().filter((name) => name.startsWith('tty.') || name.startsWith('cu.')).map((name) => '/dev/' + name);
    }
    // Linux: a tty backed by a device, as /sys reports it.
    const names = sysTtyEntries().map((name) => '/dev/' + name);
    if (names.length !== 0) return names;
    return deviceEntries().filter((name) => /^tty(ACM|USB)/.test(name)).map((name) => '/dev/' + name);
  }

  /**
   * The device to offer first. A terminal serial that equals a USB serial
   * wins. Otherwise the Android virtual COM ("MediaTek USB VCOM"), then the
   * first name in list order. The result is a {@link SerialPortChoice.selection},
   * so a later sale can find the device after Windows moves its COM port.
   */
  static preferred(ports: SerialPortChoice[], terminalSerial = ''): string {
    if (ports.length === 0) return '';
    const wanted = NetText.trim(terminalSerial);
    if (wanted !== '') {
      for (const port of ports) {
        if (port.deviceSerial !== '' && same(port.deviceSerial, wanted)) return port.selection();
      }
    }
    for (const port of ports) {
      if (isVirtualCom(port.label) || isVirtualCom(port.name)) return port.selection();
    }
    return ports[0]!.selection();
  }

  /**
   * The COM port to open for a saved cable identity. A device serial is
   * looked up again, so a terminal that moved to another USB socket is opened
   * on the COM port Windows assigned this time. A saved COM name is opened as
   * that name until the till has learned the device serial. An unplugged
   * device serial returns empty: a stale COM number may now belong to a
   * different device.
   *
   * @param ports Null: what is plugged in now.
   */
  static async resolve(saved: string, ports: SerialPortChoice[] | null = null): Promise<string> {
    const key = NetText.trim(saved);
    if (key === '') return '';
    const known = ports ?? await SerialPorts.list();
    for (const port of known) {
      if (port instanceof SerialPortChoice && port.deviceSerial !== '' && same(port.deviceSerial, key)) return port.name;
    }
    if (!SerialPorts.isDirectPort(key)) return '';
    for (const port of known) {
      if (port instanceof SerialPortChoice && same(port.name, key)) return port.name;
    }
    return key;
  }

  /** The USB serial of the device that currently owns this COM port, or empty. */
  static async deviceSerialFor(portName: string): Promise<string> {
    const name = NetText.trim(portName);
    if (name === '') return '';
    for (const port of await SerialPorts.list()) {
      if (same(port.name, name)) return port.deviceSerial;
    }
    return '';
  }

  /** A COM name or a device path. A USB serial is neither. */
  static isDirectPort(value: string): boolean {
    const key = NetText.trim(value);
    if (key === '') return false;
    return key.startsWith('/dev/') || comNumber(key) >= 0;
  }

  /**
   * Drops blank names and ports that are never a terminal, hides the macOS
   * `/dev/tty.*` twin of a `/dev/cu.*` port, and orders COM ports by number.
   *
   * @internal
   */
  static present(ports: Iterable<SerialPortChoice | null>): SerialPortChoice[] {
    const noise = ['bluetooth-incoming-port', 'debug-console', 'wlan-debug'];
    const seen: SerialPortChoice[] = [];
    const names = new Set<string>();
    for (const port of ports) {
      if (port === null) continue;
      const name = NetText.trim(port.name);
      if (name === '' || noise.some((word) => name.toLowerCase().includes(word))) continue;
      seen.push(new SerialPortChoice(name, port.label, port.deviceSerial));
      names.add(name);
    }
    return seen
      .filter((port) => !(port.name.startsWith('/dev/tty.') && names.has('/dev/cu.' + port.name.slice('/dev/tty.'.length))))
      .sort((left, right) => compare(left.name, right.name));
  }

  /**
   * Windows only: every COM port Plug and Play has a `PortName` for, with its
   * Device Manager label and the USB serial of the device instance.
   *
   * The COM number is not chosen by the MediaTek driver. Plug and Play stores
   * `PortName` on the device instance, and that instance is the USB serial
   * when the device has one. The same device in another USB socket, or a COM
   * number that is already taken, gets a different `PortName`.
   */
  private static async described(): Promise<SerialPortChoice[]> {
    if (process.platform !== 'win32') return [];
    const found = new Map<string, SerialPortChoice>();
    let key: string | null = null;
    for (const line of await registryLines([ENUM_KEY, '/s', '/v', 'PortName'])) {
      if (line.startsWith('HKEY_')) {
        key = line;
        continue;
      }
      const m = /^\s+PortName\s+REG_SZ\s+(.+?)\s*$/.exec(line);
      if (key === null || m === null) continue;
      const name = m[1]!.trim();
      if (comNumber(name) < 0 || !key.toLowerCase().endsWith('\\device parameters')) continue;
      const owner = key.slice(0, -'\\Device Parameters'.length);
      const marker = owner.toLowerCase().indexOf('\\enum\\');
      let serial = '';
      if (marker !== -1) {
        for (const segment of owner.slice(marker + '\\Enum\\'.length).split('\\')) {
          if (looksLikeSerial(segment)) serial = segment;
        }
      }
      const friendly = await friendlyName(owner);
      const shown = friendly === '' ? name : stripCom(friendly, name);
      const identity = serial !== '' ? 'device ' + serial : 'this USB socket';
      keep(found, name, `${name} · ${shown} · ${identity}`, serial);
    }
    return [...found.values()];
  }
}

async function friendlyName(key: string): Promise<string> {
  for (const line of await registryLines([key, '/v', 'FriendlyName'])) {
    const m = /^\s+FriendlyName\s+REG_SZ\s+(.+?)\s*$/.exec(line);
    if (m !== null) return m[1]!.trim();
  }
  return '';
}

function keep(found: Map<string, SerialPortChoice>, name: string, label: string, serial: string): void {
  const lower = name.toLowerCase();
  const existing = found.get(lower);
  if (existing === undefined) {
    found.set(lower, new SerialPortChoice(name, label, serial));
    return;
  }
  const keepSerial = existing.deviceSerial !== '' ? existing.deviceSerial : serial;
  const keepLabel = isVirtualCom(label) || !isVirtualCom(existing.label) ? label : existing.label;
  found.set(lower, new SerialPortChoice(name, keepLabel, keepSerial));
}

function isVirtualCom(text: string): boolean {
  const lower = text.toLowerCase();
  return lower.includes('vcom') || lower.includes('mediatek');
}

function looksLikeSerial(instanceId: string): boolean {
  if (instanceId.length < 4 || instanceId.includes('&') || instanceId.includes(' ')) return false;
  return comNumber(instanceId) < 0;
}

function stripCom(friendly: string, port: string): string {
  const suffix = ` (${port})`;
  return friendly.toLowerCase().endsWith(suffix.toLowerCase()) ? friendly.slice(0, -suffix.length).trim() : friendly;
}

function compare(left: string, right: string): number {
  const leftCom = comNumber(left);
  const rightCom = comNumber(right);
  if (leftCom >= 0 && rightCom >= 0) return leftCom - rightCom;
  if (leftCom >= 0) return -1;
  if (rightCom >= 0) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The number in `COMn`, or -1. */
function comNumber(name: string): number {
  if (name.length < 4 || name.slice(0, 3).toLowerCase() !== 'com') return -1;
  // int.TryParse: white space and a sign around the digits are accepted.
  const m = /^[\t\n\v\f\r ]*([+-]?)0*([0-9]{1,10})[\t\n\v\f\r ]*$/.exec(name.slice(3));
  if (m === null) return -1;
  const value = Number(m[2]);
  if (value > 2147483647) return -1;
  return m[1] === '-' && value !== 0 ? -1 : value;
}

function same(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

function deviceEntries(): string[] {
  try {
    return readdirSync('/dev').sort();
  } catch {
    return [];
  }
}

function sysTtyEntries(): string[] {
  try {
    return readdirSync('/sys/class/tty').filter((name) => existsSync(`/sys/class/tty/${name}/device`)).sort();
  } catch {
    return [];
  }
}

/**
 * Runs `reg query` and returns its output lines. Empty when the key is missing
 * or `reg` cannot run: a port list is never worth failing a sale over.
 */
async function registryLines(args: string[]): Promise<string[]> {
  let output: Buffer;
  try {
    ({ stdout: output } = await run('reg', ['query', ...args], { encoding: 'buffer', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 30_000 }));
  } catch {
    return [];
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(output);
  } catch {
    // reg.exe writes in the console code page; keep only what is plain ASCII.
    text = output.toString('latin1').replace(/[\x80-\xFF]/g, '?');
  }
  return text.split(/\r\n|\n|\r/);
}
