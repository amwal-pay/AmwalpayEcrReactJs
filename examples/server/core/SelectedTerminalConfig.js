import { EcrConfig, EcrSessions, LanLink, SerialPorts, UsbCableLink, WebServiceLink } from '@amwalpay/ecr-js';
import { EcrMode } from './EcrMode.js';

/**
 * What the SDK plan makes of a registered terminal, before anyone pays.
 * Transport rules live in `EcrSessions.plan()`; this maps the stored record to
 * a link and supplies the key for its mode.
 */
export class SelectedTerminalConfig {
  #issues;

  constructor(terminal, plan, issues) {
    this.terminal = terminal;
    this.plan = plan;
    this.#issues = issues;
  }

  static async resolve(terminal, environment, secureHashKey, stateDirectory = null) {
    const issues = [];
    if (!terminal.mode().isSupportedInExample()) issues.push(`${terminal.mode().label()} is not supported in this sample`);
    let cablePort = '';
    if (terminal.mode().isUsbCable()) {
      cablePort = (await SerialPorts.portFor(terminal.comPort)).port;
      if (terminal.comPort.trim() === '') issues.push('Choose the USB device this cable uses');
      else if (cablePort === '') issues.push(`Plug in device ${terminal.comPort.trim()}. Windows assigns its COM port from that serial, and the number can change.`);
    }
    const trimmed = String(secureHashKey).trim();
    const config = new EcrConfig({
      secureHashKey: EcrConfig.isValidSecureHashKey(trimmed) ? trimmed : '',
      merchantId: terminal.merchantId,
      terminalId: terminal.terminalId,
      environment,
      port: portOrDefault(terminal.port),
      stateDirectory,
    });
    const plan = EcrSessions.plan(toLink(terminal, cablePort), config, trimmed);
    return new SelectedTerminalConfig(terminal, plan, [...plan.issues(), ...issues]);
  }

  mode() {
    return this.terminal.mode();
  }

  modeLabel() {
    return this.mode().label();
  }

  ecrConfig() {
    return this.plan.config;
  }

  issues() {
    return [...this.#issues];
  }

  usesWebService() {
    return this.plan.usesWebService();
  }

  usesLan() {
    return this.plan.usesLan();
  }

  isSupported() {
    return this.mode().isSupportedInExample();
  }

  isReady() {
    return this.isSupported() && this.#issues.length === 0;
  }

  hashKeyLabel() {
    return this.plan.signingKeyLabel();
  }

  hashKeyConfigured() {
    return this.plan.signingKeyConfigured();
  }

  connectionSummary() {
    return this.plan.connectionSummary();
  }

  /** "TCP Wi-Fi" / "HTTPS Web Service...", as the config card shows it. */
  transportLabel() {
    if (this.usesWebService()) return 'HTTPS Web Service (JSON HMAC)';
    if (this.usesLan() && this.isSupported()) return 'TCP Wi-Fi (sorted key=value HMAC)';
    return this.mode().label();
  }
}

function toLink(terminal, cablePort) {
  switch (terminal.mode()) {
    case EcrMode.WebService: return new WebServiceLink(terminal.merchantId, terminal.terminalId);
    case EcrMode.UsbCable: return new UsbCableLink(cablePort);
    case EcrMode.Wifi: return new LanLink(terminal.ipAddress, portOrDefault(terminal.port));
    default: return new LanLink(terminal.ipAddress, EcrConfig.DEFAULT_PORT);
  }
}

function portOrDefault(port) {
  return port >= 1 && port <= 65535 ? port : EcrConfig.DEFAULT_PORT;
}
