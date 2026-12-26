import { and, desc, eq, gte, isNull } from "drizzle-orm";
import {
  charges,
  driverSettings,
  mpAccounts,
  mpOauthStates,
  mpWebhookEvents,
  platformConfig,
  pushBroadcasts,
  type ChargeRecord,
  type MpAccount,
} from "../../drizzle/schema";
import { getDb } from "../db";
import * as mpClient from "./client";
import {
  APP_CATALOG,
  createDefaultEnabledApps,
  getMercadoPagoServerConfig,
  normalizeEnabledApps,
} from "./config";
import {
  decryptSecret,
  encryptSecret,
  generateChargeReference,
  generateRandomState,
  validateMercadoPagoWebhookSignature,
} from "./crypto";

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000; // 5 minutes
const PIX_EXPIRATION_MS = 15 * 60 * 1000; // 15 minutes
const BRT_OFFSET_MS = -3 * 60 * 60 * 1000; // America/Sao_Paulo (UTC-3)
const MAX_EXPIRES_IN_SEC = 8 * 365 * 24 * 60 * 60; // Keep timestamps inside MySQL TIMESTAMP range.

/**
 * Column limits of mp_accounts. Values from Mercado Pago (e.g. `scope`) can exceed them,
 * which previously made the INSERT fail with "Data too long" and left the account disconnected.
 */
const MP_ACCOUNT_LIMITS = {
  mpUserId: 64,
  mpEmail: 320,
  mpNickname: 128,
  publicKey: 256,
  scope: 256,
  storeId: 64,
  externalStoreId: 64,
  posId: 64,
  externalPosId: 64,
} as const;

function fitVarchar(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.length > max ? text.slice(0, max) : text;
}

function computeTokenExpiresAt(expiresInSec: unknown): Date {
  const seconds = Number(expiresInSec);
  const safeSeconds =
    Number.isFinite(seconds) && seconds > 60
      ? Math.min(Math.floor(seconds), MAX_EXPIRES_IN_SEC)
      : 180 * 24 * 60 * 60;
  return new Date(Date.now() + safeSeconds * 1000);
}

function isDuplicateEntryError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  const causeCode = (error as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "ER_DUP_ENTRY" || causeCode === "ER_DUP_ENTRY";
}

/**
 * Server-only diagnostic logging. Never logs tokens, e-mails or request bodies.
 */
export function logServerError(context: string, error: unknown) {
  const err = error as { code?: string; sqlMessage?: string; message?: string } | null;
  const code = err?.code ?? (error as { cause?: { code?: string } } | null)?.cause?.code ?? "unknown";
  const detail = String(err?.sqlMessage ?? err?.message ?? "unknown error")
    .split("\n")[0]
    .slice(0, 200);
  console.error(`[MercadoPago] ${context} failed (code=${code}): ${detail}`);
}

function requireDb(db: Awaited<ReturnType<typeof getDb>>) {
  if (!db) {
    throw new Error("Banco de dados indisponível no servidor.");
  }
  return db;
}

/**
 * Returns the UTC timestamp corresponding to 00:00:00 of the current day in BRT (UTC-3).
 */
export function getStartOfTodayBrt(now = new Date()): Date {
  const shifted = new Date(now.getTime() + BRT_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - BRT_OFFSET_MS);
}

export const DEFAULT_PIX_FEE_CENTS = 100; // R$ 1,00

export async function getPlatformPixFeeCents(): Promise<number> {
  const db = await getDb();
  if (!db) return DEFAULT_PIX_FEE_CENTS;
  const rows = await db
    .select()
    .from(platformConfig)
    .where(eq(platformConfig.id, 1))
    .limit(1);
  if (!rows[0]) return DEFAULT_PIX_FEE_CENTS;
  return Math.max(0, rows[0].pixFeeCents);
}

export function mapMpOrderStatusToChargeStatus(
  order: mpClient.MpQrOrderResponse,
): "pending" | "paid" | "canceled" | "expired" | "refunded" {
  const status = (order.status ?? "").toLowerCase();
  const detail = (order.status_detail ?? "").toLowerCase();
  const paymentStatus = (order.transactions?.payments?.[0]?.status ?? "").toLowerCase();
  const paymentDetail = (order.transactions?.payments?.[0]?.status_detail ?? "").toLowerCase();

  if (status === "refunded" || paymentStatus === "refunded") {
    return "refunded";
  }
  if (
    status === "processed" ||
    detail === "accredited" ||
    paymentStatus === "processed" ||
    paymentStatus === "approved" ||
    paymentDetail === "accredited"
  ) {
    return "paid";
  }
  if (status === "canceled" || status === "cancelled" || paymentStatus === "canceled") {
    return "canceled";
  }
  if (status === "expired" || paymentStatus === "expired") {
    return "expired";
  }
  return "pending";
}

export async function getDriverSettings(userId: number) {
  const db = requireDb(await getDb());
  const rows = await db
    .select()
    .from(driverSettings)
    .where(eq(driverSettings.userId, userId))
    .limit(1);

  if (!rows[0]) {
    return {
      enabledApps: createDefaultEnabledApps(),
      dailyGoalCents: null as number | null,
    };
  }

  let parsedApps: unknown = null;
  try {
    parsedApps = JSON.parse(rows[0].enabledAppsJson);
  } catch {
    parsedApps = null;
  }

  return {
    enabledApps: normalizeEnabledApps(parsedApps),
    dailyGoalCents: rows[0].dailyGoalCents ?? null,
  };
}

export async function updateDriverSettings(
  userId: number,
  input: {
    enabledApps?: Record<string, boolean>;
    dailyGoalCents?: number | null;
  },
) {
  const db = requireDb(await getDb());
  const current = await getDriverSettings(userId);
  const nextEnabledApps = input.enabledApps
    ? normalizeEnabledApps(input.enabledApps)
    : current.enabledApps;
  const nextDailyGoalCents =
    input.dailyGoalCents !== undefined ? input.dailyGoalCents : current.dailyGoalCents;

  await db
    .insert(driverSettings)
    .values({
      userId,
      enabledAppsJson: JSON.stringify(nextEnabledApps),
      dailyGoalCents: nextDailyGoalCents,
    })
    .onDuplicateKeyUpdate({
      set: {
        enabledAppsJson: JSON.stringify(nextEnabledApps),
        dailyGoalCents: nextDailyGoalCents,
      },
    });

  return {
    enabledApps: nextEnabledApps,
    dailyGoalCents: nextDailyGoalCents,
  };
}

export async function getMercadoPagoStatus(userId: number) {
  const cfg = getMercadoPagoServerConfig();
  const db = requireDb(await getDb());
  const rows = await db
    .select()
    .from(mpAccounts)
    .where(eq(mpAccounts.userId, userId))
    .limit(1);

  const account = rows[0];
  const connected = Boolean(account && account.status === "connected");

  return {
    connected,
    oauthConfigured: cfg.oauthConfigured,
    webhookSecretConfigured: cfg.webhookSecretConfigured,
    oauthRedirectUri: cfg.oauthRedirectUri,
    webhookUrl: cfg.webhookUrl,
    mpUserId: connected ? account.mpUserId : null,
    mpEmail: connected ? account.mpEmail : null,
    mpNickname: connected ? account.mpNickname : null,
    externalPosId: connected ? account.externalPosId : null,
    liveMode: connected ? Boolean(account.liveMode) : true,
    connectedAt: connected ? account.connectedAt.toISOString() : null,
  };
}

export async function startOAuthForUser(params: {
  userId: number;
  platform: "native" | "web";
  returnOrigin?: string;
}) {
  const cfg = getMercadoPagoServerConfig();
  if (!cfg.oauthConfigured) {
    throw new Error(
      "As credenciais produtivas do Mercado Pago ainda não estão carregadas neste ambiente do servidor.",
    );
  }

  const db = requireDb(await getDb());
  const state = generateRandomState(32);
  const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS);

  const safeReturnOrigin =
    params.platform === "web" && params.returnOrigin && /^https?:\/\/[^/\s]+$/i.test(params.returnOrigin)
      ? params.returnOrigin
      : null;

  await db.insert(mpOauthStates).values({
    state,
    userId: params.userId,
    platform: params.platform,
    returnOrigin: safeReturnOrigin,
    expiresAt,
  });

  const authorizeUrl = mpClient.buildAuthorizationUrl({
    clientId: cfg.clientId,
    redirectUri: cfg.oauthRedirectUri,
    state,
  });

  return { authorizeUrl };
}

export async function completeOAuthCallback(params: { code: string; state: string }) {
  const cfg = getMercadoPagoServerConfig();
  if (!cfg.oauthConfigured) {
    throw new Error("Credenciais OAuth do Mercado Pago não configuradas no servidor.");
  }

  const db = requireDb(await getDb());
  const now = new Date();

  const rows = await db
    .select()
    .from(mpOauthStates)
    .where(and(eq(mpOauthStates.state, params.state), isNull(mpOauthStates.consumedAt)))
    .limit(1);

  const stateRow = rows[0];
  if (!stateRow || stateRow.expiresAt.getTime() < now.getTime()) {
    throw new Error("Autorização expirada ou inválida. Tente conectar novamente no Rápido Cash.");
  }

  // Mark state consumed atomically to prevent replay.
  const [updateResult] = await db
    .update(mpOauthStates)
    .set({ consumedAt: now })
    .where(and(eq(mpOauthStates.state, params.state), isNull(mpOauthStates.consumedAt)));

  if (!updateResult || (updateResult as any).affectedRows === 0) {
    throw new Error("Esta autorização já foi utilizada.");
  }

  const tokenData = await mpClient.exchangeAuthorizationCode({
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    code: params.code,
    redirectUri: cfg.oauthRedirectUri,
  });

  const mpUserId = String(tokenData.user_id);
  const safeMpUserId = fitVarchar(mpUserId, MP_ACCOUNT_LIMITS.mpUserId);
  if (!safeMpUserId) {
    throw new Error("O Mercado Pago não retornou a identificação da conta autorizada.");
  }
  let mpEmail: string | null = null;
  let mpNickname: string | null = null;

  try {
    const profile = await mpClient.getSellerProfile(tokenData.access_token);
    mpEmail = fitVarchar(profile.email, MP_ACCOUNT_LIMITS.mpEmail);
    mpNickname = fitVarchar(profile.nickname, MP_ACCOUNT_LIMITS.mpNickname);
  } catch (error) {
    logServerError("seller profile", error);
    // Seller profile enrichment is non-fatal.
  }

  const existingRows = await db
    .select()
    .from(mpAccounts)
    .where(eq(mpAccounts.userId, stateRow.userId))
    .limit(1);
  const existing = existingRows[0];
  const sameSeller = Boolean(existing && existing.mpUserId === safeMpUserId);

  let provisioned: mpClient.ProvisionedPos | null = null;
  try {
    provisioned = await mpClient.ensureStoreAndPos({
      accessToken: tokenData.access_token,
      mpUserId: safeMpUserId,
      // Reconnecting the same seller reuses its existing Rapido Cash store/POS.
      existingExternalPosId: sameSeller ? existing?.externalPosId ?? null : null,
      existingStoreId: sameSeller ? existing?.storeId ?? null : null,
      existingExternalStoreId: sameSeller ? existing?.externalStoreId ?? null : null,
      existingPosId: sameSeller ? existing?.posId ?? null : null,
    });
  } catch (error) {
    logServerError("store/pos provisioning", error);
    // Store/POS can still be provisioned lazily on first QR creation or configured in Ajustes.
  }

  const expiresAt = computeTokenExpiresAt(tokenData.expires_in);
  const accessTokenEncrypted = encryptSecret(tokenData.access_token);
  const refreshTokenEncrypted = tokenData.refresh_token
    ? encryptSecret(tokenData.refresh_token)
    : null;

  const normalized = {
    mpUserId: safeMpUserId,
    mpEmail,
    mpNickname,
    publicKey: fitVarchar(tokenData.public_key, MP_ACCOUNT_LIMITS.publicKey),
    scope: fitVarchar(tokenData.scope, MP_ACCOUNT_LIMITS.scope),
    liveMode: tokenData.live_mode === false ? 0 : 1,
    accessTokenEncrypted,
    refreshTokenEncrypted,
    expiresAt,
    storeId: provisioned?.storeId ?? null,
    externalStoreId: provisioned?.externalStoreId ?? null,
    posId: provisioned?.posId ?? null,
    externalPosId: provisioned?.externalPosId ?? null,
    status: "connected" as const,
    connectedAt: now,
  };

  // One row per driver: update the existing row instead of inserting a duplicate.
  // A fallback INSERT covers a row created concurrently between the SELECT and UPDATE.
  const updateExisting = async () =>
    db.update(mpAccounts).set(normalized).where(eq(mpAccounts.userId, stateRow.userId));

  if (existing) {
    await updateExisting();
  } else {
    try {
      await db.insert(mpAccounts).values({ userId: stateRow.userId, ...normalized });
    } catch (error) {
      if (!isDuplicateEntryError(error)) throw error;
      await updateExisting();
    }
  }

  return {
    userId: stateRow.userId,
    platform: stateRow.platform as "native" | "web",
    returnOrigin: stateRow.returnOrigin,
    mpUserId: safeMpUserId,
  };
}

export async function disconnectMercadoPago(userId: number) {
  const db = requireDb(await getDb());
  await db.delete(mpAccounts).where(eq(mpAccounts.userId, userId));
  return { disconnected: true };
}

export async function updateExternalPosId(userId: number, externalPosId: string) {
  const clean = externalPosId.trim();
  if (!/^[A-Za-z0-9_-]{2,40}$/.test(clean)) {
    throw new Error("Informe um external_pos_id alfanumérico válido (2 a 40 caracteres).");
  }
  const db = requireDb(await getDb());
  const rows = await db
    .select()
    .from(mpAccounts)
    .where(and(eq(mpAccounts.userId, userId), eq(mpAccounts.status, "connected")))
    .limit(1);

  if (!rows[0]) {
    throw new Error("Conecte sua conta do Mercado Pago antes de definir o caixa.");
  }

  await db
    .update(mpAccounts)
    .set({ externalPosId: clean })
    .where(eq(mpAccounts.userId, userId));

  return { externalPosId: clean };
}

async function getValidSellerAccountAndToken(
  userId: number,
): Promise<{ account: MpAccount; accessToken: string }> {
  const db = requireDb(await getDb());
  const rows = await db
    .select()
    .from(mpAccounts)
    .where(and(eq(mpAccounts.userId, userId), eq(mpAccounts.status, "connected")))
    .limit(1);

  const account = rows[0];
  if (!account) {
    throw new Error("Conta do Mercado Pago não conectada. Autorize sua conta nos Ajustes.");
  }

  const needsRefresh = account.expiresAt.getTime() - Date.now() < TOKEN_REFRESH_BUFFER_MS;
  if (!needsRefresh) {
    return {
      account,
      accessToken: decryptSecret(account.accessTokenEncrypted),
    };
  }

  if (!account.refreshTokenEncrypted) {
    throw new Error("A autorização do Mercado Pago expirou. Reconecte sua conta nos Ajustes.");
  }

  const cfg = getMercadoPagoServerConfig();
  const refreshed = await mpClient.refreshAccessToken({
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    refreshToken: decryptSecret(account.refreshTokenEncrypted),
  });

  const newExpiresAt = new Date(Date.now() + (Number(refreshed.expires_in) || 180 * 86400) * 1000);
  const accessTokenEncrypted = encryptSecret(refreshed.access_token);
  const refreshTokenEncrypted = refreshed.refresh_token
    ? encryptSecret(refreshed.refresh_token)
    : account.refreshTokenEncrypted;

  await db
    .update(mpAccounts)
    .set({
      accessTokenEncrypted,
      refreshTokenEncrypted,
      expiresAt: newExpiresAt,
    })
    .where(eq(mpAccounts.userId, userId));

  return {
    account: {
      ...account,
      accessTokenEncrypted,
      refreshTokenEncrypted,
      expiresAt: newExpiresAt,
    },
    accessToken: refreshed.access_token,
  };
}

export async function createPixCharge(params: {
  userId: number;
  amountCents: number;
  appName?: string | null;
  sourcePackage?: string | null;
  splitPart?: number | null;
  splitGroupId?: string | null;
}) {
  if (!Number.isInteger(params.amountCents) || params.amountCents < 1) {
    throw new Error("Informe um valor de corrida maior que zero.");
  }

  const db = requireDb(await getDb());
  const { account, accessToken } = await getValidSellerAccountAndToken(params.userId);

  const provisioned = await mpClient.ensureStoreAndPos({
    accessToken,
    mpUserId: account.mpUserId,
    existingExternalPosId: account.externalPosId,
    existingStoreId: account.storeId,
    existingExternalStoreId: account.externalStoreId,
    existingPosId: account.posId,
  });

  if (provisioned.externalPosId !== account.externalPosId || provisioned.storeId !== account.storeId) {
    await db
      .update(mpAccounts)
      .set({
        storeId: provisioned.storeId,
        externalStoreId: provisioned.externalStoreId,
        posId: provisioned.posId,
        externalPosId: provisioned.externalPosId,
      })
      .where(eq(mpAccounts.userId, params.userId));
  }

  const chargeId = generateChargeReference();
  const feeCents = await getPlatformPixFeeCents();
  const totalAmountCents = params.amountCents + feeCents;
  const description = params.splitPart
    ? `Corrida Rapido Cash (Parte ${params.splitPart}/2)`
    : params.appName
      ? `Corrida ${params.appName} - Rapido Cash`
      : "Corrida Rapido Cash";

  const order = await mpClient.createDynamicQrOrder({
    accessToken,
    externalPosId: provisioned.externalPosId,
    amountCents: params.amountCents,
    feeCents,
    externalReference: chargeId,
    description,
    expirationIso: "PT15M",
  });

  const expiresAt = new Date(Date.now() + PIX_EXPIRATION_MS);

  await db.insert(charges).values({
    id: chargeId,
    userId: params.userId,
    amountCents: params.amountCents,
    feeCents,
    totalAmountCents,
    method: "pix",
    status: "pending",
    appName: params.appName ?? null,
    sourcePackage: params.sourcePackage ?? null,
    splitPart: params.splitPart ?? null,
    splitGroupId: params.splitGroupId ?? null,
    mpOrderId: order.orderId,
    mpPaymentId: order.paymentId,
    mpStatus: order.status,
    mpStatusDetail: order.statusDetail,
    qrData: order.qrData,
    expiresAt,
  });

  return {
    id: chargeId,
    amountCents: params.amountCents,
    feeCents,
    totalAmountCents,
    method: "pix" as const,
    status: "pending" as const,
    appName: params.appName ?? null,
    mpOrderId: order.orderId,
    qrData: order.qrData,
    expiresAt: expiresAt.toISOString(),
    createdAt: new Date().toISOString(),
  };
}

export async function syncChargeWithMercadoPago(charge: ChargeRecord): Promise<ChargeRecord> {
  if (charge.method !== "pix" || !charge.mpOrderId || charge.status !== "pending") {
    return charge;
  }

  const db = requireDb(await getDb());
  const { accessToken } = await getValidSellerAccountAndToken(charge.userId);
  const order = await mpClient.getOrderById({ accessToken, orderId: charge.mpOrderId });
  const mappedStatus = mapMpOrderStatusToChargeStatus(order);
  const mpPaymentId = order.transactions?.payments?.[0]?.id ?? charge.mpPaymentId;
  const mpStatus = order.status ?? charge.mpStatus;
  const mpStatusDetail = order.status_detail ?? charge.mpStatusDetail;

  if (mappedStatus === "pending") {
    await db
      .update(charges)
      .set({ mpPaymentId, mpStatus, mpStatusDetail })
      .where(eq(charges.id, charge.id));
    return { ...charge, mpPaymentId, mpStatus, mpStatusDetail };
  }

  const paidAt = mappedStatus === "paid" ? new Date() : charge.paidAt;
  await db
    .update(charges)
    .set({
      status: mappedStatus,
      mpPaymentId,
      mpStatus,
      mpStatusDetail,
      paidAt,
    })
    .where(and(eq(charges.id, charge.id), eq(charges.status, "pending")));

  const refreshed = await db
    .select()
    .from(charges)
    .where(eq(charges.id, charge.id))
    .limit(1);

  return refreshed[0] ?? { ...charge, status: mappedStatus, paidAt, mpPaymentId, mpStatus, mpStatusDetail };
}

export async function getChargeStatus(params: {
  userId: number;
  chargeId: string;
  forceRefresh?: boolean;
}) {
  const db = requireDb(await getDb());
  const rows = await db
    .select()
    .from(charges)
    .where(and(eq(charges.id, params.chargeId), eq(charges.userId, params.userId)))
    .limit(1);

  let charge = rows[0];
  if (!charge) {
    throw new Error("Cobrança não encontrada.");
  }

  if (params.forceRefresh && charge.status === "pending" && charge.mpOrderId) {
    charge = await syncChargeWithMercadoPago(charge);
  }

  return serializeCharge(charge);
}

export async function cancelPixCharge(params: { userId: number; chargeId: string }) {
  const db = requireDb(await getDb());
  const rows = await db
    .select()
    .from(charges)
    .where(and(eq(charges.id, params.chargeId), eq(charges.userId, params.userId)))
    .limit(1);

  const charge = rows[0];
  if (!charge) {
    throw new Error("Cobrança não encontrada.");
  }

  if (charge.status !== "pending") {
    return serializeCharge(charge);
  }

  if (charge.mpOrderId) {
    try {
      const { accessToken } = await getValidSellerAccountAndToken(params.userId);
      await mpClient.cancelOrder({ accessToken, orderId: charge.mpOrderId });
    } catch {
      // Order may already be expired or canceled on Mercado Pago.
    }
  }

  await db
    .update(charges)
    .set({ status: "canceled", mpStatus: "canceled" })
    .where(and(eq(charges.id, charge.id), eq(charges.status, "pending")));

  const updated = await db.select().from(charges).where(eq(charges.id, charge.id)).limit(1);
  return serializeCharge(updated[0] ?? { ...charge, status: "canceled" });
}

export async function recordCashCharge(params: {
  userId: number;
  amountCents: number;
  appName?: string | null;
  sourcePackage?: string | null;
}) {
  if (!Number.isInteger(params.amountCents) || params.amountCents < 1) {
    throw new Error("Informe um valor de corrida maior que zero.");
  }

  const db = requireDb(await getDb());
  const id = generateChargeReference();
  const paidAt = new Date();

  await db.insert(charges).values({
    id,
    userId: params.userId,
    amountCents: params.amountCents,
    feeCents: 0,
    totalAmountCents: params.amountCents,
    method: "cash",
    status: "paid",
    appName: params.appName ?? null,
    sourcePackage: params.sourcePackage ?? null,
    paidAt,
  });

  const saved = await db.select().from(charges).where(eq(charges.id, id)).limit(1);
  return serializeCharge(saved[0]!);
}

export async function getDriverDashboard(userId: number) {
  const db = requireDb(await getDb());
  const settings = await getDriverSettings(userId);
  const pixFeeCents = await getPlatformPixFeeCents();
  const startOfToday = getStartOfTodayBrt();

  const latestBroadcastRows = await db
    .select()
    .from(pushBroadcasts)
    .orderBy(desc(pushBroadcasts.createdAt))
    .limit(1);
  const latestBroadcast = latestBroadcastRows[0]
    ? {
        id: latestBroadcastRows[0].id,
        title: latestBroadcastRows[0].title,
        body: latestBroadcastRows[0].body,
        createdAt: latestBroadcastRows[0].createdAt.toISOString(),
      }
    : null;

  const paidRows = await db
    .select()
    .from(charges)
    .where(and(eq(charges.userId, userId), eq(charges.status, "paid"), gte(charges.paidAt, startOfToday)))
    .orderBy(desc(charges.paidAt));

  // Filter out any ride belonging to an app currently turned OFF in Ajustes.
  const visiblePaid = paidRows.filter(
    (row) => !row.appName || Boolean(settings.enabledApps[row.appName]),
  );

  const todayTotalCents = visiblePaid.reduce((sum, row) => sum + row.amountCents, 0);
  const todayRidesCount = visiblePaid.length;
  const averageTicketCents = todayRidesCount > 0 ? Math.round(todayTotalCents / todayRidesCount) : 0;
  const lastPaidCharge = visiblePaid[0] ? serializeCharge(visiblePaid[0]) : null;

  const historyByApp = APP_CATALOG.filter((app) => Boolean(settings.enabledApps[app.name]))
    .map((app) => {
      const appRows = visiblePaid.filter((row) => row.appName === app.name);
      return {
        name: app.name,
        color: app.color,
        rides: appRows.length,
        totalCents: appRows.reduce((sum, row) => sum + row.amountCents, 0),
      };
    })
    .filter((entry) => entry.rides > 0);

  return {
    todayTotalCents,
    todayRidesCount,
    averageTicketCents,
    lastPaidCharge,
    historyByApp,
    recentCharges: visiblePaid.slice(0, 20).map(serializeCharge),
    settings,
    pixFeeCents,
    latestBroadcast,
  };
}

export async function handleMercadoPagoWebhook(params: {
  xSignature: string | undefined;
  xRequestId: string | undefined;
  queryDataId: string | undefined;
  queryType: string | undefined;
  body: any;
}): Promise<{ httpStatus: number; ok: boolean; status: string }> {
  const cfg = getMercadoPagoServerConfig();
  const db = requireDb(await getDb());

  const topic = String(params.queryType || params.body?.type || params.body?.topic || "unknown");
  const action = params.body?.action ? String(params.body.action) : null;
  const dataId = String(params.queryDataId || params.body?.data?.id || params.body?.id || "");
  const mpUserId = params.body?.user_id ? String(params.body.user_id) : null;

  // Fail closed: never trust webhook payloads without a valid configured secret + signature.
  if (!cfg.webhookSecretConfigured) {
    await db.insert(mpWebhookEvents).values({
      requestId: params.xRequestId ?? null,
      topic,
      action,
      resourceId: dataId || "missing",
      mpUserId,
      signatureValid: 0,
      processedStatus: "unconfigured",
    });
    return { httpStatus: 503, ok: false, status: "webhook_secret_not_configured" };
  }

  const signatureValid = validateMercadoPagoWebhookSignature({
    xSignature: params.xSignature,
    xRequestId: params.xRequestId,
    dataId: params.queryDataId || params.body?.data?.id,
    secret: cfg.webhookSecret,
  });

  if (!signatureValid) {
    await db.insert(mpWebhookEvents).values({
      requestId: params.xRequestId ?? null,
      topic,
      action,
      resourceId: dataId || "missing",
      mpUserId,
      signatureValid: 0,
      processedStatus: "rejected",
    });
    return { httpStatus: 401, ok: false, status: "invalid_signature" };
  }

  // Handle OAuth account unlinking notifications.
  if (topic === "mp-connect" && mpUserId && action?.toLowerCase().includes("unlink")) {
    await db.delete(mpAccounts).where(eq(mpAccounts.mpUserId, mpUserId));
    await db.insert(mpWebhookEvents).values({
      requestId: params.xRequestId ?? null,
      topic,
      action,
      resourceId: dataId || mpUserId,
      mpUserId,
      signatureValid: 1,
      processedStatus: "unlinked",
    });
    return { httpStatus: 200, ok: true, status: "unlinked" };
  }

  // Handle Order (QR Code) notifications.
  if ((topic === "order" || topic === "orders") && dataId) {
    const externalReference =
      typeof params.body?.data?.external_reference === "string"
        ? params.body.data.external_reference
        : null;

    let matchingRows = await db
      .select()
      .from(charges)
      .where(eq(charges.mpOrderId, dataId))
      .limit(1);

    if (!matchingRows[0] && externalReference) {
      matchingRows = await db
        .select()
        .from(charges)
        .where(eq(charges.id, externalReference))
        .limit(1);
    }

    const charge = matchingRows[0];
    if (!charge) {
      await db.insert(mpWebhookEvents).values({
        requestId: params.xRequestId ?? null,
        topic,
        action,
        resourceId: dataId,
        mpUserId,
        signatureValid: 1,
        processedStatus: "ignored_unknown_order",
      });
      return { httpStatus: 200, ok: true, status: "ignored_unknown_order" };
    }

    try {
      await syncChargeWithMercadoPago(charge);
      await db.insert(mpWebhookEvents).values({
        requestId: params.xRequestId ?? null,
        topic,
        action,
        resourceId: dataId,
        mpUserId,
        signatureValid: 1,
        processedStatus: "processed",
      });
      return { httpStatus: 200, ok: true, status: "processed" };
    } catch {
      await db.insert(mpWebhookEvents).values({
        requestId: params.xRequestId ?? null,
        topic,
        action,
        resourceId: dataId,
        mpUserId,
        signatureValid: 1,
        processedStatus: "sync_error",
      });
      // Return 500 so Mercado Pago retries the webhook automatically.
      return { httpStatus: 500, ok: false, status: "sync_error" };
    }
  }

  await db.insert(mpWebhookEvents).values({
    requestId: params.xRequestId ?? null,
    topic,
    action,
    resourceId: dataId || "none",
    mpUserId,
    signatureValid: 1,
    processedStatus: "ignored",
  });
  return { httpStatus: 200, ok: true, status: "ignored" };
}

function serializeCharge(row: ChargeRecord) {
  return {
    id: row.id,
    amountCents: row.amountCents,
    feeCents: row.feeCents ?? 0,
    totalAmountCents: row.totalAmountCents || row.amountCents + (row.feeCents ?? 0),
    method: row.method,
    status: row.status,
    appName: row.appName,
    splitPart: row.splitPart,
    splitGroupId: row.splitGroupId,
    mpOrderId: row.mpOrderId,
    mpPaymentId: row.mpPaymentId,
    mpStatus: row.mpStatus,
    mpStatusDetail: row.mpStatusDetail,
    qrData: row.qrData,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}
