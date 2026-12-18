import { absoluteUrl, identifier } from "./http.mjs";

export function checkoutOperations(
  client,
  sessionStore,
  callbackUrl,
  { localRedirect = false } = {},
) {
  return {
    async create({ orderId, amount, options }) {
      identifier(orderId, /^[a-zA-Z0-9]{5,20}$/);
      const clientType = options.clientType;
      if (clientType !== undefined) {
        identifier(
          clientType,
          /^(PC_WEB|MOBILE_WEB|MOBILE_APP|WALLET_WEB_VIEW)$/,
        );
      }
      const result = await client.checkout.create({
        orderId,
        amount,
        callbackUrl,
        clientType,
      });
      return {
        paymentId: identifier(result.paymentReferenceId),
        orderId: result.orderId,
        redirectUrl: absoluteUrl(result.callBackUrl, {
          loopback: localRedirect,
        }),
      };
    },
    async verify(paymentId) {
      const session = await sessionStore.getSession(paymentId);
      if (!session) return null;
      const result = await client.checkout.verify({
        paymentRefId: paymentId,
        expectedAmount: session.amount,
        expectedOrderId: session.orderId,
      });
      return {
        paymentId: result.paymentRefId,
        orderId: result.orderId,
        amount: result.amount,
        currency: "BDT",
        paid: result.success && result.status === "Success",
        status: result.status,
        transactionId: result.issuerPaymentRefNo ?? null,
      };
    },
  };
}
