/* ---------------- Helpers ---------------- */
// evita clique-duplo/toque-duplo disparando a mesma ação duas vezes enquanto ela
// ainda está em andamento (ex: salvando algo no Supabase) — comum quando a ação
// demora um pouco e a pessoa clica de novo achando que não registrou o primeiro
// clique, gerando itens duplicados. Trava o botão até a promessa terminar.
function guardAsyncClick(btn, handler){
  btn.addEventListener('click', async (e)=>{
    if(btn.dataset.busy==='1') return;
    btn.dataset.busy = '1';
    // feedback visual imediato: o botão fica visivelmente "travado" enquanto
    // processa, pra pessoa ver que o clique já registrou e não clicar de novo
    btn.style.opacity = '0.65';
    btn.style.pointerEvents = 'none';
    try{
      await handler(e);
    } finally {
      btn.dataset.busy = '';
      btn.style.opacity = '';
      btn.style.pointerEvents = '';
    }
  });
}
function parseAmount(raw){
  if(raw==null) return NaN;
  let s = String(raw).trim();
  if(s==='') return NaN;
  if(s.includes(',') && s.includes('.')){
    s = s.replace(/\./g,'').replace(',', '.');
  } else if(s.includes(',')){
    s = s.replace(',', '.');
  }
  return parseFloat(s);
}

/* ---------------- Storage mode ----------------
   Agora sempre "nuvem de verdade": Supabase, com autenticação por usuário.
   As funções de load/persist abaixo chamam data-layer.js, que conversa
   com o banco (ver js/data-layer.js e supabase-schema/schema.sql). */
(function(){
  const el = document.getElementById('storageModeLabel');
  if(el) el.textContent = 'dados salvos na sua conta (Supabase)';
})();

/* ---------------- Generic Dialog (replaces confirm/prompt) ---------------- */
let dialogResolve = null;
const dlgOverlay = document.getElementById('dialogOverlay');
const dlgInputField = document.getElementById('dialogInputField');
const dlgInput = document.getElementById('dialogInput');
function showDialog({title, message, withInput=false, defaultValue='', okLabel='ok', extraLabel=null}){
  return new Promise(resolve=>{
    dialogResolve = resolve;
    document.getElementById('dialogTitle').textContent = title;
    document.getElementById('dialogMessage').textContent = message;
    document.getElementById('dialogOk').textContent = okLabel;
    const extraBtn = document.getElementById('dialogExtra');
    if(extraLabel){
      extraBtn.textContent = extraLabel;
      extraBtn.style.display = 'block';
    } else {
      extraBtn.style.display = 'none';
    }
    if(withInput){
      dlgInputField.style.display='block';
      dlgInput.value = defaultValue;
      setTimeout(()=>{ dlgInput.focus(); dlgInput.select(); }, 60);
    } else {
      dlgInputField.style.display='none';
    }
    dlgOverlay.classList.add('open');
  });
}
function resolveDialog(val){
  dlgOverlay.classList.remove('open');
  if(dialogResolve){ dialogResolve(val); dialogResolve=null; }
}
document.getElementById('dialogExtra').addEventListener('click', ()=> resolveDialog('extra'));
document.getElementById('dialogCancel').addEventListener('click', ()=> resolveDialog(null));
document.getElementById('dialogOk').addEventListener('click', ()=>{
  const withInput = dlgInputField.style.display!=='none';
  if(withInput){ const v = dlgInput.value.trim(); resolveDialog(v?v:null); }
  else resolveDialog(true);
});
dlgOverlay.addEventListener('click', (e)=>{ if(e.target===dlgOverlay) resolveDialog(null); });
dlgInput.addEventListener('keydown', (e)=>{ if(e.key==='Enter'){ e.preventDefault(); document.getElementById('dialogOk').click(); } });

/* ---------------- App state ---------------- */
let state = {
  transactions: [],
  categories: { despesa: [], receita: [] },
  investedBase: 0,
  budgetItems: [],    // [{ id, category, desc, amount, month:"YYYY-MM", seriesId, seriesIndex, seriesTotal }]
  closedMonths: [],    // ["YYYY-MM", ...] months already closed via "fechar mês"
  saldoInicialOverrides: {}, // { "YYYY-MM": number } — saldo inicial gravado do mês (manual ou travado no início do mês)
  saldoInicialSources: {},   // { "YYYY-MM": 'manual'|'auto'|'banco' } — 'auto' = previsão travada quando o mês começou; 'banco' = conferido com o saldo real da conta
  saldoInicialConfirmations: {}, // { "YYYY-MM": { at: ISO, bankValue: number } } — só pros meses com source 'banco'
  dismissedReminders: [],    // ["YYYY-MM-DD", ...] days whose bill reminder popup was already dismissed
  monthNotes: {},            // { "YYYY-MM": string } — observação livre do mês, mostrada no painel
  provisions: [],            // [{ id, name, target, startMonth, dueMonth }] — caixinhas pra gastos grandes previstos
  provisionMovements: [],    // [{ id, provisionId, kind:'parcela'|'avulso'|'uso', month, amount, desc }]
  provisoesAvailable: true,  // false = migração add-provisoes.sql ainda não rodada
  provisoesEnabled: false,   // liberado por conta (profiles.provisoes_enabled) — em teste
  specialCategories: { investimento: 'Investimento', rendimento: 'Rendimento' } // nomes atuais das categorias marcadas is_investimento/is_rendimento
};
// use essas em vez de comparar direto com 'Investimento'/'Rendimento' —
// refletem o nome de verdade da categoria marcada com a flag, não um texto
// fixo (ver categoryNameByFlag() em data-layer.js)
function catInvestimento(){ return state.specialCategories.investimento; }
function catRendimento(){ return state.specialCategories.rendimento; }
let currentMonth; // "YYYY-MM"
let saldosMonth; // "YYYY-MM" — independent month cursor for the Saldos tab
let previsaoMonth; // "YYYY-MM" — independent month cursor for the Previsão tab
let budgetModalType = 'despesa'; // 'despesa' | 'receita' — type of the item being created/edited in the budget item modal
let receitaCardMode = 'realizado'; // 'realizado' | 'previsto' — which value the dashboard's receitas card shows
let economiaCardMode = 'realizado'; // 'realizado' | 'previsto' — which value the dashboard's economia card shows
let despesaCardMode = 'realizado'; // 'realizado' | 'previsto' — which value the dashboard's gasto realizado card shows
let realizadoMonth; // "YYYY-MM" — independent month cursor for the Realizado tab
let selectedTxIds = new Set(); // ids currently checked for bulk category move in Realizado
let editingId = null;
let modalType = 'despesa';
let pieChart = null, barChart = null, investidoChart = null, investimentosChart = null;

const PALETTE = ['#F4622C','#4B21C4','#1F8C4C','#C9A227','#D45B90','#2E7BBF','#8B5E3C','#3FA796','#B23A48','#6C5CE7','#E08E45','#2F6B4F','#9B5DE5','#D8A048','#5E8C61','#C4497A'];
function hexToRgb(hex){
  const h = hex.replace('#','');
  return [parseInt(h.slice(0,2),16), parseInt(h.slice(2,4),16), parseInt(h.slice(4,6),16)];
}
function colorFor(name){
  let h = 0;
  for(let i=0;i<name.length;i++){ h = (h*31 + name.charCodeAt(i)) >>> 0; }
  return PALETTE[h % PALETTE.length];
}
function fmtBRL(v){
  return (v<0?'-':'') + Math.abs(v).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
}
function fmtDate(iso){
  const [y,m,d] = iso.split('-');
  return `${d}/${m}/${y}`;
}
function monthLabelOf(ym){
  const [y,m] = ym.split('-').map(Number);
  const names = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
  return `${names[m-1]} de ${y}`;
}
function todayISO(){
  const d = new Date();
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
function addDays(dateStr, n){
  const d = new Date(dateStr+'T00:00:00');
  d.setDate(d.getDate()+n);
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
function addMonths(dateStr, n){
  const [y,m,day] = dateStr.split('-').map(Number);
  const target = new Date(y, (m-1)+n, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth()+1, 0).getDate();
  const finalDay = Math.min(day, lastDay);
  return target.getFullYear()+'-'+String(target.getMonth()+1).padStart(2,'0')+'-'+String(finalDay).padStart(2,'0');
}

/* ---------------- Storage ---------------- */
async function loadState(){
  const data = await loadAllData();
  state.categories = data.categories;
  state.transactions = data.transactions;
  state.budgetItems = data.budgetItems;
  state.investedBase = data.investedBase;
  state.saldoInicialOverrides = data.saldoInicialOverrides.values;
  state.saldoInicialSources = data.saldoInicialOverrides.sources;
  state.saldoInicialConfirmations = data.saldoInicialOverrides.confirmations || {};
  state.closedMonths = data.closedMonths;
  state.dismissedReminders = data.dismissedReminders;
  state.monthNotes = data.monthNotes;
  state.provisions = data.provisoes.provisions;
  state.provisionMovements = data.provisoes.movements;
  state.provisoesAvailable = data.provisoes.available;
  state.provisoesEnabled = data.provisoes.enabled;
  applyProvisoesFlag();
  state.specialCategories = data.specialCategoryNames;
  // snapshots usados pela sincronização incremental (diff) com o Supabase,
  // ver persistTx()/persistBudgetItems() logo abaixo
  lastSyncedTransactions = JSON.parse(JSON.stringify(state.transactions));
  lastSyncedBudgetItems = JSON.parse(JSON.stringify(state.budgetItems));
}

// -----------------------------------------------------------------------
// Sincronização incremental: em vez de reenviar o array inteiro a cada
// mudança (como no protótipo em localStorage), comparamos com a última
// versão sincronizada e mandamos pro Supabase só o que de fato mudou
// (criar/atualizar/excluir linhas específicas).
// -----------------------------------------------------------------------
let lastSyncedTransactions = [];
let lastSyncedBudgetItems = [];
// quantas gravações estão em andamento — o recarregamento automático (ver
// refreshDataIfStale) espera elas terminarem pra não trocar o estado no meio
let persistInFlight = 0;
// lista dos campos que mudaram entre a versão sincronizada e a atual — usado pra
// gravar só eles no banco (nunca reenviar campos que essa tela não alterou)
function changedFields(oldObj, newObj, keys){
  return keys.filter(k => JSON.stringify(oldObj[k]) !== JSON.stringify(newObj[k]));
}
const TX_SYNC_FIELDS = ['date','desc','category','type','amount','tags'];
const BUDGET_SYNC_FIELDS = ['category','desc','amount','type','month','date','variable','paid'];

async function persistTx(){
  persistInFlight++;
  try{
    const oldById = new Map(lastSyncedTransactions.map(t=>[t.id, t]));
    const newIds = new Set(state.transactions.map(t=>t.id));
    for(const [id] of oldById){
      if(!newIds.has(id)) await dbDeleteTransaction(id);
    }
    for(const tx of state.transactions){
      const old = oldById.get(tx.id);
      if(!old){
        tx.id = await dbCreateTransaction(tx);
      } else {
        const fields = changedFields(old, tx, TX_SYNC_FIELDS);
        if(fields.length) await dbUpdateTransaction(tx.id, tx, fields);
      }
    }
    lastSyncedTransactions = JSON.parse(JSON.stringify(state.transactions));
  }catch(e){
    showToast('erro ao salvar dados: '+(e.message||'tente novamente'));
    // relança o erro pra quem chamou NÃO seguir como se tivesse dado certo
    // (sem isso, a mensagem de sucesso aparecia em cima do erro e o
    // lançamento ficava só na tela, sumindo no próximo recarregamento —
    // porque na real nunca chegou a salvar no banco)
    throw e;
  }finally{
    persistInFlight--;
  }
}

async function persistBudgetItems(){
  persistInFlight++;
  try{
    const oldById = new Map(lastSyncedBudgetItems.map(b=>[b.id, b]));
    const newIds = new Set(state.budgetItems.map(b=>b.id));
    for(const [id] of oldById){
      if(!newIds.has(id)) await dbDeleteBudgetItem(id);
    }
    for(const item of state.budgetItems){
      const old = oldById.get(item.id);
      if(!old){
        item.id = await dbCreateBudgetItem(item);
      } else {
        const fields = changedFields(old, item, BUDGET_SYNC_FIELDS);
        if(fields.length) await dbUpdateBudgetItem(item.id, item, fields);
      }
    }
    lastSyncedBudgetItems = JSON.parse(JSON.stringify(state.budgetItems));
  }catch(e){
    showToast('erro ao salvar previsão: '+(e.message||'tente novamente'));
    throw e; // mesmo motivo do persistTx(): não deixa o chamador seguir como se tivesse salvo
  }finally{
    persistInFlight--;
  }
}

// Criação/renomeação/exclusão de categoria são feitas direto contra o banco
// (dbCreateCategory / dbRenameCategory / dbDeleteCategory) nos pontos onde
// acontecem — esta função só resincroniza a lista local depois.
async function persistCats(){
  try{ state.categories = await dbListCategories(); }
  catch(e){ showToast('erro ao sincronizar categorias'); }
}
async function persistSaldoInicialOverrides(){
  try{
    const r = await dbListSaldoInicialOverrides();
    state.saldoInicialOverrides = r.values;
    state.saldoInicialSources = r.sources;
    state.saldoInicialConfirmations = r.confirmations || {};
  }
  catch(e){ showToast('erro ao salvar saldo inicial'); }
}
async function persistMonthNotes(){
  try{ state.monthNotes = await dbListMonthNotes(); }
  catch(e){ showToast('erro ao salvar observação'); }
}
async function persistClosedMonths(){
  try{ state.closedMonths = await dbListClosedMonths(); }
  catch(e){ showToast('erro ao salvar fechamento'); }
}
async function persistDismissedReminders(){
  try{ state.dismissedReminders = await dbListDismissedReminders(); }
  catch(e){ /* não crítico */ }
}
async function persistAll(){
  await persistCats();
  await persistTx();
  await persistBudgetItems();
}

/* ---------------- Toast ---------------- */
let toastTimer = null;
let lastSnapshot = null; // one-level undo: full state snapshot taken right before the last mutating action
let lastUndoFn = null; // ação de reversão específica (usada quando a mudança já commitou direto no banco fora do sistema de diff — ex: categorias, saldo inicial)
function snapshotState(){
  return JSON.parse(JSON.stringify({
    transactions: state.transactions,
    categories: state.categories,
    budgetItems: state.budgetItems,
    investedBase: state.investedBase,
    closedMonths: state.closedMonths,
    saldoInicialOverrides: state.saldoInicialOverrides,
    saldoInicialSources: state.saldoInicialSources,
    saldoInicialConfirmations: state.saldoInicialConfirmations
  }));
}
// pushUndo(): pra ações "diff-based" (transações, itens de previsão) — restaurar o
// snapshot local basta, porque persistTx()/persistBudgetItems() sincronizam a
// diferença certinho com o Supabase depois.
// pushUndo(async () => {...}): pra ações que já gravam direto no banco no momento em
// que acontecem (criar/renomear/excluir categoria, editar/resetar saldo inicial) —
// a função passada é a operação inversa de verdade (ex: dbDeleteCategory pra
// desfazer um dbCreateCategory), chamada no lugar de só restaurar o snapshot.
function pushUndo(customUndo){
  lastSnapshot = snapshotState();
  lastUndoFn = customUndo || null;
}
async function undoLastAction(){
  if(!lastSnapshot) return;
  const customUndo = lastUndoFn;
  if(customUndo){
    lastSnapshot = null;
    lastUndoFn = null;
    try{
      await customUndo();
    }catch(err){
      showToast('erro ao desfazer: '+(err && err.message ? err.message : 'tente novamente'));
      return;
    }
  } else {
    const snap = lastSnapshot;
    state.transactions = snap.transactions;
    state.categories = snap.categories;
    state.budgetItems = snap.budgetItems;
    state.investedBase = snap.investedBase;
    state.closedMonths = snap.closedMonths;
    state.saldoInicialOverrides = snap.saldoInicialOverrides;
    state.saldoInicialSources = snap.saldoInicialSources;
    state.saldoInicialConfirmations = snap.saldoInicialConfirmations || {};
    lastSnapshot = null;
    try{ await persistAll(); }catch(e){ /* persistAll() já mostrou o toast de erro específico */ }
  }
  renderDashboard();
  renderRealizado();
  renderCategorias();
  renderSaldos();
  renderPrevisao();
  if(dayDetailsState) renderDayDetailsModal(dayDetailsState.dateStr, dayDetailsState.type);
  document.getElementById('toast').classList.remove('show');
  showToast('tintin! ação desfeita');
}
let successAudioCtx = null;
function playSuccessSound(){
  try{
    if(!successAudioCtx) successAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if(successAudioCtx.state === 'suspended') successAudioCtx.resume();
    const ctx = successAudioCtx;
    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.value = 0.4;
    master.connect(ctx.destination);

    // "cha": clique mecânico curto (alavanca da caixa registradora) — ruído gerado
    // na hora (sem arquivo), filtrado pra soar seco e percussivo
    const clickDur = 0.035;
    const bufferSize = Math.max(1, Math.floor(ctx.sampleRate*clickDur));
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for(let i=0;i<bufferSize;i++){ data[i] = (Math.random()*2-1) * (1-i/bufferSize); }
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'highpass';
    noiseFilter.frequency.value = 2500;
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.5, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now+clickDur);
    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(master);
    noiseSrc.start(now);
    noiseSrc.stop(now+clickDur);

    // "ching": sininhos metálicos — fundamental + harmônico levemente dissonante,
    // como um sino de verdade (em vez de um bip puro), num "tim-tim" ascendente
    function bell(freq, start, dur, vol){
      [1, 2.4].forEach((mult, i)=>{
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq*mult;
        const peak = i===0 ? vol : vol*0.35;
        gain.gain.setValueAtTime(0.0001, now+start);
        gain.gain.exponentialRampToValueAtTime(peak, now+start+0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, now+start+dur);
        osc.connect(gain);
        gain.connect(master);
        osc.start(now+start);
        osc.stop(now+start+dur+0.02);
      });
    }
    bell(1567.98, 0.04, 0.16, 0.5); // G6
    bell(2093.00, 0.14, 0.22, 0.5); // C7 — o "ching" final, mais agudo
  }catch(err){
    // som é só um bônus — nunca deixa isso impedir o toast de aparecer
  }
}
function showToast(msg, withUndo){
  if(!/^erro/i.test((msg||'').trim())) playSuccessSound();
  const t = document.getElementById('toast');
  document.getElementById('toastMsg').textContent = msg;
  const undoBtn = document.getElementById('toastUndo');
  undoBtn.classList.toggle('show', !!(withUndo && lastSnapshot));
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>t.classList.remove('show'), withUndo?6500:4000);
}
document.getElementById('toastUndo').addEventListener('click', undoLastAction);
window.addEventListener('error', (e)=>{
  showToast('erro: ' + (e.message || 'algo deu errado nesta ação'));
});
window.addEventListener('unhandledrejection', (e)=>{
  const m = (e.reason && e.reason.message) ? e.reason.message : String(e.reason);
  showToast('erro: ' + m);
});

/* ---------------- Tabs ---------------- */
// selectTab() é a lógica única de troca de view, usada tanto pelas abas do
// topo (desktop) quanto pela navegação inferior (mobile) — só muda quem
// dispara a chamada, a lógica de navegação é a mesma nos dois casos.
function selectTab(tabName){
  document.querySelectorAll('.tab, .bnav-item').forEach(b=>b.classList.toggle('active', b.dataset.tab===tabName));
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  document.getElementById('view-'+tabName).classList.add('active');
  if(tabName==='lancamentos') renderRealizado();
  if(tabName==='categorias') renderCategorias();
  if(tabName==='dashboard') renderDashboard();
  if(tabName==='saldos') renderSaldos();
  if(tabName==='previsao') renderPrevisao();
  if(tabName==='investimentos') renderInvestimentos();
  if(tabName==='provisoes') renderProvisoes();
}
document.querySelectorAll('.tab, .bnav-item').forEach(btn=>{
  btn.addEventListener('click', ()=> selectTab(btn.dataset.tab));
});

/* ---------------- Dashboard ---------------- */
function allMonthsSorted(){
  const set = new Set(state.transactions.map(t=>t.date.slice(0,7)));
  set.add(currentMonth);
  return Array.from(set).sort();
}
function shiftMonth(ym, delta){
  let [y,m] = ym.split('-').map(Number);
  m += delta;
  while(m>12){m-=12;y++;}
  while(m<1){m+=12;y--;}
  return y+'-'+String(m).padStart(2,'0');
}
document.getElementById('prevMonth').addEventListener('click', ()=>{ currentMonth = shiftMonth(currentMonth,-1); renderDashboard(); });
document.getElementById('nextMonth').addEventListener('click', ()=>{ currentMonth = shiftMonth(currentMonth,1); renderDashboard(); });

const RENDIMENTO_AUTO_CUTOFF = '2026-08-01'; // Rendimento antes disso já está embutido no investedBase corrigido; só conta automático a partir daqui
function computeValorInvestidoAsOf(dateStr){
  let v = state.investedBase || 0;
  state.transactions.forEach(t=>{
    if(t.category===catInvestimento() && t.date<=dateStr){
      v += (t.type==='despesa' ? t.amount : -t.amount);
    }
    if(t.category===catRendimento() && t.type==='receita' && t.date<=dateStr && t.date>=RENDIMENTO_AUTO_CUTOFF){
      v += t.amount;
    }
  });
  return v;
}
function computeValorInvestido(){
  return computeValorInvestidoAsOf(todayISO());
}
function txForMonth(ym){
  return state.transactions.filter(t=>t.date.slice(0,7)===ym);
}
// saldo inicial do mês: valor gravado (travado no início do mês ou manual);
// sem valor gravado (mês futuro ainda em planejamento), segue a previsão ao vivo
function computeSaldoInicialDoMes(ym){
  const auto = computeBudgetTotal(ym, 'despesa');
  return (state.saldoInicialOverrides[ym] != null) ? state.saldoInicialOverrides[ym] : auto;
}
function mesJaComecou(ym){ return ym <= todayISO().slice(0,7); }
// TRAVA DO SALDO INICIAL: enquanto o mês não começou, o saldo inicial acompanha
// a previsão (é planejamento). Quando o mês começa, o valor da previsão é gravado
// como 'auto' — a partir daí, mudar a previsão no meio do mês NÃO mexe mais no
// saldo inicial: o item novo/alterado só aparece nas saídas do dia, e o Mapa mostra
// a diferença entre o valor travado e a previsão atual. Roda no carregamento do app,
// então sempre acontece antes de qualquer edição feita dentro do mês.
async function lockSaldoInicialDosMesesIniciados(){
  const meses = new Set(state.budgetItems.map(b=>b.month).filter(m=>m && mesJaComecou(m)));
  for(const ym of meses){
    if(state.saldoInicialOverrides[ym] != null) continue;
    const valor = computeBudgetTotal(ym, 'despesa');
    if(!(valor>0)) continue;
    try{
      await dbSetSaldoInicialOverride(ym, valor, 'auto');
      state.saldoInicialOverrides[ym] = valor;
      state.saldoInicialSources[ym] = 'auto';
    }catch(e){
      // não crítico: sem a trava o mês segue ao vivo pela previsão, como antes
      // (ex: migração add-saldo-inicial-source.sql ainda não rodada)
      console.error('não foi possível travar o saldo inicial de '+ym+':', e);
      return;
    }
  }
}
function computeSaidasReaisDoMes(ym){
  return txForMonth(ym).filter(t=>t.type==='despesa' && t.category!==catInvestimento()).reduce((s,t)=>s+t.amount,0);
}
function computeReceitasReaisDoMes(ym){
  return txForMonth(ym).filter(t=>t.type==='receita' && t.category!==catInvestimento()).reduce((s,t)=>s+t.amount,0);
}
function computeOverrunDoMes(ym){
  const saidas = computeSaidasReaisDoMes(ym);
  const inicial = computeSaldoInicialDoMes(ym);
  return Math.max(0, saidas - inicial);
}
function computeBudgetTotal(ym, type='despesa'){
  return state.budgetItems.filter(b=>b.month===ym && (b.type||'despesa')===type).reduce((s,b)=>s+b.amount,0);
}
function computeSaldoDisponivel(ym){
  const despesas = txForMonth(ym).filter(t=>t.type==='despesa' && t.category!==catInvestimento()).reduce((s,t)=>s+t.amount,0);
  const previsto = computeBudgetTotal(ym);
  return previsto - despesas;
}
document.querySelectorAll('#receitaModeToggle button').forEach(btn=>{
  btn.addEventListener('click', (e)=>{
    e.stopPropagation();
    receitaCardMode = btn.dataset.rm;
    renderDashboard();
  });
});
document.querySelectorAll('#economiaModeToggle button').forEach(btn=>{
  btn.addEventListener('click', (e)=>{
    e.stopPropagation();
    economiaCardMode = btn.dataset.em;
    renderDashboard();
  });
});
document.querySelectorAll('#despesaModeToggle button').forEach(btn=>{
  btn.addEventListener('click', (e)=>{
    e.stopPropagation();
    despesaCardMode = btn.dataset.dm;
    renderDashboard();
  });
});
// cartão de saudação (só visível em mobile via CSS) — saudação pela hora local
// e recado motivador com base em gasto realizado x saldo inicial do mês ATUAL
// (não o mês navegado no painel), reusando as funções de cálculo já existentes.
function renderGreetingCard(){
  const greetEl = document.getElementById('wcardGreeting');
  const tipEl = document.getElementById('wcardTip');
  if(!greetEl || !tipEl) return;

  const hour = new Date().getHours();
  const saudacao = (hour>=5 && hour<12) ? 'bom dia' : (hour>=12 && hour<18) ? 'boa tarde' : 'boa noite';
  const rawName = (typeof currentUser!=='undefined' && currentUser && currentUser.user_metadata && currentUser.user_metadata.display_name) || '';
  const firstName = (rawName && !rawName.includes('@')) ? rawName.trim().split(/\s+/)[0] : '';
  greetEl.innerHTML = firstName ? `${saudacao}, <span class="wcard-name">${escapeHtml(firstName)}</span>` : saudacao;

  const ymAtual = todayISO().slice(0,7);
  const diaDoMes = Number(todayISO().slice(8,10));
  const inicial = computeSaldoInicialDoMes(ymAtual);
  const gasto = computeSaidasReaisDoMes(ymAtual);
  const overrun = computeOverrunDoMes(ymAtual);
  let tip;
  if(inicial<=0 || diaDoMes<=3){
    tip = 'um novo mês começando — hora de manter o plano em dia.';
  } else {
    const pct = gasto/inicial*100;
    if(overrun>0 || pct>=100) tip = 'esse mês passou do planejado — sem problema, é só ajustar o próximo.';
    else if(pct>=70) tip = 'está quase no limite do combinado — ainda dá pra segurar até o fim do mês.';
    else tip = 'você está dentro do combinado esse mês. bora manter assim.';
  }
  tipEl.textContent = tip;
}

function renderDashboard(){
  renderGreetingCard();
  document.getElementById('monthLabel').textContent = monthLabelOf(currentMonth);
  const monthTx = txForMonth(currentMonth);
  const monthTxReal = monthTx.filter(t=>t.category!==catInvestimento());
  const receitas = monthTxReal.filter(t=>t.type==='receita').reduce((s,t)=>s+t.amount,0);
  const despesas = monthTxReal.filter(t=>t.type==='despesa').reduce((s,t)=>s+t.amount,0);

  // valor investido "como estava" no mês sendo navegado (hoje, se for o mês atual;
  // último dia do mês, se for um mês passado) — reusa computeValorInvestidoAsOf(),
  // a mesma função já usada no gráfico de evolução.
  const investidoAsOfDate = (currentMonth===todayISO().slice(0,7)) ? todayISO() : lastDayOfMonth(currentMonth);
  document.getElementById('statInvestido').textContent = fmtBRL(computeValorInvestidoAsOf(investidoAsOfDate));
  const receitasPrevistas = computeBudgetTotal(currentMonth, 'receita');
  const statReceitaEl = document.getElementById('statReceita');
  if(receitaCardMode==='previsto'){
    statReceitaEl.textContent = receitasPrevistas>0 ? fmtBRL(receitasPrevistas) : 'sem previsão';
  } else {
    statReceitaEl.textContent = fmtBRL(receitas);
  }
  document.querySelectorAll('#receitaModeToggle button').forEach(b=>b.classList.toggle('active', b.dataset.rm===receitaCardMode));

  // saldo inicial: total da previsão do mês (ou override manual)
  const previstoMes = computeSaldoInicialDoMes(currentMonth);
  const saldoContaEl = document.getElementById('statSaldoConta');
  saldoContaEl.textContent = previstoMes>0 ? fmtBRL(previstoMes) : 'sem previsão';

  // gasto realizado: despesas reais do mês, com % do saldo inicial usado no tooltip
  const despEl = document.getElementById('statDespesa');
  const despSubEl = document.getElementById('statDespesaSub');
  const despesasPrevistas = computeBudgetTotal(currentMonth, 'despesa');
  document.querySelectorAll('#despesaModeToggle button').forEach(b=>b.classList.toggle('active', b.dataset.dm===despesaCardMode));
  if(despesaCardMode==='previsto'){
    despEl.textContent = despesasPrevistas>0 ? fmtBRL(despesasPrevistas) : 'sem previsão';
    despEl.className = 'stat-value';
    despSubEl.textContent = despesasPrevistas>0 ? 'total previsto de despesas para este mês' : 'sem previsão cadastrada para este mês';
  } else {
    despEl.textContent = fmtBRL(despesas);
    if(previstoMes>0){
      const pct = Math.round(despesas/previstoMes*100);
      despEl.className = 'stat-value ' + (despesas>previstoMes ? 'neg' : '');
      despSubEl.textContent = `${pct}% do saldo inicial (${fmtBRL(previstoMes)}) usado`;
    } else {
      despEl.className = 'stat-value';
      despSubEl.textContent = 'sem previsão cadastrada para este mês';
    }
  }

  // economia do mês = resultado do mês (receita sem rendimento - estouro - previsão do mês seguinte) + rendimento do mês.
  // o Rendimento entra aqui como economia de verdade (ele já flui automático pro Valor Investido de qualquer forma,
  // isso não muda — ver computeValorInvestidoAsOf); só a conta exibida neste card passou a incluí-lo de novo.
  const nextMonth = shiftMonth(currentMonth, 1);
  const previstoProximo = computeBudgetTotal(nextMonth, 'despesa');
  document.getElementById('statPrevistoProximo').textContent = previstoProximo>0 ? fmtBRL(previstoProximo) : 'sem previsão';
  const overrun = computeOverrunDoMes(currentMonth);
  const rendimentoReal = monthTxReal.filter(t=>t.type==='receita' && t.category===catRendimento()).reduce((s,t)=>s+t.amount,0);
  const receitasSemRendimento = receitas - rendimentoReal;
  const resultadoDoMesReal = receitasSemRendimento - overrun - previstoProximo;
  // provisões: o que sai da sobra do mês pra caixinha dos gastos grandes (não vai pro investimento)
  const provisoesReal = computeProvisoesDoMes(currentMonth, 'realizado');
  const provisoesPrevisto = computeProvisoesDoMes(currentMonth, 'previsto');
  const provisoesRow = v => v>0 ? `<div class="tip-row"><span>provisões (caixinha)</span><b>-${fmtBRL(v)}</b></div>` : '';
  const economiaReal = resultadoDoMesReal + rendimentoReal - provisoesReal;
  const receitasPrevistasMes = computeBudgetTotal(currentMonth, 'receita');
  const rendimentoPrevisto = state.budgetItems.filter(b=>b.month===currentMonth && (b.type||'despesa')==='receita' && b.category===catRendimento()).reduce((s,b)=>s+b.amount,0);
  const receitasPrevistasSemRendimento = receitasPrevistasMes - rendimentoPrevisto;
  const resultadoDoMesPrevisto = receitasPrevistasSemRendimento - previstoProximo;
  const economiaPrevista = resultadoDoMesPrevisto + rendimentoPrevisto - provisoesPrevisto;
  const ecoEl = document.getElementById('statEconomia');
  const ecoSubEl = document.getElementById('statEconomiaSub');
  document.querySelectorAll('#economiaModeToggle button').forEach(b=>b.classList.toggle('active', b.dataset.em===economiaCardMode));
  if(economiaCardMode==='previsto'){
    if(receitasPrevistasMes>0 && previstoProximo>0){
      ecoEl.textContent = fmtBRL(economiaPrevista);
      ecoEl.className = 'stat-value ' + (economiaPrevista>=0?'pos':'neg');
      ecoSubEl.innerHTML = `<div class="tip-row"><span>resultado do mês</span><b>${fmtBRL(resultadoDoMesPrevisto)}</b></div>`
        + `<div class="tip-row"><span>rendimento</span><b>${fmtBRL(rendimentoPrevisto)}</b></div>`
        + provisoesRow(provisoesPrevisto)
        + `<div class="tip-row total"><span>total</span><b>${fmtBRL(economiaPrevista)}</b></div>`;
    } else {
      ecoEl.textContent = 'sem previsão';
      ecoEl.className = 'stat-value';
      ecoSubEl.textContent = `cadastre a previsão de receita deste mês e de despesa de ${monthLabelOf(nextMonth)} pra ver este número`;
    }
  } else {
    ecoEl.textContent = fmtBRL(economiaReal);
    ecoEl.className = 'stat-value ' + (economiaReal>=0?'pos':'neg');
    ecoSubEl.innerHTML = `<div class="tip-row"><span>resultado do mês</span><b>${fmtBRL(resultadoDoMesReal)}</b></div>`
      + `<div class="tip-row"><span>rendimento</span><b>${fmtBRL(rendimentoReal)}</b></div>`
      + provisoesRow(provisoesReal)
      + `<div class="tip-row total"><span>total</span><b>${fmtBRL(economiaReal)}</b></div>`
      + (overrun>0 ? `<div class="tip-note">já descontado o estouro de ${fmtBRL(overrun)}</div>` : '')
      + (previstoProximo<=0 ? `<div class="tip-note">cadastre a previsão de ${monthLabelOf(nextMonth)} pra este número fazer sentido</div>` : '');
  }

  const previsaoItems = state.budgetItems.filter(b=>b.month===currentMonth && (b.type||'despesa')==='despesa').map(b=>({category:b.category, amount:b.amount, type:'despesa'}));
  document.getElementById('pieTitleDespesa').textContent = previsaoItems.length ? 'despesas previstas por categoria' : 'despesas por categoria';
  renderPie(previsaoItems.length ? previsaoItems : monthTxReal);

  const previsaoItemsReceita = state.budgetItems.filter(b=>b.month===currentMonth && (b.type||'despesa')==='receita').map(b=>({category:b.category, amount:b.amount, type:'receita'}));
  document.getElementById('pieTitleReceita').textContent = previsaoItemsReceita.length ? 'receitas previstas por categoria' : 'receitas por categoria';
  renderPieReceita(previsaoItemsReceita.length ? previsaoItemsReceita : monthTxReal);
  renderBar();
  renderInvestidoChart();
  renderMonthNote();
}

let pieChartReceita = null;
function renderPieChart(monthTx, type, canvasId, wrapId, legendId, emptyMsg){
  const filtered = monthTx.filter(t=>t.type===type);
  const byCat = {};
  filtered.forEach(t=>{ byCat[t.category] = (byCat[t.category]||0) + t.amount; });
  const entries = Object.entries(byCat).sort((a,b)=>b[1]-a[1]);
  const wrap = document.getElementById(wrapId);
  const legend = document.getElementById(legendId);
  if(entries.length===0){
    wrap.innerHTML = `<div class="empty">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="#C9C2AA" stroke-width="2"/><path d="M9 10h.01M15 10h.01M8 15c1 1.2 2.4 2 4 2s3-.8 4-2" stroke="#C9C2AA" stroke-width="2" stroke-linecap="round"/></svg>
      ${emptyMsg}</div>`;
    legend.innerHTML = '';
    return null;
  }
  if(!wrap.querySelector('canvas')) wrap.innerHTML = `<canvas id="${canvasId}"></canvas>`;
  const ctx = document.getElementById(canvasId).getContext('2d');
  const labels = entries.map(e=>e[0]);
  const data = entries.map(e=>e[1]);
  const colors = labels.map(colorFor);
  const chart = new Chart(ctx, {
    type:'doughnut',
    data:{ labels, datasets:[{ data, backgroundColor:colors, borderWidth:2, borderColor:'#fff' }] },
    options:{ cutout:'62%', plugins:{ legend:{ display:false }, tooltip:{ callbacks:{ label:(c)=> c.label+': '+fmtBRL(c.raw) } } }, maintainAspectRatio:false }
  });
  legend.innerHTML = entries.slice(0,6).map(([name,val])=>`
    <div class="legend-row">
      <span class="legend-dot" style="background:${colorFor(name)}"></span>
      <span class="name">${name}</span>
      <span class="val">${fmtBRL(val)}</span>
    </div>`).join('');
  return chart;
}
function renderPie(monthTx){
  if(pieChart) pieChart.destroy();
  pieChart = renderPieChart(monthTx, 'despesa', 'pieChart', 'pieWrap', 'pieLegend', 'nenhuma despesa neste mês');
}
function renderPieReceita(monthTx){
  if(pieChartReceita) pieChartReceita.destroy();
  pieChartReceita = renderPieChart(monthTx, 'receita', 'pieChartReceita', 'pieWrapReceita', 'pieLegendReceita', 'nenhuma receita neste mês');
}

/* ---------------- Relatório PDF ---------------- */
// mesma fórmula usada no card "economia do mês" do painel (modo realizado),
// só que parametrizada por mês — reusa computeOverrunDoMes/computeBudgetTotal/
// txForMonth, não duplica nem reescreve o cálculo em si.
function computeEconomiaRealDoMes(ym){
  const monthTx = txForMonth(ym);
  const monthTxReal = monthTx.filter(t=>t.category!==catInvestimento());
  const receitas = monthTxReal.filter(t=>t.type==='receita').reduce((s,t)=>s+t.amount,0);
  const despesas = monthTxReal.filter(t=>t.type==='despesa').reduce((s,t)=>s+t.amount,0);
  const overrun = computeOverrunDoMes(ym);
  const nextM = shiftMonth(ym, 1);
  const previstoProximo = computeBudgetTotal(nextM, 'despesa');
  const rendimento = monthTxReal.filter(t=>t.type==='receita' && t.category===catRendimento()).reduce((s,t)=>s+t.amount,0);
  const receitasSemRendimento = receitas - rendimento;
  const resultadoDoMes = receitasSemRendimento - overrun - previstoProximo;
  const provisoes = computeProvisoesDoMes(ym, 'realizado');
  const economia = resultadoDoMes + rendimento - provisoes;
  return { receitas, despesas, overrun, previstoProximo, rendimento, resultadoDoMes, provisoes, economia };
}

async function gerarRelatorioPDF(){
  try{
    if(!window.jspdf){ showToast('erro: biblioteca de PDF não carregou (verifique sua conexão)'); return; }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({unit:'mm', format:'a4'});
    const marginX = 14, rightX = 196;
    let y = 44;

    function ensureSpace(needed){
      if(y + needed > 283){ doc.addPage(); y = 20; }
    }
    // seção "card": título + linhas label/valor com altura fixa conhecida de antemão,
    // desenha o fundo primeiro e depois o texto por cima (jsPDF não tem z-index).
    function drawCardSection(title, rows){
      const rowH = 6.6;
      const height = 12 + rows.length*rowH + 4;
      ensureSpace(height + 10);
      const boxY = y;
      doc.setFillColor(246,238,220);
      doc.roundedRect(marginX-4, boxY-6, rightX-marginX+8, height, 3, 3, 'F');
      doc.setFont('helvetica','bold'); doc.setFontSize(12.5); doc.setTextColor(16,35,26);
      doc.text(title, marginX, boxY);
      let ry = boxY + 9;
      rows.forEach(r=>{
        doc.setFont('helvetica','normal'); doc.setFontSize(10.5);
        doc.setTextColor(107,117,104);
        doc.text(r.label, marginX, ry);
        doc.setFont('helvetica','bold');
        const [cr,cg,cb] = r.valueColor || [16,35,26];
        doc.setTextColor(cr,cg,cb);
        doc.text(r.value, rightX, ry, {align:'right'});
        ry += rowH;
      });
      y = boxY + height + 8;
    }
    function drawStatusPill(text, color){
      ensureSpace(14);
      doc.setFont('helvetica','bold'); doc.setFontSize(9.5);
      const w = doc.getTextWidth(text) + 10;
      const [r,g,b] = color;
      doc.setFillColor(r,g,b);
      doc.roundedRect(marginX, y-5, w, 8, 4, 4, 'F');
      doc.setTextColor(255,255,255);
      doc.text(text, marginX+5, y);
      y += 14;
    }
    function drawTag(x, ty, text, color){
      doc.setFont('helvetica','bold'); doc.setFontSize(7.5);
      const w = doc.getTextWidth(text) + 4;
      const [r,g,b] = color;
      doc.setFillColor(r,g,b);
      doc.roundedRect(x, ty-3.3, w, 4.3, 1.4, 1.4, 'F');
      doc.setTextColor(255,255,255);
      doc.text(text, x+2, ty-0.3);
      return x + w + 2;
    }
    // lista de categorias com bolinha colorida (mesma cor por categoria do resto do
    // app, via colorFor) e, quando disponível, os itens individuais com tags de
    // "pago"/"orçamento do mês" — mesmo espírito visual das tags já usadas na tela.
    function drawCategoryList(title, catGroups, emptyMsg){
      ensureSpace(16);
      doc.setFont('helvetica','bold'); doc.setFontSize(13); doc.setTextColor(16,35,26);
      doc.text(title, marginX, y); y += 6;
      doc.setDrawColor(230,220,190); doc.line(marginX, y, rightX, y); y += 6;
      if(catGroups.length===0){
        doc.setFont('helvetica','normal'); doc.setFontSize(10.5); doc.setTextColor(150,150,140);
        doc.text(emptyMsg, marginX, y); y += 8;
        return;
      }
      const grandTotal = catGroups.reduce((s,c)=>s+c.total,0);
      catGroups.forEach(cat=>{
        ensureSpace(10);
        const [r,g,b] = hexToRgb(colorFor(cat.name));
        doc.setFillColor(r,g,b);
        doc.circle(marginX+1.2, y-1.6, 1.4, 'F');
        doc.setFont('helvetica','bold'); doc.setFontSize(11); doc.setTextColor(60,60,55);
        doc.text(cat.name, marginX+6, y);
        const pct = grandTotal>0 ? Math.round(cat.total/grandTotal*100) : 0;
        doc.setTextColor(16,35,26);
        doc.text(`${fmtBRL(cat.total)}  (${pct}%)`, rightX, y, {align:'right'});
        y += 6;
        doc.setFont('helvetica','normal'); doc.setFontSize(9.5);
        cat.items.forEach(it=>{
          ensureSpace(7);
          doc.setTextColor(120,120,112);
          const label = `${it.desc}`;
          doc.text(label, marginX+6, y);
          let tagX = marginX + 6 + doc.getTextWidth(label) + 3;
          if(it.paid) tagX = drawTag(tagX, y, 'pago', [31,140,76]);
          if(it.variable) tagX = drawTag(tagX, y, 'orçamento do mês', [244,98,44]);
          doc.setFont('helvetica','normal'); doc.setFontSize(9.5); doc.setTextColor(90,90,85);
          doc.text(fmtBRL(it.amount), rightX, y, {align:'right'});
          y += 5.4;
        });
        y += 2.5;
      });
      y += 4;
    }
    function buildCatGroups(items){
      const map = {};
      items.forEach(it=>{
        if(!map[it.category]) map[it.category] = { name: it.category, total:0, items:[] };
        map[it.category].total += it.amount;
        map[it.category].items.push({ desc: it.desc, amount: it.amount, paid: !!it.paid, variable: !!it.variable });
      });
      const groups = Object.values(map).sort((a,b)=>b.total-a.total);
      groups.forEach(g=> g.items.sort((a,b)=>b.amount-a.amount));
      return groups;
    }

    // ---- cabeçalho ----
    doc.setFillColor(16,35,26);
    doc.rect(0,0,210,30,'F');
    doc.setFillColor(198,241,53);
    doc.roundedRect(marginX,7,11,11,3,3,'F');
    doc.setTextColor(16,35,26); doc.setFont('helvetica','bold'); doc.setFontSize(11);
    doc.text('t', marginX+4.4, 15.5);
    doc.setTextColor(198,241,53);
    doc.setFont('helvetica','bold'); doc.setFontSize(19);
    doc.text('tintin.', marginX+15, 16);
    doc.setTextColor(246,238,220);
    doc.setFont('helvetica','normal'); doc.setFontSize(11);
    doc.text(`relatório mensal — ${monthLabelOf(currentMonth)}`, marginX+15, 23);

    // ---- dados ----
    const eco = computeEconomiaRealDoMes(currentMonth);
    const previstoMes = computeSaldoInicialDoMes(currentMonth);
    const valorInvestido = computeValorInvestido();
    const { aporte, rendimento: rendimentoTotal } = computeInvestBreakdown();
    const prevMonth = shiftMonth(currentMonth, -1);
    const ecoPrev = computeEconomiaRealDoMes(prevMonth);

    // ---- resumo geral ----
    const ecoColor = eco.economia>=0 ? [31,140,76] : [217,73,26];
    drawCardSection('resumo geral', [
      { label:'valor investido (total)', value: fmtBRL(valorInvestido) },
      { label:'receita do mês', value: fmtBRL(eco.receitas) },
      { label:'saldo inicial (previsto)', value: previstoMes>0?fmtBRL(previstoMes):'sem previsão' },
      { label:'gasto realizado', value: fmtBRL(eco.despesas) + (previstoMes>0?`  (${Math.round(eco.despesas/previstoMes*100)}% do previsto)`:'') },
      { label:'economia do mês', value: fmtBRL(eco.economia), valueColor: ecoColor },
      { label:'   resultado do mês', value: fmtBRL(eco.resultadoDoMes) },
      { label:'   rendimento', value: fmtBRL(eco.rendimento) },
    ]);
    if(eco.overrun>0) drawStatusPill(`estourou o saldo inicial em ${fmtBRL(eco.overrun)}`, [217,73,26]);
    else if(previstoMes>0) drawStatusPill('dentro do previsto', [31,140,76]);
    else drawStatusPill('sem previsão cadastrada pra este mês', [150,150,140]);

    // ---- patrimônio ----
    drawCardSection('patrimônio', [
      { label:'valor investido (total)', value: fmtBRL(valorInvestido) },
      { label:'aporte manual (categoria Investimento)', value: fmtBRL(aporte) },
      { label:'rendimento automático (categoria Rendimento)', value: fmtBRL(rendimentoTotal) },
    ]);

    // ---- comparação com o mês anterior ----
    function compareRow(label, curr, prev, higherIsBetter){
      const delta = curr - prev;
      const improved = higherIsBetter ? delta>=0 : delta<=0;
      const color = delta===0 ? [150,150,140] : (improved ? [31,140,76] : [217,73,26]);
      const sign = delta>=0 ? '+' : '-';
      return { label, value: `${fmtBRL(curr)}  (${sign}${fmtBRL(Math.abs(delta))})`, valueColor: color };
    }
    drawCardSection(`comparação com ${monthLabelOf(prevMonth)}`, [
      compareRow('receita do mês', eco.receitas, ecoPrev.receitas, true),
      compareRow('gasto realizado', eco.despesas, ecoPrev.despesas, false),
      compareRow('economia do mês', eco.economia, ecoPrev.economia, true),
    ]);

    // ---- despesas por categoria (prefere previsão do mês, senão realizado) ----
    const previsaoItemsDespesa = state.budgetItems.filter(b=>b.month===currentMonth && (b.type||'despesa')==='despesa');
    const monthTxReal = txForMonth(currentMonth).filter(t=>t.category!==catInvestimento());
    const despesaSource = previsaoItemsDespesa.length ? previsaoItemsDespesa : monthTxReal.filter(t=>t.type==='despesa');
    drawCategoryList(
      `despesas por categoria${previsaoItemsDespesa.length?' (previsto)':''}`,
      buildCatGroups(despesaSource),
      'nenhuma despesa neste mês'
    );

    // ---- receitas por categoria (mesma preferência previsão/realizado que o painel já usa) ----
    const previsaoItemsReceita = state.budgetItems.filter(b=>b.month===currentMonth && (b.type||'despesa')==='receita');
    const receitaSource = previsaoItemsReceita.length ? previsaoItemsReceita : monthTxReal.filter(t=>t.type==='receita');
    drawCategoryList(
      `receitas por categoria${previsaoItemsReceita.length?' (previsto)':''}`,
      buildCatGroups(receitaSource),
      'nenhuma receita neste mês'
    );

    doc.setFont('helvetica','normal'); doc.setFontSize(8); doc.setTextColor(160,160,150);
    doc.text(`gerado em ${new Date().toLocaleString('pt-BR')}`, marginX, 290);

    const pdfBlob = doc.output('blob');
    const pdfUrl = URL.createObjectURL(pdfBlob);
    const a = document.createElement('a');
    a.href = pdfUrl;
    a.download = `tintin-relatorio-${currentMonth}.pdf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(pdfUrl), 2000);
    showToast('tintin! relatório PDF gerado');
  }catch(err){
    showToast('erro ao gerar PDF: '+(err && err.message ? err.message : 'tente novamente'));
  }
}
document.getElementById('btnGerarPDF').addEventListener('click', gerarRelatorioPDF);

/* ---------------- Recibo (resumo em texto pro WhatsApp) ---------------- */
// Junta os números vindos das mesmas funções de cálculo já usadas no painel
// (não recalcula nada por fora) e passa pra gerarReciboTexto() (em recibo.js,
// função pura, sem DOM) formatar o texto final.
function coletarDadosRecibo(mesRef){
  const asOfDate = (mesRef===todayISO().slice(0,7)) ? todayISO() : lastDayOfMonth(mesRef);
  const investido = computeValorInvestidoAsOf(asOfDate);
  const saldoConta = computeSaldoInicialDoMes(mesRef);

  // mesma fórmula do card "economia do mês" (modo previsto) do painel:
  // ganhos aqui já exclui o Rendimento previsto (que vira seu próprio bloco,
  // pra não contar em dobro) e a despesa usada é a previsão do mês QUE VEM —
  // é essa diferença que sobra pra investir, não o gasto do próprio mês.
  const nextMonth = shiftMonth(mesRef, 1);
  const receitasPrevistasMes = computeBudgetTotal(mesRef, 'receita');
  const rendimentoPrevisto = state.budgetItems
    .filter(b=>b.month===mesRef && (b.type||'despesa')==='receita' && b.category===catRendimento())
    .reduce((s,b)=>s+b.amount, 0);
  const ganhos = receitasPrevistasMes - rendimentoPrevisto;
  const despesas = computeBudgetTotal(nextMonth, 'despesa');

  // rendimento: valor já previsto em Previsto > receitas > categoria
  // "Rendimento", dividido pelos dias úteis do mês pra tirar a média diária —
  // sem previsão de rendimento cadastrada, omite o bloco (em vez de "0,00")
  let rendimento = null;
  if(rendimentoPrevisto > 0){
    const [ano, mes] = mesRef.split('-').map(Number);
    const diasUteis = diasUteisNoMes(ano, mes);
    if(diasUteis > 0){
      rendimento = { porDia: rendimentoPrevisto/diasUteis, noMes: rendimentoPrevisto, diasUteis };
    }
  }

  // parcelas das provisões previstas pro mês: saem da sobra antes de investir
  const provisoes = computeProvisoesDoMes(mesRef, 'previsto');

  return { investido, saldoConta, ganhos, despesas, provisoes, rendimento };
}

const reciboOverlay = document.getElementById('reciboModalOverlay');
function openReciboModal(){
  const mesRef = currentMonth;
  const dados = coletarDadosRecibo(mesRef);
  if(dados.ganhos<=0 && dados.despesas<=0){
    showToast('erro: cadastre a previsão de ' + monthLabelOf(mesRef) + ' antes de gerar o recibo.');
    return;
  }
  const texto = gerarReciboTexto(mesRef, dados);
  document.getElementById('reciboTexto').textContent = texto;
  document.getElementById('reciboShareBtn').style.display = (navigator.share) ? '' : 'none';
  reciboOverlay.classList.add('open');
}
function closeReciboModal(){ reciboOverlay.classList.remove('open'); }
document.getElementById('btnGerarRecibo').addEventListener('click', openReciboModal);
document.getElementById('reciboModalClose').addEventListener('click', closeReciboModal);
reciboOverlay.addEventListener('click', (e)=>{ if(e.target===reciboOverlay) closeReciboModal(); });

document.getElementById('reciboCopyBtn').addEventListener('click', async ()=>{
  const texto = document.getElementById('reciboTexto').textContent;
  const btn = document.getElementById('reciboCopyBtn');
  try{
    await navigator.clipboard.writeText(texto);
    showToast('recibo copiado!');
    const original = btn.textContent;
    btn.textContent = 'copiado ✓';
    setTimeout(()=>{ btn.textContent = original; }, 1600);
  }catch(err){
    // sem permissão de clipboard (ex: fora de HTTPS/localhost) — deixa o
    // texto selecionado no modal pra copiar manualmente como alternativa
    const pre = document.getElementById('reciboTexto');
    const range = document.createRange();
    range.selectNodeContents(pre);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    showToast('erro: não consegui copiar automático — o texto já ficou selecionado, copia manualmente (Ctrl/Cmd+C).');
  }
});

document.getElementById('reciboShareBtn').addEventListener('click', async ()=>{
  const texto = document.getElementById('reciboTexto').textContent;
  try{
    await navigator.share({ text: texto });
  }catch(err){
    // usuário cancelou o compartilhamento nativo — não é um erro real, ignora
  }
});

/* ---------------- Observação do mês (Painel) ---------------- */
// texto livre por mês (currentMonth), pra registrar imprevisto/mudança que
// fugiu do padrão — some o botão "+" e vira um card grande quando preenchida
function renderMonthNote(){
  const note = state.monthNotes[currentMonth];
  const btnEl = document.getElementById('btnAddMonthNote');
  const cardEl = document.getElementById('monthNoteCard');
  if(note){
    btnEl.style.display = 'none';
    cardEl.style.display = 'block';
    document.getElementById('monthNoteText').textContent = note;
  } else {
    btnEl.style.display = '';
    cardEl.style.display = 'none';
  }
}

const monthNoteOverlay = document.getElementById('monthNoteModalOverlay');
function openMonthNoteModal(){
  document.getElementById('monthNoteInput').value = state.monthNotes[currentMonth] || '';
  monthNoteOverlay.classList.add('open');
  setTimeout(()=> document.getElementById('monthNoteInput').focus(), 60);
}
function closeMonthNoteModal(){ monthNoteOverlay.classList.remove('open'); }
document.getElementById('btnAddMonthNote').addEventListener('click', openMonthNoteModal);
document.getElementById('btnEditMonthNote').addEventListener('click', openMonthNoteModal);
document.getElementById('monthNoteModalClose').addEventListener('click', closeMonthNoteModal);
document.getElementById('monthNoteCancel').addEventListener('click', closeMonthNoteModal);
monthNoteOverlay.addEventListener('click', (e)=>{ if(e.target===monthNoteOverlay) closeMonthNoteModal(); });

guardAsyncClick(document.getElementById('monthNoteSaveBtn'), async ()=>{
  const texto = document.getElementById('monthNoteInput').value.trim();
  if(!texto){ showToast('erro: escreva alguma coisa antes de salvar.'); return; }
  const month = currentMonth;
  const hadNote = Object.prototype.hasOwnProperty.call(state.monthNotes, month);
  const oldVal = state.monthNotes[month];
  pushUndo(async ()=>{
    if(hadNote){
      state.monthNotes[month] = oldVal;
      try{ await dbSetMonthNote(month, oldVal); }catch(err){}
    } else {
      delete state.monthNotes[month];
      try{ await dbDeleteMonthNote(month); }catch(err){}
    }
    await persistMonthNotes();
    renderMonthNote();
  });
  state.monthNotes[month] = texto;
  try{ await dbSetMonthNote(month, texto); }catch(err){ showToast('erro ao salvar: '+(err.message||'')); }
  await persistMonthNotes();
  closeMonthNoteModal();
  renderMonthNote();
  showToast('tintin! observação salva', true);
});

guardAsyncClick(document.getElementById('btnDeleteMonthNote'), async ()=>{
  const month = currentMonth;
  const ok = await showDialog({title:'excluir observação', message:'excluir a observação desse mês?', okLabel:'excluir'});
  if(!ok) return;
  const oldVal = state.monthNotes[month];
  pushUndo(async ()=>{
    state.monthNotes[month] = oldVal;
    try{ await dbSetMonthNote(month, oldVal); }catch(err){}
    await persistMonthNotes();
    renderMonthNote();
  });
  delete state.monthNotes[month];
  try{ await dbDeleteMonthNote(month); }catch(err){ showToast('erro ao excluir: '+(err.message||'')); }
  await persistMonthNotes();
  renderMonthNote();
  showToast('observação excluída', true);
});

/* ---------------- Histórico de edições (audit log) ---------------- */
const historicoOverlay = document.getElementById('historicoModalOverlay');
function fmtDateTimeBR(iso){
  const d = new Date(iso);
  return d.toLocaleDateString('pt-BR') + ' às ' + d.toLocaleTimeString('pt-BR', {hour:'2-digit', minute:'2-digit'});
}
async function openHistoricoModal(){
  historicoOverlay.classList.add('open');
  const listEl = document.getElementById('historicoList');
  listEl.innerHTML = '<div class="historico-empty">carregando...</div>';
  try{
    const entries = await dbListAuditLog();
    listEl.innerHTML = entries.length
      ? entries.map(e=>`
        <div class="historico-item">
          <div class="h-desc">${escapeHtml(e.description)}</div>
          <div class="h-when">${fmtDateTimeBR(e.created_at)}</div>
        </div>`).join('')
      : '<div class="historico-empty">nenhuma ação registrada ainda.</div>';
  }catch(err){
    listEl.innerHTML = '<div class="historico-empty">erro ao carregar o histórico — tenta de novo.</div>';
  }
}
function closeHistoricoModal(){ historicoOverlay.classList.remove('open'); }
document.getElementById('btnHistoricoEdicoes').addEventListener('click', openHistoricoModal);
document.getElementById('historicoModalClose').addEventListener('click', closeHistoricoModal);
historicoOverlay.addEventListener('click', (e)=>{ if(e.target===historicoOverlay) closeHistoricoModal(); });

function renderBar(){
  const months = [];
  let m = currentMonth;
  for(let i=0;i<6;i++){ months.unshift(m); m = shiftMonth(m,-1); }
  const receitas = months.map(ym=> txForMonth(ym).filter(t=>t.type==='receita' && t.category!==catInvestimento()).reduce((s,t)=>s+t.amount,0));
  const despesas = months.map(ym=> txForMonth(ym).filter(t=>t.type==='despesa' && t.category!==catInvestimento()).reduce((s,t)=>s+t.amount,0));
  const resultado = months.map((ym,i)=> receitas[i]-despesas[i]);
  const ctx = document.getElementById('barChart').getContext('2d');
  if(barChart) barChart.destroy();
  barChart = new Chart(ctx, {
    type:'bar',
    data:{
      labels: months.map(ym=>monthLabelOf(ym).split(' de ')[0].slice(0,3)),
      datasets:[
        { label:'receitas', data:receitas, backgroundColor:'#8FE0A8', borderRadius:8, maxBarThickness:34 },
        { label:'despesas', data:despesas, backgroundColor:'#F4622C', borderRadius:8, maxBarThickness:34 },
        { label:'resultado do mês', data:resultado, type:'line', borderColor:'#10231A', backgroundColor:'#10231A', borderWidth:2.5, pointRadius:3, pointBackgroundColor:'#10231A', tension:0.3, fill:false, order:0 }
      ]
    },
    options:{
      maintainAspectRatio:false,
      plugins:{ legend:{ position:'bottom', labels:{ usePointStyle:true, boxWidth:8, font:{family:'Inter'} } } },
      scales:{ y:{ ticks:{ callback:(v)=> 'R$'+v/1000+'k' }, grid:{ color:'#F0EAD9' } }, x:{ grid:{ display:false } } }
    }
  });
}
function renderInvestidoChart(){
  const months = [];
  let m = currentMonth;
  for(let i=0;i<6;i++){ months.unshift(m); m = shiftMonth(m,-1); }
  const today = todayISO();
  const data = months.map(ym=>{
    const asOf = (ym===today.slice(0,7)) ? today : lastDayOfMonth(ym);
    return computeValorInvestidoAsOf(asOf);
  });
  const dataMin = Math.min(...data);
  const dataMax = Math.max(...data);
  const range = dataMax - dataMin;
  const pad = range > 0 ? range * 0.25 : Math.max(dataMax * 0.02, 50);
  const ctx = document.getElementById('investidoChart').getContext('2d');
  if(investidoChart) investidoChart.destroy();
  investidoChart = new Chart(ctx, {
    type:'line',
    data:{
      labels: months.map(ym=>monthLabelOf(ym).split(' de ')[0].slice(0,3)),
      datasets:[
        { label:'valor investido', data, borderColor:'#C6F135', backgroundColor:'rgba(198,241,53,0.25)', borderWidth:2.5, pointRadius:3, pointBackgroundColor:'#C6F135', tension:0.3, fill:true }
      ]
    },
    options:{
      maintainAspectRatio:false,
      plugins:{ legend:{ display:false } },
      scales:{
        y:{ suggestedMin: dataMin - pad, suggestedMax: dataMax + pad, ticks:{ callback:(v)=> 'R$'+v/1000+'k' }, grid:{ color:'#F0EAD9' } },
        x:{ grid:{ display:false } }
      }
    }
  });
}

/* ---------------- Investimentos ---------------- */
// contribuição de uma transação pro valor investido, só pra exibição de sinal
// no extrato — espelha a mesma convenção usada em computeValorInvestidoAsOf,
// sem alterar aquela função.
function investContribution(t){
  if(t.category===catInvestimento()) return t.type==='despesa' ? t.amount : -t.amount;
  if(t.category===catRendimento()) return t.type==='receita' ? t.amount : -t.amount;
  return 0;
}
function computeInvestBreakdown(){
  const today = todayISO();
  let aporte = state.investedBase || 0;
  let rendimento = 0;
  state.transactions.forEach(t=>{
    if(t.category===catInvestimento() && t.date<=today){
      aporte += (t.type==='despesa' ? t.amount : -t.amount);
    }
    if(t.category===catRendimento() && t.type==='receita' && t.date<=today && t.date>=RENDIMENTO_AUTO_CUTOFF){
      rendimento += t.amount;
    }
  });
  return { aporte, rendimento };
}
function renderInvestimentosChart(){
  const sortedMonths = allMonthsSorted();
  const today = todayISO();
  const lastMonth = today.slice(0,7);
  const firstMonth = sortedMonths[0] || lastMonth;
  const months = [];
  let m = firstMonth;
  while(m <= lastMonth){ months.push(m); m = shiftMonth(m, 1); }
  const data = months.map(ym=>{
    const asOf = (ym===lastMonth) ? today : lastDayOfMonth(ym);
    return computeValorInvestidoAsOf(asOf);
  });
  const dataMin = Math.min(...data);
  const dataMax = Math.max(...data);
  const range = dataMax - dataMin;
  const pad = range > 0 ? range * 0.15 : Math.max(dataMax * 0.02, 50);
  const monthAbbrev = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
  const labels = months.map(ym=>{
    const [y,mm] = ym.split('-');
    return monthAbbrev[parseInt(mm,10)-1]+'/'+y.slice(2);
  });
  const ctx = document.getElementById('investimentosChart').getContext('2d');
  if(investimentosChart) investimentosChart.destroy();
  investimentosChart = new Chart(ctx, {
    type:'line',
    data:{
      labels,
      datasets:[
        { label:'valor investido', data, borderColor:'#C6F135', backgroundColor:'rgba(198,241,53,0.22)', borderWidth:2.5, pointRadius: months.length>18?0:3, pointBackgroundColor:'#C6F135', tension:0.3, fill:true }
      ]
    },
    options:{
      maintainAspectRatio:false,
      plugins:{ legend:{ display:false } },
      scales:{
        y:{ suggestedMin: dataMin - pad, suggestedMax: dataMax + pad, ticks:{ callback:(v)=> 'R$'+v/1000+'k' }, grid:{ color:'#F0EAD9' } },
        x:{ grid:{ display:false }, ticks:{ maxRotation:0, autoSkip:true, maxTicksLimit:12 } }
      }
    }
  });
}
function renderInvestHistory(){
  const items = state.transactions
    .filter(t=> t.category===catInvestimento() || t.category===catRendimento())
    .slice()
    .sort((a,b)=> b.date.localeCompare(a.date));
  const list = document.getElementById('investHistoryList');
  if(items.length===0){
    list.innerHTML = `<div class="prev-empty">nenhuma movimentação registrada ainda</div>`;
    return;
  }
  list.innerHTML = items.map(t=>{
    const contribution = investContribution(t);
    const sign = contribution>=0 ? 'pos' : 'neg';
    const amtText = contribution>=0 ? '+'+fmtBRL(contribution) : fmtBRL(contribution);
    return `<div class="invest-history-row">
      <span class="ihdate">${fmtDate(t.date).slice(0,5)}</span>
      <span class="ihdesc">${escapeHtml(t.desc)}<span class="ihcat">${escapeHtml(t.category)}</span></span>
      <span class="ihamt ${sign}">${amtText}</span>
      <button type="button" class="icon-btn" onclick="openInvestEditModal('${t.id}')" aria-label="editar">
        <svg viewBox="0 0 24 24" fill="none"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
      </button>
      <button type="button" class="icon-btn danger" onclick="deleteInvestTx('${t.id}')" aria-label="excluir">
        <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-7 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      </button>
    </div>`;
  }).join('');
}
window.deleteInvestTx = async function(id){
  const item = state.transactions.find(t=>t.id===id);
  if(!item) return;
  const ok = await showDialog({title:'excluir movimentação', message:`excluir "${item.desc}" (${fmtBRL(item.amount)})?`, okLabel:'excluir'});
  if(!ok) return;
  pushUndo();
  state.transactions = state.transactions.filter(t=>t.id!==id);
  await persistTx();
  renderDashboard();
  renderInvestimentos();
  showToast('movimentação excluída', true);
};
function renderInvestimentos(){
  document.getElementById('investHeroValue').textContent = fmtBRL(computeValorInvestido());
  const { aporte, rendimento } = computeInvestBreakdown();
  document.getElementById('investAporteValue').textContent = fmtBRL(aporte);
  document.getElementById('investRendimentoValue').textContent = fmtBRL(rendimento);
  const total = aporte + rendimento;
  const rendimentoPct = total>0 ? Math.max(0, Math.min(100, rendimento/total*100)) : 0;
  document.getElementById('investBreakdownBarFill').style.width = rendimentoPct+'%';
  renderInvestimentosChart();
  renderInvestHistory();
}

/* --- aportar (aporte manual) --- */
const aportarOverlay = document.getElementById('aportarModalOverlay');
function openAportarModal(){
  document.getElementById('aportarMonth').value = todayISO().slice(0,7);
  document.getElementById('aportarAmount').value = '';
  [document.getElementById('aportarMonth'), document.getElementById('aportarAmount')].forEach(el=>el.classList.remove('invalid'));
  aportarOverlay.classList.add('open');
  setTimeout(()=>document.getElementById('aportarAmount').focus(), 60);
}
function closeAportarModal(){ aportarOverlay.classList.remove('open'); }
document.getElementById('btnAportar').addEventListener('click', openAportarModal);
document.getElementById('aportarModalClose').addEventListener('click', closeAportarModal);
document.getElementById('aportarCancel').addEventListener('click', closeAportarModal);
aportarOverlay.addEventListener('click', (e)=>{ if(e.target===aportarOverlay) closeAportarModal(); });
guardAsyncClick(document.getElementById('aportarSaveBtn'), async ()=>{
  const monthEl = document.getElementById('aportarMonth');
  const amountEl = document.getElementById('aportarAmount');
  [monthEl, amountEl].forEach(el=>el.classList.remove('invalid'));
  const month = monthEl.value;
  const amount = parseAmount(amountEl.value);
  const invalids = [];
  if(!month) invalids.push(monthEl);
  if(amountEl.value==='' || isNaN(amount) || amount<=0) invalids.push(amountEl);
  if(invalids.length){
    invalids.forEach(el=>el.classList.add('invalid'));
    invalids[0].focus();
    showToast('preencha os campos destacados em laranja');
    return;
  }
  pushUndo();
  const today = todayISO();
  // se for o mês atual, usa a data de hoje; em outros meses, usa o DIA 1 —
  // segue o fluxo real: fecha o mês, aporta a sobra no dia 1 do mês seguinte
  const aporteDate = (month===today.slice(0,7)) ? today : month+'-01';
  state.transactions.push({
    id: crypto.randomUUID(),
    date: aporteDate,
    desc: 'Aporte manual',
    category: catInvestimento(),
    type: 'despesa',
    amount,
    tags: ['aporte-manual']
  });
  await persistTx();
  closeAportarModal();
  renderDashboard();
  renderInvestimentos();
  showToast('tintin! aporte registrado', true);
});

/* --- retirar (resgate manual) --- */
const retirarOverlay = document.getElementById('retirarModalOverlay');
function openRetirarModal(){
  document.getElementById('retirarMonth').value = todayISO().slice(0,7);
  document.getElementById('retirarAmount').value = '';
  [document.getElementById('retirarMonth'), document.getElementById('retirarAmount')].forEach(el=>el.classList.remove('invalid'));
  retirarOverlay.classList.add('open');
  setTimeout(()=>document.getElementById('retirarAmount').focus(), 60);
}
function closeRetirarModal(){ retirarOverlay.classList.remove('open'); }
document.getElementById('btnRetirar').addEventListener('click', openRetirarModal);
document.getElementById('retirarModalClose').addEventListener('click', closeRetirarModal);
document.getElementById('retirarCancel').addEventListener('click', closeRetirarModal);
retirarOverlay.addEventListener('click', (e)=>{ if(e.target===retirarOverlay) closeRetirarModal(); });
guardAsyncClick(document.getElementById('retirarSaveBtn'), async ()=>{
  const monthEl = document.getElementById('retirarMonth');
  const amountEl = document.getElementById('retirarAmount');
  [monthEl, amountEl].forEach(el=>el.classList.remove('invalid'));
  const month = monthEl.value;
  const amount = parseAmount(amountEl.value);
  const invalids = [];
  if(!month) invalids.push(monthEl);
  if(amountEl.value==='' || isNaN(amount) || amount<=0) invalids.push(amountEl);
  if(invalids.length){
    invalids.forEach(el=>el.classList.add('invalid'));
    invalids[0].focus();
    showToast('preencha os campos destacados em laranja');
    return;
  }
  pushUndo();
  const today = todayISO();
  // mesma regra do aporte: mês atual usa a data de hoje, outros meses usam o dia 1
  const retiradaDate = (month===today.slice(0,7)) ? today : month+'-01';
  state.transactions.push({
    id: crypto.randomUUID(),
    date: retiradaDate,
    desc: 'Retirada de investimento',
    category: catInvestimento(),
    type: 'receita', // receita na categoria "Investimento" = resgate, reduz o valor investido (mesma convenção de computeValorInvestidoAsOf)
    amount,
    tags: ['retirada-manual']
  });
  await persistTx();
  closeRetirarModal();
  renderDashboard();
  renderInvestimentos();
  showToast('tintin! retirada registrada', true);
});

/* --- editar movimentação (histórico de Investimentos) --- */
const investEditOverlay = document.getElementById('investEditModalOverlay');
let editingInvestTxId = null;
window.openInvestEditModal = function(id){
  const item = state.transactions.find(t=>t.id===id);
  if(!item) return;
  editingInvestTxId = id;
  document.getElementById('investEditTitle').textContent = `editar "${item.desc}"`;
  document.getElementById('investEditMonth').value = item.date.slice(0,7);
  document.getElementById('investEditAmount').value = item.amount.toFixed(2).replace('.', ',');
  [document.getElementById('investEditMonth'), document.getElementById('investEditAmount')].forEach(el=>el.classList.remove('invalid'));
  investEditOverlay.classList.add('open');
  setTimeout(()=>document.getElementById('investEditAmount').focus(), 60);
};
function closeInvestEditModal(){ investEditOverlay.classList.remove('open'); editingInvestTxId = null; }
document.getElementById('investEditModalClose').addEventListener('click', closeInvestEditModal);
document.getElementById('investEditCancel').addEventListener('click', closeInvestEditModal);
investEditOverlay.addEventListener('click', (e)=>{ if(e.target===investEditOverlay) closeInvestEditModal(); });
guardAsyncClick(document.getElementById('investEditSaveBtn'), async ()=>{
  const monthEl = document.getElementById('investEditMonth');
  const amountEl = document.getElementById('investEditAmount');
  [monthEl, amountEl].forEach(el=>el.classList.remove('invalid'));
  const month = monthEl.value;
  const amount = parseAmount(amountEl.value);
  const invalids = [];
  if(!month) invalids.push(monthEl);
  if(amountEl.value==='' || isNaN(amount) || amount<=0) invalids.push(amountEl);
  if(invalids.length){
    invalids.forEach(el=>el.classList.add('invalid'));
    invalids[0].focus();
    showToast('preencha os campos destacados em laranja');
    return;
  }
  const item = state.transactions.find(t=>t.id===editingInvestTxId);
  if(!item){ closeInvestEditModal(); return; }
  pushUndo();
  const today = todayISO();
  // mesma regra usada em aportar/retirar: mês atual usa a data de hoje, outros meses usam o dia 1
  item.date = (month===today.slice(0,7)) ? today : month+'-01';
  item.amount = amount;
  await persistTx();
  closeInvestEditModal();
  renderDashboard();
  renderInvestimentos();
  showToast('tintin! movimentação atualizada', true);
});

/* --- simular patrimônio futuro --- */
// pura função de cálculo: reusa computeValorInvestido() como ponto de partida
// e computeBudgetTotal() mês a mês — não mexe em nenhuma das duas.
function computeSimulacaoPatrimonio(startMonth, endMonth){
  const startValue = computeValorInvestido();
  const months = [];
  let m = startMonth;
  while(m <= endMonth){
    // segue o mesmo método do card "economia do mês" do painel: a receita prevista
    // do mês M financia o teto de gasto do mês SEGUINTE (M+1) — não é M contra ele mesmo.
    const nextM = shiftMonth(m, 1);
    const receita = computeBudgetTotal(m, 'receita');
    const despesaProximo = computeBudgetTotal(nextM, 'despesa');
    const hasPrevisao = receita>0 || despesaProximo>0;
    // o que vai pra caixinha das provisões nesse mês não vira investimento
    const provisoes = computeProvisoesDoMes(m, 'previsto');
    months.push({ month:m, economia: receita-despesaProximo-provisoes, provisoes, hasPrevisao });
    m = nextM;
  }
  const total = months.reduce((acc,mo)=> acc + (mo.hasPrevisao ? mo.economia : 0), startValue);
  const missingCount = months.filter(mo=>!mo.hasPrevisao).length;
  return { startValue, startMonth, endMonth, months, total, missingCount };
}

const simOverlay = document.getElementById('simModalOverlay');
let simStartMonth = null;
let simCustomMonth = null;

function updateSimRangeLabels(){
  document.getElementById('simStartLabel').textContent = monthLabelOf(simStartMonth);
  document.getElementById('simCustomLabel').textContent = monthLabelOf(simCustomMonth);
}
function openSimModal(){
  document.getElementById('simIntro').style.display = '';
  document.getElementById('simResult').style.display = 'none';
  simStartMonth = todayISO().slice(0,7);
  simCustomMonth = shiftMonth(simStartMonth, 1);
  updateSimRangeLabels();
  simOverlay.classList.add('open');
}
function closeSimModal(){ simOverlay.classList.remove('open'); }
document.getElementById('btnSimular').addEventListener('click', openSimModal);
document.getElementById('simModalClose').addEventListener('click', closeSimModal);
simOverlay.addEventListener('click', (e)=>{ if(e.target===simOverlay) closeSimModal(); });

document.getElementById('simStartPrev').addEventListener('click', ()=>{
  const minMonth = todayISO().slice(0,7);
  const prev = shiftMonth(simStartMonth, -1);
  if(prev < minMonth) return; // não simula pra trás do mês atual
  simStartMonth = prev;
  updateSimRangeLabels();
});
document.getElementById('simStartNext').addEventListener('click', ()=>{
  simStartMonth = shiftMonth(simStartMonth, 1);
  if(simStartMonth > simCustomMonth) simCustomMonth = simStartMonth; // arrasta o fim junto se precisar
  updateSimRangeLabels();
});
document.getElementById('simCustomPrev').addEventListener('click', ()=>{
  const prev = shiftMonth(simCustomMonth, -1);
  if(prev < simStartMonth) return; // não deixa o fim ficar antes do início
  simCustomMonth = prev;
  updateSimRangeLabels();
});
document.getElementById('simCustomNext').addEventListener('click', ()=>{
  simCustomMonth = shiftMonth(simCustomMonth, 1);
  updateSimRangeLabels();
});
document.getElementById('simCustomBtn').addEventListener('click', ()=> renderSimResult(simStartMonth, simCustomMonth));
document.getElementById('simShortcutYear').addEventListener('click', ()=>{ const s=todayISO().slice(0,7); renderSimResult(s, todayISO().slice(0,4)+'-12'); });
document.getElementById('simShortcut3').addEventListener('click', ()=>{ const s=todayISO().slice(0,7); renderSimResult(s, shiftMonth(s,3)); });
document.getElementById('simShortcut6').addEventListener('click', ()=>{ const s=todayISO().slice(0,7); renderSimResult(s, shiftMonth(s,6)); });

function renderSimResult(startMonth, endMonth){
  const sim = computeSimulacaoPatrimonio(startMonth, endMonth);
  // soma só do que o período em si deve gerar, sem contar o que já está investido
  // hoje — derivado dos mesmos números que computeSimulacaoPatrimonio já calculou.
  const periodSum = sim.total - sim.startValue;
  const startLabel = monthLabelOf(startMonth);
  const endLabel = monthLabelOf(endMonth);
  const periodLabel = startLabel===endLabel ? startLabel : `${startLabel} até ${endLabel}`;
  const warningHtml = sim.missingCount>0
    ? `<div class="sim-warning">faltam ${sim.missingCount} ${sim.missingCount===1?'mês':'meses'} sem previsão cadastrada — a simulação considera só os meses já planejados.</div>`
    : '';
  const monthRowsHtml = sim.months.map(mo=>`
    <div class="sim-month-row${mo.hasPrevisao?'':' empty'}">
      <span>${monthLabelOf(mo.month)}</span>
      <span class="smv">${mo.hasPrevisao ? fmtBRL(mo.economia) : 'sem previsão'}${mo.hasPrevisao && mo.provisoes>0 ? `<span class="sim-prov-note">já separado ${fmtBRL(mo.provisoes)} pras provisões</span>` : ''}</span>
    </div>`).join('');
  document.getElementById('simIntro').style.display = 'none';
  const resultEl = document.getElementById('simResult');
  resultEl.style.display = '';
  resultEl.innerHTML = `
    <div class="sim-result-label">patrimônio projetado (${periodLabel})</div>
    <div class="sim-result-value">${fmtBRL(sim.total)}</div>
    <p class="sim-result-context">considerando o que você planejou nesse período, é isso que seu patrimônio investido deve valer no fim de ${endLabel}.</p>
    <div class="sim-result-secondary">
      <div class="sim-result-secondary-label">só o que ${periodLabel} deve gerar (sem contar o que você já tem investido hoje)</div>
      <div class="sim-result-secondary-value ${periodSum>=0?'pos':'neg'}">${periodSum>=0?'+':''}${fmtBRL(periodSum)}</div>
    </div>
    ${warningHtml}
    <div class="sim-month-list">${monthRowsHtml}</div>
    <div class="modal-actions">
      <button type="button" class="btn-secondary" id="simBack">simular outro período</button>
      <button type="button" class="btn-primary" id="simDone">fechar</button>
    </div>`;
  document.getElementById('simBack').addEventListener('click', ()=>{
    document.getElementById('simIntro').style.display = '';
    resultEl.style.display = 'none';
  });
  document.getElementById('simDone').addEventListener('click', closeSimModal);
}

/* ---------------- Provisões (caixinhas pra gastos grandes previstos) ---------------- */
// Pra cada gasto grande que já se sabe que vem (Páscoa, IPVA, casamento...), a
// pessoa separa um pouco por mês até a data, numa caixinha fora do investimento.
// - parcela guardada  = movimento 'parcela' gravado no mês (o "check")
// - parcela pendente  = NÃO é gravada: é calculada na hora como
//                       (valor total - já guardado) ÷ meses que ainda faltam,
//                       então um valor avulso (13º, férias...) já redistribui sozinho
// - 'uso'             = o gasto chegou e foi pago com o dinheiro da caixinha;
//                       não entra no Realizado nem no teto do mês
// O que vai pra caixinha num mês sai da "economia do mês" (a sobra que vira
// investimento) — ver computeProvisoesDoMes(), usada no painel, PDF, recibo e simulação.
function monthsBetween(a, b){
  const out = [];
  let m = a;
  while(m <= b){ out.push(m); m = shiftMonth(m, 1); }
  return out;
}
function monthShortLabel(ym){
  const ab = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
  const [y,m] = ym.split('-');
  return ab[Number(m)-1]+'/'+y.slice(2);
}
function computeProvisionStatus(p){
  const r2 = v => Math.round(v*100)/100;
  const ymAtual = todayISO().slice(0,7);
  const movs = state.provisionMovements.filter(m=>m.provisionId===p.id);
  const guardado = r2(movs.filter(m=>m.kind!=='uso').reduce((s,m)=>s+m.amount,0));
  const usado = r2(movs.filter(m=>m.kind==='uso').reduce((s,m)=>s+m.amount,0));
  const saldo = r2(guardado - usado);
  const falta = Math.max(0, r2(p.target - guardado));
  const concluida = usado > 0; // o gasto já chegou e foi pago com a caixinha
  const feitasPorMes = {};
  movs.filter(m=>m.kind==='parcela').forEach(m=>{ (feitasPorMes[m.month] = feitasPorMes[m.month] || []).push(m); });
  const meses = monthsBetween(p.startMonth, p.dueMonth);
  const pendentes = concluida ? [] : meses.filter(m=>!feitasPorMes[m] && m>=ymAtual);
  const valorParcela = (pendentes.length && falta>0) ? falta/pendentes.length : 0;
  const parcelas = meses.map(m=>{
    const feitas = feitasPorMes[m];
    if(feitas) return { month:m, status:'feita', amount: r2(feitas.reduce((s,x)=>s+x.amount,0)), movs: feitas };
    if(pendentes.includes(m)) return { month:m, status: valorParcela>0 ? 'pendente' : 'sobrando', amount: valorParcela };
    return { month:m, status:'pulada', amount:0 };
  });
  // parcelas guardadas fora dos meses do plano (ex: plano editado depois) continuam valendo
  Object.keys(feitasPorMes).filter(m=>!meses.includes(m)).forEach(m=>{
    parcelas.push({ month:m, status:'feita', amount: r2(feitasPorMes[m].reduce((s,x)=>s+x.amount,0)), movs: feitasPorMes[m], foraDoPlano:true });
  });
  parcelas.sort((a,b)=>a.month.localeCompare(b.month));
  const avulsos = movs.filter(m=>m.kind==='avulso');
  const usos = movs.filter(m=>m.kind==='uso');
  const atrasada = !concluida && falta>0 && pendentes.length===0; // passou do prazo e ainda falta
  return { guardado, usado, saldo, falta, concluida, parcelas, pendentes, valorParcela, avulsos, usos, atrasada };
}
// quanto vai pra caixinha das provisões no mês `ym` (sai da sobra que viraria investimento)
// 'realizado' = só o que já foi guardado (parcelas marcadas + avulsos daquele mês)
// 'previsto'  = guardado + parcelas ainda pendentes previstas pra aquele mês
function computeProvisoesDoMes(ym, modo){
  let total = state.provisionMovements
    .filter(m=>m.month===ym && m.kind!=='uso')
    .reduce((s,m)=>s+m.amount, 0);
  if(modo==='previsto'){
    state.provisions.forEach(p=>{
      const st = computeProvisionStatus(p);
      if(st.pendentes.includes(ym)) total += st.valorParcela;
    });
  }
  return Math.round(total*100)/100;
}

// funcionalidade em teste: só aparece pras contas com profiles.provisoes_enabled = true.
// Pras demais, a aba some e nada muda nos cálculos (não há provisões carregadas).
function applyProvisoesFlag(){
  document.querySelectorAll('[data-tab="provisoes"]').forEach(b=>{ b.style.display = state.provisoesEnabled ? '' : 'none'; });
  const view = document.getElementById('view-provisoes');
  if(!state.provisoesEnabled && view && view.classList.contains('active')) selectTab('dashboard');
}
function renderProvisoes(){
  if(!state.provisoesEnabled) return;
  const aviso = document.getElementById('provAviso');
  aviso.innerHTML = state.provisoesAvailable ? '' :
    `<div class="sim-warning">as provisões ainda não estão ativas no banco de dados — rode o arquivo <b>supabase-schema/add-provisoes.sql</b> no SQL Editor do Supabase e recarregue a página.</div>`;
  document.getElementById('btnNovaProvisao').disabled = !state.provisoesAvailable;

  const ymAtual = todayISO().slice(0,7);
  const lista = state.provisions.slice().sort((a,b)=>a.dueMonth.localeCompare(b.dueMonth) || a.name.localeCompare(b.name));
  const status = new Map(lista.map(p=>[p.id, computeProvisionStatus(p)]));
  const ativas = lista.filter(p=>!status.get(p.id).concluida);

  // hero: real (dinheiro na caixinha hoje) x objetivo (soma das metas em aberto)
  const real = lista.reduce((s,p)=>s+status.get(p.id).saldo, 0);
  const objetivo = ativas.reduce((s,p)=>s+p.target, 0);
  const faltaTotal = ativas.reduce((s,p)=>s+status.get(p.id).falta, 0);
  const ultimoMes = ativas.length ? ativas[ativas.length-1].dueMonth : null;
  document.getElementById('provHeroReal').textContent = fmtBRL(real);
  document.getElementById('provHeroMeta').textContent = fmtBRL(objetivo);
  document.getElementById('provHeroMetaNote').textContent = ultimoMes ? `até ${monthLabelOf(ultimoMes)}` : 'nenhuma provisão em aberto';
  const doMes = computeProvisoesDoMes(ymAtual, 'previsto');
  const jaGuardadoMes = computeProvisoesDoMes(ymAtual, 'realizado');
  document.getElementById('provHeroMes').innerHTML = ativas.length
    ? `separar em ${monthLabelOf(ymAtual).split(' de ')[0]}: <b>${fmtBRL(doMes)}</b>` + (jaGuardadoMes>0 ? ` · já guardado ${fmtBRL(jaGuardadoMes)}` : '') + (faltaTotal>0 ? ` · faltam ${fmtBRL(faltaTotal)} no total` : '')
    : 'crie uma provisão pra cada gasto grande que já sabe que vem';

  // plano mês a mês: quanto sai da sobra de cada mês pra caixinha (= quanto deixa de ir pro investimento)
  const planoEl = document.getElementById('provPlanoMensal');
  const planoPanel = document.getElementById('provPlanoPanel');
  if(!ativas.length){
    planoPanel.style.display = 'none';
  } else {
    planoPanel.style.display = '';
    const fim = ativas.reduce((mx,p)=>p.dueMonth>mx?p.dueMonth:mx, ymAtual);
    planoEl.innerHTML = monthsBetween(ymAtual, fim).map(ym=>{
      const partes = [];
      let feito = true, total = 0;
      ativas.forEach(p=>{
        const parc = status.get(p.id).parcelas.find(x=>x.month===ym && (x.status==='feita' || x.status==='pendente'));
        if(!parc) return;
        total += parc.amount;
        if(parc.status!=='feita') feito = false;
        partes.push(`${escapeHtml(p.name)} ${fmtBRL(parc.amount)}`);
      });
      const avulsoMes = state.provisionMovements.filter(m=>m.month===ym && m.kind==='avulso').reduce((s,m)=>s+m.amount,0);
      if(avulsoMes>0){ total += avulsoMes; partes.push(`avulso ${fmtBRL(avulsoMes)}`); }
      if(total<=0) return '';
      return `<div class="sim-month-row prov-plano-row${feito?' feito':''}">
        <span>${monthLabelOf(ym)}${feito?' <span class="prov-ok">✓ guardado</span>':''}<span class="prov-plano-det">${partes.join(' · ')}</span></span>
        <span class="smv">${fmtBRL(total)}</span>
      </div>`;
    }).join('') || `<div class="prev-empty">nada a separar nos próximos meses</div>`;
  }

  // cards
  const listEl = document.getElementById('provList');
  if(!lista.length){
    listEl.innerHTML = state.provisoesAvailable ? `<div class="panel"><div class="prev-empty">nenhuma provisão ainda — ex: Páscoa, R$ 1.000 em março, guardando um pouco por mês até lá</div></div>` : '';
    return;
  }
  listEl.innerHTML = lista.map(p=>{
    const st = status.get(p.id);
    const pct = p.target>0 ? Math.max(0, Math.min(100, st.guardado/p.target*100)) : 0;
    let situacao;
    if(st.concluida) situacao = `<span class="prov-tag done">gasto pago com a caixinha</span>`;
    else if(st.falta<=0) situacao = `<span class="prov-tag done">meta atingida</span>`;
    else if(st.atrasada) situacao = `<span class="prov-tag late">prazo passou e faltam ${fmtBRL(st.falta)}</span>`;
    else situacao = `<span class="prov-tag">faltam ${fmtBRL(st.falta)}</span>`;
    const parcelasHtml = st.parcelas.map(x=>{
      const clickable = !st.concluida && (x.status==='feita' || x.status==='pendente' || x.status==='pulada');
      const label = (x.status==='feita' || x.status==='pendente') ? fmtBRL(x.amount)
        : x.status==='pulada' ? 'não guardado'
        : '—';
      const title = x.status==='feita' ? 'guardado — toque pra desmarcar' : x.status==='pulada' ? 'mês passou sem guardar — toque se guardou' : 'toque quando guardar';
      return `<button type="button" class="prov-parcela ${x.status}" ${clickable?`onclick="toggleParcelaProvisao('${p.id}','${x.month}')"`:'disabled'} title="${title}">
        <span class="prov-check">${x.status==='feita'?'<svg viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>':''}</span>
        <span class="prov-parcela-mes">${monthShortLabel(x.month)}</span>
        <span class="prov-parcela-val">${label}</span>
      </button>`;
    }).join('');
    const extras = [
      ...st.avulsos.map(m=>({ m, sinal:'+', txt:`avulso${m.desc?' — '+escapeHtml(m.desc):''}`, cls:'pos' })),
      ...st.usos.map(m=>({ m, sinal:'−', txt:`usado${m.desc?' — '+escapeHtml(m.desc):''}`, cls:'neg' })),
    ].sort((a,b)=>a.m.month.localeCompare(b.m.month));
    const extrasHtml = extras.length ? `<div class="prov-extras">${extras.map(e=>`
      <div class="invest-history-row">
        <span class="ihdate">${monthShortLabel(e.m.month)}</span>
        <span class="ihdesc">${e.txt}</span>
        <span class="ihamt ${e.cls}">${e.sinal}${fmtBRL(e.m.amount)}</span>
        <button type="button" class="icon-btn danger" onclick="excluirMovimentoProvisao('${e.m.id}')" aria-label="excluir">
          <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-7 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
      </div>`).join('')}</div>` : '';
    const sobraHtml = (st.concluida && st.saldo>0)
      ? `<div class="prov-sobra">sobrou ${fmtBRL(st.saldo)} na caixinha — pode usar em outra provisão (valor avulso) ou aportar no investimento.</div>` : '';
    return `<div class="panel prov-card${st.concluida?' concluida':''}">
      <div class="prov-card-head">
        <div class="prov-card-title">
          <h3>${escapeHtml(p.name)}</h3>
          <div class="prov-card-sub">${fmtBRL(p.target)} em ${monthLabelOf(p.dueMonth)}</div>
        </div>
        <div class="prov-card-actions">
          <button type="button" class="icon-btn" onclick="openProvisaoModal('${p.id}')" aria-label="editar">
            <svg viewBox="0 0 24 24" fill="none"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
          </button>
          <button type="button" class="icon-btn danger" onclick="excluirProvisao('${p.id}')" aria-label="excluir">
            <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-7 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>
        </div>
      </div>
      <div class="prov-progress-row"><span>guardado <b>${fmtBRL(st.guardado)}</b> de ${fmtBRL(p.target)}</span>${situacao}</div>
      <div class="invest-breakdown-bar prov-bar"><div class="invest-breakdown-bar-fill" style="width:${pct}%;"></div></div>
      <div class="prov-parcelas">${parcelasHtml}</div>
      ${extrasHtml}
      ${sobraHtml}
      ${st.concluida ? '' : `<div class="prov-card-btns">
        <button type="button" class="btn-secondary" onclick="guardarAvulsoProvisao('${p.id}')">+ guardar valor avulso</button>
        <button type="button" class="btn-secondary" onclick="usarProvisao('${p.id}')">usar a caixinha</button>
      </div>`}
    </div>`;
  }).join('');
}

// grava uma ação da caixinha e recarrega as provisões do banco (fonte da verdade)
async function runProvisaoAction(fn, okMsg, auditMsg){
  persistInFlight++;
  try{
    await fn();
    const r = await dbListProvisions();
    if(!r.available) throw new Error('provisões indisponíveis no banco');
    state.provisions = r.provisions;
    state.provisionMovements = r.movements;
    state.provisoesAvailable = r.available;
    renderProvisoes();
    renderDashboard();
    if(auditMsg) dbLogAudit(auditMsg);
    if(okMsg) showToast(okMsg);
    return true;
  }catch(e){
    showToast('erro ao salvar provisão: '+(e.message||'tente novamente'));
    return false;
  }finally{
    persistInFlight--;
  }
}
function lerValorProvisao(raw){
  const v = parseAmount(raw);
  if(isNaN(v) || v<=0){ showToast('valor inválido'); return null; }
  return Math.round(v*100)/100;
}
const fmtInputProvisao = v => (Math.round(v*100)/100).toFixed(2).replace('.', ',');

window.toggleParcelaProvisao = async function(pid, ym){
  const p = state.provisions.find(x=>x.id===pid);
  if(!p) return;
  const st = computeProvisionStatus(p);
  const parc = st.parcelas.find(x=>x.month===ym);
  if(!parc) return;
  if(parc.status==='feita'){
    const ok = await showDialog({ title:'desmarcar parcela', message:`desmarcar a parcela de ${monthLabelOf(ym)} (${fmtBRL(parc.amount)}) de "${p.name}"? o valor volta pra sobra do mês.`, okLabel:'desmarcar' });
    if(!ok) return;
    await runProvisaoAction(async ()=>{ for(const m of parc.movs) await dbDeleteProvisionMovement(m.id); },
      'parcela desmarcada', `desmarcou parcela de ${monthLabelOf(ym)} (${fmtBRL(parc.amount)}) da provisão "${p.name}"`);
    return;
  }
  const sugerido = parc.status==='pendente' ? parc.amount : (st.falta>0 ? st.falta/(st.pendentes.length+1) : 0);
  const raw = await showDialog({ title:`guardar parcela — ${p.name}`, message:`quanto você separou pra "${p.name}" em ${monthLabelOf(ym)}? sai da sobra desse mês (não vai pro investimento).`, withInput:true, defaultValue: sugerido>0 ? fmtInputProvisao(sugerido) : '', okLabel:'guardado' });
  if(raw==null) return;
  const amount = lerValorProvisao(raw);
  if(amount==null) return;
  await runProvisaoAction(()=>dbCreateProvisionMovement({ provisionId:pid, kind:'parcela', month:ym, amount }),
    'tintin! parcela guardada', `guardou parcela de ${monthLabelOf(ym)} (${fmtBRL(amount)}) na provisão "${p.name}"`);
};
window.guardarAvulsoProvisao = async function(pid){
  const p = state.provisions.find(x=>x.id===pid);
  if(!p) return;
  const st = computeProvisionStatus(p);
  const ymAtual = todayISO().slice(0,7);
  const raw = await showDialog({ title:`valor avulso — ${p.name}`, message:`ex: parte do 13º, férias ou comissão. sai da sobra de ${monthLabelOf(ymAtual)} (no lugar de ir pro investimento) e as parcelas que faltam são recalculadas.${st.falta>0?` faltam ${fmtBRL(st.falta)}.`:''}`, withInput:true, defaultValue: st.falta>0 ? fmtInputProvisao(st.falta) : '', okLabel:'guardar' });
  if(raw==null) return;
  const amount = lerValorProvisao(raw);
  if(amount==null) return;
  await runProvisaoAction(()=>dbCreateProvisionMovement({ provisionId:pid, kind:'avulso', month:ymAtual, amount }),
    'tintin! valor guardado na caixinha', `guardou valor avulso de ${fmtBRL(amount)} na provisão "${p.name}"`);
};
window.usarProvisao = async function(pid){
  const p = state.provisions.find(x=>x.id===pid);
  if(!p) return;
  const st = computeProvisionStatus(p);
  const ymAtual = todayISO().slice(0,7);
  const raw = await showDialog({ title:`usar a caixinha — ${p.name}`, message:`o gasto chegou? informe quanto foi pago com o dinheiro da caixinha (tem ${fmtBRL(st.saldo)} guardado). esse gasto não entra no realizado nem no teto do mês.`, withInput:true, defaultValue: st.saldo>0 ? fmtInputProvisao(Math.min(st.saldo, p.target)) : '', okLabel:'registrar' });
  if(raw==null) return;
  let amount = lerValorProvisao(raw);
  if(amount==null) return;
  if(amount > st.saldo + 0.005){
    if(st.saldo<=0){ showToast('a caixinha está vazia — lance esse gasto no realizado'); return; }
    const ok = await showDialog({ title:'valor maior que a caixinha', message:`a caixinha tem ${fmtBRL(st.saldo)} e o gasto foi ${fmtBRL(amount)}. registre ${fmtBRL(st.saldo)} aqui e lance a diferença (${fmtBRL(amount-st.saldo)}) no realizado, pra ela contar no mês.`, okLabel:`registrar ${fmtBRL(st.saldo)}` });
    if(!ok) return;
    amount = st.saldo;
  }
  await runProvisaoAction(()=>dbCreateProvisionMovement({ provisionId:pid, kind:'uso', month:ymAtual, amount }),
    'tintin! gasto pago com a caixinha', `usou ${fmtBRL(amount)} da provisão "${p.name}"`);
};
window.excluirMovimentoProvisao = async function(mid){
  const m = state.provisionMovements.find(x=>x.id===mid);
  if(!m) return;
  const p = state.provisions.find(x=>x.id===m.provisionId);
  const tipo = m.kind==='uso' ? 'o uso' : 'o valor avulso';
  const ok = await showDialog({ title:'excluir movimentação', message:`excluir ${tipo} de ${fmtBRL(m.amount)} (${monthLabelOf(m.month)})${p?` de "${p.name}"`:''}?`, okLabel:'excluir' });
  if(!ok) return;
  await runProvisaoAction(()=>dbDeleteProvisionMovement(mid), 'movimentação excluída',
    `excluiu ${tipo} de ${fmtBRL(m.amount)} da provisão "${p?p.name:''}"`);
};
window.excluirProvisao = async function(pid){
  const p = state.provisions.find(x=>x.id===pid);
  if(!p) return;
  const st = computeProvisionStatus(p);
  const ok = await showDialog({ title:'excluir provisão', message:`excluir "${p.name}"?` + (st.saldo>0 ? ` o histórico dos ${fmtBRL(st.saldo)} guardados também é apagado (o dinheiro em si continua onde você guardou).` : ''), okLabel:'excluir' });
  if(!ok) return;
  await runProvisaoAction(()=>dbDeleteProvision(pid), 'provisão excluída', `excluiu a provisão "${p.name}" (${fmtBRL(p.target)})`);
};

/* --- criar/editar provisão --- */
const provOverlay = document.getElementById('provisaoModalOverlay');
let editingProvisaoId = null;
function updateProvisaoPreview(){
  const target = parseAmount(document.getElementById('provTarget').value);
  const start = document.getElementById('provStart').value;
  const due = document.getElementById('provDue').value;
  const el = document.getElementById('provPreview');
  if(!(target>0) || !start || !due){ el.textContent = ''; return; }
  if(due < start){ el.textContent = 'o mês do gasto precisa ser igual ou depois do início.'; return; }
  const n = monthsBetween(start, due).length;
  let guardado = 0;
  if(editingProvisaoId){
    const p = state.provisions.find(x=>x.id===editingProvisaoId);
    if(p) guardado = computeProvisionStatus(p).guardado;
  }
  el.textContent = guardado>0
    ? `já guardado ${fmtBRL(guardado)} · faltam ${fmtBRL(Math.max(0, target-guardado))}, divididos pelos meses que ainda não foram guardados`
    : `${n} ${n===1?'parcela':'parcelas'} de ${fmtBRL(target/n)} (de ${monthLabelOf(start)} a ${monthLabelOf(due)})`;
}
window.openProvisaoModal = function(id){
  editingProvisaoId = id || null;
  const p = id ? state.provisions.find(x=>x.id===id) : null;
  const ymAtual = todayISO().slice(0,7);
  document.getElementById('provModalTitle').textContent = p ? `editar "${p.name}"` : 'nova provisão';
  document.getElementById('provName').value = p ? p.name : '';
  document.getElementById('provTarget').value = p ? fmtInputProvisao(p.target) : '';
  document.getElementById('provStart').value = p ? p.startMonth : ymAtual;
  document.getElementById('provDue').value = p ? p.dueMonth : '';
  ['provName','provTarget','provStart','provDue'].forEach(i=>document.getElementById(i).classList.remove('invalid'));
  updateProvisaoPreview();
  provOverlay.classList.add('open');
  setTimeout(()=>document.getElementById('provName').focus(), 60);
};
function closeProvisaoModal(){ provOverlay.classList.remove('open'); editingProvisaoId = null; }
['provTarget','provStart','provDue'].forEach(i=>document.getElementById(i).addEventListener('input', updateProvisaoPreview));
document.getElementById('btnNovaProvisao').addEventListener('click', ()=>openProvisaoModal());
document.getElementById('provisaoModalClose').addEventListener('click', closeProvisaoModal);
document.getElementById('provisaoCancel').addEventListener('click', closeProvisaoModal);
provOverlay.addEventListener('click', (e)=>{ if(e.target===provOverlay) closeProvisaoModal(); });
guardAsyncClick(document.getElementById('provisaoSaveBtn'), async ()=>{
  const els = ['provName','provTarget','provStart','provDue'].map(i=>document.getElementById(i));
  els.forEach(el=>el.classList.remove('invalid'));
  const [nameEl, targetEl, startEl, dueEl] = els;
  const name = nameEl.value.trim();
  const target = parseAmount(targetEl.value);
  const startMonth = startEl.value, dueMonth = dueEl.value;
  const invalids = [];
  if(!name) invalids.push(nameEl);
  if(isNaN(target) || target<=0) invalids.push(targetEl);
  if(!startMonth) invalids.push(startEl);
  if(!dueMonth || (startMonth && dueMonth<startMonth)) invalids.push(dueEl);
  if(invalids.length){
    invalids.forEach(el=>el.classList.add('invalid'));
    invalids[0].focus();
    showToast(dueMonth && startMonth && dueMonth<startMonth ? 'o mês do gasto precisa ser igual ou depois do início' : 'preencha os campos destacados em laranja');
    return;
  }
  const data = { name, target: Math.round(target*100)/100, startMonth, dueMonth };
  const editId = editingProvisaoId;
  const ok = await runProvisaoAction(
    ()=> editId ? dbUpdateProvision(editId, data) : dbCreateProvision(data),
    editId ? 'tintin! provisão atualizada' : 'tintin! provisão criada',
    editId ? `editou a provisão "${name}" (${fmtBRL(data.target)} em ${monthLabelOf(dueMonth)})` : `criou a provisão "${name}" (${fmtBRL(data.target)} em ${monthLabelOf(dueMonth)})`
  );
  if(ok) closeProvisaoModal();
});

/* ---------------- Saldos ---------------- */
function daysInMonth(ym){
  const [y,m] = ym.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}
document.getElementById('saldosPrevMonth').addEventListener('click', ()=>{ saldosMonth = shiftMonth(saldosMonth,-1); renderSaldos(); });
document.getElementById('saldosNextMonth').addEventListener('click', ()=>{ saldosMonth = shiftMonth(saldosMonth,1); renderSaldos(); });

// preferência de como calcular o "saldo do dia" no Mapa: quem usa 1 conta só quer
// entradas somando no saldo (padrão); quem separa entradas e saídas em contas
// diferentes (segue o método à risca) quer o saldo refletindo só o que sai da
// conta operacional. Guardado no navegador — é uma preferência de visualização,
// não um dado financeiro que precise sincronizar entre dispositivos.
let saldosMode = localStorage.getItem('tintin_saldos_mode') || 'total';
const saldosModeBtn = document.getElementById('saldosModeBtn');
const saldosModeMenu = document.getElementById('saldosModeMenu');
function updateSaldosModeUI(){
  document.getElementById('saldosModeBtnLabel').textContent = saldosMode==='dia' ? 'saldo do dia' : 'saldo total';
  saldosModeMenu.querySelectorAll('button').forEach(b=> b.classList.toggle('active', b.dataset.mode===saldosMode));
  document.getElementById('saldosModeInfoTip').textContent = saldosMode==='dia'
    ? 'nesse modo as entradas não somam aqui (pra quem guarda a entrada numa conta separada) — clique em "saldo do dia" ↑ e troque pra "saldo total" pra contar com elas.'
    : 'nesse modo entradas e saídas somam juntas no saldo do dia, normalmente.';
}
updateSaldosModeUI();
saldosModeBtn.addEventListener('click', (e)=>{
  e.stopPropagation();
  saldosModeMenu.classList.toggle('open');
});
saldosModeMenu.querySelectorAll('button').forEach(btn=>{
  btn.addEventListener('click', (e)=>{
    e.stopPropagation();
    saldosMode = btn.dataset.mode;
    try{ localStorage.setItem('tintin_saldos_mode', saldosMode); }catch(err){}
    updateSaldosModeUI();
    saldosModeMenu.classList.remove('open');
    renderSaldos();
  });
});
document.addEventListener('click', ()=> saldosModeMenu.classList.remove('open'));

/* ---------------- Tooltips "i" dos cards do painel (tap-friendly no celular) ---------------- */
document.querySelectorAll('.stat-info').forEach(info=>{
  info.addEventListener('click', (e)=>{
    e.stopPropagation();
    const wasOpen = info.classList.contains('open');
    document.querySelectorAll('.stat-info.open').forEach(o=>o.classList.remove('open'));
    if(!wasOpen) info.classList.add('open');
  });
});
document.addEventListener('click', ()=>{
  document.querySelectorAll('.stat-info.open').forEach(o=>o.classList.remove('open'));
});

function renderSaldos(){
  document.getElementById('saldosMonthLabel').textContent = monthLabelOf(saldosMonth);
  const nDays = daysInMonth(saldosMonth);
  const today = todayISO();
  const autoInitial = computeBudgetTotal(saldosMonth, 'despesa');
  const hasOverride = state.saldoInicialOverrides[saldosMonth] != null;
  const initial = hasOverride ? state.saldoInicialOverrides[saldosMonth] : autoInitial;
  const sourceDoMes = hasOverride ? (state.saldoInicialSources[saldosMonth] || 'manual') : null;
  const isTravado = sourceDoMes==='auto';
  const conferido = sourceDoMes==='banco' ? (state.saldoInicialConfirmations[saldosMonth] || { at: null }) : null;
  const diffPrevisao = autoInitial - initial;
  const previsaoMudou = isTravado && Math.abs(diffPrevisao) >= 0.005;
  renderSaldoInicialAviso(saldosMonth, { isTravado, previsaoMudou, initial, autoInitial, diffPrevisao });
  const temPrevisaoDespesa = autoInitial>0;
  const temPrevisaoReceita = computeBudgetTotal(saldosMonth, 'receita')>0;
  let saldoInicialDia = initial, totalEntradas = 0, totalSaidas = 0, running = initial;
  const rowsHtml = [];
  for(let d=1; d<=nDays; d++){
    const dateStr = saldosMonth+'-'+String(d).padStart(2,'0');
    const dayTx = state.transactions.filter(t=>t.date===dateStr && t.category!==catInvestimento());
    const entradasReais = dayTx.filter(t=>t.type==='receita').reduce((s,t)=>s+t.amount,0);
    const entradasPrevistas = state.budgetItems.filter(b=>b.date===dateStr && (b.type||'despesa')==='receita' && !b.paid && !b.variable).reduce((s,b)=>s+b.amount,0);
    const entradas = entradasReais + entradasPrevistas;
    const saidasReais = dayTx.filter(t=>t.type==='despesa').reduce((s,t)=>s+t.amount,0);
    const saidasPrevistas = state.budgetItems.filter(b=>b.date===dateStr && (b.type||'despesa')==='despesa' && !b.paid && !b.variable).reduce((s,b)=>s+b.amount,0);
    const saidas = saidasReais + saidasPrevistas;
    // "total": soma entradas no saldo (quem usa 1 conta só). "dia": ignora entradas
    // na soma (quem separa entradas numa conta à parte, seguindo o método à risca)
    // — as entradas continuam exibidas na tabela, só não entram na conta do saldo.
    const saldoDoDia = saldosMode==='dia' ? (saldoInicialDia - saidas) : (saldoInicialDia + entradas - saidas);
    totalEntradas += entradas; totalSaidas += saidas;
    const isToday = dateStr===today;
    let saldoClass;
    if(saldoDoDia<0) saldoClass = 'saldo-neg';
    else if(saldoDoDia<1000) saldoClass = 'saldo-medio';
    else saldoClass = 'saldo-alto';
    const saidasLabel = saidas>0
      ? `<span class="saidas-previsto" onclick="showDayDetails('${dateStr}','despesa')">${fmtBRL(saidas)}</span>${(saidasPrevistas>0 && saidasReais===0)?' <span class="muted-tag">(previsto)</span>':''}`
      : '—';
    const entradasLabel = entradas>0
      ? `<span class="entradas-clicavel" onclick="showDayDetails('${dateStr}','receita')">${fmtBRL(entradas)}</span>${(entradasPrevistas>0 && entradasReais===0)?' <span class="muted-tag">(previsto)</span>':''}`
      : '—';
    const saldoInicialCell = d===1
      ? `<div style="display:flex;align-items:center;gap:6px;">
          <input type="text" inputmode="decimal" class="saldo-inicial-input" data-month="${saldosMonth}" value="${initial.toFixed(2).replace('.', ',')}">
          ${isTravado ? `<span class="saldo-inicial-lock" title="travado no início do mês — mudar a previsão não altera mais este valor" aria-label="saldo inicial travado">
            <svg viewBox="0 0 24 24" fill="none" width="14" height="14"><rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" stroke-width="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </span>` : ''}
          ${conferido ? `<span class="saldo-inicial-conferido" title="conferido com o saldo do banco em ${fmtDateTimeCurta(conferido.at)}" aria-label="saldo inicial conferido com o banco">
            <svg viewBox="0 0 24 24" fill="none" width="14" height="14"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            conferido
          </span>` : ''}
          ${saldosMonth===today.slice(0,7) ? `<button type="button" class="icon-btn" onclick="openConferenciaSaldo('${saldosMonth}', false)" aria-label="conferir saldo inicial com o banco" title="conferir com o saldo do banco">
            <svg viewBox="0 0 24 24" fill="none"><rect x="3" y="6" width="18" height="13" rx="2" stroke="currentColor" stroke-width="2"/><path d="M3 10h18M7 15h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>` : ''}
          ${(hasOverride && sourceDoMes!=='banco' && (!isTravado || previsaoMudou)) ? `<button type="button" class="icon-btn" onclick="resetSaldoInicial('${saldosMonth}')" aria-label="usar a previsão atual como saldo inicial" title="usar a previsão atual (${fmtBRL(autoInitial)})">
            <svg viewBox="0 0 24 24" fill="none"><path d="M4 4v6h6M20 20v-6h-6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M4.5 15a8 8 0 0 0 14.5 3M19.5 9A8 8 0 0 0 5 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>` : ''}
        </div>`
      : '—';
    rowsHtml.push(`<tr class="${isToday?'row-today':''}">
      <td>${String(d).padStart(2,'0')}</td>
      <td class="saldo-inicial-cell">${saldoInicialCell}</td>
      <td class="${entradas>0?'amt receita':'empty-cell'}">${entradasLabel}</td>
      <td class="${saidas>0?'amt despesa':'empty-cell'}">${saidasLabel}</td>
      <td class="saldo-cell ${saldoClass}">${fmtBRL(saldoDoDia)}</td>
      <td>
        <button class="icon-btn" onclick="openNewForDate('${dateStr}')" aria-label="adicionar lançamento neste dia">
          <svg viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
        </button>
      </td>
    </tr>`);
    saldoInicialDia = saldoDoDia;
  }
  running = saldoInicialDia;
  document.getElementById('saldosTableBody').innerHTML = rowsHtml.join('');
  document.getElementById('saldosTableFoot').innerHTML = `
    <tr>
      <td><strong>total</strong></td>
      <td class="saldo-inicial-cell">${fmtBRL(initial)}</td>
      <td class="amt receita">${fmtBRL(totalEntradas)}</td>
      <td class="amt despesa">${fmtBRL(totalSaidas)}</td>
      <td class="saldo-cell">${fmtBRL(running)}</td>
      <td></td>
    </tr>`;
}
// aviso acima do Mapa: se a previsão mudou depois que o mês começou, mostra
// quanto mudou — é exatamente o valor que agora aparece nas saídas dos dias
// sem ter sido reservado no dia 1
function renderSaldoInicialAviso(ym, info){
  const el = document.getElementById('saldoInicialAviso');
  if(!el) return;
  if(!info.previsaoMudou){
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const mais = info.diffPrevisao > 0;
  el.hidden = false;
  el.innerHTML = `
    <div class="saldo-aviso-txt">
      <b>a previsão de gastos de ${escapeHtml(monthLabelOf(ym))} mudou depois que o mês começou.</b>
      o saldo inicial ficou travado em <b>${fmtBRL(info.initial)}</b>, mas a previsão agora soma <b>${fmtBRL(info.autoInitial)}</b>
      (<b>${fmtBRL(Math.abs(info.diffPrevisao))}</b> ${mais ? 'a mais' : 'a menos'}).
      ${mais ? 'essa diferença já está descontada nas saídas dos dias, mas não estava reservada no começo do mês.' : 'essa diferença saiu das saídas dos dias, então o saldo do fim do mês fica maior.'}
      o que mudou aparece no histórico de edições.
    </div>
    <button type="button" class="saldo-aviso-btn" onclick="resetSaldoInicial('${ym}')">usar ${fmtBRL(info.autoInitial)} como saldo inicial</button>`;
}
document.getElementById('saldosTableBody').addEventListener('change', async (e)=>{
  if(!e.target.classList.contains('saldo-inicial-input')) return;
  const month = e.target.dataset.month;
  const val = parseAmount(e.target.value);
  if(isNaN(val)){
    showToast('valor inválido — mantendo o anterior');
    renderSaldos();
    return;
  }
  const hadOverride = Object.prototype.hasOwnProperty.call(state.saldoInicialOverrides, month);
  const oldVal = state.saldoInicialOverrides[month];
  const oldSource = state.saldoInicialSources[month] || 'manual';
  pushUndo(async ()=>{
    if(hadOverride){
      try{ await dbSetSaldoInicialOverride(month, oldVal, oldSource); }catch(err){}
    } else {
      try{ await dbDeleteSaldoInicialOverride(month); }catch(err){}
    }
    await persistSaldoInicialOverrides();
  });
  state.saldoInicialOverrides[month] = val;
  state.saldoInicialSources[month] = 'manual';
  try{ await dbSetSaldoInicialOverride(month, val, 'manual'); }catch(err){ showToast('erro ao salvar: '+(err.message||'')); }
  await persistSaldoInicialOverrides();
  renderSaldos();
  dbLogAudit(`alterou o saldo inicial de ${monthLabelOf(month)} ${hadOverride?`de ${fmtBRL(oldVal)} `:''}para ${fmtBRL(val)} (manual)`);
  showToast('tintin! saldo inicial atualizado', true);
});
document.getElementById('saldosTableBody').addEventListener('keydown', (e)=>{
  if(e.target.classList.contains('saldo-inicial-input') && e.key==='Enter'){
    e.preventDefault();
    e.target.blur();
  }
});
// "usar a previsão atual": mês já começado → trava de novo com a previsão de agora;
// mês futuro → apaga o valor gravado e volta a acompanhar a previsão ao vivo
window.resetSaldoInicial = async function(month){
  const oldVal = state.saldoInicialOverrides[month];
  const oldSource = state.saldoInicialSources[month] || 'manual';
  pushUndo(async ()=>{
    try{ await dbSetSaldoInicialOverride(month, oldVal, oldSource); }catch(err){}
    await persistSaldoInicialOverrides();
  });
  const previsaoAtual = computeBudgetTotal(month, 'despesa');
  const travar = mesJaComecou(month) && previsaoAtual > 0;
  try{
    if(travar) await dbSetSaldoInicialOverride(month, previsaoAtual, 'auto');
    else await dbDeleteSaldoInicialOverride(month);
  }catch(err){ showToast('erro ao atualizar: '+(err.message||'')); }
  await persistSaldoInicialOverrides();
  renderSaldos();
  renderDashboard();
  dbLogAudit(travar
    ? `atualizou o saldo inicial de ${monthLabelOf(month)} de ${fmtBRL(oldVal)} para a previsão atual (${fmtBRL(previsaoAtual)})`
    : `resetou o saldo inicial manual de ${monthLabelOf(month)} (volta a ser calculado pela previsão)`);
  showToast(travar ? `tintin! saldo inicial agora é ${fmtBRL(previsaoAtual)}` : 'saldo inicial voltou a ser calculado pela previsão', true);
};
/* ---------------- Conferência do saldo inicial com o banco ---------------- */
// O saldo inicial do Mapa vem da previsão de gastos, mas a conta de verdade quase
// nunca bate exato (sobra/estouro do mês anterior, transferência arredondada,
// contas pagas antes do dia 1). No começo do mês, um card OBRIGATÓRIO pergunta o
// saldo real da conta — já preenchido com a sugestão da previsão — e grava o
// resultado como saldo inicial 'banco' (conferido). Também dá pra reconferir a
// qualquer momento pelo botão ao lado do saldo inicial no Mapa.
//
// A pessoa informa o saldo de HOJE (o que ela vê no app do banco); o saldo
// inicial do dia 1 é calculado de trás pra frente, somando de volta o que já
// saiu e tirando o que já entrou no mês — senão uma conta já paga (ex: lançada
// em 01/12 e paga no dia 30/11) seria descontada duas vezes no Mapa.
const CONFERENCIA_SALDO_DESDE = '2026-12'; // meses anteriores não pedem conferência
function fmtDateTimeCurta(iso){
  if(!iso) return 'data desconhecida';
  const d = new Date(iso);
  if(isNaN(d)) return 'data desconhecida';
  const p = n => String(n).padStart(2,'0');
  return `${p(d.getDate())}/${p(d.getMonth()+1)} às ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function mesPrecisaConferirSaldo(ym){
  if(ym < CONFERENCIA_SALDO_DESDE) return false;
  if(ym !== todayISO().slice(0,7)) return false; // só o mês corrente
  const temValor = state.saldoInicialOverrides[ym] != null;
  const source = temValor ? (state.saldoInicialSources[ym] || 'manual') : null;
  // 'banco' = já conferiu; 'manual' = já digitou o valor à mão de propósito
  if(source==='banco' || source==='manual') return false;
  return computeBudgetTotal(ym, 'despesa') > 0; // só pra quem usa a previsão
}
// o que já foi lançado no mês e, portanto, já mexeu no saldo da conta: tudo até
// hoje + contas marcadas como pagas pela previsão (mesmo com data futura, o
// dinheiro já saiu). Mesma regra do Mapa: Investimento fica de fora e, no modo
// "saldo do dia", as entradas não contam.
function computeMovimentoJaLancado(ym){
  const today = todayISO();
  const txs = txForMonth(ym).filter(t=> t.category!==catInvestimento()
    && (t.date<=today || (t.tags||[]).includes('pago-da-previsao')));
  const saidas = txs.filter(t=>t.type==='despesa').reduce((s,t)=>s+t.amount,0);
  const entradas = saldosMode==='dia' ? 0 : txs.filter(t=>t.type==='receita').reduce((s,t)=>s+t.amount,0);
  return { saidas, entradas };
}
const round2 = v => Math.round(v*100)/100;
const conferenciaOverlay = document.getElementById('conferenciaSaldoOverlay');
let conferenciaState = null; // { ym, obrigatorio, mov, resolve }
function renderConferenciaConta(){
  if(!conferenciaState) return;
  const { mov } = conferenciaState;
  const el = document.getElementById('conferenciaSaldoConta');
  const banco = parseAmount(document.getElementById('conferenciaSaldoInput').value);
  if(isNaN(banco)){ el.innerHTML = ''; return; }
  const inicial = round2(banco + mov.saidas - mov.entradas);
  const mesNome = monthLabelOf(conferenciaState.ym).split(' ')[0];
  const linhas = [`<div class="linha"><span>saldo na conta hoje</span><span>${fmtBRL(banco)}</span></div>`];
  if(mov.saidas>0) linhas.push(`<div class="linha"><span>+ já pago em ${escapeHtml(mesNome)}</span><span>${fmtBRL(mov.saidas)}</span></div>`);
  if(mov.entradas>0) linhas.push(`<div class="linha"><span>− já recebido em ${escapeHtml(mesNome)}</span><span>${fmtBRL(mov.entradas)}</span></div>`);
  linhas.push(`<div class="linha total"><span>saldo inicial do mapa</span><span>${fmtBRL(inicial)}</span></div>`);
  el.innerHTML = linhas.join('');
}
// obrigatorio=true: card do começo do mês — sem fechar, sem clicar fora.
// Devolve uma promessa que resolve quando a pessoa confirma (ou fecha, se opcional).
window.openConferenciaSaldo = function(ym, obrigatorio){
  return new Promise(resolve=>{
    if(conferenciaState && conferenciaState.resolve) conferenciaState.resolve(false);
    const mov = computeMovimentoJaLancado(ym);
    const previsao = computeBudgetTotal(ym, 'despesa');
    // a sugestão é "quanto deveria ter na conta hoje": no card do começo do mês,
    // parte da previsão; ao reconferir, parte do saldo inicial atual do Mapa
    const base = obrigatorio ? previsao : computeSaldoInicialDoMes(ym);
    const sugestao = round2(base - mov.saidas + mov.entradas);
    conferenciaState = { ym, obrigatorio, mov, resolve };
    const mesLabel = monthLabelOf(ym);
    document.getElementById('conferenciaSaldoMsg').innerHTML = obrigatorio
      ? `<b>${escapeHtml(mesLabel)} começou!</b> abra o app do banco e confira o saldo da conta que você usa pros gastos do mês. é ele que vira o saldo inicial do mapa.`
      : `confira no app do banco e digite o saldo atual — o saldo inicial de <b>${escapeHtml(mesLabel)}</b> no mapa é recalculado a partir dele.`;
    const temMov = mov.saidas>0 || mov.entradas>0;
    document.getElementById('conferenciaSaldoSugestao').textContent = obrigatorio
      ? `sugestão: previsão de gastos de ${mesLabel} (${fmtBRL(previsao)})${temMov?', descontando o que já foi lançado':''}. se a conta mostra outro valor, digite o valor da conta.`
      : `sugestão: o saldo que o mapa espera pra hoje. se a conta mostra outro valor, digite o valor da conta.`;
    const input = document.getElementById('conferenciaSaldoInput');
    input.value = sugestao.toFixed(2).replace('.', ',');
    input.classList.remove('invalid');
    document.getElementById('conferenciaSaldoClose').style.display = obrigatorio ? 'none' : '';
    renderConferenciaConta();
    conferenciaOverlay.classList.add('open');
    setTimeout(()=>{ input.focus(); input.select(); }, 60);
  });
};
function closeConferenciaSaldo(confirmed){
  conferenciaOverlay.classList.remove('open');
  const st = conferenciaState;
  conferenciaState = null;
  if(st && st.resolve) st.resolve(confirmed);
}
document.getElementById('conferenciaSaldoInput').addEventListener('input', (e)=>{
  e.target.classList.remove('invalid');
  renderConferenciaConta();
});
document.getElementById('conferenciaSaldoInput').addEventListener('keydown', (e)=>{
  if(e.key==='Enter'){ e.preventDefault(); document.getElementById('conferenciaSaldoOk').click(); }
});
document.getElementById('conferenciaSaldoClose').addEventListener('click', ()=>{
  if(conferenciaState && !conferenciaState.obrigatorio) closeConferenciaSaldo(false);
});
conferenciaOverlay.addEventListener('click', (e)=>{
  if(e.target===conferenciaOverlay && conferenciaState && !conferenciaState.obrigatorio) closeConferenciaSaldo(false);
});
guardAsyncClick(document.getElementById('conferenciaSaldoOk'), async ()=>{
  if(!conferenciaState) return;
  const { ym, mov } = conferenciaState;
  const input = document.getElementById('conferenciaSaldoInput');
  const banco = parseAmount(input.value);
  if(isNaN(banco)){
    input.classList.add('invalid');
    input.focus();
    showToast('digite o saldo da conta (pode ser o valor sugerido)');
    return;
  }
  const inicial = round2(banco + mov.saidas - mov.entradas);
  const previsao = computeBudgetTotal(ym, 'despesa');
  const hadOverride = state.saldoInicialOverrides[ym] != null;
  const oldVal = state.saldoInicialOverrides[ym];
  let gravouComo;
  try{
    gravouComo = await dbConfirmSaldoInicial(ym, inicial, round2(banco));
  }catch(err){
    showToast('erro ao salvar o saldo: '+(err && err.message ? err.message : 'tente novamente'));
    return; // card continua aberto pra tentar de novo
  }
  await persistSaldoInicialOverrides();
  // conferência substitui qualquer "desfazer" pendente que mexa no saldo inicial
  lastSnapshot = null; lastUndoFn = null;
  closeConferenciaSaldo(true);
  renderSaldos();
  renderDashboard();
  const partes = [`saldo na conta ${fmtBRL(banco)}`];
  if(mov.saidas>0) partes.push(`+ ${fmtBRL(mov.saidas)} já pagos`);
  if(mov.entradas>0) partes.push(`− ${fmtBRL(mov.entradas)} já recebidos`);
  dbLogAudit(`${gravouComo==='banco'?'conferiu':'definiu'} o saldo inicial de ${monthLabelOf(ym)} com o banco: ${fmtBRL(inicial)} (${partes.join(' ')}; previsão era ${fmtBRL(previsao)}${hadOverride && Math.abs(oldVal-inicial)>=0.005 ? `; antes estava ${fmtBRL(oldVal)}` : ''})`);
  const diff = round2(inicial - previsao);
  showToast(Math.abs(diff)<0.005
    ? 'tintin! saldo inicial conferido — bate com a previsão'
    : `tintin! saldo inicial conferido — ${fmtBRL(Math.abs(diff))} ${diff>0?'a mais':'a menos'} que a previsão`, true);
});
// chamado ao abrir o app e ao voltar pra ele (o mês pode ter virado com o app aberto)
async function checkConferenciaSaldo(){
  const ym = todayISO().slice(0,7);
  if(!mesPrecisaConferirSaldo(ym)) return;
  if(conferenciaOverlay.classList.contains('open')) return;
  await openConferenciaSaldo(ym, true);
}

const dayDetailsOverlay = document.getElementById('dayDetailsOverlay');
let dayDetailsState = null; // {dateStr, type} of the currently open modal, for in-place refresh
function renderDayDetailsModal(dateStr, type){
  dayDetailsState = { dateStr, type };
  const realItems = state.transactions.filter(t=>t.date===dateStr && t.type===type && t.category!==catInvestimento());
  const forecastItems = state.budgetItems.filter(b=>b.date===dateStr && (b.type||'despesa')===type && !b.paid && !b.variable);
  document.getElementById('dayDetailsTitle').textContent = `${type==='receita'?'entradas':'saídas'} — ${fmtDate(dateStr)}`;
  const list = document.getElementById('dayDetailsList');
  const realHtml = realItems.map(t=>`
    <div class="daydetail-row">
      <span class="ddesc">${escapeHtml(t.category)} — ${escapeHtml(t.desc)}</span>
      <span class="damt">${fmtBRL(t.amount)}</span>
    </div>`).join('');
  const forecastHtml = forecastItems.map(b=>`
    <div class="daydetail-row previsto">
      <span class="ddesc">${escapeHtml(b.category)} — ${escapeHtml(b.desc)} <span class="muted-tag">(previsto)</span></span>
      <span class="damt">${fmtBRL(b.amount)}</span>
      <button type="button" class="btn-pago" onclick="markBudgetItemPaid('${b.id}')">pago</button>
    </div>`).join('');
  list.innerHTML = (realHtml + forecastHtml) || '<div class="prev-empty">nada neste dia</div>';
  const total = realItems.reduce((s,t)=>s+t.amount,0) + forecastItems.reduce((s,b)=>s+b.amount,0);
  document.getElementById('dayDetailsTotal').textContent = `total: ${fmtBRL(total)}`;
}
window.showDayDetails = function(dateStr, type){
  const realItems = state.transactions.filter(t=>t.date===dateStr && t.type===type && t.category!==catInvestimento());
  const forecastItems = state.budgetItems.filter(b=>b.date===dateStr && (b.type||'despesa')===type && !b.paid && !b.variable);
  if(realItems.length===0 && forecastItems.length===0) return;
  renderDayDetailsModal(dateStr, type);
  dayDetailsOverlay.classList.add('open');
};
window.showDayRealDetails = window.showDayDetails;
window.showDayForecastDetails = function(dateStr, type='despesa'){ return window.showDayDetails(dateStr, type); };
window.markBudgetItemPaid = async function(id){
  try{
    const item = state.budgetItems.find(b=>b.id===id);
    if(!item){
      showToast('erro: não encontrei essa despesa/receita prevista (id inválido) — tenta fechar e abrir o dia de novo');
      return;
    }
    const defaultValue = item.amount.toFixed(2).replace('.', ',');
    const input = await showDialog({
      title: 'confirmar pagamento',
      message: `confirmar pagamento de "${item.desc}"? ajuste o valor abaixo se ele veio diferente do previsto:`,
      withInput: true,
      defaultValue,
      okLabel: 'confirmar'
    });
    if(input===null) return; // cancelado
    const finalAmount = parseAmount(input);
    if(isNaN(finalAmount) || finalAmount<=0){
      showToast('valor inválido, tenta de novo');
      return;
    }

    pushUndo();
    const newTx = {
      id: crypto.randomUUID(), date: item.date, desc: item.desc, category: item.category,
      amount: finalAmount, type: item.type||'despesa', tags: ['pago-da-previsao']
    };
    state.transactions.push(newTx);
    await persistTx(); // newTx.id passa a ser o id real do banco
    // grava SÓ is_paid/paid_transaction_id — nunca a linha inteira da previsão.
    // antes, o "pago" regravava valor/descrição/data com o que essa tela tinha
    // em memória: num aparelho desatualizado (ex: celular aberto antes de uma
    // edição feita no PC) isso desfazia a edição sem ninguém perceber.
    try{
      await dbMarkBudgetItemPaid(item.id, newTx.id);
    }catch(markErr){
      // não deixa o lançamento órfão (contaria em dobro com a previsão ainda pendente)
      state.transactions = state.transactions.filter(t=>t!==newTx);
      try{ await persistTx(); }catch(_){ /* persistTx já mostrou o erro */ }
      throw markErr;
    }
    item.paid = true; // stays in the month's fixed ceiling total, just excluded from "still pending" views
    const synced = lastSyncedBudgetItems.find(b=>b.id===item.id);
    if(synced) synced.paid = true;
    dbLogAudit(`marcou como pago "${item.desc}" (${item.type==='receita'?'receita':'despesa'} prevista de ${fmtBRL(item.amount)}) com ${fmtBRL(finalAmount)} em ${fmtDate(item.date)}`);
    renderSaldos();
    renderRealizado();
    renderDashboard();
    if(document.getElementById('view-previsao').classList.contains('active')) renderPrevisao();
    if(dayDetailsState) renderDayDetailsModal(dayDetailsState.dateStr, dayDetailsState.type);
    showToast('tintin! marcado como pago e movido pra realizado', true);
  }catch(err){
    showToast('erro ao marcar como pago: ' + (err && err.message ? err.message : 'tente novamente'));
  }
};
document.getElementById('dayDetailsClose').addEventListener('click', ()=> dayDetailsOverlay.classList.remove('open'));
dayDetailsOverlay.addEventListener('click', (e)=>{ if(e.target===dayDetailsOverlay) dayDetailsOverlay.classList.remove('open'); });
window.openNewForDate = function(dateStr){
  editingId = null;
  document.getElementById('modalTitle').textContent = 'novo lançamento';
  document.getElementById('txId').value='';
  document.getElementById('txDate').value = dateStr;
  document.getElementById('txDesc').value='';
  document.getElementById('txAmount').value='';
  document.getElementById('txTags').value='';
  document.getElementById('txRepeat').value='none';
  document.getElementById('txRepeat').closest('.field').style.display = '';
  setModalType('despesa');
  openModal();
};

/* ---------------- Previsão ---------------- */
function lastDayOfMonth(ym){
  return ym+'-'+String(daysInMonth(ym)).padStart(2,'0');
}
document.getElementById('prevPrevMonth').addEventListener('click', ()=>{ previsaoMonth = shiftMonth(previsaoMonth,-1); renderPrevisao(); });
document.getElementById('prevNextMonth').addEventListener('click', ()=>{ previsaoMonth = shiftMonth(previsaoMonth,1); renderPrevisao(); });
document.getElementById('previsaoBusca').addEventListener('input', renderPrevisao);

function renderPrevisao(){
  document.getElementById('previsaoMonthLabel').textContent = monthLabelOf(previsaoMonth);
  renderPrevisaoColumn('despesa', 'previsaoListDespesa', 'previsaoTotalDespesa');
  renderPrevisaoColumn('receita', 'previsaoListReceita', 'previsaoTotalReceita');
}
function renderPrevisaoColumn(type, listId, totalId){
  const isDespesa = type==='despesa';
  const cats = (isDespesa ? state.categories.despesa : state.categories.receita).filter(c=>c!==catInvestimento());
  const search = (document.getElementById('previsaoBusca').value||'').trim().toLowerCase();
  const list = document.getElementById(listId);
  list.innerHTML = cats.map((cat, idx)=>{
    let items = state.budgetItems.filter(b=>b.month===previsaoMonth && b.category===cat && (b.type||'despesa')===type);
    if(search) items = items.filter(b=> b.desc.toLowerCase().includes(search));
    const total = items.reduce((s,b)=>s+b.amount,0);
    const matchesSearch = !search || cat.toLowerCase().includes(search) || items.length>0;
    if(search && !matchesSearch) return '';
    const itemsHtml = items.length
      ? items.map(b=>`<div class="prev-item-row">
          <span class="prev-item-desc">${escapeHtml(b.desc)}${b.variable?' <span class="variable-tag">orçamento do mês</span>':''}${b.seriesTotal>1?` <span class="muted-tag">(${b.seriesIndex}/${b.seriesTotal})</span>`:''}${b.paid?' <span class="muted-tag" style="color:#1F8C4C;font-weight:700;">✓ pago</span>':''}</span>
          <span class="prev-item-amt">${fmtBRL(b.amount)}</span>
          <button type="button" class="icon-btn" onclick="openBudgetItemModal(null, '${b.id}')" aria-label="editar previsão">
            <svg viewBox="0 0 24 24" fill="none"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
          </button>
          <button type="button" class="icon-btn danger" onclick="deleteBudgetItem('${b.id}')" aria-label="excluir previsão">
            <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-7 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>
        </div>`).join('')
      : `<div class="prev-empty">nenhuma ${isDespesa?'despesa':'receita'} prevista nesta categoria${search?' pra essa busca':' ainda'}</div>`;
    return `<div class="prev-cat${search && items.length ? ' open':''}" id="prevCat-${type}-${idx}">
      <div class="prev-cat-header" onclick="togglePrevCat('${type}', ${idx})">
        <span class="cat-dot" style="background:${colorFor(cat)}"></span>
        <span class="cname" style="flex:1;">${cat}</span>
        <span class="prev-cat-total">${fmtBRL(total)}</span>
        <button type="button" class="icon-btn" onclick="event.stopPropagation(); openBudgetItemModal('${escapeAttr(cat)}', null, '${type}')" aria-label="adicionar previsão">
          <svg viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
        </button>
        <button type="button" class="icon-btn" onclick="event.stopPropagation(); renameCategory('${type}','${escapeAttr(cat)}')" aria-label="renomear categoria">
          <svg viewBox="0 0 24 24" fill="none"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
        </button>
        <button type="button" class="icon-btn danger" onclick="event.stopPropagation(); deleteCategory('${type}','${escapeAttr(cat)}')" aria-label="excluir categoria">
          <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-7 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
        <svg class="prev-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </div>
      <div class="prev-cat-items">${itemsHtml}</div>
    </div>`;
  }).join('');
  document.getElementById(totalId).textContent = fmtBRL(computeBudgetTotal(previsaoMonth, type));
}
window.togglePrevCat = function(type, idx){
  const wrap = document.getElementById('prevCat-'+type+'-'+idx);
  if(wrap) wrap.classList.toggle('open');
};

/* --- nova despesa prevista modal --- */
const budgetOverlay = document.getElementById('budgetModalOverlay');
let editingBudgetItemId = null;
function openBudgetItemModal(presetCategory, editId, presetType){
  editingBudgetItemId = editId || null;
  const sel = document.getElementById('bCategory');

  const titleEl = budgetOverlay.querySelector('h2');
  const repeatField = document.getElementById('bRepeatType').closest('.field');
  const dateField = document.getElementById('bDateField');
  const variableCheckbox = document.getElementById('bVariable');

  if(editingBudgetItemId){
    const item = state.budgetItems.find(b=>b.id===editingBudgetItemId);
    if(item){
      const itemType = item.type || 'despesa';
      budgetModalType = itemType;
      sel.innerHTML = (itemType==='despesa' ? state.categories.despesa : state.categories.receita).filter(c=>c!==catInvestimento()).map(c=>`<option value="${c}">${c}</option>`).join('');
      if(titleEl) titleEl.textContent = `editar ${itemType==='despesa'?'despesa':'receita'} prevista`;
      sel.value = item.category;
      document.getElementById('bDate').value = item.date || (item.month+'-01');
      document.getElementById('bDesc').value = item.desc;
      document.getElementById('bAmount').value = item.amount.toFixed(2).replace('.', ',');
      document.getElementById('bRepeatType').value = 'once';
      document.getElementById('bRepeatTimesField').style.display = 'none';
      if(repeatField) repeatField.style.display = 'none';
      variableCheckbox.checked = !!item.variable;
      dateField.style.display = item.variable ? 'none' : '';
    }
  } else {
    budgetModalType = presetType || 'despesa';
    sel.innerHTML = (budgetModalType==='despesa' ? state.categories.despesa : state.categories.receita).filter(c=>c!==catInvestimento()).map(c=>`<option value="${c}">${c}</option>`).join('');
    if(titleEl) titleEl.textContent = `nova ${budgetModalType==='despesa'?'despesa':'receita'} prevista`;
    if(presetCategory) sel.value = presetCategory;
    const defaultDay = (previsaoMonth===todayISO().slice(0,7)) ? todayISO() : previsaoMonth+'-01';
    document.getElementById('bDate').value = defaultDay;
    document.getElementById('bDesc').value = '';
    document.getElementById('bAmount').value = '';
    document.getElementById('bRepeatType').value = 'once';
    document.getElementById('bRepeatTimes').value = '3';
    document.getElementById('bRepeatTimesField').style.display = 'none';
    if(repeatField) repeatField.style.display = '';
    variableCheckbox.checked = false;
    dateField.style.display = '';
  }
  [document.getElementById('bDate'), document.getElementById('bDesc'), document.getElementById('bAmount')].forEach(el=>el.classList.remove('invalid'));
  budgetOverlay.classList.add('open');
  setTimeout(()=>document.getElementById('bDesc').focus(), 60);
}
window.openBudgetItemModal = openBudgetItemModal;
function closeBudgetModal(){ budgetOverlay.classList.remove('open'); editingBudgetItemId = null; }
document.getElementById('budgetModalClose').addEventListener('click', closeBudgetModal);
document.getElementById('budgetModalCancel').addEventListener('click', closeBudgetModal);
budgetOverlay.addEventListener('click', (e)=>{ if(e.target===budgetOverlay) closeBudgetModal(); });
document.getElementById('bVariable').addEventListener('change', (e)=>{
  document.getElementById('bDateField').style.display = e.target.checked ? 'none' : '';
});
document.getElementById('bRepeatType').addEventListener('change', (e)=>{
  document.getElementById('bRepeatTimesField').style.display = e.target.value==='times' ? '' : 'none';
});
['bDate','bDesc','bAmount','bRepeatTimes'].forEach(id=>{
  document.getElementById(id).addEventListener('keydown', (e)=>{
    if(e.key==='Enter'){ e.preventDefault(); document.getElementById('budgetSaveBtn').click(); }
  });
});
guardAsyncClick(document.getElementById('budgetSaveBtn'), async (e)=>{
  e.preventDefault();
  try{
    const dateEl = document.getElementById('bDate');
    const descEl = document.getElementById('bDesc');
    const amountEl = document.getElementById('bAmount');
    const isVariable = document.getElementById('bVariable').checked;
    [dateEl, descEl, amountEl].forEach(el=>el.classList.remove('invalid'));
    const category = document.getElementById('bCategory').value;
    const desc = descEl.value.trim();
    const amount = parseAmount(amountEl.value);
    // variable budgets aren't tied to a specific day — use month-01 as an internal placeholder,
    // ignoring whatever's left in the (hidden) date field
    const date = isVariable ? previsaoMonth+'-01' : dateEl.value;

    const invalids = [];
    if(!isVariable && !date) invalids.push(dateEl);
    if(!desc) invalids.push(descEl);
    if(amountEl.value==='' || isNaN(amount) || amount<=0) invalids.push(amountEl);
    if(invalids.length){
      invalids.forEach(el=>el.classList.add('invalid'));
      invalids[0].focus();
      showToast('preencha os campos destacados em laranja');
      return;
    }

    if(editingBudgetItemId){
      const item = state.budgetItems.find(b=>b.id===editingBudgetItemId);
      if(!item){ closeBudgetModal(); return; }
      const itemTypeLabel = item.type==='receita' ? 'receita' : 'despesa';
      const seriesItems = item.seriesId ? state.budgetItems.filter(b=>b.seriesId===item.seriesId) : [];

      let applyToAll = false;
      if(seriesItems.length>1){
        const choice = await showDialog({
          title: `editar ${itemTypeLabel} prevista`,
          message: `Você alterou "${desc}" para ${fmtBRL(amount)}. Aplicar só a este mês, ou a todas as ${seriesItems.length} ocorrências dessa série?`,
          okLabel: 'só este mês',
          extraLabel: `todas as ${seriesItems.length}`
        });
        if(!choice) return;
        applyToAll = choice==='extra';
      }

      const oldAmount = item.amount;
      const oldDesc = item.desc;
      pushUndo();
      if(applyToAll){
        // categoria/descrição/valor/orçamento-variável propagam pra série toda.
        // a data sincroniza só o DIA do mês (ex: dia 1 -> dia 5 em todas) — cada
        // item continua no seu próprio mês/ano, só ajustando pra itens variáveis
        // (que não têm um dia fixo, então a data não se aplica a eles).
        const newDay = isVariable ? null : parseInt(date.slice(8,10), 10);
        const affectedMonths = seriesItems.map(b=>monthLabelOf(b.month)).join(', ');
        seriesItems.forEach(b=>{
          Object.assign(b, { category, desc, amount, variable: isVariable });
          if(!isVariable && newDay){
            const clampedDay = Math.min(newDay, daysInMonth(b.month));
            b.date = b.month+'-'+String(clampedDay).padStart(2,'0');
          }
        });
        dbLogAudit(`editou "${oldDesc}" (${itemTypeLabel} prevista) de ${fmtBRL(oldAmount)} para ${fmtBRL(amount)} em TODAS as ${seriesItems.length} ocorrências da série (${affectedMonths})`);
      } else {
        Object.assign(item, { category, desc, amount, date, month: date.slice(0,7), variable: isVariable });
        dbLogAudit(`editou "${oldDesc}" (${itemTypeLabel} prevista) de ${fmtBRL(oldAmount)} para ${fmtBRL(amount)}, só em ${monthLabelOf(date.slice(0,7))}`);
      }
      await persistBudgetItems();
      closeBudgetModal();
      renderPrevisao();
      if(previsaoMonth===currentMonth) renderDashboard();
      showToast(applyToAll ? `tintin! ${itemTypeLabel} prevista atualizada em todas as ${seriesItems.length} ocorrências` : `tintin! ${itemTypeLabel} prevista atualizada`, true);
      return;
    }

    const repeatType = document.getElementById('bRepeatType').value;
    const timesRaw = parseInt(document.getElementById('bRepeatTimes').value, 10);
    const times = repeatType==='times' ? Math.max(2, Math.min(36, isNaN(timesRaw)?3:timesRaw)) : 1;
    const seriesId = times>1 ? 'bs_'+Date.now() : null;
    pushUndo();
    for(let i=0;i<times;i++){
      const nid = crypto.randomUUID();
      const itemDate = i===0 ? date : addMonths(date, i);
      const ym = itemDate.slice(0,7);
      state.budgetItems.push({ id: nid, category, desc, amount, date: itemDate, month: ym, type: budgetModalType, variable: isVariable, seriesId, seriesIndex: i+1, seriesTotal: times });
    }
    await persistBudgetItems();
    closeBudgetModal();
    renderPrevisao();
    if(previsaoMonth===currentMonth) renderDashboard();
    const typeLabel = budgetModalType==='receita' ? 'receita' : 'despesa';
    dbLogAudit(times>1
      ? `criou "${desc}" (${typeLabel} prevista, ${fmtBRL(amount)}) em ${times} meses a partir de ${monthLabelOf(date.slice(0,7))}`
      : `criou "${desc}" (${typeLabel} prevista, ${fmtBRL(amount)}) em ${monthLabelOf(date.slice(0,7))}`);
    showToast(times>1 ? `tintin! ${typeLabel} prevista para ${times} meses` : `tintin! ${typeLabel} prevista adicionada`, true);
  }catch(err){
    showToast('erro ao salvar: '+(err && err.message ? err.message : 'tente novamente'));
  }
});
window.deleteBudgetItem = async function(id){
  const item = state.budgetItems.find(b=>b.id===id);
  if(!item) return;
  const label = (item.type==='receita') ? 'receita' : 'despesa';
  const seriesItems = item.seriesId ? state.budgetItems.filter(b=>b.seriesId===item.seriesId) : [];

  let choice;
  if(seriesItems.length>1){
    choice = await showDialog({
      title: `excluir ${label} prevista`,
      message: `"${item.desc}" se repete em ${seriesItems.length} meses (${item.seriesIndex}/${item.seriesTotal}). Excluir só este mês, ou todas as ${seriesItems.length} ocorrências?`,
      okLabel: 'só este mês',
      extraLabel: `todas as ${seriesItems.length}`
    });
    if(!choice) return;
  } else {
    const ok = await showDialog({title:`excluir ${label} prevista`, message:`excluir esta ${label} da previsão deste mês?`, okLabel:'excluir'});
    if(!ok) return;
    choice = 'ok';
  }

  pushUndo();
  if(choice==='extra'){
    state.budgetItems = state.budgetItems.filter(b=>b.seriesId!==item.seriesId);
    dbLogAudit(`excluiu "${item.desc}" (${label} prevista, ${fmtBRL(item.amount)}) em TODAS as ${seriesItems.length} ocorrências da série`);
  } else {
    state.budgetItems = state.budgetItems.filter(b=>b.id!==id);
    dbLogAudit(`excluiu "${item.desc}" (${label} prevista, ${fmtBRL(item.amount)}) de ${monthLabelOf(item.month)}`);
  }
  await persistBudgetItems();
  renderPrevisao();
  if(previsaoMonth===currentMonth) renderDashboard();
  showToast(choice==='extra' ? `todas as ${seriesItems.length} ocorrências removidas` : `${label} prevista removida`, true);
};

/* ---------------- Realizado ---------------- */
function computeCategoryBudgetTotal(ym, category, type='despesa'){
  return state.budgetItems.filter(b=>b.month===ym && b.category===category && (b.type||'despesa')===type).reduce((s,b)=>s+b.amount,0);
}
document.getElementById('realizadoPrevMonth').addEventListener('click', ()=>{ realizadoMonth = shiftMonth(realizadoMonth,-1); clearSelection(); renderRealizado(); });
document.getElementById('realizadoNextMonth').addEventListener('click', ()=>{ realizadoMonth = shiftMonth(realizadoMonth,1); clearSelection(); renderRealizado(); });
document.getElementById('realizadoBusca').addEventListener('input', renderRealizado);

function renderRealizado(){
  document.getElementById('realizadoMonthLabel').textContent = monthLabelOf(realizadoMonth);
  renderRealizadoColumn('despesa', 'realizadoListDespesa', 'realizadoTotalDespesa');
  renderRealizadoColumn('receita', 'realizadoListReceita', 'realizadoTotalReceita');
}
function renderRealizadoColumn(type, listId, totalId){
  const isDespesa = type==='despesa';
  const cats = (isDespesa ? state.categories.despesa : state.categories.receita).filter(c=>c!==catInvestimento());
  const search = (document.getElementById('realizadoBusca').value||'').trim().toLowerCase();
  const monthTotal = (isDespesa ? computeSaidasReaisDoMes(realizadoMonth) : computeReceitasReaisDoMes(realizadoMonth));
  document.getElementById(totalId).textContent = fmtBRL(monthTotal);
  const list = document.getElementById(listId);
  list.innerHTML = cats.map((cat, idx)=>{
    let items = state.transactions.filter(t=>t.date.slice(0,7)===realizadoMonth && t.category===cat && t.type===type);
    items.sort((a,b)=> a.date.localeCompare(b.date) || a.id-b.id);
    if(search) items = items.filter(t=> t.desc.toLowerCase().includes(search));
    const total = items.reduce((s,t)=>s+t.amount,0);
    const previsto = computeCategoryBudgetTotal(realizadoMonth, cat, type);
    const pctInfo = previsto>0
      ? `<div class="muted-tag" style="font-weight:500;margin-top:2px;">previsto: ${fmtBRL(previsto)} (${Math.round(total/previsto*100)}%)</div>`
      : '';
    const matchesSearch = !search || cat.toLowerCase().includes(search) || items.length>0;
    if(search && !matchesSearch) return '';
    const itemsHtml = items.length
      ? items.map(t=>`<div class="prev-item-row">
          <input type="checkbox" class="tx-select-checkbox" data-id="${t.id}" ${selectedTxIds.has(t.id)?'checked':''} aria-label="selecionar lançamento">
          <span style="width:50px;color:var(--muted);font-size:12px;flex-shrink:0;">${fmtDate(t.date).slice(0,5)}</span>
          <span class="prev-item-desc">${escapeHtml(t.desc)}${(t.tags&&t.tags.length)?` <span class="muted-tag">${t.tags.map(tag=>'#'+escapeHtml(tag)).join(' ')}</span>`:''}</span>
          <span class="prev-item-amt">${fmtBRL(t.amount)}</span>
          <button type="button" class="icon-btn" onclick="openEdit('${t.id}')" aria-label="editar">
            <svg viewBox="0 0 24 24" fill="none"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
          </button>
          <button type="button" class="icon-btn danger" onclick="deleteTx('${t.id}')" aria-label="excluir">
            <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-7 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>
        </div>`).join('')
      : `<div class="prev-empty">nenhum lançamento nesta categoria${search?' pra essa busca':' ainda'}</div>`;
    return `<div class="prev-cat${search && items.length ? ' open':''}" id="realizadoCat-${type}-${idx}">
      <div class="prev-cat-header" onclick="toggleRealizadoCat('${type}', ${idx})">
        <span class="cat-dot" style="background:${colorFor(cat)}"></span>
        <div style="flex:1;min-width:0;">
          <span class="cname">${cat}</span>
          ${pctInfo}
        </div>
        <span class="prev-cat-total">${fmtBRL(total)}</span>
        <button type="button" class="icon-btn" onclick="event.stopPropagation(); openNewForCategory('${escapeAttr(cat)}','${type}')" aria-label="novo lançamento">
          <svg viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
        </button>
        <button type="button" class="icon-btn" onclick="event.stopPropagation(); renameCategory('${type}','${escapeAttr(cat)}')" aria-label="renomear categoria">
          <svg viewBox="0 0 24 24" fill="none"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
        </button>
        <button type="button" class="icon-btn danger" onclick="event.stopPropagation(); deleteCategory('${type}','${escapeAttr(cat)}')" aria-label="excluir categoria">
          <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-7 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
        <svg class="prev-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </div>
      <div class="prev-cat-items">${itemsHtml}</div>
    </div>`;
  }).join('');
}
window.toggleRealizadoCat = function(type, idx){
  const wrap = document.getElementById('realizadoCat-'+type+'-'+idx);
  if(wrap) wrap.classList.toggle('open');
};
window.openNewForCategory = function(category, type){
  editingId = null;
  document.getElementById('modalTitle').textContent = 'novo lançamento';
  document.getElementById('txId').value='';
  document.getElementById('txDate').value = (realizadoMonth===todayISO().slice(0,7)) ? todayISO() : realizadoMonth+'-01';
  document.getElementById('txDesc').value='';
  document.getElementById('txAmount').value='';
  document.getElementById('txTags').value='';
  document.getElementById('txRepeat').value='none';
  document.getElementById('txRepeat').closest('.field').style.display = '';
  setModalType(type);
  document.getElementById('txCategory').value = category;
  openModal();
};

/* ---------------- Bulk move category (Realizado) ---------------- */
document.getElementById('realizadoCols').addEventListener('change', (e)=>{
  if(!e.target.classList.contains('tx-select-checkbox')) return;
  const id = e.target.dataset.id;
  if(e.target.checked){
    // seleção em massa só faz sentido dentro de um mesmo tipo (despesa/receita),
    // já que as duas colunas ficam visíveis ao mesmo tempo agora
    const tx = state.transactions.find(t=>t.id===id);
    const currentType = selectedTypeOfSelection();
    if(tx && currentType && tx.type!==currentType){
      selectedTxIds.clear();
      renderRealizado();
    }
    selectedTxIds.add(id);
  } else {
    selectedTxIds.delete(id);
  }
  updateBulkMoveBar();
});
function selectedTypeOfSelection(){
  if(selectedTxIds.size===0) return null;
  const firstId = selectedTxIds.values().next().value;
  const tx = state.transactions.find(t=>t.id===firstId);
  return tx ? tx.type : null;
}
function updateBulkMoveBar(){
  const bar = document.getElementById('bulkMoveBar');
  const count = selectedTxIds.size;
  if(count===0){ bar.classList.remove('show'); return; }
  bar.classList.add('show');
  document.getElementById('bulkMoveCount').textContent = `${count} selecionado${count>1?'s':''}`;
  const sel = document.getElementById('bulkMoveCategory');
  const selectionType = selectedTypeOfSelection() || 'despesa';
  const cats = (selectionType==='despesa' ? state.categories.despesa : state.categories.receita).filter(c=>c!==catInvestimento());
  const prevValue = sel.value;
  sel.innerHTML = cats.map(c=>`<option value="${c}">${c}</option>`).join('');
  if(cats.includes(prevValue)) sel.value = prevValue;
}
function clearSelection(){
  selectedTxIds.clear();
  updateBulkMoveBar();
}
document.getElementById('bulkMoveCancel').addEventListener('click', ()=>{
  clearSelection();
  renderRealizado();
});
guardAsyncClick(document.getElementById('bulkMoveBtn'), async ()=>{
  const target = document.getElementById('bulkMoveCategory').value;
  if(!target || selectedTxIds.size===0) return;
  const count = selectedTxIds.size;
  const ok = await showDialog({
    title: 'mover lançamentos',
    message: `mover ${count} lançamento${count>1?'s':''} pra "${target}"?`,
    okLabel: 'mover'
  });
  if(!ok) return;
  pushUndo();
  state.transactions.forEach(t=>{ if(selectedTxIds.has(t.id)) t.category = target; });
  await persistTx();
  clearSelection();
  renderRealizado();
  renderDashboard();
  showToast(`tintin! ${count} lançamento${count>1?'s':''} movido${count>1?'s':''} pra ${target}`, true);
});

/* ---------------- Categorias ---------------- */
function categoryTotal(name, type){
  return state.transactions.filter(t=>t.category===name && t.type===type).reduce((s,t)=>s+t.amount,0);
}
function categoryCount(name, type){
  return state.transactions.filter(t=>t.category===name && t.type===type).length;
}
function renderCategorias(){
  const dEl = document.getElementById('catListDespesa');
  const rEl = document.getElementById('catListReceita');
  const build = (list, type) => list.length===0
    ? '<div class="empty">nenhuma categoria ainda</div>'
    : list.slice().sort((a,b)=> categoryTotal(b,type)-categoryTotal(a,type)).map(name=>{
      const protegida = categoriasProtegidas().includes(name);
      return `
      <div class="cat-chip">
        <span class="cat-dot" style="background:${colorFor(name)}"></span>
        <div class="info">
          <div class="cname">${name}</div>
          <div class="ctotal">${categoryCount(name,type)} lançamento(s) · ${fmtBRL(categoryTotal(name,type))}</div>
        </div>
        <div class="cactions">
          ${protegida ? `<span class="cat-protected-tag" title="categoria do sistema — usada pro app rastrear investimentos automaticamente, não pode ser editada">
            <svg viewBox="0 0 24 24" fill="none" width="13" height="13"><rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" stroke-width="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </span>` : `
          <button class="icon-btn" onclick="renameCategory('${type}','${escapeAttr(name)}')" aria-label="renomear">
            <svg viewBox="0 0 24 24" fill="none"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>
          </button>
          <button class="icon-btn danger" onclick="deleteCategory('${type}','${escapeAttr(name)}')" aria-label="excluir">
            <svg viewBox="0 0 24 24" fill="none"><path d="M5 7h14M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2m-7 0 1 13a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          </button>`}
        </div>
      </div>`;}).join('');
  dEl.innerHTML = build(state.categories.despesa, 'despesa');
  rEl.innerHTML = build(state.categories.receita, 'receita');
}
document.querySelectorAll('.add-cat-btn').forEach(btn=>{
  guardAsyncClick(btn, async ()=>{
    const type = btn.dataset.t;
    const name = await showDialog({title:`nova categoria de ${type}`, message:'digite o nome da categoria:', withInput:true, defaultValue:'', okLabel:'criar'});
    if(!name) return;
    const trimmed = name.trim();
    if(!trimmed) return;
    if(state.categories[type].some(c=>c.toLowerCase()===trimmed.toLowerCase())){
      showToast('essa categoria já existe'); return;
    }
    pushUndo(async ()=>{
      await dbDeleteCategory(trimmed, type);
      await persistCats();
    });
    try{
      await dbCreateCategory(trimmed, type);
      await persistCats();
      renderCategorias();
      if(document.getElementById('view-previsao').classList.contains('active')) renderPrevisao();
      showToast('categoria criada', true);
    }catch(err){
      showToast('erro ao criar categoria: '+(err.message||''));
    }
  });
});
// Renomear categoria: como category_id é chave estrangeira no banco, isso é
// só um UPDATE do nome — não precisa reescrever cada lançamento/previsão,
// eles já "seguem" o novo nome por apontarem pro mesmo id (ver data-layer.js).
// A categoria marcada is_investimento e a marcada is_rendimento são
// especiais: o app rastreia aportes/retiradas e rendimento automático com
// base nelas (valor investido, breakdown de investimentos, etc). Renomear
// ou excluir quebraria esse rastreamento sem nenhum aviso, então ficam
// travadas aqui — é o único lugar que precisa saber disso.
function categoriasProtegidas(){ return [catInvestimento(), catRendimento()]; }
async function renameCategory(type, oldName){
  if(categoriasProtegidas().includes(oldName)){
    showToast(`erro: "${oldName}" é uma categoria do sistema (usada pro app rastrear investimentos automaticamente) e não pode ser renomeada.`);
    return;
  }
  const novo = await showDialog({title:'renomear categoria', message:`novo nome para "${oldName}":`, withInput:true, defaultValue:oldName, okLabel:'salvar'});
  if(!novo) return;
  const trimmed = novo.trim();
  if(!trimmed || trimmed===oldName) return;
  pushUndo(async ()=>{
    await dbRenameCategory(trimmed, type, oldName);
    state.transactions.forEach(t=>{ if(t.type===type && t.category===trimmed) t.category = oldName; });
    state.budgetItems.forEach(b=>{ if(b.category===trimmed && (b.type||'despesa')===type) b.category = oldName; });
    lastSyncedTransactions.forEach(t=>{ if(t.type===type && t.category===trimmed) t.category = oldName; });
    lastSyncedBudgetItems.forEach(b=>{ if(b.category===trimmed && (b.type||'despesa')===type) b.category = oldName; });
    await persistCats();
  });
  try{
    await dbRenameCategory(oldName, type, trimmed);
    // atualiza os textos em memória pra refletir na hora (o id no banco não mudou)
    state.transactions.forEach(t=>{ if(t.type===type && t.category===oldName) t.category = trimmed; });
    state.budgetItems.forEach(b=>{ if(b.category===oldName && (b.type||'despesa')===type) b.category = trimmed; });
    lastSyncedTransactions.forEach(t=>{ if(t.type===type && t.category===oldName) t.category = trimmed; });
    lastSyncedBudgetItems.forEach(b=>{ if(b.category===oldName && (b.type||'despesa')===type) b.category = trimmed; });
    await persistCats();
    renderCategorias();
    if(document.getElementById('view-previsao').classList.contains('active')) renderPrevisao();
    showToast('categoria renomeada', true);
  }catch(err){
    showToast('erro ao renomear: '+(err.message||''));
  }
}
async function deleteCategory(type, name){
  if(categoriasProtegidas().includes(name)){
    showToast(`erro: "${name}" é uma categoria do sistema (usada pro app rastrear investimentos automaticamente) e não pode ser excluída.`);
    return;
  }
  const count = categoryCount(name, type);
  const msg = count>0
    ? `"${name}" tem ${count} lançamento(s). Eles serão movidos para "Outros". Continuar?`
    : `excluir a categoria "${name}"?`;
  const ok = await showDialog({title:'excluir categoria', message: msg, okLabel:'excluir'});
  if(!ok) return;
  // captura quem pertence a essa categoria ANTES de excluir, pra saber exatamente
  // o que reverter no desfazer (sem confundir com itens que já eram "Outros")
  const affectedTxIds = state.transactions.filter(t=>t.type===type && t.category===name).map(t=>t.id);
  const affectedBudgetIds = state.budgetItems.filter(b=>b.category===name && (b.type||'despesa')===type).map(b=>b.id);
  pushUndo(async ()=>{
    await dbCreateCategory(name, type);
    affectedTxIds.forEach(id=>{ const t = state.transactions.find(x=>x.id===id); if(t) t.category = name; });
    affectedBudgetIds.forEach(id=>{ const b = state.budgetItems.find(x=>x.id===id); if(b) b.category = name; });
    // marca o "último sincronizado" como Outros (o que está de fato no banco agora),
    // pra persistTx/persistBudgetItems detectarem a diferença e regravarem certinho
    lastSyncedTransactions.forEach(t=>{ if(affectedTxIds.includes(t.id)) t.category = 'Outros'; });
    lastSyncedBudgetItems.forEach(b=>{ if(affectedBudgetIds.includes(b.id)) b.category = 'Outros'; });
    await persistCats();
    await persistTx();
    await persistBudgetItems();
  });
  try{
    await dbDeleteCategory(name, type);
    // espelha localmente a reatribuição pra "Outros" que já aconteceu no banco
    state.transactions.forEach(t=>{ if(t.type===type && t.category===name) t.category = 'Outros'; });
    state.budgetItems.forEach(b=>{ if(b.category===name && (b.type||'despesa')===type) b.category = 'Outros'; });
    lastSyncedTransactions.forEach(t=>{ if(t.type===type && t.category===name) t.category = 'Outros'; });
    lastSyncedBudgetItems.forEach(b=>{ if(b.category===name && (b.type||'despesa')===type) b.category = 'Outros'; });
    await persistCats();
    renderCategorias();
    if(document.getElementById('view-previsao').classList.contains('active')) renderPrevisao();
    showToast('categoria excluída', true);
  }catch(err){
    showToast('erro ao excluir categoria: '+(err.message||''));
  }
}

/* ---------------- Modal / Form ---------------- */
const overlay = document.getElementById('modalOverlay');
function openModal(){ overlay.classList.add('open'); }
function closeModal(){ overlay.classList.remove('open'); editingId=null; }
document.getElementById('btnNovo').addEventListener('click', ()=>{
  editingId = null;
  document.getElementById('modalTitle').textContent = 'novo lançamento';
  document.getElementById('txId').value='';
  document.getElementById('txDate').value = todayISO();
  document.getElementById('txDesc').value='';
  document.getElementById('txAmount').value='';
  document.getElementById('txTags').value='';
  document.getElementById('txRepeat').value='none';
  document.getElementById('txRepeat').closest('.field').style.display = '';
  setModalType('despesa');
  openModal();
});
document.getElementById('modalClose').addEventListener('click', closeModal);
document.getElementById('modalCancel').addEventListener('click', closeModal);
overlay.addEventListener('click', (e)=>{ if(e.target===overlay) closeModal(); });

function setModalType(t){
  modalType = t;
  document.querySelectorAll('.type-toggle button').forEach(b=>b.classList.toggle('active', b.dataset.t===t));
  const sel = document.getElementById('txCategory');
  sel.innerHTML = state.categories[t].map(c=>`<option value="${c}">${c}</option>`).join('');
}
document.querySelectorAll('.type-toggle button').forEach(b=>{
  b.addEventListener('click', ()=> setModalType(b.dataset.t));
});

window.openEdit = function(id){
  const t = state.transactions.find(x=>x.id===id);
  if(!t) return;
  editingId = id;
  document.getElementById('modalTitle').textContent = 'editar lançamento';
  document.getElementById('txId').value = id;
  document.getElementById('txDate').value = t.date;
  document.getElementById('txDesc').value = t.desc;
  document.getElementById('txAmount').value = t.amount.toFixed(2).replace('.', ',');
  document.getElementById('txTags').value = (t.tags||[]).join(', ');
  document.getElementById('txRepeat').value = 'none';
  document.getElementById('txRepeat').closest('.field').style.display = 'none';
  setModalType(t.type);
  document.getElementById('txCategory').value = t.category;
  openModal();
};
window.deleteTx = async function(id){
  const tx = state.transactions.find(t=>t.id===id);
  const ok = await showDialog({title:'excluir lançamento', message:'excluir este lançamento?', okLabel:'excluir'});
  if(!ok) return;
  pushUndo();
  state.transactions = state.transactions.filter(t=>t.id!==id);
  await persistTx();
  renderRealizado();
  renderDashboard();
  if(tx) dbLogAudit(`excluiu lançamento "${tx.desc}" (${tx.type}, ${fmtBRL(tx.amount)}) de ${fmtDate(tx.date)}`);
  showToast('lançamento excluído', true);
};

['txDate','txDesc','txCategory','txAmount'].forEach(id=>{
  document.getElementById(id).addEventListener('input', (e)=> e.target.classList.remove('invalid'));
  document.getElementById(id).addEventListener('change', (e)=> e.target.classList.remove('invalid'));
});

['txDate','txDesc','txCategory','txAmount','txTags'].forEach(id=>{
  document.getElementById(id).addEventListener('keydown', (e)=>{
    if(e.key==='Enter'){ e.preventDefault(); document.getElementById('txSaveBtn').click(); }
  });
});
guardAsyncClick(document.getElementById('txSaveBtn'), async (e)=>{
  e.preventDefault();
  try{
    const dateEl = document.getElementById('txDate');
    const descEl = document.getElementById('txDesc');
    const catEl = document.getElementById('txCategory');
    const amountEl = document.getElementById('txAmount');
    [dateEl,descEl,catEl,amountEl].forEach(el=>el.classList.remove('invalid'));

    const date = dateEl.value;
    const desc = descEl.value.trim();
    const category = catEl.value;
    const amountRaw = amountEl.value;
    const amount = parseAmount(amountRaw);
    const tags = document.getElementById('txTags').value.split(',').map(s=>s.trim()).filter(Boolean);
    const repeat = document.getElementById('txRepeat').value;

    const invalids = [];
    if(!date) invalids.push(dateEl);
    if(!desc) invalids.push(descEl);
    if(!category) invalids.push(catEl);
    if(amountRaw==='' || isNaN(amount) || amount<0) invalids.push(amountEl);

    if(invalids.length){
      invalids.forEach(el=>el.classList.add('invalid'));
      invalids[0].focus();
      showToast('preencha os campos destacados em laranja');
      return;
    }

    let addedCount = 1;
    let auditMsg;
    pushUndo();
    if(editingId){
      const t = state.transactions.find(x=>x.id===editingId);
      const oldAmount = t.amount, oldDesc = t.desc;
      Object.assign(t, { date, desc, category, amount, type: modalType, tags });
      auditMsg = `editou lançamento "${oldDesc}" de ${fmtBRL(oldAmount)} para ${fmtBRL(amount)} (${fmtDate(date)})`;
    } else {
      const nextId = () => crypto.randomUUID();
      state.transactions.push({ id: nextId(), date, desc, category, amount, type: modalType, tags });
      if(repeat==='weekly' || repeat==='monthly'){
        const recurringId = 'rec_'+Date.now();
        state.transactions[state.transactions.length-1].recurringId = recurringId;
        for(let i=1;i<12;i++){
          const d2 = repeat==='weekly' ? addDays(date, 7*i) : addMonths(date, i);
          state.transactions.push({ id: nextId(), date:d2, desc, category, amount, type: modalType, tags, recurringId });
        }
        addedCount = 12;
      }
      auditMsg = addedCount>1
        ? `criou lançamento "${desc}" (${modalType}, ${fmtBRL(amount)}) repetindo em ${addedCount} ocorrências a partir de ${fmtDate(date)}`
        : `criou lançamento "${desc}" (${modalType}, ${fmtBRL(amount)}) em ${fmtDate(date)}`;
    }
    await persistTx();
    closeModal();
    currentMonth = date.slice(0,7);
    saldosMonth = date.slice(0,7);
    realizadoMonth = date.slice(0,7);
    renderDashboard();
    renderRealizado();
    renderSaldos();
    dbLogAudit(auditMsg);
    showToast(addedCount>1 ? `tintin! ${addedCount} lançamentos criados` : 'tintin! lançamento salvo', true);
  }catch(err){
    showToast('erro ao salvar: ' + (err && err.message ? err.message : 'tente novamente'));
  }
});

/* ---------------- Exportar dados ---------------- */
document.getElementById('btnBackup').addEventListener('click', ()=>{
  try{
    const snapshot = {
      exportado_em: new Date().toISOString(),
      transacoes: state.transactions,
      categorias: state.categories,
      valor_investido_base: state.investedBase,
      previsao: state.budgetItems,
      meses_fechados: state.closedMonths,
      saldo_inicial_manual: state.saldoInicialOverrides,
      provisoes: state.provisions,
      provisoes_movimentacoes: state.provisionMovements,
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {type:'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tintin-dados-'+todayISO()+'.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(url), 2000);
    showToast(`tintin! dados exportados (${state.transactions.length} lançamentos, ${state.budgetItems.length} previsões)`);
  }catch(err){
    showToast('erro ao exportar dados: '+(err && err.message ? err.message : 'tente novamente'));
  }
});

/* ---------------- Helpers ---------------- */
function escapeHtml(s){
  return String(s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function escapeAttr(s){ return String(s).replace(/'/g, "\\'"); }

/* ---------------- Barra de abas: troca pro tom claro/vidro ao rolar ---------------- */
(function(){
  const SCROLL_THRESHOLD = 40;
  function onScroll(){
    document.body.classList.toggle('scrolled', window.scrollY > SCROLL_THRESHOLD);
  }
  window.addEventListener('scroll', onScroll, { passive:true });
  onScroll();
})();

/* ---------------- Init ---------------- */
let appDataReady = false;   // usados pelo recarregamento automático (refreshDataIfStale)
let lastDataLoadAt = 0;
let refreshingData = false;
async function initApp(){
  currentMonth = todayISO().slice(0,7);
  saldosMonth = currentMonth;
  try{
    await loadState();
  }catch(e){
    showToast('não foi possível carregar seus dados — verifique sua conexão e recarregue a página. ('+(e.message||'')+')');
    return;
  }
  await lockSaldoInicialDosMesesIniciados();
  if(!allMonthsSorted().includes(currentMonth)){
    const months = allMonthsSorted();
    if(months.length) currentMonth = months[months.length-1];
  }
  saldosMonth = currentMonth;
  realizadoMonth = currentMonth;
  previsaoMonth = shiftMonth(currentMonth, 1);
  renderDashboard();
  renderRealizado();
  renderCategorias();
  renderSaldos();
  renderPrevisao();
  renderProvisoes();
  appDataReady = true;
  lastDataLoadAt = Date.now();
  // conferência do saldo inicial vem antes dos lembretes (o card é obrigatório)
  await checkConferenciaSaldo();
  if(!checkDailyReminder()) checkInvestReminder();
}

/* ---------------- Recarregar ao voltar pro app ---------------- */
// O app só busca os dados do banco ao abrir. Quem usa PC e celular ao mesmo
// tempo ficava com uma das telas desatualizada (ex: o celular aberto desde
// ontem não vê o ajuste de previsão feito hoje no PC) — e qualquer ação nela
// partia de dados velhos. Agora, ao voltar pro app (trocar de aba, desbloquear
// o celular, focar a janela), recarrega tudo do banco. Nunca recarrega no meio
// de uma ação: com algum modal aberto ou gravação em andamento, espera a
// próxima volta pro app.
const REFRESH_MIN_INTERVAL_MS = 15000;
async function refreshDataIfStale(){
  if(!appDataReady || refreshingData) return;
  if(document.visibilityState!=='visible') return;
  if(Date.now()-lastDataLoadAt < REFRESH_MIN_INTERVAL_MS) return;
  if(persistInFlight>0) return;
  if(document.querySelector('.modal-overlay.open')) return;
  if(document.querySelector('[data-busy="1"]')) return;
  refreshingData = true;
  try{
    await loadState();
    lastDataLoadAt = Date.now();
    // o "desfazer" guardava uma foto do estado antigo — restaurar ela agora
    // regravaria dados desatualizados, então descarta
    lastSnapshot = null;
    lastUndoFn = null;
    // se o mês virou com o app aberto, trava o saldo inicial do mês novo agora
    await lockSaldoInicialDosMesesIniciados();
    renderDashboard();
    renderRealizado();
    renderCategorias();
    renderSaldos();
    renderPrevisao();
    renderProvisoes();
  }catch(e){
    console.error('não foi possível atualizar os dados:', e);
  }finally{
    refreshingData = false;
  }
  checkConferenciaSaldo(); // se o mês virou com o app aberto, pede a conferência agora
}
document.addEventListener('visibilitychange', refreshDataIfStale);
window.addEventListener('focus', refreshDataIfStale);
window.addEventListener('pageshow', (e)=>{ if(e.persisted) refreshDataIfStale(); });
// o app só carrega dados depois que auth.js confirma que o usuário está logado.
// antes disso, checa se a conta ainda precisa passar pelo onboarding — se a
// checagem falhar por qualquer motivo, nunca trava o usuário: segue pro painel.
document.addEventListener('tintin:authenticated', async (e)=>{
  let onboardingDone = true;
  try{
    onboardingDone = await dbGetOnboardingStatus();
  }catch(err){
    onboardingDone = true;
  }
  if(onboardingDone){
    initApp();
  } else {
    startOnboarding(e.detail.user, initApp);
  }
});

function checkDailyReminder(){
  const today = todayISO();
  if(state.dismissedReminders.includes(today)) return false;
  const items = state.budgetItems.filter(b=>b.date===today && (b.type||'despesa')==='despesa');
  if(items.length===0) return false;
  const total = items.reduce((s,b)=>s+b.amount,0);
  document.getElementById('reminderList').innerHTML = items.map(b=>`
    <div class="reminder-item">
      <span class="cat-dot" style="background:${colorFor(b.category)}"></span>
      <span class="rname">${escapeHtml(b.category)} — ${escapeHtml(b.desc)}</span>
      <span class="ramt">${fmtBRL(b.amount)}</span>
    </div>`).join('');
  document.getElementById('reminderTotal').textContent = `total previsto pra hoje: ${fmtBRL(total)}`;
  document.getElementById('reminderOverlay').classList.add('open');
  return true;
}
async function dismissReminder(){
  const today = todayISO();
  if(!state.dismissedReminders.includes(today)) state.dismissedReminders.push(today);
  try{ await dbDismissReminder(today); }catch(e){ /* não crítico */ }
  await persistDismissedReminders();
  document.getElementById('reminderOverlay').classList.remove('open');
}
document.getElementById('reminderOk').addEventListener('click', dismissReminder);
guardAsyncClick(document.getElementById('reminderGoMapa'), async ()=>{
  await dismissReminder();
  saldosMonth = todayISO().slice(0,7);
  selectTab('saldos');
});

// LEMBRETE DE FECHAMENTO DO MÊS: o método pede pra fechar o mês e investir a
// diferença (ganhos - previsão do mês seguinte) logo no início do mês novo —
// como isso é 100% manual (sem fechamento automático), esse popup é o único
// empurrão que existe pra pessoa não esquecer. Guardado no localStorage (não
// no Supabase) igual a preferência de "saldo do dia" — é só um "já vi isso
// esse mês", não precisa sincronizar entre aparelhos.
function investReminderDismissKey(ym){ return 'tintin_invest_reminder_dismissed_' + ym; }
function checkInvestReminder(){
  const ymAtual = todayISO().slice(0,7);
  let jaViu = false;
  try{ jaViu = !!localStorage.getItem(investReminderDismissKey(ymAtual)); }catch(e){}
  if(jaViu) return false;

  const diaDoMes = Number(todayISO().slice(8,10));
  if(diaDoMes > 5) return false; // só faz sentido lembrar bem no início do mês

  const jaFechou = state.transactions.some(t=>t.category===catInvestimento() && t.date.slice(0,7)===ymAtual);
  if(jaFechou) return false; // já tem aporte/retirada registrado esse mês — não incomoda de novo

  const nextMonth = shiftMonth(ymAtual, 1);
  const previstoProximo = computeBudgetTotal(nextMonth, 'despesa');
  if(previstoProximo<=0) return false; // sem previsão do mês que vem ainda, não dá pra fechar a conta

  document.getElementById('investReminderMsg').textContent =
    `${monthLabelOf(ymAtual)} começou — hora de fechar as contas do mês passado e investir a diferença.`;
  document.getElementById('investReminderOverlay').classList.add('open');
  return true;
}
function dismissInvestReminder(){
  const ymAtual = todayISO().slice(0,7);
  try{ localStorage.setItem(investReminderDismissKey(ymAtual), '1'); }catch(e){}
  document.getElementById('investReminderOverlay').classList.remove('open');
}
document.getElementById('investReminderLater').addEventListener('click', dismissInvestReminder);
document.getElementById('investReminderGo').addEventListener('click', ()=>{
  dismissInvestReminder();
  selectTab('investimentos');
});

