import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pixComValor } from '../public/js/util.js';

const crc = (s) => { let x = 0xffff; for (const ch of s) { x ^= ch.charCodeAt(0) << 8; for (let b = 0; b < 8; b++) x = x & 0x8000 ? ((x << 1) ^ 0x1021) & 0xffff : (x << 1) & 0xffff; } return x.toString(16).toUpperCase().padStart(4, '0'); };
const corpo = '00020126330014br.gov.bcb.pix0111123456789015204000053039865802BR5905TESTE6008BRASILIA62070503***6304';
const codigo = corpo + crc(corpo);

test('Pix copia e cola sai com o valor e o CRC certo', () => {
  for (const [v, txt] of [[25, '540525.00'], [75, '540575.00'], [250, '5406250.00']]) {
    const r = pixComValor(codigo, v);
    assert.ok(r.includes('5303986' + txt + '5802BR'), r);
    assert.equal(crc(r.slice(0, -4)), r.slice(-4));
  }
  assert.equal(pixComValor(pixComValor(codigo, 25), 50), pixComValor(codigo, 50));
});
test('código inválido ou valor zero voltam como vieram', () => {
  assert.equal(pixComValor('chave@pix.com', 25), 'chave@pix.com');
  assert.equal(pixComValor(codigo, 0), codigo);
});
