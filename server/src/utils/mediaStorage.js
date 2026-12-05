import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { query } from '../config/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const UPLOADS_ROOT = path.resolve(__dirname, '../../uploads');
const ALLOWED_FOLDERS = new Set(['stations', 'verification', 'ads', 'avatars']);

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/webm': '.webm',
  'video/mp4': '.mp4',
  'video/ogg': '.ogg',
};

const DATA_URI_REGEX = /^data:((?:image|video)\/[a-zA-Z0-9.+-]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i;

export function ensureUploadDirs() {
  for (const folder of ALLOWED_FOLDERS) {
    fs.mkdirSync(path.join(UPLOADS_ROOT, folder), { recursive: true });
  }
}

function normalizeFolder(folder) {
  return ALLOWED_FOLDERS.has(folder) ? folder : 'stations';
}

export function extractLocalMediaPath(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/media/')) return trimmed;
  if (trimmed.startsWith('/uploads/')) {
    return trimmed.replace(/^\/uploads\//, '/api/media/');
  }
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const parsed = new URL(trimmed);
      if (parsed.pathname.startsWith('/api/media/')) {
        return parsed.pathname;
      }
      if (parsed.pathname.startsWith('/uploads/')) {
        return parsed.pathname.replace(/^\/uploads\//, '/api/media/');
      }
    }
  } catch {
    // Keep external/unparsed URL as-is
  }
  return trimmed;
}

/**
 * Base64 Data URI ni diskdagi alohida faylga yozadi va kanonik /api/media/... URL qaytaradi.
 * Tashqi http(s) yoki statik yo'llarni o'zgartirmaydi.
 */
export function persistMediaValue(value, folder = 'stations') {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';

  const safeFolder = normalizeFolder(folder);
  const match = trimmed.match(DATA_URI_REGEX);
  if (!match) {
    return extractLocalMediaPath(trimmed);
  }

  const mime = match[1].toLowerCase();
  const ext = MIME_TO_EXT[mime];
  if (!ext) {
    return '';
  }

  const base64Body = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Body, 'base64');
  if (!buffer || buffer.length === 0) {
    return '';
  }

  ensureUploadDirs();
  const digest = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
  const filename = `${digest}${ext}`;
  const filePath = path.join(UPLOADS_ROOT, safeFolder, filename);

  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, buffer);
  }

  return `/api/media/${safeFolder}/${filename}`;
}

export function persistStationImages(images) {
  if (!Array.isArray(images)) return [];
  return images
    .map((img) => persistMediaValue(img, 'stations'))
    .filter((item) => typeof item === 'string' && item.length > 0);
}

export function persistVerificationImages(verificationImages, fallbackImages = []) {
  const src = verificationImages && typeof verificationImages === 'object' ? verificationImages : {};
  const fbList = Array.isArray(fallbackImages) ? fallbackImages : [];

  const extSrc = src.exterior || fbList[0] || '';
  const intSrc = src.interior || fbList[1] || '';
  const roadSrc = src.roadside || fbList[2] || '';

  return {
    exterior: extSrc ? persistMediaValue(extSrc, 'verification') : '',
    interior: intSrc ? persistMediaValue(intSrc, 'verification') : '',
    roadside: roadSrc ? persistMediaValue(roadSrc, 'verification') : '',
  };
}

export function getPublicOriginFromRequest(req) {
  const configured = (process.env.PUBLIC_MEDIA_BASE_URL || process.env.PUBLIC_BACKEND_ORIGIN || '').trim().replace(/\/$/, '');
  if (configured) {
    return configured.replace(/\/api\/?$/, '');
  }
  if (!req) return '';
  const forwardedProto = req.headers?.['x-forwarded-proto'];
  const proto = (typeof forwardedProto === 'string' && forwardedProto.split(',')[0].trim()) || req.protocol || 'http';
  const host = (typeof req.get === 'function' ? req.get('host') : req.headers?.host) || '';
  if (!host) return '';
  return `${proto}://${host}`;
}

export function resolvePublicMediaUrl(value, req = null) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const canonical = extractLocalMediaPath(trimmed);
  if (canonical.startsWith('/api/media/')) {
    const origin = getPublicOriginFromRequest(req);
    return origin ? `${origin}${canonical}` : canonical;
  }
  return trimmed;
}

export function resolveStationImages(images, req = null) {
  let list = images;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((img) => resolvePublicMediaUrl(img, req))
    .filter(Boolean);
}

export function resolveVerificationImages(verificationImages, req = null) {
  let obj = verificationImages;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      obj = {};
    }
  }
  if (!obj || typeof obj !== 'object') obj = {};
  return {
    exterior: obj.exterior ? resolvePublicMediaUrl(obj.exterior, req) : '',
    interior: obj.interior ? resolvePublicMediaUrl(obj.interior, req) : '',
    roadside: obj.roadside ? resolvePublicMediaUrl(obj.roadside, req) : '',
  };
}

let migrationPromise = null;

/**
 * Bazada saqlanib qolgan eski Base64 rasm va videolarni bir marta diskdagi fayl URL lariga o'tkazadi.
 */
export async function migrateExistingBase64Media() {
  if (migrationPromise) return migrationPromise;

  migrationPromise = (async () => {
    try {
      ensureUploadDirs();

      let migratedStations = 0;
      const stRes = await query(
        `SELECT id, images, verification_images
         FROM stations
         WHERE COALESCE(images::text, '') LIKE '%data:%'
            OR COALESCE(verification_images::text, '') LIKE '%data:%'`
      ).catch(() => ({ rows: [] }));

      for (const row of stRes.rows) {
        let imagesArr = row.images;
        if (typeof imagesArr === 'string') {
          try { imagesArr = JSON.parse(imagesArr); } catch { imagesArr = []; }
        }
        let verifObj = row.verification_images;
        if (typeof verifObj === 'string') {
          try { verifObj = JSON.parse(verifObj); } catch { verifObj = {}; }
        }

        const nextImages = persistStationImages(Array.isArray(imagesArr) ? imagesArr : []);
        const nextVerif = persistVerificationImages(verifObj, []);

        if (
          JSON.stringify(nextImages) !== JSON.stringify(Array.isArray(imagesArr) ? imagesArr : []) ||
          JSON.stringify(nextVerif) !== JSON.stringify(verifObj || {})
        ) {
          await query(
            `UPDATE stations
             SET images = $1::jsonb,
                 verification_images = $2::jsonb,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $3`,
            [JSON.stringify(nextImages), JSON.stringify(nextVerif), row.id]
          );
          migratedStations += 1;
        }
      }

      let migratedAds = 0;
      const adRes = await query(
        `SELECT id, video_url
         FROM ads
         WHERE COALESCE(video_url, '') LIKE 'data:%'`
      ).catch(() => ({ rows: [] }));

      for (const row of adRes.rows) {
        const nextVideoUrl = persistMediaValue(row.video_url, 'ads');
        if (nextVideoUrl && nextVideoUrl !== row.video_url) {
          await query(
            `UPDATE ads
             SET video_url = $1,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [nextVideoUrl, row.id]
          );
          migratedAds += 1;
        }
      }

      if (migratedStations > 0 || migratedAds > 0) {
        console.log(
          `📦 Media migratsiyasi yakunlandi: ${migratedStations} ta shahobcha va ${migratedAds} ta reklama fayl URL ga o'tkazildi.`
        );
      }

      return { migratedStations, migratedAds };
    } catch (err) {
      console.warn('Media migratsiyasi ogohlantirishi:', err.message);
      return { migratedStations: 0, migratedAds: 0 };
    }
  })();

  return migrationPromise;
}
