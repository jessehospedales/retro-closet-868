/* ============================================================
   IMPORT-ARTLIST.JS — one-off: load Artlist kit images into Airtable
   ============================================================
   Reads data/artlist-images.json (Artlist image links) and creates one row per
   image in the "Artlist Images" table. Airtable copies each image from Artlist
   into its own storage. Rows whose Ref already exists are skipped, so it is
   safe to run twice. Protected by SYNC_SECRET (?key=...).
   ============================================================ */
const path = require('path');
const fs = require('fs');

const BASE_ID = 'appOvsTaUDIkXqF17';
const TABLE = 'tbldDemQsG1aOjAwE'; // Artlist Images

exports.handler = async (event) => {
  const key = (event.queryStringParameters || {}).key || '';
  if (!process.env.SYNC_SECRET || key !== process.env.SYNC_SECRET) {
    return { statusCode: 401, body: 'Not authorised' };
  }
  const apiKey = process.env.AIRTABLE_API_KEY;
  const H = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };

  const images = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/artlist-images.json'), 'utf8'));

  // Existing refs
  const have = new Set();
  let offset = null;
  do {
    const u = new URL(`https://api.airtable.com/v0/${BASE_ID}/${TABLE}`);
    u.searchParams.append('fields[]', 'Ref');
    if (offset) u.searchParams.set('offset', offset);
    const r = await fetch(u, { headers: H });
    const d = await r.json();
    (d.records || []).forEach((rec) => have.add(rec.fields.Ref));
    offset = d.offset || null;
  } while (offset);

  const todo = images.filter((i) => !have.has(i.ref));
  let created = 0;
  for (let i = 0; i < todo.length; i += 10) {
    const records = todo.slice(i, i + 10).map((img) => ({
      fields: { Ref: img.ref, Created: img.created, Image: [{ url: img.url, filename: `${img.ref}.png` }] },
    }));
    const r = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${TABLE}`, {
      method: 'POST', headers: H, body: JSON.stringify({ records }),
    });
    if (!r.ok) return { statusCode: 500, body: `Airtable ${r.status}: ${await r.text()}` };
    created += records.length;
    await new Promise((res) => setTimeout(res, 250)); // stay under Airtable's 5 req/s
  }
  return { statusCode: 200, body: JSON.stringify({ total: images.length, alreadyThere: have.size, created }) };
};
