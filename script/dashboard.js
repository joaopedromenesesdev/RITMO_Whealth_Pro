// ── CONTROLE DO DASHBOARD DE RELATÓRIOS ──

// Cache em memória dos relatórios e vendas para filtragem rápida
let relatoriosCached = [];
let relatoriosEquipeCached = [];
let vendasCached = [];
let vendasEquipeCached = [];
let currentDashboardUserId = "";
let currentDashboardIsMaster = false;

document.addEventListener("DOMContentLoaded", () => {
  // Ao entrar no Dashboard, encerra qualquer simulação transitória pendente
  sessionStorage.clear();

  // Event listeners para filtros
  document.getElementById("filtro_busca")?.addEventListener("input", filtrarERenderizar);
  document.getElementById("filtro_assessor")?.addEventListener("change", filtrarERenderizar);
  document.getElementById("filtro_patrimonio")?.addEventListener("change", filtrarERenderizar);
  document.getElementById("filtro_ordenacao")?.addEventListener("change", filtrarERenderizar);

  // Botão "+ Registrar Venda" no header do Dashboard
  document.getElementById("btn_registrar_venda_dashboard")?.addEventListener("click", () => {
    abrirModalNovaVendaDashboard(null);
  });

  // 4º card KPI "Vendas Realizadas" clicável para abrir modal de gestão
  const cardVendas = document.getElementById("card_metric_vendas");
  if (cardVendas) {
    const abrirLista = () => abrirModalListaVendasDashboard(null);
    cardVendas.addEventListener("click", abrirLista);
    cardVendas.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        abrirLista();
      }
    });
  }

  // Delegação de eventos segura para ações de venda nos cards de relatório
  document.getElementById("reports_container")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const action = btn.getAttribute("data-action");
    const repId = btn.getAttribute("data-relatorio-id") || "";
    if (!repId) return;

    const relatorios = obterRelatorios();
    const rep = relatorios.find(r => String(r.id) === String(repId))
      || relatoriosEquipeCached.find(r => String(r.id) === String(repId))
      || null;

    if (action === "registrar-venda-relatorio") {
      abrirModalNovaVendaDashboard(rep);
    } else if (action === "ver-vendas-relatorio") {
      abrirModalListaVendasDashboard(rep);
    }
  });

  // Criar ícones do Lucide
  if (window.lucide) {
    window.lucide.createIcons();
  }

  // Inicializar widget flutuante de LGPD & Privacidade
  initFloatingPrivacyWidget();

  // ── CORREÇÃO DA RACE CONDITION + FALLBACK FILE:// ──
  // O Supabase restaura a sessão de forma assíncrona após a página carregar.
  // Em origens file:// o evento INITIAL_SESSION pode não disparar.
  // Usamos um timeout como fallback para garantir que o dashboard sempre carrega.
  const client = window.supabaseClient;
  if (client) {
    let carregado = false;

    // Fallback: se após 4s a sessão não foi restaurada, tenta carregar mesmo assim
    const fallbackTimer = setTimeout(async () => {
      if (!carregado) {
        carregado = true;
        console.warn("[Dashboard] Timeout aguardando sessão Supabase. Tentando obter relatórios do banco.");
        // Tenta obter sessão uma última vez
        const { data: { session } } = await client.auth.getSession().catch(() => ({ data: { session: null } }));
        if (!session) {
          const search = window.location.search || "";
          window.location.href = `login.html${search}`;
        } else {
          carregarDashboard();
        }
      }
    }, 4000);

    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      if (event === "INITIAL_SESSION" || event === "SIGNED_IN") {
        if (carregado) return;
        carregado = true;
        clearTimeout(fallbackTimer);
        subscription.unsubscribe();
        if (session) {
          carregarDashboard();
        } else {
          const search = window.location.search || "";
          window.location.href = `login.html${search}`;
        }
      }
    });
  } else {
    // Sem Supabase configurado: tenta carregar relatórios do banco
    carregarDashboard();
  }
});

// Mantém compatibilidade com funções antigas de restauração
function obterRelatorios() {
  const filtroAssessor = document.getElementById("filtro_assessor")?.value || "meus";
  if (filtroAssessor && filtroAssessor !== "meus" && relatoriosEquipeCached.length > 0) {
    return relatoriosEquipeCached;
  }
  return relatoriosCached;
}

function obterVendasDashboard() {
  const filtroAssessor = document.getElementById("filtro_assessor")?.value || "meus";
  if (filtroAssessor && filtroAssessor !== "meus" && currentDashboardIsMaster) {
    return vendasEquipeCached;
  }
  return vendasCached;
}

function obterUsuariosParaModalVendaDashboard() {
  if (Array.isArray(window.__masterUsabilidadeCache?.usuarios) && window.__masterUsabilidadeCache.usuarios.length > 0) {
    return window.__masterUsabilidadeCache.usuarios;
  }
  const mapa = new Map();
  relatoriosEquipeCached.forEach(r => {
    if (r && r.userId && !mapa.has(String(r.userId))) {
      mapa.set(String(r.userId), { id: String(r.userId), full_name: r.nomeAssessor || "Assessor" });
    }
  });
  vendasEquipeCached.forEach(v => {
    if (v && v.userId && !mapa.has(String(v.userId))) {
      mapa.set(String(v.userId), { id: String(v.userId), full_name: v.nomeAssessor || "Assessor" });
    }
  });
  return Array.from(mapa.values());
}

function abrirModalNovaVendaDashboard(relatorioPre = null) {
  if (typeof window.abrirModalVenda !== "function") return;
  window.abrirModalVenda({
    relatorio: relatorioPre,
    isMaster: currentDashboardIsMaster,
    relatoriosDisponiveis: obterRelatorios(),
    usuariosDisponiveis: obterUsuariosParaModalVendaDashboard(),
    onSaved: async () => {
      await carregarDashboard();
    }
  });
}

function abrirModalListaVendasDashboard(relatorioFiltro = null) {
  if (typeof window.abrirModalListaVendas !== "function") return;
  const vendasAtuais = filtrarVendasEscopoDashboard(obterVendasDashboard());
  window.abrirModalListaVendas({
    vendas: vendasAtuais,
    relatorios: obterRelatorios(),
    usuarios: obterUsuariosParaModalVendaDashboard(),
    isMaster: currentDashboardIsMaster,
    relatorio: relatorioFiltro,
    onChanged: async () => {
      await carregarDashboard();
      return { vendas: filtrarVendasEscopoDashboard(obterVendasDashboard()) };
    }
  });
}

// Carregar todas as informações do Dashboard buscando do banco
async function carregarDashboard() {
  // Exibe indicador visual de carregamento se desejado
  const container = document.getElementById("reports_container");
  if (container) {
    container.innerHTML = `<div style="text-align:center; padding: 2rem; color: var(--text-muted);"><p>Carregando relatórios...</p></div>`;
  }

  // Por padrão, carrega estritamente os relatórios e vendas próprios do usuário logado
  const [relatoriosProprios, vendasProprias] = await Promise.all([
    dbObterRelatorios(false),
    typeof window.dbObterVendas === "function" ? window.dbObterVendas(false) : Promise.resolve([])
  ]);
  relatoriosCached = relatoriosProprios || [];
  relatoriosEquipeCached = [...relatoriosCached];
  vendasCached = vendasProprias || [];
  vendasEquipeCached = [...vendasCached];

  // Verifica se o usuário atual é Master estritamente via sessão autenticada (sem confiar em role em localStorage)
  let isMaster = false;
  try {
    const cachedUser = JSON.parse(localStorage.getItem("pace_user_cache") || "{}");
    if (cachedUser && cachedUser.id) currentDashboardUserId = String(cachedUser.id);
    if (typeof authObterUsuario === "function") {
      const u = await authObterUsuario();
      if (u && u.id) currentDashboardUserId = String(u.id);
      if (u && typeof authIsMaster === "function" && authIsMaster(u)) isMaster = true;
    }
  } catch (e) { }
  currentDashboardIsMaster = isMaster;

  const grupoAssessor = document.getElementById("grupo_filtro_assessor_master");
  const selectAssessor = document.getElementById("filtro_assessor");
  if (grupoAssessor && selectAssessor) {
    if (isMaster) {
      grupoAssessor.style.display = "flex";
      const [relEquipe, vendEquipe] = await Promise.all([
        typeof window.dbObterTodosRelatoriosEquipe === "function"
          ? window.dbObterTodosRelatoriosEquipe().catch(() => [...relatoriosCached])
          : Promise.resolve([...relatoriosCached]),
        typeof window.dbObterTodasVendasEquipe === "function"
          ? window.dbObterTodasVendasEquipe().catch(() => [...vendasCached])
          : Promise.resolve([...vendasCached])
      ]);
      relatoriosEquipeCached = Array.isArray(relEquipe) ? relEquipe : [...relatoriosCached];
      vendasEquipeCached = Array.isArray(vendEquipe) ? vendEquipe : [...vendasCached];
      const assessoresSet = new Set();
      relatoriosEquipeCached.forEach(rep => {
        const nome = (rep.nomeAssessor || "").trim();
        if (nome) assessoresSet.add(nome);
      });
      const valorAnterior = selectAssessor.dataset.initialized === "true"
        ? (selectAssessor.value || "meus")
        : "meus";
      selectAssessor.dataset.initialized = "true";

      let optionsHtml = `<option value="meus">Meus Relatórios (${relatoriosCached.length})</option>`;
      optionsHtml += `<option value="todos">Todos os Assessores (${relatoriosEquipeCached.length})</option>`;
      Array.from(assessoresSet).sort((a, b) => a.localeCompare(b, "pt-BR")).forEach(nome => {
        const qtd = relatoriosEquipeCached.filter(r => (r.nomeAssessor || "").trim() === nome).length;
        optionsHtml += `<option value="${escapeHTML(nome)}">${escapeHTML(nome)} (${qtd})</option>`;
      });
      selectAssessor.innerHTML = optionsHtml;
      if (valorAnterior === "meus" || valorAnterior === "todos" || Array.from(assessoresSet).includes(valorAnterior)) {
        selectAssessor.value = valorAnterior;
      } else {
        selectAssessor.value = "meus";
      }
    } else {
      grupoAssessor.style.display = "none";
    }
  }

  filtrarERenderizar();
}

window.carregarDashboard = carregarDashboard;

// Função pública para filtrar diretamente por um assessor no Dashboard (acionada pelo Painel Master)
window.filtrarDashboardPorAssessor = function (nomeAssessor, userId = "") {
  const selectAssessor = document.getElementById("filtro_assessor");
  const inputBusca = document.getElementById("filtro_busca");
  if (!nomeAssessor || nomeAssessor === "meus") {
    if (selectAssessor) selectAssessor.value = "meus";
    if (inputBusca) inputBusca.value = "";
  } else if (selectAssessor && Array.from(selectAssessor.options).some(o => o.value === nomeAssessor)) {
    selectAssessor.value = nomeAssessor;
    if (inputBusca) inputBusca.value = "";
  } else if (inputBusca) {
    if (selectAssessor) selectAssessor.value = "todos";
    inputBusca.value = nomeAssessor || "";
  }
  filtrarERenderizar();
};

// Filtra vendas coerentes com os filtros ativos no Dashboard
function filtrarVendasEscopoDashboard(vendas) {
  const busca = document.getElementById("filtro_busca")?.value.toLowerCase().trim() || "";
  const filtroAssessor = document.getElementById("filtro_assessor")?.value || "meus";

  return (Array.isArray(vendas) ? vendas : []).filter(v => {
    if (!v) return false;
    const nomeCliente = (v.nomeCliente || "").toLowerCase();
    const nomeAssessor = (v.nomeAssessor || "").toLowerCase();
    const produto = (v.produto || "").toLowerCase();
    const matchBusca = !busca || nomeCliente.includes(busca) || nomeAssessor.includes(busca) || produto.includes(busca);

    let matchAssessor = true;
    if (filtroAssessor === "meus") {
      if (currentDashboardUserId && v.userId) {
        matchAssessor = String(v.userId) === String(currentDashboardUserId);
      }
    } else if (filtroAssessor && filtroAssessor !== "todos") {
      matchAssessor = (v.nomeAssessor || "").trim().toLowerCase() === filtroAssessor.trim().toLowerCase() ||
        String(v.userId || "") === String(filtroAssessor);
    }

    return matchBusca && matchAssessor;
  });
}

// Calcular as métricas acumuladas (KPIs)
function calcularEExibirMetricas(relatorios, vendas = []) {
  const totalRelatorios = relatorios.length;
  let patrimonioTotalMapeado = 0;
  let prejuizoAcumulado = 0;

  relatorios.forEach(rep => {
    patrimonioTotalMapeado += Number(rep.totalPatrimonio) || 0;
    prejuizoAcumulado += Number(rep.prejuizoTributario) || 0;
  });

  const prejuizoMedio = totalRelatorios > 0 ? (prejuizoAcumulado / totalRelatorios) : 0;
  const totalVendas = vendas.length;
  const valorTotalVendas = vendas.reduce((acc, v) => acc + (Number(v.valorVenda) || 0), 0);
  const valorTotalComissao = vendas.reduce((acc, v) => {
    const comissao = (v.valorComissao !== undefined && v.valorComissao !== null)
      ? Math.max(0, Number(v.valorComissao) || 0)
      : (typeof window.calcularComissaoVenda === "function"
        ? window.calcularComissaoVenda(v.valorVenda, v.comissionamento).valorComissao
        : 0);
    return acc + comissao;
  }, 0);

  // Atualizar DOM
  const elQtd = document.getElementById("metric_qtd_relatorios");
  const elPat = document.getElementById("metric_patrimonio_total");
  const elPrej = document.getElementById("metric_prejuizo_medio");
  const elVendasQtd = document.getElementById("metric_qtd_vendas");
  const elVendasVal = document.getElementById("metric_valor_vendas");

  if (elQtd) elQtd.innerText = totalRelatorios;
  if (elPat) elPat.innerText = "R$ " + patrimonioTotalMapeado.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
  if (elPrej) elPrej.innerText = "R$ " + prejuizoMedio.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
  if (elVendasQtd) elVendasQtd.innerText = totalVendas;
  if (elVendasVal) {
    const formattedVendas = "R$ " + valorTotalVendas.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
    const formattedComissao = "R$ " + valorTotalComissao.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
    elVendasVal.innerText = valorTotalComissao > 0
      ? `${formattedVendas} • Com.: ${formattedComissao}`
      : `${formattedVendas} • Ver detalhes`;
  }
}

// Filtrar e renderizar dinamicamente em tempo real
function filtrarERenderizar() {
  const relatorios = obterRelatorios();
  const vendasEscopo = filtrarVendasEscopoDashboard(obterVendasDashboard());
  const busca = document.getElementById("filtro_busca")?.value.toLowerCase().trim() || "";
  const filtroAssessor = document.getElementById("filtro_assessor")?.value || "meus";
  const faixaPatrimonio = document.getElementById("filtro_patrimonio")?.value || "todos";
  const ordenacao = document.getElementById("filtro_ordenacao")?.value || "recentes";

  let filtrados = relatorios.filter(rep => {
    // Busca por nome do cliente ou assessor
    const nomeCliente = (rep.nomeCliente || "").toLowerCase();
    const nomeAssessor = (rep.nomeAssessor || "").toLowerCase();
    const matchBusca = nomeCliente.includes(busca) || nomeAssessor.includes(busca);

    // Filtro específico por assessor (Exclusivo Master)
    let matchAssessor = true;
    if (filtroAssessor === "meus") {
      if (currentDashboardUserId && rep.userId) {
        matchAssessor = String(rep.userId) === String(currentDashboardUserId);
      }
    } else if (filtroAssessor && filtroAssessor !== "todos") {
      matchAssessor = (rep.nomeAssessor || "").trim().toLowerCase() === filtroAssessor.trim().toLowerCase() ||
        String(rep.userId || "") === String(filtroAssessor);
    }

    // Filtro por faixa de patrimônio
    let matchFaixa = true;
    const pat = Number(rep.totalPatrimonio) || 0;
    if (faixaPatrimonio === "ate_5m") {
      matchFaixa = pat <= 5000000;
    } else if (faixaPatrimonio === "5m_20m") {
      matchFaixa = pat > 5000000 && pat <= 20000000;
    } else if (faixaPatrimonio === "mais_20m") {
      matchFaixa = pat > 20000000;
    }

    return matchBusca && matchAssessor && matchFaixa;
  });

  // Ordenação
  filtrados.sort((a, b) => {
    if (ordenacao === "recentes") {
      return new Date(b.dataCriacao || b.dataReuniao) - new Date(a.dataCriacao || a.dataReuniao);
    } else if (ordenacao === "antigos") {
      return new Date(a.dataCriacao || a.dataReuniao) - new Date(b.dataCriacao || b.dataReuniao);
    } else if (ordenacao === "patrimonio_maior") {
      return (Number(b.totalPatrimonio) || 0) - (Number(a.totalPatrimonio) || 0);
    } else if (ordenacao === "patrimonio_menor") {
      return (Number(a.totalPatrimonio) || 0) - (Number(b.totalPatrimonio) || 0);
    }
    return 0;
  });

  calcularEExibirMetricas(filtrados, vendasEscopo);
  renderizarRelatorios(filtrados, vendasEscopo);
}

// Renderizar a lista de cards ou Empty State
function renderizarRelatorios(relatorios, vendasScope = []) {
  const container = document.getElementById("reports_container");
  if (!container) return;

  if (relatorios.length === 0) {
    container.style.display = "block";
    container.innerHTML = `
      <div class="empty-state reveal active">
        <div class="empty-state-icon">
          <i data-lucide="folder-open"></i>
        </div>
        <h3>Nenhum relatório encontrado</h3>
        <p>Inicie uma nova simulação patrimonial para preencher o seu histórico de relatórios gerados.</p>
        <a href="nova_simulacao.html" class="btn-new-report" style="margin: 0 auto; display: inline-flex;">
          <i data-lucide="plus"></i>
          Nova Simulação
        </a>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  const metricasVendas = typeof window.calcularMetricasVendas === "function"
    ? window.calcularMetricasVendas(vendasScope, relatorios)
    : { porRelatorio: {} };
  const vendasPorRelatorio = metricasVendas.porRelatorio || {};

  container.style.display = "grid";
  let html = "";

  relatorios.forEach(rep => {
    const totalPat = Number(rep.totalPatrimonio) || 0;
    const totalPrej = Number(rep.prejuizoTributario) || 0;

    // Risco de liquidez: Se prejuízo tributável ultrapassar liquidez (RF + Prev + Fundos + Offshore)
    // Usamos os dados internos salvos da simulação para calcular (compatível com Formato A e Formato B)
    const dados = rep.dadosSessao?.patrimonio?.dados || rep.dadosSessao?.patrimonio_dados || {};
    const rf = parseValor(dados.rf);
    const prev = parseValor(dados.prev);
    const inter = parseValor(dados.inter);
    const offshore = parseValor(dados.offshore || dados.offshore_brl);
    const liquidezTotal = rf + prev + inter + offshore;
    const isRiscoLiquidez = totalPrej > liquidezTotal && totalPat > 0;

    const formattedPat = "R$ " + totalPat.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
    const formattedPrej = "R$ " + totalPrej.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
    const safeId = String(rep.id || "").replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) return;

    const statsVenda = vendasPorRelatorio[String(rep.id)] || null;
    const saleBadgeHtml = statsVenda && statsVenda.quantidade > 0
      ? `<button type="button" class="sale-badge" data-action="ver-vendas-relatorio" data-relatorio-id="${escapeHTML(safeId)}" title="Ver vendas vinculadas a este planejamento">
          <i data-lucide="badge-check" style="width:14px;height:14px;"></i>
          ${statsVenda.quantidade} ${statsVenda.quantidade === 1 ? "venda" : "vendas"} • R$ ${Number(statsVenda.valorTotal || 0).toLocaleString("pt-BR", { maximumFractionDigits: 0 })}
        </button>`
      : "";

    let formattedDate = rep.dataReuniao || "";
    if (!formattedDate && rep.dataCriacao) {
      try {
        const d = new Date(rep.dataCriacao);
        formattedDate = isNaN(d.getTime()) ? String(rep.dataCriacao) : d.toLocaleDateString("pt-BR");
      } catch (e) {
        formattedDate = String(rep.dataCriacao);
      }
    }
    if (!formattedDate) formattedDate = "Data não inf.";

    html += `
      <div class="report-card reveal active" id="card_${safeId}">
        <div class="report-card-header">
          <div class="report-client-info">
            <h3 class="report-client-name">${escapeHTML(rep.nomeCliente)}</h3>
            <span class="report-advisor-name">Assessor: ${escapeHTML(rep.nomeAssessor)}</span>
          </div>
          <span class="report-date-pill">${escapeHTML(formattedDate)}</span>
        </div>
        <div class="report-card-body">
          <div class="report-data-item">
            <label>Patrimônio Total</label>
            <span>${formattedPat}</span>
          </div>
          <div class="report-data-item accent">
            <label>Prejuízo Sucessório</label>
            <span>${formattedPrej}</span>
          </div>
          
          <div class="report-badge-container">
            ${isRiscoLiquidez ?
        `<div class="liquidity-badge danger">
                <i data-lucide="alert-triangle" style="width:14px;height:14px;vertical-align:middle;margin-right:4px;"></i> Risco de Liquidez Alto
              </div>` :
        `<div class="liquidity-badge safe">
                <i data-lucide="check-circle" style="width:14px;height:14px;vertical-align:middle;margin-right:4px;"></i> Liquidez Adequada
              </div>`
      }
            ${saleBadgeHtml}
          </div>
        </div>
        <div class="report-card-footer">
          <button type="button" class="btn-action danger-icon" data-report-action="excluir" data-relatorio-id="${escapeHTML(safeId)}" title="Excluir Simulação">
            <i data-lucide="trash-2"></i>
          </button>
          <button type="button" class="btn-action sale" data-action="registrar-venda-relatorio" data-relatorio-id="${escapeHTML(safeId)}" title="Registrar venda para este planejamento">
            <i data-lucide="badge-dollar-sign"></i> Venda
          </button>
          <button type="button" class="btn-action secondary" data-report-action="editar" data-relatorio-id="${escapeHTML(safeId)}">
            <i data-lucide="edit-3"></i> Editar
          </button>
          <button type="button" class="btn-action primary" data-report-action="pdf" data-relatorio-id="${escapeHTML(safeId)}">
            <i data-lucide="file-text"></i> PDF
          </button>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
  if (window.lucide) window.lucide.createIcons();
}

// Auxiliar para parser
function parseValor(v) {
  if (window.AppState && typeof window.AppState.parseValorMonetario === "function") {
    return window.AppState.parseValorMonetario(v);
  }
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const str = String(v).replace(/\s/g, "").replace(/R\$/gi, "").trim();
  if (!str) return 0;
  if (!str.includes(",")) {
    if (/^-?\d{1,3}(\.\d{3})+$/.test(str)) return Number(str.replace(/\./g, "")) || 0;
    if (/^-?\d+(\.\d+)?$/.test(str)) return Number(str) || 0;
  }
  return Number(str.replace(/\./g, "").replace(",", ".")) || 0;
}

// XSS Prevention
function escapeHTML(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// Normaliza o dadosSessao (qualquer formato) e escreve as chaves corretas no sessionStorage
function normalizarSessao(dadosSessao, totalPatrimonioFallback) {
  if (!dadosSessao) {
    console.warn("[normalizarSessao] dadosSessao é null/undefined.");
    return;
  }

  // Segurança: se vier como string (double-encoding), tenta parsear
  if (typeof dadosSessao === "string") {
    try {
      dadosSessao = JSON.parse(dadosSessao);
      console.log("[normalizarSessao] dadosSessao era string — parseado com sucesso.");
    } catch (e) {
      console.error("[normalizarSessao] Falha ao parsear dadosSessao como string:", e);
      return;
    }
  }

  console.log("[normalizarSessao] Estrutura recebida:", JSON.stringify(dadosSessao, null, 2));

  // ── FORMATO A: Snapshot via AppState.exportSnapshot() (estrutura aninhada) ──
  // Detectado pela presença de dadosSessao.patrimonio.dados
  const isFormatoA = dadosSessao.patrimonio && typeof dadosSessao.patrimonio === "object" && dadosSessao.patrimonio.dados;

  if (isFormatoA) {
    console.log("[normalizarSessao] Detectado Formato A (AppState snapshot). Traduzindo chaves...");

    // Patrimônio
    const dadosPatrimonio = dadosSessao.patrimonio.dados;
    console.log("[normalizarSessao] patrimonio.dados:", dadosPatrimonio);
    sessionStorage.setItem("patrimonio_dados", JSON.stringify(dadosPatrimonio));

    const totalPat = dadosSessao.patrimonio.total ?? totalPatrimonioFallback ?? 0;
    sessionStorage.setItem("total_patrimonio", totalPat);

    const offshoreBrl = (window.AppState && typeof window.AppState.obterOffshoreBRL === "function")
      ? window.AppState.obterOffshoreBRL(dadosPatrimonio)
      : (Number(dadosPatrimonio.offshore_brl) || (dadosPatrimonio.offshore_modo === "usd" ? (parseValor(dadosPatrimonio.offshore) * (Number(dadosPatrimonio.offshore_ptax) || 1)) : parseValor(dadosPatrimonio.offshore)) || 0);
    const totalNac = dadosSessao.patrimonio.totalNacional ?? Math.max(0, totalPat - offshoreBrl);
    sessionStorage.setItem("total_patrimonio_nacional", totalNac);

    // Família
    if (dadosSessao.familia) {
      sessionStorage.setItem("familia", JSON.stringify(dadosSessao.familia));
    }

    // Evolução
    if (dadosSessao.evolucao) {
      if (dadosSessao.evolucao.inputs) {
        sessionStorage.setItem("evolucao_inputs", JSON.stringify(dadosSessao.evolucao.inputs));
      }
      if (dadosSessao.evolucao.dados) {
        sessionStorage.setItem("evolucao_dados", JSON.stringify(dadosSessao.evolucao.dados));
      }
    }

    // Tributário
    if (dadosSessao.tributario) {
      if (dadosSessao.tributario.inputs) {
        sessionStorage.setItem("tributario_inputs", JSON.stringify(dadosSessao.tributario.inputs));
      }
      if (dadosSessao.tributario.prejuizoFinal) {
        sessionStorage.setItem("prejuizo_final", JSON.stringify(dadosSessao.tributario.prejuizoFinal));
      }
    }

    // Meta
    if (dadosSessao.meta) {
      if (dadosSessao.meta.nomeAssessor) sessionStorage.setItem("nome_assessor", dadosSessao.meta.nomeAssessor);
      if (dadosSessao.meta.dataReuniao) sessionStorage.setItem("data_reuniao", dadosSessao.meta.dataReuniao);
    }

  } else {
    // ── FORMATO B: Chaves soltas na raiz (legado) ──
    console.log("[normalizarSessao] Detectado Formato B (flat keys). Gravando diretamente...");
    console.log("[normalizarSessao] Chaves encontradas:", Object.keys(dadosSessao));

    Object.keys(dadosSessao).forEach(key => {
      if (key === "current_report_id") return; // controlado separadamente
      const val = dadosSessao[key];
      if (val === null || val === undefined) return;
      if (typeof val === "object") {
        sessionStorage.setItem(key, JSON.stringify(val));
      } else {
        sessionStorage.setItem(key, val);
      }
    });

    // Se patrimônio_dados veio como flat mas total_patrimônio não, usa o fallback
    if (!dadosSessao.total_patrimonio && totalPatrimonioFallback) {
      sessionStorage.setItem("total_patrimonio", totalPatrimonioFallback);
    }

    if (!sessionStorage.getItem("total_patrimonio_nacional")) {
      const tot = Number(sessionStorage.getItem("total_patrimonio")) || 0;
      let off = 0;
      try {
        const dp = JSON.parse(sessionStorage.getItem("patrimonio_dados") || "{}");
        off = (window.AppState && typeof window.AppState.obterOffshoreBRL === "function")
          ? window.AppState.obterOffshoreBRL(dp)
          : (Number(dp.offshore_brl) || (dp.offshore_modo === "usd" ? (parseValor(dp.offshore) * (Number(dp.offshore_ptax) || 1)) : parseValor(dp.offshore)) || 0);
      } catch (_) {}
      sessionStorage.setItem("total_patrimonio_nacional", Math.max(0, tot - off));
    }
  }

  console.log("[normalizarSessao] sessionStorage após restauração:", {
    patrimonio_dados: sessionStorage.getItem("patrimonio_dados"),
    total_patrimonio: sessionStorage.getItem("total_patrimonio"),
    familia: sessionStorage.getItem("familia")
  });
}

// Restaurar sessão no sessionStorage para visualizar o PDF
function restaurarSessao(id) {
  const relatorios = obterRelatorios();
  let rep = relatorios.find(r => String(r.id) === String(id));
  if (!rep && Array.isArray(relatoriosEquipeCached)) {
    rep = relatoriosEquipeCached.find(r => String(r.id) === String(id));
  }

  console.log("[restaurarSessao] Procurando id:", id);
  console.log("[restaurarSessao] Relatório encontrado:", rep ? "SIM" : "NÃO");
  if (rep) {
    console.log("[restaurarSessao] dadosSessao é:", rep.dadosSessao);
    console.log("[restaurarSessao] totalPatrimonio:", rep.totalPatrimonio);
  }

  if (!rep) {
    alert("Dados da simulação não encontrados.");
    return false;
  }

  // Limpa sessão atual
  sessionStorage.clear();

  if (rep.dadosSessao && typeof rep.dadosSessao === "object" && Object.keys(rep.dadosSessao).length > 0) {
    normalizarSessao(rep.dadosSessao, rep.totalPatrimonio);
  } else {
    // dadosSessao vazio ou null: monta um mínimo para navegar ao formulário
    console.warn("[restaurarSessao] dadosSessao vazio — criando sessão mínima a partir dos metadados do card.");
    sessionStorage.setItem("total_patrimonio", rep.totalPatrimonio || 0);
    if (rep.nomeCliente) {
      sessionStorage.setItem("familia", JSON.stringify({ nome: rep.nomeCliente }));
    }
    if (rep.nomeAssessor) {
      sessionStorage.setItem("nome_assessor", rep.nomeAssessor);
    }
  }

  // Sempre define o ID correto e marca como simulação ativa por último
  sessionStorage.setItem("current_report_id", id);
  if (rep.userId) {
    sessionStorage.setItem("current_report_owner_id", rep.userId);
    if (currentDashboardUserId && String(rep.userId) !== String(currentDashboardUserId)) {
      sessionStorage.setItem("modo_auditoria_master", "true");
      sessionStorage.setItem("auditoria_assessor_nome", rep.nomeAssessor || "Assessor");
    }
  }
  if (rep.nomeAssessor && !sessionStorage.getItem("nome_assessor")) {
    sessionStorage.setItem("nome_assessor", rep.nomeAssessor);
  }
  sessionStorage.setItem("simulacao_ativa", "true");

  return true;
}

window.normalizarSessao = normalizarSessao;

// Ação de Visualizar PDF
function visualizarPDF(id) {
  if (restaurarSessao(id)) {
    // Redireciona com um parâmetro para abrir o preview do PDF de forma imediata
    window.location.href = "tributario.html?preview=true";
  }
}

// Ação de Editar Simulação
function editarSimulacao(id) {
  if (restaurarSessao(id)) {
    window.location.href = "patrimonio.html";
  }
}

// Excluir relatório com confirmação customizada
async function excluirRelatorio(id) {
  const relatorios = obterRelatorios();
  const rep = relatorios.find(r => r.id === id);
  if (!rep) return;

  if (typeof window.confirmarAcaoCustom === "function") {
    window.confirmarAcaoCustom({
      titulo: "Excluir Simulação",
      mensagem: `Tem certeza que deseja excluir permanentemente a simulação do cliente "${rep.nomeCliente}"?`,
      textoConfirmar: "Sim, Excluir",
      onConfirm: async () => {
        await dbExcluirRelatorio(id);
        await carregarDashboard();
      }
    });
  } else if (confirm(`Tem certeza que deseja excluir a simulação do cliente ${rep.nomeCliente}?`)) {
    await dbExcluirRelatorio(id);
    await carregarDashboard();
  }
}

// ─── FERRAMENTAS LGPD (Portabilidade & Direitos do Titular — Art. 18) ────────

async function exportarDadosUsuarioLGPD() {
  try {
    if (typeof window.PaceUI?.mostrarToast === "function") {
      window.PaceUI.mostrarToast("Gerando exportação de dados em JSON...", "info");
    }

    const payload = await dbExportarDadosCompletos();
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(payload, null, 2));
    const downloadAnchor = document.createElement("a");
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `meus_dados_pace_wealth_${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();

    if (typeof window.PaceUI?.mostrarToast === "function") {
      window.PaceUI.mostrarToast("Dados exportados com sucesso!", "sucesso");
    }
  } catch (err) {
    console.error("[exportarDadosUsuarioLGPD] Erro:", err);
    alert("Não foi possível gerar a exportação no momento.");
  }
}

function abrirModalPrivacidadeLGPD() {
  if (typeof window.confirmarAcaoCustom === "function") {
    window.confirmarAcaoCustom({
      titulo: "Privacidade e Proteção de Dados (LGPD)",
      mensagem: "O Ritmo Wealth Pro adota governança em conformidade com a Lei 13.709/2018 (LGPD). Todos os relatórios contam com Row Level Security (RLS) e isolamento por usuário. Para dúvidas ou solicitações ao Encarregado (DPO), contate: compliance@pacecapital.com.br.",
      textoConfirmar: "Ver Termos de Uso",
      textoCancelar: "Fechar",
      tipo: "info",
      onConfirm: () => {
        window.open("termos_privacidade.html", "_blank");
      }
    });
  } else {
    window.open("termos_privacidade.html", "_blank");
  }
}

// ─── CONTROLADOR DO WIDGET FLUTUANTE DE PRIVACIDADE & LGPD ───────────────────

function initFloatingPrivacyWidget() {
  const trigger = document.getElementById("btn_trigger_privacy");
  const menu = document.getElementById("floating_privacy_menu");
  const closeBtn = document.getElementById("btn_close_privacy_menu");
  const wrapper = document.getElementById("floating_privacy_wrapper");
  const resumoBtn = document.getElementById("btn_floating_resumo");
  const termsBtn = document.getElementById("btn_floating_terms");

  if (!trigger || !menu) return;

  function toggleMenu(forceState) {
    const shouldOpen = typeof forceState === "boolean" ? forceState : !menu.classList.contains("is-open");
    if (shouldOpen) {
      menu.classList.add("is-open");
      trigger.classList.add("is-active");
      trigger.setAttribute("aria-expanded", "true");
      menu.setAttribute("aria-hidden", "false");
      if (window.lucide) window.lucide.createIcons();
    } else {
      menu.classList.remove("is-open");
      trigger.classList.remove("is-active");
      trigger.setAttribute("aria-expanded", "false");
      menu.setAttribute("aria-hidden", "true");
    }
  }

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu();
  });

  closeBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMenu(false);
  });

  // Fechar ao clicar fora
  document.addEventListener("click", (e) => {
    if (wrapper && !wrapper.contains(e.target)) {
      toggleMenu(false);
    }
  });

  // Fechar com tecla Escape
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.classList.contains("is-open")) {
      toggleMenu(false);
      trigger.focus();
    }
  });

  // Fecha o menu após clicar em uma das ações
  resumoBtn?.addEventListener("click", () => toggleMenu(false));
  termsBtn?.addEventListener("click", () => toggleMenu(false));
}

// ─── RESUMO VISUAL / RELATÓRIO PDF (LGPD ART. 18) ───────────────────────────

async function abrirResumoVisualLGPD() {
  try {
    if (typeof window.PaceUI?.mostrarToast === "function") {
      window.PaceUI.mostrarToast("Carregando relatório visual dos seus dados...", "info");
    }

    const payload = await dbExportarDadosCompletos();
    const titular = payload.titular || {};
    const relatorios = payload.relatorios || [];

    // Formatação de totais
    let totalPatrimonioGlobal = 0;
    let totalPrejuizoGlobal = 0;

    relatorios.forEach(r => {
      totalPatrimonioGlobal += Number(r.totalPatrimonio) || 0;
      totalPrejuizoGlobal += Number(r.prejuizoTributario) || Number(r.prejuizoMedio) || 0;
    });

    const prejuizoMedio = relatorios.length > 0 ? (totalPrejuizoGlobal / relatorios.length) : 0;

    const formatarMoeda = (v) => "R$ " + Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const formatarData = (d) => d ? new Date(d).toLocaleDateString("pt-BR") : "—";

    // Preenche campos do modal
    const dataEmissaoEl = document.getElementById("lgpd_doc_emissao");
    const protocoloEl = document.getElementById("lgpd_doc_protocolo");
    const emailEl = document.getElementById("lgpd_titular_email");
    const idEl = document.getElementById("lgpd_titular_id");
    const roleEl = document.getElementById("lgpd_titular_role");
    const totalRelatoriosEl = document.getElementById("lgpd_total_relatorios");
    const totalPatrimonioEl = document.getElementById("lgpd_total_patrimonio");
    const totalPrejuizoEl = document.getElementById("lgpd_total_prejuizo");
    const tableBodyEl = document.getElementById("lgpd_table_body");

    const agora = new Date();
    if (dataEmissaoEl) dataEmissaoEl.textContent = agora.toLocaleDateString("pt-BR") + " às " + agora.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    if (protocoloEl) protocoloEl.textContent = `LGPD-${agora.getFullYear()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    if (emailEl) emailEl.textContent = titular.email || "E-mail não informado";
    if (idEl) idEl.textContent = titular.user_id || "Não identificado";
    if (roleEl) roleEl.textContent = titular.role === "master" ? "Administrador Master" : "Assessor / Planejador";

    if (totalRelatoriosEl) totalRelatoriosEl.textContent = String(relatorios.length);
    if (totalPatrimonioEl) totalPatrimonioEl.textContent = formatarMoeda(totalPatrimonioGlobal);
    if (totalPrejuizoEl) totalPrejuizoEl.textContent = formatarMoeda(prejuizoMedio);

    // Tabela de registros
    if (tableBodyEl) {
      if (relatorios.length === 0) {
        tableBodyEl.innerHTML = `
          <tr>
            <td colspan="5" style="text-align: center; color: #64748b; padding: 24px;">
              Nenhum planejamento registrado na sua conta até o momento.
            </td>
          </tr>
        `;
      } else {
        const safe = (s) => (typeof window.escapeHTML === "function" ? window.escapeHTML(s) : String(s || "").replace(/[&<>"']/g, ""));
        let rowsHtml = "";
        relatorios.forEach(rep => {
          const nomeCliente = safe(rep.nomeCliente || "Cliente Não Identificado");
          const regimeBens = safe(rep.regimeBens || rep.dadosSessao?.familia?.regime || "—");
          const pat = formatarMoeda(rep.totalPatrimonio || 0);
          const prej = formatarMoeda(rep.prejuizoTributario || rep.prejuizoMedio || 0);
          const dataCriacao = formatarData(rep.dataCriacao || rep.dataReuniao);

          rowsHtml += `
            <tr>
              <td><strong>${nomeCliente}</strong></td>
              <td>${regimeBens}</td>
              <td style="font-weight: 600; color: #0a1b37;">${pat}</td>
              <td style="font-weight: 600; color: #0a1b37;">${prej}</td>
              <td>${dataCriacao}</td>
            </tr>
          `;
        });
        tableBodyEl.innerHTML = rowsHtml;
      }
    }

    // Exibe o modal
    const modal = document.getElementById("modal_resumo_lgpd");
    if (modal) {
      modal.classList.remove("hidden");
    }

    if (window.lucide) {
      window.lucide.createIcons();
    }
  } catch (err) {
    console.error("[abrirResumoVisualLGPD] Erro ao carregar resumo LGPD:", err);
    alert("Não foi possível carregar o resumo visual dos dados no momento.");
  }
}

function fecharResumoVisualLGPD() {
  const modal = document.getElementById("modal_resumo_lgpd");
  if (modal) {
    modal.classList.add("hidden");
  }
}

function imprimirResumoLGPD() {
  document.body.classList.add("imprimindo-lgpd");
  window.print();
  setTimeout(() => {
    document.body.classList.remove("imprimindo-lgpd");
  }, 800);
}

// Fechar com tecla ESC quando o modal de resumo estiver aberto
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const modal = document.getElementById("modal_resumo_lgpd");
    if (modal && !modal.classList.contains("hidden")) {
      fecharResumoVisualLGPD();
    }
  }
});

// Fechar ao clicar no overlay escuro fora do container + listeners seguros sem handlers inline
document.addEventListener("DOMContentLoaded", () => {
  const modal = document.getElementById("modal_resumo_lgpd");
  if (modal) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        fecharResumoVisualLGPD();
      }
    });
  }

  document.getElementById("btn_floating_resumo")?.addEventListener("click", () => abrirResumoVisualLGPD());
  document.getElementById("btn_floating_terms")?.addEventListener("click", () => abrirModalPrivacidadeLGPD());
  document.getElementById("btn_imprimir_lgpd")?.addEventListener("click", () => imprimirResumoLGPD());
  document.getElementById("btn_fechar_resumo_lgpd")?.addEventListener("click", () => fecharResumoVisualLGPD());

  document.addEventListener("click", (e) => {
    const btn = e.target && e.target.closest ? e.target.closest("[data-report-action]") : null;
    if (!btn) return;
    const action = btn.getAttribute("data-report-action");
    const relId = btn.getAttribute("data-relatorio-id");
    if (!relId) return;
    if (action === "excluir") excluirRelatorio(relId);
    else if (action === "editar") editarSimulacao(relId);
    else if (action === "pdf") visualizarPDF(relId);
  });
});

window.initFloatingPrivacyWidget = initFloatingPrivacyWidget;
window.abrirResumoVisualLGPD = abrirResumoVisualLGPD;
window.fecharResumoVisualLGPD = fecharResumoVisualLGPD;
window.imprimirResumoLGPD = imprimirResumoLGPD;



