# Amwal ECR SDK for JavaScript and React

`@amwalpay/ecr-js` drives an Amwal POS terminal from a Node.js till: sale, void, refund, inquiry,
e-receipt, close receipt and settlement. **Wi-Fi** and **USB cable** use the terminal's ECR port.
**Web Service** uses HTTPS to the Amwal Hub. Card data stays on the terminal. `@amwalpay/ecr-react` gives
the till's page hooks and components that talk to your server.

| Package | Runs in | What it does |
|---|---|---|
| [`@amwalpay/ecr-js`](packages/ecr-js) | Node.js (the till's server) | The SDK: protocol, signing, results, payment-safety rules. |
| [`@amwalpay/ecr-react`](packages/ecr-react) | The browser (React 18+) | Hooks and components for the till's screens, talking to your server. |

The SDK runs on the server because a browser cannot open a TCP socket to a terminal, and because the
signing keys must never reach a browser.

It is a port of `amwalpay/ecr-php` 1.0.0-rc.1 and has the same protocol, signing, result semantics and
payment-safety rules as the Windows SDK `AmwalPay.Ecr` (.NET,
<https://github.com/amwal-pay/AmwalpayEcrWindows>), and passes the same known-answer vectors.
JavaScript-specific differences (async calls, options objects, the lock file, optional USB packages)
are listed in [docs/parity.md](docs/parity.md).

Version **1.0.0-rc.1**: SIT release candidate. See [docs/release.md](docs/release.md) before using it
in production. Open one session, call the operation, then read the result.

| | |
|---|---|
| Integration guide | [docs/integration-guide.md](docs/integration-guide.md) |
| API reference | [docs/api-reference.md](docs/api-reference.md) |
| React package | [packages/ecr-react/README.md](packages/ecr-react/README.md) |
| Troubleshooting | [docs/troubleshooting.md](docs/troubleshooting.md) |
| Supported versions | [docs/compatibility.md](docs/compatibility.md) |
| Wire protocol | [docs/protocol.md](docs/protocol.md) |
| Parity with the Windows and PHP SDKs | [docs/parity.md](docs/parity.md) |
| Runnable example | [examples/README.md](examples/README.md) |
| Release and rollback | [docs/release.md](docs/release.md) |

## Install

- Node.js 18.18 or later. The packages are ESM only.
- USB cable also needs the optional `serialport` package on the server, or `usb` version 2 for the
  accessory channel (see [USB cable](#usb-cable-implementation)).
- Web Service is HTTPS. Node ships its own CA roots; behind a private CA or a TLS-inspecting proxy, set
  `EcrConfig` `caBundlePath` or `NODE_EXTRA_CA_CERTS`.

```powershell
npm install --save-exact @amwalpay/ecr-js@1.0.0-rc.1
npm install --save-exact @amwalpay/ecr-react@1.0.0-rc.1   # for a React front end
```

Pin the exact version. Until the packages are published, install the built artifacts; see
[Install from the artifact](docs/integration-guide.md#install-from-the-artifact).

## Open a session

<a id="ecropenedsession"></a>

Open one session for the terminal and keep it; every sale, void, refund, inquiry, e-receipt, close
receipt and settlement can use it.

### Wi-Fi implementation

Each terminal shows its IP address and port on its idle screen. Use them to connect from the till.
The till and the terminal must be on the same Wi-Fi.

```ts
import { EcrConfig, EcrSessions, LanLink } from '@amwalpay/ecr-js';

const plan = EcrSessions.plan(
  new LanLink('192.168.1.50'),                  // port defaults to 9100
  new EcrConfig({ secureHashKey: wifiKey, stateDirectory: 'C:\\ProgramData\\MyTill\\ecr' }),
);
if (!plan.isReady()) {
  throw new Error(plan.issues().join('; '));
}

const session = EcrSessions.open('SN-WIFI-0001', plan);
```

### Web Service implementation

```ts
import { EcrEnvironment, WebServiceLink } from '@amwalpay/ecr-js';

const plan = EcrSessions.plan(
  new WebServiceLink('10001', '20002'),         // merchant ID, terminal ID
  new EcrConfig({
    secureHashKey: webServiceKey,
    environment: EcrEnvironment.UAT,            // SIT is the default; PROD for live
  }),
);

const session = EcrSessions.open('SN-WS-0001', plan);
```

Hub addresses stay inside the SDK. `EcrEnvironment.fromName()` reads `SIT`, `UAT` and `PROD`, ignoring
case. Any other name reads as `SIT`.

### USB cable implementation

There is no IP address. The terminal profile is USB cable, and the signing key is the Wi-Fi key.
Windows shows the cable as a COM port, "MediaTek USB VCOM (Android)", at 115200 baud, 8 data bits, no
parity, 1 stop bit. The bytes are the same framed messages as Wi-Fi.

You need a driver installed on the system for the cable to work. Amwal provides it.

The COM number can change the next time the cable is plugged in. Store `SerialPortChoice.selection()`
(the USB serial when the device has one) and open `(await SerialPorts.portFor(saved)).port` for the
sale. `SerialPorts.list()` returns only the devices plugged in on that call. A COM port remembered from
an earlier plug is not in the list.

```ts
import { SerialEcrChannel, SerialPorts, UsbCableLink } from '@amwalpay/ecr-js';

const listed = await SerialPorts.listFor(storedCable, '');
// listed.ports is what is plugged in now. listed.selected is what to store.

const open = await SerialPorts.portFor(listed.selected);
if (open.port === '') {
  throw new Error('Plug the terminal in. Windows assigns the COM port from the USB serial.');
}

const plan = EcrSessions.plan(new UsbCableLink(open.port), new EcrConfig({ secureHashKey: wifiKey }));
if (!plan.isReady()) {
  throw new Error(plan.issues().join('; '));
}

const session = EcrSessions.open('SN-CABLE-0001', plan, {
  usbChannel: () => new SerialEcrChannel(open.port),
});
```

`open()` requires `usbChannel` for a cable plan. `SerialEcrChannel` opens that COM port for the sale
and leaves it closed between calls. A cable session uses the same sale, void, refund, inquiry,
e-receipt, close receipt and settlement calls as Wi-Fi.

The port is driven through the optional `serialport` package, because Node has no serial API: run
`npm install serialport` on the server (version 12 on Node 18). Without it the sale fails with
`Unreachable` and nothing is sent. Linux (`/dev/ttyACM0`) and macOS (`/dev/cu.usbmodem…`) use the same
package.

A terminal that speaks Android Open Accessory can use `UsbAccessoryEcrChannel` instead, with no COM
port: `new UsbCableLink()` and `usbChannel: () => new UsbAccessoryEcrChannel()`, with `npm install
usb@2`. See the [integration guide](docs/integration-guide.md#6-usb-cable-open-a-session). Neither
cable path has been run against a real terminal yet.

## Operations

Amounts are major units: a string (`'1.234'`), a number or a `bigint`, rounded like the Windows SDK's
`decimal`. `merchantReference` names this attempt. Save it before the call. Leave it blank and the
SDK generates one and returns it on the result. Every operation returns a promise.

### Sale

The cardholder presents the card on the terminal.

```ts
const reference = 'ORDER-1001-1';           // or EcrSessions.newMerchantReference()
await save(reference);

const result = await session.sale('1.234', reference);
```

Read `result` as in [Read the result](#read-the-result).

### Void

Cancels an earlier transaction for its full amount. No card. The first argument is the receipt number
(STAN). `originalTerminalId` names another terminal when the original was not taken on this one. Web
Service ignores it and uses the terminal in the plan. The void has its own merchant reference.

```ts
const result = await session.void(stan, {
  originalTerminalId: '',
  merchantReference: 'ORDER-1001-V1',
});
```

### Refund

Returns some or all of an earlier transaction. The cardholder presents the card. The third argument is
the original day, `yyyyMMdd`.

```ts
const result = await session.refund('1.000', stan, '20261019', {
  originalTerminalId: '',
  merchantReference: 'ORDER-1001-R1',
});
```

### Inquiry by receipt number

Reads a transaction. No card, no money. Safe to repeat.

```ts
const inquiry = await session.inquire(stan, '20261019');
```

### Inquiry by merchant reference

Reads the attempt you named `originalReference`. Use this when the sale, void or refund never
answered: you still have the reference you sent, and you do not yet have a receipt number.
`transactionDate` is optional. On Wi-Fi and USB, `originalTerminalId` names another terminal.

```ts
const inquiry = await session.inquireByReference('ORDER-1001-1');
```

### E-receipt

Wi-Fi and USB. Returns a URL for a QR code. Safe to repeat. `ReceiptReady` carries `url`.
`ReceiptUnavailable` means there is no receipt to show. `ReceiptFailed` means the exchange failed;
repeat the call.

```ts
const receipt = await session.receipt(stan, '20261019');

if (receipt instanceof ReceiptReady) {
  showQr(receipt.url);
}
```

On Web Service the same call resolves to `ReceiptUnavailable`. `session.supportsReceipt()` is false
there.

### Close receipt

<a id="close-receipt"></a>

Asks the terminal to leave the receipt screen and return to idle. Call it from the till's Close
receipt action when the cashier is finished. Sale, void, refund and dismissing a dialog do not send
it. Safe to repeat: `ReceiptClosed` means the terminal is idle, whether a receipt was up or not.

```ts
const closed = await session.closeReceipt({
  merchantReference: '',
  originalMerchantReference: 'ORDER-1001-1',
});
```

`originalMerchantReference` is the sale, void or refund you are dismissing. Web Service requires it.
Wi-Fi and USB ignore it.

| Call | Sale's reference |
|---|---|
| `EcrOpenedSession.closeReceipt({ merchantReference, originalMerchantReference })` | The `originalMerchantReference` option |
| `EcrWebServiceTerminal.closeReceipt(originalMerchantReference, merchantReference)` | First argument |
| `EcrTerminal.closeReceipt(merchantReference)` | None. Wi-Fi and USB only. |

```ts
if (closed instanceof CloseReceiptRefused) {
  show(closed.reason);              // firmware has no CLOSE_RECEIPT; leave the receipt up
} else if (closed instanceof CloseReceiptFailed) {
  show(closed.failure.message);     // nothing changed; the call can be repeated
}
```

### Settlement

<a id="settlement"></a>

Closes the current batch and prints the settlement receipt. Wi-Fi and USB cable send a `SETTLEMENT`
message on the same session as a sale. Web Service posts `/Ecr/settle` with the identity body (no
`messageType`). Confirm with the cashier first: the close starts as soon as the request arrives. The
terminal must be idle. Uses the full response timeout, because a close can wait on pending reversals.
Safe to repeat when the answer is lost: a batch that closed answers `NothingToSettle` the next time,
and one that did not settles on the retry. `supportsSettlement()` is true for every transport.

```ts
import { NothingToSettle, NotSettled, Settled, SettlementFailed } from '@amwalpay/ecr-js';

const settlement = await session.settlement();

if (settlement instanceof Settled) {
  show(settlement.batchId, settlement.netAmount, settlement.totals);
} else if (settlement instanceof NothingToSettle) {
  show(settlement.message);
} else if (settlement instanceof NotSettled) {
  show(settlement.reason);
} else if (settlement instanceof SettlementFailed) {
  show(settlement.failure.message);   // the batch may or may not have closed
}
```

Amounts in `Settled` are major units. `totals` always has `SALE`, `REFUND`, `VOID`, `PRE_AUTH` and
`CAPTURE`, with a zero row where the terminal omitted one. `closeReceipt()` puts the terminal's
settlement summary away; it is the same call as after a sale.

### Reachability

Wi-Fi and USB, before a sale. Proves the port or cable answers. It does not prove the terminal is
idle.

```ts
const probe = await session.probeReachability();
if (probe !== null && !probe.reachable) {
  show(probe.error);
}
```

`probeTimeout` is 3 seconds. Web Service resolves `probeReachability()` to `null`, so a sale is not
held for a Hub probe.

Check reachability is a separate Web Service call, `POST /Ecr/CheckReachability`, with the same
identity body as settle. Call it from its own action. It uses `probeTimeout`.

```ts
const check = await session.checkReachability();
```

## Read the result

<a id="handle-the-result"></a>

`sale()`, `void()` and `refund()` resolve to an `EcrResult`.

```ts
import { Approved, Declined, Failed } from '@amwalpay/ecr-js';

if (result instanceof Approved) {
  await record(result.merchantReference, result.amount, result.rrn, result.authCode);
  if (result.partialApproval) {
    await collectBalance(result.requestedAmount, result.amount);
  }
} else if (result instanceof Declined) {
  show(result.reason);
} else if (result instanceof Failed && result.settled()) {
  await apply(result.recovered.transaction);        // Wi-Fi/USB asked the terminal by itself
} else if (result instanceof Failed && result.failure.outcomeUnknown()) {
  await markUnresolved(result.merchantReference);   // inquire by reference; never resend
} else {
  show(result.failure.message);                     // nothing was sent
}
```

| Result | Meaning |
|---|---|
| `Approved` | Money moved. `amount` is what was taken or returned. `responseCode` is `00` on a plain approval. `maskedPan` is masked. |
| `Approved` with `partialApproval` | The issuer authorised less than you asked. `requestedAmount` is what you asked. Collect the difference before you hand over the goods. |
| `Declined` | The terminal answered and refused. `reason` is the text to show. `nextStep` is `None`. |
| `Failed` and `Unreachable` | Nothing was sent. Wi-Fi and USB only. |
| `Failed` and `failure.outcomeUnknown()` | The request went out and the answer did not settle it: timeout, connection lost, malformed answer, or a signature that does not match. The payment may have completed. |
| `Failed.settled()` | Wi-Fi or USB already inquired. `recovered` is `Found`. Record that transaction. |
| `InvalidRequestException` | The call was rejected before anything was sent. A merchant reference longer than 32 characters, or one that contains a space, `&` or `=`, rejects here. |

An answer whose `nextStep` is `INQUIRE_BY_MERCHANT_REFERENCE` arrives as `Failed` (`Timeout` or
`ConnectionLost`). That includes a Web Service timeout, a lost HTTP call, an empty or unreadable body,
and an HTTP 5xx with nothing readable. `outcomeUnknown()` is false only for `Unreachable` (and, with
the guard on, `Busy` and `Unresolved`).

### Inquiry

| Result | Meaning |
|---|---|
| `Found` | `transaction` is the record. `status` is the outcome (`Approved`, `Declined`, `Voided`, or other text from the backend). Compare it ignoring case. |
| `NotFound` | This lookup returned no record. `reason` is the backend's text when it sent any. |
| `InquiryFailed` | The lookup itself failed. Repeat the inquiry. An inquiry does not move money. |

On `Found`, `transaction.stan` is the receipt number. `canVoid` and `canRefund` say whether the
terminal would accept that operation now. When `partialApproval` is set, `amount` is what was asked
and `authorizedAmount` is what was charged.

## Important notes

### Resolve an unknown outcome

<a id="resolve-an-unknown-outcome"></a>

`outcomeUnknown()` means the payment may have completed. Inquire by the merchant reference of that
attempt. Charge the order again only after `transaction.status` is `Declined`, or after the terminal
confirms the attempt did not complete.

1. Save the reference before `sale()`, `void()` or `refund()`.
2. On Wi-Fi and USB, read `Failed.recovered` first. With `autoInquireOnFailure` left on (the
   default), the SDK has already called `inquireByReference()` once. `Found` settles the attempt.
   `NotFound`, `InquiryFailed` or `null` leaves it unknown. Web Service sets `recovered` to `null`.
3. Call `inquireByReference()` with the saved reference.
4. Read `Found.transaction.status`, ignoring case.
   - `Approved`: the attempt completed. On a void or refund, the void or refund completed.
   - `Declined`: it did not. A new attempt needs a new reference.
   - Any other value, including `Voided` and `Reversed`: leave the order unresolved.
5. `NotFound` after a lost answer means this lookup returned no record. The same answer follows a
   terminal reset, or a record that has aged out. Confirm on the terminal, or with Amwal, before you
   take payment again.
6. `InquiryFailed` means the lookup failed. Inquire again.
7. On startup, inquire every attempt still marked unresolved (`await session.reconcile()` does this
   when the guard is on).

`Unreachable` means the connection was never made. There is no attempt to look up.

### Merchant reference

32 characters maximum, with space, `&` and `=` excluded. The SDK trims the value. Use one reference
per attempt; an order number plus an attempt suffix fits. A void and a refund each get a new
reference.

### Receipt number

`Approved` does not carry it. Read `transaction.stan` from an inquiry by merchant reference, or read
the printed receipt. The SDK sends the number padded to 6 digits. Pass that receipt's day as
`yyyyMMdd` to refund, inquiry by receipt number and e-receipt. A receipt number is unique on one
terminal for one day.

### Amounts and currency

`currencyCode` defaults to `'512'` and `minorUnitDigits` to `3` (OMR). Another currency needs both.
`minorUnitDigits` accepts 0 to 4. The SDK rounds half away from zero to that many places, then sends
minor units.

### Timeouts

| Transport | Wait |
|---|---|
| Wi-Fi | `connectTimeout` 10 s, then `responseTimeout` 120 s. A lost answer can add one more response wait for the automatic inquiry. |
| USB | The till waits 120 seconds for the answer, the same as Wi-Fi. |
| Web Service through `plan()` | A `responseTimeout` of 120 s becomes `EcrConfig.WEB_SERVICE_RESPONSE_TIMEOUT` (130 s). Any other value is kept. The HTTP deadline is `connectTimeout` + `responseTimeout`: 140 s with the defaults. |

`new EcrWebServiceTerminal(...)` skips the 130 s raise. Set
`responseTimeout: EcrConfig.WEB_SERVICE_RESPONSE_TIMEOUT` on that config.

The default wait covers card present and PIN. Node holds the wait as a promise inside the server
process, so keep the payment off the HTTP request: start it, answer `202`, and let the page poll (see
[the integration guide](docs/integration-guide.md#14-timeouts-and-long-waits-in-a-nodejs-server)). A
request that already reached the terminal can still complete.

### Keys

Even-length hex, at least 16 characters. Building an `EcrConfig` with an invalid key throws
`InvalidArgumentException`. Pass operator-typed text as `rawSecureHashKey` to `plan()` and the same
problem is listed in `issues()`.

`open()` requires a key. `new EcrTerminal(...)` and `new EcrWebServiceTerminal(...)` with an empty key
send unsigned requests and skip the answer check.

Wi-Fi and USB sign the field `secureHash`. Web Service signs `secureHashValue`. The two secrets are
issued separately. `plan.signingKeyLabel()` names the one this plan expects.

### Logging

```ts
const logger = EcrLogger.from((line) => console.log(line));   // or EcrLogger.adapt(pinoLogger)
const session = EcrSessions.open(serial, plan, { logger });
```

Logging is off until you pass a logger. `EcrLogger.none()` discards every line. Each line is the
request or the response: masked PAN, amount and reference. Card numbers, PIN, CVV and tokens are
masked again on every line. An error thrown by the sink escapes the call.

### Payment safety in Node.js (opt-in)

A till can run several requests and processes at once. With
`new EcrConfig({ guardFinancialOperations: true })` the SDK enforces, across all Node processes on the
machine: one sale, void or refund per terminal at a time (`Busy`), each merchant reference used once
(`DuplicateMerchantReferenceException`), and no new money movement while an outcome is unknown
(`Unresolved`, until `reconcile()` or `markResolved()` settles it). Point `stateDirectory` at a
durable, private folder. See
[the integration guide](docs/integration-guide.md#12-the-financial-guard).

## When you build the message yourself

`EcrTransactionType` is `Sale`, `Void`, `Refund`, `Inquiry`, `Receipt`, `CloseReceipt`, `Settlement`.
`EcrTransactionType.menuOptions()` is the operator menu: sale, void, refund, inquiry.
`requiresAmount()`, `requiresOriginalStan()`, `requiresOriginalDate()`, `movesMoney()` and
`allowsOtherTerminal()` say which fields that operation needs. `EcrTerminal.run()` accepts only the
three that move money.

`WebServiceRequests.sale()`, `void()`, `refund()`, `transactionStatus()`, `closeReceipt()`,
`settle()` and `checkReachability()` are for a caller that posts the JSON. Each writes the body and
signs it when you pass the key. Settle and check-reachability share one body: `version`,
`merchantId`, `terminalId`, `terminalSerial`, `ecrId`, `merchantReference`, `currencyCode`,
`transactionDateTime`, `requestDateTime`, `secureHashValue`. The session methods do this themselves.

## Build the till's screens in React

The page never talks to a terminal: it asks your server, which runs the payment with
`@amwalpay/ecr-js` and lets the page watch it. Closing the tab never cancels a payment.

```tsx
import { AmountInput, EcrProvider, createEcrClient, useMeta, useTransaction } from '@amwalpay/ecr-react';

const client = createEcrClient({ baseUrl: '' });   // your server's /api, same origin

export function App() {
  return <EcrProvider client={client}><Till /></EcrProvider>;
}
```

See [packages/ecr-react/README.md](packages/ecr-react/README.md) for every hook and component, and
[examples/](examples/README.md) for the complete till: the server, and the page built on the hooks.

## Develop

```powershell
npm install
npm run build                 # both packages
npm test                      # unit + integration (real TCP, real HTTP, child processes) + React
npm run check:secrets         # no keys or card numbers in the repository
npm run pack:artifacts        # dist/amwalpay-ecr-js-<version>.tgz, dist/amwalpay-ecr-react-<version>.tgz + .sha256
```

Bluetooth is not offered, as in the Windows SDK.
