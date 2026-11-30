-- =====================================================================
-- tintin. — migração: provisões (caixinhas pra gastos grandes previstos)
-- =====================================================================
-- Pra cada gasto grande que já se sabe que vai vir (Páscoa, IPVA, Natal,
-- casamento...), a pessoa separa um pouco por mês até a data, numa
-- caixinha fora do investimento. Quando o gasto chega, o dinheiro já está
-- lá — sem mexer na previsão do mês nem no dinheiro do mês anterior.
--
-- provisions:          a caixinha em si (nome, valor total, mês do gasto,
--                      mês em que começa a guardar).
-- provision_movements: o que entrou/saiu da caixinha.
--   kind 'parcela' = parcela mensal guardada (uma por mês, o "check")
--   kind 'avulso'  = valor extra de uma vez (ex: 13º, férias, comissão)
--   kind 'uso'     = dinheiro tirado da caixinha quando o gasto chegou
--   `month` é o mês cuja sobra pagou aquele valor — é dele que a parcela
--   sai na conta de "economia do mês" (o que sobra pro investimento).
--
-- As parcelas AINDA NÃO guardadas não são gravadas: o app calcula na hora
-- (falta guardar ÷ meses restantes), então guardar um valor avulso já
-- redistribui as parcelas seguintes sozinho.
--
-- Como rodar: Supabase Dashboard → SQL Editor → cole este arquivo → Run.
-- Rode isso DEPOIS de já ter rodado schema.sql uma vez.
-- =====================================================================

create table public.provisions (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  target_amount numeric(12,2) not null check (target_amount > 0),
  start_month text not null check (start_month ~ '^\d{4}-\d{2}$'),
  due_month text not null check (due_month ~ '^\d{4}-\d{2}$'),
  created_at timestamptz not null default now(),
  check (due_month >= start_month)
);

alter table public.provisions enable row level security;

create policy "usuário só mexe nas próprias provisões"
  on public.provisions for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index idx_provisions_user on public.provisions(user_id);

create table public.provision_movements (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provision_id uuid not null references public.provisions(id) on delete cascade,
  kind text not null check (kind in ('parcela','avulso','uso')),
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  amount numeric(12,2) not null check (amount > 0),
  description text,
  created_at timestamptz not null default now()
);

alter table public.provision_movements enable row level security;

create policy "usuário só mexe nas próprias movimentações de provisão"
  on public.provision_movements for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index idx_provision_movements_user on public.provision_movements(user_id);
create index idx_provision_movements_provision on public.provision_movements(provision_id);

grant select, insert, update, delete on public.provisions to authenticated;
grant select, insert, update, delete on public.provision_movements to authenticated;

-- ---------------------------------------------------------------------
-- LIBERAÇÃO POR CONTA (fase de teste)
-- A aba de provisões só aparece pras contas com provisoes_enabled = true.
-- Todo mundo começa desligado; o app não muda nada pras outras contas.
-- ---------------------------------------------------------------------
alter table public.profiles add column if not exists provisoes_enabled boolean not null default false;

-- Pra liberar uma conta, troque o e-mail e rode só esta linha:
--   update public.profiles set provisoes_enabled = true where email = 'email-da-conta@exemplo.com';
-- Pra liberar pra todo mundo depois do teste:
--   update public.profiles set provisoes_enabled = true;
--   alter table public.profiles alter column provisoes_enabled set default true;
