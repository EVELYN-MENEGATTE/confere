import { preparePhoto } from '/assets/photo.mjs';

const strokes = {
  box: '<path d="m3 7 9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  scan: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M5 12h14"/>',
  cloud: '<path d="M7 18h11a4 4 0 0 0 0-8h-1a5.5 5.5 0 0 0-10.6 1.4A3.3 3.3 0 0 0 7 18z"/>',
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm6 11v-7h6v7"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.2"/><path d="m3 17 5-4 4 3 4-5 5 5"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  filter: '<path d="M4 7h16M7 12h10m-7 5h4"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 5v2"/>',
  camera: '<path d="M3 8h4l2-3h6l2 3h4v12H3z"/><circle cx="12" cy="14" r="3.2"/>',
  flash: '<path d="m13 2-8 12h6l-1 8 9-12h-6z"/>',
  video: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/>',
  download: '<path d="M12 4v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  exit: '<path d="M10 4H4v16h6m-1-8h11m-4-4 4 4-4 4"/>'
};
const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${strokes[name] || ''}</svg>`;
const $ = (selector, root = document) => root.querySelector(selector);
function icons(root = document) {
  root.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); });
}
const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const date = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
const isToday = (stamp) => date.format(stamp) === date.format(Date.now());
const normalized = (value) => value.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const brNum = new Intl.NumberFormat('pt-BR');
const orderNumber = (order) => '#' + String(order.number).padStart(4, '0');
const sizeLabel = (size) => size >= 1_000_000 ? `${(size / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB` : `${brNum.format(Math.ceil(size / 1000))} KB`;
const labelFields = ['buyer', 'tracking', 'invoice_key', 'order_ref', 'postal_code', 'platform'];
const needsConfirmation = order => !order.tracking?.trim();
const capturedPhotos = new WeakSet();
const attachmentCount = (order) => order.media.length + Number(Boolean(order.label_photo));
const state = { view: 'overview', orderTab: 'ready', records: [], demo: false, passwordLogin: true, browserProcessing: false, locked: true, pending: 0 };
const sections = ['overview', 'orders', 'new', 'detail'];
const views = { overview: 'Visão geral', orders: 'Pedidos', new: 'Novo pedido', detail: 'Detalhes do pedido' };
const selectedOrders = new Set();
let visibleOrderIds = [], deletingOrders = false;

function say(node, text, error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
}
async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch('/api' + path, {
    method, cache: 'no-store', headers: { 'x-confere-web': '1', ...headers }, body
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== '/session') show('login');
    const error = new Error(data.error || 'O servidor não conseguiu concluir a operação.');
    error.status = response.status;
    throw error;
  }
  return data;
}
const send = (path, method, data) => api(path, { method, body: JSON.stringify(data), headers: { 'content-type': 'application/json' } });

function rowFor(order, index) {
  const row = element('tr');
  const person = element('div', 'person');
  const buyerName = order.buyer.trim() || 'Sem destinatário';
  const initials = buyerName.split(/\s+/).slice(0, 2).map(word => [...word][0]).join('').toUpperCase();
  const identity = element('div');
  const context = order.postal_code || 'Cadastro ' + orderNumber(order);
  const desktopContext = [order.platform, context].filter(Boolean).join(' · ');
  const mobileContext = [order.platform, order.order_ref || context].filter(Boolean).join(' · ');
  identity.append(element('strong', '', buyerName), element('small', 'desktop-order-context', desktopContext),
    element('small', 'mobile-order-context', mobileContext));
  person.append(element('span', 'avatar c' + index % 4, initials), identity);
  if (state.view === 'orders') {
    const checkbox = element('input', 'select-order');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('aria-label', 'Selecionar pedido ' + orderNumber(order));
    checkbox.dataset.orderId = order.id;
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedOrders.add(order.id);
      else selectedOrders.delete(order.id);
      renderOrderSelection();
    });
    person.prepend(checkbox);
  }
  const buyer = element('td');
  buyer.append(person);
  const timestamp = element('td', 'date-cell');
  timestamp.append(element('span', '', date.format(order.created_at)), element('small', '', time.format(order.created_at)));
  const tracking = element('td', 'code', order.tracking || '—');
  const reference = element('td', 'code order-reference', order.order_ref || '—');
  if (order.order_ref) reference.title = order.order_ref;
  const assets = element('td');
  const count = element('span', 'files');
  count.innerHTML = icon('image');
  count.append(String(attachmentCount(order)));
  count.setAttribute('aria-label', attachmentCount(order) + ' arquivos');
  assets.append(count);
  const buttonCell = element('td');
  const button = element('button', 'icon-button');
  button.type = 'button';
  button.dataset.order = order.id;
  button.setAttribute('aria-label', 'Abrir pedido ' + orderNumber(order));
  button.innerHTML = icon('chevron');
  buttonCell.append(button);
  row.append(buyer, reference, tracking, timestamp, assets, buttonCell);
  return row;
}
function renderList() {
  const { records } = state;
  const search = normalized($('#search').value.trim());
  const filter = $('#filter').value;
  const filtered = records.filter(order => {
    if (state.view === 'orders' && needsConfirmation(order) !== (state.orderTab === 'pending')) return false;
    const matches = normalized([order.buyer, order.tracking, order.invoice_key, order.order_ref, order.postal_code, order.platform, orderNumber(order)].join(' ')).includes(search);
    return matches && ({ today: isToday(order.created_at), expiring: Boolean(order.expires_at), attached: attachmentCount(order) > 0 }[filter] ?? true);
  });
  const recent = state.view === 'overview' && !search && filter === 'all';
  const visible = recent ? filtered.slice(0, 5) : filtered;
  const rows = $('#rows');
  const grouped = new Map();
  if (state.view === 'orders') {
    for (const order of visible) {
      const platform = order.platform || 'Sem plataforma';
      if (!grouped.has(platform)) grouped.set(platform, []);
      grouped.get(platform).push(order);
    }
  }
  rows.replaceChildren(...(grouped.size ? [...grouped].flatMap(([platform, orders]) => {
    const heading = element('tr', 'platform-row');
    const cell = element('th', '', platform);
    cell.colSpan = 6;
    heading.append(cell);
    return [heading, ...orders.map(rowFor)];
  }) : visible.map(rowFor)));
  $('#bulk-orders').hidden = state.view !== 'orders';
  $('#order-tabs').hidden = state.view !== 'orders';
  for (const button of document.querySelectorAll('[data-order-tab]')) {
    const active = button.dataset.orderTab === state.orderTab;
    button.setAttribute('aria-pressed', String(active));
    const count = records.filter(order => needsConfirmation(order) === (button.dataset.orderTab === 'pending')).length;
    button.textContent = (button.dataset.orderTab === 'pending' ? 'Pendentes' : 'Conferidos') + ` (${count})`;
  }
  visibleOrderIds = state.view === 'orders' ? visible.map(order => order.id) : [];
  const visibleIds = new Set(visibleOrderIds);
  for (const id of selectedOrders) if (!visibleIds.has(id)) selectedOrders.delete(id);
  renderOrderSelection();
  if (!visible.length) {
    const row = element('tr');
    const cell = element('td', 'empty', search || filter !== 'all' || (state.view === 'orders' && records.length) ? 'Nenhum pedido encontrado.' : 'Nenhum pedido registrado.');
    cell.colSpan = 6;
    row.append(cell);
    rows.append(row);
  }
  $('#total').textContent = brNum.format(records.length);
  $('#today-count').textContent = brNum.format(records.filter(order => isToday(order.created_at)).length);
  $('#media-count').textContent = brNum.format(records.reduce((total, order) => total + attachmentCount(order), 0));
  $('#table-count').textContent = visible.length === filtered.length ? `${visible.length} ${visible.length === 1 ? 'pedido' : 'pedidos'}` : `${visible.length} de ${filtered.length} pedidos`;
  $('#view-all').hidden = state.view !== 'overview';
}

function renderOrderSelection() {
  const all = $('#select-orders');
  all.checked = visibleOrderIds.length > 0 && selectedOrders.size === visibleOrderIds.length;
  all.indeterminate = selectedOrders.size > 0 && !all.checked;
  all.disabled = deletingOrders || !visibleOrderIds.length;
  const remove = $('#delete-orders');
  remove.disabled = deletingOrders || !selectedOrders.size;
  remove.textContent = selectedOrders.size ? `Excluir selecionados (${selectedOrders.size})` : 'Excluir selecionados';
  for (const input of document.querySelectorAll('#rows .select-order')) {
    input.checked = selectedOrders.has(input.dataset.orderId);
    input.disabled = deletingOrders;
  }
}
async function loadOrders() {
  state.records = await api('/orders');
  renderList();
}
function show(view) {
  state.view = view;
  state.locked = view === 'login';
  if (state.locked) {
    $('.shell').hidden = true;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    document.querySelectorAll('.order-form').forEach(releaseLabelPreview);
    state.records = [];
    $('#detail').replaceChildren();
    $('#new').replaceChildren();
    batchFlow = null;
    renderList();
    $('#login').hidden = false;
    $('#login-form').elements[state.passwordLogin ? 'username' : 'secret'].focus();
    return;
  }
  $('#login').hidden = true;
  sections.forEach(section => {
    $('#' + section).hidden = section !== view && !(view === 'overview' && section === 'orders');
  });
  document.querySelectorAll('.nav-link[data-view]').forEach(item => {
    const active = item.dataset.view === view;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  $('#crumb').textContent = views[view];
  $('#logout').hidden = state.demo;
  $('#order-title').textContent = view === 'orders' ? 'Todos os pedidos' : 'Pedidos recentes';
  if (['orders', 'overview'].includes(view)) renderList();
  $('.shell').hidden = false;
  window.scrollTo(0, 0);
}

function heading(title, description) {
  const wrap = element('div', 'page-heading');
  const back = element('button', 'text-button', '‹ Voltar aos pedidos');
  back.dataset.view = 'orders';
  wrap.append(back, element('h1', '', title), element('p', '', description));
  return wrap;
}
function payload(form) {
  const data = Object.fromEntries(new FormData(form));
  data.autoDelete = form.elements.autoDelete.checked;
  return data;
}

function releaseLabelPreview(form) {
  if (form.previewUrl) URL.revokeObjectURL(form.previewUrl);
  form.previewUrl = null;
  form.pendingLabel = null;
}

function updateCompleteness(form) {
  $('.buyer-closeup', form).hidden = Boolean(form.elements.buyer.value.trim());
  const status = $('.order-completeness', form);
  say(status, form.elements.tracking.value.trim() ? '' : 'Leia ou digite o código de rastreio para salvar.');
}

async function readBuyerCloseup(form, file) {
  const area = $('.buyer-closeup', form);
  const status = $('.message', area);
  const button = $('button', area);
  const input = form.elements.buyer;
  const before = input.value;
  button.disabled = true;
  say(status, 'Lendo o nome…');
  try {
    const buyer = state.browserProcessing
      ? await (await import('/assets/portable.mjs')).scanBuyerName(file)
      : (await api('/scan?field=buyer', { method: 'POST', body: file })).buyer;
    if (!form.isConnected || form.dataset.saving) return;
    if (!buyer) {
      say(status, 'Nome não identificado. Fotografe de novo ou digite o nome.', true);
      return;
    }
    if (input.value === before) {
      input.value = buyer;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      say(status, '');
    } else if (input.value !== buyer) {
      const review = $('.buyer-review', form);
      $('button', review).dataset.buyer = buyer;
      $('button', review).hidden = false;
      say($('.message', review), 'Nome lido na foto de perto: ' + buyer);
      review.hidden = false;
    }
  } catch {
    if (form.isConnected) say(status, 'Não foi possível ler a foto. Fotografe de novo ou digite o nome.', true);
  } finally { button.disabled = false; }
}

function showLabelPhoto(form, order) {
  const card = $('.label-photo', form);
  const local = form.previewUrl;
  card.hidden = !local && !order?.label_photo;
  const removal = $('.remove-label', card);
  const status = $('.label-photo-status', card);
  say(status, '');
  if (card.hidden) return;
  const path = order.label_photo ? '/orders/' + order.id + '/label?v=' + encodeURIComponent(order.label_photo) : '';
  const url = local || '/api' + path;
  $('.label-photo-caption', card).textContent = local ? 'Será enviada ao salvar a conferência' : 'Salva no servidor · Abrir foto';
  $('img', card).src = url;
  $('.label-photo-button', card).onclick = () => openAsset(order, { type: 'photo', name: 'Foto da etiqueta', url });
  removal.onclick = async () => {
    if (form.dataset.scanning) return say(status, 'Aguarde a leitura da etiqueta.', true);
    if (local) {
      releaseLabelPreview(form);
      showLabelPhoto(form, order);
      return;
    }
    if (!window.confirm('Excluir a foto da etiqueta deste pedido?')) return;
    removal.disabled = true;
    state.pending++;
    try {
      await api(path, { method: 'DELETE' });
      order.label_photo = null;
      $('img', card).removeAttribute('src');
      card.hidden = true;
    } catch (error) { say(status, error.message, true); }
    finally { state.pending--; removal.disabled = false; }
  };
}

async function saveLabelPhoto(form, order) {
  const file = form.pendingLabel;
  if (!file) return;
  const image = await preparePhoto(file, { label: true, captured: capturedPhotos.has(file) });
  const result = await api('/orders/' + order.id + '/label', {
    method: 'POST', body: image,
    headers: state.browserProcessing ? { 'x-confere-bytes': String(image.size) } : {},
  });
  order.label_photo = result.label_photo;
  if (form.pendingLabel === file) releaseLabelPreview(form);
  showLabelPhoto(form, order);
}

let scanAudio;
let scanSound;

function prepareScanSound() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return;
  try {
    scanAudio ??= new Audio();
    if (scanAudio.state !== 'running') scanAudio.resume().catch(() => {});
    scanSound ??= fetch('/smoke-alarm-beep.mp3')
      .then(response => {
        if (!response.ok) throw new Error('Som da etiqueta indisponível.');
        return response.arrayBuffer();
      })
      .then(bytes => scanAudio.decodeAudioData(bytes))
      .catch(() => {
        scanSound = null;
        return null;
      });
  } catch {
    // Audio support is optional for the scan workflow.
  }
}

async function playScanSound() {
  try {
    const buffer = await scanSound;
    if (!buffer || scanAudio.state !== 'running') return;
    const source = scanAudio.createBufferSource();
    const volume = scanAudio.createGain();
    source.buffer = buffer;
    volume.gain.value = .45;
    source.connect(volume).connect(scanAudio.destination);
    source.onended = () => {
      source.disconnect();
      volume.disconnect();
    };
    source.start();
  } catch {
    // The result is already visible even when audio playback is unavailable.
  }
}

async function readLabel(form, file, order, codes) {
  if (form.dataset.scanning) return;
  form.dataset.scanning = 'yes';
  releaseLabelPreview(form);
  form.pendingLabel = file;
  form.previewUrl = URL.createObjectURL(file);
  showLabelPhoto(form, order);
  const status = $('.scan-result', form);
  const before = payload(form);
  const previousScan = form.previousScan || {};
  const filled = {};
  say(status, 'Lendo a etiqueta…');

  function applyReading(data, onlyEmpty = false, partial = false) {
    for (const key of labelFields) {
      if (partial && !data[key]) continue;
      const field = form.elements[key];
      const original = before[key] || '';
      const unchanged = field.value === original && (!original.trim() || original === previousScan[key]);
      if (onlyEmpty ? data[key] && !field.value.trim() : unchanged) {
        field.value = data[key] || '';
        filled[key] = field.value;
      }
      if (key === 'tracking') field.classList.toggle('needs-review', !field.value.trim());
    }
    form.previousScan = filled;
    updateCompleteness(form);
  }

  const stillReviewing = () => form.isConnected && form.pendingLabel === file && !form.dataset.saving;
  try {
    let scan;
    if (state.browserProcessing) {
      const portable = await import('/assets/portable.mjs');
      scan = (detailed = false) => portable.scanLabel(file, codes, { detailed, stillReviewing });
      void portable.readLabelBarcode(file, codes).then(data => {
        if (!stillReviewing() || !data.tracking) return;
        applyReading(data, false, true);
        say(status, 'Código de barras lido. Conferindo os demais campos…');
      }).catch(() => {});
    } else {
      const image = file.size > 15_000_000 ? await preparePhoto(file, { label: true, stamp: false }) : file;
      scan = () => api('/scan', { method: 'POST', body: image });
    }
    const data = await scan();
    if (!stillReviewing()) return;
    applyReading(data);
    const buyer = form.elements.buyer;
    const buyerReview = $('.buyer-review', form);
    const useReadName = $('button', buyerReview);
    const differentName = Boolean(data.buyer && data.buyer !== buyer.value);
    const uncertainName = Boolean(data.review?.buyerUnclear && data.buyer === buyer.value);
    buyer.classList.toggle('needs-review', uncertainName);
    buyerReview.hidden = !differentName && !uncertainName;
    useReadName.hidden = !differentName;
    useReadName.dataset.buyer = differentName ? data.buyer : '';
    say($('.message', buyerReview), differentName
      ? `Nome lido na nova imagem: ${data.buyer}`
      : uncertainName ? 'Confira a grafia do nome na etiqueta.' : '');
    if (labelFields.some(key => data[key])) void playScanSound();
    if (!labelFields.some(key => !form.elements[key].value.trim())) {
      say(status, 'Leitura concluída. Confira os dados antes de salvar.');
      return;
    }
    say(status, 'Segunda leitura em andamento. Você já pode conferir os dados.');
    void scan(true).then(extra => {
      if (!stillReviewing()) return;
      applyReading(extra, true);
      say(status, needsConfirmation(payload(form))
        ? 'Rastreio não encontrado. Leia o código de barras ou digite o número para salvar.'
        : 'Leitura concluída. Confira os dados antes de salvar.');
    }).catch(() => {
      if (stillReviewing()) say(status, 'A segunda leitura falhou. Você pode preencher os dados manualmente.');
    });
  } catch {
    if (stillReviewing()) say(status, 'Não foi possível ler a etiqueta. Você pode preencher os dados manualmente.', true);
  } finally {
    delete form.dataset.scanning;
  }
}
function makeForm(order, saved, batch = null) {
  const form = $('#order-form').content.firstElementChild.cloneNode(true);
  if (order) {
    for (const key of labelFields) form.elements[key].value = order[key] || '';
    showLabelPhoto(form, order);
    if (!batch) {
      form.elements.autoDelete.checked = Boolean(order.expires_at);
      $('button[type="submit"]', form).lastChild.textContent = 'Salvar alterações';
    }
  }
  form.addEventListener('input', event => {
    if (event.target.value.trim()) event.target.classList.remove('needs-review');
    if (event.target === form.elements.buyer) $('.buyer-review', form).hidden = true;
    updateCompleteness(form);
  });
  $('.buyer-review button', form).addEventListener('click', event => {
    const buyer = event.currentTarget.dataset.buyer;
    if (!buyer) return;
    form.elements.buyer.value = buyer;
    form.previousScan = { ...form.previousScan, buyer };
    form.elements.buyer.dispatchEvent(new Event('input', { bubbles: true }));
  });
  form.captureLabel = batch ? batch.scan : (file, _fromCamera, codes) => readLabel(form, file, order, codes);
  const labelInput = $('.label-input', form);
  labelInput.addEventListener('click', prepareScanSound);
  labelInput.addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) form.captureLabel(file, false);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.dataset.scanning || form.dataset.saving || (batch && batch.step !== 3)) return;
    const tracking = form.elements.tracking;
    tracking.value = tracking.value.trim();
    if (!tracking.reportValidity()) return;
    if (batch) {
      await batch.save(payload(form), event.submitter?.value !== 'finish');
      return;
    }
    const button = $('button[type="submit"]', form);
    const status = $('.form-footer .message', form);
    button.disabled = true;
    form.dataset.saving = 'yes';
    say(status, 'Salvando…');
    try {
      if (order) await saveLabelPhoto(form, order);
      const data = await send(order ? '/orders/' + order.id : '/orders', order ? 'PATCH' : 'POST', payload(form));
      await saved(data);
    } catch (error) {
      say(status, error.message, true);
    } finally {
      delete form.dataset.saving;
      button.disabled = false;
    }
  });
  updateCompleteness(form);
  return form;
}
const draftKey = 'confere.batch.draft';
const draftRetentionKey = 'confere.batch.autoDelete';
let batchFlow;
let batchOpening = false;

function rememberDraft(id, autoDelete) {
  try {
    if (id) {
      sessionStorage.setItem(draftKey, id);
      if (typeof autoDelete === 'boolean') {
        sessionStorage.setItem(draftRetentionKey, autoDelete ? 'on' : 'off');
      }
    } else {
      sessionStorage.removeItem(draftKey);
      sessionStorage.removeItem(draftRetentionKey);
    }
  } catch { /* The server still expires abandoned drafts. */ }
}

async function newOrder(launchCamera = false) {
  if (batchFlow) return show('new');
  if (batchOpening) return;
  batchOpening = true;
  let draft;
  try {
    const id = sessionStorage.getItem(draftKey);
    if (id) draft = await api('/drafts/' + id);
    if (draft?.number > 0) draft = null;
    if (!draft) rememberDraft(null);
  } catch (error) {
    if (error.status === 404 || error.status === 410) rememberDraft(null);
    else if (error.status === 401) return;
    else {
      const warning = element('p', 'message error', 'Não foi possível recuperar o pedido em andamento.');
      warning.setAttribute('role', 'status');
      const retry = element('button', 'button primary', 'Tentar novamente');
      retry.addEventListener('click', () => newOrder(launchCamera));
      $('#new').replaceChildren(heading('Cadastro em lote', ''), warning, retry);
      show('new');
      return;
    }
  } finally {
    batchOpening = false;
  }
  beginBatch(0, draft);
  if (launchCamera && !draft) startLabelCamera();
}

function startLabelCamera() {
  const form = $('#new .order-form');
  openCamera('label', (file, codes) => form.captureLabel(file, true, codes));
}

function beginBatch(count = 0, recovered = null, labelCamera = false) {
  const area = $('#new');
  const shell = $('#batch-flow').content.firstElementChild.cloneNode(true);
  const notice = $('.batch-notice', shell);
  $('.batch-count', shell).textContent = count ? `${count} ${count === 1 ? 'pedido salvo' : 'pedidos salvos'} neste lote` : 'Fotografe, envie as mídias e confirme o pedido.';
  const draftId = recovered?.id || crypto.randomUUID();
  let draft = recovered;
  let files;
  let sourceWasCamera = labelCamera;
  let busy = false;
  let scanning = false;
  let uploading = false;
  const batch = {
    step: recovered ? 2 : 1,
    scan: (file, fromCamera, codes) => start(file, fromCamera, 2, codes),
    save,
  };
  const form = makeForm(recovered, null, batch);
  const autoDelete = form.elements.autoDelete;
  try {
    if (recovered) autoDelete.checked = sessionStorage.getItem(draftRetentionKey) !== 'off';
  } catch { /* The form still submits the selected retention. */ }
  autoDelete.addEventListener('change', () => rememberDraft(draftId, autoDelete.checked));
  const scanCard = $('.scan-card', form);
  const scanStatus = $('.scan-result', form);
  const saveFooter = $('.form-footer', form);
  const nextSave = $('button[type="submit"]', form);
  nextSave.value = 'next';
  nextSave.replaceChildren(element('span', '', 'Salvar e próxima'));
  nextSave.insertAdjacentHTML('beforeend', icon('arrow'));
  const finish = element('button', 'button outline', 'Salvar e encerrar');
  finish.type = 'submit';
  finish.value = 'finish';
  nextSave.after(finish);
  const skip = element('button', 'text-button', 'Continuar sem foto');
  skip.type = 'button';
  skip.addEventListener('click', () => start());
  $('.actions', scanCard).append(skip);
  const steps = [...shell.querySelectorAll('[data-step]')];
  for (const button of steps) {
    button.addEventListener('click', () => {
      const step = Number(button.dataset.step);
      if (draft || step === 1) go(step);
      else void start(null, false, step);
    });
  }
  const mediaStep = element('div', 'batch-media');
  const mediaFooter = element('div', 'batch-footer');
  const retake = element('button', 'text-button', 'Rever etiqueta');
  const review = element('button', 'button primary', 'Conferir pedido');
  retake.type = review.type = 'button';
  retake.addEventListener('click', () => go(1));
  review.addEventListener('click', () => go(3));
  review.insertAdjacentHTML('beforeend', icon('arrow'));
  mediaFooter.append(retake, review);
  mediaStep.append(mediaFooter);
  scanCard.after(mediaStep);
  const sendMore = element('button', 'text-button', 'Voltar às mídias');
  sendMore.type = 'button';
  sendMore.addEventListener('click', () => go(2));
  const mediaSummary = element('p', 'message batch-media-summary');
  saveFooter.before(mediaSummary, sendMore);
  scanCard.after(scanStatus);

  function applyDraft(data) {
    draft = data;
    files = attachments(draft, '', {
      draft: true,
      progress(pending) { uploading = pending; render(); }
    });
    mediaStep.prepend(files);
  }

  function render() {
    const step = batch.step;
    $('.batch-exit', shell).disabled = busy || scanning || uploading;
    steps.forEach((button, i) => {
      button.disabled = busy || scanning;
      button.classList.toggle('done', i + 1 < step);
      if (i + 1 === step) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    });
    scanCard.hidden = step !== 1;
    mediaStep.hidden = step !== 2;
    for (const part of [$('.order-fields', form), $('.form-retention', form), $('.order-completeness', form), saveFooter, sendMore, mediaSummary]) {
      part.hidden = step !== 3;
    }
    skip.textContent = draft ? 'Continuar para mídias' : 'Continuar sem foto';
    skip.disabled = busy || scanning;
    $('button[data-camera="label"]', scanCard).disabled = busy || scanning;
    review.disabled = !draft || scanning || uploading;
    retake.disabled = scanning || uploading;
    nextSave.disabled = finish.disabled = busy || uploading || scanning;
    if (step === 3) {
      const n = draft?.media.length || 0;
      say(mediaSummary, n === 1 ? '1 arquivo enviado neste pedido.' : `${n} arquivos enviados neste pedido.`);
    }
  }

  function go(step) {
    batch.step = step;
    render();
    const h2 = step === 1 ? $('h2', scanCard) : step === 2 ? $('h2', mediaStep) : $('h2', $('.order-fields', form));
    if (h2) {
      h2.tabIndex = -1;
      h2.focus({ preventScroll: true });
    }
    window.scrollTo(0, 0);
  }

  async function start(file, fromCamera = false, step = 2, codes) {
    if (busy || scanning) return;
    if (file && state.browserProcessing) {
      void import('/assets/portable.mjs').then(portable => portable.readLabelBarcode(file, codes)).catch(() => {});
    }
    busy = true;
    state.pending += 1;
    render();
    try {
      if (!draft) {
        say(notice, 'Abrindo pedido…');
        const data = await send('/drafts', 'POST', { id: draftId });
        applyDraft(data);
        rememberDraft(draftId);
      }
      if (file) sourceWasCamera = fromCamera;
      scanning = Boolean(file);
      busy = false;
      say(notice, '');
      go(step);
      if (file) {
        await readLabel(form, file, draft, codes);
      }
    } catch (error) {
      say(notice, error.message, true);
    } finally {
      scanning = false;
      busy = false;
      state.pending -= 1;
      render();
    }
  }

  async function save(fields, next) {
    if (busy || scanning || uploading || batch.step !== 3) return;
    busy = true;
    form.dataset.saving = 'yes';
    state.pending += 1;
    render();
    const status = $('.form-footer .message', form);
    say(status, 'Salvando pedido…');
    try {
      await saveLabelPhoto(form, draft);
      const order = await send('/drafts/' + draftId + '/save', 'POST', fields);
      rememberDraft(null);
      state.records = [order, ...state.records.filter(item => item.id !== order.id)];
      if (next) {
        beginBatch(count + 1, null, sourceWasCamera);
        if (sourceWasCamera) startLabelCamera();
      } else {
        batchFlow = null;
        area.replaceChildren();
        state.orderTab = needsConfirmation(order) ? 'pending' : 'ready';
        show('orders');
      }
    } catch (error) {
      say(status, error.message, true);
    } finally {
      delete form.dataset.saving;
      busy = false;
      state.pending -= 1;
      if (batchFlow === batch) render();
    }
  }

  $('.batch-exit', shell).addEventListener('click', async () => {
    if (busy || scanning || uploading) return;
    if (draft && !window.confirm('Descartar o pedido em andamento e suas mídias? Os pedidos salvos serão mantidos.')) return;
    busy = true;
    render();
    try {
      if (draft) await api('/drafts/' + draftId, { method: 'DELETE' });
      releaseLabelPreview(form);
      rememberDraft(null);
      batchFlow = null;
      area.replaceChildren();
      show('orders');
    } catch (error) {
      say(notice, error.message, true);
      busy = false;
      render();
    }
  });
  batchFlow = batch;
  if (recovered) applyDraft(recovered);
  shell.append(form);
  area.replaceChildren(shell);
  icons(area);
  render();
  show('new');
}

function openAsset(order, media) {
  const dialog = $('#viewer');
  $('h2', dialog).textContent = media.name;
  const display = element(media.type === 'photo' ? 'img' : 'video');
  display.src = media.url || '/api/orders/' + order.id + '/media/' + media.id;
  if (media.type === 'video') {
    display.controls = true;
    display.playsInline = true;
  } else display.alt = media.name;
  const status = element('p', 'message');
  display.addEventListener('error', () => say(status, 'Não foi possível abrir o arquivo.', true));
  $('.dialog-body', dialog).replaceChildren(display, status);
  dialog.showModal();
}
function renderAssets(order, area, remove) {
  const gallery = $('.gallery', area);
  gallery.replaceChildren(...order.media.map(media => {
    const tile = element('div', 'asset-tile');
    const button = element('button', 'asset');
    button.type = 'button';
    const preview = element('span', 'asset-preview');
    if (media.type === 'photo') {
      const image = element('img');
      image.loading = 'lazy';
      image.alt = '';
      image.src = '/api/orders/' + order.id + '/media/' + media.id;
      preview.append(image);
    } else preview.innerHTML = icon('video');
    button.append(preview, element('strong', '', media.name), element('small', '', sizeLabel(media.bytes)));
    button.addEventListener('click', () => openAsset(order, media));
    tile.append(button);
    if (remove) {
      const control = element('button', 'icon-button remove-asset');
      control.type = 'button';
      control.setAttribute('aria-label', 'Excluir ' + media.name);
      control.title = 'Excluir arquivo';
      control.innerHTML = icon('x');
      control.addEventListener('click', async () => { control.disabled = true; await remove(media); control.disabled = false; });
      tile.append(control);
    }
    return tile;
  }));
}
const fileType = (file) => file.type.startsWith('video/') || /\.(mov|mp4|webm|m4v|avi|mkv)$/i.test(file.name) ? 'video' : 'photo';

function attachments(order, notice, options = {}) {
  const area = $('#attachments').content.firstElementChild.cloneNode(true);
  const status = $('.upload-status', area);
  if (notice) say(status, notice);
  const queue = [];
  let active = false;
  let removals = 0;
  const progress = () => options.progress?.(active || queue.length > 0 || removals > 0);
  const remove = async (media) => {
    if (!options.draft && !window.confirm(`Excluir o arquivo “${media.name}” deste pedido?`)) return;
    removals += 1;
    state.pending += 1;
    progress();
    try {
      await api(`/orders/${order.id}/media/${media.id}`, { method: 'DELETE' });
      order.media = order.media.filter(item => item.id !== media.id);
      renderAssets(order, area, remove);
      if (!active) say(status, 'Arquivo removido.');
    } catch (error) {
      if (!active) say(status, error.message, true);
    } finally {
      removals -= 1;
      state.pending -= 1;
      progress();
    }
  };
  const retry = element('button', 'button outline', 'Reenviar arquivos');
  retry.type = 'button';
  retry.hidden = true;
  status.after(retry);

  async function upload() {
    if (active) return;
    active = true;
    progress();
    state.pending += 1;
    retry.hidden = true;
    try {
      while (queue.length) {
        const { file, type, id } = queue[0];
        say(status, `Enviando e comprimindo ${file.name || (type === 'photo' ? 'foto' : 'vídeo')}…`);
        const portable = state.browserProcessing ? await import('/assets/portable.mjs') : null;
        const body = type === 'photo' ? await preparePhoto(file, { captured: capturedPhotos.has(file) }) : portable ? await portable.prepareVideo(file) : file;
        const query = new URLSearchParams({ type, upload_id: id, name: file.name || (type === 'photo' ? 'Foto do produto' : 'Vídeo do produto') });
        if (options.draft) query.set('draft', '1');
        const headers = portable ? { 'x-confere-bytes': String(body.size) } : {};
        const media = await api(`/orders/${order.id}/media?${query}`, { method: 'POST', body, headers });
        order.media.push(media);
        queue.shift();
        renderAssets(order, area, remove);
      }
      say(status, 'Arquivos salvos no servidor.');
    } catch (error) {
      say(status, error.message, true);
      retry.hidden = false;
    } finally {
      active = false;
      state.pending -= 1;
      progress();
    }
  }
  const discard = element('button', 'text-button', 'Remover da fila');
  discard.type = 'button';
  discard.hidden = true;
  retry.after(discard);
  const syncRetry = () => { discard.hidden = retry.hidden; };
  new MutationObserver(syncRetry).observe(retry, { attributes: true, attributeFilter: ['hidden'] });
  discard.addEventListener('click', () => {
    queue.shift();
    if (queue.length) upload();
    else {
      retry.hidden = true;
      say(status, 'Fila de envio vazia.');
      progress();
    }
  });
  retry.addEventListener('click', upload);
  area.enqueue = (file, type) => { queue.push({ file, type, id: crypto.randomUUID() }); upload(); };
  $('.media-input', area).addEventListener('change', event => {
    for (const file of event.target.files) queue.push({ file, type: fileType(file), id: crypto.randomUUID() });
    event.target.value = '';
    if (queue.length) upload();
  });
  renderAssets(order, area, remove);
  return area;
}
function detailHeading(order, removeOrder) {
  const stamp = `Registrado em ${date.format(order.created_at)} às ${time.format(order.created_at)}`;
  const expiration = order.expires_at ? ' · Exclusão em ' + date.format(order.expires_at) : '';
  const title = heading(`Pedido ${order.order_ref || orderNumber(order)} · ${order.buyer || 'Sem destinatário'}`, stamp + expiration);
  const download = element(state.browserProcessing ? 'button' : 'a', 'button outline export-pdf', 'Baixar PDF');
  if (state.browserProcessing) {
    const status = element('span', 'message');
    status.setAttribute('role', 'status');
    download.type = 'button';
    download.addEventListener('click', async () => {
      download.disabled = true;
      say(status, 'Preparando PDF…');
      try {
        const { downloadPDF } = await import('/assets/portable.mjs');
        await downloadPDF(order);
        say(status, 'PDF gerado.');
      } catch (error) { say(status, error.message, true); }
      finally { download.disabled = false; }
    });
    title.append(status);
  } else {
    download.href = '/api/orders/' + order.id + '/report.pdf';
    download.setAttribute('download', '');
  }
  download.insertAdjacentHTML('afterbegin', icon('download'));
  const remove = element('button', 'button outline danger', 'Excluir pedido');
  remove.type = 'button';
  remove.addEventListener('click', () => removeOrder(remove));
  const controls = element('div', 'actions detail-actions');
  controls.append(download, remove);
  title.append(controls);
  return title;
}

function detail(order, notice) {
  const area = $('#detail');
  area.querySelectorAll('.order-form').forEach(releaseLabelPreview);
  const files = attachments(order, notice);
  const form = makeForm(order, async (data) => {
    if (data.deleted) {
      state.records = state.records.filter(current => current.id !== order.id);
      show('orders');
      return;
    }
    Object.assign(order, data, { media: order.media });
    state.orderTab = needsConfirmation(order) ? 'pending' : 'ready';
    area.firstElementChild.replaceWith(detailHeading(order, removeOrder));
    say($('.form-footer .message', form), 'Alterações salvas.');
  });
  async function removeOrder(control) {
    const status = $('.form-footer .message', form);
    if (state.pending || form.dataset.scanning) return say(status, 'Aguarde o processamento das mídias.', true);
    if (!window.confirm('Excluir este pedido e todas as fotos e vídeos dele?')) return;
    control.disabled = true;
    state.pending++;
    try {
      await api('/orders/' + order.id, { method: 'DELETE' });
      state.records = state.records.filter(current => current.id !== order.id);
      releaseLabelPreview(form);
      area.replaceChildren();
      show('orders');
    } catch (error) { say(status, error.message, true); }
    finally { state.pending--; control.disabled = false; }
  }
  area.replaceChildren(detailHeading(order, removeOrder), form, files);
  icons(area);
  show('detail');
}

const camera = $('#camera');
const preview = $('video', camera);
const capture = $('#capture');
const flash = $('#camera-flash');
const automaticCapture = $('#auto-capture');
let cameraStream, recorder, captureType, onCaptured, scanTimer, detectedCodes;
function resetFlash(track) {
  const torch = track?.getCapabilities?.().torch;
  const supported = torch === true || (Array.isArray(torch) && torch.includes(true));
  flash.disabled = !supported;
  flash.setAttribute('aria-pressed', 'false');
  flash.title = supported ? 'Ligar ou desligar o flash' : 'Flash indisponível nesta câmera';
}

flash.addEventListener('click', async () => {
  const stream = cameraStream;
  const track = stream?.getVideoTracks()[0];
  if (!track || flash.disabled) return;
  const enabled = flash.getAttribute('aria-pressed') !== 'true';
  flash.disabled = true;
  try {
    try {
      await track.applyConstraints({ advanced: [{ torch: enabled }] });
      if (track.getSettings?.().torch === !enabled) throw new Error();
    } catch {
      await track.applyConstraints({ torch: { exact: enabled } });
    }
    if (track.getSettings?.().torch === !enabled) throw new Error();
    if (camera.open && cameraStream === stream) flash.setAttribute('aria-pressed', String(enabled));
  } catch {
    if (camera.open && cameraStream === stream) say($('.message', camera), 'Não foi possível controlar o flash nesta câmera.', true);
  } finally {
    if (camera.open && cameraStream === stream) flash.disabled = false;
  }
});

function stopCamera() {
  clearTimeout(scanTimer);
  detectedCodes = undefined;
  resetFlash();
  if (recorder && recorder.state !== 'inactive') {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    recorder.stop();
  }
  recorder = null;
  cameraStream?.getTracks().forEach(track => track.stop());
  cameraStream = null;
  preview.srcObject = null;
}
camera.addEventListener('close', stopCamera);

function valueFromCode(text, field) {
  const keys = field === 'invoice_key' ? ['chNFe', 'chave', 'p'] : ['tracking', 'tracking_code', 'rastreio', 'objeto', 'shipment_id', 'id'];
  let values = [text];
  try {
    const url = new URL(text);
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    values = keys.map(key => url.searchParams.get(key));
  } catch {
    if (text.startsWith('{')) {
      try {
        const data = JSON.parse(text);
        values = keys.map(key => data?.[key]);
      } catch { return ''; }
    }
  }
  for (const value of values) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const clean = String(value).trim();
    if (field === 'invoice_key') {
      const key = clean.split('|', 1)[0].replace(/[ .-]/g, '');
      if (/^\d{44}$/.test(key)) return key;
    } else if (/^(?=.*\d)[a-z0-9_-]{6,40}$/i.test(clean)) return clean.toUpperCase();
  }
  return '';
}

async function scanCamera(stream, status) {
  const field = captureType === 'tracking' || captureType === 'invoice_key' ? captureType : null;
  const unavailable = field ? 'Leitor indisponível. Feche a câmera para digitar o código.' : 'Leitor automático indisponível. Use Capturar.';
  let read;
  try {
    if (state.browserProcessing) {
      const { readCameraCodes } = await import('/assets/portable.mjs');
      const canvas = document.createElement('canvas');
      read = () => readCameraCodes(preview, canvas);
    } else if (globalThis.BarcodeDetector) {
      const detector = new BarcodeDetector();
      read = async () => (await detector.detect(preview)).map(({ rawValue, format }) => ({ text: rawValue, format }));
    } else throw new Error();
    let previous = [];
    const tick = async () => {
      if (!camera.open || cameraStream !== stream || capture.disabled) return;
      try {
        const enabled = field || automaticCapture.checked;
        const codes = enabled ? await read() : [];
        if (!camera.open || cameraStream !== stream || capture.disabled) return;
        const stable = codes.filter(code => previous.some(item => item.text === code.text));
        if (field) {
          const values = [...new Set(stable.map(code => valueFromCode(code.text, field)).filter(Boolean))];
          if (values.length === 1) {
            const receive = onCaptured;
            camera.close();
            void playScanSound();
            receive(values[0]);
            return;
          }
          if (stable.length) say(status, 'Aponte a câmera para um único código deste campo.');
        } else if (automaticCapture.checked && stable.length) {
          detectedCodes = codes;
          capture.click();
          return;
        }
        previous = codes;
        scanTimer = setTimeout(tick, 350);
      } catch {
        if (camera.open && cameraStream === stream) say(status, unavailable);
      }
    };
    await tick();
  } catch {
    if (camera.open && cameraStream === stream) say(status, unavailable);
  }
}

async function openCamera(type, receive) {
  const field = type === 'tracking' || type === 'invoice_key';
  captureType = type;
  resetFlash();
  onCaptured = receive;
  $('.camera-scan', camera).hidden = type !== 'label';
  if (type === 'label' || field) prepareScanSound();
  $('h2', camera).textContent = ({ label: 'Fotografar etiqueta', buyer: 'Fotografar só o nome', photo: 'Tirar foto', video: 'Gravar vídeo', tracking: 'Ler código de rastreio', invoice_key: 'Ler chave da NF-e' })[type];
  const status = $('.message', camera);
  capture.hidden = field;
  capture.textContent = type === 'video' ? 'Começar gravação' : 'Capturar';
  capture.disabled = true;
  say(status, 'Abrindo a câmera…');
  camera.showModal();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error();
    if (type === 'video' && !window.MediaRecorder) throw new Error();
    const video = { facingMode: { ideal: 'environment' }, width: { ideal: type === 'label' ? 3840 : 1920 }, height: { ideal: type === 'label' ? 2160 : 1080 } };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: type === 'video' });
    } catch (error) {
      if (type !== 'video' || !camera.open) throw error;
      stream = await navigator.mediaDevices.getUserMedia({ video });
    }
    if (!camera.open) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    cameraStream = stream;
    preview.srcObject = stream;
    await preview.play();
    resetFlash(stream.getVideoTracks()[0]);
    capture.disabled = false;
    say(status, field ? 'Enquadre o QR code ou o código de barras.' : type === 'buyer' ? 'Aproxime a câmera e enquadre somente o nome do destinatário.' : '');
    if (type === 'label' || field) void scanCamera(stream, status);
  } catch {
    stopCamera();
    say(status, field ? 'Câmera indisponível. Confira a permissão ou digite o código.' : type === 'buyer' ? 'Câmera indisponível. Confira a permissão ou digite o nome.' : 'Câmera indisponível. Confira a permissão ou selecione um arquivo.', true);
  }
}
capture.addEventListener('click', async () => {
  if (captureType === 'label') prepareScanSound();
  const status = $('.message', camera);
  try {
    if (captureType === 'video') {
      if (recorder?.state === 'recording') {
        capture.disabled = true;
        recorder.stop();
        return;
      }
      const mimeType = ['video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
      recorder = new MediaRecorder(cameraStream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: state.browserProcessing ? 1_700_000 : 2_800_000, audioBitsPerSecond: 80_000 });
      const parts = [];
      recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
      recorder.onerror = () => {
        say(status, 'Não foi possível gravar o vídeo.', true);
        capture.disabled = true;
      };
      recorder.onstop = () => {
        const type = recorder.mimeType || parts[0]?.type || 'video/webm';
        const file = new File(parts, type.includes('mp4') ? 'Vídeo do produto.mp4' : 'Vídeo do produto.webm', { type });
        camera.close();
        if (file.size) onCaptured(file);
      };
      recorder.start(1000);
      capture.textContent = 'Parar e enviar';
      say(status, 'Gravando…');
      return;
    }
    capture.disabled = true;
    const capturedAt = Date.now();
    const codes = detectedCodes;
    detectedCodes = undefined;
    const stream = cameraStream;
    const receive = onCaptured;
    let file;
    const track = stream.getVideoTracks()[0];
    if (window.ImageCapture && !codes) {
      try {
        file = await new ImageCapture(track).takePhoto();
      } catch {
        // Browsers can expose ImageCapture without supporting it for a particular camera.
      }
    }
    if (!file) {
      const canvas = document.createElement('canvas');
      canvas.width = preview.videoWidth;
      canvas.height = preview.videoHeight;
      canvas.getContext('2d').drawImage(preview, 0, 0);
      file = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .93));
    }
    if (!file) throw new Error();
    if (!camera.open || cameraStream !== stream) return;
    camera.close();
    const filename = ({ label: 'Etiqueta.jpg', buyer: 'Nome do destinatário.jpg' })[captureType] || 'Foto do produto.jpg';
    const photo = new File([file], filename, { type: file.type || 'image/jpeg', lastModified: capturedAt });
    capturedPhotos.add(photo);
    receive(photo, codes);
  } catch {
    capture.disabled = false;
    say(status, 'Não foi possível capturar. Tente novamente.', true);
  }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { view, order, action, close, camera: kind, readCode } = button.dataset;
  if (close) $('#' + close).close();
  if (state.locked || deletingOrders) return;
  if (readCode) {
    const input = button.form.elements[readCode];
    await openCamera(readCode, value => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });
    return;
  }
  if (kind) {
    if (kind === 'buyer') {
      const form = button.form;
      openCamera(kind, file => readBuyerCloseup(form, file));
    } else if (kind === 'label') {
      const form = button.closest('form');
      if (!form.dataset.scanning) openCamera(kind, (file, codes) => form.captureLabel(file, true, codes));
    } else openCamera(kind, file => button.closest('.attachments').enqueue(file, kind));
    return;
  }
  if (order) {
    const record = state.records.find(item => item.id === order);
    if (record) detail(record);
    return;
  }
  if (state.pending && (view || action)) return;
  if (view === 'new' || action === 'new' || action === 'scan') return newOrder(action === 'scan' || button.hasAttribute('data-start-camera'));
  if (view) {
    show(view);
    try { await loadOrders(); } catch { /* Keep the last loaded list. */ }
  }
});
$('#viewer').addEventListener('close', () => $('.dialog-body', $('#viewer')).replaceChildren());
$('#search').addEventListener('input', renderList);
$('#filter').addEventListener('change', renderList);
$('#order-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[data-order-tab]');
  if (!tab || deletingOrders) return;
  state.orderTab = tab.dataset.orderTab;
  renderList();
});
$('#select-orders').addEventListener('change', event => {
  selectedOrders.clear();
  if (event.target.checked) for (const id of visibleOrderIds) selectedOrders.add(id);
  renderOrderSelection();
});
$('#delete-orders').addEventListener('click', async () => {
  if (deletingOrders || !selectedOrders.size) return;
  const ids = [...selectedOrders];
  const label = ids.length === 1 ? '1 pedido' : `${ids.length} pedidos`;
  if (!window.confirm(`Excluir ${label} e todos os anexos?`)) return;
  const status = $('#bulk-orders .message');
  deletingOrders = true;
  state.pending++;
  renderOrderSelection();
  say(status, 'Excluindo pedidos…');
  let removed = 0;
  try {
    for (let start = 0; start < ids.length; start += 500) {
      const batch = ids.slice(start, start + 500);
      await send('/orders', 'DELETE', { ids: batch });
      const deleted = new Set(batch);
      state.records = state.records.filter(order => !deleted.has(order.id));
      removed += batch.length;
      renderList();
    }
    say(status, `${label} ${ids.length === 1 ? 'excluído' : 'excluídos'}.`);
  } catch (error) {
    say(status, removed ? `${removed} de ${ids.length} excluídos. ${error.message}` : error.message, true);
  } finally {
    deletingOrders = false;
    state.pending--;
    renderOrderSelection();
  }
});
$('#logout').addEventListener('click', async () => {
  try {
    await api('/session', { method: 'DELETE' });
    rememberDraft(null);
    say($('#login .message'), '');
    show('login');
  } catch (error) {
    alert(error.message);
  }
});
$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const button = $('button', form);
  button.disabled = true;
  say($('.message', form), '');
  try {
    const password = form.elements.secret.value;
    if (state.passwordLogin) {
      await send('/session', 'POST', { username: form.elements.username.value.trim(), password });
    } else {
      await api('/session', { method: 'POST', headers: { authorization: 'Bearer ' + password.trim() } });
    }
    form.reset();
    await loadOrders();
    show('overview');
  } catch (error) {
    say($('.message', form), error.message, true);
  } finally { button.disabled = false; }
});
window.addEventListener('beforeunload', event => {
  if (state.pending) { event.preventDefault(); event.returnValue = ''; }
});
icons();
const dateText = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
$('#today').innerHTML = icon('calendar');
$('#today').append(dateText);
try {
  const config = await api('/config');
  state.demo = config.demo;
  state.browserProcessing = config.browserProcessing === true;
  state.passwordLogin = config.login === 'password';
  $('#account-user').hidden = !state.passwordLogin;
  $('#account-user input').required = state.passwordLogin;
  $('#account-secret').textContent = state.passwordLogin ? 'Senha' : 'Chave de acesso';
  $('#demo').hidden = !state.demo;
  await loadOrders();
  show('overview');
} catch (error) {
  show('login');
  if (error.status !== 401) say($('#login .message'), 'Servidor indisponível. ' + error.message, true);
}
