import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { adminAuthMiddleware, handleAdminAuthVerify, generateAdminToken, getOwnerPin } from './admin-auth.js';

describe('Admin Security & Authentication Suite', () => {
  let app: express.Express;

  beforeEach(() => {
    process.env.OWNER_ADMIN_PIN = '123456';
    app = express();
    app.use(express.json());

    app.post('/api/admin/auth/verify', (req, res) => handleAdminAuthVerify(req, res));
    app.get('/api/admin/owner-settings', adminAuthMiddleware(), (req, res) => {
      res.status(200).json({ success: true, settings: {} });
    });
    app.get('/api/admin/orders', adminAuthMiddleware(), (req, res) => {
      res.status(200).json({ success: true, orders: [] });
    });
  });

  it('1. Rejects request without token with 401', async () => {
    const res = await request(app).get('/api/admin/owner-settings');
    expect(res.status).toBe(401);
  });

  it('2. Accepts request with valid token and returns 200', async () => {
    const pin = getOwnerPin()!;
    const token = generateAdminToken(pin);

    const res = await request(app)
      .get('/api/admin/owner-settings')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('3. Returns 429 after repeated failed authentication attempts', async () => {
    // 5 failed attempts
    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post('/api/admin/auth/verify')
        .send({ pin: 'wrong-pin' });
      expect(res.status).toBe(401);
    }

    // 6th attempt should trigger rate limit 429
    const res6 = await request(app)
      .post('/api/admin/auth/verify')
      .send({ pin: 'wrong-pin' });
    expect(res6.status).toBe(429);
  });
});
