import { randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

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
  );
  CREATE TABLE IF NOT EXISTS retired_local_assets (id TEXT PRIMARY KEY, type TEXT NOT NULL);
  `);
  const assetKey = db.prepare('SELECT object_key FROM remote_assets WHERE asset_id=?');
  const addPending = db.prepare('INSERT INTO remote_assets (object_key) VALUES (?)');
  const bind = db.prepare('UPDATE remote_assets SET asset_id=? WHERE object_key=?');
  const detach = db.prepare('UPDATE remote_assets SET asset_id=NULL WHERE asset_id=?');
  const forget = db.prepare('DELETE FROM remote_assets WHERE object_key=?');
  const pendingKeys = db.prepare('SELECT object_key FROM remote_assets WHERE asset_id IS NULL');
  const retireLocal = db.prepare('INSERT OR IGNORE INTO retired_local_assets VALUES (?,?)');
  const isRetired = db.prepare('SELECT 1 FROM retired_local_assets WHERE id=?');
  const pendingLocal = db.prepare('SELECT id,type FROM retired_local_assets');
  const forgetLocal = db.prepare('DELETE FROM retired_local_assets WHERE id=?');
  const linkedAsset = db.prepare('SELECT 1 FROM media WHERE id=? UNION ALL SELECT 1 FROM shipping_labels WHERE photo_id=?');
  const scanAssets = db.prepare(`
    SELECT id,type FROM (
      SELECT id,type FROM media UNION ALL
      SELECT photo_id AS id,'photo' AS type FROM shipping_labels WHERE photo_id IS NOT NULL
    ) WHERE id>? ORDER BY id LIMIT 32
  `);
  const inFlight = new Set();
  const localPath = (id, type) => join(folder, id + mediaExtension(type));
  let ready;
  let syncing = false;
  let cursor = '';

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
    return info;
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

  async function uploadRemote(path, type) {
    const bucketInfo = await ensureBucket();
    const { size } = await stat(path);
    if (bucketInfo.file_size_limit > 0 && size > bucketInfo.file_size_limit) {
      throw storageError(413, 'O arquivo ultrapassa o limite do bucket Supabase.');
    }
    const object = 'media/' + randomUUID() + mediaExtension(type);
    addPending.run(object);
    inFlight.add(object);
    try {
      const response = await request('object/' + bucket + '/' + object, {
        method: 'POST', headers: { 'content-type': mediaMime(type), 'content-length': String(size) },
        body: createReadStream(path), timeout: 30 * 60_000,
      });
      await response.body?.cancel();
      if (!response.ok) throw storageError(502, 'O Supabase recusou o arquivo. Confira as permissões e o limite do bucket.');
      return object;
    } catch (error) {
      inFlight.delete(object);
      throw error;
    }
  }

  async function writeLocal(id, type, write, canCommit = () => true) {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const target = localPath(id, type);
    const temporary = join(folder, '.tmp-' + randomUUID());
    try {
      await write(temporary);
      if (canCommit()) {
        await rename(temporary, target);
        if (!canCommit()) await rm(target, { force: true });
      }
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }

  async function remoteResponse(object, { method, range, signal, timeout = 45 * 60_000 } = {}) {
    const response = await request('object/' + bucket + '/' + object, {
      method, headers: range ? { range } : {}, signal, timeout,
    });
    if (response.ok || response.status === 416) return response;
    await response.body?.cancel();
    if (response.status === 404) throw storageError(404, 'Arquivo não encontrado.');
    throw storageError(502, 'Não foi possível abrir o arquivo no Supabase.');
  }

  async function syncAsset(id, type) {
    const active = () => !isRetired.get(id) && Boolean(linkedAsset.get(id, id));
    if (!active()) return;
    const remote = assetKey.get(id);
    let local = true;
    try { await access(localPath(id, type), constants.R_OK); } catch { local = false; }
    if (!active()) return;
    if (local && !remote) {
      const object = await uploadRemote(localPath(id, type), type);
      try { if (active()) bind.run(id, object); }
      finally { inFlight.delete(object); }
    } else if (!local && remote) {
      await writeLocal(id, type, async target => {
        const response = await remoteResponse(remote.object_key);
        if (!response.body) throw new Error('A cópia remota está vazia.');
        await pipeline(response.body, createWriteStream(target, { mode: 0o600, flags: 'wx' }));
      }, active);
    }
  }

  return {
    localPath,
    async put(path, id, type) {
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        try { await rename(path, localPath(id, type)); }
        catch (error) {
          if (error.code !== 'EXDEV') throw error;
          await writeLocal(id, type, target => copyFile(path, target));
        }
        return { id, type };
      } catch (localError) {
        if (!base) throw localError;
        try { return { id, type, object: await uploadRemote(path, type) }; }
        catch { throw storageError(507, 'Não foi possível guardar a mídia no computador nem no Supabase.'); }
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
    retire(id, type) {
      retireLocal.run(id, type);
      detach.run(id);
    },
    async removeLocal(id, type) {
      await rm(localPath(id, type), { force: true }).catch(() => {});
    },
    async purge() {
      for (const { id, type } of pendingLocal.all()) {
        try {
          await access(folder, constants.W_OK);
          await rm(localPath(id, type), { force: true });
          if (!linkedAsset.get(id, id)) forgetLocal.run(id);
        } catch { /* Retry when the local storage is available. */ }
      }
      if (!base) return;
      for (const { object_key: object } of pendingKeys.all()) {
        if (!inFlight.has(object)) await deleteRemote(object).catch(() => {});
      }
    },
    async sync() {
      if (!base || syncing) return;
      syncing = true;
      try {
        const assets = scanAssets.all(cursor);
        for (const { id, type } of assets) {
          await syncAsset(id, type).catch(() => {});
          cursor = id;
        }
        if (assets.length < 32) cursor = '';
      } finally { syncing = false; }
    },
    async fetchRemote(id, { type, ...options } = {}) {
      if (type) {
        try { await access(localPath(id, type), constants.R_OK); return null; } catch { /* Try the remote copy. */ }
      }
      const remote = assetKey.get(id);
      return remote ? remoteResponse(remote.object_key, options) : null;
    },
    async readPhoto(id) {
      try { return await readFile(localPath(id, 'photo')); }
      catch (localError) {
        const remote = await this.fetchRemote(id, { timeout: 30_000 });
        if (!remote) throw localError;
        return Buffer.from(await remote.arrayBuffer());
      }
    },
  };
}
