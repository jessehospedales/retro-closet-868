/* One-off admin job: copy images from the "Artlist Images" table onto jerseys.
   data/image-map.json rows are [loyverse_item_id, frontRef, backRef]. Only fills
   image_front_file / image_back_file where they are still empty. ?key=SYNC_SECRET */
const fs = require('fs');
const path = require('path');
const BASE_ID = 'appOvsTaUDIkXqF17';
const PRODUCTS = 'tblWjg7NqsZvK0otW';
const IMAGES = 'tbldDemQsG1aOjAwE';

async function all(table, H) {
  const out = []; let offset = null;
  do {
    const u = new URL(`https://api.airtable.com/v0/${BASE_ID}/${table}`);
    if (offset) u.searchParams.set('offset', offset);
    const d = await (await fetch(u, { headers: H })).json();
    out.push(...(d.records || [])); offset = d.offset || null;
  } while (offset);
  return out;
}

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  if (!process.env.SYNC_SECRET || q.key !== process.env.SYNC_SECRET) return { statusCode: 401, body: 'Not authorised' };
  const H = { Authorization: `Bearer ${process.env.AIRTABLE_API_KEY}`, 'Content-Type': 'application/json' };
  const map = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/image-map.json'), 'utf8'));
  const [products, images] = await Promise.all([all(PRODUCTS, H), all(IMAGES, H)]);
  const byRef = {};
  for (const r of images) { const a = (r.fields.Image || [])[0]; if (a) byRef[r.fields.Ref] = a; }
  const byLid = {};
  for (const p of products) if (p.fields.loyverse_item_id) byLid[p.fields.loyverse_item_id] = p;
  const att = (ref) => (byRef[ref] ? [{ url: byRef[ref].url, filename: `${ref}.png` }] : null);

  const updates = []; const missing = [];
  for (const [lid, front, back] of map) {
    const p = byLid[lid];
    if (!p) { missing.push(lid); continue; }
    const fields = {};
    if (front && !p.fields.image_url_front && !(p.fields.image_front_file || []).length && att(front)) fields.image_front_file = att(front);
    if (back && !p.fields.image_url_back && !(p.fields.image_back_file || []).length && att(back)) fields.image_back_file = att(back);
    if (Object.keys(fields).length) updates.push({ id: p.id, fields });
  }
  for (let i = 0; i < updates.length; i += 10) {
    const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${PRODUCTS}`, { method: 'PATCH', headers: H, body: JSON.stringify({ records: updates.slice(i, i + 10) }) });
    if (!r.ok) return { statusCode: 500, body: await r.text() };
    await new Promise((res) => setTimeout(res, 250));
  }
  return { statusCode: 200, body: JSON.stringify({ updated: updates.length, missing }) };
};
