import { readFile } from "node:fs/promises";
import { EdgeVM } from "@edge-runtime/vm";
import { describe, expect, it, vi } from "vitest";
import { createNagadBridgeClient } from "../src/bridge-client.js";

const token = "test-only-token-for-nagad-bridge-contract";
const checkout = { paymentId: "PAY_DEMO", orderId: "ORDER001", redirectUrl: "https://checkout.example.invalid/test" };
const payment = {
  paymentId: checkout.paymentId, orderId: checkout.orderId,
  amount: "100.25", currency: "BDT", paid: true, status: "Success", transactionId: "TXN1",
};

describe("Fetch-only bridge client", () => {
  it("starts and verifies checkout in a V8 Edge runtime without Node built-ins", async () => {
    const urls: string[] = [];
    const vm = new EdgeVM({
      extend(context) {
        const edge = context as typeof context & { fetch: typeof fetch };
        edge.fetch = async (input, init) => {
          const url = String(input);
          urls.push(url);
          expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
          expect(init?.redirect).toBe("error");
          return Response.json(url.endsWith("/create") ? checkout : payment);
        };
        return edge;
      },
    });
    const bundle = await readFile(new URL("../dist/bridge-client.cjs", import.meta.url), "utf8");
    const result = await vm.evaluate(`
      (async () => {
        const module = { exports: {} };
        ${bundle}
        const bridge = module.exports.createNagadBridgeClient({baseUrl: "https://merchant.example.invalid/private", token: ${JSON.stringify(token)}});
        const checkout = await bridge.create({ orderId: "ORDER001", amount: "100.25" });
        return JSON.stringify(await bridge.verify(checkout.paymentId));
      })()
    `);
    expect(JSON.parse(result)).toEqual(payment);
    expect(urls).toEqual([
      "https://merchant.example.invalid/private/v1/payments/create",
      "https://merchant.example.invalid/private/v1/payments/verify",
    ]);
  });

  it("rejects a mismatched verification and an off-origin HTTP checkout", async () => {
    const mocked = vi.fn<typeof fetch>();
    const bridge = createNagadBridgeClient({ baseUrl: "https://bridge.example.invalid", token, fetch: mocked });
    mocked.mockResolvedValueOnce(Response.json({ ...payment, paymentId: "DIFFERENT" }));
    await expect(bridge.verify("PAY_DEMO")).rejects.toMatchObject({ code: "invalid_response" });
    mocked.mockResolvedValueOnce(Response.json({ ...checkout, redirectUrl: "http://other.example.invalid/test" }));
    await expect(bridge.create({ orderId: "ORDER001", amount: "100.25" })).rejects.toMatchObject({ code: "invalid_response" });
  });
});
