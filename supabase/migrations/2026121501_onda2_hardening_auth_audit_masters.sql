-- =============================================================================
-- MIGRACAO ONDA 2: HARDENING DE AUTH, CONVITES, AUDIT_LOGS E MASTER_ADMINS
-- Projeto Supabase: dogyopoylekiqsahadlc (Ritmo Wealth Pro - Pace Capital)
-- Data: 2026-12-15
-- Idempotente: Executavel com seguranca multiplas vezes no Supabase SQL Editor
--
-- OBJETIVOS (ZERO REGRESSAO E ZERO QUEBRA PARA MASTERS/RELATORIOS ATUAIS):
-- 1. Centralizar privilegios Master em public.master_admins + public.profiles.role,
--    removendo 100% dos UUIDs e e-mails hardcoded de is_master(), handle_new_user()
--    e obter_metricas_usabilidade_master().
-- 2. Blindar public.audit_logs contra Log Poisoning/Flood: revogar INSERT direto
--    de authenticated e expor RPC validada registrar_audit_log_cliente() com
--    allowlist estrita de acoes + rate limit atomico, preservando triggers DB.
-- 3. Endurecer convites: exigir usuario autenticado + correspondencia de e-mail
--    JWT em public.consumir_convite() e revogar acesso anon de validar_convite()
--    (validacao publica passa pela Edge Function aceitar-convite com rate limit).
-- 4. Adicionar indice composto em audit_logs(user_id, acao, created_at desc) para
--    consultas de rate limit fail-closed das Edge Functions e RPCs.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. TABELA DEDICADA public.master_admins (SEM E-MAILS OU UUIDS HARDCODED)
-- -----------------------------------------------------------------------------
create table if not exists public.master_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_master_admins_granted_by
  on public.master_admins (granted_by)
  where granted_by is not null;

alter table public.master_admins enable row level security;

-- Nenhum cliente web (anon ou authenticated) consulta ou escreve diretamente nesta tabela;
-- leitura ocorre exclusivamente dentro de funcoes SECURITY DEFINER controladas.
revoke all on table public.master_admins from public, anon, authenticated;

-- Backfill automatico e seguro: preserva TODOS os Masters atuais ja marcados em profiles
insert into public.master_admins (user_id)
select p.id
from public.profiles p
inner join auth.users u on u.id = p.id
where p.role = 'master'
on conflict (user_id) do nothing;

-- Garante sincronia bidirecional: todo usuario presente em master_admins tem role = 'master'
-- em public.profiles para que o frontend (que confia exclusivamente em profiles.role) nunca perca acesso.
update public.profiles p
set role = 'master',
    updated_at = now()
from public.master_admins ma
where p.id = ma.user_id
  and p.role is distinct from 'master';

-- -----------------------------------------------------------------------------
-- 2. public.is_master() — ZERO UUIDS E ZERO E-MAILS HARDCODED
-- -----------------------------------------------------------------------------
create or replace function public.is_master()
returns boolean
language sql
security definer
set search_path = public, pg_temp
stable
as $$
  select
    exists (
      select 1
      from public.master_admins ma
      where ma.user_id = (select auth.uid())
    )
    or exists (
      select 1
      from public.profiles p
      where p.id = (select auth.uid())
        and p.role = 'master'
    );
$$;

revoke all on function public.is_master() from public, anon;
grant execute on function public.is_master() to authenticated;

-- -----------------------------------------------------------------------------
-- 3. public.handle_new_user() — ZERO AUTO-PROMOCAO POR E-MAIL/METADATA
-- -----------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := 'assessor';
  v_raw_meta_name text := trim(coalesce(new.raw_user_meta_data->>'full_name', ''));
  v_email_alias text := split_part(coalesce(new.email, ''), '@', 1);
  v_nome_padrao text;
begin
  -- Role master somente se o usuario ja constar explicitamente em public.master_admins
  if exists (select 1 from public.master_admins ma where ma.user_id = new.id) then
    v_role := 'master';
  end if;

  if v_raw_meta_name <> '' and v_raw_meta_name <> '-' and lower(v_raw_meta_name) <> 'assessor' then
    v_nome_padrao := v_raw_meta_name;
  elsif trim(v_email_alias) <> '' then
    v_nome_padrao := initcap(replace(replace(replace(v_email_alias, '.', ' '), '_', ' '), '-', ' '));
  else
    v_nome_padrao := 'Assessor';
  end if;

  insert into public.profiles (id, email, full_name, role, ultimo_acesso)
  values (
    new.id,
    new.email,
    v_nome_padrao,
    v_role,
    new.last_sign_in_at
  )
  on conflict (id) do update set
    email = excluded.email,
    full_name = case
      when nullif(nullif(nullif(trim(public.profiles.full_name), ''), '-'), 'Assessor') is not null
        then public.profiles.full_name
      else excluded.full_name
    end,
    role = case
      when exists (select 1 from public.master_admins ma where ma.user_id = new.id)
        then 'master'
      else public.profiles.role
    end,
    updated_at = now();

  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. public.obter_metricas_usabilidade_master() — ZERO UUIDS HARDCODED
-- -----------------------------------------------------------------------------
create or replace function public.obter_metricas_usabilidade_master()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_res jsonb;
begin
  if (select auth.uid()) is null or public.is_master() is not true then
    raise exception 'Acesso negado: apenas usuarios Master autenticados podem consultar metricas de usabilidade.';
  end if;

  select jsonb_agg(
    jsonb_build_object(
      'id', coalesce(p.id, u.id),
      'email', coalesce(p.email, u.email),
      'full_name', coalesce(
        nullif(nullif(nullif(trim(p.full_name), ''), '-'), 'Assessor'),
        nullif(nullif(nullif(trim(u.raw_user_meta_data->>'full_name'), ''), '-'), 'Assessor'),
        initcap(replace(split_part(coalesce(p.email, u.email, ''), '@', 1), '.', ' ')),
        'Assessor'
      ),
      'role', case
        when exists (
          select 1 from public.master_admins ma where ma.user_id = coalesce(p.id, u.id)
        ) then 'master'
        else coalesce(p.role, 'assessor')
      end,
      'created_at', coalesce(p.created_at, u.created_at),
      'ultimo_acesso', coalesce(p.ultimo_acesso, u.last_sign_in_at, p.updated_at),
      'last_sign_in_at', u.last_sign_in_at,
      'email_confirmed_at', u.email_confirmed_at,
      'total_relatorios', coalesce(r_stats.total_relatorios, 0),
      'total_patrimonio', coalesce(r_stats.total_patrimonio, 0),
      'ultimo_relatorio_em', r_stats.ultimo_relatorio_em,
      'total_vendas', coalesce(v_stats.total_vendas, 0),
      'valor_total_vendas', coalesce(v_stats.valor_total_vendas, 0),
      'valor_total_comissao', coalesce(v_stats.valor_total_comissao, 0),
      'ultima_venda_em', v_stats.ultima_venda_em
    )
    order by coalesce(p.ultimo_acesso, u.last_sign_in_at, p.created_at, u.created_at) desc nulls last
  ) into v_res
  from auth.users u
  full outer join public.profiles p on p.id = u.id
  left join lateral (
    select
      count(r.id) as total_relatorios,
      coalesce(sum(r.total_patrimonio), 0) as total_patrimonio,
      max(r.data_criacao) as ultimo_relatorio_em
    from public.relatorios r
    where r.user_id = coalesce(p.id, u.id)
  ) r_stats on true
  left join lateral (
    select
      count(v.id) as total_vendas,
      coalesce(sum(v.valor_venda), 0) as valor_total_vendas,
      coalesce(sum(v.valor_comissao), 0) as valor_total_comissao,
      max(v.created_at) as ultima_venda_em
    from public.vendas v
    where v.user_id = coalesce(p.id, u.id)
  ) v_stats on true;

  return coalesce(v_res, '[]'::jsonb);
end;
$$;

revoke all on function public.obter_metricas_usabilidade_master() from public, anon;
grant execute on function public.obter_metricas_usabilidade_master() to authenticated;

-- -----------------------------------------------------------------------------
-- 5. BLINDAGEM DE public.audit_logs (ANTI LOG POISONING / FLOOD)
-- -----------------------------------------------------------------------------
create index if not exists idx_audit_logs_user_acao_created_at
  on public.audit_logs (user_id, acao, created_at desc);

-- Revoga INSERT direto da role authenticated (triggers DB e Edge Functions service_role seguem intactos)
revoke insert, update, delete, truncate, trigger, references, maintain
  on table public.audit_logs from public, anon, authenticated;
grant select on table public.audit_logs to authenticated;

drop policy if exists "Usuários podem registrar eventos de auditoria" on public.audit_logs;
drop policy if exists "Usuarios podem registrar eventos de auditoria" on public.audit_logs;

drop policy if exists "Usuários podem ver seus próprios logs ou master ver todos" on public.audit_logs;
create policy "Usuários podem ver seus próprios logs ou master ver todos"
  on public.audit_logs
  for select
  to authenticated
  using ((select auth.uid()) = user_id or public.is_master() is true);

-- RPC validada para registro de eventos legitimos originados no frontend
create or replace function public.registrar_audit_log_cliente(
  p_acao text,
  p_relatorio_id text default null,
  p_detalhes jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := (select auth.uid());
  v_acao text := upper(trim(coalesce(p_acao, '')));
  v_rel_id text := nullif(left(trim(coalesce(p_relatorio_id, '')), 120), '');
  v_detalhes jsonb := coalesce(p_detalhes, '{}'::jsonb);
  v_recentes integer := 0;
begin
  if v_uid is null then
    raise exception 'Usuario nao autenticado para registrar auditoria.' using errcode = '42501';
  end if;

  -- Allowlist estrita: impede forjar acoes de sistema (PARECER_IA_DISPATCH, EXCLUSAO_CONTA_LGPD, etc.)
  if v_acao not in (
    'EXPORTAR_PDF',
    'IMPRIMIR_RELATORIO',
    'VISUALIZAR_RELATORIO',
    'EXPORTAR_PORTABILIDADE_LGPD',
    'ABRIR_AUDITORIA_MASTER'
  ) then
    raise exception 'Acao de auditoria nao permitida pelo cliente.' using errcode = '22023';
  end if;

  if jsonb_typeof(v_detalhes) <> 'object' or pg_column_size(v_detalhes) > 8192 then
    raise exception 'Detalhes de auditoria invalidos ou excedem o limite permitido (8KB).' using errcode = '22023';
  end if;

  -- Rate limit atomico: maximo de 30 eventos de cliente a cada 5 minutos por usuario
  select count(*)
    into v_recentes
  from public.audit_logs
  where user_id = v_uid
    and acao in (
      'EXPORTAR_PDF',
      'IMPRIMIR_RELATORIO',
      'VISUALIZAR_RELATORIO',
      'EXPORTAR_PORTABILIDADE_LGPD',
      'ABRIR_AUDITORIA_MASTER'
    )
    and created_at >= (now() - interval '5 minutes');

  if v_recentes >= 30 then
    raise exception 'Limite temporario de eventos de auditoria atingido.' using errcode = 'P0001';
  end if;

  insert into public.audit_logs (user_id, relatorio_id, acao, detalhes)
  values (
    v_uid,
    v_rel_id,
    v_acao,
    v_detalhes || jsonb_build_object('origem', 'client_rpc')
  );

  return jsonb_build_object('success', true);
end;
$$;

revoke all on function public.registrar_audit_log_cliente(text, text, jsonb) from public, anon;
grant execute on function public.registrar_audit_log_cliente(text, text, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. ENDURECIMENTO DE CONVITES (consumir_convite + validar_convite)
-- -----------------------------------------------------------------------------
create or replace function public.consumir_convite(p_token text, p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := (select auth.uid());
  v_jwt_email text := lower(trim(coalesce(auth.jwt()->>'email', '')));
  v_param_email text := lower(trim(coalesce(p_email, '')));
  v_count int;
begin
  if v_uid is null or v_jwt_email = '' then
    return jsonb_build_object('success', false, 'message', 'Autenticacao obrigatoria para consumir convite.');
  end if;

  if v_param_email <> '' and v_param_email <> v_jwt_email then
    return jsonb_build_object('success', false, 'message', 'O e-mail informado nao corresponde a sessao autenticada.');
  end if;

  update public.invites
  set used = true,
      used_at = now(),
      used_by = v_jwt_email
  where id = trim(coalesce(p_token, ''))
    and used = false
    and (email_restrito is null or lower(trim(email_restrito)) = v_jwt_email)
    and now() <= coalesce(expires_at, created_at + interval '7 days');

  get diagnostics v_count = row_count;
  if v_count > 0 then
    return jsonb_build_object('success', true);
  end if;

  return jsonb_build_object(
    'success', false,
    'message', 'Convite invalido, expirado, ja utilizado ou nao destinado a este e-mail.'
  );
end;
$$;

revoke all on function public.consumir_convite(text, text) from public, anon;
grant execute on function public.consumir_convite(text, text) to authenticated;

-- Validacao publica de convites passa pela Edge Function aceitar-convite (com rate limit por IP hash);
-- revoga acesso anon direto da RPC SQL (se existir no ambiente) para prevenir enumeracao sem rate limit.
do $$
begin
  if to_regprocedure('public.validar_convite(text)') is not null then
    execute 'revoke all on function public.validar_convite(text) from public, anon';
    execute 'grant execute on function public.validar_convite(text) to authenticated';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 7. RECARREGAR SCHEMA CACHE DO POSTGREST & AUDITORIA DE MASTERS PRESERVADOS
-- -----------------------------------------------------------------------------
notify pgrst, 'reload schema';

select ma.user_id, p.email, p.full_name, p.role, ma.created_at
from public.master_admins ma
left join public.profiles p on p.id = ma.user_id
order by ma.created_at asc;
