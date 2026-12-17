// Painel ADM. Todas as operações aqui são validadas também pelas regras do
// Firestore: só funcionam para usuários logados que estão na coleção /admins.
import { app, db, EMULADOR } from './firebase.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail,
  EmailAuthProvider, reauthenticateWithCredential, updatePassword, connectAuthEmulator,
} from '/vendor/firebase/13.4.0/firebase-auth.js';
import {
  collection, doc, getDoc, getDocs, onSnapshot, setDoc, updateDoc, deleteDoc, addDoc,
  writeBatch, serverTimestamp, query, where, deleteField, orderBy, limit,
  terminate, clearIndexedDbPersistence,
} from '/vendor/firebase/13.4.0/firebase-firestore.js';
import {
  CONFIG_PADRAO, brl, faixa, soDigitos, formatarTelefone, campoTelefone, linkWhatsApp, escapar, toast, prepararImagem,
} from './util.js';

const auth = getAuth(app);
if (EMULADOR) connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });

const $ = (id) => document.getElementById(id);
const estado = {
  rifas: [],
  reservas: [],     // todas as reservas (dados privados)
  config: { ...CONFIG_PADRAO },
  numRifa: null,
  numFiltro: 'todos',
  cobradores: [],
  acessos: [],
  tentativas: [],
  parar: [],
};

/* ================= Autenticação ================= */
auth.languageCode = 'pt-BR';
const LIMITE_INATIVO = 12 * 60 * 60 * 1000; // 12 horas sem usar o painel = sai sozinho
let entrouAgora = false;

function mostrar(tela) {
  $('tela-carregando').hidden = tela !== 'carregando';
  $('tela-login').hidden = tela !== 'login';
  $('tela-painel').hidden = tela !== 'painel';
}

// Descrição curta do aparelho (ex.: "Android · Chrome"), para o registro de segurança.
function aparelho() {
  const ua = navigator.userAgent;
  const so = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Outro';
  const nav = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Navegador';
  return `${so} · ${nav}`.slice(0, 100);
}

const lerUltimoUso = () => { try { return Number(localStorage.getItem('adm-ultimo-uso')) || 0; } catch { return 0; } };
function marcarUso() { try { localStorage.setItem('adm-ultimo-uso', String(Date.now())); } catch { /* ok */ } }
let ultimaMarca = 0;
['click', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, () => {
  if (auth.currentUser && Date.now() - ultimaMarca > 60_000) { ultimaMarca = Date.now(); marcarUso(); }
}, { passive: true }));
setInterval(() => {
  if (auth.currentUser && Date.now() - lerUltimoUso() > LIMITE_INATIVO) sairPorInatividade();
}, 60_000);
async function sairPorInatividade() {
  await signOut(auth);
  $('login-erro').textContent = 'Por segurança, você saiu depois de 12 horas sem usar o painel. Entre de novo.';
}

onAuthStateChanged(auth, async (user) => {
  pararOuvintes();
  if (!user) { mostrar('login'); return; }
  if (!entrouAgora && lerUltimoUso() && Date.now() - lerUltimoUso() > LIMITE_INATIVO) { await sairPorInatividade(); return; }
  mostrar('carregando');
  // Começa a buscar os dados junto com a conferência de ADM (em vez de esperar uma pela outra).
  estado.adminConfirmado = false;
  iniciarOuvintes();
  let ehAdmin = false;
  try { ehAdmin = (await getDoc(doc(db, 'admins', user.uid))).exists(); } catch { ehAdmin = false; }
  if (!ehAdmin) {
    pararOuvintes();
    await signOut(auth);
    mostrar('login');
    $('login-erro').textContent = 'Esta conta não tem permissão de administrador.';
    return;
  }
  marcarUso();
  if (entrouAgora) {
    entrouAgora = false;
    addDoc(collection(db, 'acessos'), { uid: user.uid, aparelho: aparelho(), quando: serverTimestamp() }).catch(() => {});
  }
  estado.adminConfirmado = true;
  $('conta-email').textContent = user.email;
  mostrar('painel');
  redesenhar();
});

// Limite de tentativas de login: no máximo 5 a cada 15 min (por dispositivo). Complementa a proteção do Firebase, que já bloqueia por IP no servidor.
const RL_KEY = 'rl_login_rifa', RL_MAX = 5, RL_WIN = 15 * 60 * 1000;
function rlArr(){ try { return JSON.parse(localStorage.getItem(RL_KEY)) || []; } catch (_) { return []; } }
function rlPurge(){ const n = Date.now(), a = rlArr().filter(t => n - t < RL_WIN); try { localStorage.setItem(RL_KEY, JSON.stringify(a)); } catch (_) {} return a; }
function rlBloqueado(){ const a = rlPurge(); if (a.length < RL_MAX) return 0; const r = RL_WIN - (Date.now() - Math.min(...a)); return r > 0 ? r : 0; }
function rlFalha(){ const a = rlPurge(); a.push(Date.now()); try { localStorage.setItem(RL_KEY, JSON.stringify(a)); } catch (_) {} }
function rlLimpar(){ try { localStorage.setItem(RL_KEY, '[]'); } catch (_) {} }
function rlMin(ms){ return Math.max(1, Math.ceil(ms / 60000)); }
// Durante o bloqueio, trava o campo de senha e o botão, com contagem regressiva, e libera sozinho quando o tempo acaba.
let rlTimer = null;
function rlAplicar() {
  const senha = $('login-senha'), btn = $('btn-entrar'), erro = $('login-erro');
  if (rlTimer) clearInterval(rlTimer);
  const tick = () => {
    const left = rlBloqueado();
    if (left <= 0) { clearInterval(rlTimer); rlTimer = null; if (senha) senha.disabled = false; if (btn) btn.disabled = false; erro.textContent = ''; return; }
    if (senha) senha.disabled = true;
    if (btn) btn.disabled = true;
    const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    erro.textContent = 'Muitas tentativas. Aguarde ' + m + ' min ' + (s < 10 ? '0' : '') + s + ' s para tentar de novo.';
  };
  tick();
  rlTimer = setInterval(tick, 1000);
}
if (rlBloqueado() > 0) rlAplicar();

$('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-erro').textContent = '';
  $('login-info').textContent = '';
  const btn = $('btn-entrar');
  const email = $('login-email').value.trim();
  if (rlBloqueado() > 0) { rlAplicar(); return; }
  btn.disabled = true;
  try {
    entrouAgora = true;
    await signInWithEmailAndPassword(auth, email, $('login-senha').value);
    $('login-senha').value = '';
    rlLimpar();
  } catch (err) {
    entrouAgora = false;
    // Registra a tentativa errada (só o ADM consegue ler esse registro).
    addDoc(collection(db, 'tentativas'), { email: email.slice(0, 100), aparelho: aparelho(), quando: serverTimestamp() }).catch(() => {});
    rlFalha();
    if (rlBloqueado() > 0) { rlAplicar(); }
    else { $('login-erro').textContent = err.code === 'auth/too-many-requests' ? 'Muitas tentativas. Aguarde alguns minutos.' : 'E-mail ou senha incorretos.'; }
  } finally { if (rlBloqueado() <= 0) btn.disabled = false; }
});

// Esqueci a senha: a mensagem é sempre a mesma, para não revelar se o e-mail tem conta.
$('btn-esqueci').addEventListener('click', async () => {
  $('login-erro').textContent = '';
  const email = $('login-email').value.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { $('login-erro').textContent = 'Digite seu e-mail no campo acima e toque de novo.'; return; }
  try { await sendPasswordResetEmail(auth, email); } catch (err) {
    if (err.code === 'auth/too-many-requests') { $('login-erro').textContent = 'Muitas tentativas. Aguarde alguns minutos.'; return; }
  }
  $('login-info').textContent = 'Se esse e-mail tiver acesso, você vai receber um link para criar uma nova senha. Veja também o spam.';
});

// Sair: além de desconectar, apaga a cópia dos dados (nomes e WhatsApp dos compradores)
// que o painel guarda neste aparelho. Se outra aba do painel estiver aberta, a cópia fica
// até a próxima saída (o Firestore não deixa apagar com outra aba usando).
$('btn-sair').addEventListener('click', async () => {
  try { await signOut(auth); } catch { /* ok */ }
  try { await terminate(db); await clearIndexedDbPersistence(db); } catch { /* outra aba aberta */ }
  location.reload();
});

// Senha forte: pelo menos 8 caracteres, com letra minúscula e número.
function senhaFraca(s) {
  if (s.length < 8) return 'A nova senha precisa ter pelo menos 8 caracteres.';
  if (!/[a-z]/.test(s)) return 'A nova senha precisa ter pelo menos uma letra minúscula.';
  if (!/[0-9]/.test(s)) return 'A nova senha precisa ter pelo menos um número.';
  return '';
}

$('form-senha').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('senha-erro').textContent = '';
  const nova = $('senha-nova').value;
  const problema = senhaFraca(nova);
  if (problema) { $('senha-erro').textContent = problema; return; }
  try {
    const cred = EmailAuthProvider.credential(auth.currentUser.email, $('senha-atual').value);
    await reauthenticateWithCredential(auth.currentUser, cred);
    await updatePassword(auth.currentUser, nova);
    e.target.reset();
    toast('Senha alterada com sucesso!');
  } catch (err) {
    $('senha-erro').textContent = err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password'
      ? 'Senha atual incorreta.'
      : err.code === 'auth/password-does-not-meet-requirements' ? 'A senha não atende às regras de segurança.'
        : `Não foi possível alterar: ${err.code || err.message}`;
  }
});

/* ================= Dados em tempo real ================= */
function iniciarOuvintes() {
  const erro = (e) => {
    console.error(e);
    if (!estado.adminConfirmado && e.code === 'permission-denied') return; // ainda conferindo se é ADM
    toast('Erro ao carregar dados: ' + (e.code || e.message), 'erro');
  };
  estado.parar.push(onSnapshot(collection(db, 'rifas'), (s) => {
    estado.rifas = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
    if (!estado.rifas.some((r) => r.id === estado.numRifa)) {
      let salvo = null;
      try { salvo = localStorage.getItem('adm-cartela'); } catch { /* ok */ }
      estado.numRifa = (estado.rifas.find((r) => r.id === salvo) || estado.rifas[0])?.id || null;
      estado.resFiltroInicial = true;
    }
    redesenhar();
  }, erro));
  estado.parar.push(onSnapshot(collection(db, 'reservas'), (s) => {
    estado.reservas = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    redesenhar();
  }, erro));
  estado.parar.push(onSnapshot(query(collection(db, 'acessos'), orderBy('quando', 'desc'), limit(20)), (s) => {
    estado.acessos = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    desenharSeguranca();
  }, erro));
  estado.parar.push(onSnapshot(query(collection(db, 'tentativas'), orderBy('quando', 'desc'), limit(50)), (s) => {
    estado.tentativas = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    desenharSeguranca();
  }, erro));
  // Telefones de quem cobra: documento privado (só o ADM lê).
  estado.parar.push(onSnapshot(doc(db, 'privado/cobranca'), (s) => {
    estado.cobradores = (s.exists() ? s.data().pessoas : []) || [];
    desenharCobradores();
    redesenhar();
  }, erro));
  estado.parar.push(onSnapshot(doc(db, 'config/site'), (s) => {
    estado.config = { ...CONFIG_PADRAO, ...(s.exists() ? s.data() : {}) };
    desenharPagina();
  }, erro));
}

function pararOuvintes() {
  estado.parar.forEach((f) => f());
  estado.parar = [];
}

function redesenhar() {
  if ($('dlg-pessoa')?.open) desenharPessoa();
  desenharResumo();
  desenharSelects();
  desenharNumeros();
  desenharReservas();
  desenharRifas();
}

const rifaPorId = (id) => estado.rifas.find((r) => r.id === id);
const reservasDa = (rifaId) => estado.reservas.filter((r) => r.rifaId === rifaId);

/* ================= Navegação ================= */
$('adm-abas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-secao]');
  if (!b) return;
  document.querySelectorAll('#adm-abas button').forEach((x) => x.classList.toggle('ativa', x === b));
  document.querySelectorAll('[data-painel]').forEach((s) => { s.hidden = s.dataset.painel !== b.dataset.secao; });
});

function irPara(secao) {
  document.querySelector(`#adm-abas [data-secao="${secao}"]`).click();
}

/* ================= Resumo ================= */
function estatisticas(r) {
  const { ini, fim } = faixa(r);
  const res = reservasDa(r.id).filter((x) => x.numero >= ini && x.numero <= fim);
  const vendidos = res.filter((x) => x.status === 'vendido').length;
  const reservados = res.filter((x) => x.status !== 'vendido').length;
  const preco = Number(r.preco) || 0;
  return {
    vendidos, reservados, livres: r.totalNumeros - vendidos - reservados,
    arrecadado: vendidos * preco, aReceber: reservados * preco,
  };
}

// Resumo: um quadradinho por rifa; ao clicar, o painel mostra só aquela rifa.
function desenharResumo() {
  $('resumo-cartelas').innerHTML = estado.rifas.map((r, i) => {
    const s = estatisticas(r);
    const { ini, fim } = faixa(r);
    const pct = r.totalNumeros ? Math.round(((s.vendidos + s.reservados) / r.totalNumeros) * 100) : 0;
    const sel = r.id === estado.numRifa;
    return `<button type="button" class="cartela-quadro ${sel ? 'selecionada' : ''}" data-cartela="${escapar(r.id)}" aria-pressed="${sel}">
      <span class="cq-topo"><strong>${escapar(r.nome)}</strong>${r.emBreve ? '<em>em breve</em>' : ''}</span>
      <span class="cq-faixa">${ini} a ${fim}</span>
      <span class="cq-barra"><i style-w="${pct}"></i></span>
      <span class="cq-falta"><b>${s.livres}</b> faltam</span>
      <span class="cq-linha">${s.vendidos} pagos · ${s.reservados} reservados</span>
    </button>`;
  }).join('') || '<p class="vazio">Nenhuma rifa cadastrada.</p>';
  // largura das barras via CSSOM (a política de segurança não permite style no HTML)
  document.querySelectorAll('#resumo-cartelas [style-w]').forEach((el) => { el.style.width = `${el.getAttribute('style-w')}%`; });

  const r = rifaPorId(estado.numRifa);
  $('resumo-detalhe').hidden = !r;
  if (!r) return;
  const s = estatisticas(r);
  const { ini, fim } = faixa(r);
  $('resumo-titulo').textContent = `${r.nome} · números ${ini} a ${fim}`;
  $('resumo-geral').innerHTML = `
    <div class="destaque-falta"><span>Faltam vender</span><strong>${s.livres}</strong><small>de ${r.totalNumeros} números</small></div>
    <div><span>Pagos</span><strong>${s.vendidos}</strong></div>
    <div><span>Reservados</span><strong>${s.reservados}</strong></div>
    <div><span>Arrecadado</span><strong>${brl(s.arrecadado)}</strong></div>
    <div><span>A receber</span><strong>${brl(s.aReceber)}</strong></div>`;
  const lista = pedidos().filter((g) => g.rifaId === r.id)
    .sort((a, b) => (a.situacao === 'pago') - (b.situacao === 'pago') || b.data - a.data);
  $('resumo-pedidos').innerHTML = lista.map(cartaoPedido).join('')
    || '<p class="vazio">Ninguém comprou nesta rifa ainda.</p>';
}

function escolherCartela(id) {
  estado.numRifa = id;
  try { localStorage.setItem('adm-cartela', id); } catch { /* ok */ }
  if (typeof lote !== 'undefined') { lote.nums.clear(); desenharLote(); }
  if ($('res-rifa').querySelector(`option[value="${CSS.escape(id)}"]`)) $('res-rifa').value = id;
  desenharSelects();
  redesenhar();
}

$('resumo-cartelas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cartela]');
  if (b) escolherCartela(b.dataset.cartela);
});

function desenharSelects() {
  const opcoes = estado.rifas.map((r) => `<option value="${escapar(r.id)}">${escapar(r.nome)}</option>`).join('');
  $('num-rifa').innerHTML = opcoes;
  if (estado.numRifa) $('num-rifa').value = estado.numRifa;
  const atual = $('res-rifa').value;
  $('res-rifa').innerHTML = '<option value="">Todas as cartelas</option>' + opcoes;
  $('res-rifa').value = rifaPorId(atual) ? atual : '';
  if (estado.resFiltroInicial && estado.numRifa) { $('res-rifa').value = estado.numRifa; estado.resFiltroInicial = false; }
}

/* ================= Números ================= */
$('num-rifa').addEventListener('change', (e) => escolherCartela(e.target.value));
document.querySelector('[data-painel="numeros"] .segmentado').addEventListener('click', (e) => {
  const b = e.target.closest('[data-nfiltro]');
  if (!b) return;
  estado.numFiltro = b.dataset.nfiltro;
  document.querySelectorAll('[data-nfiltro]').forEach((x) => x.classList.toggle('ativo', x === b));
  desenharNumeros();
});

// Terminou de digitar os 11 números do WhatsApp: sai do campo, libera os atalhos 1, 2 e 3
// e os botões piscam de leve.
$('dn-tel').addEventListener('input', () => {
  if (soDigitos($('dn-tel').value).length !== 11) { $('dn-acoes').classList.remove('pronto'); return; }
  $('dn-acoes').classList.add('pronto');
  $('dlg-num').focus();
  $('dn-atalhos').textContent = 'Pronto! Agora é só apertar 1, 2 ou 3 no teclado.';
});

// Atalhos de teclado na janela do número (fora dos campos de texto): 1, 2 e 3.
$('dlg-num').addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!['1', '2', '3'].includes(e.key)) return;
  const b = $('dn-acoes').querySelector(`[data-tecla="${e.key}"]`);
  if (b && !b.disabled) { e.preventDefault(); b.click(); }
});

// Lista de nomes no canto direito da aba Números (só da rifa escolhida).
function desenharNomesLado(r) {
  const grupos = pedidos().filter((g) => g.rifaId === r.id);
  const linha = (g, itens) => {
    const pago = itens[0].status === 'vendido';
    const ag = pago && agradecimentoDe(itens);
    const marca = !pago && avisosDe(itens) ? ` <em class="mini-aviso">📣${avisosDe(itens)}</em>`
      : ag ? ` <em class="mini-ok" title="Agradecido${ag.agradecidoPor ? ` por ${escapar(ag.agradecidoPor)}` : ''}">💚</em>` : '';
    return `<li><button type="button" data-pessoa="${escapar(g.chave)}">
      <strong>${escapar(g.nome)}${marca}</strong><span>${itens.map((x) => x.numero).join(', ')}</span></button></li>`;
  };
  const res = grupos.filter((g) => g.pendentes.length).map((g) => linha(g, g.pendentes));
  const pag = grupos.map((g) => [g, g.itens.filter((x) => x.status === 'vendido')]).filter(([, it]) => it.length).map(([g, it]) => linha(g, it));
  $('nl-reservados').innerHTML = res.join('') || '<li class="vazio-lado">Ninguém reservado</li>';
  $('nl-pagos').innerHTML = pag.join('') || '<li class="vazio-lado">Ninguém pagou ainda</li>';
  $('nl-qtd-res').textContent = res.length ? `(${res.length})` : '';
  $('nl-qtd-pag').textContent = pag.length ? `(${pag.length})` : '';
}
document.querySelector('.nomes-lado').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pessoa]');
  if (b) abrirPessoa(b.dataset.pessoa);
});

// Ficha da pessoa (a partir da lista do canto): confirmar pagamento de todos, cobrar ou agradecer.
let pessoaAtual = null;
function abrirPessoa(chave) {
  pessoaAtual = chave;
  desenharPessoa();
  if (!$('dlg-pessoa').open) $('dlg-pessoa').showModal();
}
function desenharPessoa() {
  const g = pedidos().find((x) => x.chave === pessoaAtual);
  if (!g) { if ($('dlg-pessoa').open) $('dlg-pessoa').close(); return; }
  $('pessoa-conteudo').innerHTML = cartaoPedido(g);
}
$('pessoa-conteudo').addEventListener('click', (e) => {
  if (e.target.closest('[data-abrir]')) $('dlg-pessoa').close();
  cliquePedido(e);
});
$('pessoa-fechar').addEventListener('click', () => $('dlg-pessoa').close());

/* ---------- Agradecer quem pagou (com o link do site oficial) ---------- */
const SITE_OFICIAL = 'https://charifa.guga-sites.com.br';
function linkSiteDaPessoa(rifaId) {
  return `${SITE_OFICIAL}/#${rifaId}`;
}
function linkAgradecer({ nome, telefone, numeros, rifaId }, cobrador) {
  const quem = `${cobrador.artigo ? `${cobrador.artigo} ` : ''}${cobrador.nome}`;
  const varios = numeros.length > 1;
  const texto = [
    `Eiii ${nomeCurto(nome)}! 🥰 Aqui é ${quem}.`,
    '',
    `Seu Pix chegou! ${varios ? 'Seus números estão confirmados' : 'Seu número está confirmado'}: ${juntarE(numeros)} ✅`,
    'Obrigado por colocar um tijolinho no nosso novo lar 🧱❤️',
    '',
    `Acompanhe a rifa aqui 👇`,
    linkSiteDaPessoa(rifaId),
    '',
    'Você faz parte de um sonho que está virando realidade 🏡✨',
    'Que Deus continue sempre te abençoando e multiplique tudo de bom na sua vida 🙏💛',
  ].join('\n');
  return linkWhatsApp(telefone, texto);
}
// Quem já foi agradecido (entre os números pagos), com nome de quem mandou e quando.
const agradecimentoDe = (itens) => itens.filter((x) => x.status === 'vendido' && x.agradecidoEm)
  .sort((a, b) => (b.agradecidoEm?.toMillis?.() ?? 0) - (a.agradecidoEm?.toMillis?.() ?? 0))[0];
function botoesAgradecer(dados, classe = 'btn btn-verde btn-peq') {
  if (!dados.telefone) return '';
  const ids = escapar((dados.ids || []).join(','));
  return estado.cobradores.filter((c) => c.nome && c.telefone).map((c) =>
    `<a class="${classe}" href="${linkAgradecer(dados, c)}" target="_blank" rel="noopener" data-agradecer="1" data-ag-ids="${ids}" data-ag-por="${escapar(c.nome)}">💚 Agradecer como ${escapar(c.nome)}</a>`).join('');
}
// Ao tocar em "Agradecer como X", anota no pedido que o agradecimento foi enviado.
function registrarAgradecimento(ids, por) {
  if (!ids.length) return;
  const batch = writeBatch(db);
  ids.forEach((id) => batch.update(doc(db, 'reservas', id), { agradecidoEm: serverTimestamp(), agradecidoPor: por || '' }));
  batch.commit().then(() => toast('Agradecimento anotado 💚')).catch((err) => toast('Não consegui anotar: ' + err.message, 'erro'));
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-agradecer]');
  if (!a) return;
  registrarAgradecimento((a.dataset.agIds || '').split(',').filter(Boolean), a.dataset.agPor);
});

/* ---------- Cobrança pelo WhatsApp (Guga / Marcela) ---------- */
const nomeCurto = (n) => (n || '').trim().split(/\s+/)[0].toLowerCase().replace(/^./, (c) => c.toUpperCase());
const juntarE = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} e ${l[l.length - 1]}` : String(l[0]));
// 3 avisos de cobrança: 1º lembrete, 2º lembrete e último aviso (pergunta se a pessoa ainda quer).
function linkCobranca({ nome, telefone, numeros, rifaId }, cobrador, nivel) {
  const r = rifaPorId(rifaId);
  const total = brl(numeros.length * (Number(r?.preco) || 0));
  const varios = numeros.length > 1;
  const nums = varios ? `os números ${juntarE(numeros)}` : `o número ${numeros[0]}`;
  const pix = estado.config.pix ? ` e a chave Pix é ${estado.config.pix}` : '';
  const quem = `${cobrador.artigo ? `${cobrador.artigo} ` : ''}${cobrador.nome}`;
  const rifa = `da ${estado.config.titulo || 'Chá Rifa de Casa Nova'} da Marcela e do Guga 🏡`;
  const despedida = 'Que Deus continue sempre te abençoando! 🙏✨';
  const textos = {
    1: [
      `Oiii ${nomeCurto(nome)}, tudo bem? 😊`,
      `Aqui é ${quem}, ${rifa}`,
      '',
      `Passando com carinho só pra lembrar que você reservou ${nums} e o pagamento ainda está pendentezinho por aqui 💛`,
      `Deu ${total}${pix}.`,
      '',
      'Quando fizer, me manda o comprovante aqui no meu privado 👇',
      '',
      `Muito obrigado por fazer parte desse sonho com a gente! Cada número é um tijolinho do nosso novo lar 🧱❤️ ${despedida}`,
    ],
    2: [
      `Oiii ${nomeCurto(nome)}, tudo bem? 😊`,
      `Aqui é ${quem} de novo, ${rifa}`,
      '',
      `Só passando mais uma vezinha pra lembrar ${varios ? 'dos seus números' : 'do seu número'} ${juntarE(numeros)} 💛 Ainda não encontramos o pagamento por aqui.`,
      `Deu ${total}${pix}.`,
      '',
      'Se já fez, me manda o comprovante aqui no meu privado 👇 que eu confirmo rapidinho!',
      '',
      `Obrigado pelo carinho de sempre! ${despedida}`,
    ],
    3: [
      `Oiii ${nomeCurto(nome)}, tudo bem? 😊`,
      `Aqui é ${quem}, ${rifa}`,
      '',
      `Esse é o nosso último lembrete sobre ${nums} 💛 Você ainda quer ficar com ${varios ? 'eles' : 'ele'}? 🤔`,
      '',
      `Se quiser, é só fazer o Pix de ${total}${pix} e me mandar o comprovante aqui no meu privado 👇`,
      `Se não puder agora, sem problema nenhum! É só me avisar que eu libero ${varios ? 'os números' : 'o número'} pra outra pessoa, tá bom? 😉`,
      '',
      `Muito obrigado de coração! ${despedida}`,
    ],
  };
  return linkWhatsApp(telefone, textos[nivel].join('\n'));
}
// Botões "Cobrar como …": usam o próximo aviso (1, 2 ou 3) e, ao tocar, anotam o aviso nas reservas.
// Botões "Cobrar como …": abrem uma janelinha perguntando qual aviso mandar
// (1ª vez, 2ª vez ou 3ª e última vez), já sugerindo o próximo.
const cobrancas = new Map();
function botoesCobranca(dados, classe = 'btn btn-whats btn-peq') {
  if (!dados.telefone || !estado.cobradores.length) return '';
  return estado.cobradores.filter((c) => c.nome && c.telefone).map((c) => {
    const chave = `${dados.ids.join(',')}|${c.nome}`;
    cobrancas.set(chave, { dados, cobrador: c });
    return `<button type="button" class="${classe}" data-cobrar="${escapar(chave)}">Cobrar como ${escapar(c.nome)}</button>`;
  }).join('');
}

const NOMES_AVISO = { 1: '1ª vez', 2: '2ª vez', 3: '3ª e última vez' };
const RESUMO_AVISO = {
  1: 'Lembrete carinhoso do pagamento',
  2: 'Lembra de novo, com jeitinho',
  3: 'Pergunta se a pessoa ainda quer ficar com os números',
};
let cobrancaAtual = null;
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cobrar]');
  if (!b) return;
  const item = cobrancas.get(b.dataset.cobrar);
  if (!item) return;
  cobrancaAtual = item;
  const { dados, cobrador } = item;
  const ja = dados.avisos || 0;
  const sugerido = Math.min(3, ja + 1);
  $('av-titulo').textContent = `Cobrar ${nomeCurto(dados.nome)} como ${cobrador.nome}`;
  $('av-status').textContent = ja ? `Já foi avisado ${ja === 1 ? '1 vez' : `${ja} vezes`}. Sugestão: ${NOMES_AVISO[sugerido]}.` : 'Ainda não foi avisado. Sugestão: 1ª vez.';
  $('av-opcoes').innerHTML = [1, 2, 3].map((n) => `
    <a class="av-opcao ${n === sugerido ? 'sugerido' : ''} ${n <= ja ? 'feito' : ''}" href="${linkCobranca(dados, cobrador, n)}" target="_blank" rel="noopener" data-nivel="${n}">
      <strong>${n <= ja ? '✓ ' : ''}${NOMES_AVISO[n]}${n === sugerido ? ' <em>sugerido</em>' : ''}</strong>
      <span>${RESUMO_AVISO[n]}</span>
    </a>`).join('');
  $('dlg-aviso').showModal();
});
function registrarAviso(dados, cobrador, escolhido) {
  const nivel = Math.max(escolhido, dados.avisos || 0);
  const batch = writeBatch(db);
  dados.ids.forEach((id) => batch.update(doc(db, 'reservas', id), {
    avisos: nivel, ultimoAviso: serverTimestamp(), avisadoPor: cobrador.nome,
  }));
  batch.commit().then(() => toast(`${NOMES_AVISO[escolhido]} anotado ✔`)).catch((err) => toast('Não consegui anotar o aviso: ' + err.message, 'erro'));
}
$('av-opcoes').addEventListener('click', (e) => {
  const a = e.target.closest('[data-nivel]');
  if (!a || !cobrancaAtual) return;
  registrarAviso(cobrancaAtual.dados, cobrancaAtual.cobrador, Number(a.dataset.nivel));
  $('dlg-aviso').close();
});

// Dentro da janela do número: escolhe o aviso (1ª, 2ª, 3ª e última vez) e envia como Guga ou Marcela.
const dnCobranca = { dados: null, nivel: 1 };
function desenharCobrancaNumero() {
  const { dados, nivel } = dnCobranca;
  const ja = dados.avisos || 0;
  const pessoas = estado.cobradores.filter((c) => c.nome && c.telefone);
  $('dn-cobrar').innerHTML = `
    <span>Cobrar pelo WhatsApp — qual aviso?</span>
    <div class="dn-avisos" role="group" aria-label="Qual aviso">
      ${[1, 2, 3].map((n) => `<button type="button" data-escolha="${n}" class="${n === nivel ? 'ativo' : ''}" aria-pressed="${n === nivel}">
        ${n <= ja ? '✓ ' : ''}${NOMES_AVISO[n]}${n === Math.min(3, ja + 1) ? ' <em>sugerido</em>' : ''}</button>`).join('')}
    </div>
    <small class="dn-aviso-resumo">${RESUMO_AVISO[nivel]}</small>
    <div class="dn-enviar">
      ${pessoas.map((c, i) => `<a class="btn btn-whats btn-peq" href="${linkCobranca(dados, c, nivel)}" target="_blank" rel="noopener" data-envio="${i}">Enviar como ${escapar(c.nome)}</a>`).join('')}
    </div>`;
}
$('dn-cobrar').addEventListener('click', (e) => {
  const esc = e.target.closest('[data-escolha]');
  if (esc) { dnCobranca.nivel = Number(esc.dataset.escolha); desenharCobrancaNumero(); return; }
  const env = e.target.closest('[data-envio]');
  if (env) {
    const c = estado.cobradores.filter((x) => x.nome && x.telefone)[Number(env.dataset.envio)];
    registrarAviso(dnCobranca.dados, c, dnCobranca.nivel);
  }
});
$('av-fechar').addEventListener('click', () => $('dlg-aviso').close());
const avisosDe = (itens) => Math.max(0, ...itens.map((x) => Number(x.avisos) || 0));

function desenharCobradores() {
  const f = $('form-cobradores');
  [0, 1].forEach((i) => {
    f.elements[`artigo${i}`].value = estado.cobradores[i] ? (estado.cobradores[i].artigo ?? '') : 'o';
    if (document.activeElement !== f.elements[`nome${i}`]) f.elements[`nome${i}`].value = estado.cobradores[i]?.nome || '';
    if (document.activeElement !== f.elements[`tel${i}`]) f.elements[`tel${i}`].value = estado.cobradores[i]?.telefone ? formatarTelefone(estado.cobradores[i].telefone) : '';
  });
}
$('form-cobradores').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const pessoas = [0, 1].map((i) => ({ artigo: f.elements[`artigo${i}`].value, nome: f.elements[`nome${i}`].value.trim(), telefone: soDigitos(f.elements[`tel${i}`].value) }))
    .filter((p) => p.nome && p.telefone.length >= 10);
  try {
    await setDoc(doc(db, 'privado', 'cobranca'), { pessoas });
    // As mesmas pessoas aparecem no site, depois da reserva, como "Enviar para o Guga / a Marcela".
    await setDoc(doc(db, 'config', 'site'), { contatos: pessoas }, { merge: true });
    toast('Salvo!');
  }
  catch (err) { toast('Erro ao salvar: ' + err.message, 'erro'); }
});

function desenharNumeros() {
  const r = rifaPorId(estado.numRifa);
  if (!r) { $('num-grade').innerHTML = '<p class="vazio">Crie uma rifa primeiro.</p>'; return; }
  const mapa = new Map(reservasDa(r.id).map((x) => [x.numero, x]));
  const partes = [];
  const { ini, fim } = faixa(r);
  for (let n = ini; n <= fim; n++) {
    const res = mapa.get(n);
    const st = res ? (res.status === 'vendido' ? 'vendido' : 'reservado') : 'livres';
    if (estado.numFiltro !== 'todos' && estado.numFiltro !== st) continue;
    const classe = st === 'vendido' ? 'ocupado' : st === 'reservado' ? 'reservado' : lote.nums.has(n) ? 'sel' : 'livre';
    const titulo = res ? `${res.nome} · ${formatarTelefone(res.telefone)}` : 'Disponível';
    const selo = st === 'reservado' && res.avisos ? `<i class="selo-aviso" title="Avisado ${res.avisos}×">${res.avisos}</i>` : '';
    partes.push(`<button type="button" class="num ${classe}" data-n="${n}" title="${escapar(titulo)}">${n}${selo}</button>`);
  }
  $('num-grade').innerHTML = partes.join('') || '<p class="vazio">Nenhum número neste filtro.</p>';
  desenharNomesLado(r);
  const s = estatisticas(r);
  $('num-contagem').innerHTML = `
    <div class="c-res"><span>Reservados</span><strong>${s.reservados}</strong></div>
    <div class="c-pag"><span>Pagos</span><strong>${s.vendidos}</strong></div>
    <div class="c-liv"><span>Disponíveis</span><strong>${s.livres}</strong></div>`;
  $('cnt-todos').textContent = `(${r.totalNumeros})`;
  $('cnt-livres').textContent = `(${s.livres})`;
  $('cnt-reservado').textContent = `(${s.reservados})`;
  $('cnt-vendido').textContent = `(${s.vendidos})`;
}

$('num-grade').addEventListener('click', (e) => {
  const b = e.target.closest('[data-n]');
  if (!b) return;
  const n = Number(b.dataset.n);
  if (lote.ativo) {
    const ocupado = estado.reservas.some((x) => x.rifaId === estado.numRifa && x.numero === n);
    if (ocupado) { toast('Esse número já está reservado ou vendido.', 'aviso'); return; }
    if (lote.nums.has(n)) lote.nums.delete(n); else lote.nums.add(n);
    b.className = `num ${lote.nums.has(n) ? 'sel' : 'livre'}`;
    desenharLote();
    return;
  }
  abrirNumero(estado.numRifa, n);
});

/* ---------- Venda rápida: vários números para a mesma pessoa ---------- */
const lote = { ativo: false, nums: new Set() };
function desenharLote() {
  const nums = [...lote.nums].sort((a, b) => a - b);
  const r = rifaPorId(estado.numRifa);
  $('lote').hidden = !lote.ativo;
  $('btn-lote').hidden = lote.ativo;
  $('num-dica').textContent = lote.ativo ? 'Venda rápida: toque nos números livres que a pessoa comprou.' : 'Toque em um número para vender, reservar, confirmar pagamento ou liberar.';
  $('lote-qtd').textContent = nums.length ? `${nums.length} ${nums.length === 1 ? 'número' : 'números'} · ${brl(nums.length * (Number(r?.preco) || 0))}` : 'Toque nos números livres para selecionar';
  $('lote-nums').textContent = nums.length ? `(${nums.join(', ')})` : '';
}
function fecharLote() {
  lote.ativo = false; lote.nums.clear();
  $('lote').reset(); $('lote-erro').textContent = '';
  desenharLote(); desenharNumeros();
}
$('btn-lote').addEventListener('click', () => {
  lote.ativo = true;
  if (estado.numFiltro !== 'todos') document.querySelector('[data-nfiltro="todos"]').click();
  desenharLote();
  $('lote-nome').focus();
});
$('lote-cancelar').addEventListener('click', fecharLote);
campoTelefone($('lote-tel'));
campoTelefone($('dn-tel'));
campoTelefone(document.querySelector('#form-cobradores [name=tel0]'));
campoTelefone(document.querySelector('#form-cobradores [name=tel1]'));
$('lote').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-lote]');
  if (!b) return;
  const nums = [...lote.nums];
  const nome = $('lote-nome').value.trim();
  const telefone = soDigitos($('lote-tel').value);
  if (!nums.length) { $('lote-erro').textContent = 'Selecione pelo menos um número.'; return; }
  if (nome.length < 2) { $('lote-erro').textContent = 'Informe o nome do comprador.'; return; }
  b.disabled = true;
  try {
    await registrarNumeros(estado.numRifa, nums, b.dataset.lote, nome, telefone);
    toast(`${nums.length} ${nums.length === 1 ? 'número salvo' : 'números salvos'} para ${nome}!`);
    fecharLote();
  } catch (err) {
    $('lote-erro').textContent = err.code === 'permission-denied' ? 'Algum número já foi pego por outra pessoa. Confira e tente de novo.' : `Erro: ${err.message}`;
  } finally { b.disabled = false; }
});

// Grava vários números de uma vez (tudo ou nada).
async function registrarNumeros(rifaId, nums, status, nome, telefone) {
  const batch = writeBatch(db);
  for (const n of nums) {
    const reservaId = `${rifaId}_${n}`;
    const dados = { rifaId, numero: n, nome, telefone, status, criadoEm: serverTimestamp(), origem: 'adm' };
    if (status === 'vendido') dados.pagoEm = serverTimestamp();
    batch.set(doc(db, 'rifas', rifaId, 'numeros', String(n)), { status, reservaId, criadoEm: serverTimestamp() });
    batch.set(doc(db, 'reservas', reservaId), dados);
  }
  await batch.commit();
}

let numAtual = null;
function abrirNumero(rifaId, n) {
  const r = rifaPorId(rifaId);
  const res = estado.reservas.find((x) => x.rifaId === rifaId && x.numero === n);
  numAtual = { rifaId, n };
  $('dn-titulo').textContent = `${r.nome} · Número ${n}`;
  $('dn-erro').textContent = '';
  $('dn-nome').value = res?.nome || '';
  $('dn-tel').value = res ? formatarTelefone(res.telefone) : '';
  const acoes = [];
  if (!res) {
    $('dn-info').textContent = 'Número disponível. Preencha os dados do comprador para registrar.';
    acoes.push('<button type="button" class="btn btn-sec" data-acao="fechar" data-tecla="1"><kbd>1</kbd>Cancelar</button>');
    acoes.push('<button type="button" class="btn btn-laranja" data-acao="reservar" data-tecla="2"><kbd>2</kbd>Reservar</button>');
    acoes.push('<button type="button" class="btn btn-verde" data-acao="vender" data-tecla="3"><kbd>3</kbd>Marcar como pago</button>');
  } else {
    const st = res.status === 'vendido' ? 'Vendido (pago)' : 'Reservado (aguardando pagamento)';
    const data = res.criadoEm?.toDate ? res.criadoEm.toDate().toLocaleString('pt-BR') : '';
    const aviso = res.status !== 'vendido' && res.avisos
      ? `<br><span class="aviso-info">📣 Avisado ${res.avisos}× ${res.avisadoPor ? `· último por ${escapar(res.avisadoPor)}` : ''}${res.ultimoAviso?.toDate ? ` em ${res.ultimoAviso.toDate().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</span>` : '';
    $('dn-info').innerHTML = `<strong>${st}</strong><br>${escapar(res.nome)} · ${escapar(formatarTelefone(res.telefone))}${data ? `<br><small>${data}</small>` : ''}${aviso}`;
    acoes.push('<button type="button" class="btn btn-perigo" data-acao="liberar" data-tecla="1"><kbd>1</kbd>Liberar número</button>');
    acoes.push('<button type="button" class="btn btn-sec" data-acao="salvar" data-tecla="2"><kbd>2</kbd>Salvar dados</button>');
    if (res.status === 'vendido') acoes.push('<button type="button" class="btn btn-laranja" data-acao="desfazer" data-tecla="3"><kbd>3</kbd>Voltar p/ reservado</button>');
    else acoes.push('<button type="button" class="btn btn-verde" data-acao="vender" data-tecla="3"><kbd>3</kbd>Confirmar pagamento</button>');
  }
  $('dn-acoes').innerHTML = acoes.join('');
  $('dn-acoes').classList.remove('pronto');
  // Número reservado: botões para cobrar a pessoa (todos os números reservados dela nesta rifa).
  const podeCobrar = res && res.status !== 'vendido' && res.telefone && estado.cobradores.some((c) => c.nome && c.telefone);
  $('dn-cobrar').hidden = !podeCobrar;
  if (podeCobrar) {
    const itens = estado.reservas.filter((x) => x.rifaId === rifaId && x.status !== 'vendido' && x.telefone === res.telefone)
      .sort((a, b) => a.numero - b.numero);
    dnCobranca.dados = { nome: res.nome, telefone: res.telefone, rifaId, numeros: itens.map((x) => x.numero), ids: itens.map((x) => x.id), avisos: avisosDe(itens) };
    dnCobranca.nivel = Math.min(3, (dnCobranca.dados.avisos || 0) + 1);
    desenharCobrancaNumero();
  } else if (res && res.status === 'vendido' && res.telefone && estado.cobradores.some((c) => c.nome && c.telefone)) {
    const pagos = estado.reservas.filter((x) => x.rifaId === rifaId && x.status === 'vendido' && x.telefone === res.telefone)
      .sort((a, b) => a.numero - b.numero);
    const jaAg = agradecimentoDe(pagos);
    $('dn-cobrar').innerHTML = `<span>Agradecer pelo WhatsApp (vai com o link do site):</span>
      ${jaAg ? `<small class="dn-aviso-resumo">💚 Já agradecido${jaAg.agradecidoPor ? ` por ${escapar(jaAg.agradecidoPor)}` : ''}${jaAg.agradecidoEm?.toDate ? ` em ${jaAg.agradecidoEm.toDate().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</small>` : ''}
      <div class="dn-enviar">${botoesAgradecer({ nome: res.nome, telefone: res.telefone, rifaId, numeros: pagos.map((x) => x.numero), ids: pagos.map((x) => x.id) })}</div>`;
    $('dn-cobrar').hidden = false;
  } else $('dn-cobrar').innerHTML = '';
  $('dlg-num').showModal();
  // Número ocupado: foco na janela para os atalhos 1, 2 e 3 funcionarem; livre: foco no nome.
  if (res) $('dlg-num').focus(); else $('dn-nome').focus();
  $('dn-atalhos').textContent = res
    ? 'Atalhos: 1 libera · 2 salva os dados · 3 ' + (res.status === 'vendido' ? 'volta para reservado' : 'confirma o pagamento')
    : '';
}

$('dn-acoes').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-acao]');
  if (!b) return;
  const acao = b.dataset.acao;
  if (acao === 'fechar') { $('dlg-num').close(); return; }
  const { rifaId, n } = numAtual;
  const nome = $('dn-nome').value.trim();
  const telefone = soDigitos($('dn-tel').value);
  const existe = estado.reservas.some((x) => x.rifaId === rifaId && x.numero === n);
  if ((!existe || acao === 'salvar') && nome.length < 2) { $('dn-erro').textContent = 'Informe o nome do comprador.'; return; }
  if (acao === 'liberar' && !confirm('Liberar este número? Ele volta a ficar disponível no site e os dados do comprador serão apagados.')) return;
  b.disabled = true;
  try {
    await executarAcao(acao, rifaId, n, { nome, telefone, existe });
    $('dlg-num').close();
    toast('Pronto!');
  } catch (err) {
    console.error(err);
    $('dn-erro').textContent = err.code === 'permission-denied' ? 'Sem permissão.' : `Erro: ${err.message}`;
  } finally { b.disabled = false; }
});

async function executarAcao(acao, rifaId, n, { nome, telefone, existe } = {}) {
  const reservaId = `${rifaId}_${n}`;
  const refNum = doc(db, 'rifas', rifaId, 'numeros', String(n));
  const refRes = doc(db, 'reservas', reservaId);
  const batch = writeBatch(db);
  if (acao === 'liberar') {
    batch.delete(refNum);
    batch.delete(refRes);
  } else if (acao === 'salvar') {
    batch.update(refRes, { nome, telefone });
  } else {
    const status = acao === 'vender' ? 'vendido' : 'reservado';
    if (!existe) {
      batch.set(refNum, { status, reservaId, criadoEm: serverTimestamp() });
      batch.set(refRes, { rifaId, numero: n, nome, telefone, status, criadoEm: serverTimestamp(), origem: 'adm' });
    } else {
      batch.update(refNum, { status });
      const dados = { status };
      if (nome) dados.nome = nome;
      if (telefone) dados.telefone = telefone;
      dados.pagoEm = status === 'vendido' ? serverTimestamp() : deleteField();
      batch.update(refRes, dados);
    }
  }
  await batch.commit();
}

/* ================= Reservas (agrupadas por comprador) ================= */
['res-rifa', 'res-status', 'res-busca'].forEach((id) => $(id).addEventListener('input', desenharReservas));

// Junta as reservas da mesma pessoa (mesmo telefone e nome) na mesma cartela.
function pedidos() {
  const grupos = new Map();
  for (const x of estado.reservas) {
    const chave = `${x.rifaId}|${x.telefone || ''}|${(x.nome || '').trim().toLowerCase()}`;
    if (!grupos.has(chave)) grupos.set(chave, { chave, rifaId: x.rifaId, nome: x.nome, telefone: x.telefone, itens: [] });
    grupos.get(chave).itens.push(x);
  }
  return [...grupos.values()].map((g) => {
    g.itens.sort((a, b) => a.numero - b.numero);
    g.pendentes = g.itens.filter((x) => x.status !== 'vendido');
    g.situacao = !g.pendentes.length ? 'pago' : g.pendentes.length === g.itens.length ? 'pendente' : 'parcial';
    g.data = Math.max(...g.itens.map((x) => x.criadoEm?.toMillis?.() ?? 0));
    return g;
  });
}

function pedidosFiltrados() {
  const rifa = $('res-rifa').value;
  const st = $('res-status').value;
  const busca = $('res-busca').value.trim().toLowerCase();
  const buscaDig = soDigitos(busca);
  return pedidos()
    .filter((g) => !rifa || g.rifaId === rifa)
    .filter((g) => !st || (st === 'pago' ? g.situacao === 'pago' : g.situacao !== 'pago'))
    .filter((g) => !busca || g.nome?.toLowerCase().includes(busca)
      || (buscaDig && (g.telefone?.includes(buscaDig) || g.itens.some((x) => String(x.numero) === buscaDig))))
    .sort((a, b) => (a.situacao === 'pago') - (b.situacao === 'pago') || b.data - a.data);
}

function desenharReservas() {
  const todos = pedidos();
  const aguardando = todos.filter((g) => g.situacao !== 'pago');
  const valorPend = aguardando.reduce((t, g) => t + g.pendentes.length * (Number(rifaPorId(g.rifaId)?.preco) || 0), 0);
  $('res-totais').innerHTML = `
    <div><span>Aguardando pagamento</span><strong>${aguardando.length}</strong></div>
    <div><span>Valor a receber</span><strong>${brl(valorPend)}</strong></div>
    <div><span>Compradores pagos</span><strong>${todos.length - aguardando.length}</strong></div>`;
  const lista = pedidosFiltrados();
  $('res-vazio').hidden = lista.length > 0;
  $('res-lista').innerHTML = lista.map(cartaoPedido).join('');
}

function cartaoPedido(g) {
    const r = rifaPorId(g.rifaId);
    const pos = estado.rifas.indexOf(r) + 1;
    const preco = Number(r?.preco) || 0;
    const etiqueta = { pago: 'Pago', pendente: 'Aguardando pagamento', parcial: 'Pago em parte' }[g.situacao];
    const quando = g.data ? new Date(g.data).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '';
    const valorPendente = g.pendentes.length * preco;
    const cobrar = g.situacao !== 'pago' ? botoesCobranca({
      nome: g.nome, telefone: g.telefone, rifaId: g.rifaId,
      numeros: g.pendentes.map((x) => x.numero), ids: g.pendentes.map((x) => x.id), avisos: avisosDe(g.pendentes),
    }) : '';
    return `<article class="pedido ${g.situacao}">
      <div class="pedido-topo">
        <div>
          <h3>${escapar(g.nome)}</h3>
          <p class="sub">${g.telefone ? `<a href="${linkWhatsApp(g.telefone, '')}" target="_blank" rel="noopener">${escapar(formatarTelefone(g.telefone))}</a> · ` : ''}Cartela ${pos || '?'} · ${quando}</p>
        </div>
        <span class="etiqueta ${g.situacao === 'pendente' ? 'reservado' : g.situacao}">${etiqueta}</span>
      </div>
      <div class="chips">${g.itens.map((x) => `<button type="button" class="chip ${x.status === 'vendido' ? 'pago' : ''}" data-abrir="${escapar(x.rifaId)}" data-n="${x.numero}" title="Detalhes do número ${x.numero}">${x.numero}</button>`).join('')}</div>
      <div class="pedido-total">${g.itens.length} ${g.itens.length === 1 ? 'número' : 'números'} · ${brl(g.itens.length * preco)}${g.situacao === 'parcial' ? ` <small>(falta ${brl(valorPendente)})</small>` : ''}</div>
      ${(() => { const ag = agradecimentoDe(g.itens); return ag ? `<p class="nota-agr">💚 Agradecido${ag.agradecidoPor ? ` por ${escapar(ag.agradecidoPor)}` : ''}${ag.agradecidoEm?.toDate ? ` em ${ag.agradecidoEm.toDate().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</p>` : ''; })()}
      <div class="pedido-acoes">
        ${g.situacao !== 'pago' ? `<button type="button" class="btn btn-verde btn-peq" data-pagar="${escapar(g.chave)}">✅ ${g.pendentes.length > 1 ? `Confirmar pagamento de todos (${g.pendentes.length} números · ${brl(valorPendente)})` : `Confirmar pagamento (${brl(valorPendente)})`}</button>` : ''}
        ${cobrar}
        ${g.situacao !== 'pendente' ? botoesAgradecer({ nome: g.nome, telefone: g.telefone, rifaId: g.rifaId, numeros: g.itens.filter((x) => x.status === 'vendido').map((x) => x.numero), ids: g.itens.filter((x) => x.status === 'vendido').map((x) => x.id) }) : ''}
        <button type="button" class="btn btn-sec btn-peq" data-liberar="${escapar(g.chave)}">Liberar tudo</button>
      </div>
    </article>`;
}

async function cliquePedido(e) {
  const abrir = e.target.closest('[data-abrir]');
  if (abrir) { abrirNumero(abrir.dataset.abrir, Number(abrir.dataset.n)); return; }
  const pagar = e.target.closest('[data-pagar]');
  const liberar = e.target.closest('[data-liberar]');
  const b = pagar || liberar;
  if (!b) return;
  const g = pedidos().find((x) => x.chave === b.dataset.pagar || x.chave === b.dataset.liberar);
  if (!g) return;
  if (liberar && !confirm(`Liberar os números ${g.itens.map((x) => x.numero).join(', ')} de ${g.nome}? Eles voltam a ficar disponíveis no site.`)) return;
  b.disabled = true;
  try {
    const batch = writeBatch(db);
    const itens = pagar ? g.pendentes : g.itens;
    for (const x of itens) {
      const refNum = doc(db, 'rifas', x.rifaId, 'numeros', String(x.numero));
      const refRes = doc(db, 'reservas', x.id);
      if (pagar) {
        batch.update(refNum, { status: 'vendido' });
        batch.update(refRes, { status: 'vendido', pagoEm: serverTimestamp() });
      } else {
        batch.delete(refNum);
        batch.delete(refRes);
      }
    }
    await batch.commit();
    toast(pagar ? `Pagamento de ${g.nome} confirmado! ${itens.length} ${itens.length === 1 ? 'número pago' : 'números pagos'}.` : 'Números liberados.');
  } catch (err) { toast('Erro: ' + err.message, 'erro'); b.disabled = false; }
}
$('res-lista').addEventListener('click', cliquePedido);
$('resumo-pedidos').addEventListener('click', cliquePedido);

$('btn-csv').addEventListener('click', () => {
  const linhas = [['Cartela', 'Número', 'Nome', 'WhatsApp', 'Situação', 'Valor', 'Reservado em', 'Pago em']];
  const quando = (t) => (t?.toDate ? t.toDate().toLocaleString('pt-BR') : '');
  const filtros = new Set(pedidosFiltrados().map((g) => g.chave));
  pedidos().filter((g) => filtros.has(g.chave)).forEach((g) => g.itens.forEach((x) => {
    const r = rifaPorId(x.rifaId);
    linhas.push([`Cartela ${estado.rifas.indexOf(r) + 1}`, x.numero, x.nome, formatarTelefone(x.telefone),
      x.status === 'vendido' ? 'Pago' : 'Aguardando pagamento', brl(r?.preco), quando(x.criadoEm), quando(x.pagoEm)]);
  }));
  // Nome digitado pelo visitante começando com = + - @ vira fórmula no Excel (ex.: =HYPERLINK).
  // Um apóstrofo na frente faz a planilha tratar como texto.
  const celula = (c) => { const s = String(c ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };
  const csv = linhas.map((l) => l.map((c) => `"${celula(c).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `reservas-e-pagamentos-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

/* ================= Rifas ================= */
function desenharRifas() {
  $('lista-rifas').innerHTML = estado.rifas.map((r) => {
    const s = estatisticas(r);
    return `<article class="rifa-adm">
      <h3>${escapar(r.nome)}</h3>
      ${r.ativa === false ? '<p class="inativa">Oculta no site</p>' : ''}
      ${r.emBreve ? '<p class="inativa">Em breve (bloqueada para compras)</p>' : ''}
      <p class="premio">${escapar(r.premio || 'Prêmios não definidos')}</p>
      <p>${r.totalNumeros} números (${faixa(r).ini} a ${faixa(r).fim}) · ${brl(r.preco)} cada</p>
      <p>${s.vendidos} vendidos · ${s.reservados} reservados · ${s.livres} livres</p>
      <div class="rifa-adm-acoes">
        <button class="btn btn-peq" data-editar="${escapar(r.id)}">Editar</button>
        <button class="btn btn-sec btn-peq" data-ver="${escapar(r.id)}">Ver números</button>
      </div></article>`;
  }).join('') || '<p class="vazio">Nenhuma rifa ainda. Clique em “+ Nova rifa”.</p>';
}

$('lista-rifas').addEventListener('click', (e) => {
  const ed = e.target.closest('[data-editar]');
  const ver = e.target.closest('[data-ver]');
  if (ed) abrirRifa(ed.dataset.editar);
  if (ver) { estado.numRifa = ver.dataset.ver; desenharSelects(); desenharNumeros(); irPara('numeros'); }
});

$('btn-nova-rifa').addEventListener('click', () => abrirRifa(null));
$('dr-cancelar').addEventListener('click', () => $('dlg-rifa').close());

let rifaEditando = null;
let rifaImagem = '';
function abrirRifa(id) {
  rifaEditando = id;
  const r = id ? rifaPorId(id) : {
    nome: `Rifa ${estado.rifas.length + 1}`, premio: '', preco: 25, totalNumeros: 100,
    inicio: Math.max(0, ...estado.rifas.map((x) => faixa(x).fim)) + 1,
    dataSorteio: '', ordem: (Math.max(0, ...estado.rifas.map((x) => x.ordem || 0)) + 1), ativa: true, imagem: '',
  };
  const f = $('form-rifa');
  ['nome', 'premio', 'preco', 'totalNumeros', 'dataSorteio', 'ordem'].forEach((k) => { f.elements[k].value = r[k] ?? ''; });
  f.elements.inicio.value = faixa(r).ini;
  f.elements.ativa.checked = r.ativa !== false;
  f.elements.emBreve.checked = !!r.emBreve;
  rifaImagem = r.imagem || '';
  mostrarImagemRifa();
  $('dr-titulo').textContent = id ? 'Editar rifa' : 'Nova rifa';
  $('dr-excluir').hidden = !id;
  $('dr-erro').textContent = '';
  $('dlg-rifa').showModal();
}

function mostrarImagemRifa() {
  $('dr-img-prev').hidden = !rifaImagem;
  if (rifaImagem) $('dr-img-prev').src = rifaImagem;
  $('dr-img-remover').hidden = !rifaImagem;
}

$('dr-img-arq').addEventListener('change', async (e) => {
  const arq = e.target.files[0];
  e.target.value = '';
  if (!arq) return;
  try { rifaImagem = await prepararImagem(arq, 1000, 350_000); mostrarImagemRifa(); }
  catch (err) { $('dr-erro').textContent = err.message; }
});
$('dr-img-remover').addEventListener('click', () => { rifaImagem = ''; mostrarImagemRifa(); });

$('form-rifa').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const dados = {
    nome: f.elements.nome.value.trim(),
    premio: f.elements.premio.value.trim(),
    preco: Math.round(Number(f.elements.preco.value) * 100) / 100,
    totalNumeros: Math.floor(Number(f.elements.totalNumeros.value)),
    inicio: Math.floor(Number(f.elements.inicio.value)),
    dataSorteio: f.elements.dataSorteio.value,
    ordem: Number(f.elements.ordem.value) || 0,
    ativa: f.elements.ativa.checked,
    emBreve: f.elements.emBreve.checked,
    imagem: rifaImagem,
    atualizadoEm: serverTimestamp(),
  };
  if (!dados.nome) { $('dr-erro').textContent = 'Informe o nome da rifa.'; return; }
  if (!(dados.preco >= 0)) { $('dr-erro').textContent = 'Valor inválido.'; return; }
  if (!(dados.totalNumeros >= 1 && dados.totalNumeros <= 10000)) { $('dr-erro').textContent = 'A quantidade de números deve ser entre 1 e 10.000.'; return; }
  if (!(dados.inicio >= 1 && dados.inicio + dados.totalNumeros - 1 <= 99999)) { $('dr-erro').textContent = 'Primeiro número inválido.'; return; }
  const nova = faixa(dados);
  if (rifaEditando) {
    const fora = reservasDa(rifaEditando).map((x) => x.numero).filter((n) => n < nova.ini || n > nova.fim);
    if (fora.length) {
      $('dr-erro').textContent = `Os números ${fora.sort((a, b) => a - b).join(', ')} já estão reservados/vendidos e ficariam fora da cartela (${nova.ini} a ${nova.fim}). A quantidade não pode ser menor.`;
      return;
    }
  }
  const choque = estado.rifas.find((x) => x.id !== rifaEditando && faixa(x).ini <= nova.fim && nova.ini <= faixa(x).fim);
  if (choque) {
    $('dr-erro').textContent = `Os números ${nova.ini} a ${nova.fim} se misturam com a ${choque.nome} (${faixa(choque).ini} a ${faixa(choque).fim}). Ajuste o primeiro número ou a quantidade.`;
    return;
  }
  $('dr-salvar').disabled = true;
  try {
    if (rifaEditando) await updateDoc(doc(db, 'rifas', rifaEditando), dados);
    else await addDoc(collection(db, 'rifas'), { ...dados, criadaEm: serverTimestamp() });
    $('dlg-rifa').close();
    toast('Rifa salva!');
  } catch (err) {
    $('dr-erro').textContent = `Erro ao salvar: ${err.message}`;
  } finally { $('dr-salvar').disabled = false; }
});

$('dr-excluir').addEventListener('click', async () => {
  const r = rifaPorId(rifaEditando);
  const qtd = reservasDa(r.id).length;
  const conf = prompt(`Excluir a rifa "${r.nome}" e ${qtd} reserva(s)/venda(s)? Esta ação não pode ser desfeita.\n\nDigite EXCLUIR para confirmar:`);
  if (conf !== 'EXCLUIR') return;
  try {
    const nums = await getDocs(collection(db, 'rifas', r.id, 'numeros'));
    const res = await getDocs(query(collection(db, 'reservas'), where('rifaId', '==', r.id)));
    const refs = [...nums.docs.map((d) => d.ref), ...res.docs.map((d) => d.ref)];
    for (let i = 0; i < refs.length; i += 400) {
      const b = writeBatch(db);
      refs.slice(i, i + 400).forEach((ref) => b.delete(ref));
      await b.commit();
    }
    await deleteDoc(doc(db, 'rifas', r.id));
    $('dlg-rifa').close();
    toast('Rifa excluída.');
  } catch (err) { $('dr-erro').textContent = `Erro ao excluir: ${err.message}`; }
});

/* ================= Página inicial ================= */
let heroNova = null;
function desenharPagina() {
  const f = $('form-pagina');
  ['titulo', 'subtitulo', 'mensagem', 'pix', 'pixCopiaECola', 'whatsapp', 'instrucoes'].forEach((k) => {
    if (document.activeElement !== f.elements[k]) f.elements[k].value = estado.config[k] || '';
  });
  if (heroNova === null) $('pg-hero-prev').src = estado.config.heroImagem || CONFIG_PADRAO.heroImagem;
}

$('pg-hero-arq').addEventListener('change', async (e) => {
  const arq = e.target.files[0];
  e.target.value = '';
  if (!arq) return;
  try {
    heroNova = await prepararImagem(arq, 1600, 850_000);
    $('pg-hero-prev').src = heroNova;
    toast('Foto carregada. Clique em “Salvar página inicial”.', 'aviso');
  } catch (err) { toast(err.message, 'erro'); }
});

$('pg-hero-padrao').addEventListener('click', () => {
  heroNova = CONFIG_PADRAO.heroImagem;
  $('pg-hero-prev').src = heroNova;
  toast('Clique em “Salvar página inicial” para aplicar.', 'aviso');
});

$('form-pagina').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const dados = {};
  ['titulo', 'subtitulo', 'mensagem', 'pix', 'pixCopiaECola', 'whatsapp', 'instrucoes'].forEach((k) => { dados[k] = f.elements[k].value.trim(); });
  if (!dados.titulo) { toast('Informe um título.', 'aviso'); return; }
  if (heroNova !== null) dados.heroImagem = heroNova;
  dados.atualizadoEm = serverTimestamp();
  try {
    await setDoc(doc(db, 'config', 'site'), dados, { merge: true });
    heroNova = null;
    toast('Página inicial atualizada!');
  } catch (err) { toast('Erro ao salvar: ' + err.message, 'erro'); }
});

/* ================= Segurança ================= */
const dataHora = (t) => (t?.toDate ? t.toDate().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '…');

function desenharSeguranca() {
  $('seg-acessos').innerHTML = estado.acessos.map((a) => `<tr><td>${dataHora(a.quando)}</td><td>${escapar(a.aparelho)}</td></tr>`).join('')
    || '<tr><td colspan="2">Nenhuma entrada registrada ainda.</td></tr>';
  $('seg-tentativas').innerHTML = estado.tentativas.map((t) => `<tr><td>${dataHora(t.quando)}</td><td>${escapar(t.email)}</td><td>${escapar(t.aparelho)}</td></tr>`).join('')
    || '<tr><td colspan="3">Nenhuma senha errada registrada. 👍</td></tr>';
  $('seg-alerta').hidden = !estado.tentativas.length;
  $('seg-alerta').textContent = `${estado.tentativas.length}${estado.tentativas.length === 50 ? '+' : ''} tentativa(s) com senha errada. Se não foi você, troque a senha em Conta.`;
}

$('btn-limpar-tentativas').addEventListener('click', async () => {
  if (!estado.tentativas.length || !confirm('Apagar o registro de senhas erradas?')) return;
  const b = writeBatch(db);
  estado.tentativas.forEach((t) => b.delete(doc(db, 'tentativas', t.id)));
  try { await b.commit(); toast('Registro limpo.'); } catch (err) { toast('Erro: ' + err.message, 'erro'); }
});

// Backup: baixa tudo (página, rifas, números e reservas) num arquivo JSON.
$('btn-backup').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    const paraObj = (snap) => snap.docs.map((d) => ({ id: d.id, ...JSON.parse(JSON.stringify(d.data())) }));
    const config = await getDoc(doc(db, 'config/site'));
    const rifas = await getDocs(collection(db, 'rifas'));
    const numeros = {};
    for (const r of rifas.docs) numeros[r.id] = paraObj(await getDocs(collection(db, 'rifas', r.id, 'numeros')));
    const dados = {
      geradoEm: new Date().toISOString(),
      config: config.exists() ? config.data() : null,
      rifas: paraObj(rifas),
      numeros,
      reservas: paraObj(await getDocs(collection(db, 'reservas'))),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(dados, null, 2)], { type: 'application/json' }));
    a.download = `backup-rifa-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Backup baixado!');
  } catch (err) { toast('Erro no backup: ' + err.message, 'erro'); } finally { btn.disabled = false; }
});

// Botão de "olhinho": mostra ou oculta a senha enquanto digita.
document.addEventListener('click', (e) => {
  const b = e.target.closest('.ver-senha');
  if (!b) return;
  const campo = document.getElementById(b.dataset.ver);
  if (!campo) return;
  const mostrar = campo.type === 'password';
  campo.type = mostrar ? 'text' : 'password';
  b.textContent = mostrar ? '🙈' : '👁';
  b.setAttribute('aria-pressed', mostrar);
  b.setAttribute('aria-label', mostrar ? 'Ocultar senha' : 'Mostrar senha');
  campo.focus();
});
