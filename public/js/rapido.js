// Carregador rápido: mostra os corações (com os vendidos marcados) antes da biblioteca
// grande do Firebase terminar de baixar. Busca só o necessário, direto da API do banco,
// e desenha a cartela. Depois o app.js assume (tempo real e reservas).
(function () {
  var emulador = (location.hostname === '127.0.0.1' || location.hostname === 'localhost')
    && new URLSearchParams(location.search).has('emulador');
  var base = (emulador ? 'http://127.0.0.1:8080' : 'https://firestore.googleapis.com')
    + '/v1/projects/rifa-gugaftv/databases/(default)/documents/';

  function valor(v) {
    if (!v) return undefined;
    if ('stringValue' in v) return v.stringValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return v.doubleValue;
    if ('booleanValue' in v) return v.booleanValue;
    return undefined;
  }
  function campos(doc) {
    var o = {};
    Object.keys(doc.fields || {}).forEach(function (k) { o[k] = valor(doc.fields[k]); });
    o.id = doc.name.split('/').pop();
    return o;
  }
  function buscar(caminho) {
    return fetch(base + caminho).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
  }

  var pRifas = buscar('rifas?pageSize=50');
  // Busca já os números da cartela mais provável (a do link ou a 1ª), junto com a lista de rifas.
  // Só aceita um código de cartela simples (o "#..." do link vai direto no endereço da busca).
  var palpite = location.hash.replace('#', '');
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(palpite)) palpite = 'rifa-1';
  var numerosDe = function (id) { return buscar('rifas/' + id + '/numeros?pageSize=1000&mask.fieldPaths=status'); };
  var pPalpite = numerosDe(palpite).catch(function () { return null; });
  // Desenha assim que a página terminar de ser lida (sem esperar a biblioteca grande).
  var domPronto = new Promise(function (ok) {
    if (document.readyState !== 'loading') return ok();
    document.addEventListener('readystatechange', function f() {
      if (document.readyState !== 'loading') { document.removeEventListener('readystatechange', f); ok(); }
    });
  });

  pRifas.then(function (json) {
    var rifas = (json.documents || []).map(campos)
      .filter(function (r) { return r.ativa !== false; })
      .sort(function (a, b) { return (a.ordem || 0) - (b.ordem || 0); });
    var daUrl = location.hash.replace('#', '');
    var r = rifas.find(function (x) { return x.id === daUrl; })
      || rifas.find(function (x) { return !x.emBreve; }) || rifas[0];
    if (!r || r.emBreve) return;
    return (r.id === palpite ? pPalpite.then(function (j) { return j || numerosDe(r.id); }) : numerosDe(r.id)).then(function (jn) {
      var ocupados = (jn.documents || []).map(function (d) { return Number(d.name.split('/').pop()); });
      return domPronto.then(function () { desenhar(r, rifas, ocupados); });
    });
  }).catch(function () { /* sem problema: o app.js carrega normalmente */ });

  function desenhar(r, rifas, ocupados) {
    // Se o app.js já assumiu, não mexe em nada.
    if (window.__appAssumiu) return;
    window.__rapido = { rifaId: r.id, ocupados: ocupados, desenhadoEm: Math.round(performance.now()) };
    var grade = document.getElementById('grade');
    if (!grade) return;
    var ini = Number(r.inicio) || 1;
    var fim = ini + (Number(r.totalNumeros) || 0) - 1;
    var ocup = {};
    ocupados.forEach(function (n) { ocup[n] = true; });
    var partes = [];
    for (var n = ini; n <= fim; n++) {
      var o = !!ocup[n];
      partes.push('<button type="button" class="num ' + (o ? 'ocupado' : 'livre') + '" data-n="' + n + '"'
        + (o ? ' disabled' : '') + ' aria-pressed="false" aria-label="Número ' + n + ', ' + (o ? 'vendido' : 'disponível')
        + '"><span>' + n + '</span></button>');
    }
    // Passou da metade (mais de 50 ocupados): destaca os disponíveis em dourado.
    if (grade.classList) grade.classList.toggle('destaque-livres', ocupados.length > 50);
    grade.innerHTML = partes.join('');
    // Toques antes do app.js chegar: marca o coração e guarda a escolha para o app.js continuar.
    window.__rapidoSel = [];
    grade.addEventListener('click', function (e) {
      if (window.__appAssumiu) return;
      var b = e.target.closest('button[data-n]');
      if (!b || b.disabled) return;
      var n = Number(b.dataset.n);
      var i = window.__rapidoSel.indexOf(n);
      if (i >= 0) window.__rapidoSel.splice(i, 1); else window.__rapidoSel.push(n);
      b.className = 'num ' + (i >= 0 ? 'livre' : 'meu');
      b.setAttribute('aria-pressed', i < 0);
    });
    var pos = rifas.indexOf(r) + 1;
    var el = document.getElementById('cartela-pos');
    if (el) el.textContent = 'Cartela ' + pos + '/' + rifas.length + ' · ' + ini + ' a ' + fim;
    var preco = document.getElementById('preco');
    if (preco) preco.textContent = (Number(r.preco) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    var premios = document.getElementById('premios');
    var caixa = document.getElementById('premios-box');
    if (premios && caixa && r.premio) { premios.textContent = r.premio; caixa.hidden = false; }
  }
})();
