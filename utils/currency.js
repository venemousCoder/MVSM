const AppSettings = require('../models/AppSettings');

const DEFAULT_CURRENCY = 'NGN';
const CACHE_TTL_MS = 30 * 1000; // 30 seconds for multi-instance convergence

const SUPPORTED_CURRENCIES = {
  NGN: { code: 'NGN', name: 'Nigerian Naira', symbol: '₦', locale: 'en-NG' },
  USD: { code: 'USD', name: 'US Dollar', symbol: '$', locale: 'en-US' },
  GBP: { code: 'GBP', name: 'British Pound', symbol: '£', locale: 'en-GB' },
  EUR: { code: 'EUR', name: 'Euro', symbol: '€', locale: 'en-IE' },
  GHS: { code: 'GHS', name: 'Ghanaian Cedi', symbol: 'GH₵', locale: 'en-GH' }
};

const formatterCache = new Map();

let cachedCurrency = null;
let cacheExpiresAt = 0;

function isValidCurrency(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(SUPPORTED_CURRENCIES, code);
}

function getCurrencyConfig(code) {
  return SUPPORTED_CURRENCIES[isValidCurrency(code) ? code : DEFAULT_CURRENCY];
}

function getFormatter(code) {
  const validCode = isValidCurrency(code) ? code : DEFAULT_CURRENCY;
  if (!formatterCache.has(validCode)) {
    const { locale } = SUPPORTED_CURRENCIES[validCode];
    formatterCache.set(
      validCode,
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: validCode,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })
    );
  }
  return formatterCache.get(validCode);
}

/**
 * Format a numeric amount using Intl.NumberFormat.
 * Falls back to active cached currency or DEFAULT_CURRENCY when currencyCode is omitted.
 */
function formatCurrency(amount, currencyCode) {
  const numericAmount = Number(amount);
  const safeAmount = Number.isFinite(numericAmount) ? numericAmount : 0;
  const code = isValidCurrency(currencyCode)
    ? currencyCode
    : (cachedCurrency || DEFAULT_CURRENCY);
  return getFormatter(code).format(safeAmount);
}

function invalidateCurrencyCache() {
  cachedCurrency = null;
  cacheExpiresAt = 0;
}

/**
 * Get the active global currency code from in-memory cache or MongoDB.
 * Uses upsert on the singleton document so fresh databases initialize cleanly.
 */
async function getActiveCurrency() {
  const now = Date.now();
  if (cachedCurrency && now < cacheExpiresAt) {
    return cachedCurrency;
  }

  try {
    let settings = await AppSettings.findOne({ key: 'global' }).lean();
    if (!settings) {
      settings = await AppSettings.findOneAndUpdate(
        { key: 'global' },
        { $setOnInsert: { key: 'global', currency: DEFAULT_CURRENCY } },
        { upsert: true, new: true }
      ).lean();
    }

    const code = settings && isValidCurrency(settings.currency) ? settings.currency : DEFAULT_CURRENCY;
    cachedCurrency = code;
    cacheExpiresAt = now + CACHE_TTL_MS;
    return code;
  } catch (err) {
    console.error('Error loading global currency setting:', err);
    return cachedCurrency || DEFAULT_CURRENCY;
  }
}

/**
 * Update the singleton global currency setting and immediately refresh the local cache.
 */
async function updateActiveCurrency(currencyCode, adminUserId) {
  if (!isValidCurrency(currencyCode)) {
    throw new Error(`Unsupported currency code: ${currencyCode}`);
  }

  const updated = await AppSettings.findOneAndUpdate(
    { key: 'global' },
    {
      $set: {
        currency: currencyCode,
        updatedBy: adminUserId || undefined,
        updatedAt: new Date()
      },
      $setOnInsert: { key: 'global' }
    },
    { upsert: true, new: true, runValidators: true }
  ).lean();

  cachedCurrency = updated.currency;
  cacheExpiresAt = Date.now() + CACHE_TTL_MS;
  return updated;
}

module.exports = {
  DEFAULT_CURRENCY,
  SUPPORTED_CURRENCIES,
  isValidCurrency,
  getCurrencyConfig,
  formatCurrency,
  getActiveCurrency,
  updateActiveCurrency,
  invalidateCurrencyCache
};
