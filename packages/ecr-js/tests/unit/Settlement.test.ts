import { describe, expect, it } from 'vitest';
import { EcrConfig } from '../../src/EcrConfig.js';
import { EcrEnvironment } from '../../src/EcrEnvironment.js';
import { EcrOpenedSession } from '../../src/EcrOpenedSession.js';
import { EcrSessions } from '../../src/EcrSessions.js';
import { EcrTerminal } from '../../src/EcrTerminal.js';
import { EcrTransactionType } from '../../src/EcrTransactionType.js';
import { EcrWebServiceTerminal } from '../../src/EcrWebServiceTerminal.js';
import { ConnectionLost, Malformed, Unauthenticated } from '../../src/failure/Failure.js';
import { WireReaders } from '../../src/internal/WireReaders.js';
import { LanLink, WebServiceLink } from '../../src/link/EcrLink.js';
import { EcrSettlementTotal, NothingToSettle, NotSettled, Settled, SettlementFailed } from '../../src/result/results.js';
import { HttpTransportException } from '../../src/webservice/http/HttpTransport.js';
import { WebServiceOperation } from '../../src/webservice/WebServiceOperation.js';
import { WebServiceRequests } from '../../src/webservice/WebServiceRequests.js';
import { WebServiceRoutes } from '../../src/webservice/WebServiceRoutes.js';
import { WebServiceSecureHash } from '../../src/webservice/WebServiceSecureHash.js';
import { FakeChannel } from '../support/FakeChannel.js';
import { FakeHttpTransport } from '../support/FakeHttpTransport.js';
import { TestKeys, useTempState } from '../support/keys.js';
import { Wire } from '../support/wire.js';

/**
 * A settlement answers in four shapes (closed with totals, nothing to close,
 * left open, refused before it started) and a till decides what to tell the
 * cashier from which one it got. Ported from the Windows SDK's
 * SettlementReadingTests, plus both transports end to end, and the Web
 * Service reachability check that shares settle's body.
 */
const stateDir = useTempState();

function as<T>(value: unknown, type: abstract new (...args: never[]) => T): T {
  expect(value).toBeInstanceOf(type);
  return value as T;
}

const SETTLED = '{"success":true,"responseCode":"00","message":"Settlement successful","data":{"merchantReference":"SET01",'
  + '"settlementStatus":"SETTLED","batchId":"00000007","currency":"OMR","startTime":"20261020080000","endTime":"20261020130509",'
  + '"totalTransactions":4,"netAmount":"000000012500","totals":{"SALE":{"count":3,"amount":"000000014750"},'
  + '"REFUND":{"count":1,"amount":"000000002250"},"VOID":{"count":0,"amount":"000000000000"},'
  + '"PRE_AUTH":{"count":0,"amount":"000000000000"},"CAPTURE":{"count":0,"amount":"000000000000"}}}}';

const networkDown = (): FakeHttpTransport => new FakeHttpTransport(() => {
  throw new HttpTransportException('network down');
});

describe('reading', () => {
  it('reads a closed batch with its totals in major units', () => {
    const settled = as(WireReaders.toSettlement(Wire.obj(SETTLED), 'SET01', 3), Settled);

    expect(settled.merchantReference).toBe('SET01');
    expect(settled.batchId).toBe('00000007');
    expect(settled.currency).toBe('OMR');
    expect(settled.endTime).toBe('20261020130509');
    expect(settled.totalTransactions).toBe(4);
    expect(settled.netAmount).toBe('12.500');
    expect(settled.totals['SALE']).toEqual(new EcrSettlementTotal(3, '14.750'));
    expect(settled.totals['REFUND']).toEqual(new EcrSettlementTotal(1, '2.250'));
    expect(settled.totals['VOID']).toEqual(new EcrSettlementTotal(0, '0.000'));
    expect(settled.outcome()).toBe('settled');
    expect((settled.toJSON()['totals'] as Record<string, unknown>)['SALE']).toStrictEqual({ count: 3, amount: '14.750' });
  });

  it('reads a missing row as zero so every type is present', () => {
    const answer = Wire.obj('{"success":true,"responseCode":"00","message":"Settlement successful","data":{"settlementStatus":"SETTLED",'
      + '"batchId":"00000008","totalTransactions":1,"netAmount":"000000001000","totals":{"SALE":{"count":1,"amount":"000000001000"}}}}');

    const settled = as(WireReaders.toSettlement(answer, 'SET02', 3), Settled);

    expect(Object.keys(settled.totals)).toEqual(['SALE', 'REFUND', 'VOID', 'PRE_AUTH', 'CAPTURE']);
    expect(settled.totals['CAPTURE']).toEqual(new EcrSettlementTotal(0, '0.000'));
    expect(settled.merchantReference).toBe('SET02');
  });

  it('reads an empty batch as nothing to settle, not a failure', () => {
    const answer = Wire.obj('{"success":true,"responseCode":"00","message":"There are no transactions to settle","data":{"settlementStatus":"NO_TRANSACTIONS"}}');

    const nothing = as(WireReaders.toSettlement(answer, 'SET03', 3), NothingToSettle);

    expect(nothing.message).toBe('There are no transactions to settle');
    expect(nothing.outcome()).toBe('nothing_to_settle');
  });

  it('leaves the batch open on a mismatch and says how many went up', () => {
    const answer = Wire.obj('{"success":false,"responseCode":"91","message":"Counts differ","data":{"settlementStatus":"MISMATCH","uploadedTransactions":9}}');

    const open = as(WireReaders.toSettlement(answer, 'SET04', 3), NotSettled);

    expect(open.status).toBe('MISMATCH');
    expect(open.responseCode).toBe('91');
    expect(open.uploadedTransactions).toBe(9);
    expect(open.reason).toBe('Counts differ');
  });

  it('reads a busy terminal as a refusal with no settlement status', () => {
    const answer = Wire.obj('{"success":false,"responseCode":"96","message":"A transaction is already in progress on this terminal"}');

    const open = as(WireReaders.toSettlement(answer, 'SET05', 3), NotSettled);

    expect(open.responseCode).toBe('96');
    expect(open.status).toBe('');
    expect(open.uploadedTransactions).toBeNull();
    expect(open.merchantReference).toBe('SET05');
  });

  it('keeps a success without settled status open, and gives wordless answers defaults', () => {
    const open = as(WireReaders.toSettlement(Wire.obj('{"success":true,"responseCode":"00","data":{"settlementStatus":"PENDING"}}'), 'SET06', 3), NotSettled);
    const nothing = as(WireReaders.toSettlement(Wire.obj('{"success":true,"data":{"settlementStatus":"NO_TRANSACTIONS"}}'), 'SET07', 3), NothingToSettle);

    expect(open.reason).toBe('The batch was not settled');
    expect(nothing.message).toBe('There are no transactions to settle');
  });

  it.each<[string, number | null]>([
    ['" 7 "', 7],
    ['"-2"', -2],
    ['2147483647', 2147483647],
    ['2147483648', null],
    ['"1.5"', null],
    ['"seven"', null],
  ])('reads count %s as int.TryParse reads it', (count, expected) => {
    const open = as(WireReaders.toSettlement(Wire.obj(`{"success":false,"data":{"uploadedTransactions":${count}}}`), 'R', 3), NotSettled);
    expect(open.uploadedTransactions).toBe(expected);
  });
});

describe('Wi-Fi / USB cable', () => {
  it('sends a settlement message and reads the batch', async () => {
    const channel = FakeChannel.always(SETTLED);
    const terminal = new EcrTerminal(channel, 'TW1', TestKeys.unsigned(stateDir(), { responseTimeout: 95 }));

    const settled = as(await terminal.settlement('SET01'), Settled);

    expect(settled.netAmount).toBe('12.500');
    const sent = Wire.obj(channel.requests[0]!);
    expect(sent.str('messageType')).toBe('SETTLEMENT');
    expect(sent.str('merchantReference')).toBe('SET01');
    expect(sent.str('terminalSerial')).toBe('TW1');
    for (const absent of ['amount', 'stan', 'originalTerminalId', 'originalTransactionDate', 'originalMerchantReference']) {
      expect(sent.has(absent), absent + ' is not part of a settlement').toBe(false);
    }
    // A close can wait on pending reversals: the full answer wait, not the probe.
    expect(channel.timeouts).toEqual([95]);
  });

  it('verifies a signed settlement, and reads a lost answer as a failed settlement never retried', async () => {
    const signed = new FakeChannel((request) => Wire.signed(Wire.obj(SETTLED).set('nonce', Wire.nonceOf(request)), TestKeys.WIFI));
    const config = TestKeys.lan(stateDir());
    expect(await new EcrTerminal(signed, 'TW1', config).settlement()).toBeInstanceOf(Settled);
    expect(Wire.obj(signed.requests[0]!).str('secureHash')).not.toBe('');

    const forged = new FakeChannel(() => Wire.signed(Wire.obj(SETTLED), TestKeys.WIFI_OTHER));
    const rejected = as(await new EcrTerminal(forged, 'TW1', config).settlement('SET09'), SettlementFailed);
    expect(rejected.failure).toBeInstanceOf(Unauthenticated);

    const dropped = FakeChannel.always(null);
    const lost = as(await new EcrTerminal(dropped, 'TW1', config).settlement('SET10'), SettlementFailed);
    expect(lost.merchantReference).toBe('SET10');
    expect(lost.failure).toBeInstanceOf(ConnectionLost);
    expect(dropped.requests, 'no automatic inquiry or resend after a lost settlement').toHaveLength(1);
    expect(lost.outcome()).toBe('failed');
  });
});

describe('Web Service', () => {
  it('fails a settlement without backend IDs before anything is sent', async () => {
    const http = FakeHttpTransport.reply(200, '{}');
    const ws = new EcrWebServiceTerminal('TW1', new EcrConfig({ stateDirectory: stateDir() }), { http });

    const failed = as(await ws.settlement('SET-1'), SettlementFailed);

    expect(failed.merchantReference).toBe('SET-1');
    expect(failed.failure).toBeInstanceOf(Malformed);
    expect(http.posts).toEqual([]);
  });

  it('posts the identity body to settle and reads a closed batch', async () => {
    const http = FakeHttpTransport.reply(200, '{"success":true,"responseCode":"00","message":"Settlement successful","data":{"settlementStatus":"SETTLED",'
      + '"batchId":"00000007","currency":"OMR","endTime":"20261020130509","totalTransactions":1,"netAmount":"000000001000",'
      + '"totals":{"SALE":{"count":1,"amount":"000000001000"}}}}');
    const ws = new EcrWebServiceTerminal('TW1', TestKeys.webService(stateDir()), { http });

    const settled = as(await ws.settlement('SET01'), Settled);

    expect(http.posts[0]!.url).toBe('https://test.amwalpg.com:25453/Ecr/settle');
    const body = http.posts[0]!.body;
    expect(body).toContain('"merchantId":10001');
    expect(body).toContain('"currencyCode":"512"');
    expect(body).not.toContain('messageType');
    expect(Wire.obj(body).str(WebServiceSecureHash.FIELD)).toHaveLength(64);
    expect(settled.batchId).toBe('00000007');
    expect(settled.netAmount).toBe('1.000');
    expect(settled.merchantReference).toBe('SET01');
  });

  it('reads a Hub that never answered a settlement as a failed settlement, not not-settled', async () => {
    const ws = new EcrWebServiceTerminal('TW1', TestKeys.webService(stateDir()), { http: networkDown() });

    const failed = as(await ws.settlement('SET11'), SettlementFailed);

    expect(failed.failure).toBeInstanceOf(ConnectionLost);
    expect(failed.failure.message).toContain('network down');
  });

  it('posts check reachability to the Hub with the probe budget and reports the answer', async () => {
    const up = FakeHttpTransport.reply(200, '{"success":true,"responseCode":"00","message":"OK"}');
    const reachable = await new EcrWebServiceTerminal('TW1', TestKeys.webService(stateDir()), { http: up }).probeReachability();

    expect(up.posts[0]!.url).toBe('https://test.amwalpg.com:25453/Ecr/CheckReachability');
    expect(reachable.reachable).toBe(true);
    expect(reachable.endpoint).toBe('https://test.amwalpg.com:25453');
    expect(reachable.host).toBe('test.amwalpg.com');
    expect(reachable.port).toBe(25453);
    expect(up.posts[0]!.total, 'a Hub that does not answer must not hold the till for the sale timeout').toBe(3);
    expect(up.posts[0]!.body).not.toContain('messageType');

    const missed = await new EcrWebServiceTerminal('TW1', TestKeys.webService(stateDir()), { http: networkDown() }).probeReachability();
    expect(missed.reachable).toBe(false);
    expect(String(missed.error)).toContain('network down');

    const refused = FakeHttpTransport.reply(200, '{"success":false,"responseCode":"05","errorList":["Terminal offline"]}');
    const offline = await new EcrWebServiceTerminal('TW1', TestKeys.webService(stateDir()), { http: refused }).probeReachability();
    expect(offline.reachable).toBe(false);
    expect(offline.error).toBe('Terminal offline');

    const prod = await new EcrWebServiceTerminal('TW1', TestKeys.webService(stateDir(), { environment: EcrEnvironment.PROD }), { http: up }).probeReachability();
    expect(prod.port).toBe(443);

    const noIds = await new EcrWebServiceTerminal('TW1', new EcrConfig({ stateDirectory: stateDir() }), { http: up }).probeReachability();
    expect(noIds.reachable).toBe(false);
    expect(String(noIds.error)).toContain('merchantId and terminalId');
  });

  it('shares the identity body between settle and check reachability', () => {
    const expected = '{"version":1,"merchantId":13593,"terminalId":126706,"terminalSerial":"P653200101973","ecrId":"ECR01",'
      + '"merchantReference":"SET01","currencyCode":"512","transactionDateTime":"20261026120005","requestDateTime":"20261026120005"}';
    const parts = { merchantId: 13593, terminalId: 126706, terminalSerial: 'P653200101973', merchantReference: 'SET01', transactionDateTime: '20261026120005' };

    expect(WebServiceRequests.settle(parts).toJson()).toBe(expected);
    expect(WebServiceRequests.checkReachability(parts).toJson()).toBe(expected);
  });

  it('puts secureHashValue last on a signed settle and leaves it out of the signed text', () => {
    const json = WebServiceRequests.settle({
      merchantId: 13593,
      terminalId: 126706,
      terminalSerial: 'P653200101973',
      merchantReference: 'SET01',
      transactionDateTime: '20261026120005',
      secureHashKey: TestKeys.WEB_SERVICE,
    });

    expect(json.str(WebServiceSecureHash.FIELD)).toHaveLength(64);
    expect(json.keys().at(-1)).toBe(WebServiceSecureHash.FIELD);
    expect(WebServiceSecureHash.compose(json)).not.toContain('secureHashValue');
    expect(json.toJson()).not.toContain('messageType');
  });

  it('uses the fixed Hub paths for settle and check reachability', () => {
    const sit = new WebServiceRoutes(EcrEnvironment.SIT);
    const uat = new WebServiceRoutes(EcrEnvironment.UAT);

    expect(sit.path(WebServiceOperation.Settle)).toBe('/Ecr/settle');
    expect(sit.pathFor(EcrTransactionType.Settlement)).toBe('/Ecr/settle');
    expect(sit.url(WebServiceOperation.Settle)).toBe('https://test.amwalpg.com:25452/Ecr/settle');
    expect(sit.path(WebServiceOperation.CheckReachability)).toBe('/Ecr/CheckReachability');
    expect(uat.url(WebServiceOperation.CheckReachability)).toBe('https://test.amwalpg.com:25453/Ecr/CheckReachability');
    expect(WebServiceOperation.Settle.label()).toBe('Settlement');
    expect(WebServiceOperation.CheckReachability.label()).toBe('Check reachability');
  });
});

describe('the type and the session', () => {
  it('declares nothing for the caller to supply on a settlement, and it is not a menu choice', () => {
    const type = EcrTransactionType.Settlement;

    expect(type.messageType()).toBe('SETTLEMENT');
    expect(type.displayName()).toBe('Settlement');
    expect(type.requiresAmount()).toBe(false);
    expect(type.requiresOriginalStan()).toBe(false);
    expect(type.requiresOriginalDate()).toBe(false);
    expect(type.movesMoney()).toBe(false);
    expect(type.allowsOtherTerminal()).toBe(false);
    expect(EcrTransactionType.menuOptions()).not.toContain(type);
    expect(EcrTransactionType.cases()).toHaveLength(7);
  });

  it('settles over both transports and only Web Service checks the Hub', async () => {
    const wifi = EcrSessions.open('TW1', EcrSessions.plan(new LanLink('127.0.0.1'), TestKeys.lan(stateDir())));
    const http = FakeHttpTransport.reply(200, '{"success":true,"responseCode":"00","message":"There are no transactions to settle","data":{"settlementStatus":"NO_TRANSACTIONS"}}');
    const web = EcrSessions.open(
      'TW1',
      EcrSessions.plan(new WebServiceLink('10001', '20001'), TestKeys.webService(stateDir())),
      { httpTransport: http },
    );

    expect(wifi.supportsSettlement()).toBe(true);
    expect(web.supportsSettlement()).toBe(true);
    expect(await wifi.checkReachability()).toBeNull();
    expect(await web.probeReachability()).toBeNull();

    const nothing = as(await web.settlement(), NothingToSettle);
    expect(nothing.merchantReference).toMatch(/^[0-9A-F]{12}$/);
    expect(http.posts[0]!.url.endsWith('/Ecr/settle')).toBe(true);

    expect((await web.checkReachability())?.reachable).toBe(true);
    expect(http.posts[1]!.url.endsWith('/Ecr/CheckReachability')).toBe(true);
  });

  it('routes a settlement to its terminal', async () => {
    const channel = FakeChannel.always(SETTLED);
    const plan = EcrSessions.plan(new LanLink('127.0.0.1'), TestKeys.unsigned(stateDir()));
    const session = new EcrOpenedSession(plan, new EcrTerminal(channel, 'TW1', plan.config), null);

    expect(await session.settlement('SET01')).toBeInstanceOf(Settled);
    expect(Wire.obj(channel.requests[0]!).str('messageType')).toBe('SETTLEMENT');
  });
});
