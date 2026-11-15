# Supported versions

What `@amwalpay/ecr-js` and `@amwalpay/ecr-react` 1.0.0-rc.1 support, and what has actually been
verified. "Supported" means the code targets it and CI runs it; "verified" means it has been run and
recorded. SIT evidence (real terminals and the real Hub) is still to be collected: see
[release.md](release.md).

## Node.js

| Node.js | Status |
|---|---|
| 18.18+ (LTS) | Supported (minimum, `engines: ">=18.18"`). End of life upstream: plan to move to 20 or 22. |
| 20 (LTS) | Supported (CI). |
| 22 (LTS) | Supported. **Verified**: full suite, Windows 11 Pro 10.0.26200, Node v22.13.0, npm 10.9.2. |
| < 18.18 | Not supported: `Error` `cause`, `socket.resetAndDestroy()` (tests), `Atomics.wait` on the main thread and `Intl` time-zone support are required. |

The package is ESM only (`"type": "module"`): `import { EcrSessions } from '@amwalpay/ecr-js'`. From
CommonJS use `await import('@amwalpay/ecr-js')` (or `require()` on Node 22 with ESM-require). It
has no required runtime dependencies. USB cable alone needs an optional native package on the server
(`serialport` for the COM port, `usb` 2.x for the accessory channel). Types ship with the package (TypeScript
5.x, `moduleResolution: NodeNext` or `Bundler`).

It is a **server** package: it opens TCP sockets and holds signing keys. It does not run in a
browser, a React Native app or an edge runtime without Node's `net`, `https`, `crypto` and `fs`.

## Windows and web servers

| Platform | Status |
|---|---|
| Windows 11 (x64) | Supported. **Verified** (see Node 22 above). |
| Windows 10 1809+ (x64) | Supported. |
| Windows Server 2016, 2019, 2022 (x64) | Supported. Run the till server as a Windows service (NSSM, `node-windows`, or a scheduled task) under an account that owns the state folder. |
| IIS 10 or nginx as a reverse proxy, a service manager or a container | Supported; raise the proxy timeouts as in the [integration guide](integration-guide.md#14-timeouts-and-long-waits-in-a-nodejs-server). |
| Linux, macOS | Supported (CI runs Ubuntu); not part of the approved Windows scope. |

The guard's locks are files created exclusively and recognise their owner by process id, so the
state folder must be on a **local disk**, not a network share; see [parity.md](parity.md) row 17.

## React (`@amwalpay/ecr-react`)

| | Status |
|---|---|
| React 18 | Supported (`peerDependencies: react >=18`). **Verified** with React 18.3. |
| React 19 | Expected to work (same hooks API); not yet verified. |
| Bundlers | Any ESM-aware bundler (Vite verified in `examples/web`). |

## Browsers (the example page)

Current Chrome, Edge, Firefox and Safari: the page uses `<dialog>` with `showModal()`,
`beforeinput`, ES modules and `fetch` with `keepalive`. Internet Explorer and legacy Edge are not
supported.

## Terminal and backend

| Component | Supported |
|---|---|
| ECR message format | `version` 1. Answers declaring a higher version are refused (outcome unknown). |
| Terminal firmware | Any POS app version that speaks the Wi-Fi ECR format of `AmwalPay.Ecr` 1.0.0-1.0.2 (signed, unified envelope; legacy flat and `ecrResponse` shapes are read too). `CLOSE_RECEIPT` needs the firmware that `AmwalPay.Ecr` 1.0.2 targets; older firmware answers `CloseReceiptRefused`. Exact firmware numbers to be recorded during SIT. |
| Terminal ECR mode | Wi-Fi (`ecrMode: 2`), USB cable (`ecrMode: 1`, the MediaTek USB VCOM serial port at 115200 8N1), Web Service (`ecrMode: 4`). Bluetooth is not offered, as in the Windows SDK. |
| Web Service contract | POS-552 (WebIntegration), as implemented by `AmwalPay.Ecr`: `/Ecr/Sale`, `/Ecr/Void`, `/Ecr/Refund`, `/Ecr/Inquiry`, `/Ecr/closeReceipt`, `/Ecr/settle`, `/Ecr/CheckReachability`. |
| Hub environments | SIT, UAT, PROD (addresses as in `AmwalPay.Ecr` 1.0.2/1.0.1; UAT changed in 1.0.1). |
| Settlement | `SETTLEMENT` (Wi-Fi, USB) and `/Ecr/settle` (Web Service), read as the Windows SDK reads them (`settlementStatus` `SETTLED`, `NO_TRANSACTIONS`, other). Firmware without it answers `NotSettled`. |
| USB cable packages | Optional, on the server only. COM port: `serialport` 12 or 13 (13 needs Node 20 or later; use 12 on Node 18). USB accessory: `usb` 2.x. |
| USB cable on Windows | **Not verified on a terminal.** With `serialport` 13 on Node 22.13.0 and Windows 11, a real COM port was listed, opened at 115200 8N1, read with a deadline and closed; nothing was written. The exchange itself is tested over a scripted line. |
| USB accessory channel | **Not verified on a terminal.** The handshake and framing are tested over a scripted bus. With `usb` 2.19 on Windows 11 the package loaded and devices were listed; no accessory request was sent. |

## Compatibility matrix for SIT

Fill one row per combination exercised in SIT; attach the evidence (logs with masked PAN, terminal
receipts) to POS-573.

| Windows | Node | Terminal model / firmware | Mode | Environment | Approved | Declined | Timeout → reconciled | Lost answer → reconciled | Result |
|---|---|---|---|---|---|---|---|---|---|
| | | | Wi-Fi | n/a | | | | | |
| | | | USB cable | n/a | | | | | |
| | | | Web Service | SIT | | | | | |
