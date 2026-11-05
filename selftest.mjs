// Локальная проверка бота без обращения к Telegram:
//   node selftest.mjs
// Проверяет тексты/кнопки, форматирование и логику заказов с подпиской.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './storage.mjs';
import { addMonths, esc, fmtDate, money } from './util.mjs';
import {
  accountScreen,
  helpScreen,
  mainKeyboard as buildMainKeyboard,
  orderScreen,
  subsScreen,
  tariffScreen,
  tariffsScreen,
  welcomeScreen,
} from './bot.mjs';
import { TARIFFS, BTN, config } from './config.mjs';

let failed = 0;
const check = (name, condition, extra = '') => {
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
};

const allButtons = (screen) => (screen.reply_markup?.inline_keyboard || []).flat();
const textLimit = 4096;

function validateScreen(name, screen) {
  const buttons = allButtons(screen);
  check(`${name}: текст не пустой`, Boolean(screen.text && screen.text.trim()));
  check(`${name}: текст ≤ 4096 символов`, screen.text.length <= textLimit, `${screen.text.length}`);
  check(
    `${name}: callback_data ≤ 64 байт`,
    buttons.every((b) => !b.callback_data || Buffer.byteLength(b.callback_data) <= 64),
  );
  check(`${name}: у кнопок есть текст`, buttons.every((b) => b.text && b.text.length <= 64));
  check(
    `${name}: нет «undefined»/«NaN» в тексте`,
    !/undefined|NaN|\[object Object\]/.test(screen.text),
    screen.text.match(/.{0,20}(undefined|NaN|\[object Object\]).{0,20}/)?.[0],
  );
}

console.log('\n1) Форматирование');
check('money(469)', money(469) === '469 ₽', money(469));
check('money(1199)', money(1199) === '1 199 ₽', money(1199));
check('money(3999)', money(3999) === '3 999 ₽', money(3999));
check('esc экранирует теги', esc('<a&b>') === '&lt;a&amp;b&gt;', esc('<a&b>'));
check('fmtDate', fmtDate(new Date(2026, 10, 5).getTime()) === '05.11.2026');
const jan31 = new Date(2026, 0, 31);
check('addMonths(31.01, +1) → 28.02', fmtDate(addMonths(jan31, 1).getTime()) === '28.02.2026', fmtDate(addMonths(jan31, 1).getTime()));
check('addMonths(05.11, +12) → 05.11 след. года', fmtDate(addMonths(new Date(2026, 10, 5), 12).getTime()) === '05.11.2027');

console.log('\n2) Тарифы');
check('тарифов ровно 3', TARIFFS.length === 3, String(TARIFFS.length));
check('первый тариф — 1 месяц за 469 ₽', TARIFFS[0].months === 1 && TARIFFS[0].price === 469);
check('у всех тарифов уникальные id', new Set(TARIFFS.map((t) => t.id)).size === TARIFFS.length);

const longUser = { id: 1, first_name: 'Иван', last_name: 'Петров-Оченьдлиннаяфамилия', username: 'ivan_petrov_very_long' };
const freshUser = { id: 2, first_name: 'Аня', subscription: null };

const screens = {
  'главное меню': welcomeScreen(freshUser),
  'список тарифов': tariffsScreen(),
  'карточка 1 месяц': tariffScreen(TARIFFS[0]),
  'карточка 3 месяца': tariffScreen(TARIFFS[1]),
  'карточка 12 месяцев': tariffScreen(TARIFFS[2]),
  'кабинет': { text: accountScreen({ ...longUser, subscription: null }), reply_markup: null },
  'подписки': { text: subsScreen(freshUser), reply_markup: null },
  'помощь': { text: helpScreen(), reply_markup: null },
};
for (const [name, screen] of Object.entries(screens)) validateScreen(name, screen);

console.log('\n3) Кнопка оплаты — первая в меню');
const kb = buildMainKeyboard().keyboard;
check('первая кнопка главного меню = «Оплата VPN»', kb[0][0].text === BTN.pay, kb[0][0].text);
check('в главном меню 4 кнопки', kb.flat().length === 4);

const t = tariffsScreen();
const tariffButtons = allButtons(t).filter((b) => b.callback_data?.startsWith('t:'));
check('в экране оплаты 3 кнопки тарифов', tariffButtons.length === 3, String(tariffButtons.length));
check(
  'подписи кнопок содержат цены',
  tariffButtons[0].text.includes('469 ₽') && tariffButtons[1].text.includes('1 199 ₽') && tariffButtons[2].text.includes('3 999 ₽'),
  tariffButtons.map((b) => b.text).join(' | '),
);

console.log('\n4) Заказы и подписка (временная база)');
const dir = mkdtempSync(join(tmpdir(), 'rageup-test-'));
try {
  const db = new Store(join(dir, 'store.json'));
  const user = db.upsertUser({ id: 555, first_name: 'Тест', username: 'tester' });
  check('пользователь сохранён', db.user(555)?.id === 555);

  const order = db.createOrder(user, TARIFFS[0]);
  check('номер заказа в формате RV-…', /^RV-\d{6}-[0-9A-F]{4}$/.test(order.id), order.id);
  check('заказ можно найти по нижнему регистру', db.order(order.id.toLowerCase())?.id === order.id);
  check('стартовый статус pending', order.status === 'pending');

  const orderScreen1 = orderScreen(order);
  validateScreen('экран заказа', orderScreen1);
  check('в заказе видны номер и цена', orderScreen1.text.includes(order.id) && orderScreen1.text.includes('469 ₽'));

  db.updateOrder(order.id, { status: 'awaiting_check' });
  check('статус меняется на awaiting_check', db.order(order.id).status === 'awaiting_check');
  check('заказ попадает в «ждут проверки»', db.ordersByStatus('awaiting_check').length === 1);

  check('подписки до оплаты нет', db.activeSubscription(555) === null);
  const sub1 = db.activateSubscription(555, 1);
  check('после оплаты подписка активна', db.activeSubscription(555) !== null);
  check('срок ≈ +1 месяц', Math.abs(sub1.expiresAt - addMonths(new Date(), 1).getTime()) < 5000);

  const sub2 = db.activateSubscription(555, 3);
  check('продление добавляется к текущему сроку', sub2.expiresAt > sub1.expiresAt + 80 * 86_400_000, `${sub1.expiresAt} -> ${sub2.expiresAt}`);

  db.updateOrder(order.id, { status: 'paid', paidAt: Date.now() });
  check('stats: 1 оплаченный заказ, выручка 469', db.stats().paid === 1 && db.stats().revenue === 469);
  check('кабинет показывает активную подписку', accountScreen(db.user(555), db).includes('Подписка: активна'));

  // Перезапуск: данные должны читаться с диска.
  const db2 = new Store(join(dir, 'store.json'));
  check('данные переживают перезапуск', db2.order(order.id)?.status === 'paid' && db2.user(555)?.subscription != null);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n5) Как это выглядит в Telegram\n');
const preview = [
  ['Главное меню', welcomeScreen(freshUser)],
  ['Оплата VPN → тарифы', tariffsScreen()],
  ['Тариф «3 месяца»', tariffScreen(TARIFFS[1])],
  ['Заказ', orderScreen({ id: 'RV-261105-A1B2', title: '1 месяц', price: 469 })],
  ['Помощь', { text: helpScreen(), reply_markup: null }],
];
for (const [title, screen] of preview) {
  console.log(`──── ${title} ${'─'.repeat(Math.max(0, 46 - title.length))}`);
  console.log(screen.text.replace(/<\/?[^>]+>/g, ''));
  const buttons = allButtons(screen).map((b) => b.text);
  if (buttons.length) console.log(`\n[кнопки] ${buttons.join(' | ')}`);
  console.log();
}

console.log(failed ? `\n❌ Провалено проверок: ${failed}\n` : `\n✅ Все проверки пройдены. Режим оплаты: ${config.payment.mode}\n`);
process.exit(failed ? 1 : 0);
