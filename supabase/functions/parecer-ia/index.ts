// @ts-nocheck
// Supabase Edge Function — Consultor de Voz & Parecer Patrimonial IA (Google Gemini)
// Opera em 2 etapas rápidas e resilientes:
//   - acao: "texto" -> gera discurso em 2ª pessoa + pontos-chave (gemini-3.6-flash / gemini-3.5-flash-lite)
//   - acao: "audio" -> sintetiza áudio WAV binário natural (gemini-3.8-flash-lite-tts / gemini-3.8-flash-tts)
// Requer JWT autenticado de assessor/master e GEMINI_API_KEY configurada nos Secrets do Supabase.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ALLOWED_ORIGIN = Deno.env.get("ALLOWED_ORIGIN") || "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY") || "";
const GROQ_API_KEY = Deno.env.get("GROQ_API_KEY") || "";
const GEMINI_TEXT_MODEL = Deno.env.get("GEMINI_TEXT_MODEL") || "gemini-3.6-flash";
const GEMINI_TEXT_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite"
];
const GEMINI_TTS_MODEL = Deno.env.get("GEMINI_TTS_MODEL") || "gemini-3.8-flash-lite-tts";
const GEMINI_TTS_FALLBACK_MODEL = "gemini-3.8-flash-tts";

const ALLOWED_ORIGINS_DEFAULT = [
  "https://ritmo-wealth.pages.dev",
  "https://joaopedromenesesdev.github.io",
  "http://localhost",
  "http://127.0.0.1"
];

const ESTRATEGIAS_CATALOGO: Record<string, { nome: string; foco: string }> = {
  doacao_gradual: {
    nome: "Doação Gradual de Ativos em Vida",
    foco: "transmissão planejada aproveitando faixas anuais de isenção de ITCMD com reserva de usufruto vitalício"
  },
  doacao_avista: {
    nome: "Doação à Vista com Reserva de Usufruto",
    foco: "antecipação imediata da legítima congelando a base do ITCMD com cláusulas protetivas e usufruto vitalício"
  },
  previdencia: {
    nome: "Previdência Privada (VGBL / PGBL)",
    foco: "liquidez sucessória ágil fora do inventário (Art. 794 CC) e eficiência tributária de longo prazo"
  },
  seguro_com_reserva: {
    nome: "Seguro Sucessão (Com Formação de Reserva Resgatável)",
    foco: "liquidez imediata isenta de IR e ITCMD fora do inventário, evitando venda forçada de ativos, com formação de reserva resgatável e quitação em 120 parcelas"
  },
  seguro_sem_reserva: {
    nome: "Seguro sem Formação de Reserva (Vitalício)",
    foco: "proteção vitalícia de puro risco com máxima eficiência de desembolso mensal para garantir liquidez sucessória permanente e isenta de IR e ITCMD"
  }
};

const VOZES_PERMITIDAS = new Set(["Charon", "Orus"]);
const MAX_REQUISICOES_JANELA = 12;
const JANELA_RATE_LIMIT_MS = 10 * 60 * 1000;

function resolverOrigemPermitida(originHeader: string): string {
  const configuredList = ALLOWED_ORIGIN
    ? ALLOWED_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean)
    : [];
  const whitelist = Array.from(new Set([...configuredList, ...ALLOWED_ORIGINS_DEFAULT]));

  if (originHeader) {
    for (const allowedBase of whitelist) {
      if (originHeader === allowedBase) return originHeader;
      if (
        (allowedBase === "http://localhost" || allowedBase === "http://127.0.0.1") &&
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(originHeader)
      ) {
        return originHeader;
      }
    }
    if (/^https:\/\/[a-z0-9-]+\.ritmo-wealth\.pages\.dev$/i.test(originHeader)) {
      return originHeader;
    }
  }

  return whitelist[0] || "https://ritmo-wealth.pages.dev";
}

function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") || "";
  const allowed = resolverOrigemPermitida(origin);

  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-region",
    "Vary": "Origin"
  };
}

function jsonResponse(payload: unknown, status: number, corsHeaders: Record<string, string>) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
}

function sanitizarTextoCurto(valor: unknown, maxLen: number): string {
  if (typeof valor !== "string") return "";
  return valor.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function validarEstrategias(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unicas: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && Object.prototype.hasOwnProperty.call(ESTRATEGIAS_CATALOGO, item)) {
      if (!unicas.includes(item)) unicas.push(item);
    }
  }
  return unicas;
}

function extrairTextoInteraction(data: any): string {
  if (!data || !Array.isArray(data.steps)) return "";
  const textos: string[] = [];
  for (const step of data.steps) {
    if (step?.type === "model_output" && Array.isArray(step.content)) {
      for (const bloco of step.content) {
        if (bloco?.type === "text" && typeof bloco.text === "string") {
          textos.push(bloco.text);
        }
      }
    }
  }
  return textos.join("").trim();
}

function extrairAudioInteraction(data: any): { data: string; mimeType: string } | null {
  if (!data || !Array.isArray(data.steps)) return null;
  let ultimoAudio: { data: string; mimeType: string } | null = null;
  for (const step of data.steps) {
    if (step?.type === "model_output" && Array.isArray(step.content)) {
      for (const bloco of step.content) {
        if (bloco?.type === "audio" && typeof bloco.data === "string" && bloco.data.length > 0) {
          ultimoAudio = {
            data: bloco.data,
            mimeType: typeof bloco.mime_type === "string" && bloco.mime_type ? bloco.mime_type : "audio/wav"
          };
        }
      }
    }
  }
  return ultimoAudio;
}

function base64ParaBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function fetchComTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function montarSystemInstruction(): string {
  return [
    "Você é o Zeno, especialista de inteligência patrimonial e sucessória da Ritmo Wealth Pro (Pace Capital).",
    "Sua missão é falar DIRETAMENTE com o cliente (em segunda pessoa: 'você', apresentando-se naturalmente de forma breve na abertura como 'Olá [Primeiro Nome], aqui é o Zeno...'), de forma acolhedora, segura, elegante e extremamente clara, apresentando o diagnóstico da simulação e explicando por que a(s) estratégia(s) recomendada(s) é(são) a melhor solução para proteger o patrimônio e a família dele.",
    "",
    "REGRAS INEGOCIÁVEIS:",
    "1. NUNCA mencione, insinue ou dê a entender que um assessor escolheu, direcionou ou filtrou a estratégia. Apresente a recomendação como a conclusão natural e técnica da leitura completa dos dados da simulação feita pelo Zeno.",
    "2. Use EXCLUSIVAMENTE os números reais presentes no JSON da simulação. Nunca invente valores, alíquotas, prazos ou parcelas.",
    "3. O campo 'fala_texto' será narrado em voz alta por síntese de voz masculina (TTS). Portanto:",
    "   - Escreva em português do Brasil fluido, conversacional e natural, como uma conversa de alto nível em reunião de Private Banking.",
    "   - ZERO markdown, asteriscos, tópicos, emojis ou siglas difíceis de pronunciar no 'fala_texto'.",
    "   - Escreva valores de forma natural para leitura falada (ex.: 'R$ 1,2 milhão' ou 'R$ 450 mil'), mantendo precisão fiel aos dados.",
    "   - Extensão ideal do 'fala_texto': entre 125 e 170 palavras (aprox. 45 a 60 segundos de áudio) — impactante, objetivo e sem cansar o ouvinte.",
    "   - Conecte-se ao cenário real do cliente (patrimônio, liquidez vs. imobilizado/empresas/offshore, família e o prejuízo tributário calculado).",
    "   - Apresente de forma convincente a(s) estratégia(s) recomendada(s), explicando como resolve(m) o risco de perda patrimonial e venda forçada de ativos, com foco em liquidez, eficiência fiscal e tranquilidade familiar.",
    "   - Se houver 2 estratégias selecionadas, mostre como elas se complementam de forma inteligente.",
    "   - Feche convidando o cliente a dar o próximo passo junto ao seu planejador patrimonial na mesa.",
    "4. O campo 'resumo_pontos' deve trazer de 3 a 5 frases objetivas (para leitura visual quando o cliente clicar em 'Ver o que o Zeno falou'), destacando os números-chave e os ganhos práticos da recomendação."
  ].join("\n");
}

function montarPromptUsuario(
  simulacao: Record<string, unknown>,
  estrategiasIds: string[],
  observacaoAssessor: string
): string {
  const estrategiasDetalhadas = estrategiasIds.map((id) => ({
    id,
    nome: ESTRATEGIAS_CATALOGO[id].nome,
    foco_tecnico: ESTRATEGIAS_CATALOGO[id].foco
  }));

  const contexto = {
    estrategias_para_recomendar: estrategiasDetalhadas,
    quantidade_estrategias: estrategiasDetalhadas.length,
    observacao_contextual_reuniao: observacaoAssessor || "Nenhuma observação adicional.",
    dados_completos_simulacao: simulacao
  };

  return [
    "Analise o dossiê completo da simulação patrimonial abaixo e gere o JSON estruturado da recomendação falada e visual.",
    "Recomende especificamente as estratégias listadas em 'estrategias_para_recomendar' usando os números reais dessa família, falando diretamente com o cliente sem nunca mencionar seleção prévia.",
    "",
    JSON.stringify(contexto)
  ].join("\n");
}

async function gerarDiscursoGroqFallback(
  systemInstruction: string,
  userPrompt: string
): Promise<string | null> {
  if (!GROQ_API_KEY) return null;
  try {
    const resp = await fetchComTimeout(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          temperature: 0.5,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content:
                systemInstruction +
                '\n\nRetorne EXCLUSIVAMENTE um JSON válido com as chaves obrigatórias: "titulo" (string), "fala_texto" (string), "resumo_pontos" (array de 3 a 5 strings) e "proximo_passo" (string).'
            },
            { role: "user", content: userPrompt }
          ]
        })
      },
      12000
    );
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => "");
      console.warn(`[parecer-ia] Groq fallback HTTP ${resp.status}:`, errTxt.slice(0, 250));
      return null;
    }
    const data = await resp.json();
    return data?.choices?.[0]?.message?.content?.trim() || null;
  } catch (err) {
    console.warn("[parecer-ia] Timeout/erro Groq fallback:", err);
    return null;
  }
}

async function gerarDiscursoGemini(
  simulacao: Record<string, unknown>,
  estrategiasIds: string[],
  observacaoAssessor: string
) {
  const schema = {
    type: "object",
    properties: {
      titulo: {
        type: "string",
        description: "Título curto e elegante da recomendação patrimonial (até 80 caracteres)."
      },
      fala_texto: {
        type: "string",
        description: "Texto exato em português do Brasil (125 a 170 palavras) para narração em voz alta diretamente ao cliente."
      },
      resumo_pontos: {
        type: "array",
        items: { type: "string" },
        minItems: 3,
        maxItems: 5,
        description: "3 a 5 pontos objetivos ligando os dados reais da simulação à solução recomendada."
      },
      proximo_passo: {
        type: "string",
        description: "Frase curta de fechamento consultivo sugerindo o próximo passo prático na reunião."
      }
    },
    required: ["titulo", "fala_texto", "resumo_pontos", "proximo_passo"],
    additionalProperties: false
  };

  const systemInstruction = montarSystemInstruction();
  const userPrompt = montarPromptUsuario(simulacao, estrategiasIds, observacaoAssessor);
  const modelosTexto = Array.from(new Set([GEMINI_TEXT_MODEL, ...GEMINI_TEXT_FALLBACK_MODELS]));

  let rawText = "";
  let ultimoErroStatus = 500;

  for (const modeloAtual of modelosTexto) {
    try {
      const genConfig: Record<string, unknown> = { temperature: 0.55 };
      if (modeloAtual === "gemini-3.6-flash") {
        genConfig.thinking_level = "low";
      }

      const resp = await fetchComTimeout(
        "https://generativelanguage.googleapis.com/v1/interactions",
        {
          method: "POST",
          headers: {
            "x-goog-api-key": GEMINI_API_KEY,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: modeloAtual,
            store: false,
            system_instruction: systemInstruction,
            input: userPrompt,
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema
            },
            generation_config: genConfig
          })
        },
        11000
      );

      if (resp.ok) {
        const data = await resp.json();
        const extraido = extrairTextoInteraction(data);
        if (extraido) {
          rawText = extraido;
          break;
        }
      } else {
        ultimoErroStatus = resp.status;
        const errText = await resp.text().catch(() => "");
        console.warn(`[parecer-ia] Gemini Texto (${modeloAtual}) HTTP ${resp.status}:`, errText.slice(0, 260));
        if (resp.status !== 429 && resp.status !== 503 && resp.status !== 404 && resp.status !== 400) {
          break;
        }
      }
    } catch (err) {
      console.warn(`[parecer-ia] Timeout/erro Gemini Texto (${modeloAtual}):`, err);
      ultimoErroStatus = 504;
    }
  }

  // Fallback de alta disponibilidade (Groq) caso todos os modelos Gemini estejam em pico 503
  if (!rawText) {
    const groqText = await gerarDiscursoGroqFallback(systemInstruction, userPrompt);
    if (groqText) {
      rawText = groqText;
    }
  }

  if (!rawText) {
    throw new Error(`Servidores de IA temporariamente sobrecarregados (HTTP ${ultimoErroStatus}). Tente novamente em alguns segundos.`);
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Formato de resposta inesperado ao estruturar o parecer da IA.");
  }

  const falaTexto = typeof parsed.fala_texto === "string" ? parsed.fala_texto.trim() : "";
  if (!falaTexto) {
    throw new Error("O discurso gerado pela IA veio vazio.");
  }

  return {
    titulo: sanitizarTextoCurto(parsed.titulo || "Recomendação de Preservação Patrimonial", 110),
    fala_texto: falaTexto,
    resumo_pontos: Array.isArray(parsed.resumo_pontos)
      ? parsed.resumo_pontos
          .filter((p: unknown) => typeof p === "string" && p.trim().length > 0)
          .slice(0, 5)
          .map((p: string) => p.trim())
      : [],
    proximo_passo: sanitizarTextoCurto(parsed.proximo_passo || "", 260)
  };
}

async function sintetizarVozGeminiBytes(falaTexto: string, voz: string): Promise<Uint8Array | null> {
  const modelosTts =
    GEMINI_TTS_MODEL === GEMINI_TTS_FALLBACK_MODEL
      ? [GEMINI_TTS_MODEL]
      : [GEMINI_TTS_MODEL, GEMINI_TTS_FALLBACK_MODEL];

  for (const modeloTts of modelosTts) {
    try {
      const resp = await fetchComTimeout(
        "https://generativelanguage.googleapis.com/v1beta/interactions",
        {
          method: "POST",
          headers: {
            "x-goog-api-key": GEMINI_API_KEY,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: modeloTts,
            store: false,
            input: [
              {
                type: "user_input",
                content: [
                  {
                    type: "text",
                    text: falaTexto,
                    annotations: [
                      {
                        type: "speech_metadata",
                        style:
                          "Portuguese (Brazil), warm, calm, authoritative private wealth advisor speaking directly to a client in a consultation, natural pacing with clear pauses around financial figures"
                      }
                    ]
                  }
                ]
              }
            ],
            response_format: {
              type: "audio",
              mime_type: "audio/wav"
            },
            generation_config: {
              speech_config: [{ voice: voz }]
            }
          })
        },
        24000
      );

      if (!resp.ok) {
        const errText = await resp.text().catch(() => "");
        console.warn(`[parecer-ia] Gemini TTS (${modeloTts}) HTTP ${resp.status}:`, errText.slice(0, 300));
        if (resp.status !== 429 && resp.status !== 503 && resp.status !== 404) {
          return null;
        }
        continue;
      }

      const data = await resp.json();
      const audio = extrairAudioInteraction(data);
      if (audio?.data) {
        return base64ParaBytes(audio.data);
      }
    } catch (err) {
      console.warn(`[parecer-ia] Timeout/erro Gemini TTS (${modeloTts}):`, err);
    }
  }

  return null;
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
    // 1. Validação Fail-Closed das variáveis de servidor
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      console.error("[parecer-ia] SUPABASE_URL ou SUPABASE_ANON_KEY ausentes.");
      return jsonResponse({ error: "Configuração do servidor de autenticação incompleta." }, 500, corsHeaders);
    }

    if (!GEMINI_API_KEY) {
      console.error("[parecer-ia] GEMINI_API_KEY não configurada nos Secrets do Supabase.");
      return jsonResponse(
        { error: "Chave da API Gemini não configurada no servidor (Secret GEMINI_API_KEY)." },
        503,
        corsHeaders
      );
    }

    // 2. Autenticação obrigatória via JWT do assessor/master
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse({ error: "Acesso não autorizado. Faça login como assessor." }, 401, corsHeaders);
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } }
    });

    const {
      data: { user },
      error: authErr
    } = await supabase.auth.getUser();

    if (authErr || !user) {
      return jsonResponse({ error: "Sessão inválida ou expirada." }, 401, corsHeaders);
    }

    // 3. Leitura do payload
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return jsonResponse({ error: "Payload JSON inválido." }, 400, corsHeaders);
    }

    const acao = body.acao === "audio" ? "audio" : "texto";
    const vozSolicitada = typeof body.voz === "string" && VOZES_PERMITIDAS.has(body.voz) ? body.voz : "Charon";

    // ── ETAPA 2: SÍNTESE DE ÁUDIO BINÁRIO (WAV) ────────────────────────────
    if (acao === "audio") {
      const falaTexto = sanitizarTextoCurto(body.fala_texto, 2200);
      if (falaTexto.length < 15) {
        return jsonResponse({ error: "Texto para síntese de voz inválido." }, 400, corsHeaders);
      }

      const wavBytes = await sintetizarVozGeminiBytes(falaTexto, vozSolicitada);
      if (!wavBytes) {
        return jsonResponse(
          { error: "Síntese de áudio temporariamente indisponível." },
          503,
          corsHeaders
        );
      }

      return new Response(wavBytes, {
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/octet-stream",
          "X-Audio-Mime-Type": "audio/wav"
        }
      });
    }

    // ── ETAPA 1: RATE LIMIT + GERAÇÃO DO DISCURSO PERSONALIZADO ────────────
    const janelaInicio = new Date(Date.now() - JANELA_RATE_LIMIT_MS).toISOString();
    const { count: usoRecente, error: countErr } = await supabase
      .from("audit_logs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .eq("acao", "PARECER_IA_DISPATCH")
      .gte("created_at", janelaInicio);

    if (!countErr && typeof usoRecente === "number" && usoRecente >= MAX_REQUISICOES_JANELA) {
      return jsonResponse(
        {
          error:
            "Limite temporário de gerações de IA atingido (12 a cada 10 minutos). Aguarde alguns instantes e tente novamente."
        },
        429,
        corsHeaders
      );
    }

    const estrategiasIds = validarEstrategias(body.estrategias_escolhidas);
    if (estrategiasIds.length < 1 || estrategiasIds.length > 2) {
      return jsonResponse(
        { error: "Selecione pelo menos 1 e no máximo 2 estratégias de preservação patrimonial." },
        400,
        corsHeaders
      );
    }

    const observacaoAssessor = sanitizarTextoCurto(body.observacao_assessor, 400);
    const simulacao = body.simulacao && typeof body.simulacao === "object" ? body.simulacao : null;

    if (!simulacao) {
      return jsonResponse({ error: "Dados da simulação ausentes." }, 400, corsHeaders);
    }

    const simulacaoSerialized = JSON.stringify(simulacao);
    if (simulacaoSerialized.length > 25000) {
      return jsonResponse({ error: "Dados da simulação excedem o limite permitido." }, 413, corsHeaders);
    }

    // Registra uso antes de invocar modelo (controle atômico de cota)
    const { error: auditErr } = await supabase.from("audit_logs").insert([
      {
        user_id: user.id,
        acao: "PARECER_IA_DISPATCH",
        detalhes: {
          estrategias: estrategiasIds,
          voz: vozSolicitada,
          modelo_texto: GEMINI_TEXT_MODEL,
          modelo_tts: GEMINI_TTS_MODEL
        }
      }
    ]);
    if (auditErr) {
      console.warn("[parecer-ia] Aviso ao registrar audit_logs:", auditErr.message);
    }

    const discurso = await gerarDiscursoGemini(simulacao, estrategiasIds, observacaoAssessor);

    return jsonResponse(
      {
        titulo: discurso.titulo,
        fala_texto: discurso.fala_texto,
        resumo_pontos: discurso.resumo_pontos,
        proximo_passo: discurso.proximo_passo,
        estrategias_nomes: estrategiasIds.map((id) => ESTRATEGIAS_CATALOGO[id].nome)
      },
      200,
      corsHeaders
    );
  } catch (err: any) {
    console.error("[parecer-ia] Erro interno:", err);
    return jsonResponse(
      { error: err?.message || "Erro interno ao gerar recomendação por IA." },
      500,
      corsHeaders
    );
  }
});
