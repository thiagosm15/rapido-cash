import crypto from "crypto";
import type { Express, NextFunction, Request, Response } from "express";
import { parse as parseCookieHeader } from "cookie";
import { rateLimit } from "express-rate-limit";
import {
  getAdminOverview,
  listAdminCharges,
  sendPushBroadcastToAllDrivers,
  setDriverBlocked,
  setPlatformPixFee,
} from "./service";

const ADMIN_COOKIE_NAME = "rc_admin_session";
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

function getAdminPassword(): string {
  return process.env.RAPIDO_CASH_ADMIN_PASSWORD?.trim() || "";
}

function getSigningKey(): string {
  return (
    process.env.RAPIDO_CASH_TOKEN_ENCRYPTION_KEY?.trim() ||
    process.env.MANUS_JWT_SECRET?.trim() ||
    getAdminPassword()
  );
}

function createAdminSessionToken(): string {
  const exp = Date.now() + ADMIN_SESSION_TTL_MS;
  const nonce = crypto.randomBytes(16).toString("hex");
  const payload = `${exp}.${nonce}`;
  const sig = crypto.createHmac("sha256", getSigningKey()).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

function verifyAdminSessionToken(token: string | undefined): boolean {
  if (!token || !getAdminPassword()) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now() || !/^[0-9a-f]{64}$/i.test(sig)) {
    return false;
  }
  const expected = crypto
    .createHmac("sha256", getSigningKey())
    .update(`${expStr}.${nonce}`)
    .digest("hex");
  return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sig, "hex"));
}

function isAdminAuthenticated(req: Request): boolean {
  const cookies = parseCookieHeader(req.headers.cookie || "");
  return verifyAdminSessionToken(cookies[ADMIN_COOKIE_NAME]);
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!getAdminPassword()) {
    res.status(503).json({
      error: "Defina o segredo RAPIDO_CASH_ADMIN_PASSWORD no servidor para habilitar o painel.",
    });
    return;
  }
  if (!isAdminAuthenticated(req)) {
    res.status(401).json({ error: "Não autenticado." });
    return;
  }
  next();
}

function renderAdminHtml(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Rápido Cash — Painel Administrativo</title>
  <style>
    :root { --bg:#080A09; --panel:#111614; --elev:#171D1A; --border:#253029; --text:#F4F7F5; --muted:#8D9D93; --green:#22C55E; --red:#F56B6B; --yellow:#F4C84A; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--text); min-height:100vh; }
    .wrap { max-width:1120px; margin:0 auto; padding:24px 18px 60px; }
    .topbar { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:24px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:12px; }
    .mark { width:40px; height:40px; border-radius:12px; background:#12311F; border:1px solid #2B6F43; display:flex; align-items:center; justify-content:center; color:var(--green); font-weight:900; font-size:20px; }
    h1 { margin:0; font-size:22px; letter-spacing:-0.4px; }
    .sub { color:var(--muted); font-size:12px; margin-top:2px; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:12px; margin-bottom:18px; }
    .card { background:var(--panel); border:1px solid var(--border); border-radius:18px; padding:18px; margin-bottom:16px; }
    .kicker { color:var(--muted); font-size:11px; font-weight:800; letter-spacing:1px; text-transform:uppercase; }
    .big { font-size:30px; font-weight:900; margin-top:6px; color:var(--green); }
    .big.white { color:var(--text); }
    .row { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
    input, select, textarea { background:var(--elev); color:var(--text); border:1px solid var(--border); border-radius:12px; padding:11px 13px; font-size:14px; font-family:inherit; }
    textarea { width:100%; min-height:76px; resize:vertical; }
    button { background:var(--green); color:var(--bg); border:0; border-radius:12px; padding:11px 16px; font-weight:800; font-size:13px; cursor:pointer; }
    button.sec { background:var(--elev); color:var(--text); border:1px solid var(--border); }
    button.danger { background:#2A1414; color:var(--red); border:1px solid #552525; }
    button:disabled { opacity:0.5; cursor:not-allowed; }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th, td { text-align:left; padding:11px 8px; border-bottom:1px solid var(--border); vertical-align:middle; }
    th { color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:0.8px; }
    .badge { display:inline-block; padding:4px 9px; border-radius:999px; font-size:11px; font-weight:800; }
    .b-green { background:#12311F; color:var(--green); }
    .b-yellow { background:#2B2818; color:var(--yellow); }
    .b-red { background:#2A1414; color:var(--red); }
    .login-box { max-width:380px; margin:90px auto; }
    .msg { font-size:13px; margin-top:10px; font-weight:700; }
    .ok { color:var(--green); }
    .err { color:var(--red); }
    .table-wrap { overflow-x:auto; }
    .hidden { display:none; }
  </style>
</head>
<body>
  <div class="wrap">
    <div id="loginView" class="card login-box">
      <div class="brand" style="margin-bottom:18px;">
        <div class="mark">⚡</div>
        <div><h1>Rápido Cash</h1><div class="sub">Painel Administrativo</div></div>
      </div>
      <form id="loginForm" class="row" style="flex-direction:column;align-items:stretch;">
        <input id="adminPass" type="password" placeholder="Senha do administrador" required />
        <button type="submit">Entrar no painel</button>
      </form>
      <div id="loginMsg" class="msg err"></div>
    </div>

    <div id="appView" class="hidden">
      <div class="topbar">
        <div class="brand">
          <div class="mark">⚡</div>
          <div><h1>Rápido Cash — Administração</h1><div class="sub">Gestão operacional em tempo real</div></div>
        </div>
        <div class="row">
          <button class="sec" onclick="loadAll()">Atualizar</button>
          <button class="sec" onclick="logout()">Sair</button>
        </div>
      </div>

      <div class="grid">
        <div class="card"><div class="kicker">Taxa recebida hoje</div><div id="feeToday" class="big">R$ 0,00</div></div>
        <div class="card"><div class="kicker">Taxa na semana (7d)</div><div id="feeWeek" class="big">R$ 0,00</div></div>
        <div class="card"><div class="kicker">Taxa no mês (30d)</div><div id="feeMonth" class="big">R$ 0,00</div></div>
        <div class="card"><div class="kicker">Build mais nova detectada</div><div id="latestBuild" class="big white">—</div><div id="outdatedSummary" class="sub">0 desatualizados</div></div>
      </div>

      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));">
        <div class="card">
          <div class="kicker" style="margin-bottom:10px;">Taxa por QR Code Pix pago (vale na hora)</div>
          <div class="row">
            <input id="feeInput" type="text" placeholder="1,00" style="width:140px;" />
            <button onclick="saveFee()">Salvar taxa</button>
          </div>
          <div id="feeMsg" class="msg"></div>
        </div>

        <div class="card">
          <div class="kicker" style="margin-bottom:10px;">Enviar aviso push para todos os motoristas</div>
          <div class="row" style="flex-direction:column;align-items:stretch;">
            <input id="pushTitle" type="text" placeholder="Título do aviso" maxlength="120" />
            <textarea id="pushBody" placeholder="Mensagem para todos os motoristas"></textarea>
            <button onclick="sendPush()">Enviar aviso agora</button>
          </div>
          <div id="pushMsg" class="msg"></div>
        </div>
      </div>

      <div class="card">
        <div class="topbar" style="margin-bottom:12px;">
          <div><h1 style="font-size:17px;">Motoristas</h1><div class="sub">Status do Mercado Pago, versão do app e bloqueio</div></div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Nome</th><th>WhatsApp</th><th>Mercado Pago</th><th>Versão</th><th>Status</th><th>Ação</th></tr>
            </thead>
            <tbody id="driversBody"></tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="topbar" style="margin-bottom:12px;">
          <div><h1 style="font-size:17px;">Cobranças (pagas e pendentes)</h1><div class="sub">Filtre por motorista ou situação</div></div>
          <div class="row">
            <select id="filterDriver" onchange="loadCharges()"><option value="">Todos os motoristas</option></select>
            <select id="filterStatus" onchange="loadCharges()">
              <option value="all">Pagas e pendentes</option>
              <option value="paid">Somente pagas</option>
              <option value="pending">Somente pendentes</option>
            </select>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Data</th><th>Motorista</th><th>App</th><th>Forma</th><th>Corrida</th><th>Taxa</th><th>Total</th><th>Status</th></tr>
            </thead>
            <tbody id="chargesBody"></tbody>
          </table>
        </div>
      </div>
    </div>
  </div>

  <script>
    const brl = (c) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (m) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[m]));

    async function api(path, opts) {
      const res = await fetch(path, { credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...opts });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ("Erro HTTP " + res.status));
      return data;
    }

    document.getElementById("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = document.getElementById("loginMsg");
      msg.textContent = "";
      try {
        await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password: document.getElementById("adminPass").value }) });
        document.getElementById("adminPass").value = "";
        await loadAll();
      } catch (err) {
        msg.textContent = err.message;
      }
    });

    async function logout() {
      await api("/api/admin/logout", { method: "POST" });
      document.getElementById("appView").classList.add("hidden");
      document.getElementById("loginView").classList.remove("hidden");
    }

    async function loadAll() {
      try {
        const data = await api("/api/admin/overview");
        document.getElementById("loginView").classList.add("hidden");
        document.getElementById("appView").classList.remove("hidden");

        document.getElementById("feeToday").textContent = brl(data.feeStats.todayCents);
        document.getElementById("feeWeek").textContent = brl(data.feeStats.weekCents);
        document.getElementById("feeMonth").textContent = brl(data.feeStats.monthCents);
        document.getElementById("latestBuild").textContent = data.latestAppVersion || "Sem reporte";
        document.getElementById("outdatedSummary").textContent = data.outdatedCount + " desatualizado(s)";
        document.getElementById("feeInput").value = (data.pixFeeCents / 100).toFixed(2).replace(".", ",");

        const sel = document.getElementById("filterDriver");
        const prev = sel.value;
        sel.innerHTML = '<option value="">Todos os motoristas</option>' + data.drivers.map((d) => '<option value="' + d.id + '">' + esc(d.name) + (d.whatsapp ? ' (' + esc(d.whatsapp) + ')' : '') + '</option>').join("");
        sel.value = prev;

        document.getElementById("driversBody").innerHTML = data.drivers.length ? data.drivers.map((d) => '<tr>' +
          '<td><strong>' + esc(d.name) + '</strong></td>' +
          '<td>' + esc(d.whatsapp || d.email || "—") + '</td>' +
          '<td><span class="badge ' + (d.mpConnected ? 'b-green' : 'b-yellow') + '">' + (d.mpConnected ? 'Conectado' : 'Não conectado') + '</span></td>' +
          '<td>' + esc(d.appVersion || "—") + (d.isOutdated ? ' <span class="badge b-yellow">Desatualizado</span>' : '') + '</td>' +
          '<td><span class="badge ' + (d.isBlocked ? 'b-red' : 'b-green') + '">' + (d.isBlocked ? 'Bloqueado' : 'Ativo') + '</span></td>' +
          '<td><button class="' + (d.isBlocked ? 'sec' : 'danger') + '" onclick="toggleBlock(' + d.id + ',' + (!d.isBlocked) + ')">' + (d.isBlocked ? 'Desbloquear' : 'Bloquear') + '</button></td>' +
        '</tr>').join("") : '<tr><td colspan="6" style="color:var(--muted);">Nenhum motorista cadastrado ainda.</td></tr>';

        await loadCharges();
      } catch {
        document.getElementById("appView").classList.add("hidden");
        document.getElementById("loginView").classList.remove("hidden");
      }
    }

    async function loadCharges() {
      const driverId = document.getElementById("filterDriver").value;
      const status = document.getElementById("filterStatus").value;
      const qs = new URLSearchParams();
      if (driverId) qs.set("driverId", driverId);
      if (status) qs.set("status", status);
      const rows = await api("/api/admin/charges?" + qs.toString());
      document.getElementById("chargesBody").innerHTML = rows.length ? rows.map((c) => '<tr>' +
        '<td>' + new Date(c.paidAt || c.createdAt).toLocaleString("pt-BR") + '</td>' +
        '<td>' + esc(c.driverName) + '</td>' +
        '<td>' + esc(c.appName || "—") + '</td>' +
        '<td>' + (c.method === 'pix' ? 'Pix' : 'Dinheiro') + '</td>' +
        '<td>' + brl(c.amountCents) + '</td>' +
        '<td>' + brl(c.feeCents) + '</td>' +
        '<td><strong>' + brl(c.totalAmountCents) + '</strong></td>' +
        '<td><span class="badge ' + (c.status === 'paid' ? 'b-green' : 'b-yellow') + '">' + (c.status === 'paid' ? 'Paga' : 'Pendente') + '</span></td>' +
      '</tr>').join("") : '<tr><td colspan="8" style="color:var(--muted);">Nenhuma cobrança encontrada.</td></tr>';
    }

    async function toggleBlock(id, isBlocked) {
      await api("/api/admin/drivers/" + id + "/block", { method: "PATCH", body: JSON.stringify({ isBlocked }) });
      await loadAll();
    }

    async function saveFee() {
      const msg = document.getElementById("feeMsg");
      msg.textContent = "";
      try {
        const raw = document.getElementById("feeInput").value.replace(/[^0-9,.]/g, "").replace(",", ".");
        const cents = Math.round(Number(raw) * 100);
        await api("/api/admin/config/fee", { method: "PUT", body: JSON.stringify({ pixFeeCents: cents }) });
        msg.className = "msg ok";
        msg.textContent = "Taxa atualizada com sucesso. Já está valendo nas novas cobranças.";
        await loadAll();
      } catch (err) {
        msg.className = "msg err";
        msg.textContent = err.message;
      }
    }

    async function sendPush() {
      const msg = document.getElementById("pushMsg");
      msg.textContent = "";
      try {
        const res = await api("/api/admin/push", {
          method: "POST",
          body: JSON.stringify({
            title: document.getElementById("pushTitle").value,
            body: document.getElementById("pushBody").value,
          }),
        });
        document.getElementById("pushTitle").value = "";
        document.getElementById("pushBody").value = "";
        msg.className = "msg ok";
        msg.textContent = "Aviso publicado (" + res.sentCount + " de " + res.targetCount + " aparelhos push notificados).";
      } catch (err) {
        msg.className = "msg err";
        msg.textContent = err.message;
      }
    }

    loadAll();
  </script>
</body>
</html>`;
}

export function registerAdminRoutes(app: Express) {
  const adminLoginLimit = rateLimit({
    windowMs: 60_000,
    limit: 12,
    ipv6Subnet: false,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    validate: { xForwardedForHeader: false, forwardedHeader: false },
  });

  app.get("/admin", (_req: Request, res: Response) => {
    res.status(200).type("html").send(renderAdminHtml());
  });

  app.post("/api/admin/login", adminLoginLimit, (req: Request, res: Response) => {
    const expected = getAdminPassword();
    if (!expected) {
      res.status(503).json({
        error: "Defina o segredo RAPIDO_CASH_ADMIN_PASSWORD no servidor para habilitar o painel.",
      });
      return;
    }

    const supplied = typeof req.body?.password === "string" ? req.body.password : "";
    const expectedBuf = crypto.createHash("sha256").update(expected).digest();
    const suppliedBuf = crypto.createHash("sha256").update(supplied).digest();

    if (!crypto.timingSafeEqual(expectedBuf, suppliedBuf)) {
      res.status(401).json({ error: "Senha incorreta." });
      return;
    }

    const token = createAdminSessionToken();
    res.cookie(ADMIN_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: req.protocol === "https" || req.header("x-forwarded-proto") === "https",
      path: "/",
      maxAge: ADMIN_SESSION_TTL_MS,
    });
    res.json({ ok: true });
  });

  app.post("/api/admin/logout", (_req: Request, res: Response) => {
    res.clearCookie(ADMIN_COOKIE_NAME, { path: "/" });
    res.json({ ok: true });
  });

  app.get("/api/admin/overview", requireAdmin, async (_req: Request, res: Response) => {
    try {
      const overview = await getAdminOverview();
      res.json(overview);
    } catch {
      res.status(500).json({ error: "Erro ao carregar resumo administrativo." });
    }
  });

  app.patch("/api/admin/drivers/:id/block", requireAdmin, async (req: Request, res: Response) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "ID de motorista inválido." });
      return;
    }
    try {
      const result = await setDriverBlocked(id, Boolean(req.body?.isBlocked));
      res.json(result);
    } catch {
      res.status(500).json({ error: "Erro ao atualizar bloqueio do motorista." });
    }
  });

  app.put("/api/admin/config/fee", requireAdmin, async (req: Request, res: Response) => {
    try {
      const pixFeeCents = Number(req.body?.pixFeeCents);
      const result = await setPlatformPixFee(pixFeeCents);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Taxa inválida.",
      });
    }
  });

  app.get("/api/admin/charges", requireAdmin, async (req: Request, res: Response) => {
    try {
      const driverId = req.query.driverId ? Number(req.query.driverId) : null;
      const statusRaw = String(req.query.status || "all");
      const status =
        statusRaw === "paid" || statusRaw === "pending" ? statusRaw : ("all" as const);
      const rows = await listAdminCharges({
        driverId: driverId && Number.isInteger(driverId) ? driverId : null,
        status,
      });
      res.json(rows);
    } catch {
      res.status(500).json({ error: "Erro ao listar cobranças." });
    }
  });

  app.post("/api/admin/push", requireAdmin, async (req: Request, res: Response) => {
    try {
      const result = await sendPushBroadcastToAllDrivers({
        title: String(req.body?.title || ""),
        body: String(req.body?.body || ""),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Erro ao enviar aviso push.",
      });
    }
  });
}
