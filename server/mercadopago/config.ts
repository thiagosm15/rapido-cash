export const DEFAULT_PRODUCTION_API_URL = "https://terminal-uqstoze4.manus.space";
export const NATIVE_DEEP_LINK_SCHEME = "manuscomrapidocashapp";

export const APP_CATALOG = [
  { name: "99", color: "#F4C84A" },
  { name: "RapidoCar", color: "#4D9EFF" },
  { name: "LOG Urbano", color: "#F38B3D" },
  { name: "MooveCar", color: "#A875F5" },
  { name: "Urbano Norte", color: "#22C55E" },
  { name: "Te Levo", color: "#6ED7E8" },
  { name: "Particular", color: "#F56B6B" },
] as const;

export type AppCatalogName = (typeof APP_CATALOG)[number]["name"];

export function createDefaultEnabledApps(): Record<string, boolean> {
  return Object.fromEntries(APP_CATALOG.map((app) => [app.name, false]));
}

export function normalizeEnabledApps(raw: unknown): Record<string, boolean> {
  const base = createDefaultEnabledApps();
  if (!raw || typeof raw !== "object") return base;
  const input = raw as Record<string, unknown>;
  for (const app of APP_CATALOG) {
    base[app.name] = Boolean(input[app.name]);
  }
  return base;
}

export function getPublicApiBaseUrl(): string {
  const configured = process.env.RAPIDO_CASH_PUBLIC_API_URL?.trim();
  if (configured) {
    return configured.replace(/\/$/, "");
  }
  return DEFAULT_PRODUCTION_API_URL;
}

export function getMercadoPagoServerConfig() {
  const clientId = process.env.RAPIDO_CASH_MP_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.RAPIDO_CASH_MP_CLIENT_SECRET?.trim() ?? "";
  const webhookSecret = process.env.RAPIDO_CASH_MP_WEBHOOK_SECRET?.trim() ?? "";
  const publicApiBaseUrl = getPublicApiBaseUrl();

  return {
    clientId,
    clientSecret,
    webhookSecret,
    publicApiBaseUrl,
    oauthRedirectUri: `${publicApiBaseUrl}/api/mercadopago/oauth/callback`,
    webhookUrl: `${publicApiBaseUrl}/api/mercadopago/webhook`,
    oauthConfigured: Boolean(clientId && clientSecret),
    webhookSecretConfigured: Boolean(webhookSecret),
  };
}
