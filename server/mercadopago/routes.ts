import type { Express, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { NATIVE_DEEP_LINK_SCHEME } from "./config";
import { completeOAuthCallback, handleMercadoPagoWebhook, logServerError } from "./service";

function firstQueryString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

/**
 * Only non-sensitive, fixed reasons leave the server. Raw errors (SQL, API, tokens) stay in logs.
 */
function sanitizeOAuthError(value: string | undefined): string {
  const code = (value ?? "").toLowerCase();
  if (code.includes("denied") || code.includes("cancel")) return "canceled";
  return "oauth_failed";
}

export function registerMercadoPagoRoutes(app: Express) {
  const oauthCallbackLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    ipv6Subnet: false,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { xForwardedForHeader: false, forwardedHeader: false },
  });

  const webhookLimit = rateLimit({
    windowMs: 60_000,
    limit: 300,
    ipv6Subnet: false,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { xForwardedForHeader: false, forwardedHeader: false },
  });

  app.get("/api/mercadopago/oauth/callback", oauthCallbackLimit, async (req: Request, res: Response) => {
    const code = firstQueryString(req.query.code);
    const state = firstQueryString(req.query.state);
    const oauthError = firstQueryString(req.query.error);

    if (oauthError) {
      res.redirect(
        302,
        `${NATIVE_DEEP_LINK_SCHEME}://mp-callback?status=error&reason=${sanitizeOAuthError(oauthError)}`,
      );
      return;
    }

    if (!code || !state) {
      const deepLink = `${NATIVE_DEEP_LINK_SCHEME}://mp-callback?status=error&reason=missing_params`;
      res.redirect(302, deepLink);
      return;
    }

    try {
      const result = await completeOAuthCallback({ code, state });

      if (result.platform === "web" && result.returnOrigin) {
        res.redirect(302, `${result.returnOrigin}/?mp_status=connected`);
        return;
      }

      const deepLink = `${NATIVE_DEEP_LINK_SCHEME}://mp-callback?status=connected`;
      res.redirect(302, deepLink);
    } catch (error) {
      logServerError("OAuth callback", error);
      const deepLink = `${NATIVE_DEEP_LINK_SCHEME}://mp-callback?status=error&reason=connect_failed`;
      res.redirect(302, deepLink);
    }
  });

  app.post("/api/mercadopago/webhook", webhookLimit, async (req: Request, res: Response) => {
    try {
      const xSignature = req.header("x-signature");
      const xRequestId = req.header("x-request-id");
      const queryDataId =
        firstQueryString(req.query["data.id"]) ?? firstQueryString(req.query.id);
      const queryType =
        firstQueryString(req.query.type) ?? firstQueryString(req.query.topic);

      const outcome = await handleMercadoPagoWebhook({
        xSignature,
        xRequestId,
        queryDataId,
        queryType,
        body: req.body,
      });

      res.status(outcome.httpStatus).json({ ok: outcome.ok, status: outcome.status });
    } catch {
      console.error("[MercadoPago] Webhook handler error");
      res.status(500).json({ ok: false, status: "internal_error" });
    }
  });
}
