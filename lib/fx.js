export const SUPPORTED_CURRENCIES = [
  { code: 'HKD', name: 'Hong Kong Dollar', symbol: 'HK$', decimals: 2, flag: 'HK' },
  { code: 'USD', name: 'US Dollar', symbol: 'US$', decimals: 2, flag: 'US' },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥', decimals: 0, flag: 'JP' },
  { code: 'TWD', name: 'New Taiwan Dollar', symbol: 'NT$', decimals: 0, flag: 'TW' },
  { code: 'CNY', name: 'Chinese Yuan', symbol: 'CN¥', decimals: 2, flag: 'CN' },
  { code: 'GBP', name: 'British Pound', symbol: '£', decimals: 2, flag: 'GB' },
  { code: 'EUR', name: 'Euro', symbol: '€', decimals: 2, flag: 'EU' },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', decimals: 2, flag: 'SG' },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', decimals: 2, flag: 'AU' },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'C$', decimals: 2, flag: 'CA' },
  { code: 'KRW', name: 'South Korean Won', symbol: '₩', decimals: 0, flag: 'KR' },
  { code: 'THB', name: 'Thai Baht', symbol: '฿', decimals: 2, flag: 'TH' },
];

export const CURRENCY_MAP = Object.fromEntries(SUPPORTED_CURRENCIES.map((c) => [c.code, c]));

/**
 * Rates express: 1 HKD = X <CURRENCY>
 * Baseline mid-market fallback rates (used only if live FX fetch is unavailable offline).
 */
export const FALLBACK_RATES_PER_HKD = {
  HKD: 1.0,
  USD: 0.1285,
  JPY: 19.65,
  TWD: 4.18,
  CNY: 0.931,
  GBP: 0.1018,
  EUR: 0.1225,
  SGD: 0.1738,
  AUD: 0.2045,
  CAD: 0.1842,
  KRW: 186.5,
  THB: 4.41,
};

/**
 * Returns how many HKD equals 1 unit of `currency`.
 * Example: if 1 HKD = 0.1285 USD, then 1 USD = 7.78210117 HKD.
 */
export function getFxRateToHkd(currency, ratesPerHkd = FALLBACK_RATES_PER_HKD) {
  const code = String(currency || 'HKD').toUpperCase();
  if (code === 'HKD') return 1.0;
  const perHkd = Number(ratesPerHkd?.[code] ?? FALLBACK_RATES_PER_HKD[code]);
  if (!Number.isFinite(perHkd) || perHkd <= 0) {
    throw new Error(`Unsupported currency: ${code}`);
  }
  return Number((1 / perHkd).toFixed(8));
}

/**
 * Converts an expense amount stored in integer hundredths (`amountCents`)
 * of `currency` into HKD integer cents using the locked `fxRateToHkd`.
 * Note: For consistency across all currencies, `amountCents` always represents
 * amount * 100 (e.g., 1000 JPY => 100000 minor units internally, or HK$10.50 => 1050).
 */
export function convertToHkdCents(amountCents, fxRateToHkd) {
  if (!Number.isInteger(amountCents) || amountCents < 0) {
    throw new Error('amountCents must be a non-negative integer.');
  }
  if (!Number.isFinite(fxRateToHkd) || fxRateToHkd <= 0) {
    throw new Error('fxRateToHkd must be a positive number.');
  }
  return Math.round(amountCents * fxRateToHkd);
}

/**
 * Converts an HKD cents balance into another display currency using latest `ratesPerHkd`.
 */
export function convertFromHkdCents(hkdCents, targetCurrency, ratesPerHkd = FALLBACK_RATES_PER_HKD) {
  const code = String(targetCurrency || 'HKD').toUpperCase();
  if (code === 'HKD') return hkdCents;
  const perHkd = Number(ratesPerHkd?.[code] ?? FALLBACK_RATES_PER_HKD[code]);
  if (!Number.isFinite(perHkd) || perHkd <= 0) return hkdCents;
  return Math.round(hkdCents * perHkd);
}

export function formatCents(cents, currency = 'HKD') {
  const meta = CURRENCY_MAP[currency] || CURRENCY_MAP.HKD;
  const sign = cents < 0 ? '-' : '';
  const absMajor = Math.abs(cents) / 100;
  const formatted = absMajor.toLocaleString('en-HK', {
    minimumFractionDigits: meta.decimals,
    maximumFractionDigits: meta.decimals,
  });
  return `${sign}${meta.symbol}${formatted}`;
}

export const FX_REFRESH_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

export function getNextFxRefreshIso(fromDate = new Date()) {
  return new Date(fromDate.getTime() + FX_REFRESH_INTERVAL_MS).toISOString();
}

export function isFxRateStale(fetchedAt, nowMs = Date.now()) {
  if (!fetchedAt) return true;
  const ts = new Date(fetchedAt).getTime();
  if (!Number.isFinite(ts)) return true;
  return nowMs - ts >= FX_REFRESH_INTERVAL_MS;
}

export function getNextMondayUtcIso(fromDate = new Date()) {
  const d = new Date(fromDate.getTime());
  const day = d.getUTCDay(); // 0 = Sun, 1 = Mon
  const daysUntilNextMonday = day === 1 ? 7 : (8 - day) % 7 || 7;
  d.setUTCDate(d.getUTCDate() + daysUntilNextMonday);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * Fetches live mid-market FX rates (HKD base) for automatic 30-minute server-side refresh
 * and scheduled cron fallback. Tries Open ExchangeRate API first, then Frankfurter (ECB),
 * and falls back cleanly to baseline rates if offline.
 */
export async function fetchWeeklyFxRates() {
  const wanted = SUPPORTED_CURRENCIES.map((c) => c.code);
  const now = new Date();
  const nowIso = now.toISOString();
  const nextRefreshAt = getNextFxRefreshIso(now);

  const extractRates = (rawRates) => {
    const out = { HKD: 1.0 };
    for (const code of wanted) {
      if (code === 'HKD') continue;
      const val = Number(rawRates?.[code]);
      if (Number.isFinite(val) && val > 0) {
        out[code] = Number(val.toFixed(6));
      } else {
        out[code] = FALLBACK_RATES_PER_HKD[code];
      }
    }
    return out;
  };

  // Source 1: open.er-api.com (no API key, covers all 12 currencies including TWD/HKD/CNY)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch('https://open.er-api.com/v6/latest/HKD', {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data?.result === 'success' && data?.rates) {
        return {
          baseCurrency: 'HKD',
          rates: extractRates(data.rates),
          source: 'Live Mid-Market FX (ExchangeRate-API)',
          fetchedAt: nowIso,
          nextRefreshAt,
          live: true,
        };
      }
    }
  } catch {
    // Fall through to secondary provider
  }

  // Source 2: Frankfurter (ECB mid-market feed)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch('https://api.frankfurter.dev/v1/latest?base=HKD', {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    clearTimeout(timer);
    if (res.ok) {
      const data = await res.json();
      if (data?.rates) {
        return {
          baseCurrency: 'HKD',
          rates: extractRates(data.rates),
          source: 'Live ECB Mid-Market FX (Frankfurter)',
          fetchedAt: nowIso,
          nextRefreshAt,
          live: true,
        };
      }
    }
  } catch {
    // Fall through to offline baseline
  }

  return {
    baseCurrency: 'HKD',
    rates: { ...FALLBACK_RATES_PER_HKD },
    source: 'Cached HKD Reference Rates (Offline Sandbox)',
    fetchedAt: nowIso,
    nextRefreshAt,
    live: false,
  };
}
