import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbFile = path.join(os.tmpdir(), `ktx-dr-fix-test-${Date.now()}.db`);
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

test('DR03-01-02a: Trả phòng (terminate) phải tự động đóng tin nhượng chỗ mở, từ chối yêu cầu nhận chỗ chờ và gửi thông báo', async () => {
  seedDatabase({ force: true });
  const managerToken = await login('quanly', 'QuanLy@123');
  const sv04Token = await login('sv04', 'SinhVien@123');

  // Xác nhận trạng thái ban đầu: tin #1 đang open và có 1 yêu cầu pending từ SV004
  const before = await req('/listings/1', { token: managerToken });
  assert.equal(before.status, 200);
  assert.equal(before.data.listing.status, 'open');
  assert.equal(before.data.listing.pendingRequestCount, 1);

  const contractId = before.data.listing.contractId;

  // Quản lý thực hiện trả phòng cho hợp đồng gắn với tin #1
  const term = await req(`/contracts/${contractId}/terminate`, {
    method: 'POST',
    token: managerToken,
    body: { force: true, reason: 'Sinh viên trả phòng giữa kỳ' },
  });
  assert.equal(term.status, 200);
  assert.equal(term.data.contract.status, 'terminated');

  // Kiểm tra tin nhượng chỗ #1 đã phải đóng (closed)
  const afterListing = await req('/listings/1', { token: managerToken });
  assert.equal(afterListing.data.listing.status, 'closed', 'Tin nhượng chỗ phải chuyển sang closed sau khi trả phòng');
  assert.equal(afterListing.data.listing.pendingRequestCount, 0, 'Không được còn yêu cầu pending sau khi trả phòng');

  // Kiểm tra yêu cầu nhận chỗ của SV004 đã chuyển sang rejected
  const reqs = await req('/listings/requests', { token: sv04Token });
  assert.equal(reqs.data.requests[0].status, 'rejected', 'Yêu cầu nhận chỗ phải bị từ chối khi chủ tin trả phòng');

  // Kiểm tra SV004 nhận được thông báo cá nhân
  const notifs = await req('/notifications', { token: sv04Token });
  assert.ok(
    notifs.data.notifications.some((n) => n.studentId && /đóng|trả phòng/i.test(`${n.title} ${n.content}`)),
    'Sinh viên gửi yêu cầu nhận chỗ phải nhận được thông báo khi tin bị đóng',
  );
});

test('DR03-01-02b: Chuyển phòng (change-room) phải đóng tin nhượng chỗ cũ và hủy yêu cầu nhượng trực tiếp chờ', async () => {
  seedDatabase({ force: true });
  const managerToken = await login('quanly', 'QuanLy@123');
  const sv05Token = await login('sv05', 'SinhVien@123');

  // 1) SV001 (HĐ #1, Tòa A) đang có yêu cầu nhượng trực tiếp #1 (pending) sang SV005
  const transferBefore = await req('/transfers', { token: managerToken });
  const pendingTransfer = transferBefore.data.transfers.find((t) => t.status === 'pending');
  assert.ok(pendingTransfer, 'Seed phải có 1 yêu cầu nhượng trực tiếp pending');

  // Tìm 1 giường trống khác trong Tòa A để chuyển phòng cho SV001
  const rooms = await req('/rooms?available=true', { token: managerToken });
  const roomA = rooms.data.rooms.find((r) => r.buildingCode === 'A' && r.code !== 'A101');
  const bedsA = await req(`/beds?roomId=${roomA.id}&status=available`, { token: managerToken });

  const move1 = await req(`/contracts/${pendingTransfer.contractId}/change-room`, {
    method: 'POST',
    token: managerToken,
    body: { bedId: bedsA.data.beds[0].id, note: 'Chuyển sang phòng A102' },
  });
  assert.equal(move1.status, 200);

  const transferAfter = await req('/transfers', { token: managerToken });
  const updatedTransfer = transferAfter.data.transfers.find((t) => t.id === pendingTransfer.id);
  assert.equal(
    updatedTransfer.status,
    'cancelled',
    'Yêu cầu nhượng chỗ trực tiếp đang chờ phải tự động hủy (cancelled) khi người nhượng chuyển phòng',
  );

  // SV005 (người nhận) phải nhận được thông báo
  const notifsSv05 = await req('/notifications', { token: sv05Token });
  assert.ok(
    notifsSv05.data.notifications.some((n) => n.studentId && /hủy|chuyển phòng/i.test(`${n.title} ${n.content}`)),
    'Sinh viên nhận chỗ phải nhận thông báo khi yêu cầu nhượng bị hủy do đổi phòng',
  );

  // 2) SV002 (HĐ #2, Tòa B) đang có tin nhượng chỗ #1 (open) tại B101 · G1
  const listingBefore = await req('/listings/1', { token: managerToken });
  const roomB = rooms.data.rooms.find((r) => r.buildingCode === 'B');
  const bedsB = await req(`/beds?roomId=${roomB.id}&status=available`, { token: managerToken });
  const targetBedB = bedsB.data.beds.find((b) => b.id !== listingBefore.data.listing.bedId);

  const move2 = await req(`/contracts/${listingBefore.data.listing.contractId}/change-room`, {
    method: 'POST',
    token: managerToken,
    body: { bedId: targetBedB.id, note: 'Chuyển giường khác trong Tòa B' },
  });
  assert.equal(move2.status, 200);

  const listingAfter = await req('/listings/1', { token: managerToken });
  assert.equal(
    listingAfter.data.listing.status,
    'closed',
    'Tin nhượng chỗ cũ phải tự động đóng (closed) khi chủ tin chuyển phòng/giường',
  );
  assert.equal(listingAfter.data.listing.pendingRequestCount, 0);
});
