import { randomUUID } from "node:crypto";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RedisSessionStore } from "../src/session/redis-store.js";
import type { PaymentSession } from "../src/types.js";

const redisUrl = process.env.REDIS_URL;

describe.skipIf(!redisUrl)("Redis session store (real Redis)", () => {
  const prefix = `nagad-test:${randomUUID()}:`;
  let redis: Redis;
  let store: RedisSessionStore;
  let peer: RedisSessionStore;

  beforeAll(async () => {
    redis = new Redis(redisUrl!, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await redis.connect();
    await redis.ping();
    store = new RedisSessionStore({ redis, keyPrefix: prefix, tombstoneTtlSeconds: 60 });
    peer = new RedisSessionStore({ redis, keyPrefix: prefix, tombstoneTtlSeconds: 60 });
  });

  afterAll(async () => {
    if (redis) {
      const keys = await redis.keys(prefix + "*");
      if (keys.length) await redis.del(...keys);
      await redis.quit();
    }
  });

  function session(paymentReferenceId: string, orderId: string): PaymentSession {
    return {
      amount: "125.50", currency: "050", createdAt: Date.now(), updatedAt: Date.now(),
      status: "redirected", paymentReferenceId, orderId,
    };
  }

  it("allows one reservation and one concurrent claim", async () => {
    const reservations = await Promise.allSettled([
      store.createSession(session("RESERVE01", "ORDER001"), 60),
      peer.createSession(session("RESERVE02", "ORDER001"), 60),
    ]);
    expect(reservations.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const active = (await store.getSessionByOrderId("ORDER001"))!;
    await expect(peer.createSession(session(active.paymentReferenceId, "OTHER001"), 60)).rejects.toThrow();
    const claims = await Promise.all([
      store.claimSession(active.paymentReferenceId, 30000),
      peer.claimSession(active.paymentReferenceId, 30000),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await store.releaseClaim(active.paymentReferenceId);
    await expect(peer.claimSession(active.paymentReferenceId, 30000)).resolves.toBe(true);
    expect((await store.findStaleSessions(0)).map((row) => row.paymentReferenceId)).toContain(active.paymentReferenceId);
  });

  it("keeps the order index through verification and retains a fulfillment tombstone", async () => {
    await store.createSession(session("PAYMENT001", "ORDER002"), 1);
    await expect(store.markFulfilled("ORDER002")).rejects.toThrow(/verified/);
    await store.claimSession("PAYMENT001", 30000);
    await store.updateSessionStatus("PAYMENT001", "verified");
    expect(await redis.ttl(prefix + "ord:ORDER002")).toBeGreaterThan(60);
    await store.markFulfilled("ORDER002");
    await peer.markFulfilled("ORDER002");
    expect((await peer.getSessionByOrderId("ORDER002"))?.status).toBe("fulfilled");
    const ttl = await redis.ttl(prefix + "ord:ORDER002");
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
    await expect(peer.createSession(session("PAYMENT002", "ORDER002"), 60)).rejects.toThrow();
    await store.deleteSession("PAYMENT001");
    expect(await store.getSessionByOrderId("ORDER002")).toBeNull();
  });
});
