import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbFile = path.join(os.tmpdir(), `ktx-fix04-${Date.now()}.db`);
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

async function findAvailableBedInBuilding(token, buildingCode) {
  const roomsRes = await req('/rooms?available=true', { token });
  const room = roomsRes.data.rooms.find((r) => r.buildingCode === buildingCode);
  assert.ok(room, `Phải có phòng trống ở tòa ${buildingCode}`);
  const bedsRes = await req(`/beds?roomId=${room.id}&status=available`, { token });
  assert.ok(bedsRes.data.beds.length > 0, `Phải có giường trống ở phòng ${room.code}`);
  return bedsRes.data.beds[0];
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

test('DR03-01-04a: Chuyển phòng (change-room) phải chặn xếp SV nam vào tòa nữ, nhưng vẫn cho phép vào tòa hỗn hợp (C)', async () => {
  seedDatabase({ force: true });
  const managerToken = await login('quanly', 'QuanLy@123');

  // HĐ #1 thuộc SV001 (Nguyễn Văn An - giới tính Nam)
  const femaleBed = await findAvailableBedInBuilding(managerToken, 'B');
  const blocked = await req('/contracts/1/change-room', {
    method: 'POST',
    token: managerToken,
    body: { bedId: femaleBed.id, note: 'Thử chuyển SV nam sang tòa nữ B' },
  });
  assert.equal(
    blocked.status,
    409,
    'POST /api/contracts/:id/change-room phải trả 409 khi chuyển SV nam sang tòa nữ',
  );

  // Chuyển sang Tòa C (hỗn hợp - mixed) phải vẫn thành công
  const mixedBed = await findAvailableBedInBuilding(managerToken, 'C');
  const allowed = await req('/contracts/1/change-room', {
    method: 'POST',
    token: managerToken,
    body: { bedId: mixedBed.id, note: 'Chuyển sang tòa hỗn hợp C' },
  });
  assert.equal(allowed.status, 200, 'Chuyển phòng sang tòa hỗn hợp (mixed) phải được phép');
  assert.equal(allowed.data.contract.buildingCode, 'C');
});

test('DR03-01-04b: Tạo hợp đồng (POST /api/contracts) phải chặn xếp SV nam vào tòa nữ', async () => {
  seedDatabase({ force: true });
  const managerToken = await login('quanly', 'QuanLy@123');

  // SV005 (Hoàng Văn Em - giới tính Nam, chưa có giường)
  const studentsRes = await req('/students?q=SV005', { token: managerToken });
  const sv05 = studentsRes.data.students[0];
  assert.equal(sv05.gender, 'male');

  const femaleBed = await findAvailableBedInBuilding(managerToken, 'B');
  const res = await req('/contracts', {
    method: 'POST',
    token: managerToken,
    body: { studentId: sv05.id, bedId: femaleBed.id },
  });
  assert.equal(
    res.status,
    409,
    'POST /api/contracts phải trả 409 khi tạo hợp đồng cho SV nam ở tòa nữ',
  );
});

test('DR03-01-04c: Duyệt đơn đăng ký (POST /api/applications/:id/approve) phải chặn xếp SV nữ vào tòa nam', async () => {
  seedDatabase({ force: true });
  const managerToken = await login('quanly', 'QuanLy@123');

  // Đơn chờ duyệt của SV004 (Phạm Thị Dung - giới tính Nữ)
  const appsRes = await req('/applications?status=pending', { token: managerToken });
  const femaleApp = appsRes.data.applications.find((a) => a.mssv === 'SV004');
  assert.ok(femaleApp, 'Seed phải có đơn pending của SV004 (nữ)');

  const maleBed = await findAvailableBedInBuilding(managerToken, 'A');
  const res = await req(`/applications/${femaleApp.id}/approve`, {
    method: 'POST',
    token: managerToken,
    body: { bedId: maleBed.id, reviewNote: 'Thử duyệt SV nữ vào tòa nam A' },
  });
  assert.equal(
    res.status,
    409,
    'POST /api/applications/:id/approve phải trả 409 khi duyệt SV nữ vào tòa nam',
  );
});
