---
name: feature
description: >-
  Fluxo estruturado para implementacao, alteracao ou remocao de funcionalidades
  no Whealth Planner Pro acionado via /feature, especialmente a partir de audios
  ou ditados enviados pelo app do Antigravity no celular. Sempre resume o que
  entendeu do audio, gera imagem mockup de preview visual (image-generator)
  quando houver mudanca de UI, gera o plano de implementacao estruturado no
  estilo /plan (implementation_plan.md) e aguarda aprovacao explicita antes de
  editar qualquer arquivo.
---

# ✨ Skill `/feature` — Novas Funcionalidades & Ajustes via Áudio + Plano

Use esta skill sempre que o usuário invocar `/feature` ou solicitar a criação, alteração ou remoção de funcionalidades/elementos no **Whealth Planner Pro** (ex.: alterar relatório, adicionar botão, remover bloco, ajustar fluxo), especialmente via áudio ou ditado no app do Antigravity.

> **Regra Inegociável (Opção B — Zero Surpresas):**
> **NUNCA** edite nenhum arquivo do repositório antes de:
> 1. Enviar no chat um **resumo curto do que você entendeu do áudio/pedido**;
> 2. **Quando houver mudança visual de UI:** gerar uma **imagem mockup de preview** (`image-generator`) mostrando como a tela ficará;
> 3. Gerar o **plano de implementação no estilo `/plan`** (artefato `implementation_plan.md` com a imagem embutida quando houver mudança de UI e pedido formal de aprovação); e
> 4. Receber a **aprovação explícita do usuário** (`"aprovo"` ou clique em **Proceed**), **mesmo que a alteração toque em apenas 1 arquivo**.

---

## ETAPA A — Entendimento do Áudio & Plano (`/plan`) [100% Somente Leitura]

Nesta etapa é **estritamente proibido** modificar arquivos do projeto ou executar comandos mutáveis.

### 1. Decodificação do Áudio / Ditado
- Se houver **arquivo de áudio anexado**, inspecione-o diretamente (`read_file`). Se vier como **texto ditado por voz**, considere possíveis trocas do corretor de voz e interprete pelo contexto real do **Whealth Planner Pro**.
- Separe mentalmente o pedido em:
  - **O que adicionar**
  - **O que alterar**
  - **O que remover**
  - **Onde acontece** (tela, seção, relatório ou módulo)

### 2. Auditoria Prévia — Fases 1 a 4 do Protocolo Brownfield (Somente Leitura)
- **Fase 1 (Project Auditor) & Fase 2 (Current State Analyst):** Localize e leia os arquivos exatos envolvidos (`*.html`, `script/*.js`, `style/*.css`, `tests/tributario_engine.test.js`, `supabase/`, etc.) para confirmar como o recurso funciona hoje.
- **Fase 3 (Architect Review):** Avalie a menor mudança limpa que entrega o pedido sem reescrever partes funcionais e mapeie riscos de regressão.
- **Fase 4 (Security Review):** Carregue `client-security-gate` (`.agents/skills/client-security-gate/SKILL.md`). Se envolver banco, RLS, Auth ou Edge Functions, carregue também `supabase` + `supabase-postgres-best-practices` + `database-security` em modo **somente leitura**. Confirme aderência à CSP (`_headers` sem `unsafe-inline`), anti-XSS (zero `innerHTML` inseguro, zero handlers inline `on*=`) e zero segredos no cliente.

### 3. Preview Visual de UI em Imagem (Quando Houver Mudança de Interface)
- Sempre que a feature ou ajuste alterar a aparência/layout da interface (UI), **antes** de finalizar o plano, invoque o subagente **`image-generator`** para criar uma **imagem mockup** mostrando como a tela ficará (fiel à identidade visual do **Ritmo Wealth Pro**: `#0a1b37`, `#16386b`, `#f1f5f9`, cards brancos limpos, e ao dispositivo alvo — celular, tablet ou desktop, usando eventual print enviado pelo usuário como referência).
- Garanta que o arquivo da imagem gerada esteja no diretório de artefatos da conversa (`<appDataDir>\brain\<conversation-id>`) para incorporá-lo diretamente no `implementation_plan.md` via `![Preview da UI](/caminho/absoluto/da/imagem.png)`.
- Se a feature for **puramente técnica/backend** (sem mudança visual em tela), dispense a geração de imagem.

### 4. Geração do Artefato de Plano (Estilo `/plan` — Fase 5)
Crie o artefato `implementation_plan.md` no diretório de artefatos da conversa usando `write_file` com `ArtifactMetadata`:
- `UserFacing: true`
- `RequestFeedback: true` *(habilita revisão e aprovação formal na interface do Antigravity)*
- `Summary`: resumo objetivo do escopo da feature e dos arquivos impactados.

O `implementation_plan.md` deve conter de forma direta e organizada:
1. **Objetivo da Feature** (tradução técnica fiel do áudio).
2. **Preview Visual (Mockup da UI)** *(quando houver mudança de interface, com a imagem gerada embutida)*.
3. **Resumo das Fases 1 a 5 do Protocolo Brownfield**.
4. **Arquivos Impactados** (cada arquivo com caminho clicável e o que será criado/alterado/removido).
5. **Análise de Segurança & Não Regressão** (`client-security-gate`, CSP, RLS/Auth se aplicável).
6. **Plano de Verificação** (novos testes em `tests/tributario_engine.test.js` + validação visual e F12 via `chrome-devtools`).
7. **Pontos de Dúvida / Decisões** (se algum detalhe do áudio ficou aberto ou ambíguo).

### 5. Mensagem no Chat (Resumo Curto do Áudio + Pausa Obrigatória)
Logo após criar `implementation_plan.md`, envie no chat uma mensagem **curta e fácil de ler no celular** contendo:
1. **O que entendi do seu áudio** (3 a 5 linhas objetivas em tópicos, para o usuário validar se o ditado não trocou nada).
2. **Link para o plano** (`implementation_plan.md`, indicando que o mockup visual já está embutido lá quando aplicável) destacando apenas eventuais dúvidas que precisem de confirmação.
3. **Pausa obrigatória (Gate Fase 5):** Pergunte se o entendimento, o visual (quando aplicável) e o plano estão corretos e aguarde **"aprovo"** (ou ajustes) antes de iniciar a Etapa B.

---

## ETAPA B — Implementação, Testes & Entrega [Somente Após Aprovação]

Execute esta etapa **apenas depois** da confirmação explícita do usuário sobre o entendimento e o plano.

### 5. Fase 6 — Development
- Carregue `clean-code` (`.agents/skills/clean-code/SKILL.md`).
- Implemente exatamente o que foi aprovado no plano, seguindo *Motivo ➔ Implementação ➔ Teste ➔ Revisão* com a menor mudança segura possível.
- Respeite estritamente: zero `innerHTML` não sanitizado, zero handlers inline (`onclick=`, `oninput=`), zero `<script>` inline (compatibilidade total com CSP `_headers`) e zero segredos no cliente.
- Sempre que a feature adicionar ou alterar regra de negócio, cálculo, sanitização ou contrato, crie/atualize casos de teste em `tests/tributario_engine.test.js`.

### 6. Fase 7 — QA Regression (Gate Bloqueante)
- Execute obrigatoriamente:
  ```powershell
  node tests/tributario_engine.test.js
  ```
- **Critério de aprovação:** **100% da suíte aprovada com `Falhas: 0`** (incluindo `vm.Script`, `Secret Scanner` e checagens de CSP/XSS).
- Se qualquer teste falhar, corrija na Fase 6 antes de prosseguir.

### 7. Fase 8 — Security Auditor & Browser Audit (F12)
- Para qualquer mudança em `.html`, `.css` ou `.js` de interface, valide localmente via **`chrome-devtools`** (subindo servidor local se necessário, ex.: porta `5501`):
  - Confirmar **zero `console.error`**, zero exceções não tratadas e zero violações de CSP.
  - Confirmar **ausência de respostas inesperadas de rede** (`400`, `401`, `403`, `500`).
  - Conferir visualmente a nova feature/ajuste no layout (e capturar screenshot de validação quando útil).
- Rode `git status -sb` e `git diff --stat` para garantir que apenas os arquivos aprovados no plano foram modificados.

### 8. Fase 9 — Release (Resumo Curto no Celular & Trava de Push)
- **Trava absoluta de publicação:** **nunca** execute `git push` nem `git commit --no-verify` sem autorização explícita do usuário na conversa atual.
- Entregue o boletim final enxuto para leitura no celular contendo:
  1. **Checklist compacto das 9 Fases** do Protocolo Brownfield.
  2. **O que foi implementado** (lista de arquivos clicáveis + resumo curto).
  3. **Validação** (`tributario_engine.test.js`: `X/X PASS, 0 falhas` + auditoria F12).
  4. **Próximo passo:** perguntar se pode seguir com `/release` (commit atômico + `git push origin main`).
