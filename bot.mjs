#!/usr/bin/env node
// ============================================================
//  RageUp VPN — Telegram-бот с оплатой подписки
//  Запуск: node bot.mjs
//  Зависимостей нет — только встроенные модули Node 18+.
// ============================================================

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, TARIFFS, BTN } from './config.mjs';
import { Store } from './storage.mjs';
import { addMonths, daysLeft, esc, fmtDate, fmtDateTime, money, plural } from './util.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.BOT_DATA_DIR ? resolve(process.env.BOT_DATA_DIR) : join(ROOT, 'data');
const STORE_PATH = join(DATA_DIR, 'store.json');
const store = new Store(STORE_PATH);
const TOKEN = config.botToken;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...args) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...args);

// ------------------------------------------------------------
// Telegram Bot API
// ------------------------------------------------------------

async function api(method, payload = {}, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let data;
    try {
      const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      data = await res.json();
    } catch (err) {
      if (attempt < retries) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      throw err;
    }

    if (data.ok) return data.result;

    const description = data.description || `HTTP ${data.error_code}`;
    if (data.error_code === 429 && attempt < retries) {
      await sleep((data.parameters?.retry_after ?? 2) * 1000);
      continue;
    }
    const error = new Error(`${method}: ${description}`);
    error.code = data.error_code;
    error.description = description;
    throw error;
  }
}

const sendMessage = (chatId, text, extra = {}) =>
  api('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...extra,
  });

const answerCallback = (id, text) =>
  api('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) }).catch(() => {});

async function editText(chatId, messageId, text, extra = {}) {
  try {
    return await api('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...extra,
    });
  } catch (err) {
    const d = err.description || '';
    if (/message is not modified/i.test(d)) return null;
    // Сообщение могли удалить или оно не текстовое — отправляем новое.
    if (/message to edit not found|MESSAGE_ID_INVALID|there is no text/i.test(d)) {
      return sendMessage(chatId, text, extra);
    }
    throw err;
  }
}

// ------------------------------------------------------------
// Общие помощники
// ------------------------------------------------------------

const isAdmin = (id) => config.admins.includes(Number(id));
const tariffById = (id) => TARIFFS.find((t) => t.id === id) || null;
const userName = (from) =>
  [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? `@${from.username}` : `id ${from.id}`);
const mention = (from) => (from.username ? `@${from.username}` : esc(userName(from)));
const supportLine = () => (config.support ? `\n\nПоддержка: ${esc(config.support)}` : '');

function mainKeyboard() {
  return {
    keyboard: [
      [{ text: BTN.pay }, { text: BTN.account }],
      [{ text: BTN.subs }, { text: BTN.help }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function subscriptionLine(sub) {
  if (!sub) return 'ℹ️ Активной подписки нет.';
  const days = daysLeft(sub.expiresAt);
  return `✅ Подписка активна до <b>${fmtDate(sub.expiresAt)}</b> (осталось ${days} ${plural(days, 'день', 'дня', 'дней')}).`;
}

function perMonth(price, months) {
  return Math.round(price / months);
}

function savings(tariff) {
  const base = TARIFFS[0].price;
  return Math.max(0, base * tariff.months - tariff.price);
}

// ------------------------------------------------------------
// Экраны
// ------------------------------------------------------------

function welcomeScreen(user, db = store) {
  const sub = db.activeSubscription(user.id);
  return {
    text: [
      `👋 <b>Добро пожаловать в ${esc(config.brand)}!</b>`,
      '',
      'Быстрый VPN без логов: серверы в 12 странах, до 5 устройств, протокол VLESS + Reality — соединение не режется DPI.',
      '',
      subscriptionLine(sub),
      '',
      `Нажмите <b>${BTN.pay}</b> — выберите тариф (1, 3 или 12 месяцев) и оплатите подписку.`,
      'Меню всегда внизу экрана 👇',
    ].join('\n'),
    reply_markup: mainKeyboard(),
  };
}

function tariffsScreen() {
  const lines = [
    '💳 <b>Оплата VPN</b>',
    '',
    'Выберите тариф — доступ активируем сразу после подтверждения оплаты:',
    '',
    ...TARIFFS.map((t) => {
      const save = savings(t);
      const extra = save > 0 ? ` · экономия ${money(save)}` : '';
      return `• <b>${esc(t.title)}</b> — ${money(t.price)} (${money(perMonth(t.price, t.months))}/мес${extra})`;
    }),
  ];
  return {
    text: lines.join('\n'),
    reply_markup: {
      inline_keyboard: [
        ...TARIFFS.map((t) => [{ text: `${t.title} — ${money(t.price)}`, callback_data: `t:${t.id}` }]),
        [{ text: '⬅️ В меню', callback_data: 'menu:home' }],
      ],
    },
  };
}

function tariffScreen(tariff) {
  const save = savings(tariff);
  const until = fmtDate(addMonths(new Date(), tariff.months));
  const lines = [
    `💳 <b>Тариф «${esc(tariff.title)}»</b>`,
    '',
    `Стоимость: <b>${money(tariff.price)}</b>`,
    `Срок доступа: ${tariff.months} ${plural(tariff.months, 'месяц', 'месяца', 'месяцев')} — до ${until}`,
    `Это ${money(perMonth(tariff.price, tariff.months))} в месяц${save > 0 ? ` · экономия ${money(save)}` : ''}`,
    '',
    '<b>Что входит:</b>',
    ...config.features.map((f) => `• ${esc(f)}`),
  ];
  return {
    text: lines.join('\n'),
    reply_markup: {
      inline_keyboard: [
        [{ text: '✅ Оформить заказ', callback_data: `o:${tariff.id}` }],
        [{ text: '⬅️ К выбору тарифа', callback_data: 'menu:pay' }],
      ],
    },
  };
}

function orderScreen(order) {
  const lines = [
    `🧾 <b>Заказ ${esc(order.id)}</b>`,
    '',
    `Тариф: <b>${esc(order.title)}</b>`,
    `К оплате: <b>${money(order.price)}</b>`,
    '',
  ];
  const buttons = [];

  if (config.payment.mode === 'link' && config.payment.linkTemplate) {
    const url = config.payment.linkTemplate
      .replaceAll('{order}', encodeURIComponent(order.id))
      .replaceAll('{amount}', String(order.price));
    lines.push('Нажмите «Перейти к оплате» — откроется защищённая страница оплаты.');
    buttons.push([{ text: '💳 Перейти к оплате', url }]);
  } else {
    lines.push(esc(config.payment.manualDetails));
  }

  lines.push('', '⚠️ После оплаты нажмите «Я оплатил» — так мы быстрее найдём ваш платёж.');

  buttons.push([{ text: '💸 Я оплатил', callback_data: `p:${order.id}` }]);
  buttons.push([{ text: '❌ Отменить заказ', callback_data: `x:${order.id}` }]);

  return { text: lines.join('\n'), reply_markup: { inline_keyboard: buttons } };
}

function accountScreen(user, db = store) {
  const sub = db.activeSubscription(user.id);
  const orders = db.userOrders(user.id, 100);
  const paidTotal = orders.filter((o) => o.status === 'paid').reduce((s, o) => s + o.price, 0);
  const lines = [
    '👤 <b>Мой кабинет</b>',
    '',
    `ID: <code>${user.id}</code>`,
    `Имя: ${esc(userName(user))}`,
    `Подписка: ${sub ? 'активна' : 'нет'}`,
  ];
  if (sub) {
    const days = daysLeft(sub.expiresAt);
    lines.push(`Действует до: <b>${fmtDate(sub.expiresAt)}</b>`);
    lines.push(`Осталось: ${days} ${plural(days, 'день', 'дня', 'дней')}`);
  }
  lines.push(`Оплачено всего: ${money(paidTotal)}`, '', `Продлить: <b>${BTN.pay}</b>`);
  return lines.join('\n');
}

function subsScreen(user, db = store) {
  const sub = db.activeSubscription(user.id);
  const orders = db.userOrders(user.id, 5);
  const statusIcon = { paid: '✅', pending: '⏳', awaiting_check: '🕓', canceled: '❌' };
  const statusText = { paid: 'оплачен', pending: 'ожидает оплаты', awaiting_check: 'на проверке', canceled: 'отменён' };
  const lines = [
    '📄 <b>Мои подписки</b>',
    '',
    sub ? subscriptionLine(sub) : 'Активной подписки нет.',
  ];
  if (orders.length) {
    lines.push('', '<b>Последние заказы:</b>');
    for (const o of orders) {
      lines.push(
        `• <code>${esc(o.id)}</code> · ${esc(o.title)} · ${money(o.price)} · ${statusIcon[o.status] || '•'} ${statusText[o.status] || o.status}`,
      );
    }
  }
  return lines.join('\n');
}

function helpScreen() {
  const lines = [
    'ℹ️ <b>Помощь</b>',
    '',
    '<b>Как оплатить</b>',
    `1. Нажмите «${BTN.pay}».`,
    '2. Выберите тариф: 1, 3 или 12 месяцев.',
    '3. Оплатите удобным способом и нажмите «Я оплатил».',
    '4. Доступ активируем в течение 15 минут (обычно быстрее).',
    '',
    '<b>Частые вопросы</b>',
    '• Устройств на подписку — до 5.',
    '• Логи не храним, трафик не ограничиваем.',
    '• Не подключается? Переустановите конфиг из сообщения с ключом.',
  ];
  if (config.support) lines.push('', `Поддержка: ${esc(config.support)}`);
  lines.push('', 'Команды: /start, /id');
  return lines.join('\n');
}

// ------------------------------------------------------------
// Уведомления админам
// ------------------------------------------------------------

async function notifyAdminsNewOrder(order, from) {
  const text = [
    '🆕 <b>Новый заказ</b>',
    '',
    `Заказ: <code>${esc(order.id)}</code>`,
    `Тариф: ${esc(order.title)} — ${money(order.price)}`,
    `Клиент: ${mention(from)} (id <code>${from.id}</code>)`,
    `Создан: ${fmtDateTime(order.createdAt)}`,
  ].join('\n');
  for (const adminId of config.admins) {
    sendMessage(adminId, text).catch((e) => log('не смог уведомить админа', adminId, e.message));
  }
}

async function notifyAdminsPayment(order, from) {
  const text = [
    '💰 <b>Клиент сообщил об оплате</b>',
    '',
    `Заказ: <code>${esc(order.id)}</code>`,
    `Тариф: ${esc(order.title)} — ${money(order.price)}`,
    `Клиент: ${mention(from)} (id <code>${from.id}</code>)`,
    `Сообщил: ${fmtDateTime(Date.now())}`,
    '',
    'Проверьте поступление и подтвердите — клиенту сразу уйдёт доступ.',
  ].join('\n');
  const reply_markup = {
    inline_keyboard: [
      [{ text: '✅ Подтвердить оплату', callback_data: `a:ok:${order.id}` }],
      [{ text: '❌ Отклонить', callback_data: `a:no:${order.id}` }],
    ],
  };
  for (const adminId of config.admins) {
    sendMessage(adminId, text, { reply_markup }).catch((e) =>
      log('не смог уведомить админа', adminId, e.message),
    );
  }
}

function adminPanelScreen() {
  const s = store.stats();
  return {
    text: [
      '🛠 <b>Админ-панель</b>',
      '',
      `Пользователей: <b>${s.users}</b>`,
      `Заказов: <b>${s.orders}</b> (оплачено ${s.paid}, ждут ${s.waiting})`,
      `Выручка: <b>${money(s.revenue)}</b>`,
      '',
      'Команды: /orders, /paid &lt;номер заказа&gt;',
    ].join('\n'),
    reply_markup: {
      inline_keyboard: [
        [{ text: '⏳ Ждут проверки', callback_data: 'a:pending' }],
        [{ text: '🧾 Последние заказы', callback_data: 'a:orders' }],
      ],
    },
  };
}

function ordersListScreen(mode) {
  const statusText = { paid: '✅ оплачен', pending: '⏳ ожидает', awaiting_check: '🕓 на проверке', canceled: '❌ отменён' };
  const title = mode === 'pending' ? '⏳ <b>Ждут проверки</b>' : '🧾 <b>Последние заказы</b>';
  const orders = mode === 'pending'
    ? [...store.ordersByStatus('awaiting_check', 10), ...store.ordersByStatus('pending', 10)]
    : store.lastOrders(10);

  if (!orders.length) {
    return { text: `${title}\n\nПусто.`, reply_markup: { inline_keyboard: [[{ text: '⬅️ Назад', callback_data: 'a:panel' }]] } };
  }

  const lines = [title, ''];
  const buttons = [];
  for (const o of orders.slice(0, 10)) {
    lines.push(
      `<code>${esc(o.id)}</code> · ${money(o.price)} · ${esc(o.title)} · ${statusText[o.status] || o.status}`,
    );
    lines.push(`   ${esc(o.name || '')}${o.username ? ` @${esc(o.username)}` : ''} · id <code>${o.userId}</code>`);
    if (o.status === 'awaiting_check' || o.status === 'pending') {
      buttons.push([{ text: `✅ ${o.id}`, callback_data: `a:ok:${o.id}` }]);
    }
  }
  buttons.push([{ text: '⬅️ Назад', callback_data: 'a:panel' }]);
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: buttons } };
}

// ------------------------------------------------------------
// Обработка сообщений
// ------------------------------------------------------------

async function sendStart(chatId, user) {
  const screen = welcomeScreen(user);
  await sendMessage(chatId, screen.text, { reply_markup: screen.reply_markup });
}

async function showTariffs(chatId, messageId = null) {
  const screen = tariffsScreen();
  if (messageId) {
    return editText(chatId, messageId, screen.text, { reply_markup: screen.reply_markup });
  }
  return sendMessage(chatId, screen.text, { reply_markup: screen.reply_markup });
}

async function handleMessage(msg) {
  const from = msg.from;
  if (!from || from.is_bot) return;
  const user = store.upsertUser(from);
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  if (!text) {
    await sendMessage(chatId, `Я понимаю только текст 🙂 Нажмите /start или «${BTN.pay}».`);
    return;
  }

  if (/^\/start(\s|@|$)/i.test(text)) return sendStart(chatId, user);
  if (/^\/(help|помощь)(\s|@|$)/i.test(text)) return sendMessage(chatId, helpScreen(), { reply_markup: mainKeyboard() });
  if (/^\/(id|myid)(\s|@|$)/i.test(text)) {
    return sendMessage(chatId, `Ваш Telegram ID: <code>${from.id}</code>\nОн нужен в настройке ADMINS, если вы админ.`);
  }
  if (/^\/admin(\s|@|$)/i.test(text)) {
    if (!isAdmin(from.id)) {
      return sendMessage(
        chatId,
        `Админ-панель недоступна.\n\nВаш ID: <code>${from.id}</code>\nДобавьте его в ADMINS в файле .env и перезапустите бота.`,
      );
    }
    const panel = adminPanelScreen();
    return sendMessage(chatId, panel.text, { reply_markup: panel.reply_markup });
  }
  if (/^\/(orders|заказы)(\s|@|$)/i.test(text)) {
    if (!isAdmin(from.id)) return sendMessage(chatId, 'Недостаточно прав.');
    const screen = ordersListScreen('all');
    return sendMessage(chatId, screen.text, { reply_markup: screen.reply_markup });
  }
  if (/^\/paid(\s|$)/i.test(text)) {
    if (!isAdmin(from.id)) return sendMessage(chatId, 'Недостаточно прав.');
    const id = text.split(/\s+/)[1];
    if (!id) return sendMessage(chatId, 'Использование: <code>/paid RV-261105-AB12</code>');
    return confirmPayment(chatId, from, id, { editMessageId: null });
  }

  switch (text) {
    case BTN.pay:
      return showTariffs(chatId);
    case BTN.account:
      return sendMessage(chatId, accountScreen(user), { reply_markup: mainKeyboard() });
    case BTN.subs:
      return sendMessage(chatId, subsScreen(user), { reply_markup: mainKeyboard() });
    case BTN.help:
      return sendMessage(chatId, helpScreen(), { reply_markup: mainKeyboard() });
    default:
      return sendMessage(chatId, `Не понял 🤔\nНажмите «${BTN.pay}» или отправьте /start.`);
  }
}

// ------------------------------------------------------------
// Обработка кнопок
// ------------------------------------------------------------

async function handleCallback(cq) {
  const data = cq.data || '';
  const from = cq.from;
  const chatId = cq.message?.chat?.id;
  const messageId = cq.message?.message_id;
  const user = store.upsertUser(from);
  const [ns, a, b] = data.split(':');

  try {
    // --- Меню ---
    if (ns === 'menu') {
      await answerCallback(cq.id);
      if (a === 'pay') return showTariffs(chatId, messageId);
      if (a === 'home') {
        const screen = welcomeScreen(user);
        return editText(chatId, messageId, screen.text, {
          reply_markup: { inline_keyboard: [[{ text: BTN.pay, callback_data: 'menu:pay' }]] },
        });
      }
      return;
    }

    // --- Выбор тарифа ---
    if (ns === 't') {
      const tariff = tariffById(a);
      if (!tariff) return answerCallback(cq.id, 'Тариф не найден');
      await answerCallback(cq.id);
      const screen = tariffScreen(tariff);
      return editText(chatId, messageId, screen.text, { reply_markup: screen.reply_markup });
    }

    // --- Оформление заказа ---
    if (ns === 'o') {
      const tariff = tariffById(a);
      if (!tariff) return answerCallback(cq.id, 'Тариф не найден');
      const order = store.createOrder(user, tariff);
      await answerCallback(cq.id, `Заказ ${order.id} создан`);
      const screen = orderScreen(order);
      await editText(chatId, messageId, screen.text, { reply_markup: screen.reply_markup });
      notifyAdminsNewOrder(order, from);
      return;
    }

    // --- «Я оплатил» ---
    if (ns === 'p') {
      const order = store.order(a);
      if (!order || order.userId !== from.id) return answerCallback(cq.id, 'Заказ не найден');
      if (order.status === 'paid') return answerCallback(cq.id, 'Этот заказ уже оплачен');
      if (order.status === 'awaiting_check') return answerCallback(cq.id, 'Платёж уже на проверке');

      store.updateOrder(order.id, { status: 'awaiting_check', userReportedAt: Date.now() });
      await answerCallback(cq.id, 'Спасибо! Проверяем платёж');
      const updated = orderScreen(order);
      await editText(
        chatId,
        messageId,
        `${updated.text}\n\n🕓 <b>Платёж на проверке.</b> Обычно это занимает до 15 минут.`,
        { reply_markup: { inline_keyboard: [[{ text: '❌ Отменить заказ', callback_data: `x:${order.id}` }]] } },
      );
      notifyAdminsPayment(order, from);
      return;
    }

    // --- Отмена заказа ---
    if (ns === 'x') {
      const order = store.order(a);
      if (!order || order.userId !== from.id) return answerCallback(cq.id, 'Заказ не найден');
      if (order.status === 'paid') return answerCallback(cq.id, 'Заказ уже оплачен');
      store.updateOrder(order.id, { status: 'canceled', canceledAt: Date.now() });
      await answerCallback(cq.id, 'Заказ отменён');
      return editText(chatId, messageId, `❌ Заказ <code>${esc(order.id)}</code> отменён.\n\nВыбрать тариф заново: /start`, {
        reply_markup: { inline_keyboard: [[{ text: '💳 К тарифам', callback_data: 'menu:pay' }]] },
      });
    }

    // --- Действия админа ---
    if (ns === 'a') {
      if (!isAdmin(from.id)) return answerCallback(cq.id, 'Недостаточно прав');

      if (a === 'panel') {
        await answerCallback(cq.id);
        const panel = adminPanelScreen();
        return editText(chatId, messageId, panel.text, { reply_markup: panel.reply_markup });
      }
      if (a === 'orders' || a === 'pending') {
        await answerCallback(cq.id);
        const screen = ordersListScreen(a);
        return editText(chatId, messageId, screen.text, { reply_markup: screen.reply_markup });
      }
      if (a === 'ok') {
        await answerCallback(cq.id, 'Подтверждаю…');
        return confirmPayment(chatId, from, b, { editMessageId: messageId });
      }
      if (a === 'no') {
        const order = store.order(b);
        if (!order) return answerCallback(cq.id, 'Заказ не найден');
        store.updateOrder(order.id, { status: 'canceled', canceledAt: Date.now() });
        await answerCallback(cq.id, 'Заказ отклонён');
        await editText(chatId, messageId, `${cq.message?.text || ''}\n\n❌ <b>Отклонено</b>`).catch(() => {});
        sendMessage(
          order.userId,
          `❌ По заказу <code>${esc(order.id)}</code> платёж не подтверждён.${supportLine()}`,
        ).catch(() => {});
        return;
      }
      return;
    }

    return answerCallback(cq.id);
  } catch (err) {
    log('ошибка обработки кнопки', data, err.message);
    answerCallback(cq.id, 'Что-то пошло не так, попробуйте ещё раз');
  }
}

/** Подтверждение оплаты: продлевает подписку и отправляет клиенту доступ. */
async function confirmPayment(chatId, adminFrom, orderId, { editMessageId = null } = {}) {
  const order = store.order(orderId);
  if (!order) {
    const msg = `Заказ <code>${esc(orderId || '')}</code> не найден.`;
    return editMessageId ? editText(chatId, editMessageId, msg) : sendMessage(chatId, msg);
  }
  if (order.status === 'paid') {
    const msg = `Заказ <code>${esc(order.id)}</code> уже оплачен.`;
    return editMessageId ? editText(chatId, editMessageId, msg) : sendMessage(chatId, msg);
  }

  const sub = store.activateSubscription(order.userId, order.months);
  store.updateOrder(order.id, { status: 'paid', paidAt: Date.now(), expiresAt: sub?.expiresAt ?? null });
  const user = store.user(order.userId);
  if (user) user.totalPaid = Number(user.totalPaid || 0) + Number(order.price);
  store.save();

  const adminText = [
    `✅ <b>Оплата подтверждена</b>`,
    '',
    `Заказ: <code>${esc(order.id)}</code>`,
    `Тариф: ${esc(order.title)} — ${money(order.price)}`,
    `Клиент: id <code>${order.userId}</code>`,
    sub ? `Доступ до: <b>${fmtDate(sub.expiresAt)}</b>` : '',
  ].filter(Boolean).join('\n');

  if (editMessageId) await editText(chatId, editMessageId, adminText).catch(() => {});
  else await sendMessage(chatId, adminText);

  const customerText = [
    '🎉 <b>Оплата получена — доступ активирован!</b>',
    '',
    `Заказ: <code>${esc(order.id)}</code>`,
    `Тариф: ${esc(order.title)}`,
    sub ? `Действует до: <b>${fmtDate(sub.expiresAt)}</b>` : '',
    '',
    config.deliveryText,
    supportLine(),
  ].filter(Boolean).join('\n');

  sendMessage(order.userId, customerText).catch((e) =>
    log('не смог отправить доступ клиенту', order.userId, e.message),
  );

  log(`оплата подтверждена: ${order.id} (${order.price} ₽), админ ${adminFrom.id}`);
}

// ------------------------------------------------------------
// Запуск
// ------------------------------------------------------------

async function handleUpdate(update) {
  if (update.message) return handleMessage(update.message);
  if (update.callback_query) return handleCallback(update.callback_query);
}

async function main() {
  if (!TOKEN) {
    console.error('❌ BOT_TOKEN не задан. Впишите токен в файл .env: BOT_TOKEN=123456:AA...');
    process.exit(1);
  }
  if (!/^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(TOKEN)) {
    console.warn('⚠️ Токен выглядит нестандартно — проверьте его у @BotFather.');
  }
  if (!config.admins.length) {
    console.warn('⚠️ ADMINS пуст: подтверждать оплаты будет некому. Напишите боту /id и добавьте свой ID в .env.');
  }

  const me = await api('getMe');
  log(`бот @${me.username} (${me.first_name}) на связи`);

  try {
    const hook = await api('getWebhookInfo');
    if (hook.url) {
      await api('deleteWebhook', { drop_pending_updates: false });
      log('снят установленный вебхук, переключаюсь на long polling:', hook.url);
    }
  } catch (err) {
    log('не удалось проверить вебхук:', err.message);
  }

  let offset = 0;
  try {
    const last = await api('getUpdates', { offset: -1, timeout: 0 });
    if (last.length) offset = last[last.length - 1].update_id + 1;
  } catch {
    /* стартуем с нуля */
  }

  log('слушаю сообщения (Ctrl+C — остановить)');
  for (;;) {
    let updates;
    try {
      updates = await api('getUpdates', {
        offset,
        timeout: 30,
        allowed_updates: ['message', 'callback_query'],
      });
    } catch (err) {
      log('getUpdates:', err.message);
      await sleep(3000);
      continue;
    }
    for (const update of updates) {
      offset = update.update_id + 1;
      try {
        await handleUpdate(update);
      } catch (err) {
        log('ошибка обработки сообщения:', err.message);
      }
    }
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.on('SIGINT', () => {
    log('остановлено');
    process.exit(0);
  });
  process.on('unhandledRejection', (err) => log('unhandledRejection:', err?.message || err));
  main().catch((err) => {
    console.error('❌ Не удалось запустить бота:', err.message);
    process.exit(1);
  });
}

export {
  accountScreen,
  handleUpdate,
  helpScreen,
  mainKeyboard,
  orderScreen,
  store,
  subsScreen,
  tariffScreen,
  tariffsScreen,
  welcomeScreen,
};
