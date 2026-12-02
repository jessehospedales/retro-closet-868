const test = require('node:test');
const assert = require('node:assert');
const { planSync, sizeKey, isWebhookCall } = require('../netlify/functions/sync-loyverse');

test('isWebhookCall tells Loyverse webhooks apart from cron/manual runs', () => {
  const hook = JSON.stringify({ merchant_id: 'm1', type: 'inventory_levels.update', inventory_levels: [] });
  assert.equal(isWebhookCall({ httpMethod: 'POST', body: hook }), true);
  assert.equal(isWebhookCall({ httpMethod: 'GET', body: '' }), false); // Vercel cron
  assert.equal(isWebhookCall({ httpMethod: 'POST', body: '' }), false);
  assert.equal(isWebhookCall({ httpMethod: 'POST', body: 'not json' }), false);
});

test('sizeKey maps Loyverse size names and ignores kids sizes', () => {
  assert.equal(sizeKey('small'), 's');
  assert.equal(sizeKey('Medium'), 'm');
  assert.equal(sizeKey('xl'), 'xl');
  assert.equal(sizeKey('2XL'), 'xxl');
  assert.equal(sizeKey('kids 26'), null);
});

const items = [
  { id: 'L1', item_name: 'Kit One', variants: [
    { variant_id: 'v1', option1_value: 'small' },
    { variant_id: 'v2', option1_value: 'medium' },
    { variant_id: 'v3', option1_value: 'kids 26' },
  ] },
  { id: 'L2', item_name: 'Kit Two', variants: [{ variant_id: 'v4', option1_value: 'large' }] },
];
const inventory = [
  { variant_id: 'v1', in_stock: 2 }, { variant_id: 'v2', in_stock: 3 },
  { variant_id: 'v3', in_stock: 5 }, { variant_id: 'v4', in_stock: -1 },
];

test('updates linked jerseys, holds back pending web orders, creates new ones', () => {
  const products = [
    { id: 'recA', fields: { Name: 'Kit One', loyverse_item_id: 'L1', stock_s: 0, stock_m: 0 } },
    { id: 'recOld', fields: { Name: 'Unlinked', stock_m: 4 } },
    { id: 'recGone', fields: { Name: 'Deleted kit', loyverse_item_id: 'LX', stock_l: 2, stock_quantity: 2 } },
  ];
  const orders = [
    { fields: { Status: 'New', 'Placed At': new Date().toISOString(), Lines: JSON.stringify([{ id: 'recA', size: 'M', qty: 1 }]) } },
    { fields: { Status: 'Fulfilled', Lines: JSON.stringify([{ id: 'recA', size: 'S', qty: 1 }]) } },
  ];
  const { updates, creates } = planSync({ items, inventory, products, orders, defaultPrice: 299 });

  const a = updates.find((u) => u.id === 'recA');
  assert.equal(a.fields.stock_s, 2);
  assert.equal(a.fields.stock_m, 2); // 3 in Loyverse − 1 pending web order
  assert.equal(a.fields.stock_quantity, 4);
  assert.ok(!updates.find((u) => u.id === 'recOld'), 'unlinked jerseys untouched');
  const gone = updates.find((u) => u.id === 'recGone');
  assert.equal(gone.fields.stock_l, 0);

  assert.equal(creates.length, 1);
  assert.equal(creates[0].fields.Name, 'Kit Two');
  assert.equal(creates[0].fields.price_ttd, 299);
  assert.equal(creates[0].fields.stock_l, 0); // negative Loyverse stock → 0
});
