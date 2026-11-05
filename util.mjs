// Вспомогательные функции форматирования.

/** Экранирование под HTML-разметку Telegram. */
export const esc = (value = '') =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 1199 -> "1 199 ₽" (обычный пробел, чтобы не зависеть от локали). */
export const money = (n) =>
  `${String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} ₽`;

/** 2026-11-05 -> "05.11.2026" */
export function fmtDate(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/** 2026-11-05 21:30 */
export function fmtDateTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${fmtDate(ts)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Прибавляет месяцы, не «переполняя» конец месяца (31.01 + 1 мес = 28/29.02). */
export function addMonths(date, months) {
  const d = new Date(date.getTime());
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return d;
}

/** Сколько полных дней осталось до момента ts. */
export function daysLeft(ts) {
  return Math.max(0, Math.ceil((Number(ts) - Date.now()) / 86_400_000));
}

/** Русская форма слова: plural(3, 'день', 'дня', 'дней') -> 'дня'. */
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}
