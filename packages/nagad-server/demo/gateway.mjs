import { createNagad } from "../dist/index.js";
import {
  NagadSimulator,
  generateSimulatorKeys,
} from "../dist/demo-simulator.js";
import { checkoutOperations } from "../bridge/checkout.mjs";

export async function openGateway(origin) {
  const keys = generateSimulatorKeys();
  const simulator = new NagadSimulator(
    keys,
    (id) => `${origin}/checkout?paymentId=${id}`,
  );
  const gateway = await simulator.start(0);
  try {
    const client = createNagad({
      merchantId: "DEMO00000000001",
      merchantPrivateKey: keys.merchant.privateKey,
      pgPublicKey: keys.pg.publicKey,
      baseUrl: gateway.url,
      serverIp: "127.0.0.1",
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          redirect: "error",
          signal: AbortSignal.timeout(6000),
        }),
    });
    await client.init();
    return {
      operations: checkoutOperations(client, client.sessionStore, origin, {
        localRedirect: true,
      }),
      chooseOutcome: (paymentId, decision) =>
        simulator.chooseOutcome(
          paymentId,
          {
            approve: "Success",
            decline: "Failed",
            cancel: "Cancelled",
          }[decision],
        ),
    };
  } catch (error) {
    await gateway.close();
    throw error;
  }
}
