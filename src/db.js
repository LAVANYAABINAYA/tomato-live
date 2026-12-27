import pg from 'pg';
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
export const q = async (sql, p, c = pool) => (await c.query(sql, p)).rows;
export async function tx(fn) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}
export const migrate = () => pool.query(`
create table if not exists users(id text primary key, role text not null, email text unique, pass text,
  capacity int default 2, lat float8, lng float8, seen timestamptz);
create index if not exists users_geo on users(lat,lng) where role='rider';
create table if not exists orders(id text primary key, customer_id text not null, restaurant_id text not null,
  rider_id text, status text not null default 'PLACED', total int not null, paid boolean default false,
  items jsonb, lat float8, lng float8, idem text, body_hash text, ready_at timestamptz,
  created_at timestamptz default now(), unique(customer_id, idem));
create index if not exists orders_rider on orders(rider_id, status);
create table if not exists offers(id text primary key, order_id text, rider_id text,
  status text default 'PENDING', expires_at timestamptz);
create unique index if not exists one_live_offer on offers(order_id) where status='PENDING';
create table if not exists jobs(order_id text primary key, run_at timestamptz default now());
create table if not exists events(id text primary key);`);
