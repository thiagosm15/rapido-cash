import { index, int, mysqlEnum, mysqlTable, text, timestamp, varchar } from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 * Columns use camelCase to match both database fields and generated types.
 */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  whatsapp: varchar("whatsapp", { length: 32 }).unique(),
  passwordHash: varchar("passwordHash", { length: 256 }),
  isBlocked: int("isBlocked").default(0).notNull(),
  appVersion: varchar("appVersion", { length: 32 }),
  expoPushToken: varchar("expoPushToken", { length: 255 }),
  lastSeenAt: timestamp("lastSeenAt"),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * Per-driver preferences: enabled ride-hailing apps and optional daily goal (in BRL cents).
 */
export const driverSettings = mysqlTable("driver_settings", {
  userId: int("userId").primaryKey(),
  enabledAppsJson: text("enabledAppsJson").notNull(),
  dailyGoalCents: int("dailyGoalCents"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type DriverSettings = typeof driverSettings.$inferSelect;

/**
 * Single-use OAuth state nonces binding Mercado Pago authorization callbacks to a driver.
 */
export const mpOauthStates = mysqlTable(
  "mp_oauth_states",
  {
    state: varchar("state", { length: 128 }).primaryKey(),
    userId: int("userId").notNull(),
    platform: varchar("platform", { length: 16 }).notNull(),
    returnOrigin: varchar("returnOrigin", { length: 512 }),
    expiresAt: timestamp("expiresAt").notNull(),
    consumedAt: timestamp("consumedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("mp_oauth_states_user_idx").on(table.userId)],
);

/**
 * Connected Mercado Pago seller accounts with AES-256-GCM encrypted OAuth tokens.
 */
export const mpAccounts = mysqlTable(
  "mp_accounts",
  {
    userId: int("userId").primaryKey(),
    mpUserId: varchar("mpUserId", { length: 64 }).notNull(),
    mpEmail: varchar("mpEmail", { length: 320 }),
    mpNickname: varchar("mpNickname", { length: 128 }),
    publicKey: varchar("publicKey", { length: 256 }),
    scope: varchar("scope", { length: 256 }),
    liveMode: int("liveMode").default(1).notNull(),
    accessTokenEncrypted: text("accessTokenEncrypted").notNull(),
    refreshTokenEncrypted: text("refreshTokenEncrypted"),
    expiresAt: timestamp("expiresAt").notNull(),
    storeId: varchar("storeId", { length: 64 }),
    externalStoreId: varchar("externalStoreId", { length: 64 }),
    posId: varchar("posId", { length: 64 }),
    externalPosId: varchar("externalPosId", { length: 64 }),
    status: mysqlEnum("status", ["connected", "disconnected", "error"])
      .default("connected")
      .notNull(),
    connectedAt: timestamp("connectedAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [index("mp_accounts_mp_user_idx").on(table.mpUserId)],
);

export type MpAccount = typeof mpAccounts.$inferSelect;

/**
 * Real ride charges (Mercado Pago dynamic QR Pix or confirmed cash).
 * Only rows with status === "paid" count toward today's balance, metrics, and history.
 */
export const charges = mysqlTable(
  "charges",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    userId: int("userId").notNull(),
    amountCents: int("amountCents").notNull(),
    feeCents: int("feeCents").default(0).notNull(),
    totalAmountCents: int("totalAmountCents").default(0).notNull(),
    method: mysqlEnum("method", ["pix", "cash"]).notNull(),
    status: mysqlEnum("status", ["pending", "paid", "canceled", "expired", "refunded"]).notNull(),
    appName: varchar("appName", { length: 64 }),
    sourcePackage: varchar("sourcePackage", { length: 160 }),
    splitPart: int("splitPart"),
    splitGroupId: varchar("splitGroupId", { length: 64 }),
    mpOrderId: varchar("mpOrderId", { length: 96 }).unique(),
    mpPaymentId: varchar("mpPaymentId", { length: 96 }),
    mpStatus: varchar("mpStatus", { length: 64 }),
    mpStatusDetail: varchar("mpStatusDetail", { length: 96 }),
    qrData: text("qrData"),
    expiresAt: timestamp("expiresAt"),
    paidAt: timestamp("paidAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index("charges_user_status_idx").on(table.userId, table.status),
    index("charges_user_paid_at_idx").on(table.userId, table.paidAt),
  ],
);

export type ChargeRecord = typeof charges.$inferSelect;

/**
 * Audit log for received Mercado Pago webhook notifications.
 */
export const mpWebhookEvents = mysqlTable(
  "mp_webhook_events",
  {
    id: int("id").autoincrement().primaryKey(),
    requestId: varchar("requestId", { length: 128 }),
    topic: varchar("topic", { length: 64 }).notNull(),
    action: varchar("action", { length: 64 }),
    resourceId: varchar("resourceId", { length: 128 }).notNull(),
    mpUserId: varchar("mpUserId", { length: 64 }),
    signatureValid: int("signatureValid").notNull(),
    processedStatus: varchar("processedStatus", { length: 64 }).notNull(),
    receivedAt: timestamp("receivedAt").defaultNow().notNull(),
  },
  (table) => [index("mp_webhook_events_resource_idx").on(table.resourceId)],
);

/**
 * Global platform configuration editable in real time from the Admin Panel (no new build required).
 */
export const platformConfig = mysqlTable("platform_config", {
  id: int("id").primaryKey(),
  pixFeeCents: int("pixFeeCents").default(100).notNull(),
  latestAppVersion: varchar("latestAppVersion", { length: 32 }),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/**
 * Admin push broadcast log sent to drivers via Expo Push API.
 */
export const pushBroadcasts = mysqlTable("push_broadcasts", {
  id: int("id").autoincrement().primaryKey(),
  title: varchar("title", { length: 120 }).notNull(),
  body: text("body").notNull(),
  targetCount: int("targetCount").default(0).notNull(),
  sentCount: int("sentCount").default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});
