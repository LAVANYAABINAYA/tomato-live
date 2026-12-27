const BASE = process.env.BASE_URL || 'http://localhost:3000';
for (const role of ['customer', 'restaurant', 'rider']) {
  const res = await fetch(BASE + '/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role, email: `${role}@demo.test`, password: 'Demo@12345', lat: 9.45, lng: 77.8 }),
  });
  console.log(role, res.status);
}
