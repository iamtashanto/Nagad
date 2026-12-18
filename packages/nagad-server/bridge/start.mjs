import { readFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import Redis from "ioredis";
import { createNagad } from "../dist/index.js";
import { RedisSessionStore } from "../dist/redis.js";
import { absoluteUrl, createBridge, identifier, requiredEnv } from "./http.mjs";

const token = requiredEnv("BRIDGE_TOKEN");
const callbackUrl = absoluteUrl(requiredEnv("NAGAD_CALLBACK_URL"));
const baseUrl = absoluteUrl(requiredEnv("NAGAD_BASE_URL"), { loopback: true });
const merchantId = identifier(requiredEnv("NAGAD_MERCHANT_ID"));
const serverIp = requiredEnv("NAGAD_SERVER_IP");
if (!isIPv4(serverIp)) throw new Error("NAGAD_SERVER_IP must be an IPv4 address");
const apiVersion = process.env.NAGAD_API_VERSION ?? "v-0.2.0";
const signatureAlgorithm = process.env.NAGAD_SIGNATURE_ALGORITHM ?? "SHA256";
if (!["SHA256", "SHA1"].includes(signatureAlgorithm)) throw new Error("Invalid NAGAD_SIGNATURE_ALGORITHM");
const merchantPrivateKey = await readFile(requiredEnv("NAGAD_PRIVATE_KEY_FILE"));
const pgPublicKey = await readFile(requiredEnv("NAGAD_GATEWAY_PUBLIC_KEY_FILE"));
const namespace = identifier(requiredEnv("BRIDGE_NAMESPACE"));
const redis = new Redis(requiredEnv("REDIS_URL"), {
  lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1,
});
const sessionStore = new RedisSessionStore({ redis, keyPrefix: `nagad-bridge:${namespace}:${apiVersion}:session:` });
const client = createNagad({
  merchantId, serverIp, merchantPrivateKey, pgPublicKey, baseUrl, apiVersion, signatureAlgorithm, sessionStore,
  fetch: (url, init) => fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(8000) }),
});

const server = createBridge({
  token,
  async create({ orderId, amount, options }) {
    identifier(orderId, /^[a-zA-Z0-9]{5,20}$/);
    const clientType = options.clientType;
    if (clientType !== undefined) {
      identifier(clientType, /^(PC_WEB|MOBILE_WEB|MOBILE_APP|WALLET_WEB_VIEW)$/);
    }
    const result = await client.checkout.create({ orderId, amount, callbackUrl, clientType });
    return {
      paymentId: identifier(result.paymentReferenceId),
      orderId: result.orderId,
      redirectUrl: absoluteUrl(result.callBackUrl),
    };
  },
  async verify(paymentId) {
    const session = await sessionStore.getSession(paymentId);
    if (!session) return null;
    const result = await client.checkout.verify({
      paymentRefId: paymentId, expectedAmount: session.amount, expectedOrderId: session.orderId,
    });
    return {
      paymentId: result.paymentRefId, orderId: result.orderId, amount: result.amount,
      currency: "BDT", paid: result.success && result.status === "Success", status: result.status,
      transactionId: result.issuerPaymentRefNo ?? null,
    };
  },
});
await client.init();
await redis.connect();
await redis.ping();
server.listen(Number(process.env.BRIDGE_PORT ?? 8787), process.env.BRIDGE_HOST ?? "127.0.0.1");
