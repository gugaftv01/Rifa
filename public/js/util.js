// Funções utilitárias compartilhadas.

export const CONFIG_PADRAO = {
  titulo: 'Chá Rifa de Casa Nova',
  subtitulo: '',
  mensagem: 'O sorteio será realizado assim que acabarem todos os números',
  heroImagem: '/img/foto-capa.jpg',
  pix: '',
  whatsapp: '',
  instrucoes: 'Após reservar, faça o pagamento via Pix e envie o comprovante pelo WhatsApp. Seu número será confirmado assim que recebermos.',
};

// Faixa de números de uma cartela (ex.: cartela 2 = 101 a 200).
export function faixa(r) {
  const ini = Number(r?.inicio) || 1;
  const total = Number(r?.totalNumeros) || 0;
  return { ini, fim: ini + total - 1, total };
}

export const brl = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const soDigitos = (s) => String(s || '').replace(/\D/g, '');

export function formatarTelefone(t) {
  const d = soDigitos(t);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d[2]} ${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}

// Formata enquanto digita: (61) 9 9889-8416. Celular (9 na frente) ou fixo (61) 3333-4444.
export function mascaraTelefone(valor) {
  const d = soDigitos(valor).slice(0, 11);
  if (!d) return '';
  if (d.length <= 2) return `(${d}`;
  const ddd = d.slice(0, 2);
  const r = d.slice(2);
  if (r[0] === '9' || r.length > 8) { // celular (ou 11 dígitos): nunca esconde nenhum número
    const resto = r.slice(1);
    let s = `(${ddd}) ${r[0]}`;
    if (resto.length) s += ` ${resto.slice(0, 4)}`;
    if (resto.length > 4) s += `-${resto.slice(4, 8)}`;
    return s;
  }
  let s = `(${ddd}) ${r.slice(0, 4)}`;
  if (r.length > 4) s += `-${r.slice(4, 8)}`;
  return s;
}

// Liga a máscara num campo: já começa com "(61) 9 " e formata sozinho.
export function campoTelefone(input) {
  const ultimo = () => input.dataset.ultimo || '';
  input.setAttribute('placeholder', '(61) 9 9889-8416');
  input.removeAttribute('maxlength'); // o limite é feito pela própria formatação (11 dígitos)
  input.addEventListener('focus', () => {
    if (!input.value) {
      input.value = '(61) 9 ';
      input.dataset.ultimo = '619';
      const fim = input.value.length;
      input.setSelectionRange?.(fim, fim);
    }
  });
  input.addEventListener('input', (e) => {
    let d = soDigitos(input.value);
    // Número inteiro inserido de uma vez (preenchimento automático do celular): usa só ele.
    const inserido = soDigitos(e.data || '');
    if (inserido.length >= 10) d = inserido;
    // Passou de 11 dígitos (ex.: +55 61 98888-7777): fica com os 11 últimos.
    if (d.length > 11) d = d.slice(-11);
    // Apagar um espaço, parêntese ou traço apaga o último número.
    if (e.inputType?.startsWith('delete') && d === ultimo()) d = d.slice(0, -1);
    input.value = mascaraTelefone(d);
    input.dataset.ultimo = d;
  });
  // Colar um número: substitui o que estava no campo.
  input.addEventListener('paste', (e) => {
    const colado = soDigitos(e.clipboardData?.getData('text') || '');
    if (colado.length < 10) return;
    e.preventDefault();
    const d = colado.slice(-11);
    input.value = mascaraTelefone(d);
    input.dataset.ultimo = d;
  });
  input.addEventListener('blur', () => {
    if (soDigitos(input.value).length <= 3) { input.value = ''; input.dataset.ultimo = ''; }
  });
}

export function linkWhatsApp(numero, texto) {
  let d = soDigitos(numero);
  if (!d) return '';
  if (d.length <= 11) d = '55' + d;
  return `https://wa.me/${d}?text=${encodeURIComponent(texto)}`;
}

export function escapar(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function toast(msg, tipo = 'ok') {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.className = `toast toast-${tipo} visivel`;
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('visivel'), 4000);
}

// Redimensiona uma imagem no navegador e devolve um data URL JPEG que cabe
// num documento do Firestore (limite de 1 MB), mantendo a proporção original.
export async function prepararImagem(arquivo, ladoMax = 1600, limiteBytes = 850_000) {
  const bitmap = await createImageBitmap(arquivo);
  const escala = Math.min(1, ladoMax / Math.max(bitmap.width, bitmap.height));
  let w = Math.round(bitmap.width * escala);
  let h = Math.round(bitmap.height * escala);
  const canvas = document.createElement('canvas');
  for (let tentativa = 0; tentativa < 6; tentativa++) {
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    for (const q of [0.9, 0.82, 0.74, 0.66]) {
      const url = canvas.toDataURL('image/jpeg', q);
      if (url.length <= limiteBytes) return url;
    }
    w = Math.round(w * 0.85);
    h = Math.round(h * 0.85);
  }
  throw new Error('Imagem grande demais, tente outra.');
}

/* ---------- Pix copia e cola com o valor já preenchido ----------
   Recebe o código Pix (BR Code) e devolve o mesmo código com o valor (campo 54)
   e o código de verificação (CRC) recalculados. Se o código não for válido, devolve como veio. */
function crc16(txt) {
  let crc = 0xffff;
  for (let i = 0; i < txt.length; i++) {
    crc ^= txt.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
export function pixComValor(codigo, valor) {
  const txt = String(codigo || '').trim();
  const v = Number(valor);
  if (!txt.startsWith('000201') || !(v > 0)) return txt;
  const campos = [];
  let i = 0;
  while (i < txt.length) {
    const id = txt.slice(i, i + 2);
    const tam = Number(txt.slice(i + 2, i + 4));
    if (!/^\d\d$/.test(id) || !Number.isInteger(tam)) return txt;
    campos.push([id, txt.slice(i + 4, i + 4 + tam)]);
    i += 4 + tam;
  }
  if (i !== txt.length) return txt;
  const lista = campos.filter(([id]) => id !== '54' && id !== '63');
  lista.push(['54', v.toFixed(2)]);
  lista.sort((a, b) => Number(a[0]) - Number(b[0]));
  const corpo = lista.map(([id, val]) => id + String(val.length).padStart(2, '0') + val).join('') + '6304';
  return corpo + crc16(corpo);
}
