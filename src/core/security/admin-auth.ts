import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { HaneenService } from '../productization/haneen-service.js';

interface RateLimitEntry {
  count: number;
  windowStart: number;
}

const failedAttemptsMap = new Map<string, RateLimitEntry>();
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FAILED_ATTEMPTS = 5;
const TOKEN_VALIDITY_MS = 4 * 60 * 60 * 1000; // 4 hours

export function getOwnerPin(): string | null {
  const pin = process.env.OWNER_ADMIN_PIN;
  if (!pin || typeof pin !== 'string' || pin.trim() === '') {
    return null;
  }
  return pin.trim();
}

export function generateAdminToken(pin: string): string {
  const timestamp = Date.now();
  const payload = `${timestamp}`;
  const hmac = crypto.createHmac('sha256', pin).update(payload).digest('hex');
  const tokenData = Buffer.from(JSON.stringify({ t: timestamp, h: hmac })).toString('base64');
  return tokenData;
}

export function verifyAdminToken(token: string, pin: string): boolean {
  try {
    const jsonStr = Buffer.from(token, 'base64').toString('utf-8');
    const { t, h } = JSON.parse(jsonStr);
    if (!t || !h) return false;

    // Check expiration (4 hours)
    if (Date.now() - t > TOKEN_VALIDITY_MS) {
      return false;
    }

    const expectedHmac = crypto.createHmac('sha256', pin).update(`${t}`).digest('hex');
    const hBuf = Buffer.from(h, 'hex');
    const expBuf = Buffer.from(expectedHmac, 'hex');

    if (hBuf.length !== expBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(hBuf, expBuf);
  } catch (err) {
    return false;
  }
}

export function adminAuthMiddleware(haneenService?: HaneenService) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const pin = getOwnerPin();
    if (!pin) {
      return res.status(503).json({
        success: false,
        error: 'Fail-Closed Security: OWNER_ADMIN_PIN environment variable is not configured on the server.'
      });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Missing or invalid Authorization header' });
    }

    const token = authHeader.substring(7).trim();
    if (!verifyAdminToken(token, pin)) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Invalid or expired admin token' });
    }

    next();
  };
}

export function handleAdminAuthVerify(req: Request, res: Response, haneenService?: HaneenService) {
  const pin = getOwnerPin();
  if (!pin) {
    return res.status(503).json({
      success: false,
      error: 'Fail-Closed Security: OWNER_ADMIN_PIN environment variable is not configured.'
    });
  }

  const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
  const now = Date.now();

  let entry = failedAttemptsMap.get(clientIp);
  if (entry) {
    if (now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
      entry = { count: 0, windowStart: now };
      failedAttemptsMap.set(clientIp, entry);
    }
  } else {
    entry = { count: 0, windowStart: now };
    failedAttemptsMap.set(clientIp, entry);
  }

  if (entry.count >= MAX_FAILED_ATTEMPTS) {
    const errorMsg = `Too many failed admin authentication attempts from IP ${clientIp}`;
    if (haneenService) {
      haneenService.logErrorToSheets('/api/admin/auth/verify', errorMsg, '', 'CRITICAL').catch(() => {});
    }
    return res.status(429).json({
      success: false,
      error: 'Too many failed login attempts. Please try again after 15 minutes.'
    });
  }

  const { pin: userPin } = req.body || {};
  if (!userPin || typeof userPin !== 'string') {
    entry.count++;
    return res.status(400).json({ success: false, error: 'PIN is required' });
  }

  const userPinBuf = Buffer.from(userPin.trim());
  const actualPinBuf = Buffer.from(pin);

  let isValid = false;
  if (userPinBuf.length === actualPinBuf.length) {
    try {
      isValid = crypto.timingSafeEqual(userPinBuf, actualPinBuf);
    } catch (e) {
      isValid = false;
    }
  }

  if (!isValid) {
    entry.count++;
    return res.status(401).json({ success: false, error: 'Invalid PIN' });
  }

  // Reset failed attempts on success
  failedAttemptsMap.delete(clientIp);

  const token = generateAdminToken(pin);
  return res.status(200).json({
    success: true,
    token,
    expiresInSeconds: TOKEN_VALIDITY_MS / 1000
  });
}
