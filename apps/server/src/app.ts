import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import { createChatRouter } from './agent/chat.js';
import { errorHandler } from './api/middleware.js';
import { createApiRouter } from './api/routes.js';
import { config } from './config.js';
import { pool } from './db/index.js';
import { createMcpRouter } from './mcp/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp(): Express {
  const app = express();

  // The host's proxy sets X-Forwarded-For; without this every visitor shares one rate limit.
  if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

  const allowedOrigins = [
    config.WEB_ORIGIN,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3001',
    'http://127.0.0.1:3001',
  ];

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, service: 'twiggy-genie', sim_speed: config.SIM_SPEED });
    } catch (err) {
      res.status(503).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Database unreachable',
      });
    }
  });

  app.use('/api/chat', createChatRouter());
  app.use('/api', createApiRouter());
  app.use('/mcp', createMcpRouter());

  // Serve built React app in production if available
  const webDist = path.resolve(__dirname, '../../web/dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^(?!\/api|\/mcp|\/health).*/, (_req, res) => {
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  app.use(errorHandler);

  return app;
}
