import crypto from "crypto";

const CIPHER_PREFIX = "v1";
const HKDF_SALT = Buffer.from("rapidocash-mp-oauth-salt-v1", "utf8");
const HKDF_INFO = Buffer.from("rapidocash-mp-aes256gcm-v1", "utf8");

function getEncryptionKey(): Buffer {
  const rawSecret =
    process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.MANUS_JWT_SECRET?.trim() ||
    "";

  if (!rawSecret) {
    throw new Error("Encryption key material is not configured on the server");
  }

  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(rawSecret, "utf8"), HKDF_SALT, HKDF_INFO, 32));
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CIPHER_PREFIX}:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== CIPHER_PREFIX) {
    throw new Error("Invalid encrypted token payload format");
  }
  const [, ivB64, tagB64, ciphertextB64] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ciphertextB64, "base64url")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function generateRandomState(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function generateChargeReference(): string {
  const timestamp = Date.now().toString(36);
  const random = crypto.randomBytes(8).toString("hex");
  return `rc_${timestamp}_${random}`;
}

export type WebhookSignatureParams = {
  xSignature: string | undefined;
  xRequestId: string | undefined;
  dataId: string | undefined;
  secret: string | undefined;
};

/**
 * Validates Mercado Pago webhook HMAC-SHA256 signature (`x-signature: ts=...,v1=...`)
 * using the official manifest format: `id:<lowercase-dataId>;request-id:<xRequestId>;ts:<ts>;`
 * omitting any missing segment.
 */
export function validateMercadoPagoWebhookSignature(params: WebhookSignatureParams): boolean {
  const secret = params.secret?.trim();
  const xSignature = params.xSignature?.trim();
  if (!secret || !xSignature) {
    return false;
  }

  let ts = "";
  let v1 = "";
  for (const part of xSignature.split(",")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    if (key === "ts") ts = value;
    if (key === "v1") v1 = value;
  }

  if (!ts || !v1 || !/^[0-9a-fA-F]{64}$/.test(v1)) {
    return false;
  }

  const segments: string[] = [];
  const dataId = params.dataId?.trim();
  if (dataId) {
    segments.push(`id:${dataId.toLowerCase()};`);
  }
  const requestId = params.xRequestId?.trim();
  if (requestId) {
    segments.push(`request-id:${requestId};`);
  }
  segments.push(`ts:${ts};`);

  const manifest = segments.join("");
  const expectedHex = crypto.createHmac("sha256", secret).update(manifest).digest("hex");

  const expectedBuf = Buffer.from(expectedHex, "hex");
  const receivedBuf = Buffer.from(v1.toLowerCase(), "hex");
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}
