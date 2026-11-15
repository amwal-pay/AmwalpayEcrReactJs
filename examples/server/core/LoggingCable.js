/**
 * Writes the cable steps the serial port itself does not: which COM port was
 * opened, how many bytes went out, and whether any came back.
 */
export class LoggingCable {
  #inner;
  #logger;

  constructor(inner, logger) {
    this.#inner = inner;
    this.#logger = logger;
  }

  endpoint() {
    return this.#inner.endpoint();
  }

  host() {
    return this.#inner.host();
  }

  port() {
    return this.#inner.port();
  }

  async probe(timeout) {
    const problem = await this.#inner.probe(timeout);
    this.#logger.debug(problem === null
      ? `[USB] ${this.#inner.endpoint()} is listed. The COM port stays closed until the sale is written.`
      : `[USB] probe: ${problem}`);
    return problem;
  }

  async exchange(body, timeout) {
    this.#logger.debug(`[USB] writing ${Buffer.byteLength(body)} bytes to ${this.#inner.endpoint()}`);
    try {
      const answer = await this.#inner.exchange(body, timeout);
      this.#logger.debug(`[USB] read ${answer.length} bytes from ${this.#inner.endpoint()}`);
      return answer;
    } catch (error) {
      this.#logger.debug(`[USB] ${this.#inner.endpoint()} — ${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`);
      throw error;
    }
  }
}
