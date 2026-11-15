import { EcrConfig } from '../EcrConfig.js';

/**
 * How this till reaches a POS terminal: {@link LanLink} (Wi-Fi),
 * {@link UsbCableLink} (a USB cable, as a serial port) or {@link WebServiceLink}
 * (the Amwal Hub over HTTPS).
 *
 * The app supplies addressing and backend IDs; the SDK owns protocol choice,
 * signing and transport.
 */
export abstract class EcrLink {}

/**
 * Wi-Fi: TCP to the IP address and port the terminal shows on its idle
 * screen. The till and the terminal must be on the same network.
 */
export class LanLink extends EcrLink {
  constructor(
    readonly host: string,
    readonly port: number = EcrConfig.DEFAULT_PORT,
  ) {
    super();
  }
}

/**
 * A USB cable straight from this till to the terminal.
 *
 * `comPort` is the virtual serial port the operating system assigned to that
 * cable, such as `COM8` ("MediaTek USB VCOM (Android)") or `/dev/ttyACM0`. The
 * line is 115200 8N1. Empty means the operator has not chosen a port yet. The
 * signing key is the Wi-Fi key.
 */
export class UsbCableLink extends EcrLink {
  constructor(readonly comPort: string = '') {
    super();
  }
}

/**
 * ECR Web Service: HTTPS to the Amwal Hub, which relays to the terminal
 * configured for Web Service mode (`ecrMode: 4`). The Hub address comes from
 * {@link EcrConfig.environment}.
 */
export class WebServiceLink extends EcrLink {
  /**
   * @param merchantId Numeric backend merchant ID.
   * @param terminalId Numeric backend terminal ID.
   */
  constructor(
    readonly merchantId: string,
    readonly terminalId: string,
  ) {
    super();
  }
}
