import { and, desc, eq, inArray } from "drizzle-orm";
import {
  charges,
  mpAccounts,
  platformConfig,
  pushBroadcasts,
  users,
} from "../../drizzle/schema";
import { getDb } from "../db";
import { DEFAULT_PIX_FEE_CENTS, getStartOfTodayBrt } from "../mercadopago/service";

function requireDb(db: Awaited<ReturnType<typeof getDb>>) {
  if (!db) {
    throw new Error("Banco de dados indisponível no servidor.");
  }
  return db;
}

/**
 * Compares two semver strings like "1.0.3" and "1.0.10".
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n.replace(/\D/g, ""), 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n.replace(/\D/g, ""), 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function getAdminOverview() {
  const db = requireDb(await getDb());

  const [configRows, allUsers, allMpAccounts, paidPixRows, recentBroadcastRows] = await Promise.all([
    db.select().from(platformConfig).where(eq(platformConfig.id, 1)).limit(1),
    db.select().from(users).orderBy(desc(users.createdAt)),
    db.select().from(mpAccounts),
    db
      .select()
      .from(charges)
      .where(and(eq(charges.method, "pix"), eq(charges.status, "paid"))),
    db.select().from(pushBroadcasts).orderBy(desc(pushBroadcasts.createdAt)).limit(10),
  ]);

  const pixFeeCents = configRows[0]?.pixFeeCents ?? DEFAULT_PIX_FEE_CENTS;
  const mpByUser = new Map(allMpAccounts.map((acc) => [acc.userId, acc]));

  // Detect newest build version across reported drivers (or manual override if higher).
  let latestAppVersion: string | null = configRows[0]?.latestAppVersion?.trim() || null;
  for (const u of allUsers) {
    const v = u.appVersion?.trim();
    if (!v) continue;
    if (!latestAppVersion || compareSemver(v, latestAppVersion) > 0) {
      latestAppVersion = v;
    }
  }

  const drivers = allUsers.map((u) => {
    const mp = mpByUser.get(u.id);
    const mpConnected = Boolean(mp && mp.status === "connected");
    const version = u.appVersion?.trim() || null;
    const isOutdated = Boolean(
      latestAppVersion && (!version || compareSemver(version, latestAppVersion) < 0),
    );
    return {
      id: u.id,
      name: u.name || "Sem nome",
      whatsapp: u.whatsapp || null,
      email: u.email || null,
      loginMethod: u.loginMethod || null,
      mpConnected,
      mpNickname: mpConnected ? mp?.mpNickname || mp?.mpEmail || mp?.mpUserId || null : null,
      isBlocked: Boolean(u.isBlocked),
      appVersion: version,
      isOutdated,
      hasPushToken: Boolean(u.expoPushToken),
      lastSeenAt: u.lastSeenAt ? u.lastSeenAt.toISOString() : u.lastSignedIn.toISOString(),
      createdAt: u.createdAt.toISOString(),
    };
  });

  // Fee totals (BRT boundaries: today, last 7 days, last 30 days)
  const startOfToday = getStartOfTodayBrt();
  const startOfWeek = new Date(startOfToday.getTime() - 6 * 24 * 60 * 60 * 1000);
  const startOfMonth = new Date(startOfToday.getTime() - 29 * 24 * 60 * 60 * 1000);

  let todayFeeCents = 0;
  let weekFeeCents = 0;
  let monthFeeCents = 0;

  for (const row of paidPixRows) {
    const paidAt = row.paidAt ?? row.createdAt;
    const fee = row.feeCents ?? 0;
    if (paidAt >= startOfMonth) monthFeeCents += fee;
    if (paidAt >= startOfWeek) weekFeeCents += fee;
    if (paidAt >= startOfToday) todayFeeCents += fee;
  }

  return {
    pixFeeCents,
    latestAppVersion,
    outdatedCount: drivers.filter((d) => d.isOutdated).length,
    feeStats: {
      todayCents: todayFeeCents,
      weekCents: weekFeeCents,
      monthCents: monthFeeCents,
      totalPaidPixCount: paidPixRows.length,
    },
    drivers,
    recentBroadcasts: recentBroadcastRows.map((b) => ({
      id: b.id,
      title: b.title,
      body: b.body,
      targetCount: b.targetCount,
      sentCount: b.sentCount,
      createdAt: b.createdAt.toISOString(),
    })),
  };
}

export async function setDriverBlocked(userId: number, isBlocked: boolean) {
  const db = requireDb(await getDb());
  await db
    .update(users)
    .set({ isBlocked: isBlocked ? 1 : 0 })
    .where(eq(users.id, userId));
  return { userId, isBlocked };
}

export async function setPlatformPixFee(pixFeeCents: number) {
  if (!Number.isInteger(pixFeeCents) || pixFeeCents < 0 || pixFeeCents > 50_000) {
    throw new Error("Informe uma taxa válida entre R$ 0,00 e R$ 500,00.");
  }
  const db = requireDb(await getDb());
  await db
    .insert(platformConfig)
    .values({ id: 1, pixFeeCents })
    .onDuplicateKeyUpdate({ set: { pixFeeCents } });
  return { pixFeeCents };
}

export async function listAdminCharges(params: {
  driverId?: number | null;
  status?: "all" | "paid" | "pending";
}) {
  const db = requireDb(await getDb());
  const conditions = [];
  if (params.driverId) {
    conditions.push(eq(charges.userId, params.driverId));
  }
  if (params.status === "paid") {
    conditions.push(eq(charges.status, "paid"));
  } else if (params.status === "pending") {
    conditions.push(eq(charges.status, "pending"));
  } else {
    conditions.push(inArray(charges.status, ["paid", "pending"]));
  }

  const [chargeRows, allUsers] = await Promise.all([
    db
      .select()
      .from(charges)
      .where(conditions.length === 1 ? conditions[0] : and(...conditions))
      .orderBy(desc(charges.createdAt))
      .limit(200),
    db.select().from(users),
  ]);

  const userMap = new Map(allUsers.map((u) => [u.id, u]));

  return chargeRows.map((c) => {
    const driver = userMap.get(c.userId);
    return {
      id: c.id,
      driverId: c.userId,
      driverName: driver?.name || `Motorista #${c.userId}`,
      driverWhatsapp: driver?.whatsapp || null,
      amountCents: c.amountCents,
      feeCents: c.feeCents ?? 0,
      totalAmountCents: c.totalAmountCents || c.amountCents + (c.feeCents ?? 0),
      method: c.method,
      status: c.status,
      appName: c.appName,
      mpOrderId: c.mpOrderId,
      paidAt: c.paidAt ? c.paidAt.toISOString() : null,
      createdAt: c.createdAt.toISOString(),
    };
  });
}

export async function sendPushBroadcastToAllDrivers(params: { title: string; body: string }) {
  const title = params.title.trim();
  const body = params.body.trim();
  if (!title || !body) {
    throw new Error("Informe o título e a mensagem do aviso.");
  }

  const db = requireDb(await getDb());
  const allUsers = await db.select().from(users);
  const tokens = allUsers
    .filter((u) => !u.isBlocked && u.expoPushToken && u.expoPushToken.startsWith("ExponentPushToken["))
    .map((u) => u.expoPushToken!);

  let sentCount = 0;

  // Send in batches of 100 via Expo Push API.
  for (let i = 0; i < tokens.length; i += 100) {
    const batch = tokens.slice(i, i + 100).map((to) => ({
      to,
      sound: "default",
      title,
      body,
    }));

    try {
      const response = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) {
        sentCount += batch.length;
      }
    } catch {
      // Keep broadcast log even if push gateway had a transient error.
    }
  }

  await db.insert(pushBroadcasts).values({
    title: title.slice(0, 120),
    body,
    targetCount: tokens.length,
    sentCount,
  });

  return { targetCount: tokens.length, sentCount };
}
