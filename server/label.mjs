const fold = (text) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const separator = /^(?:\s*[:#–-]\s*|\s+)/;
const recipientLabel = /^(?:(?:dados\s+d[oe]\s+)?(?:destinat(?:a|da)rio|comprador(?:a)?|recebedor)|nome\s+d[oe]\s+(?:comprador(?:a)?|destinat(?:a|da)rio|recebedor|cliente)|ship\s+to)(?=\s|[:–-]|$)|^(?:para|dest\.?|cliente)(?=\s*:)/;
const senderLabel = /^(?:(?:dados\s+d[oe]\s+)?remetente|endereco\s+(?:d[eo]\s+remetente|de\s+origem)|origem|enviado\s+por|seller|ship\s+from)(?=\s|[:–-]|$)/;
const marketplaceHeading = /^(?:amazon(?:\s+logistics)?|amzl|smile|shopee(?:\s+(?:express|xpress))?|correios|mercado envios|mercado livre|danfe)$/i;
const simpleName = /^nome(?=\s*[:–-]|$)/;
const addressLabel = /^(?:endereco(?:\s+d[ae]\s+entrega|\s+do\s+destinatario)?|logradouro)(?=\s|[:–-]|$)/;
const street = /^(?:r\.?|rua|av\.?|avenida|trav\.?|travessa|al\.?|alameda|estrada|rodovia|praca|quadra|lote|viela|via)\s+/;
const deliveryHeading = /^(?:endereco\s+(?:da|de)\s+entrega|dados\s+da\s+entrega|entregar\s+a)(?=\s*[:–-]|$)/;
const streetWithoutPrefix = /^(?=.{5,})(?=.*\p{L}).*(?:[,;]\s*\d{1,6}(?!\d)|\bn[º°]\s*\d{1,6})/u;
const postalCode = /\b\d{5}[- ]?\d{3}\b/;
const region = /\b(?:AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)\.?$/;
const addressContinuation = /^(?:bairro|cidade|municipio|uf|estado|complemento|apto\.?|apartamento|bloco|casa|cep|brasil|brazil|apartment)(?=\s|[:–-]|$)/;
const nfeKey = /(?<!\d)\d(?:[ .-]?\d){43}(?![ .-]?\d)/g;
const invoiceLabel = /\b(?:nota\s*fiscal(?:\s+eletronica)?|n\.?\s*f\.?\s*[-–]?\s*e\b|nf\b)(?:\s+(?:n[º°o.]|numero))?\s*[:#–-]?\s*/i;
const trackingLabel = /\b(?:codigo\s+(?:de\s+)?(?:rastreio|rastreamento)|rastreio|rastreamento|tracking|objeto)\s*[:#–-]?\s*/i;
const detailsLabel = /^(?:cpf|cnpj|telefone|tel\.?|fone|celular|pedido|serie|data|hora|chave\s+de\s+acesso|transportadora|rota|volume|declaracao|identificacao\s+do\s+objeto)(?=\s|[:–-]|$)/;
const amazonTracking = /\bTBR\s*\d{9,14}\b/i;
const shopeeTracking = /\b(?:BR\d{12}[A-Z]|SPXBR\d{8,})\b/i;
const amazonOrder = /\b(\d{3})\s*[-–]\s*(\d{7})\s*[-–]\s*(\d{7})\b/;
const orderHeading = /^order\s*[i1l][d0]\s*[:#–-]?\s*/;
const amazonRecipient = /^(?:entrega\s+no\s+ponto\b|amzl\b)/;
const postalTracking = /\b[A-Z]{2}[ \t-]*(?:\d[ \t-]*){9}[A-Z]{2}\b/i;

export function isAmazonRecipientHeader(text) {
  const key = fold(text);
  return amazonRecipient.test(key) || /\b(?:amz[l1]|ship to)\b/.test(key);
}

export function isAmazonOrderLine(text) {
  return orderHeading.test(fold(text)) || amazonOrder.test(text);
}

function marketplace(text, tracking) {
  if (/\bmercado\s+(?:livre|envios)\b/.test(fold(text)) ||
      (/\bvenda\s*:\s*\d{12,18}\b/i.test(text) && /\bcidade\s+de\s+destino\b/i.test(text))) return 'Mercado Livre';
  if (/\b(?:amzl|amazon(?:\s+logistics)?)\b/i.test(text) ||
      amazonTracking.test(tracking) || amazonOrder.test(text)) return 'Amazon';
  if (/\bsh[o0]pee\b/i.test(text) || shopeeTracking.test(tracking)) return 'Shopee';
  return '';
}

function mercadoLivreFields(lines, barcodes, codes) {
  const numericTracking = (value) => /^\d{11}$/.test(value) ? value : '';
  const sale = findPrintedField(lines, /^venda\s*[:#–-]?\s*/,
    value => value.match(/^(?:\d[ \t]*){14,18}(?!\d)/)?.[0].replace(/\s/g, '') || '', true);
  const postalIndex = lines.findLastIndex(line => /^cep\b/.test(line.key) && labelPostalCode(line.text));
  const end = postalIndex < 0 ? lines.findLastIndex(line => /^cidade\s+de\s+destino\b/.test(line.key)) : postalIndex;
  const block = end < 0 ? [] : lines.slice(Math.max(0, end - 7), end);
  const address = block.findLastIndex(line => addressLabel.test(line.key) || isStreet(line));
  const buyer = (address < 0 ? [] : block.slice(0, address)).reverse()
    .map(line => line.text.replace(/\s*\([\p{L}\d_-]+\)\s*$/u, '').trim())
    .find(name => looksLikeBuyerName(name) && /\s/.test(name) && !/^cidade\b|^agencia\b/.test(fold(name))) || '';
  const printed = lines.find(line => numericTracking(line.text.replace(/\s+/g, '')))?.text.replace(/\s+/g, '');
  let qrTracking = '';
  for (const code of codes) {
    try {
      const payload = JSON.parse(code);
      qrTracking = numericTracking(String(payload?.shipment_id ?? payload?.id ?? ''));
    } catch { qrTracking = numericTracking(code); }
    if (qrTracking) break;
  }
  return {
    buyer, order_ref: sale, postal_code: postalIndex < 0 ? '' : labelPostalCode(lines[postalIndex].text),
    tracking: barcodes.find(numericTracking) || printed || qrTracking,
  };
}

export function labelSection(text) {
  const key = fold(text);
  if (senderLabel.test(key)) return 'sender';
  if (recipientLabel.test(key) || deliveryHeading.test(key) || amazonRecipient.test(key)) return 'recipient';
  return '';
}

function stripLabel(line, pattern) {
  const label = line.key.match(pattern)?.[0] || '';
  return line.text.slice(label.length).replace(separator, '').trim();
}

function isDetail(line) {
  return detailsLabel.test(line.key) || trackingLabel.test(line.key) || invoiceLabel.test(line.key);
}

function isStreet(line) {
  return street.test(line.key) || streetWithoutPrefix.test(line.text);
}

function validName(line) {
  if (!line || marketplaceHeading.test(line.key)) return false;
  if (recipientLabel.test(line.key) || simpleName.test(line.key) || addressLabel.test(line.key) ||
      isStreet(line) || addressContinuation.test(line.key) || isDetail(line) || postalCode.test(line.text)) return false;
  const words = line.text.split(/\s+/);
  return words.length <= 14 && /\p{L}{2}/u.test(line.text) && !/\d{3}|https?:|@/.test(line.text);
}

export function looksLikeBuyerName(text) {
  const key = fold(text);
  return validName({ text, key }) &&
    /^\p{L}[\p{L}\p{M}.'’ -]+$/u.test(text) &&
    /^(?:[\p{L}\p{M}]{3,}|\p{L}.*\s+\p{L}{2}.*)$/u.test(text) &&
    !/^(?:agencia|unidade|logistica|coleta|entrega|expedicao)$/.test(key) &&
    !/\b(?:shopee|destinatario|remetente|centro de distribuicao|expedidor)\b/.test(key);
}

export function buyerFromCloseup(text) {
  const names = [...new Set(text.split(/\r?\n/).map(line => line.trim()
    .replace(/^(?:destinat[aá]rio|compradora?)(?=\s|[:–-]|$)\s*[:–-]?\s*/i, '')
    .replace(/\s+/g, ' ')).filter(looksLikeBuyerName))];
  return names.length === 1 ? names[0] : '';
}

function recipientFields(lines) {
  let destinations = lines.filter(line => line.section === 'recipient');
  if (!destinations.length) destinations = lines.filter(line => line.section !== 'sender');
  let buyer = '';
  let buyerIndex = -1;
  for (const [index, line] of destinations.entries()) {
    const label = simpleName.test(line.key) ? simpleName : recipientLabel;
    if (label.test(line.key)) {
      const text = stripLabel(line, label);
      if (validName({ text, key: fold(text) })) {
        buyer = text;
        buyerIndex = index;
        break;
      }
    } else if (!deliveryHeading.test(line.key) && !amazonRecipient.test(line.key)) continue;
    const nextIndex = marketplaceHeading.test(destinations[index + 1]?.key || '') ? index + 2 : index + 1;
    const next = destinations[nextIndex];
    if (validName(next) && (!(deliveryHeading.test(line.key) || amazonRecipient.test(line.key)) || looksLikeBuyerName(next.text))) {
      buyer = next.text;
      buyerIndex = nextIndex;
      break;
    }
  }

  const following = destinations.slice(Math.max(0, buyerIndex + 1));
  const start = following.findIndex(line => addressLabel.test(line.key) || isStreet(line) ||
    addressContinuation.test(line.key) || postalCode.test(line.text));
  const address = [];
  let seenPostal = false;
  let encounteredDetail = false;
  for (const line of start < 0 ? [] : following.slice(start, start + 10)) {
    if (senderLabel.test(line.key) || recipientLabel.test(line.key) || simpleName.test(line.key)) break;
    if (isDetail(line)) {
      encounteredDetail = true;
      continue;
    }
    const partOfAddress = region.test(line.text.toUpperCase()) || addressContinuation.test(line.key) || postalCode.test(line.text);
    if (/^(?:bairro|cep|complemento)\s*[:–-]?\s*$/.test(line.key)) continue;
    if ((seenPostal || encounteredDetail) && !partOfAddress) break;
    const value = stripLabel(line, addressLabel);
    if (/[\p{L}\d]{3}/u.test(value) || /^\d{1,5}$/.test(value)) address.push(value);
    if (postalCode.test(value)) seenPostal = true;
  }
  return { buyer, address: address.join('\n') };
}

function trackingCode(qr, explicit = false) {
  if (!qr) return '';
  const postal = qr.match(postalTracking)?.[0];
  if (postal) return postal.replace(/[ \t-]/g, '').toUpperCase();
  const carrier = qr.match(amazonTracking)?.[0] || qr.match(shopeeTracking)?.[0];
  if (carrier) return carrier.replace(/\s+/g, '').toUpperCase();
  try {
    const url = new URL(qr);
    for (const [key, value] of url.searchParams) {
      if (/^(?:rastreio|rastreamento|tracking(?:_?code)?|objeto|codigo)$/i.test(key)) return trackingCode(value, true);
    }
    if (/rastre|track/i.test(url.pathname)) {
      return trackingCode(url.pathname.split('/').filter(Boolean).at(-1) || '');
    }
  } catch {
    if (/^[A-Z\d][A-Z\d_-]{5,63}$/i.test(qr) && /\d/.test(qr) && !/^\d{44}$/.test(qr) &&
        (explicit || qr.length >= 8 || /[a-z]/i.test(qr))) return qr;
  }
  return '';
}

function nfeAccessKey(values) {
  for (const value of values) {
    for (const printed of value.match(nfeKey) || []) {
      const key = printed.replace(/\D/g, '');
      if (!/^(?:55|65)$/.test(key.slice(20, 22))) continue;
      const expected = [...key.slice(0, -1)].reverse()
        .reduce((sum, digit, index) => sum + Number(digit) * (2 + index % 8), 0);
      const check = 11 - expected % 11;
      if (Number(key.at(-1)) === (check >= 10 ? 0 : check)) return key;
    }
  }
  return '';
}

function labelDate(text) {
  const br = /\b(\d{2})\s*[-/.]\s*(\d{2})\s*[-/.]\s*(20\d{2})(?:\s+(\d{1,2}):\s*(\d{2})(?::\s*(\d{2}))?)?\b/;
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):\s*(\d{2})(?::\s*(\d{2}))?)?\b/;
  const match = text.match(br);
  const alternative = match ? null : text.match(iso);
  if (!match && !alternative) return '';
  const [, day, month, year, hour, minute, second] = match || [null, alternative[3], alternative[2], alternative[1], ...alternative.slice(4)];
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCDate() !== Number(day) || date.getUTCMonth() + 1 !== Number(month) ||
      (hour && (Number(hour) > 23 || Number(minute) > 59 || Number(second || 0) > 59))) return '';
  return day + '/' + month + '/' + year +
    (hour ? ' ' + hour.padStart(2, '0') + ':' + minute + (second ? ':' + second : '') : '');
}

function findPrintedField(lines, marker, parse, acceptNext = false) {
  for (const [index, line] of lines.entries()) {
    const match = line.key.match(marker);
    if (!match) continue;
    const suffix = line.text.slice(match.index + match[0].length).trim();
    const value = parse(suffix) || (acceptNext && !suffix ? parse(lines[index + 1]?.text || '') : '');
    if (value) return value;
  }
  return '';
}

export function labelPostalCode(value) {
  const postal = value.match(postalCode)?.[0]?.replace(/[- ]/g, '') || '';
  return postal ? postal.slice(0, 5) + '-' + postal.slice(5) : '';
}

function shippingFields(lines, address, invoice_key, platform) {
  const recipients = lines.filter(line => line.section === 'recipient');
  const delivery = recipients.length ? recipients : lines.filter(line => line.section !== 'sender');
  const endOfAmazonAddress = delivery.findIndex(line => isAmazonOrderLine(line.text));
  const amazonBlock = delivery.slice(0, endOfAmazonAddress < 0 ? delivery.length : endOfAmazonAddress);
  const routedPostal = platform === 'Amazon' && recipients.length
    ? findPrintedField(amazonBlock, /^r\s+(?=\d)/, labelPostalCode) || labelPostalCode(address) : '';
  const postal_code = routedPostal || findPrintedField(delivery, /^cep\s*[:#–-]?\s*/, labelPostalCode, true) ||
    (platform === 'Amazon' && !recipients.length ? '' : labelPostalCode(address));
  const commonOrder = findPrintedField(delivery, /^(?:(?:numero|n[º°o.]|id)\s+d[eo]\s+)?pedido\s*(?:(?:n[º°o.]|numero)\s*)?[:#–-]?\s*/,
    (value) => value.match(/^[A-Z\d][A-Z\d._/-]{3,63}\b/i)?.[0] || '', true);
  const order_ref = (platform === 'Amazon'
    ? lines.map(line => line.text.match(amazonOrder)?.slice(1).join('-')).find(Boolean)
    : '') || commonOrder;
  const printed_at = findPrintedField(lines, /\b(?:data\s+(?:d[ae]\s+)?)?impressao\s*[:#–-]?\s*/, labelDate, true) ||
    findPrintedField(lines, /^up[a-z\d]{6,}\b\s*[:#–-]?\s*/, labelDate, true);
  return { invoice_key, printed_at, order_ref, postal_code };
}

function printedCode(lines) {
  for (const [index, line] of lines.entries()) {
    const match = line.key.match(trackingLabel);
    if (!match) continue;
    const suffix = line.text.slice(match.index + match[0].length);
    const candidate = suffix || lines[index + 1]?.text || '';
    const token = candidate.match(/^[a-z\d][a-z\d_-]{5,63}\b/i)?.[0];
    const code = trackingCode(candidate, true) || trackingCode(token, true);
    if (code) return code;
  }
  return '';
}

export function carrierTrackingFromBarcodes(barcodes) {
  const candidates = [...new Set(barcodes.map(code => code.trim().toUpperCase()).filter(code => {
    const carrier = code.match(amazonTracking)?.[0] || code.match(shopeeTracking)?.[0] || code.match(postalTracking)?.[0];
    return carrier === code;
  }))];
  const amazon = candidates.filter(code => amazonTracking.test(code));
  if (amazon.length === 1) return trackingCode(amazon[0]);
  return candidates.length === 1 ? trackingCode(candidates[0]) : '';
}

export function extractLabel(text, qr, { qrValues = [], barcodes = [] } = {}) {
  let section = '';
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const key = fold(line);
    section = labelSection(line) || section;
    return { key, text: line, section };
  });
  const { buyer, address } = recipientFields(lines);
  const postal = text.match(postalTracking)?.[0];
  const tracking = carrierTrackingFromBarcodes(barcodes) || trackingCode(text.match(amazonTracking)?.[0]) || trackingCode(postal) || trackingCode(text.match(shopeeTracking)?.[0]) || printedCode(lines) || trackingCode(qr);

  let invoice = '';
  for (const [index, line] of lines.entries()) {
    const match = line.key.match(invoiceLabel);
    if (!match) continue;
    const suffix = line.key.slice(match.index + match[0].length);
    const candidate = suffix || lines[index + 1]?.key || '';
    invoice = candidate.match(/^(\d{1,3}(?:[. ]\d{3}){1,3}|\d{1,12})(?![\d.])/)?.[1]?.replace(/[. ]/g, '') || '';
    if (invoice) break;
  }
  const key = nfeAccessKey([...barcodes, qr, ...qrValues, text]);
  const platform = marketplace(text, tracking);
  return {
    buyer, address, invoice: invoice || key.slice(25, 34), tracking, platform, qr, ocr: text,
    ...shippingFields(lines, address, key, platform),
    ...(platform === 'Mercado Livre' ? mercadoLivreFields(lines, barcodes, [qr, ...qrValues]) : {})
  };
}
