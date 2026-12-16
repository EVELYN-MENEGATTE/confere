import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { stat, rm, mkdtemp, readdir, copyFile, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compressPhoto, compressVideo, scanBuyerName, scanLabel } from './media.mjs';
import { createAuth, sessionCookie } from './auth.mjs';
import { createAssetStore, mediaExtension, mediaMime } from './storage.mjs';

const web = fileURLToPath(new URL('../web', import.meta.url));
const renderPDF = fileURLToPath(new URL('./report.py', import.meta.url));
const run = promisify(execFile);
const demo = process.env.CONFERE_DEMO === '1';
const root = resolve(process.env.CONFERE_DATA || (demo ? 'data/demo' : 'data/private'));
const photos = resolve(process.env.CONFERE_MEDIA_DIR || join(root, 'media'));
const staging = join(root, 'temp');
for (const path of [root, staging]) mkdirSync(path, { recursive: true, mode: 0o700 });
if (demo) mkdirSync(photos, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(join(root, 'confere.sqlite'));
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA secure_delete = ON;
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE, buyer TEXT NOT NULL, address TEXT NOT NULL,
    invoice TEXT NOT NULL, tracking TEXT NOT NULL, qr TEXT NOT NULL, ocr TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    type TEXT NOT NULL, name TEXT NOT NULL, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS shipping_labels (
    order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
    photo_id TEXT UNIQUE,
    invoice_key TEXT NOT NULL DEFAULT '',
    printed_at TEXT NOT NULL DEFAULT '',
    order_ref TEXT NOT NULL DEFAULT '',
    postal_code TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
  INSERT OR IGNORE INTO settings VALUES ('number', 0), ('draft_number', 0);
`);
if (!db.prepare('PRAGMA table_info(shipping_labels)').all().some(column => column.name === 'platform')) {
  db.exec("ALTER TABLE shipping_labels ADD COLUMN platform TEXT NOT NULL DEFAULT ''");
}
const auth = createAuth(db, demo);
const storage = createAssetStore(db, photos);
const DAY = 86_400_000;
const RETENTION = 60 * DAY;
const expirationForNewOrder = (createdAt, autoDelete) => autoDelete === false ? null : createdAt + RETENTION;
const DRAFT_LIFETIME = DAY;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const nextNumber = db.prepare("UPDATE settings SET value=value+1 WHERE key=? RETURNING value");
const uploads = new Map();
const scanning = new Set();
const activeMedia = new Set();
function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
const orderById = db.prepare('SELECT * FROM orders WHERE id=? AND (expires_at IS NULL OR expires_at>?)');
const orderMedia = db.prepare('SELECT id, type, name, bytes FROM media WHERE order_id=? ORDER BY created_at, rowid');
const insertMedia = db.prepare('INSERT INTO media VALUES (?, ?, ?, ?, ?, ?)');
const createOrder = db.prepare('INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
const lookup = (id) => orderById.get(id, Date.now());
const shippingLimits = { invoice_key: 44, printed_at: 32, order_ref: 90, postal_code: 9, platform: 32 };
const shippingNames = Object.keys(shippingLimits);
const shippingByOrder = db.prepare('SELECT * FROM shipping_labels WHERE order_id=?');
const shippingFields = (input) => Object.fromEntries(shippingNames.map(name => [
  name, typeof input[name] === 'string' ? input[name].trim().slice(0, shippingLimits[name]) : ''
]));
const upsertShipping = db.prepare(`
  INSERT INTO shipping_labels (order_id, ${shippingNames.join(',')}) VALUES (?, ${shippingNames.map(() => '?').join(',')})
  ON CONFLICT(order_id) DO UPDATE SET ${shippingNames.map(name => name + '=excluded.' + name).join(',')}
`);
function saveShipping(id, input) {
  if (!shippingNames.some(name => Object.hasOwn(input, name))) return;
  const fields = shippingFields({ ...shippingByOrder.get(id), ...input });
  upsertShipping.run(id, ...shippingNames.map(name => fields[name]));
}
const view = (row) => {
  const label = shippingByOrder.get(row.id) || {};
  return { ...row, ...shippingFields(label), label_photo: label.photo_id || null, media: orderMedia.all(row.id) };
};
const mediaPath = storage.localPath;

if (demo && !db.prepare("SELECT 1 FROM settings WHERE key='demo_seeded'").get()) {
  const examples = [
    ['Mariana Costa', 'São Paulo, SP', '000481', 'BR284719635BR', 0, true],
    ['Rafael Oliveira', 'Curitiba, PR', '000480', 'BR284719621BR', 0, true],
    ['Camila Santos', 'Belo Horizonte, MG', '000479', 'BR284719608BR', 0, false],
    ['Lucas Almeida', 'Campinas, SP', '000478', 'BR284719592BR', 1, true],
    ['Juliana Ferreira', 'Rio de Janeiro, RJ', '000477', 'BR284719581BR', 2, false],
  ];
  for (const [index, [buyer, address, invoice, tracking, days, auto]] of examples.entries()) {
    const created = Date.now() - days * DAY - (index + 1) * 600_000;
    const id = randomUUID();
    createOrder.run(id, 481 - index, buyer, address, invoice, tracking, tracking, '', created, auto ? created + RETENTION : null);
    if (index === 0) {
      try {
        const sample = join(web, 'caixas.jpg');
        const details = await stat(sample);
        const mediaId = randomUUID();
        await copyFile(sample, mediaPath(mediaId, 'photo'));
        insertMedia.run(mediaId, id, 'photo', 'Caixas de exemplo', details.size, created);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  db.exec("UPDATE settings SET value=481 WHERE key='number'; INSERT INTO settings VALUES ('demo_seeded',1);");
}

async function removeOrder(id) {
  const files = transaction(() => {
    const items = orderMedia.all(id);
    const label = shippingByOrder.get(id);
    if (label?.photo_id) items.push({ id: label.photo_id, type: 'photo' });
    for (const item of items) storage.retire(item.id, item.type);
    db.prepare('DELETE FROM orders WHERE id=?').run(id);
    return items;
  });
  for (const item of files) await storage.removeLocal(item.id, item.type);
}

let sweeping = false;
async function purge() {
  if (sweeping) return;
  sweeping = true;
  try {
    for (const { id } of db.prepare('SELECT id FROM orders WHERE expires_at<=?').all(Date.now())) {
      await removeOrder(id).catch(error => console.error('Falha na expiração:', error.code || error.name));
    }
    await storage.purge().catch(error => console.error('Falha na limpeza do armazenamento:', error.code || error.name));
  } finally {
    sweeping = false;
  }
}
for (const entry of await readdir(staging)) await rm(join(staging, entry), { recursive: true, force: true });
for (const file of await readdir(photos).catch(() => [])) {
  if (file.startsWith('.tmp-') && uuid.test(file.slice(5))) {
    await rm(join(photos, file), { force: true }).catch(() => {});
    continue;
  }
  const id = file.replace(/\.(jpg|mp4)$/, '');
  if (!uuid.test(id) || id === file) continue;
  if (!db.prepare('SELECT 1 FROM media WHERE id=? UNION ALL SELECT 1 FROM shipping_labels WHERE photo_id=?').get(id, id)) {
    await rm(join(photos, file), { force: true }).catch(() => {});
  }
}
void purge();
setInterval(() => purge().catch(error => console.error('Falha na limpeza:', error.code || error.name)), 60_000).unref();
const syncMedia = () => storage.sync().catch(error => console.error('Falha na sincronização:', error.code || error.name));
void syncMedia();
setInterval(syncMedia, 60_000).unref();

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
async function readJSON(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 96_000) throw new RequestError(413, 'Dados do pedido grandes demais.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new RequestError(400, 'Dados inválidos.');
  }
}
function fields(input) {
  return Object.fromEntries(Object.entries({
    buyer: 300, address: 1800, invoice: 90, tracking: 300, qr: 8000, ocr: 18000
  }).map(([name, limit]) => [name, typeof input[name] === 'string' ? input[name].trim().slice(0, limit) : '']));
}
let work = 0;
async function withUpload(req, max, action) {
  if (work >= 3) {
    req.resume();
    throw new RequestError(503, 'Servidor ocupado. Tente novamente em instantes.');
  }
  if (Number(req.headers['content-length']) > max) {
    req.resume();
    throw new RequestError(413, 'Este arquivo excede o tamanho aceito pelo servidor.');
  }
  work += 1;
  let folder;
  try {
    folder = await mkdtemp(join(staging, 'upload-'));
    const input = join(folder, 'input');
    let bytes = 0;
    await pipeline(req.iterator({ destroyOnReturn: false }), new Transform({
      transform(chunk, encoding, done) {
        bytes += chunk.length;
        done(bytes > max ? new RequestError(413, 'Este arquivo excede o tamanho aceito pelo servidor.') : null, chunk);
      }
    }), createWriteStream(input, { mode: 0o600 }));
    return await action(input, folder);
  } finally {
    work -= 1;
    if (folder) await rm(folder, { recursive: true, force: true });
  }
}

async function fileResponse(req, res, path, mime, ranges = false) {
  const { size } = await stat(path);
  const headers = { 'content-type': mime, 'content-length': size, ...(ranges ? { 'accept-ranges': 'bytes' } : {}) };
  const match = ranges && req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  let options;
  if (ranges && req.headers.range) {
    const [, first, last] = match || [];
    const start = first ? Number(first) : Math.max(0, size - Number(last));
    const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
    if (!match || (!first && !last) || start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
      return;
    }
    options = { start, end };
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
    headers['content-length'] = end - start + 1;
  }
  res.writeHead(options ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(path, options), res);
}

async function mediaResponse(req, res, id, type) {
  const controller = new AbortController();
  const close = () => controller.abort();
  res.once('close', close);
  try {
    const response = await storage.fetchRemote(id, { type, method: req.method, range: req.headers.range, signal: controller.signal });
    if (!response) return await fileResponse(req, res, mediaPath(id, type), mediaMime(type), true);
    const headers = { 'content-type': mediaMime(type) };
    for (const header of ['content-length', 'content-range', 'accept-ranges']) {
      const value = response.headers.get(header);
      if (value !== null) headers[header] = value;
    }
    res.writeHead(response.status, headers);
    if (req.method === 'HEAD' || !response.body) return res.end();
    await pipeline(response.body, res);
  } finally {
    res.off('close', close);
  }
}

const reportTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: process.env.CONFERE_TIME_ZONE || 'America/Sao_Paulo',
});
let reports = 0;
async function orderReport(req, res, order) {
  if (reports >= 2) throw new RequestError(503, 'Aguarde a exportação atual e tente novamente.');
  reports++;
  let folder;
  try {
    folder = await mkdtemp(join(staging, 'pdf-'));
    const images = (order.label_photo ? [{ id: order.label_photo, title: 'Etiqueta' }] : [])
      .concat(order.media.filter(item => item.type === 'photo').map((item, index) =>
        ({ id: item.id, title: 'Foto ' + (index + 1) })));
    const photos = [];
    for (const [index, image] of images.entries()) {
      const file = 'photo-' + index + '.jpg';
      await writeFile(join(folder, file), await storage.readPhoto(image.id), { mode: 0o600 });
      photos.push({ file, title: image.title });
    }
    await writeFile(join(folder, 'report.json'), JSON.stringify({
      generated: reportTime.format(Date.now()),
      details: [
        ['Número do pedido', order.order_ref || '#' + order.number],
        ['Destinatário', order.buyer],
        ['Plataforma', order.platform],
        ['CEP', order.postal_code],
        ['Rastreio', order.tracking],
        ['Chave da NF-e', order.invoice_key],
        ['Conferência registrada em', reportTime.format(order.created_at)],
        ['Impressão no UpSeller', order.printed_at],
      ],
      photos,
    }), { mode: 0o600 });
    await run('python3', [renderPDF, folder], { timeout: 60_000 });
    res.setHeader('content-disposition', `attachment; filename="conferencia-${order.number}.pdf"`);
    await fileResponse(req, res, join(folder, 'conferencia.pdf'), 'application/pdf');
  } finally {
    reports--;
    if (folder) await rm(folder, { recursive: true, force: true });
  }
}

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/assets/photo.mjs', ['photo.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/vendor/exifr-7.1.3.mjs', ['vendor/exifr-7.1.3.mjs', 'text/javascript; charset=utf-8']],
  ['/caixas.jpg', ['caixas.jpg', 'image/jpeg']],
  ['/smoke-alarm-beep.mp3', ['smoke-alarm-beep.mp3', 'audio/mpeg']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
]);

const server = http.createServer(async (req, res) => {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    if (['GET', 'HEAD'].includes(req.method) && assets.has(path)) {
      const [file, mime] = assets.get(path);
      return await fileResponse(req, res, join(web, file), mime);
    }
    if (path === '/api/config' && req.method === 'GET') return json(res, 200, { demo, login: auth.mode });
    if (!path.startsWith('/api/')) throw new RequestError(404, 'Página não encontrada.');
    const ticket = auth.ticket(req);
    const webRequest = ['GET', 'HEAD'].includes(req.method) || req.headers['x-confere-web'] === '1';
    if (path === '/api/session' && req.method === 'DELETE' && webRequest) {
      auth.logout(ticket);
      res.setHeader('set-cookie', sessionCookie('', 0));
      return json(res, 200, {});
    }
    if (path === '/api/session' && req.method === 'POST' && webRequest) {
      const body = auth.mode === 'password' ? await readJSON(req) : {};
      const result = auth.login(req, body);
      if (result.rateLimited) throw new RequestError(429, 'Muitas tentativas. Tente novamente em 15 minutos.');
      if (!result.ticket) throw new RequestError(401, auth.mode === 'password' ? 'Usuário ou senha inválidos.' : 'Chave de acesso inválida.');
      auth.logout(ticket);
      res.setHeader('set-cookie', sessionCookie(result.ticket));
      return json(res, 200, {});
    }
    if (!demo && !auth.bearer(req) && !(webRequest && auth.valid(ticket))) {
      req.resume();
      return json(res, 401, { error: 'Entre para acessar os pedidos.' });
    }
    if (path === '/api/orders' && req.method === 'DELETE') {
      const { ids } = await readJSON(req);
      if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== 'string' || !uuid.test(id))) {
        throw new RequestError(400, 'Seleção de pedidos inválida.');
      }
      if (ids.some(id => scanning.has(id) || uploads.has(id))) throw new RequestError(409, 'Aguarde o envio das mídias.');
      const expire = db.prepare('UPDATE orders SET expires_at=? WHERE id=? AND number>0');
      const now = Date.now();
      transaction(() => { for (const id of new Set(ids)) expire.run(now, id); });
      void purge();
      return json(res, 200, { deleted: true });
    }
    if (path === '/api/orders' && req.method === 'GET') {
      return json(res, 200, db.prepare('SELECT * FROM orders WHERE number>0 AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC, number DESC').all(Date.now()).map(view));
    }
    if (path === '/api/orders' && req.method === 'POST') {
      const body = await readJSON(req);
      const { buyer, address, invoice, tracking, qr, ocr } = fields(body);
      if (!tracking) throw new RequestError(400, 'Informe o código de rastreio.');
      const id = randomUUID();
      const now = Date.now();
      transaction(() => {
        const { value } = nextNumber.get('number');
        createOrder.run(id, value, buyer, address, invoice, tracking, qr, ocr, now, expirationForNewOrder(now, body.autoDelete));
        saveShipping(id, body);
      });
      return json(res, 201, view(lookup(id)));
    }
    if (path === '/api/drafts' && req.method === 'POST') {
      const input = await readJSON(req);
      const id = typeof input.id === 'string' ? input.id : '';
      if (!uuid.test(id)) throw new RequestError(400, 'Identificador do rascunho inválido.');
      const existing = lookup(id);
      if (existing) return json(res, 200, view(existing));
      if (db.prepare('SELECT 1 FROM orders WHERE id=?').get(id)) throw new RequestError(410, 'O rascunho expirou.');
      const now = Date.now();
      transaction(() => {
        const { value } = nextNumber.get('draft_number');
        createOrder.run(id, -value, '', '', '', '', '', '', now, now + DRAFT_LIFETIME);
      });
      return json(res, 201, view(lookup(id)));
    }
    const draftMatch = path.match(/^\/api\/drafts\/([a-f0-9-]{36})(\/save)?$/);
    if (draftMatch) {
      const [, id, save] = draftMatch;
      const input = ['PATCH', 'POST'].includes(req.method) ? await readJSON(req) : {};
      const row = lookup(id);
      if (!row && req.method === 'DELETE' && !save) return json(res, 200, { deleted: true });
      if (!row) throw new RequestError(404, 'Rascunho não encontrado.');
      if (save && req.method === 'POST') {
        if (row.number > 0) return json(res, 200, view(row));
        if (scanning.has(id)) throw new RequestError(409, 'Aguarde a leitura da etiqueta.');
        if (uploads.get(id)) throw new RequestError(409, 'Aguarde o envio das mídias.');
        const { buyer, address, invoice, tracking, qr, ocr } = fields({ ...row, ...input });
        if (!tracking) throw new RequestError(400, 'Informe o código de rastreio.');
        const now = Date.now();
        transaction(() => {
          const { value } = nextNumber.get('number');
          db.prepare('UPDATE orders SET number=?, buyer=?, address=?, invoice=?, tracking=?, qr=?, ocr=?, created_at=?, expires_at=? WHERE id=?')
            .run(value, buyer, address, invoice, tracking, qr, ocr, now, expirationForNewOrder(now, input.autoDelete), id);
          saveShipping(id, input);
        });
        return json(res, 201, view(lookup(id)));
      }
      if (save) throw new RequestError(405, 'Operação indisponível.');
      if (req.method === 'GET') return json(res, 200, view(row));
      if (row.number > 0) throw new RequestError(409, 'Este pedido já foi salvo.');
      if (req.method === 'PATCH') {
        const { buyer, address, invoice, tracking, qr, ocr } = fields({ ...row, ...input });
        transaction(() => {
          db.prepare('UPDATE orders SET buyer=?, address=?, invoice=?, tracking=?, qr=?, ocr=?, expires_at=? WHERE id=?')
            .run(buyer, address, invoice, tracking, qr, ocr, Date.now() + DRAFT_LIFETIME, id);
          saveShipping(id, input);
        });
        return json(res, 200, view(lookup(id)));
      }
      if (req.method === 'DELETE') {
        db.prepare('UPDATE orders SET expires_at=? WHERE id=?').run(Date.now(), id);
        await removeOrder(id);
        return json(res, 200, { deleted: true });
      }
      throw new RequestError(405, 'Operação indisponível.');
    }
    if (path === '/api/scan' && req.method === 'POST') {
      const result = await withUpload(req, 30_000_000, async (input, folder) => {
        try {
          if (url.searchParams.get('field') === 'buyer') return { buyer: await scanBuyerName(input) };
          return await scanLabel(input, join(folder, 'label'));
        } catch {
          throw new RequestError(422, 'Não foi possível ler a imagem. Tente outra foto da etiqueta.');
        }
      });
      return json(res, 200, result);
    }
    const reportMatch = path.match(/^\/api\/orders\/([a-f0-9-]{36})\/report\.pdf$/);
    if (reportMatch && req.method === 'GET') {
      const row = lookup(reportMatch[1]);
      if (!row || row.number < 0) throw new RequestError(404, 'Pedido não encontrado.');
      return await orderReport(req, res, view(row));
    }
    const labelMatch = path.match(/^\/api\/orders\/([a-f0-9-]{36})\/label$/);
    if (labelMatch) {
      const id = labelMatch[1];
      if (!lookup(id)) throw new RequestError(404, 'Pedido não encontrado.');
      if (['GET', 'HEAD'].includes(req.method)) {
        const photo = shippingByOrder.get(id)?.photo_id;
        if (!photo) throw new RequestError(404, 'Foto da etiqueta não encontrada.');
        return await mediaResponse(req, res, photo, 'photo');
      }
      if (req.method === 'DELETE') {
        if (scanning.has(id)) throw new RequestError(409, 'Aguarde a leitura da etiqueta.');
        const photo = shippingByOrder.get(id)?.photo_id;
        const expected = url.searchParams.get('v');
        if (photo && expected && photo !== expected) throw new RequestError(409, 'A foto da etiqueta mudou. Reabra o pedido para conferir.');
        if (photo) {
          scanning.add(id);
          try {
            transaction(() => {
              storage.retire(photo, 'photo');
              db.prepare('UPDATE shipping_labels SET photo_id=NULL WHERE order_id=? AND photo_id=?').run(id, photo);
            });
            await storage.removeLocal(photo, 'photo');
          } finally { scanning.delete(id); }
        }
        return json(res, 200, { deleted: true });
      }
      if (req.method !== 'POST') throw new RequestError(405, 'Operação indisponível.');
      if (scanning.has(id)) throw new RequestError(409, 'Já existe uma leitura em andamento.');
      scanning.add(id);
      try {
        const result = await withUpload(req, 30_000_000, async (input, folder) => {
          const output = join(folder, 'label-photo.jpg');
          const [photo, reading] = await Promise.allSettled([
            compressPhoto(input, output), scanLabel(input, join(folder, 'label'))
          ]);
          if (photo.status !== 'fulfilled') throw new RequestError(422, 'Não foi possível salvar a foto da etiqueta. Tente outra imagem.');
          const order = lookup(id);
          if (!order) throw new RequestError(404, 'Pedido não encontrado.');
          const scan = reading.status === 'fulfilled' ? reading.value : {};
          const extracted = { ...shippingFields(scan), buyer: scan.buyer || '', tracking: scan.tracking || '' };
          const previous = shippingByOrder.get(id)?.photo_id;
          const photoId = randomUUID();
          const staged = await storage.put(output, photoId, 'photo');
          try {
            transaction(() => {
              if (!lookup(id)) throw new RequestError(404, 'Pedido não encontrado.');
              storage.link(staged);
              if (previous) storage.retire(previous, 'photo');
              db.prepare(`
                INSERT INTO shipping_labels (order_id, photo_id) VALUES (?, ?)
                ON CONFLICT(order_id) DO UPDATE SET photo_id=excluded.photo_id
              `).run(id, photoId);
              if (order.number < 0) {
                db.prepare('UPDATE orders SET expires_at=? WHERE id=?').run(Date.now() + DRAFT_LIFETIME, id);
                if (!previous && !order.buyer && !order.tracking) {
                  db.prepare('UPDATE orders SET buyer=?, tracking=? WHERE id=?').run(extracted.buyer, extracted.tracking, id);
                  saveShipping(id, extracted);
                }
              }
            });
          } catch (error) {
            await storage.abandon(staged);
            throw error;
          }
          storage.finish(staged);
          if (previous) await storage.removeLocal(previous, 'photo');
          return { ...extracted, label_photo: photoId, review: { buyerUnclear: scan.review?.buyerUnclear === true } };
        });
        return json(res, 201, result);
      } finally {
        scanning.delete(id);
      }
    }
    const match = path.match(/^\/api\/orders\/([a-f0-9-]{36})(?:\/media(?:\/([a-f0-9-]{36}))?)?$/);
    if (!match) throw new RequestError(404, 'Página não encontrada.');
    const [, id, mediaId] = match;
    const row = lookup(id);
    if (req.method === 'DELETE' && path === '/api/orders/' + id && (!row || row.number > 0)) {
      if (row) {
        if (scanning.has(id) || uploads.has(id)) throw new RequestError(409, 'Aguarde o envio das mídias.');
        db.prepare('UPDATE orders SET expires_at=? WHERE id=?').run(Date.now(), id);
        await removeOrder(id);
      }
      return json(res, 200, { deleted: true });
    }
    if (!row) throw new RequestError(404, 'Pedido não encontrado.');
    if (path.endsWith('/media') && req.method === 'POST') {
      const type = url.searchParams.get('type');
      if (type !== 'photo' && type !== 'video') throw new RequestError(400, 'Selecione foto ou vídeo.');
      const retryId = url.searchParams.get('upload_id');
      const attachment = retryId && uuid.test(retryId) ? retryId : randomUUID();
      const requestedDraft = url.searchParams.get('draft') === '1';
      const findUploaded = () => db.prepare('SELECT id, type, name, bytes FROM media WHERE id=? AND order_id=?').get(attachment, id);
      const uploaded = findUploaded();
      if (uploaded) {
        req.resume();
        return json(res, 200, uploaded);
      }
      if (requestedDraft && row.number > 0) throw new RequestError(409, 'Este pedido já foi salvo.');
      if (activeMedia.has(attachment)) throw new RequestError(409, 'O arquivo já está sendo enviado.');
      activeMedia.add(attachment);
      uploads.set(id, (uploads.get(id) || 0) + 1);
      try {
        const media = await withUpload(req, type === 'video' ? 2_000_000_000 : 40_000_000, async (input, folder) => {
          const output = join(folder, 'output' + mediaExtension(type));
          try {
            await (type === 'photo' ? compressPhoto : compressVideo)(input, output);
          } catch {
            throw new RequestError(422, 'Não foi possível comprimir este arquivo.');
          }
          const details = await stat(output);
          const current = lookup(id);
          if (!current) throw new RequestError(404, 'Pedido não encontrado.');
          const alreadyUploaded = findUploaded();
          if (alreadyUploaded) return alreadyUploaded;
          if (db.prepare('SELECT 1 FROM media WHERE id=?').get(attachment)) {
            throw new RequestError(409, 'Identificador de mídia já utilizado.');
          }
          if (current.number < 0) db.prepare('UPDATE orders SET expires_at=? WHERE id=?').run(Date.now() + DRAFT_LIFETIME, id);
          const item = {
            id: attachment, type,
            name: (url.searchParams.get('name') || (type === 'photo' ? 'Foto do produto' : 'Vídeo do produto')).slice(0, 180),
            bytes: details.size
          };
          const staged = await storage.put(output, attachment, type);
          try {
            transaction(() => {
              if (!lookup(id)) throw new RequestError(404, 'Pedido não encontrado.');
              insertMedia.run(item.id, id, type, item.name, item.bytes, Date.now());
              storage.link(staged);
            });
          } catch (error) {
            await storage.abandon(staged);
            throw error;
          }
          storage.finish(staged);
          return item;
        });
        return json(res, 201, media);
      } finally {
        activeMedia.delete(attachment);
        const remaining = uploads.get(id) - 1;
        if (remaining) uploads.set(id, remaining);
        else uploads.delete(id);
      }
    }
    if (mediaId && req.method === 'DELETE') {
      const media = db.prepare('SELECT * FROM media WHERE id=? AND order_id=?').get(mediaId, id);
      if (media) {
        transaction(() => {
          storage.retire(media.id, media.type);
          db.prepare('DELETE FROM media WHERE id=?').run(media.id);
        });
        await storage.removeLocal(media.id, media.type);
      }
      return json(res, 200, { deleted: true });
    }
    if (mediaId && ['GET', 'HEAD'].includes(req.method)) {
      const media = db.prepare('SELECT * FROM media WHERE id=? AND order_id=?').get(mediaId, id);
      if (!media) throw new RequestError(404, 'Anexo não encontrado.');
      return await mediaResponse(req, res, media.id, media.type);
    }
    if (path === `/api/orders/${id}` && req.method === 'PATCH') {
      const input = await readJSON(req);
      const current = lookup(id);
      if (!current || current.number < 0) throw new RequestError(404, 'Pedido não encontrado.');
      const { buyer, address, invoice, tracking, qr, ocr } = fields({ ...current, ...input });
      const expires = typeof input.autoDelete === 'boolean' ? (input.autoDelete ? current.created_at + RETENTION : null) : current.expires_at;
      if (expires !== null && expires <= Date.now()) {
        db.prepare('UPDATE orders SET expires_at=? WHERE id=?').run(expires, id);
        await removeOrder(id);
        return json(res, 200, { deleted: true });
      }
      if (!tracking) throw new RequestError(400, 'Informe o código de rastreio.');
      transaction(() => {
        db.prepare('UPDATE orders SET buyer=?, address=?, invoice=?, tracking=?, qr=?, ocr=?, expires_at=? WHERE id=?')
          .run(buyer, address, invoice, tracking, qr, ocr, expires, id);
        saveShipping(id, input);
      });
      return json(res, 200, view(lookup(id)));
    }
    if (path === `/api/orders/${id}` && req.method === 'GET' && row.number > 0) return json(res, 200, view(row));
    throw new RequestError(404, 'Página não encontrada.');
  } catch (error) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (!error.status && error.code !== 'ENOENT') console.error(error.code || error.name, error.message?.slice(0, 200));
    return json(res, error.status || (error.code === 'ENOENT' ? 404 : 500), {
      error: error.status ? error.message : 'Não foi possível concluir a operação.'
    });
  }
});
server.requestTimeout = 45 * 60_000;
server.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0', () => console.log('Confere pronto.'));
