import { stationMatchesFuel, getStationBenzinPrices } from './fuel.js';

const CYRILLIC_TO_LATIN_MAP = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo',
  ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u',
  ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '',
  ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o', қ: 'q',
  ғ: 'g', ҳ: 'h',
};

const FUEL_ALIAS_TERMS = [
  { term: 'benzin', keys: ['benzin', 'a80', 'ai80', 'a90', 'ai90', 'a92', 'ai92', 'a95', 'ai95', 'a98', 'ai98', 'a100', 'ai100'], fuel: 'benzin' },
  { term: 'metan', keys: ['metan', 'cng'], fuel: 'metan' },
  { term: 'propan', keys: ['propan', 'lpg'], fuel: 'propan' },
  { term: 'gaz', keys: ['gaz'], fuel: 'gaz' },
  { term: 'elektr', keys: ['elektr', 'tok', 'ev', 'zaryad', 'elektromobil'], fuel: 'elektr' },
];

/**
 * Normalizes Latin/Cyrillic/Uzbek apostrophe variants cleanly for matching.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSearchText(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let out = '';
  const lower = raw.toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    if (CYRILLIC_TO_LATIN_MAP[ch] !== undefined) {
      out += CYRILLIC_TO_LATIN_MAP[ch];
    } else if (
      ch === "'" ||
      ch === '’' ||
      ch === '‘' ||
      ch === '`' ||
      ch === 'ʻ' ||
      ch === 'ʼ'
    ) {
      // Drop Uzbek modifier apostrophes cleanly so o'/o and g'/g always match
      continue;
    } else {
      out += ch;
    }
  }
  return out
    .replace(/[-_.,/\\()[\]{}:;!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collapseRepeats(str) {
  return str.replace(/(.)\1+/g, '$1');
}

function normalizePhoneticHx(str) {
  return str.replace(/x/g, 'h').replace(/k/g, 'q');
}

/**
 * Optimal string alignment (Damerau-Levenshtein) distance treating adjacent swaps as 1 edit.
 */
function damerauLevenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (a === b) return 0;

  const dp = Array.from({ length: m + 1 }, () => new Int16Array(n + 1));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ai === b.charCodeAt(j - 1) ? 0 : 1;
      let val = dp[i - 1][j] + 1;
      const ins = dp[i][j - 1] + 1;
      const sub = dp[i - 1][j - 1] + cost;
      if (ins < val) val = ins;
      if (sub < val) val = sub;
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        const trans = dp[i - 2][j - 2] + 1;
        if (trans < val) val = trans;
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

/**
 * Checks whether all characters of `qWord` appear in `target` in order within a tight span.
 * Helps match dropped letters like "sfof" / "shff" -> "shaffof" or "mtn" -> "metan".
 */
function orderedSubsequenceRatio(qWord, target) {
  if (!qWord || !target || qWord.length > target.length) return 0;
  let qi = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  for (let ti = 0; ti < target.length && qi < qWord.length; ti++) {
    if (target.charCodeAt(ti) === qWord.charCodeAt(qi)) {
      if (firstIdx === -1) firstIdx = ti;
      lastIdx = ti;
      qi += 1;
    }
  }
  if (qi < qWord.length) return 0;
  // For short queries require first char or tight span to avoid false positives
  if (qWord.length <= 3 && firstIdx > 1) return 0;
  const span = Math.max(1, lastIdx - firstIdx + 1);
  return qWord.length / span;
}

function getStationFuelKeywords(station) {
  const parts = [];
  for (const entry of FUEL_ALIAS_TERMS) {
    if (stationMatchesFuel(station, entry.fuel)) {
      parts.push(...entry.keys);
    }
  }
  if (stationMatchesFuel(station, 'benzin')) {
    const grades = getStationBenzinPrices(station);
    for (const g of grades) {
      if (g?.id) parts.push(g.id);
      if (g?.label) parts.push(g.label);
    }
  }
  return parts.join(' ');
}

function maxEditsForLength(len) {
  if (len <= 2) return 0;
  if (len === 3) return 1;
  if (len <= 5) return 2;
  return Math.min(3, Math.floor(len * 0.4));
}

function scoreWordAgainstField(qWord, qCollapsed, qPhonetic, fieldNorm, fieldCollapsed, weight) {
  if (!fieldNorm) return { score: 0, isDirect: false };

  const tokens = fieldNorm.split(' ').filter(Boolean);

  // 1. Single-character instant word-start matching (e.g. "S" -> "Shaffof", "Sergeli")
  if (qWord.length === 1) {
    if (fieldNorm.startsWith(qWord)) {
      return { score: 100 * weight, isDirect: true };
    }
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].startsWith(qWord)) {
        return { score: 92 * weight, isDirect: true };
      }
    }
    return { score: 0, isDirect: false };
  }

  if (fieldNorm === qWord || fieldCollapsed === qCollapsed) {
    return { score: 100 * weight, isDirect: true };
  }
  if (fieldNorm.startsWith(qWord) || fieldCollapsed.startsWith(qCollapsed)) {
    return { score: 96 * weight, isDirect: true };
  }

  let bestScore = 0;
  let bestDirect = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const tokCollapsed = collapseRepeats(tok);

    if (tok === qWord || tokCollapsed === qCollapsed) {
      return { score: 98 * weight, isDirect: true };
    }
    if (tok.startsWith(qWord) || tokCollapsed.startsWith(qCollapsed)) {
      const s = 90 * weight;
      if (s > bestScore) {
        bestScore = s;
        bestDirect = true;
      }
      continue;
    }
    if (tok.includes(qWord) || tokCollapsed.includes(qCollapsed)) {
      const s = 82 * weight;
      if (s > bestScore) {
        bestScore = s;
        bestDirect = true;
      }
      continue;
    }

    // Phonetic h/x or k/q prefix/exact tolerance
    const tokPhonetic = normalizePhoneticHx(tokCollapsed);
    if (tokPhonetic.startsWith(qPhonetic) || tokPhonetic.includes(qPhonetic)) {
      const s = 78 * weight;
      if (s > bestScore) {
        bestScore = s;
        bestDirect = true;
      }
      continue;
    }

    // Fuzzy typo & missing-letter tolerance for 3+ characters
    if (qWord.length >= 3) {
      const allowedEdits = maxEditsForLength(qWord.length);

      // Compare against full token AND prefix window for partial-word typing
      const prefixCandidate = tok.length > qWord.length + 1
        ? tok.slice(0, qWord.length + 1)
        : tok;
      const prefixCollapsed = tokCollapsed.length > qCollapsed.length + 1
        ? tokCollapsed.slice(0, qCollapsed.length + 1)
        : tokCollapsed;

      const distFull = damerauLevenshtein(qCollapsed, tokCollapsed);
      const distPrefix = damerauLevenshtein(qWord, prefixCandidate);
      const distCollapsedPrefix = damerauLevenshtein(qCollapsed, prefixCollapsed);
      const bestDist = Math.min(distFull, distPrefix, distCollapsedPrefix);

      // Guard 3-char queries so 1-char mismatch requires either shared prefix or 2+ chars aligned
      const passesThreeCharGuard =
        qWord.length > 3 ||
        qWord[0] === tok[0] ||
        orderedSubsequenceRatio(qWord, tok) >= 0.5;

      if (bestDist <= allowedEdits && passesThreeCharGuard) {
        const denom = Math.max(qCollapsed.length, Math.min(tokCollapsed.length, qCollapsed.length + 2));
        const similarity = Math.max(0, 1 - bestDist / denom);
        if (similarity >= 0.48) {
          const fuzzyScore = (48 + similarity * 26) * weight;
          if (fuzzyScore > bestScore) {
            bestScore = fuzzyScore;
          }
        }
      }

      // Ordered character subsequence match (e.g. "shff", "sfof" -> "shaffof")
      const subseqRatio = Math.max(
        orderedSubsequenceRatio(qWord, tok),
        orderedSubsequenceRatio(qCollapsed, tokCollapsed)
      );
      if (subseqRatio >= 0.52) {
        const subScore = (46 + subseqRatio * 24) * weight;
        if (subScore > bestScore) {
          bestScore = subScore;
        }
      }
    }
  }

  // Fallback substring across field boundaries (e.g. multi-word phrase match)
  if (!bestDirect && (fieldNorm.includes(qWord) || fieldCollapsed.includes(qCollapsed))) {
    const s = 80 * weight;
    if (s > bestScore) {
      bestScore = s;
      bestDirect = true;
    }
  }

  return { score: bestScore, isDirect: bestDirect };
}

/**
 * Scores a station against a search query. Returns `{ score, isDirect }`.
 * Score 0 means the station does not match.
 * @param {object} station
 * @param {string} rawQuery
 * @returns {{ score: number, isDirect: boolean }}
 */
export function scoreStationSearch(station, rawQuery) {
  if (!station || typeof station !== 'object') {
    return { score: 0, isDirect: false };
  }
  const qNorm = normalizeSearchText(rawQuery);
  if (!qNorm) {
    return { score: 100, isDirect: true };
  }

  const fields = [
    { raw: station.name || '', weight: 1.0 },
    { raw: station.brand || '', weight: 0.94 },
    { raw: station.address || '', weight: 0.88 },
    { raw: station.city || '', weight: 0.86 },
    { raw: getStationFuelKeywords(station), weight: 0.84 },
  ];

  const preparedFields = fields
    .map((f) => {
      const norm = normalizeSearchText(f.raw);
      return {
        norm,
        collapsed: collapseRepeats(norm),
        weight: f.weight,
      };
    })
    .filter((f) => f.norm.length > 0);

  if (preparedFields.length === 0) {
    return { score: 0, isDirect: false };
  }

  // Check whole phrase match first across combined fields (2+ chars only)
  const qCollapsedWhole = collapseRepeats(qNorm);
  const qPhoneticWhole = normalizePhoneticHx(qCollapsedWhole);
  let phraseBestScore = 0;
  let phraseDirect = false;

  if (qNorm.length >= 2) {
    for (let i = 0; i < preparedFields.length; i++) {
      const f = preparedFields[i];
      if (f.norm.startsWith(qNorm) || f.collapsed.startsWith(qCollapsedWhole)) {
        const s = 98 * f.weight;
        if (s > phraseBestScore) {
          phraseBestScore = s;
          phraseDirect = true;
        }
      } else if (f.norm.includes(qNorm) || f.collapsed.includes(qCollapsedWhole)) {
        const s = 86 * f.weight;
        if (s > phraseBestScore) {
          phraseBestScore = s;
          phraseDirect = true;
        }
      }
    }
  }

  const qWords = qNorm.split(' ').filter(Boolean);
  if (qWords.length === 1) {
    const qw = qWords[0];
    let bestScore = phraseBestScore;
    let isDirect = phraseDirect;

    for (let i = 0; i < preparedFields.length; i++) {
      const f = preparedFields[i];
      const res = scoreWordAgainstField(
        qw,
        qCollapsedWhole,
        qPhoneticWhole,
        f.norm,
        f.collapsed,
        f.weight
      );
      if (res.score > bestScore) {
        bestScore = res.score;
      }
      if (res.isDirect) {
        isDirect = true;
      }
    }
    return { score: bestScore, isDirect };
  }

  // Multi-word query: every word must match cleanly in at least one station field
  let totalScore = 0;
  let allDirect = true;
  for (let w = 0; w < qWords.length; w++) {
    const qw = qWords[w];
    const qwCollapsed = collapseRepeats(qw);
    const qwPhonetic = normalizePhoneticHx(qwCollapsed);
    let wordBest = 0;
    let wordDirect = false;

    for (let i = 0; i < preparedFields.length; i++) {
      const f = preparedFields[i];
      const res = scoreWordAgainstField(qw, qwCollapsed, qwPhonetic, f.norm, f.collapsed, f.weight);
      if (res.score > wordBest) wordBest = res.score;
      if (res.isDirect) wordDirect = true;
    }

    if (wordBest <= 0) {
      return { score: 0, isDirect: false };
    }
    totalScore += wordBest;
    if (!wordDirect) allDirect = false;
  }

  const avgScore = totalScore / qWords.length;
  return {
    score: Math.max(phraseBestScore, avgScore),
    isDirect: phraseDirect || allDirect,
  };
}

/**
 * Comparator for active search results.
 * When real user geolocation is granted, nearest matches rank first (direct matches ahead of loose fuzzy).
 * Without geolocation permission, ranks purely by relevance score descending.
 */
export function compareSearchedStations(a, b, { hasRealLocation = false } = {}) {
  const aDirect = a?.searchIsDirect ? 1 : 0;
  const bDirect = b?.searchIsDirect ? 1 : 0;

  if (hasRealLocation) {
    if (aDirect !== bDirect) return bDirect - aDirect;

    const aHasCoords = Number.isFinite(Number(a?.lat)) && Number.isFinite(Number(a?.lng)) && Number(a?.lat) !== 0;
    const bHasCoords = Number.isFinite(Number(b?.lat)) && Number.isFinite(Number(b?.lng)) && Number(b?.lat) !== 0;
    const distA = aHasCoords ? (Number(a.calculatedDistance ?? a.distanceKm) || 0) : Infinity;
    const distB = bHasCoords ? (Number(b.calculatedDistance ?? b.distanceKm) || 0) : Infinity;

    if (distA !== distB) return distA - distB;
    const scoreDiff = (b?.searchScore || 0) - (a?.searchScore || 0);
    if (scoreDiff !== 0) return scoreDiff;
  } else {
    const scoreDiff = (b?.searchScore || 0) - (a?.searchScore || 0);
    if (Math.abs(scoreDiff) > 0.01) return scoreDiff;
    if (aDirect !== bDirect) return bDirect - aDirect;
  }

  const rDiff = (Number(b?.rating) || 0) - (Number(a?.rating) || 0);
  if (rDiff !== 0) return rDiff;
  return String(a?.name || '').localeCompare(String(b?.name || ''));
}
