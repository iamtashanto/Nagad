export interface NagadBridgeClientOptions {
  /** HTTPS origin and optional path prefix of a private merchant bridge. */
  baseUrl: string | URL;
  /** Server-side bridge bearer token. */
  token: string;
  /** Total request budget in milliseconds. Defaults to 20 seconds. */
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

export interface NagadBridgeCheckout {
  paymentId: string;
  orderId: string;
  redirectUrl: string;
  simulated?: boolean;
}

export interface NagadBridgePayment {
  paymentId: string;
  orderId: string;
  amount: string;
  currency: "BDT";
  paid: boolean;
  status: string;
  transactionId: string | null;
  simulated?: boolean;
}

export class NagadBridgeError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`Nagad bridge request failed (${status}): ${code}`);
    this.name = "NagadBridgeError";
  }
}

function decodeObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  throw new NagadBridgeError(502, "invalid_response");
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function amountString(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{1,10}(?:\.\d{1,2})?$/.test(value) && /[1-9]/.test(value);
}

/** Fetch-only client for a private merchant bridge. Import on the server or in an Edge worker. */
export function createNagadBridgeClient(options: NagadBridgeClientOptions) {
  const base = new URL(options.baseUrl);
  const loopback = /^127\.0\.0\.1$|^localhost$|^\[::1\]$/.test(base.hostname);
  if (
    (base.protocol !== "https:" && !(base.protocol === "http:" && loopback)) ||
    base.username || base.password || base.search || base.hash
  ) {
    throw new TypeError("The bridge URL must be HTTPS, or HTTP on loopback for local testing.");
  }
  if (!/^[!-~]{32,256}$/.test(options.token)) {
    throw new TypeError("A valid bridge token is required.");
  }
  const timeoutMs = options.timeoutMs ?? 20_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
    throw new TypeError("timeoutMs must be an integer between 1 and 300000.");
  }
  const root = base.href.replace(/\/+$/, "");
  const authorization = `Bearer ${options.token}`;
  const fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);

  async function post(endpoint: "create" | "verify" | "reconcile", payload: object) {
    const response = await fetcher(`${root}/v1/payments/${endpoint}`, {
      method: "POST",
      redirect: "error",
      headers: { authorization, "content-type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(payload),
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const raw = data && typeof data === "object" && "error" in data ? data.error : undefined;
      const code = typeof raw === "string" && /^[a-z_]{1,64}$/.test(raw) ? raw : "bridge_error";
      throw new NagadBridgeError(response.status, code);
    }
    return decodeObject(data);
  }

  async function payment(endpoint: "verify" | "reconcile", paymentId: string): Promise<NagadBridgePayment> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(paymentId)) {
      throw new TypeError("A valid paymentId is required.");
    }
    const row = await post(endpoint, { paymentId });
    if (
      row.paymentId !== paymentId || !nonEmpty(row.orderId) || !amountString(row.amount) ||
      row.currency !== "BDT" || typeof row.paid !== "boolean" || !nonEmpty(row.status) ||
      (row.paid && row.status !== "Success") ||
      !(row.transactionId === null || nonEmpty(row.transactionId))
    ) {
      throw new NagadBridgeError(502, "invalid_response");
    }
    return {
      paymentId, orderId: row.orderId, amount: row.amount, currency: "BDT",
      paid: row.paid, status: row.status, transactionId: row.transactionId,
      ...(row.simulated === true ? { simulated: true } : {}),
    };
  }

  return {
    async create(order: {
      orderId: string;
      amount: string;
      options?: { clientType?: "PC_WEB" | "MOBILE_WEB" | "MOBILE_APP" | "WALLET_WEB_VIEW" };
    }): Promise<NagadBridgeCheckout> {
      if (!/^[A-Za-z0-9]{5,20}$/.test(order.orderId) || !amountString(order.amount)) {
        throw new TypeError("A valid orderId and positive decimal BDT amount are required.");
      }
      const row = await post("create", order);
      if (row.orderId !== order.orderId || !nonEmpty(row.paymentId) ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(row.paymentId) || !nonEmpty(row.redirectUrl)) {
        throw new NagadBridgeError(502, "invalid_response");
      }
      let hosted: URL;
      try {
        hosted = new URL(row.redirectUrl);
      } catch {
        throw new NagadBridgeError(502, "invalid_response");
      }
      if (hosted.username || hosted.password ||
          (hosted.protocol !== "https:" && !(row.simulated === true && loopback && hosted.origin === base.origin))) {
        throw new NagadBridgeError(502, "invalid_response");
      }
      return {
        orderId: order.orderId, paymentId: row.paymentId, redirectUrl: hosted.href,
        ...(row.simulated === true ? { simulated: true } : {}),
      };
    },
    verify: (paymentId: string) => payment("verify", paymentId),
    reconcile: (paymentId: string) => payment("reconcile", paymentId),
  };
}
