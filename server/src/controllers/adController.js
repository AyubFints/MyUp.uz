import { query } from '../config/db.js';
import { persistMediaValue, resolvePublicMediaUrl } from '../utils/mediaStorage.js';

const AD_SESSION_DEDUP_MS = 15 * 60 * 1000;
const AD_IP_BURST_DEDUP_MS = 30 * 1000;
const MAX_AD_VIEW_CACHE = 5000;
const recentAdViews = new Map();

const DEFAULT_AD_ORDER_SQL = 'ORDER BY created_at DESC, id ASC';

function pruneAdViewCache(now) {
  if (recentAdViews.size <= MAX_AD_VIEW_CACHE) return;
  for (const [key, expiresAt] of recentAdViews.entries()) {
    if (expiresAt <= now) {
      recentAdViews.delete(key);
    }
  }
  if (recentAdViews.size > MAX_AD_VIEW_CACHE) {
    recentAdViews.clear();
  }
}

function isDuplicateAdView(req, adId) {
  const now = Date.now();
  pruneAdViewCache(now);

  const sessionHeader = req.headers?.['x-ad-session'];
  const cleanSession = typeof sessionHeader === 'string' ? sessionHeader.trim().slice(0, 64) : '';
  const clientIp = req.ip || req.connection?.remoteAddress || 'unknown';

  const key = cleanSession
    ? `sess:${cleanSession}:${adId}`
    : `ip:${clientIp}:${adId}`;
  const ttl = cleanSession ? AD_SESSION_DEDUP_MS : AD_IP_BURST_DEDUP_MS;

  const existingExpiry = recentAdViews.get(key);
  if (existingExpiry && existingExpiry > now) {
    return true;
  }

  recentAdViews.set(key, now + ttl);
  return false;
}

function getResolvedAdMedia(row, req) {
  let storedPath = row?.video_url || '';
  if (typeof storedPath === 'string' && storedPath.trim().startsWith('data:')) {
    const converted = persistMediaValue(storedPath, 'ads');
    if (converted && converted !== storedPath && row?.id) {
      storedPath = converted;
      query(
        `UPDATE ads SET video_url = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
        [converted, row.id]
      ).catch(() => {});
    }
  }
  return resolvePublicMediaUrl(storedPath, req);
}

/**
 * Ommaviy API uchun reklama formati:
 * Shaxsiy va moliyaviy ma'lumotlar (advertiser_name, advertiser_phone, price_uzs, views_count, clicks_count) qaytarilmaydi.
 */
export function formatPublicAd(row, req = null) {
  const mediaUrl = getResolvedAdMedia(row, req);
  return {
    id: row.id,
    title: row.title || '',
    description: row.description || '',
    video_url: mediaUrl,
    media_url: mediaUrl,
    target_link: row.target_link || '',
    side: row.side || 'both',
    is_active: Boolean(row.is_active),
    start_date: row.start_date || null,
    end_date: row.end_date || null,
  };
}

/**
 * Super Admin paneli uchun to'liq reklama formati.
 */
export function formatAdminAd(row, req = null) {
  const mediaUrl = getResolvedAdMedia(row, req);
  return {
    id: row.id,
    title: row.title || '',
    description: row.description || '',
    video_url: mediaUrl,
    media_url: mediaUrl,
    target_link: row.target_link || '',
    side: row.side || 'both',
    is_active: Boolean(row.is_active),
    views_count: Number(row.views_count) || 0,
    clicks_count: Number(row.clicks_count) || 0,
    price_uzs: row.price_uzs ?? '0.00',
    advertiser_name: row.advertiser_name || '',
    advertiser_phone: row.advertiser_phone || '',
    start_date: row.start_date || null,
    end_date: row.end_date || null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

// Barcha faol reklamalarni olish (Mobil ilova va sayt uchun)
export const getActiveAds = async (req, res) => {
  try {
    const { side, all } = req.query;
    const isAdminRequest = Boolean(req.user && (req.user.role === 'super_admin' || req.user.role === 'admin'));
    const includeInactive = isAdminRequest && (all === 'true' || all === '1');

    let sql = 'SELECT * FROM ads';
    const params = [];
    const conditions = [];

    if (!includeInactive) {
      conditions.push('is_active = true');
    }

    if (side) {
      params.push(side);
      conditions.push(`(side = $${params.length} OR side = 'both')`);
    }

    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }

    sql += ` ${DEFAULT_AD_ORDER_SQL}`;

    const result = await query(sql, params);
    const ads = includeInactive
      ? result.rows.map((row) => formatAdminAd(row, req))
      : result.rows.map((row) => formatPublicAd(row, req));

    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Pragma': 'no-cache',
      'Expires': '0',
    });

    res.json({ success: true, count: ads.length, ads });
  } catch (err) {
    console.error('GetActiveAds xatosi:', err);
    res.status(500).json({ success: false, message: 'Reklamalarni yuklashda xatolik.' });
  }
};

// Barcha reklamalarni olish (Super Admin nazorati va Billing uchun)
export const getAllAdminAds = async (req, res) => {
  try {
    const result = await query('SELECT * FROM ads ORDER BY created_at DESC');
    const ads = result.rows.map((row) => formatAdminAd(row, req));
    res.json({ success: true, count: ads.length, ads });
  } catch (err) {
    console.error('GetAllAdminAds xatosi:', err);
    res.status(500).json({ success: false, message: 'Admin reklamalarini yuklashda xatolik.' });
  }
};

// Yangi video / rasm reklama joylashtirish
export const createAd = async (req, res) => {
  try {
    const {
      title,
      description,
      subtitle,
      videoUrl,
      video_url,
      mediaUrl,
      media_url,
      imageUrl,
      image_url,
      image,
      url,
      targetLink,
      target_link,
      link,
      side = 'both',
      priceUzs,
      price_uzs,
      advertiserName,
      advertiser_name,
      advertiserPhone,
      advertiser_phone,
      endDate,
      end_date,
    } = req.body;

    const rawMediaUrl = videoUrl || video_url || mediaUrl || media_url || imageUrl || image_url || image || url;
    const storedMediaPath = persistMediaValue(rawMediaUrl, 'ads');
    const finalDescription = description || subtitle || '';
    const finalTargetLink = targetLink || target_link || link || '';
    const finalAdvertiserName = advertiserName || advertiser_name || '';
    const finalAdvertiserPhone = advertiserPhone || advertiser_phone || '';
    const finalPrice = priceUzs ?? price_uzs ?? 0;
    const finalEndDate = endDate || end_date || null;

    if (!title || !storedMediaPath) {
      return res.status(400).json({
        success: false,
        message: 'Sarlavha va video/rasm manzili kiritilishi shart.',
      });
    }

    const result = await query(
      `INSERT INTO ads (title, description, video_url, target_link, side, price_uzs, advertiser_name, advertiser_phone, end_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        title.trim(),
        finalDescription,
        storedMediaPath,
        finalTargetLink,
        side || 'both',
        finalPrice,
        finalAdvertiserName,
        finalAdvertiserPhone,
        finalEndDate,
      ]
    );

    res.status(201).json({
      success: true,
      message: 'Reklama muvaffaqiyatli saqlandi',
      ad: formatAdminAd(result.rows[0], req),
    });
  } catch (err) {
    console.error('CreateAd xatosi:', err);
    res.status(500).json({ success: false, message: 'Reklamani saqlashda xatolik.' });
  }
};

// Reklama holatini o'zgartirish (Faollashtirish / To'xtatish)
export const toggleAdStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    const result = await query(
      `UPDATE ads SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *`,
      [Boolean(isActive), id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Reklama topilmadi.' });
    }

    res.json({ success: true, ad: formatAdminAd(result.rows[0], req) });
  } catch (err) {
    console.error('ToggleAdStatus xatosi:', err);
    res.status(500).json({ success: false, message: 'Holatni o\'zgartirishda xatolik.' });
  }
};

// Reklama joylashuvini o'zgartirish (Chap / O'ng / Ikkala tomon)
export const updateAdSide = async (req, res) => {
  try {
    const { id } = req.params;
    const { side } = req.body;

    const validSides = ['left', 'right', 'both', 'map_bottom', 'map_sidebar'];
    if (!validSides.includes(side)) {
      return res.status(400).json({
        success: false,
        message: "Noto'g'ri joylashuv parametri. 'left', 'right', 'both', 'map_bottom' yoki 'map_sidebar' bo'lishi kerak.",
      });
    }

    const result = await query(
      `UPDATE ads SET side = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *`,
      [side, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Reklama topilmadi.' });
    }

    res.json({
      success: true,
      message: "Reklama joylashuvi yangilandi",
      ad: formatAdminAd(result.rows[0], req),
    });
  } catch (err) {
    console.error('UpdateAdSide xatosi:', err);
    res.status(500).json({ success: false, message: 'Joylashuvni o\'zgartirishda xatolik: ' + err.message });
  }
};

// Reklamani o'chirish
export const deleteAd = async (req, res) => {
  try {
    const { id } = req.params;
    const result = await query('DELETE FROM ads WHERE id = $1 RETURNING id', [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Reklama topilmadi.' });
    }

    res.json({ success: true, message: 'Reklama muvaffaqiyatli o\'chirildi.' });
  } catch (err) {
    console.error('DeleteAd xatosi:', err);
    res.status(500).json({ success: false, message: 'Reklamani o\'chirishda xatolik.' });
  }
};

// Reklama ko'rilganini qayd etish (views_count + 1, sessiya dublikatisiz)
export const recordAdView = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || String(id).startsWith('sample')) {
      return res.status(400).json({ success: false, message: 'Yaroqsiz reklama ID' });
    }

    if (isDuplicateAdView(req, id)) {
      return res.json({ success: true, recorded: false, deduplicated: true });
    }

    const result = await query(
      `UPDATE ads
       SET views_count = COALESCE(views_count, 0) + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING id`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Reklama topilmadi' });
    }

    res.json({ success: true, recorded: true });
  } catch (err) {
    console.error('RecordAdView xatosi:', err);
    res.status(500).json({ success: false, message: 'Ko\'rishni yozishda xatolik' });
  }
};

// Reklama havolasi / tugmasi bosilganini qayd etish (clicks_count + 1)
export const recordAdClick = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || String(id).startsWith('sample')) {
      return res.status(400).json({ success: false, message: 'Yaroqsiz reklama ID' });
    }
    const result = await query(
      `UPDATE ads
       SET clicks_count = COALESCE(clicks_count, 0) + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING id`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Reklama topilmadi' });
    }

    res.json({ success: true, recorded: true });
  } catch (err) {
    console.error('RecordAdClick xatosi:', err);
    res.status(500).json({ success: false, message: 'Bosilishni yozishda xatolik' });
  }
};
