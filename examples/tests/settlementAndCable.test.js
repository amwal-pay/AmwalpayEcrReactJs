import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KEY, SERIAL, WebExample } from './harness.js';

/**
 * What the example till gained with the Windows samples' 2026-10 updates:
 * manual settlement, Web Service Check reachability, and terminals on a USB cable.
 */
describe('settlement and the USB cable', () => {
  let web;

  beforeEach(async () => {
    web = await new WebExample().start();
  });

  afterEach(async () => {
    await web.stop();
  });

  const settleNow = () => web.call('POST', '/api/transactions/settlement', { terminalSerial: SERIAL });

  it('closes the batch, then has nothing to settle', async () => {
    await web.registerWifi();
    const sale = await web.startRun({ type: 'Sale', amountDigits: '1500' });
    await web.settle(sale.id);
    await web.call('DELETE', `/api/transactions/${sale.id}`);

    const started = await settleNow();
    expect(started.status).toBe(202);
    expect(started.json.operation).toBe('Settlement');

    const done = await web.settle(started.json.id);
    expect(done.state).toBe('settled');
    expect(done.isResult).toBe(true);
    const { dialog } = done;
    expect(dialog.headline).toBe('Settled');
    expect(dialog.tone).toBe('approved');
    expect(dialog.amount).toBe('1.500');
    expect(dialog.canCloseReceipt).toBe(true);
    expect(dialog.isUnknownOutcome).toBe(false);
    const fields = Object.fromEntries(dialog.fields.map((f) => [f.label, f.value]));
    expect(fields.Batch).toBe('00000007');
    expect(fields.Transactions).toBe('1');
    expect(fields.Sale).toBe('1 · 1.500');
    expect(fields.Capture).toBe('0 · 0.000');
    expect(fields).toHaveProperty('Closed');

    const closed = await web.call('POST', `/api/transactions/${done.id}/close-receipt`);
    expect(closed.status).toBe(200);
    expect(closed.json.message).toBe('Terminal is back on its idle screen');
    await web.call('DELETE', `/api/transactions/${done.id}`);

    const again = await web.settle((await settleNow()).json.id);
    expect(again.dialog.headline).toBe('Nothing to settle');
    expect(again.dialog.tone).toBe('approved');
  });

  it('refuses a settlement for a missing or unready terminal', async () => {
    const missing = await web.call('POST', '/api/transactions/settlement', {});
    expect(missing.status).toBe(422);
    expect(missing.json.errors.terminal).toBe('Choose a POS terminal');

    const gone = await web.call('POST', '/api/transactions/settlement', { terminalSerial: 'NOPE' });
    expect(gone.json.errors.terminal).toBe('Terminal NOPE is no longer registered');

    await web.call('POST', '/api/terminals', { name: 'BT', serialNumber: 'BT-1', ecrMode: 3 });
    const bluetooth = await web.call('POST', '/api/transactions/settlement', { terminalSerial: 'BT-1' });
    expect(bluetooth.status).toBe(422);
    expect(bluetooth.json.message).toBe('Settlement is not available for this terminal mode');

    await web.call('POST', '/api/terminals', { name: 'Hub', serialNumber: 'WS-1', ecrMode: 4, merchantId: '1', terminalId: '2' });
    const noKey = await web.call('POST', '/api/transactions/settlement', { terminalSerial: 'WS-1' });
    expect(noKey.status).toBe(422);
    expect(noKey.json.message).toContain('Web Service secure hash key is not configured');
  });

  it('reports an unreachable terminal as a settlement not completed', async () => {
    await web.registerWifi();
    web.terminals[0].stop();

    const done = await web.settle((await settleNow()).json.id);

    expect(done.state).toBe('failed');
    expect(done.dialog.headline).toBe('Not completed');
    expect(done.dialog.canCloseReceipt).toBe(false);
  });

  it('checks reachability on Web Service only, and starts nothing', async () => {
    expect((await web.call('POST', '/api/transactions/reachability', {})).status).toBe(422);

    await web.registerWifi();
    const wifi = await web.call('POST', '/api/transactions/reachability', { terminalSerial: SERIAL });
    expect(wifi.status).toBe(200);
    expect(wifi.json).toEqual({ reachable: false, message: 'Check reachability is only available for Web Service' });

    await web.call('POST', '/api/terminals', { name: 'Hub', serialNumber: 'WS-1', ecrMode: 4, merchantId: '1', terminalId: '2' });
    const noKey = await web.call('POST', '/api/transactions/reachability', { terminalSerial: 'WS-1' });
    expect(noKey.json.reachable).toBe(false);
    expect(noKey.json.message).toContain('Web Service secure hash key is not configured');

    expect((await web.call('GET', '/api/transactions')).json.transactions).toEqual([]);
  });

  it('needs a name, a serial and a device for a USB terminal', async () => {
    const missing = await web.call('POST', '/api/terminals', { name: 'Cable', serialNumber: 'U1', ecrMode: 1 });
    expect(missing.status).toBe(422);
    expect(missing.json.errors.comPort).toBe('Choose the USB device this cable uses');

    const bad = await web.call('POST', '/api/terminals', { name: 'Cable', serialNumber: 'U1', ecrMode: 1, comPort: 'COM 8' });
    expect(bad.json.errors.comPort).toBe('Choose a USB device. Windows assigns its COM port from the device serial');

    const ok = await web.call('POST', '/api/terminals', { name: 'Cable', serialNumber: 'U1', ecrMode: 1, comPort: 'NO-SUCH-CABLE' });
    expect(ok.status).toBe(200);
    expect(ok.json.comPort).toBe('NO-SUCH-CABLE');
    expect(ok.json.connectionSummary).toBe('NO-SUCH-CABLE');
    expect(ok.json.supported).toBe(true);

    // Survives the file, and another mode does not keep it.
    const listed = (await web.call('GET', '/api/terminals')).json.terminals;
    expect(listed[0].comPort).toBe('NO-SUCH-CABLE');
    const wifi = await web.call('PUT', '/api/terminals/U1', { name: 'Cable', serialNumber: 'U1', ecrMode: 2, ipAddress: '127.0.0.1', comPort: 'NO-SUCH-CABLE' });
    expect(wifi.json.comPort).toBe('');
  });

  it('cannot start a sale on a cable that is not plugged in', async () => {
    await web.call('PUT', '/api/settings/keys/wifi', { value: KEY });
    await web.call('POST', '/api/terminals', { name: 'Cable', serialNumber: 'U1', ecrMode: 1, comPort: 'NO-SUCH-CABLE' });

    const sale = await web.call('POST', '/api/transactions', { terminalSerial: 'U1', type: 'Sale', amountDigits: '1500' });
    expect(sale.status).toBe(422);
    expect(sale.json.message).toContain('Plug in device NO-SUCH-CABLE');

    const settlement = await web.call('POST', '/api/transactions/settlement', { terminalSerial: 'U1' });
    expect(settlement.status).toBe(422);
    expect(settlement.json.message).toContain('Plug in device NO-SUCH-CABLE');
  });

  it('lists what is plugged in on the serial ports route', async () => {
    const ports = await web.call('GET', '/api/serial-ports?serial=U1&saved=NO-SUCH-CABLE');

    expect(ports.status).toBe(200);
    expect(Array.isArray(ports.json.ports)).toBe(true);
    expect(ports.json).toHaveProperty('selected');
  });
});
