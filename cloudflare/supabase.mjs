export const SUPABASE_FILE_LIMIT = 50_000_000;

export function supabaseStorage(env) {
  const url = env.SUPABASE_URL?.trim();
  const key = (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)?.trim();
  const bucket = env.SUPABASE_BUCKET?.trim() || 'confere-media';
  if (!url || !key) return null;
  const base = new URL(url);
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/$/.test(base.href) ||
      !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(bucket)) {
    throw Object.assign(new Error('Confira o URL do projeto e o nome do bucket Supabase.'), { status: 503 });
  }

  const auth = { apikey: key };
  if (key.split('.').length === 3) auth.authorization = 'Bearer ' + key;
  const request = (path, init = {}) => fetch(new URL('/storage/v1/' + path, base), {
    ...init, headers: { ...auth, ...init.headers }, redirect: 'manual',
  });
  const target = base.origin + '/' + bucket;

  async function ensurePrivateBucket() {
    const options = { signal: AbortSignal.timeout(20_000) };
    let response = await request('bucket/' + bucket, options);
    if (!response.ok) {
      const details = await response.json().catch(() => ({}));
      if (response.status !== 404 && String(details.statusCode) !== '404') throw new Error('Bucket Supabase indisponível.');
      const created = await request('bucket', {
        ...options, method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: bucket, name: bucket, public: false, file_size_limit: SUPABASE_FILE_LIMIT,
          allowed_mime_types: ['image/jpeg', 'video/mp4', 'video/webm', 'video/quicktime'],
        }),
      });
      await created.body?.cancel();
      response = await request('bucket/' + bucket, options);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Bucket Supabase indisponível.');
    }
    const info = await response.json();
    if (info.public !== false) throw new Error('O bucket Supabase precisa ser privado.');
  }

  return {
    target,
    async put(id, mime, bytes, stream) {
      await ensurePrivateBucket();
      const body = new FixedLengthStream(bytes);
      const transfer = stream.pipeTo(body.writable, { signal: AbortSignal.timeout(110_000) });
      const response = request('object/' + bucket + '/' + id, {
        method: 'POST', headers: { 'content-type': mime, 'cache-control': 'no-store' },
        body: body.readable, signal: AbortSignal.timeout(115_000),
      });
      const [uploaded, copied] = await Promise.allSettled([response, transfer]);
      if (uploaded.status !== 'fulfilled') throw new Error('Envio ao Supabase indisponível.');
      await uploaded.value.body?.cancel();
      if (!uploaded.value.ok || copied.status !== 'fulfilled') {
        throw new Error('O Supabase recusou o arquivo ou recebeu um envio incompleto.');
      }
    },
    read(id, method, range) {
      return request('object/authenticated/' + bucket + '/' + id, {
        method, headers: range ? { range } : {}, signal: AbortSignal.timeout(30_000),
      });
    },
    async remove(ids) {
      const response = await request('object/' + bucket, {
        method: 'DELETE', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prefixes: ids }), signal: AbortSignal.timeout(20_000),
      });
      await response.body?.cancel();
      return response.ok;
    },
  };
}
