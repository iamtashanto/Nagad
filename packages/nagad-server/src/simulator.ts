import { generateSimulatorKeys, NagadSimulator } from "nagad-simulator";

export interface NagadLocalSimulator {
  baseUrl: string;
  merchantPrivateKey: string;
  gatewayPublicKey: string;
  chooseOutcome(paymentReferenceId: string, outcome: "Success" | "Failed" | "Cancelled"): void;
  close(): Promise<void>;
}

/** Starts the loopback-only Nagad simulator with newly generated merchant and gateway keys. */
export async function startNagadSimulator(options: {
  checkoutUrl: (paymentReferenceId: string) => string;
  signatureAlgorithm?: "SHA256" | "SHA1";
}): Promise<NagadLocalSimulator> {
  const keys = generateSimulatorKeys();
  const simulator = new NagadSimulator(keys, options.checkoutUrl, options.signatureAlgorithm);
  const gateway = await simulator.start(0);
  return {
    baseUrl: gateway.url,
    merchantPrivateKey: keys.merchant.privateKey,
    gatewayPublicKey: keys.pg.publicKey,
    chooseOutcome: (ref, outcome) => simulator.chooseOutcome(ref, outcome),
    close: gateway.close,
  };
}
