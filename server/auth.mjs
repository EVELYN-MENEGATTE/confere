import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const lifetime = 8 * 60 * 60 * 1000;
const attemptWindow = 15 * 60 * 1000;
const digest = (value) => createHash('sha256').update(value).digest();
const equal = (hash, value) => timingSafeEqual(hash, digest(typeof value === 'string' ? value : ''));
export const sessionCookie = (ticket, seconds = lifetime / 1000) =>
  `confere_session=${ticket}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`;

export function createAuth(db, demo, env = process.env) {
  const user = env.CONFERE_USER?.trim() || '';
  const password = env.CONFERE_PASSWORD || '';
  const apiKey = env.CONFERE_TOKEN || '';
  if (Boolean(user) !== Boolean(password)) {
    throw new Error('Configure CONFERE_USER e CONFERE_PASSWORD juntos.');
  }
  if (!demo && !user && apiKey.length < 24) {
    throw new Error('Configure usuário e senha ou CONFERE_TOKEN com pelo menos 24 caracteres.');
  }
  const passwordLogin = Boolean(user);
  const userHash = digest(user);
  const passwordHash = digest(password);
  const tokenHash = digest('Bearer ' + apiKey);
  const revision = scryptSync(JSON.stringify([password, apiKey]), 'Confere sessão ' + user, 32).toString('hex');

  db.exec(`CREATE TABLE IF NOT EXISTS web_sessions (
    token TEXT PRIMARY KEY, credential TEXT NOT NULL, expires_at INTEGER NOT NULL
  )`);
  const find = db.prepare('SELECT 1 FROM web_sessions WHERE token=? AND credential=? AND expires_at>?');
  const insert = db.prepare('INSERT INTO web_sessions VALUES (?, ?, ?)');
  const remove = db.prepare('DELETE FROM web_sessions WHERE token=?');
  const clean = db.prepare('DELETE FROM web_sessions WHERE expires_at<=? OR credential<>?');
  clean.run(Date.now(), revision);

  const attempts = new Map();
  const cleanup = setInterval(() => {
    const now = Date.now();
    clean.run(now, revision);
    for (const [address, info] of attempts) if (info.until <= now) attempts.delete(address);
  }, 60_000);
  cleanup.unref();

  return {
    mode: passwordLogin ? 'password' : 'key',
    bearer(req) { return apiKey.length >= 24 && equal(tokenHash, req.headers.authorization); },
    ticket(req) { return req.headers.cookie?.match(/(?:^|; )confere_session=([a-f0-9]{64})(?:;|$)/)?.[1] || ''; },
    valid(ticket) {
      return Boolean(ticket && find.get(digest(ticket).toString('hex'), revision, Date.now()));
    },
    logout(ticket) {
      if (ticket) remove.run(digest(ticket).toString('hex'));
    },
    login(req, body) {
      const address = req.socket.remoteAddress || 'local';
      const now = Date.now();
      const record = attempts.get(address);
      if (record?.until > now && record.count >= 12) return { rateLimited: true };
      const validUser = equal(userHash, body.username);
      const validPassword = equal(passwordHash, body.password);
      const valid = passwordLogin ? validUser && validPassword : this.bearer(req);
      if (!valid) {
        const info = record?.until > now ? record : { count: 0, until: now + attemptWindow };
        info.count++;
        attempts.set(address, info);
        return {};
      }
      attempts.delete(address);
      const ticket = randomBytes(32).toString('hex');
      insert.run(digest(ticket).toString('hex'), revision, now + lifetime);
      return { ticket };
    },
  };
}
