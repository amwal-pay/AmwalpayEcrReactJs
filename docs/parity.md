# Parity with the Windows and PHP SDKs

`@amwalpay/ecr-js` 1.0.0-rc.1 is a port of `amwalpay/ecr-php` 1.0.0-rc.1 at repository commit
`ad4392a` (2026-11-03), which is itself a port of `AmwalPay.Ecr` (.NET,
<https://github.com/amwal-pay/AmwalpayEcrWindows>) at commit `789f6b9`: USB cable over the serial COM
port and the USB accessory channel, settlement (`SETTLEMENT` and `/Ecr/settle`) and the Web Service
reachability check (`/Ecr/CheckReachability`). This page lists what
is the same, how names map, and every deliberate difference, so POS-573 (cross-channel parity) can
be checked line by line.

## The same

As in the PHP SDK, and therefore as in the Windows SDK:

- Wi-Fi framing, request fields and field order, nonce, `secureHash` composition and HMAC, answer
  verification and nonce binding, the strict JSON reading rules.
- USB cable: the same frames on the COM port at 115200 8N1 with DTR and RTS on; the port opened for
  each exchange and never just to probe; stale bytes discarded before the write; frames answering
  another nonce skipped; the COM port picker (`SerialPorts`): ordering, the Android VCOM preferred,
  the macOS twin hidden, a saved USB serial followed to its new COM number, labels as
  `COM8 · <Device Manager name> · device <serial>`.
- USB accessory: the Android Open Accessory handshake and identity strings, the accessory ids, the
  order interfaces are tried, the reconnect attempts, stale bytes discarded and other nonces skipped
  (`UsbAccessoryEcrChannel`).
- Web Service answers are read as `ReadAsStringAsync` reads them: no byte order mark, an invalid byte
  becomes U+FFFD. One deadline covers connect and answer.
- Web Service paths, body fields and order, `secureHashValue`, the environment-to-Hub mapping;
  settle and check-reachability share the identity body with no `messageType`.
- Result mapping: unified and legacy envelopes, `errorList` before `message`, `nextStep`
  `INQUIRE_BY_MERCHANT_REFERENCE` → `Failed` (never `Declined`), partial approvals,
  `authorizeAmount` vs `amount`, inquiry "found" meaning a transaction record is present (a declined
  sale is `Found`), Hub flat fields, correlation-only `data` → `NotFound`, receipt and close-receipt
  readers, Web Service inquiry outage → `InquiryFailed`.
- Settlement reading: `settlementStatus` decides (`SETTLED` → `Settled`, `NO_TRANSACTIONS` on success →
  `NothingToSettle`, anything else → `NotSettled`), totals in receipt order with zero rows filled in,
  amounts in major units, counts read as `int.TryParse`; a Hub outage → `SettlementFailed`
  (`ConnectionLost`).
- Reachability: Wi-Fi/USB probe before a sale, `null` on Web Service; the Hub check is its own call,
  bounded by `probeTimeout`, `reachable` only on a success envelope, `endpoint` the Hub origin.
- Failure classification: connect failure → `Unreachable` (nothing sent, no inquiry); reset after the
  request → `ConnectionLost` (outcome unknown, inquiry); timeout, malformed, unauthenticated → outcome
  unknown.
- Automatic inquiry by reference after a lost Wi-Fi or USB answer, once, never a resend; never on Web
  Service, and never after a settlement.
- Merchant reference rules (32 printable ASCII counted in UTF-16 units, no space, `&`, `=`; trimmed
  with .NET's Unicode `Trim()`; generated as 12 uppercase hex), receipt numbers stripped of
  non-digits and padded to 6, amounts rounded half away from zero to minor units padded to 12 and not
  judged (zero and negative are sent), dates and original terminal IDs sent as given.
- Answers read whatever `version` they declare; a readable Web Service HTTP error envelope (5xx
  included) returned as read; Web Service IDs read as `long.TryParse`; `Malformed` for non-numeric
  IDs and a missing close-receipt reference; Web Service answer wait 130 s through `plan()`
  (140 s deadline), the config as given through the constructor.
- `transactionDateTime` in the machine's local time (`DateTime.Now`); invalid UTF-8 in a Wi-Fi
  answer read as U+FFFD (`Encoding.UTF8.GetString`).
- Key rules (even-length hex, at least 16; a key pasted with a non-breaking space is trimmed), plan
  issues and their wording, `connectionSummary()` (`COM8`, or `USB cable` with no port).
- Log wording (`[Wi-Fi/CABLE]`, `[Web Service]`), and the secret logged only as `configured`.
- The opt-in financial guard (off by default in both) and its rules (one money-moving call per
  terminal, a reference used once, no new money movement while an outcome is unknown, the reference
  journalled before sending), with the
  same failures (`Busy`, `Unresolved`), the same `DuplicateMerchantReferenceException` message and
  the same journal file format (`journal-<sha256>.json`, `{ terminal, entries }`).

Verified by porting the PHP tests (which port the .NET tests): the known-answer vectors (Wi-Fi, Web
Service, RFC 4231), the wire-shape strings (including settle and check reachability), and the reading,
settlement, serial port, USB accessory, terminal, recovery, session, config, guard and channel cases.

## Names

| .NET | PHP | JavaScript |
|---|---|---|
| `SaleAsync(decimal, ...)` | `sale(string\|int\|Amount, ...)` (synchronous) | `sale(string \| number \| bigint \| Amount, merchantReference?)` → `Promise<EcrResult>` |
| `VoidAsync(...)`, `RefundAsync(...)` with named arguments | `void(receiptNumber: ..., merchantReference: ...)` | `void(receiptNumber, { originalTerminalId?, merchantReference? })` |
| `EcrResult.Approved` / `.Declined` / `.Failed` | `Result\Approved` / `Declined` / `Failed` | `Approved` / `Declined` / `Failed` |
| `EcrInquiry.Found` / `.NotFound` / `.Failed` | `Result\Found` / `NotFound` / `InquiryFailed` | `Found` / `NotFound` / `InquiryFailed` |
| `EcrReceipt.Ready` / `.Unavailable` / `.Failed` | `ReceiptReady` / `ReceiptUnavailable` / `ReceiptFailed` | same as PHP |
| `EcrReceiptClosed.Idle` / `.Refused` / `.Failed` | `ReceiptClosed` / `CloseReceiptRefused` / `CloseReceiptFailed` | same as PHP |
| `Failure.OutcomeUnknown` | `Failure::outcomeUnknown()` | `failure.outcomeUnknown()` |
| `Failed.Settled`, `Failed.Recovered` | `settled()`, `$recovered` | `settled()`, `recovered` |
| `EcrSettlement.Settled` / `.NothingToSettle` / `.NotSettled` / `.Failed` | `Settled` / `NothingToSettle` / `NotSettled` / `SettlementFailed` | same as PHP |
| `EcrSettlementTotal(Count, Amount)` | `Result\EcrSettlementTotal($count, $amount)` | `EcrSettlementTotal(count, amount)` |
| `SettlementAsync(merchantReference)` | `settlement($merchantReference)` | `settlement(merchantReference?)` |
| `SupportsSettlement` | `supportsSettlement()` | `supportsSettlement()` |
| `EcrOpenedSession.CheckReachabilityAsync()` | `checkReachability()` | `checkReachability()` |
| `EcrWebServiceTerminal.ProbeReachabilityAsync()` | `probeReachability()` | `probeReachability()` |
| `EcrLink.Lan`, `EcrLink.UsbCable(ComPort)`, `EcrLink.WebService` | `Link\LanLink`, `Link\UsbCableLink($comPort)`, `Link\WebServiceLink` | `LanLink`, `UsbCableLink(comPort)`, `WebServiceLink` |
| `EcrSessionPlan.UsesUsbCable` | `usesUsbCable()` | `usesUsbCable()` |
| `EcrSessions.Open(serial, plan, usbChannel: () => ...)` | `EcrSessions::open($serial, $plan, usbChannel: fn () => ...)` | `EcrSessions.open(serial, plan, { usbChannel: () => ... })` |
| `EcrSessions.UsbCableTerminal(...)` | `EcrSessions::usbCableTerminal(...)` | `EcrSessions.usbCableTerminal(...)` |
| `SerialEcrChannel`, `UsbAccessoryEcrChannel` | `Channel\SerialEcrChannel`, `Channel\UsbAccessoryEcrChannel` | `SerialEcrChannel`, `UsbAccessoryEcrChannel` |
| `SerialPorts`, `SerialPortChoice`, `ConnectedPorts`, `SerialPortBinding` | `Serial\*` | the same names; methods that look at the machine are async |
| `IEcrChannel`, `EcrChannelTimeout` | `Channel\EcrChannel`, `Channel\EcrChannelTimeout` | `EcrChannel` (interface), `EcrChannelTimeout` |
| `EcrWebServiceRequestJson.*` (incl. `Settle`, `CheckReachability`) | `WebService\WebServiceRequests::*` | `WebServiceRequests.*({ ... })` (incl. `settle()`, `checkReachability()`, `inquiry()`) |
| `IEcrLogger`, `EcrLogger.From` | `Log\EcrLogger`, `EcrLogger::from()` / `::psr()` | `EcrLogger`, `EcrLogger.from()` / `.adapt()` |
| `EcrConfig` record with `with` | `new EcrConfig(name: value)`, `->with(...)` | `new EcrConfig({ ... })`, `.with({ ... })` |
| `TimeSpan` | seconds (`float`) | seconds (`number`) |
| `ArgumentException` | `InvalidArgumentException` (`Exception\InvalidRequestException`) | `InvalidArgumentException` (`InvalidRequestException`) |
| `CancellationToken` | none | none |
| — | `toArray()` | `toJSON()` (so `JSON.stringify(result)` works) |
| — | `reconcile(): array<string, EcrInquiry>` | `reconcile(): Promise<Map<string, EcrInquiry>>` |
| — | `EcrWebServiceTerminal::id(): ?int` | `EcrWebServiceTerminal.id(): bigint \| null` |
| — | `CurlHttpTransport` | `NodeHttpTransport` |
| — | `Usb\WinUsbAccessoryBus`, `Usb\LibUsbAccessoryBus` | `NodeUsbAccessoryBus` |
| — | `Serial\WindowsSerialLine`, `Serial\PosixSerialLine` | `NodeSerialLine` |
| — | `TransactionJournal`, `TerminalLock` (synchronous) | the same interfaces; each method may return a value or a promise |

## Deliberate differences

Behaviour, results and wording follow the Windows SDK, including its leniency (see "The same").
What remains different comes from the runtime, or is an opt-in that is off by default. Rows 1 to 10
are inherited from the PHP SDK (differences from .NET); the rest are specific to JavaScript.

| # | Difference | Why |
|---|---|---|
| 1 | **Financial guard, opt-in** (`guardFinancialOperations: true`): cross-process terminal lock, reference journal, block while unknown, with failures `Busy`, `Unresolved` and `DuplicateMerchantReferenceException`. Off by default, so results match .NET. | A server runs many requests at once, and several processes may drive one terminal; a till that wants these rules needs them on disk. |
| 2 | **Timeouts must be positive; `timezone` is an optional override** (null, the default, is the machine's zone as .NET). | A socket cannot wait a negative time. |
| 3 | **Log lines are redacted** (Luhn-valid PANs, PIN/CVV/track/token/password fields). | Second line of defence; never changes a result. |
| 4 | **`EcrConfig` cannot be serialized** and does not show its key. | Secrets must never leak through caches, sessions or error pages. |
| 5 | **No cancellation token.** | Out of scope. |
| 6 | **`Failure.Invalid` still exists** but is no longer produced. | Results stored by earlier builds still read. |
| 7 | **The USB accessory channel does not install a driver.** .NET's `WinUsbDriverSetup` is not ported: it adds a self-signed certificate to the machine's trust stores and runs `pnputil` behind an elevation prompt. Install the driver Amwal provides. | A server process has no desktop to show the prompt on, and a payment SDK should not change a machine's certificate trust on its own. |
| 8 | **A cable error during or after the write is `ConnectionLost`** (outcome unknown, inquiry), on the COM port and the accessory channel. A failure to open, set up or drain the port before the write is `Unreachable`. | Once bytes may have left, the terminal may have acted; never report that as "nothing was sent". |
| 9 | **A cable terminal's guard key is `cable\|<port>\|0`**, a Wi-Fi one `wifi\|<host>\|<port>`. | Only used by the opt-in guard; .NET has no guard. |
| 10 | **The Windows "port does not exist" / "access denied" message is chosen by whether Windows lists the port**, and Windows cable discovery reads the registry through `reg.exe`. | The same reading as the PHP SDK, so the wording matches. |
| 11 | **Every operation is async** and returns a `Promise`. | Node's sockets and HTTP are asynchronous; the .NET SDK is async too. |
| 12 | **Optional arguments are options objects** (`void(receipt, { originalTerminalId, merchantReference })`, `session.closeReceipt({ merchantReference, originalMerchantReference })`, `EcrSessions.open(serial, plan, { logger, httpTransport, guard })`). | JavaScript has no named arguments; two adjacent string parameters are easy to swap. |
| 13 | **Amounts are `string`, `number`, `bigint` or `Amount`**, read as exact decimal text (a fractional number through `String(n)`, its shortest round-trip form); text that is not a number, `NaN` and `Infinity` throw `InvalidRequestException`. | No `decimal` type; .NET cannot be handed a value that is not a number. |
| 14 | **`Amount.toMinorUnits()` returns a `bigint`** and throws `OverflowException` beyond 64 bits (.NET's `checked` cast). | A JavaScript number loses precision above 2⁵³. |
| 15 | **Text must be well-formed UTF-16** (no lone surrogates), or `InvalidArgumentException` before sending. | `Json.write` cannot encode a lone surrogate as UTF-8; .NET would replace it. |
| 16 | **No `extendTimeLimit`, `ignore_user_abort` or `max_execution_time`.** `FinancialGuard.run()` takes no time budget. | A Node server process is long-lived, and a payment wait is a promise, not tied to an HTTP request. Keep it off the request (see the integration guide, section 14). |
| 17 | **The terminal lock and the journal's write lock are files created exclusively (`wx`) holding the owner's pid, host and a token.** A lock whose owner process on this host is gone is taken over as stale; an unreadable lock file older than 10 s is stale; a lock from another host name is never taken over. | Node has no `flock`, so the OS cannot release a lock when a process dies (PHP's `flock` is released by the OS). The state folder must be on a local disk. |
| 18 | **`caBundlePath` is a PEM file added to Node's own trust store** (`tls.rootCertificates` plus the file). `NODE_EXTRA_CA_CERTS` works too. | Node ships Mozilla's roots, so a bundle is needed only for a private CA or a TLS-inspecting proxy (PHP on Windows often has no bundle at all). |
| 19 | **The machine's time zone is Node's own** (`Intl`, `EcrSdk.localTimeZone()` returns its IANA name); nothing has to be detected, unlike PHP, which must look past php.ini's `date.timezone`. The `TZ` environment variable overrides it for the process. `timezone` takes zone names only, not offsets such as `+04:00`. | Node already stamps in the operating system's zone. |
| 20 | **`EcrConfig` keeps its key in a private field** (`#secureHashKey`: not enumerable, not copied by spread or `structuredClone`), shows `<redacted>` in `toString()` and `util.inspect`/`console.log`, and `toJSON()` throws `LogicException`. | The counterparts of PHP's `__debugInfo`, `#[SensitiveParameter]` and `__serialize` throwing. |
| 21 | **Web Service IDs are `bigint`** (`EcrWebServiceTerminal.id()`), within the signed 64-bit range. | A JavaScript number loses precision above 2⁵³. |
| 22 | **HTTPS with Node's `https` module** (`NodeHttpTransport`) instead of cURL; one fresh connection per call (`agent: false`), no redirects, no proxy unless your own `HttpTransport` adds one. | No native dependency. |
| 23 | **The JSON reader validates bytes as strict UTF-8** with `TextDecoder({ fatal: true })` and refuses a BOM (a Wi-Fi answer is first decoded leniently, invalid bytes becoming U+FFFD, as .NET); JSON strings are written with PHP's escapes byte for byte. | Same reading as PHP's, same bytes on the wire. |
| 24 | **`Failed.settled()` and `EcrResult.isApproved()` are TypeScript type guards.** | Narrowing in `if` chains; no behaviour change. |
| 25 | **The COM port goes through the optional `serialport` package**, where PHP uses FFI on Windows and `stty` elsewhere. Without the package a cable sale is `Unreachable` and nothing is sent. The stale-byte drain and the 3 s write limit are kept. | Node has no serial API. Optional, so a Wi-Fi or Web Service till installs no native code. |
| 26 | **The USB accessory channel has one bus, `NodeUsbAccessoryBus`, over the optional `usb` package version 2** (libusb on every platform), where PHP has a WinUSB bus and a libusb bus. A device is identified as `bus:address`. On Windows libusb can open only a device with the WinUSB driver; other USB devices are listed and report that they cannot be opened. | The same handshake and pipes through one maintained binding. Version 3 of `usb` has a different API and is refused with a message. |
| 27 | **`SerialPorts.list()`, `listFor()`, `portFor()`, `resolve()`, `presentNames()` and `deviceSerialFor()` return promises.** `preferred()`, `isDirectPort()` and `present()` stay synchronous. | Reading the registry must not block the server's event loop. |
| 28 | **`FinancialGuard.protected()` is not ported.** A settlement waits the same as any other operation. | It only shields PHP's time limit; see row 16. |
