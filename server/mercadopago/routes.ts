import type { Express, Request, Response } from "express";
import { rateLimit } from "express-rate-limit";
import { NATIVE_DEEP_LINK_SCHEME } from "./config";
import { completeOAuthCallback, handleMercadoPagoWebhook } from "./service";

function firstQueryString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderNativeHandoffPage(params: {
  title: string;
  subtitle: string;
  deepLinkUrl: string;
  isError?: boolean;
}) {
  const safeUrl = escapeHtml(params.deepLinkUrl);
  const accent = params.isError ? "#F56B6B" : "#22C55E";
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(params.title)} — Rápido Cash</title>
  <style>
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:#080A09; color:#F4F7F5; display:flex; min-height:100vh; align-items:center; justify-content:center; padding:24px; }
    .card { max-width:380px; width:100%; background:#111614; border:1px solid #253029; border-radius:22px; padding:28px 22px; text-align:center; }
    .dot { width:56px; height:56px; border-radius:28px; margin:0 auto 16px; background:${accent}22; border:1px solid ${accent}; display:flex; align-items:center; justify-content:center; font-size:26px; color:${accent}; }
    h1 { margin:0 0 8px; font-size:22px; }
    p { margin:0 0 22px; color:#8D9D93; font-size:14px; line-height:1.5; }
    a { display:inline-block; width:100%; box-sizing:border-box; padding:15px 18px; border-radius:16px; background:#22C55E; color:#080A09; font-weight:800; text-decoration:none; font-size:15px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="dot">${params.isError ? "!" : "✓"}</div>
    <h1>${escapeHtml(params.title)}</h1>
    <p>${escapeHtml(params.subtitle)}</p>
    <a href="${safeUrl}">Voltar ao Rápido Cash</a>
  </div>
  <script>setTimeout(function(){ window.location.href = ${JSON.stringify(params.deepLinkUrl)}; }, 350);</script>
</body>
</html>`;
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
      const deepLink = `${NATIVE_DEEP_LINK_SCHEME}://mp-callback?status=error&reason=${encodeURIComponent(oauthError)}`;
      res
        .status(400)
        .type("html")
        .send(
          renderNativeHandoffPage({
            title: "Autorização cancelada",
            subtitle: "A conta do Mercado Pago não foi conectada.",
            deepLinkUrl: deepLink,
            isError: true,
          }),
        );
      return;
    }

    if (!code || !state) {
      const deepLink = `${NATIVE_DEEP_LINK_SCHEME}://mp-callback?status=error&reason=missing_params`;
      res
        .status(400)
        .type("html")
        .send(
          renderNativeHandoffPage({
            title: "Parâmetros incompletos",
            subtitle: "Volte ao Rápido Cash e tente conectar o Mercado Pago novamente.",
            deepLinkUrl: deepLink,
            isError: true,
          }),
        );
      return;
    }

    try {
      const result = await completeOAuthCallback({ code, state });

      if (result.platform === "web" && result.returnOrigin) {
        res.redirect(302, `${result.returnOrigin}/?mp_status=connected`);
        return;
      }

      const deepLink = `${NATIVE_DEEP_LINK_SCHEME}://mp-callback?status=connected`;
      res
        .status(200)
        .type("html")
        .send(
          renderNativeHandoffPage({
            title: "Mercado Pago conectado",
            subtitle: "Sua conta foi autorizada com sucesso para gerar cobranças Pix no Rápido Cash.",
            deepLinkUrl: deepLink,
          }),
        );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Não foi possível concluir a autorização.";
      console.error("[MercadoPago] OAuth callback failed");
      const deepLink = `${NATIVE_DEEP_LINK_SCHEME}://mp-callback?status=error&reason=${encodeURIComponent(message)}`;
      res
        .status(400)
        .type("html")
        .send(
          renderNativeHandoffPage({
            title: "Não foi possível conectar",
            subtitle: message,
            deepLinkUrl: deepLink,
            isError: true,
          }),
        );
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
