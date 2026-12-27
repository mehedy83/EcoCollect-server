// SSLCommerz integration (sandbox or live via SSLCOMMERZ_IS_LIVE).
// Docs: session API POST /gwprocess/v4/api.php, validation API
// GET /validator/api/validationserverAPI.php?val_id=..., and
// merchant transaction lookup /validator/api/merchantTransIDvalidationAPI.php

export const sslConfig = () => ({
  storeId: process.env.SSLCOMMERZ_STORE_ID,
  storePassword: process.env.SSLCOMMERZ_STORE_PASSWORD,
  isLive: String(process.env.SSLCOMMERZ_IS_LIVE || "").toLowerCase() === "true",
});

export const isSslConfigured = () => {
  const { storeId, storePassword } = sslConfig();
  return Boolean(storeId && storePassword);
};

const baseUrl = () =>
  sslConfig().isLive
    ? "https://securepay.sslcommerz.com"
    : "https://sandbox.sslcommerz.com";

// Creates a payment session; returns the gateway redirect URL.
export const createSslSession = async (params) => {
  const { storeId, storePassword } = sslConfig();
  const body = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePassword,
    ...params,
  });
  const response = await fetch(`${baseUrl()}/gwprocess/v4/api.php`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await response.json().catch(() => null);
  if (!data || data.status !== "SUCCESS" || !data.GatewayPageURL) {
    throw new Error(data?.failedreason || "SSLCommerz could not create a payment session");
  }
  return data;
};

// Server-side verification by val_id (from success callback / IPN).
export const validateByValId = async (valId) => {
  const { storeId, storePassword } = sslConfig();
  const url = new URL(`${baseUrl()}/validator/api/validationserverAPI.php`);
  url.searchParams.set("val_id", valId);
  url.searchParams.set("store_id", storeId);
  url.searchParams.set("store_passwd", storePassword);
  url.searchParams.set("format", "json");
  const response = await fetch(url);
  return response.json().catch(() => null);
};

// Server-side verification by our tran_id (used by GET verify when the
// browser returned to the client success page before/without IPN).
export const validateByTranId = async (tranId) => {
  const { storeId, storePassword } = sslConfig();
  const url = new URL(`${baseUrl()}/validator/api/merchantTransIDvalidationAPI.php`);
  url.searchParams.set("tran_id", tranId);
  url.searchParams.set("store_id", storeId);
  url.searchParams.set("store_passwd", storePassword);
  url.searchParams.set("v", "1");
  url.searchParams.set("format", "json");
  const response = await fetch(url);
  const data = await response.json().catch(() => null);
  // This endpoint wraps results in `element: [...]`.
  if (Array.isArray(data?.element) && data.element.length > 0) return data.element[0];
  return data;
};
