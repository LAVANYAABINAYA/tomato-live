import { z } from 'zod';
import { q } from './db.js';

// Delay reasons come from rules on real data, not from the AI
function classify(o) {
  const mins = from => Math.round((Date.now() - new Date(from)) / 60000);
  if (o.status === 'DELIVERED' || o.status === 'CANCELLED') return 'NOT_APPLICABLE';
  if (!o.paid) return 'PAYMENT_PENDING';
  if (o.status === 'PLACED' && mins(o.created_at) > 5) return 'RESTAURANT_NOT_ACCEPTED';
  if (o.status === 'ACCEPTED' && mins(o.created_at) > 25) return 'KITCHEN_DELAY';
  if (o.status === 'READY' && !o.rider_id && mins(o.ready_at) > 2) return 'NO_RIDER_AVAILABLE';
  if (o.status === 'READY' && o.rider_id && mins(o.ready_at) > 15) return 'RIDER_DELAYED_PICKUP';
  if (o.status === 'PICKED_UP' && mins(o.created_at) > 45) return 'DELIVERY_DELAY';
  return 'NO_DELAY_DETECTED';
}
const facts = o => ({ status: o.status, paid: o.paid, rider_assigned: !!o.rider_id,
  minutes_since_order: Math.round((Date.now() - new Date(o.created_at)) / 60000) });

const declarations = ['get_order_status', 'get_delay_reason'].map(name => ({
  name, description: name === 'get_order_status' ? 'Current status of the order' : 'Why the order is late, if it is',
}));

async function gemini(model, contents, mode) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: 'You are a food delivery support agent. Answer in 1-3 short sentences using only tool results. Never invent a status, time or reason.' }] },
      contents, tools: [{ functionDeclarations: declarations }],
      toolConfig: { functionCallingConfig: { mode } },
    }),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).candidates[0].content;
}

async function askAI(model, question, order) {
  const tools = { get_order_status: () => facts(order), get_delay_reason: () => ({ reason: classify(order), ...facts(order) }) };
  const contents = [{ role: 'user', parts: [{ text: question }] }];
  const used = [];
  for (let turn = 0; turn < 3; turn++) {
    const reply = await gemini(model, contents, turn === 0 ? 'ANY' : 'AUTO');
    const calls = reply.parts.filter(p => p.functionCall);
    if (!calls.length) return { answer: reply.parts.map(p => p.text || '').join('').trim(), tools_used: used };
    contents.push(reply, { role: 'user', parts: calls.map(({ functionCall: f }) => {
      used.push(f.name);
      return { functionResponse: { id: f.id, name: f.name, response: tools[f.name]?.() ?? { error: 'unknown tool' } } };
    }) });
  }
  throw new Error('No final answer');
}

export function addSupport(app, { auth, h, load }) {
  app.post('/api/support/ask', auth('customer', 'admin'), h(async (req, res) => {
    const b = z.object({ order_id: z.string(), question: z.string().min(3).max(500) }).parse(req.body);
    const order = await load({ params: { id: b.order_id }, user: req.user }); // ownership check
    const base = { order_id: order.id, status: order.status, delay_reason: classify(order) };
    for (const model of [process.env.GEMINI_MODEL || 'gemini-3.8-flash', 'gemini-3.5-flash-lite']) {
      try { return res.json({ ...base, source: 'ai', ...(await askAI(model, b.question, order)) }); }
      catch (e) { console.error(model, e.message); }
    }
    res.json({ ...base, source: 'rules', tools_used: [],
      answer: `Your order status is ${order.status}. Delay check: ${base.delay_reason.replaceAll('_', ' ').toLowerCase()}.` });
  }));

  app.get('/api/ops/delays', auth('admin'), h(async (req, res) => {
    const rows = await q("select * from orders where status not in ('DELIVERED','CANCELLED') order by created_at desc limit 100");
    res.json({ delays: rows.map(o => ({ order_id: o.id, status: o.status, reason: classify(o) })) });
  }));
}
