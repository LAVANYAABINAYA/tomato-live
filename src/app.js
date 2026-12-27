import express from 'express';
import jwt from 'jsonwebtoken';
import swagger from 'swagger-ui-express';
import { z } from 'zod';
import { randomUUID as id, createHash, createHmac, timingSafeEqual, scryptSync, randomBytes } from 'crypto';
import { q, tx, migrate } from './db.js';
import { startWorker, km } from './dispatch.js';
import { addSupport } from './support.js';

const { JWT_SECRET, PAYMENT_WEBHOOK_SECRET: WH } = process.env;
if (!JWT_SECRET || !WH) throw new Error('Missing secrets');
const app = express();
const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const h = fn => (req, res, next) => fn(req, res).catch(next);
const token = u => jwt.sign({ sub: u.id, role: u.role }, JWT_SECRET, { expiresIn: '7d' });
const auth = (...roles) => (req, res, next) => {
  try { req.user = jwt.verify(req.headers.authorization?.split(' ')[1] || req.query.token, JWT_SECRET); }
  catch { fail(401, 'UNAUTHORIZED', 'Invalid token'); }
  if (roles.length && !roles.includes(req.user.role)) fail(403, 'FORBIDDEN', 'Wrong role');
  next();
};
const hash = (pw, salt = randomBytes(16).toString('hex')) => salt + ':' + scryptSync(pw, salt, 32).toString('hex');
const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const view = o => ({ id: o.id, status: o.status, total: o.total, paid: o.paid, rider_id: o.rider_id, restaurant_id: o.restaurant_id });

app.post('/api/payments/webhook', express.raw({ type: '*/*' }), h(async (req, res) => {
  const m = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(req.get('X-Signature') || '');
  if (!m || Math.abs(Date.now()/1000 - m[1]) > 300) fail(401, 'BAD_SIGNATURE', 'Invalid signature');
  const mac = createHmac('sha256', WH).update(`${m[1]}.`).update(req.body).digest();
  if (!timingSafeEqual(mac, Buffer.from(m[2], 'hex'))) fail(401, 'BAD_SIGNATURE', 'Invalid signature');
  const ev = z.object({ id: z.string(), type: z.string(), data: z.object({ order_id: z.string(), amount: z.number() }) })
    .parse(JSON.parse(req.body));
  const duplicate = await tx(async c => {
    if (!(await q('insert into events values($1) on conflict do nothing returning id', [ev.id], c)).length) return true;
    if (ev.type !== 'payment.succeeded') return false;
    const r = await q('update orders set paid=true where id=$1 and total=$2 returning id', [ev.data.order_id, ev.data.amount], c);
    if (!r.length) fail(422, 'PAYMENT_MISMATCH', 'Unknown order or wrong amount');
    return false;
  });
  res.json({ ok: true, duplicate });
}));
app.use(express.json({ limit: '20kb' }));

const creds = z.object({ email: z.string().email(), password: z.string().min(8) });
app.post('/api/auth/register', h(async (req, res) => {
  const b = creds.extend({ role: z.enum(['customer','restaurant','rider']), lat: z.number().optional(), lng: z.number().optional() }).parse(req.body);
  const [u] = await q('insert into users(id,role,email,pass,lat,lng) values($1,$2,$3,$4,$5,$6) on conflict do nothing returning *',
    [id(), b.role, b.email, hash(b.password), b.lat, b.lng]);
  if (!u) fail(409, 'EMAIL_TAKEN', 'Email already used');
  res.status(201).json({ id: u.id, token: token(u) });
}));
app.post('/api/auth/login', h(async (req, res) => {
  const b = creds.parse(req.body);
  const [u] = await q('select * from users where email=$1', [b.email]);
  if (!u || hash(b.password, u.pass.split(':')[0]) !== u.pass) fail(401, 'BAD_LOGIN', 'Wrong email or password');
  res.json({ id: u.id, token: token(u) });
}));

if (process.env.EVAL_HOOKS === 'true') app.post('/api/eval/actors', h(async (req, res) => {
  const n = z.number().int().min(0).max(500);
  const b = z.object({ riders: n, restaurants: n, customers: n, near: point, rider_capacity: z.number().int().min(1).default(2) }).parse(req.body);
  const make = (role, count) => Promise.all(Array.from({ length: count }, async () => {
    const u = { id: id(), role };
    await q('insert into users(id,role,capacity,lat,lng,seen) values($1,$2,$3,$4,$5,now())',
      [u.id, role, b.rider_capacity, b.near.lat, b.near.lng]);
    return { id: u.id, token: token(u), ...(role === 'rider' && { capacity: b.rider_capacity }) };
  }));
  res.json({ riders: await make('rider', b.riders), restaurants: await make('restaurant', b.restaurants), customers: await make('customer', b.customers) });
}));

app.post('/api/orders', auth('customer'), h(async (req, res) => {
  const key = req.get('Idempotency-Key') || fail(400, 'NO_KEY', 'Idempotency-Key required');
  const b = z.object({ restaurant_id: z.string(), items: z.array(z.object({ name: z.string(), qty: z.number().int().positive(), price: z.number().int().positive() })).min(1),
    lat: z.number().optional(), lng: z.number().optional() }).parse(req.body);
  const [r] = await q("select * from users where id=$1 and role='restaurant' and lat is not null", [b.restaurant_id]);
  if (!r) fail(422, 'BAD_RESTAURANT', 'Restaurant not found');
  const sum = createHash('sha256').update(JSON.stringify(b)).digest('hex');
  const total = b.items.reduce((s, i) => s + i.qty * i.price, 0);
  const [made] = await q(`insert into orders(id,customer_id,restaurant_id,total,items,lat,lng,idem,body_hash)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict(customer_id,idem) do nothing returning *`,
    [id(), req.user.sub, r.id, total, JSON.stringify(b.items), b.lat ?? r.lat, b.lng ?? r.lng, key, sum]);
  const o = made || (await q('select * from orders where customer_id=$1 and idem=$2', [req.user.sub, key]))[0];
  if (o.body_hash !== sum) fail(409, 'KEY_REUSED', 'Key used with a different body');
  res.status(made ? 201 : 200).json(view(o));
}));

const NEXT = { PLACED: ['ACCEPTED','CANCELLED'], ACCEPTED: ['READY','CANCELLED'], READY: ['PICKED_UP','CANCELLED'], PICKED_UP: ['DELIVERED'] };
app.post('/api/orders/:id/status', auth(), h(async (req, res) => {
  const { status } = z.object({ status: z.enum(['ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED']) }).parse(req.body);
  const { sub, role } = req.user;
  res.on('finish', () => { if (status === 'READY') startWorker(); });
  res.json(await tx(async c => {
    const [o] = await q('select * from orders where id=$1 for update', [req.params.id], c);
    if (!o) fail(404, 'NOT_FOUND', 'No such order');
    const mine = { restaurant: o.restaurant_id, rider: o.rider_id, customer: o.customer_id }[role] === sub;
    const may = role === 'admin' || (mine && {
      restaurant: ['ACCEPTED','READY'].includes(status) || (status === 'CANCELLED' && o.status !== 'READY'),
      rider: ['PICKED_UP','DELIVERED'].includes(status),
      customer: status === 'CANCELLED' && o.status === 'PLACED' }[role]);
    if (!may) fail(403, 'FORBIDDEN', 'Not allowed');
    if (!NEXT[o.status]?.includes(status)) fail(409, 'ILLEGAL_TRANSITION', `${o.status} to ${status}`);
    if (status === 'ACCEPTED' && !o.paid) fail(409, 'NOT_PAID', 'Payment pending');
    if (status === 'PICKED_UP' && !o.rider_id) fail(409, 'NO_RIDER', 'No rider assigned');
    const [u] = await q(`update orders set status=$2, ready_at=case when $2='READY' then now() else ready_at end where id=$1 returning *`, [o.id, status], c);
    if (status === 'READY') await q('insert into jobs(order_id) values($1) on conflict do nothing', [o.id], c);
    if (status === 'CANCELLED') await q("update offers set status='EXPIRED' where order_id=$1 and status='PENDING'", [o.id], c);
    return view(u);
  }));
}));

const self = req => { if (req.params.id !== req.user.sub) fail(403, 'FORBIDDEN', 'Not your account'); return req.user.sub; };
app.post('/api/riders/:id/location', auth('rider'), h(async (req, res) => {
  const p = point.parse(req.body);
  await q('update users set lat=$2,lng=$3,seen=now() where id=$1', [self(req), p.lat, p.lng]);
  res.json({ ok: true });
}));
app.get('/api/riders/:id/offers', auth('rider'), h(async (req, res) => {
  res.json({ offers: await q("select id offer_id, order_id from offers where rider_id=$1 and status='PENDING' and expires_at>now()", [self(req)]) });
}));
app.post('/api/riders/:id/offers/:offerId/accept', auth('rider'), h(async (req, res) => {
  const rider = self(req);
  res.json(await tx(async c => {
    const [f] = await q('select order_id from offers where id=$1 and rider_id=$2', [req.params.offerId, rider], c);
    if (!f) fail(404, 'NOT_FOUND', 'No such offer');
    await q('select 1 from orders where id=$1 for update', [f.order_id], c);
    const ok = await q("update offers set status='ACCEPTED' where id=$1 and status='PENDING' and expires_at>now() returning id", [req.params.offerId], c);
    if (!ok.length) fail(409, 'OFFER_EXPIRED', 'Offer no longer available');
    const [o] = await q("update orders set rider_id=$2 where id=$1 and rider_id is null and status='READY' returning *", [f.order_id, rider], c);
    if (!o) fail(409, 'ALREADY_ASSIGNED', 'Order unavailable');
    return view(o);
  }));
}));

async function load(req) {
  const [o] = await q('select * from orders where id=$1', [req.params.id]);
  const { sub, role } = req.user;
  if (!o || (role !== 'admin' && ![o.customer_id, o.restaurant_id, o.rider_id].includes(sub))) fail(404, 'NOT_FOUND', 'No such order');
  return o;
}
app.get('/api/orders/:id', auth(), h(async (req, res) => res.json(view(await load(req)))));
app.get('/api/orders/:id/track', auth(), h(async (req, res) => {
  await load(req);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  let last, timer, open = true;
  req.on('close', () => { open = false; clearTimeout(timer); });
  const send = async () => {
    try {
      const o = await load(req);
      const [r] = await q('select lat,lng from users where id=$1', [o.rider_id]);
      const [s] = await q('select lat,lng from users where id=$1', [o.restaurant_id]);
      let eta = null;
      if (r && !['DELIVERED','CANCELLED'].includes(o.status)) {
        const d = o.status === 'PICKED_UP' ? km(r.lat, r.lng, o.lat, o.lng) : km(r.lat, r.lng, s.lat, s.lng) + km(s.lat, s.lng, o.lat, o.lng);
        eta = Math.ceil(d / 20 * 3600);
      }
      const data = JSON.stringify({ ...view(o), rider: r || null, eta_seconds: eta });
      if (open) res.write(data !== last ? `data: ${data}\n\n` : ': ping\n\n');
      last = data;
    } catch (e) { console.error(e); }
    if (open) timer = setTimeout(send, 1000);
  };
  send();
}));

addSupport(app, { auth, h, load });

const paths = {};
for (const [m, p] of app._router.stack.filter(l => l.route).map(l => [Object.keys(l.route.methods)[0], l.route.path])) {
  const key = p.replace(/:(\w+)/g, '{$1}');
  (paths[key] ||= {})[m] = { parameters: [...p.matchAll(/:(\w+)/g)].map(x => ({ name: x[1], in: 'path', required: true, schema: { type: 'string' } })),
    responses: { 200: { description: 'OK' } } };
}
app.use('/docs', swagger.serve, swagger.setup({ openapi: '3.0.0', info: { title: 'Tomato Live', version: '1' }, paths }));
app.use((e, req, res, next) => {
  const status = e instanceof z.ZodError || e instanceof SyntaxError ? 400 : e.status || 500;
  if (status === 500) console.error(e);
  res.status(status).json({ error: { code: e.code && status !== 500 ? e.code : status === 400 ? 'INVALID_INPUT' : 'INTERNAL', message: status === 500 ? 'Server error' : e.message } });
});

await migrate();
const { ADMIN_EMAIL: ae, ADMIN_PASSWORD: ap } = process.env;
if (ae && ap) await q("insert into users(id,role,email,pass) values($1,'admin',$2,$3) on conflict do nothing", [id(), ae, hash(ap)]);
startWorker();
app.listen(process.env.PORT || 3000);
