import crypto from 'crypto';
import { pool, query } from '../config/db.js';
import {
  persistStationImages,
  persistVerificationImages,
  resolveStationImages,
  resolveVerificationImages,
} from '../utils/mediaStorage.js';

const DEFAULT_STATION_IMAGE =
  'https://images.unsplash.com/photo-1545459720-aac8509eb02c?auto=format&fit=crop&w=600&q=80';

const isUuid = (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

function normalizeJsonField(val, fallback) {
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return val ?? fallback;
}

function sanitizeAndResolveStationMedia(st, req, { includePrivate = false } = {}) {
  const rawImages = normalizeJsonField(st.images, []);
  const rawImagesArr = Array.isArray(rawImages) ? rawImages : [];
  const hasInlineImgData = rawImagesArr.some((img) => typeof img === 'string' && img.trim().startsWith('data:'));

  const persistedImages = hasInlineImgData ? persistStationImages(rawImagesArr) : rawImagesArr;

  let persistedVerif = normalizeJsonField(st.verificationImages ?? st.verification_images, {});
  const hasInlineVerifData =
    includePrivate &&
    persistedVerif &&
    typeof persistedVerif === 'object' &&
    Object.values(persistedVerif).some((v) => typeof v === 'string' && v.trim().startsWith('data:'));

  if (hasInlineVerifData) {
    persistedVerif = persistVerificationImages(persistedVerif, []);
  }

  if ((hasInlineImgData || hasInlineVerifData) && isUuid(st.id)) {
    if (hasInlineImgData && hasInlineVerifData) {
      query(
        `UPDATE stations SET images = $1::jsonb, verification_images = $2::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
        [JSON.stringify(persistedImages), JSON.stringify(persistedVerif), st.id]
      ).catch(() => {});
    } else if (hasInlineImgData) {
      query(
        `UPDATE stations SET images = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
        [JSON.stringify(persistedImages), st.id]
      ).catch(() => {});
    } else if (hasInlineVerifData) {
      query(
        `UPDATE stations SET verification_images = $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
        [JSON.stringify(persistedVerif), st.id]
      ).catch(() => {});
    }
  }

  const resolvedImages = resolveStationImages(persistedImages, req);
  const publicImages = resolvedImages.length > 0 ? resolvedImages : [DEFAULT_STATION_IMAGE];

  const base = {
    id: st.id,
    name: st.name,
    lat: st.lat,
    lng: st.lng,
    address: st.address,
    city: st.city,
    phone: st.phone,
    isOpen: st.isOpen,
    reopenTime: st.reopenTime,
    rating: st.rating,
    ratingCount: st.ratingCount,
    isApproved: st.isApproved,
    status: st.status,
    createdAt: st.createdAt,
    description: st.description,
    images: publicImages,
    types: st.types,
    type: st.type,
    gasPressure: st.gasPressure,
    prices: st.prices,
    pressures: st.pressures,
    amenities: st.amenities,
    payments: st.payments,
  };

  if (includePrivate) {
    base.ownerId = st.ownerId ?? st.owner_id ?? null;
    base.rejectedAt = st.rejectedAt ?? null;
    base.rejectedSeenAt = st.rejectedSeenAt ?? null;
    base.verificationImages = resolveVerificationImages(persistedVerif, req);
  }

  return base;
}

// Barcha shahobchalarni olish (masofa hisoblash va filtrlar bilan)
export const getAllStations = async (req, res) => {
  try {
    const { userLat, userLng, fuelType, city, all } = req.query;
    const isAdminRequest = Boolean(req.user && (req.user.role === 'super_admin' || req.user.role === 'admin'));
    const includeAll = (all === 'true' || all === '1') && isAdminRequest;

    let baseQuery = `
      SELECT 
        s.id, s.name, s.lat, s.lng, s.address, s.city, s.phone,
        s.is_open AS "isOpen", s.reopen_time AS "reopenTime",
        s.rating, s.rating_count AS "ratingCount",
        ${isAdminRequest ? 's.owner_id AS "ownerId", s.rejected_at AS "rejectedAt", s.rejected_seen_at AS "rejectedSeenAt", s.verification_images AS "verificationImages",' : ''}
        s.is_approved AS "isApproved", s.status, s.created_at AS "createdAt",
        s.description, s.images, s.types, s.gas_pressure AS "gasPressure",
        COALESCE(
          json_object_agg(
            fp.fuel_type, fp.price
          ) FILTER (WHERE fp.fuel_type IS NOT NULL AND fp.is_available = true), '{}'::json
        ) AS prices,
        COALESCE(
          json_object_agg(
            fp.fuel_type, fp.pressure_atm
          ) FILTER (WHERE fp.fuel_type IS NOT NULL AND fp.pressure_atm > 0), '{}'::json
        ) AS pressures,
        to_jsonb(sa.*) - 'station_id' AS amenities,
        to_jsonb(sp.*) - 'station_id' AS payments
      FROM stations s
      LEFT JOIN fuel_prices fp ON s.id = fp.station_id
      LEFT JOIN station_amenities sa ON s.id = sa.station_id
      LEFT JOIN station_payments sp ON s.id = sp.station_id
      WHERE 1=1
    `;

    const params = [];
    if (!includeAll) {
      baseQuery += ` AND s.is_approved = true AND (s.status = 'approved' OR s.status IS NULL)`;
    } else {
      baseQuery += ` AND (s.status != 'rejected' OR s.rejected_seen_at IS NULL OR s.rejected_seen_at >= NOW() - INTERVAL '1 day')`;
    }

    if (city) {
      params.push(city);
      baseQuery += ` AND s.city = $${params.length}`;
    }

    baseQuery += ` GROUP BY s.id, sa.station_id, sp.station_id ORDER BY s.created_at DESC`;

    const result = await query(baseQuery, params);
    let stations = result.rows.map((st) => {
      const typeList = Array.isArray(st.types) && st.types.length > 0 
        ? st.types 
        : Object.keys(st.prices || {});

      const metanP = st.pressures?.metan || st.gasPressure || (typeList.includes('metan') ? 200 : null);

      return sanitizeAndResolveStationMedia(
        {
          ...st,
          type: typeList,
          gasPressure: metanP,
        },
        req,
        { includePrivate: isAdminRequest }
      );
    });

    // Masofani hisoblash (Haversine km)
    if (userLat && userLng) {
      const uLat = parseFloat(userLat);
      const uLng = parseFloat(userLng);

      stations = stations.map((st) => {
        const R = 6371;
        const dLat = ((st.lat - uLat) * Math.PI) / 180;
        const dLng = ((st.lng - uLng) * Math.PI) / 180;
        const a =
          Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos((uLat * Math.PI) / 180) *
            Math.cos((st.lat * Math.PI) / 180) *
            Math.sin(dLng / 2) *
            Math.sin(dLng / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        const distanceKm = R * c;
        return {
          ...st,
          distance: parseFloat(distanceKm.toFixed(1)),
        };
      });

      stations.sort((a, b) => (a.distance || 0) - (b.distance || 0));
    }

    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Pragma': 'no-cache',
      'Expires': '0',
    });

    res.json({ success: true, count: stations.length, stations });
  } catch (err) {
    console.error('GetAllStations xatosi:', err);
    res.status(500).json({ success: false, message: 'Shahobchalarni yuklashda xatolik: ' + err.message });
  }
};

// Foydalanuvchining o'z shahobchalarini olish (Tasdiqlangan, kutilayotgan va rad etilgan barchasi)
export const getMyStations = async (req, res) => {
  try {
    const userId = req.user?.id || req.query.userId || null;
    let phone = req.user?.phone || req.query.phone || null;

    if (!userId && !phone) {
      return res.json({ success: true, count: 0, stations: [] });
    }

    const phoneDigits = phone ? phone.replace(/\D/g, '') : '';
    let targetOwnerId = isUuid(userId) ? userId : null;

    // Agar targetOwnerId bo'lmasa, lekin telefon raqami berilgan bo'lsa - users jadvalidan foydalanuvchi UUID sini aniqlaymiz
    if (!targetOwnerId && phoneDigits) {
      const uRes = await query(`SELECT id FROM users WHERE REGEXP_REPLACE(phone, '\\D', '', 'g') = $1 LIMIT 1`, [phoneDigits]).catch(() => ({ rows: [] }));
      if (uRes.rows.length > 0 && uRes.rows[0].id) {
        targetOwnerId = uRes.rows[0].id;
      }
    }

    // Agar foydalanuvchi hisobi topilmasa - boshqa odamning manzillarini aslo aralashtirmaymiz
    if (!targetOwnerId) {
      return res.json({ success: true, count: 0, stations: [] });
    }

    // Egasi biriktirilmagan yoki telefoni mos keluvchi shahobchalarni ushbu hisobga to'liq biriktirib qo'yish
    if (targetOwnerId && phoneDigits) {
      await query(
        `UPDATE stations SET owner_id = $1 WHERE (owner_id IS NULL OR owner_id != $1) AND REGEXP_REPLACE(phone, '\\D', '', 'g') = $2`,
        [targetOwnerId, phoneDigits]
      ).catch(() => {});
    }

    const baseQuery = `
      SELECT 
        s.id, s.name, s.lat, s.lng, s.address, s.city, s.phone,
        s.is_open AS "isOpen", s.reopen_time AS "reopenTime",
        s.rating, s.rating_count AS "ratingCount", s.owner_id AS "ownerId",
        s.is_approved AS "isApproved", s.status, s.rejected_at AS "rejectedAt", s.rejected_seen_at AS "rejectedSeenAt", s.created_at AS "createdAt",
        s.description, s.images, s.verification_images AS "verificationImages", s.types, s.gas_pressure AS "gasPressure",
        COALESCE(
          json_object_agg(
            fp.fuel_type, fp.price
          ) FILTER (WHERE fp.fuel_type IS NOT NULL AND fp.is_available = true), '{}'::json
        ) AS prices,
        COALESCE(
          json_object_agg(
            fp.fuel_type, fp.pressure_atm
          ) FILTER (WHERE fp.fuel_type IS NOT NULL AND fp.pressure_atm > 0), '{}'::json
        ) AS pressures,
        to_jsonb(sa.*) - 'station_id' AS amenities,
        to_jsonb(sp.*) - 'station_id' AS payments
      FROM stations s
      LEFT JOIN fuel_prices fp ON s.id = fp.station_id
      LEFT JOIN station_amenities sa ON s.id = sa.station_id
      LEFT JOIN station_payments sp ON s.id = sp.station_id
      WHERE (
        ($1::uuid IS NOT NULL AND s.owner_id = $1::uuid)
        OR ($2 != '' AND REGEXP_REPLACE(s.phone, '\\D', '', 'g') = $2)
      )
      AND (s.status != 'rejected' OR s.rejected_seen_at IS NULL OR s.rejected_seen_at >= NOW() - INTERVAL '1 day')
      GROUP BY s.id, sa.station_id, sp.station_id
      ORDER BY s.created_at DESC
    `;

    // Ko'rilganidan keyin 24 soat o'tgan rad etilgan manzillarni bazadan avtomatik tozalash
    const expiredRes = await query(
      `SELECT id FROM stations
       WHERE (
         ($1::uuid IS NOT NULL AND owner_id = $1::uuid)
         OR ($2 != '' AND REGEXP_REPLACE(phone, '\\D', '', 'g') = $2)
       )
       AND status = 'rejected'
       AND rejected_seen_at IS NOT NULL
       AND rejected_seen_at < NOW() - INTERVAL '1 day'`,
      [targetOwnerId, phoneDigits || '']
    ).catch(() => ({ rows: [] }));

    if (expiredRes.rows.length > 0) {
      const expiredIds = expiredRes.rows.map((r) => r.id);
      await query('UPDATE user_notifications SET station_id = NULL WHERE station_id = ANY($1::uuid[])', [expiredIds]).catch(() => {});
      await query('DELETE FROM stations WHERE id = ANY($1::uuid[])', [expiredIds]).catch(() => {});
    }

    const result = await query(baseQuery, [targetOwnerId, phoneDigits || '']);
    const stations = result.rows.map((st) => {
      const typeList = Array.isArray(st.types) && st.types.length > 0 
        ? st.types 
        : Object.keys(st.prices || {});
      const metanP = st.pressures?.metan || st.gasPressure || (typeList.includes('metan') ? 200 : null);
      const finalStatus = st.status || (st.isApproved ? 'approved' : 'pending');
      const isApprovedBool = Boolean(st.isApproved) && finalStatus !== 'rejected';
      const sanitized = sanitizeAndResolveStationMedia(
        {
          ...st,
          type: typeList,
          gasPressure: metanP,
        },
        req,
        { includePrivate: true }
      );
      return {
        ...sanitized,
        isApproved: isApprovedBool,
        is_approved: isApprovedBool,
        status: finalStatus,
        rejectedAt: st.rejectedAt || null,
        rejectedSeenAt: st.rejectedSeenAt || null,
      };
    });

    // Foydalanuvchi hisobidagi has_location holatini bazadagi shahobchalar soniga moslash
    const activeStations = stations.filter(s => s.status !== 'rejected');
    if (activeStations.length > 0) {
      await query(
        `UPDATE users SET has_location = true, can_add_station = true WHERE id = $1 AND (has_location = false OR can_add_station = false)`,
        [targetOwnerId]
      ).catch(() => {});
    } else if (stations.length === 0) {
      await query(
        `UPDATE users SET has_location = false, location_name = NULL WHERE id = $1 AND role != 'super_admin' AND has_location = true AND COALESCE(registered_via_location, false) = false`,
        [targetOwnerId]
      ).catch(() => {});
    }

    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Pragma': 'no-cache',
      'Expires': '0',
    });

    res.json({ success: true, count: stations.length, stations });
  } catch (err) {
    console.error('GetMyStations xatosi:', err);
    res.status(500).json({ success: false, message: 'Shahobchalarni yuklashda xatolik: ' + err.message });
  }
};

// Foydalanuvchi rad etilgan manzilni ko'rgan vaqtni qayd etish (shundan so'ng 24 soat o'tgach profildan o'chadi)
export const markRejectedStationsSeen = async (req, res) => {
  try {
    const userId = req.user?.id || req.body?.userId || null;
    const phone = req.body?.phone || req.user?.phone || null;
    const rawIds = Array.isArray(req.body?.stationIds) ? req.body.stationIds : [];
    const validIds = rawIds.filter((id) => isUuid(id));
    const phoneDigits = phone ? String(phone).replace(/\D/g, '') : '';
    const last9 = phoneDigits.length >= 9 ? phoneDigits.slice(-9) : '';
    let targetOwnerId = isUuid(userId) ? userId : null;

    if (!targetOwnerId && phoneDigits) {
      const uRes = await query(
        `SELECT id FROM users WHERE REGEXP_REPLACE(phone, '\\D', '', 'g') = $1 OR ($2 != '' AND RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 9) = $2) LIMIT 1`,
        [phoneDigits, last9]
      ).catch(() => ({ rows: [] }));
      if (uRes.rows.length > 0) targetOwnerId = uRes.rows[0].id;
    }

    if (!targetOwnerId && !phoneDigits) {
      return res.json({ success: true, stations: [] });
    }

    const conditions = ["status = 'rejected'"];
    const params = [];
    const ownerConds = [];

    if (targetOwnerId) {
      params.push(targetOwnerId);
      ownerConds.push(`owner_id = $${params.length}::uuid`);
    }
    if (phoneDigits) {
      params.push(phoneDigits, last9);
      ownerConds.push(
        `(REGEXP_REPLACE(phone, '\\D', '', 'g') = $${params.length - 1} OR ($${params.length} != '' AND RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 9) = $${params.length}))`
      );
    }
    conditions.push(`(${ownerConds.join(' OR ')})`);

    if (validIds.length > 0) {
      params.push(validIds);
      conditions.push(`id = ANY($${params.length}::uuid[])`);
    }

    const result = await query(
      `UPDATE stations
       SET rejected_seen_at = COALESCE(rejected_seen_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE ${conditions.join(' AND ')}
       RETURNING id, rejected_seen_at AS "rejectedSeenAt"`,
      params
    );

    res.json({ success: true, stations: result.rows });
  } catch (err) {
    console.error('MarkRejectedStationsSeen xatosi:', err);
    res.status(500).json({ success: false, message: 'Rad etilgan manzil vaqtini qayd etishda xatolik.' });
  }
};

// Yangi shahobcha qo'shish (To'liq PostgreSQL Transaction & Concurrency Lock)
export const createStation = async (req, res) => {
  const {
    name,
    lat,
    lng,
    address,
    city,
    phone,
    isOpen,
    reopenTime,
    prices,
    pressures,
    gasPressure,
    types,
    description,
    images,
    verificationImages,
    amenities,
    payments,
  } = req.body;

  if (!name || lat === undefined || lng === undefined) {
    return res.status(400).json({ success: false, message: 'Nomi va geolokatsiya (lat/lng) kiritilishi shart.' });
  }

  let ownerId = req.user ? req.user.id : null;
  const requestedOwnerId = req.body.userId || req.body.ownerId || req.body.createdBy;
  const requestedOwnerPhone = req.body.ownerPhone || req.body.userPhone || req.body.phone || phone || '';
  const cleanOwnerPhone = requestedOwnerPhone ? requestedOwnerPhone.replace(/\s+/g, '') : '';
  const ownerDigits = (requestedOwnerPhone || '').replace(/\D/g, '');

  if (!ownerId && requestedOwnerId && isUuid(requestedOwnerId)) {
    const uRes = await query(`SELECT id FROM users WHERE id = $1 LIMIT 1`, [requestedOwnerId]);
    if (uRes.rows.length > 0) {
      ownerId = uRes.rows[0].id;
    }
  }

  if (!ownerId && ownerDigits) {
    const uRes = await query(`SELECT id FROM users WHERE REGEXP_REPLACE(phone, '\\D', '', 'g') = $1 LIMIT 1`, [ownerDigits]);
    if (uRes.rows.length > 0) {
      ownerId = uRes.rows[0].id;
    }
  }

  // Foydalanuvchini users jadvaliga kiritish/yangilash (owner_id qat'iyan NULL bo'lmasligi va profilingizga bog'lanishi uchun)
  if (!ownerId) {
    const newUserId = (requestedOwnerId && isUuid(requestedOwnerId)) ? requestedOwnerId : crypto.randomUUID();
    const formattedPhone = cleanOwnerPhone ? (cleanOwnerPhone.startsWith('+') ? cleanOwnerPhone : ('+' + cleanOwnerPhone)) : '+998000000000';
    const authorName = req.body.responsiblePerson || req.body.authorName || name.trim() || 'Foydalanuvchi';
    
    await query(
      `INSERT INTO users (id, phone, first_name, role, has_location, can_add_station, created_at, updated_at)
       VALUES ($1, $2, $3, 'owner', true, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE SET has_location = true, can_add_station = true`,
      [newUserId, formattedPhone, authorName]
    ).catch(() => {});
    ownerId = newUserId;
  } else {
    await query(
      `UPDATE users SET has_location = true, can_add_station = true WHERE id = $1`,
      [ownerId]
    ).catch(() => {});
  }

  const isApproved = Boolean(req.user && req.user.role === 'super_admin');
  const stationStatus = isApproved ? 'approved' : 'pending';

  const normalizedTypes = Array.isArray(types) && types.length > 0
    ? types
    : (prices && typeof prices === 'object' ? Object.keys(prices) : ['metan']);

  const finalGasPressure = Number(gasPressure || pressures?.metan || 200);
  const trimmedName = name.trim();
  const parsedLat = parseFloat(lat);
  const parsedLng = parseFloat(lng);

  // PostgreSQL tranzaksiyasi: stations, fuel_prices, amenities, payments va users yangilanishi bitta ulanishda atomar bajariladi
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Poyga holati (Race Condition) va dublikatlardan himoyalash:
    // Bir xil foydalanuvchi bir vaqtda bir nechta so'rov yuborsa, tranzaksiya darajasida advisory lock olamiz
    if (ownerId || cleanOwnerPhone) {
      const lockIdentifier = `${ownerId || cleanOwnerPhone}_${trimmedName.toLowerCase()}`;
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockIdentifier]);

      // Lock ostida so'nggi 3 daqiqa ichida yaratilgan dublikat borligini tekshiramiz
      const dupCheck = await client.query(
        `SELECT s.id, s.name, s.lat, s.lng, s.address, s.city, s.phone,
                s.is_open AS "isOpen", s.reopen_time AS "reopenTime",
                s.rating, s.rating_count AS "ratingCount", s.owner_id AS "ownerId",
                s.is_approved AS "isApproved", s.status, s.rejected_at AS "rejectedAt", s.rejected_seen_at AS "rejectedSeenAt", s.created_at AS "createdAt",
                s.description, s.images, s.verification_images AS "verificationImages", s.types, s.gas_pressure AS "gasPressure"
         FROM stations s
         WHERE (s.owner_id = $1 OR (s.phone = $2 AND $2 != ''))
           AND LOWER(TRIM(s.name)) = LOWER($3)
           AND ABS(s.lat - $4) < 0.0005
           AND ABS(s.lng - $5) < 0.0005
           AND s.created_at >= NOW() - INTERVAL '3 minutes'
         ORDER BY s.created_at DESC
         LIMIT 1`,
        [ownerId, phone || cleanOwnerPhone, trimmedName, parsedLat, parsedLng]
      );

      if (dupCheck.rows.length > 0) {
        await client.query('COMMIT');
        const existingSt = sanitizeAndResolveStationMedia(
          {
            ...dupCheck.rows[0],
            type: dupCheck.rows[0].types || ['metan'],
            prices: prices || {},
            pressures: pressures || {},
            amenities: amenities || {},
            payments: payments || {},
          },
          req,
          { includePrivate: true }
        );
        return res.status(200).json({
          success: true,
          station: existingSt,
          message: 'Shahobcha allaqachon qabul qilingan, moderatsiya ko\'rib chiqilmoqda.',
        });
      }
    }

    const storedStationImages = persistStationImages(images);
    const storedVerificationImages = persistVerificationImages(verificationImages, images);

    // 1. Foydalanuvchi hisobini yangilash (faqat hali faollashmagan bo'lsagina yangilaydi, row lock contention oldini olish)
    if (ownerId) {
      await client.query(
        `UPDATE users SET has_location = true, can_add_station = true WHERE id = $1 AND (has_location = false OR can_add_station = false)`,
        [ownerId]
      );
    }

    // 2. Shahobcha kiritish (stations jadvali)
    const stResult = await client.query(
      `INSERT INTO stations (
        name, lat, lng, address, city, phone, is_open, reopen_time,
        owner_id, is_approved, status, description, images, types, gas_pressure, verification_images
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       RETURNING *`,
      [
        trimmedName,
        parsedLat,
        parsedLng,
        address || 'Toshkent shahri',
        city || 'Toshkent',
        phone || '',
        isOpen ?? true,
        reopenTime || '',
        ownerId,
        isApproved,
        stationStatus,
        description || '',
        JSON.stringify(storedStationImages),
        JSON.stringify(normalizedTypes),
        finalGasPressure,
        JSON.stringify(storedVerificationImages),
      ]
    );

    const station = stResult.rows[0];

    // 3. Yoqilg'i narxlarini saqlash (fuel_prices jadvali)
    const savedPrices = {};
    const savedPressures = {};

    if (prices && typeof prices === 'object') {
      for (const [fuelType, pData] of Object.entries(prices)) {
        if (pData !== undefined && pData !== null) {
          const price = typeof pData === 'object' ? Number(pData.price || 0) : Number(pData || 0);
          const pressure = typeof pData === 'object' 
            ? Number(pData.pressure || pData.pressure_atm || 0) 
            : Number(pressures?.[fuelType] || (fuelType === 'metan' ? finalGasPressure : 0));

          if (price > 0 || pressure > 0) {
            await client.query(
              `INSERT INTO fuel_prices (station_id, fuel_type, price, pressure_atm, is_available)
               VALUES ($1, $2, $3, $4, true)
               ON CONFLICT (station_id, fuel_type) DO UPDATE SET price = $3, pressure_atm = $4, is_available = true`,
              [station.id, fuelType, price, pressure]
            );
            savedPrices[fuelType] = price;
            if (pressure > 0) savedPressures[fuelType] = pressure;
          }
        }
      }
    }

    // 4. Qulayliklarni saqlash (station_amenities jadvali)
    let savedAmenities = null;
    if (amenities && typeof amenities === 'object') {
      const amRes = await client.query(
        `INSERT INTO station_amenities (station_id, coffee, toilet, shop, car_wash, prayer_room, wifi, food, tires)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (station_id) DO UPDATE SET 
           coffee = $2, toilet = $3, shop = $4, car_wash = $5, prayer_room = $6, wifi = $7, food = $8, tires = $9
         RETURNING coffee, toilet, shop, car_wash AS "carWash", prayer_room AS "prayerRoom", wifi, food, tires`,
        [
          station.id,
          Boolean(amenities.coffee),
          Boolean(amenities.toilet),
          Boolean(amenities.shop),
          Boolean(amenities.car_wash || amenities.carWash),
          Boolean(amenities.prayer_room || amenities.prayerRoom),
          Boolean(amenities.wifi),
          Boolean(amenities.food),
          Boolean(amenities.tires),
        ]
      );
      savedAmenities = amRes.rows[0];
    }

    // 5. To'lov turlarini saqlash (station_payments jadvali)
    let savedPayments = null;
    if (payments && typeof payments === 'object') {
      const pmRes = await client.query(
        `INSERT INTO station_payments (station_id, cash, uzcard, humo, visa, mastercard)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (station_id) DO UPDATE SET
           cash = $2, uzcard = $3, humo = $4, visa = $5, mastercard = $6
         RETURNING cash, uzcard, humo, visa, mastercard`,
        [
          station.id,
          payments.cash !== false,
          payments.uzcard !== false,
          payments.humo !== false,
          Boolean(payments.visa),
          Boolean(payments.mastercard),
        ]
      );
      savedPayments = pmRes.rows[0];
    }

    // Barcha operatsiyalar muvaffaqiyatli yakunlangach, atomar COMMIT qilamiz
    await client.query('COMMIT');

    const fullStation = {
      id: station.id,
      name: station.name,
      lat: station.lat,
      lng: station.lng,
      address: station.address,
      city: station.city,
      phone: station.phone,
      isOpen: station.is_open,
      reopenTime: station.reopen_time,
      rating: parseFloat(station.rating || 5.0),
      ratingCount: station.rating_count || 1,
      ownerId: station.owner_id,
      isApproved: station.is_approved,
      status: station.status || 'pending',
      description: station.description,
      images: resolveStationImages(Array.isArray(station.images) ? station.images : storedStationImages, req),
      verificationImages: resolveVerificationImages(station.verification_images || storedVerificationImages, req),
      types: normalizedTypes,
      type: normalizedTypes,
      gasPressure: finalGasPressure,
      prices: savedPrices,
      pressures: savedPressures,
      amenities: savedAmenities || amenities || {},
      payments: savedPayments || payments || {},
      createdAt: station.created_at,
    };

    res.status(201).json({
      success: true,
      station: fullStation,
      message: isApproved ? 'Shahobcha ma\'lumotlar bazasiga saqlandi!' : 'Shahobcha yuborildi, admin tasdig\'i kutilmoqda.',
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('CreateStation tranzaksiya xatosi (ROLLBACK):', err);
    res.status(500).json({ success: false, message: 'Shahobcha saqlashda server xatoligi: ' + err.message });
  } finally {
    client.release();
  }
};

// Holatni yangilash (ochiq/yopiq, ochilish vaqti, telefon)
export const updateStationStatus = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.status(404).json({ success: false, message: 'Shahobcha topilmadi.' });
    }
    const { isOpen, reopenTime, phone } = req.body;

    const result = await query(
      `UPDATE stations
       SET is_open = COALESCE($1, is_open),
           reopen_time = COALESCE($2, reopen_time),
           phone = COALESCE($3, phone),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $4
       RETURNING *`,
      [isOpen, reopenTime, phone, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Shahobcha topilmadi.' });
    }

    res.json({ success: true, station: result.rows[0] });
  } catch (err) {
    console.error('UpdateStationStatus xatosi:', err);
    res.status(500).json({ success: false, message: 'Shahobcha holatini yangilashda xatolik.' });
  }
};

// Yoqilg'i narxi yoki gaz bosimini yangilash
export const updateFuelPrice = async (req, res) => {
  try {
    const { id, fuelType } = req.params;
    if (!isUuid(id)) {
      return res.status(404).json({ success: false, message: 'Shahobcha topilmadi.' });
    }
    const { price, pressure, isAvailable } = req.body;
    const numPrice = price !== undefined && price !== null ? Number(price) : null;
    const numPressure = pressure !== undefined && pressure !== null ? Number(pressure) : null;

    const result = await query(
      `INSERT INTO fuel_prices (station_id, fuel_type, price, pressure_atm, is_available, updated_at)
       VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
       ON CONFLICT (station_id, fuel_type) DO UPDATE SET
         price = CASE WHEN $3::numeric IS NOT NULL THEN $3::numeric ELSE fuel_prices.price END,
         pressure_atm = CASE WHEN $4::integer IS NOT NULL THEN $4::integer ELSE fuel_prices.pressure_atm END,
         is_available = CASE WHEN $5::boolean IS NOT NULL THEN $5::boolean ELSE fuel_prices.is_available END,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [id, fuelType, numPrice, numPressure, isAvailable ?? true]
    );

    if (fuelType === 'metan' && numPressure !== null && numPressure > 0) {
      await query(`UPDATE stations SET gas_pressure = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [numPressure, id]);
    }

    // Shahobchaning types massiviga fuelType mavjudligini ta'minlash
    const stQuery = await query(`SELECT types FROM stations WHERE id = $1`, [id]);
    if (stQuery.rows.length > 0) {
      const curTypes = Array.isArray(stQuery.rows[0].types) ? stQuery.rows[0].types : [];
      if (!curTypes.includes(fuelType)) {
        const nextTypes = [...curTypes, fuelType];
        await query(`UPDATE stations SET types = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [JSON.stringify(nextTypes), id]);
      }
    }

    res.json({ success: true, fuel: result.rows[0] });
  } catch (err) {
    console.error('UpdateFuelPrice xatosi:', err);
    res.status(500).json({ success: false, message: 'Yoqilg\'i ma\'lumotini yangilashda xatolik: ' + err.message });
  }
};

// Yoqilg'ini o'chirish (masalan: gaz sotilmaydigan bo'lsa yoqilg'i turini o'chirib yuborish)
export const deleteFuel = async (req, res) => {
  try {
    const { id, fuelType } = req.params;
    if (!isUuid(id)) {
      return res.json({ success: true, message: 'Yoqilg\'i muvaffaqiyatli o\'chirildi.' });
    }

    // 1. fuel_prices jadvalidan o'chirish
    await query(`DELETE FROM fuel_prices WHERE station_id = $1 AND fuel_type = $2`, [id, fuelType]);

    // 2. stations jadvalidagi types massividan o'chirish
    const stQuery = await query(`SELECT types, gas_pressure FROM stations WHERE id = $1`, [id]);
    if (stQuery.rows.length > 0) {
      const curTypes = Array.isArray(stQuery.rows[0].types) ? stQuery.rows[0].types : [];
      const updatedTypes = curTypes.filter((t) => t !== fuelType);

      let updateSql = `UPDATE stations SET types = $1, updated_at = CURRENT_TIMESTAMP`;
      const updateParams = [JSON.stringify(updatedTypes)];

      if (fuelType === 'metan') {
        updateSql += `, gas_pressure = 0`;
      }
      updateSql += ` WHERE id = $${updateParams.length + 1} RETURNING *`;
      updateParams.push(id);

      const updRes = await query(updateSql, updateParams);
      return res.json({ success: true, message: `${fuelType} yoqilg'isi o'chirildi.`, station: updRes.rows[0] });
    }

    res.json({ success: true, message: `${fuelType} yoqilg'isi o'chirildi.` });
  } catch (err) {
    console.error('DeleteFuel xatosi:', err);
    res.status(500).json({ success: false, message: 'Yoqilg\'ini o\'chirishda xatolik: ' + err.message });
  }
};

// Shahobchani o'chirish (Avtomatik o'chiriladi va sababi feedbacks jadvaliga yoziladi)
export const deleteStation = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      // Agar eski frontend xotirasidagi demo ID bo'lsa, xatolik chiqarmasdan muvaffaqiyatli deb qaytarish
      return res.json({ success: true, message: 'Shahobcha muvaffaqiyatli o\'chirildi.' });
    }

    const { reason, authorName, authorPhone, userId } = req.body || {};

    // 1. O'chirilayotgan shahobcha nomini olamiz
    const stRes = await query('SELECT name, address, owner_id, phone FROM stations WHERE id = $1', [id]);
    if (stRes.rows.length === 0) {
      return res.json({ success: true, message: 'Shahobcha allaqachon o\'chirilgan.' });
    }
    const stationName = stRes.rows[0]?.name || 'Noma\'lum shahobcha';
    const stationAddress = stRes.rows[0]?.address || '';
    const stationOwnerId = stRes.rows[0]?.owner_id;
    const stationPhone = stRes.rows[0]?.phone || '';

    // Xavfsizlik: Faqat Super Admin yoki manzil egasigina o'chira oladi
    const isSuperAdmin = req.user && (req.user.role === 'super_admin' || req.user.role === 'admin');
    const isOwner = req.user?.id && stationOwnerId && req.user.id === stationOwnerId;
    const isClientOwner = (userId && stationOwnerId && userId === stationOwnerId) ||
      (authorPhone && stationPhone && authorPhone.replace(/\D/g, '') !== '' && authorPhone.replace(/\D/g, '') === stationPhone.replace(/\D/g, ''));

    if (!isSuperAdmin && !isOwner && !isClientOwner) {
      return res.status(403).json({
        success: false,
        message: 'Ruxsat berilmadi. Siz faqat o\'zingiz yaratgan manzilni o\'chira olasiz.',
      });
    }

    // 2. user_notifications dagi bog'lanishlarni tozalaymiz
    await query('UPDATE user_notifications SET station_id = NULL WHERE station_id = $1', [id]).catch(() => {});

    // 3. Shahobchani bazadan butunlay o'chiramiz
    await query('DELETE FROM stations WHERE id = $1', [id]);

    // 4. Agar foydalanuvchi sababini kiritgan bo'lsa, Super Adminga bildirishnoma (feedbacks) sifatida saqlaymiz
    if (reason && String(reason).trim()) {
      const msg = `[O'chirilgan manzil]: ${stationName}${stationAddress ? ` (${stationAddress})` : ''}\n[O'chirish sababi]: ${String(reason).trim()}`;
      const uid = (userId && isUuid(userId)) ? userId : ((req.user?.id && isUuid(req.user.id)) ? req.user.id : (isUuid(stRes.rows[0]?.owner_id) ? stRes.rows[0]?.owner_id : null));
      await query(
        `INSERT INTO feedbacks (user_id, author_name, author_phone, type, message, status)
         VALUES ($1, $2, $3, 'shikoyat', $4, 'yangi')`,
        [uid, authorName || 'Foydalanuvchi', authorPhone || '', msg]
      ).catch((e) => console.warn('O\'chirish sababini saqlashda ogohlantirish:', e.message));
    }

    res.json({ success: true, message: 'Shahobcha muvaffaqiyatli o\'chirildi.' });
  } catch (err) {
    console.error('DeleteStation xatosi:', err);
    res.status(500).json({ success: false, message: 'Shahobchani o\'chirishda xatolik.' });
  }
};
