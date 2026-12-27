import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbFile = path.join(os.tmpdir(), `ktx-fix03-${Date.now()}.db`);
process.env.DB_PATH = dbFile;
process.env.JWT_SECRET = 'test-secret';
process.env.CLIENT_ORIGIN = 'http://localhost:5173';

const { createApp } = await import('../src/app.js');
const { seedDatabase } = await import('../src/seed.js');
const { db } = await import('../src/db.js');

const app = createApp();
seedDatabase({ force: true });

const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api`;

async function req(pathname, { method = 'GET', token, body } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { status: res.status, data };
}

async function login(username, password) {
  const res = await req('/auth/login', { method: 'POST', body: { username, password } });
  assert.equal(res.status, 200, `Đăng nhập ${username} phải thành công`);
  return res.data.token;
}

after(() => {
  server.close();
  try {
    db.close();
  } catch {
    /* ignore */
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(dbFile + suffix, { force: true });
    } catch {
      /* ignore */
    }
  }
});

test('DR03-01-03a: Chặn sửa chỉ số/tiền hoặc đảo ngược trạng thái hóa đơn đã thanh toán (paid)', async () => {
  seedDatabase({ force: true });
  const managerToken = await login('quanly', 'QuanLy@123');

  const paidList = await req('/invoices?status=paid', { token: managerToken });
  assert.equal(paidList.status, 200);
  const paidInv = paidList.data.invoices[0];
  assert.ok(paidInv, 'Seed phải có ít nhất 1 hóa đơn đã thanh toán');

  const attempt = await req(`/invoices/${paidInv.id}`, {
    method: 'PUT',
    token: managerToken,
    body: { roomFee: 900000, status: 'unpaid' },
  });
  assert.equal(
    attempt.status,
    409,
    'PUT /api/invoices/:id trên hóa đơn đã thanh toán phải trả 409 Conflict',
  );

  const verify = await req(`/invoices/${paidInv.id}`, { token: managerToken });
  assert.equal(verify.data.invoice.status, 'paid');
  assert.equal(verify.data.invoice.total, paidInv.total);
  assert.ok(verify.data.invoice.paidAt, 'paidAt không được bị xóa');
});

test('DR03-01-03b: Chặn tiền phòng, đơn giá hoặc chỉ số âm khi tạo và sửa hóa đơn', async () => {
  seedDatabase({ force: true });
  const managerToken = await login('quanly', 'QuanLy@123');

  const createNeg = await req('/invoices', {
    method: 'POST',
    token: managerToken,
    body: { contractId: 1, period: '2027-01', roomFee: -500000 },
  });
  assert.equal(
    createNeg.status,
    400,
    'POST /api/invoices với roomFee âm phải trả 400 Bad Request',
  );

  const unpaidList = await req('/invoices?status=unpaid', { token: managerToken });
  const unpaidInv = unpaidList.data.invoices[0];
  assert.ok(unpaidInv, 'Seed phải có ít nhất 1 hóa đơn chưa thanh toán');

  const editNegRoom = await req(`/invoices/${unpaidInv.id}`, {
    method: 'PUT',
    token: managerToken,
    body: { roomFee: -100000 },
  });
  assert.equal(
    editNegRoom.status,
    400,
    'PUT /api/invoices/:id với roomFee âm phải trả 400 Bad Request',
  );

  const editNegPrice = await req(`/invoices/${unpaidInv.id}`, {
    method: 'PUT',
    token: managerToken,
    body: { electricityPrice: -3500 },
  });
  assert.equal(
    editNegPrice.status,
    400,
    'PUT /api/invoices/:id với đơn giá điện âm phải trả 400 Bad Request',
  );
});
