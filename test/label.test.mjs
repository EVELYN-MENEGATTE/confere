import assert from 'node:assert/strict';
import test from 'node:test';
import { extractLabel } from '../server/label.mjs';

test('preenche os campos da etiqueta sem remover zeros da nota fiscal', () => {
  const qr = 'https://exemplo.invalid/rastreio?codigo=BR284719635BR';
  const text = [
    'Destinatdario: Ana de Teste', 'Endereco: Rua das Flores, 123',
    'Porto Alegre - RS', 'CEP: 90000-123', 'Nota Fiscal: 000481'
  ].join('\n');
  const result = extractLabel(text, qr);
  assert.equal(result.buyer, 'Ana de Teste');
  assert.equal(result.address, 'Rua das Flores, 123\nPorto Alegre - RS\nCEP: 90000-123');
  assert.equal(result.invoice, '000481');
  assert.equal(result.tracking, 'BR284719635BR');
  assert.equal(result.qr, qr);
});

test('preserva o QR da NF-e sem confundir com código de rastreio', () => {
  const qr = '35261212345678000190550010000004811000004813';
  assert.equal(extractLabel('', qr).qr, qr);
  assert.equal(extractLabel('', qr).tracking, '');
  assert.equal(extractLabel('', 'https://exemplo.invalid/etiqueta').tracking, '');
});

test('usa códigos de rastreio identificados na URL da transportadora', () => {
  assert.equal(extractLabel('', 'https://exemplo.invalid/?tracking_code=PKG-123456').tracking, 'PKG-123456');
});

test('deduz a nota fiscal pela chave de acesso somente quando o dígito verificador é válido', () => {
  const key = '33261212345678000190550010000014511620605990';
  const qr = 'https://nfe.exemplo.invalid/?p=' + key;
  assert.equal(extractLabel('', '', { qrValues: [qr] }).invoice, '000001451');
  assert.equal(extractLabel('', qr.slice(0, -1) + '1').invoice, '');
});

test('distingue a impressão dos demais dados da etiqueta', () => {
  const text = [
    'UP00EXEMPLO1 2026-12-12 12:29:54', 'DESTINATÁRIO',
    'Ana de Teste', 'Rua das Flores, 123', 'CEP: 30000-123',
    'Pedido:', '261210EXEMPLO', 'REMETENTE', 'CEP: 12345-678',
    'NF: 1451 Série: 1 Emissão: 11-12-2026 17:38:25'
  ].join('\n');
  const result = extractLabel(text, '');
  assert.equal(result.postal_code, '30000-123');
  assert.equal(result.order_ref, '261210EXEMPLO');
  assert.equal(Object.hasOwn(result, 'issued_at'), false);
  assert.equal(result.printed_at, '12/12/2026 12:29:54');
  assert.equal(extractLabel('Impressão: 31/02/2026', '').printed_at, '');
});

test('lê o bloco de entrega do Mercado Livre e ignora o CEP de origem', () => {
  const text = [
    'Remetente de Teste #181514145', 'R. das Caixas 2143 Hauer', 'Curitiba BR-PR 81630230',
    'Venda: 20000 03613104750 SKU: ALS1-0002', 'AGÊNCIA MERCADO LIVRE',
    '413999 35615', 'SMN1_B 03:00', 'QUI 02/06/2022 NF: 13614',
    'Mariana da Silva Fernandes', '(MARIANADASILVA)',
    'Endereço: Rua Santa Teresa SN, zona rural', 'CEP: 65715000',
    'Cidade de destino: Lago da Pedra, Maranhão',
  ].join('\n');
  const result = extractLabel(text, '');
  assert.equal(result.platform, 'Mercado Livre');
  assert.equal(result.buyer, 'Mariana da Silva Fernandes');
  assert.equal(result.order_ref, '2000003613104750');
  assert.equal(result.tracking, '41399935615');
  assert.equal(result.postal_code, '65715-000');
  assert.equal(result.invoice_key, '');
  assert.equal(result.printed_at, '');
  const withoutPrintedCode = text.replace('413999 35615', '');
  assert.equal(extractLabel(withoutPrintedCode, '', { qrValues: ['{"id":"41399935615"}'] }).tracking, '41399935615');
});

test('dá prioridade ao código de barras da Amazon quando o número impresso diverge', () => {
  const result = extractLabel('AMZL\nTBR492013579', '', {
    barcodes: ['33261212345678000190550010000014511620605990', 'TBR987654321'],
    qrValues: ['ROTA-TESTE'],
  });
  assert.equal(result.platform, 'Amazon');
  assert.equal(result.tracking, 'TBR987654321');
});
