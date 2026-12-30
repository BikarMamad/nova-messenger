import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createServer as createViteServer } from 'vite';
import { authRouter } from './src/server/routes/auth.ts';
import { chatsRouter } from './src/server/routes/chats.ts';
import { socialRouter } from './src/server/routes/social.ts';
import { adminRouter } from './src/server/routes/admin.ts';
import { aiRouter } from './src/server/routes/ai.ts';
import { initWebSocketServer } from './src/server/ws.ts';
import { resolveSafeUploadPath, uploadMiddleware } from './src/server/uploads.ts';
import { requireAuth, type AuthRequest } from './src/server/auth.ts';

async function bootstrap() {
  const app = express();
  const server = http.createServer(app);
  const PORT = Number(process.env['PORT'] || 3000);
  const isProd = process.env['NODE_ENV'] === 'production';

  app.set('trust proxy', 1);

  // Security headers (CSP disabled in dev to allow Vite transforms & AI Studio iframe)
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      frameguard: false,
    }),
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please try again later.' },
  });

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.use('/api/auth/login', authLimiter);
  app.use('/api/auth/register', authLimiter);
  app.use('/api/auth/request-otp', authLimiter);
  app.use('/api/', apiLimiter);

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'nova-messenger' });
  });

  // WebRTC ICE server config (supports optional TURN via env vars)
  app.get('/api/webrtc/config', requireAuth, (_req, res) => {
    const iceServers: RTCIceServer[] = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];
    if (process.env['TURN_URL']) {
      iceServers.push({
        urls: process.env['TURN_URL'],
        username: process.env['TURN_USERNAME'] || undefined,
        credential: process.env['TURN_CREDENTIAL'] || undefined,
      });
    }
    res.json({ iceServers });
  });

  // Secure file upload endpoint
  app.post('/api/uploads', requireAuth, (req: AuthRequest, res) => {
    uploadMiddleware.single('file')(req, res, (err: unknown) => {
      if (err) {
        const msg = err instanceof Error ? err.message : 'File upload rejected.';
        res.status(400).json({ error: msg });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'No file provided.' });
        return;
      }
      const url = `/api/uploads/${req.file.filename}`;
      const normalizedMime = (req.file.mimetype || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
      res.status(201).json({
        fileName: req.file.originalname,
        mimeType: normalizedMime,
        fileSize: req.file.size,
        storagePath: req.file.filename,
        url,
      });
    });
  });

  // Serve uploaded files securely with traversal confinement & nosniff
  app.get('/api/uploads/:filename', (req, res) => {
    const safePath = resolveSafeUploadPath(req.params.filename);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'File not found.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!/\.(jpg|jpeg|png|webp|gif|heic|heif|mp4|webm|mov|m4v|mp3|ogg|wav|m4a|aac|3gp)$/i.test(safePath)) {
      res.setHeader('Content-Disposition', 'attachment');
    }
    res.sendFile(safePath);
  });

  // Mount API routers
  app.use('/api/auth', authRouter);
  app.use('/api', chatsRouter);
  app.use('/api', socialRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/ai', aiRouter);

  // Attach WebSocket server to same HTTP server on port 3000
  initWebSocketServer(server);

  // Mount Vite middleware in dev, static assets in production
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API endpoint not found.' });
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Nova Messenger listening on http://0.0.0.0:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
