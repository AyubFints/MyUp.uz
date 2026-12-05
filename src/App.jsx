import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense, lazy, startTransition } from "react";
import BottomNav from "./components/BottomNav";
import StationCard from "./components/StationCard";
import StationCardSkeleton from "./components/StationCardSkeleton";
import SplashScreen from "./components/SplashScreen";
import axLogoImg from "./assets/ax-header-logo.png";
import { DesktopSideBanner, MobileAdBanner } from "./components/AdBannerCard";
import DeleteStationModal from "./components/DeleteStationModal";
import PendingInspectionModal from "./components/PendingInspectionModal";
import ServicesModal from "./components/ServicesModal";
import LogoutConfirmModal from "./components/LogoutConfirmModal";
import StationBellModal from "./components/StationBellModal";
import PhoneEditModal from "./components/PhoneEditModal";
import AuthScreen from "./components/AuthScreen";
import StationDetailModal from "./components/StationDetailModal";
import DesktopFooter from "./components/DesktopFooter";
import { CITIES, MOCK_NEWS, DEFAULT_THEME } from "./data/mockData";
import { stationMatchesFuel, getBenzinSummaryPrices, getStationBenzinPrices, normalizeBenzinKey, formatBenzinLabel } from "./utils/fuel";

import { calculateDistance } from "./utils/distance";
import { scoreStationSearch, compareSearchedStations } from "./utils/search";
import { playReopenAlertSound } from "./utils/audio";
import { useIsInstalledApp } from "./utils/platform";
import { DEFAULT_ACTIVE_ADS } from "./data/defaultAds";
import api, { resolveMediaUrl, trackAdClick, trackAdView } from "./api/client";
import { compressImage } from "./utils/imageCompressor";
import {
  Menu,
  Fuel,
  Flame,
  Container,
  Cylinder,
  Plug,
  Droplets,
  Zap,
  User,
  ShieldCheck,
  ChevronRight,
  ChevronDown,
  Plus,
  Edit3,
  MapPin,
  Star,
  Clock,
  Layers,
  Phone,
  Settings,
  Home,
  Search,
  Map as MapIcon,
  X,
  Bookmark,
  Newspaper,
  Trash2,
  Play,
  Sparkles,
  Info,
  ArrowLeft,
  Bell,
  Check,
  Coffee,
  ShoppingBag,
  CreditCard,
  Banknote,
  Building2,
  Upload,
  SkipForward,
  CheckCircle2,
  AlertCircle,
  XCircle,
  Eye,
  EyeOff,
  UserPlus,
  ArrowRight,
  Lock,
  Megaphone,
  ExternalLink,
  Navigation,
  MapPinOff,
  LocateFixed,
  HelpCircle,
  Download,
  Loader2,
} from "lucide-react";
import "./App.css";

const MAX_INLINE_DATA_URL_CHARS = 2048;

function sanitizeMediaUrlForCache(url) {
  if (typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:") && trimmed.length > MAX_INLINE_DATA_URL_CHARS) {
    return "";
  }
  return trimmed;
}

function sanitizePublicStationForCache(st) {
  if (!st || typeof st !== "object") return null;
  const {
    verificationImages: _verif,
    verification_images: _verifSnake,
    ownerId: _ownerId,
    owner_id: _ownerIdSnake,
    rejectedAt: _rejAt,
    rejectedSeenAt: _rejSeenAt,
    ...rest
  } = st;
  const safeImages = Array.isArray(rest.images)
    ? rest.images.map(sanitizeMediaUrlForCache).filter(Boolean)
    : [];
  return {
    ...rest,
    images: safeImages,
  };
}

function sanitizeAdForCache(ad) {
  if (!ad || typeof ad !== "object") return null;
  const {
    advertiser_name: _advName,
    advertiserName: _advNameCamel,
    advertiser_phone: _advPhone,
    advertiserPhone: _advPhoneCamel,
    price_uzs: _priceUzs,
    priceUzs: _priceUzsCamel,
    views_count: _views,
    clicks_count: _clicks,
    ...rest
  } = ad;
  const safeVideoUrl = sanitizeMediaUrlForCache(rest.video_url || rest.media_url || "");
  return {
    ...rest,
    video_url: safeVideoUrl,
    media_url: safeVideoUrl,
  };
}

function prepareStoragePayload(key, data) {
  if (key === "myup_cached_stations" && Array.isArray(data)) {
    return data.map(sanitizePublicStationForCache).filter(Boolean);
  }
  if (key === "myup_cached_ads" && Array.isArray(data)) {
    return data.map(sanitizeAdForCache).filter(Boolean);
  }
  return data;
}

function safeSetLocalStorage(key, data) {
  const payload = prepareStoragePayload(key, data);
  const serialized = JSON.stringify(payload);
  // Katta keshlar brauzer 5MB limitini to'ldirib qo'ymasligi uchun himoya
  if ((key === "myup_cached_stations" || key === "myup_cached_ads") && serialized.length > 500000) {
    return false;
  }
  try {
    localStorage.setItem(key, serialized);
    return true;
  } catch (e) {
    // QuotaExceededError bo'lsa, avval katta ikkilamchi keshlarni bo'shatib qayta urinamiz
    if (key !== "myup_cached_ads" && key !== "myup_cached_stations") {
      try {
        localStorage.removeItem("myup_cached_ads");
        localStorage.removeItem("myup_cached_stations");
        localStorage.setItem(key, serialized);
        return true;
      } catch {}
    }
    return false;
  }
}

// Katta JSON ob'ektlarni localStorage ga yozishni animatsiya va scroll paytidan bo'sh vaqtga o'tkazish
const pendingStorageTimers = new Map();
function scheduleIdleStorageWrite(key, data) {
  if (!key || typeof window === "undefined") return;
  const prev = pendingStorageTimers.get(key);
  if (prev) {
    if (prev.kind === "idle" && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(prev.id);
    } else {
      clearTimeout(prev.id);
    }
    pendingStorageTimers.delete(key);
  }
  const writeNow = () => {
    pendingStorageTimers.delete(key);
    safeSetLocalStorage(key, data);
  };
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(writeNow, { timeout: 1500 });
    pendingStorageTimers.set(key, { kind: "idle", id });
  } else {
    const id = setTimeout(writeNow, 180);
    pendingStorageTimers.set(key, { kind: "timeout", id });
  }
}

const REJECTED_STATION_TTL_MS = 24 * 60 * 60 * 1000;

function phoneDigitsMatch(phoneA, phoneB) {
  const digitsA = String(phoneA || "").replace(/\D/g, "");
  const digitsB = String(phoneB || "").replace(/\D/g, "");
  if (!digitsA || !digitsB) return false;
  if (digitsA === digitsB) return true;
  if (digitsA.length >= 9 && digitsB.length >= 9) {
    return digitsA.slice(-9) === digitsB.slice(-9);
  }
  return false;
}

function isStationRejectedStatus(st) {
  if (!st) return false;
  const explicitApproved =
    st.isApproved === true || st.is_approved === true || st.status === "approved";
  return (
    st.status === "rejected" ||
    st.isRejected === true ||
    (Boolean(st.rejectedAt || st.rejected_at) && !explicitApproved)
  );
}

function getRejectedSeenStorageMap() {
  try {
    const raw = localStorage.getItem("myup_rejected_seen_map");
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveRejectedSeenStorageMap(map) {
  try {
    localStorage.setItem("myup_rejected_seen_map", JSON.stringify(map || {}));
  } catch {}
}

function pruneExpiredRejectedStations(list, seenMap = getRejectedSeenStorageMap()) {
  if (!Array.isArray(list)) return [];
  const now = Date.now();
  return list
    .map((st) => {
      if (!st || !isStationRejectedStatus(st)) return st;
      const seenAt =
        st.rejectedSeenAt ||
        st.rejected_seen_at ||
        (st.id && seenMap[st.id]) ||
        null;
      return {
        ...st,
        status: "rejected",
        isRejected: true,
        rejectedSeenAt: seenAt,
      };
    })
    .filter((st) => {
      if (!st) return false;
      if (!isStationRejectedStatus(st)) return true;
      const seenAt = st.rejectedSeenAt || st.rejected_seen_at;
      if (!seenAt) return true;
      const seenMs = new Date(seenAt).getTime();
      if (!Number.isFinite(seenMs)) return true;
      return now - seenMs < REJECTED_STATION_TTL_MS;
    });
}

// Yangi deploy paytida eski chunk 404 yoki vaqtinchalik tarmoq uzilishi bo'lib qolishini oldini oluvchi xavfsiz lazy yuklovchi
function isDynamicChunkError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('load failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('loading chunk') ||
    msg.includes('loading css chunk') ||
    msg.includes('unable to preload') ||
    msg.includes('networkerror') ||
    msg.includes('mime type')
  );
}

function lazyWithRetry(componentImport) {
  return lazy(async () => {
    let lastErr = null;
    const retryDelays = [0, 250];
    for (let i = 0; i < retryDelays.length; i++) {
      if (retryDelays[i] > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelays[i]));
      }
      try {
        return await componentImport();
      } catch (err) {
        lastErr = err;
        if (!isDynamicChunkError(err)) {
          throw err;
        }
      }
    }

    if (isDynamicChunkError(lastErr)) {
      let shouldReload = false;
      try {
        const lastReload = parseInt(sessionStorage.getItem('lazy_chunk_reload_ts') || '0', 10);
        const now = Date.now();
        if (now - lastReload > 15000) {
          sessionStorage.setItem('lazy_chunk_reload_ts', String(now));
          sessionStorage.removeItem('sw_chunk_retried');
          shouldReload = true;
        }
      } catch (e) {
        shouldReload = false;
      }

      if (shouldReload) {
        if ('caches' in window) {
          try {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          } catch (e) {}
        }
        window.location.reload();
        return new Promise(() => {});
      }
    }

    throw lastErr;
  });
}

// Lazy loaded heavy views and modals for optimal code-splitting with auto-retry
const SmartOnboardingModal = lazyWithRetry(() => import("./components/SmartOnboardingModal"));
const GuideSection = lazyWithRetry(() => import("./components/GuideSection"));
const ServicesSection = lazyWithRetry(() => import("./components/ServicesSection"));
const MapView = lazyWithRetry(() => import("./components/MapView"));
const NavigationMode = lazyWithRetry(() => import("./components/NavigationMode"));
const AddStationModal = lazyWithRetry(() => import("./components/AddStationModal"));
const SettingsSection = lazyWithRetry(() => import("./components/SettingsSection"));
const NotificationsView = lazyWithRetry(() => import("./components/NotificationsView"));
const ProfileDetailModal = lazyWithRetry(() => import("./components/ProfileDetailModal"));
const StationReviewModal = lazyWithRetry(() => import("./components/StationReviewModal"));
const PrivacyPolicyPage = lazyWithRetry(() => import("./components/PrivacyPolicyPage"));
const AppDownloadPage = lazyWithRetry(() => import("./components/AppDownloadPage"));

const DesktopHomeMapLoadingFallback = () => (
  <div className="map-shimmer-fullscreen-overlay">
    <div className="map-shimmer-grid-pattern" />
    <div className="map-shimmer-laser-beam" />
    <div className="map-shimmer-center-radar">
      <div className="map-shimmer-radar-circle">
        <div className="map-radar-pulse-ring ring-one" />
        <div className="map-radar-pulse-ring ring-two" />
        <div className="map-radar-pulse-ring ring-three" />
        <div className="map-radar-compass-center">
          <Navigation size={28} className="map-radar-compass-icon" />
        </div>
      </div>
      <h3 className="map-shimmer-main-title">Xarita va Shahobchalar yuklanmoqda...</h3>
      <p className="map-shimmer-sub-text">
        GPS koordinatalar va barcha shahobchalar xaritaga tushirilmoqda
      </p>
      <div className="map-shimmer-progress-track">
        <div className="map-shimmer-progress-fill" />
      </div>
    </div>
    <div className="map-ghost-top-bar">
      <div className="map-ghost-search-box" />
      <div className="map-ghost-pills-row">
        <div className="map-ghost-pill pill-accent" />
        <div className="map-ghost-pill" />
        <div className="map-ghost-pill" />
        <div className="map-ghost-pill" />
      </div>
    </div>
  </div>
);

const MapLoadingFallback = () => (
  <div className="map-shimmer-fullscreen-overlay">
    <div className="map-shimmer-grid-pattern" />
    <div className="map-shimmer-laser-beam" />
    <div className="map-shimmer-center-radar">
      <div className="map-shimmer-radar-circle">
        <div className="map-radar-pulse-ring ring-one" />
        <div className="map-radar-pulse-ring ring-two" />
        <div className="map-radar-pulse-ring ring-three" />
        <div className="map-radar-compass-center">
          <Navigation size={26} className="map-radar-compass-icon" />
        </div>
      </div>
      <h3 className="map-shimmer-main-title">Xarita yuklanmoqda...</h3>
      <div className="map-shimmer-progress-track">
        <div className="map-shimmer-progress-fill" />
      </div>
    </div>
    <div className="map-ghost-top-bar">
      <div className="map-ghost-search-box" />
      <div className="map-ghost-pills-row">
        <div className="map-ghost-pill" />
        <div className="map-ghost-pill" />
        <div className="map-ghost-pill" />
        <div className="map-ghost-pill" />
      </div>
    </div>
  </div>
);

const SectionLoadingFallback = () => (
  <div
    style={{
      padding: "40px 20px",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      minHeight: "300px",
      gap: "12px",
      color: "#94a3b8",
    }}
  >
    <div
      style={{
        width: "32px",
        height: "32px",
        border: "3px solid rgba(56, 189, 248, 0.2)",
        borderTopColor: "#38bdf8",
        borderRadius: "50%",
        animation: "spin 1s linear infinite",
      }}
    />
    <span style={{ fontSize: "13px" }}>Yuklanmoqda...</span>
  </div>
);

// Har bir sahifa ochilganda yoki refresh bo'lganda faqat 1 marta kirish signali yuboriladi
let hasSentVisitOnThisLoad = false;

export default function App() {
  // Foydalanuvchi mobil ilova ichida ekanligini yoki veb-saytda ekanligini aniqlash
  const isInstalledApp = useIsInstalledApp();

  // Eski dark temani tozalash va light ga o'tkazish
  const [theme] = useState(() => {
    localStorage.setItem("myup_theme", "light");
    return "light";
  });

  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem("myup_user");
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [showSplash, setShowSplash] = useState(() => {
    try {
      const splashShown = sessionStorage.getItem("myup_splash_v3_shown");
      return !splashShown;
    } catch {
      return false;
    }
  });

  const showSplashRef = useRef(showSplash);
  showSplashRef.current = showSplash;
  const deferredSplashCommitsRef = useRef(new Map());

  const runAfterSplashOrTransition = useCallback((taskKey, taskFn) => {
    if (showSplashRef.current) {
      deferredSplashCommitsRef.current.set(taskKey, taskFn);
      return;
    }
    startTransition(() => {
      taskFn();
    });
  }, []);

  const handleSplashComplete = useCallback(() => {
    try {
      sessionStorage.setItem("myup_splash_v3_shown", "true");
    } catch {}
    showSplashRef.current = false;
    setShowSplash(false);
    if (deferredSplashCommitsRef.current.size > 0) {
      const pendingTasks = Array.from(deferredSplashCommitsRef.current.values());
      deferredSplashCommitsRef.current.clear();
      requestAnimationFrame(() => {
        startTransition(() => {
          for (const task of pendingTasks) {
            try { task(); } catch {}
          }
        });
      });
    }
  }, []);

  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window !== "undefined" && window.location.pathname === "/privacy") {
      return "privacy";
    }
    return "home";
  });

  // SMART ONBOARDING & SMART GUIDANCE (INTERAKTIV YO'RIQNOMA TIZIMI)
  const [showSmartOnboarding, setShowSmartOnboarding] = useState(false);
  const [smartOnboardingMode, setSmartOnboardingMode] = useState("welcome_tour");
  const [submittedStationForModal, setSubmittedStationForModal] = useState(null);

  const handleOpenSmartGuide = useCallback((guideMode = "menu", extraData = null) => {
    setSmartOnboardingMode(guideMode);
    if (extraData) setSubmittedStationForModal(extraData);
    setShowSmartOnboarding(true);
  }, []);

  // Telegram uslubidagi mavzu rangi (Sozlamalar bo'limi uchun)
  const [appTheme, setAppTheme] = useState(() => {
    try {
      const saved = localStorage.getItem("myup_theme_palette");
      const parsed = saved ? JSON.parse(saved) : null;
      if (parsed && typeof parsed === "object" && parsed.bg) return parsed;
      return DEFAULT_THEME;
    } catch {
      return DEFAULT_THEME;
    }
  });

  const isThemeLight = Boolean(
    appTheme?.isLight ||
    appTheme?.id === "default-white" ||
    appTheme?.bg === "#f8fafc" ||
    appTheme?.bg === "#ffffff"
  );

  const handleSaveTheme = (newTheme) => {
    setAppTheme(newTheme);
    localStorage.setItem("myup_theme_palette", JSON.stringify(newTheme));
  };

  const hasSubHistoryRef = useRef(false);
  const closeAllModalsRef = useRef(null);
  const isAutoSyncInProgressRef = useRef(false);

  // Telefon ortga tugmasi va URL routing boshqaruvi (/privacy, /apps va boshqalar)
  // Talab: Qaysidir bo'limda bo'linganda va orqaga qaytish tugmasi bosilganda asosiy bo'limga (home) o'tsin,
  // va asosiy bo'limda yana bosilganda dasturdan chiqib ketsin (Google ga qaytsin).
  useEffect(() => {
    const isPrivacy = window.location.pathname === "/privacy";
    const isApps = window.location.pathname === "/apps";
    const initialTab = isPrivacy ? "privacy" : isApps ? "apps" : "home";
    const searchStr = (typeof window !== "undefined" && window.location.search) ? window.location.search : "";
    const isSub = initialTab !== "home";

    window.history.replaceState({ tab: initialTab, isSub }, "", (isPrivacy ? "/privacy" : isApps ? "/apps" : "/") + searchStr);
    hasSubHistoryRef.current = isSub;

    const handlePopState = (e) => {
      setAuthInitialMode("register");
      if (closeAllModalsRef.current) {
        try {
          closeAllModalsRef.current();
        } catch (err) {}
      }

      if (e.state && e.state.tab) {
        hasSubHistoryRef.current = !!e.state.isSub;
        setActiveTab(e.state.tab);
      } else if (window.location.pathname === "/privacy") {
        hasSubHistoryRef.current = true;
        setActiveTab("privacy");
      } else if (window.location.pathname === "/apps") {
        hasSubHistoryRef.current = true;
        setActiveTab("apps");
      } else {
        hasSubHistoryRef.current = false;
        setActiveTab("home");
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      if (tabTransitionTimerRef.current) {
        clearTimeout(tabTransitionTimerRef.current);
        tabTransitionTimerRef.current = null;
      }
    };
  }, []);

  const [prevTab, setPrevTab] = useState("home");
  const [tabTransitionDirection, setTabTransitionDirection] = useState(null);
  const tabTransitionTimerRef = useRef(null);

  // Tablar ketma-ketligi (Harita, Xizmatlar, Qo'llanmalar, Profil):
  const MAIN_TABS = useMemo(() => ["home", "map", "services", "guide", "settings", "my"], []);

  const handleTabChange = (newTab, customAuthMode = "register", forcedDir = null) => {
    setAuthInitialMode(customAuthMode);
    if ((newTab === "home" || newTab === "map") && !isGpsActive && !isLocating && !isGpsDismissed) {
      requestLocation();
    }
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (newTab === activeTab) return;

    // Silliq o'tish animatsiyasi
    const curIdx = MAIN_TABS.indexOf(activeTab);
    const newIdx = MAIN_TABS.indexOf(newTab);
    let dir = forcedDir;
    if (!dir && curIdx !== -1 && newIdx !== -1) {
      dir = newIdx > curIdx ? "next" : "prev";
    }
    if (dir) {
      if (tabTransitionTimerRef.current) {
        clearTimeout(tabTransitionTimerRef.current);
      }
      setTabTransitionDirection(dir);
      tabTransitionTimerRef.current = setTimeout(() => {
        setTabTransitionDirection(null);
        tabTransitionTimerRef.current = null;
      }, 260);
    }

    if (newTab === "advertising" || newTab === "privacy" || newTab === "apps" || newTab === "download") {
      setPrevTab(activeTab || "home");
    }
    const targetPath = newTab === "privacy" ? "/privacy" : (newTab === "apps" || newTab === "download") ? "/apps" : "/";
    const searchStr = (typeof window !== "undefined" && window.location.search) ? window.location.search : "";

    // Talab: Har qanday bo'limdan orqaga qaytganda bittada 'home' ga qaytish,
    // va yana orqaga bosilganda Google ga chiqib ketish.
    if (newTab === "home") {
      if (hasSubHistoryRef.current) {
        hasSubHistoryRef.current = false;
        try { window.history.back(); } catch (err) {}
        setActiveTab("home");
        if (closeAllModalsRef.current) {
          try { closeAllModalsRef.current(); } catch (err) {}
        }
        return;
      } else {
        try { window.history.replaceState({ tab: "home", isSub: false }, "", "/" + searchStr); } catch (err) {}
      }
    } else {
      if (!hasSubHistoryRef.current) {
        // Asosiy bo'limdan birinchi marta boshqa bo'limga o'tish: tarixga 1 ta element qo'shamiz
        window.history.pushState({ tab: newTab, isSub: true }, "", targetPath + searchStr);
        hasSubHistoryRef.current = true;
      } else {
        // Bo'limlar o'rtasida o'tish: tarixni almashtiramiz (replaceState), shunda orqaga bosilganda to'g'ri 'home' ga qaytadi
        window.history.replaceState({ tab: newTab, isSub: true }, "", targetPath + searchStr);
      }
    }

    setActiveTab(newTab);
    setShowProfileDetail(false);
    if (newTab !== "my") {
      setShowNotificationsPage(false);
      setSelectedManageStationId(null);
    }
  };

  const [isStationsLoading, setIsStationsLoading] = useState(true);
  const [stations, setStations] = useState(() => {
    try {
      const cached = localStorage.getItem("myup_cached_stations");
      if (!cached) return [];
      const baseStations = JSON.parse(cached);
      if (!Array.isArray(baseStations)) return [];
      const cleaned = baseStations.map(sanitizePublicStationForCache).filter(Boolean);
      if (cached.length > 450000 || cached.includes("verificationImages") || cached.includes("data:image")) {
        safeSetLocalStorage("myup_cached_stations", cleaned);
      }
      const storedRatings = JSON.parse(localStorage.getItem("myup_custom_ratings") || "{}");
      return cleaned.map((s) => {
        if (s && storedRatings[s.id]) {
          return {
            ...s,
            rating: storedRatings[s.id].rating,
            reviewsCount: (s.reviewsCount || 1) + storedRatings[s.id].count,
          };
        }
        return s;
      });
    } catch (e) {
      return [];
    }
  });
  const [favorites, setFavorites] = useState(() => {
    try {
      const saved = localStorage.getItem("myup_favorites");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Foydalanuvchi yaratgan shahobchalar (Hisoblar bo'yicha qat'iy ajratilgan)
  const [myStations, setMyStations] = useState(() => {
    try {
      const uStr = localStorage.getItem("myup_user");
      const u = uStr ? JSON.parse(uStr) : null;
      if (!u || !u.id) return [];
      const saved = localStorage.getItem(`myup_my_stations_${u.id}`) || localStorage.getItem("myup_my_stations");
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed) ? pruneExpiredRejectedStations(parsed) : [];
    } catch {
      return [];
    }
  });
  const [isMyStationsLoading, setIsMyStationsLoading] = useState(false);

  // Profil bo'limiga kirganda manzil bor-yo'qligini faqat bir marta tekshirish (miltillash va qayta yuklanishlarni oldini olish uchun)
  const hasCheckedMyStationsRef = useRef(false);
  const skipInitialLoadingSpinnerForUserIdRef = useRef(null);
  const isFetchingMyStationsRef = useRef(false);
  const markingRejectedSeenIdsRef = useRef(new Set());
  const userRef = useRef(user);
  useEffect(() => {
    userRef.current = user;
  }, [user]);
  const myStationsRef = useRef(myStations);
  useEffect(() => {
    myStationsRef.current = myStations;
  }, [myStations]);

  // Foydalanuvchiga tegishli shahobchalarni PostgreSQL bazasidan yangilash (isInitial=false bo'lsa fonda jim ishlaydi)
  const syncMyStations = useCallback(async (isInitial = false) => {
    if (isFetchingMyStationsRef.current) return;

    let currentUser = userRef.current;
    if (!currentUser) {
      try {
        const s = localStorage.getItem("myup_user");
        currentUser = s ? JSON.parse(s) : null;
      } catch {
        currentUser = null;
      }
    }

    // LocalStorage dagi kutilayotgan stansiyalar ro'yxati
    let localPending = [];
    try {
      const pStr = localStorage.getItem("myup_pending_stations");
      localPending = pStr ? JSON.parse(pStr) : [];
      if (!Array.isArray(localPending)) localPending = [];
    } catch {
      localPending = [];
    }

    if (!currentUser || !currentUser.id) {
      setIsMyStationsLoading(false);
      // Agar kutilayotgan mahalliy stansiyalar bo'lsa, ularni ko'rsatib turamiz (foydalanuvchida manzil yo'qolib ketmasligi uchun)
      if (localPending.length > 0) {
        setMyStations(pruneExpiredRejectedStations(localPending));
      }
      return;
    }

    const currentList = myStationsRef.current || [];
    // Faqat birinchi marta tekshirilayotganda va ro'yxat bo'sh bo'lgandagina spinner ko'rsatish
    const shouldShowLoading = isInitial && !hasCheckedMyStationsRef.current && currentList.length === 0 && localPending.length === 0;

    if (shouldShowLoading) {
      setIsMyStationsLoading(true);
    }

    isFetchingMyStationsRef.current = true;
    try {
      const myStParams = { userId: currentUser.id };
      const phoneVal = currentUser.phoneNumber || currentUser.phone;
      if (phoneVal) myStParams.phone = phoneVal;

      const res = await api.stations.getMyStations(myStParams);
      if (res && res.success && Array.isArray(res.stations)) {
        const serverStations = res.stations;
        const seenMap = getRejectedSeenStorageMap();
        let seenMapUpdated = false;

        // Serverdan kelgan rasmiy ro'yxatni mahalliy kutilayotgan stansiyalar bilan xavfsiz birlashtiramiz
        const mergedMap = new Map();

        // 1. Serverdagi rasmiy stansiyalarni qo'shamiz va rejectedSeenAt ma'lumotini saqlaymiz
        serverStations.forEach((st) => {
          if (!st || !st.id) return;
          if (isStationRejectedStatus(st)) {
            const serverSeenAt = st.rejectedSeenAt || st.rejected_seen_at || null;
            if (serverSeenAt && seenMap[st.id] !== serverSeenAt) {
              seenMap[st.id] = serverSeenAt;
              seenMapUpdated = true;
            }
          } else if (seenMap[st.id]) {
            delete seenMap[st.id];
            seenMapUpdated = true;
          }
          mergedMap.set(st.id, st);
        });
        if (seenMapUpdated) {
          saveRejectedSeenStorageMap(seenMap);
        }

        // 2. Mahalliy xotiradagi faqat hali serverga yetib bormagan (st_user_...) stansiyalarni tekshiramiz
        // Server UUID ga ega bo'lgan manzillar serverda o'chirilgan yoki muddati tugagan bo'lsa qayta tiklanmaydi
        const currentPhoneDigits = String(currentUser.phoneNumber || currentUser.phone || "").replace(/\D/g, "");
        const isOwnedCandidate = (cand) => {
          if (!cand || !cand.id) return false;
          if (!String(cand.id).startsWith("st_user_")) return false;
          if (cand.ownerId && currentUser.id && cand.ownerId !== currentUser.id && !String(cand.ownerId).startsWith("usr_")) {
            return false;
          }
          if (cand.createdBy && currentUser.id && cand.createdBy !== currentUser.id && !String(cand.createdBy).startsWith("usr_")) {
            return false;
          }
          if (!cand.ownerId && !cand.createdBy && currentPhoneDigits) {
            if (!phoneDigitsMatch(cand.phone, currentPhoneDigits)) return false;
          }
          return true;
        };

        const allCandidates = [
          ...localPending.filter(isOwnedCandidate),
          ...currentList.filter((s) => isOwnedCandidate(s) && !isStationRejectedStatus(s) && (s.status === 'pending' || s.isApproved === false || s.is_approved === false))
        ];

        const nextPendingList = [];
        for (const cand of allCandidates) {
          if (!cand || !cand.id) continue;
          if (mergedMap.has(cand.id)) {
            const serverItem = mergedMap.get(cand.id);
            if (!isStationRejectedStatus(serverItem) && (serverItem.status === 'pending' || serverItem.isApproved === false || serverItem.is_approved === false)) {
              if (!nextPendingList.some((p) => p.id === cand.id)) nextPendingList.push(cand);
            }
          } else {
            const duplicate = serverStations.find(
              (s) => s.name === cand.name && Math.abs(s.lat - cand.lat) < 0.0001
            );
            if (!duplicate) {
              mergedMap.set(cand.id, cand);
              if (!nextPendingList.some((p) => p.id === cand.id)) nextPendingList.push(cand);
            }
          }
        }

        scheduleIdleStorageWrite("myup_pending_stations", nextPendingList);

        const finalStations = pruneExpiredRejectedStations(Array.from(mergedMap.values()), seenMap);
        runAfterSplashOrTransition("myStations", () => {
          setMyStations(finalStations);
        });
        scheduleIdleStorageWrite("myup_my_stations", finalStations);
        if (currentUser?.id) {
          scheduleIdleStorageWrite(`myup_my_stations_${currentUser.id}`, finalStations);
        }

        if (finalStations.length > 0) {
          setUser((prev) => {
            if (prev && (!prev.hasLocation || !prev.has_location)) {
              const updated = {
                ...prev,
                hasLocation: true,
                has_location: true,
                canAddStation: true,
                can_add_station: true,
                locationName: prev.locationName || finalStations[0]?.name || "",
              };
              try {
                localStorage.setItem("myup_user", JSON.stringify(updated));
              } catch (e) {}
              return updated;
            }
            return prev;
          });
        }
      }
    } catch (err) {
      console.warn("syncMyStations:", err.message);
    } finally {
      isFetchingMyStationsRef.current = false;
      hasCheckedMyStationsRef.current = true;
      setIsMyStationsLoading(false);
    }
  }, []);

  // Foydalanuvchi hisobi o'zgarganda (login, hisob almashtirish, logout) shahobchalarni faqat ushbu hisobga moslash
  useEffect(() => {
    hasCheckedMyStationsRef.current = false;
    markingRejectedSeenIdsRef.current.clear();
    if (!user?.id) {
      setMyStations([]);
      setIsMyStationsLoading(false);
      return;
    }
    try {
      const userSaved = localStorage.getItem(`myup_my_stations_${user.id}`);
      if (userSaved) {
        const parsed = JSON.parse(userSaved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setMyStations(pruneExpiredRejectedStations(parsed));
        }
      }
    } catch {}

    // Register/Login javobidan stansiyalar allaqachon kelgan bo'lsa qayta yuklash spinnerini ko'rsatmasdan jim sinxronlash
    if (skipInitialLoadingSpinnerForUserIdRef.current && skipInitialLoadingSpinnerForUserIdRef.current === user.id) {
      skipInitialLoadingSpinnerForUserIdRef.current = null;
      hasCheckedMyStationsRef.current = true;
      syncMyStations(false);
      return;
    }

    // Multi-device: har doim serverdan foydalanuvchining haqiqiy barcha shahobchalarini (kutilayotgan va tasdiqlangan) yuklash
    syncMyStations(true);
  }, [user?.id, syncMyStations]);

  // Profilga kirilganda bir marta tekshirish (agar hali tekshirilmagan bo'lsa spinner bilan, keyin esa butunlay jimgina)
  useEffect(() => {
    if (activeTab === "my") {
      if (!hasCheckedMyStationsRef.current) {
        syncMyStations(true);
      } else {
        syncMyStations(false);
      }
    }
  }, [activeTab, syncMyStations]);

  const hasPendingMyStation = useMemo(() => {
    return myStations.some((s) => {
      if (!s || isStationRejectedStatus(s)) return false;
      return (
        s.status === "pending" ||
        s.isApproved === false ||
        s.is_approved === false ||
        String(s.id).startsWith("st_user_")
      );
    });
  }, [myStations]);

  // Profil bo'limi ochiq turganda yoki kutilayotgan manzil bor paytda serverdagi o'zgarishlarni (tasdiqlash / rad etish) fonda avtomatik tekshirib turish
  useEffect(() => {
    if (!user?.id || (activeTab !== "my" && !hasPendingMyStation)) return;

    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        syncMyStations(false);
      }
    }, 12000);

    return () => clearInterval(interval);
  }, [activeTab, hasPendingMyStation, user?.id, syncMyStations]);

  // Foydalanuvchi hisobi va profilini PostgreSQL bazasidan sinxronlash (faqat ilova ochilganda bir marta)
  useEffect(() => {
    syncMyStations(false);
    const token = localStorage.getItem("myup_token");
    if (!token) return;

    // 1. Foydalanuvchi profilini yangilash (mavjud barcha joylashuv maydonlarini to'liq sinxronlash)
    api.auth
      .getMe()
      .then((res) => {
        if (res.success && res.user) {
          setUser((prev) => {
            const srvHasLocation = Boolean(
              res.user.hasLocation ??
              res.user.has_location ??
              (res.user.role === "owner" || res.user.role === "super_admin") ??
              prev?.hasLocation
            );
            const srvAvatar = res.user.avatarUrl || res.user.avatar_url || res.user.avatar || null;
            const srvBio = typeof res.user.bio === "string" ? res.user.bio : (prev?.bio || "");
            const updated = {
              ...(prev || {}),
              id: res.user.id,
              firstName: res.user.firstName || res.user.first_name || prev?.firstName || "Foydalanuvchi",
              lastName: res.user.lastName || res.user.last_name || prev?.lastName || "",
              phoneNumber: res.user.phone || res.user.phoneNumber || prev?.phoneNumber,
              role: res.user.role || prev?.role || "user",
              hasLocation: srvHasLocation,
              has_location: srvHasLocation,
              bio: srvBio,
              avatarUrl: srvAvatar || prev?.avatarUrl || null,
              avatar: srvAvatar || prev?.avatar,
              registeredAt: res.user.createdAt || res.user.created_at || prev?.registeredAt,
              locationName: res.user.locationName || res.user.location_name || prev?.locationName || "",
              responsiblePerson: res.user.responsiblePerson || res.user.responsible_person || prev?.responsiblePerson || "",
              locationAddress: prev?.locationAddress || "",
              locationPhone: res.user.locationPhone || res.user.location_phone || prev?.locationPhone || "",
              locationImage: res.user.locationImage || res.user.location_image || prev?.locationImage || null,
              canAddStation: Boolean(res.user.canAddStation ?? res.user.can_add_station ?? srvHasLocation ?? prev?.canAddStation ?? false),
              registeredViaLocation: Boolean(res.user.registeredViaLocation ?? res.user.registered_via_location ?? res.user.locationName ?? res.user.location_name ?? srvHasLocation ?? prev?.registeredViaLocation ?? false),
            };
            try {
              localStorage.setItem("myup_user", JSON.stringify(updated));
            } catch (e) {}
            return updated;
          });
        }
      })
      .catch((err) => {
        console.warn("Profil tekshiruvi:", err.message);
      });
  }, [syncMyStations]);

  // Avtomatik orqa fonda sinxronlash (Offline yaratilgan foydalanuvchilar va shahobchalarni PostgreSQL bazasiga yuklash)
  useEffect(() => {
    const runAutoSync = async () => {
      if (isAutoSyncInProgressRef.current) return;
      isAutoSyncInProgressRef.current = true;

      try {
        // 1. Kutilayotgan foydalanuvchi registratsiyasini bazaga yuborish
        try {
          const pendingUserRaw = localStorage.getItem("myup_pending_user_reg");
          if (pendingUserRaw) {
            const pendingUser = JSON.parse(pendingUserRaw);
            if (pendingUser && pendingUser.phone) {
              const res = await api.auth.register(pendingUser).catch(async (e) => {
                if (e.message?.includes('allaqachon') || e.message?.includes('mavjud')) {
                  return await api.auth.login(pendingUser.phone, pendingUser.password).catch(() => null);
                }
                return null;
              });
              if (res && res.success && res.token && res.user) {
                console.log("✅ Offline foydalanuvchi bazaga sinxronlandi:", res.user.id);
                localStorage.setItem("myup_token", res.token);
                setUser((prev) => {
                  const synced = { ...(prev || {}), id: res.user.id, role: res.user.role || prev?.role };
                  try {
                    localStorage.setItem("myup_user", JSON.stringify(synced));
                  } catch {}
                  if (prev?.bio || (prev?.avatar && !String(prev.avatar).includes("dicebear"))) {
                    api.auth.updateProfile({
                      userId: res.user.id,
                      phone: res.user.phone || prev?.phoneNumber,
                      ...(prev?.bio ? { bio: prev.bio } : {}),
                      ...(prev?.avatar && !String(prev.avatar).includes("dicebear") ? { avatarUrl: prev.avatar } : {}),
                    }).catch(() => {});
                  }
                  return synced;
                });
                localStorage.removeItem("myup_pending_user_reg");
              }
            }
          }

          // 1b. Kutilayotgan profil o'zgarishlarini (avatar, bio) bazaga sinxronlash
          const pendingProfRaw = localStorage.getItem("myup_pending_profile_update");
          if (pendingProfRaw && localStorage.getItem("myup_token")) {
            const pendingProf = JSON.parse(pendingProfRaw);
            if (pendingProf && (pendingProf.bio !== undefined || pendingProf.avatarUrl)) {
              const pRes = await api.auth.updateProfile(pendingProf).catch(() => null);
              if (pRes && pRes.success) {
                localStorage.removeItem("myup_pending_profile_update");
              }
            }
          }
        } catch (e) {}

        // 2. Kutilayotgan lokal shahobchalarni (st_user_) bazaga yuborish
        if (Array.isArray(myStations) && myStations.length > 0) {
          const localStations = myStations.filter((s) => s && s.id && String(s.id).startsWith("st_user_") && !s._isSyncing);
          for (const localSt of localStations) {
            localSt._isSyncing = true;
            try {
              let syncImgs = localSt.images;
              if (Array.isArray(syncImgs) && syncImgs.length > 0) {
                syncImgs = await Promise.all(syncImgs.map(img => compressImage(img, 1200, 1200, 0.75)));
              }
              let syncVerif = localSt.verificationImages;
              if (syncVerif && typeof syncVerif === 'object') {
                syncVerif = {
                  exterior: await compressImage(syncVerif.exterior || '', 1200, 1200, 0.75),
                  interior: await compressImage(syncVerif.interior || '', 1200, 1200, 0.75),
                  roadside: await compressImage(syncVerif.roadside || '', 1200, 1200, 0.75),
                };
              }

              const res = await api.stations.create({
                name: localSt.name,
                lat: localSt.lat,
                lng: localSt.lng,
                address: localSt.address,
                city: localSt.city || "Toshkent",
                phone: localSt.phone || user?.phoneNumber || "",
                isOpen: localSt.isOpen ?? true,
                prices: localSt.prices,
                pressures: localSt.pressures,
                gasPressure: localSt.gasPressure,
                types: localSt.type || localSt.types,
                description: localSt.description,
                images: syncImgs,
                verificationImages: syncVerif,
                amenities: localSt.amenities,
                payments: localSt.payments,
                userId: user?.id,
                ownerId: user?.id,
                createdBy: user?.id,
                ownerPhone: user?.phoneNumber || user?.phone || "",
                userPhone: user?.phoneNumber || user?.phone || "",
              });

              if (res && res.success && res.station) {
                console.log("✅ Offline shahobcha bazaga muvaffaqiyatli sinxronlandi:", res.station.id, res.station.name);
                const isStApproved = (res.station.isApproved === true || res.station.is_approved === true || res.station.status === 'approved') && res.station.status !== 'pending';
                setMyStations((prev) => {
                  const next = prev.map((s) =>
                    s.id === localSt.id
                      ? { ...localSt, ...res.station, isApproved: isStApproved, is_approved: isStApproved, status: res.station.status || 'pending' }
                      : s
                  );
                  try {
                    localStorage.setItem("myup_my_stations", JSON.stringify(next));
                  } catch (e) {}
                  return next;
                });

                if (isStApproved) {
                  setStations((prev) => {
                    const exists = prev.find((s) => s.id === res.station.id || s.id === localSt.id);
                    return exists
                      ? prev.map((s) => (s.id === res.station.id || s.id === localSt.id ? res.station : s))
                      : [res.station, ...prev];
                  });
                } else {
                  // Hali admin tasdiqlamagan bo'lsa, asosiy ro'yxatdan qat'iy chiqarib tashlanadi
                  setStations((prev) => prev.filter((s) => s.id !== res.station.id && s.id !== localSt.id));
                }
              }
            } catch (syncErr) {
              // Server javob bermasa flagni yechamiz, keyingi siklda qayta urinadi
              localSt._isSyncing = false;
            }
          }
        }
      } finally {
        isAutoSyncInProgressRef.current = false;
      }
    };

    // Dastlabki sinxronlash
    runAutoSync();

    // Har 20 soniyada va tarmoq tiklanganda sinxronlash
    const interval = setInterval(runAutoSync, 20000);
    const handleOnline = () => runAutoSync();
    window.addEventListener("online", handleOnline);
    window.addEventListener("focus", handleOnline);

    return () => {
      clearInterval(interval);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus", handleOnline);
    };
  }, [myStations, user?.id]);
  const [showAddStation, setShowAddStation] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showServicesModal, setShowServicesModal] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [editingStation, setEditingStation] = useState(null);
  const [stationToDelete, setStationToDelete] = useState(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleteReasonError, setDeleteReasonError] = useState("");
  const [isDeletingStation, setIsDeletingStation] = useState(false);

  // Bildirishnomalar holati va avtomatik tekshiruv (faqat haqiqiy o'qilmagan xabar bo'lsagina kalakolchik tepasida 1 chiqadi)
  useEffect(() => {
    const userPhone = user?.phoneNumber || user?.phone || "";
    const userId = user?.id || null;
    if (!userPhone && !userId) {
      setUnreadNotifCount(0);
      setHasUnreadNotification(false);
      try {
        localStorage.setItem("myup_notif_unread_count", "0");
        localStorage.setItem("myup_notif_unread", "false");
      } catch (e) {}
      return;
    }

    const checkUnread = () => {
      api.notifications
        ?.getAll({ userId: userId || "", phone: userPhone })
        .then((res) => {
          if (res.success && Array.isArray(res.notifications)) {
            const myAllNotifications = res.notifications.filter((n) => {
              const nPhoneRaw = n.userPhone || n.phone || "";
              const hasOwnerMeta = Boolean(n.userId || nPhoneRaw.replace(/\D/g, ""));
              return (
                !hasOwnerMeta ||
                (userId && n.userId === userId) ||
                phoneDigitsMatch(userPhone, nPhoneRaw)
              );
            });
            const myUnread = myAllNotifications.filter((n) => !n.isRead && !n.readAt);
            const count = myUnread.length;
            setUnreadNotifCount(count);
            setHasUnreadNotification(count > 0);
            try {
              localStorage.setItem("myup_notif_unread_count", String(count));
              localStorage.setItem("myup_notif_unread", count > 0 ? "true" : "false");
            } catch (e) {}

            // Agar yangi tasdiqlash yoki rad etish xabari bo'lsa, ekranda SMS kabi popup banner ko'rsatish
            const newToastItem = myUnread.find((n) => 
              n.type === 'station_approved' || 
              n.type === 'station_rejected' ||
              (n.badge && (n.badge.includes('Tasdiqlandi') || n.badge.includes('Rad'))) ||
              (n.title && (n.title.toLowerCase().includes('tasdiqlandi') || n.title.toLowerCase().includes('rad')))
            );
            if (newToastItem && !shownApprovedNotifIdsRef.current.has(newToastItem.id)) {
              shownApprovedNotifIdsRef.current.add(newToastItem.id);
              setLiveApprovedToast(newToastItem);
              syncMyStations(false);
            } else {
              const hasUnsyncedDecision = myAllNotifications.some((n) => {
                if (!n.stationId) return false;
                const localSt = (myStationsRef.current || []).find((s) => String(s.id) === String(n.stationId));
                if (!localSt) return false;
                if (n.type === 'station_rejected') return !isStationRejectedStatus(localSt);
                if (n.type === 'station_approved') {
                  return !(localSt.isApproved === true || localSt.is_approved === true || localSt.status === 'approved');
                }
                return false;
              });
              if (hasUnsyncedDecision) {
                syncMyStations(false);
              }
            }
          }
        })
        .catch(() => {});
    };

    checkUnread();
    const interval = setInterval(checkUnread, 10000);
    return () => clearInterval(interval);
  }, [user]);

  // Bildirishnomalar holati
  const [showNotificationsPage, setShowNotificationsPage] = useState(false);
  const [pendingInspectionModalStation, setPendingInspectionModalStation] = useState(null);
  const [liveApprovedToast, setLiveApprovedToast] = useState(null);
  const shownApprovedNotifIdsRef = useRef(new Set());

  // Jonli SMS-xabarni 10 soniyadan so'ng avtomatik yopish
  useEffect(() => {
    if (liveApprovedToast) {
      const timer = setTimeout(() => {
        setLiveApprovedToast(null);
      }, 10000);
      return () => clearTimeout(timer);
    }
  }, [liveApprovedToast]);

  const [unreadNotifCount, setUnreadNotifCount] = useState(() => {
    try {
      const savedCount = localStorage.getItem("myup_notif_unread_count");
      if (savedCount !== null) return parseInt(savedCount, 10) || 0;
      const saved = localStorage.getItem("myup_notif_unread");
      return saved === "true" ? 1 : 0;
    } catch {
      return 0;
    }
  });
  const [hasUnreadNotification, setHasUnreadNotification] = useState(() => {
    try {
      const savedCount = localStorage.getItem("myup_notif_unread_count");
      if (savedCount !== null) return parseInt(savedCount, 10) > 0;
      const saved = localStorage.getItem("myup_notif_unread");
      return saved === "true";
    } catch {
      return false;
    }
  });

  const handleOpenNotifications = () => {
    setShowNotificationsPage(true);
    setUnreadNotifCount(0);
    setHasUnreadNotification(false);
    try {
      localStorage.setItem("myup_notif_unread_count", "0");
      localStorage.setItem("myup_notif_unread", "false");
    } catch (e) {}
    const userPhone = user?.phoneNumber || user?.phone || "";
    const userId = user?.id || null;
    if (userPhone || userId) {
      api.notifications?.markAllRead({ userId: userId || "", phone: userPhone }).catch(() => {});
    }
  };

  // Vaqt yetib kelganda Web Notification va markaziy modalni ochish
  useEffect(() => {
    const handleSwMsg = (event) => {
      if (event.data?.type === "OPEN_REOPEN_STATION_MODAL") {
        const targetId = event.data?.stationId;
        const st = myStations.find((s) => s.id === targetId);
        if (st) {
          setReopenDueModalStation({
            id: st.id,
            name: st.name,
            reopenTime: st.reopenTime || "",
          });
        }
      }
    };
    navigator.serviceWorker?.addEventListener("message", handleSwMsg);

    // Agar URL da ?reopenDue= bo'lsa
    try {
      const params = new URLSearchParams(window.location.search);
      const dueId = params.get("reopenDue");
      if (dueId) {
        const st = myStations.find((s) => s.id === dueId);
        if (st) {
          setReopenDueModalStation({
            id: st.id,
            name: st.name,
            reopenTime: st.reopenTime || "",
          });
        }
      }
    } catch (e) {}

    // Har 2.5 soniyada rejalashtirilgan vaqtlarni tekshirib turish
    const checkTimer = setInterval(() => {
      try {
        const savedAlerts = JSON.parse(localStorage.getItem("myup_reopen_alerts") || "{}");
        const now = Date.now();
        let changed = false;

        Object.keys(savedAlerts).forEach((stId) => {
          const item = savedAlerts[stId];
          if (!item || item.alerted) return;

          // Agar shahobcha allaqachon ochiq bo'lsa, eslatmani tozalaymiz
          const currentSt = myStations.find((s) => s.id === stId);
          if (currentSt && currentSt.isOpen) {
            delete savedAlerts[stId];
            changed = true;
            return;
          }

          if (now >= item.targetTimestamp) {
            item.alerted = true;
            changed = true;

            // 1. Bildirishnoma ovozini chalish
            playReopenAlertSound();

            // 2. Tizim Web Notification yuborish (telefon/kompyuter foni yoki dasturdan tashqarida bo'lsa ham)
            const notifTitle = "AX-Map Tizimi";
            const notifBody = "Kiritilgan vaqtga yetib kelindi! Manzilingiz ochildimi? Foydalanuvchilar kutmoqda";

            if ("Notification" in window && Notification.permission === "granted") {
              try {
                if (navigator.serviceWorker?.controller) {
                  navigator.serviceWorker.ready.then((reg) => {
                    reg.showNotification(notifTitle, {
                      body: notifBody,
                      icon: "/favicon.svg",
                      badge: "/favicon.svg",
                      data: { stationId: stId },
                      vibrate: [200, 100, 200, 100, 300],
                      tag: `station-reopen-${stId}`,
                      requireInteraction: true,
                    });
                  });
                } else {
                  const n = new Notification(notifTitle, {
                    body: notifBody,
                    icon: "/favicon.svg",
                    tag: `station-reopen-${stId}`,
                    requireInteraction: true,
                  });
                  n.onclick = () => {
                    window.focus();
                    setReopenDueModalStation({
                      id: stId,
                      name: item.stationName || currentSt?.name || "Shahobchangiz",
                      reopenTime: item.reopenTime || currentSt?.reopenTime || "",
                    });
                    n.close();
                  };
                }
              } catch (err) {
                console.warn("Notification yaratishda ogohlantirish:", err);
              }
            }

            // 3. Markaziy modalni ochish
            setReopenDueModalStation({
              id: stId,
              name: item.stationName || currentSt?.name || "Shahobchangiz",
              reopenTime: item.reopenTime || currentSt?.reopenTime || "",
            });
          }
        });

        if (changed) {
          localStorage.setItem("myup_reopen_alerts", JSON.stringify(savedAlerts));
        }
      } catch (e) {}
    }, 2500);

    return () => {
      clearInterval(checkTimer);
      navigator.serviceWorker?.removeEventListener("message", handleSwMsg);
    };
  }, [myStations]);

  // Joylashuv va Oddiy foydalanuvchi registratsiya holatlari
  const [authInitialMode, setAuthInitialMode] = useState("register"); // 'register' | 'location_register'
  
  // Faqat joylashuvdan ro'yxatdan o'tgan user uchun oddiy profilni to'ldirish modali
  const [showCompleteUserProfileModal, setShowCompleteUserProfileModal] = useState(false);
  const [compUserForm, setCompUserForm] = useState({
    firstName: "",
    lastName: "",
    phone: "+998 ",
    bDay: "",
    bMonth: "",
    bYear: "",
  });
  const [completeUserError, setCompleteUserError] = useState("");

  // Sozlamalar / kalakolchikdan "Joylashuv qo'shishni tasdiqlash" bosilganda chiqadigan Joylashuv joylash modali
  const [showLocationRegisterModal, setShowLocationRegisterModal] = useState(false);
  const [locModalStep, setLocModalStep] = useState(1);
  const [locModalData, setLocModalData] = useState({
    locationName: "",
    responsiblePerson: "",
    locationAddress: "",
    password: "",
    phone: "+998 ",
    locationImage: null,
  });
  const [locModalError, setLocModalError] = useState("");
  const [isLocModalSubmitting, setIsLocModalSubmitting] = useState(false);
  const [showLocModalPassword, setShowLocModalPassword] = useState(false);
  const locModalFileInputRef = useRef(null);

  // Joylashuv ma'lumotlarini (nom, mas'ul shaxs, telefon, rasm) tahrirlash modali
  const [showEditLocationHeroModal, setShowEditLocationHeroModal] = useState(false);
  const [editLocationForm, setEditLocationForm] = useState({
    locationName: "",
    responsiblePerson: "",
    locationPhone: "",
    locationImage: null,
  });
  const [editLocationError, setEditLocationError] = useState("");
  const editLocationFileInputRef = useRef(null);

  // Telefon raqamni formatlash yordamchisi: +998 90 123 45 67
  const formatUzPhone = (val) => {
    let cleaned = val.replace(/[^\d+]/g, '');
    if (!cleaned.startsWith('+998')) cleaned = '+998' + cleaned.replace('+', '');
    let formatted = '+998 ';
    const numbersOnly = cleaned.slice(4);
    for (let i = 0; i < numbersOnly.length; i++) {
      if (i === 2 || i === 5 || i === 7) formatted += ' ';
      formatted += numbersOnly[i];
    }
    if (formatted.length > 17) formatted = formatted.slice(0, 17);
    return formatted;
  };

  const handleAuthSuccess = (loggedUser, newStation, userStations = null) => {
    if (Array.isArray(userStations) && loggedUser?.id) {
      skipInitialLoadingSpinnerForUserIdRef.current = loggedUser.id;
    }
    setUser(loggedUser);
    setShowProfileDetail(false);
    setShowNotificationsPage(false);
    setSelectedManageStationId(null);
    handleTabChange("my");

    try {
      const cnt = parseInt(localStorage.getItem("myup_notif_unread_count") || "0", 10) || 0;
      setUnreadNotifCount(cnt);
      setHasUnreadNotification(cnt > 0);
    } catch {}

    if (newStation) {
      setMyStations((prev) => {
        const exists = prev.find((s) => s.id === newStation.id);
        const updated = exists ? prev.map((s) => (s.id === newStation.id ? newStation : s)) : [newStation, ...prev];
        try {
          localStorage.setItem("myup_my_stations", JSON.stringify(updated));
          if (loggedUser?.id) {
            localStorage.setItem(`myup_my_stations_${loggedUser.id}`, JSON.stringify(updated));
          }
        } catch (e) {}
        return updated;
      });
    } else if (Array.isArray(userStations)) {
      setMyStations(userStations);
      try {
        localStorage.setItem("myup_my_stations", JSON.stringify(userStations));
        if (loggedUser?.id) {
          localStorage.setItem(`myup_my_stations_${loggedUser.id}`, JSON.stringify(userStations));
        }
      } catch (e) {}
    } else if (loggedUser?.id || loggedUser?.phoneNumber) {
      api.stations
        .getMyStations({ userId: loggedUser.id, phone: loggedUser.phoneNumber })
        .then((res) => {
          if (res.success && Array.isArray(res.stations)) {
            setMyStations(res.stations);
            localStorage.setItem("myup_my_stations", JSON.stringify(res.stations));
            if (loggedUser?.id) {
              localStorage.setItem(`myup_my_stations_${loggedUser.id}`, JSON.stringify(res.stations));
            }
          }
        })
        .catch(() => {});
    }
  };

  const handleGoToLocationRegister = () => {
    setShowNotificationsPage(false);
    if (!user) {
      handleTabChange("my", "location_register");
    } else {
      handleTabChange("my", "register");
      setLocModalStep(1);
      setLocModalError("");
      setLocModalData({
        locationName: "",
        responsiblePerson: user.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : "",
        locationAddress: "",
        password: "",
        phone: user.phoneNumber || "+998 ",
        locationImage: null,
      });
      setShowLocationRegisterModal(true);
    }
  };

  const handleCompleteUserProfileSubmit = (e) => {
    e.preventDefault();
    setCompleteUserError("");
    if (!compUserForm.firstName.trim() || !compUserForm.lastName.trim()) {
      setCompleteUserError("Ism va familiyangizni kiriting!");
      return;
    }
    if (!compUserForm.bDay || !compUserForm.bMonth || !compUserForm.bYear) {
      setCompleteUserError("Tug'ilgan sanangizni to'liq kiriting!");
      return;
    }
    const cleanPhone = compUserForm.phone.replace(/\s+/g, '');
    if (cleanPhone.length < 13) {
      setCompleteUserError("Telefon raqamingizni to'liq kiriting (+998 90 123 45 67)!");
      return;
    }

    const updatedUser = {
      ...user,
      firstName: compUserForm.firstName.trim(),
      lastName: compUserForm.lastName.trim(),
      phoneNumber: compUserForm.phone,
      birthDate: `${compUserForm.bYear}-${String(compUserForm.bMonth).padStart(2, '0')}-${String(compUserForm.bDay).padStart(2, '0')}`,
      isLocationOnly: false,
      userProfileCompleted: true,
      avatar: user?.avatar && !user?.avatar.includes("dicebear")
        ? user.avatar
        : `https://api.dicebear.com/7.x/bottts/svg?seed=${compUserForm.firstName.trim()}`,
    };

    setUser(updatedUser);
    try {
      localStorage.setItem("myup_user", JSON.stringify(updatedUser));
    } catch (e) {}
    api.auth
      .updateProfile({
        userId: updatedUser.id,
        phone: updatedUser.phoneNumber,
        firstName: updatedUser.firstName,
        lastName: updatedUser.lastName,
        avatarUrl: updatedUser.avatar && !updatedUser.avatar.includes("dicebear") ? updatedUser.avatar : undefined,
      })
      .catch(() => {});
    setShowCompleteUserProfileModal(false);
    setShowProfileDetail(false);
    setShowNotificationsPage(false);
    handleTabChange("my");
  };

  const handleLocationModalStep1Submit = (e) => {
    e.preventDefault();
    setLocModalError("");
    if (!locModalData.locationName.trim()) {
      setLocModalError("Joylashuv nomini kiriting!");
      return;
    }
    if (!locModalData.responsiblePerson.trim()) {
      setLocModalError("Mas'ul inson ismini kiriting!");
      return;
    }
    if (!locModalData.password || locModalData.password.length < 4) {
      setLocModalError("Maxfiy parol kamida 4 ta belgidan iborat bo'lishi kerak!");
      return;
    }
    const cleanPhone = locModalData.phone.replace(/\s+/g, '');
    if (cleanPhone.length < 13) {
      setLocModalError("Joylashuv asosiy telefon raqamini to'liq kiriting!");
      return;
    }
    setLocModalStep(2);
  };

  const handleFinishLocationModalRegister = async (chosenImg = null) => {
    setIsLocModalSubmitting(true);
    try {
      let finalImg = chosenImg || locModalData.locationImage || null;
      if (finalImg && typeof finalImg === 'string' && finalImg.startsWith("data:image")) {
        try {
          finalImg = await compressImage(finalImg, 800, 800, 0.7);
        } catch (e) {
          console.warn("Rasm siqishda ogohlantirish:", e);
        }
      }
      const locName = locModalData.locationName.trim();
      const respPerson = locModalData.responsiblePerson.trim();
      const locPhone = locModalData.phone;
      const cleanPhone = locPhone.replace(/\s+/g, '');
      const token = localStorage.getItem("myup_token");

      const regPayload = {
        phone: cleanPhone,
        firstName: respPerson.split(" ")[0] || "Mas'ul",
        lastName: respPerson.split(" ").slice(1).join(" ") || "",
        password: locModalData.password,
        hasLocation: true,
        canAddStation: true,
        registeredViaLocation: true,
        role: "owner",
        locationName: locName,
        responsiblePerson: respPerson,
        locationPhone: locPhone,
        locationImage: finalImg,
        avatarUrl: finalImg || null,
      };

      const isExistingLoggedUser = Boolean(
        token && user && user.id && !String(user.id).startsWith("usr_") && !String(user.id).startsWith("user_")
      );
      let realUserId = user?.id;

      if (!isExistingLoggedUser) {
        // Foydalanuvchi tizimga kirmagan bo'lsa: markaziy PostgreSQL bazasida ro'yxatdan o'tkazamiz (Real Account)
        try {
          let authRes;
          try {
            authRes = await api.auth.register(regPayload);
          } catch (regErr) {
            if (regErr.message?.includes('allaqachon') || regErr.message?.includes('mavjud') || regErr.message?.includes('400')) {
              const logRes = await api.auth.login(cleanPhone, locModalData.password);
              if (logRes.success && logRes.token) {
                localStorage.setItem('myup_token', logRes.token);
                const upd = await api.auth.updateProfile(regPayload);
                authRes = {
                  success: true,
                  token: logRes.token,
                  user: upd.user || logRes.user,
                  stations: logRes.stations || []
                };
              } else {
                throw regErr;
              }
            } else {
              throw regErr;
            }
          }

          if (authRes?.token && authRes?.user) {
            localStorage.setItem("myup_token", authRes.token);
            realUserId = authRes.user.id;
            if (Array.isArray(authRes.stations) && authRes.stations.length > 0) {
              setMyStations(authRes.stations);
              try {
                localStorage.setItem(`myup_my_stations_${authRes.user.id}`, JSON.stringify(authRes.stations));
                localStorage.setItem("myup_my_stations", JSON.stringify(authRes.stations));
              } catch (e) {}
            }
          }
        } catch (authErr) {
          console.warn("Joylashuv registratsiyasida backend xatosi:", authErr.message);
        }
      } else {
        // Foydalanuvchi allaqachon ro'yxatdan o'tgan bo'lsa: shaxsiy rasm/bio/parolini buzmasdan faqat joylashuv huquqini yoqamiz
        try {
          await api.auth.updateProfile({
            userId: user.id,
            phone: user.phoneNumber || user.phone || cleanPhone,
            hasLocation: true,
            canAddStation: true,
            registeredViaLocation: true,
            role: user.role === "super_admin" ? "super_admin" : "owner",
            locationName: locName,
            responsiblePerson: respPerson,
            locationPhone: locPhone,
            locationImage: finalImg,
          });
        } catch (apiErr) {
          console.warn("Backendga joylashuv ma'lumotlarini saqlashda xato:", apiErr.message);
        }
      }

      // DIQQAT: Bu yerda hech qanday soxta shahobcha (joylashuv) yaratilmaydi!
      // Faqat foydalanuvchiga joylashuv/shahobcha qo'shish huquqi beriladi.
      const updatedUser = isExistingLoggedUser
        ? {
            ...user,
            id: realUserId || user.id,
            role: user.role === "super_admin" ? "super_admin" : "owner",
            hasLocation: true,
            has_location: true,
            canAddStation: true,
            can_add_station: true,
            registeredViaLocation: true,
            registered_via_location: true,
            organizationName: locName,
            locationName: locName,
            responsiblePerson: respPerson,
            locationPhone: locPhone,
            locationImage: finalImg,
          }
        : {
            ...(user || {}),
            id: realUserId || user?.id || ("usr_" + Date.now()),
            role: "owner",
            hasLocation: true,
            has_location: true,
            canAddStation: true,
            can_add_station: true,
            registeredViaLocation: true,
            registered_via_location: true,
            organizationName: locName,
            locationName: locName,
            responsiblePerson: respPerson,
            locationPhone: locPhone,
            locationImage: finalImg,
            phoneNumber: locPhone,
            ...(finalImg ? { avatar: finalImg, avatarUrl: finalImg } : {}),
          };

      setUser(updatedUser);
      try {
        localStorage.setItem("myup_user", JSON.stringify(updatedUser));
      } catch (e) {}

      // Avvalgi ro'yxatdan o'tishda xato qo'shilib qolgan soxta shahobchalarni tozalash
      setMyStations((prev) => {
        const cleaned = prev.filter(
          (s) => !(s.lat === 41.311081 && s.lng === 69.240562 && (!s.address || s.address === "Toshkent" || s.address === "Asosiy filial"))
        );
        try {
          if (updatedUser?.id) {
            localStorage.setItem(`myup_my_stations_${updatedUser.id}`, JSON.stringify(cleaned));
          }
          localStorage.setItem("myup_my_stations", JSON.stringify(cleaned));
        } catch (e) {}
        return cleaned;
      });

      setShowLocationRegisterModal(false);
      setLocModalStep(1);
      setShowProfileDetail(false);
      setShowNotificationsPage(false);
      handleTabChange("my");
    } catch (finishErr) {
      console.error("handleFinishLocationModalRegister xatosi:", finishErr);
    } finally {
      setIsLocModalSubmitting(false);
    }
  };

  const handleOpenEditLocationModal = () => {
    setEditLocationError("");
    setEditLocationForm({
      locationName: user?.locationName || myStations[0]?.name || "",
      responsiblePerson: user?.responsiblePerson || myStations[0]?.responsiblePerson || (user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : ""),
      locationPhone: user?.locationPhone || myStations[0]?.phone || user?.phoneNumber || "+998 ",
      locationImage: user?.locationImage || myStations[0]?.image || null,
    });
    setShowEditLocationHeroModal(true);
  };

  const handleSaveEditLocationModal = (e) => {
    e.preventDefault();
    setEditLocationError("");
    if (!editLocationForm.locationName.trim()) {
      setEditLocationError("Boshqaruv / brend nomini kiriting!");
      return;
    }
    if (!editLocationForm.responsiblePerson.trim()) {
      setEditLocationError("Mas'ul inson ismini kiriting!");
      return;
    }
    const cleanPhone = editLocationForm.locationPhone.replace(/\s+/g, '');
    if (cleanPhone.length < 13) {
      setEditLocationError("Telefon raqamingizni to'liq kiriting (+998 90 123 45 67)!");
      return;
    }

    const updatedUser = {
      ...user,
      locationName: editLocationForm.locationName.trim(),
      responsiblePerson: editLocationForm.responsiblePerson.trim(),
      locationPhone: editLocationForm.locationPhone,
      locationImage: editLocationForm.locationImage,
    };

    setUser(updatedUser);
    try {
      localStorage.setItem("myup_user", JSON.stringify(updatedUser));
    } catch (err) {}

    // PostgreSQL bazasiga sinxronlash
    api.auth.updateProfile({
      locationName: editLocationForm.locationName.trim(),
      responsiblePerson: editLocationForm.responsiblePerson.trim(),
      locationPhone: editLocationForm.locationPhone,
      locationImage: editLocationForm.locationImage,
    }).catch((err) => console.warn("Joylashuvni tahrirlashda backend xatosi:", err.message));

    // Agar myStations mavjud bo'lsa, asosiy shahobcha ma'lumotlarini ham sinxronlash
    if (myStations.length > 0) {
      setMyStations((prev) => {
        const updated = prev.map((st, idx) => {
          if (idx === 0) {
            return {
              ...st,
              name: editLocationForm.locationName.trim(),
              responsiblePerson: editLocationForm.responsiblePerson.trim(),
              phone: editLocationForm.locationPhone,
              image: editLocationForm.locationImage,
            };
          }
          return st;
        });
        try {
          localStorage.setItem("myup_my_stations", JSON.stringify(updated));
        } catch (err) {}
        return updated;
      });
    }

    // Backend PostgreSQL ga ham yuborish
    try {
      api.auth.updateProfile({
        locationName: editLocationForm.locationName.trim(),
        responsiblePerson: editLocationForm.responsiblePerson.trim(),
        locationPhone: editLocationForm.locationPhone,
      }).catch(() => {});
    } catch (err) {}

    setShowEditLocationHeroModal(false);
  };

  // Custom Reopen Modal
  const [reopenModal, setReopenModal] = useState({
    isOpen: false,
    stationId: null,
  });
  const [reopenHours, setReopenHours] = useState("");
  const [reopenMinutes, setReopenMinutes] = useState("");
  const reopenHoursRef = useRef(null);
  const reopenMinutesRef = useRef(null);

  const openReopenModal = (stationId, existingTime = "") => {
    let h = "";
    let m = "";
    if (existingTime && typeof existingTime === "string") {
      const match = existingTime.match(/(\d{1,2})[:.\s]?(\d{1,2})?/);
      if (match) {
        if (match[1]) h = match[1].slice(0, 2);
        if (match[2]) m = match[2].slice(0, 2);
      }
    }
    setReopenHours(h);
    setReopenMinutes(m);
    setReopenModal({ isOpen: true, stationId });
    setTimeout(() => {
      reopenHoursRef.current?.focus();
      reopenHoursRef.current?.select();
    }, 120);
  };

  const handleHoursChange = (val) => {
    let digits = val.replace(/\D/g, "").slice(0, 2);
    if (digits.length > 0) {
      const num = parseInt(digits, 10);
      if (num > 23) digits = "23";
    }
    setReopenHours(digits);
    if (digits.length === 2) {
      reopenMinutesRef.current?.focus();
      reopenMinutesRef.current?.select();
    }
  };

  const handleHoursKeyDown = (e) => {
    // O'ng tomonga strelka (ArrowRight) bosilsa o'ngdagi minut 00 ga kelsin
    if (e.key === "ArrowRight" || e.key === "Enter") {
      e.preventDefault();
      reopenMinutesRef.current?.focus();
      reopenMinutesRef.current?.select();
    }
  };

  const handleMinutesChange = (val) => {
    let digits = val.replace(/\D/g, "").slice(0, 2);
    if (digits.length > 0) {
      const num = parseInt(digits, 10);
      if (num > 59) digits = "59";
    }
    setReopenMinutes(digits);
  };

  const handleMinutesKeyDown = (e) => {
    // Chap tomonga strelka yoki bo'sh turganda backspace bosilsa soatga qaytsin
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      reopenHoursRef.current?.focus();
      reopenHoursRef.current?.select();
    } else if (e.key === "Backspace" && !reopenMinutes) {
      e.preventDefault();
      reopenHoursRef.current?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      submitReopenTime();
    }
  };

  const applyTimePreset = (minutesToAdd) => {
    const d = new Date();
    d.setMinutes(d.getMinutes() + minutesToAdd);
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    setReopenHours(h);
    setReopenMinutes(m);
  };

  // ========================================================
  // BELGILANGAN VAQTGA YETIB KELINDI! MARKAZIY MODAL OYNASI HOLATLARI
  // ========================================================
  const [reopenDueModalStation, setReopenDueModalStation] = useState(null);
  const [isEditingDueTime, setIsEditingDueTime] = useState(false);
  const [editDueHours, setEditDueHours] = useState("");
  const [editDueMinutes, setEditDueMinutes] = useState("");

  const applyDueTimePreset = (minutesToAdd) => {
    const d = new Date();
    d.setMinutes(d.getMinutes() + minutesToAdd);
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    setEditDueHours(h);
    setEditDueMinutes(m);
  };

  const handleConfirmStationOpened = async (stationId) => {
    try {
      await api.stations.updateStatus(stationId, { isOpen: true, reopenTime: "" });
    } catch (err) {
      console.warn("Status yangilashda xato:", err.message);
    }
    const updateFn = (s) => (s.id === stationId ? { ...s, isOpen: true, reopenTime: "" } : s);
    setMyStations((prev) => prev.map(updateFn));
    setStations((prev) => prev.map(updateFn));

    try {
      const alerts = JSON.parse(localStorage.getItem("myup_reopen_alerts") || "{}");
      delete alerts[stationId];
      localStorage.setItem("myup_reopen_alerts", JSON.stringify(alerts));
    } catch (e) {}

    setReopenDueModalStation(null);
    setIsEditingDueTime(false);
  };

  const handleUpdateReopenDueTime = async (stationId, newH, newM) => {
    const h = (newH || "00").padStart(2, "0");
    const m = (newM || "00").padStart(2, "0");
    const finalTime = `${h}:${m}`;

    const now = new Date();
    const target = new Date();
    target.setHours(parseInt(h, 10), parseInt(m, 10), 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    const targetTimestamp = target.getTime();

    try {
      await api.stations.updateStatus(stationId, { isOpen: false, reopenTime: finalTime });
    } catch (err) {
      console.warn("Status yangilashda xato:", err.message);
    }
    const updateFn = (s) => (s.id === stationId ? { ...s, isOpen: false, reopenTime: finalTime } : s);
    setMyStations((prev) => prev.map(updateFn));
    setStations((prev) => prev.map(updateFn));

    try {
      const alerts = JSON.parse(localStorage.getItem("myup_reopen_alerts") || "{}");
      const st = myStations.find((s) => s.id === stationId);
      alerts[stationId] = {
        stationId,
        stationName: st?.name || "Shahobchangiz",
        reopenTime: finalTime,
        targetTimestamp,
        alerted: false,
      };
      localStorage.setItem("myup_reopen_alerts", JSON.stringify(alerts));
    } catch (e) {}

    setReopenDueModalStation(null);
    setIsEditingDueTime(false);
  };

  // Station Manage Page state (Mening joylarim -> Alohida boshqarish bo'limi)
  const [selectedManageStationId, setSelectedManageStationId] = useState(null);
  const [visibleApprovedBannerStationId, setVisibleApprovedBannerStationId] = useState(null);
  const [showStationBellModal, setShowStationBellModal] = useState(false);
  const [editingPriceKey, setEditingPriceKey] = useState(null);
  const [tempPriceVal, setTempPriceVal] = useState("");
  const [showPhoneEditModal, setShowPhoneEditModal] = useState(false);
  const [pendingPhoneStationId, setPendingPhoneStationId] = useState(null);
  const [tempPhone, setTempPhone] = useState("");
  const [showAddFuelRow, setShowAddFuelRow] = useState(false);
  const [newFuelType, setNewFuelType] = useState("benzin");
  const [newFuelPrice, setNewFuelPrice] = useState("9500");
  const [isBenzinManageOpen, setIsBenzinManageOpen] = useState(false);
  const [showAddBenzinGrade, setShowAddBenzinGrade] = useState(false);
  const [newBenzinGradeName, setNewBenzinGradeName] = useState("");
  const [newBenzinGradePrice, setNewBenzinGradePrice] = useState("");

  const currentManageStation = useMemo(() => {
    return myStations.find((s) => s.id === selectedManageStationId) || null;
  }, [myStations, selectedManageStationId]);

  const handleOpenManageStation = useCallback((station) => {
    if (!station || !station.id) return;

    const stId = String(station.id);
    const isRejected = isStationRejectedStatus(station);
    const isPending = !isRejected && (
      station.status === 'pending' ||
      station.isApproved === false ||
      station.is_approved === false ||
      stId.startsWith("st_user_")
    );
    const isApproved = !isPending && !isRejected && (
      station.isApproved === true ||
      station.is_approved === true ||
      station.status === 'approved'
    );

    if (!isApproved) {
      setPendingInspectionModalStation(station);
      return;
    }

    // Super Admin tasdiqlaganidan keyin manzil ichiga birinchi marta kirilgandagina eslatma bannerini ko'rsatish
    try {
      const storageKey = user?.id ? `myup_seen_approved_banners_${user.id}` : "myup_seen_approved_banners";
      const rawUserSeen = localStorage.getItem(storageKey);
      const rawGlobalSeen = localStorage.getItem("myup_seen_approved_banners");
      const userSeen = rawUserSeen ? JSON.parse(rawUserSeen) : [];
      const globalSeen = rawGlobalSeen ? JSON.parse(rawGlobalSeen) : [];
      const seenSet = new Set([
        ...(Array.isArray(userSeen) ? userSeen.map(String) : []),
        ...(Array.isArray(globalSeen) ? globalSeen.map(String) : []),
      ]);

      if (!seenSet.has(stId)) {
        setVisibleApprovedBannerStationId(station.id);
        const nextUserSeen = Array.from(new Set([...(Array.isArray(userSeen) ? userSeen.map(String) : []), stId]));
        const nextGlobalSeen = Array.from(new Set([...(Array.isArray(globalSeen) ? globalSeen.map(String) : []), stId]));
        localStorage.setItem(storageKey, JSON.stringify(nextUserSeen));
        localStorage.setItem("myup_seen_approved_banners", JSON.stringify(nextGlobalSeen));
      } else {
        setVisibleApprovedBannerStationId(null);
      }
    } catch {
      setVisibleApprovedBannerStationId(null);
    }

    setSelectedManageStationId(station.id);
  }, [user?.id]);

  useEffect(() => {
    if (!selectedManageStationId) {
      setVisibleApprovedBannerStationId(null);
    }
  }, [selectedManageStationId]);

  // Quick Gas Pressure Edit
  const [editingPressureId, setEditingPressureId] = useState(null);
  const [tempPressure, setTempPressure] = useState("");

  // Quick Price Edit
  const [editingPriceId, setEditingPriceId] = useState(null);
  const [editingPriceType, setEditingPriceType] = useState(null);
  const [tempPrice, setTempPrice] = useState("");

  // In-App Navigation State
  const [navigationTarget, setNavigationTarget] = useState(null);
  const [pendingReviewStation, setPendingReviewStation] = useState(null);

  // Tashrif buyurilgan shahobchani dasturga qayta kirganda baholash oynasi
  useEffect(() => {
    if (navigationTarget) return;

    const checkPendingReview = () => {
      try {
        const saved = localStorage.getItem("myup_pending_review_station");
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed && parsed.id) {
            setPendingReviewStation(parsed);
          }
        }
      } catch (e) {}
    };

    const timer = setTimeout(checkPendingReview, 800);
    return () => clearTimeout(timer);
  }, [navigationTarget]);

  const handleReviewSubmit = (stationId, rating, feedbackData) => {
    handleRateStation(stationId, rating);
    try {
      localStorage.removeItem("myup_pending_review_station");
    } catch (e) {}
    setPendingReviewStation(null);
  };

  const handleReviewDismiss = () => {
    try {
      localStorage.removeItem("myup_pending_review_station");
    } catch (e) {}
    setPendingReviewStation(null);
  };

  const [selectedCity] = useState(CITIES[0]);
  // Dasturga kirishda koordinatalar avvaldan toshkent qilib qo'yilmaydi (agar avval aniqlangan bo'lsa darhol xotiradan olinadi)
  const [userCoords, setUserCoords] = useState(() => {
    try {
      const saved = sessionStorage.getItem("axmap_user_coords") || localStorage.getItem("axmap_last_known_coords");
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [isGpsActive, setIsGpsActive] = useState(() => {
    try {
      const saved = sessionStorage.getItem("axmap_user_coords") || localStorage.getItem("axmap_last_known_coords");
      return Boolean(saved);
    } catch {
      return false;
    }
  });
  const [isGpsDismissed, setIsGpsDismissed] = useState(() => {
    try {
      return sessionStorage.getItem("myup_gps_dismissed") === "true";
    } catch {
      return false;
    }
  });
  const [locationStatus, setLocationStatus] = useState(() => {
    try {
      const saved = sessionStorage.getItem("axmap_user_coords") || localStorage.getItem("axmap_last_known_coords");
      return saved ? "ready" : "locating";
    } catch {
      return "locating";
    }
  });

  const [locationAccuracyPercent, setLocationAccuracyPercent] = useState(() => {
    try {
      const saved = sessionStorage.getItem("axmap_user_coords");
      return saved ? 95 : 45;
    } catch {
      return 45;
    }
  });

  const userCoordsRef = useRef(userCoords);
  useEffect(() => {
    userCoordsRef.current = userCoords;
  }, [userCoords]);

  const stationsRef = useRef(stations);
  useEffect(() => {
    stationsRef.current = stations;
  }, [stations]);

  const isStationsLoadingRef = useRef(isStationsLoading);
  useEffect(() => {
    isStationsLoadingRef.current = isStationsLoading;
  }, [isStationsLoading]);

  const isGpsActiveRef = useRef(isGpsActive);
  useEffect(() => {
    isGpsActiveRef.current = isGpsActive;
  }, [isGpsActive]);

  const isGpsDismissedRef = useRef(isGpsDismissed);
  useEffect(() => {
    isGpsDismissedRef.current = isGpsDismissed;
  }, [isGpsDismissed]);

  // Category & sub-filter (global — hamma tabda ishlaydi)
  const [activeCategory, setActiveCategory] = useState(() => {
    try {
      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        return params.get("filter") ? "fuel" : "all";
      }
    } catch {}
    return "all";
  }); // 'all' | 'fuel'
  const [fuelSubFilter, setFuelSubFilter] = useState(() => {
    try {
      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        const f = params.get("filter");
        if (f) {
          const clean = f.toLowerCase();
          if (clean === "electric" || clean === "elektr" || clean === "ev") return "elektr";
          if (["metan", "propan", "benzin"].includes(clean)) return clean;
        }
      }
    } catch {}
    return "all";
  });
  const [selectedBenzinGrade, setSelectedBenzinGrade] = useState("all"); // 'all' | 'ai92' | 'ai90' | 'ai95'
  const [fuelSortBy, setFuelSortBy] = useState("nearest"); // nearest, nearest_cheap, cheapest, nearest_best

  // Jonli video reklamalar (fayl/URL ko'rinishida; keshda katta Base64 saqlanmaydi)
  const [activeAds, setActiveAds] = useState(() => {
    try {
      const cached = localStorage.getItem("myup_cached_ads");
      if (cached) {
        if (cached.length > 450000 || cached.includes("data:video") || cached.includes("advertiser_phone")) {
          localStorage.removeItem("myup_cached_ads");
        } else {
          const parsed = JSON.parse(cached);
          const cleaned = Array.isArray(parsed) ? parsed.map(sanitizeAdForCache).filter(Boolean) : [];
          if (cleaned.length > 0) return cleaned;
        }
      }
    } catch (e) {}
    return Array.isArray(DEFAULT_ACTIVE_ADS) ? DEFAULT_ACTIVE_ADS : [];
  });

  useEffect(() => {
    let isMounted = true;
    api.ads.getActive()
      .then((res) => {
        if (isMounted && res.success && Array.isArray(res.ads) && res.ads.length > 0) {
          runAfterSplashOrTransition("activeAds", () => {
            setActiveAds(res.ads);
          });
          scheduleIdleStorageWrite("myup_cached_ads", res.ads);
        }
      })
      .catch((err) => {
        console.warn("Reklamalarni olishda xato:", err.message);
        runAfterSplashOrTransition("activeAds", () => {
          setActiveAds((prev) => (Array.isArray(prev) && prev.length > 0 ? prev : (DEFAULT_ACTIVE_ADS || [])));
        });
      });
    return () => { isMounted = false; };
  }, [runAfterSplashOrTransition]);

  // 1-YO'L & 2-YO'L: Super Admin uchun Jonli Trafik (BroadcastChannel + Backend)
  useEffect(() => {
    // Har bir sahifa ochilganda yoki refresh bo'lganda faqat 1 marta kirish yuboriladi
    if (hasSentVisitOnThisLoad) return;
    hasSentVisitOnThisLoad = true;

    // Har bir kirish va sahifa refresh (F5) qilinganda yangi va takrorlanmas sessiya ID
    // Shunda bitta refresh bo'lganda ham qayta kirdi deb hisoblanadi va hisoblagichga qo'shiladi
    const sessionVisitId = `v_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    // 1-yo'l: Brauzerlararo to'g'ridan-to'g'ri kanal (BroadcastChannel 'amaps_traffic_channel')
    let trafficChannel = null;
    try {
      trafficChannel = new BroadcastChannel("amaps_traffic_channel");
      trafficChannel.postMessage({
        action: "ENTER",
        visitorId: sessionVisitId,
        timestamp: Date.now(),
      });
    } catch (e) {
      console.warn("BroadcastChannel xatosi:", e);
    }

    // 2-yo'l: Backend (PostgreSQL) ga kunlik tashrif va onlayn foydalanuvchi signalini yuborish
    const sendBackendVisit = (action) => {
      api.analytics?.sendVisit({ visitorId: sessionVisitId, action }).catch(() => {});
    };

    // Har safar kirganda yoki sahifa yangilanganda (refresh) ENTER yuboriladi
    sendBackendVisit("ENTER");

    // Har 2 daqiqada onlayn ekanligini tasdiqlash
    const pingTimer = setInterval(() => {
      sendBackendVisit("PING");
    }, 120000);

    const handleBeforeUnload = () => {
      try {
        if (trafficChannel) {
          trafficChannel.postMessage({
            action: "LEAVE",
            visitorId: sessionVisitId,
            timestamp: Date.now(),
          });
        }
      } catch (e) {}

      const url = `${import.meta.env.VITE_API_URL || "http://localhost:5000/api"}/analytics/visit`;
      const blob = new Blob(
        [JSON.stringify({ visitorId: sessionVisitId, action: "LEAVE" })],
        { type: "application/json" }
      );
      navigator.sendBeacon?.(url, blob);
    };

    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      clearInterval(pingTimer);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      try {
        if (trafficChannel) {
          trafficChannel.postMessage({
            action: "LEAVE",
            visitorId: sessionVisitId,
            timestamp: Date.now(),
          });
          trafficChannel.close();
        }
      } catch (e) {}
    };
  }, []);

  const lastStationSyncAtRef = useRef(0);

  // PostgreSQL (Backend) dan barcha tasdiqlangan shahobchalarni yuklab olish
  const loadStationsFromDb = useCallback(async (customCoords = null) => {
    lastStationSyncAtRef.current = Date.now();
    let handledLoadingFinish = false;
    setIsStationsLoading(true);
    try {
      const activeCoords = customCoords || userCoordsRef.current || userCoords;
      const res = await api.stations.getAll({
        userLat: activeCoords?.lat,
        userLng: activeCoords?.lng,
      });
      if (res.success && Array.isArray(res.stations)) {
        let mergedStations = res.stations;
        try {
          const storedRatings = JSON.parse(localStorage.getItem("myup_custom_ratings") || "{}");
          mergedStations = res.stations.map((s) => {
            if (storedRatings[s.id]) {
              return {
                ...s,
                rating: storedRatings[s.id].rating,
                reviewsCount: (s.reviewsCount || 1) + storedRatings[s.id].count,
              };
            }
            return s;
          });
        } catch (e) {}
        const approvedStations = mergedStations
          .filter(
            (s) =>
              s &&
              s.id &&
              s.status !== "pending" &&
              s.status !== "rejected" &&
              s.isApproved !== false &&
              s.is_approved !== false
          )
          .map((s) => ({
            ...s,
            images: Array.isArray(s.images) ? s.images.map((img) => resolveMediaUrl(img)).filter(Boolean) : [],
          }));
        const dbStationIds = new Set(approvedStations.map((s) => s.id));
        handledLoadingFinish = true;
        runAfterSplashOrTransition("stations", () => {
          setStations(approvedStations);
          // Sevimlilar ro'yxatidan bazadan o'chirilgan shahobchalarni tozalash
          setFavorites((prevFavs) => {
            if (!Array.isArray(prevFavs)) return [];
            const validFavs = prevFavs.filter((id) => dbStationIds.has(id));
            if (validFavs.length !== prevFavs.length) {
              scheduleIdleStorageWrite("myup_favorites", validFavs);
            }
            return validFavs;
          });
          setIsStationsLoading(false);
        });
        scheduleIdleStorageWrite("myup_cached_stations", approvedStations);
      }
    } catch (err) {
      console.warn("Shahobchalarni bazadan yuklashda xato:", err.message);
      // Faqatgina xotirada hech qanday manzil bo'lmagandagina keshdan yuklaymiz
      handledLoadingFinish = true;
      runAfterSplashOrTransition("stationsFallback", () => {
        setStations((prev) => {
          if (Array.isArray(prev) && prev.length > 0) return prev;
          try {
            const cached = localStorage.getItem("myup_cached_stations");
            if (cached) {
              const parsed = JSON.parse(cached);
              if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed;
              }
            }
          } catch (e) {}
          return [];
        });
        setIsStationsLoading(false);
      });
    } finally {
      if (!handledLoadingFinish) {
        runAfterSplashOrTransition("stationsLoadingDone", () => {
          setIsStationsLoading(false);
        });
      }
    }
  }, [user?.id, user?.phoneNumber, user?.phone, runAfterSplashOrTransition]);

  useEffect(() => {
    loadStationsFromDb();
    syncMyStations(false);

    const handleSync = (event) => {
      if (event?.type === "visibilitychange" && document.visibilityState !== "visible") {
        return;
      }
      if (navigator.onLine === false) {
        return;
      }
      const cooldownMs = event?.type === "online" ? 5000 : 60000;
      if (Date.now() - lastStationSyncAtRef.current < cooldownMs) {
        return;
      }
      loadStationsFromDb();
      syncMyStations(false);
    };

    window.addEventListener("focus", handleSync);
    window.addEventListener("online", handleSync);
    document.addEventListener("visibilitychange", handleSync);

    // Har 5 daqiqada yangi qo'shilgan yoki o'chirilgan manzillarni serverdan avtomatik yangilash
    const FIVE_MINUTES_MS = 5 * 60 * 1000;
    const pollInterval = setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine !== false) {
        loadStationsFromDb();
        syncMyStations(false);
      }
    }, FIVE_MINUTES_MS);

    return () => {
      window.removeEventListener("focus", handleSync);
      window.removeEventListener("online", handleSync);
      document.removeEventListener("visibilitychange", handleSync);
      clearInterval(pollInterval);
    };
  }, [loadStationsFromDb, syncMyStations]);

  // myStations o'zgarganda foydalanuvchi hisobi bo'yicha localStorage ga bo'sh vaqtda saqlash
  useEffect(() => {
    if (user?.id) {
      scheduleIdleStorageWrite(`myup_my_stations_${user.id}`, myStations);
    }
    scheduleIdleStorageWrite("myup_my_stations", myStations);
  }, [myStations, user?.id]);

  // Super Admin reklamalarini tartiblash:
  const sortedAds = useMemo(() => {
    if (!Array.isArray(activeAds)) return [];
    return [...activeAds].sort((a, b) => {
      if (a.created_at && b.created_at) {
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      }
      return 0;
    });
  }, [activeAds]);

  // Chap tomon reklamalari (faqat chap yoki ikkala tomon uchun ko'rsatiladi)
  const leftAds = useMemo(() => {
    return sortedAds.filter((a) => {
      const s = String(a.side || '').toLowerCase().trim();
      return !s || s === "left" || s === "both" || s === "all";
    });
  }, [sortedAds]);

  // O'ng tomon reklamalari (faqat o'ng yoki ikkala tomon uchun ko'rsatiladi)
  const rightAds = useMemo(() => {
    return sortedAds.filter((a) => {
      const s = String(a.side || '').toLowerCase().trim();
      return !s || s === "right" || s === "both" || s === "all";
    });
  }, [sortedAds]);

  const featuredAd = sortedAds.length > 0 ? sortedAds[0] : null;
  const leftAd = leftAds[0] || null;
  const rightAd = rightAds[0] || null;
  const mobileAds = sortedAds;
  const mobileAd = mobileAds[0] || null;

  // Asosiy bo'limda kompyuter holatida xarita ostidagi reklama
  const homeMapBottomAd = useMemo(() => {
    if (!Array.isArray(activeAds)) return null;
    return activeAds.find((a) => a && a.is_active !== false && (a.side === 'map_bottom' || a.side === 'both')) || null;
  }, [activeAds]);

  useEffect(() => {
    const isDesktop = typeof window === "undefined" || window.innerWidth > 768;
    const isVisible =
      activeTab === "home" &&
      isDesktop &&
      (typeof document === "undefined" || document.visibilityState !== "hidden");
    if (homeMapBottomAd?.id && isVisible) {
      const timer = setTimeout(() => {
        trackAdView(homeMapBottomAd.id);
      }, 1000);
      return () => clearTimeout(timer);
    }
  }, [homeMapBottomAd?.id, activeTab]);

  const handleOpenAdLink = useCallback((adItem) => {
    if (adItem && adItem.id) {
      trackAdClick(adItem.id);
    }
    const link = adItem?.target_link || adItem?.targetLink || 'https://t.me/amaps_support';
    window.open(link.startsWith('http') ? link : `https://${link}`, '_blank');
  }, []);

  const [searchQuery, setSearchQuery] = useState("");
  // Qidiruv tarixi
  const [searchHistory, setSearchHistory] = useState(() => {
    try {
      const saved = localStorage.getItem("myup_search_history");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const handleAddSearchHistory = (term) => {
    if (!term || !term.trim()) return;
    const clean = term.trim();
    setSearchHistory((prev) => {
      const filtered = prev.filter((item) => item.toLowerCase() !== clean.toLowerCase());
      const updated = [clean, ...filtered].slice(0, 8);
      try {
        localStorage.setItem("myup_search_history", JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });
  };

  const handleRemoveSearchHistory = (e, term) => {
    e.stopPropagation();
    setSearchHistory((prev) => {
      const updated = prev.filter((item) => item !== term);
      try {
        localStorage.setItem("myup_search_history", JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });
  };

  const handleClearSearchHistory = () => {
    setSearchHistory([]);
    try {
      localStorage.removeItem("myup_search_history");
    } catch (e) {}
  };

  const [detailStation, setDetailStation] = useState(null);
  const [showProfileDetail, setShowProfileDetail] = useState(false);

  const handleSelectStation = useCallback((st) => {
    if (!st) return;
    const isRejected = isStationRejectedStatus(st);
    const isApproved = !isRejected && (st.isApproved === true || st.is_approved === true || st.status === 'approved');
    if (isRejected || !isApproved) {
      setPendingInspectionModalStation(st);
    } else {
      setDetailStation(st);
    }
  }, []);

  // Rad etilgan manzilni foydalanuvchi ko'rgan vaqtini qayd etish (ko'rgandan keyin 24 soat o'tgach o'chishi uchun)
  useEffect(() => {
    if (!user?.id) return;

    const isProfileLocationsVisible =
      activeTab === "my" &&
      !showNotificationsPage &&
      !showProfileDetail &&
      !showSettingsModal &&
      !selectedManageStationId;

    const visibleRejected = [];
    if (isProfileLocationsVisible) {
      for (const st of myStations) {
        if (isStationRejectedStatus(st)) {
          visibleRejected.push(st);
        }
      }
    }
    if (
      pendingInspectionModalStation &&
      isStationRejectedStatus(pendingInspectionModalStation) &&
      !visibleRejected.some((s) => s.id === pendingInspectionModalStation.id)
    ) {
      visibleRejected.push(pendingInspectionModalStation);
    }

    if (visibleRejected.length === 0) return;

    const seenMap = getRejectedSeenStorageMap();
    const unseenStations = visibleRejected.filter((st) => {
      const seenAt = st.rejectedSeenAt || st.rejected_seen_at || (st.id && seenMap[st.id]);
      return !seenAt;
    });

    if (unseenStations.length === 0) return;

    const nowIso = new Date().toISOString();
    const unseenIds = unseenStations.map((st) => st.id).filter(Boolean);
    const idsToCallServer = unseenIds.filter((id) => !markingRejectedSeenIdsRef.current.has(id));
    if (idsToCallServer.length === 0) return;

    idsToCallServer.forEach((id) => markingRejectedSeenIdsRef.current.add(id));

    let mapChanged = false;
    unseenIds.forEach((id) => {
      if (!seenMap[id]) {
        seenMap[id] = nowIso;
        mapChanged = true;
      }
    });
    if (mapChanged) {
      saveRejectedSeenStorageMap(seenMap);
    }

    setMyStations((prev) =>
      prev.map((st) =>
        unseenIds.includes(st.id) && !(st.rejectedSeenAt || st.rejected_seen_at)
          ? { ...st, status: "rejected", isRejected: true, rejectedSeenAt: seenMap[st.id] || nowIso }
          : st
      )
    );
    setPendingInspectionModalStation((prev) =>
      prev && unseenIds.includes(prev.id) && !(prev.rejectedSeenAt || prev.rejected_seen_at)
        ? { ...prev, status: "rejected", isRejected: true, rejectedSeenAt: seenMap[prev.id] || nowIso }
        : prev
    );

    const phoneVal = user.phoneNumber || user.phone || "";
    api.stations
      ?.markRejectedSeen({
        stationIds: idsToCallServer,
        userId: user.id,
        phone: phoneVal,
      })
      .then((res) => {
        if (res?.success && Array.isArray(res.stations) && res.stations.length > 0) {
          const latestMap = getRejectedSeenStorageMap();
          const serverSeenById = new Map();
          res.stations.forEach((row) => {
            if (row?.id && row?.rejectedSeenAt) {
              latestMap[row.id] = row.rejectedSeenAt;
              serverSeenById.set(row.id, row.rejectedSeenAt);
            }
          });
          if (serverSeenById.size > 0) {
            saveRejectedSeenStorageMap(latestMap);
            setMyStations((prev) =>
              prev.map((st) =>
                serverSeenById.has(st.id)
                  ? { ...st, status: "rejected", isRejected: true, rejectedSeenAt: serverSeenById.get(st.id) }
                  : st
              )
            );
            setPendingInspectionModalStation((prev) =>
              prev && serverSeenById.has(prev.id)
                ? { ...prev, status: "rejected", isRejected: true, rejectedSeenAt: serverSeenById.get(prev.id) }
                : prev
            );
          }
        }
      })
      .catch(() => {
        idsToCallServer.forEach((id) => markingRejectedSeenIdsRef.current.delete(id));
      });
  }, [
    user?.id,
    user?.phone,
    user?.phoneNumber,
    activeTab,
    showNotificationsPage,
    showProfileDetail,
    showSettingsModal,
    selectedManageStationId,
    pendingInspectionModalStation,
    myStations,
  ]);

  // Ko'rilganidan 24 soat o'tgan rad etilgan manzillarni profildan avtomatik o'chirish
  const hasRejectedMyStation = useMemo(
    () => myStations.some(isStationRejectedStatus),
    [myStations]
  );

  useEffect(() => {
    if (!hasRejectedMyStation) return;

    const cleanupExpiredRejected = () => {
      const seenMap = getRejectedSeenStorageMap();
      setMyStations((prev) => {
        const next = pruneExpiredRejectedStations(prev, seenMap);
        if (next.length !== prev.length) {
          const remainingIds = new Set(next.map((s) => s.id));
          prev.forEach((s) => {
            if (!remainingIds.has(s.id) && s?.id) {
              delete seenMap[s.id];
            }
          });
          saveRejectedSeenStorageMap(seenMap);
          setPendingInspectionModalStation((modalSt) =>
            modalSt && !remainingIds.has(modalSt.id) ? null : modalSt
          );
          syncMyStations(false);
          return next;
        }
        return prev;
      });
    };

    cleanupExpiredRejected();
    const interval = setInterval(cleanupExpiredRejected, 60000);
    return () => clearInterval(interval);
  }, [hasRejectedMyStation, syncMyStations]);

  useEffect(() => {
    closeAllModalsRef.current = () => {
      setDetailStation(null);
      setPendingInspectionModalStation(null);
      setShowProfileDetail(false);
      setShowNotificationsPage(false);
      setSelectedManageStationId(null);
      setShowAddStation(false);
      setShowSettingsModal(false);
      setShowLogoutConfirm(false);
      setShowCompleteUserProfileModal(false);
      setShowLocationRegisterModal(false);
      setShowEditLocationHeroModal(false);
      setNavigationTarget(null);
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("myup_theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("myup_favorites", JSON.stringify(favorites));
  }, [favorites]);

  const [isLocating, setIsLocating] = useState(() => {
    try {
      const saved = sessionStorage.getItem("axmap_user_coords") || localStorage.getItem("axmap_last_known_coords");
      return !saved;
    } catch {
      return true;
    }
  });

  const gpsWatchIdRef = useRef(null);
  const locatingInProgressRef = useRef(false);
  const isLocatingRef = useRef(isLocating);
  useEffect(() => {
    isLocatingRef.current = isLocating;
  }, [isLocating]);
  const requestSeqRef = useRef(0);
  const settledSeqRef = useRef(0);
  const isFinalizingRef = useRef(false);
  const wasHiddenRef = useRef(false);
  const activeTimersRef = useRef({
    progressInterval: null,
    finishTimer: null,
    hardTimeoutTimer: null,
    retryTimer: null,
  });

  const clearLocatingTimers = useCallback((clearFinish = false) => {
    if (activeTimersRef.current.progressInterval) {
      clearInterval(activeTimersRef.current.progressInterval);
      activeTimersRef.current.progressInterval = null;
    }
    if (activeTimersRef.current.hardTimeoutTimer) {
      clearTimeout(activeTimersRef.current.hardTimeoutTimer);
      activeTimersRef.current.hardTimeoutTimer = null;
    }
    if (activeTimersRef.current.retryTimer) {
      clearTimeout(activeTimersRef.current.retryTimer);
      activeTimersRef.current.retryTimer = null;
    }
    if (clearFinish && activeTimersRef.current.finishTimer) {
      clearTimeout(activeTimersRef.current.finishTimer);
      activeTimersRef.current.finishTimer = null;
      isFinalizingRef.current = false;
    }
  }, []);

  // Aniqlik va yaqin shahobchalar tayyor bo'lguncha silliq yakunlash;
  // GPS allaqachon faol bo'lsa timerlarni qayta boshlamasdan faqat koordinatani yangilash
  const finishLocatingWithNearestStations = useCallback(
    (coords, rawAccuracy) => {
      if (!coords || typeof coords.lat !== "number" || typeof coords.lng !== "number") return;

      // Koordinatani saqlash va darhol o'rnatish
      settledSeqRef.current = Math.max(settledSeqRef.current, requestSeqRef.current);
      setUserCoords(coords);
      try {
        sessionStorage.setItem("axmap_user_coords", JSON.stringify(coords));
        localStorage.setItem("axmap_last_known_coords", JSON.stringify(coords));
      } catch (e) {}

      // Agar GPS allaqachon tayyor bo'lsa va hozir "Aniqlanmoqda" ko'rsatilmayotgan bo'lsa,
      // ortiqcha timer/animatsiya qo'ymaymiz
      if (
        isGpsActiveRef.current &&
        !isLocatingRef.current &&
        !locatingInProgressRef.current &&
        !isFinalizingRef.current
      ) {
        return;
      }

      let targetPercent = 96;
      if (typeof rawAccuracy === "number") {
        if (rawAccuracy <= 30) targetPercent = 100;
        else if (rawAccuracy <= 70) targetPercent = 99;
        else if (rawAccuracy <= 150) targetPercent = 96;
        else if (rawAccuracy <= 500) targetPercent = 93;
        else targetPercent = 90;
      }

      clearLocatingTimers(false);
      locatingInProgressRef.current = false;

      // Agar allaqachon yakuniy silliq o'tish jarayoni ketayotgan bo'lsa, finishTimer ni orqaga surmaymiz
      if (isFinalizingRef.current) {
        return;
      }

      // Agar foniy tekshiruv (yoki Permissions) orqali "Aniqlanmoqda" ko'rinmasdan topilgan bo'lsa darhol yoqamiz
      if (!isLocatingRef.current) {
        setLocationAccuracyPercent(targetPercent);
        setIsGpsActive(true);
        setLocationStatus("ready");
        setIsLocating(false);
        return;
      }

      setLocationAccuracyPercent(targetPercent);
      isFinalizingRef.current = true;

      const delay =
        stationsRef.current && stationsRef.current.length === 0 && isStationsLoadingRef.current
          ? 420
          : 180;

      activeTimersRef.current.finishTimer = setTimeout(() => {
        isFinalizingRef.current = false;
        activeTimersRef.current.finishTimer = null;
        setIsGpsActive(true);
        setLocationStatus("ready");
        setIsLocating(false);
        locatingInProgressRef.current = false;
      }, delay);
    },
    [clearLocatingTimers]
  );

  // Dasturga kirishi bilanoq, refresh berganda yoki qayta ochilganda geolokatsiyani so'rash va tekshirish
  const requestLocation = useCallback(
    (options = {}) => {
      const { force = false, silent = false } = options;

      if (!silent) {
        setIsGpsDismissed(false);
        try {
          sessionStorage.removeItem("myup_gps_dismissed");
        } catch (e) {}
      }

      if (typeof navigator === "undefined" || !navigator.geolocation) {
        if (!silent) {
          locatingInProgressRef.current = false;
          setLocationStatus("unsupported");
          setIsLocating(false);
          setIsGpsActive(false);
          setUserCoords((prev) => prev || null);
        }
        return;
      }

      // Agar allaqachon aniqlash jarayoni ketayotgan bo'lsa va force bo'lmasa, qayta chaqirmaslik
      if (locatingInProgressRef.current && !force) {
        return;
      }

      const myReqId = ++requestSeqRef.current;
      locatingInProgressRef.current = true;
      clearLocatingTimers(true);

      if (!silent) {
        setLocationStatus("locating");
        setIsLocating(true);
        setLocationAccuracyPercent((prev) => (prev >= 55 && prev <= 86 ? prev : 50));

        // Silliq 88% gacha oshib boruvchi radar progress animatsiyasi
        activeTimersRef.current.progressInterval = setInterval(() => {
          if (requestSeqRef.current !== myReqId) return;
          setLocationAccuracyPercent((prev) => {
            if (prev < 88) {
              return Math.min(88, prev + Math.floor(Math.random() * 5 + 3));
            }
            return prev;
          });
        }, 160);
      }

      let pendingOneShotCount = 2; // 1) tezkor network + 2) yuqori aniqlikdagi GPS
      const isReqStaleOrSettled = () =>
        requestSeqRef.current !== myReqId || settledSeqRef.current >= myReqId;

      const markFailedAndStop = (status) => {
        if (isReqStaleOrSettled()) return;
        settledSeqRef.current = Math.max(settledSeqRef.current, myReqId);
        clearLocatingTimers(true);
        locatingInProgressRef.current = false;
        setIsGpsActive(false);
        setLocationStatus(status);
        setIsLocating(false);
        setUserCoords((prev) => prev || null);
      };

      const onLocationSuccess = (pos) => {
        if (isReqStaleOrSettled()) return;
        if (!pos || !pos.coords) return;
        const { latitude, longitude, accuracy } = pos.coords;
        finishLocatingWithNearestStations({ lat: latitude, lng: longitude }, accuracy);
      };

      const onOneShotFailure = (err) => {
        if (isReqStaleOrSettled()) return;
        console.warn("Geolokatsiya olish xabari:", err?.code, err?.message);

        // 1. Agar foydalanuvchi aniq "Ruxsat berilmadi" (PERMISSION_DENIED) ni bosgan bo'lsa:
        if (err?.code === 1) {
          markFailedAndStop("denied");
          return;
        }

        // Bitta so'rov xato bersa ham boshqa faol so'rov (yuqori aniqlik yoki watchPosition)
        // yakunlanmaguncha "Aniqlanmoqda" holatini to'xtatmaymiz!
        pendingOneShotCount = Math.max(0, pendingOneShotCount - 1);
        if (pendingOneShotCount > 0) {
          return;
        }

        // Ikkala asosiy so'rov ham xato bilan tugadi:
        // - Agar avtomatik tekshiruv (force === false) bo'lsa, darhol "disabled" ga o'tamiz.
        // - Agar foydalanuvchi "Geolokatsiyani yoqish"ni bosgan (force === true) bo'lsa,
        //   qurilma GPS datchigi uyg'onishi uchun qisqa qayta tekshiruv o'tkazamiz, shunda
        //   "Aniqlanmoqda" uzilib qayta sabzi rang tugma miltillamaydi.
        if (!force) {
          markFailedAndStop("disabled");
          return;
        }

        if (activeTimersRef.current.retryTimer) {
          clearTimeout(activeTimersRef.current.retryTimer);
        }
        activeTimersRef.current.retryTimer = setTimeout(() => {
          if (isReqStaleOrSettled()) return;
          try {
            navigator.geolocation.getCurrentPosition(
              onLocationSuccess,
              (retryErr) => {
                if (isReqStaleOrSettled()) return;
                if (retryErr?.code === 1) {
                  markFailedAndStop("denied");
                } else {
                  markFailedAndStop("disabled");
                }
              },
              {
                enableHighAccuracy: false,
                timeout: 5000,
                maximumAge: 5000,
              }
            );
          } catch (e) {
            markFailedAndStop("disabled");
          }
        }, 1200);
      };

      // Xavfsiz hard taym-aut: force rejimida qurilma ruxsat oynasi + sun'iy yo'ldosh uyg'onishi uchun yetarli vaqt
      const hardTimeoutMs = force ? 20000 : 9000;
      activeTimersRef.current.hardTimeoutTimer = setTimeout(() => {
        if (isReqStaleOrSettled()) return;
        markFailedAndStop("disabled");
      }, hardTimeoutMs);

      // Force bosilganda eski watchPosition ni yangilab qo'yamiz, shunda yangi yoqilgan datchik darhol ishlaydi
      if (force && gpsWatchIdRef.current !== null) {
        try {
          navigator.geolocation.clearWatch(gpsWatchIdRef.current);
        } catch (e) {}
        gpsWatchIdRef.current = null;
      }

      // 1. Tezkor tarmoq koordinatasini olish (Wi-Fi / Mobil tarmoq orqali bir necha yuz millisekundda)
      try {
        navigator.geolocation.getCurrentPosition(
          onLocationSuccess,
          onOneShotFailure,
          {
            enableHighAccuracy: false,
            timeout: force ? 12000 : 4000,
            maximumAge: 5000,
          }
        );
      } catch (e) {
        pendingOneShotCount = Math.max(0, pendingOneShotCount - 1);
      }

      // 2. Yuqori aniqlikdagi GPS so'rovi (qurilmaning GPS yoqish so'rovini uyg'otadi va aniq koordinata oladi)
      try {
        navigator.geolocation.getCurrentPosition(
          onLocationSuccess,
          onOneShotFailure,
          {
            enableHighAccuracy: true,
            timeout: force ? 16000 : 7500,
            maximumAge: 5000,
          }
        );
      } catch (e) {
        pendingOneShotCount = Math.max(0, pendingOneShotCount - 1);
      }

      // 3. Doimiy foniy watchPosition kuzatuvi
      if (gpsWatchIdRef.current === null) {
        try {
          gpsWatchIdRef.current = navigator.geolocation.watchPosition(
            (wPos) => {
              if (!wPos || !wPos.coords) return;
              const { latitude, longitude, accuracy } = wPos.coords;
              finishLocatingWithNearestStations({ lat: latitude, lng: longitude }, accuracy);
            },
            (wErr) => {
              if (wErr?.code === 1) {
                requestSeqRef.current += 1;
                clearLocatingTimers(true);
                locatingInProgressRef.current = false;
                setIsGpsActive(false);
                setLocationStatus("denied");
                setIsLocating(false);
              } else if (wErr?.code === 2 && !locatingInProgressRef.current && isGpsActiveRef.current) {
                // Faqat hozir aniqlash ketmayotgan va GPS yoqilgan paytdagina haqiqatan o'chganini tekshiramiz
                try {
                  navigator.geolocation.getCurrentPosition(
                    (vPos) => {
                      if (vPos && vPos.coords) {
                        const { latitude, longitude, accuracy } = vPos.coords;
                        finishLocatingWithNearestStations({ lat: latitude, lng: longitude }, accuracy);
                      }
                    },
                    (vErr) => {
                      if (!locatingInProgressRef.current) {
                        setIsGpsActive(false);
                        setLocationStatus(vErr?.code === 1 ? "denied" : "disabled");
                      }
                    },
                    {
                      enableHighAccuracy: false,
                      timeout: 4000,
                      maximumAge: 1000,
                    }
                  );
                } catch (e) {}
              }
            },
            {
              enableHighAccuracy: true,
              timeout: 22000,
              maximumAge: 5000,
            }
          );
        } catch (e) {}
      }
    },
    [clearLocatingTimers, finishLocatingWithNearestStations]
  );

  // 1. Dastur ishga tushishi yoki sahifa yangilanishi (refresh) bilanoq geolokatsiyani so'rash
  useEffect(() => {
    requestLocation();
  }, [requestLocation]);

  // 2. Dasturga kirganda, ilovadan chiqib (masalan parda/sozlamalardan GPSni yoqib) qaytib kirganda darhol tekshirish
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "hidden") {
        wasHiddenRef.current = true;
        return;
      }
      if (document.visibilityState === "visible") {
        const cameBackFromBackground = wasHiddenRef.current;
        wasHiddenRef.current = false;
        setIsGpsDismissed(false);
        try {
          sessionStorage.removeItem("myup_gps_dismissed");
        } catch (e) {}
        // Agar hozir faol aniqlash jarayoni ketayotgan bo'lsa va foydalanuvchi fon rejimidan qaytmagan bo'lsa,
        // ishlab turgan jarayonni uzmaymiz
        if (locatingInProgressRef.current && !cameBackFromBackground) {
          return;
        }
        requestLocation({ force: true, silent: isGpsActiveRef.current });
      }
    };

    const handleWindowFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      // Brauzerning ruxsat oynasi yopilganda focus qaytadi — faol aniqlashni uzib qo'ymaslik uchun kutamiz
      if (locatingInProgressRef.current) {
        return;
      }
      if (!isGpsActiveRef.current && !isGpsDismissedRef.current) {
        requestLocation({ force: true, silent: false });
      }
    };

    window.addEventListener("focus", handleWindowFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("focus", handleWindowFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [requestLocation]);

  // 3. Brauzer geolokatsiya ruxsatlari o'zgarganda darhol ushlab olish (Permissions API)
  useEffect(() => {
    let mounted = true;
    if (typeof navigator !== "undefined" && navigator.permissions && navigator.permissions.query) {
      navigator.permissions
        .query({ name: "geolocation" })
        .then((permissionStatus) => {
          if (!mounted) return;
          if (permissionStatus.state === "denied") {
            requestSeqRef.current += 1;
            clearLocatingTimers(true);
            locatingInProgressRef.current = false;
            setIsGpsActive(false);
            setLocationStatus("denied");
            setIsLocating(false);
          }

          permissionStatus.onchange = () => {
            if (!mounted) return;
            if (permissionStatus.state === "granted") {
              requestLocation({ force: true, silent: isGpsActiveRef.current });
            } else if (permissionStatus.state === "denied") {
              requestSeqRef.current += 1;
              clearLocatingTimers(true);
              locatingInProgressRef.current = false;
              setIsGpsActive(false);
              setLocationStatus("denied");
              setIsLocating(false);
            }
          };
        })
        .catch(() => {});
    }
    return () => {
      mounted = false;
    };
  }, [clearLocatingTimers, requestLocation]);

  // 4. Foydalanuvchiga bilinmasdan har 10 soniyada geolakatsiya yoniq/o'chiqligini tekshirib turish
  useEffect(() => {
    const TEN_SECONDS_MS = 10000;
    const interval = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }

      // Faol aniqlash jarayoni ketayotgan bo'lsa xalaqit bermaymiz
      if (locatingInProgressRef.current) {
        return;
      }

      if (typeof navigator === "undefined" || !navigator.geolocation) {
        setIsGpsActive(false);
        setLocationStatus("unsupported");
        return;
      }

      // Sokin tekshirish (foydalanuvchiga bilinmasdan koordinatani datchikdan yangidan tekshirish)
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (locatingInProgressRef.current) return;
          if (pos && pos.coords) {
            const { latitude, longitude, accuracy } = pos.coords;
            finishLocatingWithNearestStations({ lat: latitude, lng: longitude }, accuracy);
          }
        },
        (err) => {
          if (locatingInProgressRef.current) return;
          console.warn("Fonda 10 soniyalik GPS tekshiruvi: datchik o'chiq:", err?.code);
          setIsGpsActive(false);
          setIsLocating(false);
          if (err?.code === 1) {
            setLocationStatus("denied");
          } else {
            setLocationStatus("disabled");
          }
        },
        {
          enableHighAccuracy: false,
          timeout: 5500,
          maximumAge: 1000,
        }
      );
    }, TEN_SECONDS_MS);

    return () => clearInterval(interval);
  }, [finishLocatingWithNearestStations]);

  // Standart ko'rinishga o'tish (Toshkentga kamera markazini ochadi, lekin soxta GPS koordinatasi yozilmaydi)
  const handleUseDefaultLocation = () => {
    requestSeqRef.current += 1;
    clearLocatingTimers(true);
    locatingInProgressRef.current = false;
    setIsGpsActive(false);
    setUserCoords(null);
    setLocationStatus("ready");
    setLocationAccuracyPercent(45);
    setIsLocating(false);
    setIsGpsDismissed(true);
    try {
      sessionStorage.removeItem("axmap_user_coords");
      sessionStorage.setItem("myup_gps_dismissed", "true");
    } catch (e) {}
  };

  const handleToggleFavorite = useCallback((stationId) => {
    setFavorites((prev) =>
      prev.includes(stationId)
        ? prev.filter((id) => id !== stationId)
        : [...prev, stationId]
    );
  }, []);

  const handleLogout = () => {
    if (user?.id) {
      localStorage.removeItem(`myup_my_stations_${user.id}`);
    }
    localStorage.removeItem("myup_user");
    localStorage.removeItem("myup_token");
    localStorage.removeItem("myup_my_stations");
    localStorage.removeItem("myup_pending_stations");
    localStorage.removeItem("myup_my_sent_feedbacks");
    localStorage.removeItem("myup_pending_profile_update");
    localStorage.removeItem("myup_pending_user_reg");
    localStorage.removeItem("myup_incoming_notifications");
    localStorage.removeItem("myup_notif_unread");
    localStorage.removeItem("myup_notif_unread_count");
    localStorage.removeItem("myup_rejected_seen_map");
    markingRejectedSeenIdsRef.current.clear();
    setUser(null);
    setMyStations([]);
    setUnreadNotifCount(0);
    setHasUnreadNotification(false);
    setSelectedManageStationId(null);
    setShowNotificationsPage(false);
    setShowProfileDetail(false);
  };

  const handleRateStation = (stationId, newRating) => {
    // 1. Yangi bahoni doimiy xotiraga (localStorage) saqlash
    try {
      const storedRatings = JSON.parse(localStorage.getItem("myup_custom_ratings") || "{}");
      const current = storedRatings[stationId] || { count: 0, sum: 0 };
      const newCount = current.count + 1;
      const newSum = current.sum + newRating;
      storedRatings[stationId] = {
        count: newCount,
        sum: newSum,
        rating: Number((newSum / newCount).toFixed(1)),
        lastUpdated: Date.now(),
      };
      localStorage.setItem("myup_custom_ratings", JSON.stringify(storedRatings));
    } catch (e) {}

    // 2. Shahobchalarni yangilash
    const updateFn = (st) => {
      if (st.id === stationId) {
        const currentCount = st.reviewsCount || 1;
        const currentRating = st.rating || 5.0;
        const newCount = currentCount + 1;
        const newAvg = Number(((currentRating * currentCount + newRating) / newCount).toFixed(1));
        return { ...st, rating: newAvg, reviewsCount: newCount };
      }
      return st;
    };
    setStations((prev) => prev.map(updateFn));
    setMyStations((prev) => prev.map(updateFn));
  };

  const handleNavigate = useCallback((station) => {
    setNavigationTarget(station);
  }, []);

  // Shahobcha saqlash / tahrirlash (PostgreSQL ga to'g'ridan-to'g'ri saqlash)
  const handleSaveStation = async (station) => {
    station.createdBy = user?.id;

    try {
      const res = await api.stations.create({
        name: station.name,
        lat: station.lat,
        lng: station.lng,
        address: station.address,
        city: station.city || "Toshkent",
        phone: station.phone || user?.phoneNumber || user?.phone || "",
        isOpen: station.isOpen,
        prices: station.prices,
        pressures: station.pressures,
        gasPressure: station.gasPressure,
        types: station.type,
        description: station.description,
        images: station.images,
        verificationImages: station.verificationImages,
        amenities: station.amenities,
        payments: station.payments,
        userId: user?.id,
        ownerId: user?.id,
        createdBy: user?.id,
        ownerPhone: user?.phoneNumber || user?.phone || "",
        userPhone: user?.phoneNumber || user?.phone || "",
      });

      if (res && (res.success || res.station)) {
        const savedSt = {
          ...station,
          ...(res.station || {}),
          id: res.station?.id || res.id || station.id,
          name: res.station?.name || station.name,
          lat: res.station?.lat ?? station.lat,
          lng: res.station?.lng ?? station.lng,
          address: res.station?.address || station.address,
          phone: res.station?.phone || station.phone || user?.phoneNumber || user?.phone || '',
          status: res.station?.status || 'pending',
          isApproved: res.station?.isApproved ?? false,
          is_approved: res.station?.is_approved ?? false,
          ownerId: res.station?.ownerId || user?.id,
          createdAt: res.station?.createdAt || new Date().toISOString(),
        };
        console.log("✅ Shahobcha muvaffaqiyatli PostgreSQL ga saqlandi:", savedSt.id, savedSt.name);

        // 1. Foydalanuvchi profilida joylashuv borligini tasdiqlash
        const updatedUser = {
          ...(user || {}),
          id: user?.id || savedSt.ownerId || `usr_${Date.now()}`,
          role: user?.role || "owner",
          hasLocation: true,
          has_location: true,
          canAddStation: true,
          can_add_station: true,
          locationName: user?.locationName || savedSt.name,
          phoneNumber: user?.phoneNumber || user?.phone || savedSt.phone,
          registeredViaLocation: true,
          registered_via_location: true,
        };
        setUser(updatedUser);
        try {
          localStorage.setItem("myup_user", JSON.stringify(updatedUser));
        } catch (e) {}

        if (user?.id) {
          api.auth
            .updateProfile({
              hasLocation: true,
              canAddStation: true,
              userId: user.id,
              phone: user.phoneNumber || user.phone,
            })
            .catch(() => {});
        }

        // 2. Yangi qo'shilgan manzilni DARHOL myStations ro'yxatiga qo'shish (Ko'rib chiqilmoqda holatida)
        setMyStations((prev) => {
          const filtered = prev.filter((s) => s.id !== savedSt.id && s.id !== station.id);
          const nextList = [savedSt, ...filtered];
          try {
            localStorage.setItem("myup_my_stations", JSON.stringify(nextList));
            if (updatedUser?.id) {
              localStorage.setItem(`myup_my_stations_${updatedUser.id}`, JSON.stringify(nextList));
            }
          } catch (e) {}
          return nextList;
        });

        // 3. Kutilayotgan shahobchalarning doimiy keshiga ham saqlash
        try {
          const pStr = localStorage.getItem("myup_pending_stations");
          const pList = pStr ? JSON.parse(pStr) : [];
          const updatedPending = [savedSt, ...pList.filter((s) => s.id !== savedSt.id && s.id !== station.id)];
          localStorage.setItem("myup_pending_stations", JSON.stringify(updatedPending));
        } catch (e) {}

        // 4. Server bilan sinxronlash (fonda)
        syncMyStations(false).catch(() => {});

        // Faqat super admin tasdiqlagan bo'lsa, asosiy ro'yxatga qo'shiladi!
        const isApprovedBool = (savedSt.isApproved === true || savedSt.is_approved === true || savedSt.status === 'approved') && savedSt.status !== 'pending' && savedSt.isApproved !== false && savedSt.is_approved !== false;
        if (isApprovedBool) {
          setStations((prev) => {
            const exists = prev.find((s) => s.id === savedSt.id || s.id === station.id);
            return exists
              ? prev.map((s) => (s.id === savedSt.id || s.id === station.id ? savedSt : s))
              : [savedSt, ...prev];
          });
        } else {
          // Hali admin tasdiqlamagan bo'lsa, asosiy ro'yxatdan qat'iy chiqarib tashlanadi (faqat muallif profilida kutilayotgan bo'lib turadi)
          setStations((prev) => prev.filter((s) => s.id !== savedSt.id && s.id !== station.id));
        }

        return res;
      }
      throw new Error(res?.message || "Serverga yozishda xatolik yuz berdi");
    } catch (err) {
      console.error("Shahobchani PostgreSQL ga saqlashda xato:", err);
      // Xatoni qat'iy ravishda qaytaramiz (yutib yubormasdan) - foydalanuvchi xabardor bo'lishi kerak
      throw err;
    }
  };

  const handleEditStation = (station) => {
    setEditingStation(station);
    setShowAddStation(true);
  };

  const handleConfirmDeleteStation = async () => {
    if (!stationToDelete) return;
    if (!deleteReason.trim()) {
      setDeleteReasonError("Iltimos, manzilni nima sababdan o'chirayotganingizni yozing.");
      return;
    }

    const stId = stationToDelete.id;
    const stName = stationToDelete.name || "Noma'lum shahobcha";
    const stAddress = stationToDelete.address || "Manzil ko'rsatilmagan";
    const reasonText = deleteReason.trim();

    setIsDeletingStation(true);
    setDeleteReasonError("");

    const authorName = `${user?.firstName || user?.first_name || "Foydalanuvchi"} ${user?.lastName || user?.last_name || ""}`.trim() || user?.name || "Foydalanuvchi";
    const authorPhone = user?.phoneNumber || user?.phone || "";
    const userId = user?.id || null;

    // 1. Backenddan shahobchani o'chirish (o'chirish sababi bilan birga)
    try {
      await api.stations.delete(stId, {
        reason: reasonText,
        authorName,
        authorPhone,
        userId,
      });
    } catch (err) {
      console.warn("Shahobchani o'chirishda backend xatosi:", err.message);
    }

    // 2. Fikrlar/Bildirishnomalarga "Manzil o'chirildi" deb sababini saqlash
    const deleteFeedbackMessage = `[O'chirilgan manzil]: ${stName} (${stAddress})\n[O'chirish sababi]: ${reasonText}`;
    const formatNotifDateLocal = (d) => {
      const months = ["yan", "fev", "mar", "apr", "may", "iyn", "iyl", "avg", "sen", "okt", "noy", "dek"];
      const dateObj = new Date(d);
      return `${dateObj.getDate()}-${months[dateObj.getMonth()]} ${String(dateObj.getHours()).padStart(2, "0")}:${String(dateObj.getMinutes()).padStart(2, "0")}`;
    };

    const localFeedbackItem = {
      id: "fb_del_" + Date.now(),
      userId,
      type: "ochirish",
      text: deleteFeedbackMessage,
      author: authorName,
      phone: authorPhone,
      date: formatNotifDateLocal(new Date()),
      status: "Yuborildi",
      adminReply: null,
    };

    // Foydalanuvchining o'zi yuborgan bildirishnomalari ro'yxatiga darhol saqlash
    try {
      const savedFeedbacks = localStorage.getItem("myup_my_sent_feedbacks");
      const parsedFeedbacks = savedFeedbacks ? JSON.parse(savedFeedbacks) : [];
      const updatedFeedbacks = [localFeedbackItem, ...parsedFeedbacks];
      localStorage.setItem("myup_my_sent_feedbacks", JSON.stringify(updatedFeedbacks));
    } catch (e) {}

    // Server bazasiga ham fikr/bildirishnoma sifatida yuborish
    try {
      await api.feedbacks.create({
        type: "shikoyat",
        message: deleteFeedbackMessage,
        authorName,
        authorPhone,
        userId,
      });
    } catch (e) {
      console.warn("O'chirish sababini serverga yuborishda ogohlantirish:", e.message);
    }

    // 3. Mening joylarim va umumiy ro'yxatdan zudlik bilan avtomatik o'chirish
    setMyStations((prev) => {
      const updated = prev.filter((s) => s.id !== stId);
      try {
        localStorage.setItem("myup_my_stations", JSON.stringify(updated));
        if (user?.id) {
          localStorage.setItem(`myup_my_stations_${user.id}`, JSON.stringify(updated));
        }
      } catch (e) {}
      return updated;
    });
    setStations((prev) => {
      const updated = prev.filter((s) => s.id !== stId);
      safeSetLocalStorage("myup_cached_stations", updated);
      return updated;
    });

    // 4. Agar boshqaruv sahifasida turgan bo'lsa, chiqib ketish
    if (selectedManageStationId === stId) {
      setSelectedManageStationId(null);
    }
    // Agar tafsilotlar modali ochilgan bo'lsa, yopish
    if (detailStation?.id === stId) {
      setDetailStation(null);
    }

    setIsDeletingStation(false);
    setStationToDelete(null);
    setDeleteReason("");
  };

  const handleSaveQuickPressure = async (e, stId) => {
    e.stopPropagation();
    if (editingPressureId === stId) {
      const p = parseInt(tempPressure);
      try {
        await api.stations.updateFuelPrice(stId, "metan", { pressure: p || 0 });
      } catch (err) {
        console.warn("Gaz bosimini yangilashda xato:", err.message);
      }
      setMyStations(
        myStations.map((s) =>
          s.id === stId ? { ...s, gasPressure: p || null } : s,
        ),
      );
      setStations(
        stations.map((s) =>
          s.id === stId ? { ...s, gasPressure: p || null } : s,
        ),
      );
      setEditingPressureId(null);
    }
  };

  const handleSaveQuickPrice = async (e, stId) => {
    e.stopPropagation();
    if (editingPriceId === stId && editingPriceType) {
      const p = parseInt(tempPrice);
      try {
        await api.stations.updateFuelPrice(stId, editingPriceType, { price: p || 0 });
      } catch (err) {
        console.warn("Narxni yangilashda xato:", err.message);
      }
      const updateFn = (s) => {
        if (s.id !== stId) return s;
        const updatedPrices = { ...(s.prices || {}) };
        if (!isNaN(p) && p > 0) updatedPrices[editingPriceType] = p;
        else delete updatedPrices[editingPriceType];
        return { ...s, prices: updatedPrices };
      };
      setMyStations(myStations.map(updateFn));
      setStations(stations.map(updateFn));
      setEditingPriceId(null);
      setEditingPriceType(null);
    }
  };

  const handleSetStatus = async (e, stationId, makeOpen) => {
    if (e && e.stopPropagation) e.stopPropagation();
    const station = myStations.find((s) => s.id === stationId);
    if (!station) return;

    if (station.isOpen === makeOpen) return;

    if (!makeOpen) {
      // Yopish modalini chaqirish
      openReopenModal(stationId, station.reopenTime || "");
    } else {
      // Ochish
      try {
        await api.stations.updateStatus(stationId, { isOpen: true, reopenTime: "" });
      } catch (err) {
        console.warn("Status yangilashda xato:", err.message);
      }
      try {
        const alerts = JSON.parse(localStorage.getItem("myup_reopen_alerts") || "{}");
        delete alerts[stationId];
        localStorage.setItem("myup_reopen_alerts", JSON.stringify(alerts));
      } catch (e) {}
      const updateFn = (s) =>
        s.id === stationId ? { ...s, isOpen: true, reopenTime: "" } : s;
      setMyStations((prev) => prev.map(updateFn));
      setStations((prev) => prev.map(updateFn));
    }
  };

  const submitReopenTime = async () => {
    const stId = reopenModal.stationId;
    let finalTime = "";
    if (reopenHours || reopenMinutes) {
      const h = (reopenHours || "00").padStart(2, "0");
      const m = (reopenMinutes || "00").padStart(2, "0");
      finalTime = `${h}:${m}`;
    }

    if (finalTime) {
      const now = new Date();
      const target = new Date();
      const [hStr, mStr] = finalTime.split(":");
      target.setHours(parseInt(hStr, 10), parseInt(mStr, 10), 0, 0);
      if (target.getTime() <= now.getTime()) {
        target.setDate(target.getDate() + 1);
      }
      const targetTimestamp = target.getTime();

      try {
        const alerts = JSON.parse(localStorage.getItem("myup_reopen_alerts") || "{}");
        const st = myStations.find((s) => s.id === stId);
        alerts[stId] = {
          stationId: stId,
          stationName: st?.name || "Shahobchangiz",
          reopenTime: finalTime,
          targetTimestamp,
          alerted: false,
        };
        localStorage.setItem("myup_reopen_alerts", JSON.stringify(alerts));
      } catch (e) {}

      // Tizim bildirishnomasiga (Notification) ruxsat so'rash
      if ("Notification" in window && Notification.permission === "default") {
        try {
          Notification.requestPermission();
        } catch (e) {}
      }
    }

    try {
      await api.stations.updateStatus(stId, { isOpen: false, reopenTime: finalTime });
    } catch (err) {
      console.warn("Status yangilashda xato:", err.message);
    }
    const updateFn = (s) =>
      s.id === stId
        ? { ...s, isOpen: false, reopenTime: finalTime }
        : s;
    setMyStations((prev) => prev.map(updateFn));
    setStations((prev) => prev.map(updateFn));
    setReopenModal({ isOpen: false, stationId: null });
  };

  const allAvailableFuels = useMemo(
    () => [
      { id: "metan", label: "Gaz (Metan)", icon: Flame, color: "#0ea5e9" },
      { id: "propan", label: "Propan", icon: Droplets, color: "#a855f7" },
      { id: "benzin", label: "Benzin", icon: Fuel, color: "#f59e0b" },
      { id: "elektr", label: "Elektr", icon: Zap, color: "#10b981" },
    ],
    []
  );

  const currentManageBenzinGrades = useMemo(() => {
    if (!currentManageStation) return [];
    return getStationBenzinPrices(currentManageStation);
  }, [currentManageStation]);

  const activeFuelsList = useMemo(() => {
    if (!currentManageStation) return [];
    const types = Array.isArray(currentManageStation.types) && currentManageStation.types.length > 0
      ? currentManageStation.types
      : (Array.isArray(currentManageStation.type) && currentManageStation.type.length > 0
        ? currentManageStation.type
        : Object.keys(currentManageStation.prices || {}));

    const cleanTypes = types.map((t) => String(t).toLowerCase());

    return allAvailableFuels.filter((f) => {
      if (f.id === 'benzin') {
        return stationMatchesFuel(currentManageStation, 'benzin');
      }
      return cleanTypes.includes(f.id);
    });
  }, [currentManageStation, allAvailableFuels]);

  const availableFuelsToAdd = useMemo(() => {
    return allAvailableFuels.filter(
      (f) => !activeFuelsList.some((af) => af.id === f.id)
    );
  }, [allAvailableFuels, activeFuelsList]);

  const pressureFuelsList = useMemo(() => {
    if (!currentManageStation) return [];
    const types = Array.isArray(currentManageStation.types) && currentManageStation.types.length > 0
      ? currentManageStation.types
      : (Array.isArray(currentManageStation.type) && currentManageStation.type.length > 0
        ? currentManageStation.type
        : Object.keys(currentManageStation.prices || {}));

    return allAvailableFuels.filter(
      (f) => (f.id === "metan" || f.id === "propan") && types.includes(f.id)
    );
  }, [currentManageStation, allAvailableFuels]);

  const getPressureStatus = (pressure) => {
    const p = Number(pressure);
    if (!p || isNaN(p) || p <= 0) {
      return {
        label: "Kiritilmagan",
        color: "#94a3b8",
        bg: "rgba(148, 163, 184, 0.1)",
      };
    }
    if (p > 170) {
      return {
        label: "Me'yorida",
        color: "#10b981",
        bg: "rgba(16, 185, 129, 0.15)",
      };
    }
    if (p >= 150) {
      return {
        label: "O'rtacha",
        color: "#f59e0b",
        bg: "rgba(245, 158, 11, 0.15)",
      };
    }
    if (p >= 100) {
      return {
        label: "Past",
        color: "#f97316",
        bg: "rgba(249, 115, 22, 0.15)",
      };
    }
    return {
      label: "Juda past",
      color: "#ef4444",
      bg: "rgba(239, 68, 68, 0.15)",
    };
  };

  const getFuelPressure = (station, fuelKey) => {
    if (!station) return "";
    if (station.pressures && station.pressures[fuelKey] !== undefined) {
      return station.pressures[fuelKey];
    }
    if (fuelKey === "metan" || !station.pressures) {
      return station.gasPressure !== undefined && station.gasPressure !== null
        ? station.gasPressure
        : "";
    }
    return "";
  };

  const updateStationField = (stationId, fieldsToUpdate) => {
    const updateFn = (s) =>
      s.id === stationId ? { ...s, ...fieldsToUpdate } : s;
    setMyStations((prev) => {
      const updated = prev.map(updateFn);
      try {
        localStorage.setItem("myup_my_stations", JSON.stringify(updated));
      } catch (e) {
        console.error("Local storage error:", e);
      }
      return updated;
    });
    setStations((prev) => prev.map(updateFn));
  };

  const handleConfirmSavePhone = () => {
    if (pendingPhoneStationId) {
      updateStationField(pendingPhoneStationId, {
        phone: tempPhone ? tempPhone.trim() : "",
      });
    }
    setShowPhoneEditModal(false);
    setPendingPhoneStationId(null);
    setTempPhone("");
  };

  const handleUpdatePressure = async (stationId, fuelKey, val) => {
    let num = val === "" ? "" : parseInt(val, 10);
    if (num !== "") {
      num = Math.min(205, Math.max(0, num));
    }

    const updateFn = (s) => {
      if (s.id !== stationId) return s;
      const newPressures = { ...(s.pressures || {}) };
      if (num === "") delete newPressures[fuelKey];
      else newPressures[fuelKey] = num;

      const updated = { ...s, pressures: newPressures };
      if (fuelKey === "metan" || !s.pressures) {
        updated.gasPressure = num === "" ? null : num;
      }
      return updated;
    };

    setMyStations((prev) => {
      const updated = prev.map(updateFn);
      try {
        localStorage.setItem("myup_my_stations", JSON.stringify(updated));
      } catch (e) {
        console.error("Local storage error:", e);
      }
      return updated;
    });
    setStations((prev) => prev.map(updateFn));

    try {
      await api.stations.updateFuelPrice(stationId, fuelKey, {
        pressure: num !== "" ? num : 0,
      });
    } catch (e) {
      console.warn("Backend updateFuelPrice (pressure) ogohlantirish:", e.message);
    }
  };

  const handleUpdatePrice = async (stationId, fuelKey, priceVal) => {
    let num = parseInt(priceVal, 10);
    const normKey = normalizeBenzinKey(fuelKey);
    const isBenzin =
      fuelKey === "benzin" ||
      normKey.startsWith("ai") ||
      /^a(?:i)?[-_]?[0-9]+/i.test(fuelKey);

    const updateFn = (s) => {
      if (s.id !== stationId) return s;
      const newPrices = { ...(s.prices || {}) };
      if (isNaN(num) || num <= 0) {
        delete newPrices[fuelKey];
        if (normKey !== fuelKey) delete newPrices[normKey];
      } else {
        newPrices[fuelKey] = num;
        if (isBenzin && fuelKey !== normKey) {
          newPrices[normKey] = num;
        }
      }

      if (isBenzin && !isNaN(num) && num > 0) {
        if (!newPrices.benzin || fuelKey === "ai92" || fuelKey === "benzin") {
          newPrices.benzin = num;
        }
      }

      const curTypes = Array.isArray(s.types)
        ? s.types
        : Array.isArray(s.type)
        ? s.type
        : Object.keys(s.prices || {});
      const extra = isBenzin ? [fuelKey, normKey, "benzin"] : [fuelKey];
      const newTypes = Array.from(new Set([...curTypes, ...extra]));

      return { ...s, prices: newPrices, type: newTypes, types: newTypes };
    };

    setMyStations((prev) => {
      const updated = prev.map(updateFn);
      try {
        localStorage.setItem("myup_my_stations", JSON.stringify(updated));
      } catch (e) {
        console.error("Local storage error:", e);
      }
      return updated;
    });
    setStations((prev) => prev.map(updateFn));

    try {
      await api.stations.updateFuelPrice(stationId, fuelKey, {
        price: !isNaN(num) && num > 0 ? num : 0,
        isAvailable: !isNaN(num) && num > 0,
      });
    } catch (e) {
      console.warn("Backend updateFuelPrice ogohlantirish:", e.message);
    }
  };

  const handleAddBenzinGrade = async (stationId) => {
    if (!newBenzinGradeName.trim()) {
      alert("Iltimos, benzin markasi nomini kiriting (masalan: A-89, A-80, A-98)");
      return;
    }
    const priceNum = parseInt(newBenzinGradePrice, 10);
    if (isNaN(priceNum) || priceNum <= 0) {
      alert("Iltimos, to'g'ri narx kiriting");
      return;
    }
    const gradeKey = normalizeBenzinKey(newBenzinGradeName);
    await handleUpdatePrice(stationId, gradeKey, priceNum);
    setShowAddBenzinGrade(false);
    setNewBenzinGradeName("");
    setNewBenzinGradePrice("");
  };

  const handleDeleteBenzinGrade = async (stationId, gradeId, gradeLabel) => {
    const confirmDel = window.confirm(
      `Haqiqatan ham "${gradeLabel}" benzin markasini o'chirmoqchimisiz?`
    );
    if (!confirmDel) return;

    const normId = normalizeBenzinKey(gradeId);
    const updateFn = (s) => {
      if (s.id !== stationId) return s;
      const curTypes = Array.isArray(s.types)
        ? s.types
        : Array.isArray(s.type)
        ? s.type
        : Object.keys(s.prices || {});

      const newPrices = { ...(s.prices || {}) };
      delete newPrices[gradeId];
      delete newPrices[normId];

      const remainingBenzin = Object.keys(newPrices).some((k) => {
        const norm = normalizeBenzinKey(k);
        return (
          norm.startsWith("ai") ||
          /^a(?:i)?[-_]?[0-9]+/i.test(k) ||
          k === "benzin"
        ) && Number(newPrices[k]) > 0;
      });

      let newTypes = curTypes.filter((t) => t !== gradeId && t !== normId);
      if (!remainingBenzin) {
        newTypes = newTypes.filter((t) => t !== "benzin");
        delete newPrices.benzin;
      }

      return {
        ...s,
        type: newTypes,
        types: newTypes,
        prices: newPrices,
      };
    };

    setMyStations((prev) => {
      const updated = prev.map(updateFn);
      try {
        localStorage.setItem("myup_my_stations", JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });
    setStations((prev) => prev.map(updateFn));

    try {
      await api.stations.deleteFuel(stationId, gradeId);
    } catch (err) {
      console.warn("Delete benzin grade warning:", err.message);
    }
  };

  const handleDeleteFuel = async (stationId, fuelKey) => {
    const fuelObj = allAvailableFuels.find((f) => f.id === fuelKey);
    const fuelName = fuelObj ? fuelObj.label : fuelKey;
    const confirmDelete = window.confirm(
      `Haqiqatan ham "${fuelName}" yoqilg'i turini o'chirmoqchimisiz?\n\nBu yoqilg'i xaritada va shahobchangizda boshqa ko'rsatilmaydi.`
    );
    if (!confirmDelete) return;

    const updateFn = (s) => {
      if (s.id !== stationId) return s;
      const curTypes = Array.isArray(s.types)
        ? s.types
        : Array.isArray(s.type)
        ? s.type
        : Object.keys(s.prices || {});

      const newPrices = { ...(s.prices || {}) };
      if (fuelKey === "benzin") {
        Object.keys(newPrices).forEach((k) => {
          const norm = normalizeBenzinKey(k);
          if (
            k === "benzin" ||
            norm.startsWith("ai") ||
            /^a(?:i)?[-_]?[0-9]+/i.test(k)
          ) {
            delete newPrices[k];
          }
        });
      } else {
        delete newPrices[fuelKey];
      }

      const newTypes = curTypes.filter((t) => {
        if (fuelKey === "benzin") {
          const norm = normalizeBenzinKey(t);
          return (
            t !== "benzin" &&
            !norm.startsWith("ai") &&
            !/^a(?:i)?[-_]?[0-9]+/i.test(t)
          );
        }
        return t !== fuelKey;
      });

      const newPressures = { ...(s.pressures || {}) };
      delete newPressures[fuelKey];

      const updated = {
        ...s,
        type: newTypes,
        types: newTypes,
        prices: newPrices,
        pressures: newPressures,
      };

      if (fuelKey === "metan" || !newTypes.includes("metan")) {
        updated.gasPressure = null;
      }
      return updated;
    };

    setMyStations((prev) => {
      const updated = prev.map(updateFn);
      try {
        localStorage.setItem("myup_my_stations", JSON.stringify(updated));
      } catch (e) {
        console.error("Local storage error:", e);
      }
      return updated;
    });
    setStations((prev) => prev.map(updateFn));

    try {
      await api.stations.deleteFuel(stationId, fuelKey);
    } catch (e) {
      console.warn("Backend deleteFuel ogohlantirish:", e.message);
    }
  };

  const handleAddFuel = async (stationId, fuelKey, priceVal) => {
    let num = parseInt(priceVal, 10);
    if (isNaN(num) || num <= 0) {
      alert("Iltimos, haqiqiy narx kiriting (masalan: 3800, 5500, 9500)");
      return;
    }

    const updateFn = (s) => {
      if (s.id !== stationId) return s;
      const curTypes = Array.isArray(s.types)
        ? s.types
        : Array.isArray(s.type)
        ? s.type
        : Object.keys(s.prices || {});
      const newTypes = Array.from(new Set([...curTypes, fuelKey]));

      const newPrices = { ...(s.prices || {}), [fuelKey]: num };
      const newPressures = { ...(s.pressures || {}) };
      if ((fuelKey === "metan" || fuelKey === "propan") && !newPressures[fuelKey]) {
        newPressures[fuelKey] = 200;
      }

      return {
        ...s,
        type: newTypes,
        types: newTypes,
        prices: newPrices,
        pressures: newPressures,
        gasPressure: fuelKey === "metan" ? (s.gasPressure || 200) : s.gasPressure,
      };
    };

    setMyStations((prev) => {
      const updated = prev.map(updateFn);
      try {
        localStorage.setItem("myup_my_stations", JSON.stringify(updated));
      } catch (e) {
        console.error("Local storage error:", e);
      }
      return updated;
    });
    setStations((prev) => prev.map(updateFn));

    try {
      await api.stations.updateFuelPrice(stationId, fuelKey, {
        price: num,
        pressure: fuelKey === "metan" ? 200 : 0,
        isAvailable: true,
      });
    } catch (e) {
      console.warn("Backend updateFuelPrice ogohlantirish:", e.message);
    }
  };

  const handleToggleAmenity = (stationId, amenityKey) => {
    const updateFn = (s) => {
      if (s.id !== stationId) return s;
      const cur = s.amenities?.[amenityKey] ?? true;
      return {
        ...s,
        amenities: {
          ...(s.amenities || { coffee: true, toilet: true, shop: true }),
          [amenityKey]: !cur,
        },
      };
    };
    setMyStations((prev) => prev.map(updateFn));
    setStations((prev) => prev.map(updateFn));
  };

  const handleTogglePayment = (stationId, payKey) => {
    const updateFn = (s) => {
      if (s.id !== stationId) return s;
      const cur = s.payments?.[payKey] ?? true;
      return {
        ...s,
        payments: {
          ...(s.payments || { cash: true, uzcard: true, humo: true, visa: true }),
          [payKey]: !cur,
        },
      };
    };
    setMyStations((prev) => prev.map(updateFn));
    setStations((prev) => prev.map(updateFn));
  };

  // Dublikatlarsiz birlashtirilgan yagona shahobchalar ro'yxati (Asosiy sahifa va Xarita uchun)
  // DIQQAT: Asosiy sahifa va xaritada FAQAT super admin tomonidan tasdiqlangan shahobchalar ko'rsatiladi!
  // Kutilayotgan (pending / ko'rib chiqilmoqda) arizalar hech kimga, hatto muallifning o'ziga ham asosiy bo'limda ko'rinmaydi.
  // Ular faqatgina muallifning o'z Profil bo'limida 'Ko'rib chiqilmoqda' bo'lib turadi.
  const combinedUniqueStations = useMemo(() => {
    const stationDict = {};
    const stList = Array.isArray(stations) ? stations : [];

    stList.forEach((st) => {
      if (
        st && st.id && 
        (st.isApproved === true || st.is_approved === true || st.status === 'approved') &&
        st.status !== 'pending' &&
        st.isApproved !== false &&
        st.is_approved !== false
      ) {
        stationDict[st.id] = st;
      }
    });

    return Object.values(stationDict);
  }, [stations]);

  const allStationsList = useMemo(() => {
    const sourceList = Array.isArray(combinedUniqueStations) ? combinedUniqueStations : [];
    const hasRealLocation = Boolean(isGpsActive && userCoords?.lat && userCoords?.lng);
    return sourceList.map((st) => ({
      ...st,
      calculatedDistance: hasRealLocation
        ? calculateDistance(
            userCoords.lat,
            userCoords.lng,
            Number(st.lat),
            Number(st.lng),
          )
        : null,
    }));
  }, [combinedUniqueStations, userCoords, isGpsActive]);

  const benzinGradesSummary = useMemo(() => {
    return getBenzinSummaryPrices(combinedUniqueStations);
  }, [combinedUniqueStations]);

  const filteredStations = useMemo(() => {
    const allStations = Array.isArray(combinedUniqueStations) ? combinedUniqueStations : [];
    const rawQuery = typeof searchQuery === "string" ? searchQuery.trim() : "";
    const hasSearch = rawQuery.length > 0;
    const hasRealLocation = Boolean(isGpsActive && userCoords?.lat && userCoords?.lng);

    let result = [];
    for (let i = 0; i < allStations.length; i++) {
      const st = allStations[i];
      if (!st || typeof st !== "object" || !st.id) continue;

      let searchScore = 100;
      let searchIsDirect = true;
      if (hasSearch) {
        const match = scoreStationSearch(st, rawQuery);
        if (!match || match.score <= 0) continue;
        searchScore = match.score;
        searchIsDirect = match.isDirect;
      }

      if (
        (activeCategory === "fuel" || fuelSubFilter !== "all") &&
        fuelSubFilter !== "all"
      ) {
        if (!stationMatchesFuel(st, fuelSubFilter)) {
          continue;
        }
      }
      if (fuelSubFilter === "benzin" && selectedBenzinGrade !== "all") {
        if (!stationMatchesFuel(st, selectedBenzinGrade)) {
          continue;
        }
      }

      result.push({
        ...st,
        calculatedDistance: hasRealLocation
          ? calculateDistance(
              userCoords.lat,
              userCoords.lng,
              Number(st.lat),
              Number(st.lng),
            )
          : null,
        searchScore,
        searchIsDirect,
      });
    }

    if (hasSearch) {
      result.sort((a, b) => compareSearchedStations(a, b, { hasRealLocation }));
      return result;
    }

    if (activeCategory === "fuel") {
      const getPrice = (st) => {
        if (!st || !st.prices || typeof st.prices !== "object") return Infinity;
        if (fuelSubFilter === "benzin") {
          const bPrices = getStationBenzinPrices(st);
          if (selectedBenzinGrade !== "all") {
            const matched = bPrices.find((g) => g.id === selectedBenzinGrade);
            if (matched && matched.price > 0) return matched.price;
          }
          const defaultGrade = bPrices.find((g) => g.id === "ai92");
          return defaultGrade?.price || Number(st.prices.benzin) || 10500;
        }
        if (fuelSubFilter === "all") {
          const vals = Object.values(st.prices)
            .map(Number)
            .filter((p) => !isNaN(p) && p > 0);
          return vals.length > 0 ? Math.min(...vals) : Infinity;
        }
        const p = Number(st.prices[fuelSubFilter]);
        return !isNaN(p) && p > 0 ? p : Infinity;
      };

      if (fuelSortBy === "nearest") {
        result.sort(
          (a, b) => (a.calculatedDistance ?? Infinity) - (b.calculatedDistance ?? Infinity),
        );
      } else if (fuelSortBy === "cheapest") {
        result.sort((a, b) => {
          const pA = getPrice(a);
          const pB = getPrice(b);
          if (pA < pB) return -1;
          if (pA > pB) return 1;
          return (a.calculatedDistance ?? Infinity) - (b.calculatedDistance ?? Infinity);
        });
      } else if (fuelSortBy === "nearest_cheap") {
        result.sort((a, b) => {
          const aNear = a.calculatedDistance !== null && a.calculatedDistance <= 20;
          const bNear = b.calculatedDistance !== null && b.calculatedDistance <= 20;
          if (aNear && !bNear) return -1;
          if (!aNear && bNear) return 1;
          const pA = getPrice(a);
          const pB = getPrice(b);
          if (pA < pB) return -1;
          if (pA > pB) return 1;
          return (a.calculatedDistance ?? Infinity) - (b.calculatedDistance ?? Infinity);
        });
      } else if (fuelSortBy === "rating" || fuelSortBy === "nearest_best") {
        result.sort((a, b) => {
          const rA = Number(a.rating) || 0;
          const rB = Number(b.rating) || 0;
          if (rB !== rA) return rB - rA;
          const cA = Number(a.reviewsCount) || 0;
          const cB = Number(b.reviewsCount) || 0;
          if (cB !== cA) return cB - cA;
          return (a.calculatedDistance ?? Infinity) - (b.calculatedDistance ?? Infinity);
        });
      }
    } else if (hasRealLocation) {
      result.sort(
        (a, b) => (a.calculatedDistance ?? Infinity) - (b.calculatedDistance ?? Infinity),
      );
    }

    return result;
  }, [
    combinedUniqueStations,
    searchQuery,
    activeCategory,
    fuelSubFilter,
    selectedBenzinGrade,
    fuelSortBy,
    userCoords,
    isGpsActive,
  ]);

  // Telefon va kompyuterda dastlab barcha asosiy yaqin manzillarni to'liq ko'rsatish
  const [visibleStationCount, setVisibleStationCount] = useState(20);

  // Filtrlash (Metan, Benzin...) yoki saralash (Eng Yaqin...) o'zgarganda yana 20 tadan boshlash
  useEffect(() => {
    setVisibleStationCount(20);
  }, [fuelSubFilter, fuelSortBy, activeCategory, searchQuery]);

  const displayedStations = useMemo(() => {
    return filteredStations.slice(0, visibleStationCount);
  }, [filteredStations, visibleStationCount]);

  const isSearchActive = Boolean(typeof searchQuery === "string" && searchQuery.trim().length > 0);
  const [isMobileSearchEntering, setIsMobileSearchEntering] = useState(false);
  const prevSearchActiveRef = useRef(false);

  // Faqat mobil ko'rinishda (<= 768px) header qidiruvining pastga kengayib ochilishi va qaytib yopilishi
  const headerRef = useRef(null);
  const searchCenterRef = useRef(null);
  const searchBarRef = useRef(null);
  const searchInputRef = useRef(null);
  const [mobileSearchPhase, setMobileSearchPhase] = useState("collapsed"); // 'collapsed' | 'opening-init' | 'expanded' | 'closing'
  const mobileSearchPhaseRef = useRef("collapsed");
  const [mobileSearchStyle, setMobileSearchStyle] = useState(null);
  const mobileSearchTimerRef = useRef(null);
  const mobileSearchRafRef = useRef({ raf1: null, raf2: null });
  const mobileSearchOpenMetaRef = useRef({ openedAt: 0, openScrollY: 0 });
  const programmaticSearchScrollUntilRef = useRef(0);

  const isMobileSearchOverlayVisible = mobileSearchPhase !== "collapsed";
  const isMobileSearchExpanded =
    mobileSearchPhase === "opening-init" || mobileSearchPhase === "expanded";

  const clearMobileSearchTimers = useCallback(() => {
    if (mobileSearchTimerRef.current) {
      clearTimeout(mobileSearchTimerRef.current);
      mobileSearchTimerRef.current = null;
    }
    if (mobileSearchRafRef.current.raf1) {
      window.cancelAnimationFrame(mobileSearchRafRef.current.raf1);
      mobileSearchRafRef.current.raf1 = null;
    }
    if (mobileSearchRafRef.current.raf2) {
      window.cancelAnimationFrame(mobileSearchRafRef.current.raf2);
      mobileSearchRafRef.current.raf2 = null;
    }
  }, []);

  const openMobileSearch = useCallback(() => {
    if (typeof window === "undefined" || window.innerWidth > 768) return;
    if (
      mobileSearchPhaseRef.current === "opening-init" ||
      mobileSearchPhaseRef.current === "expanded"
    ) {
      return;
    }

    const barEl = searchBarRef.current;
    const headerEl = headerRef.current;
    if (!barEl || !headerEl) return;

    clearMobileSearchTimers();

    const startRect = barEl.getBoundingClientRect();
    const headerRect = headerEl.getBoundingClientRect();
    const targetTop = Math.round(headerRect.bottom) + 8;
    const targetLeft = 10;
    const targetWidth = Math.max(240, window.innerWidth - 20);
    const targetHeight = 46;
    const currentScrollY = Math.max(
      0,
      window.scrollY || 0,
      document.scrollingElement?.scrollTop || 0,
      document.documentElement?.scrollTop || 0
    );

    mobileSearchOpenMetaRef.current = {
      openedAt: Date.now(),
      openScrollY: currentScrollY,
    };

    const prefersReducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReducedMotion) {
      mobileSearchPhaseRef.current = "expanded";
      setMobileSearchStyle({
        "--ms-top": `${targetTop}px`,
        "--ms-left": `${targetLeft}px`,
        "--ms-width": `${targetWidth}px`,
        "--ms-height": `${targetHeight}px`,
      });
      setMobileSearchPhase("expanded");
      return;
    }

    mobileSearchPhaseRef.current = "opening-init";
    setMobileSearchStyle({
      "--ms-top": `${Math.round(startRect.top)}px`,
      "--ms-left": `${Math.round(startRect.left)}px`,
      "--ms-width": `${Math.round(startRect.width)}px`,
      "--ms-height": `${Math.round(startRect.height)}px`,
    });
    setMobileSearchPhase("opening-init");

    mobileSearchRafRef.current.raf1 = window.requestAnimationFrame(() => {
      mobileSearchRafRef.current.raf1 = null;
      mobileSearchRafRef.current.raf2 = window.requestAnimationFrame(() => {
        mobileSearchRafRef.current.raf2 = null;
        mobileSearchPhaseRef.current = "expanded";
        setMobileSearchPhase("expanded");
        setMobileSearchStyle({
          "--ms-top": `${targetTop}px`,
          "--ms-left": `${targetLeft}px`,
          "--ms-width": `${targetWidth}px`,
          "--ms-height": `${targetHeight}px`,
        });
      });
    });
  }, [clearMobileSearchTimers]);

  const closeMobileSearch = useCallback(() => {
    if (typeof window === "undefined") return;
    if (
      mobileSearchPhaseRef.current !== "opening-init" &&
      mobileSearchPhaseRef.current !== "expanded"
    ) {
      return;
    }

    clearMobileSearchTimers();

    if (searchInputRef.current && document.activeElement === searchInputRef.current) {
      searchInputRef.current.blur();
    }

    const slotRect = searchCenterRef.current?.getBoundingClientRect();
    const prefersReducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!slotRect || window.innerWidth > 768 || prefersReducedMotion) {
      mobileSearchPhaseRef.current = "collapsed";
      setMobileSearchPhase("collapsed");
      setMobileSearchStyle(null);
      return;
    }

    mobileSearchPhaseRef.current = "closing";
    setMobileSearchPhase("closing");
    setMobileSearchStyle({
      "--ms-top": `${Math.round(slotRect.top)}px`,
      "--ms-left": `${Math.round(slotRect.left)}px`,
      "--ms-width": `${Math.round(slotRect.width)}px`,
      "--ms-height": `${Math.round(slotRect.height)}px`,
    });

    mobileSearchTimerRef.current = setTimeout(() => {
      mobileSearchTimerRef.current = null;
      mobileSearchPhaseRef.current = "collapsed";
      setMobileSearchPhase("collapsed");
      setMobileSearchStyle(null);
    }, 500);
  }, [clearMobileSearchTimers]);

  useEffect(() => {
    return () => clearMobileSearchTimers();
  }, [clearMobileSearchTimers]);

  useEffect(() => {
    if (!isMobileSearchExpanded || typeof window === "undefined") return;

    let touchStartY = null;

    const handleOutsidePointerDown = (e) => {
      const target = e?.target;
      if (searchBarRef.current && target && searchBarRef.current.contains(target)) {
        return;
      }
      closeMobileSearch();
    };

    const handleTouchStartDoc = (e) => {
      if (e.touches && e.touches.length === 1) {
        touchStartY = e.touches[0].clientY;
      }
    };

    const handleTouchMoveDoc = (e) => {
      const target = e?.target;
      if (searchBarRef.current && target && searchBarRef.current.contains(target)) {
        return;
      }
      if (touchStartY !== null && e.touches && e.touches.length === 1) {
        if (Math.abs(e.touches[0].clientY - touchStartY) >= 8) {
          closeMobileSearch();
        }
      }
    };

    const handleWheelDoc = (e) => {
      const target = e?.target;
      if (searchBarRef.current && target && searchBarRef.current.contains(target)) {
        return;
      }
      if (Math.abs(e.deltaY || 0) >= 2) {
        closeMobileSearch();
      }
    };

    const handleAnyScroll = (e) => {
      const target = e?.target;
      if (target && searchBarRef.current && searchBarRef.current.contains(target)) {
        return;
      }
      const now = Date.now();
      if (now < programmaticSearchScrollUntilRef.current) {
        return;
      }
      const currentY = Math.max(
        0,
        window.scrollY || 0,
        document.scrollingElement?.scrollTop || 0,
        document.documentElement?.scrollTop || 0
      );
      if (
        now - mobileSearchOpenMetaRef.current.openedAt < 350 &&
        Math.abs(currentY - mobileSearchOpenMetaRef.current.openScrollY) < 15
      ) {
        return;
      }
      closeMobileSearch();
    };

    const handleResizeWindow = () => {
      if (window.innerWidth > 768) {
        clearMobileSearchTimers();
        mobileSearchPhaseRef.current = "collapsed";
        setMobileSearchPhase("collapsed");
        setMobileSearchStyle(null);
      } else if (headerRef.current) {
        const headerRect = headerRef.current.getBoundingClientRect();
        setMobileSearchStyle({
          "--ms-top": `${Math.round(headerRect.bottom) + 8}px`,
          "--ms-left": "10px",
          "--ms-width": `${Math.max(240, window.innerWidth - 20)}px`,
          "--ms-height": "46px",
        });
      }
    };

    window.addEventListener("pointerdown", handleOutsidePointerDown, true);
    window.addEventListener("touchstart", handleTouchStartDoc, { passive: true });
    window.addEventListener("touchmove", handleTouchMoveDoc, { passive: true });
    window.addEventListener("wheel", handleWheelDoc, { passive: true });
    window.addEventListener("scroll", handleAnyScroll, { passive: true, capture: true });
    window.addEventListener("resize", handleResizeWindow, { passive: true });

    return () => {
      window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
      window.removeEventListener("touchstart", handleTouchStartDoc);
      window.removeEventListener("touchmove", handleTouchMoveDoc);
      window.removeEventListener("wheel", handleWheelDoc);
      window.removeEventListener("scroll", handleAnyScroll, { capture: true });
      window.removeEventListener("resize", handleResizeWindow);
    };
  }, [isMobileSearchExpanded, closeMobileSearch, clearMobileSearchTimers]);

  useEffect(() => {
    const wasActive = prevSearchActiveRef.current;
    prevSearchActiveRef.current = isSearchActive;
    if (!wasActive && isSearchActive && typeof window !== "undefined" && window.innerWidth <= 768) {
      setIsMobileSearchEntering(true);
      if (window.scrollY > 140) {
        programmaticSearchScrollUntilRef.current = Date.now() + 700;
        try {
          window.scrollTo({ top: 0, behavior: "smooth" });
        } catch {
          window.scrollTo(0, 0);
        }
      }
      const timer = setTimeout(() => {
        setIsMobileSearchEntering(false);
      }, 440);
      return () => clearTimeout(timer);
    }
    if (!isSearchActive) {
      setIsMobileSearchEntering(false);
    }
  }, [isSearchActive]);

  // Mobil telefon ko'rinishida scroll payti pastki navigatsiya (Hide on scroll),
  // yuqori header (Shrink header) va kartochkalar animatsiyasini boshqarish.
  // Kompyuter (desktop > 768px) ko'rinishiga ta'sir qilmaydi.
  const [isMobileBottomNavHidden, setIsMobileBottomNavHidden] = useState(false);
  const [isMobileHeaderCompact, setIsMobileHeaderCompact] = useState(false);
  const mobileScrollTrackerRef = useRef({
    downAccum: 0,
    upAccum: 0,
    lastTouchY: null,
    ticking: false,
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const isMobile = () => window.innerWidth <= 768;

    const getDocScrollY = () =>
      Math.max(
        0,
        window.scrollY || 0,
        document.scrollingElement?.scrollTop || 0,
        document.documentElement?.scrollTop || 0,
        document.body?.scrollTop || 0
      );

    const hasModalOpen = Boolean(
      detailStation ||
        pendingInspectionModalStation ||
        showAddStation ||
        showSettingsModal ||
        showServicesModal ||
        showLogoutConfirm ||
        showCompleteUserProfileModal ||
        showLocationRegisterModal ||
        showEditLocationHeroModal
    );

    const startY = getDocScrollY();
    mobileScrollTrackerRef.current.downAccum = 0;
    mobileScrollTrackerRef.current.upAccum = 0;
    mobileScrollTrackerRef.current.lastTouchY = null;

    let currentNavHidden = false;
    let currentHeaderCompact = Boolean(isMobile() && activeTab !== "map" && startY > 42);

    const commitNavHidden = (next) => {
      if (currentNavHidden === next) return;
      currentNavHidden = next;
      setIsMobileBottomNavHidden(next);
    };

    const commitHeaderCompact = (next) => {
      if (currentHeaderCompact === next) return;
      currentHeaderCompact = next;
      setIsMobileHeaderCompact(next);
    };

    // Tab o'zgarganda yoki modal ochilganda pastki menyu ko'rinib tursin
    setIsMobileBottomNavHidden(false);
    setIsMobileHeaderCompact(currentHeaderCompact);

    const lastYByTarget = new WeakMap();
    let docLastY = startY;
    let elementTicking = false;
    let pendingScrollEl = null;
    let touchTicking = false;

    const isIgnoredTarget = (target) => {
      if (!target || target === document || target === window || target === document.documentElement || target === document.body) {
        return false;
      }
      if (typeof target.closest !== "function") return false;
      return Boolean(
        target.closest(
          '.notif-modal-overlay, .profile-overlay, .sd-modal-overlay, .modal-overlay, [role="dialog"], .maplibregl-map, .benzin-subbar-pills'
        )
      );
    };

    const evaluateVerticalScroll = (y, prevY, maxScroll) => {
      // 1-video 5-telefon uslubi: pastga aylantirganda header silliq ixchamlashadi (hysteresis bilan)
      if (y > 42) {
        commitHeaderCompact(true);
      } else if (y < 14) {
        commitHeaderCompact(false);
      }

      // Tepada turganda har doim ko'rinsin
      if (y <= 18) {
        mobileScrollTrackerRef.current.downAccum = 0;
        mobileScrollTrackerRef.current.upAccum = 0;
        commitNavHidden(false);
        return;
      }

      const step = y - prevY;
      if (Math.abs(step) < 0.5) return;

      const tracker = mobileScrollTrackerRef.current;
      if (step > 0) {
        // Pastga harakatlanish: yo'qolish yumshoq va barqaror ishlaydi
        tracker.upAccum = 0;
        tracker.downAccum += step;
        if (tracker.downAccum >= 5 && y > 22) {
          commitNavHidden(true);
        }
      } else {
        // Pastki chetdagi kichik iOS/Android rezina sakrashini e'tiborsiz qoldiramiz,
        // lekin salgina tepaga surilganda darhol menyu chiqadi
        const upStep = -step;
        tracker.downAccum = 0;
        tracker.upAccum += upStep;
        const isTinyBottomBounce = maxScroll > 20 && prevY >= maxScroll - 2 && tracker.upAccum < 10;
        if (!isTinyBottomBounce && tracker.upAccum >= 2) {
          commitNavHidden(false);
        }
      }
    };

    const handleScroll = (event) => {
      if (!isMobile() || activeTab === "map" || hasModalOpen) {
        commitNavHidden(false);
        if (!isMobile() || activeTab === "map") {
          commitHeaderCompact(false);
        }
        return;
      }

      const rawTarget = event?.target;
      if (isIgnoredTarget(rawTarget)) return;

      const isDocumentScroll =
        !rawTarget ||
        rawTarget === document ||
        rawTarget === window ||
        rawTarget === document.documentElement ||
        rawTarget === document.body;

      if (isDocumentScroll) {
        const tracker = mobileScrollTrackerRef.current;
        if (tracker.ticking) return;
        tracker.ticking = true;
        window.requestAnimationFrame(() => {
          tracker.ticking = false;
          if (!isMobile() || activeTab === "map") return;
          const y = getDocScrollY();
          const maxScroll = Math.max(
            0,
            (document.scrollingElement?.scrollHeight || document.documentElement.scrollHeight) - window.innerHeight
          );
          evaluateVerticalScroll(y, docLastY, maxScroll);
          docLastY = y;
        });
      } else if (typeof rawTarget.scrollTop === "number" && rawTarget.scrollHeight > rawTarget.clientHeight + 4) {
        pendingScrollEl = rawTarget;
        if (elementTicking) return;
        elementTicking = true;
        window.requestAnimationFrame(() => {
          elementTicking = false;
          const el = pendingScrollEl;
          pendingScrollEl = null;
          if (!el || !isMobile() || activeTab === "map") return;
          const prevY = lastYByTarget.get(el) ?? el.scrollTop;
          const y = Math.max(0, el.scrollTop);
          const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
          evaluateVerticalScroll(y, prevY, maxScroll);
          lastYByTarget.set(el, y);
        });
      }
    };

    const handleTouchStart = (e) => {
      if (!isMobile() || activeTab === "map" || hasModalOpen) return;
      if (isIgnoredTarget(e.target)) return;
      if (e.touches && e.touches.length === 1) {
        mobileScrollTrackerRef.current.lastTouchY = e.touches[0].clientY;
      }
    };

    const handleTouchMove = (e) => {
      if (!isMobile() || activeTab === "map" || hasModalOpen) return;
      if (!e.touches || e.touches.length !== 1) return;
      if (isIgnoredTarget(e.target)) return;
      const curTouchY = e.touches[0].clientY;
      const prevTouchY = mobileScrollTrackerRef.current.lastTouchY;
      if (prevTouchY === null) {
        mobileScrollTrackerRef.current.lastTouchY = curTouchY;
        return;
      }
      const touchDelta = curTouchY - prevTouchY;
      if (Math.abs(touchDelta) < 3) return;
      mobileScrollTrackerRef.current.lastTouchY = curTouchY;
      if (touchTicking) return;
      touchTicking = true;
      window.requestAnimationFrame(() => {
        touchTicking = false;
        if (!isMobile() || activeTab === "map" || hasModalOpen) return;
        // Barmoq ozgina pastga surilsa (sahifa tepaga chiqsa >= 3px): menyu darhol sakin chiqib keladi
        if (touchDelta >= 3) {
          mobileScrollTrackerRef.current.downAccum = 0;
          commitNavHidden(false);
        } else if (touchDelta <= -6) {
          // Barmoq tepaga surilsa (sahifa pastga tushsa): menyu sekin pastga yashirina boshlaydi
          const y = getDocScrollY();
          if (y > 20) {
            commitNavHidden(true);
          }
        }
      });
    };

    const handleTouchEnd = () => {
      mobileScrollTrackerRef.current.lastTouchY = null;
    };

    const handleResize = () => {
      if (!isMobile()) {
        setIsMobileBottomNavHidden(false);
        setIsMobileHeaderCompact(false);
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true, capture: true });
    window.addEventListener("touchstart", handleTouchStart, { passive: true });
    window.addEventListener("touchmove", handleTouchMove, { passive: true });
    window.addEventListener("touchend", handleTouchEnd, { passive: true });
    window.addEventListener("resize", handleResize, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll, { capture: true });
      window.removeEventListener("touchstart", handleTouchStart);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("touchend", handleTouchEnd);
      window.removeEventListener("resize", handleResize);
    };
  }, [
    activeTab,
    detailStation,
    pendingInspectionModalStation,
    showAddStation,
    showSettingsModal,
    showServicesModal,
    showLogoutConfirm,
    showCompleteUserProfileModal,
    showLocationRegisterModal,
    showEditLocationHeroModal,
  ]);

  // Mobil ko'rinishda boshqa kartochkalarning (bannerlar, servislar, qo'llanma) silliq chiqish animatsiyasi
  useEffect(() => {
    if (typeof window === "undefined" || showSplash) return;

    const CARD_SELECTOR =
      ".mobile-map-find-banner, .mobile-ad-banner, .home-download-app-card, .service-card-item, .services-hero-banner, .services-partner-card, .guide-card-block";

    const container = document.querySelector(".app-main-content-view") || document;
    const cards = Array.from(container.querySelectorAll(CARD_SELECTOR));

    if (window.innerWidth > 768) {
      cards.forEach((el) => {
        el.classList.remove("mobile-scroll-card-pending", "mobile-scroll-card-enter");
        el.style.removeProperty("--mobile-card-delay");
      });
      return;
    }

    const viewportH = window.innerHeight || document.documentElement.clientHeight || 800;
    const pendingNodes = [];
    let visibleEnterIdx = 0;

    cards.forEach((el) => {
      if (el.dataset.scrollAnimDone === "1") {
        el.classList.remove("mobile-scroll-card-pending");
        return;
      }

      const rect = el.getBoundingClientRect();
      if (rect.top < viewportH + 16) {
        const delayMs = Math.min(visibleEnterIdx, 5) * 40;
        visibleEnterIdx += 1;
        el.style.setProperty("--mobile-card-delay", `${delayMs}ms`);
        el.classList.remove("mobile-scroll-card-pending");
        el.classList.add("mobile-scroll-card-enter");
        el.dataset.scrollAnimDone = "1";
      } else {
        el.style.setProperty("--mobile-card-delay", "0ms");
        el.classList.remove("mobile-scroll-card-enter");
        el.classList.add("mobile-scroll-card-pending");
        pendingNodes.push(el);
      }
    });

    if (pendingNodes.length === 0) return;

    let remainingPending = pendingNodes.length;
    let safetyRafId = null;
    let observer = null;

    const cleanupListeners = () => {
      observer?.disconnect();
      if (safetyRafId !== null) {
        window.cancelAnimationFrame(safetyRafId);
        safetyRafId = null;
      }
      window.removeEventListener("scroll", handleSafetyReveal);
    };

    const revealElement = (el) => {
      if (!el || el.dataset.scrollAnimDone === "1") return;
      el.classList.remove("mobile-scroll-card-pending");
      el.classList.add("mobile-scroll-card-enter");
      el.dataset.scrollAnimDone = "1";
      remainingPending -= 1;
      observer?.unobserve(el);
      if (remainingPending <= 0) {
        cleanupListeners();
      }
    };

    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting || entry.boundingClientRect.top < (window.innerHeight || 800) + 32) {
              revealElement(entry.target);
            }
          });
        },
        {
          threshold: 0.04,
          rootMargin: "0px 0px 32px 0px",
        }
      );
      pendingNodes.forEach((el) => observer.observe(el));
    } else {
      pendingNodes.forEach(revealElement);
    }

    function handleSafetyReveal() {
      if (remainingPending <= 0 || safetyRafId !== null) return;
      safetyRafId = window.requestAnimationFrame(() => {
        safetyRafId = null;
        const vh = window.innerHeight || 800;
        for (let i = 0; i < pendingNodes.length; i++) {
          const el = pendingNodes[i];
          if (el.dataset.scrollAnimDone === "1") continue;
          const r = el.getBoundingClientRect();
          if (r.top < vh + 32) {
            revealElement(el);
          }
        }
      });
    }

    if (remainingPending > 0) {
      window.addEventListener("scroll", handleSafetyReveal, { passive: true });
    }
    return cleanupListeners;
  }, [
    activeTab,
    displayedStations.length,
    fuelSubFilter,
    selectedBenzinGrade,
    fuelSortBy,
    searchQuery,
    visibleStationCount,
    showNotificationsPage,
    showProfileDetail,
    isStationsLoading,
    showSplash,
  ]);

  // Mobil "Asosiy" bo'limida stansiya kartochkalari uchun 60 FPS scroll fokus (depth/scale) animatsiyasi
  // Faqat telefon (<= 768px) ko'rinishida ishlaydi, kompyuter ko'rinishiga ta'sir qilmaydi
  useEffect(() => {
    if (typeof window === "undefined" || showSplash) return;

    const clearFocusStyles = () => {
      const allCards = document.querySelectorAll(".dark-theme-home .station-list .custom-station-card");
      allCards.forEach((el) => {
        el.style.removeProperty("--focus-scale");
        el.style.removeProperty("--focus-opacity");
        el.classList.remove("is-scroll-focused");
      });
    };

    const prefersReducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (window.innerWidth > 768 || activeTab !== "home" || prefersReducedMotion) {
      clearFocusStyles();
      return;
    }

    let rafId = null;
    const focusCache = new WeakMap();
    const updateStationCardFocus = () => {
      rafId = null;
      if (window.innerWidth > 768) {
        clearFocusStyles();
        return;
      }

      const stationListEl = document.querySelector(".dark-theme-home .station-list");
      if (!stationListEl) return;
      const cards = Array.from(
        stationListEl.querySelectorAll(".custom-station-card:not(.station-card-skeleton)")
      );
      if (cards.length === 0) return;

      if (cards.length === 1) {
        const prevSingle = focusCache.get(cards[0]);
        if (!prevSingle || prevSingle.scale !== "1" || prevSingle.opacity !== "1" || !prevSingle.focused) {
          cards[0].style.setProperty("--focus-scale", "1");
          cards[0].style.setProperty("--focus-opacity", "1");
          cards[0].classList.add("is-scroll-focused");
          focusCache.set(cards[0], { scale: "1", opacity: "1", focused: true });
        }
        return;
      }

      const viewportH = window.innerHeight || document.documentElement.clientHeight || 800;
      const listRect = stationListEl.getBoundingClientRect();
      const visibleTop = Math.max(54, listRect.top);
      const visibleBottom = Math.max(visibleTop + 220, viewportH - 36);
      const focusCenterY = Math.max(
        viewportH * 0.46,
        visibleTop + (visibleBottom - visibleTop) * 0.45
      );
      const spread = Math.max(340, viewportH * 0.55);

      let closestCard = null;
      let closestDist = Infinity;
      const metrics = [];

      // 1-bosqich: barcha o'lchamlarni o'qish (layout thrashing bo'lmasligi uchun)
      for (let i = 0; i < cards.length; i++) {
        const el = cards[i];
        const rect = el.getBoundingClientRect();
        // Ekrandan uzoqdagi kartalar uchun hisobni soddalashtirish
        if (rect.bottom < -spread || rect.top > viewportH + spread) {
          metrics.push({ el, scale: 0.948, opacity: 0.82, focusFactor: 0 });
          continue;
        }
        const cardCenterY = rect.top + rect.height / 2;
        const dist = Math.abs(cardCenterY - focusCenterY);
        const ratio = Math.min(1, dist / spread);
        const focusFactor = Math.cos((ratio * Math.PI) / 2);

        const scale = 0.948 + focusFactor * (1.06 - 0.948);
        const opacity = 0.82 + focusFactor * (1.0 - 0.82);

        metrics.push({ el, scale, opacity, focusFactor });
        if (dist < closestDist) {
          closestDist = dist;
          closestCard = el;
        }
      }

      // 2-bosqich: faqat qiymati o'zgargan kartalarga GPU custom property yozish
      for (let i = 0; i < metrics.length; i++) {
        const { el, scale, opacity, focusFactor } = metrics[i];
        const scaleStr = scale.toFixed(4);
        const opacityStr = opacity.toFixed(3);
        const shouldFocus = el === closestCard && focusFactor >= 0.52;
        const prev = focusCache.get(el);

        if (!prev || prev.scale !== scaleStr) {
          el.style.setProperty("--focus-scale", scaleStr);
        }
        if (!prev || prev.opacity !== opacityStr) {
          el.style.setProperty("--focus-opacity", opacityStr);
        }
        if (!prev || prev.focused !== shouldFocus) {
          if (shouldFocus) {
            el.classList.add("is-scroll-focused");
          } else {
            el.classList.remove("is-scroll-focused");
          }
        }
        if (!prev || prev.scale !== scaleStr || prev.opacity !== opacityStr || prev.focused !== shouldFocus) {
          focusCache.set(el, { scale: scaleStr, opacity: opacityStr, focused: shouldFocus });
        }
      }
    };

    const scheduleFocusUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateStationCardFocus);
    };

    scheduleFocusUpdate();
    const postSearchTimer =
      searchQuery && searchQuery.trim()
        ? setTimeout(scheduleFocusUpdate, 360)
        : null;
    window.addEventListener("scroll", scheduleFocusUpdate, { passive: true, capture: true });
    window.addEventListener("resize", scheduleFocusUpdate, { passive: true });
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      if (postSearchTimer !== null) {
        clearTimeout(postSearchTimer);
      }
      window.removeEventListener("scroll", scheduleFocusUpdate, { capture: true });
      window.removeEventListener("resize", scheduleFocusUpdate);
    };
  }, [
    activeTab,
    displayedStations.length,
    fuelSubFilter,
    selectedBenzinGrade,
    fuelSortBy,
    searchQuery,
    visibleStationCount,
    isStationsLoading,
    isGpsActive,
    isLocating,
    isGpsDismissed,
    showSplash,
  ]);

  if (navigationTarget) {
    return (
      <Suspense fallback={<SectionLoadingFallback />}>
        <NavigationMode
          targetStation={navigationTarget}
          userCoords={userCoords}
          onClose={() => setNavigationTarget(null)}
        />
      </Suspense>
    );
  }

  const tabAnimClass =
    tabTransitionDirection === "next"
      ? "tab-slide-in-next"
      : tabTransitionDirection === "prev"
      ? "tab-slide-in-prev"
      : "";

  return (
    <div
      className={`app-container ${isThemeLight ? "is-light" : ""}`}
      style={{
        '--bg-color': appTheme?.bg || '#0e0e10',
        '--panel-bg': appTheme?.panel || '#1a1a1c',
        '--card-bg': appTheme?.card || '#222225',
        '--border-color': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
        '--text-main': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
        '--text-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
        '--accent-blue': appTheme?.accent || '#38bdf8',
        backgroundColor: appTheme?.bg || '#0e0e10',
        color: appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
      }}
    >
      {showSplash && <SplashScreen onComplete={handleSplashComplete} />}

      {/* JONLI SMS-USLUBIDAGI BILDIRISHNOMA (Super Admin Tasdiqlaganda yoki Rad etganda Tushadi) */}
      {liveApprovedToast && (() => {
        const isRejectedToast = liveApprovedToast.type === 'station_rejected' || 
          (liveApprovedToast.badge && liveApprovedToast.badge.toLowerCase().includes('rad')) ||
          (liveApprovedToast.title && liveApprovedToast.title.toLowerCase().includes('rad'));
        const toastColor = isRejectedToast ? "#ef4444" : "#10b981";
        const toastBg = isRejectedToast ? "rgba(239, 68, 68, 0.15)" : "rgba(16, 185, 129, 0.15)";
        const toastBorder = isRejectedToast ? "rgba(239, 68, 68, 0.4)" : "rgba(16, 185, 129, 0.4)";
        const badgeLabel = isRejectedToast ? "RAD ETILDI" : "TASDIQLANDI";

        return (
          <div
            className="live-sms-approved-toast"
            onClick={() => {
              setLiveApprovedToast(null);
              handleOpenNotifications();
            }}
            style={{
              position: "fixed",
              top: "16px",
              left: "50%",
              transform: "translateX(-50%)",
              width: "calc(100% - 32px)",
              maxWidth: "460px",
              backgroundColor: isThemeLight ? "rgba(255, 255, 255, 0.98)" : "rgba(15, 23, 42, 0.98)",
              color: isThemeLight ? "#0f172a" : "#ffffff",
              borderRadius: "16px",
              padding: "14px 16px",
              display: "flex",
              alignItems: "flex-start",
              gap: "12px",
              boxShadow: `0 10px 30px rgba(0, 0, 0, 0.35), 0 0 0 1px ${toastBorder}`,
              border: `1px solid ${toastBorder}`,
              zIndex: 999999,
              cursor: "pointer",
              animation: "slideDown 0.35s ease-out",
            }}
          >
            <div style={{
              width: "38px",
              height: "38px",
              borderRadius: "12px",
              backgroundColor: toastBg,
              border: `1px solid ${toastBorder}`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}>
              {isRejectedToast ? (
                <XCircle size={22} color="#ef4444" />
              ) : (
                <CheckCircle2 size={22} color="#10b981" />
              )}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "2px" }}>
                <span style={{ fontSize: "0.72rem", fontWeight: 700, color: toastColor, textTransform: "uppercase", letterSpacing: "0.5px" }}>
                  AX-Map • {badgeLabel}
                </span>
                <span style={{ fontSize: "0.68rem", color: "var(--theme-muted, #94a3b8)" }}>
                  Hozir
                </span>
              </div>
              <h5 style={{ margin: "0 0 3px", fontSize: "0.92rem", fontWeight: 700, color: isThemeLight ? "#0f172a" : "#f1f5f9" }}>
                {liveApprovedToast.title || (isRejectedToast ? "Joylashuv rad etildi" : "Joylashuv tasdiqlandi!")}
              </h5>
              <p style={{ margin: 0, fontSize: "0.78rem", color: isThemeLight ? "#475569" : "#cbd5e1", lineHeight: 1.4, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                {liveApprovedToast.message}
              </p>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setLiveApprovedToast(null);
              }}
              style={{
                background: "transparent",
                border: "none",
                color: "var(--theme-muted, #94a3b8)",
                cursor: "pointer",
                padding: "4px",
                margin: "-4px -4px 0 0",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
              title="Yopish"
            >
              <X size={16} />
            </button>
          </div>
        );
      })()}

      {/* Ambient background light */}
      <div className="ambient-glow-top"></div>
      <div className="ambient-glow-bottom"></div>

      {/* NEW DARK HOME SPLIT LAYOUT */}

      {/* NEW GLOBAL DARK HEADER */}
      <header
        ref={headerRef}
        className={`top-header ${isMobileHeaderCompact ? "mobile-header-compact" : ""}${
          mobileSearchPhase !== "collapsed" ? " mobile-search-floating" : ""
        }${mobileSearchPhase === "opening-init" ? " mobile-search-instant" : ""}${
          mobileSearchPhase === "expanded" || mobileSearchPhase === "closing"
            ? " mobile-search-animating"
            : ""
        }${mobileSearchPhase === "expanded" ? " mobile-search-expanded" : ""}`}
      >
        <div
          className="logo header-logo-container"
          onClick={() => handleTabChange("home")}
          style={{ cursor: "pointer", display: "flex", alignItems: "center", gap: "1px", flexShrink: 0 }}
          title="AX-Map.uz"
        >
          <img
            src={axLogoImg}
            alt="AX"
            className="header-ax-img"
          />
          <h1 className="header-map-title">
            -Map<span style={{ color: "#38bdf8" }}>.uz</span>
          </h1>
        </div>

        {/* HEADER QIDIRUV (A-Maps.uz va Asosiy o'rtasidagi uzun qidiruv) */}
        <div ref={searchCenterRef} className="header-search-center">
          <div
            ref={searchBarRef}
            className="header-search-bar"
            style={mobileSearchStyle || undefined}
            onClick={(e) => {
              if (typeof window !== "undefined" && window.innerWidth <= 768) {
                openMobileSearch();
                const target = e.target;
                if (
                  target &&
                  !(target.closest && target.closest(".header-search-clear")) &&
                  searchInputRef.current &&
                  document.activeElement !== searchInputRef.current
                ) {
                  try {
                    searchInputRef.current.focus({ preventScroll: true });
                  } catch {
                    searchInputRef.current.focus();
                  }
                }
              }
            }}
          >
            <Search size={18} className="header-search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Manzil yoki zapravka qidiring..."
              value={searchQuery}
              onFocus={() => {
                if (typeof window !== "undefined" && window.innerWidth <= 768) {
                  openMobileSearch();
                }
              }}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (activeTab !== "home" && activeTab !== "map") {
                  setActiveTab("home");
                }
              }}
              className="header-search-input"
            />
            {(searchQuery || isMobileSearchOverlayVisible) && (
              <button
                type="button"
                className="header-search-clear"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (searchQuery) {
                    setSearchQuery("");
                    searchInputRef.current?.focus();
                  } else {
                    closeMobileSearch();
                  }
                }}
                title={searchQuery ? "Tozalash" : "Yopish"}
                aria-label={searchQuery ? "Tozalash" : "Yopish"}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>
        
        <button
          className="mobile-header-profile"
          onClick={() => {
            setShowProfileDetail(false);
            setShowNotificationsPage(false);
            setSelectedManageStationId(null);
            handleTabChange("my");
          }}
          style={{ background: 'none', border: 'none', padding: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', flexShrink: 0 }}
          title="Profil"
        >
          <User size={22} color={activeTab === "my" ? "#38bdf8" : "#d1d5db"} />
        </button>
        <nav className="desktop-nav" style={{ flexShrink: 0 }}>
          <button
            className={`desktop-nav-item ${activeTab === "home" ? "active" : ""}`}
            onClick={() => handleTabChange("home")}
          >
            <Home size={18} className="desktop-nav-icon" />
            <span>Asosiy</span>
          </button>
          <button
            className={`desktop-nav-item ${activeTab === "map" ? "active" : ""}`}
            onClick={() => handleTabChange("map")}
          >
            <MapIcon size={18} className="desktop-nav-icon" />
            <span>Xarita</span>
          </button>
          <button
            className={`desktop-nav-item ${activeTab === "services" ? "active" : ""}`}
            onClick={() => handleTabChange("services")}
          >
            <Menu size={18} className="desktop-nav-icon" />
            <span>Xizmatlar</span>
          </button>
          <button
            className={`desktop-nav-item ${activeTab === "my" ? "active" : ""}`}
            onClick={() => handleTabChange("my")}
          >
            <User size={18} className="desktop-nav-icon" />
            <span>Profil</span>
          </button>
          <button
            className={`desktop-nav-item ${activeTab === "settings" ? "active" : ""}`}
            onClick={() => handleTabChange("settings")}
          >
            <Settings size={18} className="desktop-nav-icon" />
            <span>Sozlamalar</span>
          </button>
          <button
            className={`desktop-nav-item ${activeTab === "guide" ? "active" : ""}`}
            onClick={() => handleTabChange("guide")}
            title="Qo'llanma"
          >
            <HelpCircle size={18} className="desktop-nav-icon" />
            <span>Qo'llanma</span>
          </button>
        </nav>
      </header>

      {/* Global persistent GPS alert banner when GPS is off/disabled/denied and not dismissed */}
      {!isGpsActive && !isLocating && !isGpsDismissed && (
        <div
          className="global-gps-alert-strip"
          style={{
            background: "linear-gradient(90deg, #b45309 0%, #d97706 100%)",
            color: "#ffffff",
            padding: "9px 16px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: "0.86rem",
            fontWeight: "600",
            boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
            zIndex: 1000,
            position: "relative",
          }}
        >
          <div
            onClick={() => requestLocation({ force: true })}
            style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer", flex: 1 }}
          >
            <MapPinOff size={18} />
            <span>Geolokatsiya o'chiq — eng yaqin zapravkalarni aniq ko'rish uchun yoqing</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              onClick={() => requestLocation({ force: true })}
              style={{
                background: "#ffffff",
                color: "#b45309",
                border: "none",
                borderRadius: "999px",
                padding: "4px 14px",
                fontSize: "0.82rem",
                fontWeight: "700",
                cursor: "pointer",
                whiteSpace: "nowrap",
                marginLeft: "8px",
              }}
            >
              Yoqish
            </button>
            <button
              type="button"
              onClick={handleUseDefaultLocation}
              title="Yopish (Standart xarita bo'yicha ko'rish)"
              style={{
                background: "rgba(0,0,0,0.2)",
                color: "#ffffff",
                border: "none",
                borderRadius: "50%",
                width: "26px",
                height: "26px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                padding: 0,
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      {/* ASOSIY BO'LIMLAR HUDUDI */}
      <div className="app-main-content-view">
          {activeTab === "home" && (
        <div
          className={`dark-theme-home ${isThemeLight ? "is-light" : ""} ${tabAnimClass}`}
          style={{
            '--bg-color': appTheme?.bg || '#0e0e10',
            '--panel-bg': appTheme?.panel || '#1a1a1c',
            '--card-bg': appTheme?.card || '#222225',
            '--border-color': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
            '--text-main': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
            '--text-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
            '--accent-blue': appTheme?.accent || '#38bdf8',
            backgroundColor: appTheme?.bg || '#0e0e10',
            color: appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
          }}
        >
          <div className="app-content">
            {/* LEFT PANEL */}
            <div className="left-panel">
              <div className="fuel-filter-grid">
                <button
                  className={`fuel-btn ${fuelSubFilter === "metan" ? "active" : ""}`}
                  onClick={() => { setFuelSubFilter(fuelSubFilter === "metan" ? "all" : "metan"); setActiveCategory("fuel"); }}
                >
                  <Fuel className="fuel-icon" size={24} /> <span>Metan Gaz</span>
                </button>
                <button
                  className={`fuel-btn ${fuelSubFilter === "benzin" ? "active" : ""}`}
                  onClick={() => {
                    const next = fuelSubFilter === "benzin" ? "all" : "benzin";
                    setFuelSubFilter(next);
                    if (next === "all") setSelectedBenzinGrade("all");
                    setActiveCategory("fuel");
                  }}
                >
                  <Fuel className="fuel-icon" size={24} /> <span>Benzin</span>
                </button>
                <button
                  className={`fuel-btn ${fuelSubFilter === "propan" ? "active" : ""}`}
                  onClick={() => {
                    setFuelSubFilter(fuelSubFilter === "propan" ? "all" : "propan");
                    setSelectedBenzinGrade("all");
                    setActiveCategory("fuel");
                  }}
                >
                  <Fuel className="fuel-icon" size={24} /> <span>Propan</span>
                </button>
                <button
                  className={`fuel-btn ${fuelSubFilter === "elektr" ? "active" : ""}`}
                  onClick={() => {
                    setFuelSubFilter(fuelSubFilter === "elektr" ? "all" : "elektr");
                    setSelectedBenzinGrade("all");
                    setActiveCategory("fuel");
                  }}
                >
                  <Plug className="fuel-icon" size={24} /> <span>Elektr Zaryadlash</span>
                </button>
              </div>

              {/* Benzin markalari (A-92, A-90, A-95) va narxlari - Agar benzin tanlansa yoki qidirilsa */}
              {(fuelSubFilter === "benzin" || (searchQuery && searchQuery.toLowerCase().includes("benzin")) || selectedBenzinGrade !== "all") && (
                <div className={`benzin-subbar-container ${isThemeLight ? "is-light" : ""}`}>
                  <div className="benzin-subbar-header">
                    <span className="benzin-subbar-title">Benzin turlari va eng yaxshi narxlar:</span>
                  </div>
                  <div className="benzin-subbar-pills">
                    <button
                      type="button"
                      className={`benzin-subpill ${selectedBenzinGrade === "all" ? "active" : ""}`}
                      onClick={() => setSelectedBenzinGrade("all")}
                    >
                      <span className="benzin-subpill-name">Barchasi</span>
                    </button>
                    {benzinGradesSummary.map((grade) => (
                      <button
                        key={grade.id}
                        type="button"
                        className={`benzin-subpill ${selectedBenzinGrade === grade.id ? "active" : ""}`}
                        onClick={() => setSelectedBenzinGrade(selectedBenzinGrade === grade.id ? "all" : grade.id)}
                      >
                        <span className="benzin-subpill-name">{grade.label}</span>
                        <span className="benzin-subpill-price">{grade.formattedPrice}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className={`custom-sort-row ${isThemeLight ? "is-light" : ""}`}>
                <button
                  className={`custom-sort-btn ${fuelSortBy === "nearest" ? "active" : ""}`}
                  onClick={() => setFuelSortBy("nearest")}
                >
                  Eng Yaqin
                </button>
                <button
                  className={`custom-sort-btn ${fuelSortBy === "nearest_best" ? "active" : ""}`}
                  onClick={() => setFuelSortBy("nearest_best")}
                >
                  Eng Sifatli
                </button>
                <button
                  className={`custom-sort-btn ${fuelSortBy === "cheapest" ? "active" : ""}`}
                  onClick={() => setFuelSortBy("cheapest")}
                >
                  Eng Arzon
                </button>
              </div>

              <div className="station-list">
                {/* TELEFONDA HAR QANDAY HOLATDA DOIM TURADIGAN HARITA RASMI */}
                <div
                  className={`mobile-map-find-banner${isSearchActive ? " is-search-hidden" : ""}`}
                  onClick={() => {
                    if (!isSearchActive) {
                      handleTabChange("map");
                    }
                  }}
                  role="button"
                  tabIndex={isSearchActive ? -1 : 0}
                  aria-hidden={isSearchActive ? "true" : undefined}
                  title="Xaritadan topish"
                >
                  <picture>
                    <source media="(min-width: 769px)" srcSet="/map-preview-desktop.webp" type="image/webp" />
                    <source media="(min-width: 769px)" srcSet="/map-preview-desktop.png" />
                    <source srcSet="/map-preview.webp" type="image/webp" />
                    <img
                      src="/map-preview.webp"
                      alt="Xaritadan topish"
                      className="mobile-map-banner-img"
                      loading="lazy"
                      decoding="async"
                    />
                  </picture>
                  <div className="mobile-map-banner-overlay">
                    <div className="mobile-map-banner-badge">
                      <MapIcon size={18} className="mobile-map-badge-icon" />
                      <span>Xaritadan topish</span>
                    </div>
                  </div>
                </div>

                {isStationsLoading && stations.length === 0 ? (
                  <div className="location-searching-wrapper">
                    <div className="location-detecting-card">
                      <div className="location-detecting-top">
                        <div className="location-detecting-radar">
                          <div className="location-radar-ping-ring"></div>
                          <div className="location-radar-icon-box">
                            <Navigation size={22} className="location-radar-arrow-icon" />
                          </div>
                        </div>
                        <div className="location-detecting-meta">
                          <div className="location-detecting-badge-row">
                            <span className="location-detecting-badge">
                              <span className="location-detecting-dot" />
                              <span>Manzillar yuklanmoqda</span>
                            </span>
                          </div>
                          <h4 className="location-detecting-heading">Eng so'nggi ma'lumotlar yuklanmoqda...</h4>
                        </div>
                      </div>

                      <p className="location-detecting-sub">
                        Serverdan tasdiqlangan shahobchalar va jonli yoqilg'i narxlari olinmoqda...
                      </p>

                      <div className="location-progress-bar-bg">
                        <div
                          className="location-progress-bar-fill"
                          style={{ width: `70%` }}
                        />
                      </div>
                    </div>

                    {Array.from({ length: 3 }).map((_, idx) => (
                      <StationCardSkeleton key={`skeleton-${idx}`} />
                    ))}
                  </div>
                ) : (
                  <>
                    {/* GPS aniqlanayotgan paytda manzillar ko'rinib turadi, tepada esa ixcham eslatma chiqadi */}
                    {isLocating && stations.length > 0 && !isGpsDismissed && (
                      <div className="location-detecting-card mb-3" style={{ padding: '12px 16px', marginBottom: '14px' }}>
                        <div className="location-detecting-top">
                          <div className="location-detecting-radar" style={{ width: '36px', height: '36px' }}>
                            <div className="location-radar-ping-ring"></div>
                            <div className="location-radar-icon-box" style={{ width: '36px', height: '36px' }}>
                              <Navigation size={18} className="location-radar-arrow-icon" />
                            </div>
                          </div>
                          <div className="location-detecting-meta">
                            <div className="location-detecting-badge-row">
                              <span className="location-detecting-badge">
                                <span className="location-detecting-dot" />
                                <span>GPS Aniqlanmoqda</span>
                              </span>
                              <span className="location-accuracy-badge">{locationAccuracyPercent}%</span>
                            </div>
                            <h4 className="location-detecting-heading" style={{ fontSize: '0.85rem' }}>Aniq masofani hisoblash uchun joylashuv olinmoqda...</h4>
                          </div>
                        </div>
                        <div className="location-progress-bar-bg" style={{ marginTop: '8px' }}>
                          <div
                            className="location-progress-bar-fill"
                            style={{ width: `${locationAccuracyPercent}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {!isLocating && !isGpsActive && !isGpsDismissed && (
                      <div className="location-denied-card" style={{ marginBottom: "16px" }}>
                        <div className="location-denied-icon-wrap">
                          <MapPinOff size={28} />
                        </div>
                        <div className="location-denied-content">
                          <h4 className="location-denied-title">
                            {locationStatus === "denied"
                              ? "Joylashuvga ruxsat berilmadi"
                              : locationStatus === "disabled"
                              ? "Qurilmangizda geolokatsiya (GPS) o'chiq"
                              : locationStatus === "unsupported"
                              ? "Geolokatsiya qo'llab-quvvatlanmaydi"
                              : "Geolokatsiyani (GPS) yoqing"}
                          </h4>
                          <p className="location-denied-desc">
                            {locationStatus === "disabled"
                              ? "Telefoningiz sozlamalarida yoki yuqori panelida geolokatsiyani (GPS) yoqing va yaqin atrofdagi shahobchalarni aniq masofa bilan ko'rish uchun quyidagi tugmani bosing."
                              : "Shahobchalargacha bo'lgan masofani aniq hisoblash va eng yaqinlarini birinchi ko'rish uchun geolokatsiyani (GPS) yoqing."}
                          </p>
                          <div className="location-denied-actions">
                            <button
                              type="button"
                              className="location-retry-btn"
                              onClick={() => requestLocation({ force: true })}
                            >
                              <LocateFixed size={16} />
                              <span>Geolokatsiyani yoqish</span>
                            </button>
                            <button
                              type="button"
                              className="location-fallback-btn"
                              onClick={handleUseDefaultLocation}
                            >
                              <span>Standart xarita bo'yicha ko'rish</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                    <div
                      className={`station-search-results-wrap${isSearchActive ? " is-search-results-active" : ""}${isMobileSearchEntering ? " is-mobile-search-entering" : ""}`}
                    >
                      {displayedStations.map((station) => (
                        <StationCard
                          key={station.id}
                          station={station}
                          userDistance={station.calculatedDistance}
                          isFavorite={favorites.includes(station.id)}
                          onToggleFavorite={handleToggleFavorite}
                          onSelectStation={handleSelectStation}
                          onNavigate={handleNavigate}
                        />
                      ))}

                      {displayedStations.length === 0 && !isStationsLoading && (
                        <div className="empty-stations-notice" style={{ textAlign: "center", padding: "40px 16px", color: "var(--text-muted, #94a3b8)" }}>
                          <MapPinOff size={44} style={{ margin: "0 auto 12px", opacity: 0.6 }} />
                          <h4 style={{ fontSize: "1rem", fontWeight: 600, margin: "0 0 6px", color: "var(--text-main, #f8fafc)" }}>
                            Hech qanday shahobcha topilmadi
                          </h4>
                          <p style={{ fontSize: "0.82rem", maxWidth: "320px", margin: "0 auto" }}>
                            Tanlangan parametrlar bo'yicha tasdiqlangan shahobchalar mavjud emas.
                          </p>
                        </div>
                      )}
                    </div>

                    {filteredStations.length > visibleStationCount && (
                      <div className="load-more-stations-container">
                        <button
                          type="button"
                          className="load-more-stations-btn"
                          onClick={() => setVisibleStationCount((prev) => prev + 5)}
                        >
                          <span>Yana</span>
                          <ChevronDown size={18} />
                        </button>
                      </div>
                    )}

                    {/* HAR DOYIM KO'RINIB TURADIGAN "AX-MAP ILOVASINI YUKLAB OLISH" BO'LIMI (FAQAT VEB-SAYTDA) */}
                    {!isInstalledApp && (
                      <div 
                        className="home-download-app-card"
                        onClick={() => handleTabChange("apps")}
                        role="button"
                        tabIndex={0}
                        title="AX-Map mobil ilovasini yuklab olish"
                      >
                        <div className="home-download-card-content">
                          <img
                            src="/ax-app-icon-3d.jpg?v=20261129"
                            alt="AX-Map Ilova"
                            className="home-download-card-icon"
                            loading="lazy"
                            decoding="async"
                          />
                          <div className="home-download-card-info">
                            <span className="home-download-card-title">Rasmiy mobil ilova</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="home-download-card-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleTabChange("apps");
                          }}
                        >
                          <Download size={14} />
                          <span>Yuklab olish</span>
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* RIGHT PANEL MAP & BOTTOM 70PX AD */}
            <div className="right-panel-map">
              <div className="home-map-container">
                <Suspense fallback={<DesktopHomeMapLoadingFallback />}>
                  <MapView
                    stations={combinedUniqueStations}
                    activeFuelFilter={fuelSubFilter}
                    onFuelFilterChange={(newFilter) => {
                      setFuelSubFilter(newFilter);
                      setActiveCategory(newFilter === "all" ? "all" : "fuel");
                      if (newFilter !== "benzin") setSelectedBenzinGrade("all");
                    }}
                    selectedBenzinGrade={selectedBenzinGrade}
                    onSelectBenzinGrade={setSelectedBenzinGrade}
                    onSelectStation={handleSelectStation}
                    onNavigate={handleNavigate}
                    searchQuery={searchQuery}
                    showSidebar={false}
                    userCoords={userCoords}
                    isGpsActive={isGpsActive}
                    ads={activeAds}
                    onOpenAdvertising={() => handleTabChange("advertising")}
                  />
                </Suspense>
              </div>

              {/* ASOSIY BO'LIMDA XARITA TAGIDAGI KATTA (~300PX) REKLAMA JOYI */}
              <div className="home-desktop-ad-bar" role="region" aria-label="Reklama">
                {homeMapBottomAd ? (
                  <div
                    className="home-desktop-ad-content active-ad"
                    onClick={() => handleOpenAdLink(homeMapBottomAd)}
                    role="button"
                    tabIndex={0}
                  >
                    {(homeMapBottomAd.video_url || homeMapBottomAd.media_url) ? (() => {
                      const bottomAdMediaUrl = resolveMediaUrl(homeMapBottomAd.video_url || homeMapBottomAd.media_url);
                      const lowerBottom = bottomAdMediaUrl.toLowerCase();
                      const isBottomVideo =
                        lowerBottom.includes(".mp4") ||
                        lowerBottom.includes(".webm") ||
                        lowerBottom.includes(".ogg") ||
                        lowerBottom.startsWith("data:video");
                      return (
                      <div className="home-desktop-ad-media-full">
                        {isBottomVideo ? (
                          <video
                            src={bottomAdMediaUrl}
                            autoPlay
                            loop
                            muted
                            playsInline
                            className="home-desktop-ad-cover-img"
                          />
                        ) : (
                          <img
                            src={bottomAdMediaUrl}
                            alt={homeMapBottomAd.title || 'Reklama'}
                            className="home-desktop-ad-cover-img"
                          />
                        )}
                        <div className="home-desktop-ad-media-overlay" />
                        <div className="home-desktop-ad-media-content">
                          <h4 className="home-desktop-ad-media-title">{homeMapBottomAd.title}</h4>
                          {homeMapBottomAd.description && (
                            <p className="home-desktop-ad-media-desc">{homeMapBottomAd.description}</p>
                          )}
                          <button
                            type="button"
                            className="home-desktop-ad-btn-large"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenAdLink(homeMapBottomAd);
                            }}
                          >
                            <span>Batafsil ma'lumot</span>
                            <ExternalLink size={15} />
                          </button>
                        </div>
                      </div>
                      );
                    })() : (
                      <div className="home-desktop-ad-center-box">
                        <h4 className="home-desktop-ad-title-large">{homeMapBottomAd.title}</h4>
                        {homeMapBottomAd.description && (
                          <p className="home-desktop-ad-desc-large">{homeMapBottomAd.description}</p>
                        )}
                        <button
                          type="button"
                          className="home-desktop-ad-btn-large"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenAdLink(homeMapBottomAd);
                          }}
                        >
                          <span>Batafsil ko'rish</span>
                          <ExternalLink size={15} />
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    className="home-desktop-ad-content placeholder-300"
                    onClick={() => handleTabChange("advertising")}
                    role="button"
                    tabIndex={0}
                    title="Reklama haqida batafsil ma'lumot"
                  >
                    <div className="home-desktop-ad-center-box">
                      <div className="home-desktop-ad-icon-ring-large">
                        <Megaphone size={34} color="#38bdf8" />
                      </div>
                      <h3 className="home-desktop-ad-title-large">Reklama joylash</h3>
                      <p className="home-desktop-ad-desc-large">
                        Ushbu katta maydonda biznesingiz yoki xizmatingiz reklamasini joylashtiring. Millionlab mijozlar e'tiborini jalb qiling!
                      </p>
                      <button
                        type="button"
                        className="home-desktop-ad-btn-large"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleTabChange("advertising");
                        }}
                      >
                        <span>Batafsil</span>
                        <ChevronRight size={18} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === "my" && (
        <main className={`content-area pb-20 profile-content-area ${tabAnimClass}`}>
          {/* MY (PROFILE) */}
          {activeTab === "my" && !user && (
            <div
              className={`auth-three-col-layout profile-three-col-layout ${isThemeLight ? "is-light" : ""}`}
              style={{
                '--theme-accent': appTheme?.accent || '#38bdf8',
                '--theme-bg': appTheme?.bg || '#0e0e10',
                '--theme-card': appTheme?.card || '#1c1c1e',
                '--theme-border': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
                '--theme-panel': appTheme?.panel || '#161618',
                '--theme-text': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
                '--theme-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
                minHeight: "100vh",
                backgroundColor: appTheme?.bg || "var(--bg-primary, #0b0f19)",
                color: appTheme?.text || (isThemeLight ? "#0f172a" : "#ffffff"),
              }}
            >
              {/* CHAP TOMON REKLAMA (Faqat kompyuter holatida) */}
              <DesktopSideBanner ads={leftAds} ad={leftAd} side="left" customClass="auth-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />

              {/* O'RTA ASOSIY RO'YXATDAN O'TISH / KIRISH QISMI */}
              <div className="auth-center-col profile-center-main-col">
                <AuthScreen 
                  key={authInitialMode}
                  onLoginSuccess={handleAuthSuccess} 
                  isLight={isThemeLight} 
                  initialMode={authInitialMode} 
                />
              </div>

              {/* O'NG TOMON REKLAMA (Faqat kompyuter holatida) */}
              <DesktopSideBanner ads={rightAds} ad={rightAd} side="right" customClass="auth-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />
            </div>
          )}
          {activeTab === "my" && user && (
            <div
              className={`profile-three-col-layout ${isThemeLight ? "is-light" : ""}`}
              style={{
                '--theme-accent': appTheme?.accent || '#38bdf8',
                '--theme-bg': appTheme?.bg || '#0e0e10',
                '--theme-card': appTheme?.card || '#1c1c1e',
                '--theme-border': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
                '--theme-panel': appTheme?.panel || '#161618',
                '--theme-text': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
                '--theme-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
              }}
            >
              {/* CHAP TOMON REKLAMA VIDEOSI (Left Side Video Ad Banner) */}
              <DesktopSideBanner ads={leftAds} ad={leftAd} side="left" onOpenAdvertising={() => handleTabChange("advertising")} />

              {/* O'RTA ASOSIY PROFIL BO'LIMI (Center Main Profile Section) */}
              <div className="profile-center-main-col">
                {selectedManageStationId && currentManageStation ? (
                  /* ========================================================
                     ALOHIDA BO'LIM: SHAHOBCHANI BOSHQARISH (Separate Station View)
                     ======================================================== */
                  <div className="station-manage-page-view">
                    {/* 1. ENG TEPADA: Strelka + Ortga, O'rtada Joylashuv nomi, O'ngda Kalakolchik */}
                    <div className="station-manage-top-header">
                      <button
                        className="station-manage-back-btn"
                        onClick={() => setSelectedManageStationId(null)}
                      >
                        <ArrowLeft size={18} />
                        <span>Ortga</span>
                      </button>

                      <h3 className="station-manage-header-name">
                        {currentManageStation.name}
                      </h3>

                      <div className="station-manage-top-actions">
                        <button
                          type="button"
                          className="station-manage-header-action-btn"
                          onClick={() => handleEditStation(currentManageStation)}
                          title="Shahobchani to'liq tahrirlash"
                        >
                          <Edit3 size={17} />
                        </button>
                        <button
                          type="button"
                          className="station-manage-bell-btn"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setShowStationBellModal(true);
                          }}
                          title="Eslatmalar"
                          aria-label="Eslatmalar"
                        >
                          <Bell size={19} />
                        </button>
                        <button
                          type="button"
                          className="station-manage-header-action-btn delete-action"
                          onClick={() => setStationToDelete(currentManageStation)}
                          title="Joylashuvni o'chirish"
                          aria-label="Joylashuvni o'chirish"
                        >
                          <Trash2 size={17} />
                        </button>
                      </div>
                    </div>

                    {/* Super Admin tasdiqlagani va jonli ma'lumotlarni kiritib turish haqidagi eslatma banner (faqat tasdiqlangandan keyin 1 marta) */}
                    {visibleApprovedBannerStationId === currentManageStation.id &&
                      (currentManageStation.isApproved === true || currentManageStation.is_approved === true || currentManageStation.status === 'approved') &&
                      currentManageStation.status !== 'pending' &&
                      currentManageStation.status !== 'rejected' && (
                        <div className="station-manage-approved-banner" style={{
                          background: "linear-gradient(135deg, rgba(16, 185, 129, 0.15) 0%, rgba(5, 150, 105, 0.22) 100%)",
                          border: "1px solid rgba(16, 185, 129, 0.4)",
                          borderRadius: "16px",
                          padding: "14px 16px",
                          marginBottom: "16px",
                          display: "flex",
                          alignItems: "flex-start",
                          gap: "12px",
                        }}>
                          <CheckCircle2 size={22} color="#10b981" style={{ flexShrink: 0, marginTop: "2px" }} />
                          <div>
                            <h5 style={{ margin: "0 0 4px", fontSize: "0.94rem", fontWeight: 700, color: "#10b981" }}>
                              Joylashuv tasdiqlandi!
                            </h5>
                            <p style={{ margin: 0, fontSize: "0.82rem", lineHeight: 1.45, color: isThemeLight ? "#334155" : "#e2e8f0" }}>
                              Sizdan gaz bosimini, yoqilg'i narxlarini va ochiq/yopiq holatlarini jonli kiritib turishingiz so'rab qolinadi.
                            </p>
                          </div>
                        </div>
                    )}

                    {/* 2. ALOHIDA TURGAN KARTOTCHKA: Manzil nomi, Yiqqan yulduzlari, Ochiq/Yopiq, Telefon */}
                    <div className="station-manage-main-card">
                      {/* Manzil nomi */}
                      <div className="manage-main-address-block">
                        <div className="manage-main-address-text">
                          <h4 className="manage-main-title">
                            {currentManageStation.name}
                          </h4>
                          <span className="manage-main-address">
                            {currentManageStation.address || "Manzil ko'rsatilmagan"}
                          </span>
                        </div>
                      </div>

                      {/* Tagida: Yiqqan yulduzlari */}
                      <div className="manage-main-stars-row">
                        <div className="stars-cluster">
                          {[1, 2, 3, 4, 5].map((i) => (
                            <Star
                              key={i}
                              size={16}
                              fill={
                                i <= Math.round(currentManageStation.rating || 5)
                                  ? "#f59e0b"
                                  : "none"
                              }
                              color={
                                i <= Math.round(currentManageStation.rating || 5)
                                  ? "#f59e0b"
                                  : "#94a3b8"
                              }
                            />
                          ))}
                        </div>
                        <strong className="manage-stars-num">
                          {Number(currentManageStation.rating || 5.0).toFixed(1)}
                        </strong>
                      </div>

                      {/* Tagida: Ochiq va Yopiq qilib qo'yish joyi */}
                      <div className="manage-status-control-box">
                        <div className="manage-status-toggle-row">
                          <span className="manage-status-label">Holati:</span>
                          <div className="status-toggle-group">
                            <button
                              className={`status-toggle-btn ${
                                currentManageStation.isOpen ? "active-open" : ""
                              }`}
                              onClick={(e) =>
                                handleSetStatus(e, currentManageStation.id, true)
                              }
                            >
                              Ochiq
                            </button>
                            <button
                              className={`status-toggle-btn ${
                                !currentManageStation.isOpen ? "active-closed" : ""
                              }`}
                              onClick={(e) =>
                                handleSetStatus(e, currentManageStation.id, false)
                              }
                            >
                              Yopiq
                            </button>
                          </div>
                        </div>

                        {!currentManageStation.isOpen && (
                          <div className="manage-reopen-time-badge">
                            <Clock size={13} />
                            <span>
                              {currentManageStation.reopenTime
                                ? `Qachon ochiladi: ${currentManageStation.reopenTime}`
                                : "Qachon ochilishi ko'rsatilmagan"}
                            </span>
                            <button
                              className="manage-reopen-edit-btn"
                              onClick={() => {
                                openReopenModal(
                                  currentManageStation.id,
                                  currentManageStation.reopenTime || ""
                                );
                              }}
                              title="Ochilish vaqtini o'zgartirish"
                            >
                              <Edit3 size={11} />
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Tagida: Manzilni o'zining telefon nomeri */}
                      <div className="manage-phone-row">
                        <div className="manage-phone-left">
                          <Phone size={15} className="text-emerald-400" />
                          <span className="manage-phone-val">
                            {currentManageStation.phone || "Telefon kiritilmagan"}
                          </span>
                        </div>
                        <button
                          className="manage-phone-edit-icon-btn"
                          onClick={() => {
                            setPendingPhoneStationId(currentManageStation.id);
                            setTempPhone(currentManageStation.phone || "");
                            setShowPhoneEditModal(true);
                          }}
                          title="Telefon raqamni o'zgartirish"
                          aria-label="Telefon raqamni o'zgartirish"
                        >
                          <Edit3 size={13} />
                        </button>
                      </div>
                    </div>

                    {/* 3. SAL PASTDA: YOQILG'I NARXLARI */}
                    {/* Sotadigan yoqilg'i 2 yoki undan ko'p bo'lsa har biri bitta pastda bo'lib tursin, orqa foni bir xil, orada bo'lim foni ko'rinadigan */}
                    <div className="station-manage-fuel-section">
                      <div className="manage-sec-header">
                        <h4>Yoqilg'i narxlari</h4>
                        <span className="manage-sec-sub">
                          Sotiladigan yoqilg'ilar ro'yxati
                        </span>
                      </div>

                      <div className="fuel-prices-vertical-stack">
                        {activeFuelsList.map((fuel) => {
                          const isBenzin = fuel.id === "benzin";
                          const currentPrice = currentManageStation.prices?.[fuel.id];
                          const isEditing = editingPriceKey === fuel.id;

                          if (isBenzin) {
                            return (
                              <div key="benzin" className="fuel-benzin-wrapper">
                                <div
                                  className="fuel-price-row-card fuel-benzin-main-card"
                                  onClick={() => setIsBenzinManageOpen((prev) => !prev)}
                                  role="button"
                                  tabIndex={0}
                                  title="Benzin markalari va narxlarini boshqarish uchun bosing"
                                >
                                  <div className="fuel-row-left">
                                    <div
                                      className="fuel-type-icon-halo"
                                      style={{
                                        backgroundColor: `${fuel.color}22`,
                                        color: fuel.color,
                                      }}
                                    >
                                      <fuel.icon size={16} />
                                    </div>
                                    <div className="fuel-row-title-block">
                                      <span className="fuel-row-name">{fuel.label}</span>
                                      <span className="fuel-row-unit">1 litr uchun</span>
                                    </div>
                                  </div>

                                  <div className="fuel-row-right">
                                    {/* Bitta umumiy narx o'rniga markalar ko'rinadi (A-92, A-90, A-95...) */}
                                    <div
                                      className="fuel-benzin-marks-pill"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setIsBenzinManageOpen((prev) => !prev);
                                      }}
                                      title="Markalar va narxlarni boshqarish"
                                    >
                                      <span className="fuel-benzin-marks-txt">
                                        {currentManageBenzinGrades.map((g) => g.label).join(", ") || "A-92, A-90, A-95"}
                                      </span>
                                      <ChevronDown
                                        size={14}
                                        className={`fuel-benzin-chevron ${isBenzinManageOpen ? "open" : ""}`}
                                      />
                                    </div>

                                    {/* O'chirish tugmasi */}
                                    <button
                                      type="button"
                                      className="fuel-row-delete-btn"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleDeleteFuel(currentManageStation.id, "benzin");
                                      }}
                                      title="Benzin yoqilg'i turini o'chirish"
                                      aria-label="Benzin yoqilg'i turini o'chirish"
                                    >
                                      <Trash2 size={16} />
                                    </button>
                                  </div>
                                </div>

                                {/* Benzin ichiga kirganda (ochilganda): A-92, A-90, A-95 va A-89 kabi markalarni tahrirlash/qo'shish */}
                                {isBenzinManageOpen && (
                                  <div className="manage-benzin-subpanel">
                                    <div className="manage-benzin-subpanel-header">
                                      <div className="manage-benzin-subpanel-title">
                                        <Fuel size={14} color="#f59e0b" />
                                        <span>Benzin markalari va narxlari</span>
                                      </div>
                                      <span className="manage-benzin-subpanel-hint">
                                        Narxni o'zgartirish uchun ustiga bosing yoki yangi marka qo'shing
                                      </span>
                                    </div>

                                    <div className="manage-benzin-grades-list">
                                      {currentManageBenzinGrades.map((grade) => {
                                        const isEditingGrade = editingPriceKey === grade.id;
                                        return (
                                          <div key={grade.id} className="manage-benzin-grade-row">
                                            <div className="manage-benzin-grade-label-wrap">
                                              <span className="manage-benzin-grade-badge">
                                                {grade.label}
                                              </span>
                                              <span className="manage-benzin-per-liter">1 litr uchun</span>
                                            </div>

                                            <div className="manage-benzin-grade-right">
                                              {isEditingGrade ? (
                                                <div className="fuel-price-inline-edit">
                                                  <input
                                                    type="number"
                                                    value={tempPriceVal}
                                                    onChange={(e) => setTempPriceVal(e.target.value)}
                                                    placeholder="Narx"
                                                    className="fuel-price-input"
                                                    autoFocus
                                                  />
                                                  <button
                                                    type="button"
                                                    className="manage-save-btn-small"
                                                    onClick={() => {
                                                      handleUpdatePrice(
                                                        currentManageStation.id,
                                                        grade.id,
                                                        tempPriceVal
                                                      );
                                                      setEditingPriceKey(null);
                                                    }}
                                                    title="Saqlash"
                                                  >
                                                    <Check size={14} />
                                                  </button>
                                                  <button
                                                    type="button"
                                                    className="manage-cancel-btn-small"
                                                    onClick={() => setEditingPriceKey(null)}
                                                    title="Bekor qilish"
                                                  >
                                                    <X size={14} />
                                                  </button>
                                                </div>
                                              ) : (
                                                <div
                                                  className="fuel-price-display-pill"
                                                  onClick={() => {
                                                    setEditingPriceKey(grade.id);
                                                    setTempPriceVal(grade.price || "");
                                                  }}
                                                  title="Narxni o'zgartirish uchun bosing"
                                                >
                                                  <strong className="fuel-price-val">
                                                    {grade.price
                                                      ? `${Number(grade.price).toLocaleString("ru-RU").replace(",", " ")} so'm`
                                                      : "Narx belgilanmagan"}
                                                  </strong>
                                                  <Edit3 size={12} className="fuel-price-edit-icon" />
                                                </div>
                                              )}

                                              {/* Markani o'chirish (masalan A-90 ni o'chirib o'rniga A-89 qo'shish) */}
                                              <button
                                                type="button"
                                                className="fuel-row-delete-btn-mini"
                                                onClick={() =>
                                                  handleDeleteBenzinGrade(
                                                    currentManageStation.id,
                                                    grade.id,
                                                    grade.label
                                                  )
                                                }
                                                title={`${grade.label} markasini o'chirish`}
                                              >
                                                <Trash2 size={13} />
                                              </button>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>

                                    {/* Yangi benzin markasi qo'shish (Masalan: A-89, A-80, A-91...) */}
                                    {showAddBenzinGrade ? (
                                      <div className="add-benzin-grade-form">
                                        <div className="add-benzin-form-title">
                                          Yangi benzin markasi qo'shish:
                                        </div>
                                        <div className="add-benzin-form-inputs">
                                          <input
                                            type="text"
                                            value={newBenzinGradeName}
                                            onChange={(e) => setNewBenzinGradeName(e.target.value)}
                                            placeholder="Marka (masalan: A-89, A-80, A-98)"
                                            className="add-benzin-name-input"
                                            autoFocus
                                          />
                                          <input
                                            type="number"
                                            value={newBenzinGradePrice}
                                            onChange={(e) => setNewBenzinGradePrice(e.target.value)}
                                            placeholder="Narxi (so'm)"
                                            className="add-benzin-price-input"
                                          />
                                        </div>
                                        <div className="add-benzin-form-actions">
                                          <button
                                            type="button"
                                            className="add-benzin-submit-btn"
                                            onClick={() => handleAddBenzinGrade(currentManageStation.id)}
                                          >
                                            <Check size={14} />
                                            <span>Qo'shish</span>
                                          </button>
                                          <button
                                            type="button"
                                            className="add-benzin-cancel-btn"
                                            onClick={() => {
                                              setShowAddBenzinGrade(false);
                                              setNewBenzinGradeName("");
                                              setNewBenzinGradePrice("");
                                            }}
                                          >
                                            <span>Bekor qilish</span>
                                          </button>
                                        </div>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        className="add-benzin-grade-btn"
                                        onClick={() => setShowAddBenzinGrade(true)}
                                      >
                                        <Plus size={14} />
                                        <span>Yangi benzin markasi qo'shish (masalan: A-89, A-80...)</span>
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          }

                          return (
                            <div key={fuel.id} className="fuel-price-row-card">
                              <div className="fuel-row-left">
                                <div
                                  className="fuel-type-icon-halo"
                                  style={{
                                    backgroundColor: `${fuel.color}22`,
                                    color: fuel.color,
                                  }}
                                >
                                  <fuel.icon size={16} />
                                </div>
                                <div className="fuel-row-title-block">
                                  <span className="fuel-row-name">
                                    {fuel.label}
                                  </span>
                                  <span className="fuel-row-unit">
                                    1{" "}
                                    {fuel.id === "metan"
                                      ? "m³"
                                      : fuel.id === "elektr"
                                      ? "kVt/soat"
                                      : "litr"}{" "}
                                    uchun
                                  </span>
                                </div>
                              </div>

                              <div className="fuel-row-right">
                                {isEditing ? (
                                  <div className="fuel-price-inline-edit">
                                    <input
                                      type="number"
                                      value={tempPriceVal}
                                      onChange={(e) =>
                                        setTempPriceVal(e.target.value)
                                      }
                                      placeholder="Narx"
                                      className="fuel-price-input"
                                      autoFocus
                                    />
                                    <button
                                      className="manage-save-btn-small"
                                      onClick={() => {
                                        handleUpdatePrice(
                                          currentManageStation.id,
                                          fuel.id,
                                          tempPriceVal
                                        );
                                        setEditingPriceKey(null);
                                      }}
                                    >
                                      <Check size={14} />
                                    </button>
                                    <button
                                      className="manage-cancel-btn-small"
                                      onClick={() => setEditingPriceKey(null)}
                                    >
                                      <X size={14} />
                                    </button>
                                  </div>
                                ) : (
                                  <div
                                    className="fuel-price-display-pill"
                                    onClick={() => {
                                      setEditingPriceKey(fuel.id);
                                      setTempPriceVal(currentPrice || "");
                                    }}
                                    title="Narxni o'zgartirish uchun bosing"
                                  >
                                    <strong className="fuel-price-val">
                                      {currentPrice
                                        ? `${Number(
                                            currentPrice
                                          ).toLocaleString()} so'm`
                                        : "Narx belgilanmagan"}
                                    </strong>
                                    <Edit3
                                      size={12}
                                      className="fuel-price-edit-icon"
                                    />
                                  </div>
                                )}

                                {/* O'chirish tugmasi */}
                                <button
                                  type="button"
                                  className="fuel-row-delete-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeleteFuel(currentManageStation.id, fuel.id);
                                  }}
                                  title={`${fuel.label} yoqilg'i turini o'chirish`}
                                  aria-label={`${fuel.label} yoqilg'i turini o'chirish`}
                                >
                                  <Trash2 size={16} />
                                </button>
                              </div>
                            </div>
                          );
                        })}

                        {activeFuelsList.length === 0 && (
                          <div style={{
                            padding: '16px',
                            textAlign: 'center',
                            color: '#94a3b8',
                            fontSize: '0.9rem',
                            border: '1px dashed rgba(255, 255, 255, 0.15)',
                            borderRadius: '14px',
                            margin: '8px 0'
                          }}>
                            Hozircha sotiladigan yoqilg'i turlari yo'q. Quyidagi tugma orqali qo'shishingiz mumkin.
                          </div>
                        )}

                        {/* Yangi yoqilg'i turi qo'shish paneli */}
                        {availableFuelsToAdd.length > 0 && (
                          showAddFuelRow ? (
                            <div className="add-fuel-inline-card">
                              <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--theme-text, #fff)', marginBottom: '4px' }}>
                                Yangi yoqilg'i turini tanlang:
                              </div>
                              <div className="add-fuel-inline-fields">
                                <select
                                  value={newFuelType}
                                  onChange={(e) => {
                                    const fKey = e.target.value;
                                    setNewFuelType(fKey);
                                    const defP = fKey === 'metan' ? '3800' : fKey === 'propan' ? '5500' : fKey === 'elektr' ? '2500' : '9500';
                                    setNewFuelPrice(defP);
                                  }}
                                  className="add-fuel-select"
                                >
                                  {availableFuelsToAdd.map((f) => (
                                    <option key={f.id} value={f.id}>
                                      {f.label}
                                    </option>
                                  ))}
                                </select>
                                <div className="add-fuel-price-wrap">
                                  <input
                                    type="number"
                                    value={newFuelPrice}
                                    onChange={(e) => setNewFuelPrice(e.target.value)}
                                    placeholder="Narx"
                                    className="add-fuel-price-input"
                                  />
                                  <span className="add-fuel-price-suffix">so'm</span>
                                </div>
                              </div>
                              <div className="add-fuel-actions">
                                <button
                                  type="button"
                                  className="add-fuel-btn-cancel"
                                  onClick={() => setShowAddFuelRow(false)}
                                >
                                  Bekor qilish
                                </button>
                                <button
                                  type="button"
                                  className="add-fuel-btn-confirm"
                                  onClick={() => {
                                    handleAddFuel(currentManageStation.id, newFuelType, newFuelPrice);
                                    setShowAddFuelRow(false);
                                  }}
                                >
                                  <Plus size={15} /> Qo'shish
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="add-fuel-trigger-btn"
                              onClick={() => {
                                const fKey = availableFuelsToAdd[0]?.id || 'benzin';
                                setNewFuelType(fKey);
                                const defP = fKey === 'metan' ? '3800' : fKey === 'propan' ? '5500' : fKey === 'elektr' ? '2500' : '9500';
                                setNewFuelPrice(defP);
                                setShowAddFuelRow(true);
                              }}
                            >
                              <Plus size={16} />
                              <span>Yoqilg'i turi qo'shish</span>
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {/* 4. SAL PASTDA: GAZ BOSIMI */}
                    {/* Sotadigan yoqilg'i ikkta bo'lsa ikklasiniham bosimini sorasin, 205 gacha kiritsa bo'lsin, tagida nuqta va Me'yorida / O'rtacha / Past / Juda past */}
                    {pressureFuelsList.length > 0 && (
                      <div className="station-manage-pressure-section">
                        <div className="manage-sec-header">
                          <h4>Gaz bosimi</h4>
                          <span className="manage-sec-sub">
                            Maksimal ruxsat etilgan bosim: 205 atm gacha
                          </span>
                        </div>

                        <div className="pressure-cards-stack">
                          {pressureFuelsList.map((fuel) => {
                            const rawPressure = getFuelPressure(
                              currentManageStation,
                              fuel.id
                            );

                            return (
                              <div
                                key={fuel.id}
                                className="gas-pressure-card"
                              >
                                <div className="pressure-card-top-row">
                                  <div className="pressure-fuel-info">
                                    <div
                                      className="pressure-icon-wrap"
                                      style={{
                                        backgroundColor: `${fuel.color}22`,
                                        color: fuel.color,
                                      }}
                                    >
                                      <fuel.icon size={16} />
                                    </div>
                                    <div>
                                      <span className="pressure-fuel-title">
                                        {pressureFuelsList.length > 1
                                          ? `${fuel.label} bosimi`
                                          : "Gaz bosimi"}
                                      </span>
                                      <span className="pressure-limit-hint">
                                        Cheklov: 0 – 205 atm
                                      </span>
                                    </div>
                                  </div>

                                  <div className="pressure-input-control">
                                    <input
                                      type="number"
                                      min={0}
                                      max={205}
                                      value={
                                        rawPressure === undefined ||
                                        rawPressure === null
                                          ? ""
                                          : rawPressure
                                      }
                                      onChange={(e) => {
                                        let val = e.target.value;
                                        if (val !== "") {
                                          val = Math.min(
                                            205,
                                            Math.max(
                                              0,
                                              parseInt(val, 10) || 0
                                            )
                                          );
                                        }
                                        handleUpdatePressure(
                                          currentManageStation.id,
                                          fuel.id,
                                          val
                                        );
                                      }}
                                      placeholder="0"
                                      className="pressure-number-input"
                                    />
                                    <span className="pressure-unit-label">
                                      atm
                                    </span>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* 5. SAL PASTDA: QULAYLIKLAR VA TO'LOV TURLARI */}
                    <div className="station-manage-services-section">
                      <div className="manage-sec-header">
                        <h4>Qulayliklar va to'lov turlari</h4>
                        <span className="manage-sec-sub">
                          Mijozlarga ko'rinadigan xizmatlar (bosing va o'zgartiring)
                        </span>
                      </div>

                      <div className="manage-services-quick-grid">
                        {[
                          { key: 'coffee', label: 'Qahva', icon: Coffee, isAmenity: true },
                          { key: 'toilet', label: 'Hojatxona', icon: User, isAmenity: true },
                          { key: 'shop', label: "Do'kon", icon: ShoppingBag, isAmenity: true },
                          { key: 'cash', label: 'cash', icon: Banknote, isAmenity: false },
                          { key: 'uzcard', label: 'Uzcard', icon: CreditCard, isAmenity: false },
                          { key: 'humo', label: 'HUMO', icon: CreditCard, isAmenity: false },
                          { key: 'visa', label: 'VISA', icon: CreditCard, isAmenity: false },
                        ].map((item) => {
                          const isAvail = item.isAmenity
                            ? (currentManageStation.amenities?.[item.key] !== false)
                            : (currentManageStation.payments?.[item.key] !== false);
                          const Icon = item.icon;
                          return (
                            <button
                              key={item.key}
                              type="button"
                              className={`manage-service-chip ${isAvail ? 'is-active' : 'is-disabled'}`}
                              onClick={() => {
                                if (item.isAmenity) {
                                  handleToggleAmenity(currentManageStation.id, item.key);
                                } else {
                                  handleTogglePayment(currentManageStation.id, item.key);
                                }
                              }}
                              title={isAvail ? "Mavjud (O'chirish uchun bosing)" : "Mavjud emas (Yoqish uchun bosing)"}
                            >
                              <div className="manage-chip-icon-box">
                                <Icon size={15} />
                                {!isAvail && (
                                  <span className="manage-chip-x-mark"><X size={10} strokeWidth={3} /></span>
                                )}
                              </div>
                              <span className="manage-chip-label">{item.label}</span>
                              <span className={`manage-chip-badge ${isAvail ? 'badge-yes' : 'badge-no'}`}>
                                {isAvail ? 'Bor' : "Yo'q"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 6. JOYLASHUVNI O'CHIRISH TUGMASI */}
                    <div className="station-manage-delete-section">
                      <button
                        type="button"
                        className="station-manage-delete-btn"
                        onClick={() => setStationToDelete(currentManageStation)}
                      >
                        <Trash2 size={17} />
                        <span>Joylashuvni o'chirish</span>
                      </button>
                    </div>
                  </div>
                ) : showNotificationsPage ? (
                  /* ========================================================
                     ALOHIDA BO'LIM: BILDIRISHNOMALAR (Notifications View)
                     ======================================================== */
                  <Suspense fallback={<SectionLoadingFallback />}>
                    <NotificationsView
                      user={user}
                      onBack={() => setShowNotificationsPage(false)}
                      hasUnread={unreadNotifCount > 0 || hasUnreadNotification}
                      onClearUnread={() => {
                        setUnreadNotifCount(0);
                        setHasUnreadNotification(false);
                        try {
                          localStorage.setItem("myup_notif_unread_count", "0");
                          localStorage.setItem("myup_notif_unread", "false");
                          localStorage.setItem("myup_notif_intro_seen", "true");
                        } catch (e) {}
                      }}
                      onUpdateUser={setUser}
                      onGoToAuth={() => {
                        setShowNotificationsPage(false);
                        handleTabChange("my");
                      }}
                      onGoToLocationRegister={handleGoToLocationRegister}
                      isThemeLight={isThemeLight}
                      appTheme={appTheme}
                    />
                  </Suspense>
                ) : isMyStationsLoading && myStations.length === 0 ? (
                  <div className="profile-center-loading-card" style={{
                    textAlign: "center",
                    padding: "54px 20px",
                    background: isThemeLight ? "#ffffff" : "var(--theme-card, #1c1c1e)",
                    borderRadius: "24px",
                    border: isThemeLight ? "1px solid #e2e8f0" : "1px solid var(--theme-border, rgba(255, 255, 255, 0.08))",
                    margin: "16px 0",
                    boxShadow: "0 10px 30px rgba(0,0,0,0.25)",
                  }}>
                    <div style={{
                      width: "42px",
                      height: "42px",
                      border: "3.5px solid rgba(56, 189, 248, 0.2)",
                      borderTopColor: "#38bdf8",
                      borderRadius: "50%",
                      animation: "spin 0.8s linear infinite",
                      margin: "0 auto 16px",
                    }} />
                    <h3 style={{
                      fontSize: "1.15rem",
                      fontWeight: 700,
                      margin: "0 0 8px",
                      color: isThemeLight ? "#0f172a" : "#ffffff",
                      fontFamily: "Outfit, sans-serif",
                    }}>
                      Profil ma'lumotlari yuklanmoqda...
                    </h3>
                    <p style={{
                      fontSize: "0.86rem",
                      color: isThemeLight ? "#64748b" : "#94a3b8",
                      margin: 0,
                    }}>
                      Profilingiz va biriktirilgan joylashuvlar sinxronizatsiya qilinmoqda
                    </p>
                  </div>
                ) : (
                  /* ========================================================
                     ASOSIY PROFIL BO'LIMI: JOYLASHUV VA FOYDALANUVCHI KARTALARI
                     ======================================================== */
                  <>
                    {(() => {
                      const isLocationRegistered = Boolean(
                        user?.registeredViaLocation ||
                        user?.registered_via_location ||
                        user?.locationName ||
                        user?.location_name ||
                        user?.hasLocation ||
                        user?.has_location ||
                        user?.canAddStation ||
                        user?.can_add_station ||
                        user?.role === 'owner' ||
                        user?.role === 'super_admin' ||
                        myStations.length > 0
                      );

                      const isLocationOnlyUser = Boolean(
                        user?.isLocationOnly ||
                        (!user?.firstName && !user?.userProfileCompleted)
                      );

                      const currentLocationName = user?.locationName || user?.location_name || user?.organizationName || myStations[0]?.name || "Joylashuv boshqaruvi";
                      const currentResponsiblePerson = user?.responsiblePerson || user?.responsible_person || myStations[0]?.responsiblePerson || (user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : "Mas'ul inson");
                      const currentLocationPhone = user?.locationPhone || user?.location_phone || myStations[0]?.phone || user?.phoneNumber || "+998 90 123 45 67";
                      const currentLocationImage = user?.locationImage || user?.location_image || myStations[0]?.image || null;
                      const branchCount = myStations.length;

                      return (
                        <>
                          {/* 1. CLICK USLUBIDAGI KARTA: BARCHA JOYLASHUVLAR BOSHQARMASI (Ixcham, yorqin, eng pastida faqat asosiy nom) */}
                          {isLocationRegistered && (
                            <div className="profile-mgmt-section-container">
                              <div className="profile-mgmt-header-bar">
                                <div className="profile-mgmt-title-cluster">
                                  <Building2 size={16} color="#38bdf8" />
                                  <h4 className="profile-mgmt-heading">Barcha joylashuvlar boshqarmasi</h4>
                                  <span className="my-locations-count-pill">{branchCount}</span>
                                </div>
                                <button
                                  type="button"
                                  className="profile-mgmt-edit-text-btn"
                                  onClick={handleOpenEditLocationModal}
                                  title="Tahrirlash"
                                  aria-label="Tahrirlash"
                                >
                                  <Edit3 size={13} />
                                  <span>Tahrirlash</span>
                                </button>
                              </div>

                              <div
                                className="profile-top-location-hero-card click-style-card"
                                onClick={handleOpenEditLocationModal}
                                title="Barcha joylashuvlar boshqarmasini tahrirlash uchun bosing"
                                role="button"
                                tabIndex={0}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    handleOpenEditLocationModal();
                                  }
                                }}
                              >
                                {/* Karta orqa foni: yuklangan rasm yoki premium gradient */}
                                {currentLocationImage ? (
                                  <img 
                                    src={currentLocationImage} 
                                    alt={currentLocationName} 
                                    className="click-card-bg-img" 
                                  />
                                ) : (
                                  <div className="click-card-default-pattern" />
                                )}

                                {/* Faqat eng pastki nom tiniq ko'rinishi uchun yengil pastki gradient (rasm yorqin qoladi) */}
                                <div className="click-card-glass-overlay" />

                                {/* Karta ichida: ENG PASTIDA FAQAT ASOSIY NOM */}
                                <div className="click-card-inner">
                                  <div className="click-card-bottom-name-wrap">
                                    <h3 className="click-card-brand-title">
                                      {currentLocationName}
                                    </h3>
                                  </div>
                                </div>
                              </div>
                            </div>
                          )}

                          {/* 2. JOYLASHUV KARTASI TAGIDA: FOYDALANUVCHI KARTASI */}
                          {isLocationOnlyUser ? (
                            /* Faqat joylashuvdan ro'yxatdan o'tgan bo'lsa:
                               Rasm turadigan joy yonida "Foydalanuvchi", tagida "+998 91 000 00 00",
                               yonida kichikroq kalakolchik va "Registratsiyadan o'tish" tugmasi */
                            <div className="profile-unregistered-user-card">
                              <div className="unregistered-user-left">
                                <div className="unregistered-avatar-box">
                                  <User size={26} color="#94a3b8" />
                                </div>
                                <div className="unregistered-user-info">
                                  <h4 className="unregistered-user-name">Foydalanuvchi</h4>
                                  <div className="unregistered-user-phone">
                                    <Phone size={12} color="#94a3b8" />
                                    <span>+998 91 000 00 00</span>
                                  </div>
                                </div>
                              </div>

                              <div className="unregistered-user-right-actions">
                                <button
                                  type="button"
                                  className="profile-user-card-bell-btn"
                                  onClick={handleOpenNotifications}
                                  title="Bildirishnomalar"
                                  aria-label="Bildirishnomalar"
                                >
                                  <Bell size={18} />
                                  {(unreadNotifCount > 0 || hasUnreadNotification) && (
                                    <span className="profile-user-bell-badge">
                                      {unreadNotifCount > 0 ? unreadNotifCount : 1}
                                    </span>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  className="unregistered-signup-btn"
                                  onClick={() => {
                                    setCompleteUserError("");
                                    setCompUserForm({
                                      firstName: "",
                                      lastName: "",
                                      phone: "+998 ",
                                      bDay: "",
                                      bMonth: "",
                                      bYear: "",
                                    });
                                    setShowCompleteUserProfileModal(true);
                                  }}
                                  title="Oddiy foydalanuvchi sifatida ro'yxatdan o'tish"
                                >
                                  <UserPlus size={14} />
                                  <span>Registratsiyadan o'tish</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            /* Oddiy foydalanuvchi ro'yxatdan o'tgan bo'lsa: Ism-familiya va shaxsiy telefon */
                            <div className="profile-hero-card">
                              <div className="profile-hero-top-row">
                                <div className="profile-hero-left">
                                  <div
                                    className="profile-hero-avatar-box clickable"
                                    onClick={() => setShowProfileDetail(true)}
                                    title="Rasmni ko'rish yoki tahrirlash"
                                  >
                                    {(user?.avatar || user?.avatarUrl || user?.avatar_url) && !String(user?.avatar || user?.avatarUrl || user?.avatar_url).includes("dicebear") ? (
                                      <img
                                        src={user?.avatar || user?.avatarUrl || user?.avatar_url}
                                        alt={user?.firstName}
                                        className="profile-hero-avatar-img"
                                      />
                                    ) : (
                                      <User size={32} color="#3b82f6" />
                                    )}
                                    <div className="profile-hero-avatar-edit-icon">
                                      <Edit3 size={11} />
                                    </div>
                                  </div>

                                  <div className="profile-hero-user-info">
                                    <h3 className="profile-hero-name">
                                      {user?.firstName} {user?.lastName}
                                    </h3>
                                    <div className="profile-hero-phone-row">
                                      <Phone size={13} />
                                      <span>{user?.phoneNumber}</span>
                                    </div>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  className="profile-user-card-bell-btn"
                                  onClick={handleOpenNotifications}
                                  title="Bildirishnomalar"
                                  aria-label="Bildirishnomalar"
                                >
                                  <Bell size={18} />
                                  {(unreadNotifCount > 0 || hasUnreadNotification) && (
                                    <span className="profile-user-bell-badge">
                                      {unreadNotifCount > 0 ? unreadNotifCount : 1}
                                    </span>
                                  )}
                                </button>
                              </div>

                              <button
                                className="profile-full-details-btn"
                                onClick={() => setShowProfileDetail(true)}
                                title="Profil egasi haqidagi to'liq ma'lumot"
                              >
                                <div className="full-details-icon-wrap">
                                  <Info size={16} />
                                </div>
                                <div className="full-details-text-group">
                                  <span className="full-details-title">
                                    To'liq ma'lumot
                                  </span>
                                  <span className="full-details-subtitle">
                                    Profil sozlamalari
                                  </span>
                                </div>
                                <ChevronRight
                                  size={16}
                                  className="full-details-chevron"
                                />
                              </button>
                            </div>
                          )}

                          {/* 2. PROFIL PASTIDA JOYLASHUV QO'SHISH TUGMASI VA MENING JOYLASHUVLARIM (FAQAT JOYLASHUV QO'SHISH FAOLLASHTIRILGANDAN KEYIN) */}
                          {isLocationRegistered && (
                            <>
                              <button
                                className="profile-add-station-banner-btn"
                            onClick={() => {
                              setEditingStation(null);
                              setShowAddStation(true);
                            }}
                          >
                            <div className="add-station-icon-halo">
                              <Plus size={22} />
                            </div>
                            <div className="add-station-banner-text">
                              <span className="add-station-banner-title">
                                Joylashuv qo'shish
                              </span>
                              <span className="add-station-banner-subtitle">
                                O'z xizmat ko'rsatish markazingizni AX-Map ga joylashtiring
                              </span>
                            </div>
                            <div className="add-station-banner-arrow">
                              <ChevronRight size={18} />
                            </div>
                          </button>

                          {/* 3. MENING JOYLASHUVLARIM RO'YXATI */}
                          <div className="profile-my-locations-wrapper">
                            <div className="my-locations-header-bar">
                              <div className="my-locations-title-cluster">
                                <MapPin size={18} color="#3b82f6" />
                                <h4>Mening joylashuvlarim</h4>
                                <span className="my-locations-count-pill">
                                  {myStations.length}
                                </span>
                              </div>
                            </div>

                            {isMyStationsLoading && myStations.length === 0 ? (
                              <div className="profile-no-locations-empty" style={{ padding: '28px 16px', textAlign: 'center' }}>
                                <div style={{
                                  width: '26px',
                                  height: '26px',
                                  border: '3px solid rgba(56, 189, 248, 0.2)',
                                  borderTopColor: '#38bdf8',
                                  borderRadius: '50%',
                                  animation: 'spin 0.8s linear infinite',
                                  margin: '0 auto 10px',
                                }} />
                                <span style={{ fontSize: '0.85rem', color: 'var(--theme-muted, #94a3b8)', fontWeight: 500 }}>
                                  Manzillaringiz yuklanmoqda...
                                </span>
                              </div>
                            ) : myStations.length === 0 ? (
                              <div className="profile-no-locations-empty">
                                <button
                                  className="create-demo-station-btn profile-add-location-empty-btn"
                                  onClick={() => {
                                    setEditingStation(null);
                                    setShowAddStation(true);
                                  }}
                                >
                                  <Plus size={16} />
                                  <span>Joylashuv qo'shish</span>
                                </button>
                              </div>
                            ) : (
                              <div className="my-stations-list mt-2">
                                {myStations.map((st) => {
                                  const isRejected = isStationRejectedStatus(st);
                                  const isPending = !isRejected && (st.status === 'pending' || st.isApproved === false || st.is_approved === false || String(st.id).startsWith("st_user_"));
                                  const isApproved = !isPending && !isRejected && (st.isApproved === true || st.is_approved === true || st.status === 'approved');
                                  return (
                                    <div
                                      key={st.id}
                                      className="my-station-simple-card"
                                      onClick={() => handleOpenManageStation(st)}
                                    >
                                      <div className="my-station-simple-info">
                                        <h5 className="my-station-simple-title">
                                          {st.name}
                                        </h5>
                                        {isPending || isRejected ? (
                                          <div style={{ marginTop: '4px' }}>
                                            {isRejected ? (
                                              <span style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '4px',
                                                padding: '2px 8px',
                                                borderRadius: '6px',
                                                fontSize: '0.72rem',
                                                fontWeight: 600,
                                                background: 'rgba(239, 68, 68, 0.15)',
                                                border: '1px solid rgba(239, 68, 68, 0.35)',
                                                color: '#ef4444',
                                              }}>
                                                <X size={11} /> Rad etildi
                                              </span>
                                            ) : (
                                              <span style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '4px',
                                                padding: '2px 8px',
                                                borderRadius: '6px',
                                                fontSize: '0.72rem',
                                                fontWeight: 600,
                                                background: 'rgba(245, 158, 11, 0.15)',
                                                border: '1px solid rgba(245, 158, 11, 0.35)',
                                                color: '#f59e0b',
                                              }}>
                                                <Clock size={11} /> Ko'rib chiqilmoqda
                                              </span>
                                            )}
                                          </div>
                                        ) : null}
                                      </div>

                                      <button
                                        className="my-station-edit-pencil-btn"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleOpenManageStation(st);
                                        }}
                                        title={isRejected ? "Rad etilgan (ma'lumot)" : !isApproved ? "Ko'rib chiqilmoqda" : "Tahrirlash va boshqarish"}
                                        aria-label="Tahrirlash"
                                      >
                                        <Edit3 size={17} />
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </>
                      )}

                          {/* 4. AGAR JOYLASHUVI BO'LMASA VA AKTIVLASHTIRILMAGAN BO'LSA - TAVSIYA KARTASI */}
                          {!isLocationRegistered && myStations.length === 0 && (
                            <div 
                              className="profile-activate-location-card" 
                              style={{
                                marginTop: '16px',
                                padding: '18px 20px',
                                borderRadius: '20px',
                                background: 'rgba(56, 189, 248, 0.06)',
                                border: '1.5px dashed rgba(56, 189, 248, 0.35)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '12px',
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                <div style={{
                                  width: '42px',
                                  height: '42px',
                                  borderRadius: '14px',
                                  background: 'rgba(56, 189, 248, 0.16)',
                                  color: '#38bdf8',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flexShrink: 0
                                }}>
                                  <Building2 size={22} />
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <h4 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 700, color: '#38bdf8' }}>
                                    Yoqilg'i shahobchangiz bormi?
                                  </h4>
                                  <p style={{ margin: '3px 0 0', fontSize: '0.82rem', color: 'var(--theme-muted, #94a3b8)', lineHeight: 1.4 }}>
                                    O'z shahobchangizni xaritaga joylashtirish va narxlarni boshqarish imkoniyatini profilingizda faollashtiring.
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                style={{
                                  width: '100%',
                                  padding: '12px 18px',
                                  borderRadius: '14px',
                                  background: 'linear-gradient(135deg, #0284c7, #38bdf8)',
                                  color: '#ffffff',
                                  fontWeight: 700,
                                  fontSize: '0.92rem',
                                  border: 'none',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '8px',
                                  cursor: 'pointer',
                                  boxShadow: '0 4px 16px rgba(2, 132, 199, 0.35)',
                                  transition: 'all 0.2s ease',
                                }}
                                onClick={handleGoToLocationRegister}
                              >
                                <Plus size={18} />
                                <span>Joylashuv qo'shishni faollashtirish</span>
                              </button>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </>
                )}
              </div>

              {/* O'NG TOMON REKLAMA VIDEOSI (Right Side Video Ad Banner) */}
              <DesktopSideBanner ads={rightAds} ad={rightAd} side="right" onOpenAdvertising={() => handleTabChange("advertising")} />
            </div>
          )}
        </main>
      )}

      {/* MAP - Full Screen (content-area tashqarisida) */}
      {activeTab === "map" && (
        <div className={`map-fullscreen-wrapper ${tabAnimClass}`}>
          <Suspense fallback={<MapLoadingFallback />}>
            <MapView
              stations={combinedUniqueStations}
              activeFuelFilter={fuelSubFilter}
              onFuelFilterChange={(newFilter) => {
                setFuelSubFilter(newFilter);
                setActiveCategory(newFilter === "all" ? "all" : "fuel");
                if (newFilter !== "benzin") setSelectedBenzinGrade("all");
              }}
              selectedBenzinGrade={selectedBenzinGrade}
              onSelectBenzinGrade={setSelectedBenzinGrade}
              onSelectStation={handleSelectStation}
              onNavigate={handleNavigate}
              searchQuery={searchQuery}
              showSidebar={true}
              userCoords={userCoords}
              isGpsActive={isGpsActive}
              ads={activeAds}
              onOpenAdvertising={() => handleTabChange("advertising")}
              onOpenProfile={() => handleTabChange("my")}
              isDarkTheme={!isThemeLight}
            />
          </Suspense>
        </div>
      )}

      {/* XIZMATLAR BO'LIMI (SERVICES SECTION) */}
      {activeTab === "services" && (
        <div
          className={`services-three-col-layout profile-three-col-layout ${isThemeLight ? "is-light" : ""} ${tabAnimClass}`}
          style={{
            '--theme-accent': appTheme?.accent || '#38bdf8',
            '--theme-bg': appTheme?.bg || '#0e0e10',
            '--theme-card': appTheme?.card || '#1c1c1e',
            '--theme-border': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
            '--theme-panel': appTheme?.panel || '#161618',
            '--theme-text': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
            '--theme-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
            minHeight: "100vh",
            backgroundColor: appTheme?.bg || "var(--bg-primary, #0e0e10)",
            color: appTheme?.text || (isThemeLight ? "#0f172a" : "#ffffff"),
          }}
        >
          {/* CHAP TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={leftAds} ad={leftAd} side="left" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />

          {/* O'RTA ASOSIY XIZMATLAR BO'LIMI */}
          <div className="services-center-col profile-center-main-col">
            <Suspense fallback={<SectionLoadingFallback />}>
              <ServicesSection
                isThemeLight={isThemeLight}
                appTheme={appTheme}
                onGoToProfile={() => handleTabChange("my")}
              />
            </Suspense>
          </div>

          {/* O'NG TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={rightAds} ad={rightAd} side="right" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />
        </div>
      )}

      {/* SETTINGS - Dedicated Section */}
      {activeTab === "settings" && (
        <div
          className={`settings-three-col-layout profile-three-col-layout ${isThemeLight ? "is-light" : ""} ${tabAnimClass}`}
          style={{
            '--theme-accent': appTheme?.accent || '#38bdf8',
            '--theme-bg': appTheme?.bg || '#0e0e10',
            '--theme-card': appTheme?.card || '#1c1c1e',
            '--theme-border': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
            '--theme-panel': appTheme?.panel || '#161618',
            '--theme-text': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
            '--theme-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
            minHeight: "100vh",
            backgroundColor: appTheme?.bg || "var(--bg-primary, #0e0e10)",
            color: appTheme?.text || (isThemeLight ? "#0f172a" : "#ffffff"),
          }}
        >
          {/* CHAP TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={leftAds} ad={leftAd} side="left" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />

          {/* O'RTA ASOSIY SOZLAMALAR BO'LIMI */}
          <div className="settings-center-col profile-center-main-col">
            <Suspense fallback={<SectionLoadingFallback />}>
              {showNotificationsPage ? (
                <NotificationsView
                  user={user}
                  onBack={() => setShowNotificationsPage(false)}
                  hasUnread={unreadNotifCount > 0 || hasUnreadNotification}
                  onClearUnread={() => {
                    setUnreadNotifCount(0);
                    setHasUnreadNotification(false);
                    try {
                      localStorage.setItem("myup_notif_unread_count", "0");
                      localStorage.setItem("myup_notif_unread", "false");
                      localStorage.setItem("myup_notif_intro_seen", "true");
                    } catch (e) {}
                  }}
                  onUpdateUser={setUser}
                  onGoToAuth={() => {
                    setShowNotificationsPage(false);
                    handleTabChange("my");
                  }}
                  onGoToLocationRegister={handleGoToLocationRegister}
                  isThemeLight={isThemeLight}
                  appTheme={appTheme}
                />
              ) : (
                <SettingsSection
                  currentTheme={appTheme}
                  onSaveTheme={handleSaveTheme}
                  user={user}
                  onLogout={() => setShowLogoutConfirm(true)}
                  onNavigateProfile={() => {
                    setShowProfileDetail(false);
                    setShowNotificationsPage(false);
                    setSelectedManageStationId(null);
                    handleTabChange("my");
                  }}
                  onOpenNotifications={handleOpenNotifications}
                  hasUnreadNotification={unreadNotifCount > 0 || hasUnreadNotification}
                  unreadCount={unreadNotifCount}
                  onOpenAdvertising={() => handleTabChange("advertising")}
                  onOpenGuide={() => handleTabChange("guide")}
                  onOpenPrivacy={() => handleTabChange("privacy")}
                  onOpenDownload={() => handleTabChange("apps")}
                  isInstalledApp={isInstalledApp}
                />
              )}
            </Suspense>
          </div>

          {/* O'NG TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={rightAds} ad={rightAd} side="right" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />
        </div>
      )}

      {/* QO'LLANMA BO'LIMI (GUIDE SECTION) */}
      {activeTab === "guide" && (
        <div
          className={`guide-three-col-layout profile-three-col-layout ${isThemeLight ? "is-light" : ""} ${tabAnimClass}`}
          style={{
            '--theme-accent': appTheme?.accent || '#38bdf8',
            '--theme-bg': appTheme?.bg || '#0e0e10',
            '--theme-card': appTheme?.card || '#1c1c1e',
            '--theme-border': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
            '--theme-panel': appTheme?.panel || '#161618',
            '--theme-text': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
            '--theme-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
            minHeight: "100vh",
            backgroundColor: appTheme?.bg || "var(--bg-primary, #0e0e10)",
            color: appTheme?.text || (isThemeLight ? "#0f172a" : "#ffffff"),
          }}
        >
          {/* CHAP TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={leftAds} ad={leftAd} side="left" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />

          {/* O'RTA ASOSIY QO'LLANMA BO'LIMI */}
          <div className="guide-center-col profile-center-main-col">
            <Suspense fallback={<SectionLoadingFallback />}>
              <GuideSection
                user={user}
                onGoToRegister={() => handleTabChange("my", "register")}
                onGoToAddLocation={() => {
                  if (!user) {
                    handleTabChange("my", "register");
                  } else if (
                    !user?.hasLocation &&
                    !user?.has_location &&
                    !user?.canAddStation &&
                    !user?.can_add_station &&
                    !user?.registeredViaLocation &&
                    !user?.registered_via_location &&
                    user?.role !== "owner" &&
                    user?.role !== "super_admin" &&
                    myStations.length === 0
                  ) {
                    handleGoToLocationRegister();
                  } else {
                    handleTabChange("my");
                    setEditingStation(null);
                    setShowAddStation(true);
                  }
                }}
                onOpenDownload={() => handleTabChange("apps")}
                isInstalledApp={isInstalledApp}
                isThemeLight={isThemeLight}
                appTheme={appTheme}
              />
            </Suspense>
          </div>

          {/* O'NG TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={rightAds} ad={rightAd} side="right" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />
        </div>
      )}

      {/* REKLAMA BO'LIMI (Faqat reklama joylash tugmalari bosilganda ochiladi) */}
      {activeTab === "advertising" && (
        <div
          className={`advertising-three-col-layout profile-three-col-layout ${isThemeLight ? "is-light" : ""} ${tabAnimClass}`}
          style={{
            '--theme-accent': appTheme?.accent || '#38bdf8',
            '--theme-bg': appTheme?.bg || '#0e0e10',
            '--theme-card': appTheme?.card || '#1c1c1e',
            '--theme-border': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
            '--theme-panel': appTheme?.panel || '#161618',
            '--theme-text': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
            '--theme-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
            minHeight: "100vh",
            backgroundColor: appTheme?.bg || "var(--bg-primary, #0e0e10)",
            color: appTheme?.text || (isThemeLight ? "#0f172a" : "#ffffff"),
          }}
        >
          {/* CHAP TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={leftAds} ad={leftAd} side="left" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />

          {/* O'RTA ASOSIY REKLAMA BO'LIMI */}
          <div className="advertising-center-col">
            <div className="advertising-page-container">
              <h1 className="advertising-hero-title">
                Shoshilib kelyabmiz! Reklama joylash tez orada ishga tushadi
              </h1>

              <p className="advertising-hero-subtitle">
                Dasturda foydalanuvchilarni ko'paytirmoqdamiz
              </p>

              <div className="advertising-status-pill">
                <span className="advertising-status-pulse-dot" />
                <span className="advertising-status-text">Tez orada ishga tushadi</span>
              </div>

              <div className="advertising-mascot-wrapper">
                <img
                  src="/amaps-lemon-transparent.png"
                  alt="AX-Map Reklama Limon Mascoti"
                  className="advertising-mascot-img"
                />
              </div>

              <button
                type="button"
                className="advertising-primary-return-btn"
                onClick={() => handleTabChange(prevTab || "home")}
              >
                <ArrowLeft size={20} />
                <span>Orqaga qaytish</span>
              </button>
            </div>
          </div>

          {/* O'NG TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={rightAds} ad={rightAd} side="right" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />
        </div>
      )}

      {/* MAXFIYLIK SIYOSATI (PRIVACY POLICY) BO'LIMI */}
      {activeTab === "privacy" && (
        <div className={tabAnimClass}>
          <Suspense fallback={<SectionLoadingFallback />}>
            <PrivacyPolicyPage
              onBack={() => handleTabChange("home")}
              isThemeLight={isThemeLight}
              appTheme={appTheme}
            />
          </Suspense>
        </div>
      )}

      {/* ILOVALAR (PLAY MARKET USLUBIDA ILOVA TAFSILOTLARI VA YUKLAB OLISH) */}
      {(activeTab === "apps" || activeTab === "download") && (
        <div
          className={`apps-three-col-layout profile-three-col-layout ${isThemeLight ? "is-light" : ""} ${tabAnimClass}`}
          style={{
            '--theme-accent': appTheme?.accent || '#38bdf8',
            '--theme-bg': appTheme?.bg || '#0e0e10',
            '--theme-card': appTheme?.card || '#18181b',
            '--theme-border': appTheme?.border || 'rgba(255, 255, 255, 0.08)',
            '--theme-panel': appTheme?.panel || '#161618',
            '--theme-text': appTheme?.text || (isThemeLight ? '#0f172a' : '#ffffff'),
            '--theme-muted': appTheme?.textMuted || (isThemeLight ? '#64748b' : '#94a3b8'),
            minHeight: "100vh",
            backgroundColor: appTheme?.bg || "var(--bg-primary, #0e0e10)",
            color: appTheme?.text || (isThemeLight ? "#0f172a" : "#ffffff"),
          }}
        >
          {/* CHAP TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={leftAds} ad={leftAd} side="left" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />

          {/* O'RTA ASOSIY BO'LIM */}
          <div className="apps-center-col profile-center-main-col" style={{ width: '100%', maxWidth: '680px', margin: '0 auto' }}>
            <Suspense fallback={<SectionLoadingFallback />}>
              <AppDownloadPage
                onBack={() => handleTabChange(prevTab || "home")}
                isThemeLight={isThemeLight}
                appTheme={appTheme}
              />
            </Suspense>
          </div>

          {/* O'NG TOMON REKLAMA (Faqat kompyuter holatida) */}
          <DesktopSideBanner ads={rightAds} ad={rightAd} side="right" customClass="settings-desktop-side-banner" onOpenAdvertising={() => handleTabChange("advertising")} />
        </div>
      )}

      </div>

      {/* FAQAT KOMPYUTER HOLATIDA FOOTER (Faqat xarita to'liq ekranida emas) */}
      {activeTab !== "map" && (
        <DesktopFooter onNavigate={handleTabChange} />
      )}

      {/* Profile Detail Modal */}
      {showProfileDetail && (
        <Suspense fallback={null}>
          <ProfileDetailModal
            user={user}
            isOpen={showProfileDetail}
            onClose={() => setShowProfileDetail(false)}
            onUpdateUser={setUser}
            onLogout={handleLogout}
            isLight={isThemeLight}
            appTheme={appTheme}
          />
        </Suspense>
      )}

      {/* Add / Edit Station Modal */}
      {showAddStation && (
        <Suspense fallback={null}>
          <AddStationModal
            isOpen={showAddStation}
            onClose={() => {
              setShowAddStation(false);
              setEditingStation(null);
            }}
            onSave={handleSaveStation}
            editStation={editingStation}
            isLight={isThemeLight}
            userCoords={userCoords}
          />
        </Suspense>
      )}

      {/* Smart Onboarding va Interaktiv Qo'llanma Modali */}
      {showSmartOnboarding && (
        <Suspense fallback={null}>
          <SmartOnboardingModal
            isOpen={showSmartOnboarding}
            mode={smartOnboardingMode}
            onClose={() => setShowSmartOnboarding(false)}
            onNavigate={(tab, authMode) => {
              setShowSmartOnboarding(false);
              handleTabChange(tab, authMode);
            }}
            onStartAddLocation={() => {
              setShowSmartOnboarding(false);
              if (!user) {
                handleTabChange("my", "register");
              } else {
                setEditingStation(null);
                setShowAddStation(true);
              }
            }}
            user={user}
            submittedStation={submittedStationForModal}
            isThemeLight={isThemeLight}
            appTheme={appTheme}
            onChangeMode={(m) => setSmartOnboardingMode(m)}
          />
        </Suspense>
      )}

      {Boolean(detailStation) && (
        <StationDetailModal
          station={detailStation}
          userDistance={
            detailStation
              ? calculateDistance(
                  userCoords?.lat,
                  userCoords?.lng,
                  detailStation.lat,
                  detailStation.lng,
                )
              : 0
          }
          onClose={() => setDetailStation(null)}
          onStartNavigation={(target) => setNavigationTarget(target)}
          onRateStation={handleRateStation}
          isMyStation={myStations.some((s) => s.id === detailStation?.id)}
          onDeleteStation={(st) => setStationToDelete(st)}
          onManageStation={(st) => {
            setActiveTab('my');
            handleOpenManageStation(st);
          }}
        />
      )}

      {/* Shahobchani baholash modali (tashrifdan so'ng) */}
      {pendingReviewStation && (
        <Suspense fallback={null}>
          <StationReviewModal
            station={pendingReviewStation}
            onSubmit={handleReviewSubmit}
            onClose={handleReviewDismiss}
          />
        </Suspense>
      )}

      {/* Joylashuvni o'chirish modali */}
      <DeleteStationModal
        station={stationToDelete}
        isOpen={Boolean(stationToDelete)}
        onClose={() => {
          if (!isDeletingStation) {
            setStationToDelete(null);
            setDeleteReason("");
            setDeleteReasonError("");
          }
        }}
        onConfirm={handleConfirmDeleteStation}
        deleteReason={deleteReason}
        setDeleteReason={setDeleteReason}
        deleteReasonError={deleteReasonError}
        setDeleteReasonError={setDeleteReasonError}
        isDeleting={isDeletingStation}
        isThemeLight={isThemeLight}
        appTheme={appTheme}
      />

      {/* Hozirda ko'rib chiqilmoqda modali */}
      <PendingInspectionModal
        station={pendingInspectionModalStation}
        isOpen={Boolean(pendingInspectionModalStation)}
        onClose={() => setPendingInspectionModalStation(null)}
      />

      {/* Xizmatlar tez kunda modali */}
      <ServicesModal
        isOpen={showServicesModal}
        onClose={() => setShowServicesModal(false)}
      />

      {/* Settings Modal */}
      {showSettingsModal && (
        <div
          className="add-station-overlay"
          onClick={() => setShowSettingsModal(false)}
        >
          <div
            className="reopen-modal-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              style={{
                fontFamily: "var(--font-heading)",
                color: "var(--text-primary)",
                marginBottom: "16px",
              }}
            >
              Sozlamalar
            </h3>
            <div
              style={{ display: "flex", flexDirection: "column", gap: "10px" }}
            >
              <button
                className="add-st-submit-btn"
                style={{
                  background: "#fee2e2",
                  color: "#ef4444",
                  boxShadow: "none",
                }}
                onClick={() => {
                  setShowSettingsModal(false);
                  setShowLogoutConfirm(true);
                }}
              >
                Dasturdan chiqish
              </button>
              <button
                className="add-st-submit-btn"
                style={{
                  background: "var(--bg-input)",
                  color: "var(--text-primary)",
                  boxShadow: "none",
                }}
                onClick={() => setShowSettingsModal(false)}
              >
                Yopish
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Chiqishni tasdiqlash modali */}
      <LogoutConfirmModal
        isOpen={showLogoutConfirm}
        onClose={() => setShowLogoutConfirm(false)}
        onConfirm={handleLogout}
      />

      {/* Yopish vaqti Modali (Segmented 00:00 time picker) */}
      {reopenModal.isOpen && (
        <div
          className="add-station-overlay"
          onClick={() => setReopenModal({ isOpen: false, stationId: null })}
        >
          <div
            className="reopen-modal-sheet"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: "380px" }}
          >
            <h3
              style={{
                fontFamily: "var(--font-heading)",
                color: "var(--text-primary)",
                marginBottom: "8px",
                fontSize: "1.25rem",
                fontWeight: 700,
                textAlign: "center",
              }}
            >
              Qachon ochiladi?
            </h3>
            <p
              style={{
                fontSize: "0.85rem",
                color: "var(--text-secondary)",
                marginBottom: "20px",
                textAlign: "center",
                lineHeight: "1.4",
              }}
            >
              Foydalanuvchilarga ma'lumot berish uchun taxminiy ochilish vaqtini kiriting:
            </p>

            <div className="reopen-time-segmented-container">
              <div className="reopen-time-segment">
                <input
                  ref={reopenHoursRef}
                  type="text"
                  inputMode="numeric"
                  placeholder="00"
                  maxLength={2}
                  value={reopenHours}
                  onChange={(e) => handleHoursChange(e.target.value)}
                  onKeyDown={handleHoursKeyDown}
                  className="reopen-digit-input"
                  autoFocus
                />
                <span className="reopen-segment-label">Soat</span>
              </div>

              <div className="reopen-time-colon-box">
                <span className="reopen-time-colon">:</span>
              </div>

              <div className="reopen-time-segment">
                <input
                  ref={reopenMinutesRef}
                  type="text"
                  inputMode="numeric"
                  placeholder="00"
                  maxLength={2}
                  value={reopenMinutes}
                  onChange={(e) => handleMinutesChange(e.target.value)}
                  onKeyDown={handleMinutesKeyDown}
                  className="reopen-digit-input"
                />
                <span className="reopen-segment-label">Daqiqa</span>
              </div>
            </div>

            {/* Tezkor vaqt shablonlari */}
            <div className="reopen-quick-presets">
              <button type="button" onClick={() => applyTimePreset(30)}>+30 daq</button>
              <button type="button" onClick={() => applyTimePreset(60)}>+1 soat</button>
              <button type="button" onClick={() => applyTimePreset(120)}>+2 soat</button>
              <button type="button" onClick={() => { setReopenHours("06"); setReopenMinutes("00"); }}>06:00</button>
              <button type="button" onClick={() => { setReopenHours("08"); setReopenMinutes("00"); }}>08:00</button>
            </div>

            <div style={{ display: "flex", gap: "12px", marginTop: "18px" }}>
              <button
                className="add-st-submit-btn reopen-cancel-btn"
                onClick={() =>
                  setReopenModal({ isOpen: false, stationId: null })
                }
              >
                Bekor qilish
              </button>
              <button
                className="add-st-submit-btn reopen-confirm-btn"
                onClick={submitReopenTime}
              >
                Tasdiqlash
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          BELGILANGAN VAQTGA YETIB KELINDI! MANZILINGIZ OCHILDIMI? MODAL OYNASI
          ======================================================== */}
      {reopenDueModalStation && (
        <div
          className="profile-overlay reopen-due-overlay"
          onClick={() => setReopenDueModalStation(null)}
        >
          <div
            className="reopen-due-modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: appTheme?.bg || "#0e0e10",
              color: appTheme?.text || (isThemeLight ? "#0f172a" : "#ffffff"),
              borderColor: "rgba(245, 158, 11, 0.45)",
            }}
          >
            {/* Yopish tugmasi */}
            <button
              type="button"
              className="delete-confirm-close-btn"
              onClick={() => setReopenDueModalStation(null)}
              aria-label="Yopish"
            >
              <X size={18} />
            </button>

            {/* Tepada animatsiyali ogohlantirish belgisi */}
            <div className="reopen-due-icon-halo">
              <Clock size={34} color="#f59e0b" className="reopen-due-pulse-icon" />
            </div>

            {/* 1. TEPADA TURSIN: Sarlavha va asosiy savol */}
            <h3 className="reopen-due-modal-title">
              Kiritilgan vaqtga yetib kelindi!
            </h3>
            
            <p className="reopen-due-main-question">
              Manzilingiz ochildimi? Foydalanuvchilar kutmoqda!
            </p>

            {/* 2. PASTIDA: Belgilangan vaqtga yetib kelindi indikatori */}
            <div className="reopen-due-info-banner">
              <div className="reopen-due-time-tag">
                <Clock size={15} color="#f59e0b" />
                <span>Belgilangan vaqtga yetib kelindi: <strong>{reopenDueModalStation.reopenTime || "Kiritilgan vaqt"}</strong></span>
              </div>
              <div className="reopen-due-station-name">
                <MapPin size={15} color="#38bdf8" />
                <span>{reopenDueModalStation.name}</span>
              </div>
            </div>

            {/* 3. OCHILISH VAQTINI O'ZGARTIRISH BO'LIMI */}
            <div className="reopen-due-change-box">
              {!isEditingDueTime ? (
                <button
                  type="button"
                  className="reopen-due-toggle-edit-btn"
                  onClick={() => {
                    setIsEditingDueTime(true);
                    setEditDueHours("");
                    setEditDueMinutes("");
                  }}
                >
                  <Edit3 size={15} />
                  <span>Ochilish vaqtini o'zgartirish</span>
                </button>
              ) : (
                <div className="reopen-due-edit-expanded">
                  <div className="reopen-due-edit-header">
                    <span className="reopen-due-edit-label">
                      Yangi ochilish vaqtini kiriting:
                    </span>
                    <button
                      type="button"
                      className="reopen-due-edit-close"
                      onClick={() => setIsEditingDueTime(false)}
                    >
                      Bekor qilish
                    </button>
                  </div>
                  
                  <div className="reopen-due-time-row">
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="00"
                      maxLength={2}
                      value={editDueHours}
                      onChange={(e) => {
                        let val = e.target.value.replace(/\D/g, "").slice(0, 2);
                        if (val && parseInt(val, 10) > 23) val = "23";
                        setEditDueHours(val);
                      }}
                      className="reopen-due-small-input"
                      autoFocus
                    />
                    <span className="reopen-due-colon">:</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="00"
                      maxLength={2}
                      value={editDueMinutes}
                      onChange={(e) => {
                        let val = e.target.value.replace(/\D/g, "").slice(0, 2);
                        if (val && parseInt(val, 10) > 59) val = "59";
                        setEditDueMinutes(val);
                      }}
                      className="reopen-due-small-input"
                    />
                    <button
                      type="button"
                      className="reopen-due-save-time-btn"
                      onClick={() => handleUpdateReopenDueTime(reopenDueModalStation.id, editDueHours, editDueMinutes)}
                      disabled={!editDueHours && !editDueMinutes}
                    >
                      Vaqtni yangilash
                    </button>
                  </div>

                  {/* Tezkor qo'shish tugmalari */}
                  <div className="reopen-due-presets-row">
                    <button type="button" onClick={() => applyDueTimePreset(15)}>+15 daq</button>
                    <button type="button" onClick={() => applyDueTimePreset(30)}>+30 daq</button>
                    <button type="button" onClick={() => applyDueTimePreset(60)}>+1 soat</button>
                    <button type="button" onClick={() => applyDueTimePreset(120)}>+2 soat</button>
                  </div>
                </div>
              )}
            </div>

            {/* 4. TAGIDA: OCHILDI DEB BELGILASH TUGMASI */}
            <div className="reopen-due-actions-wrap">
              <button
                type="button"
                className="reopen-due-confirm-open-btn"
                onClick={() => handleConfirmStationOpened(reopenDueModalStation.id)}
              >
                <CheckCircle2 size={20} strokeWidth={2.5} />
                <span>Ochildi deb belgilash</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SHAHOBCHA ESLATMALAR MODAL OYNASI */}
      <StationBellModal
        isOpen={showStationBellModal}
        onClose={() => setShowStationBellModal(false)}
      />

      {/* TELEFON RAQAMNI O'ZGARTIRISH MODAL OYNASI */}
      <PhoneEditModal
        isOpen={showPhoneEditModal}
        onClose={() => setShowPhoneEditModal(false)}
        phone={tempPhone}
        onChangePhone={setTempPhone}
        onConfirm={handleConfirmSavePhone}
      />

      {/* ========================================================
          ODDIY FOYDALANUVCHI PROFILINI TO'LDIRISH MODALI
          (Faqat joylashuvdan ro'yxatdan o'tgan userlar uchun)
          Hech qanday SMS yo'q, Joylashuvingiz bormi degan joy yo'q!
          ======================================================== */}
      {showCompleteUserProfileModal && (
        <div 
          className="notif-modal-overlay location-register-modal-overlay" 
          onClick={() => setShowCompleteUserProfileModal(false)}
        >
          <div 
            className="notif-modal-card complete-profile-modal-card location-register-modal-card" 
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="notif-modal-close-btn"
              onClick={() => setShowCompleteUserProfileModal(false)}
            >
              <X size={18} />
            </button>

            <div className="notif-modal-header">
              <div className="notif-modal-badge-icon auth-warning-badge" style={{ background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8' }}>
                <UserPlus size={24} color="#38bdf8" />
              </div>
              <h3 className="notif-modal-title">Foydalanuvchi sifatida ro'yxatdan o'tish</h3>
              <p className="notif-modal-sub-text" style={{ margin: '4px 0 0', fontSize: '0.86rem' }}>
                Shaxsiy profilingiz uchun ism, familiya va telefon raqamingizni kiriting
              </p>
            </div>

            {completeUserError && (
              <div className="modern-auth-error-alert" style={{ margin: '14px 0 0' }}>
                <AlertCircle size={16} />
                <span>{completeUserError}</span>
              </div>
            )}

            <form onSubmit={handleCompleteUserProfileSubmit} className="modern-auth-form" style={{ marginTop: '16px' }}>
              <div className="modern-field-group">
                <label className="modern-field-label">Ismingiz *</label>
                <div className="modern-input-wrap">
                  <User size={18} className="modern-input-icon" />
                  <input 
                    type="text" 
                    placeholder="Masalan: Sardor" 
                    value={compUserForm.firstName}
                    onChange={e => setCompUserForm({ ...compUserForm, firstName: e.target.value.replace(/[0-9]/g, '') })}
                    className="modern-input-field"
                    autoFocus
                    required
                  />
                </div>
              </div>

              <div className="modern-field-group">
                <label className="modern-field-label">Familiyangiz *</label>
                <div className="modern-input-wrap">
                  <User size={18} className="modern-input-icon" />
                  <input 
                    type="text" 
                    placeholder="Masalan: Rahimov" 
                    value={compUserForm.lastName}
                    onChange={e => setCompUserForm({ ...compUserForm, lastName: e.target.value.replace(/[0-9]/g, '') })}
                    className="modern-input-field"
                    required
                  />
                </div>
              </div>

              <div className="modern-field-group">
                <label className="modern-field-label">Tug'ilgan sanangiz *</label>
                <div className="modern-dob-grid">
                  <div className="modern-input-wrap">
                    <input 
                      type="number" 
                      placeholder="Kun" 
                      value={compUserForm.bDay}
                      onChange={e => setCompUserForm({ ...compUserForm, bDay: e.target.value })}
                      min="1" 
                      max="31"
                      className="modern-input-field dob-input"
                      required
                    />
                  </div>
                  <div className="modern-input-wrap">
                    <input 
                      type="number" 
                      placeholder="Oy" 
                      value={compUserForm.bMonth}
                      onChange={e => setCompUserForm({ ...compUserForm, bMonth: e.target.value })}
                      min="1" 
                      max="12"
                      className="modern-input-field dob-input"
                      required
                    />
                  </div>
                  <div className="modern-input-wrap" style={{ flex: 1.3 }}>
                    <input 
                      type="number" 
                      placeholder="Yil (1995)" 
                      value={compUserForm.bYear}
                      onChange={e => setCompUserForm({ ...compUserForm, bYear: e.target.value })}
                      min="1900" 
                      max="2026"
                      className="modern-input-field dob-input"
                      required
                    />
                  </div>
                </div>
              </div>

              <div className="modern-field-group">
                <label className="modern-field-label">Telefon raqamingiz *</label>
                <div className="modern-input-wrap">
                  <Phone size={18} className="modern-input-icon text-sky-400" />
                  <input 
                    type="tel" 
                    placeholder="+998 90 123 45 67" 
                    value={compUserForm.phone}
                    onChange={e => setCompUserForm({ ...compUserForm, phone: formatUzPhone(e.target.value) })}
                    className="modern-input-field"
                    required
                  />
                </div>
              </div>

              <button type="submit" className="modern-auth-submit-btn" style={{ marginTop: '8px' }}>
                <CheckCircle2 size={18} />
                <span>Tasdiqlash</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================
          JOYLASHUV JOYLASh MODALI (Notifications / Settings kalakolchikdan)
          1. Joylashuv nomi, Mas'ul inson, Manzil, Parol, Telefon
          2. Asosiy rasm (va Tashlab ketish)
          SMS BORISHI SHART EMAS!
          ======================================================== */}
      {showLocationRegisterModal && (
        <div 
          className="notif-modal-overlay location-register-modal-overlay" 
          onClick={() => !isLocModalSubmitting && setShowLocationRegisterModal(false)}
        >
          <div 
            className="notif-modal-card location-register-modal-card" 
            onClick={(e) => e.stopPropagation()}
          >
            {/* Tepa-pastga surish indikatori (Drag Handle) */}
            <div className="notif-modal-drag-indicator-bar" />

            <button
              type="button"
              className="notif-modal-close-btn"
              disabled={isLocModalSubmitting}
              onClick={() => !isLocModalSubmitting && setShowLocationRegisterModal(false)}
              style={isLocModalSubmitting ? { opacity: 0.5, cursor: 'not-allowed' } : {}}
            >
              <X size={18} />
            </button>

            <div className="notif-modal-header">
              <div className="notif-modal-badge-icon" style={{ background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8' }}>
                <MapPin size={24} color="#38bdf8" />
              </div>
              <h3 className="notif-modal-title">Joylashuvlaringizning asosiy qismi</h3>
              <p className="notif-modal-sub-text" style={{ margin: '4px 0 0', fontSize: '0.86rem' }}>
                {locModalStep === 1 
                  ? "Boshqaruv profilingiz ma'lumotlarini kiriting" 
                  : "Joylashuvingiz uchun asosiy rasm qo'yib keting"}
              </p>
            </div>

            {/* Tushuntirish qismi (odamlar adashmasdan tushunishi uchun) */}
            {locModalStep === 1 && (
              <div 
                style={{
                  margin: '14px 0 6px',
                  padding: '12px 14px',
                  background: 'rgba(56, 189, 248, 0.08)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  borderRadius: '12px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  color: '#e2e8f0',
                  fontSize: '0.84rem',
                  lineHeight: '1.45',
                  textAlign: 'left',
                }}
              >
                <Info size={18} style={{ color: '#38bdf8', flexShrink: 0, marginTop: '2px' }} />
                <div>
                  <strong style={{ color: '#38bdf8', display: 'block', marginBottom: '2px', fontSize: '0.86rem' }}>
                    Muhim eslatma:
                  </strong>
                  Siz bu yerda avval registratsiyadan o'tib olasiz, shundan keyin o'zingizning haqiqiy yoqilg'i shahobchalaringizni xaritaga erkin qo'shish va narxlarini boshqarish huquqiga ega bo'lasiz.
                </div>
              </div>
            )}

            {locModalError && (
              <div className="modern-auth-error-alert" style={{ margin: '14px 0 0' }}>
                <AlertCircle size={16} />
                <span>{locModalError}</span>
              </div>
            )}

            {locModalStep === 1 && (
              <form onSubmit={handleLocationModalStep1Submit} className="modern-auth-form" style={{ marginTop: '16px' }}>
                <div className="modern-field-group">
                  <label className="modern-field-label">Joylashuv nomi *</label>
                  <div className="modern-input-wrap">
                    <Building2 size={18} className="modern-input-icon text-sky-400" />
                    <input 
                      type="text" 
                      placeholder="Masalan: Grand Metan Servis" 
                      value={locModalData.locationName}
                      onChange={e => setLocModalData({ ...locModalData, locationName: e.target.value })}
                      className="modern-input-field"
                      autoFocus
                      required
                    />
                  </div>
                </div>

                <div className="modern-field-group">
                  <label className="modern-field-label">Mas'ul inson ismi *</label>
                  <div className="modern-input-wrap">
                    <User size={18} className="modern-input-icon" />
                    <input 
                      type="text" 
                      placeholder="Masalan: Sardor Rahimov" 
                      value={locModalData.responsiblePerson}
                      onChange={e => setLocModalData({ ...locModalData, responsiblePerson: e.target.value })}
                      className="modern-input-field"
                      required
                    />
                  </div>
                </div>

                <div className="modern-field-group">
                  <label className="modern-field-label">Maxfiy parol *</label>
                  <div className="modern-input-wrap">
                    <Lock size={18} className="modern-input-icon" />
                    <input 
                      type={showLocModalPassword ? "text" : "password"} 
                      placeholder="Kamida 4 ta belgi" 
                      value={locModalData.password}
                      onChange={e => setLocModalData({ ...locModalData, password: e.target.value })}
                      className="modern-input-field"
                      required
                    />
                    <button 
                      type="button" 
                      className="modern-pwd-toggle-btn"
                      onClick={() => setShowLocModalPassword(!showLocModalPassword)}
                      aria-label="Parolni ko'rsatish/yashirish"
                    >
                      {showLocModalPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                <div className="modern-field-group">
                  <label className="modern-field-label">Joylashuv asosiy telefon raqami *</label>
                  <div className="modern-input-wrap">
                    <Phone size={18} className="modern-input-icon text-emerald-400" />
                    <input 
                      type="tel" 
                      placeholder="+998 90 123 45 67" 
                      value={locModalData.phone}
                      onChange={e => setLocModalData({ ...locModalData, phone: formatUzPhone(e.target.value) })}
                      className="modern-input-field"
                      required
                    />
                  </div>
                </div>

                <button type="submit" className="modern-auth-submit-btn" style={{ marginTop: '8px' }}>
                  <span>Davom etish</span>
                  <ArrowRight size={18} />
                </button>
              </form>
            )}

            {locModalStep === 2 && (
              <div className="modern-auth-form location-photo-step-form" style={{ marginTop: '16px' }}>
                <input 
                  type="file" 
                  ref={locModalFileInputRef} 
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = (ev) => {
                      setLocModalData({ ...locModalData, locationImage: ev.target.result });
                    };
                    reader.readAsDataURL(file);
                  }} 
                  accept="image/*" 
                  style={{ display: 'none' }} 
                />

                <div className="location-photo-picker-area">
                  {locModalData.locationImage ? (
                    <div className="location-photo-preview-wrap">
                      <img 
                        src={locModalData.locationImage} 
                        alt="Joylashuv rasmi" 
                        className="location-photo-preview-img" 
                      />
                      <div className="photo-preview-overlay-actions">
                        <button 
                          type="button" 
                          className="change-photo-btn"
                          onClick={() => locModalFileInputRef.current?.click()}
                        >
                          <Upload size={14} />
                          <span>Almashtirish</span>
                        </button>
                        <button 
                          type="button" 
                          className="remove-photo-btn"
                          onClick={() => setLocModalData({ ...locModalData, locationImage: null })}
                        >
                          <X size={14} />
                          <span>O'chirish</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div 
                      className="location-photo-upload-placeholder clickable"
                      onClick={() => locModalFileInputRef.current?.click()}
                    >
                      <div className="upload-arrow-circle">
                        <Upload size={22} color="#38bdf8" />
                      </div>
                      <span className="upload-main-text">Rasm yuklash uchun bosing</span>
                      <span className="upload-sub-text">PNG, JPG, WEBP (maksimal 5MB)</span>
                    </div>
                  )}
                </div>

                <div className="location-photo-actions-row" style={{ marginTop: '16px' }}>
                  <button 
                    type="button" 
                    className="location-skip-action-btn"
                    onClick={() => handleFinishLocationModalRegister(null)}
                    title="Rasmsiz davom etish"
                    disabled={isLocModalSubmitting}
                    style={isLocModalSubmitting ? { opacity: 0.6, cursor: 'not-allowed' } : {}}
                  >
                    <SkipForward size={16} />
                    <span>Tashlab ketish</span>
                  </button>

                  <button 
                    type="button" 
                    className="modern-auth-submit-btn flex-1"
                    onClick={() => handleFinishLocationModalRegister(locModalData.locationImage)}
                    disabled={isLocModalSubmitting}
                    style={isLocModalSubmitting ? { opacity: 0.85, cursor: 'not-allowed' } : {}}
                  >
                    {isLocModalSubmitting ? (
                      <>
                        <Loader2 size={18} className="spin-icon" />
                        <span>Tasdiqlanmoqda...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 size={18} />
                        <span>Tasdiqlash</span>
                      </>
                    )}
                  </button>
                </div>

                <button 
                  type="button" 
                  className="location-step-back-btn"
                  onClick={() => !isLocModalSubmitting && setLocModalStep(1)}
                  disabled={isLocModalSubmitting}
                  style={{ marginTop: '12px', textAlign: 'center', width: '100%', opacity: isLocModalSubmitting ? 0.5 : 1 }}
                >
                  ← Ma'lumotlarni o'zgartirish
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================
          JOYLASHUV MA'LUMOTLARINI O'ZGARTIRISH (TAHRIRLASH) MODALI
          Nom, mas'ul shaxs, telefon raqam va rasmni o'zgartirish
          ======================================================== */}
      {showEditLocationHeroModal && (
        <div 
          className="notif-modal-overlay location-register-modal-overlay location-edit-hero-modal-overlay" 
          onClick={() => setShowEditLocationHeroModal(false)}
        >
          <div 
            className="notif-modal-card location-register-modal-card location-edit-hero-modal-card" 
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="notif-modal-close-btn"
              onClick={() => setShowEditLocationHeroModal(false)}
            >
              <X size={18} />
            </button>

            <div className="notif-modal-header">
              <div className="notif-modal-badge-icon" style={{ background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8' }}>
                <Edit3 size={24} color="#38bdf8" />
              </div>
              <h3 className="notif-modal-title">Barcha joylashuvlar boshqarmasi</h3>
              <p className="notif-modal-sub-text" style={{ margin: '4px 0 0', fontSize: '0.86rem' }}>
                Boshqaruv nomi, mas'ul inson, telefon va asosiy karta rasmini tahrirlang
              </p>
            </div>

            {editLocationError && (
              <div className="modern-auth-error-alert" style={{ margin: '14px 0 0' }}>
                <AlertCircle size={16} />
                <span>{editLocationError}</span>
              </div>
            )}

            <form onSubmit={handleSaveEditLocationModal} className="modern-auth-form" style={{ marginTop: '16px' }}>
              {/* Asosiy rasm tanlash / almashtirish */}
              <div className="modern-field-group">
                <label className="modern-field-label">Karta rasmi (Asosiy foni)</label>
                <input 
                  type="file" 
                  ref={editLocationFileInputRef} 
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = (ev) => {
                      setEditLocationForm({ ...editLocationForm, locationImage: ev.target.result });
                    };
                    reader.readAsDataURL(file);
                  }} 
                  accept="image/*" 
                  style={{ display: 'none' }} 
                />

                <div className="location-photo-picker-area" style={{ marginTop: '4px' }}>
                  {editLocationForm.locationImage ? (
                    <div className="location-photo-preview-wrap">
                      <img 
                        src={editLocationForm.locationImage} 
                        alt="Boshqaruv karta rasmi" 
                        className="location-photo-preview-img" 
                      />
                      <div className="photo-preview-overlay-actions">
                        <button 
                          type="button" 
                          className="change-photo-btn"
                          onClick={() => editLocationFileInputRef.current?.click()}
                        >
                          <Upload size={14} />
                          <span>Almashtirish</span>
                        </button>
                        <button 
                          type="button" 
                          className="remove-photo-btn"
                          onClick={() => setEditLocationForm({ ...editLocationForm, locationImage: null })}
                        >
                          <X size={14} />
                          <span>O'chirish</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div 
                      className="location-photo-upload-placeholder clickable"
                      onClick={() => editLocationFileInputRef.current?.click()}
                      style={{ padding: '16px 12px' }}
                    >
                      <div className="upload-arrow-circle" style={{ width: '40px', height: '40px' }}>
                        <Upload size={20} color="#38bdf8" />
                      </div>
                      <span className="upload-main-text" style={{ fontSize: '0.88rem' }}>Karta uchun rasm yuklash</span>
                      <span className="upload-sub-text">PNG, JPG, WEBP (maksimal 5MB)</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Joylashuv / Boshqaruv nomi */}
              <div className="modern-field-group">
                <label className="modern-field-label">Boshqaruv / Brend nomi *</label>
                <div className="modern-input-wrap">
                  <Building2 size={18} className="modern-input-icon text-sky-400" />
                  <input 
                    type="text" 
                    placeholder="Masalan: Grand Metan Servis" 
                    value={editLocationForm.locationName}
                    onChange={e => setEditLocationForm({ ...editLocationForm, locationName: e.target.value })}
                    className="modern-input-field"
                    required
                  />
                </div>
              </div>

              {/* Mas'ul inson ismi */}
              <div className="modern-field-group">
                <label className="modern-field-label">Mas'ul inson ismi *</label>
                <div className="modern-input-wrap">
                  <User size={18} className="modern-input-icon" />
                  <input 
                    type="text" 
                    placeholder="Masalan: Sardor Rahimov" 
                    value={editLocationForm.responsiblePerson}
                    onChange={e => setEditLocationForm({ ...editLocationForm, responsiblePerson: e.target.value })}
                    className="modern-input-field"
                    required
                  />
                </div>
              </div>

              {/* Joylashuv asosiy telefoni */}
              <div className="modern-field-group">
                <label className="modern-field-label">Joylashuv asosiy telefon raqami *</label>
                <div className="modern-input-wrap">
                  <Phone size={18} className="modern-input-icon text-emerald-400" />
                  <input 
                    type="tel" 
                    placeholder="+998 90 123 45 67" 
                    value={editLocationForm.locationPhone}
                    onChange={e => setEditLocationForm({ ...editLocationForm, locationPhone: formatUzPhone(e.target.value) })}
                    className="modern-input-field"
                    required
                  />
                </div>
              </div>

              <div className="modern-form-actions-row" style={{ marginTop: '14px' }}>
                <button 
                  type="button" 
                  className="modern-auth-back-action-btn"
                  onClick={() => setShowEditLocationHeroModal(false)}
                >
                  Bekor qilish
                </button>
                <button type="submit" className="modern-auth-submit-btn flex-1">
                  <CheckCircle2 size={18} />
                  <span>Saqlash</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <BottomNav
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        onOpenSettings={() => setShowSettingsModal(true)}
        onOpenServices={() => handleTabChange("services")}
        isHiddenOnScroll={isMobileBottomNavHidden}
        badges={{
          settings:
            unreadNotifCount > 0
              ? unreadNotifCount
              : hasUnreadNotification
              ? 1
              : 0,
        }}
      />
    </div>
  );
}
