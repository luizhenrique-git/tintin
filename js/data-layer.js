// =====================================================================
// tintin. — camada de dados (Supabase)
// =====================================================================
// Substitui o antigo par storageGet/storageSet (que gravava tudo em
// localStorage/window.storage como blobs JSON) por funções que
// conversam de verdade com as tabelas do schema.sql.
//
// Categorias existem em memória como um cache (`categoryCache`), pra
// evitar ficar traduzindo nome<->id o tempo todo com round-trips ao
// banco — é recarregado sempre que loadAllData() roda.
// =====================================================================

let categoryCache = { byName: {}, byId: {} }; // byName['despesa|Mercado'] = {id, name, type, color, ...}

function categoryKey(name, type){ return `${type}|${name}`; }

async function loadCategoryCache(){
  const { data, error } = await supabaseClient.from('categories').select('*');
  if(error) throw error;
  categoryCache = { byName: {}, byId: {} };
  (data||[]).forEach(c=>{
    categoryCache.byName[categoryKey(c.name, c.type)] = c;
    categoryCache.byId[c.id] = c;
  });
  return data || [];
}

function categoryNameById(id){
  const c = categoryCache.byId[id];
  return c ? c.name : 'Outros';
}
function categoryIdByName(name, type){
  const c = categoryCache.byName[categoryKey(name, type)];
  return c ? c.id : null;
}
// acha a categoria pela FLAG (is_investimento/is_rendimento), não pelo nome —
// assim, mesmo que não exista mais nenhuma categoria chamada literalmente
// "Investimento"/"Rendimento" (ex: conta antiga que perdeu essa categoria
// antes da proteção contra exclusão existir), o app ainda consegue achar
// a categoria certa.
function categoryNameByFlag(flag){
  const c = Object.values(categoryCache.byId).find(c => c[flag]);
  return c ? c.name : null;
}

// Categorias padrão criadas para todo usuário novo (sem histórico prévio)
const DEFAULT_CATEGORIES = [
  { name:'Moradia', type:'despesa' },
  { name:'Mercado', type:'despesa' },
  { name:'Despesa Pessoal', type:'despesa' },
  { name:'Lazer', type:'despesa' },
  { name:'Automóveis', type:'despesa' },
  { name:'Cartão de Crédito', type:'despesa' },
  { name:'Investimento', type:'despesa', is_investimento:true },
  { name:'Salário', type:'receita' },
  { name:'Rendimento', type:'receita', is_rendimento:true },
];

async function ensureDefaultCategoriesExist(){
  const existing = await loadCategoryCache();
  if(existing.length > 0) return; // usuário já tem categorias, não mexe
  const rows = DEFAULT_CATEGORIES.map(c => ({
    user_id: currentUser.id, name: c.name, type: c.type,
    is_investimento: !!c.is_investimento, is_rendimento: !!c.is_rendimento
  }));
  const { error } = await supabaseClient.from('categories').insert(rows);
  if(error) throw error;
  await loadCategoryCache();
}

// Auto-reparo: garante que sempre exista UMA categoria marcada is_investimento
// e UMA is_rendimento pra conta logada, recriando se tiver sido apagada (ex:
// contas antigas, de antes da proteção contra excluir essas categorias
// existir). Roda em TODO carregamento, não só pra conta nova — é rápido
// porque a essa altura o categoryCache já está quente (loadCategoryCache()
// já rodou dentro de ensureDefaultCategoriesExist(), chamada logo antes).
async function ensureOneSpecialCategory(flag, name, type){
  if(categoryNameByFlag(flag)) return false; // já existe uma com a flag, não mexe
  // contas antigas podem já ter uma categoria com esse NOME, só que sem a
  // flag marcada (criada antes dessas colunas existirem) — nesse caso é só
  // marcar a flag nela, nunca criar outra (o banco não deixa nome duplicado
  // pro mesmo usuário/tipo, e tentar inserir mesmo assim quebraria o login)
  const existing = categoryCache.byName[categoryKey(name, type)];
  if(existing){
    const { error } = await supabaseClient.from('categories').update({ [flag]: true }).eq('id', existing.id);
    if(error) throw error;
  } else {
    const { error } = await supabaseClient.from('categories')
      .insert({ user_id: currentUser.id, name, type, [flag]: true });
    if(error) throw error;
  }
  return true;
}
// Auto-reparo: garante que sempre exista UMA categoria marcada is_investimento
// e UMA is_rendimento pra conta logada — recriando (ou reaproveitando uma já
// existente com o mesmo nome) se a flag tiver se perdido. Roda em TODO
// carregamento, não só pra conta nova — é rápido porque a essa altura o
// categoryCache já está quente (loadCategoryCache() já rodou dentro de
// ensureDefaultCategoriesExist(), chamada logo antes).
async function ensureSpecialCategoriesExist(){
  const changedInvestimento = await ensureOneSpecialCategory('is_investimento', 'Investimento', 'despesa');
  const changedRendimento = await ensureOneSpecialCategory('is_rendimento', 'Rendimento', 'receita');
  if(changedInvestimento || changedRendimento) await loadCategoryCache();
}

// ---------------------------------------------------------------------
// CATEGORIAS
// ---------------------------------------------------------------------
async function dbListCategories(){
  await loadCategoryCache();
  const despesa = [], receita = [];
  Object.values(categoryCache.byId).forEach(c=>{
    (c.type==='despesa' ? despesa : receita).push(c.name);
  });
  return { despesa, receita };
}

async function dbCreateCategory(name, type){
  const { data, error } = await supabaseClient.from('categories')
    .insert({ user_id: currentUser.id, name, type })
    .select().single();
  if(error) throw error;
  categoryCache.byName[categoryKey(name,type)] = data;
  categoryCache.byId[data.id] = data;
  return data;
}

// Renomear categoria: como category_id é chave estrangeira, isso é só
// um UPDATE — nenhum lançamento ou item de previsão precisa ser tocado,
// eles já "seguem" o novo nome automaticamente por apontarem pro mesmo id.
async function dbRenameCategory(oldName, type, newName){
  const cat = categoryCache.byName[categoryKey(oldName, type)];
  if(!cat) throw new Error(`categoria "${oldName}" não encontrada`);
  const { error } = await supabaseClient.from('categories')
    .update({ name: newName })
    .eq('id', cat.id);
  if(error) throw error;
  await loadCategoryCache();
}

// Excluir categoria: reatribui lançamentos/previsões existentes para
// "Outros" antes de apagar (cria "Outros" se ainda não existir).
async function dbDeleteCategory(name, type){
  const cat = categoryCache.byName[categoryKey(name, type)];
  if(!cat) throw new Error(`categoria "${name}" não encontrada`);

  let outros = categoryCache.byName[categoryKey('Outros', type)];
  const { count } = await supabaseClient.from('transactions')
    .select('id', { count:'exact', head:true }).eq('category_id', cat.id);

  if((count||0) > 0){
    if(!outros) outros = await dbCreateCategory('Outros', type);
    await supabaseClient.from('transactions').update({ category_id: outros.id }).eq('category_id', cat.id);
    await supabaseClient.from('budget_items').update({ category_id: outros.id }).eq('category_id', cat.id);
  }

  const { error } = await supabaseClient.from('categories').delete().eq('id', cat.id);
  if(error) throw error;
  await loadCategoryCache();
}

// ---------------------------------------------------------------------
// TRANSAÇÕES (aba Realizado)
// ---------------------------------------------------------------------
async function dbListTransactions(){
  const { data, error } = await supabaseClient.from('transactions').select('*').order('date');
  if(error) throw error;
  return (data||[]).map(t => ({
    id: t.id,
    date: t.date,
    desc: t.description,
    category: categoryNameById(t.category_id),
    type: t.type,
    amount: Number(t.amount),
    tags: t.tags || [],
    recurringId: t.recurring_id || null,
  }));
}

async function dbCreateTransaction(tx){
  const categoryId = categoryIdByName(tx.category, tx.type);
  if(!categoryId) throw new Error(`categoria "${tx.category}" não existe`);
  const { data, error } = await supabaseClient.from('transactions').insert({
    user_id: currentUser.id,
    category_id: categoryId,
    date: tx.date,
    description: tx.desc,
    type: tx.type,
    amount: tx.amount,
    tags: tx.tags || [],
    recurring_id: tx.recurringId || null,
  }).select().single();
  if(error) throw error;
  return data.id;
}

// `fields` (opcional): lista dos campos do app que mudaram (ex: ['amount']).
// Quando informada, grava SÓ essas colunas — assim uma tela aberta há tempo
// (ex: o celular carregado antes de uma edição feita no PC) nunca regrava
// valores antigos em campos que ela não mexeu. Sem `fields`, grava tudo.
async function dbUpdateTransaction(id, tx, fields){
  const all = !fields;
  const has = f => all || fields.includes(f);
  const patch = {};
  if(has('category') || has('type')){
    const categoryId = categoryIdByName(tx.category, tx.type);
    if(!categoryId) throw new Error(`categoria "${tx.category}" não existe`);
    patch.category_id = categoryId;
  }
  if(has('date')) patch.date = tx.date;
  if(has('desc')) patch.description = tx.desc;
  if(has('type')) patch.type = tx.type;
  if(has('amount')) patch.amount = tx.amount;
  if(has('tags')) patch.tags = tx.tags || [];
  if(Object.keys(patch).length===0) return;
  const { error } = await supabaseClient.from('transactions').update(patch).eq('id', id);
  if(error) throw error;
}

async function dbDeleteTransaction(id){
  const { error } = await supabaseClient.from('transactions').delete().eq('id', id);
  if(error) throw error;
}

// ---------------------------------------------------------------------
// PREVISÃO (budget_items)
// ---------------------------------------------------------------------
async function dbListBudgetItems(){
  const { data, error } = await supabaseClient.from('budget_items').select('*');
  if(error) throw error;
  return (data||[]).map(b => ({
    id: b.id,
    category: categoryNameById(b.category_id),
    desc: b.description,
    amount: Number(b.amount),
    type: b.type,
    month: b.month,
    date: b.date,
    variable: b.is_variable,
    paid: b.is_paid,
    seriesId: b.series_id,
    seriesIndex: b.series_index,
    seriesTotal: b.series_total,
  }));
}

async function dbCreateBudgetItem(item){
  const categoryId = categoryIdByName(item.category, item.type);
  if(!categoryId) throw new Error(`categoria "${item.category}" não existe`);
  const { data, error } = await supabaseClient.from('budget_items').insert({
    user_id: currentUser.id, category_id: categoryId, description: item.desc,
    amount: item.amount, type: item.type, month: item.month, date: item.date || null,
    is_variable: !!item.variable, is_paid: !!item.paid,
    series_id: item.seriesId || null, series_index: item.seriesIndex || null, series_total: item.seriesTotal || null,
  }).select().single();
  if(error) throw error;
  return data.id;
}

// `fields` (opcional): mesma ideia do dbUpdateTransaction — grava só o que mudou.
async function dbUpdateBudgetItem(id, item, fields){
  const all = !fields;
  const has = f => all || fields.includes(f);
  const patch = {};
  if(has('category') || has('type')){
    const categoryId = categoryIdByName(item.category, item.type);
    if(!categoryId) throw new Error(`categoria "${item.category}" não existe`);
    patch.category_id = categoryId;
  }
  if(has('desc')) patch.description = item.desc;
  if(has('amount')) patch.amount = item.amount;
  if(has('type')) patch.type = item.type;
  if(has('month')) patch.month = item.month;
  if(has('date')) patch.date = item.date || null;
  if(has('variable')) patch.is_variable = !!item.variable;
  if(has('paid')) patch.is_paid = !!item.paid;
  if(Object.keys(patch).length===0) return;
  const { error } = await supabaseClient.from('budget_items').update(patch).eq('id', id);
  if(error) throw error;
}

async function dbDeleteBudgetItem(id){
  const { error } = await supabaseClient.from('budget_items').delete().eq('id', id);
  if(error) throw error;
}

async function dbDeleteBudgetItemSeries(seriesId){
  const { error } = await supabaseClient.from('budget_items').delete().eq('series_id', seriesId);
  if(error) throw error;
}

async function dbMarkBudgetItemPaid(id, transactionId){
  const { error } = await supabaseClient.from('budget_items')
    .update({ is_paid: true, paid_transaction_id: transactionId })
    .eq('id', id);
  if(error) throw error;
}

// ---------------------------------------------------------------------
// PERFIL (valor investido base)
// ---------------------------------------------------------------------
async function dbGetInvestedBase(){
  const { data, error } = await supabaseClient.from('profiles').select('invested_base').eq('id', currentUser.id).single();
  if(error) throw error;
  return Number(data.invested_base);
}
async function dbSetInvestedBase(value){
  const { error } = await supabaseClient.from('profiles').update({ invested_base: value }).eq('id', currentUser.id);
  if(error) throw error;
}
async function dbGetOnboardingStatus(){
  const { data, error } = await supabaseClient.from('profiles').select('onboarding_completed').eq('id', currentUser.id).single();
  if(error) throw error;
  return !!data.onboarding_completed;
}
async function dbCompleteOnboarding(){
  const { error } = await supabaseClient.from('profiles').update({ onboarding_completed: true }).eq('id', currentUser.id);
  if(error) throw error;
}

// ---------------------------------------------------------------------
// SALDO INICIAL (por mês)
// source 'manual' = digitado no Mapa; 'auto' = previsão travada quando o mês
// começou (ver lockSaldoInicialDosMesesIniciados() no app.js)
// ---------------------------------------------------------------------
async function dbListSaldoInicialOverrides(){
  const { data, error } = await supabaseClient.from('saldo_inicial_overrides').select('*');
  if(error) throw error;
  const values = {}, sources = {}, confirmations = {};
  (data||[]).forEach(r => {
    values[r.month] = Number(r.value);
    sources[r.month] = r.source || 'manual';
    if(r.source==='banco' && r.confirmed_at){
      confirmations[r.month] = { at: r.confirmed_at, bankValue: r.bank_value!=null ? Number(r.bank_value) : null };
    }
  });
  return { values, sources, confirmations };
}
async function dbSetSaldoInicialOverride(month, value, source='manual'){
  // ao gravar manual/auto, limpa os dados de conferência (o valor deixou de ser o conferido)
  const row = { user_id: currentUser.id, month, value, source, updated_at: new Date().toISOString(), confirmed_at: null, bank_value: null };
  let { error } = await supabaseClient.from('saldo_inicial_overrides').upsert(row, { onConflict: 'user_id,month' });
  if(error && /confirmed_at|bank_value/.test(error.message||'')){
    // migração add-saldo-inicial-conferido.sql ainda não rodada: grava sem as colunas novas
    delete row.confirmed_at; delete row.bank_value;
    ({ error } = await supabaseClient.from('saldo_inicial_overrides').upsert(row, { onConflict: 'user_id,month' }));
  }
  if(error) throw error;
}
// saldo inicial conferido com o banco (card do começo do mês / botão no Mapa).
// Se a migração add-saldo-inicial-conferido.sql ainda não rodou, cai pra 'manual'
// (o valor certo fica gravado do mesmo jeito; só perde o selo de "conferido").
async function dbConfirmSaldoInicial(month, value, bankValue){
  const now = new Date().toISOString();
  const { error } = await supabaseClient.from('saldo_inicial_overrides').upsert({
    user_id: currentUser.id, month, value, source: 'banco', confirmed_at: now, bank_value: bankValue, updated_at: now,
  }, { onConflict: 'user_id,month' });
  if(!error) return 'banco';
  console.error('conferência do saldo inicial sem a migração nova, gravando como manual:', error);
  await dbSetSaldoInicialOverride(month, value, 'manual');
  return 'manual';
}
async function dbDeleteSaldoInicialOverride(month){
  const { error } = await supabaseClient.from('saldo_inicial_overrides').delete().eq('month', month);
  if(error) throw error;
}

// ---------------------------------------------------------------------
// OBSERVAÇÃO DO MÊS (Painel)
// ---------------------------------------------------------------------
async function dbListMonthNotes(){
  const { data, error } = await supabaseClient.from('month_notes').select('*');
  if(error) throw error;
  const out = {};
  (data||[]).forEach(r => out[r.month] = r.note);
  return out;
}
async function dbSetMonthNote(month, note){
  const { error } = await supabaseClient.from('month_notes')
    .upsert({ user_id: currentUser.id, month, note, updated_at: new Date().toISOString() }, { onConflict: 'user_id,month' });
  if(error) throw error;
}
async function dbDeleteMonthNote(month){
  const { error } = await supabaseClient.from('month_notes').delete().eq('month', month);
  if(error) throw error;
}

// ---------------------------------------------------------------------
// PROVISÕES (caixinhas pra gastos grandes previstos — add-provisoes.sql)
// ---------------------------------------------------------------------
// Sem a migração rodada, devolve listas vazias (e marca `available:false`)
// em vez de derrubar o carregamento do app inteiro.
// liberação da funcionalidade por conta (coluna profiles.provisoes_enabled).
// Qualquer erro (ex: migração não rodada) = desligado.
async function dbGetProvisoesEnabled(){
  try{
    const { data, error } = await supabaseClient.from('profiles').select('provisoes_enabled').eq('id', currentUser.id).single();
    if(error) return false;
    return !!data.provisoes_enabled;
  }catch(e){ return false; }
}
async function dbListProvisions(){
  const [p, m] = await Promise.all([
    supabaseClient.from('provisions').select('*').order('due_month'),
    supabaseClient.from('provision_movements').select('*').order('created_at'),
  ]);
  if(p.error || m.error){
    console.error('provisões indisponíveis (rodou add-provisoes.sql?):', p.error || m.error);
    return { available:false, provisions:[], movements:[] };
  }
  return {
    available: true,
    provisions: (p.data||[]).map(r => ({
      id: r.id, name: r.name, target: Number(r.target_amount),
      startMonth: r.start_month, dueMonth: r.due_month, createdAt: r.created_at,
    })),
    movements: (m.data||[]).map(r => ({
      id: r.id, provisionId: r.provision_id, kind: r.kind, month: r.month,
      amount: Number(r.amount), desc: r.description || '', createdAt: r.created_at,
    })),
  };
}
async function dbCreateProvision(p){
  const { data, error } = await supabaseClient.from('provisions').insert({
    user_id: currentUser.id, name: p.name, target_amount: p.target,
    start_month: p.startMonth, due_month: p.dueMonth,
  }).select().single();
  if(error) throw error;
  return data.id;
}
async function dbUpdateProvision(id, p){
  const { error } = await supabaseClient.from('provisions').update({
    name: p.name, target_amount: p.target, start_month: p.startMonth, due_month: p.dueMonth,
  }).eq('id', id);
  if(error) throw error;
}
async function dbDeleteProvision(id){
  // as movimentações vão junto (on delete cascade)
  const { error } = await supabaseClient.from('provisions').delete().eq('id', id);
  if(error) throw error;
}
async function dbCreateProvisionMovement(mv){
  const { data, error } = await supabaseClient.from('provision_movements').insert({
    user_id: currentUser.id, provision_id: mv.provisionId, kind: mv.kind,
    month: mv.month, amount: mv.amount, description: mv.desc || null,
  }).select().single();
  if(error) throw error;
  return data.id;
}
async function dbDeleteProvisionMovement(id){
  const { error } = await supabaseClient.from('provision_movements').delete().eq('id', id);
  if(error) throw error;
}

// ---------------------------------------------------------------------
// FECHAMENTO DE MÊS
// ---------------------------------------------------------------------
async function dbListClosedMonths(){
  const { data, error } = await supabaseClient.from('closed_months').select('month');
  if(error) throw error;
  return (data||[]).map(r => r.month);
}
async function dbCloseMonth(month, aporteAmount, overrunAmount){
  const { error } = await supabaseClient.from('closed_months')
    .upsert({ user_id: currentUser.id, month, aporte_amount: aporteAmount, overrun_amount: overrunAmount || 0, closed_at: new Date().toISOString() }, { onConflict: 'user_id,month' });
  if(error) throw error;
}

// ---------------------------------------------------------------------
// LEMBRETES DISPENSADOS
// ---------------------------------------------------------------------
async function dbListDismissedReminders(){
  const { data, error } = await supabaseClient.from('dismissed_reminders').select('date');
  if(error) throw error;
  return (data||[]).map(r => r.date);
}
async function dbDismissReminder(date){
  const { error } = await supabaseClient.from('dismissed_reminders')
    .upsert({ user_id: currentUser.id, date }, { onConflict: 'user_id,date' });
  if(error) throw error;
}

// ---------------------------------------------------------------------
// HISTÓRICO DE EDIÇÕES (audit log)
// ---------------------------------------------------------------------
// Registra uma ação em texto já pronto pra exibir — nunca deixa a ação
// principal falhar por causa disso (log é "nice to have", não crítico).
// identifica o aparelho no texto do log — ajuda a diagnosticar quando a pessoa
// usa PC e celular ao mesmo tempo (ex: uma tela desatualizada num deles)
function auditDeviceLabel(){
  try{
    const ua = navigator.userAgent || '';
    if(/Mobi|Android|iPhone|iPod/i.test(ua)) return 'celular';
    if(/iPad|Tablet/i.test(ua) || (navigator.maxTouchPoints>1 && /Macintosh/.test(ua))) return 'tablet';
    return 'computador';
  }catch(e){ return ''; }
}
async function dbLogAudit(description){
  try{
    const device = auditDeviceLabel();
    if(device) description = `${description} · pelo ${device}`;
    const { error } = await supabaseClient.from('audit_log').insert({ user_id: currentUser.id, description });
    if(error) console.error('audit log falhou:', error);
  }catch(e){ console.error('audit log falhou:', e); }
}
async function dbListAuditLog(limit=200){
  const { data, error } = await supabaseClient.from('audit_log')
    .select('*').order('created_at', { ascending:false }).limit(limit);
  if(error) throw error;
  return data || [];
}

// ---------------------------------------------------------------------
// CARREGAMENTO INICIAL — busca tudo de uma vez e devolve no formato
// que o resto do app.js já espera (mesma forma do antigo `state`).
// ---------------------------------------------------------------------
async function loadAllData(){
  await ensureDefaultCategoriesExist();
  // auto-reparo "best effort": nunca pode travar o carregamento do app —
  // se algo inesperado der errado aqui, segue com o nome padrão de fallback
  // (ver specialCategoryNames logo abaixo) em vez de derrubar o login inteiro
  try{ await ensureSpecialCategoriesExist(); }catch(e){ console.error('ensureSpecialCategoriesExist falhou:', e); }
  const [categories, transactions, budgetItems, investedBase, saldoInicialOverrides, closedMonths, dismissedReminders, monthNotes, provisoes] = await Promise.all([
    dbListCategories(),
    dbListTransactions(),
    dbListBudgetItems(),
    dbGetInvestedBase(),
    dbListSaldoInicialOverrides(),
    dbListClosedMonths(),
    dbListDismissedReminders(),
    dbListMonthNotes(),
    dbGetProvisoesEnabled().then(on => on
      ? dbListProvisions().then(r => ({ ...r, enabled:true }))
      : { enabled:false, available:false, provisions:[], movements:[] }),
  ]);
  // nome ATUAL da categoria marcada investimento/rendimento (pode não ser
  // literalmente "Investimento"/"Rendimento" se o dono da conta já tinha
  // essa categoria configurada com outro nome) — o app.js usa isso em vez
  // de comparar com o texto fixo, pra não depender do nome exato.
  const specialCategoryNames = {
    investimento: categoryNameByFlag('is_investimento') || 'Investimento',
    rendimento: categoryNameByFlag('is_rendimento') || 'Rendimento',
  };
  return { categories, transactions, budgetItems, investedBase, saldoInicialOverrides, closedMonths, dismissedReminders, monthNotes, provisoes, specialCategoryNames };
}
