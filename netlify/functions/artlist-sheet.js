/* Admin-only contact sheet of the "Artlist Images" table, for matching kit
   images to jerseys. Protected by SYNC_SECRET (?key=...). ?from=1&to=40 picks a range. */
const BASE_ID = 'appOvsTaUDIkXqF17';
const TABLE = 'tbldDemQsG1aOjAwE';

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  if (!process.env.SYNC_SECRET || q.key !== process.env.SYNC_SECRET) return { statusCode: 401, body: 'Not authorised' };
  const H = { Authorization: `Bearer ${process.env.AIRTABLE_API_KEY}` };
  const rows = [];
  let offset = null;
  do {
    const u = new URL(`https://api.airtable.com/v0/${BASE_ID}/${TABLE}`);
    if (offset) u.searchParams.set('offset', offset);
    const d = await (await fetch(u, { headers: H })).json();
    rows.push(...(d.records || []));
    offset = d.offset || null;
  } while (offset);
  rows.sort((a, b) => (a.fields.Ref || '').localeCompare(b.fields.Ref || ''));
  const from = Number(q.from) || 1, to = Number(q.to) || rows.length;
  const cells = rows.slice(from - 1, to).map((r) => {
    const a = (r.fields.Image || [])[0];
    const src = a ? (a.thumbnails?.large?.url || a.url) : '';
    return `<figure><img src="${src}"><figcaption>${r.fields.Ref} ${r.fields.Kit || ''}</figcaption></figure>`;
  }).join('');
  const html = `<!doctype html><meta name=viewport content="width=device-width"><style>
body{margin:0;font:bold 15px sans-serif;display:grid;grid-template-columns:repeat(${Number(q.cols) || 6},1fr);gap:4px;background:#111}
figure{margin:0;background:#fff}img{width:100%;height:auto;display:block}figcaption{padding:2px 4px;color:#000;background:#ff0}</style>${cells}`;
  return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: html };
};
