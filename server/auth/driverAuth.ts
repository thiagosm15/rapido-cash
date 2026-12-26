import crypto from "crypto";
import { eq } from "drizzle-orm";
import { users } from "../../drizzle/schema";
import { ONE_YEAR_MS } from "../../shared/const";
import { getDb } from "../db";
import { sdk } from "../_core/sdk";

export function normalizeWhatsapp(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    throw new Error("Informe um número de WhatsApp válido com DDD (10 a 15 dígitos).");
  }
  // Prepend Brazil country code 55 if a standard 10 or 11-digit BR number was entered.
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

export function hashPassword(password: string): string {
  if (password.length < 6) {
    throw new Error("A senha deve ter pelo menos 6 caracteres.");
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export async function registerDriverWithWhatsapp(params: {
  name: string;
  whatsapp: string;
  password: string;
  appVersion?: string | null;
}) {
  const db = await getDb();
  if (!db) {
    throw new Error("Banco de dados indisponível no servidor.");
  }

  const cleanName = params.name.trim();
  if (cleanName.length < 2) {
    throw new Error("Informe seu nome completo.");
  }

  const normalizedWhatsapp = normalizeWhatsapp(params.whatsapp);
  const passwordHash = hashPassword(params.password);

  const existing = await db
    .select()
    .from(users)
    .where(eq(users.whatsapp, normalizedWhatsapp))
    .limit(1);

  if (existing[0]) {
    throw new Error("Este WhatsApp já está cadastrado. Use a opção Entrar.");
  }

  const openId = `wa_${normalizedWhatsapp}`;
  const now = new Date();

  const [inserted] = await db.insert(users).values({
    openId,
    name: cleanName,
    whatsapp: normalizedWhatsapp,
    passwordHash,
    loginMethod: "whatsapp",
    isBlocked: 0,
    appVersion: params.appVersion?.trim() || null,
    lastSeenAt: now,
    lastSignedIn: now,
  });

  const userId = Number((inserted as any).insertId);
  const sessionToken = await sdk.createSessionToken(openId, {
    name: cleanName,
    expiresInMs: ONE_YEAR_MS,
  });

  return {
    sessionToken,
    user: {
      id: userId,
      openId,
      name: cleanName,
      email: null as string | null,
      whatsapp: normalizedWhatsapp,
      loginMethod: "whatsapp",
      lastSignedIn: now.toISOString(),
    },
  };
}

export async function loginDriverWithWhatsapp(params: {
  whatsapp: string;
  password: string;
  appVersion?: string | null;
}) {
  const db = await getDb();
  if (!db) {
    throw new Error("Banco de dados indisponível no servidor.");
  }

  const normalizedWhatsapp = normalizeWhatsapp(params.whatsapp);
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.whatsapp, normalizedWhatsapp))
    .limit(1);

  const user = rows[0];
  if (!user || !verifyPassword(params.password, user.passwordHash)) {
    throw new Error("WhatsApp ou senha incorretos.");
  }

  if (user.isBlocked) {
    throw new Error("Sua conta está bloqueada. Entre em contato com o suporte do Rápido Cash.");
  }

  const now = new Date();
  await db
    .update(users)
    .set({
      lastSignedIn: now,
      lastSeenAt: now,
      ...(params.appVersion?.trim() ? { appVersion: params.appVersion.trim() } : {}),
    })
    .where(eq(users.id, user.id));

  const sessionToken = await sdk.createSessionToken(user.openId, {
    name: user.name || "",
    expiresInMs: ONE_YEAR_MS,
  });

  return {
    sessionToken,
    user: {
      id: user.id,
      openId: user.openId,
      name: user.name,
      email: user.email,
      whatsapp: user.whatsapp,
      loginMethod: user.loginMethod ?? "whatsapp",
      lastSignedIn: now.toISOString(),
    },
  };
}

export async function reportDriverDevice(params: {
  userId: number;
  appVersion?: string | null;
  expoPushToken?: string | null;
  whatsapp?: string | null;
}) {
  const db = await getDb();
  if (!db) return { ok: false };

  const updates: Record<string, unknown> = {
    lastSeenAt: new Date(),
  };
  if (params.appVersion?.trim()) {
    updates.appVersion = params.appVersion.trim().slice(0, 32);
  }
  if (params.expoPushToken?.trim()) {
    updates.expoPushToken = params.expoPushToken.trim().slice(0, 255);
  }
  if (params.whatsapp?.trim()) {
    try {
      updates.whatsapp = normalizeWhatsapp(params.whatsapp);
    } catch {
      // Ignore malformed optional WhatsApp update.
    }
  }

  await db.update(users).set(updates).where(eq(users.id, params.userId));
  return { ok: true };
}
