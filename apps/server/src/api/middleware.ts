import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { ZodError } from 'zod';
import {
  getUserProfile,
  verifyBearerToken,
  verifySessionJwt,
  type SafeUserProfile,
} from '../services/auth.js';
import { TwiggyError } from '../services/errors.js';

declare global {
  namespace Express {
    interface Request {
      currentUser?: SafeUserProfile;
    }
  }
}

export const SESSION_COOKIE_NAME = 'twiggy_session';

export async function requireWebAuth(req: Request, res: Response, next: NextFunction) {
  try {
    // 1. Check Bearer token
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const verified = await verifyBearerToken(token);
      if (verified) {
        req.currentUser = verified.user;
        next();
        return;
      }
    }

    // 2. Check httpOnly session cookie
    const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof cookieToken === 'string' && cookieToken.length > 0) {
      const userId = verifySessionJwt(cookieToken);
      if (userId) {
        try {
          req.currentUser = await getUserProfile(userId);
          next();
          return;
        } catch (err) {
          if (err instanceof TwiggyError && err.code === 'NOT_FOUND') {
            res.clearCookie(SESSION_COOKIE_NAME);
          } else {
            throw err;
          }
        }
      }
    }

    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Please log in.',
      },
    });
  } catch (err) {
    next(err);
  }
}

export function createRateLimiter(maxPerMinute: number) {
  return rateLimit({
    windowMs: 60 * 1000,
    max: process.env.NODE_ENV === 'test' ? 1000 : maxPerMinute,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please slow down and try again.',
      },
    },
  });
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof TwiggyError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      },
    });
    return;
  }

  console.error('Unhandled API error:', err);
  const devMessage =
    process.env.NODE_ENV !== 'production' && err instanceof Error
      ? err.message
      : 'Something went wrong on our end.';
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: devMessage,
    },
  });
}
