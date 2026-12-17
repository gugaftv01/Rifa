// Teste ponta a ponta do site real contra os emuladores locais (Auth + Firestore + Hosting).
// Uso: cd tests && npm run e2e
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const BASE = 'http://127.0.0.1:5000';
const PROJ = 'rifa-gugaftv';
// Contas Google de teste do emulador ("sub" = o próprio e-mail, como no seed.mjs).
const ADM = { email: 'adm@teste.com' };
const COMUM = { email: 'comum@teste.com' };
const tokenGoogle = ({ email }) => JSON.stringify({ sub: email, email, email_verified: true });
const SHOTS = process.env.SHOTS || new URL('./screenshots/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

async function criarUsuario(conta) {
  const r = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=teste', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requestUri: 'http://127.0.0.1', returnSecureToken: true,
      postBody: `id_token=${encodeURIComponent(tokenGoogle(conta))}&providerId=google.com`,
    }),
  });
  return (await r.json()).localId;
}
// Faz na página o mesmo login com Google que o botão faz (sem a janelinha do Google).
const entrarComGoogle = (page, conta) => page.evaluate(async (token) => {
  const { getApp } = await import('/vendor/firebase/13.4.0/firebase-app.js');
  const { getAuth, signInWithCredential, GoogleAuthProvider } = await import('/vendor/firebase/13.4.0/firebase-auth.js');
  await signInWithCredential(getAuth(getApp()), GoogleAuthProvider.credential(token));
}, tokenGoogle(conta));

// --- Preparação: usuário ADM, usuário comum (sem permissão) e dados iniciais ---
const uidAdm = await criarUsuario(ADM);
await criarUsuario(COMUM);
await fetch(`http://127.0.0.1:8080/v1/projects/${PROJ}/databases/(default)/documents/admins/${uidAdm}`, {
  method: 'PATCH', headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' },
  body: JSON.stringify({ fields: { email: { stringValue: ADM.email } } }),
});
execFileSync('node', ['seed.mjs', ADM.email, '--emulador'], { stdio: 'inherit' });

const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } : undefined;
const browser = await chromium.launch({ proxy });
const violacoesCsp = [];
async function novoContexto(opts = {}) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, ...opts });
  ctx.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violacoesCsp.push(m.text());
  });
  return ctx;
}
const resultados = [];
const ok = (msg) => { resultados.push(msg); console.log('✔', msg); };

try {
  // 1) Página inicial: foto em boa qualidade, 8 rifas independentes
  const ctxA = await novoContexto({ viewport: { width: 1280, height: 900 } });
  const a = await ctxA.newPage();
  const erros = [];
  a.on('pageerror', (e) => erros.push(e.message));
  await a.goto(`${BASE}/?emulador`);
  await a.waitForSelector('#cartelas button');
  await a.waitForFunction(() => document.querySelector('#hero-img').naturalWidth > 0);
  const foto = await a.$eval('#hero-img', (img) => ({ w: img.naturalWidth, h: img.naturalHeight, ajuste: getComputedStyle(img).objectFit }));
  assert.equal(foto.w, 896);
  assert.ok(['cover', 'contain'].includes(foto.ajuste), 'foto pode ser distorcida: object-fit ' + foto.ajuste);
  ok(`foto de fundo carregada em ${foto.w}x${foto.h} com proporção preservada (object-fit: ${foto.ajuste})`);
  assert.equal(await a.locator('#cartelas button').count(), 8);
  assert.match(await a.textContent('#cartela-pos'), /Cartela 1\/8/);
  ok('8 cartelas independentes, escolha discreta no final da página');
  assert.equal(await a.isVisible('#btn-tela'), true);
  await a.click('#btn-tela');
  assert.equal(await a.evaluate(() => document.body.classList.contains('tela-grande')), true);
  assert.equal(await a.evaluate(() => getComputedStyle(document.querySelector('#grade')).gridTemplateColumns.split(' ').length), 10);
  await a.click('#btn-tela');
  assert.equal(await a.evaluate(() => document.body.classList.contains('tela-grande')), false);
  ok('no computador, o botão "Tela grande" amplia o site e volta ao normal');
  await a.waitForFunction(() => document.querySelectorAll('#grade .num.livre').length === 100);
  await a.screenshot({ path: `${SHOTS}/desktop-inicio.png`, fullPage: false });

  // Abertura animada: aparece e some sozinha, liberando o site.
  const intro = await (await novoContexto(devices['iPhone 13'])).newPage();
  intro.on('pageerror', (e) => erros.push(e.message));
  await intro.goto(`${BASE}/?emulador&intro`);
  await intro.waitForSelector('#intro .letra');
  assert.equal(await intro.locator('#intro .intro-cha .letra').count(), 'Chá Rifa'.length);
  const inicioIntro = Date.now();
  await intro.waitForSelector('#intro', { state: 'detached', timeout: 10000 });
  assert.ok(Date.now() - inicioIntro < 4500, `abertura demorou ${Date.now() - inicioIntro} ms`);
  await intro.click('#grade .num[data-n="1"]');
  assert.equal(await intro.locator('#grade .num.meu').count(), 1);
  ok('abertura animada (3,5 s) aparece e some sozinha, liberando o site');

  // Carregador rápido: desenha os corações antes da biblioteca grande e entrega os toques ao app
  {
    const r = await (await novoContexto(devices['iPhone 13'])).newPage();
    let liberar;
    const segurar = new Promise((ok) => { liberar = ok; });
    await r.route('**/vendor/firebase/13.4.0/firebase-firestore.js', async (route) => { await segurar; await route.continue(); });
    await r.goto(`${BASE}/?emulador`, { waitUntil: 'commit' });
    await r.waitForFunction(() => window.__rapido && document.querySelectorAll('#grade .num').length === 100 && !window.__appAssumiu);
    await r.click('#grade .num[data-n="3"]');
    liberar();
    await r.waitForFunction(() => window.__appAssumiu === true, null, { timeout: 15000 });
    await r.waitForSelector('#carrinho:not([hidden])');
    assert.equal(await r.locator('#grade .num.meu[data-n="3"]').count(), 1);
    ok('números aparecem antes da biblioteca grande carregar, e o toque nesse meio-tempo é mantido');
    await r.close();
  }

  // 2) Visitante seleciona números verdes e reserva
  await a.click('#grade .num[data-n="5"]');
  await a.click('#grade .num[data-n="7"]');
  assert.equal(await a.locator('#grade .num.meu').count(), 2);
  ok('números disponíveis podem ser selecionados');
  // Telefone: já começa com (61) 9 e formata sozinho
  await a.click('#btn-reservar');
  await a.click('#in-tel');
  assert.equal(await a.inputValue('#in-tel'), '(61) 9 ');
  await a.keyboard.type('98898416');
  assert.equal(await a.inputValue('#in-tel'), '(61) 9 9889-8416');
  await a.fill('#in-tel', '');
  await a.click('#in-tel');
  await a.evaluate(() => { const i = document.querySelector('#in-tel'); i.value += '+55 61 98888-7777'; i.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', bubbles: true })); });
  assert.equal(await a.inputValue('#in-tel'), '(61) 9 8888-7777');
  await a.fill('#in-tel', '');
  await a.click('#btn-cancelar');
  ok('campo de WhatsApp já começa com (61) 9 e formata como (61) 9 9889-8416');
  await a.click('#btn-reservar');
  await a.fill('#in-nome', 'Maria Silva');
  await a.fill('#in-tel', '61999998888');
  await a.click('#btn-confirmar');
  await a.waitForSelector('#dlg-ok[open]');
  assert.match(await a.textContent('#ok-titulo'), /Reserva feita/);
  await a.click('#btn-fechar-ok');
  await a.waitForSelector('#grade .num.ocupado[data-n="5"]');
  ok('reserva concluída e os números 5 e 7 ficaram marcados com X');

  // 3) Outro visitante vê os números indisponíveis em tempo real
  const ctxB = await novoContexto(devices['iPhone 13']);
  const b = await ctxB.newPage();
  await b.goto(`${BASE}/?emulador`);
  await b.waitForSelector('#grade .num.ocupado[data-n="7"]');
  assert.equal(await b.locator('#grade .num[data-n="5"]').isDisabled(), true);
  ok('outro visitante vê 5 e 7 como vendidos (não clicáveis)');

  // 4) Rifas independentes: o número 5 da rifa 2 continua livre
  await b.click('#cartelas [data-rifa="rifa-2"]');
  await b.waitForSelector('#grade .num.livre[data-n="105"]');
  assert.equal(await b.locator('#grade .num').first().getAttribute('data-n'), '101');
  assert.equal(await b.locator('#grade .num').last().getAttribute('data-n'), '200');
  assert.equal(await b.locator('#grade .num[data-n="5"]').count(), 0);
  ok('cartela 2 vai do 101 ao 200 e tem seus próprios números livres');
  await b.click('#cartelas [data-rifa="rifa-1"]');
  await b.waitForSelector('#grade .num.ocupado[data-n="5"]');

  // 5) Duas pessoas tentam o mesmo número ao mesmo tempo: só uma consegue
  await a.click('#grade .num[data-n="10"]');
  await b.click('#grade .num[data-n="10"]');
  await a.click('#btn-reservar');
  await b.click('#btn-reservar');
  await a.fill('#in-nome', 'Pessoa A'); await a.fill('#in-tel', '61911112222');
  await b.fill('#in-nome', 'Pessoa B'); await b.fill('#in-tel', '61933334444');
  await Promise.all([a.click('#btn-confirmar'), b.click('#btn-confirmar')]);
  await Promise.all([a.waitForSelector('#dlg-ok[open]'), b.waitForSelector('#dlg-ok[open]')]);
  const tA = await a.textContent('#ok-titulo');
  const tB = await b.textContent('#ok-titulo');
  const sucessos = [tA, tB].filter((t) => /Reserva feita/.test(t)).length;
  assert.equal(sucessos, 1, `esperado 1 sucesso, veio: ${tA} | ${tB}`);
  ok('duas pessoas clicaram no número 10 ao mesmo tempo: só uma conseguiu reservar');
  await b.screenshot({ path: `${SHOTS}/celular-resultado.png` });
  await b.click('#btn-fechar-ok');
  await a.click('#btn-fechar-ok');
  await b.screenshot({ path: `${SHOTS}/celular-grade.png`, fullPage: true });

  // 6) Visitante não acessa o ADM
  const v = await (await novoContexto()).newPage();
  await v.goto(`${BASE}/admin?emulador`);
  await v.waitForSelector('#tela-login:not([hidden])');
  assert.equal(await v.$('#tela-painel'), null); // o painel nem está na página
  assert.equal(await v.$('input[type=password]'), null);
  assert.equal(await v.isVisible('#btn-google'), true);
  ok('visitante em /admin vê apenas o botão "Entrar com Google" (sem senha, sem painel)');
  await entrarComGoogle(v, COMUM);
  await v.waitForFunction(() => /não tem acesso/.test(document.querySelector('#login-erro').textContent));
  await v.waitForSelector('#tela-login:not([hidden])');
  assert.equal(await v.$('#tela-painel'), null);
  assert.equal(await v.evaluate(async () => {
    const { getApp } = await import('/vendor/firebase/13.4.0/firebase-app.js');
    const { getAuth } = await import('/vendor/firebase/13.4.0/firebase-auth.js');
    return getAuth(getApp()).currentUser;
  }), null);
  ok('conta Google sem permissão de ADM vê "Esta conta não tem acesso" e é desconectada');

  // 7) ADM entra, vê as vendas e confirma pagamento
  const adm = await (await novoContexto({ viewport: { width: 1280, height: 900 } })).newPage();
  await adm.goto(`${BASE}/admin?emulador`);
  await adm.waitForSelector('#tela-login:not([hidden])');
  await entrarComGoogle(adm, ADM);
  await adm.waitForSelector('#tela-painel:not([hidden])');
  await adm.waitForFunction(() => document.querySelectorAll('#resumo-cartelas .cartela-quadro').length === 8);
  await adm.waitForFunction(() => document.querySelector('#resumo-titulo').textContent.startsWith('Rifa 1'));
  await adm.waitForFunction(() => /Faltam vender/.test(document.querySelector('#resumo-geral').textContent));
  ok('login do ADM funciona e mostra as 8 rifas');
  await adm.click('[data-secao="seguranca"]');
  await adm.waitForFunction(() => /\d{2}\/\d{2}\/\d{2,4}/.test(document.querySelector('#seg-acessos').textContent));
  ok('aba Segurança mostra a entrada do ADM');
  await adm.click('[data-secao="resumo"]');
  await adm.screenshot({ path: `${SHOTS}/adm-resumo.png` });

  await adm.click('[data-secao="numeros"]');
  await adm.waitForSelector('#num-grade .num.reservado[data-n="5"]');
  await adm.waitForFunction(() => document.querySelector('#nl-reservados').textContent.includes('Maria Silva'));
  await adm.click('#num-grade .num[data-n="5"]');
  await adm.waitForSelector('#dlg-num[open]');
  await adm.screenshot({ path: `${SHOTS}/adm-janela-numero.png` });
  await adm.keyboard.press('3');
  await adm.waitForSelector('#num-grade .num.ocupado[data-n="5"]');
  await adm.waitForFunction(() => document.querySelector('#nl-pagos').textContent.includes('Maria Silva'));
  ok('lista de nomes no canto mostra quem reservou; atalho 3 confirmou o pagamento do número 5');

  // Contagem na aba Números e cobrança pelo WhatsApp (Guga / Marcela)
  await adm.waitForFunction(() => document.querySelector('#num-contagem .c-pag strong').textContent === '1'
    && document.querySelector('#num-contagem .c-res strong').textContent === '2'
    && document.querySelector('#cnt-livres').textContent === '(97)');
  await adm.click('[data-secao="conta"]');
  await adm.fill('#form-cobradores [name=nome0]', 'Guga');
  await adm.fill('#form-cobradores [name=tel0]', '61911110000');
  await adm.selectOption('#form-cobradores [name=artigo1]', 'a');
  await adm.fill('#form-cobradores [name=nome1]', 'Marcela');
  await adm.fill('#form-cobradores [name=tel1]', '61922220000');
  await adm.click('#form-cobradores button[type=submit]');
  await adm.click('[data-secao="numeros"]');
  await adm.click('#num-grade .num[data-n="10"]');
  await adm.waitForFunction(() => document.querySelectorAll('#dn-cobrar [data-envio]').length === 2);
  const botoes = await adm.$$eval('#dn-cobrar [data-envio]', (bs) => bs.map((x) => x.textContent));
  assert.deepEqual(botoes, ['Enviar como Guga', 'Enviar como Marcela']);
  await adm.evaluate(() => document.addEventListener('click', (e) => { if (e.target.closest('a[data-envio], a[data-nivel]')) e.preventDefault(); }, true));
  const fecharJanelas = () => adm.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
  // Dentro da janela do número: escolher 1ª / 2ª / 3ª vez e enviar como Guga ou Marcela
  const avisar = async (quem, nivel, sugerido) => {
    await fecharJanelas();
    await adm.click('#num-grade .num[data-n="10"]');
    assert.equal(await adm.getAttribute('#dn-cobrar [data-escolha].ativo', 'data-escolha'), String(sugerido));
    await adm.click(`#dn-cobrar [data-escolha="${nivel}"]`);
    const envio = adm.locator('#dn-cobrar [data-envio]', { hasText: quem });
    const href = decodeURIComponent(await envio.getAttribute('href'));
    await envio.click();
    await fecharJanelas();
    return href;
  };
  let msg = await avisar('Guga', 1, 1);
  assert.match(msg, /^https:\/\/wa\.me\/5561911112222\?text=Oiii Pessoa, tudo bem\?/);
  assert.match(msg, /Aqui é o Guga, da Chá Rifa de Casa Nova da Marcela e do Guga/);
  await adm.waitForFunction(() => document.querySelector('#num-grade .num[data-n="10"] .selo-aviso')?.textContent === '1');
  msg = await avisar('Marcela', 2, 2);
  assert.match(msg, /Aqui é a Marcela de novo/);
  assert.match(msg, /no meu privado 👇/);
  await adm.waitForFunction(() => document.querySelector('#num-grade .num[data-n="10"] .selo-aviso')?.textContent === '2');
  await adm.click('#num-grade .num[data-n="10"]');
  await adm.screenshot({ path: `${SHOTS}/adm-escolher-aviso.png` });
  msg = await avisar('Guga', 3, 3);
  assert.match(msg, /ainda quer ficar com ele/);
  await adm.waitForFunction(() => document.querySelector('#num-grade .num[data-n="10"] .selo-aviso')?.textContent === '3');
  await adm.screenshot({ path: `${SHOTS}/adm-avisos.png` });
  await fecharJanelas();
  ok('na janela do número escolho 1ª / 2ª / 3ª e última vez (com sugestão) e envio como Guga ou Marcela; selo 1, 2, 3 no número');

  // Lista do canto: tocar no nome de quem reservou → confirmar pagamento de todos → agradecer com o link do site
  await adm.locator('#nl-reservados [data-pessoa]', { hasText: 'Pessoa' }).click();
  await adm.waitForSelector('#dlg-pessoa[open] [data-pagar]');
  await adm.click('#dlg-pessoa [data-pagar]');
  await adm.waitForSelector('#dlg-pessoa[open] a[data-agradecer]');
  const agradecimentos = await adm.$$eval('#dlg-pessoa a[data-agradecer]', (as) => as.map((x) => [x.textContent, decodeURIComponent(x.href)]));
  assert.deepEqual(agradecimentos.map((x) => x[0].trim()), ['💚 Agradecer como Guga', '💚 Agradecer como Marcela']);
  assert.match(agradecimentos[0][1], /Seu Pix chegou!/);
  assert.match(agradecimentos[0][1], /https:\/\/charifa\.guga-sites\.com\.br\/#rifa-1/);
  assert.match(agradecimentos[0][1], /Que Deus continue sempre te aben/);
  assert.doesNotMatch(agradecimentos[0][1], /Boa sorte/);
  await adm.screenshot({ path: `${SHOTS}/adm-ficha-pessoa.png` });
  // Ao tocar em "Agradecer", fica anotado e aparece o 💚 na lista de pagos.
  const [pop] = await Promise.all([
    adm.waitForEvent('popup').catch(() => null),
    adm.click('#dlg-pessoa a[data-agradecer]'),
  ]);
  if (pop) await pop.close().catch(() => {});
  await adm.waitForFunction(() => /💚/.test(document.querySelector('#nl-pagos')?.innerHTML || ''), null, { timeout: 8000 });
  await adm.click('#pessoa-fechar');
  await adm.waitForFunction(() => document.querySelector('#nl-pagos').textContent.includes('Pessoa'));
  ok('tocar no nome reservado confirma o pagamento de todos; pago tem "Agradecer" com o link do site');

  // No site, depois de reservar, aparecem os botões "Enviar para o Guga / a Marcela"
  await a.click('#cartelas [data-rifa="rifa-1"]');
  await a.waitForSelector('#grade .num.livre[data-n="33"]');
  await a.click('#grade .num[data-n="33"]');
  await a.click('#btn-reservar');
  await a.fill('#in-nome', 'Ana Paula');
  await a.fill('#in-tel', '61977776666');
  await a.click('#btn-confirmar');
  await a.waitForSelector('#dlg-ok[open]');
  const envios = await a.$$eval('#ok-whats a', (as) => as.map((x) => [x.textContent, x.href]));
  assert.deepEqual(envios.map((x) => x[0]), ['Enviar para o Guga', 'Enviar para a Marcela']);
  assert.match(envios[0][1], /^https:\/\/wa\.me\/5561911110000\?/);
  assert.match(envios[1][1], /^https:\/\/wa\.me\/5561922220000\?/);
  assert.match(decodeURIComponent(envios[0][1]), /Valor: R\$\s10,00/);
  await a.screenshot({ path: `${SHOTS}/site-enviar-dois.png` });
  assert.doesNotMatch(await a.evaluate(() => document.querySelector('#toast')?.textContent || ''), /outra pessoa/);
  await a.click('#btn-fechar-ok');
  ok('depois de reservar no site aparecem "Enviar para o Guga" e "Enviar para a Marcela"');

  // ADM vende um número livre direto: digita o nome e o WhatsApp e aperta 3 no teclado
  await adm.click('#num-grade .num[data-n="50"]');
  await adm.fill('#dn-nome', 'Venda Balcão');
  await adm.click('#dn-tel');
  await adm.keyboard.type('55556666');
  await adm.waitForSelector('#dn-acoes.pronto');
  assert.equal(await adm.evaluate(() => document.activeElement.id), 'dlg-num');
  await adm.keyboard.press('3');
  await adm.waitForSelector('#num-grade .num.ocupado[data-n="50"]');
  await a.waitForSelector('#grade .num.ocupado[data-n="50"]');
  ok('depois dos 11 números do WhatsApp os botões piscam e o atalho 3 marcou o 50 como pago; o site atualizou na hora');

  // ADM libera o número 7 e ele volta a ficar verde para os visitantes
  adm.once('dialog', (d) => d.accept());
  await adm.click('#num-grade .num[data-n="7"]');
  await adm.click('[data-acao="liberar"]');
  await a.waitForSelector('#grade .num.livre[data-n="7"]');
  ok('ADM liberou o número 7 e ele voltou a ficar disponível no site');
  await adm.screenshot({ path: `${SHOTS}/adm-numeros.png` });

  // Reservas: lista com dados do comprador
  await adm.click('[data-secao="reservas"]');
  await adm.waitForFunction(() => document.querySelectorAll('#res-lista .pedido').length >= 3);
  ok('ADM vê as reservas agrupadas por comprador, com nome e WhatsApp');

  // Venda rápida: vários números para a mesma pessoa de uma vez
  await adm.click('[data-secao="numeros"]');
  await adm.click('#btn-lote');
  for (const n of [60, 61, 62]) await adm.click(`#num-grade .num[data-n="${n}"]`);
  await adm.fill('#lote-nome', 'Família Souza');
  await adm.fill('#lote-tel', '61988887777');
  await adm.screenshot({ path: `${SHOTS}/adm-venda-rapida.png` });
  await adm.click('[data-lote="reservado"]');
  await adm.waitForFunction(() => [60, 61, 62].every((n) => document.querySelector(`#num-grade .num[data-n="${n}"]`).classList.contains('reservado')));
  await a.waitForSelector('#grade .num.ocupado[data-n="61"]');
  ok('venda rápida: 3 números salvos de uma vez para a mesma pessoa');

  // Confirmar pagamento de todos os números da pessoa com um toque
  await adm.click('[data-secao="reservas"]');
  await adm.waitForSelector('#res-lista .pedido >> text=Família Souza');
  await adm.screenshot({ path: `${SHOTS}/adm-reservas.png` });
  const cartao = adm.locator('#res-lista .pedido', { hasText: 'Família Souza' });
  await cartao.locator('[data-pagar]').click();
  await adm.waitForFunction(() => {
    const c = [...document.querySelectorAll('#res-lista .pedido')].find((x) => x.textContent.includes('Família Souza'));
    return c && c.classList.contains('pago') && c.querySelectorAll('.chip.pago').length === 3;
  });
  ok('um toque em "Confirmar pagamento" marcou os 3 números da pessoa como pagos');
  await adm.click('[data-secao="resumo"]');
  await adm.waitForFunction(() => document.querySelector('#resumo-pedidos').textContent.includes('Família Souza'));
  await adm.screenshot({ path: `${SHOTS}/adm-resumo-rifas.png` });
  await adm.click('#resumo-cartelas [data-cartela="rifa-2"]');
  await adm.waitForFunction(() => document.querySelector('#resumo-titulo').textContent.startsWith('Rifa 2')
    && !document.querySelector('#resumo-pedidos').textContent.includes('Família Souza'));
  await adm.click('#resumo-cartelas [data-cartela="rifa-1"]');
  ok('quadradinho de cada rifa mostra quantos faltam e só os compradores daquela rifa');

  // ADM edita rifa (quantidade de números e prêmio)
  await adm.click('[data-secao="rifas"]');
  await adm.click('[data-editar="rifa-8"]');
  await adm.fill('#form-rifa [name=premio]', 'Air Fryer');
  await adm.fill('#form-rifa [name=totalNumeros]', '200');
  await adm.fill('#form-rifa [name=preco]', '5');
  await adm.click('#dr-salvar');
  await a.click('#cartelas [data-rifa="rifa-8"]');
  await a.waitForFunction(() => document.querySelectorAll('#grade .num').length === 200);
  assert.match(await a.textContent('#premios'), /Air Fryer/);
  assert.equal(await a.locator('#grade .num').last().getAttribute('data-n'), '900');
  ok('ADM alterou a cartela 8 para 200 números (701 a 900) e prêmio "Air Fryer"; o site atualizou');

  // Não deixa uma cartela invadir os números de outra
  await adm.click('[data-editar="rifa-3"]');
  await adm.fill('#form-rifa [name=totalNumeros]', '150');
  await adm.click('#dr-salvar');
  await adm.waitForFunction(() => /se misturam com a Rifa 4/.test(document.querySelector('#dr-erro').textContent));
  await adm.click('#dr-cancelar');
  ok('ADM não consegue fazer uma cartela invadir os números da outra');

  // Cartela "Em breve": aparece no site, mas não deixa escolher números
  await adm.click('[data-editar="rifa-7"]');
  await adm.check('#form-rifa [name=emBreve]');
  await adm.click('#dr-salvar');
  await a.click('#cartelas [data-rifa="rifa-7"]');
  await a.waitForSelector('.em-breve');
  assert.match(await a.textContent('.em-breve'), /Em breve/);
  assert.equal(await a.locator('#grade .num').count(), 0);
  await a.click('.em-breve [data-ir]');
  await a.waitForFunction(() => document.querySelectorAll('#grade .num').length > 0);
  ok('cartela "Em breve" mostra a mensagem, não deixa comprar e leva para uma cartela aberta');

  // Não deixa reduzir abaixo de um número já vendido
  await adm.click('[data-editar="rifa-1"]');
  await adm.fill('#form-rifa [name=totalNumeros]', '20');
  await adm.click('#dr-salvar');
  await adm.waitForFunction(() => /não pode ser menor/.test(document.querySelector('#dr-erro').textContent));
  await adm.click('#dr-cancelar');
  ok('ADM não consegue reduzir a quantidade abaixo de um número já vendido');

  // ADM altera texto da página inicial
  await adm.click('[data-secao="pagina"]');
  await adm.fill('#form-pagina [name=titulo]', 'Rifa do Casal');
  await adm.fill('#form-pagina [name=pix]', 'chave-pix-teste');
  await adm.click('#form-pagina button[type=submit]');
  await a.waitForFunction(() => document.querySelector('#titulo').textContent === 'Rifa do Casal');
  ok('ADM alterou o título da página inicial');

  await a.screenshot({ path: `${SHOTS}/desktop-final.png`, fullPage: true });
  // Sem internet: aviso grande e vermelho no topo; some quando a conexão volta
  await a.context().setOffline(true);
  await a.waitForSelector('#aviso-rede:not([hidden])');
  assert.match(await a.textContent('#aviso-rede'), /sem internet/);
  await a.context().setOffline(false);
  await a.waitForSelector('#aviso-rede', { state: 'hidden' });
  ok('sem internet aparece o aviso vermelho no topo, e ele some quando a conexão volta');

  assert.deepEqual(erros, [], 'erros de JavaScript na página: ' + erros.join(' | '));
  ok('nenhum erro de JavaScript no site');
  assert.deepEqual(violacoesCsp, [], 'violações de CSP: ' + violacoesCsp.join(' | '));
  ok('nenhuma violação da política de segurança de conteúdo (CSP)');
} finally {
  await browser.close();
}
console.log(`\n${resultados.length} verificações passaram.`);
