// Сквозной тест сценария без реального Telegram:
//   node e2e.test.mjs
// Подменяет Bot API заглушкой и прогоняет путь клиента и админа целиком.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'rageup-e2e-'));
process.env.BOT_DATA_DIR = dataDir;
process.env.ADMINS = '999';
process.env.BOT_TOKEN = '123456:TESTTOKEN_testtoken_testtoken_testt';

const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const method = String(url).split('/').pop();
  const payload = init.body ? JSON.parse(init.body) : {};
  calls.push({ method, payload });
  let result = { message_id: calls.length, date: 0, chat: { id: payload.chat_id } };
  if (method === 'getMe') result = { id: 1, is_bot: true, username: 'test_bot' };
  if (method === 'getUpdates') result = [];
  if (method === 'getWebhookInfo') result = { url: '' };
  if (method === 'answerCallbackQuery') result = true;
  return new Response(JSON.stringify({ ok: true, result }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};

let failed = 0;
const check = (name, condition, extra = '') => {
  if (condition) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
};
const last = (method) => [...calls].reverse().find((c) => c.method === method);
const texts = () => calls.filter((c) => c.payload?.text).map((c) => c.payload.text).join('\n');
const since = () => calls.length;
const callAfter = (index, method) => calls.slice(index).filter((c) => c.method === method);
const wait = () => new Promise((r) => setTimeout(r, 50));

const { handleUpdate, store } = await import('./bot.mjs');
const { BTN } = await import('./config.mjs');

const USER = { id: 1001, is_bot: false, first_name: 'Иван', username: 'ivan' };
const ADMIN = { id: 999, is_bot: false, first_name: 'Админ', username: 'admin' };
let msgId = 100;

const userMessage = (text) => ({
  update_id: ++msgId,
  message: { message_id: msgId, date: 0, chat: { id: USER.id, type: 'private' }, from: USER, text },
});
const adminMessage = (text) => ({
  update_id: ++msgId,
  message: { message_id: msgId, date: 0, chat: { id: ADMIN.id, type: 'private' }, from: ADMIN, text },
});
const callback = (from, data, chatId, mId) => ({
  update_id: ++msgId,
  callback_query: { id: `cb${msgId}`, from, data, chat_instance: 'x', message: { message_id: mId, chat: { id: chatId, type: 'private' }, date: 0, text: '…' } },
});

console.log('\n1) Клиент: /start и главное меню');
await handleUpdate(userMessage('/start'));
const start = last('sendMessage');
check('ответ на /start отправлен', Boolean(start && start.payload.chat_id === USER.id));
check('кнопка оплаты — первая в меню', start.payload.reply_markup?.keyboard?.[0]?.[0]?.text === BTN.pay, JSON.stringify(start.payload.reply_markup?.keyboard));
check('в меню 4 кнопки', start.payload.reply_markup?.keyboard?.flat().length === 4);
check('пользователь сохранён в базу', store.user(USER.id)?.id === USER.id);

console.log('\n2) Клиент: «Оплата VPN» → три тарифа');
await handleUpdate(userMessage(BTN.pay));
const tariffs = last('sendMessage');
const tariffButtons = (tariffs.payload.reply_markup?.inline_keyboard || []).flat().filter((b) => b.callback_data?.startsWith('t:'));
check('показано 3 тарифа', tariffButtons.length === 3, String(tariffButtons.length));
check('цены в кнопках', tariffButtons.map((b) => b.text).join(' | ').includes('469 ₽'));
check('текст с ценами', /469 ₽/.test(tariffs.payload.text) && /1 199 ₽/.test(tariffs.payload.text) && /3 999 ₽/.test(tariffs.payload.text));
check('html-разметка включена', tariffs.payload.parse_mode === 'HTML');

console.log('\n3) Клиент: карточка тарифа «1 месяц»');
await handleUpdate(callback(USER, 't:m1', USER.id, msgId));
const card = last('editMessageText');
check('карточка отредактирована', card.payload.text.includes('Тариф «1 месяц»'));
check('есть кнопка оформления заказа', JSON.stringify(card.payload.reply_markup).includes('o:m1'));

console.log('\n4) Клиент: оформление заказа');
let mark = since();
await handleUpdate(callback(USER, 'o:m1', USER.id, msgId));
await wait();
const orderCall = callAfter(mark, 'editMessageText').at(-1);
const orderId = orderCall.payload.text.match(/RV-\d{6}-[0-9A-F]{4}/)?.[0];
check('заказ создан в базе', Boolean(orderId && store.order(orderId)), orderId || orderCall.payload.text.slice(0, 80));
check('статус заказа pending', store.order(orderId).status === 'pending');
check('в заказе сумма 469 ₽', orderCall.payload.text.includes('469 ₽'));
const adminNew = callAfter(mark, 'sendMessage').find((c) => c.payload.chat_id === ADMIN.id);
check('админ получил уведомление о заказе', Boolean(adminNew && /Новый заказ/.test(adminNew.payload.text)));

console.log('\n5) Клиент: «Я оплатил»');
mark = since();
await handleUpdate(callback(USER, `p:${orderId}`, USER.id, msgId));
await wait();
check('статус заказа awaiting_check', store.order(orderId).status === 'awaiting_check');
const userEdited = callAfter(mark, 'editMessageText').at(-1);
check('клиент видит «Платёж на проверке»', /на проверке/.test(userEdited.payload.text));
const adminPay = callAfter(mark, 'sendMessage').find((c) => c.payload.chat_id === ADMIN.id);
check('админу пришло уведомление об оплате', Boolean(adminPay && /сообщил об оплате/.test(adminPay.payload.text)));
check('у админа есть кнопка подтверждения', JSON.stringify(adminPay.payload.reply_markup).includes(`a:ok:${orderId}`));

console.log('\n6) Посторонний не может подтвердить оплату');
await handleUpdate(callback(USER, `a:ok:${orderId}`, USER.id, msgId));
const denied = last('answerCallbackQuery');
check('постороннему отказано', /Недостаточно прав/.test(denied.payload.text || ''));
check('заказ не подтверждён посторонним', store.order(orderId).status === 'awaiting_check');

console.log('\n7) Админ подтверждает оплату');
mark = since();
await handleUpdate(callback(ADMIN, `a:ok:${orderId}`, ADMIN.id, msgId));
await wait();
check('заказ оплачен', store.order(orderId).status === 'paid');
check('подписка активирована', Boolean(store.activeSubscription(USER.id)));
check('админ видит подтверждение', /Оплата подтверждена/.test(callAfter(mark, 'editMessageText').at(-1)?.payload.text || ''));
const delivery = callAfter(mark, 'sendMessage').find((c) => c.payload.chat_id === USER.id);
check('клиент получил доступ', Boolean(delivery && /Оплата получена/.test(delivery.payload.text)));
check('в доступе указана дата окончания', /Действует до:/.test(delivery?.payload.text || ''));

console.log('\n8) Повторное подтверждение не дублирует подписку');
const subBefore = store.user(USER.id).subscription.expiresAt;
mark = since();
await handleUpdate(callback(ADMIN, `a:ok:${orderId}`, ADMIN.id, msgId));
await wait();
check('срок подписки не изменился', store.user(USER.id).subscription.expiresAt === subBefore);
check('бот сообщил «уже оплачен»', /уже оплачен/.test(callAfter(mark, 'editMessageText').at(-1)?.payload.text || ''));

console.log('\n9) Отмена нового заказа клиентом');
await handleUpdate(callback(USER, 'o:m3', USER.id, msgId));
const secondOrderId = store.userOrders(USER.id, 1)[0].id;
await handleUpdate(callback(USER, `x:${secondOrderId}`, USER.id, msgId));
check('заказ отменён', store.order(secondOrderId).status === 'canceled');

console.log('\n10) Кабинет, подписки, помощь, админка');
await handleUpdate(userMessage(BTN.account));
check('в кабинете видна активная подписка', /Подписка: активна/.test(texts()));
await handleUpdate(userMessage(BTN.subs));
check('в подписках видны заказы', texts().includes(secondOrderId) || /Последние заказы/.test(texts()));
await handleUpdate(userMessage(BTN.help));
check('помощь содержит способ оплаты', /Оплатите удобным способом/.test(texts()));
await handleUpdate(adminMessage('/admin'));
check('админ-панель открылась', /Админ-панель/.test(texts()));
await handleUpdate(adminMessage('/paid'));
check('подсказка по /paid', /Использование/.test(texts()));

console.log(`\nВсего вызовов Bot API: ${calls.length}`);
rmSync(dataDir, { recursive: true, force: true });
console.log(failed ? `\n❌ Провалено проверок: ${failed}\n` : '\n✅ Сквозной сценарий работает целиком.\n');
process.exit(failed ? 1 : 0);
