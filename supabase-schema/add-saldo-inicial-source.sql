-- =====================================================================
-- tintin. — migração: saldo inicial travado no início do mês
-- =====================================================================
-- Antes, o saldo inicial do Mapa era calculado ao vivo pela previsão de
-- gastos do mês — qualquer mudança na previsão no meio do mês mudava o
-- saldo inicial pra trás, e o mapa nunca mostrava o impacto.
--
-- Agora, quando o mês começa, o app grava o valor da previsão nesta mesma
-- tabela com source = 'auto' (travado). Valores digitados à mão no Mapa
-- ficam com source = 'manual' (comportamento de antes).
--
-- Como rodar: Supabase Dashboard → SQL Editor → cole este arquivo → Run.
-- Rode isso DEPOIS de já ter rodado schema.sql uma vez. As linhas que já
-- existem continuam como 'manual' (são ajustes que você fez à mão).
-- =====================================================================

alter table public.saldo_inicial_overrides
  add column if not exists source text not null default 'manual'
  check (source in ('manual', 'auto'));
