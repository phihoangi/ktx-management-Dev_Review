import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbFile = path.join(os.tmpdir(), `ktx-fix05-${Date.now()}.db`);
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

test('DR03-01-05a: Sinh viên không được xem chi tiết hồ sơ sinh viên khác (GET /api/students/:id -> 403)', async () => {
  seedDatabase({ force: true });
  const sv01Token = await login('sv01', 'SinhVien@123');
  const me = await req('/auth/me', { token: sv01Token });
  const myId = me.data.student.id;
  const otherId = myId === 1 ? 2 : 1;

  // Xem hồ sơ người khác phải bị chặn 403
  const forbiddenRes = await req(`/students/${otherId}`, { token: sv01Token });
  assert.equal(
    forbiddenRes.status,
    403,
    'Sinh viên gọi GET /api/students/:id của người khác phải trả 403 Forbidden',
  );

  // Xem hồ sơ chính mình vẫn phải được phép 200
  const ownRes = await req(`/students/${myId}`, { token: sv01Token });
  assert.equal(ownRes.status, 200);
  assert.equal(ownRes.data.student.id, myId);
});

test('DR03-01-05b: Sinh viên gọi GET /api/students chỉ được thấy hồ sơ của chính mình; quản lý vẫn thấy tất cả', async () => {
  seedDatabase({ force: true });
  const sv01Token = await login('sv01', 'SinhVien@123');
  const managerToken = await login('quanly', 'QuanLy@123');

  const svList = await req('/students', { token: sv01Token });
  assert.equal(svList.status, 200);
  assert.equal(
    svList.data.students.length,
    1,
    'Sinh viên gọi GET /api/students chỉ được nhận về đúng 1 hồ sơ của chính mình',
  );
  assert.equal(svList.data.students[0].mssv, 'SV001');

  const qlList = await req('/students', { token: managerToken });
  assert.equal(qlList.status, 200);
  assert.equal(qlList.data.students.length, 6, 'Quản lý vẫn phải xem được đủ 6 sinh viên');
  assert.ok(qlList.data.students[0].phone, 'Quản lý vẫn xem được đầy đủ thông tin liên hệ');
});

test('DR03-01-05c: Dropdown ứng viên nhượng chỗ (resident=false&status=active) hoạt động cho SV nhưng phải ẩn toàn bộ PII', async () => {
  seedDatabase({ force: true });
  const sv01Token = await login('sv01', 'SinhVien@123');

  const res = await req('/students?resident=false&status=active', { token: sv01Token });
  assert.equal(res.status, 200);
  assert.ok(res.data.students.length >= 1, 'Phải trả về danh sách SV chưa có chỗ cho form nhượng chỗ');

  for (const item of res.data.students) {
    assert.ok(item.id && item.mssv && item.fullName, 'Phải giữ id, mssv, fullName cho dropdown Transfers.jsx');
    assert.equal(item.phone, undefined, 'Không được lộ phone (PII)');
    assert.equal(item.email, undefined, 'Không được lộ email (PII)');
    assert.equal(item.dateOfBirth, undefined, 'Không được lộ dateOfBirth (PII)');
    assert.equal(item.address, undefined, 'Không được lộ address (PII)');
  }
});
