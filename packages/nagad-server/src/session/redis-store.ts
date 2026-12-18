import type { SessionStore } from "./store.js";
import type { PaymentSession, NagadPaymentStatus } from "../types.js";
import {
  NagadDuplicateOrderIdError,
  NagadError,
  NagadSessionNotFoundError,
} from "../errors/index.js";

export interface RedisClientLike {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    ...args: (string | number)[]
  ): Promise<unknown>;
  del(key: string): Promise<number>;
  eval(
    script: string,
    numkeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
  keys?(pattern: string): Promise<string[]>;
  scan?(cursor: string, match: "MATCH", pattern: string, count: "COUNT", size: number): Promise<[string, string[]]>;
}

export class RedisSessionStore implements SessionStore {
  private redis: RedisClientLike;
  private prefix: string;
  private tombstoneTtlSeconds: number;

  constructor(options: {
    redis: RedisClientLike;
    keyPrefix?: string;
    tombstoneTtlSeconds?: number;
  }) {
    this.redis = options.redis;
    this.prefix = options.keyPrefix || "nagad:session:";
    this.tombstoneTtlSeconds = options.tombstoneTtlSeconds || 86400 * 7; // 7 days tombstone
  }

  private sessionKey(paymentRefId: string): string {
    return `${this.prefix}ref:${paymentRefId}`;
  }

  private orderIndexKey(orderId: string): string {
    return `${this.prefix}ord:${orderId}`;
  }

  async createSession(
    session: PaymentSession,
    ttlSeconds: number,
  ): Promise<void> {
    const orderKey = this.orderIndexKey(session.orderId);
    const sessionKey = this.sessionKey(session.paymentReferenceId);
    const serialized = JSON.stringify(session);

    // Atomic Lua script: creates order index with NX, sets session key with EX
    const luaScript = `
      local orderExists = redis.call("EXISTS", KEYS[1])
      if orderExists == 1 or redis.call("EXISTS", KEYS[2]) == 1 then
        return 0
      end
      redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[3])
      redis.call("SET", KEYS[2], ARGV[2], "EX", ARGV[3])
      return 1
    `;

    const result = await this.redis.eval(
      luaScript,
      2,
      orderKey,
      sessionKey,
      session.paymentReferenceId,
      serialized,
      ttlSeconds,
    );

    if (result === 0) {
      throw new NagadDuplicateOrderIdError(
        `Session already exists for orderId '${session.orderId}'. Duplicate order IDs are rejected.`,
      );
    }
  }

  async getSession(paymentRefId: string): Promise<PaymentSession | null> {
    const raw = await this.redis.get(this.sessionKey(paymentRefId));
    if (!raw) return null;
    return JSON.parse(raw);
  }

  async getSessionByOrderId(orderId: string): Promise<PaymentSession | null> {
    const paymentRefId = await this.redis.get(this.orderIndexKey(orderId));
    if (!paymentRefId) return null;
    return this.getSession(paymentRefId);
  }

  async claimSession(
    paymentRefId: string,
    leaseDurationMs: number,
  ): Promise<boolean> {
    const sessionKey = this.sessionKey(paymentRefId);
    const now = Date.now();
    const leaseUntil = now + leaseDurationMs;

    // Atomic Lua script: grants claim only if status is 'redirected' or lease is expired
    const luaScript = `
      local raw = redis.call("GET", KEYS[1])
      if not raw then
        return 0
      end
      local session = cjson.decode(raw)
      local now = tonumber(ARGV[1])
      local isAvailable = (session.status == "redirected") or 
        (session.status == "verifying" and session.claimLeaseUntil and tonumber(session.claimLeaseUntil) < now)

      if isAvailable then
        session.status = "verifying"
        session.claimLeaseUntil = tonumber(ARGV[2])
        session.updatedAt = now
        redis.call("SET", KEYS[1], cjson.encode(session), "KEEPTTL")
        return 1
      else
        return 0
      end
    `;

    const result = await this.redis.eval(
      luaScript,
      1,
      sessionKey,
      now,
      leaseUntil,
    );
    return result === 1;
  }

  async releaseClaim(paymentRefId: string): Promise<void> {
    const sessionKey = this.sessionKey(paymentRefId);
    const now = Date.now();

    const luaScript = `
      local raw = redis.call("GET", KEYS[1])
      if not raw then return 0 end
      local session = cjson.decode(raw)
      if session.status == "verifying" then
        session.status = "redirected"
        session.claimLeaseUntil = nil
        session.updatedAt = tonumber(ARGV[1])
        redis.call("SET", KEYS[1], cjson.encode(session), "KEEPTTL")
        return 1
      end
      return 0
    `;

    await this.redis.eval(luaScript, 1, sessionKey, now);
  }

  async updateSessionStatus(
    paymentRefId: string,
    status: NagadPaymentStatus,
    patch?: Partial<PaymentSession>,
  ): Promise<void> {
    const session = await this.getSession(paymentRefId);
    if (!session) {
      throw new NagadSessionNotFoundError(paymentRefId);
    }

    const isTerminal = status === "fulfilled" || status === "failed" || status === "cancelled";
    const ttl = isTerminal ? this.tombstoneTtlSeconds : 86400;
    const updated = await this.redis.eval(
      `
      local raw = redis.call("GET", KEYS[1])
      if not raw then return 0 end
      local session = cjson.decode(raw)
      if session.orderId ~= ARGV[1] then return 0 end
      local current = redis.call("GET", KEYS[2])
      if current and current ~= session.paymentReferenceId then return 0 end
      for key, value in pairs(cjson.decode(ARGV[5])) do
        if key ~= "orderId" and key ~= "paymentReferenceId" then
          session[key] = value
        end
      end
      session.status = ARGV[2]
      session.updatedAt = tonumber(ARGV[3])
      if session.status ~= "verifying" then session.claimLeaseUntil = nil end
      redis.call("SET", KEYS[1], cjson.encode(session), "EX", ARGV[4])
      redis.call("SET", KEYS[2], session.paymentReferenceId, "EX", ARGV[4])
      return 1
      `,
      2,
      this.sessionKey(paymentRefId),
      this.orderIndexKey(session.orderId),
      session.orderId,
      status,
      Date.now(),
      ttl,
      JSON.stringify(patch ?? {}),
    );
    if (updated !== 1) throw new NagadSessionNotFoundError(paymentRefId);
  }

  async markFulfilled(orderId: string): Promise<void> {
    const paymentRefId = await this.redis.get(this.orderIndexKey(orderId));
    if (!paymentRefId) {
      throw new NagadSessionNotFoundError(`orderId:${orderId}`);
    }

    const result = await this.redis.eval(
      `
      local raw = redis.call("GET", KEYS[1])
      if not raw or redis.call("GET", KEYS[2]) ~= ARGV[1] then return 0 end
      local session = cjson.decode(raw)
      if session.status == "fulfilled" then return 1 end
      if session.status ~= "verified" then return -1 end
      session.status = "fulfilled"
      session.fulfilledAt = tonumber(ARGV[2])
      session.updatedAt = session.fulfilledAt
      session.claimLeaseUntil = nil
      redis.call("SET", KEYS[1], cjson.encode(session), "EX", ARGV[3])
      redis.call("EXPIRE", KEYS[2], ARGV[3])
      return 1
      `,
      2,
      this.sessionKey(paymentRefId),
      this.orderIndexKey(orderId),
      paymentRefId,
      Date.now(),
      this.tombstoneTtlSeconds,
    );
    if (result === 0) throw new NagadSessionNotFoundError(paymentRefId);
    if (result !== 1) throw new NagadError("Only a verified payment can be marked fulfilled.", "NAGAD_PAYMENT_NOT_VERIFIED");
  }

  async findStaleSessions(olderThanMs: number): Promise<PaymentSession[]> {
    if (!this.redis.scan) return [];
    const cutoff = Date.now() - olderThanMs;
    const pattern = this.prefix.replace(/[\\*?\[\]]/g, "\\$&") + "ref:*";
    const stale = new Map<string, PaymentSession>();
    let cursor = "0";
    do {
      const [next, keys] = await this.redis.scan(cursor, "MATCH", pattern, "COUNT", 100);
      cursor = next;
      for (const raw of await Promise.all(keys.map((key) => this.redis.get(key)))) {
        if (!raw) continue;
        const session = JSON.parse(raw) as PaymentSession;
        if ((session.status === "verifying" || session.status === "verified") && session.updatedAt <= cutoff) {
          stale.set(session.paymentReferenceId, session);
        }
      }
    } while (cursor !== "0");

    return [...stale.values()];
  }

  async deleteSession(paymentRefId: string): Promise<void> {
    const session = await this.getSession(paymentRefId);
    if (!session) return;
    await this.redis.eval(
      `
      if redis.call("GET", KEYS[2]) == ARGV[1] then
        redis.call("DEL", KEYS[2])
      end
      return redis.call("DEL", KEYS[1])
      `,
      2,
      this.sessionKey(paymentRefId),
      this.orderIndexKey(session.orderId),
      paymentRefId,
    );
  }
}
