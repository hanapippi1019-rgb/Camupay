// 称号の定義と、各機能から共有する進捗ヘルパー
// 称号を追加するときは、まずここに定義を追加してください。

const numberOrZero = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;

export function getTitleStats(user) {
  return user?.titleStats && typeof user.titleStats === 'object'
    ? user.titleStats
    : {};
}

export function localDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function localMonthKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function addMonthlySpending(user, amount, at = Date.now()) {
  const stats = { ...getTitleStats(user) };
  const monthlySpending = { ...(stats.monthlySpending || {}) };
  const month = localMonthKey(at);
  monthlySpending[month] = Math.round((numberOrZero(monthlySpending[month]) + numberOrZero(amount)) * 100) / 100;

  // 長期間使われていない古い月の記録は残しすぎない
  stats.monthlySpending = Object.fromEntries(
    Object.entries(monthlySpending).sort(([a], [b]) => a.localeCompare(b)).slice(-12)
  );
  return stats;
}

export function addDailyTrade(user, at = Date.now()) {
  const stats = { ...getTitleStats(user) };
  const dailyTradeCounts = { ...(stats.dailyTradeCounts || {}) };
  const date = localDateKey(at);
  dailyTradeCounts[date] = numberOrZero(dailyTradeCounts[date]) + 1;
  stats.dailyTradeCounts = Object.fromEntries(
    Object.entries(dailyTradeCounts).sort(([a], [b]) => a.localeCompare(b)).slice(-90)
  );
  return stats;
}

export function addAttendanceDay(user, at = Date.now()) {
  const stats = { ...getTitleStats(user) };
  const today = localDateKey(at);
  const yesterday = localDateKey(new Date(new Date(at).getTime() - 24 * 60 * 60 * 1000));
  const previousDate = stats.attendanceLastDate || '';
  const currentStreak = previousDate === yesterday
    ? numberOrZero(stats.attendanceStreak) + 1
    : 1;

  stats.attendanceLastDate = today;
  stats.attendanceStreak = currentStreak;
  stats.maxAttendanceStreak = Math.max(numberOrZero(stats.maxAttendanceStreak), currentStreak);
  return stats;
}

function maxObjectValue(value) {
  if (!value || typeof value !== 'object') return 0;
  return Object.values(value).reduce((max, item) => Math.max(max, numberOrZero(item)), 0);
}

function isVipHistory(user) {
  return Boolean(
    user?.trialVipUsed ||
    user?.premiumType ||
    user?.isPremium === true ||
    user?.vip === true ||
    user?.premiumExpireAt
  );
}

export const TITLE_DEFINITIONS = [
  {
    id: 'big_spender', genre: '送金', name: '太っ腹', icon: '💸', rarity: 'SR', available: true,
    condition: '送金を累計20回以上送る', target: 20, unit: '回',
    progress: user => ({ current: numberOrZero(getTitleStats(user).sentMoneyCount), target: 20, unit: '回' }),
    unlock: user => numberOrZero(getTitleStats(user).sentMoneyCount) >= 20
  },
  {
    id: 'work_pro', genre: 'ホシリワ', name: 'しごでき', icon: '🧰', rarity: 'SR', available: true,
    condition: '依頼を10回こなす', target: 10, unit: '回',
    progress: user => ({ current: numberOrZero(getTitleStats(user).hoshiriwaCompletedCount), target: 10, unit: '回' }),
    unlock: user => numberOrZero(getTitleStats(user).hoshiriwaCompletedCount) >= 10
  },
  {
    id: 'popular', genre: 'ホシリワ', name: '人気者', icon: '🌟', rarity: 'SSR', available: true,
    condition: '異なる5人以上から平均4以上の評価をもらう', target: 5, unit: '人',
    progress: user => {
      const stats = getTitleStats(user);
      const raters = Array.isArray(stats.ratingRaters) ? [...new Set(stats.ratingRaters)] : [];
      const average = numberOrZero(user?.ratingAverage);
      return {
        current: raters.length,
        target: 5,
        unit: '人',
        detail: `平均評価 ${average.toFixed(1)} / 4.0以上`
      };
    },
    unlock: user => {
      const stats = getTitleStats(user);
      const raters = Array.isArray(stats.ratingRaters) ? [...new Set(stats.ratingRaters)] : [];
      return raters.length >= 5 && numberOrZero(user?.ratingAverage) >= 4;
    }
  },
  {
    id: 'jackpot', genre: '宝くじ', name: '一攫千金', icon: '🎯', rarity: 'USSR☭', available: true,
    condition: '1等か2等を当てる', target: 1, unit: '回',
    progress: (user, extras = {}) => ({
      current: getTitleStats(user).lotteryHighPrizeWon || extras.lotteryHighPrizeWon ? 1 : 0,
      target: 1, unit: '回'
    }),
    unlock: (user, extras = {}) => Boolean(getTitleStats(user).lotteryHighPrizeWon || extras.lotteryHighPrizeWon)
  },
  {
    id: 'investor', genre: '株式市場', name: '投資家', icon: '📊', rarity: 'SSR', available: true,
    condition: '保有株の評価額合計が30万円以上', target: 300000, unit: '円',
    progress: (user, extras = {}) => ({
      current: Math.max(
        numberOrZero(extras.holdingsValue),
        numberOrZero(getTitleStats(user).maxHoldingsValue)
      ),
      target: 300000, unit: '円'
    }),
    unlock: (user, extras = {}) => Math.max(
      numberOrZero(extras.holdingsValue),
      numberOrZero(getTitleStats(user).maxHoldingsValue)
    ) >= 300000
  },
  {
    id: 'day_trader', genre: '株式市場', name: 'デイトレーダー', icon: '⚡', rarity: 'SR', available: true,
    condition: '1日のうちに5回以上売買する', target: 5, unit: '回',
    progress: user => ({ current: maxObjectValue(getTitleStats(user).dailyTradeCounts), target: 5, unit: '回' }),
    unlock: user => maxObjectValue(getTitleStats(user).dailyTradeCounts) >= 5
  },
  {
    id: 'millionaire', genre: '資産・ランキング', name: '億万長者', icon: '👑', rarity: 'UR', available: false,
    condition: '月末時点でランキング1位', target: 1, unit: '回',
    progress: user => ({ current: getTitleStats(user).monthlyRankOne ? 1 : 0, target: 1, unit: '回' }),
    unlock: user => Boolean(getTitleStats(user).monthlyRankOne)
  },
  {
    id: 'big_spender_month', genre: '資産・ランキング', name: '圧倒的豪遊', icon: '🛍️', rarity: 'SSR', available: true,
    condition: '1ヶ月以内に1000かむ以上使う（企業購入は円÷10000）', target: 1000, unit: 'かむ',
    progress: user => ({ current: maxObjectValue(getTitleStats(user).monthlySpending), target: 1000, unit: 'かむ' }),
    unlock: user => maxObjectValue(getTitleStats(user).monthlySpending) >= 1000
  },
  {
    id: 'perfect_attendance', genre: '継続', name: '皆勤賞', icon: '📅', rarity: 'R', available: true,
    condition: '登校ボーナスを5日連続で受け取る', target: 5, unit: '日',
    progress: user => ({ current: numberOrZero(getTitleStats(user).maxAttendanceStreak), target: 5, unit: '日' }),
    unlock: user => numberOrZero(getTitleStats(user).maxAttendanceStreak) >= 5
  },
  {
    id: 'vip_member', genre: 'VIP', name: 'VIP会員', icon: '💎', rarity: 'R', available: true,
    condition: 'VIPに加入したことがある（トライアルでも可）', target: 1, unit: '回',
    progress: user => ({ current: isVipHistory(user) ? 1 : 0, target: 1, unit: '回' }),
    unlock: user => isVipHistory(user)
  }
];

export const RARITY_DEFINITIONS = [
  { id: 'USSR☭', label: '特別', order: 0 },
  { id: 'UR', label: '伝説級', order: 1 },
  { id: 'SSR', label: '激レア', order: 2 },
  { id: 'SR', label: 'スーパーレア', order: 3 },
  { id: 'R', label: 'レア', order: 4 },
  { id: 'N', label: 'ノーマル', order: 5 }
];

export function getTitleById(id) {
  return TITLE_DEFINITIONS.find(title => title.id === id) || null;
}

export function isTitleUnlocked(titleOrId, user, extras = {}) {
  const title = typeof titleOrId === 'string' ? getTitleById(titleOrId) : titleOrId;
  if (!title || !title.available) return false;
  if (Array.isArray(user?.unlockedTitles) && user.unlockedTitles.includes(title.id)) return true;
  return Boolean(title.unlock(user, extras));
}

export function getUnlockedTitleIds(user, extras = {}) {
  const saved = Array.isArray(user?.unlockedTitles) ? user.unlockedTitles : [];
  const unlocked = TITLE_DEFINITIONS
    .filter(title => title.available && (saved.includes(title.id) || title.unlock(user, extras)))
    .map(title => title.id);
  return [...new Set(unlocked)];
}

export function getTitleProgress(titleOrId, user, extras = {}) {
  const title = typeof titleOrId === 'string' ? getTitleById(titleOrId) : titleOrId;
  if (!title) return { current: 0, target: 1, unit: '' };
  return title.progress(user, extras);
}

export function getEquippedTitle(user, extras = {}) {
  const id = user?.equippedTitle;
  if (!id || !isTitleUnlocked(id, user, extras)) return null;
  return getTitleById(id);
}

export function titleBadgeHtml(user, extras = {}) {
  const title = getEquippedTitle(user, extras);
  return title ? `<span class="title-badge">${title.icon} ${title.name}</span>` : '';
}
