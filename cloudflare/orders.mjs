import { SUPABASE_FILE_LIMIT, supabaseStorage } from './supabase.mjs';

const DAY = 86_400_000;
const RETENTION = 60 * DAY;
const SESSION = 8 * 3600_000;
const MAX_STORAGE = 850_000_000;
const CHUNK = 512 * 1024;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fieldLimits = { buyer: 200, tracking: 300, invoice_key: 44, printed_at: 32, order_ref: 90, postal_code: 9, platform: 32 };
const fileTypes = { 'image/jpeg': 'photo', 'video/mp4': 'video', 'video/webm': 'video', 'video/quicktime': 'video' };

export const privateHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
export const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { ...privateHeaders, ...headers } });
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const take = (value, size) => typeof value === 'string' ? value.trim().slice(0, size) : '';
const fields = (input) => Object.fromEntries(Object.entries(fieldLimits).map(([name, size]) => [name, take(input[name], size)]));
const expires = (now, selected) => selected === false ? null : now + RETENTION;

async function bodyJSON(request) {
  const reader = request.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder();
  let size = 0, text = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 24_000) {
      await reader.cancel();
      throw error('Dados do pedido muito longos.', 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    const data = JSON.parse(text + decoder.decode());
    if (data && !Array.isArray(data) && typeof data === 'object') return data;
  } catch { /* The request must contain a JSON object. */ }
  throw error('Dados do pedido inválidos.');
}

const digest = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
const hex = (bytes) => Array.from(bytes, item => item.toString(16).padStart(2, '0')).join('');
async function matches(expected, actual) {
  const [first, second] = await Promise.all([digest(expected), digest(actual)]);
  let difference = 0;
  for (let i = 0; i < first.length; i++) difference |= first[i] ^ second[i];
  return difference === 0;
}
const cookie = (value, seconds) => '__Host-confere=' + value + '; Max-Age=' + seconds + '; Path=/; Secure; HttpOnly; SameSite=Strict';

export class ConfereOrders {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY, number INTEGER UNIQUE, data TEXT NOT NULL,
        created_at INTEGER NOT NULL, expires_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS order_expiry ON orders(expires_at);
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, mime TEXT NOT NULL, name TEXT NOT NULL, bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0,
        retry_id TEXT
      );
      CREATE INDEX IF NOT EXISTS order_files ON files(order_id, ready, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS ready_retry ON files(order_id,retry_id) WHERE ready=1;
      CREATE UNIQUE INDEX IF NOT EXISTS ready_label ON files(order_id) WHERE kind='label' AND ready=1;
      CREATE TABLE IF NOT EXISTS parts (
        file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        position INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(file_id, position)
      );
      CREATE TABLE IF NOT EXISTS remote_files (
        id TEXT PRIMARY KEY, target TEXT NOT NULL, added_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS remote_targets ON remote_files(target, added_at);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rate (ip TEXT PRIMARY KEY, until INTEGER NOT NULL, attempts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      INSERT OR IGNORE INTO settings VALUES ('next_order', 0);
    `);
  }

  first(query, ...args) {
    return this.sql.exec(query, ...args).next().value;
  }

  purge(now) {
    this.sql.exec('DELETE FROM orders WHERE expires_at<=?', now);
    this.sql.exec('DELETE FROM files WHERE ready=0 AND created_at<=?', now - 3600_000);
    this.sql.exec('DELETE FROM sessions WHERE expires_at<=?', now);
    this.sql.exec('DELETE FROM rate WHERE until<=?', now);
  }

  async alarm() {
    await this.ctx.storage.setAlarm(Date.now() + 3600_000);
    this.purge(Date.now());
    const storage = supabaseStorage(this.env);
    if (!storage) return;
    const orphaned = this.sql.exec(`SELECT r.id FROM remote_files r LEFT JOIN files f ON f.id=r.id
      WHERE r.target=? AND r.added_at<=? AND f.id IS NULL LIMIT 100`, storage.target, Date.now() - 180_000).toArray();
    if (orphaned.length && await storage.remove(orphaned.map(item => item.id))) {
      this.ctx.storage.transactionSync(() => {
        for (const item of orphaned) this.sql.exec('DELETE FROM remote_files WHERE id=?', item.id);
      });
    }
  }

  async ensureAlarm() {
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + 3600_000);
  }

  lookup(id) {
    return this.first('SELECT * FROM orders WHERE id=? AND (expires_at IS NULL OR expires_at>?)', id, Date.now());
  }

  view(row, attachments = null) {
    const files = attachments ?? this.sql.exec(
      'SELECT id,kind,name,bytes FROM files WHERE order_id=? AND ready=1 ORDER BY created_at, id', row.id
    ).toArray();
    return {
      ...JSON.parse(row.data), id: row.id, number: row.number ?? -1, created_at: row.created_at, expires_at: row.expires_at,
      label_photo: files.find(item => item.kind === 'label')?.id || null,
      media: files.filter(item => item.kind !== 'label').map(({ id, kind, name, bytes }) => ({ id, type: kind, name, bytes })),
    };
  }

  async session(request) {
    const token = request.headers.get('cookie')?.match(/(?:^|;\s*)__Host-confere=([a-f0-9]{64})(?:;|$)/)?.[1];
    const key = token ? hex(await digest(token)) : '';
    if (request.method === 'DELETE') {
      if (key) this.sql.exec('DELETE FROM sessions WHERE token=?', key);
      return json({}, 200, { 'set-cookie': cookie('', 0) });
    }
    if (request.method !== 'POST') throw error('Operação indisponível.', 405);
    const now = Date.now();
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    const body = await bodyJSON(request);
    const attempt = this.first(`
      INSERT INTO rate VALUES (?, ?, 1) ON CONFLICT(ip) DO UPDATE SET
        attempts=CASE WHEN until<=? THEN 1 ELSE MIN(attempts+1, 9) END,
        until=CASE WHEN until<=? THEN excluded.until ELSE until END RETURNING attempts
    `, ip, now + 900_000, now, now);
    await this.ensureAlarm();
    if (attempt.attempts > 8) throw error('Muitas tentativas. Tente de novo em 15 minutos.', 429);
    const valid = await matches(this.env.CONFERE_PASSWORD, take(body.password, 256));
    if (!valid || take(body.username, 120) !== this.env.CONFERE_USER) throw error('Usuário ou senha inválidos.', 401);
    const value = hex(crypto.getRandomValues(new Uint8Array(32)));
    const session = hex(await digest(value));
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM rate WHERE ip=?', ip);
      if (key) this.sql.exec('DELETE FROM sessions WHERE token=?', key);
      this.sql.exec('INSERT INTO sessions VALUES (?,?)', session, now + SESSION);
    });
    return json({}, 200, { 'set-cookie': cookie(value, SESSION / 1000) });
  }

  async authorize(request) {
    const token = request.headers.get('cookie')?.match(/(?:^|;\s*)__Host-confere=([a-f0-9]{64})(?:;|$)/)?.[1];
    if (token && this.first('SELECT 1 FROM sessions WHERE token=? AND expires_at>?', hex(await digest(token)), Date.now())) return;
    throw error('Entre para acessar os pedidos.', 401);
  }

  async changeDraft(request, id, save) {
    const body = await bodyJSON(request);
    const row = this.lookup(id);
    if (!row) throw error('Rascunho não encontrado.', 404);
    if (row.number !== null) {
      if (save) return json(this.view(row));
      throw error('Este pedido já foi salvo.', 409);
    }
    const data = fields({ ...JSON.parse(row.data), ...body });
    const now = Date.now();
    if (!save) {
      this.sql.exec('UPDATE orders SET data=?, expires_at=? WHERE id=?', JSON.stringify(data), now + DAY, id);
      return json(this.view(this.lookup(id)));
    }
    if (!data.tracking) throw error('Informe o código de rastreio.');
    if (this.first('SELECT 1 FROM files WHERE order_id=? AND ready=0 LIMIT 1', id)) throw error('Aguarde o envio das mídias.', 409);
    this.ctx.storage.transactionSync(() => {
      const { value } = this.first("UPDATE settings SET value=value+1 WHERE key='next_order' RETURNING value");
      this.sql.exec('UPDATE orders SET data=?, number=?, created_at=?, expires_at=? WHERE id=?',
        JSON.stringify(data), value, now, expires(now, body.autoDelete), id);
    });
    return json(this.view(this.lookup(id)), 201);
  }

  async upload(request, url, row, label) {
    const kind = label ? 'label' : url.searchParams.get('type');
    const mime = request.headers.get('content-type')?.split(';')[0].toLowerCase();
    if (fileTypes[mime] !== (label ? 'photo' : kind) || !['photo', 'label', 'video'].includes(kind)) {
      throw error('Formato indisponível. Use JPEG, MP4, MOV ou WebM.', 415);
    }
    const bytes = Number(request.headers.get('x-confere-bytes') || request.headers.get('content-length'));
    const storage = supabaseStorage(this.env);
    const limit = kind === 'video' ? (storage ? SUPABASE_FILE_LIMIT : 90_000_000) : 12_000_000;
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > limit || !request.body) {
      throw error(kind === 'video' ? `O vídeo deve ter até ${limit / 1_000_000} MB. Envie em trechos menores.` : 'A foto deve ter até 12 MB.', 413);
    }
    if (url.searchParams.get('draft') === '1' && row.number !== null) throw error('Este pedido já foi salvo.', 409);
    const submitted = url.searchParams.get('upload_id') || '';
    const retry = !label && idPattern.test(submitted) ? submitted : null;
    const existing = retry && this.first('SELECT * FROM files WHERE order_id=? AND retry_id=? AND ready=1', row.id, retry);
    if (existing) return json({ id: existing.id, type: existing.kind, name: existing.name, bytes: existing.bytes });
    this.purge(Date.now());
    const { total } = this.first('SELECT COALESCE(SUM(bytes),0) total FROM files');
    if (total + bytes > MAX_STORAGE) throw error('O espaço gratuito de arquivos está cheio.', 507);
    const id = crypto.randomUUID();
    const name = take(url.searchParams.get('name'), 180) || (label ? 'Etiqueta' : kind === 'photo' ? 'Foto do produto' : 'Vídeo do produto');
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT INTO files VALUES (?,?,?,?,?,?,?,0,?)', id, row.id, kind, mime, name, bytes, Date.now(), retry);
      if (storage) this.sql.exec('INSERT INTO remote_files VALUES (?,?,?)', id, storage.target, Date.now());
    });
    await this.ensureAlarm();

    try {
      if (storage) {
        try { await storage.put(id, mime, bytes, request.body); }
        catch (cause) { console.error('confere storage', cause.message?.slice(0, 180)); throw error('Não foi possível enviar para o Supabase. Confira o acesso e o espaço do bucket.', 502); }
      } else await this.writeParts(id, bytes, request.body);
      let result = { id, type: kind, name, bytes };
      this.ctx.storage.transactionSync(() => {
        const order = this.lookup(row.id);
        if (!order) throw error('Pedido não encontrado.', 404);
        if (retry) {
          const duplicate = this.first('SELECT id,kind,name,bytes FROM files WHERE order_id=? AND retry_id=? AND ready=1', row.id, retry);
          if (duplicate) {
            this.sql.exec('DELETE FROM files WHERE id=?', id);
            result = { id: duplicate.id, type: duplicate.kind, name: duplicate.name, bytes: duplicate.bytes };
            return;
          }
        }
        if (label) this.sql.exec("DELETE FROM files WHERE order_id=? AND kind='label' AND ready=1", row.id);
        this.sql.exec('UPDATE files SET ready=1 WHERE id=?', id);
        if (order.number === null) this.sql.exec('UPDATE orders SET expires_at=? WHERE id=?', Date.now() + DAY, row.id);
      });
      return json(label ? { label_photo: id } : result, 201);
    } catch (exception) {
      this.sql.exec('DELETE FROM files WHERE id=?', id);
      throw exception;
    }
  }

  async writeParts(id, bytes, stream) {
    const reader = stream.getReader();
    let remaining = bytes;
    let position = 0, used = 0;
    const buffer = new Uint8Array(Math.min(CHUNK, bytes));
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value.byteLength > remaining) throw error('Tamanho do arquivo inválido.');
        remaining -= value.byteLength;
        let cursor = 0;
        while (cursor < value.byteLength) {
          const copy = Math.min(buffer.length - used, value.byteLength - cursor);
          buffer.set(value.subarray(cursor, cursor + copy), used);
          used += copy;
          cursor += copy;
          if (used === buffer.length) {
            this.sql.exec('INSERT INTO parts VALUES (?,?,?)', id, position++, buffer.buffer);
            used = 0;
          }
        }
      }
      if (remaining) throw error('Envio incompleto. Tente novamente.');
      if (used) this.sql.exec('INSERT INTO parts VALUES (?,?,?)', id, position, buffer.buffer.slice(0, used));
    } catch (exception) {
      await reader.cancel().catch(() => {});
      throw exception;
    }
  }

  async download(request, file) {
    const remote = this.first('SELECT target FROM remote_files WHERE id=?', file.id);
    if (remote) {
      const storage = supabaseStorage(this.env);
      if (storage?.target !== remote.target) throw error('O acesso ao projeto Supabase deste arquivo precisa ser configurado.', 503);
      const result = await storage.read(file.id, request.method, request.headers.get('range')).catch(() => null);
      if (!result || (!result.ok && result.status !== 416)) {
        await result?.body?.cancel();
        throw error(result?.status === 404 ? 'Anexo não encontrado.' : 'Não foi possível abrir este arquivo no Supabase.', result?.status === 404 ? 404 : 502);
      }
      const headers = new Headers({ ...privateHeaders, 'content-type': file.mime });
      for (const name of ['content-length', 'content-range', 'accept-ranges']) {
        if (result.headers.has(name)) headers.set(name, result.headers.get(name));
      }
      return new Response(request.method === 'HEAD' ? null : result.body, { status: result.status, headers });
    }
    let start = 0, end = file.bytes - 1;
    const range = request.headers.get('range');
    const headers = new Headers({ ...privateHeaders, 'content-type': file.mime, 'accept-ranges': 'bytes' });
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        if (match[1]) {
          start = Number(match[1]);
          if (match[2]) end = Math.min(end, Number(match[2]));
        } else if (match[2]) start = Math.max(0, file.bytes - Number(match[2]));
      }
      if (!match || (!match[1] && !match[2]) || start > end) {
        headers.set('content-range', 'bytes */' + file.bytes);
        return new Response(null, { status: 416, headers });
      }
      headers.set('content-range', `bytes ${start}-${end}/${file.bytes}`);
    }
    headers.set('content-length', String(end - start + 1));
    let offset = start;
    const body = request.method === 'HEAD' ? null : new ReadableStream({
      pull: (controller) => {
        try {
          const partStart = Math.floor(offset / CHUNK);
          const part = this.first('SELECT body FROM parts WHERE file_id=? AND position=?', file.id, partStart);
          if (!part) throw new Error('Anexo indisponível.');
          const from = offset % CHUNK;
          const bytes = new Uint8Array(part.body).subarray(from, from + end - offset + 1);
          if (!bytes.length) throw new Error('Anexo incompleto.');
          offset += bytes.length;
          controller.enqueue(bytes);
          if (offset > end) controller.close();
        } catch (exception) { controller.error(exception); }
      }
    });
    return new Response(body, { status: range ? 206 : 200, headers });
  }

  async fetch(request) {
    try {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method;
      if (!this.env.CONFERE_USER || !this.env.CONFERE_PASSWORD) throw error('O acesso ainda está sendo configurado.', 503);
      if (path === '/api/config' && method === 'GET') return json({ demo: false, login: 'password', browserProcessing: true });
      if (!['GET', 'HEAD'].includes(method) &&
          (request.headers.get('x-confere-web') !== '1' || (request.headers.has('origin') && request.headers.get('origin') !== url.origin))) {
        throw error('Origem inválida.', 403);
      }
      if (path === '/api/session') return await this.session(request);
      await this.authorize(request);
      const now = Date.now();
      if (path === '/api/orders' && method === 'DELETE') {
        const { ids } = await bodyJSON(request);
        if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(id => typeof id !== 'string' || !idPattern.test(id))) {
          throw error('Seleção de pedidos inválida.');
        }
        this.ctx.storage.transactionSync(() => {
          for (const id of new Set(ids)) this.sql.exec('DELETE FROM orders WHERE id=? AND number IS NOT NULL', id);
        });
        return json({ deleted: true });
      }
      if (path === '/api/orders' && method === 'GET') {
        const grouped = new Map();
        for (const item of this.sql.exec('SELECT id,order_id,kind,name,bytes FROM files WHERE ready=1 ORDER BY created_at,id')) {
          const list = grouped.get(item.order_id) || [];
          list.push(item);
          grouped.set(item.order_id, list);
        }
        const rows = this.sql.exec('SELECT * FROM orders WHERE number IS NOT NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY number DESC', now);
        return json(Array.from(rows, row => this.view(row, grouped.get(row.id) || [])));
      }
      if (path === '/api/drafts' && method === 'POST') {
        const { id } = await bodyJSON(request);
        if (typeof id !== 'string' || !idPattern.test(id)) throw error('Identificador do rascunho inválido.');
        const existing = this.lookup(id);
        if (existing) return json(this.view(existing));
        if (this.first('SELECT 1 FROM orders WHERE id=?', id)) throw error('O rascunho expirou.', 410);
        this.sql.exec('INSERT INTO orders VALUES (?,NULL,?,?,?)', id, JSON.stringify(fields({})), now, now + DAY);
        await this.ensureAlarm();
        return json(this.view(this.lookup(id)), 201);
      }
      const draft = path.match(/^\/api\/drafts\/([a-f0-9-]{36})(\/save)?$/);
      if (draft) {
        const [, id, save] = draft;
        if (save && method === 'POST' || !save && method === 'PATCH') return await this.changeDraft(request, id, Boolean(save));
        const row = this.lookup(id);
        if (!save && method === 'DELETE') {
          this.sql.exec('DELETE FROM orders WHERE id=? AND number IS NULL', id);
          return json({ deleted: true });
        }
        if (!save && method === 'GET' && row) return json(this.view(row));
        throw error('Rascunho não encontrado.', 404);
      }
      const order = path.match(/^\/api\/orders\/([a-f0-9-]{36})(?:\/(label|media)(?:\/([a-f0-9-]{36}))?)?$/);
      if (!order) throw error('Página não encontrada.', 404);
      const [, id, asset, fileId] = order;
      let row = this.lookup(id);
      if (!asset && method === 'DELETE' && (!row || row.number !== null)) {
        this.sql.exec('DELETE FROM orders WHERE id=? AND number IS NOT NULL', id);
        return json({ deleted: true });
      }
      if (!row) throw error('Pedido não encontrado.', 404);
      if (asset && !fileId && method === 'POST') return await this.upload(request, url, row, asset === 'label');
      if (asset) {
        const item = asset === 'label'
          ? this.first("SELECT * FROM files WHERE order_id=? AND kind='label' AND ready=1", id)
          : this.first("SELECT * FROM files WHERE order_id=? AND id=? AND kind!='label' AND ready=1", id, fileId ?? '');
        if (method === 'DELETE' && (asset === 'label' ? !fileId : fileId)) {
          const expected = url.searchParams.get('v');
          if (asset === 'label' && item && expected && item.id !== expected) {
            throw error('A foto da etiqueta mudou. Reabra o pedido para conferir.', 409);
          }
          if (item) this.sql.exec('DELETE FROM files WHERE id=?', item.id);
          return json({ deleted: true });
        }
        if (item && ['GET', 'HEAD'].includes(method)) return await this.download(request, item);
        throw error('Anexo não encontrado.', 404);
      }
      if (row.number !== null && method === 'PATCH') {
        const input = await bodyJSON(request);
        row = this.lookup(id);
        if (!row) throw error('Pedido não encontrado.', 404);
        const data = fields({ ...JSON.parse(row.data), ...input });
        const expiry = typeof input.autoDelete === 'boolean' ? expires(row.created_at, input.autoDelete) : row.expires_at;
        if (expiry !== null && expiry <= Date.now()) {
          this.sql.exec('DELETE FROM orders WHERE id=?', id);
          return json({ deleted: true });
        }
        if (!data.tracking) throw error('Informe o código de rastreio.');
        this.sql.exec('UPDATE orders SET data=?,expires_at=? WHERE id=?', JSON.stringify(data), expiry, id);
        return json(this.view(this.lookup(id)));
      }
      if (row.number !== null && method === 'GET') return json(this.view(row));
      throw error('Página não encontrada.', 404);
    } catch (exception) {
      if (!exception.status) console.error('confere api', exception.name, exception.message?.slice(0, 160));
      return json({ error: exception.status ? exception.message : 'Não foi possível concluir a operação.' }, exception.status || 500);
    }
  }
}
