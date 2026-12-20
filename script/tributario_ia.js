// tributario_ia.js - Consultor de Voz & Parecer Patrimonial IA (Exclusivo Assessor)
// Orquestra selecao discreta de 1-2 estrategias, coleta segura da simulacao,
// chamada autenticada a Edge Function 'parecer-ia' (Google Gemini) e modo apresentacao por voz.

(function (globalScope) {
  'use strict';

  const ESTRATEGIAS_OFICIAIS = [
    {
      id: "doacao_gradual",
      numero: 1,
      titulo: "Doação Gradual em Vida",
      subtitulo: "Transmissão anual dentro da faixa de isenção de ITCMD com usufruto vitalício."
    },
    {
      id: "doacao_avista",
      numero: 2,
      titulo: "Doação à Vista com Usufruto",
      subtitulo: "Antecipação imediata congelando a base do ITCMD com cláusulas protetivas."
    },
    {
      id: "previdencia",
      numero: 3,
      titulo: "Previdência Privada (VGBL / PGBL)",
      subtitulo: "Liquidez direta fora do inventário em até 30 dias com eficiência tributária."
    },
    {
      id: "seguro_com_reserva",
      numero: 4,
      titulo: "Seguro Sucessão (Com Reserva)",
      subtitulo: "Capital isento de IR/ITCMD fora do inventário com reserva resgatável em 120x."
    },
    {
      id: "seguro_sem_reserva",
      numero: 5,
      titulo: "Seguro sem Formação de Reserva",
      subtitulo: "Proteção vitalícia de puro risco com máxima eficiência de desembolso mensal."
    }
  ];

  const IDS_ESTRATEGIAS_VALIDOS = new Set(ESTRATEGIAS_OFICIAIS.map((e) => e.id));
  const NIVEIS_EXPLICACAO = [
    { id: "baixa", rotulo: "Baixa" },
    { id: "media", rotulo: "Média" },
    { id: "alta", rotulo: "Alta" }
  ];
  const IDS_NIVEIS_VALIDOS = new Set(NIVEIS_EXPLICACAO.map((n) => n.id));
  const MAX_OBJECOES_SELECIONADAS = 3;
  const MAX_OBJECAO_PERSONALIZADA_CHARS = 800;
  const OBJECOES_CATALOGO = [
    { id: "deixar_para_depois", rotulo: "Deixar para depois" },
    { id: "acha_caro_fluxo", rotulo: "Acha caro / impacto no fluxo" },
    { id: "vender_imovel_resolve", rotulo: "Acha que vender imóvel resolve" },
    { id: "medo_perder_controle", rotulo: "Medo de perder controle dos bens" },
    { id: "inventario_simples", rotulo: "Acha que inventário é rápido" },
    { id: "cetico_seguro_previdencia", rotulo: "Cético com seguro ou previdência" },
    { id: "ja_tem_holding_contador", rotulo: "Já tem holding / contador cuida" },
    { id: "prefere_investir_dinheiro", rotulo: "Prefere investir para render mais" },
    { id: "resistencia_conjuge_familia", rotulo: "Resistência do cônjuge ou família" },
    { id: "esperar_reforma_tributaria", rotulo: "Quer esperar a reforma tributária" }
  ];
  const IDS_OBJECOES_VALIDOS = new Set(OBJECOES_CATALOGO.map((o) => o.id));
  const VOZES_DISPONIVEIS = [
    { id: "Charon", rotulo: "Consultiva e Serena (Charon)" },
    { id: "Orus", rotulo: "Firme e Executiva (Orus)" }
  ];

  // ── FUNÇÕES PURAS E TESTÁVEIS ────────────────────────────────────────────

  function extrairPrimeiroNome(nomeCompleto) {
    if (typeof nomeCompleto !== "string") return "Cliente";
    const limpo = nomeCompleto.replace(/[^\p{L}\s'-]/gu, " ").trim();
    if (!limpo) return "Cliente";
    const primeiro = limpo.split(/\s+/)[0] || "Cliente";
    return primeiro.slice(0, 40);
  }

  function validarSelecaoEstrategias(estrategias) {
    if (!Array.isArray(estrategias)) {
      return { valido: false, selecionadas: [], erro: "Selecione entre 1 e 2 estratégias." };
    }
    const unicas = [];
    for (const id of estrategias) {
      if (typeof id === "string" && IDS_ESTRATEGIAS_VALIDOS.has(id) && !unicas.includes(id)) {
        unicas.push(id);
      }
    }
    if (unicas.length < 1) {
      return {
        valido: false,
        selecionadas: [],
        erro: "Escolha pelo menos 1 estratégia de preservação patrimonial."
      };
    }
    if (unicas.length > 2) {
      return {
        valido: false,
        selecionadas: unicas.slice(0, 2),
        erro: "Escolha no máximo 2 estratégias por apresentação."
      };
    }
    return { valido: true, selecionadas: unicas, erro: null };
  }

  function calcularBlocosCalibragem(estrategiasIds, contextoSimulacao) {
    const blocos = [
      {
        id: "diagnostico_itcmd",
        titulo: "Diagnóstico do Inventário e ITCMD",
        descricao: "Custo sucessório atual e projetado (imposto, honorários e custas)."
      },
      {
        id: "liquidez_imobilizado",
        titulo: "Risco de Liquidez e Imobilizado",
        descricao: "Bloqueio de bens, necessidade de caixa e risco de venda forçada."
      }
    ];

    const offshoreBrl = Number(contextoSimulacao && contextoSimulacao.patrimonio && contextoSimulacao.patrimonio.offshore_brl) || 0;
    if (offshoreBrl > 0) {
      blocos.push({
        id: "sucessao_internacional",
        titulo: "Sucessão Internacional (US Estate Tax)",
        descricao: "Exposição tributária americana sobre ativos no exterior."
      });
    }

    const validas = Array.isArray(estrategiasIds) ? estrategiasIds : [];
    validas.forEach((id) => {
      const estrategia = ESTRATEGIAS_OFICIAIS.find((e) => e.id === id);
      if (estrategia) {
        blocos.push({
          id: `estrategia_${estrategia.id}`,
          titulo: `Estratégia: ${estrategia.titulo}`,
          descricao: estrategia.subtitulo
        });
      }
    });

    return blocos;
  }

  function normalizarNiveisExplicacao(blocos, niveisAtuais) {
    const mapa = {};
    const origem = niveisAtuais && typeof niveisAtuais === "object" ? niveisAtuais : {};
    (Array.isArray(blocos) ? blocos : []).forEach((bloco) => {
      const nivel = origem[bloco.id];
      mapa[bloco.id] = IDS_NIVEIS_VALIDOS.has(nivel) ? nivel : "media";
    });
    return mapa;
  }

  function validarSelecaoObjecoes(objecoes) {
    if (!Array.isArray(objecoes)) return [];
    const unicas = [];
    for (const id of objecoes) {
      if (typeof id === "string" && IDS_OBJECOES_VALIDOS.has(id) && !unicas.includes(id)) {
        unicas.push(id);
        if (unicas.length >= MAX_OBJECOES_SELECIONADAS) break;
      }
    }
    return unicas;
  }

  function sanitizarObjecaoPersonalizada(valor) {
    if (typeof valor !== "string") return "";
    return valor
      .replace(/[\u0000-\u001F\u007F<>]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_OBJECAO_PERSONALIZADA_CHARS);
  }

  function formatarDuracaoCurta(segundos) {
    const s = Math.max(0, Math.round(segundos));
    if (s < 60) return `${s}s`;
    const mins = Math.floor(s / 60);
    const resto = s % 60;
    return `${mins}m${resto < 10 ? "0" : ""}${resto}`;
  }

  function calcularFaixaDuracaoEstimada(blocos, niveis, qtdObjecoes, objecaoPersonalizada) {
    const pesos = { baixa: 16, media: 28, alta: 42 };
    let baseSegundos = 125;
    (Array.isArray(blocos) ? blocos : []).forEach((bloco) => {
      const nivel = (niveis && niveis[bloco.id]) || "media";
      baseSegundos += pesos[nivel] || pesos.media;
    });
    const extrasObjecoes = Math.min(MAX_OBJECOES_SELECIONADAS, Math.max(0, Number(qtdObjecoes) || 0)) * 14;
    const textoLimpo = typeof objecaoPersonalizada === "string"
      ? sanitizarObjecaoPersonalizada(objecaoPersonalizada)
      : "";
    const temObjecaoDigitada = typeof objecaoPersonalizada === "boolean"
      ? objecaoPersonalizada
      : textoLimpo.length > 0;
    const extraDigitada = temObjecaoDigitada ? (textoLimpo.length >= 250 ? 30 : 22) : 0;

    const minSeg = Math.min(265, Math.max(210, baseSegundos + extrasObjecoes + extraDigitada - 10));
    const maxSeg = Math.min(300, minSeg + 35);
    return {
      minSegundos: minSeg,
      maxSegundos: maxSeg,
      rotulo: `~${formatarDuracaoCurta(minSeg)} – ${formatarDuracaoCurta(maxSeg)}`
    };
  }

  function lerTextoElemento(doc, id) {
    if (!doc || typeof doc.getElementById !== "function") return "";
    const el = doc.getElementById(id);
    return el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "";
  }

  function lerNumeroSeguro(valor) {
    if (typeof valor === "number") return Number.isFinite(valor) ? valor : 0;
    if (globalScope.AppState && typeof globalScope.AppState.parseValorMonetario === "function") {
      return globalScope.AppState.parseValorMonetario(valor);
    }
    const n = Number(String(valor || "0").replace(/[^\d.,-]/g, "").replace(/\./g, "").replace(",", "."));
    return Number.isFinite(n) ? n : 0;
  }

  function coletarContextoSimulacao(opcoes) {
    const opts = opcoes || {};
    const storage = opts.storage || (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    const doc = opts.document || (typeof document !== "undefined" ? document : null);

    const lerJson = (chave, fallback) => {
      try {
        if (!storage) return fallback;
        const raw = storage.getItem(chave);
        return raw ? JSON.parse(raw) : fallback;
      } catch {
        return fallback;
      }
    };

    const patrimonio = lerJson("patrimonio_dados", {});
    const familia = lerJson("familia", {});
    const evolucaoInputs = lerJson("evolucao_inputs", {});
    const evolucaoDados = lerJson("evolucao_dados", { resultados: [], resultadosPrev: [] });
    const tributarioInputs = lerJson("tributario_inputs", {});
    const prejuizoFinal = lerJson("prejuizo_final", {}) || {};

    const totalAtual = Number(storage ? storage.getItem("total_patrimonio") : 0) || 0;
    const resultadosEvo = Array.isArray(evolucaoDados.resultados) ? evolucaoDados.resultados : [];
    const resultadosPrev = Array.isArray(evolucaoDados.resultadosPrev) ? evolucaoDados.resultadosPrev : [];
    const totalProjetado = resultadosEvo.length > 0 ? Number(resultadosEvo[resultadosEvo.length - 1]) || totalAtual : totalAtual;
    const prevProjetada = resultadosPrev.length > 0 ? Number(resultadosPrev[resultadosPrev.length - 1]) || 0 : 0;

    const rf = lerNumeroSeguro(patrimonio.rf);
    const rv = lerNumeroSeguro(patrimonio.rv);
    const inter = lerNumeroSeguro(patrimonio.inter);
    const prevAtual = lerNumeroSeguro(patrimonio.prev);
    const offshoreBrl =
      globalScope.AppState && typeof globalScope.AppState.obterOffshoreBRL === "function"
        ? globalScope.AppState.obterOffshoreBRL(patrimonio)
        : lerNumeroSeguro(patrimonio.offshore_brl || patrimonio.offshore);

    const imoveis =
      lerNumeroSeguro(patrimonio.apt) +
      lerNumeroSeguro(patrimonio.casa) +
      lerNumeroSeguro(patrimonio.terr) +
      lerNumeroSeguro(patrimonio.galp);
    const bensOutros = lerNumeroSeguro(patrimonio.bens) + lerNumeroSeguro(patrimonio.bens_particulares);

    let totalEmpresas = 0;
    let qtdEmpresas = 0;
    if (Array.isArray(patrimonio.empresas)) {
      patrimonio.empresas.forEach((emp) => {
        const valor = lerNumeroSeguro(emp && emp.valor);
        const pct = Number(emp && emp.pct) || 0;
        if (valor > 0) {
          qtdEmpresas += 1;
          totalEmpresas += valor * (pct / 100);
        }
      });
    }

    const liquidezImediata = rf + rv + inter;
    const imobilizadoTotal = imoveis + bensOutros + totalEmpresas;
    const pctImobilizado = totalAtual > 0 ? Math.round((imobilizadoTotal / totalAtual) * 100) : 0;
    const prejuizoAtual = Number(prejuizoFinal.prejuizoAtual) || 0;
    const prejuizoProjetado = Number(prejuizoFinal.prejuizoProjetado) || 0;

    const idadesFilhos = Array.isArray(familia.idadesFilhos)
      ? familia.idadesFilhos.map((i) => parseInt(i, 10)).filter((n) => Number.isFinite(n) && n >= 0)
      : [];

    return {
      cliente_primeiro_nome: extrairPrimeiroNome(familia.nome),
      composicao_familiar: {
        estado_civil: String(familia.estadoCivil || "não informado"),
        regime_de_bens: String(familia.regime || "não informado"),
        possui_filhos: familia.temFilhos === "sim",
        quantidade_filhos: familia.temFilhos === "sim" ? Math.max(parseInt(familia.qtdFilhos, 10) || 0, idadesFilhos.length) : 0,
        idades_filhos: idadesFilhos,
        possui_pais_vivos: familia.possuiPais === "sim",
        possui_colaterais: familia.possuiColaterais === "sim"
      },
      patrimonio: {
        total_atual_brl: Math.round(totalAtual),
        total_projetado_brl: Math.round(totalProjetado),
        horizonte_anos: Number(evolucaoInputs.anos) || (resultadosEvo.length > 1 ? resultadosEvo.length - 1 : 0),
        liquidez_financeira_brl: Math.round(liquidezImediata),
        previdencia_atual_brl: Math.round(prevAtual),
        previdencia_projetada_brl: Math.round(prevProjetada),
        offshore_brl: Math.round(offshoreBrl),
        imoveis_brl: Math.round(imoveis),
        outros_bens_brl: Math.round(bensOutros),
        empresas_brl: Math.round(totalEmpresas),
        quantidade_empresas: qtdEmpresas,
        percentual_imobilizado: pctImobilizado,
        deficit_liquidez_para_inventario: prejuizoAtual > 0 && liquidezImediata < prejuizoAtual
      },
      sucessao_internacional: offshoreBrl > 0
        ? {
            tipo_conta: String(patrimonio.tipo_conta_exterior || "individual"),
            total_offshore_exibido: lerTextoElemento(doc, "metrica_offshore_total"),
            excedente_tributavel_eua: lerTextoElemento(doc, "metrica_offshore_excedente"),
            us_estate_tax_estimado: lerTextoElemento(doc, "metrica_offshore_imposto"),
            us_estate_tax_brl: lerTextoElemento(doc, "metrica_offshore_imposto_brl")
          }
        : null,
      prejuizo_tributario: {
        uf: String(tributarioInputs.uf || "SP"),
        aliquota_itcmd_pct: Number(tributarioInputs.itcmd) || 0,
        honorarios_pct: Number(tributarioInputs.honorarios) || 0,
        custas_pct: Number(tributarioInputs.custas) || 0,
        taxa_total_pct: Number(prejuizoFinal.taxaTotal) || 0,
        base_tributavel_atual_brl: Math.round(Number(prejuizoFinal.baseAtual) || 0),
        prejuizo_atual_brl: Math.round(prejuizoAtual),
        prejuizo_atual_pct_patrimonio: Number(prejuizoFinal.pctAtual) || 0,
        prejuizo_projetado_brl: Math.round(prejuizoProjetado),
        prejuizo_projetado_pct_patrimonio: Number(prejuizoFinal.pctProjetado) || 0,
        heranca_liquida_atual_brl: Math.round(Math.max(0, totalAtual - prejuizoAtual))
      },
      estrategias_simuladas: {
        doacao_gradual: {
          valor_anual_configurado_brl: Math.round(Number(tributarioInputs.doacao) || 0),
          tempo_estimado: lerTextoElemento(doc, "pdf_tempo_atual_doacao") || "Não informado"
        },
        doacao_avista: {
          valor_doado_brl: Math.round(Number(tributarioInputs.doacao_avista) || 0),
          itcmd_incidente: lerTextoElemento(doc, "pdf_avista_custo_itcmd") || "Não informado",
          custo_total: lerTextoElemento(doc, "pdf_avista_custo_total") || "Não informado"
        },
        previdencia: {
          aporte_simulado_brl: Math.round(Number(tributarioInputs.previdencia) || 0),
          iof_excedente: lerTextoElemento(doc, "pdf_previdencia_imposto") || "Não informado",
          custo_total: lerTextoElemento(doc, "pdf_previdencia_custo_total") || "Não informado"
        },
        seguro_com_reserva: {
          capital_segurado: lerTextoElemento(doc, "pdf_seguro_capital") || "Não informado",
          parcela_mensal: lerTextoElemento(doc, "pdf_seguro_parcela") || "Não informado",
          quitacao_120x: lerTextoElemento(doc, "pdf_seguro_quitar") || "Não informado",
          economia_estimada: lerTextoElemento(doc, "pdf_seguro_economia") || "Não informado"
        },
        seguro_sem_reserva: {
          capital_segurado: lerTextoElemento(doc, "pdf_seguro_sr_capital") || "Não informado",
          parcela_mensal: lerTextoElemento(doc, "pdf_seguro_sr_parcela") || "Não informado",
          quitacao_120x: lerTextoElemento(doc, "pdf_seguro_sr_quitar") || "Não informado",
          economia_estimada: lerTextoElemento(doc, "pdf_seguro_sr_economia") || "Não informado"
        }
      }
    };
  }

  function base64ParaBlobUrl(base64Str, mimeType) {
    if (!base64Str || typeof atob !== "function" || typeof URL === "undefined") return null;
    const binaryStr = atob(base64Str);
    const len = binaryStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType || "audio/wav" });
    return URL.createObjectURL(blob);
  }

  function formatarTempoAudio(segundos) {
    if (!Number.isFinite(segundos) || segundos < 0) return "0:00";
    const mins = Math.floor(segundos / 60);
    const secs = Math.floor(segundos % 60);
    return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
  }

  // ── CONTROLADOR DE INTERFACE (SOMENTE BROWSER) ───────────────────────────

  const estadoUi = {
    autorizadoAssessor: false,
    selecionadas: [],
    abaPreparacaoAtiva: "estrategias",
    calibragemVisitada: false,
    niveisExplicacao: {},
    objecoesSelecionadas: [],
    audioUrlAtual: null,
    audioElemento: null,
    ultimoResultado: null,
    transcricaoAberta: false,
    gerando: false,
    velocidade: 1
  };

  function revogarAudioAtual() {
    if (estadoUi.audioElemento) {
      estadoUi.audioElemento.pause();
      estadoUi.audioElemento.currentTime = 0;
    }
    if (estadoUi.audioUrlAtual) {
      try {
        URL.revokeObjectURL(estadoUi.audioUrlAtual);
      } catch {}
      estadoUi.audioUrlAtual = null;
    }
    atualizarVisualReproducao(false);
  }

  function atualizarVisualReproducao(tocando) {
    const stage = document.getElementById("ia_voice_orb_stage");
    const btnPlay = document.getElementById("ia_btn_play_pause");
    const statusTxt = document.getElementById("ia_player_status_texto");

    if (stage) {
      stage.classList.toggle("is-speaking", Boolean(tocando));
    }
    if (btnPlay) {
      btnPlay.setAttribute("aria-label", tocando ? "Pausar fala do Zeno" : "Ouvir o Zeno");
      btnPlay.textContent = tocando ? "Pausar Zeno" : "Ouvir o Zeno";
    }
    if (statusTxt && estadoUi.audioUrlAtual) {
      statusTxt.textContent = tocando
        ? "Zeno falando diretamente com você..."
        : "O Zeno finalizou a análise da sua simulação. Clique em ouvir para iniciar.";
    }
  }

  function alternarEtapaModal(etapa) {
    const etapaPrep = document.getElementById("ia_etapa_preparacao");
    const etapaApres = document.getElementById("ia_etapa_apresentacao");
    const btnVoltarConfig = document.getElementById("ia_btn_voltar_config");
    const modalTitulo = document.getElementById("ia_modal_titulo");
    const modalSubtitulo = document.getElementById("ia_modal_subtitulo");

    const ehApresentacao = etapa === "apresentacao";
    if (etapaPrep) etapaPrep.hidden = ehApresentacao;
    if (etapaApres) etapaApres.hidden = !ehApresentacao;
    if (btnVoltarConfig) btnVoltarConfig.hidden = !ehApresentacao;

    if (modalTitulo && modalSubtitulo) {
      if (ehApresentacao) {
        modalTitulo.textContent = "Zeno";
        modalSubtitulo.textContent = "Inteligência de Planejamento Patrimonial • Ritmo Wealth Pro";
      } else {
        modalTitulo.textContent = "Preparar Zeno (Exclusivo Assessor)";
        modalSubtitulo.textContent = "Escolha 1 ou no máximo 2 estratégias. O cliente verá apenas a apresentação final do Zeno.";
      }
    }
  }

  function atualizarCardsEstrategias() {
    const cards = document.querySelectorAll("#ia_estrategias_lista .ia-estrategia-option");
    const contador = document.getElementById("ia_contador_estrategias");
    const btnGerar = document.getElementById("ia_btn_gerar");
    const qtd = estadoUi.selecionadas.length;

    cards.forEach((card) => {
      const id = card.getAttribute("data-estrategia-id");
      const marcada = estadoUi.selecionadas.includes(id);
      const bloqueada = !marcada && qtd >= 2;
      card.classList.toggle("is-selected", marcada);
      card.classList.toggle("is-disabled", bloqueada);
      card.setAttribute("aria-pressed", marcada ? "true" : "false");
      if (bloqueada) {
        card.setAttribute("disabled", "disabled");
      } else {
        card.removeAttribute("disabled");
      }
    });

    if (contador) {
      contador.textContent = `${qtd} de 2 selecionada${qtd === 1 ? "" : "s"} (mín. 1, máx. 2)`;
    }
    if (btnGerar) {
      btnGerar.disabled = estadoUi.gerando || qtd < 1 || qtd > 2;
    }
    renderizarCalibragem();
  }

  function obterObjecaoPersonalizadaAtual() {
    if (typeof document === "undefined") return "";
    const el = document.getElementById("ia_objecao_personalizada");
    return el ? sanitizarObjecaoPersonalizada(el.value || "") : "";
  }

  function atualizarContadorObjecaoPersonalizada() {
    const el = document.getElementById("ia_objecao_personalizada");
    const contadorEl = document.getElementById("ia_objecao_contador");
    if (!el || !contadorEl) return;
    const tamanho = Math.min(MAX_OBJECAO_PERSONALIZADA_CHARS, String(el.value || "").length);
    contadorEl.textContent = `${tamanho} / ${MAX_OBJECAO_PERSONALIZADA_CHARS}`;
    contadorEl.classList.toggle("is-near-limit", tamanho >= Math.round(MAX_OBJECAO_PERSONALIZADA_CHARS * 0.9));
  }

  function alternarAbaPreparacao(aba) {
    const alvo = aba === "calibragem" ? "calibragem" : "estrategias";
    estadoUi.abaPreparacaoAtiva = alvo;
    if (alvo === "calibragem") {
      estadoUi.calibragemVisitada = true;
    }
    const btnEst = document.getElementById("ia_tab_btn_estrategias");
    const btnCal = document.getElementById("ia_tab_btn_calibragem");
    const panelEst = document.getElementById("ia_tab_panel_estrategias");
    const panelCal = document.getElementById("ia_tab_panel_calibragem");

    const ehCalibragem = alvo === "calibragem";
    if (btnEst) {
      btnEst.classList.toggle("is-active", !ehCalibragem);
      btnEst.setAttribute("aria-selected", ehCalibragem ? "false" : "true");
    }
    if (btnCal) {
      btnCal.classList.toggle("is-active", ehCalibragem);
      btnCal.setAttribute("aria-selected", ehCalibragem ? "true" : "false");
    }
    if (panelEst) panelEst.hidden = ehCalibragem;
    if (panelCal) panelCal.hidden = !ehCalibragem;

    if (ehCalibragem) {
      renderizarCalibragem();
    }
  }

  function atualizarResumoCalibragem(blocos) {
    const badgeDuracao = document.getElementById("ia_duracao_estimada");
    const badgeTab = document.getElementById("ia_tab_calibragem_badge");
    const btnCal = document.getElementById("ia_tab_btn_calibragem");
    const objecaoDigitada = obterObjecaoPersonalizadaAtual();
    const temTexto = objecaoDigitada.length > 0;
    const duracao = calcularFaixaDuracaoEstimada(
      blocos,
      estadoUi.niveisExplicacao,
      estadoUi.objecoesSelecionadas.length,
      objecaoDigitada
    );

    if (badgeDuracao) {
      badgeDuracao.textContent = `Duração estimada: ${duracao.rotulo}`;
    }

    const qtdAlta = blocos.filter((b) => estadoUi.niveisExplicacao[b.id] === "alta").length;
    const qtdBaixa = blocos.filter((b) => estadoUi.niveisExplicacao[b.id] === "baixa").length;
    const qtdObj = estadoUi.objecoesSelecionadas.length;
    const temPersonalizacao = qtdAlta > 0 || qtdBaixa > 0 || qtdObj > 0 || temTexto;

    if (btnCal) {
      btnCal.classList.toggle("is-attention", !estadoUi.calibragemVisitada && !temPersonalizacao);
    }

    if (badgeTab) {
      const precisaAtencao = !estadoUi.calibragemVisitada && !temPersonalizacao;
      badgeTab.classList.toggle("is-highlight", precisaAtencao || qtdObj > 0 || temTexto);
      if (precisaAtencao) {
        badgeTab.textContent = "Revisar objeções";
      } else if (!temPersonalizacao) {
        badgeTab.textContent = "Padrão: Média";
      } else {
        const partes = [];
        if (qtdAlta > 0) partes.push(`${qtdAlta} Alta`);
        if (qtdBaixa > 0) partes.push(`${qtdBaixa} Baixa`);
        if (qtdObj > 0) partes.push(`${qtdObj} obj.`);
        if (temTexto) partes.push("+texto");
        badgeTab.textContent = partes.join(" • ") || "Personalizada";
      }
    }
  }

  function renderizarCalibragem() {
    const container = document.getElementById("ia_calibragem_lista");
    if (!container) return;

    const contexto = coletarContextoSimulacao();
    const blocos = calcularBlocosCalibragem(estadoUi.selecionadas, contexto);
    estadoUi.niveisExplicacao = normalizarNiveisExplicacao(blocos, estadoUi.niveisExplicacao);

    container.textContent = "";
    blocos.forEach((bloco) => {
      const item = document.createElement("div");
      item.className = "ia-calibragem-item";

      const info = document.createElement("div");
      info.className = "ia-calibragem-info";
      const titulo = document.createElement("strong");
      titulo.textContent = bloco.titulo;
      const desc = document.createElement("small");
      desc.textContent = bloco.descricao;
      info.appendChild(titulo);
      info.appendChild(desc);

      const grupo = document.createElement("div");
      grupo.className = "ia-nivel-grupo";
      grupo.setAttribute("role", "group");
      grupo.setAttribute("aria-label", `Nível de explicação para ${bloco.titulo}`);

      NIVEIS_EXPLICACAO.forEach((nivel) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ia-nivel-btn";
        btn.setAttribute("data-nivel", nivel.id);
        const selecionado = estadoUi.niveisExplicacao[bloco.id] === nivel.id;
        btn.classList.toggle("is-selected", selecionado);
        btn.setAttribute("aria-pressed", selecionado ? "true" : "false");
        btn.textContent = nivel.rotulo;

        btn.addEventListener("click", () => {
          if (estadoUi.gerando) return;
          estadoUi.niveisExplicacao[bloco.id] = nivel.id;
          const irmaos = grupo.querySelectorAll(".ia-nivel-btn");
          irmaos.forEach((el) => {
            const ativo = el.getAttribute("data-nivel") === nivel.id;
            el.classList.toggle("is-selected", ativo);
            el.setAttribute("aria-pressed", ativo ? "true" : "false");
          });
          atualizarResumoCalibragem(blocos);
        });

        grupo.appendChild(btn);
      });

      item.appendChild(info);
      item.appendChild(grupo);
      container.appendChild(item);
    });

    atualizarResumoCalibragem(blocos);
  }

  function atualizarChipsObjecoes() {
    const chips = document.querySelectorAll("#ia_objecoes_lista .ia-objecao-chip");
    const contador = document.getElementById("ia_contador_objecoes");
    const qtd = estadoUi.objecoesSelecionadas.length;

    chips.forEach((chip) => {
      const id = chip.getAttribute("data-objecao-id");
      const marcada = estadoUi.objecoesSelecionadas.includes(id);
      const bloqueada = !marcada && qtd >= MAX_OBJECOES_SELECIONADAS;
      chip.classList.toggle("is-selected", marcada);
      chip.setAttribute("aria-pressed", marcada ? "true" : "false");
      if (bloqueada) {
        chip.setAttribute("disabled", "disabled");
      } else {
        chip.removeAttribute("disabled");
      }
    });

    if (contador) {
      contador.textContent = `${qtd} de ${MAX_OBJECOES_SELECIONADAS} selecionada${qtd === 1 ? "" : "s"}`;
    }

    const blocos = calcularBlocosCalibragem(estadoUi.selecionadas, coletarContextoSimulacao());
    atualizarResumoCalibragem(blocos);
  }

  function renderizarObjecoes() {
    const container = document.getElementById("ia_objecoes_lista");
    if (!container) return;
    container.textContent = "";

    OBJECOES_CATALOGO.forEach((objecao) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ia-objecao-chip";
      btn.setAttribute("data-objecao-id", objecao.id);
      btn.setAttribute("aria-pressed", "false");
      btn.textContent = objecao.rotulo;

      btn.addEventListener("click", () => {
        if (estadoUi.gerando) return;
        const idx = estadoUi.objecoesSelecionadas.indexOf(objecao.id);
        if (idx >= 0) {
          estadoUi.objecoesSelecionadas.splice(idx, 1);
        } else if (estadoUi.objecoesSelecionadas.length < MAX_OBJECOES_SELECIONADAS) {
          estadoUi.objecoesSelecionadas.push(objecao.id);
        }
        atualizarChipsObjecoes();
      });

      container.appendChild(btn);
    });

    atualizarChipsObjecoes();
  }

  function renderizarListaEstrategias() {
    const container = document.getElementById("ia_estrategias_lista");
    if (!container) return;
    container.textContent = "";

    ESTRATEGIAS_OFICIAIS.forEach((estrategia) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ia-estrategia-option";
      btn.setAttribute("data-estrategia-id", estrategia.id);
      btn.setAttribute("aria-pressed", "false");

      const badge = document.createElement("span");
      badge.className = "ia-estrategia-num";
      badge.textContent = String(estrategia.numero);

      const textWrap = document.createElement("span");
      textWrap.className = "ia-estrategia-texto";

      const titleEl = document.createElement("strong");
      titleEl.textContent = estrategia.titulo;

      const subEl = document.createElement("small");
      subEl.textContent = estrategia.subtitulo;

      textWrap.appendChild(titleEl);
      textWrap.appendChild(subEl);

      const checkEl = document.createElement("span");
      checkEl.className = "ia-estrategia-check";
      checkEl.setAttribute("aria-hidden", "true");
      checkEl.textContent = "✓";

      btn.appendChild(badge);
      btn.appendChild(textWrap);
      btn.appendChild(checkEl);

      btn.addEventListener("click", () => {
        if (estadoUi.gerando) return;
        const idx = estadoUi.selecionadas.indexOf(estrategia.id);
        if (idx >= 0) {
          estadoUi.selecionadas.splice(idx, 1);
        } else if (estadoUi.selecionadas.length < 2) {
          estadoUi.selecionadas.push(estrategia.id);
        }
        mostrarErroPreparacao("");
        atualizarCardsEstrategias();
      });

      container.appendChild(btn);
    });

    const selectVoz = document.getElementById("ia_select_voz");
    if (selectVoz && selectVoz.options.length === 0) {
      VOZES_DISPONIVEIS.forEach((voz) => {
        const opt = document.createElement("option");
        opt.value = voz.id;
        opt.textContent = voz.rotulo;
        selectVoz.appendChild(opt);
      });
    }

    atualizarCardsEstrategias();
  }

  function mostrarErroPreparacao(mensagem) {
    const box = document.getElementById("ia_erro_preparacao");
    if (!box) return;
    if (!mensagem) {
      box.hidden = true;
      box.textContent = "";
      return;
    }
    box.hidden = false;
    box.textContent = mensagem;
  }

  function definirEstadoCarregando(ativo, mensagemEtapa) {
    estadoUi.gerando = ativo;
    const btnGerar = document.getElementById("ia_btn_gerar");
    const loadingBox = document.getElementById("ia_loading_box");
    const loadingTexto = loadingBox ? loadingBox.querySelector("span:last-child") : null;
    if (loadingBox) loadingBox.hidden = !ativo;
    if (loadingTexto && mensagemEtapa) {
      loadingTexto.textContent = mensagemEtapa;
    }
    if (btnGerar) {
      btnGerar.disabled = ativo || estadoUi.selecionadas.length < 1;
      btnGerar.textContent = ativo ? "Preparando apresentação..." : "Preparar Fala do Zeno";
    }
  }

  function preencherApresentacao(resultado) {
    estadoUi.ultimoResultado = resultado;
    estadoUi.transcricaoAberta = false;

    const tituloEl = document.getElementById("ia_apresentacao_titulo");
    const falaEl = document.getElementById("ia_transcricao_fala");
    const pontosLista = document.getElementById("ia_transcricao_pontos");
    const proximoPassoEl = document.getElementById("ia_transcricao_proximo_passo");
    const painelTexto = document.getElementById("ia_painel_transcricao");
    const btnVerTexto = document.getElementById("ia_btn_ver_transcricao");
    const avisoAudio = document.getElementById("ia_aviso_audio");
    const controlesAudio = document.getElementById("ia_controles_audio");
    const statusTxt = document.getElementById("ia_player_status_texto");

    if (tituloEl) tituloEl.textContent = resultado.titulo || "Recomendação de Preservação Patrimonial";

    if (falaEl) {
      falaEl.textContent = "";
      const paragrafos = String(resultado.fala_texto || "")
        .split(/\n+/)
        .map((p) => p.trim())
        .filter(Boolean);
      paragrafos.forEach((textoP) => {
        const p = document.createElement("p");
        p.textContent = textoP;
        falaEl.appendChild(p);
      });
    }

    if (pontosLista) {
      pontosLista.textContent = "";
      const pontos = Array.isArray(resultado.resumo_pontos) ? resultado.resumo_pontos : [];
      pontos.forEach((item) => {
        const li = document.createElement("li");
        li.textContent = String(item);
        pontosLista.appendChild(li);
      });
    }

    if (proximoPassoEl) {
      proximoPassoEl.textContent = resultado.proximo_passo || "";
      proximoPassoEl.hidden = !resultado.proximo_passo;
    }

    if (painelTexto) painelTexto.hidden = true;
    if (btnVerTexto) {
      btnVerTexto.textContent = "Ver o que o Zeno falou";
      btnVerTexto.setAttribute("aria-expanded", "false");
    }

    revogarAudioAtual();
    const audioEl = document.getElementById("ia_audio_player");
    estadoUi.audioElemento = audioEl;

    if ((resultado.audio_blob || resultado.audio_base64) && audioEl) {
      const url = resultado.audio_blob
        ? URL.createObjectURL(resultado.audio_blob)
        : base64ParaBlobUrl(resultado.audio_base64, resultado.audio_mime_type || "audio/wav");
      estadoUi.audioUrlAtual = url;
      audioEl.src = url;
      audioEl.playbackRate = estadoUi.velocidade;
      if (controlesAudio) controlesAudio.hidden = false;
      if (avisoAudio) {
        avisoAudio.hidden = true;
        avisoAudio.textContent = "";
      }
      if (statusTxt) statusTxt.textContent = "O Zeno finalizou a análise da sua simulação. Clique em ouvir para iniciar.";
      atualizarBarraProgresso();
    } else {
      if (controlesAudio) controlesAudio.hidden = true;
      if (avisoAudio) {
        avisoAudio.hidden = false;
        avisoAudio.textContent =
          resultado.audio_aviso || "Áudio indisponível nesta geração. Clique abaixo para ler o que o Zeno preparou.";
      }
      if (statusTxt) statusTxt.textContent = "Parecer completo do Zeno pronto para leitura.";
      // Abre a transcrição automaticamente caso não haja áudio
      alternarTranscricao(true);
    }

    alternarEtapaModal("apresentacao");
  }

  function alternarTranscricao(forcarAberto) {
    const painelTexto = document.getElementById("ia_painel_transcricao");
    const btnVerTexto = document.getElementById("ia_btn_ver_transcricao");
    if (!painelTexto || !btnVerTexto) return;

    const proximoEstado = typeof forcarAberto === "boolean" ? forcarAberto : !estadoUi.transcricaoAberta;
    estadoUi.transcricaoAberta = proximoEstado;
    painelTexto.hidden = !proximoEstado;
    btnVerTexto.textContent = proximoEstado ? "Ocultar o que o Zeno falou" : "Ver o que o Zeno falou";
    btnVerTexto.setAttribute("aria-expanded", proximoEstado ? "true" : "false");
  }

  function atualizarBarraProgresso() {
    const audioEl = estadoUi.audioElemento;
    const range = document.getElementById("ia_audio_progresso");
    const tempoAtualEl = document.getElementById("ia_audio_tempo_atual");
    const tempoTotalEl = document.getElementById("ia_audio_tempo_total");
    if (!audioEl) return;

    const duracao = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
    const atual = Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0;
    if (range) {
      range.max = duracao > 0 ? String(duracao) : "100";
      range.value = duracao > 0 ? String(atual) : "0";
    }
    if (tempoAtualEl) tempoAtualEl.textContent = formatarTempoAudio(atual);
    if (tempoTotalEl) tempoTotalEl.textContent = formatarTempoAudio(duracao);
  }

  async function extrairMensagemErroInvoke(error, fallback) {
    if (!error) return fallback;
    try {
      if (error.context && typeof error.context.json === "function") {
        const errJson = await error.context.json();
        if (errJson && errJson.error) return errJson.error;
      }
    } catch {}
    const msg = String(error.message || "");
    if (msg.includes("Failed to send a request")) {
      return "Não foi possível conectar ao servidor da IA. Verifique sua conexão e tente novamente em instantes.";
    }
    return msg || fallback;
  }

  async function solicitarParecerIA() {
    const validacao = validarSelecaoEstrategias(estadoUi.selecionadas);
    if (!validacao.valido) {
      mostrarErroPreparacao(validacao.erro);
      return;
    }

    const client = typeof globalScope.getSupabase === "function" ? globalScope.getSupabase() : null;
    if (!client) {
      mostrarErroPreparacao("Serviço de autenticação indisponível no momento. Recarregue a página.");
      return;
    }

    mostrarErroPreparacao("");
    definirEstadoCarregando(true, "Etapa 1/2 — Zeno está analisando patrimônio, família e prejuízo tributário...");

    try {
      const vozEl = document.getElementById("ia_select_voz");
      const obsEl = document.getElementById("ia_observacao_assessor");
      const objecaoPersEl = document.getElementById("ia_objecao_personalizada");
      const vozSelecionada = vozEl ? vozEl.value : "Charon";
      const contextoSimulacao = coletarContextoSimulacao();
      const blocosCalibragem = calcularBlocosCalibragem(validacao.selecionadas, contextoSimulacao);
      const niveisNormalizados = normalizarNiveisExplicacao(blocosCalibragem, estadoUi.niveisExplicacao);
      const objecoesValidas = validarSelecaoObjecoes(estadoUi.objecoesSelecionadas);

      // Etapa 1: Geração do discurso consultivo e pontos-chave (JSON rápido)
      const { data: discursoData, error: textoError } = await client.functions.invoke("parecer-ia", {
        body: {
          acao: "texto",
          estrategias_escolhidas: validacao.selecionadas,
          voz: vozSelecionada,
          observacao_assessor: obsEl ? String(obsEl.value || "").trim().slice(0, 400) : "",
          niveis_explicacao: niveisNormalizados,
          objecoes_selecionadas: objecoesValidas,
          objecao_personalizada: sanitizarObjecaoPersonalizada(objecaoPersEl ? objecaoPersEl.value : ""),
          simulacao: contextoSimulacao
        }
      });

      if (textoError) {
        const msgErro = await extrairMensagemErroInvoke(
          textoError,
          "Não foi possível gerar a recomendação com a IA."
        );
        throw new Error(msgErro);
      }

      if (!discursoData || !discursoData.fala_texto) {
        throw new Error((discursoData && discursoData.error) || "Resposta incompleta da IA. Tente novamente.");
      }

      // Etapa 2: Síntese da voz natural em áudio WAV binário com token HMAC assinado (fallback gracioso para texto)
      definirEstadoCarregando(true, "Etapa 2/2 — Sintetizando áudio completo do Zeno (4 a 5 min)...");
      let audioBlob = null;
      let audioAviso = null;

      const audioToken = typeof discursoData.audio_token === "string" ? discursoData.audio_token.trim() : "";
      if (!audioToken) {
        audioAviso = "Áudio temporariamente indisponível; o parecer completo da IA já está pronto para leitura abaixo.";
      } else {
        try {
          const { data: audioData, error: audioError } = await client.functions.invoke("parecer-ia", {
            body: {
              acao: "audio",
              fala_texto: discursoData.fala_texto,
              voz: vozSelecionada,
              audio_token: audioToken
            }
          });

          if (audioError) {
            const detalheAudio = await extrairMensagemErroInvoke(audioError, "");
            console.warn("[TributarioIA] Fallback para texto (áudio indisponível):", detalheAudio || audioError);
            audioAviso = detalheAudio
              ? `${detalheAudio} O parecer completo do Zeno já está pronto para leitura abaixo.`
              : "Áudio temporariamente indisponível; o parecer completo da IA já está pronto para leitura abaixo.";
          } else if (audioData instanceof Blob && audioData.size > 44) {
            audioBlob = new Blob([audioData], { type: "audio/wav" });
          } else if (audioData && audioData.audio_base64) {
            discursoData.audio_base64 = audioData.audio_base64;
            discursoData.audio_mime_type = audioData.audio_mime_type || "audio/wav";
          } else {
            audioAviso = "Não foi possível carregar o áudio; o texto completo da IA está disponível abaixo.";
          }
        } catch (audioErr) {
          console.warn("[TributarioIA] Exceção na síntese de voz (fallback para texto):", audioErr);
          audioAviso = "Áudio temporariamente indisponível; o texto completo da IA já está pronto para leitura abaixo.";
        }
      }

      preencherApresentacao({
        ...discursoData,
        audio_blob: audioBlob,
        audio_aviso: audioAviso
      });
    } catch (err) {
      console.error("[TributarioIA] Erro ao gerar parecer:", err);
      mostrarErroPreparacao(err && err.message ? err.message : "Erro ao conectar com o serviço de IA.");
    } finally {
      definirEstadoCarregando(false);
    }
  }

  function abrirModalIA() {
    if (!estadoUi.autorizadoAssessor) return;
    const modal = document.getElementById("modal_consultor_ia");
    if (!modal) return;
    mostrarErroPreparacao("");
    renderizarCalibragem();
    if (!estadoUi.ultimoResultado) {
      alternarAbaPreparacao("estrategias");
      alternarEtapaModal("preparacao");
    }
    modal.classList.add("is-open");
    modal.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
  }

  function fecharModalIA() {
    const modal = document.getElementById("modal_consultor_ia");
    if (!modal) return;
    if (estadoUi.audioElemento && !estadoUi.audioElemento.paused) {
      estadoUi.audioElemento.pause();
      atualizarVisualReproducao(false);
    }
    modal.classList.remove("is-open");
    modal.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
  }

  function vincularEventosModal() {
    const btnAbrir = document.getElementById("btn_abrir_consultor_ia");
    const btnFechar = document.getElementById("ia_btn_fechar");
    const modal = document.getElementById("modal_consultor_ia");
    const btnGerar = document.getElementById("ia_btn_gerar");
    const btnVoltarConfig = document.getElementById("ia_btn_voltar_config");
    const btnPlay = document.getElementById("ia_btn_play_pause");
    const btnVel = document.getElementById("ia_btn_velocidade");
    const btnVerTexto = document.getElementById("ia_btn_ver_transcricao");
    const btnTabEstrategias = document.getElementById("ia_tab_btn_estrategias");
    const btnTabCalibragem = document.getElementById("ia_tab_btn_calibragem");
    const btnIrCalibragem = document.getElementById("ia_btn_ir_calibragem");
    const textareaObjecao = document.getElementById("ia_objecao_personalizada");
    const range = document.getElementById("ia_audio_progresso");
    const audioEl = document.getElementById("ia_audio_player");

    if (btnAbrir) btnAbrir.addEventListener("click", abrirModalIA);
    if (btnFechar) btnFechar.addEventListener("click", fecharModalIA);
    if (modal) {
      modal.addEventListener("click", (ev) => {
        if (ev.target === modal) fecharModalIA();
      });
    }
    if (btnGerar) btnGerar.addEventListener("click", solicitarParecerIA);
    if (btnVoltarConfig) {
      btnVoltarConfig.addEventListener("click", () => {
        if (estadoUi.audioElemento && !estadoUi.audioElemento.paused) {
          estadoUi.audioElemento.pause();
          atualizarVisualReproducao(false);
        }
        alternarEtapaModal("preparacao");
      });
    }
    if (btnVerTexto) {
      btnVerTexto.addEventListener("click", () => alternarTranscricao());
    }
    if (btnTabEstrategias) {
      btnTabEstrategias.addEventListener("click", () => alternarAbaPreparacao("estrategias"));
    }
    if (btnTabCalibragem) {
      btnTabCalibragem.addEventListener("click", () => alternarAbaPreparacao("calibragem"));
    }
    if (btnIrCalibragem) {
      btnIrCalibragem.addEventListener("click", () => alternarAbaPreparacao("calibragem"));
    }
    if (textareaObjecao) {
      textareaObjecao.addEventListener("input", () => {
        atualizarContadorObjecaoPersonalizada();
        const blocos = calcularBlocosCalibragem(estadoUi.selecionadas, coletarContextoSimulacao());
        atualizarResumoCalibragem(blocos);
      });
    }
    if (btnPlay && audioEl) {
      btnPlay.addEventListener("click", () => {
        if (!estadoUi.audioUrlAtual) return;
        if (audioEl.paused) {
          audioEl.play().catch((err) => {
            console.warn("[TributarioIA] Falha ao iniciar reprodução de áudio:", err);
          });
        } else {
          audioEl.pause();
        }
      });
    }
    if (btnVel && audioEl) {
      btnVel.addEventListener("click", () => {
        const proximas = [1, 1.15, 1.25];
        const idx = proximas.indexOf(estadoUi.velocidade);
        estadoUi.velocidade = proximas[(idx + 1) % proximas.length];
        audioEl.playbackRate = estadoUi.velocidade;
        btnVel.textContent = `${estadoUi.velocidade.toFixed(2).replace(/\.00$/, ".0")}x`;
      });
    }
    if (range && audioEl) {
      range.addEventListener("input", () => {
        const destino = Number(range.value);
        if (Number.isFinite(destino)) audioEl.currentTime = destino;
      });
    }
    if (audioEl) {
      audioEl.addEventListener("play", () => atualizarVisualReproducao(true));
      audioEl.addEventListener("pause", () => atualizarVisualReproducao(false));
      audioEl.addEventListener("ended", () => {
        atualizarVisualReproducao(false);
        atualizarBarraProgresso();
      });
      audioEl.addEventListener("timeupdate", atualizarBarraProgresso);
      audioEl.addEventListener("loadedmetadata", atualizarBarraProgresso);
    }

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && modal && modal.classList.contains("is-open")) {
        fecharModalIA();
      }
    });

    window.addEventListener("beforeunload", revogarAudioAtual);
  }

  async function inicializarConsultorIA() {
    const btnAbrir = document.getElementById("btn_abrir_consultor_ia");
    if (!btnAbrir) return;

    // Garante visibilidade EXCLUSIVA para assessores/masters autenticados
    let usuario = null;
    try {
      if (typeof globalScope.authObterUsuario === "function") {
        usuario = await globalScope.authObterUsuario();
      }
    } catch (err) {
      console.warn("[TributarioIA] Erro ao verificar sessão do assessor:", err);
    }

    const role = String((usuario && (usuario.profile_role || usuario.role)) || "").toLowerCase();
    const ehAssessorAutorizado = Boolean(usuario && usuario.id && (role === "assessor" || role === "master" || !role));

    if (!ehAssessorAutorizado) {
      btnAbrir.hidden = true;
      estadoUi.autorizadoAssessor = false;
      return;
    }

    estadoUi.autorizadoAssessor = true;
    btnAbrir.hidden = false;
    renderizarListaEstrategias();
    renderizarObjecoes();
    atualizarContadorObjecaoPersonalizada();
    renderizarCalibragem();
    vincularEventosModal();
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", inicializarConsultorIA);
    } else {
      inicializarConsultorIA();
    }
  }

  const apiPublica = {
    ESTRATEGIAS_OFICIAIS,
    NIVEIS_EXPLICACAO,
    OBJECOES_CATALOGO,
    VOZES_DISPONIVEIS,
    MAX_OBJECAO_PERSONALIZADA_CHARS,
    extrairPrimeiroNome,
    validarSelecaoEstrategias,
    calcularBlocosCalibragem,
    normalizarNiveisExplicacao,
    validarSelecaoObjecoes,
    sanitizarObjecaoPersonalizada,
    calcularFaixaDuracaoEstimada,
    coletarContextoSimulacao,
    formatarTempoAudio,
    abrirModalIA,
    fecharModalIA
  };

  if (typeof window !== "undefined") {
    window.TributarioIA = apiPublica;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = apiPublica;
  }
})(typeof window !== "undefined" ? window : globalThis);
