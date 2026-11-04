-- =====================================================================
-- tintin. — migração: histórico de edições (audit log)
-- =====================================================================
-- Registro simples, só de leitura pro usuário, de ações que mudam dinheiro
-- no app (criar/editar/excluir previsão e lançamento, mudar saldo inicial).
-- Guarda uma descrição já pronta em texto (não um diff estruturado) — o
-- objetivo é dar visibilidade de "o que aconteceu e quando", não reconstruir
-- o estado anterior automaticamente.
--
-- Como rodar: Supabase Dashboard → SQL Editor → cole este arquivo → Run.
-- Rode isso DEPOIS de já ter rodado schema.sql uma vez.
-- =====================================================================

create table public.audit_log (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  description text not null,
  created_at timestamptz not null default now()
);

alter table public.audit_log enable row level security;

create policy "usuário só mexe no próprio histórico"
  on public.audit_log for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index idx_audit_log_user_created on public.audit_log(user_id, created_at desc);

grant select, insert, update, delete on public.audit_log to authenticated;
