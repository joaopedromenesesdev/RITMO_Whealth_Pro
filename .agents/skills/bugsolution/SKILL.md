---
name: bugsolution
description: >-
  Fluxo otimizado de triagem, diagnostico de causa raiz e correcao segura de
  bugs ou falhas no Whealth Planner Pro acionado via /bugsolution (ou
  /BugSolution), especialmente a partir de prints e prompts curtos enviados pelo
  app do Antigravity no celular. Integra o Protocolo Brownfield (9 fases) com
  preview visual em imagem (image-generator) antes de editar quando houver
  mudanca de UI, autonomia controlada de ate 3 arquivos para bugs tecnicos,
  testes obrigatorios e auditoria F12.
---

# 🛠️ Skill `/bugsolution` — Resolução Remota de Bugs (Print + Prompt)

Use esta skill sempre que o usuário invocar `/bugsolution` (ou `/BugSolution`) ou enviar um print/relato de bug ou falha no **Whealth Planner Pro** pelo celular ou desktop.

> **Princípio Central:** Investigar a causa raiz antes de editar, aplicar o menor patch seguro possível, validar com testes reais + F12 e responder de forma curta e escaneável para tela de celular.

---

## 1. Triagem da Entrada (Print + Prompt Curto)

1. **Inspeção visual do print (quando anexado):**
   - Identifique a tela/página afetada (`login.html`, `index.html`, `patrimonio.html`, `familiar.html`, `evolucao.html`, `tributario.html`, `nova_simulacao.html`, etc.).
   - Extraia textos visíveis, mensagens de erro/toast, valores numéricos incorretos, elementos quebrados, desalinhamentos ou estados travados.
2. **Qualidade da evidência:**
   - Se o print estiver ilegível ou faltarem dados essenciais para localizar o fluxo (ex.: print cortado sem indicação de tela nem descrição), faça **no máximo 1 pergunta objetiva** antes de sair alterando código.

---

## 2. Execução Integrada ao Protocolo Brownfield (Fases 1 a 9)

Todas as 9 fases do [AGENTS.md](../../AGENTS.md) continuam obrigatórias, apresentadas em formato compacto no relatório final:

### Fases 1 e 2 — Project Auditor & Current State Analyst
- Carregue `systematic-debugging` (`.agents/skills/systematic-debugging/SKILL.md`).
- **Lei de Ferro:** **nunca** proponha ou aplique remendos sem provar a **causa raiz**.
- Mapeie os arquivos envolvidos, rastreie o fluxo do dado/evento até a origem e verifique commits recentes (`git log -n 5 --oneline`) para detectar regressões.
- Se houver suspeita de erro de API/banco/RLS, realize apenas leitura diagnóstica (F12 local ou consulta `read-only` via Supabase), sem alterar produção.

### Fases 3 e 4 — Architect Review & Security Review
- Carregue `client-security-gate` (`.agents/skills/client-security-gate/SKILL.md`) sempre que o bug tocar frontend (`.html`, `.css`, `.js`), Auth ou banco.
- Avalie impacto em módulos vizinhos, compatibilidade com CSP (`_headers` sem `unsafe-inline`), proteção anti-XSS (zero `innerHTML` inseguro, zero handlers inline `on*=`) e zero segredos no cliente.
- Conte com exatidão **quantos e quais arquivos** serão modificados.

### Fase 5 — Migration Planner, Preview Visual de UI & Gate de Autonomia (`/bugsolution`)
Aplique rigorosamente as regras de autonomia e validação visual definidas pelo usuário:

| Tipo / Condição da Tarefa | Ação Obrigatória |
| :--- | :--- |
| **Mudança ou melhoria visual de UI** (ex.: redesenho de card, layout, popup, navbar, espaçamento, elemento visual novo/alterado a partir de print) | **NÃO editar código ainda.** Invocar o subagente **`image-generator`** para gerar uma **imagem mockup** mostrando como a tela ficará (respeitando o print enviado, o dispositivo alvo — mobile/tablet/desktop — e a identidade visual do **Ritmo Wealth Pro**: `#0a1b37`, `#16386b`, `#f1f5f9`, cards brancos limpos). Garantir a imagem no diretório de artefatos da conversa, exibi-la em um artefato visual (`ui_preview.md` com `UserFacing: true, RequestFeedback: true` contendo `![Preview da UI](/caminho/absoluto)` + resumo curto da mudança) e **PARAR obrigatoriamente** aguardando aprovação (`"aprovo"` ou **Proceed**) antes de ir para a Fase 6. |
| **Bug técnico puro** (backend, cálculo, lógica JS, API, falha funcional **sem** mudança visual de UI) em **até 3 arquivos** **E NÃO** envolve SQL/migrations, Auth, RLS ou regras de segurança | **Não precisa gerar imagem.** **Executar direto** (avançar para a Fase 6 sem interromper o usuário). |
| **Mais de 3 arquivos** **OU** envolve **SQL/migrations, Auth, RLS ou regras de segurança** | **PARAR obrigatoriamente** e pedir aprovação explícita (`"aprovo"`) enviando um resumo curto para celular: causa raiz, lista de arquivos e plano exato (incluindo a imagem mockup caso envolva mudança visual de UI). |

### Fase 6 — Development (Correção Cirúrgica)
- Carregue `clean-code` (`.agents/skills/clean-code/SKILL.md`).
- Aplique a menor alteração segura que corrige a **causa raiz** (sem refatorações oportunistas fora do escopo).
- Sempre que o bug envolver cálculo, regra de negócio, sanitização, resiliência ou contrato, adicione ou amplie um teste de regressão em `tests/tributario_engine.test.js` para impedir reincidência.

### Fase 7 — QA Regression (Gate Bloqueante)
- Execute obrigatoriamente:
  ```powershell
  node tests/tributario_engine.test.js
  ```
- **Critério de aprovação:** **100% da suíte aprovada com `Falhas: 0`** (incluindo validação sintática `vm.Script` e `Secret Scanner`).
- Se houver qualquer falha, retorne à Fase 6 e corrija antes de prosseguir.

### Fase 8 — Security Auditor & Browser Audit (F12)
- Em qualquer alteração de `.html`, `.css` ou `.js` de interface, inspecione a tela afetada localmente via **`chrome-devtools`** (subindo servidor local se necessário, ex.: porta `5501`):
  - Confirmar **zero `console.error`**, zero exceções não tratadas e zero violações de CSP.
  - Confirmar **ausência de falhas inesperadas de rede** (`400`, `401`, `403`, `500`).
  - Validar visualmente que o comportamento reportado no print foi resolvido.
- Verifique `git status -sb` e `git diff --stat` para confirmar que apenas os arquivos do escopo foram tocados e que nenhum arquivo temporário ou segredo entrou no workspace.

### Fase 9 — Release (Entrega Curta para Celular & Trava de Push)
- **Trava absoluta de publicação:** **nunca** execute `git push` sem autorização explícita do usuário na conversa atual, e **nunca** use `--no-verify` em commits.
- Entregue o boletim final em formato **curto e legível no celular** contendo:
  1. **Resumo das 9 Fases** (checklist compacto de 1 linha por fase).
  2. **Causa raiz** (1–2 linhas objetivas).
  3. **O que mudou** (lista de arquivos com link clicável e descrição curta).
  4. **Validação** (`tributario_engine.test.js`: `X/X PASS, 0 falhas` + resultado do F12 no `chrome-devtools`).
  5. **Próximo passo:** perguntar objetivamente se deseja prosseguir com `/release` (commit + `git push origin main`).

---

## 3. Trava Anti-Loop (Escalonamento Seguro)

- Se **2 tentativas** não eliminarem o bug na causa raiz, ou se cada ajuste revelar acoplamento/erro em outro ponto, **pare imediatamente**.
- Não tente um 3º remendo às cegas: reporte ao usuário o que foi descartado, a evidência coletada e proponha a decisão arquitetural ou peça contexto adicional (ex.: passo exato, usuário/cenário ou print do console).
