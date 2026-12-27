import { createHmac, randomUUID } from 'crypto';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const RIDERS = 100, ORDERS = 300, SPREAD_MS = 120000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let errors = 0;

async function call(path, token, body, headers = {}) {
  try {
    const res = await fetch(BASE + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
      body: typeof body === 'string' ? body : body && JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    if (res.status >= 500) errors++;
    return res.ok ? await res.json() : null;
  } catch { errors++; return null; }
}

const near = { lat: 9 + Math.random() * 4, lng: 77 + Math.random() * 2 };
const a = await call('/api/eval/actors', null, { riders: RIDERS, restaurants: 10, customers: 20, near, rider_capacity: 2 });
if (!a) throw new Error('Could not create actors');

const winners = new Map();   // order_id -> set of riders who were assigned it
let delivered = 0, placed = 0, overCapacity = 0, done = false;

async function rider(r) {
  let active = 0;
  while (!done) {
    await call(`/api/riders/${r.id}/location`, r.token, near);
    const res = await call(`/api/riders/${r.id}/offers`, r.token);
    for (const o of res?.offers || []) {
      const url = `/api/riders/${r.id}/offers/${o.offer_id}/accept`;
      // accept twice at the same moment: only one may succeed
      const results = await Promise.all([call(url, r.token, {}), call(url, r.token, {})]);
      for (const ok of results.filter(Boolean)) {
        if (!winners.has(ok.id)) winners.set(ok.id, []);
        winners.get(ok.id).push(r.id);
        if (++active > 2) overCapacity++;
        sleep(8000).then(async () => {
          await call(`/api/orders/${ok.id}/status`, r.token, { status: 'PICKED_UP' });
          active--;
          if (await call(`/api/orders/${ok.id}/status`, r.token, { status: 'DELIVERED' })) delivered++;
        });
      }
    }
    await sleep(3000);
  }
}

async function order(i) {
  await sleep((i / ORDERS) * SPREAD_MS);
  const c = a.customers[i % a.customers.length], shop = a.restaurants[i % a.restaurants.length];
  const o = await call('/api/orders', c.token, { restaurant_id: shop.id, items: [{ name: 'Meals', qty: 1, price: 100 }] },
    { 'Idempotency-Key': randomUUID() });
  if (!o) return;
  const raw = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', process.env.PAYMENT_WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex');
  await call('/api/payments/webhook', null, raw, { 'X-Signature': `t=${t},v1=${v1}` });
  await call(`/api/orders/${o.id}/status`, shop.token, { status: 'ACCEPTED' });
  if (await call(`/api/orders/${o.id}/status`, shop.token, { status: 'READY' })) placed++;
}

a.riders.forEach(rider);
const start = Date.now();
const report = setInterval(() => console.log(`ready ${placed}  assigned ${winners.size}  delivered ${delivered}`), 10000);
await Promise.all(Array.from({ length: ORDERS }, (_, i) => order(i)));
while (delivered < placed && Date.now() - start < 420000) await sleep(2000);
done = true; clearInterval(report);

console.log({
  orders_ready: placed, assigned: winners.size, delivered,
  double_assignments: [...winners.values()].filter(w => w.length > 1).length,
  over_capacity: overCapacity, server_errors: errors,
  seconds: Math.round((Date.now() - start) / 1000),
});
process.exit(0);
