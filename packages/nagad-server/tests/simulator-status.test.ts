import { describe, expect, it } from "vitest";
import { createNagad } from "../src/index.js";
import { startNagadSimulator } from "../src/simulator.js";

describe("published Nagad simulator surface", () => {
  it.each(["SHA1", "SHA256"] as const)("completes create, inquiry and verify with %s", async (signatureAlgorithm) => {
    const simulator = await startNagadSimulator({
      signatureAlgorithm,
      checkoutUrl: (ref) => `https://checkout.example.invalid/${ref}`,
    });
    try {
      const client = createNagad({
        merchantId: "DEMO00000000001",
        merchantPrivateKey: simulator.merchantPrivateKey,
        pgPublicKey: simulator.gatewayPublicKey,
        baseUrl: simulator.baseUrl,
        signatureAlgorithm,
      });
      const payment = await client.checkout.create({
        orderId: "DEMO0001",
        amount: "99.25",
        callbackUrl: "https://shop.example.invalid/callback",
      });
      const reference = payment.paymentReferenceId;
      expect((await client.payment.getStatus(reference)).status).toBe("Pending");
      await expect(client.payment.getStatus("DOES_NOT_EXIST")).rejects.toMatchObject({ httpStatus: 404 });
      simulator.chooseOutcome(reference, "Success");
      expect((await client.payment.getStatus(reference)).status).toBe("Success");
      await expect(client.checkout.verify({
        paymentRefId: reference, expectedAmount: "99.25", expectedOrderId: "DEMO0001",
      })).resolves.toMatchObject({ success: true, amount: "99.25" });
    } finally {
      await simulator.close();
    }
  });
});
