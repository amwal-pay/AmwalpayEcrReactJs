import { EcrMode } from './EcrMode.js';

/**
 * A registered POS terminal. The serial number is the unique identifier: the
 * transaction screen stores only the serial and looks connection details up
 * from here, so a terminal that moves to a new IP needs no change elsewhere.
 * Holds addresses only, never a key.
 *
 * `comPort` is the USB cable identity: the device serial when the system
 * reported one, otherwise the COM name last chosen. Empty for every other mode.
 * The COM number itself is assigned by Plug and Play and is resolved again when
 * a sale starts.
 */
export class Terminal {
  constructor({ serialNumber = '', name = '', ecrMode = 2, ipAddress = '', port = 0, terminalId = '', merchantId = '', comPort = '' } = {}) {
    this.serialNumber = serialNumber;
    this.name = name;
    this.ecrMode = ecrMode;
    this.ipAddress = ipAddress;
    this.port = port;
    this.terminalId = terminalId;
    this.merchantId = merchantId;
    this.comPort = comPort;
    Object.freeze(this);
  }

  withComPort(comPort) {
    return new Terminal({ ...this.toJSON(), comPort });
  }

  mode() {
    return EcrMode.fromValue(this.ecrMode) ?? EcrMode.DEFAULT;
  }

  modeLabel() {
    return this.mode().label();
  }

  /** Label used in the terminal dropdown on the transaction screen. */
  displayName() {
    return `${this.name} (${this.serialNumber})`;
  }

  /**
   * One-line connection summary for the terminals list.
   *
   * @param {string} livePort USB cable: the COM port the saved device has right now, empty when unplugged.
   */
  connectionSummary(livePort = '') {
    switch (this.mode()) {
      case EcrMode.WebService: {
        const parts = [];
        if (this.merchantId !== '') parts.push('Merchant ' + this.merchantId);
        if (this.terminalId !== '') parts.push('Terminal ' + this.terminalId);
        return parts.length === 0 ? 'Web Service' : parts.join(' · ');
      }
      case EcrMode.Bluetooth:
        return 'Bluetooth';
      case EcrMode.UsbCable:
        // The COM number is assigned by the system and can change. Show the
        // port it has now, and the device serial the till is following.
        if (this.comPort === '') return 'USB cable';
        if (livePort === '') return this.comPort;
        return livePort.toLowerCase() === this.comPort.toLowerCase() ? livePort : `${livePort} · ${this.comPort}`;
      default:
        if (this.ipAddress !== '' && this.port > 0) return `${this.ipAddress}:${this.port}`;
        return this.ipAddress !== '' ? this.ipAddress : this.mode().label();
    }
  }

  /** The stored shape, camelCase like the Windows samples' terminals.json. */
  toJSON() {
    return {
      serialNumber: this.serialNumber,
      name: this.name,
      ecrMode: this.ecrMode,
      ipAddress: this.ipAddress,
      port: this.port,
      terminalId: this.terminalId,
      merchantId: this.merchantId,
      comPort: this.comPort,
    };
  }

  static fromJSON(data) {
    const text = (key) => {
      const value = data[key];
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
    };
    const int = (value, fallback) => {
      const n = Number.parseInt(String(value ?? ''), 10);
      return Number.isNaN(n) ? fallback : n;
    };
    return new Terminal({
      serialNumber: text('serialNumber'),
      name: text('name'),
      ecrMode: int(data.ecrMode, EcrMode.DEFAULT.value),
      ipAddress: text('ipAddress'),
      port: int(data.port, 0),
      terminalId: text('terminalId'),
      merchantId: text('merchantId'),
      comPort: text('comPort'),
    });
  }
}
