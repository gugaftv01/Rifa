// Entrada do Painel ADM: só com conta Google.
// Quem abre /admin vê apenas o botão "Entrar com Google". Depois do login, o painel só é
// montado (e os dados só são buscados) se o banco confirmar que a conta está em /admins.
// A proteção de verdade está nas regras do Firestore (firestore.rules): elas exigem login
// com Google E a conta em /admins para ler ou alterar qualquer dado privado.
import { app, db, EMULADOR } from './firebase.js';
import {
  getAuth, onAuthStateChanged, signInWithPopup, signInWithRedirect, getRedirectResult,
  GoogleAuthProvider, signOut, connectAuthEmulator,
} from '/vendor/firebase/13.4.0/firebase-auth.js';
import {
  doc, getDoc, addDoc, collection, serverTimestamp,
} from '/vendor/firebase/13.4.0/firebase-firestore.js';

const auth = getAuth(app);
if (EMULADOR) connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
auth.languageCode = 'pt-BR';

const $ = (id) => document.getElementById(id);
const PAINEL = '/js/painel.js?v=57';
const SEM_ACESSO = 'Esta conta não tem acesso.';
const LIMITE_INATIVO = 12 * 60 * 60 * 1000; // 12 horas sem usar o painel = sai sozinho

const google = new GoogleAuthProvider();
google.setCustomParameters({ prompt: 'select_account' }); // sempre pergunta qual conta Google usar

function mostrar(tela) {
  $('tela-carregando').hidden = tela !== 'carregando';
  $('tela-login').hidden = tela !== 'login';
  const painel = $('tela-painel');
  if (painel) painel.hidden = tela !== 'painel';
}
const avisar = (msg) => { $('login-erro').textContent = msg; };

function mensagemDeErro(err) {
  switch (err?.code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      return '';
    case 'auth/admin-restricted-operation': // conta Google nova: o projeto não deixa criar contas
    case 'auth/user-disabled':
    case 'auth/account-exists-with-different-credential':
      return SEM_ACESSO;
    case 'auth/network-request-failed':
      return 'Sem conexão. Confira a internet e tente de novo.';
    case 'auth/too-many-requests':
      return 'Muitas tentativas. Aguarde alguns minutos.';
    default:
      return `Não foi possível entrar (${err?.code || 'erro'}).`;
  }
}

// Descrição curta do aparelho (ex.: "Android · Chrome"), para o registro de entradas.
function aparelho() {
  const ua = navigator.userAgent;
  const so = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Outro';
  const nav = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Navegador';
  return `${so} · ${nav}`.slice(0, 100);
}

/* ---------- Saída automática depois de 12 h sem uso ---------- */
const ler = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const gravar = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* ok */ } };
const lerUltimoUso = () => Number(ler('adm-ultimo-uso')) || 0;
const marcarUso = () => gravar('adm-ultimo-uso', String(Date.now()));
let ultimaMarca = 0;
['click', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, () => {
  if (auth.currentUser && Date.now() - ultimaMarca > 60_000) { ultimaMarca = Date.now(); marcarUso(); }
}, { passive: true }));
setInterval(() => {
  if (auth.currentUser && Date.now() - lerUltimoUso() > LIMITE_INATIVO) sairPorInatividade();
}, 60_000);
async function sairPorInatividade() {
  gravar('adm-ultimo-uso', null); // o próximo login começa do zero
  await signOut(auth);
  avisar('Por segurança, você saiu depois de 12 horas sem usar o painel. Entre de novo.');
}

/* ---------- Botão "Entrar com Google" ---------- */
let entrando = false;
$('btn-google').addEventListener('click', async () => {
  const btn = $('btn-google');
  avisar('');
  btn.disabled = true;
  entrando = true;
  try {
    await signInWithPopup(auth, google);
  } catch (err) {
    entrando = false;
    // Navegador bloqueou a janelinha: entra pela própria página (vai ao Google e volta).
    if (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment') {
      try { await signInWithRedirect(auth, google); return; } catch (e2) { avisar(mensagemDeErro(e2)); }
    } else avisar(mensagemDeErro(err));
  } finally { btn.disabled = false; }
});
// Volta do login pela página (quando a janelinha foi bloqueada): mostra o erro, se houver.
getRedirectResult(auth).catch((err) => avisar(mensagemDeErro(err)));

/* ---------- Conferência de ADM ---------- */
let painel = null;
function preCarregarPainel() { // baixa o código do painel enquanto confere a conta (sem executar)
  if (document.querySelector('link[data-painel]')) return;
  for (const href of [PAINEL, '/js/util.js']) {
    const l = document.createElement('link');
    l.rel = 'modulepreload'; l.href = href; l.dataset.painel = '';
    document.head.append(l);
  }
}

onAuthStateChanged(auth, async (user) => {
  painel?.parar();
  if (!user) { mostrar('login'); return; }
  // Entrada nova (agora): pelo botão, ou o Firebase marca o login como de poucos minutos atrás.
  const marcaLogin = user.metadata.lastSignInTime || '';
  const novo = entrando || Date.now() - Date.parse(marcaLogin) < 5 * 60_000;
  entrando = false;
  if (!novo && lerUltimoUso() && Date.now() - lerUltimoUso() > LIMITE_INATIVO) { await sairPorInatividade(); return; }
  mostrar('carregando');
  preCarregarPainel();
  let ehAdmin = false;
  if (user.providerData.some((p) => p.providerId === 'google.com')) {
    try { ehAdmin = (await getDoc(doc(db, 'admins', user.uid))).exists(); } catch { ehAdmin = false; }
  }
  if (!ehAdmin) {
    await signOut(auth);
    mostrar('login');
    avisar(SEM_ACESSO);
    return;
  }
  marcarUso();
  if (novo && ler('adm-acesso-registrado') !== marcaLogin) {
    gravar('adm-acesso-registrado', marcaLogin);
    addDoc(collection(db, 'acessos'), { uid: user.uid, aparelho: aparelho(), quando: serverTimestamp() }).catch(() => {});
  }
  // Só agora o painel entra na página.
  if (!painel) {
    document.body.append($('tpl-painel').content);
    painel = await import(PAINEL);
  }
  if (auth.currentUser?.uid !== user.uid) return; // saiu enquanto carregava
  avisar('');
  painel.iniciar(user);
  mostrar('painel');
});
