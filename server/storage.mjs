import { randomUUID } from 'node:crypto';
import { createReadStream, renameSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const mediaMime = (type) => type === 'photo' ? 'image/jpeg' : 'video/mp4';
export const mediaExtension = (type) => type === 'photo' ? '.jpg' : '.mp4';
const storageError = (status, message) => Object.assign(new Error(message), { status });

export function createAssetStore(db, folder, env = process.env) {
  const url = env.SUPABASE_URL?.trim();
  const key = (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)?.trim();
  const bucket = env.SUPABASE_BUCKET?.trim() || 'confere-media';
  if (Boolean(url) !== Boolean(key)) throw new Error('Configure SUPABASE_URL e SUPABASE_SECRET_KEY juntos.');
  let base;
  if (url) {
    base = new URL(url);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if (!(base.protocol === 'https:' || (local && base.protocol === 'http:')) ||
        base.username || base.password || base.search || base.hash || base.pathname !== '/') {
      throw new Error('SUPABASE_URL deve ser a URL base HTTPS do projeto.');
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(bucket)) throw new Error('Nome do bucket Supabase inválido.');
  }

  db.exec(`CREATE TABLE IF NOT EXISTS remote_assets (
    object_key TEXT PRIMARY KEY, asset_id TEXT UNIQUE
  )`);
  const assetKey = db.prepare('SELECT object_key FROM remote_assets WHERE asset_id=?');
  const addPending = db.prepare('INSERT INTO remote_assets (object_key) VALUES (?)');
  const bind = db.prepare('UPDATE remote_assets SET asset_id=? WHERE object_key=?');
  const detach = db.prepare('UPDATE remote_assets SET asset_id=NULL WHERE asset_id=?');
  const forget = db.prepare('DELETE FROM remote_assets WHERE object_key=?');
  const pendingKeys = db.prepare('SELECT object_key FROM remote_assets WHERE asset_id IS NULL');
  const inFlight = new Set();
  const localPath = (id, type) => join(folder, id + mediaExtension(type));
  let ready;

  async function request(path, { method = 'GET', headers = {}, body, signal, timeout = 30_000 } = {}) {
    if (!base) throw storageError(503, 'O acesso ao Supabase precisa ser configurado.');
    const auth = { apikey: key };
    if (key.split('.').length === 3) auth.authorization = 'Bearer ' + key;
    try {
      const deadline = AbortSignal.timeout(timeout);
      return await fetch(new URL('/storage/v1/' + path, base), {
        method, headers: { ...auth, ...headers }, body, ...(body ? { duplex: 'half' } : {}),
        redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch {
      throw storageError(502, 'Não foi possível acessar o armazenamento Supabase.');
    }
  }

  async function privateBucket() {
    const bucketPath = 'bucket/' + bucket;
    let response = await request(bucketPath);
    if (response.status === 404) {
      await response.body?.cancel();
      const created = await request('bucket', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: bucket, name: bucket, public: false }),
      });
      await created.body?.cancel();
      response = await request(bucketPath);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw storageError(502, 'Confira o nome do bucket e a chave do Supabase.');
    }
    const info = await response.json();
    if (info.public !== false) throw storageError(502, 'O bucket do Confere deve ser privado.');
  }

  function ensureBucket() {
    ready ??= privateBucket().catch(error => {
      ready = undefined;
      throw error;
    });
    return ready;
  }

  async function deleteRemote(object) {
    const response = await request('object/' + bucket, {
      method: 'DELETE', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes: [object] }),
    });
    await response.body?.cancel();
    if (!response.ok) throw storageError(502, 'Não foi possível apagar o arquivo no Supabase.');
    forget.run(object);
  }

  return {
    localPath,
    async put(path, id, type) {
      if (!base) {
        renameSync(path, localPath(id, type));
        return { id, type };
      }
      await ensureBucket();
      const object = 'media/' + randomUUID() + mediaExtension(type);
      const { size } = await stat(path);
      addPending.run(object);
      inFlight.add(object);
      try {
        const response = await request('object/' + bucket + '/' + object, {
          method: 'POST', headers: { 'content-type': mediaMime(type), 'content-length': String(size) },
          body: createReadStream(path), timeout: 30 * 60_000,
        });
        await response.body?.cancel();
        if (!response.ok) throw storageError(502, 'O Supabase recusou o arquivo. Confira as permissões e o limite do bucket.');
        return { id, type, object };
      } catch (error) {
        inFlight.delete(object);
        throw error;
      }
    },
    link(staged) {
      if (staged.object) bind.run(staged.id, staged.object);
    },
    finish(staged) {
      if (staged.object) inFlight.delete(staged.object);
    },
    async abandon(staged) {
      this.finish(staged);
      if (!staged.object) await rm(localPath(staged.id, staged.type), { force: true });
    },
    retire(id) { return Boolean(detach.run(id).changes); },
    async remove(id, type) {
      const remote = assetKey.get(id);
      if (remote) await deleteRemote(remote.object_key);
      else await rm(localPath(id, type), { force: true });
    },
    async purge() {
      if (!base) return;
      for (const { object_key: object } of pendingKeys.all()) {
        if (!inFlight.has(object)) await deleteRemote(object);
      }
    },
    async fetchRemote(id, { method, range, signal, timeout = 45 * 60_000 } = {}) {
      const remote = assetKey.get(id);
      if (!remote) return null;
      const response = await request('object/' + bucket + '/' + remote.object_key, {
        method, headers: range ? { range } : {}, signal, timeout,
      });
      if (response.ok || response.status === 416) return response;
      await response.body?.cancel();
      if (response.status === 404) throw storageError(404, 'Arquivo não encontrado.');
      throw storageError(502, 'Não foi possível abrir o arquivo no Supabase.');
    },
    async readPhoto(id) {
      const remote = await this.fetchRemote(id, { timeout: 30_000 });
      return remote ? Buffer.from(await remote.arrayBuffer()) : readFile(localPath(id, 'photo'));
    },
  };
}
