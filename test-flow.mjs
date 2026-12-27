import { createHmac, randomUUID } from 'crypto';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const call = async (step, path, { token, body, headers = {}, raw } = {}) => {
  const res = await fetch(BASE + path, {
    method: body || raw ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: raw ?? (body && JSON.stringify(body)),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${step} FAILED: ${res.status} ${JSON.stringify(data)}`);
  console.log('OK  ', step);
  return data;
};

// a random spot, so riders from earlier runs don't get the offer
const near = { lat: 9 + Math.random() * 4, lng: 77 + Math.random() * 2 };
const a = await call('create actors', '/api/eval/actors', { body: { riders: 1, restaurants: 1, customers: 1, near } });
const [rider] = a.riders, [shop] = a.restaurants, [cust] = a.customers;

const order = await call('place order', '/api/orders', {
  token: cust.token,
  headers: { 'Idempotency-Key': randomUUID() },
  body: { restaurant_id: shop.id, items: [{ name: 'Dosa', qty: 2, price: 60 }] },
});

const raw = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex');
await call('payment webhook', '/api/payments/webhook', { raw, headers: { 'X-Signature': `t=${t},v1=${v1}` } });

const status = (s, who) => call(s, `/api/orders/${order.id}/status`, { token: who.token, body: { status: s } });
await status('ACCEPTED', shop);
await status('READY', shop);
await call('rider location', `/api/riders/${rider.id}/location`, { token: rider.token, body: near });

let offers = [];
for (let i = 0; i < 20 && !offers.length; i++) {
  await new Promise(r => setTimeout(r, 1000));
  ({ offers } = await call('check offers', `/api/riders/${rider.id}/offers`, { token: rider.token }));
}
if (!offers.length) throw new Error('No offer arrived');

await call('accept offer', `/api/riders/${rider.id}/offers/${offers[0].offer_id}/accept`, { token: rider.token, body: {} });
await status('PICKED_UP', rider);
await status('DELIVERED', rider);
console.log('\nFULL FLOW PASSED');
