// @ts-nocheck
// Supabase Edge Function — Validação e Cadastro Fechado por Convite Corporativo
// Permite desabilitar Public Signups no Supabase Auth mantendo o fluxo de convites seguro,
// com validação atômica de public.invites (anti-TOCTOU) e rate limit fail-closed por IP hash.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") || "";
const ALLOW_DEV_ORIGINS = (Deno.env.get("ALLOW_DEV_ORIGINS") || "false").toLowerCase() === "true";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

const MAX_TENTATIVAS_IP_JANELA = 15;
const JANELA_RATE_LIMIT_MS = 10 * 60 * 1000;
const TTL_CONVITE_PADRAO_MS = 7 * 24 * 60 * 60 * 1000;

const ALLOWED_ORIGINS_PROD_DEFAULT = [
  "https://ritmo-wealth.pages.dev",
  "https://joaopedromenesesdev.github.io"
];

function resolverOrigemPermitida(originHeader: string): string {
  const configuredList = ALLOWED_ORIGIN
    ? ALLOWED_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const prodWhitelist = configuredList.length > 0 ? configuredList : ALLOWED_ORIGINS_PROD_DEFAULT;

  if (originHeader) {
    if (prodWhitelist.includes(originHeader)) {
      return originHeader;
    }
    if (ALLOW_DEV_ORIGINS) {
      if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(originHeader)) {
        return originHeader;
      }
      if (/^https:\/\/[a-z0-9-]+\.ritmo-wealth\.pages\.dev$/i.test(originHeader)) {
        return originHeader;
      }
    }
  }

  return prodWhitelist[0] || "https://ritmo-wealth.pages.dev";
}

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": resolverOrigemPermitida(origin),
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-region",
    "Vary": "Origin"
  };
}

function jsonResponse(body: Record<string, unknown>, status: number, corsHeaders: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
}

async function calcularIpHash(req: Request): Promise<string> {
  const ipRaw =
    req.headers.get("cf-connecting-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`convite_ip|${ipRaw}`));
  return Array.from(new Uint8Array(digest))
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizarTexto(valor: unknown, maxLen: number): string {
  if (typeof valor !== "string") return "";
  return valor.replace(/[\u0000-\u001F\u007F<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function conviteExpirou(invite: Record<string, any>): boolean {
  const expStr = invite.expires_at;
  if (expStr) {
    return Date.now() > new Date(expStr).getTime();
  }
  if (invite.created_at) {
    return Date.now() > new Date(invite.created_at).getTime() + TTL_CONVITE_PADRAO_MS;
  }
  return false;
}

async function verificarRateLimitIpFailClosed(
  supabaseAdmin: any,
  ipHash: string,
  acao: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const janelaInicio = new Date(Date.now() - JANELA_RATE_LIMIT_MS).toISOString();
  const { count, error: countErr } = await supabaseAdmin
    .from("audit_logs")
    .select("id", { count: "exact", head: true })
    .eq("acao", "CONVITE_TENTATIVA")
    .eq("relatorio_id", ipHash)
    .gte("created_at", janelaInicio);

  if (countErr || typeof count !== "number") {
    console.error("[aceitar-convite] Falha fail-closed na consulta de rate limit:", countErr?.message);
    return {
      ok: false,
      status: 503,
      error: "Serviço de validação de convites temporariamente indisponível. Tente novamente em instantes."
    };
  }

  if (count >= MAX_TENTATIVAS_IP_JANELA) {
    return {
      ok: false,
      status: 429,
      error: "Muitas tentativas em pouco tempo. Aguarde alguns minutos antes de tentar novamente."
    };
  }

  const { error: auditErr } = await supabaseAdmin.from("audit_logs").insert([
    {
      user_id: null,
      relatorio_id: ipHash,
      acao: "CONVITE_TENTATIVA",
      detalhes: { acao }
    }
  ]);

  if (auditErr) {
    console.error("[aceitar-convite] Falha fail-closed ao gravar auditoria:", auditErr.message);
    return {
      ok: false,
      status: 503,
      error: "Não foi possível registrar auditoria da tentativa de convite."
    };
  }

  return { ok: true };
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Método não permitido." }, 405, corsHeaders);
  }

  try {
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error("[aceitar-convite] SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY ausentes.");
      return jsonResponse({ error: "Configuração do servidor de convites incompleta." }, 500, corsHeaders);
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return jsonResponse({ error: "Payload JSON inválido." }, 400, corsHeaders);
    }

    const acao = body.acao === "cadastrar" ? "cadastrar" : "validar";
    const token = sanitizarTexto(body.token, 128);
    if (!token || token.length < 8) {
      return jsonResponse({ valid: false, error: "Código de convite inválido ou ausente." }, 400, corsHeaders);
    }

    const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });

    const ipHash = await calcularIpHash(req);
    const cota = await verificarRateLimitIpFailClosed(supabaseAdmin, ipHash, acao);
    if (!cota.ok) {
      return jsonResponse({ valid: false, error: cota.error }, cota.status, corsHeaders);
    }

    // ── AÇÃO 1: VALIDAR CONVITE (retorno mínimo sem vazamento de PII) ──────
    if (acao === "validar") {
      const { data: invite, error: invErr } = await supabaseAdmin
        .from("invites")
        .select("id, used, created_at, expires_at")
        .eq("id", token)
        .maybeSingle();

      if (invErr || !invite) {
        return jsonResponse(
          { valid: false, message: "Link de convite inválido, expirado ou não encontrado." },
          200,
          corsHeaders
        );
      }

      if (invite.used) {
        return jsonResponse(
          { valid: false, message: "Este link de convite já foi utilizado por outro usuário." },
          200,
          corsHeaders
        );
      }

      if (conviteExpirou(invite)) {
        return jsonResponse(
          { valid: false, message: "Este link de convite expirou (validade máxima de 7 dias)." },
          200,
          corsHeaders
        );
      }

      const expiraEm =
        invite.expires_at ||
        new Date(new Date(invite.created_at).getTime() + TTL_CONVITE_PADRAO_MS).toISOString();

      return jsonResponse(
        {
          valid: true,
          invite: { expires_at: expiraEm }
        },
        200,
        corsHeaders
      );
    }

    // ── AÇÃO 2: CADASTRAR USUÁRIO COM CONSUMO ATÔMICO DO CONVITE ──────────
    const email = sanitizarTexto(body.email, 160).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const fullName = sanitizarTexto(body.full_name, 150) || "Assessor";
    const termosAceitosEm = sanitizarTexto(body.termos_aceitos_em, 40) || new Date().toISOString();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return jsonResponse({ error: "Endereço de e-mail em formato inválido." }, 400, corsHeaders);
    }
    if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
      return jsonResponse(
        { error: "A senha deve conter no mínimo 8 caracteres, incluindo letras e números." },
        400,
        corsHeaders
      );
    }

    // Consulta convite antes da reserva atômica para checar expiração e restrição de e-mail
    const { data: conviteAtual, error: fetchErr } = await supabaseAdmin
      .from("invites")
      .select("id, used, email_restrito, created_at, expires_at")
      .eq("id", token)
      .maybeSingle();

    if (fetchErr || !conviteAtual || conviteAtual.used || conviteExpirou(conviteAtual)) {
      return jsonResponse(
        { error: "Convite inválido, expirado ou já utilizado." },
        400,
        corsHeaders
      );
    }

    if (
      conviteAtual.email_restrito &&
      String(conviteAtual.email_restrito).trim().toLowerCase() !== email
    ) {
      return jsonResponse(
        { error: "Este convite não está autorizado para o e-mail informado." },
        403,
        corsHeaders
      );
    }

    // Reserva atômica (anti-TOCTOU): só uma requisição concorrente consegue marcar used = true
    const { data: reservado, error: reserveErr } = await supabaseAdmin
      .from("invites")
      .update({
        used: true,
        used_at: new Date().toISOString(),
        used_by: email
      })
      .eq("id", token)
      .eq("used", false)
      .select("id")
      .maybeSingle();

    if (reserveErr || !reservado) {
      return jsonResponse(
        { error: "Convite inválido, expirado ou já utilizado." },
        409,
        corsHeaders
      );
    }

    // Cria usuário via Admin API (funciona com Public Signups DESABILITADO)
    // role NUNCA vem do cliente: atribuído no PostgreSQL pelo trigger handle_new_user()
    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        termos_aceitos_em: termosAceitosEm
      }
    });

    if (createErr || !created?.user) {
      // Rollback da reserva de convite caso a criação da conta falhe
      await supabaseAdmin
        .from("invites")
        .update({ used: false, used_at: null, used_by: null })
        .eq("id", token);

      const rawMsg = String(createErr?.message || "").toLowerCase();
      if (rawMsg.includes("already") || rawMsg.includes("registered") || rawMsg.includes("exists")) {
        return jsonResponse(
          { error: "Este endereço de e-mail já está cadastrado no sistema." },
          409,
          corsHeaders
        );
      }

      console.error("[aceitar-convite] Falha ao criar usuário:", createErr?.message);
      return jsonResponse(
        { error: "Não foi possível concluir o cadastro com este convite. Tente novamente." },
        400,
        corsHeaders
      );
    }

    await supabaseAdmin.from("audit_logs").insert([
      {
        user_id: created.user.id,
        acao: "CONVITE_CONSUMIDO",
        detalhes: { origem: "edge_aceitar_convite" }
      }
    ]);

    return jsonResponse(
      {
        success: true,
        user_id: created.user.id,
        invite_consumed: true
      },
      200,
      corsHeaders
    );
  } catch (err) {
    console.error("[aceitar-convite] Erro interno:", err);
    return jsonResponse({ error: "Erro interno ao processar convite." }, 500, corsHeaders);
  }
});
