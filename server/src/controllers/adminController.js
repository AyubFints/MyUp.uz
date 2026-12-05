import { query } from '../config/db.js';
import { getLiveTrafficStats } from './analyticsController.js';
import {
  persistMediaValue,
  persistStationImages,
  persistVerificationImages,
  resolveStationImages,
  resolveVerificationImages,
} from '../utils/mediaStorage.js';

const isUuid = (id) =>
  typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

// Super Admin Asosiy Statistikasi (Dashboard Stats)
export const getDashboardStats = async (req, res) => {
  try {
    // 1. Foydalanuvchilar, Shahobchalar va Jonli trafik
    const [
      usersCount,
      stationsCount,
      openStationsCount,
      pendingStationsCount,
      approvedStationsCount,
      rejectedStationsCount,
      feedbacksCount,
      newFeedbacksCount,
      traffic
    ] = await Promise.all([
      query('SELECT COUNT(*)::int AS count FROM users'),
      query('SELECT COUNT(*)::int AS count FROM stations'),
      query("SELECT COUNT(*)::int AS count FROM stations WHERE is_open = true AND (status != 'rejected' OR status IS NULL)"),
      query("SELECT COUNT(*)::int AS count FROM stations WHERE is_approved = false AND (status IS NULL OR status NOT IN ('rejected', 'approved')) AND rejected_at IS NULL"),
      query("SELECT COUNT(*)::int AS count FROM stations WHERE (is_approved = true OR status = 'approved') AND (status IS NULL OR status != 'rejected')"),
      query("SELECT COUNT(*)::int AS count FROM stations WHERE status = 'rejected'"),
      query('SELECT COUNT(*)::int AS count FROM feedbacks'),
      query("SELECT id FROM feedbacks WHERE status = 'yangi' ORDER BY created_at DESC"),
      getLiveTrafficStats(),
    ]);

    const newFeedbackIds = (newFeedbacksCount.rows || []).map((row) => row.id);

    // 2. Yoqilg'i turlari bo'yicha taqsimot
    const fuelStats = await query(`
      SELECT fuel_type AS "fuelType", COUNT(*)::int AS count
      FROM fuel_prices
      WHERE is_available = true
      GROUP BY fuel_type
    `);

    // 3. Metan gazining o'rtacha bosimi (atm)
    const metanAvg = await query(`
      SELECT ROUND(AVG(pressure_atm), 1) AS "avgPressure"
      FROM fuel_prices fp
      JOIN stations s ON fp.station_id = s.id
      WHERE fp.fuel_type = 'metan' AND s.is_open = true AND fp.pressure_atm > 0
    `);

    // 4. Oxirgi harakatlar (Loglar)
    const recentFeedbacks = await query(`
      SELECT id, author_name AS author, type, message, status, created_at AS "createdAt"
      FROM feedbacks
      ORDER BY created_at DESC
      LIMIT 5
    `);

    res.json({
      success: true,
      stats: {
        todayVisits: traffic.todayVisits,
        yesterdayVisits: traffic.yesterdayVisits,
        onlineUsers: traffic.onlineUsers,
        dailyHistory: traffic.dailyHistory,
        totalUsers: usersCount.rows[0].count,
        totalStations: stationsCount.rows[0].count,
        totalLocations: stationsCount.rows[0].count,
        approvedStations: approvedStationsCount.rows[0].count,
        openStations: openStationsCount.rows[0].count,
        pendingStations: pendingStationsCount.rows[0].count,
        rejectedStations: rejectedStationsCount.rows[0].count,
        totalFeedbacks: feedbacksCount.rows[0].count,
        newFeedbacks: newFeedbackIds.length,
        newFeedbackIds,
        averageMetanPressure: parseFloat(metanAvg.rows[0]?.avgPressure) || 0,
        fuelBreakdown: fuelStats.rows,
        recentFeedbacks: recentFeedbacks.rows,
      },
    });
  } catch (err) {
    console.error('GetDashboardStats xatosi:', err);
    res.status(500).json({ success: false, message: 'Statistikalarni hisoblashda xatolik.' });
  }
};

// Barcha shahobchalar ro'yxati (Super Admin uchun: tasdiqlangan, kutilayotgan va rad etilganlar to'liq tarixi)
export const getAllStationsAdmin = async (req, res) => {
  try {
    const isCompact = req.query.compact === '1' || req.query.compact === 'true';
    const result = isCompact
      ? await query(`
          SELECT
            s.id, s.name, s.lat, s.lng, s.address, s.city, s.phone,
            s.is_open AS "isOpen", s.owner_id AS "ownerId",
            s.is_approved AS "isApproved", s.created_at AS "createdAt",
            s.status, s.rejected_at AS "rejectedAt", s.rejected_seen_at AS "rejectedSeenAt", s.types, s.gas_pressure AS "gasPressure"
          FROM stations s
          ORDER BY s.created_at DESC
        `)
      : await query(`
      SELECT 
        s.id, s.name, s.lat, s.lng, s.address, s.city, s.phone,
        s.is_open AS "isOpen", s.reopen_time AS "reopenTime",
        s.rating, s.rating_count AS "ratingCount", s.owner_id AS "ownerId",
        s.is_approved AS "isApproved", s.created_at AS "createdAt",
        s.status, s.rejected_at AS "rejectedAt", s.rejected_seen_at AS "rejectedSeenAt",
        s.description, s.images, s.verification_images AS "verificationImages", s.types, s.gas_pressure AS "gasPressure",
        u.first_name AS "ownerFirstName", u.last_name AS "ownerLastName", u.phone AS "ownerPhone",
        COALESCE(
          json_object_agg(
            fp.fuel_type, fp.price
          ) FILTER (WHERE fp.fuel_type IS NOT NULL), '{}'::json
        ) AS prices,
        to_jsonb(sa.*) - 'station_id' AS amenities,
        to_jsonb(sp.*) - 'station_id' AS payments
      FROM stations s
      LEFT JOIN users u ON s.owner_id = u.id
      LEFT JOIN fuel_prices fp ON s.id = fp.station_id
      LEFT JOIN station_amenities sa ON s.id = sa.station_id
      LEFT JOIN station_payments sp ON s.id = sp.station_id
      GROUP BY s.id, u.id, sa.station_id, sp.station_id
      ORDER BY s.created_at DESC
    `);

    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Pragma': 'no-cache',
      'Expires': '0',
    });

    const stations = isCompact
      ? result.rows
      : result.rows.map((st) => {
          let imgs = st.images;
          if (typeof imgs === 'string') {
            try { imgs = JSON.parse(imgs); } catch { imgs = []; }
          }
          const imgsArr = Array.isArray(imgs) ? imgs : [];
          let verif = st.verificationImages;
          if (typeof verif === 'string') {
            try { verif = JSON.parse(verif); } catch { verif = {}; }
          }
          const hasImgData = imgsArr.some((x) => typeof x === 'string' && x.trim().startsWith('data:'));
          const hasVerifData =
            verif &&
            typeof verif === 'object' &&
            Object.values(verif).some((v) => typeof v === 'string' && v.trim().startsWith('data:'));

          const cleanImgs = hasImgData ? persistStationImages(imgsArr) : imgsArr;
          const cleanVerif = hasVerifData ? persistVerificationImages(verif, []) : verif;

          if ((hasImgData || hasVerifData) && isUuid(st.id)) {
            query(
              `UPDATE stations SET images = $1::jsonb, verification_images = $2::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
              [JSON.stringify(cleanImgs), JSON.stringify(cleanVerif || {}), st.id]
            ).catch(() => {});
          }

          return {
            ...st,
            images: resolveStationImages(cleanImgs, req),
            verificationImages: resolveVerificationImages(cleanVerif, req),
          };
        });

    res.json({ success: true, count: stations.length, stations });
  } catch (err) {
    console.error('GetAllStationsAdmin xatosi:', err);
    res.status(500).json({ success: false, message: 'Admin shahobchalarini yuklashda xatolik.' });
  }
};

export const approveStation = async (req, res) => {
  try {
    const { id } = req.params;
    const { isApproved } = req.body;
    const isApprovedBool = isApproved === true || isApproved === 'true';

    if (!isUuid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Yaroqsiz shahobcha identifikatori (UUID talab qilinadi).',
      });
    }

    // 1. Manzilning bazadagi joriy holatini tekshirish
    const currentRes = await query(
      `SELECT id, name, status, is_approved, rejected_at, rejected_seen_at, owner_id, phone 
       FROM stations 
       WHERE id = $1 LIMIT 1`,
      [id]
    );

    if (currentRes.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Shahobcha ma\'lumotlar bazasidan topilmadi.',
      });
    }

    const existingStation = currentRes.rows[0];

    // 2. Himoya: Bitta holatga ikki marta takroriy qaror yuborilishining oldini olish
    if (existingStation.status === 'approved' && isApprovedBool) {
      return res.status(409).json({
        success: false,
        message: 'Ushbu manzil allaqachon tasdiqlangan.',
        currentStatus: existingStation.status,
        isApproved: existingStation.is_approved,
      });
    }
    if (existingStation.status === 'rejected' && !isApprovedBool) {
      return res.status(409).json({
        success: false,
        message: 'Ushbu manzil allaqachon rad etilgan.',
        currentStatus: existingStation.status,
        isApproved: existingStation.is_approved,
      });
    }

    // 3. Atomar UPDATE: Qarorni PostgreSQL bazasiga yozish
    const result = await query(
      `UPDATE stations SET 
         is_approved = $1, 
         status = $2, 
         rejected_at = $3, 
         rejected_seen_at = NULL,
         updated_at = CURRENT_TIMESTAMP 
       WHERE id = $4
       RETURNING id, name, lat, lng, address, city, phone, is_approved, status, rejected_at, rejected_seen_at, owner_id`,
      [
        isApprovedBool,
        isApprovedBool ? 'approved' : 'rejected',
        isApprovedBool ? null : new Date(),
        id,
      ]
    );

    // 4. Affected rows tekshiruvi: Agar ayni shu soniyada boshqa admin qaror bergan bo'lsa
    if (result.rowCount === 0 || result.rows.length === 0) {
      return res.status(409).json({
        success: false,
        message: 'Ushbu manzilga ayni paytda boshqa admin tomonidan qaror qabul qilib bo\'lingan.',
      });
    }

    const station = result.rows[0];

    // 5. Audit jurnaliga (admin_logs) qarorni qayd etish
    const adminId = req.user?.id && isUuid(req.user.id) ? req.user.id : null;
    await query(
      `INSERT INTO admin_logs (admin_id, action, target_type, target_id, details)
       VALUES ($1, $2, 'station', $3, $4)`,
      [
        adminId,
        isApprovedBool ? 'APPROVE_STATION' : 'REJECT_STATION',
        id,
        JSON.stringify({
          stationName: station.name,
          decision: isApprovedBool ? 'approved' : 'rejected',
          adminPhone: req.user?.phone || req.user?.phoneNumber || 'Admin',
        }),
      ]
    ).catch((logErr) => console.warn('Admin log yozishda ogohlantirish:', logErr.message));

    // 6. Foydalanuvchining bildirishnomalar (notifications) bo'limiga xabar yuborish
    try {
      const notifTitle = isApprovedBool ? "Joylashuv tasdiqlandi!" : "Yaratgan manzilingiz rad etildi";
      const notifBadge = isApprovedBool ? "Tasdiqlandi" : "Rad etildi";
      const notifType = isApprovedBool ? "station_approved" : "station_rejected";
      const notifMsg = isApprovedBool
        ? "Joylashuv tasdiqlandi! Sizdan har kuni jonli ma'lumotlarni to'ldirib turishingizni so'rab qolamiz: gaz bosimini jonli kiritib turing, yoqilg'i narxlarini to'g'ri va jonli o'zgartirib turing hamda ochiq/yopiq holatlarini ham kiritib turing, iltimos!"
        : `Siz yaratgan "${station.name}" manzili Dastur Administratsiyasi tomonidan rad etildi.`;

      let safeOwnerId = isUuid(station.owner_id) ? station.owner_id : null;
      let targetUserPhone = station.phone || null;

      if (safeOwnerId) {
        const uRes = await query(`SELECT id, phone FROM users WHERE id = $1 LIMIT 1`, [safeOwnerId]).catch(() => ({ rows: [] }));
        if (uRes.rows.length > 0 && uRes.rows[0].phone) {
          targetUserPhone = uRes.rows[0].phone;
        }
      } else if (targetUserPhone) {
        const pDigits = targetUserPhone.replace(/\D/g, '');
        const last9 = pDigits.length >= 9 ? pDigits.slice(-9) : pDigits;
        if (last9) {
          const uRes = await query(
            `SELECT id, phone FROM users WHERE REGEXP_REPLACE(phone, '\\D', '', 'g') = $1 OR ($2 != '' AND LENGTH($2) = 9 AND RIGHT(REGEXP_REPLACE(phone, '\\D', '', 'g'), 9) = $2) LIMIT 1`,
            [pDigits, last9]
          ).catch(() => ({ rows: [] }));
          if (uRes.rows.length > 0) {
            safeOwnerId = uRes.rows[0].id;
            targetUserPhone = uRes.rows[0].phone || targetUserPhone;
          }
        }
      }

      if (targetUserPhone && targetUserPhone.includes('+998+998')) {
        targetUserPhone = targetUserPhone.replace('+998+998', '+998');
      }

      const safeStationId = isUuid(station.id) ? station.id : null;

      await query(
        `INSERT INTO user_notifications (user_id, user_phone, station_id, title, message, badge, type, is_read, read_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, false, NULL)`,
        [safeOwnerId, targetUserPhone, safeStationId, notifTitle, notifMsg, notifBadge, notifType]
      );
    } catch (notifErr) {
      console.warn("Bildirishnoma saqlashda xatolik:", notifErr.message);
    }

    const safeStation = {
      id: station.id,
      name: station.name,
      lat: station.lat,
      lng: station.lng,
      address: station.address,
      city: station.city,
      phone: station.phone,
      isApproved: isApprovedBool,
      is_approved: isApprovedBool,
      status: isApprovedBool ? 'approved' : 'rejected',
      rejectedAt: isApprovedBool ? null : (station.rejected_at || new Date().toISOString()),
      rejected_at: isApprovedBool ? null : (station.rejected_at || new Date().toISOString()),
      rejectedSeenAt: null,
      rejected_seen_at: null,
    };

    res.json({
      success: true,
      station: safeStation,
      message: isApprovedBool ? 'Shahobcha tasdiqlandi' : 'Shahobcha rad etildi',
    });
  } catch (err) {
    console.error('ApproveStation xatosi:', err);
    res.status(500).json({ success: false, message: 'Tasdiqlashda xatolik: ' + err.message });
  }
};

// Super Admin tomonidan shahobchani bazadan butunlay o'chirish
export const deleteStationAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.json({ success: true, message: 'Shahobcha muvaffaqiyatli o\'chirildi.' });
    }

    // 1. Shahobcha nomini va egasini olamiz
    const stRes = await query('SELECT name, owner_id FROM stations WHERE id = $1', [id]);
    const stationName = stRes.rows[0]?.name || 'Shahobcha';
    const ownerId = stRes.rows[0]?.owner_id;

    // 2. user_notifications dagi bog'lanishlarni xavfsiz tozalash
    await query('UPDATE user_notifications SET station_id = NULL WHERE station_id = $1', [id]).catch(() => {});

    // 3. Shahobchani bazadan butunlay o'chirish (bog'liq jadvallar CASCADE bo'yicha tozalanadi)
    await query('DELETE FROM stations WHERE id = $1', [id]);

    // 4. Agar shahobcha egasining boshqa manzillari qolmagan bo'lsa, has_location ni false qilish
    if (ownerId && isUuid(ownerId)) {
      const remaining = await query('SELECT COUNT(*)::int AS count FROM stations WHERE owner_id = $1', [ownerId]);
      if (Number(remaining.rows[0]?.count || 0) === 0) {
        await query(
          `UPDATE users SET has_location = false, location_name = NULL WHERE id = $1 AND role != 'super_admin'`,
          [ownerId]
        ).catch(() => {});
      }
    }

    // 5. Admin audit log yozish (faqat xavfsiz UUID bo'lsa)
    const adminUuid = (req.user?.id && isUuid(req.user.id)) ? req.user.id : null;
    const targetUuid = (id && isUuid(id)) ? id : null;
    await query(
      `INSERT INTO admin_logs (admin_id, action, target_type, target_id, details)
       VALUES ($1, $2, $3, $4, $5)`,
      [adminUuid, 'DELETE_STATION', 'station', targetUuid, JSON.stringify({ name: stationName })]
    ).catch(() => {});

    res.json({
      success: true,
      message: `"${stationName}" muvaffaqiyatli o'chirildi.`
    });
  } catch (err) {
    console.error('DeleteStationAdmin xatosi:', err);
    res.status(500).json({ success: false, message: 'Shahobchani o\'chirishda xatolik yuz berdi.' });
  }
};

export const getAllUsers = async (req, res) => {
  try {
    const result = await query(`
      SELECT 
        id, phone, first_name AS "firstName", last_name AS "lastName", role, bio,
        has_location AS "hasLocation", can_add_station AS "canAddStation",
        location_name AS "locationName", responsible_person AS "responsiblePerson",
        location_phone AS "locationPhone", location_image AS "locationImage",
        created_at AS "createdAt"
      FROM users
      ORDER BY created_at DESC
    `);
    res.json({ success: true, count: result.rows.length, users: result.rows });
  } catch (err) {
    console.error('GetAllUsers xatosi:', err);
    res.status(500).json({ success: false, message: 'Foydalanuvchilarni yuklashda xatolik.' });
  }
};


// Foydalanuvchini o'chirish (Super Admin)
export const deleteUser = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUuid(id)) {
      return res.json({ success: true, message: "Foydalanuvchi muvaffaqiyatli o'chirildi." });
    }

    // Tekshirish
    const userRes = await query('SELECT id, phone, role, first_name, last_name FROM users WHERE id = $1', [id]);
    if (userRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Foydalanuvchi topilmadi.' });
    }

    const targetUser = userRes.rows[0];

    // Asosiy Super Adminni o'chirib yuborishdan himoyalash
    if (targetUser.role === 'super_admin' && targetUser.phone && targetUser.phone.includes('77 278 18 08')) {
      return res.status(400).json({ success: false, message: "Bosh Super Admin hisobini o'chirish taqiqlangan!" });
    }

    // O'chirish (bog'liq jadvallarda ON DELETE SET NULL bo'lgani sababli xavfsiz o'chadi)
    await query('DELETE FROM users WHERE id = $1', [id]);

    res.json({
      success: true,
      message: `${targetUser.first_name || 'Foydalanuvchi'} muvaffaqiyatli o'chirildi.`,
    });
  } catch (err) {
    console.error('DeleteUser xatosi:', err);
    res.status(500).json({ success: false, message: "Foydalanuvchini o'chirishda xatolik yuz berdi." });
  }
};


// Shahobcha tekshiruv rasmlarini yangilash / qo'shish (Super Admin)
export const updateStationVerificationPhotos = async (req, res) => {
  try {
    const { id } = req.params;
    const { slot, image, verificationImages } = req.body;

    if (!isUuid(id)) {
      return res.json({
        success: true,
        message: 'Tekshiruv rasmi muvaffaqiyatli saqlandi!',
        station: { id, verification_images: slot && image ? { [slot]: image } : (verificationImages || {}) }
      });
    }

    const stRes = await query('SELECT id, verification_images, images FROM stations WHERE id = $1', [id]);
    if (stRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Shahobcha topilmadi.' });
    }

    let currentVerif = stRes.rows[0].verification_images || {};
    if (typeof currentVerif === 'string') {
      try { currentVerif = JSON.parse(currentVerif); } catch (e) { currentVerif = {}; }
    }

    if (slot && image) {
      currentVerif[slot] = persistMediaValue(image, 'verification');
    } else if (verificationImages && typeof verificationImages === 'object') {
      const converted = {};
      for (const [k, v] of Object.entries(verificationImages)) {
        converted[k] = v ? persistMediaValue(v, 'verification') : '';
      }
      currentVerif = { ...currentVerif, ...converted };
    }

    const result = await query(
      `UPDATE stations SET verification_images = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *`,
      [JSON.stringify(currentVerif), id]
    );

    const updatedRow = result.rows[0];
    res.json({
      success: true,
      message: 'Tekshiruv rasmi muvaffaqiyatli saqlandi!',
      station: {
        ...updatedRow,
        images: resolveStationImages(updatedRow.images, req),
        verification_images: resolveVerificationImages(updatedRow.verification_images, req),
        verificationImages: resolveVerificationImages(updatedRow.verification_images, req),
      },
    });
  } catch (err) {
    console.error('UpdateStationVerificationPhotos xatosi:', err);
    res.status(500).json({ success: false, message: 'Rasmni saqlashda xatolik.' });
  }
};

// ============================================================
// AUDIT LOGS (PostgreSQL admin_logs)
// ============================================================
export const getAdminLogs = async (req, res) => {
  try {
    const result = await query(`
      SELECT 
        l.id,
        l.action,
        l.target_type AS "targetType",
        l.target_id AS "targetId",
        l.details,
        l.created_at AS "createdAt",
        COALESCE(u.first_name || ' ' || u.last_name, 'Super Admin') AS "adminName",
        COALESCE(u.phone, '+998 77 278 18 08') AS "adminPhone"
      FROM admin_logs l
      LEFT JOIN users u ON l.admin_id = u.id
      ORDER BY l.created_at DESC
      LIMIT 200
    `);

    // Format logs to match UI expected format
    const formatted = result.rows.map(r => {
      const details = r.details || {};
      const createdAt = r.createdAt ? new Date(r.createdAt) : new Date();
      const pad = n => String(n).padStart(2, '0');
      const timestamp = `${createdAt.getFullYear()}-${pad(createdAt.getMonth()+1)}-${pad(createdAt.getDate())} ${pad(createdAt.getHours())}:${pad(createdAt.getMinutes())}:${pad(createdAt.getSeconds())}`;

      return {
        id: r.id,
        timestamp,
        action: r.action,
        admin: details.admin || r.adminName || 'SuperAdmin (Ayubxon)',
        ip: details.ip || '127.0.0.1',
        location: details.location || 'Toshkent / Namangan',
        device: details.device || 'Windows / Chrome',
        status: details.status || 'Muvaffaqiyatli',
        severity: details.severity || 'low',
        createdAt: r.createdAt
      };
    });

    res.json({ success: true, logs: formatted });
  } catch (err) {
    console.error('GetAdminLogs xatosi:', err);
    res.status(500).json({ success: false, message: 'Audit jurnallarini olishda xato: ' + err.message });
  }
};

export const createAdminLog = async (req, res) => {
  try {
    const { action, targetType, targetId, details, severity, status } = req.body;
    const adminId = req.user?.id || null;
    const logDetails = {
      ...(details || {}),
      severity: severity || details?.severity || 'low',
      status: status || details?.status || 'Muvaffaqiyatli',
      ip: req.ip || '127.0.0.1',
      device: req.headers['user-agent'] ? 'Browser' : 'API Client'
    };

    const result = await query(`
      INSERT INTO admin_logs (admin_id, action, target_type, target_id, details)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [adminId, action, targetType || 'system', targetId || null, JSON.stringify(logDetails)]);

    res.json({ success: true, log: result.rows[0] });
  } catch (err) {
    console.error('CreateAdminLog xatosi:', err);
    res.status(500).json({ success: false, message: 'Log yaratishda xato: ' + err.message });
  }
};

// ============================================================
// BILLING CARDS (PostgreSQL admin_cards)
// ============================================================
export const getAdminCards = async (req, res) => {
  try {
    const result = await query(`
      SELECT 
        id, 
        card_number AS "cardNumber", 
        holder_name AS "holderName", 
        bank_name AS "bankName", 
        card_type AS "cardType", 
        is_primary AS "isPrimary", 
        balance, 
        created_at AS "createdAt"
      FROM admin_cards
      ORDER BY is_primary DESC, created_at DESC
    `);
    res.json({ success: true, cards: result.rows });
  } catch (err) {
    console.error('GetAdminCards xatosi:', err);
    res.status(500).json({ success: false, message: 'Kartalarni olishda xato.' });
  }
};

export const createAdminCard = async (req, res) => {
  try {
    const { cardNumber, holderName, bankName, cardType, isPrimary, balance } = req.body;
    if (!cardNumber) {
      return res.status(400).json({ success: false, message: 'Karta raqami kiritilishi shart.' });
    }

    if (isPrimary) {
      await query(`UPDATE admin_cards SET is_primary = false`);
    }

    const result = await query(`
      INSERT INTO admin_cards (card_number, holder_name, bank_name, card_type, is_primary, balance)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING 
        id, 
        card_number AS "cardNumber", 
        holder_name AS "holderName", 
        bank_name AS "bankName", 
        card_type AS "cardType", 
        is_primary AS "isPrimary", 
        balance, 
        created_at AS "createdAt"
    `, [cardNumber, holderName || 'Super Admin', bankName || 'Milliy Bank', cardType || 'uzcard', Boolean(isPrimary), balance || 0]);

    res.json({ success: true, card: result.rows[0] });
  } catch (err) {
    console.error('CreateAdminCard xatosi:', err);
    res.status(500).json({ success: false, message: 'Kartani saqlashda xato.' });
  }
};

export const setPrimaryAdminCard = async (req, res) => {
  try {
    const { id } = req.params;
    await query(`UPDATE admin_cards SET is_primary = false`);
    const result = await query(`
      UPDATE admin_cards 
      SET is_primary = true 
      WHERE id = $1 
      RETURNING 
        id, 
        card_number AS "cardNumber", 
        holder_name AS "holderName", 
        bank_name AS "bankName", 
        card_type AS "cardType", 
        is_primary AS "isPrimary", 
        balance, 
        created_at AS "createdAt"
    `, [id]);

    res.json({ success: true, card: result.rows[0] });
  } catch (err) {
    console.error('SetPrimaryAdminCard xatosi:', err);
    res.status(500).json({ success: false, message: 'Asosiy kartani yangilashda xato.' });
  }
};

export const deleteAdminCard = async (req, res) => {
  try {
    const { id } = req.params;
    await query(`DELETE FROM admin_cards WHERE id = $1`, [id]);
    res.json({ success: true, message: 'Karta muvaffaqiyatli o\'chirildi.' });
  } catch (err) {
    console.error('DeleteAdminCard xatosi:', err);
    res.status(500).json({ success: false, message: 'Kartani o\'chirishda xato.' });
  }
};
