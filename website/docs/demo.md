---
title: Try the Nagad payment demo without sandbox
description: Run a simulated Nagad checkout in your browser or use the local SDK demo without real payments, credentials or Redis.
section: Start here
order: 2
---

# Try a Nagad payment without sandbox

[Open the interactive browser demo](../../assets/demo/index.html). Set a BDT amount, create a checkout, and try approval, decline or cancellation. This browser preview illustrates the flow entirely on the page.

## Run the actual SDK locally

Use Node.js 22 or later and run the demo bundled with the server package.

```sh
npx --yes --package=nagad-server@0.1.4 nagad-demo
```

Open the localhost URL printed in your terminal. The local demo uses the real server SDK against a simulated gateway, keeps payment sessions in memory and requires no provider sandbox credentials, Redis or wallet. Everything resets when you stop the process with Ctrl+C.

The local Nagad gateway generates throwaway RSA keys for each run and exercises the SDK signing and verification flow.

You can also run the same demo from the GitHub release archive.

```sh
npx --yes --package=https://github.com/iamtashanto/Nagad/releases/download/v0.1.4/nagad-server-0.1.4.tgz nagad-demo
```

The default port is 8788. Pass `--port 9000` for a different port, or `--port 0` to pick a free port.

## Try your language SDK against the demo

1. Install the package for your language from the [integration guide](../integrations/).
2. Use the `NAGAD_BRIDGE_URL` and `NAGAD_BRIDGE_TOKEN` printed by the demo in your application. The demo serves the same create, verify and reconcile endpoints as the merchant bridge.
3. Create an order with a unique ID and a BDT decimal amount. Visit the returned local checkout URL to select an outcome.
4. Verify the saved reference. Approved payments can return `paid: true` in this simulator; use the result only in local development and tests.

The local demo is loopback-only and does not contact the provider. Use the merchant sandbox and the [going-live guide](../going-live/) for real gateway compatibility.

## Start the simulator in automated tests

The fixture generates merchant and gateway keys and runs a loopback gateway. Select an outcome before calling verify.

```ts
import { createNagad } from "nagad-server";
import { startNagadSimulator } from "nagad-server/simulator";

const simulator = await startNagadSimulator({
  checkoutUrl: (id) => `https://checkout.example.invalid/${id}`,
});
try {
  const client = createNagad({
    merchantId: "DEMO00000000001",
    merchantPrivateKey: simulator.merchantPrivateKey,
    pgPublicKey: simulator.gatewayPublicKey,
    baseUrl: simulator.baseUrl,
  });
  const payment = await client.checkout.create({
    orderId: "ORDER001",
    amount: "125.00",
    callbackUrl: "https://merchant.example.invalid/callback",
  });
  simulator.chooseOutcome(payment.paymentReferenceId, "Success");
  await client.checkout.verify({
    paymentRefId: payment.paymentReferenceId,
    expectedAmount: "125.00",
    expectedOrderId: "ORDER001",
  });
} finally {
  await simulator.close();
}
```
