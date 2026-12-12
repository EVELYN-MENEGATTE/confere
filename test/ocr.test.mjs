import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanLabel } from '../server/media.mjs';

async function scanFixture(name) {
  const dir = await mkdtemp(join(tmpdir(), 'confere-ocr-'));
  try {
    const file = fileURLToPath(new URL('./fixtures/' + name, import.meta.url));
    return await scanLabel(file, join(dir, 'label'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('mantém os dados do destinatário separados dos dados do remetente em duas colunas', async () => {
  const label = await scanFixture('columns.png');
  assert.equal(label.buyer, 'Márcia Aparecida de Assis');
  assert.equal(label.address, 'Av. São João, 947\nComplemento: apto. 32\nCEP: 01035-100\nSão Paulo - SP');
  assert.equal(label.invoice, '000047294');
  assert.equal(label.tracking, 'JD123456789BR');
});

for (const name of ['inclined.jpg', 'rotated.png']) {
  test('lê etiqueta com a orientação ou iluminação alterada (' + name + ')', async () => {
    const label = await scanFixture(name);
    assert.equal(label.buyer, 'João Gonçalves da Silva');
    assert.equal(label.address, 'R. São José, 123 - Ap. 42\nBairro: Bela Vista\nCEP: 01310-100\nSão Paulo - SP');
    assert.equal(label.invoice, '000048719');
    assert.equal(label.tracking, 'AA123456789BR');
    assert.deepEqual(label.review, { unclear: false, missing: [] });
  });
}

for (const [file, qr] of [
  ['etiqueta.png', 'BR314159265358Z'],
  ['etiqueta-qrs-internos.png', ''],
]) {
  test('lê captura de tela Shopee girada com múltiplos QR codes (' + file + ')', async () => {
    const label = await scanFixture(file);
    assert.equal(label.buyer, 'Luísa dos Santos Lima');
    assert.match(label.address, /José das Flores, 479/);
    assert.match(label.address, /CEP: 30140-071/);
    assert.doesNotMatch(label.address, /Rio de Janeiro/);
    assert.equal(label.invoice, '1451');
    assert.equal(label.tracking, 'BR314159265358Z');
    assert.equal(label.qr, qr);
    assert.equal(label.qrValues.length, 3);
    assert.equal(label.platform, 'Shopee');
  });
}

test('lê o nome abaixo de Destinatário quando o selo da agência aparece antes no texto', async () => {
  const label = await scanFixture('etiqueta-nome.png');
  assert.match(label.ocr, /DESTINATÁRIO\nAgência Shopee\nCaio Augusto de Lima/);
  assert.equal(label.buyer, 'Caio Augusto de Lima');
  assert.match(label.address, /CEP: 30140-071/);
  assert.equal(label.invoice, '1451');
  assert.equal(label.tracking, 'BR314159265358Z');
  assert.equal(label.invoice_key, '33261212345678000190550010000014511620605990');
  assert.equal(label.printed_at, '12/12/2026 12:29:54');
  assert.equal(label.order_ref, '261210EXEMPLO');
  assert.equal(label.postal_code, '30140-071');
});

test('lê etiqueta da Amazon com remetente à direita e DANFE no rodapé', async () => {
  const label = await scanFixture('amazon.png');
  assert.equal(label.platform, 'Amazon');
  assert.equal(label.buyer, 'MARIANA LOPES DA COSTA');
  assert.equal(label.tracking, 'TBR492013579');
  assert.equal(label.order_ref, '702-5432101-9876543');
  assert.equal(label.postal_code, '41830-260');
  assert.doesNotMatch(label.address, /21240170/);
  assert.equal(label.invoice_key, '33261212345678000190550010000014511620605990');
  assert.equal(label.printed_at, '12/12/2026 13:02:21');
});

test('relê só o nome da Amazon quando o OCR junta a cidade do remetente ao destinatário', async () => {
  const label = await scanFixture('amazon-destinatario.jpg');
  assert.match(label.ocr, /MARISTELA LIMA DE ALMEIDA RIO DE JANEIRO/);
  assert.equal(label.buyer, 'MARISTELA LIMA DE ALMEIDA');
  assert.equal(label.tracking, 'TBR492013579');
  assert.equal(label.postal_code, '41830-260');
  assert.equal(label.platform, 'Amazon');
  assert.equal(Object.hasOwn(label, 'issued_at'), false);
});
