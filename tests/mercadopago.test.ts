import crypto from "crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  validateMercadoPagoWebhookSignature,
} from "../server/mercadopago/crypto";
import {
  completeOAuthCallback,
  getDriverDashboard,
  getMercadoPagoStatus,
  startOAuthForUser,
  handleMercadoPagoWebhook,
  mapMpOrderStatusToChargeStatus,
  recordCashCharge,
  updateDriverSettings,
  createPixCharge,
} from "../server/mercadopago/service";
import {
  loginDriverWithWhatsapp,
  registerDriverWithWhatsapp,
} from "../server/auth/driverAuth";
import {
  compareSemver,
  getAdminOverview,
  setDriverBlocked,
  setPlatformPixFee,
} from "../server/admin/service";
import { getDb } from "../server/db";
import { charges, mpAccounts, users } from "../drizzle/schema";

function signWebhook(params: {
  secret: string;
  dataId?: string;
  requestId?: string;
  ts: string;
}) {
  const parts: string[] = [];
  if (params.dataId) parts.push(`id:${params.dataId.toLowerCase()};`);
  if (params.requestId) parts.push(`request-id:${params.requestId};`);
  parts.push(`ts:${params.ts};`);
  const v1 = crypto.createHmac("sha256", params.secret).update(parts.join("")).digest("hex");
  return `ts=${params.ts},v1=${v1}`;
}

describe("Mercado Pago crypto & webhook signature", () => {
  const originalEncKey = process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY = "unit-test-encryption-key-material-32bytes!";
  });

  afterEach(() => {
    if (originalEncKey === undefined) {
      delete process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY;
    } else {
      process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY = originalEncKey;
    }
  });

  it("encrypts and decrypts OAuth tokens with AES-256-GCM and unique IVs", () => {
    const token = "APP_USR-1234567890-abcdef-production-token";
    const enc1 = encryptSecret(token);
    const enc2 = encryptSecret(token);

    expect(enc1).not.toBe(token);
    expect(enc1).not.toBe(enc2);
    expect(decryptSecret(enc1)).toBe(token);
    expect(decryptSecret(enc2)).toBe(token);
  });

  it("rejects tampered ciphertext", () => {
    const enc = encryptSecret("APP_USR-secret");
    const tampered = `${enc.slice(0, -2)}AA`;
    expect(() => decryptSecret(tampered)).toThrow();
  });

  it("validates official Mercado Pago HMAC-SHA256 webhook signature and lowercases data.id", () => {
    const secret = "mp-webhook-signing-secret-prod";
    const xSignature = signWebhook({
      secret,
      dataId: "ORD01TESTCASE99",
      requestId: "req-abc-123",
      ts: "1735171200",
    });

    expect(
      validateMercadoPagoWebhookSignature({
        secret,
        dataId: "ORD01TESTCASE99",
        xRequestId: "req-abc-123",
        xSignature,
      }),
    ).toBe(true);

    expect(
      validateMercadoPagoWebhookSignature({
        secret,
        dataId: "ORD01TESTCASE99",
        xRequestId: "req-tampered",
        xSignature,
      }),
    ).toBe(false);

    expect(
      validateMercadoPagoWebhookSignature({
        secret: "",
        dataId: "ORD01TESTCASE99",
        xRequestId: "req-abc-123",
        xSignature,
      }),
    ).toBe(false);
  });

  it("maps Mercado Pago QR Order statuses accurately", () => {
    expect(mapMpOrderStatusToChargeStatus({ id: "1", status: "processed" })).toBe("paid");
    expect(
      mapMpOrderStatusToChargeStatus({
        id: "2",
        status: "created",
        transactions: { payments: [{ id: "p1", status: "approved" }] },
      }),
    ).toBe("paid");
    expect(mapMpOrderStatusToChargeStatus({ id: "3", status: "action_required" })).toBe("pending");
    expect(mapMpOrderStatusToChargeStatus({ id: "4", status: "canceled" })).toBe("canceled");
    expect(mapMpOrderStatusToChargeStatus({ id: "5", status: "expired" })).toBe("expired");
    expect(mapMpOrderStatusToChargeStatus({ id: "6", status: "refunded" })).toBe("refunded");
  });
});

describe("Mercado Pago & Driver DB flows (isolated DB)", () => {
  const originalWebhookSecret = process.env.RAPIDO_CASH_MP_WEBHOOK_SECRET;
  const originalEncKey = process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY = "isolated-db-test-key-32-bytes-seed";
    process.env.RAPIDO_CASH_MP_WEBHOOK_SECRET = "isolated-webhook-secret-value";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWebhookSecret === undefined) {
      delete process.env.RAPIDO_CASH_MP_WEBHOOK_SECRET;
    } else {
      process.env.RAPIDO_CASH_MP_WEBHOOK_SECRET = originalWebhookSecret;
    }
    if (originalEncKey === undefined) {
      delete process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY;
    } else {
      process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY = originalEncKey;
    }
  });

  it("starts with zeroed dashboard, disconnected MP account, and filters history strictly by enabled apps", async () => {
    const db = await getDb();
    if (!db) {
      throw new Error("Isolated test database must be configured");
    }

    const openId = `test-driver-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const [inserted] = await db.insert(users).values({ openId, name: "Motorista Teste" });
    const userId = Number((inserted as any).insertId);

    const mpStatus = await getMercadoPagoStatus(userId);
    expect(mpStatus.connected).toBe(false);

    const emptyDashboard = await getDriverDashboard(userId);
    expect(emptyDashboard.todayTotalCents).toBe(0);
    expect(emptyDashboard.todayRidesCount).toBe(0);
    expect(emptyDashboard.averageTicketCents).toBe(0);
    expect(emptyDashboard.lastPaidCharge).toBeNull();
    expect(emptyDashboard.historyByApp).toEqual([]);

    // Enable 99 and RapidoCar; keep LOG Urbano off.
    await updateDriverSettings(userId, {
      enabledApps: { "99": true, RapidoCar: true, "LOG Urbano": false },
      dailyGoalCents: 30000,
    });

    await recordCashCharge({ userId, amountCents: 2500, appName: "99" });
    await recordCashCharge({ userId, amountCents: 4000, appName: "LOG Urbano" });

    const filteredDashboard = await getDriverDashboard(userId);
    expect(filteredDashboard.todayTotalCents).toBe(2500);
    expect(filteredDashboard.todayRidesCount).toBe(1);
    expect(filteredDashboard.averageTicketCents).toBe(2500);
    expect(filteredDashboard.settings.dailyGoalCents).toBe(30000);
    expect(filteredDashboard.historyByApp).toHaveLength(1);
    expect(filteredDashboard.historyByApp[0]).toMatchObject({
      name: "99",
      rides: 1,
      totalCents: 2500,
    });

    // Turning 99 off removes it immediately from history.
    await updateDriverSettings(userId, {
      enabledApps: { "99": false, RapidoCar: true, "LOG Urbano": false },
    });
    const afterToggleOff = await getDriverDashboard(userId);
    expect(afterToggleOff.historyByApp).toEqual([]);
    expect(afterToggleOff.todayTotalCents).toBe(0);
  });

  it("rejects unsigned webhooks with 401 and reconciles valid order webhooks to paid via MP API", async () => {
    const db = await getDb();
    if (!db) {
      throw new Error("Isolated test database must be configured");
    }

    const openId = `test-webhook-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const [inserted] = await db.insert(users).values({ openId, name: "Motorista Webhook" });
    const userId = Number((inserted as any).insertId);

    await updateDriverSettings(userId, { enabledApps: { RapidoCar: true } });

    await db.insert(mpAccounts).values({
      userId,
      mpUserId: "99887766",
      accessTokenEncrypted: encryptSecret("APP_USR-mock-seller-token"),
      expiresAt: new Date(Date.now() + 3600_000),
      externalPosId: "RC001",
      status: "connected",
    });

    const chargeId = `rc_test_${Date.now()}`;
    const mpOrderId = `ORD01${Date.now()}`;
    await db.insert(charges).values({
      id: chargeId,
      userId,
      amountCents: 3850,
      method: "pix",
      status: "pending",
      appName: "RapidoCar",
      mpOrderId,
      qrData: "00020126580014BR.GOV.BCB.PIX",
    });

    // 1. Invalid signature must fail closed with HTTP 401.
    const rejected = await handleMercadoPagoWebhook({
      xSignature: "ts=1735171200,v1=" + "0".repeat(64),
      xRequestId: "req-invalid",
      queryDataId: mpOrderId,
      queryType: "order",
      body: { type: "order", data: { id: mpOrderId } },
    });
    expect(rejected.httpStatus).toBe(401);
    expect(rejected.ok).toBe(false);

    // 2. Valid signature reconciles authoritative order from MP API and marks charge paid.
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: mpOrderId,
          status: "processed",
          status_detail: "accredited",
          transactions: {
            payments: [{ id: "PAY_12345", status: "processed", status_detail: "accredited" }],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const validSignature = signWebhook({
      secret: process.env.RAPIDO_CASH_MP_WEBHOOK_SECRET!,
      dataId: mpOrderId,
      requestId: "req-valid-1",
      ts: "1735171201",
    });

    const accepted = await handleMercadoPagoWebhook({
      xSignature: validSignature,
      xRequestId: "req-valid-1",
      queryDataId: mpOrderId,
      queryType: "order",
      body: { type: "order", action: "order.processed", data: { id: mpOrderId } },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(accepted).toEqual({ httpStatus: 200, ok: true, status: "processed" });

    const dash = await getDriverDashboard(userId);
    expect(dash.todayTotalCents).toBe(3850);
    expect(dash.todayRidesCount).toBe(1);
    expect(dash.lastPaidCharge?.method).toBe("pix");
    expect(dash.lastPaidCharge?.mpPaymentId).toBe("PAY_12345");
  });


  it("reconnects the same Mercado Pago account without duplicates and tolerates oversized OAuth fields", async () => {
    const db = await getDb();
    if (!db) {
      throw new Error("Isolated test database must be configured");
    }

    const originalClientId = process.env.RAPIDO_CASH_MP_CLIENT_ID;
    const originalClientSecret = process.env.RAPIDO_CASH_MP_CLIENT_SECRET;
    process.env.RAPIDO_CASH_MP_CLIENT_ID = "test-mp-client-id";
    process.env.RAPIDO_CASH_MP_CLIENT_SECRET = "test-mp-client-secret";

    try {
      const openId = `test-reconnect-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const [inserted] = await db.insert(users).values({ openId, name: "Motorista Reconexao" });
      const userId = Number((inserted as any).insertId);
      const mpUserId = `77${String(Date.now()).slice(-8)}`;
      const oversizedScope = `offline_access read write ${"scope_".repeat(60)}`;

      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });

      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.endsWith("/oauth/token")) {
          return json({
            access_token: `APP_USR-mock-${Date.now()}-access`,
            token_type: "bearer",
            expires_in: 15552000,
            scope: oversizedScope,
            user_id: mpUserId,
            refresh_token: "APP_USR-mock-refresh",
            public_key: "APP_USR-mock-public-key",
            live_mode: true,
          });
        }
        if (url.endsWith("/users/me")) {
          return json({ id: Number(mpUserId), nickname: "MOTORISTA_TESTE", email: "motorista@example.com" });
        }
        if (url.endsWith("/pos") && method === "GET") return json({ results: [] });
        if (url.endsWith("/stores/search")) {
          return json({ results: [{ id: 55501, external_id: `RCSTORE${mpUserId}`.slice(0, 40) }] });
        }
        if (url.endsWith("/v2/pos") && method === "POST") {
          return json({ id: 99901, external_id: `RCPOS${mpUserId}`.slice(0, 40) });
        }
        throw new Error(`Unexpected Mercado Pago request in test: ${method} ${url}`);
      });

      const connect = async () => {
        const { authorizeUrl } = await startOAuthForUser({ userId, platform: "native" });
        const state = new URL(authorizeUrl).searchParams.get("state")!;
        return completeOAuthCallback({ code: `code-${state.slice(0, 8)}`, state });
      };

      // First connection inserts the account.
      await connect();
      let rows = await db.select().from(mpAccounts).where(eq(mpAccounts.userId, userId));
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("connected");
      expect(rows[0].mpUserId).toBe(mpUserId);
      expect(rows[0].externalPosId).toBe(`RCPOS${mpUserId}`.slice(0, 40));
      expect((rows[0].scope ?? "").length).toBeLessThanOrEqual(256);

      const fetchesAfterFirst = fetchMock.mock.calls.length;

      // Reconnecting the same account updates the existing row (no duplicate, no new Store/POS).
      await connect();
      rows = await db.select().from(mpAccounts).where(eq(mpAccounts.userId, userId));
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("connected");
      expect(rows[0].mpUserId).toBe(mpUserId);
      expect(rows[0].externalPosId).toBe(`RCPOS${mpUserId}`.slice(0, 40));

      const status = await getMercadoPagoStatus(userId);
      expect(status.connected).toBe(true);
      expect(status.mpUserId).toBe(mpUserId);
      expect(fetchMock.mock.calls.length).toBe(fetchesAfterFirst + 2); // only token + /users/me
    } finally {
      if (originalClientId === undefined) delete process.env.RAPIDO_CASH_MP_CLIENT_ID;
      else process.env.RAPIDO_CASH_MP_CLIENT_ID = originalClientId;
      if (originalClientSecret === undefined) delete process.env.RAPIDO_CASH_MP_CLIENT_SECRET;
      else process.env.RAPIDO_CASH_MP_CLIENT_SECRET = originalClientSecret;
    }
  });

  it("registers and authenticates driver by WhatsApp + password, enforces blocking, and tracks outdated builds", async () => {
    const suffix = String(Date.now()).slice(-8);
    const reg1 = await registerDriverWithWhatsapp({
      name: "Carlos Silva",
      whatsapp: `119${suffix}`,
      password: "senhaSegura123",
      appVersion: "1.0.2",
    });
    expect(reg1.user.whatsapp).toBe(`55119${suffix}`);
    expect(reg1.sessionToken.length).toBeGreaterThan(20);

    const loginOk = await loginDriverWithWhatsapp({
      whatsapp: `(11) 9${suffix}`,
      password: "senhaSegura123",
      appVersion: "1.0.2",
    });
    expect(loginOk.user.id).toBe(reg1.user.id);

    // Register a second driver on a newer build version.
    await registerDriverWithWhatsapp({
      name: "Maria Souza",
      whatsapp: `219${suffix}`,
      password: "outraSenha123",
      appVersion: "1.0.5",
    });

    await setDriverBlocked(reg1.user.id, true);
    await expect(
      loginDriverWithWhatsapp({
        whatsapp: `119${suffix}`,
        password: "senhaSegura123",
      }),
    ).rejects.toThrow(/bloqueada/i);

    await setDriverBlocked(reg1.user.id, false);
    const overview = await getAdminOverview();
    // Other drivers (real or left by earlier runs) may be on a newer build, so only check that
    // the newest registered version is at least 1.0.5 and that the older 1.0.2 is outdated.
    expect(overview.latestAppVersion).not.toBeNull();
    expect(compareSemver(overview.latestAppVersion ?? "0.0.0", "1.0.5")).toBeGreaterThanOrEqual(0);
    expect(compareSemver("1.0.2", "1.0.5")).toBeLessThan(0);
    const carlos = overview.drivers.find((d) => d.id === reg1.user.id);
    expect(carlos?.isOutdated).toBe(true);
    expect(carlos?.isBlocked).toBe(false);
  });

  it("applies live configurable Pix fee with Mercado Pago marketplace_fee split without new build", async () => {
    const db = await getDb();
    if (!db) throw new Error("Isolated DB required");

    await setPlatformPixFee(150); // R$ 1,50 live fee

    const openId = `test-split-${Date.now()}`;
    // Order ids are unique in the database, so each run needs its own pair.
    const orderId = `ORD_SPLIT_${Date.now()}`;
    const paymentId = `PAY_SPLIT_${Date.now()}`;
    const [inserted] = await db.insert(users).values({ openId, name: "Motorista Split" });
    const userId = Number((inserted as any).insertId);

    await db.insert(mpAccounts).values({
      userId,
      mpUserId: "77665544",
      accessTokenEncrypted: encryptSecret("APP_USR-seller-split-token"),
      expiresAt: new Date(Date.now() + 3600_000),
      externalPosId: "RCSPLIT01",
      status: "connected",
    });

    let capturedPayload: any = null;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_url, init) => {
      capturedPayload = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          id: orderId,
          status: "created",
          status_detail: "created",
          type_response: { qr_data: "00020126580014BR.GOV.BCB.PIX.SPLIT" },
          transactions: { payments: [{ id: paymentId, status: "created" }] },
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    });

    const created = await createPixCharge({
      userId,
      amountCents: 2500, // R$ 25,00 ride
      appName: "99",
    });

    expect(created.amountCents).toBe(2500);
    expect(created.feeCents).toBe(150);
    expect(created.totalAmountCents).toBe(2650);
    expect(capturedPayload.total_amount).toBe("26.50");
    expect(capturedPayload.marketplace_fee).toBe("1.50");
    expect(capturedPayload.items).toHaveLength(2);
    expect(capturedPayload.items[0].unit_price).toBe("25.00");
    expect(capturedPayload.items[1].unit_price).toBe("1.50");
  });
});
