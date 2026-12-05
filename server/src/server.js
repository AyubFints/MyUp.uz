import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import { pool } from './config/db.js';
import apiRoutes from './routes/index.js';
import { ensureUploadDirs, migrateExistingBase64Media, UPLOADS_ROOT } from './utils/mediaStorage.js';

const __server_dir = path.dirname(fileURLToPath(import.meta.url));

// Muhit o'zgaruvchilarini yuklash (.env.production yoki .env)
const prodEnvPath = path.join(__server_dir, '../.env.production');
const defaultEnvPath = path.join(__server_dir, '../.env');
if (process.env.NODE_ENV === 'production' && fs.existsSync(prodEnvPath)) {
  dotenv.config({ path: prodEnvPath });
} else {
  dotenv.config({ path: defaultEnvPath });
}

const app = express();
const PORT = process.env.PORT || 5000;

// 1. Nginx teskari proksi ortida haqiqiy mijoz IP manzilini aniqlash
app.set('trust proxy', 1);

// 2. Helmet xavfsizlik sarlavhalari (xarita koshinlari va ommaviy media uchun cross-origin ruxsat etilgan)
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// 3. Dinamik CORS sozlamasi (CORS_ORIGIN vergul bilan ajratilgan domenlar)
const configuredOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim().replace(/\/$/, ''))
  .filter(Boolean);

const isTrustedCorsOrigin = (origin) => {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    // 1. Lokal development
    if (host === 'localhost' || host === '127.0.0.1') return true;
    // 2. Wi-Fi va lokal tarmoqdagi telefonlar
    if (/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(host) || host.endsWith('.local')) return true;
    // 3. Ishonchli Cloudflare tunnel
    if (host.endsWith('.trycloudflare.com')) return true;
    // 4. Asosiy dastur va subdomenlar (myup.uz, ax-map.online, vercel.app)
    if (
      host === 'myup.uz' ||
      host.endsWith('.myup.uz') ||
      host === 'ax-map.online' ||
      host.endsWith('.ax-map.online') ||
      host.endsWith('.vercel.app')
    )
      return true;
    // 5. Environment orqali sozlangan domenlar
    if (configuredOrigins.includes(origin) || configuredOrigins.includes(host)) return true;
    return false;
  } catch {
    return false;
  }
};

const corsOptions = {
  origin: (origin, callback) => {
    // Brauzersiz (masalan curl, mobile app yoki server-to-server) so'rovlar
    if (!origin) return callback(null, true);

    if (isTrustedCorsOrigin(origin)) {
      return callback(null, true);
    }

    const corsError = new Error(`CORS taqiqlangan manzil: ${origin}`);
    corsError.statusCode = 403;
    return callback(corsError, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
};
app.use(cors(corsOptions));

// 4. HTTP javoblarni siqish (1KB dan katta javoblar gzip/brotli orqali siqiladi)
app.use(
  compression({
    threshold: 1024,
  })
);

// 5. Katta hajmdagi JSON va form ma'lumotlarini qabul qilish
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// 6. To'liq tizim va ma'lumotlar bazasi holati (Health Check)
app.get('/api/health', async (req, res) => {
  const startTime = Date.now();
  try {
    const dbTest = await pool.query('SELECT NOW() AS "currentTime"');
    const responseTimeMs = Date.now() - startTime;
    res.status(200).json({
      success: true,
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: Math.floor(process.uptime()),
      responseTimeMs,
      database: 'connected',
      dbTime: dbTest.rows[0]?.currentTime,
      memoryUsage: {
        rss: `${Math.round(process.memoryUsage().rss / 1024 / 1024)}MB`,
        heapTotal: `${Math.round(process.memoryUsage().heapTotal / 1024 / 1024)}MB`,
        heapUsed: `${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`,
        external: `${Math.round(process.memoryUsage().external / 1024 / 1024)}MB`,
      },
      pool: {
        totalCount: pool.totalCount,
        idleCount: pool.idleCount,
        waitingCount: pool.waitingCount,
      },
    });
  } catch (err) {
    res.status(503).json({
      success: false,
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      uptime: Math.floor(process.uptime()),
      database: 'disconnected',
      error: err.message,
      pool: {
        totalCount: pool.totalCount,
        idleCount: pool.idleCount,
        waitingCount: pool.waitingCount,
      },
    });
  }
});

// 7. Rate Limiting sozlamalari
// Lokal ishlab chiqish yoki Super Admin so'rovlari bloklanmasligi uchun tekshirish
const shouldSkipRateLimit = (req) => {
  if (process.env.NODE_ENV !== 'production') return true;
  const ip = req.ip || req.connection?.remoteAddress || '';
  if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') return true;
  const url = req.originalUrl || req.url || '';
  if (url.includes('/api/admin') || url.includes('/api/ads/admin') || url.includes('/api/health')) return true;
  return false;
};

// Umumiy API cheklovi: har bir IP uchun 15 daqiqada 5000 so'rov (ishlab chiqishda cheksiz)
const generalApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_MAX || '5000', 10),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: shouldSkipRateLimit,
  message: {
    success: false,
    message: "Juda ko'p so'rov yuborildi. Iltimos, 15 daqiqadan so'ng qayta urinib ko'ring.",
  },
});

// Qat'iy autentifikatsiya cheklovi: login va register uchun 15 daqiqada 100 so'rov (ishlab chiqishda cheksiz)
const strictAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.AUTH_RATE_LIMIT_MAX || '100', 10),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: shouldSkipRateLimit,
  message: {
    success: false,
    message: "Kirish yoki ro'yxatdan o'tish bo'yicha limit oshirildi. Iltimos, 15 daqiqadan so'ng urinib ko'ring.",
  },
});

// Auth yo'nalishlariga qat'iy cheklov o'rnatish
app.use('/api/auth/login', strictAuthLimiter);
app.use('/api/auth/register', strictAuthLimiter);

// 8. Ommaviy saqlangan media fayllarni (rasm/video URL) berish
ensureUploadDirs();
const mediaStaticOptions = {
  maxAge: '365d',
  immutable: true,
  setHeaders: (res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  },
};
app.use('/api/media', express.static(UPLOADS_ROOT, mediaStaticOptions));
app.use('/uploads', express.static(UPLOADS_ROOT, mediaStaticOptions));

// Barcha /api/ yo'nalishlariga umumiy cheklov o'rnatish
app.use('/api/', generalApiLimiter);

// Asosiy API marshrutlari
app.use('/api', apiRoutes);

// 9. 404 Handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Bunday API marshrut mavjud emas.' });
});

// 10. Global Error Handler
app.use((err, req, res, next) => {
  console.error('Ichki server xatoligi:', err);
  if (res.headersSent) {
    return next(err);
  }
  const statusCode = err.statusCode || err.status || 500;
  res.status(statusCode).json({ success: false, message: err.message || 'Server ichki xatoligi' });
});

// 11. Serverni ishga tushirish va Graceful Shutdown
const server = app.listen(PORT, () => {
  console.log(`=========================================`);
  console.log(`🚀 MyUp Backend Server ishga tushdi!`);
  console.log(`🌐 Manzil: http://localhost:${PORT}`);
  console.log(`🩺 Health check: http://localhost:${PORT}/api/health`);
  console.log(`=========================================`);
  migrateExistingBase64Media().catch(() => {});
});

// Cloudflare Tunnel va teskari proksi bilan keep-alive poygasi (ECONNRESET / Failed to fetch) ning oldini olish
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`\x1b[33m[Port ${PORT}]\x1b[0m Server allaqachon ishlab turibdi. Yangi nusxa ochish shart emas.`);
    process.exit(0);
  } else {
    console.error('Server ishga tushish xatosi:', err);
    process.exit(1);
  }
});

let isShuttingDown = false;
const gracefulShutdown = async (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n🛑 ${signal} signali qabul qilindi. Server to'xtatilmoqda...`);

  server.close(async () => {
    console.log('🔒 HTTP server ulanishlari toza yopildi.');
    try {
      await pool.end();
      console.log('📦 PostgreSQL ulanishlar puli (pool) yopildi.');
      process.exit(0);
    } catch (err) {
      console.error('PostgreSQL pulini yopishda xato:', err.message);
      process.exit(1);
    }
  });

  setTimeout(() => {
    console.error("Majburiy to'xtatildi (timeout).");
    process.exit(1);
  }, 10000).unref();
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Kutilmagan asinxron xatoliklar jarayonni (process) qulatib yubormasligi uchun himoya
process.on('uncaughtException', (err) => {
  console.error('💥 [Server Himoyasi] Uncaught Exception:', err.message, err.stack);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('💥 [Server Himoyasi] Unhandled Rejection:', reason);
});

