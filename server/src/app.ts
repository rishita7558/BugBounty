/**
 * @file app.ts
 * @description Express application setup, security middleware configuration, and routing definitions.
 * Provides rate-limiting, CORS whitelisting, and validation endpoints with zero stateful database requirements.
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorHandler } from './middleware/errorHandler.js';
import { llmRateLimiter, generalRateLimiter } from './middleware/rateLimiter.js';
import { generateChallenge, reviewCode } from './controllers/challenge.controller.js';
import { getHint } from './controllers/hint.controller.js';
import {
  validateScore,
  validateStreak,
  validateHintRequest,
} from './controllers/validation.controller.js';

const app = express();

// Trust the first reverse-proxy hop (Render, Railway, Fly.io, etc.) so express-rate-limit
// accurately identifies client IPs from X-Forwarded-For without throwing validation errors.
app.set('trust proxy', 1);

// Security and request parsing middleware (CSP tuned for Monaco CDN, Google Fonts, and Blob Web Workers)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://cdn.jsdelivr.net'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdn.jsdelivr.net'],
        fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com', 'https://cdn.jsdelivr.net'],
        workerSrc: ["'self'", 'blob:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", 'https://cdn.jsdelivr.net'],
      },
    },
  })
);

const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173,http://localhost:4173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors((req, callback) => {
    const origin = req.headers.origin;
    const host = req.headers.host;
    const isSameOrigin = Boolean(
      origin && host && (origin === `https://${host}` || origin === `http://${host}`)
    );

    if (!origin || isSameOrigin || allowedOrigins.includes(origin)) {
      return callback(null, { origin: true, credentials: true });
    }
    return callback(new Error(`Origin ${origin} not allowed by CORS`), { origin: false });
  })
);

app.use(express.json({ limit: '100kb' }));

/**
 * Health check endpoint reporting service status, version, and server uptime.
 */
app.get('/api/health', generalRateLimiter, (_req, res) => {
  res.json({
    status: 'ok',
    version: '1.0.0',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// Generative challenge and review endpoints
app.post('/api/challenge/generate', llmRateLimiter, generateChallenge);
app.post('/api/challenge/review', llmRateLimiter, reviewCode);
app.post('/api/hint', llmRateLimiter, getHint);

// Game mechanics validation and integrity endpoints
app.post('/api/score/validate', generalRateLimiter, validateScore);
app.post('/api/streak/validate', generalRateLimiter, validateStreak);
app.post('/api/hint/validate', generalRateLimiter, validateHintRequest);

// Serve built React frontend from client/dist for single-service deployment
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistDir = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDistDir)) {
  app.use(express.static(clientDistDir));

  // SPA fallback for non-API routes (Express 5 named wildcard syntax)
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api')) {
      return next();
    }
    return res.sendFile(path.join(clientDistDir, 'index.html'));
  });
}

// Centralized error handler middleware (must remain final middleware in pipeline)
app.use(errorHandler);

export default app;
