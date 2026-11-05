// ============================================================
//  Настройки бота «RageUp VPN»
//  Правьте этот файл — потом перезапустите бота: node bot.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

/** Читает .env рядом с ботом (уже заданные переменные окружения не перетирает). */
function loadDotEnv() {
  let raw = '';
  try {
    raw = readFileSync(join(ROOT, '.env'), 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const i = s.indexOf('=');
    if (i < 0) continue;
    const key = s.slice(0, i).trim();
    let value = s.slice(i + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadDotEnv();

const env = process.env;

const parseAdmins = (value = '') =>
  value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);

// ---------- Тарифы ----------
// ВАЖНО: цены для 3 и 12 месяцев — заглушки, поменяйте на свои.
// Поле price — сумма к оплате, months — сколько месяцев доступа.
export const TARIFFS = [
  { id: 'm1', months: 1, price: 469, title: '1 месяц', note: 'оплата раз в месяц' },
  { id: 'm3', months: 3, price: 1199, title: '3 месяца', note: 'выгоднее на 15%' },
  { id: 'm12', months: 12, price: 3999, title: '12 месяцев', note: 'выгоднее на 29%' },
];

// ---------- Кнопки главного меню ----------
// Первая кнопка (верхняя левая) — оплата VPN.
export const BTN = {
  pay: '💳 Оплата VPN',
  account: '👤 Мой кабинет',
  subs: '📄 Мои подписки',
  help: 'ℹ️ Помощь',
};

export const config = {
  brand: 'RageUp VPN',
  botToken: (env.BOT_TOKEN || '').trim(),

  // Telegram ID админов через запятую. Свой ID можно узнать командой /id в боте.
  admins: parseAdmins(env.ADMINS),

  // Контакт поддержки (показывается в помощь/чеках). Пример: '@rageup_support'
  support: (env.SUPPORT_CONTACT || '').trim(),

  tariffs: TARIFFS,

  // Что входит в подписку — правится свободно, выводится в карточке тарифа.
  features: [
    'Серверы в 12 странах: Нидерланды, Германия, Финляндия, США, Турция и др.',
    'До 5 устройств на одну подписку',
    'Протокол VLESS + Reality — не блокируется DPI',
    'Без логов и без ограничений по трафику',
    'Поддержка в Telegram',
  ],

  payment: {
    // manual — показываем реквизиты, админ подтверждает оплату вручную;
    // link   — кнопка ведёт на платёжную страницу (ЮKassa, Platega, CryptoBot и т.п.).
    mode: (env.PAYMENT_MODE || 'manual').toLowerCase() === 'link' ? 'link' : 'manual',

    // Реквизиты для ручного режима. В комментарии просим номер заказа.
    manualDetails:
      (env.PAYMENT_DETAILS || '').trim() ||
      [
        'Реквизиты для оплаты:',
        '• СБП: +7 900 000-00-00 (получатель — Иван И.)',
        '• Карта: 0000 0000 0000 0000',
        '',
        'В комментарии к переводу укажите номер заказа.',
      ].join('\n'),

    // Шаблон ссылки на оплату для режима link. {order} и {amount} подставляются автоматически.
    linkTemplate: (env.PAYMENT_LINK || '').trim(),
  },

  // Текст, который получает клиент после подтверждения оплаты.
  deliveryText:
    (env.DELIVERY_TEXT || '').trim() ||
    [
      '🔑 Ссылка-подписка и инструкция по подключению придут в этом чате в течение 15 минут.',
      'Если что-то задерживается — напишите в поддержку.',
    ].join('\n'),
};
