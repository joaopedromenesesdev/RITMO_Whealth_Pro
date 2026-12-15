// @ts-nocheck
// Supabase Edge Function — Criptografia/Descriptografia Server-Side de Payloads (AES-256-GCM)
// Chaves lidas exclusivamente de Deno.env (Supabase Edge Function Secrets):
//   - RELATORIO_CRYPTO_KEY: chave forte server-side para novos envelopes v3 (AES-GCM com AAD = ownerId)
//   - APP_PEPPER / APP_PEPPER_LEGACY: leitura retrocompativel de envelopes legados v2 (e v1)
// Zero segredo no cliente. Rate limit fail-closed via audit_logs (service_role).
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") || "";
const ALLOW_DEV_ORIGINS = (Deno.env.get("ALLOW_DEV_ORIGINS") || "false").toLowerCase() === "true";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const RELATORIO_CRYPTO_KEY = Deno.env.get("RELATORIO_CRYPTO_KEY") || "";
const APP_PEPPER = Deno.env.get("APP_PEPPER") || "";
const APP_PEPPER_LEGACY = Deno.env.get("APP_PEPPER_LEGACY") || "";

const MAX_BATCH_ITEMS = 250;
const MAX_PAYLOAD_BYTES = 524288;
const MAX_OPS_JANELA = 120;
const JANELA_RATE_LIMIT_MS = 5 * 60 * 1000;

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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function derivarChaveAesGcm(ownerId: string, versao: number, segredo: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  let rawKeyData: Uint8Array;
  if (versao === 3) {
    rawKeyData = enc.encode(`ritmo_v3|${segredo}|${ownerId}`);
  } else if (versao === 2) {
    rawKeyData = enc.encode(`${segredo}_${ownerId}_sec`);
  } else {
    rawKeyData = enc.encode(`pace_whealth_sec_${ownerId}`);
  }
  const hash = await crypto.subtle.digest("SHA-256", rawKeyData);
  return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function criptografarObjeto(payload: Record<string, unknown>, ownerId: string) {
  const enc = new TextEncoder();
  const jsonBytes = enc.encode(JSON.stringify(payload));
  if (jsonBytes.byteLength > MAX_PAYLOAD_BYTES) {
    throw new Error("Payload excede o limite máximo permitido.");
  }

  const usarV3 = Boolean(RELATORIO_CRYPTO_KEY);
  const versao = usarV3 ? 3 : 2;
  const segredo = usarV3 ? RELATORIO_CRYPTO_KEY : APP_PEPPER;
  const key = await derivarChaveAesGcm(ownerId, versao, segredo);
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const algo: AesGcmParams = usarV3
    ? { name: "AES-GCM", iv, additionalData: enc.encode(`owner:${ownerId}`) }
    : { name: "AES-GCM", iv };

  const encryptedBuf = await crypto.subtle.encrypt(algo, key, jsonBytes);

  return {
    _encrypted: true,
    v: versao,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encryptedBuf))
  };
}

async function descriptografarComChave(
  payload: Record<string, unknown>,
  key: CryptoKey,
  aadOwnerId?: string
) {
  const iv = base64ToBytes(String(payload.iv));
  const ciphertext = base64ToBytes(String(payload.ciphertext));
  const algo: AesGcmParams = aadOwnerId
    ? { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`owner:${aadOwnerId}`) }
    : { name: "AES-GCM", iv };
  const decryptedBuf = await crypto.subtle.decrypt(algo, key, ciphertext);
  return JSON.parse(new TextDecoder().decode(decryptedBuf));
}

async function descriptografarObjeto(payload: Record<string, unknown>, ownerId: string) {
  if (!payload || typeof payload !== "object" || !payload._encrypted || !payload.ciphertext) {
    return payload;
  }

  const versao = Number(payload.v) || 1;
  const legacyPeppers = APP_PEPPER_LEGACY
    ? APP_PEPPER_LEGACY.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  const tentativas: Array<{ versao: number; segredo: string; aad?: string }> = [];

  if (versao === 3) {
    if (RELATORIO_CRYPTO_KEY) {
      tentativas.push({ versao: 3, segredo: RELATORIO_CRYPTO_KEY, aad: ownerId });
    }
  } else if (versao === 2) {
    if (APP_PEPPER) tentativas.push({ versao: 2, segredo: APP_PEPPER });
    legacyPeppers.forEach((p) => tentativas.push({ versao: 2, segredo: p }));
    tentativas.push({ versao: 1, segredo: "" });
  } else {
    tentativas.push({ versao: 1, segredo: "" });
    if (APP_PEPPER) tentativas.push({ versao: 2, segredo: APP_PEPPER });
    legacyPeppers.forEach((p) => tentativas.push({ versao: 2, segredo: p }));
  }

  let ultimoErro: unknown = null;
  for (const t of tentativas) {
    try {
      const key = await derivarChaveAesGcm(ownerId, t.versao, t.segredo);
      return await descriptografarComChave(payload, key, t.aad);
    } catch (err) {
      ultimoErro = err;
    }
  }

  throw ultimoErro || new Error("Falha ao descriptografar payload.");
}

async function verificarRateLimitFailClosed(
  supabaseAudit: any,
  userId: string,
  action: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const janelaInicio = new Date(Date.now() - JANELA_RATE_LIMIT_MS).toISOString();
  const { count: opsRecentes, error: countErr } = await supabaseAudit
    .from("audit_logs")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("acao", "CRYPTO_PAYLOAD_OP")
    .gte("created_at", janelaInicio);

  if (countErr || typeof opsRecentes !== "number") {
    console.error("[crypto-payload] Falha fail-closed na consulta de rate limit:", countErr?.message);
    return {
      ok: false,
      status: 503,
      error: "Serviço de controle de cota criptográfica indisponível. Tente novamente em instantes."
    };
  }

  if (opsRecentes >= MAX_OPS_JANELA) {
    return {
      ok: false,
      status: 429,
      error: "Limite temporário de operações criptográficas atingido. Aguarde alguns instantes."
    };
  }

  const { error: insertErr } = await supabaseAudit.from("audit_logs").insert([
    {
      user_id: userId,
      acao: "CRYPTO_PAYLOAD_OP",
      detalhes: { action }
    }
  ]);

  if (insertErr) {
    console.error("[crypto-payload] Falha fail-closed ao gravar trilha em audit_logs:", insertErr.message);
    return {
      ok: false,
      status: 503,
      error: "Não foi possível registrar auditoria da operação criptográfica."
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
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      console.error("[crypto-payload] SUPABASE_URL ou SUPABASE_ANON_KEY ausentes.");
      return jsonResponse({ error: "Configuração do servidor de autenticação incompleta." }, 500, corsHeaders);
    }

    if (!RELATORIO_CRYPTO_KEY && !APP_PEPPER) {
      console.error("[crypto-payload] Nenhuma chave criptográfica (RELATORIO_CRYPTO_KEY/APP_PEPPER) configurada.");
      return jsonResponse({ error: "Configuração criptográfica do servidor incompleta." }, 500, corsHeaders);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse({ error: "Acesso não autorizado. Token JWT ausente." }, 401, corsHeaders);
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } }
    });
    const supabaseAudit = SUPABASE_SERVICE_ROLE_KEY
      ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
      : supabase;

    const { data: { user }, error: authErr } = await supabase.auth.getUser();
    if (authErr || !user) {
      return jsonResponse({ error: "Sessão inválida ou expirada." }, 401, corsHeaders);
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return jsonResponse({ error: "Payload JSON inválido." }, 400, corsHeaders);
    }

    const action = String(body.action || "").trim();
    if (action !== "encrypt" && action !== "decrypt" && action !== "decrypt_batch") {
      return jsonResponse({ error: "Ação criptográfica inválida." }, 400, corsHeaders);
    }

    const cota = await verificarRateLimitFailClosed(supabaseAudit, user.id, action);
    if (!cota.ok) {
      return jsonResponse({ error: cota.error }, cota.status, corsHeaders);
    }

    let isMasterCache: boolean | null = null;
    const verificarMasterServidor = async (): Promise<boolean> => {
      if (isMasterCache !== null) return isMasterCache;
      const { data, error } = await supabase.rpc("is_master");
      isMasterCache = !error && data === true;
      return isMasterCache;
    };

    if (action === "encrypt") {
      const payload = body.payload;
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return jsonResponse({ error: "Payload inválido para criptografia." }, 400, corsHeaders);
      }

      const targetOwnerId = String(body.ownerId || user.id).trim();
      if (targetOwnerId !== user.id && !(await verificarMasterServidor())) {
        return jsonResponse({ error: "Acesso negado para criptografar dados de outro titular." }, 403, corsHeaders);
      }

      const encrypted = await criptografarObjeto(payload, targetOwnerId);
      return jsonResponse({ encrypted }, 200, corsHeaders);
    }

    if (action === "decrypt") {
      const payload = body.payload;
      if (!payload || typeof payload !== "object") {
        return jsonResponse({ error: "Payload inválido para descriptografia." }, 400, corsHeaders);
      }

      const targetOwnerId = String(body.ownerId || user.id).trim();
      if (targetOwnerId !== user.id && !(await verificarMasterServidor())) {
        return jsonResponse({ error: "Acesso negado para descriptografar dados de outro titular." }, 403, corsHeaders);
      }

      const decrypted = await descriptografarObjeto(payload, targetOwnerId);
      return jsonResponse({ decrypted }, 200, corsHeaders);
    }

    // action === "decrypt_batch"
    const items = body.items;
    if (!Array.isArray(items) || items.length > MAX_BATCH_ITEMS) {
      return jsonResponse({ error: `Lote inválido (máximo de ${MAX_BATCH_ITEMS} itens).` }, 400, corsHeaders);
    }

    for (const item of items) {
      const targetOwnerId = String(item?.ownerId || user.id).trim();
      if (targetOwnerId !== user.id && !(await verificarMasterServidor())) {
        return jsonResponse({ error: "Acesso negado para descriptografar lote contendo outro titular." }, 403, corsHeaders);
      }
    }

    const results = await Promise.all(
      items.map(async (item) => {
        const itemId = item?.id ?? null;
        const targetOwnerId = String(item?.ownerId || user.id).trim();
        const payload = item?.payload;
        try {
          const decrypted = await descriptografarObjeto(payload, targetOwnerId);
          return { id: itemId, ok: true, decrypted };
        } catch (_err) {
          return { id: itemId, ok: false, decrypted: payload };
        }
      })
    );

    return jsonResponse({ results }, 200, corsHeaders);
  } catch (err) {
    console.error("[crypto-payload] Erro interno:", err);
    return jsonResponse({ error: "Erro interno ao processar operação criptográfica." }, 500, corsHeaders);
  }
});
