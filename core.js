// Lógica pura (dinheiro, QR, IRS, exportações). Testada por test.js; usada por app.js.
(() => {
const CATS = {
  expense: ['Alimentação', 'Casa', 'Transporte', 'Saúde', 'Lazer', 'Compras', 'Outros'],
  income: ['Salário', 'Extra', 'Outros']
};
const pad = n => String(n).padStart(2, '0');
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const daysIn = month => new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate();
const sum = (rows, key = 'cents') => rows.reduce((t, r) => t + (r[key] || 0), 0);

// Aceita "12", "12,5", "1.234,56", "1234.56"; devolve cêntimos ou null.
function parseCents(text) {
  let s = String(text).replace(/[\s€]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const c = Math.round(Number(s) * 100);
  return c > 0 && c <= 1e11 ? c : null;
}
// Litros, km e quantidades de cripto: vírgula ou ponto decimal.
function parseNum(text) {
  const s = String(text).replace(/\s/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(s) && Number(s) > 0 ? Number(s) : null;
}

// Conta-quilómetros: inteiro; o ponto é separador de milhares.
function parseKm(text) {
  const s = String(text).replace(/[\s.]/g, '');
  return /^\d+$/.test(s) && Number(s) > 0 ? Number(s) : null;
}

// QR das faturas e recibos portugueses: "A:nif*B:nif*...*O:total". Ponto decimal.
function parseQR(text) {
  const f = {};
  for (const part of String(text).trim().split('*')) {
    const i = part.indexOf(':');
    if (i > 0) f[part.slice(0, i)] = part.slice(i + 1);
  }
  const money = v => /^\d+(\.\d{1,2})?$/.test(v || '') ? Math.round(Number(v) * 100) : null;
  const date = /^\d{8}$/.test(f.F || '') ? `${f.F.slice(0, 4)}-${f.F.slice(4, 6)}-${f.F.slice(6)}` : '';
  const cents = money(f.O);
  if (!/^\d{9}$/.test(f.A || '') || !isDate(date) || !cents) return null;
  return {
    nif: f.A, hasNif: !!f.B && f.B !== '999999990', date, cents, vat: money(f.N) ?? 0,
    docType: f.D || '', cancelled: f.E === 'A', docId: `${f.A}|${f.D || ''}|${f.G || f.H || date + cents}`
  };
}

function totals(rows) {
  const t = { income: 0, expense: 0 };
  for (const r of rows) if (r.type in t) t[r.type] += r.cents;
  t.balance = t.income - t.expense;
  return t;
}

// Sobra por dia = (receitas − despesas − posto de parte − faturas por pagar) ÷ dias que faltam (hoje incluído).
// Previsão de despesa = fixas (pagas por fatura) + ritmo diário das outras × dias do mês + por pagar.
function monthStats(tx, bills, vaults, today) {
  const month = today.slice(0, 7), day = +today.slice(8), days = daysIn(month);
  const current = tx.filter(r => r.date.startsWith(month));
  const t = totals(current);
  const pending = sum(bills.filter(b => !b.paid && b.due.slice(0, 7) <= month));
  const saved = sum(vaults.filter(v => v.date.startsWith(month)));
  const fixed = sum(current.filter(r => r.type === 'expense' && r.bill));
  // Despesas com data futura somam uma vez; só as já feitas entram no ritmo diário.
  const future = sum(current.filter(r => r.type === 'expense' && !r.bill && r.date > today));
  const variable = t.expense - fixed - future;
  const free = t.balance - saved - pending;
  const daysLeft = days - day + 1;
  return { ...t, pending, saved, free, daysLeft, perDay: Math.trunc(free / daysLeft),
    forecast: fixed + Math.round(variable / day * days) + future + pending };
}

// Consumo só se mede entre dois depósitos cheios (os parciais somam-se no meio).
function fuelStats(rows) {
  const cars = {};
  for (const r of [...rows].sort((a, b) => a.km - b.km)) {
    // Elétricos (kWh) contam à parte, para não misturar unidades.
    const unit = r.unit || 'L', name = unit === 'L' ? r.car : `${r.car} (${unit})`;
    const c = cars[name] ||= { unit, litres: 0, cents: 0, km: 0, lastFull: null, partL: 0, partC: 0, entries: [] };
    const entry = { ...r, l100: null };
    if (c.lastFull !== null) { c.partL += r.litres; c.partC += r.cents; }
    if (r.full) {
      const dist = c.lastFull === null ? 0 : r.km - c.lastFull;
      if (dist > 0) {
        entry.l100 = c.partL / dist * 100;
        c.km += dist; c.litres += c.partL; c.cents += c.partC;
      }
      c.lastFull = r.km; c.partL = c.partC = 0;
    }
    c.entries.push(entry);
  }
  for (const c of Object.values(cars)) {
    c.l100 = c.km ? c.litres / c.km * 100 : null;
    c.perKm = c.km ? c.cents / c.km : null;
  }
  return cars;
}

// IRS: CIRS art. 78.º-B a 78.º-F. rate sobre o valor, ou sobre o IVA quando onVat.
const SECTORS = {
  geral: { label: 'Despesas gerais', group: 'geral', rate: .35 },
  saude: { label: 'Saúde', group: 'saude', rate: .15 },
  educacao: { label: 'Educação', group: 'educacao', rate: .30 },
  renda: { label: 'Renda da casa', group: 'renda', rate: .15 },
  restauracao: { label: 'Restauração e alojamento', group: 'iva', rate: .15, onVat: true },
  oficina: { label: 'Oficina', group: 'iva', rate: .15, onVat: true },
  cabeleireiro: { label: 'Cabeleireiro e estética', group: 'iva', rate: .15, onVat: true },
  veterinario: { label: 'Veterinário', group: 'iva', rate: .15, onVat: true },
  cultura: { label: 'Livros e cultura', group: 'iva', rate: .15, onVat: true },
  ginasio: { label: 'Ginásio e desporto', group: 'iva', rate: .30, onVat: true },
  passe: { label: 'Passes e bilhetes de transporte', group: 'iva', rate: 1, onVat: true },
  nenhum: { label: 'Não conta', group: null, rate: 0 }
};
function irsEstimate(tx, year) {
  const limits = { geral: 25000, saude: 100000, educacao: 80000, renda: year >= 2027 ? 100000 : 90000, iva: 25000 };
  const labels = { geral: 'Despesas gerais', saude: 'Saúde', educacao: 'Educação', renda: 'Rendas', iva: 'IVA por fatura com NIF' };
  const raw = {};
  let noNif = 0, noVat = 0;
  for (const r of tx) {
    if (r.type !== 'expense' || !r.date.startsWith(String(year))) continue;
    const s = SECTORS[r.sector];
    if (!s?.group) continue;
    if (!r.nifAsked) { noNif++; continue; }
    // Setores do 78.º-F não estão nos 78.º-C a E: contam também nas despesas gerais.
    if (s.onVat) raw.geral = (raw.geral || 0) + r.cents * SECTORS.geral.rate;
    if (s.onVat && !r.vat) { noVat++; continue; }
    raw[s.group] = (raw[s.group] || 0) + (s.onVat ? r.vat : r.cents) * s.rate;
  }
  const lines = Object.entries(limits).map(([k, limit]) =>
    ({ label: labels[k], limit, value: Math.min(limit, Math.round(raw[k] || 0)) }));
  return { lines, total: sum(lines, 'value'), noNif, noVat };
}

function yearReview(tx, year) {
  const rows = tx.filter(r => r.date.startsWith(String(year)));
  const months = Array.from({ length: 12 }, (_, i) =>
    ({ month: `${year}-${pad(i + 1)}`, ...totals(rows.filter(r => r.date.slice(5, 7) === pad(i + 1))) }));
  const byCat = {};
  for (const r of rows) if (r.type === 'expense') byCat[r.category] = (byCat[r.category] || 0) + r.cents;
  return { ...totals(rows), count: rows.length, months,
    categories: Object.entries(byCat).sort((a, b) => b[1] - a[1]),
    biggest: rows.filter(r => r.type === 'expense').sort((a, b) => b.cents - a.cents)[0] || null };
}

// CSV para Excel em português: BOM, ";" e vírgula decimal. Fórmulas neutralizadas.
function toCSV(rows) {
  const cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = ['Data', 'Tipo', 'Categoria', 'Valor (EUR)', 'Nota', 'NIF emitente', 'Pedi NIF', 'IVA (EUR)'];
  const dec = c => c == null ? '' : (c / 100).toFixed(2).replace('.', ',');
  const lines = rows.map(r => [r.date, r.type === 'income' ? 'Receita' : 'Despesa', r.category, dec(r.cents), r.note, r.nif, r.nifAsked ? 'sim' : 'não', dec(r.vat)].map(cell).join(';'));
  return '\ufeff' + [head.join(';'), ...lines].join('\r\n');
}

function toICS(bills, stamp) {
  const esc = s => String(s).replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, ' ');
  const events = bills.filter(b => !b.paid).flatMap(b => ['BEGIN:VEVENT', `UID:${b.id}@financas-neon`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${b.due.replace(/-/g, '')}`, `SUMMARY:Pagar ${esc(b.name)} (${(b.cents / 100).toFixed(2)} EUR)`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Fatura a vencer', 'TRIGGER:-P3D', 'END:VALARM', 'END:VEVENT']);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Financas Neon//PT', ...events, 'END:VCALENDAR', ''].join('\r\n');
}

// Id de documento: só ASCII (a base de dados recusa acentos e espaços).
const slug = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'x';
const addMonths = (month, n) => { const i = +month.slice(0, 4) * 12 + +month.slice(5, 7) - 1 + n; return `${Math.floor(i / 12)}-${pad(i % 12 + 1)}`; };
// Conta mensal: mesmo dia no mês seguinte; "anchor" guarda o 31 para depois de fevereiro.
function nextDue(due, anchor = +due.slice(8)) {
  const month = addMonths(due.slice(0, 7), 1);
  return `${month}-${pad(Math.min(anchor, daysIn(month)))}`;
}
function compareMonth(tx, today) {
  const month = today.slice(0, 7), prev = addMonths(month, -1);
  const until = `${prev}-${pad(Math.min(+today.slice(8), daysIn(prev)))}`;
  return { now: totals(tx.filter(r => r.date.startsWith(month) && r.date <= today)).expense,
    before: totals(tx.filter(r => r.date.startsWith(prev) && r.date <= until)).expense };
}
// Quanto pôr de parte por mês até ao prazo (o mês atual conta). null se o prazo passou.
function goalPerMonth(total, goal, deadline, today) {
  if (deadline < today) return null;
  const months = (+deadline.slice(0, 4) - +today.slice(0, 4)) * 12 + +deadline.slice(5, 7) - +today.slice(5, 7) + 1;
  return Math.ceil(Math.max(0, goal - total) / months);
}
// Mesma nota, valor parecido (±10%), em 2 ou mais dos últimos 3 meses, sem conta mensal criada.
function repeated(tx, bills, today) {
  const month = today.slice(0, 7), recent = [0, -1, -2].map(n => addMonths(month, n)), groups = {};
  const known = new Set(bills.map(b => b.name.toLowerCase()));
  for (const r of tx) {
    const key = (r.note || '').trim().toLowerCase();
    if (r.type !== 'expense' || !key || r.bill || r.fuel || known.has(key) || !recent.includes(r.date.slice(0, 7))) continue;
    (groups[key] ||= []).push(r);
  }
  return Object.values(groups).flatMap(rows => {
    const last = rows.sort((a, b) => b.date.localeCompare(a.date))[0];
    const months = new Set(rows.filter(r => Math.abs(r.cents - last.cents) <= last.cents * .1).map(r => r.date.slice(0, 7)));
    return months.size >= 2 ? [last] : [];
  });
}

// Extrato bancário em CSV: cabeçalho com data, descrição e montante (ou débito/crédito).
function parseStatement(text) {
  const lines = String(text).replace(/^\ufeff/, '').split(/\r?\n/);
  const split = (line, sep) => {
    const out = ['']; let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (quoted && line[i + 1] === '"') { out[out.length - 1] += '"'; i++; } else quoted = !quoted; }
      else if (c === sep && !quoted) out.push('');
      else out[out.length - 1] += c;
    }
    return out.map(s => s.trim());
  };
  const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  let head = null, sep = ';', start = 0;
  for (let i = 0; i < lines.length && !head; i++) {
    for (const d of [';', '\t', ',']) {
      const cols = split(lines[i], d).map(plain);
      const at = re => cols.findIndex(c => re.test(c));
      const h = { date: at(/^dat[ae]/), desc: at(/descri|movimento$|^description/), amount: at(/^(montante|valor|quantia|importancia|amount)(?!.*data)/), debit: at(/^debito/), credit: at(/^credito/) };
      if (h.date >= 0 && h.desc >= 0 && (h.amount >= 0 || h.debit >= 0 || h.credit >= 0)) { head = h; sep = d; start = i + 1; break; }
    }
  }
  if (!head) return null;
  const money = v => {
    let s = String(v || '').replace(/[\s€]|EUR/gi, '');
    const sign = /^-|-$/.test(s) ? -1 : 1;
    s = s.replace(/^[+-]|-$/g, '');
    if (/^\d{1,3}(,\d{3})*\.\d{2}$/.test(s)) s = s.replace(/,/g, '');
    const c = parseCents(s);
    return c === null ? 0 : sign * c;
  };
  const seen = {}, rows = [];
  let skipped = 0;
  for (const line of lines.slice(start)) {
    if (!line.trim()) continue;
    const c = split(line, sep);
    const m = /^(\d{2})[-/.](\d{2})[-/.](\d{4})$/.exec(c[head.date] || '');
    const date = m ? `${m[3]}-${m[2]}-${m[1]}` : c[head.date];
    const value = head.amount >= 0 ? money(c[head.amount]) : Math.abs(money(c[head.credit])) - Math.abs(money(c[head.debit]));
    if (!isDate(date || '') || !value) { skipped++; continue; }
    const note = (c[head.desc] || '').slice(0, 80), key = `${date}|${value}|${note}`;
    let hash = 2166136261;
    for (const ch of key) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619) >>> 0;
    seen[key] = (seen[key] || 0) + 1; // dois cafés iguais no mesmo dia são dois movimentos
    rows.push({ id: `imp-${date}-${hash.toString(36)}-${seen[key]}`, date, type: value > 0 ? 'income' : 'expense', cents: Math.abs(value), note });
  }
  return { rows, skipped };
}

// Resumo para o assistente: sem NIF, fotos nem identificadores.
function assistantContext({ tx, bills, vaults, fuel, budgets = [] }, today) {
  const eur = c => (c / 100).toFixed(2);
  const clean = s => String(s || '').replace(/\b(?:NIF\s*)?\d{9}\b/gi, '').trim();
  const months = {};
  for (const r of tx) {
    const m = months[r.date.slice(0, 7)] ||= { income: 0, expense: 0, categories: {} };
    if (r.type === 'income') m.income += r.cents;
    else if (r.type === 'expense') { m.expense += r.cents; m.categories[r.category] = (m.categories[r.category] || 0) + r.cents; }
  }
  const s = monthStats(tx, bills, vaults, today);
  const funds = {};
  for (const v of vaults) { const k = `${v.kind === 'crypto' ? 'cripto' : 'poupança'}: ${clean(v.name)}`; funds[k] = (funds[k] || 0) + v.cents; }
  return JSON.stringify({
    hoje: today,
    mesAtual: { sobraPorDia: eur(s.perDay), saldo: eur(s.balance), previsaoDespesa: eur(s.forecast), contasPorPagar: eur(s.pending) },
    meses: Object.entries(months).sort().slice(-12).map(([mes, m]) => ({ mes, receitas: eur(m.income), despesas: eur(m.expense), categorias: Object.fromEntries(Object.entries(m.categories).map(([k, v]) => [k, eur(v)])) })),
    movimentosRecentes: [...tx].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 80).map(r => [r.date, r.type === 'income' ? 'receita' : 'despesa', r.category, eur(r.cents), clean(r.note)]),
    contas: bills.filter(b => !b.paid).map(b => [clean(b.name), eur(b.cents), b.due, b.repeat ? 'mensal' : '']),
    orcamentos: budgets.map(b => [b.name, eur(b.cents)]),
    cofres: Object.fromEntries(Object.entries(funds).map(([k, v]) => [k, eur(v)])),
    carros: Object.entries(fuelStats(fuel)).map(([carro, c]) => ({ carro, litrosPor100km: c.l100 && +c.l100.toFixed(2), euroPorKm: c.perKm && +(c.perKm / 100).toFixed(3) }))
  });
}

// Cópia de segurança: só entram campos conhecidos e válidos.
const str = (v, n = 80) => typeof v === 'string' && v.length <= n;
const int = v => Number.isSafeInteger(v) && Math.abs(v) <= 1e11;
const num = v => typeof v === 'number' && Number.isFinite(v);
const SCHEMA = {
  tx: { req: { type: v => v === 'income' || v === 'expense', cents: v => int(v) && v > 0, category: str, date: isDate },
    opt: { note: v => str(v, 200), sector: v => Object.hasOwn(SECTORS, v), nif: str, nifAsked: v => typeof v === 'boolean', vat: int, docId: v => str(v, 200), photo: str, bill: str, fuel: str } },
  bills: { req: { name: str, cents: v => int(v) && v > 0, due: isDate, category: str }, opt: { paid: v => typeof v === 'boolean', repeat: v => typeof v === 'boolean', anchor: v => int(v) && v >= 1 && v <= 31 } },
  budgets: { req: { name: str, cents: v => int(v) && v > 0 }, opt: {} },
  vaults: { req: { kind: v => v === 'save' || v === 'crypto', name: str, cents: int, date: isDate }, opt: { qty: num, goal: int, deadline: isDate } },
  fuel: { req: { date: isDate, car: str, km: v => num(v) && v > 0, litres: v => num(v) && v > 0, cents: v => int(v) && v > 0 }, opt: { full: v => typeof v === 'boolean', unit: v => v === 'L' || v === 'kWh' } }
};
function cleanBackup(data) {
  if (!data || data.app !== 'financas-neon') return null;
  const out = {};
  for (const [name, { req, opt }] of Object.entries(SCHEMA)) {
    out[name] = [];
    for (const r of Array.isArray(data[name]) ? data[name] : []) {
      if (!r || !/^[\w.~:@+-]{1,100}$/.test(r.id) || r.id === 'meta' || /^\.+$/.test(r.id)) continue;
      if (!Object.entries(req).every(([k, ok]) => ok(r[k]))) continue;
      const rec = { id: r.id };
      for (const k of Object.keys(req)) rec[k] = r[k];
      for (const [k, ok] of Object.entries(opt)) if (r[k] !== undefined && ok(r[k])) rec[k] = r[k];
      out[name].push(rec);
    }
  }
  return out;
}

globalThis.Core = { CATS, SECTORS, pad, isDate, daysIn, sum, parseCents, parseNum, parseKm, parseQR, totals, monthStats, fuelStats, irsEstimate, yearReview, toCSV, toICS, cleanBackup, assistantContext, slug, addMonths, nextDue, compareMonth, goalPerMonth, repeated, parseStatement };
})();
