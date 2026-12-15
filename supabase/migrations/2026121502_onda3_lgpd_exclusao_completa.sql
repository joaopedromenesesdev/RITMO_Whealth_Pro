-- =============================================================================
-- MIGRACAO ONDA 3: EXPANSAO SEGURA DA RPC LGPD solicitar_exclusao_meus_dados()
-- Projeto Supabase: dogyopoylekiqsahadlc (Ritmo Wealth Pro - Pace Capital)
-- Data: 2026-12-15
-- Idempotente: Executavel com seguranca multiplas vezes
--
-- OBJETIVOS (LGPD ART. 18 + PRESERVACAO FISCAL/CONTABIL E INTEGRIDADE DE AUDITORIA):
-- 1. Expurgar 100% dos relatorios patrimoniais do titular em public.relatorios.
-- 2. Anonimizar PII em public.vendas (nome_cliente, nome_assessor, observacao,
--    relatorio_id) preservando trilha fiscal/contabil (produto, valor_venda,
--    comissionamento, valor_comissao, data_venda).
-- 3. Anonimizar PII em public.suporte_chamados (assessor_nome, assessor_email,
--    assunto, mensagem, print_imagem).
-- 4. Anonimizar PII em public.profiles (full_name, ultimo_acesso) preservando
--    integridade referencial de public.audit_logs e sem alterar public.master_admins.
-- 5. Registrar trilha imutavel 'EXCLUSAO_CONTA_LGPD' em public.audit_logs.
-- =============================================================================

create or replace function public.solicitar_exclusao_meus_dados()
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_relatorios_removidos integer := 0;
  v_vendas_anonimizadas integer := 0;
  v_chamados_anonimizados integer := 0;
  v_perfil_anonimizado integer := 0;
begin
  if v_user_id is null then
    return json_build_object('success', false, 'message', 'Usuario nao autenticado.');
  end if;

  -- 1. Anonimiza PII em public.vendas preservando integridade fiscal/contabil (valores e comissoes)
  if to_regclass('public.vendas') is not null then
    update public.vendas
    set nome_cliente = 'Titular Anonimizado LGPD',
        nome_assessor = 'Assessor Removido LGPD',
        observacao = null,
        relatorio_id = null,
        updated_at = now()
    where user_id = v_user_id;
    get diagnostics v_vendas_anonimizadas = row_count;
  end if;

  -- 2. Expurga integralmente relatorios patrimoniais do titular
  if to_regclass('public.relatorios') is not null then
    delete from public.relatorios
    where user_id = v_user_id;
    get diagnostics v_relatorios_removidos = row_count;
  end if;

  -- 3. Anonimiza PII e anexos em public.suporte_chamados
  if to_regclass('public.suporte_chamados') is not null then
    update public.suporte_chamados
    set assessor_nome = 'Titular Removido LGPD',
        assessor_email = 'anonimizado@lgpd.local',
        assunto = '[ANONIMIZADO LGPD]',
        mensagem = '[CONTEUDO REMOVIDO POR SOLICITACAO LGPD]',
        print_imagem = null
    where user_id = v_user_id;
    get diagnostics v_chamados_anonimizados = row_count;
  end if;

  -- 4. Anonimiza dados pessoais de perfil sem alterar master_admins nem quebrar FKs de auditoria
  if to_regclass('public.profiles') is not null then
    update public.profiles
    set full_name = 'Usuario Removido LGPD',
        ultimo_acesso = null,
        updated_at = now()
    where id = v_user_id;
    get diagnostics v_perfil_anonimizado = row_count;
  end if;

  -- 5. Preserva trilha imutavel de compliance em public.audit_logs
  if to_regclass('public.audit_logs') is not null then
    insert into public.audit_logs (user_id, acao, detalhes)
    values (
      v_user_id,
      'EXCLUSAO_CONTA_LGPD',
      jsonb_build_object(
        'relatorios_expurgados', v_relatorios_removidos,
        'vendas_anonimizadas', v_vendas_anonimizadas,
        'chamados_anonimizados', v_chamados_anonimizados,
        'perfil_anonimizado', v_perfil_anonimizado > 0,
        'preservacao_fiscal_vendas', true,
        'data', now()
      )
    );
  end if;

  return json_build_object(
    'success', true,
    'message', 'Dados pessoais expurgados e registros fiscais anonimizados com sucesso em conformidade com a LGPD.',
    'relatorios_removidos', v_relatorios_removidos,
    'vendas_anonimizadas', v_vendas_anonimizadas,
    'chamados_anonimizados', v_chamados_anonimizados,
    'perfil_anonimizado', v_perfil_anonimizado > 0
  );
end;
$$;

revoke all on function public.solicitar_exclusao_meus_dados() from public, anon;
grant execute on function public.solicitar_exclusao_meus_dados() to authenticated;

notify pgrst, 'reload schema';
