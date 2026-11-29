import { money, drawCharts } from './charts.js';
const $ = (s) => document.querySelector(s);
function applyTheme(name) {
  const light = name === 'light';
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  const label = light ? 'Ativar tema escuro' : 'Ativar tema claro';
  const control = $('#theme');
  control.textContent = light ? '☾' : '☀';
  control.title = label;
  control.setAttribute('aria-label', label);
}
let preferredTheme;
try { preferredTheme = localStorage.getItem('fluxo-theme'); } catch {}
applyTheme(preferredTheme);
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const paths = {
  audit: 'M4 5h16v14H4z M7 9h10 M7 13h7',
  pending: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18 M12 7v5l3 2',
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  payments: 'M5 3h14v18l-3-2-4 2-4-2-3 2z M8 8h8 M8 12h6',
  wallets: 'M3 7h18v13H3z M4 7V5l13-3v5 M15 12h6v4h-6z',
  accounts: 'M3 9l9-6 9 6z M5 11v7 M10 11v7 M15 11v7 M20 11v7 M3 21h18',
  fees: 'M5 19L19 5 M9 7a2 2 0 1 1-4 0a2 2 0 1 1 4 0 M19 17a2 2 0 1 1-4 0a2 2 0 1 1 4 0',
  alerts: 'M12 3L2 20h20z M12 9v5 M12 17h.01',
  volume: 'M3 17l5-5 4 3 8-10 M15 5h5v5',
  plus: 'M12 5v14 M5 12h14',
  close: 'M6 6l12 12 M18 6L6 18',
};
const icon = (n) =>
  '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="' + paths[n] + '"/></svg>';
const isAdmin = /^\/administracao\/?$/.test(location.pathname);
const sections = isAdmin
  ? {
      overview: 'Visão geral',
      payments: 'Cobranças',
      wallets: 'Carteiras',
      accounts: 'Contas',
      fees: 'Tarifas',
      alerts: 'Alertas',
      audit: 'Auditoria',
    }
  : {
      overview: 'Visão geral',
      payments: 'Cobranças',
      pending: 'Pendentes',
      wallets: 'Meu extrato',
    };
const statuses = {
  creating: 'Em criação',
  pending: 'Pendente',
  paid: 'Pago',
  review: 'Em revisão',
  closed: 'Encerrado',
};
const status = (v) => '<span class="pill ' + esc(v) + '">' + esc(statuses[v] ?? v) + '</span>';
const date = (v) =>
  new Date(v).toLocaleString('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  });
const periodDate = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'America/Sao_Paulo',
});
const today = () => {
  const s = periodDate.format(new Date());
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const errors = {
  unauthorized: 'Credencial inválida ou ausente.',
  forbidden: 'Esta credencial não tem acesso a esta área.',
  narrow_export: 'O relatório excede 10.000 cobranças. Reduza o período.',
  invalid_request: 'Confira os dados informados.',
  external_id_conflict: 'Esse identificador já está em uso com outros dados.',
  amount_must_exceed_fee: 'O valor precisa superar a tarifa do vendedor.',
  receiver_unavailable: 'Ative uma conta de recebimento para criar a cobrança.',
  daily_capacity_exceeded: 'O limite diário de recebimento foi atingido.',
  receiver_binding_invalid:
    'A referência deve estar vinculada ao vendedor no ambiente do servidor.',
  resource_conflict: 'Já existe uma conta ativa para o vendedor ou a chave já foi cadastrada.',
  charge_busy: 'A confirmação está em andamento. Consulte a cobrança novamente.',
  service_unavailable: 'O serviço está temporariamente indisponível.',
  charge_not_pending: 'A cobrança ainda não está disponível para simulação.',
};
let token = '',
  section = 'overview',
  days = 7,
  summary = null,
  serial = 0,
  pg = 0,
  q = '',
  filter = '',
  from = '',
  to = '',
  cursor = '',
  prior = [],
  noticeTimer,
  detailTimer,
  detailVersion = 0;
const main = $('#main'),
  modal = $('#modal');
const apiRoot = isAdmin ? '/panel/' : '/loja/';
async function api(path, method = 'GET', body) {
  const headers = { 'X-Pix-Panel': '1' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(apiRoot + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await r.json();
  if (!r.ok) {
    const e = new Error(
      errors[data.error] ?? 'Não foi possível concluir a operação (' + r.status + ').',
    );
    e.code = data.error;
    throw e;
  }
  return data;
}
function note(s) {
  clearTimeout(noticeTimer);
  $('#toast').textContent = s;
  noticeTimer = setTimeout(() => ($('#toast').textContent = ''), 4200);
}
function button(text, action, secondary = false) {
  return (
    '<button type="button" class="button ' +
    (secondary ? 'secondary' : '') +
    '" data-action="' +
    action +
    '">' +
    esc(text) +
    '</button>'
  );
}
const newButton =
  '<button class="button" data-action="new">' + icon('plus') + 'Nova cobrança</button>';
function title(text, sub, action = '') {
  return (
    '<div class="heading"><div><h1>' +
    text +
    '</h1><p class="sub">' +
    esc(sub) +
    '</p></div>' +
    action +
    '</div>'
  );
}
function card(label, value, foot, kind, hero = false) {
  return (
    '<article class="card ' +
    (hero ? 'hero' : '') +
    '">' +
    (hero ? '<span class="contours" aria-hidden="true"></span>' : '') +
    '<div class="label"><span class="iconbox ' +
    (kind === 'fees' ? 'blue' : '') +
    '">' +
    icon(kind) +
    '</span>' +
    label +
    '</div><strong class="metric">' +
    money(value) +
    '</strong><p class="minor">' +
    esc(foot) +
    '</p></article>'
  );
}
function table(heads, rows, empty) {
  return (
    '<div class="tablewrap"><table><thead><tr>' +
    heads
      .map((h) => '<th scope="col" class="' + (h === 'Valor' ? 'amount' : '') + '">' + h + '</th>')
      .join('') +
    '</tr></thead><tbody>' +
    (rows.join('') ||
      '<tr><td colspan="' + heads.length + '" class="empty">' + esc(empty) + '</td></tr>') +
    '</tbody></table></div>'
  );
}
function payRows(items) {
  return table(
    ['Identificador', 'Criação', 'Status', 'Valor'],
    items.map(
      (r) =>
        '<tr><td><button class="link rowlink" data-detail="' +
        esc(r.external_id) +
        '">' +
        esc(r.external_id) +
        '</button></td><td>' +
        date(r.created_at) +
        '</td><td>' +
        status(r.status) +
        '</td><td class="amount">' +
        money(r.amount_cents) +
        '</td></tr>',
    ),
    'Nenhuma cobrança encontrada.',
  );
}
function charts() {
  const t = summary.totals,
    range = summary.series;
  const chartLabel = range.map((r) => r.day + ': ' + money(r.cents)).join(', ');
  const sellerMix =
    '<section class="box"><div class="cardhead"><div><h2>Situação das cobranças</h2><p class="minor">Distribuição por quantidade</p></div></div><div class="splitview"><canvas id="ring" class="ring" aria-hidden="true"></canvas><div class="legend"><div><i class="swatch"></i><small>Pagas</small><strong>' +
    esc(t.paid) +
    '</strong></div><div><i class="swatch amber"></i><small>Em aberto</small><strong>' +
    esc(t.pending) +
    '</strong></div><div><i class="swatch alt"></i><small>Outras</small><strong>' +
    (Number(t.count) - Number(t.paid) - Number(t.pending)) +
    '</strong></div></div></div></section>';
  return (
    '<div class="charts"><section class="box"><div class="cardhead"><div><h2>Volume de recebimentos</h2><p class="minor">Total confirmado por dia</p></div><div class="period">' +
    [7, 30]
      .map(
        (n) =>
          '<button class="tab" data-days="' +
          n +
          '" aria-pressed="' +
          (days === n) +
          '">' +
          n +
          ' dias</button>',
      )
      .join('') +
    '</div></div><canvas id="graph" class="graph" role="img" aria-label="' +
    esc(chartLabel) +
    '"></canvas></section>' +
    (!isAdmin
      ? sellerMix
      : '<section class="box"><div class="cardhead"><div><h2>Divisão dos créditos</h2><p class="minor">Acumulado das cobranças pagas</p></div></div><div class="splitview"><canvas id="ring" class="ring" aria-hidden="true"></canvas><div class="legend"><div><i class="swatch"></i><small>Vendedor</small><strong>' +
        money(t.net) +
        '</strong></div><div><i class="swatch alt"></i><small>Administrador</small><strong>' +
        money(t.fees) +
        '</strong></div></div></div></section>') +
    '</div>'
  );
}
function pager(more) {
  return pg || more
    ? '<div class="pager"><button class="link" data-action="prev" ' +
        (!pg ? 'disabled' : '') +
        '>Anterior</button><span class="minor">Página ' +
        (pg + 1) +
        '</span><button class="link" data-action="next" ' +
        (!more ? 'disabled' : '') +
        '>Próxima</button></div>'
    : '';
}
const heading = {
  payments: 'Emita e acompanhe as cobranças Pix.',
  wallets: 'Créditos registrados em cada carteira.',
  accounts: 'Gerencie as contas de recebimento vinculadas.',
  fees: 'Configure as tarifas que serão aplicadas às novas cobranças.',
  alerts: 'Ocorrências sinalizadas pelo gateway para revisão.',
};
let nextCursor = '';
async function render() {
  const tag = ++serial;
  try {
    const data = await api('overview?days=' + days);
    if (tag !== serial) return;
    summary = data;
    updateNav(true);
    const t = summary.totals;
    let html;
    if (section === 'overview') {
      const r = await api('payments');
      html =
        title('Visão geral', today(), newButton) +
        '<div class="cards">' +
        card(
          'Volume recebido',
          t.volume,
          t.paid + ' pagamento' + (t.paid === '1' ? ' confirmado' : 's confirmados'),
          'volume',
          true,
        ) +
        card('Carteira do vendedor', t.net, 'Líquido acumulado', 'wallets') +
        (isAdmin
          ? card('Receita em tarifas', t.fees, 'Créditos do administrador', 'fees')
          : card('A receber', t.awaiting, t.pending + ' em aberto', 'pending')) +
        '</div>' +
        charts() +
        '<section class="box"><div class="cardhead"><h2>Últimas cobranças</h2><a class="link" href="#payments">Ver todas</a></div>' +
        payRows(r.items.slice(0, 5)) +
        '</section>';
    } else if (section === 'payments' || section === 'pending') {
      const r = await api('payments?' + filteredQuery());
      html =
        title(
          sections[section],
          section === 'pending' ? 'Cobranças que ainda aguardam confirmação.' : heading.payments,
          newButton,
        ) +
        '<section class="box"><form id="search" class="filters"><label>Identificador<input name="q" maxlength="120" placeholder="Buscar cobrança" value="' +
        esc(q) +
        '"></label>' +
        (section === 'pending'
          ? ''
          : '<label>Status<select name="status"><option value="">Todos</option>' +
            Object.entries(statuses)
              .map(
                ([v, l]) =>
                  '<option value="' +
                  v +
                  '" ' +
                  (filter === v ? 'selected' : '') +
                  '>' +
                  l +
                  '</option>',
              )
              .join('') +
            '</select></label>') +
        (!isAdmin
          ? '<label>De<input type="date" name="from" value="' +
            esc(from) +
            '"></label><label>Até<input type="date" name="to" value="' +
            esc(to) +
            '"></label>'
          : '') +
        '<button class="button secondary">Filtrar</button></form>' +
        (!isAdmin
          ? '<div class="reportbar"><button class="link" data-action="clear-filters">Limpar filtros</button><button class="link" data-action="export">Exportar resultados em CSV</button></div>'
          : '') +
        payRows(r.items) +
        pager(r.more) +
        '</section>';
    } else if (section === 'wallets') {
      const r = await api('ledger?page=' + pg);
      html =
        title(
          sections.wallets,
          isAdmin
            ? heading.wallets
            : 'Créditos líquidos das suas cobranças, por data de confirmação.',
        ) +
        '<div class="stack"><div class="dual">' +
        card('Carteira do vendedor', t.net, 'Líquido das cobranças confirmadas', 'wallets', true) +
        (isAdmin
          ? card('Carteira administrativa', t.fees, 'Tarifas desta operação', 'fees')
          : card('A receber', t.awaiting, 'Valor bruto em aberto', 'pending')) +
        '</div><section class="box"><div class="cardhead"><h2>Últimos lançamentos</h2></div>' +
        table(
          ['Cobrança', 'Confirmação', 'Carteira', 'Valor'],
          r.items.map(
            (x) =>
              '<tr><td><button class="link rowlink" data-detail="' +
              esc(x.external_id) +
              '">' +
              esc(x.external_id) +
              '</button></td><td>' +
              date(x.paid_at) +
              '</td><td>' +
              (!isAdmin || x.kind === 'seller_net' ? 'Vendedor' : 'Administrador') +
              '</td><td class="amount positive">+ ' +
              money(x.amount_cents) +
              '</td></tr>',
          ),
          'Os créditos aparecem após o primeiro pagamento.',
        ) +
        pager(r.more) +
        '</section></div>';
    } else if (section === 'accounts') {
      const r = await api(
        'accounts?limit=20' + (cursor ? '&after=' + encodeURIComponent(cursor) : ''),
      );
      nextCursor = r.items.at(-1)?.id ?? '';
      html =
        title('Contas', heading.accounts, button('Adicionar conta', 'add-account')) +
        '<section class="box">' +
        table(
          ['Perfil', 'Limite diário', 'Status', 'Ação'],
          r.items.map(
            (a) =>
              '<tr><td><strong>' +
              esc(a.profile) +
              '</strong><br><small>' +
              esc(a.id.slice(0, 8)) +
              '</small></td><td>' +
              money(a.daily_limit_cents) +
              '</td><td><span class="pill ' +
              (a.active ? 'active' : '') +
              '">' +
              (a.active ? 'Ativa' : 'Inativa') +
              '</span></td><td><button class="link" data-account="' +
              esc(a.id) +
              '" data-active="' +
              a.active +
              '">' +
              (a.active ? 'Desativar' : 'Reativar') +
              '</button></td></tr>',
          ),
          'Nenhuma conta nesta página.',
        ) +
        pager(r.items.length === 20) +
        '</section>';
    } else if (section === 'fees') {
      html =
        title('Tarifas', heading.fees) +
        '<div class="dual"><section class="box"><div class="cardhead"><h2>Tarifa por nível</h2><button class="link" data-action="new-fee">Novo nível</button></div>' +
        summary.tiers
          .map(
            (t) =>
              '<div class="setting"><strong>' +
              esc(t.name) +
              '</strong><span>' +
              money(t.fee_cents) +
              '</span><button class="link" data-fee="' +
              esc(t.name) +
              '">Editar</button></div>',
          )
          .join('') +
        '</section><section class="box"><h2>Nível do vendedor</h2><form id="assign-tier" class="form"><p class="sub">A tarifa vigente é fixada ao emitir a cobrança.</p><label>Nível<select name="tier">' +
        summary.tiers
          .map(
            (t) =>
              '<option ' +
              (summary.seller.tier === t.name ? 'selected' : '') +
              '>' +
              esc(t.name) +
              '</option>',
          )
          .join('') +
        '</select></label><button class="button">Salvar nível</button></form></section></div>';
    } else {
      const r = await api(
        (section === 'audit' ? 'audit?limit=20' : 'alerts?limit=20') +
          (cursor ? '&before=' + encodeURIComponent(cursor) : ''),
      );
      nextCursor = r.items.at(-1)?.id ?? '';
      const labels = {
        receiver_added: 'Conta adicionada',
        receiver_disabled: 'Conta desativada',
        receiver_reactivated: 'Conta reativada',
        tier_fee_set: 'Tarifa alterada',
        seller_tier_set: 'Nível atribuído',
        charge_reserved: 'Cobrança criada',
        split_posted: 'Créditos registrados',
        capacity_denied: 'Limite diário atingido',
        invalid_webhook_signature: 'Assinatura inválida',
        large_amount: 'Valor elevado',
        unmatched_webhook: 'Webhook sem cobrança',
        payment_review: 'Pagamento em revisão',
      };
      html =
        title(
          sections[section],
          section === 'audit'
            ? 'Histórico de cobranças, créditos e alterações administrativas.'
            : heading.alerts,
        ) +
        '<section class="box">' +
        table(
          ['Ocorrência', 'Data', 'Registro'],
          r.items.map(
            (a) =>
              '<tr><td>' +
              esc(labels[a.event] ?? a.event) +
              '</td><td>' +
              date(a.created_at) +
              '</td><td>' +
              esc(a.transaction_id ?? a.id) +
              '</td></tr>',
          ),
          'Nenhuma ocorrência sinalizada nesta página.',
        ) +
        pager(r.more ?? r.items.length === 20) +
        '</section>';
    }
    if (tag !== serial) return;
    main.innerHTML = html;
    if (section === 'overview') drawCharts(summary.series, t, isAdmin);
  } catch (e) {
    if (tag !== serial) return;
    if (e.code === 'unauthorized' || e.code === 'forbidden') {
      const attempted = Boolean(token);
      token = '';
      summary = null;
      updateNav(false);
      const role = isAdmin ? 'administrador' : 'vendedor';
      main.innerHTML =
        '<section class="box accessbox">' +
        title(
          isAdmin ? 'Área administrativa' : 'Acesso do vendedor',
          isAdmin
            ? 'Acesso reservado à gestão financeira e operacional.'
            : 'Acesse as cobranças da sua loja.',
        ) +
        '<form id="auth" class="form"><label>Token de ' +
        role +
        '<input name="token" type="password" autocomplete="off" required></label>' +
        (attempted ? '<p class="error">Credencial inválida para esta área.</p>' : '') +
        '<button class="button">Entrar</button></form></section>';
    } else {
      main.innerHTML = title(
        'Painel indisponível',
        e.message,
        button('Tentar novamente', 'refresh'),
      );
    }
  }
}
function navigate() {
  section = Object.hasOwn(sections, location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
  pg = 0;
  q = '';
  filter = '';
  from = '';
  to = '';
  cursor = '';
  prior = [];
  document.body.classList.remove('navopen');
  $('#menu').setAttribute('aria-expanded', 'false');
  updateNav(Boolean(summary));
  $('#crumb').textContent = sections[section];
  document.title = sections[section] + ' · Fluxo Pix';
  render();
}
function filteredQuery() {
  const f = new URLSearchParams({
    q,
    status: section === 'pending' ? 'open' : filter,
    page: String(pg),
  });
  if (from) f.set('from', from);
  if (to) f.set('to', to);
  return f;
}
function updateNav(authorized) {
  $('#avatar').textContent = isAdmin ? 'AD' : 'VE';
  $('#who').textContent = isAdmin ? 'Administrador' : 'Vendedor';
  $('#context').textContent = isAdmin ? 'Área restrita' : 'Área do vendedor';
  $('#scope').textContent = isAdmin ? 'Administração' : 'Minha loja';
  $('#alternate').textContent = isAdmin ? 'Voltar à loja' : 'Administração';
  $('#alternate').href = isAdmin ? '/' : '/administracao';
  $('#signout').hidden = !(authorized && token);
  $('#nav').innerHTML = !authorized
    ? ''
    : Object.entries(sections)
        .map(
          ([k, v]) =>
            '<a href="#' +
            k +
            '" ' +
            (k === section ? 'class="active" aria-current="page"' : '') +
            '>' +
            icon(k) +
            v +
            '</a>',
        )
        .join('');
}
function dialog(title, html) {
  $('#dialog-content').innerHTML =
    '<div class="cardhead"><h2 id="dialog-title">' +
    esc(title) +
    '</h2><button aria-label="Fechar" class="iconbutton" data-action="close">' +
    icon('close') +
    '</button></div>' +
    html +
    '<p class="error" role="alert" id="dialog-error"></p>';
  modal.setAttribute('aria-labelledby', 'dialog-title');
  if (!modal.open) modal.showModal();
}
function newPayment() {
  const id = 'pedido-' + crypto.randomUUID().slice(0, 8);
  dialog(
    'Nova cobrança',
    '<form id="create" class="form"><label>Valor (R$)<input name="value" placeholder="0,00" inputmode="decimal" required autofocus></label><label>Identificador do pedido<input name="external" maxlength="120" pattern="[A-Za-z0-9_\\-]+" value="' +
      id +
      '" required></label><p class="minor">O QR Code é exclusivo do ambiente de demonstração.</p><button class="button">Gerar QR Code</button></form>',
  );
}
function cents(raw, zero = false) {
  const s = String(raw).trim();
  if (!/^\d{1,7}([.,]\d{1,2})?$/.test(s)) throw Error('Use um valor como 25,90.');
  const [a, b = ''] = s.replace(',', '.').split('.');
  const n = Number(a) * 100 + Number(b.padEnd(2, '0'));
  if (n > 99999999 || n < (zero ? 0 : 1)) throw Error('Confira o limite e o valor informado.');
  return n;
}
const detailRow = (label, v) => '<div><dt>' + label + '</dt><dd>' + v + '</dd></div>';
let selected = null;
function showPayment(p) {
  clearTimeout(detailTimer);
  selected = p;
  const pending = p.status === 'pending';
  dialog(
    p.status === 'paid' ? 'Comprovante de demonstração' : 'Detalhes da cobrança',
    '<div class="between"><strong class="break">' +
      esc(p.external_id) +
      '</strong>' +
      status(p.status) +
      '</div>' +
      (pending && p.qr_png_data_url
        ? '<img class="qr" src="' +
          esc(p.qr_png_data_url) +
          '" alt="QR Code da cobrança de demonstração"><p class="minor">QR de teste. Use “Simular pagamento” para confirmar.</p>'
        : '') +
      '<dl class="detailrows">' +
      detailRow('Valor da cobrança', money(p.amount_cents)) +
      detailRow(
        p.status === 'paid' ? 'Crédito do vendedor' : 'Líquido previsto',
        money(p.net_cents),
      ) +
      (isAdmin ? detailRow('Tarifa administrativa', money(p.fee_cents)) : '') +
      (p.end_to_end_id ? detailRow('Identificador Pix', esc(p.end_to_end_id)) : '') +
      (p.paid_at ? detailRow('Confirmado em', date(p.paid_at)) : '') +
      '</dl>' +
      '<small class="minor break">Txid · ' +
      esc(p.txid) +
      '</small><div class="dialog-actions">' +
      (pending
        ? button('Simular pagamento', 'simulate') + button('Copiar código', 'copy', true)
        : p.status === 'creating'
          ? button('Atualizar cobrança', 'detail-refresh')
          : (p.status === 'paid' ? button('Imprimir comprovante', 'print', true) : '') +
            button('Concluir', 'close')) +
      '</div>',
  );
  if (['pending', 'creating'].includes(p.status)) {
    const version = detailVersion;
    detailTimer = setTimeout(() => refreshDetail(version), 5000);
  }
}
async function refreshDetail(version) {
  if (!selected || !modal.open || version !== detailVersion) return;
  try {
    const p = await api('payments/' + encodeURIComponent(selected.external_id));
    if (modal.open && version === detailVersion) {
      if (selected.status !== p.status) {
        showPayment(p);
        render();
      } else detailTimer = setTimeout(() => refreshDetail(version), 5000);
    }
  } catch {
    if (modal.open && version === detailVersion)
      detailTimer = setTimeout(() => refreshDetail(version), 5000);
  }
}
function feeDialog(name = '') {
  const f = summary.tiers.find((x) => x.name === name);
  dialog(
    name ? 'Editar tarifa' : 'Novo nível',
    '<form id="fee" class="form"><label>Nível<input name="tier" value="' +
      esc(name) +
      '" ' +
      (name ? 'readonly' : '') +
      ' pattern="[a-z][a-z0-9_\\-]{0,31}" required></label><label>Tarifa (R$)<input name="value" inputmode="decimal" value="' +
      (f ? (f.fee_cents / 100).toFixed(2).replace('.', ',') : '') +
      '" required></label><button class="button">Salvar tarifa</button></form>',
  );
}
function report(e) {
  if (modal.open) $('#dialog-error').textContent = e.message;
  else note(e.message);
}
document.addEventListener('submit', async (ev) => {
  const form = ev.target;
  if (!(form instanceof HTMLFormElement)) return;
  ev.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  const btn = form.querySelector('button[type=submit],button:not([type])');
  if (btn) btn.disabled = true;
  try {
    if (form.id === 'create') {
      const p = await api('payments', 'POST', {
        external_id: data.external,
        amount_cents: cents(data.value),
      });
      showPayment(p);
      await render();
    } else if (form.id === 'auth') {
      token = String(data.token);
      await render();
    } else if (form.id === 'search') {
      if (data.from && data.to && data.from > data.to)
        throw Error('A data inicial deve ser anterior ou igual à data final.');
      q = data.q;
      filter = data.status ?? '';
      from = data.from ?? '';
      to = data.to ?? '';
      pg = 0;
      await render();
    } else if (form.id === 'assign-tier') {
      await api('tier', 'PUT', { tier: data.tier });
      note('Nível do vendedor atualizado.');
      await render();
    } else if (form.id === 'fee') {
      await api('fees/' + encodeURIComponent(data.tier), 'PUT', {
        fee_cents: cents(data.value, true),
      });
      modal.close();
      note('Tarifa salva.');
      await render();
    } else if (form.id === 'account') {
      await api('accounts', 'POST', { key_ref: data.ref, daily_limit_cents: cents(data.limit) });
      modal.close();
      note('Conta adicionada.');
      await render();
    }
  } catch (e) {
    report(e);
  } finally {
    if (btn) btn.disabled = false;
  }
});
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  if (b.id === 'theme') {
    const name = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(name);
    try {localStorage.setItem('fluxo-theme',name);} catch {}
    if (section==='overview' && summary) drawCharts(summary.series,summary.totals,isAdmin);
    return;
  }
  if (b.id === 'signout') {
    token = '';
    summary = null;
    main.replaceChildren();
    $('#nav').replaceChildren();
    location.replace(isAdmin ? '/administracao' : '/');
    return;
  }
  if (b.id === 'menu') {
    const open = document.body.classList.toggle('navopen');
    b.setAttribute('aria-expanded', String(open));
    return;
  }
  const a = b.dataset.action;
  try {
    if (a === 'new') newPayment();
    else if (a === 'print' && selected?.status === 'paid') {
      window.print();
    } else if (a === 'clear-filters') {
      q = '';
      filter = '';
      from = '';
      to = '';
      pg = 0;
      await render();
    } else if (a === 'export') {
      const r = await fetch('/loja/export.csv?' + filteredQuery(), {
        headers: { 'X-Pix-Panel': '1', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      });
      if (!r.ok) {
        const err = await r.json();
        throw Error(errors[err.error] ?? 'Falha ao exportar.');
      }
      const url = URL.createObjectURL(await r.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'cobrancas-pix.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } else if (a === 'close') modal.close();
    else if (a === 'refresh') await render();
    else if (b.dataset.days) {
      days = Number(b.dataset.days);
      await render();
    } else if (b.dataset.detail) {
      const version = ++detailVersion;
      const payment = await api('payments/' + encodeURIComponent(b.dataset.detail));
      if (version === detailVersion) showPayment(payment);
    } else if (a === 'simulate') {
      b.disabled = true;
      const id = selected.external_id;
      const version = ++detailVersion;
      clearTimeout(detailTimer);
      const p = await api('payments/' + encodeURIComponent(id) + '/simulate', 'POST', {});
      if (modal.open && version === detailVersion) showPayment(p);
      await render();
      note('Pagamento confirmado. Créditos lançados nas carteiras.');
    } else if (a === 'copy') {
      await navigator.clipboard.writeText(selected.pix_copy_paste);
      note('Código de demonstração copiado.');
    } else if (a === 'detail-refresh') {
      await refreshDetail(detailVersion);
    } else if (a === 'new-fee' || b.dataset.fee) feeDialog(b.dataset.fee);
    else if (a === 'add-account')
      dialog(
        'Adicionar conta',
        '<form id="account" class="form"><label>Referência da chave<input name="ref" placeholder="LOJA" pattern="[A-Z][A-Z0-9_]{0,39}" required></label><p class="minor">Use uma referência de recebedor já configurada no servidor para este vendedor.</p><label>Limite diário (R$)<input name="limit" inputmode="decimal" required></label><button class="button">Adicionar conta</button></form>',
      );
    else if (b.dataset.account) {
      const active = b.dataset.active === 'true';
      dialog(
        active ? 'Desativar conta?' : 'Reativar conta?',
        '<p class="minor">' +
          (active
            ? 'Novas cobranças exigirão outra conta ativa. Cobranças já emitidas continuam vinculadas a esta conta.'
            : 'Esta conta voltará a receber novas cobranças do vendedor.') +
          '</p><div class="dialog-actions"><button class="button" data-confirm="' +
          esc(b.dataset.account) +
          '" data-active="' +
          active +
          '">Confirmar</button>' +
          button('Cancelar', 'close', true) +
          '</div>',
      );
    } else if (b.dataset.confirm) {
      b.disabled = true;
      const active = b.dataset.active === 'true';
      await api(
        'accounts/' + encodeURIComponent(b.dataset.confirm) + (active ? '' : '/activate'),
        active ? 'DELETE' : 'POST',
      );
      modal.close();
      note('Conta atualizada.');
      await render();
    } else if (a === 'prev' || a === 'next') {
      if (['accounts', 'alerts', 'audit'].includes(section)) {
        if (a === 'next') {
          prior.push(cursor);
          cursor = nextCursor;
        } else cursor = prior.pop() ?? '';
      }
      pg += a === 'next' ? 1 : -1;
      await render();
    }
  } catch (e) {
    b.disabled = false;
    report(e);
  }
});
modal.addEventListener('close', () => {
  detailVersion++;
  clearTimeout(detailTimer);
  selected = null;
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
window.addEventListener('hashchange', navigate);
window.addEventListener('resize', () => {
  if (section === 'overview' && summary) drawCharts(summary.series, summary.totals, isAdmin);
});
navigate();
