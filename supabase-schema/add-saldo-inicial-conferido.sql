-- =====================================================================
-- tintin. — migração: saldo inicial conferido com o banco
-- =====================================================================
-- O saldo inicial do Mapa deixa de ser só uma cópia da previsão de gastos.
-- Quando o mês começa, o app pede (num card obrigatório) o saldo real da
-- conta e grava aqui com source = 'banco', junto com:
--   confirmed_at = quando a pessoa conferiu
--   bank_value   = o valor que ela digitou (saldo da conta naquele momento);
--                  o `value` é o saldo inicial do dia 1 calculado a partir
--                  dele (bank_value + saídas já lançadas − entradas já lançadas)
--
-- Como rodar: Supabase Dashboard → SQL Editor → cole este arquivo → Run.
-- Já inclui o que add-saldo-inicial-source.sql fazia (coluna `source`), então
-- funciona rodando só este arquivo. Pode rodar mais de uma vez.
-- =====================================================================

-- coluna source (de add-saldo-inicial-source.sql) — linhas que já existem
-- ficam como 'manual' (são ajustes feitos à mão no Mapa)
alter table public.saldo_inicial_overrides
  add column if not exists source text not null default 'manual';

alter table public.saldo_inicial_overrides
  drop constraint if exists saldo_inicial_overrides_source_check;

alter table public.saldo_inicial_overrides
  add constraint saldo_inicial_overrides_source_check
  check (source in ('manual', 'auto', 'banco'));

alter table public.saldo_inicial_overrides
  add column if not exists confirmed_at timestamptz,
  add column if not exists bank_value numeric(12,2);
