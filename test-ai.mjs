import { randomUUID } from 'crypto';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const post = async (path, body, headers = {}) =>
  (await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })).json();

const a = await post('/api/eval/actors', { riders: 0, restaurants: 1, customers: 1, near: { lat: 9.45, lng: 77.8 } });
const auth = { Authorization: `Bearer ${a.customers[0].token}` };
const order = await post('/api/orders', { restaurant_id: a.restaurants[0].id, items: [{ name: 'Idli', qty: 2, price: 30 }] },
  { ...auth, 'Idempotency-Key': randomUUID() });
console.log(await post('/api/support/ask', { order_id: order.id, question: 'Where is my order?' }, auth));
