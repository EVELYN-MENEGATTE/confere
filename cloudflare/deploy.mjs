import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!/^[a-f0-9]{32}$/.test(account || '') || !token) {
  throw new Error('Configure a conta e o token de deploy no Cloudflare Builds.');
}

const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) throw new Error('Revisão do GitHub inválida.');
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/confere`;
const headers = { authorization: 'Bearer ' + token };

const current = await fetch(endpoint + '/settings', { headers, redirect: 'error' });
const settings = await current.json();
const bindings = settings.result?.bindings || [];
const username = bindings.find(item => item.name === 'CONFERE_USER' && item.type === 'plain_text')?.text;
if (!current.ok || !settings.success || !username ||
    !bindings.some(item => item.name === 'ORDERS' && item.type === 'durable_object_namespace') ||
    !bindings.some(item => item.name === 'CONFERE_PASSWORD' && item.type === 'secret_text')) {
  throw new Error('Deploy cancelado. O Worker precisa ter o banco e o login já configurados.');
}

const metadata = {
  main_module: 'worker.mjs',
  compatibility_date: '2026-12-12',
  keep_bindings: ['secret_text', 'durable_object_namespace'],
  bindings: [
    ...bindings.filter(item => item.type === 'plain_text' && item.name !== 'CONFERE_REVISION')
      .map(({ name, type, text }) => ({ name, type, text })),
    { name: 'CONFERE_REVISION', type: 'plain_text', text: revision },
  ],
  observability: {
    enabled: true,
    head_sampling_rate: 0.1,
    logs: { enabled: true, invocation_logs: false },
    traces: { enabled: true, head_sampling_rate: 0.01 },
  },
};
const form = new FormData();
form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
for (const name of ['worker.mjs', 'orders.mjs', 'supabase.mjs']) {
  const code = await readFile(new URL(name, import.meta.url));
  form.append(name, new Blob([code], { type: 'application/javascript+module' }), name);
}
const response = await fetch(endpoint, { method: 'PUT', headers, body: form, redirect: 'error' });
const result = await response.json();
if (!response.ok || !result.success) {
  throw new Error('Falha no deploy do Confere (HTTP ' + response.status + ', código ' +
    (result.errors?.[0]?.code ?? 'desconhecido') + ').');
}
console.log('Confere publicado na revisão ' + revision);
