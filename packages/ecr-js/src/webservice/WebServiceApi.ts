import type { EcrConfig } from '../EcrConfig.js';
import { EcrWireResponse } from '../EcrWireResponse.js';
import { formatDuration } from '../internal/duration.js';
import { NetText } from '../internal/NetText.js';
import { Json, JsonException, JsonObject } from '../json/Json.js';
import type { EcrLogger } from '../log/EcrLogger.js';
import { HttpTransportException, type HttpResponse, type HttpTransport } from './http/HttpTransport.js';
import { NodeHttpTransport } from './http/NodeHttpTransport.js';
import { WebServiceHttpLog } from './WebServiceHttpLog.js';
import type { WebServiceOperation } from './WebServiceOperation.js';
import { WebServiceRoutes } from './WebServiceRoutes.js';
import { WebServiceSecureHash } from './WebServiceSecureHash.js';

/**
 * Posts signed JSON bodies to the Web Service ECR endpoints.
 *
 * Every transport or HTTP failure (no response, an empty body, invalid JSON,
 * an HTTP error with nothing readable, an HttpTransportException) comes back as
 * a `success: false` envelope rather than an exception, so callers read every
 * outcome the same way. When the request may have reached the Hub the envelope
 * carries `nextStep` `INQUIRE_BY_MERCHANT_REFERENCE`: a till must inquire, not
 * treat it as a refusal and send the sale again.
 */
export class WebServiceApi {
  /** The wire value {@link NextStep.InquireByMerchantReference} is read from. */
  static readonly UNKNOWN_OUTCOME_STEP = 'INQUIRE_BY_MERCHANT_REFERENCE';

  private readonly http: HttpTransport;
  private readonly routesFor: WebServiceRoutes;

  constructor(
    private readonly config: EcrConfig,
    private readonly logger: EcrLogger,
    http: HttpTransport | null = null,
  ) {
    this.http = http ?? new NodeHttpTransport(config.caBundlePath);
    this.routesFor = new WebServiceRoutes(config.environment);
  }

  routes(): WebServiceRoutes {
    return this.routesFor;
  }

  /**
   * Posts `body` and returns the answer as JSON, never throwing for a transport failure.
   *
   * @param deadline Seconds for the whole call. Null: connect + answer timeout.
   */
  async postJson(operation: WebServiceOperation, body: JsonObject, deadline: number | null = null): Promise<JsonObject> {
    const started = performance.now();
    const payload = Json.write(body);
    const url = this.routesFor.url(operation);

    WebServiceHttpLog.request(this.logger, operation, url, this.config.environment, payload);
    this.logSigning(body);

    // Connect and read budgets are separate in the terminal API; over HTTP
    // they are one deadline covering both.
    const limit = deadline ?? this.config.connectTimeout + this.config.responseTimeout;
    let response: HttpResponse;
    try {
      response = await this.http.post(
        url,
        payload,
        { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json' },
        limit,
        limit,
      );
    } catch (error) {
      if (!(error instanceof HttpTransportException)) throw error;
      const message = error.timedOut
        ? 'Timed out after ' + formatDuration(limit)
        : error.message !== '' ? error.message : 'Web Service request failed';
      WebServiceHttpLog.error(this.logger, operation, message, elapsed(started));
      return WebServiceApi.errorBody('NO_RESPONSE', message);
    }

    const status = response.status;
    const text = WebServiceApi.readText(response.body);
    const took = elapsed(started);
    const blank = NetText.isBlank(text);
    WebServiceHttpLog.response(this.logger, operation, status, took, blank ? '<empty>' : text);

    if (blank) {
      WebServiceHttpLog.error(this.logger, operation, `Empty response (${response.reasonPhrase})`, took);
      return WebServiceApi.errorBody(String(status), `Empty response from Web Service (${response.reasonPhrase})`);
    }

    let parsed: JsonObject;
    try {
      parsed = Json.parseObject(text);
    } catch (error) {
      if (!(error instanceof JsonException)) throw error;
      WebServiceHttpLog.error(this.logger, operation, 'Invalid JSON: ' + error.message, took);
      return WebServiceApi.errorBody(String(status), 'Response was not valid JSON: ' + error.message);
    }

    if (status < 200 || status > 299) {
      const wire = EcrWireResponse.parse(parsed);
      if (wire.message !== '' || wire.errorList.length !== 0) {
        WebServiceHttpLog.error(this.logger, operation, `HTTP ${status} — ${wire.displayMessage()}`, took);
        return parsed;
      }
      const reason = response.reasonPhrase !== '' ? response.reasonPhrase : `HTTP ${status}`;
      WebServiceHttpLog.error(this.logger, operation, reason, took);
      return WebServiceApi.errorBody(String(status), reason, status >= 500);
    }

    return parsed;
  }

  /**
   * The body as text, as `ReadAsStringAsync` reads it: no byte order mark, and an
   * invalid byte becomes U+FFFD. One stray byte in a card holder's name must not
   * turn an approved sale into a lost answer, as it does not on Wi-Fi either.
   */
  private static readText(body: string | Uint8Array): string {
    if (typeof body === 'string') return body.startsWith('﻿') ? body.slice(1) : body;
    const bom = body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf;
    return NetText.scrubUtf8(bom ? body.subarray(3) : body);
  }

  private logSigning(body: JsonObject): void {
    if (this.config.secureHashKey === '') {
      this.logger.debug(`[Web Service] calcHash skipped — no ${WebServiceSecureHash.KEY_LABEL} configured`);
      return;
    }
    const hash = body.str(WebServiceSecureHash.FIELD);
    if (hash !== '') WebServiceHttpLog.signing(this.logger, WebServiceSecureHash.compose(body), hash);
  }

  /** The `success: false` envelope that stands in for an answer that never came. */
  private static errorBody(responseCode: string, message: string, outcomeUnknown = true): JsonObject {
    const body = new JsonObject()
      .set('success', false)
      .set('responseCode', responseCode)
      .set('message', message);
    if (outcomeUnknown) body.set('nextStep', WebServiceApi.UNKNOWN_OUTCOME_STEP);
    return body;
  }
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}
