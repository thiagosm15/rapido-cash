const MP_AUTH_BASE = "https://auth.mercadopago.com";
const MP_API_BASE = "https://api.mercadopago.com";
const REQUEST_TIMEOUT_MS = 15_000;

export class MercadoPagoApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "MercadoPagoApiError";
    this.status = status;
    this.code = code;
  }
}

async function mpFetchJson<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    accessToken?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(options.headers ?? {}),
  };

  if (options.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(`${MP_API_BASE}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const apiMessage =
      parsed?.message ||
      parsed?.error_description ||
      parsed?.errors?.[0]?.message ||
      parsed?.error ||
      `Mercado Pago HTTP ${response.status}`;
    const apiCode = parsed?.error || parsed?.errors?.[0]?.code;
    throw new MercadoPagoApiError(String(apiMessage), response.status, apiCode ? String(apiCode) : undefined);
  }

  return parsed as T;
}

export function buildAuthorizationUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(`${MP_AUTH_BASE}/authorization`);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("platform_id", "mp");
  url.searchParams.set("state", params.state);
  url.searchParams.set("redirect_uri", params.redirectUri);
  return url.toString();
}

export type MpTokenResponse = {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope?: string;
  user_id: number | string;
  refresh_token?: string;
  public_key?: string;
  live_mode?: boolean;
};

export async function exchangeAuthorizationCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<MpTokenResponse> {
  return mpFetchJson<MpTokenResponse>("/oauth/token", {
    method: "POST",
    body: {
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code: params.code,
      grant_type: "authorization_code",
      redirect_uri: params.redirectUri,
      test_token: "false",
    },
  });
}

export async function refreshAccessToken(params: {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}): Promise<MpTokenResponse> {
  return mpFetchJson<MpTokenResponse>("/oauth/token", {
    method: "POST",
    body: {
      client_id: params.clientId,
      client_secret: params.clientSecret,
      grant_type: "refresh_token",
      refresh_token: params.refreshToken,
    },
  });
}

export type MpSellerProfile = {
  id: number;
  nickname?: string;
  email?: string;
  first_name?: string;
  last_name?: string;
  site_id?: string;
  address?: {
    address?: string;
    city?: string;
    state?: string;
  };
};

export async function getSellerProfile(accessToken: string): Promise<MpSellerProfile> {
  return mpFetchJson<MpSellerProfile>("/users/me", { accessToken });
}

type MpPosItem = {
  id: number | string;
  name?: string;
  status?: string;
  store_id?: number | string;
  external_store_id?: string;
  external_id?: string;
};

type MpPosSearchResponse = {
  results?: MpPosItem[];
};

type MpStoreItem = {
  id: number | string;
  name?: string;
  external_id?: string;
};

type MpStoreSearchResponse = {
  results?: MpStoreItem[];
};

export type ProvisionedPos = {
  storeId: string | null;
  externalStoreId: string | null;
  posId: string | null;
  externalPosId: string;
};

/**
 * Discovers an existing active POS with `external_id` on the driver's Mercado Pago account,
 * or idempotently provisions a dedicated Rapido Cash Store and POS for dynamic QR orders.
 */
export async function ensureStoreAndPos(params: {
  accessToken: string;
  mpUserId: string;
  existingExternalPosId?: string | null;
  existingStoreId?: string | null;
  existingExternalStoreId?: string | null;
  existingPosId?: string | null;
}): Promise<ProvisionedPos> {
  if (params.existingExternalPosId) {
    return {
      storeId: params.existingStoreId ?? null,
      externalStoreId: params.existingExternalStoreId ?? null,
      posId: params.existingPosId ?? null,
      externalPosId: params.existingExternalPosId,
    };
  }

  const defaultExternalStoreId = `RCSTORE${params.mpUserId}`.slice(0, 40);
  const defaultExternalPosId = `RCPOS${params.mpUserId}`.slice(0, 40);

  // 1. Reuse an existing active POS with external_id if the seller already has one.
  try {
    const posSearch = await mpFetchJson<MpPosSearchResponse>("/pos", {
      accessToken: params.accessToken,
    });
    const candidates = (posSearch.results ?? []).filter(
      (item) => Boolean(item.external_id) && item.status !== "inactive",
    );
    const preferred =
      candidates.find((item) => item.external_id === defaultExternalPosId) ?? candidates[0];
    if (preferred?.external_id) {
      return {
        storeId: preferred.store_id ? String(preferred.store_id) : null,
        externalStoreId: preferred.external_store_id ?? null,
        posId: String(preferred.id),
        externalPosId: preferred.external_id,
      };
    }
  } catch {
    // Continue to store/POS provisioning.
  }

  // 2. Find or create a Store for the seller.
  let storeId: string | null = params.existingStoreId ?? null;
  let externalStoreId: string | null = params.existingExternalStoreId ?? null;

  if (!storeId) {
    try {
      const storeSearch = await mpFetchJson<MpStoreSearchResponse>(
        `/users/${encodeURIComponent(params.mpUserId)}/stores/search`,
        { accessToken: params.accessToken },
      );
      const existingStore =
        (storeSearch.results ?? []).find((s) => s.external_id === defaultExternalStoreId) ??
        storeSearch.results?.[0];
      if (existingStore) {
        storeId = String(existingStore.id);
        externalStoreId = existingStore.external_id ?? null;
      }
    } catch {
      // Proceed to store creation.
    }
  }

  if (!storeId) {
    const createdStore = await mpFetchJson<MpStoreItem>(
      `/users/${encodeURIComponent(params.mpUserId)}/stores`,
      {
        method: "POST",
        accessToken: params.accessToken,
        body: {
          name: "Rapido Cash",
          external_id: defaultExternalStoreId,
          location: {
            street_number: "100",
            street_name: "Avenida Paulista",
            city_name: "São Paulo",
            state_name: "São Paulo",
            latitude: -23.561414,
            longitude: -46.6558819,
            reference: "Caixa móvel Rápido Cash",
          },
        },
      },
    );
    storeId = String(createdStore.id);
    externalStoreId = createdStore.external_id ?? defaultExternalStoreId;
  }

  // 3. Create a PDV POS linked to that Store using v2/pos (fallback to /pos).
  try {
    const createdPos = await mpFetchJson<MpPosItem>("/v2/pos", {
      method: "POST",
      accessToken: params.accessToken,
      headers: { "X-Idempotency-Key": `pos_${defaultExternalPosId}` },
      body: {
        name: "Rapido Cash Caixa",
        store_id: storeId,
        external_id: defaultExternalPosId,
        config: {
          qr: {
            operating_mode: "pdv",
          },
        },
      },
    });
    return {
      storeId,
      externalStoreId,
      posId: String(createdPos.id),
      externalPosId: createdPos.external_id ?? defaultExternalPosId,
    };
  } catch {
    const legacyPos = await mpFetchJson<MpPosItem>("/pos", {
      method: "POST",
      accessToken: params.accessToken,
      body: {
        name: "Rapido Cash Caixa",
        fixed_amount: true,
        store_id: Number(storeId),
        external_id: defaultExternalPosId,
      },
    });
    return {
      storeId,
      externalStoreId,
      posId: String(legacyPos.id),
      externalPosId: legacyPos.external_id ?? defaultExternalPosId,
    };
  }
}

export type MpQrOrderResponse = {
  id: string;
  user_id?: string | number;
  type?: string;
  external_reference?: string;
  total_amount?: string;
  status?: string;
  status_detail?: string;
  transactions?: {
    payments?: Array<{
      id?: string;
      amount?: string;
      paid_amount?: string;
      status?: string;
      status_detail?: string;
    }>;
  };
  type_response?: {
    qr_data?: string;
  };
};

export async function createDynamicQrOrder(params: {
  accessToken: string;
  externalPosId: string;
  amountCents: number;
  feeCents?: number;
  externalReference: string;
  description: string;
  expirationIso?: string;
}): Promise<{
  orderId: string;
  paymentId: string | null;
  qrData: string;
  status: string;
  statusDetail: string | null;
}> {
  if (!Number.isInteger(params.amountCents) || params.amountCents < 1) {
    throw new MercadoPagoApiError("Valor da corrida inválido para geração do QR Code.", 400);
  }

  const feeCents = Number.isInteger(params.feeCents) && (params.feeCents ?? 0) > 0 ? params.feeCents! : 0;
  const totalCents = params.amountCents + feeCents;
  const rideFormatted = (params.amountCents / 100).toFixed(2);
  const totalFormatted = (totalCents / 100).toFixed(2);
  const feeFormatted = (feeCents / 100).toFixed(2);
  const safeDescription = params.description.slice(0, 140);

  const items: Array<{
    title: string;
    unit_price: string;
    quantity: number;
    unit_measure: string;
  }> = [
    {
      title: safeDescription,
      unit_price: rideFormatted,
      quantity: 1,
      unit_measure: "unit",
    },
  ];

  if (feeCents > 0) {
    items.push({
      title: "Taxa de conveniência Rápido Cash",
      unit_price: feeFormatted,
      quantity: 1,
      unit_measure: "unit",
    });
  }

  const orderBody: Record<string, unknown> = {
    type: "qr",
    total_amount: totalFormatted,
    description: safeDescription,
    external_reference: params.externalReference,
    expiration_time: params.expirationIso ?? "PT15M",
    config: {
      qr: {
        external_pos_id: params.externalPosId,
        mode: "dynamic",
      },
    },
    transactions: {
      payments: [
        {
          amount: totalFormatted,
        },
      ],
    },
    items,
  };

  if (feeCents > 0) {
    orderBody.marketplace_fee = feeFormatted;
  }

  const response = await mpFetchJson<MpQrOrderResponse>("/v1/orders", {
    method: "POST",
    accessToken: params.accessToken,
    headers: {
      "X-Idempotency-Key": params.externalReference,
    },
    body: orderBody,
  });

  const qrData = response.type_response?.qr_data?.trim();
  if (!qrData) {
    throw new MercadoPagoApiError(
      "O Mercado Pago não retornou o código QR dinâmico para esta ordem.",
      502,
    );
  }

  return {
    orderId: response.id,
    paymentId: response.transactions?.payments?.[0]?.id ?? null,
    qrData,
    status: response.status ?? "created",
    statusDetail: response.status_detail ?? null,
  };
}

export async function getOrderById(params: {
  accessToken: string;
  orderId: string;
}): Promise<MpQrOrderResponse> {
  return mpFetchJson<MpQrOrderResponse>(`/v1/orders/${encodeURIComponent(params.orderId)}`, {
    accessToken: params.accessToken,
  });
}

export async function cancelOrder(params: {
  accessToken: string;
  orderId: string;
}): Promise<void> {
  try {
    await mpFetchJson(`/v1/orders/${encodeURIComponent(params.orderId)}/cancel`, {
      method: "POST",
      accessToken: params.accessToken,
      headers: {
        "X-Idempotency-Key": `cancel_${params.orderId}`,
      },
    });
  } catch {
    await mpFetchJson(`/v1/orders/${encodeURIComponent(params.orderId)}`, {
      method: "PUT",
      accessToken: params.accessToken,
      body: { status: "canceled" },
    });
  }
}
