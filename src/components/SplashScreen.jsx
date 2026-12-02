import React, { useEffect, useLayoutEffect, useState, useRef } from 'react';
import './SplashScreen.css';

const SPLASH_LOGO_SRC = '/ax-app-icon-3d.jpg?v=20261129';

export default function SplashScreen({ onComplete }) {
  // Fazalar: 'center' (markazda erkin suzadi) -> 'docked' (sekin chapga surilib, yozuvlar silliq ochiladi) -> 'zooming' (katta bo'lib dasturga o'tadi)
  const [phase, setPhase] = useState('center');
  const [isMediaReady, setIsMediaReady] = useState(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const hasFinishedRef = useRef(false);
  const imgRef = useRef(null);
  const stageRef = useRef(null);
  const lockupRef = useRef(null);

  const safeComplete = () => {
    if (hasFinishedRef.current) return;
    hasFinishedRef.current = true;
    if (typeof onCompleteRef.current === 'function') {
      onCompleteRef.current();
    }
  };

  // Markazdan chapga siljish masofasini layout reflowsiz (faqat GPU transform bilan) hisoblash
  useLayoutEffect(() => {
    const updateCenterShift = () => {
      const stageEl = stageRef.current;
      const lockupEl = lockupRef.current;
      if (!stageEl || !lockupEl) return;
      const computed = window.getComputedStyle(stageEl);
      const gap = parseFloat(computed.columnGap || computed.gap) || 24;
      const lockupWidth = lockupEl.getBoundingClientRect().width;
      if (lockupWidth > 0) {
        stageEl.style.setProperty('--splash-center-shift', `${Math.round((gap + lockupWidth) / 2)}px`);
      }
    };

    updateCenterShift();
    let cancelled = false;
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (!cancelled) updateCenterShift();
      }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, []);

  // Rasm yuklanib va dekod bo'lguncha animatsiyani boshlamaslik (sekin internetda ko'rinib-ko'rinmay qolishini oldini oladi)
  useEffect(() => {
    let settled = false;
    let rafId = null;

    const markReady = () => {
      if (settled) return;
      settled = true;
      rafId = window.requestAnimationFrame(() => {
        setIsMediaReady(true);
      });
    };

    const imgEl = imgRef.current;
    const decodeAndMarkReady = () => {
      if (imgEl && typeof imgEl.decode === 'function') {
        Promise.race([
          imgEl.decode().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 250)),
        ]).finally(markReady);
      } else {
        markReady();
      }
    };

    if (imgEl && imgEl.complete) {
      if (imgEl.naturalWidth > 0) {
        decodeAndMarkReady();
      } else {
        markReady();
      }
    }

    const onImgLoad = () => decodeAndMarkReady();
    const onImgError = () => markReady();

    if (imgEl && !imgEl.complete) {
      imgEl.addEventListener('load', onImgLoad, { once: true });
      imgEl.addEventListener('error', onImgError, { once: true });
    }

    // Juda sekin yoki oflayn tarmoqda abadiy kutib qolmaslik uchun xavfsiz chegara
    const fallbackReadyTimer = setTimeout(markReady, 2200);

    return () => {
      settled = true;
      clearTimeout(fallbackReadyTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (imgEl) {
        imgEl.removeEventListener('load', onImgLoad);
        imgEl.removeEventListener('error', onImgError);
      }
    };
  }, []);

  // Fazalarni ketma-ket chizilgandan keyin o'tkazish: sekin telefonda ham barcha bosqichlar to'liq ko'rinadi
  useEffect(() => {
    if (!isMediaReady) return undefined;

    let cancelled = false;
    let raf1 = null;
    let raf2 = null;
    let timerId = null;

    const scheduleAfterPaint = (delayMs, fn) => {
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (!cancelled) {
            timerId = setTimeout(() => {
              if (!cancelled) fn();
            }, delayMs);
          }
        });
      });
    };

    if (phase === 'center') {
      // 1. Dastlab rasm markazda salobatli va erkin suzadi, 1.25 soniyada sekin chapga suriladi
      scheduleAfterPaint(1250, () => setPhase('docked'));
    } else if (phase === 'docked') {
      // 2. Brend bloki ochilgandan so'ng 1.65 soniya ko'rinib, portal zoom bosqichiga o'tadi
      scheduleAfterPaint(1650, () => setPhase('zooming'));
    } else if (phase === 'zooming') {
      // 3. 0.65 soniyalik zoom ortidan silliq ravishda dasturga kiradi
      timerId = setTimeout(() => {
        if (!cancelled) safeComplete();
      }, 650);
    }

    return () => {
      cancelled = true;
      if (raf1 !== null) window.cancelAnimationFrame(raf1);
      if (raf2 !== null) window.cancelAnimationFrame(raf2);
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [isMediaReady, phase]);

  // Favqulodda xavfsizlik (telefon qotib qolmasligi uchun)
  useEffect(() => {
    const emergencyTimer = setTimeout(() => {
      safeComplete();
    }, 9000);
    return () => clearTimeout(emergencyTimer);
  }, []);

  // Ekranni bir marta bosganda tezkor dasturga o'tish (Skip)
  const handleFastSkip = () => {
    setIsMediaReady(true);
    setPhase('zooming');
    setTimeout(() => {
      safeComplete();
    }, 200);
  };

  return (
    <div
      className={`splash-cinematic-screen ${isMediaReady ? 'is-ready' : 'is-waiting'} ${phase === 'zooming' ? 'is-zooming' : ''}`}
      onClick={handleFastSkip}
      role="button"
      tabIndex={0}
      title="Dasturga tezkor o'tish uchun bosing"
    >
      {/* 1. Orqa fon: Chuqur qora va to'lqinlanuvchi to'q ko'k nurlar */}
      <div className="splash-ambient-bg">
        <div className="splash-dark-overlay" />
        <div className="splash-deep-blue-glow glow-center" />
        <div className="splash-deep-blue-glow glow-bottom" />
        <div className="splash-deep-blue-glow glow-orbital" />
        <div className="splash-grid-mesh" />
      </div>

      {/* 2. Asosiy Animatsion Brend Sahnasi */}
      <div ref={stageRef} className={`splash-brand-stage stage-${phase}`}>
        {/* Metallik Uchburchak Emblem Logo (faqat rasmning o'zi, orqa fonsiz va ramkasiz) */}
        <div className="splash-emblem-wrap">
          <div className="splash-emblem-glow-behind" />
          <img
            ref={imgRef}
            src={SPLASH_LOGO_SRC}
            alt="AX-Map Emblem"
            className="splash-emblem-img"
            loading="eager"
            decoding="async"
            fetchPriority="high"
          />
        </div>

        {/* Sekin va mayin surilganda ochiladigan matnlar bloki */}
        <div ref={lockupRef} className="splash-text-lockup">
          {/* AX (To'q ko'k rangda, neon jilosi bilan) */}
          <div className="splash-title-ax">
            <span>AX</span>
            <div className="splash-ax-glow-underline" />
          </div>

          {/* Pastida MAP */}
          <div className="splash-title-map">
            <span className="map-text">MAP</span>
            <span className="map-dot">.uz</span>
          </div>

          {/* Nozik shior */}
          <div className="splash-sub-caption">AQLLI NAVIGATSIYA & METAN</div>
        </div>
      </div>

      {/* 3. Pastdagi nozik yuklanish chizig'i (sekin, ravon to'ladi) */}
      <div className="splash-cinematic-bottom">
        <div className="splash-cinematic-track">
          <div className="splash-cinematic-progress" />
        </div>
      </div>
    </div>
  );
}
