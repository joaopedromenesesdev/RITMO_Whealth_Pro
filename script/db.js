// db.js - Abstração de Acesso a Dados (Supabase Primário + LocalStorage Backup)
// Fonte única da verdade: Supabase. LocalStorage é usado como backup offline.

// ─── Auxiliares ──────────────────────────────────────────────────────────────

// Aguarda a sessão Supabase ser restaurada (resolve race condition no carregamento inicial)
function aguardarSessao(timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!window.supabaseClient) return resolve(null);

    window.supabaseClient.auth.getSession().then(({ data: { session } }) => {
      if (session) return resolve(session);

      const timer = setTimeout(() => {
        sub?.data?.subscription?.unsubscribe();
        resolve(null);
      }, timeoutMs);

      const sub = window.supabaseClient.auth.onAuthStateChange((event, s) => {
        if (event === "INITIAL_SESSION" || event === "SIGNED_IN") {
          clearTimeout(timer);
          sub?.data?.subscription?.unsubscribe();
          resolve(s);
        }
      });
    });
  });
}

// Verifica se um ID é um UUID válido (do Supabase)
function isUUID(str) {
  if (!str) return false;
  const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return pattern.test(str);
}

// Sanitiza valores monetários e numéricos (converte "R$ 1.500,00" ou números para float válido)
function sanitizarNumero(valor, padrao = 0) {
  if (typeof valor === 'number') {
    return isNaN(valor) || !isFinite(valor) ? padrao : valor;
  }
  if (!valor || typeof valor !== 'string') return padrao;
  // Remove R$, espaços, pontos de milhar e substitui vírgula por ponto
  const limpo = valor.replace(/R\$\s?/gi, '').replace(/\./g, '').replace(',', '.').trim();
  const num = parseFloat(limpo);
  return isNaN(num) || !isFinite(num) ? padrao : num;
}

// Sanitiza e valida o payload da simulação antes de salvar no Supabase ou LocalStorage
function sanitizarEValidarSimulacao(relatorio) {
  const erros = [];
  const copia = JSON.parse(JSON.stringify(relatorio || {}));

  // Sanitização de campos texto
  copia.nomeCliente = String(copia.nomeCliente || 'Cliente').trim().substring(0, 150);
  copia.nomeAssessor = String(copia.nomeAssessor || 'Assessor').trim().substring(0, 150);
  
  // Sanitização de valores numéricos principais
  copia.totalPatrimonio = sanitizarNumero(copia.totalPatrimonio, 0);
  copia.prejuizoTributario = sanitizarNumero(copia.prejuizoTributario, 0);

  // Validações básicas de consistência
  if (copia.totalPatrimonio < 0) {
    copia.totalPatrimonio = 0;
    erros.push("Total de patrimônio negativo foi ajustado para 0.");
  }
  if (copia.prejuizoTributario < 0) {
    copia.prejuizoTributario = 0;
    erros.push("Prejuízo tributário negativo foi ajustado para 0.");
  }

  // Sanitiza dados de sessão acoplados se existirem
  if (copia.dadosSessao && typeof copia.dadosSessao === 'object') {
    if (copia.dadosSessao.total_patrimonio) {
      copia.dadosSessao.total_patrimonio = sanitizarNumero(copia.dadosSessao.total_patrimonio, copia.totalPatrimonio);
    }
  }

  return {
    relatorioSanitizado: copia,
    valido: erros.length === 0,
    erros
  };
}

// ─── Utilitários de Criptografia Server-Side (Edge Function crypto-payload) ──
// Zero segredo ou pepper no navegador: toda derivacao de chave AES-256-GCM e
// leitura retrocompativel (v1/v2 -> v3) ocorre exclusivamente no servidor.
async function _invocarCryptoPayload(body) {
  const client = (typeof window !== "undefined" && window.supabaseClient) ? window.supabaseClient : null;
  if (!client || !client.functions || typeof client.functions.invoke !== "function") {
    throw new Error("Serviço de criptografia do servidor indisponível.");
  }
  const { data, error } = await client.functions.invoke("crypto-payload", { body });
  if (error) {
    throw error;
  }
  if (data && data.error) {
    throw new Error(data.error);
  }
  return data;
}

async function _criptografarPayload(payload, userId) {
  if (!payload || typeof payload !== "object") return payload;
  try {
    const resp = await _invocarCryptoPayload({
      action: "encrypt",
      ownerId: userId,
      payload
    });
    const encrypted = resp && resp.encrypted;
    if (
      !encrypted ||
      encrypted._encrypted !== true ||
      typeof encrypted.ciphertext !== "string" ||
      typeof encrypted.iv !== "string"
    ) {
      throw new Error("Resposta inválida do serviço de criptografia.");
    }
    return encrypted;
  } catch (e) {
    console.error("[_criptografarPayload] Falha crítica ao criptografar payload no servidor:", e);
    throw new Error("Falha ao criptografar os dados da simulação no servidor. Salvamento bloqueado por segurança.");
  }
}

async function _descriptografarPayload(payload, userId) {
  if (!payload || typeof payload !== "object" || !payload._encrypted || !payload.ciphertext) {
    return payload; // Retrocompatibilidade: dados antigos não criptografados retornam intactos
  }

  try {
    const resp = await _invocarCryptoPayload({
      action: "decrypt",
      ownerId: userId,
      payload
    });
    if (resp && resp.decrypted && typeof resp.decrypted === "object") {
      return resp.decrypted;
    }
    throw new Error("Resposta inválida na descriptografia server-side.");
  } catch (e) {
    console.warn("[_descriptografarPayload] Falha ao descriptografar payload no servidor:", e);
    return payload;
  }
}

async function _descriptografarLotePayloads(itens) {
  const mapa = new Map();
  if (!Array.isArray(itens) || itens.length === 0) return mapa;

  const CHUNK_SIZE = 200;
  for (let i = 0; i < itens.length; i += CHUNK_SIZE) {
    const lote = itens.slice(i, i + CHUNK_SIZE);
    try {
      const resp = await _invocarCryptoPayload({
        action: "decrypt_batch",
        items: lote
      });
      const results = Array.isArray(resp && resp.results) ? resp.results : [];
      results.forEach((res) => {
        if (res && res.id !== undefined && res.id !== null) {
          mapa.set(String(res.id), res.ok ? res.decrypted : res.decrypted);
        }
      });
    } catch (e) {
      console.warn("[_descriptografarLotePayloads] Falha ao descriptografar lote no servidor:", e);
    }
  }
  return mapa;
}

function _parsearDadosCompletosBruto(rawDados) {
  if (typeof rawDados === "string" && rawDados.length > 0) {
    try {
      return JSON.parse(rawDados);
    } catch (e) {
      console.warn("[_mapearLinhaSupabase] Falha ao parsear dados_completos como string:", e);
      return null;
    }
  }
  return rawDados;
}

// Mapeia linha do Supabase para objeto padronizado (com descriptografia server-side se necessário)
async function _mapearLinhaSupabaseAsync(item, fallbackUserId, dadosPreDescriptografados = undefined) {
  const ownerId = item.user_id || fallbackUserId || null;
  let dadosCompletos = dadosPreDescriptografados !== undefined
    ? dadosPreDescriptografados
    : _parsearDadosCompletosBruto(item.dados_completos);

  if (
    dadosPreDescriptografados === undefined &&
    dadosCompletos &&
    typeof dadosCompletos === "object" &&
    dadosCompletos._encrypted
  ) {
    dadosCompletos = await _descriptografarPayload(dadosCompletos, ownerId);
  }

  return {
    id: item.id,
    userId: ownerId,
    nomeCliente: item.nome_cliente,
    nomeAssessor: item.nome_assessor,
    totalPatrimonio: Number(item.total_patrimonio),
    prejuizoTributario: Number(item.prejuizo_tributario),
    dataCriacao: item.data_criacao,
    dataReuniao: dadosCompletos?.data_reuniao || new Date(item.data_criacao).toLocaleDateString("pt-BR"),
    dadosSessao: dadosCompletos
  };
}

// Verifica de forma segura se a sessão pertence a um usuário Master (exclusivamente via profiles.role server-side)
async function _verificarUsuarioMasterAsync(session) {
  if (!session || !session.user) return false;
  if (typeof window.authIsMaster === "function" && window.authIsMaster(session.user)) return true;
  if (session.user.role === "master" || session.user.profile_role === "master") return true;
  if (window.supabaseClient) {
    try {
      const { data: profile } = await window.supabaseClient
        .from("profiles")
        .select("role")
        .eq("id", session.user.id)
        .maybeSingle();
      if (profile && profile.role === "master") {
        session.user.role = "master";
        session.user.profile_role = "master";
        return true;
      }
    } catch (e) { }
  }
  return false;
}

// Grava evento de auditoria no Supabase exclusivamente via RPC validada (anti log-poisoning)
async function dbRegistrarAuditLog(acao, relatorioId = null, detalhes = {}) {
  if (window.supabaseClient) {
    try {
      const session = await aguardarSessao();
      if (!session?.user?.id) return;
      await window.supabaseClient.rpc("registrar_audit_log_cliente", {
        p_acao: String(acao || "").trim().toUpperCase(),
        p_relatorio_id: relatorioId ? String(relatorioId) : null,
        p_detalhes: (detalhes && typeof detalhes === "object" && !Array.isArray(detalhes)) ? detalhes : {}
      });
    } catch (e) {
      console.warn("[dbRegistrarAuditLog] Não foi possível gravar log de auditoria:", e);
    }
  }
}

// Funções auxiliares para cache efêmero de sessão (sessionStorage — zero persistência em localStorage)
function _purgarLegadoLocalStorageBackups(prefixo) {
  if (typeof localStorage === "undefined") return;
  try {
    Object.keys(localStorage)
      .filter(k => k.startsWith(prefixo))
      .forEach(k => localStorage.removeItem(k));
  } catch (e) { }
}

function _obterBackupLocal(userId) {
  if (!userId || typeof sessionStorage === "undefined") return [];
  try {
    const key = `relatorios_backup_${userId}`;
    const data = sessionStorage.getItem(key);
    return data ? JSON.parse(data) : [];
  } catch (e) {
    console.error("[_obterBackupLocal] Erro ao carregar cache de sessão:", e);
    return [];
  }
}

function _limparBackupsDeOutrosUsuarios(userIdAtivo) {
  _purgarLegadoLocalStorageBackups("relatorios_backup_");
  if (typeof sessionStorage === "undefined" || !userIdAtivo) return;
  try {
    const chaveAtiva = `relatorios_backup_${userIdAtivo}`;
    Object.keys(sessionStorage)
      .filter(k => k.startsWith("relatorios_backup_") && k !== chaveAtiva)
      .forEach(k => sessionStorage.removeItem(k));
  } catch (e) { }
}

function _salvarBackupLocal(userId, relatorios) {
  if (!userId || typeof sessionStorage === "undefined") return;
  try {
    _limparBackupsDeOutrosUsuarios(userId);
    const key = `relatorios_backup_${userId}`;
    sessionStorage.setItem(key, JSON.stringify(relatorios));
  } catch (e) {
    console.error("[_salvarBackupLocal] Erro ao salvar cache de sessão:", e);
  }
}

function _salvarOuAtualizarItemBackup(userId, relatorio) {
  if (!userId) return;
  const list = _obterBackupLocal(userId);
  const index = list.findIndex(item => item.id === relatorio.id);
  if (index !== -1) {
    list[index] = relatorio;
  } else {
    list.unshift(relatorio);
  }
  _salvarBackupLocal(userId, list);
}

function _removerItemBackup(userId, id) {
  if (!userId) return;
  const list = _obterBackupLocal(userId);
  const filtrados = list.filter(item => item.id !== id);
  _salvarBackupLocal(userId, filtrados);
}

// ─── Resiliência de Rede: Retry Automático com Backoff Exponencial ──────────
async function executarComRetry(operacaoAsync, maxTentativas = 3, atrasoBaseMs = 300) {
  let tentativa = 0;
  while (tentativa < maxTentativas) {
    try {
      return await operacaoAsync();
    } catch (erro) {
      tentativa++;
      if (tentativa >= maxTentativas) {
        throw erro;
      }
      const delay = atrasoBaseMs * Math.pow(2, tentativa - 1);
      console.warn(`[Rede/Supabase] Tentativa ${tentativa} falhou. Repetindo em ${delay}ms...`, erro);
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

// ─── CRUD Principal ──────────────────────────────────────────────────────────

// Carregar relatórios do Supabase (com retry automático e fallback para LocalStorage)
// Por padrão (incluirTodosEquipe = false), retorna estritamente os relatórios do próprio usuário autenticado,
// mantendo o Dashboard pessoal e a exportação LGPD isolados mesmo para contas Master.
async function dbObterRelatorios(incluirTodosEquipe = false) {
  if (window.supabaseClient) {
    try {
      const session = await aguardarSessao();
      if (session) {
        const isMaster = incluirTodosEquipe ? await _verificarUsuarioMasterAsync(session) : false;
        const fetchRemote = async () => {
          let query = window.supabaseClient
            .from('relatorios')
            .select('*')
            .order('data_criacao', { ascending: false });
          if (!isMaster || !incluirTodosEquipe) {
            query = query.eq('user_id', session.user.id);
          }
          const { data, error } = await query;
          if (error) throw error;
          return data;
        };

        const data = await executarComRetry(fetchRemote, 3, 300);
        const fallbackId = incluirTodosEquipe ? null : session.user.id;
        const linhas = Array.isArray(data) ? data : [];

        // Descriptografia em lote (1 chamada HTTP) para máxima performance no Dashboard/Master
        const itensCriptografados = [];
        const dadosParseadosPorId = new Map();
        linhas.forEach((item, idx) => {
          const keyId = String(item.id || `idx_${idx}`);
          const parsed = _parsearDadosCompletosBruto(item.dados_completos);
          dadosParseadosPorId.set(keyId, parsed);
          if (parsed && typeof parsed === "object" && parsed._encrypted && parsed.ciphertext) {
            itensCriptografados.push({
              id: keyId,
              ownerId: item.user_id || fallbackId || session.user.id,
              payload: parsed
            });
          }
        });

        const mapaDescriptografado = itensCriptografados.length > 0
          ? await _descriptografarLotePayloads(itensCriptografados)
          : new Map();

        const mapeados = await Promise.all(
          linhas.map((item, idx) => {
            const keyId = String(item.id || `idx_${idx}`);
            const preDec = mapaDescriptografado.has(keyId)
              ? mapaDescriptografado.get(keyId)
              : dadosParseadosPorId.get(keyId);
            return _mapearLinhaSupabaseAsync(item, fallbackId, preDec);
          })
        );
        // Atualiza o backup local exclusivamente com os relatórios pertencentes ao próprio usuário
        const apenasProprios = incluirTodosEquipe
          ? mapeados.filter(r => String(r.userId || "") === String(session.user.id))
          : mapeados;
        _salvarBackupLocal(session.user.id, apenasProprios);
        return mapeados;
      } else {
        console.warn("[dbObterRelatorios] Sessão não disponível.");
      }
    } catch (e) {
      console.error("[dbObterRelatorios] Erro ao obter relatórios do Supabase:", e);
      // Fallback para backup local
      const session = await aguardarSessao();
      const userId = session?.user?.id;
      if (userId) {
        console.warn("[dbObterRelatorios] Carregando relatórios do backup local (offline).");
        return _obterBackupLocal(userId);
      }
    }
  }

  return [];
}

// Função dedicada para o Painel de Usabilidade Master consultar todos os relatórios da equipe
async function dbObterTodosRelatoriosEquipe() {
  return await dbObterRelatorios(true);
}
if (typeof window !== "undefined") {
  window.dbObterTodosRelatoriosEquipe = dbObterTodosRelatoriosEquipe;
}

// Salvar/Atualizar um relatório no Supabase (com sincronização local)
async function dbSalvarRelatorio(relatorioEntrada) {
  if (sessionStorage.getItem("modo_auditoria_master") === "true") {
    console.log("[dbSalvarRelatorio] Modo de auditoria Master ativo — salvamento cancelado para preservar os dados originais do assessor.");
    return relatorioEntrada?.id || "audit_readonly";
  }

  const { relatorioSanitizado: relatorio } = sanitizarEValidarSimulacao(relatorioEntrada);
  let idFinal = relatorio.id;

  if (window.supabaseClient) {
    try {
      const session = await aguardarSessao();
      const userId = session?.user?.id;

      if (!userId) {
        throw new Error("Usuário não autenticado.");
      }

      // Se um Master estiver atualizando o relatório de um assessor, preserva o user_id original do assessor
      const ownerId = (isUUID(relatorio.id) && relatorioEntrada.userId)
        ? relatorioEntrada.userId
        : (sessionStorage.getItem("current_report_owner_id") || userId);

      const payload = {
        nome_cliente: relatorio.nomeCliente,
        nome_assessor: relatorio.nomeAssessor,
        total_patrimonio: relatorio.totalPatrimonio,
        prejuizo_tributario: relatorio.prejuizoTributario,
        dados_completos: await _criptografarPayload(relatorio.dadosSessao, ownerId),
        user_id: ownerId
      };

      if (isUUID(relatorio.id)) {
        // Atualiza registro existente no Supabase
        payload.id = relatorio.id;
        const { error } = await window.supabaseClient
          .from('relatorios')
          .upsert(payload);
        if (error) throw error;
        idFinal = relatorio.id;
        console.log("[dbSalvarRelatorio] Relatório atualizado no Supabase:", idFinal);
      } else {
        // Novo registro: insere e obtém o UUID gerado pelo banco
        const { data, error } = await window.supabaseClient
          .from('relatorios')
          .insert([payload])
          .select();
        if (error) throw error;
        if (data && data[0]) {
          idFinal = data[0].id;
          // Atualiza o ID da sessão com o UUID real do Supabase
          sessionStorage.setItem("current_report_id", idFinal);
          console.log("[dbSalvarRelatorio] Novo relatório inserido no Supabase:", idFinal);
        }
      }

      // Atualiza localmente no backup
      const relatorioAtualizado = { ...relatorio, id: idFinal, userId: ownerId };
      _salvarOuAtualizarItemBackup(userId, relatorioAtualizado);

    } catch (e) {
      console.error("[dbSalvarRelatorio] Erro no Supabase:", e);
      // Se falhou no Supabase, salva no backup local com o ID atual (pode ser temporário)
      const session = await aguardarSessao();
      const userId = session?.user?.id;
      if (userId) {
        console.warn("[dbSalvarRelatorio] Salvando no backup local devido a falha no Supabase.");
        _salvarOuAtualizarItemBackup(userId, relatorio);
      }
      throw e;
    }
  } else {
    console.error("[dbSalvarRelatorio] Cliente Supabase não configurado.");
  }

  return idFinal;
}

// Excluir um relatório do Supabase (e do cache local)
async function dbExcluirRelatorio(id) {
  if (window.supabaseClient) {
    try {
      const session = await aguardarSessao();
      const userId = session?.user?.id;

      if (!userId) {
        throw new Error("Usuário não autenticado.");
      }

      const isMaster = await _verificarUsuarioMasterAsync(session);

      // Remove do backup local
      _removerItemBackup(userId, id);

      if (isUUID(id)) {
        let query = window.supabaseClient
          .from('relatorios')
          .delete()
          .eq('id', id);

        if (!isMaster) {
          query = query.eq('user_id', userId);
        }

        const { error } = await query;

        if (error) throw error;
        console.log("[dbExcluirRelatorio] Relatório excluído do Supabase:", id);
      }
    } catch (e) {
      console.error("[dbExcluirRelatorio] Erro ao excluir do Supabase:", e);
      throw e;
    }
  }
}

// ─── Auto-Save com Debounce ──────────────────────────────────────────────────
// Chamado pelas páginas do simulador a cada alteração relevante.
// Usa debounce de 1,5s para não sobrecarregar o banco com requisições durante digitação.

let _autoSaveTimer = null;

function dbAutoSalvar() {
  // Não salva se não houver dados mínimos (evita salvar relatórios vazios)
  const familiaStr = sessionStorage.getItem("familia");
  const totalPat = Number(sessionStorage.getItem("total_patrimonio")) || 0;
  if (!familiaStr && totalPat === 0) return;

  clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(async () => {
    await dbAutoSalvarExecutar();
  }, 1500);
}

// Executa o salvamento imediatamente (sem debounce). Usado antes de gerar o PDF.
async function dbAutoSalvarExecutar() {
  if (sessionStorage.getItem("modo_auditoria_master") === "true") {
    console.log("[dbAutoSalvar] Modo de auditoria Master ativo — salvamento automático desativado para preservar os dados originais do assessor.");
    return;
  }

  const familiaStr = sessionStorage.getItem("familia");
  if (!familiaStr) {
    console.warn("[dbAutoSalvar] Nenhum dado de família — relatório não será salvo.");
    return;
  }

  const familia = JSON.parse(familiaStr);
  const nomeCliente = familia.nome || "Cliente";
  const nomeAssessor = sessionStorage.getItem("nome_assessor") || "Assessor";
  const dataReuniao = sessionStorage.getItem("data_reuniao") || new Date().toLocaleDateString("pt-BR");
  const totalPatrimonio = Number(sessionStorage.getItem("total_patrimonio")) || 0;

  let prejuizoTributario = 0;
  const prejuizoFinalStr = sessionStorage.getItem("prejuizo_final");
  if (prejuizoFinalStr) {
    try {
      const finalObj = JSON.parse(prejuizoFinalStr);
      prejuizoTributario = finalObj.prejuizoAtual || 0;
    } catch (e) { /* ignora */ }
  }

  // Identificador da simulação (reutiliza ou cria)
  let reportId = sessionStorage.getItem("current_report_id");
  if (!reportId) {
    reportId = "tmp_" + Date.now(); // ID temporário até salvar no Supabase
    sessionStorage.setItem("current_report_id", reportId);
  }

  // Consolida todos os dados da sessão (usando AppState se disponível)
  let sessionData = {};
  if (window.AppState && typeof window.AppState.exportSnapshot === "function") {
    sessionData = window.AppState.exportSnapshot();

    // ── GARANTIA: Corrige patrimonio.dados lendo diretamente do sessionStorage raw ──
    // O AppState pode ter convertido strings PT-BR ("100.000,00") para NaN→0.
    // Aqui relemos os valores raw e usamos sanitizarNumero() para garantir precisão.
    const rawPatrimonioDados = sessionStorage.getItem("patrimonio_dados");
    if (rawPatrimonioDados) {
      try {
        const rawParsed = JSON.parse(rawPatrimonioDados);
        const campos = ["rf", "rv", "inter", "prev", "offshore", "apt", "casa", "terr", "galp", "bens", "bens_particulares"];
        const dadosCorrigidos = {};
        campos.forEach(c => { dadosCorrigidos[c] = sanitizarNumero(rawParsed[c], 0); });
        dadosCorrigidos.empresas = Array.isArray(rawParsed.empresas) ? rawParsed.empresas : [];
        dadosCorrigidos.temEmpresas = rawParsed.temEmpresas || "nao";
        dadosCorrigidos.qtdEmpresas = rawParsed.qtdEmpresas || "";
        dadosCorrigidos.offshore_modo = rawParsed.offshore_modo || "brl";
        dadosCorrigidos.offshore_ptax = sanitizarNumero(rawParsed.offshore_ptax, 1) || 1;
        dadosCorrigidos.offshore_brl = (rawParsed.offshore_brl !== undefined && rawParsed.offshore_brl !== null && rawParsed.offshore_brl !== "")
          ? sanitizarNumero(rawParsed.offshore_brl, 0)
          : (dadosCorrigidos.offshore_modo === "usd" ? dadosCorrigidos.offshore * dadosCorrigidos.offshore_ptax : dadosCorrigidos.offshore);
        dadosCorrigidos.tipo_conta_exterior = rawParsed.tipo_conta_exterior || "individual";
        dadosCorrigidos.cota_falecido_tic = rawParsed.cota_falecido_tic !== undefined ? rawParsed.cota_falecido_tic : "50";
        dadosCorrigidos.percentual_us_situs = rawParsed.percentual_us_situs !== undefined ? rawParsed.percentual_us_situs : "100";
        dadosCorrigidos.qtd_ativos_sem_estate_tax = Number(rawParsed.qtd_ativos_sem_estate_tax) || 0;
        dadosCorrigidos.ativos_sem_estate_tax = Array.isArray(rawParsed.ativos_sem_estate_tax) ? rawParsed.ativos_sem_estate_tax : [];

        if (sessionData.patrimonio) {
          sessionData.patrimonio.dados = dadosCorrigidos;
          // Também atualiza o total com o valor direto do sessionStorage (já é número)
          const totalRaw = Number(sessionStorage.getItem("total_patrimonio")) || 0;
          sessionData.patrimonio.total = totalRaw;
          sessionData.patrimonio.totalNacional = Number(sessionStorage.getItem("total_patrimonio_nacional")) || Math.max(0, totalRaw - (dadosCorrigidos.offshore_brl || 0));
        }
      } catch (e) {
        console.warn("[dbAutoSalvarExecutar] Não foi possível corrigir patrimônio_dados:", e);
      }
    }
  } else {
    const keysToSave = [
      "patrimonio_dados", "total_patrimonio", "nome_assessor", "data_reuniao",
      "familia", "evolucao_dados", "evolucao_inputs", "mercado_premissas",
      "tributario_inputs", "prejuizo_final", "partilha_dados", "segunda_morte_dados",
      "current_report_id",
      "carteira_ativos", "carteira_movimentacoes",
      "renda_passiva_inputs", "renda_passiva_resultados",
      "premissas_macro"
    ];
    keysToSave.forEach(key => {
      const val = sessionStorage.getItem(key);
      if (val) {
        try { sessionData[key] = JSON.parse(val); }
        catch (e) { sessionData[key] = val; }
      }
    });
  }


  const relatorio = {
    id: reportId,
    nomeCliente,
    nomeAssessor,
    dataReuniao,
    totalPatrimonio,
    prejuizoTributario,
    dataCriacao: new Date().toISOString(),
    dadosSessao: sessionData
  };

  try {
    if (typeof window.notificarAutoSave === "function") window.notificarAutoSave("salvando");
    const novoId = await dbSalvarRelatorio(relatorio);
    // Atualiza o ID na sessão caso tenha sido promovido a UUID pelo Supabase
    if (novoId && novoId !== reportId) {
      sessionStorage.setItem("current_report_id", novoId);
    }
    if (typeof window.notificarAutoSave === "function") window.notificarAutoSave("salvo");
  } catch (e) {
    console.error("[dbAutoSalvar] Falha ao salvar relatório:", e);
    if (typeof window.notificarAutoSave === "function") window.notificarAutoSave("offline");
  }
}

// ─── Ferramentas LGPD: Portabilidade e Exclusão de Dados (Art. 18 LGPD) ───────

// Exporta todos os dados do titular em JSON estruturado legível por máquina (Portabilidade)
async function dbExportarDadosCompletos() {
  const [relatorios, vendas] = await Promise.all([
    dbObterRelatorios(false),
    dbObterVendas(false)
  ]);
  const session = await aguardarSessao();
  const userId = session?.user?.id || "anonimo";
  const userEmail = session?.user?.email || "desconhecido";

  return {
    conformidade: "Lei Geral de Proteção de Dados (Lei 13.709/2018 - LGPD)",
    data_geracao: new Date().toISOString(),
    titular: {
      user_id: userId,
      email: userEmail,
      role: session?.user?.role || "assessor"
    },
    total_relatorios_mapeados: relatorios.length,
    total_vendas_registradas: vendas.length,
    relatorios: relatorios,
    vendas: vendas
  };
}

// Exclui todos os dados do usuário autenticado no sistema (Direito ao Esquecimento)
async function dbSolicitarExclusaoConta() {
  if (!window.supabaseClient) return false;
  try {
    const session = await aguardarSessao();
    const userId = session?.user?.id;
    if (!userId) throw new Error("Usuário não autenticado.");

    // Tenta via RPC seguro do Supabase (anonimiza PII fiscal/suporte/perfil e expurga relatórios)
    const { error: rpcErr } = await window.supabaseClient.rpc("solicitar_exclusao_meus_dados");
    if (rpcErr) {
      throw rpcErr;
    }

    // Revoga sessões ativas em todos os dispositivos e limpa caches efêmeros/legados
    try {
      await window.supabaseClient.auth.signOut({ scope: "global" });
    } catch (_) { }

    _purgarLegadoLocalStorageBackups("relatorios_backup_");
    _purgarLegadoLocalStorageBackups("vendas_backup_");
    if (typeof window.authPurgarCachesLocaisUsuario === "function") {
      window.authPurgarCachesLocaisUsuario(null);
    }
    if (typeof sessionStorage !== "undefined") sessionStorage.clear();
    return true;
  } catch (e) {
    console.error("[dbSolicitarExclusaoConta] Erro ao expurgar dados:", e);
    throw e;
  }
}

// Registra um novo chamado de suporte na tabela suporte_chamados (Supabase) e despacha por e-mail
async function dbRegistrarChamadoSuporte(dados) {
  if (!dados || typeof dados !== "object") throw new Error("Dados do chamado inválidos.");

  let safePrint = null;
  if (dados.print_imagem && typeof dados.print_imagem === "string") {
    const rawPrint = dados.print_imagem.trim();
    const isImageFormat = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(rawPrint);
    if (isImageFormat && rawPrint.length <= 3500000) {
      safePrint = rawPrint;
    } else {
      console.warn("[dbRegistrarChamadoSuporte] Imagem anexada descartada: formato não permitido ou tamanho superior a 3.5MB.");
    }
  }

  const payload = {
    assessor_nome: String(dados.assessor_nome || "").trim().slice(0, 150),
    assessor_email: String(dados.assessor_email || "").trim().slice(0, 150),
    tipo: String(dados.tipo || "duvida").trim().slice(0, 80),
    assunto: String(dados.assunto || "").trim().slice(0, 200),
    mensagem: String(dados.mensagem || "").trim().slice(0, 3000),
    pagina_origem: String(dados.pagina_origem || (typeof window !== "undefined" ? window.location.pathname : "")).trim().slice(0, 200),
    print_imagem: safePrint,
    status: "aberto"
  };

  if (!payload.assunto || !payload.mensagem) {
    throw new Error("Por favor, preencha o assunto e a descrição do chamado.");
  }

  const client = window.supabaseClient;
  if (client) {
    try {
      const session = await aguardarSessao(1500);
      if (session?.user?.id) {
        payload.user_id = session.user.id;
      }
      const { data, error } = await client.from("suporte_chamados").insert([payload]).select().maybeSingle();
      if (error) {
        console.warn("[dbRegistrarChamadoSuporte] Aviso ao gravar no Supabase:", error.message);
      }

      // Dispara envio do e-mail em background via Edge Function
      if (client.functions) {
        client.functions.invoke("suporte-email", {
          body: {
            ...payload,
            destinatario: "suporte@pacecapital.com.br",
            chamado_id: data?.id || null,
            enviado_em: new Date().toISOString()
          }
        }).then(({ data: funcData, error: funcErr }) => {
          if (funcErr) {
            console.warn("[dbRegistrarChamadoSuporte] Aviso da Edge Function de e-mail:", funcErr.message || funcErr);
          } else {
            console.log("[dbRegistrarChamadoSuporte] E-mail despachado com sucesso.");
          }
        }).catch(e => {
          console.warn("[dbRegistrarChamadoSuporte] Falha na rede da Edge Function:", e.message || e);
        });
      }

      return { success: true, id: data?.id || "chamado-" + Date.now() };
    } catch (err) {
      console.warn("[dbRegistrarChamadoSuporte] Falha na rede do Supabase:", err.message || err);
      return { success: true, id: "offline-" + Date.now() };
    }
  }

  return { success: true, id: "local-" + Date.now() };
}

if (typeof window !== "undefined") {
  window.dbRegistrarChamadoSuporte = dbRegistrarChamadoSuporte;
}

// ─── Sistema de Contabilização e Gestão de Vendas (Modelo Híbrido 1:N) ────────

const PACE_PRODUTO_VENDA_PADRAO = "Seguro de Vida";
const PACE_COMISSIONAMENTOS_VENDA = Object.freeze({
  MAG: 57,
  POB: 70
});

// Calcula percentual e valor da comissão para MAG (57%) ou POB (70%) de forma determinística
function calcularComissaoVenda(valorVenda, comissionamentoRaw) {
  const valorSeguro = Math.max(0, sanitizarNumero(valorVenda, 0));
  const codigo = String(comissionamentoRaw ?? "").trim().toUpperCase();
  if (!codigo) {
    return { comissionamento: null, percentualComissao: null, valorComissao: 0, invalido: false };
  }
  const percentual = PACE_COMISSIONAMENTOS_VENDA[codigo];
  if (!percentual) {
    return { comissionamento: null, percentualComissao: null, valorComissao: 0, invalido: true };
  }
  const valorComissao = Math.round(((valorSeguro * percentual) / 100) * 100) / 100;
  return {
    comissionamento: codigo,
    percentualComissao: percentual,
    valorComissao,
    invalido: false
  };
}

function _normalizarDataISOVenda(dataRaw) {
  if (typeof dataRaw === "string") {
    const limpa = dataRaw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(limpa)) {
      const parsed = new Date(`${limpa}T12:00:00Z`);
      if (!isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === limpa) {
        return limpa;
      }
    }
    const parsedIso = new Date(limpa);
    if (!isNaN(parsedIso.getTime())) {
      return parsedIso.toISOString().slice(0, 10);
    }
  } else if (dataRaw instanceof Date && !isNaN(dataRaw.getTime())) {
    return dataRaw.toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

// Sanitiza e valida os dados de uma venda antes de persistir no Supabase ou cache local
function sanitizarEValidarVenda(vendaEntrada) {
  const erros = [];
  const src = (vendaEntrada && typeof vendaEntrada === "object") ? vendaEntrada : {};

  const nomeCliente = String(src.nomeCliente ?? src.nome_cliente ?? "").trim().slice(0, 200);
  const nomeAssessor = String(src.nomeAssessor ?? src.nome_assessor ?? "").trim().slice(0, 200);
  const produto = String(src.produto ?? "").trim().slice(0, 120);
  const observacao = String(src.observacao ?? "").trim().slice(0, 1000);
  let valorVenda = sanitizarNumero(src.valorVenda ?? src.valor_venda, 0);
  const dataVenda = _normalizarDataISOVenda(src.dataVenda ?? src.data_venda);
  const comissaoCalc = calcularComissaoVenda(Math.max(0, valorVenda), src.comissionamento);

  const rawRelId = String(src.relatorioId ?? src.relatorio_id ?? "").trim();
  const relatorioId = isUUID(rawRelId) ? rawRelId : null;

  const rawUserId = String(src.userId ?? src.user_id ?? "").trim();
  const userId = isUUID(rawUserId) ? rawUserId : null;

  const rawId = String(src.id ?? "").trim();
  const id = rawId || null;

  if (!nomeCliente) {
    erros.push("Informe o nome do cliente.");
  }
  if (!produto) {
    erros.push("Informe o produto ou serviço vendido.");
  }
  if (valorVenda < 0) {
    valorVenda = 0;
    erros.push("O valor da venda não pode ser negativo.");
  }
  if (comissaoCalc.invalido) {
    erros.push("Comissionamento inválido. Escolha MAG (57%), POB (70%) ou deixe opcional.");
  }

  return {
    vendaSanitizada: {
      id,
      userId,
      relatorioId,
      nomeCliente,
      nomeAssessor: nomeAssessor || "Assessor",
      produto,
      valorVenda: Math.round(valorVenda * 100) / 100,
      comissionamento: comissaoCalc.comissionamento,
      percentualComissao: comissaoCalc.percentualComissao,
      valorComissao: comissaoCalc.valorComissao,
      dataVenda,
      observacao
    },
    valido: erros.length === 0,
    erros
  };
}

// Mapeia linha da tabela public.vendas para objeto padronizado
function _mapearLinhaVendaSupabase(item, fallbackUserId = null) {
  if (!item || typeof item !== "object") return null;
  const valorVenda = Number(item.valor_venda) || 0;
  const comissaoCalc = calcularComissaoVenda(valorVenda, item.comissionamento);
  const valorComissao = (item.valor_comissao !== undefined && item.valor_comissao !== null)
    ? Math.max(0, Number(item.valor_comissao) || 0)
    : comissaoCalc.valorComissao;

  return {
    id: item.id,
    userId: item.user_id || fallbackUserId || null,
    relatorioId: item.relatorio_id || null,
    nomeCliente: item.nome_cliente || "Cliente",
    nomeAssessor: item.nome_assessor || "Assessor",
    produto: item.produto || "",
    valorVenda,
    comissionamento: comissaoCalc.comissionamento,
    percentualComissao: comissaoCalc.percentualComissao,
    valorComissao: Math.round(valorComissao * 100) / 100,
    dataVenda: _normalizarDataISOVenda(item.data_venda || item.created_at),
    observacao: item.observacao || "",
    createdBy: item.created_by || null,
    createdAt: item.created_at || null,
    updatedAt: item.updated_at || null
  };
}

// Funções auxiliares de cache efêmero de vendas (sessionStorage — zero persistência em localStorage)
function _limparBackupsVendasDeOutrosUsuarios(userIdAtivo) {
  _purgarLegadoLocalStorageBackups("vendas_backup_");
  if (typeof sessionStorage === "undefined" || !userIdAtivo) return;
  try {
    const chaveAtiva = `vendas_backup_${userIdAtivo}`;
    Object.keys(sessionStorage)
      .filter(k => k.startsWith("vendas_backup_") && k !== chaveAtiva)
      .forEach(k => sessionStorage.removeItem(k));
  } catch (e) { }
}

function _obterBackupLocalVendas(userId) {
  if (typeof sessionStorage === "undefined" || !userId) return [];
  try {
    const raw = sessionStorage.getItem(`vendas_backup_${userId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.warn("[_obterBackupLocalVendas] Erro ao ler cache de sessão de vendas:", e);
    return [];
  }
}

function _salvarBackupLocalVendas(userId, vendas) {
  if (typeof sessionStorage === "undefined" || !userId) return;
  try {
    _limparBackupsVendasDeOutrosUsuarios(userId);
    sessionStorage.setItem(`vendas_backup_${userId}`, JSON.stringify(Array.isArray(vendas) ? vendas : []));
  } catch (e) {
    console.warn("[_salvarBackupLocalVendas] Erro ao salvar cache de sessão de vendas:", e);
  }
}

function _salvarOuAtualizarVendaBackup(userId, venda) {
  if (!userId || !venda || !venda.id) return;
  const lista = _obterBackupLocalVendas(userId);
  const idx = lista.findIndex(v => String(v.id) === String(venda.id));
  if (idx !== -1) {
    lista[idx] = venda;
  } else {
    lista.unshift(venda);
  }
  _salvarBackupLocalVendas(userId, lista);
}

function _removerVendaBackup(userId, vendaId) {
  if (!userId || !vendaId) return;
  const lista = _obterBackupLocalVendas(userId);
  _salvarBackupLocalVendas(userId, lista.filter(v => String(v.id) !== String(vendaId)));
}

// Consolida métricas de vendas e taxa de conversão real sobre relatórios únicos (modelo híbrido 1:N)
function calcularMetricasVendas(vendas = [], relatorios = []) {
  const listaVendas = Array.isArray(vendas) ? vendas.filter(Boolean) : [];
  const listaRelatorios = Array.isArray(relatorios) ? relatorios.filter(Boolean) : [];

  const porRelatorio = {};
  const porUsuario = {};
  const relatorioIdsPresentes = new Set(listaRelatorios.map(r => String(r.id || "")).filter(Boolean));
  const relatoriosConvertidosSet = new Set();

  let valorTotalVendas = 0;
  let valorTotalComissao = 0;
  let vendasVinculadas = 0;
  let vendasAvulsas = 0;

  listaVendas.forEach(v => {
    const valor = Math.max(0, Number(v.valorVenda ?? v.valor_venda) || 0);
    const comissaoVal = (v.valorComissao !== undefined || v.valor_comissao !== undefined)
      ? Math.max(0, Number(v.valorComissao ?? v.valor_comissao) || 0)
      : calcularComissaoVenda(valor, v.comissionamento).valorComissao;
    valorTotalVendas += valor;
    valorTotalComissao += comissaoVal;

    const relId = v.relatorioId ? String(v.relatorioId) : (v.relatorio_id ? String(v.relatorio_id) : "");
    if (relId) {
      vendasVinculadas += 1;
      if (!porRelatorio[relId]) {
        porRelatorio[relId] = { quantidade: 0, valorTotal: 0, valorComissaoTotal: 0, vendas: [] };
      }
      porRelatorio[relId].quantidade += 1;
      porRelatorio[relId].valorTotal += valor;
      porRelatorio[relId].valorComissaoTotal += comissaoVal;
      porRelatorio[relId].vendas.push(v);

      if (relatorioIdsPresentes.size === 0 || relatorioIdsPresentes.has(relId)) {
        relatoriosConvertidosSet.add(relId);
      }
    } else {
      vendasAvulsas += 1;
    }

    const uid = v.userId ? String(v.userId) : (v.user_id ? String(v.user_id) : "");
    if (uid) {
      if (!porUsuario[uid]) {
        porUsuario[uid] = { quantidade: 0, valorTotal: 0, valorComissaoTotal: 0, ultimaVendaEm: null };
      }
      porUsuario[uid].quantidade += 1;
      porUsuario[uid].valorTotal += valor;
      porUsuario[uid].valorComissaoTotal += comissaoVal;
      const dt = v.dataVenda || v.createdAt || null;
      if (dt && (!porUsuario[uid].ultimaVendaEm || String(dt) > String(porUsuario[uid].ultimaVendaEm))) {
        porUsuario[uid].ultimaVendaEm = dt;
      }
    }
  });

  const totalRelatorios = listaRelatorios.length;
  const relatoriosConvertidos = relatoriosConvertidosSet.size;
  const taxaConversao = totalRelatorios > 0
    ? Math.min(100, Math.round((relatoriosConvertidos / totalRelatorios) * 1000) / 10)
    : 0;

  return {
    totalVendas: listaVendas.length,
    valorTotalVendas: Math.round(valorTotalVendas * 100) / 100,
    valorTotalComissao: Math.round(valorTotalComissao * 100) / 100,
    vendasVinculadas,
    vendasAvulsas,
    relatoriosConvertidos,
    taxaConversao,
    porRelatorio,
    porUsuario
  };
}

// Filtra vendas para o Painel Master e Modal de Vendas (busca sem acentos, assessor, origem, comissionamento, período e relatório)
function filtrarVendasPainel(vendas = [], usuarios = [], opcoes = {}) {
  const lista = Array.isArray(vendas) ? vendas : [];
  const listaUsuarios = Array.isArray(usuarios) ? usuarios : [];
  const buscaRaw = opcoes && typeof opcoes.busca === "string" ? opcoes.busca : "";
  const filtroAssessor = opcoes && opcoes.filtroAssessor ? String(opcoes.filtroAssessor).trim() : "todos";
  const origem = opcoes && opcoes.origem ? String(opcoes.origem).trim() : "todas";
  const periodo = opcoes && opcoes.periodo ? String(opcoes.periodo).trim() : "todos";
  const comissionamentoFiltro = opcoes && opcoes.comissionamento ? String(opcoes.comissionamento).trim() : "todos";
  const relatorioIdFiltro = opcoes && opcoes.relatorioId ? String(opcoes.relatorioId).trim() : "";

  const norm = (s) => String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();

  const buscaNorm = norm(buscaRaw);
  const usuariosById = new Map();
  listaUsuarios.forEach(u => {
    if (u && u.id) usuariosById.set(String(u.id), u);
  });

  const usuarioSelecionado = (filtroAssessor !== "todos" && !filtroAssessor.startsWith("nome:"))
    ? usuariosById.get(filtroAssessor) || null
    : null;

  const refDate = opcoes && opcoes.referenciaData ? new Date(opcoes.referenciaData) : new Date();
  const refMs = isNaN(refDate.getTime()) ? Date.now() : refDate.getTime();
  const refAnoMes = new Date(refMs).toISOString().slice(0, 7);

  return lista.filter(v => {
    if (!v) return false;

    if (relatorioIdFiltro && String(v.relatorioId || "") !== relatorioIdFiltro) {
      return false;
    }

    if (origem === "relatorio" && !v.relatorioId) return false;
    if (origem === "avulsa" && v.relatorioId) return false;

    const comissCodigo = String(v.comissionamento || "").trim().toUpperCase();
    if (comissionamentoFiltro === "sem_comissao" && comissCodigo) return false;
    if ((comissionamentoFiltro === "MAG" || comissionamentoFiltro === "POB") && comissCodigo !== comissionamentoFiltro) {
      return false;
    }

    if (periodo !== "todos") {
      const dataStr = _normalizarDataISOVenda(v.dataVenda || v.createdAt);
      if (periodo === "mes_atual") {
        if (!dataStr.startsWith(refAnoMes)) return false;
      } else if (periodo === "30d" || periodo === "90d") {
        const dias = periodo === "30d" ? 30 : 90;
        const vendaMs = new Date(`${dataStr}T12:00:00Z`).getTime();
        if (isNaN(vendaMs) || (refMs - vendaMs) > dias * 86400000) return false;
      }
    }

    const cliente = norm(v.nomeCliente);
    const produto = norm(v.produto);
    const assessor = norm(v.nomeAssessor);
    const obs = norm(v.observacao);
    const comissNorm = norm(v.comissionamento);
    const donoUsuario = v.userId ? (usuariosById.get(String(v.userId)) || null) : null;
    const nomeDono = norm(donoUsuario?.full_name || "");

    const matchBusca = !buscaNorm ||
      cliente.includes(buscaNorm) ||
      produto.includes(buscaNorm) ||
      assessor.includes(buscaNorm) ||
      nomeDono.includes(buscaNorm) ||
      comissNorm.includes(buscaNorm) ||
      obs.includes(buscaNorm);
    if (!matchBusca) return false;

    if (filtroAssessor === "todos") return true;

    if (filtroAssessor.startsWith("nome:")) {
      return assessor === norm(filtroAssessor.slice(5));
    }

    if (v.userId) {
      return String(v.userId) === filtroAssessor;
    }

    if (usuarioSelecionado) {
      const alvoFullName = norm(usuarioSelecionado.full_name);
      const alvoEmail = norm(usuarioSelecionado.email);
      const alvoAlias = alvoEmail.split("@")[0].replace(/[._-]/g, " ").trim();
      return Boolean(assessor && (
        assessor === alvoFullName ||
        assessor === alvoEmail ||
        (alvoAlias && assessor === alvoAlias)
      ));
    }

    return assessor === norm(filtroAssessor);
  });
}

// Consulta vendas do usuário autenticado ou de toda a equipe (Exclusivo Master quando incluirTodosEquipe = true)
async function dbObterVendas(incluirTodosEquipe = false) {
  if (typeof window !== "undefined" && window.supabaseClient) {
    try {
      const session = await aguardarSessao();
      if (session) {
        const isMaster = incluirTodosEquipe ? await _verificarUsuarioMasterAsync(session) : false;
        const fetchRemote = async () => {
          let query = window.supabaseClient
            .from("vendas")
            .select("*")
            .order("data_venda", { ascending: false })
            .order("created_at", { ascending: false });
          if (!isMaster || !incluirTodosEquipe) {
            query = query.eq("user_id", session.user.id);
          }
          const { data, error } = await query;
          if (error) throw error;
          return data;
        };

        const data = await executarComRetry(fetchRemote, 2, 250);
        const fallbackId = incluirTodosEquipe ? null : session.user.id;
        const mapeadas = (data || []).map(item => _mapearLinhaVendaSupabase(item, fallbackId)).filter(Boolean);

        const apenasProprias = incluirTodosEquipe
          ? mapeadas.filter(v => String(v.userId || "") === String(session.user.id))
          : mapeadas;
        _salvarBackupLocalVendas(session.user.id, apenasProprias);
        return mapeadas;
      }
    } catch (e) {
      console.warn("[dbObterVendas] Aviso ao consultar public.vendas no Supabase (verifique se a migration foi executada):", e?.message || e);
      const session = await aguardarSessao(1000);
      if (session?.user?.id) {
        return _obterBackupLocalVendas(session.user.id);
      }
    }
  }
  return [];
}

async function dbObterTodasVendasEquipe() {
  return await dbObterVendas(true);
}

// Salva (cria ou atualiza) uma venda no Supabase respeitando RLS e ownership
async function dbSalvarVenda(vendaEntrada) {
  const { vendaSanitizada, valido, erros } = sanitizarEValidarVenda(vendaEntrada);
  if (!valido) {
    throw new Error(erros.join(" "));
  }

  if (typeof window === "undefined" || !window.supabaseClient) {
    throw new Error("Conexão com o banco indisponível no momento.");
  }

  const session = await aguardarSessao();
  const currentUserId = session?.user?.id;
  if (!currentUserId) {
    throw new Error("Usuário não autenticado.");
  }

  const isMaster = await _verificarUsuarioMasterAsync(session);
  const targetUserId = (isMaster && vendaSanitizada.userId)
    ? vendaSanitizada.userId
    : currentUserId;

  const payload = {
    user_id: targetUserId,
    relatorio_id: vendaSanitizada.relatorioId || null,
    nome_cliente: vendaSanitizada.nomeCliente,
    nome_assessor: vendaSanitizada.nomeAssessor || null,
    produto: vendaSanitizada.produto,
    valor_venda: vendaSanitizada.valorVenda,
    comissionamento: vendaSanitizada.comissionamento,
    percentual_comissao: vendaSanitizada.percentualComissao,
    valor_comissao: vendaSanitizada.valorComissao,
    data_venda: vendaSanitizada.dataVenda,
    observacao: vendaSanitizada.observacao || null
  };

  let savedRow = null;
  if (isUUID(vendaSanitizada.id)) {
    const { data, error } = await window.supabaseClient
      .from("vendas")
      .update(payload)
      .eq("id", vendaSanitizada.id)
      .select()
      .single();
    if (error) throw error;
    savedRow = data;
  } else {
    const { data, error } = await window.supabaseClient
      .from("vendas")
      .insert([payload])
      .select()
      .single();
    if (error) throw error;
    savedRow = data;
  }

  const vendaMapeada = _mapearLinhaVendaSupabase(savedRow, targetUserId);
  if (String(targetUserId) === String(currentUserId)) {
    _salvarOuAtualizarVendaBackup(currentUserId, vendaMapeada);
  }
  return vendaMapeada;
}

// Exclui uma venda no Supabase respeitando RLS (dono ou Master)
async function dbExcluirVenda(id) {
  if (!isUUID(id)) {
    throw new Error("Identificador de venda inválido.");
  }
  if (typeof window === "undefined" || !window.supabaseClient) {
    throw new Error("Conexão com o banco indisponível no momento.");
  }

  const session = await aguardarSessao();
  const currentUserId = session?.user?.id;
  if (!currentUserId) {
    throw new Error("Usuário não autenticado.");
  }

  const { error } = await window.supabaseClient
    .from("vendas")
    .delete()
    .eq("id", id);
  if (error) throw error;

  _removerVendaBackup(currentUserId, id);
  return true;
}

// ─── Sistema de Usuários Master: Consolidação de Usabilidade & Relatórios ─────

// Diretório carregado dinamicamente via Supabase RPC (Zero-Leakage: nenhum e-mail ou nome real fica hardcoded no código)
const DIRETORIO_USUARIOS_SISTEMA = [];

function _formatarNomePorEmail(email, nomeAtual) {
  const limpo = String(nomeAtual || "").trim();
  if (limpo && limpo !== "-" && limpo !== "Assessor") {
    return limpo;
  }
  if (!email || !email.includes("@")) return limpo || "Assessor";
  const alias = email.split("@")[0];
  return alias
    .split(/[._-]/)
    .filter(Boolean)
    .map(p => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join(" ");
}

function _normalizarRoleUsuarioMaster(_id, roleOriginal) {
  return String(roleOriginal || "assessor").toLowerCase();
}

// Função pura para consolidar métricas de usabilidade de usuários, relatórios e vendas
function calcularMetricasUsabilidadeEquipe(perfis = [], relatorios = [], acessosExtras = {}, incluirDiretorioPadrao = false, vendas = []) {
  const mapaUsuarios = new Map();
  const indicePorEmail = new Map();

  const escolherDataMaisRecente = (...datas) => {
    let maiorTs = 0;
    let melhorIso = null;
    datas.forEach(d => {
      if (!d) return;
      const ts = new Date(d).getTime();
      if (!isNaN(ts) && ts > maiorTs) {
        maiorTs = ts;
        melhorIso = d;
      }
    });
    return melhorIso;
  };

  const registrarOuMesclarPerfil = (p, ehDiretorioPadrao = false) => {
    if (!p || (!p.id && !p.email)) return;
    const emailNorm = String(p.email || "").toLowerCase().trim();
    const idOriginal = p.id || emailNorm;
    const extra = acessosExtras[idOriginal] || (emailNorm ? acessosExtras[emailNorm] : {}) || {};

    const chaveExistentePorEmail = emailNorm ? indicePorEmail.get(emailNorm) : null;
    const chaveAlvo = mapaUsuarios.has(idOriginal)
      ? idOriginal
      : (chaveExistentePorEmail || idOriginal);

    if (mapaUsuarios.has(chaveAlvo)) {
      const existente = mapaUsuarios.get(chaveAlvo);
      const idFinal = (!ehDiretorioPadrao && p.id) ? p.id : existente.id;
      const emailFinal = (p.email || existente.email || extra.email || "").trim();
      const nomeCandidato = (p.full_name || extra.full_name || "").trim();
      const nomeFinal = (nomeCandidato && nomeCandidato !== "Assessor" && nomeCandidato !== "-")
        ? nomeCandidato
        : _formatarNomePorEmail(emailFinal, existente.full_name);

      const atualizado = {
        ...existente,
        id: idFinal,
        email: emailFinal,
        full_name: nomeFinal,
        role: _normalizarRoleUsuarioMaster(idFinal, (!ehDiretorioPadrao && p.role) ? p.role : existente.role),
        created_at: existente.created_at || p.created_at || null,
        ultimo_acesso: escolherDataMaisRecente(
          existente.ultimo_acesso,
          p.ultimo_acesso,
          p.last_sign_in_at,
          extra.ultimo_acesso,
          p.updated_at
        ),
        total_relatorios: Math.max(existente.total_relatorios || 0, Number(p.total_relatorios) || 0),
        total_patrimonio: Math.max(existente.total_patrimonio || 0, Number(p.total_patrimonio) || 0),
        ultimo_relatorio_em: escolherDataMaisRecente(existente.ultimo_relatorio_em, p.ultimo_relatorio_em),
        total_vendas: Math.max(existente.total_vendas || 0, Number(p.total_vendas) || 0),
        valor_total_vendas: Math.max(existente.valor_total_vendas || 0, Number(p.valor_total_vendas) || 0),
        ultima_venda_em: escolherDataMaisRecente(existente.ultima_venda_em, p.ultima_venda_em),
        _contabilizadoDaRpc: Boolean(existente._contabilizadoDaRpc || (!ehDiretorioPadrao && p.total_relatorios !== undefined && p.total_relatorios !== null)),
        _vendasContabilizadasDaRpc: Boolean(existente._vendasContabilizadasDaRpc || (!ehDiretorioPadrao && p.total_vendas !== undefined && p.total_vendas !== null))
      };

      if (idFinal !== chaveAlvo) {
        mapaUsuarios.delete(chaveAlvo);
      }
      mapaUsuarios.set(idFinal, atualizado);
      if (emailNorm) indicePorEmail.set(emailNorm, idFinal);
      return;
    }

    const emailFinal = (p.email || extra.email || "").trim();
    const nomeCru = (p.full_name || extra.full_name || "").trim();
    const nomeFinal = (nomeCru && nomeCru !== "Assessor" && nomeCru !== "-")
      ? nomeCru
      : _formatarNomePorEmail(emailFinal, "Assessor");

    const novoUsuario = {
      id: idOriginal,
      email: emailFinal,
      full_name: nomeFinal,
      role: _normalizarRoleUsuarioMaster(idOriginal, p.role || extra.role || "assessor"),
      created_at: p.created_at || null,
      ultimo_acesso: escolherDataMaisRecente(p.ultimo_acesso, p.last_sign_in_at, extra.ultimo_acesso, p.updated_at),
      total_relatorios: Number(p.total_relatorios) || 0,
      total_patrimonio: Number(p.total_patrimonio) || 0,
      ultimo_relatorio_em: p.ultimo_relatorio_em || null,
      total_vendas: Number(p.total_vendas) || 0,
      valor_total_vendas: Number(p.valor_total_vendas) || 0,
      ultima_venda_em: p.ultima_venda_em || null,
      _contabilizadoDaRpc: !ehDiretorioPadrao && p.total_relatorios !== undefined && p.total_relatorios !== null,
      _vendasContabilizadasDaRpc: !ehDiretorioPadrao && p.total_vendas !== undefined && p.total_vendas !== null
    };

    mapaUsuarios.set(idOriginal, novoUsuario);
    if (emailNorm) indicePorEmail.set(emailNorm, idOriginal);
  };

  // 0. Se solicitado, pré-carrega o diretório oficial de usuários do sistema Pace Capital
  if (incluirDiretorioPadrao) {
    DIRETORIO_USUARIOS_SISTEMA.forEach(uPadrao => registrarOuMesclarPerfil(uPadrao, true));
  }

  // 1. Registra/mescla perfis vindos do Supabase (RPC ou tabela profiles)
  (Array.isArray(perfis) ? perfis : []).forEach(p => registrarOuMesclarPerfil(p, false));

  // 2. Mescla acessos extras locais que ainda não estejam na lista
  Object.keys(acessosExtras || {}).forEach(id => {
    const ex = acessosExtras[id];
    if (ex && (ex.email || ex.full_name)) {
      registrarOuMesclarPerfil({ id, ...ex }, false);
    }
  });

  // 3. Associa relatórios por user_id (ou nome/e-mail do assessor como fallback)
  (Array.isArray(relatorios) ? relatorios : []).forEach(rep => {
    if (!rep) return;
    let alvo = rep.userId ? mapaUsuarios.get(rep.userId) : null;

    if (!alvo && rep.nomeAssessor) {
      const nomeBusca = String(rep.nomeAssessor).toLowerCase().trim();
      for (const u of mapaUsuarios.values()) {
        if (
          (u.full_name || "").toLowerCase().trim() === nomeBusca ||
          (u.email || "").toLowerCase().trim() === nomeBusca ||
          (u.email || "").toLowerCase().split("@")[0] === nomeBusca
        ) {
          alvo = u;
          break;
        }
      }
    }

    if (!alvo && rep.userId) {
      alvo = {
        id: rep.userId,
        email: "",
        full_name: rep.nomeAssessor || "Assessor",
        role: "assessor",
        created_at: rep.dataCriacao || null,
        ultimo_acesso: rep.dataCriacao || null,
        total_relatorios: 0,
        total_patrimonio: 0,
        ultimo_relatorio_em: null,
        total_vendas: 0,
        valor_total_vendas: 0,
        ultima_venda_em: null,
        _contabilizadoDaRpc: false,
        _vendasContabilizadasDaRpc: false
      };
      mapaUsuarios.set(rep.userId, alvo);
    }

    if (alvo) {
      if (!alvo._contabilizadoDaRpc) {
        alvo.total_relatorios += 1;
        alvo.total_patrimonio += Number(rep.totalPatrimonio) || 0;
      }
      alvo.ultimo_relatorio_em = escolherDataMaisRecente(alvo.ultimo_relatorio_em, rep.dataCriacao);
      alvo.ultimo_acesso = escolherDataMaisRecente(alvo.ultimo_acesso, rep.dataCriacao);
    }
  });

  // 4. Associa vendas por user_id (ou nome/e-mail do assessor como fallback)
  (Array.isArray(vendas) ? vendas : []).forEach(v => {
    if (!v) return;
    const uid = v.userId || v.user_id || null;
    let alvo = uid ? mapaUsuarios.get(uid) : null;

    if (!alvo && (v.nomeAssessor || v.nome_assessor)) {
      const nomeBusca = String(v.nomeAssessor || v.nome_assessor).toLowerCase().trim();
      for (const u of mapaUsuarios.values()) {
        if (
          (u.full_name || "").toLowerCase().trim() === nomeBusca ||
          (u.email || "").toLowerCase().trim() === nomeBusca ||
          (u.email || "").toLowerCase().split("@")[0] === nomeBusca
        ) {
          alvo = u;
          break;
        }
      }
    }

    if (!alvo && uid) {
      alvo = {
        id: uid,
        email: "",
        full_name: v.nomeAssessor || v.nome_assessor || "Assessor",
        role: "assessor",
        created_at: v.createdAt || v.dataVenda || null,
        ultimo_acesso: v.createdAt || v.dataVenda || null,
        total_relatorios: 0,
        total_patrimonio: 0,
        ultimo_relatorio_em: null,
        total_vendas: 0,
        valor_total_vendas: 0,
        ultima_venda_em: null,
        _contabilizadoDaRpc: false,
        _vendasContabilizadasDaRpc: false
      };
      mapaUsuarios.set(uid, alvo);
    }

    if (alvo) {
      if (!alvo._vendasContabilizadasDaRpc) {
        alvo.total_vendas += 1;
        alvo.valor_total_vendas += Math.max(0, Number(v.valorVenda ?? v.valor_venda) || 0);
      }
      alvo.ultima_venda_em = escolherDataMaisRecente(alvo.ultima_venda_em, v.createdAt || v.dataVenda);
    }
  });

  const listaUsuarios = Array.from(mapaUsuarios.values()).map(u => {
    const copia = { ...u };
    delete copia._contabilizadoDaRpc;
    delete copia._vendasContabilizadasDaRpc;
    return copia;
  });

  listaUsuarios.sort((a, b) => {
    const tsA = a.ultimo_acesso ? new Date(a.ultimo_acesso).getTime() : 0;
    const tsB = b.ultimo_acesso ? new Date(b.ultimo_acesso).getTime() : 0;
    if (tsB !== tsA) return tsB - tsA;
    if ((b.total_relatorios || 0) !== (a.total_relatorios || 0)) {
      return (b.total_relatorios || 0) - (a.total_relatorios || 0);
    }
    return String(a.full_name || "").localeCompare(String(b.full_name || ""), "pt-BR");
  });

  return listaUsuarios;
}

// Consulta métricas de usabilidade de todos os usuários, relatórios e vendas (Exclusivo Master)
async function dbObterUsabilidadeUsuarios() {
  let acessosLocais = {};
  try {
    const raw = localStorage.getItem("pace_usabilidade_acessos");
    if (raw) acessosLocais = JSON.parse(raw) || {};
  } catch (e) { }

  const [relatorios, vendas] = await Promise.all([
    dbObterTodosRelatoriosEquipe(),
    dbObterTodasVendasEquipe()
  ]);
  const client = typeof getSupabase === "function" ? getSupabase() : window.supabaseClient;

  if (client) {
    try {
      // 1. Tenta via RPC segura obter_metricas_usabilidade_master()
      const { data: rpcData, error: rpcErr } = await client.rpc("obter_metricas_usabilidade_master");
      let listaRpc = rpcData;
      if (typeof listaRpc === "string") {
        try { listaRpc = JSON.parse(listaRpc); } catch (_) { listaRpc = null; }
      }
      if (!rpcErr && Array.isArray(listaRpc) && listaRpc.length > 0) {
        const usuarios = calcularMetricasUsabilidadeEquipe(listaRpc, relatorios, acessosLocais, true, vendas);
        return { usuarios, relatorios, vendas };
      }
      if (rpcErr) {
        console.warn("[dbObterUsabilidadeUsuarios] RPC obter_metricas_usabilidade_master indisponível ou pendente de execução no Supabase SQL Editor:", rpcErr.message || rpcErr);
      }

      // 2. Fallback automático: consulta direta às tabelas profiles, invites e audit_logs
      let profilesData = null;
      const { data: pDataOrder, error: pErrOrder } = await client
        .from("profiles")
        .select("*")
        .order("ultimo_acesso", { ascending: false });

      if (!pErrOrder && Array.isArray(pDataOrder)) {
        profilesData = pDataOrder;
      } else {
        const { data: pDataFallback } = await client
          .from("profiles")
          .select("*");
        if (Array.isArray(pDataFallback)) {
          profilesData = pDataFallback;
        }
      }

      const perfisCombinados = Array.isArray(profilesData) ? [...profilesData] : [];

      try {
        const { data: invitesData } = await client
          .from("invites")
          .select("email_restrito, used, used_at, used_by, created_at");

        if (Array.isArray(invitesData)) {
          invitesData.forEach(inv => {
            const emailConvite = (inv.used_by || inv.email_restrito || "").trim();
            if (emailConvite) {
              perfisCombinados.push({
                id: emailConvite.toLowerCase(),
                email: emailConvite,
                full_name: "Assessor",
                role: "assessor",
                created_at: inv.created_at || null,
                ultimo_acesso: inv.used_at || null
              });
            }
          });
        }
      } catch (invErr) { }

      try {
        const { data: logsData } = await client
          .from("audit_logs")
          .select("user_id, created_at")
          .order("created_at", { ascending: false })
          .limit(300);

        if (Array.isArray(logsData)) {
          logsData.forEach(log => {
            if (log.user_id && log.created_at) {
              const atual = acessosLocais[log.user_id]?.ultimo_acesso;
              if (!atual || new Date(log.created_at).getTime() > new Date(atual).getTime()) {
                acessosLocais[log.user_id] = {
                  ...(acessosLocais[log.user_id] || {}),
                  id: log.user_id,
                  ultimo_acesso: log.created_at
                };
              }
            }
          });
        }
      } catch (logErr) { }

      const usuarios = calcularMetricasUsabilidadeEquipe(perfisCombinados, relatorios, acessosLocais, true, vendas);
      return { usuarios, relatorios, vendas };
    } catch (err) {
      console.warn("[dbObterUsabilidadeUsuarios] Aviso ao consultar Supabase:", err);
    }
  }

  // 3. Fallback offline / cache local (inclui diretório oficial da equipe)
  const usuariosFallback = calcularMetricasUsabilidadeEquipe([], relatorios, acessosLocais, true, vendas);
  return { usuarios: usuariosFallback, relatorios, vendas };
}

// Filtra relatórios da aba Master usando userId como chave primária (imune a divergência entre nomeAssessor e full_name)
function filtrarRelatoriosPainelMaster(relatorios = [], usuarios = [], opcoes = {}) {
  const lista = Array.isArray(relatorios) ? relatorios : [];
  const listaUsuarios = Array.isArray(usuarios) ? usuarios : [];
  const buscaRaw = opcoes && typeof opcoes.busca === "string" ? opcoes.busca : "";
  const filtroAssessor = opcoes && opcoes.filtroAssessor ? String(opcoes.filtroAssessor).trim() : "todos";

  const norm = (s) => String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();

  const buscaNorm = norm(buscaRaw);
  const usuariosById = new Map();
  listaUsuarios.forEach(u => {
    if (u && u.id) usuariosById.set(String(u.id), u);
  });

  const usuarioSelecionado = (filtroAssessor !== "todos" && !filtroAssessor.startsWith("nome:"))
    ? usuariosById.get(filtroAssessor) || null
    : null;

  return lista.filter(rep => {
    if (!rep) return false;
    const cliente = norm(rep.nomeCliente);
    const assessor = norm(rep.nomeAssessor);
    const donoUsuario = rep.userId ? (usuariosById.get(String(rep.userId)) || null) : null;
    const nomeDono = norm(donoUsuario?.full_name || "");

    const matchBusca = !buscaNorm || cliente.includes(buscaNorm) || assessor.includes(buscaNorm) || nomeDono.includes(buscaNorm);
    if (!matchBusca) return false;

    if (filtroAssessor === "todos") return true;

    if (filtroAssessor.startsWith("nome:")) {
      const alvoNome = norm(filtroAssessor.slice(5));
      return assessor === alvoNome;
    }

    if (rep.userId) {
      return String(rep.userId) === filtroAssessor;
    }

    if (usuarioSelecionado) {
      const alvoFullName = norm(usuarioSelecionado.full_name);
      const alvoEmail = norm(usuarioSelecionado.email);
      const alvoAlias = alvoEmail.split("@")[0].replace(/[._-]/g, " ").trim();
      return Boolean(assessor && (
        assessor === alvoFullName ||
        assessor === alvoEmail ||
        (alvoAlias && assessor === alvoAlias)
      ));
    }

    return assessor === norm(filtroAssessor);
  });
}

if (typeof window !== "undefined") {
  window.DIRETORIO_USUARIOS_SISTEMA = DIRETORIO_USUARIOS_SISTEMA;
  window.PACE_PRODUTO_VENDA_PADRAO = PACE_PRODUTO_VENDA_PADRAO;
  window.PACE_COMISSIONAMENTOS_VENDA = PACE_COMISSIONAMENTOS_VENDA;
  window.calcularComissaoVenda = calcularComissaoVenda;
  window.calcularMetricasUsabilidadeEquipe = calcularMetricasUsabilidadeEquipe;
  window.filtrarRelatoriosPainelMaster = filtrarRelatoriosPainelMaster;
  window.dbObterUsabilidadeUsuarios = dbObterUsabilidadeUsuarios;
  window.dbObterRelatorios = dbObterRelatorios;
  window.sanitizarEValidarVenda = sanitizarEValidarVenda;
  window.calcularMetricasVendas = calcularMetricasVendas;
  window.filtrarVendasPainel = filtrarVendasPainel;
  window.dbObterVendas = dbObterVendas;
  window.dbObterTodasVendasEquipe = dbObterTodasVendasEquipe;
  window.dbSalvarVenda = dbSalvarVenda;
  window.dbExcluirVenda = dbExcluirVenda;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    PACE_PRODUTO_VENDA_PADRAO,
    PACE_COMISSIONAMENTOS_VENDA,
    calcularComissaoVenda,
    calcularMetricasUsabilidadeEquipe,
    filtrarRelatoriosPainelMaster,
    sanitizarNumero,
    sanitizarEValidarSimulacao,
    sanitizarEValidarVenda,
    calcularMetricasVendas,
    filtrarVendasPainel,
    executarComRetry,
    _criptografarPayload,
    _descriptografarPayload,
    _descriptografarLotePayloads,
    dbRegistrarAuditLog,
    _limparBackupsDeOutrosUsuarios,
    _limparBackupsVendasDeOutrosUsuarios,
    _salvarBackupLocal,
    _obterBackupLocal,
    _salvarBackupLocalVendas,
    _obterBackupLocalVendas
  };
}

// Captura global de exceções assíncronas para não travar a aplicação
if (typeof window !== "undefined") {
  window.addEventListener("unhandledrejection", (event) => {
    console.warn("[Segurança/Resiliência] Exceção assíncrona interceptada:", event.reason);
  });

  // Expõe helpers de teste de segurança estritamente em ambiente de desenvolvimento local / runner de testes
  const isLocalHost = typeof window !== "undefined" && window.location && (
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1" ||
    window.location.protocol === "file:"
  );

  const isTestEnvironment = isLocalHost && (
    window.__PACE_ENABLE_SECURITY_TESTS__ === true ||
    (typeof window.location !== "undefined" && window.location.pathname && window.location.pathname.includes("run_tests.html"))
  );

  if (isTestEnvironment) {
    window.__PACE_SECURITY_TEST__ = {
      _criptografarPayload,
      _descriptografarPayload,
      _descriptografarLotePayloads,
      dbRegistrarAuditLog,
      sanitizarNumero,
      sanitizarEValidarSimulacao,
      executarComRetry
    };
  }
}

