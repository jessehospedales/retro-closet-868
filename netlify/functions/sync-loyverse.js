/* ============================================================
   SYNC-LOYVERSE.JS — copy stock from Loyverse into Airtable
   ============================================================
   Loyverse is the master stock list. The website reads stock from Airtable
   (stock_xs … stock_xxl on the Products table). This function makes Airtable
   match Loyverse:

   1. Reads every item, size and stock count from Loyverse.
   2. For each Airtable jersey with a `loyverse_item_id`, writes the per-size
      stock. Website orders that are not in Loyverse yet (Status "New" or
      "Paid", placed in the last 14 days) are held back, so a kit sold online
      is not put back on sale before it has been entered in Loyverse.
   3. Loyverse items with no Airtable jersey yet get a new jersey row at
      DEFAULT_PRICE_TTD (TT$299 unless set). The website only shows a jersey
      once it has a front image, so new rows stay hidden until an image is
      added.
   4. Jerseys linked to an item that was deleted in Loyverse are set to 0.
   Airtable jerseys with no `loyverse_item_id` are left untouched.

   Kids sizes (e.g. "kids 26") are ignored: the website has no kids sizes.

   Triggers:
   - Vercel cron (see vercel.json), daily.
   - Loyverse webhook on stock changes (set up once with ?register=1).
   Every call needs the secret: header `Authorization: Bearer <SYNC_SECRET>`
   or query `?key=<SYNC_SECRET>`. CRON_SECRET is accepted too (Vercel cron
   sends it automatically).

   Env: LOYVERSE_TOKEN, AIRTABLE_API_KEY, SYNC_SECRET (or CRON_SECRET),
        DEFAULT_PRICE_TTD (optional, default 299).
   Add ?dry=1 to see what would change without writing anything.
   ============================================================ */

const BASE_ID = 'appOvsTaUDIkXqF17';
const PRODUCTS_TABLE = 'tblWjg7NqsZvK0otW';
const ORDERS_TABLE = 'tbl7mY2r8TUhWBVgE';
const LOYVERSE = 'https://api.loyverse.com/v1.0';
const SIZE_KEYS = ['xs', 's', 'm', 'l', 'xl', 'xxl'];
const PENDING_DAYS = 14;

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const reply = (statusCode, body) => ({ statusCode, headers: JSON_HEADERS, body: JSON.stringify(body) });

// "small" → "s", "XL" → "xl", "2XL" → "xxl", "kids 26" → null
function sizeKey(value) {
  const v = String(value || '').trim().toLowerCase().replace(/[\s-]+/g, ' ');
  const map = {
    xs: 'xs', 'extra small': 'xs', 'x small': 'xs',
    s: 's', small: 's', sm: 's',
    m: 'm', medium: 'm', med: 'm',
    l: 'l', large: 'l', lg: 'l',
    xl: 'xl', 'extra large': 'xl', 'x large': 'xl',
    xxl: 'xxl', '2xl': 'xxl', 'xx large': 'xxl', '2x large': 'xxl',
  };
  return map[v] || null;
}

function authorised(event) {
  const secrets = [process.env.SYNC_SECRET, process.env.CRON_SECRET].filter(Boolean);
  if (secrets.length === 0) return false;
  const h = event.headers || {};
  const auth = h.authorization || h.Authorization || '';
  const key = (event.queryStringParameters || {}).key || '';
  return secrets.some((s) => auth === `Bearer ${s}` || key === s);
}

async function loyverseAll(path, listKey, token) {
  const out = [];
  let cursor = null;
  do {
    const u = new URL(LOYVERSE + path);
    u.searchParams.set('limit', '250');
    if (cursor) u.searchParams.set('cursor', cursor);
    const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Loyverse ${path} ${res.status}: ${await res.text()}`);
    const data = await res.json();
    out.push(...(data[listKey] || []));
    cursor = data.cursor || null;
  } while (cursor);
  return out;
}

async function airtableAll(table, params, apiKey) {
  const out = [];
  let offset = null;
  do {
    const u = new URL(`https://api.airtable.com/v0/${BASE_ID}/${table}`);
    for (const [k, v] of params) u.searchParams.append(k, v);
    u.searchParams.set('pageSize', '100');
    if (offset) u.searchParams.set('offset', offset);
    const res = await fetch(u, { headers: { Authorization: `Bearer ${apiKey}` } });
    if (!res.ok) throw new Error(`Airtable ${table} ${res.status}: ${await res.text()}`);
    const data = await res.json();
    out.push(...data.records);
    offset = data.offset || null;
  } while (offset);
  return out;
}

async function airtableWrite(method, records, apiKey) {
  for (let i = 0; i < records.length; i += 10) {
    const res = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${PRODUCTS_TABLE}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, ...JSON_HEADERS },
      body: JSON.stringify({ records: records.slice(i, i + 10), typecast: true }),
    });
    if (!res.ok) throw new Error(`Airtable ${method} ${res.status}: ${await res.text()}`);
  }
}

// Website orders not yet in Loyverse → { airtableRecordId: { m: 1, ... } }
function pendingReservations(orders) {
  const cutoff = Date.now() - PENDING_DAYS * 24 * 3600 * 1000;
  const held = {};
  for (const o of orders) {
    const f = o.fields;
    if (!['New', 'Paid'].includes(f.Status)) continue;
    if (f['Placed At'] && Date.parse(f['Placed At']) < cutoff) continue;
    let lines = [];
    try { lines = JSON.parse(f.Lines || '[]'); } catch { continue; }
    for (const line of lines) {
      const k = sizeKey(line.size);
      if (!line.id || !k) continue;
      held[line.id] = held[line.id] || {};
      held[line.id][k] = (held[line.id][k] || 0) + (Number(line.qty) || 0);
    }
  }
  return held;
}

// Pure planner: works out every Airtable change. Exported for tests.
function planSync({ items, inventory, products, orders, defaultPrice }) {
  const stockByVariant = {};
  for (const row of inventory) {
    stockByVariant[row.variant_id] = (stockByVariant[row.variant_id] || 0) + (Number(row.in_stock) || 0);
  }

  const itemStock = {}; // loyverse item id → { s: n, ... }
  const liveItems = items.filter((it) => !it.deleted_at);
  for (const it of liveItems) {
    const sizes = {};
    for (const v of it.variants || []) {
      if (v.deleted_at) continue;
      const k = sizeKey(v.option1_value);
      if (!k) continue;
      sizes[k] = (sizes[k] || 0) + Math.max(0, Math.floor(stockByVariant[v.variant_id] || 0));
    }
    itemStock[it.id] = sizes;
  }

  const held = pendingReservations(orders);
  const linked = new Set();
  const updates = [];

  for (const p of products) {
    const lid = (p.fields.loyverse_item_id || '').trim();
    if (!lid) continue;
    linked.add(lid);
    const src = itemStock[lid] || {}; // missing → item deleted in Loyverse → all 0
    const hold = held[p.id] || {};
    const fields = {};
    let total = 0;
    for (const k of SIZE_KEYS) {
      const n = Math.max(0, (src[k] || 0) - (hold[k] || 0));
      total += n;
      if ((p.fields[`stock_${k}`] || 0) !== n) fields[`stock_${k}`] = n;
    }
    if ((p.fields.stock_quantity || 0) !== total) fields.stock_quantity = total;
    if (Object.keys(fields).length) updates.push({ id: p.id, fields, name: p.fields.Name });
  }

  const creates = [];
  for (const it of liveItems) {
    if (linked.has(it.id)) continue;
    const src = itemStock[it.id] || {};
    const fields = { Name: it.item_name, loyverse_item_id: it.id, price_ttd: defaultPrice, in_stock: true };
    let total = 0;
    for (const k of SIZE_KEYS) {
      fields[`stock_${k}`] = src[k] || 0;
      total += src[k] || 0;
    }
    fields.stock_quantity = total;
    creates.push({ fields });
  }

  return { updates, creates };
}

// True when Loyverse called us (POST with a webhook payload), not cron/manual.
function isWebhookCall(event) {
  if ((event.httpMethod || '').toUpperCase() !== 'POST' || !event.body) return false;
  try {
    const b = JSON.parse(event.body);
    return Boolean(b && (b.type || b.inventory_levels || b.merchant_id));
  } catch {
    return false;
  }
}

async function registerWebhook(token, selfUrl) {
  // Don't create a second copy if this URL is already registered.
  const list = await fetch(`${LOYVERSE}/webhooks`, { headers: { Authorization: `Bearer ${token}` } });
  if (list.ok) {
    const existing = ((await list.json()).webhooks || []).find(
      (w) => w.url === selfUrl && w.type === 'inventory_levels.update'
    );
    if (existing) return { status: 200, alreadyRegistered: true, body: existing };
  }
  const res = await fetch(`${LOYVERSE}/webhooks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...JSON_HEADERS },
    body: JSON.stringify({ url: selfUrl, type: 'inventory_levels.update', status: 'ENABLED' }),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

exports.handler = async (event) => {
  if (!authorised(event)) return reply(401, { error: 'Not authorised' });

  const token = process.env.LOYVERSE_TOKEN;
  const apiKey = process.env.AIRTABLE_API_KEY;
  if (!token || !apiKey) return reply(500, { error: 'LOYVERSE_TOKEN or AIRTABLE_API_KEY not set' });

  const q = event.queryStringParameters || {};
  const dry = q.dry === '1';

  try {
    if (q.register === '1') {
      // One-time: ask Loyverse to call this endpoint whenever stock changes.
      const host = (event.headers || {}).host;
      const selfUrl = `https://${host}/api/sync-loyverse?key=${encodeURIComponent(process.env.SYNC_SECRET || '')}`;
      return reply(200, await registerWebhook(token, selfUrl));
    }

    const [items, inventory, products, orders] = await Promise.all([
      loyverseAll('/items', 'items', token),
      loyverseAll('/inventory', 'inventory_levels', token),
      airtableAll(PRODUCTS_TABLE, [], apiKey),
      airtableAll(ORDERS_TABLE, [['filterByFormula', "OR({Status}='New',{Status}='Paid')"]], apiKey),
    ]);

    const defaultPrice = Number(process.env.DEFAULT_PRICE_TTD) || 299;
    const plan = planSync({ items, inventory, products, orders, defaultPrice });
    const { updates } = plan;
    // A Loyverse webhook call (POST with a webhook body) only updates stock.
    // Several stock changes can arrive at once and run in parallel; if each
    // one created rows for new Loyverse items, the same kit could be added
    // twice. New kits are created by the daily cron / manual runs instead.
    const fromWebhook = isWebhookCall(event);
    const creates = fromWebhook ? [] : plan.creates;

    if (!dry) {
      await airtableWrite('PATCH', updates.map(({ id, fields }) => ({ id, fields })), apiKey);
      await airtableWrite('POST', creates, apiKey);
    }

    return reply(200, {
      dry,
      source: fromWebhook ? 'webhook' : 'manual/cron',
      loyverseItems: items.length,
      updated: updates.length,
      created: creates.length,
      updates: updates.map((u) => ({ name: u.name, ...u.fields })),
      created_items: creates.map((c) => [c.fields.loyverse_item_id, c.fields.Name, c.fields.stock_quantity]),
    });
  } catch (err) {
    console.error('[sync-loyverse]', err);
    return reply(500, { error: err.message });
  }
};

exports.planSync = planSync;
exports.sizeKey = sizeKey;
exports.isWebhookCall = isWebhookCall;
