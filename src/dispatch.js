import { randomUUID } from 'crypto';
import { q, tx } from './db.js';
const RADIUS_KM = 5;
export const km = (a, b, c, d) => {
  const r = x => x * Math.PI / 180;
  const h = Math.sin(r(c-a)/2)**2 + Math.cos(r(a))*Math.cos(r(c))*Math.sin(r(d-b)/2)**2;
  return 12742 * Math.asin(Math.sqrt(h));
};
// one job per transaction; SKIP LOCKED lets several workers run safely
const step = () => tx(async c => {
  const [job] = await q('select * from jobs where run_at<=now() order by run_at limit 1 for update skip locked', [], c);
  if (!job) return false;
  const later = s => q('update jobs set run_at=now()+make_interval(secs=>$2) where order_id=$1', [job.order_id, s], c);
  const [o] = await q('select * from orders where id=$1 for update', [job.order_id], c);
  if (!o || o.rider_id || o.status !== 'READY' || Date.now() - o.ready_at > 3600000) { await q('delete from jobs where order_id=$1', [job.order_id], c); return true; }
  await q("update offers set status='EXPIRED' where order_id=$1 and status='PENDING' and expires_at<=now()", [o.id], c);
  if ((await q("select 1 from offers where order_id=$1 and status='PENDING'", [o.id], c)).length) { await later(2); return true; }
  const [r] = await q('select lat,lng from users where id=$1', [o.restaurant_id], c);
  const riders = await q(`select id,lat,lng,capacity from users u where role='rider' and seen>now()-interval '60 seconds'
    and lat between $1-0.05 and $1+0.05 and lng between $2-0.05 and $2+0.05
    and not exists(select 1 from offers f where f.order_id=$3 and f.rider_id=u.id)`, [r.lat, r.lng, o.id], c);
  const near = riders.map(x => ({ ...x, d: km(r.lat, r.lng, x.lat, x.lng) }))
    .filter(x => x.d <= RADIUS_KM).sort((a, b) => a.d - b.d);
  for (const rider of near) {
    if (!(await q('select 1 from users where id=$1 for update skip locked', [rider.id], c)).length) continue;
    // separate statement after the lock, so the count is fresh
    const [{ n }] = await q(`select (select count(*) from orders where rider_id=$1 and status in ('READY','PICKED_UP'))
      + (select count(*) from offers where rider_id=$1 and status='PENDING' and expires_at>now()) as n`, [rider.id], c);
    if (Number(n) >= rider.capacity) continue;
    await q("insert into offers values($1,$2,$3,'PENDING',now()+interval '30 seconds')", [randomUUID(), o.id, rider.id], c);
    await later(30); return true;
  }
  await later(2); return true;
});
// runs only while there are jobs, so an idle database can sleep
let running = false, again = false;
export async function startWorker() {
  again = true;
  if (running) return;
  running = true;
  try {
    do {
      again = false;
      while (await step());
      if ((await q('select 1 from jobs limit 1')).length) {
        again = true;
        await new Promise(r => setTimeout(r, 250));
      }
    } while (again);
  } catch (e) { console.error(e); setTimeout(startWorker, 2000); }
  finally { running = false; }
}
