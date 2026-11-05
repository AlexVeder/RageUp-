// Простое хранилище на JSON-файле: пользователи, заказы, подписки.
// Для небольшого бота этого достаточно; при росте — заменить на SQLite/Postgres.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { addMonths } from './util.mjs';

const now = () => Date.now();

export class Store {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, users: {}, orders: {} };
    this._load();
  }

  _load() {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        this.data = {
          version: 1,
          users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
          orders: parsed.orders && typeof parsed.orders === 'object' ? parsed.orders : {},
        };
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('[store] не удалось прочитать базу:', err.message);
    }
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    renameSync(tmp, this.file); // на Windows перезапись существующего файла поддерживается
  }

  // ---------- Пользователи ----------

  user(id) {
    return this.data.users[String(id)] || null;
  }

  upsertUser(from) {
    const key = String(from.id);
    const user = this.data.users[key] || {
      id: from.id,
      createdAt: now(),
      subscription: null,
      totalPaid: 0,
    };
    if (from.username !== undefined) user.username = from.username || '';
    if (from.first_name !== undefined) user.first_name = from.first_name || '';
    if (from.last_name !== undefined) user.last_name = from.last_name || '';
    user.lastSeenAt = now();
    this.data.users[key] = user;
    this.save();
    return user;
  }

  /** Активная подписка или null. */
  activeSubscription(userId) {
    const user = this.user(userId);
    if (!user || !user.subscription) return null;
    return user.subscription.expiresAt > now() ? user.subscription : null;
  }

  /** Продлевает подписку: если она ещё активна — добавляет месяцы к текущей дате окончания. */
  activateSubscription(userId, months) {
    const user = this.user(userId);
    if (!user) return null;
    const base = user.subscription && user.subscription.expiresAt > now() ? user.subscription.expiresAt : now();
    const expiresAt = addMonths(new Date(base), months).getTime();
    user.subscription = { months, startedAt: now(), expiresAt, updatedAt: now() };
    this.save();
    return user.subscription;
  }

  // ---------- Заказы ----------

  newOrderId() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}`;
    for (let i = 0; i < 50; i++) {
      const id = `RV-${stamp}-${randomBytes(3).toString('hex').toUpperCase().slice(0, 4)}`;
      if (!this.data.orders[id]) return id;
    }
    throw new Error('не удалось сгенерировать номер заказа');
  }

  createOrder(user, tariff) {
    const order = {
      id: this.newOrderId(),
      userId: user.id,
      username: user.username || '',
      name: user.first_name || '',
      tariffId: tariff.id,
      title: tariff.title,
      months: tariff.months,
      price: tariff.price,
      status: 'pending', // pending | awaiting_check | paid | canceled
      createdAt: now(),
      updatedAt: now(),
      userReportedAt: null,
      paidAt: null,
      expiresAt: null,
    };
    this.data.orders[order.id] = order;
    this.save();
    return order;
  }

  order(id) {
    const key = String(id || '').trim().toUpperCase();
    return this.data.orders[key] || null;
  }

  updateOrder(id, patch) {
    const order = this.order(id);
    if (!order) return null;
    Object.assign(order, patch, { updatedAt: now() });
    this.save();
    return order;
  }

  userOrders(userId, limit = 5) {
    return Object.values(this.data.orders)
      .filter((o) => o.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  ordersByStatus(status, limit = 10) {
    return Object.values(this.data.orders)
      .filter((o) => o.status === status)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  lastOrders(limit = 10) {
    return Object.values(this.data.orders)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
  }

  stats() {
    const orders = Object.values(this.data.orders);
    const paid = orders.filter((o) => o.status === 'paid');
    return {
      users: Object.keys(this.data.users).length,
      orders: orders.length,
      paid: paid.length,
      waiting: orders.filter((o) => o.status === 'pending' || o.status === 'awaiting_check').length,
      revenue: paid.reduce((sum, o) => sum + Number(o.price || 0), 0),
    };
  }
}
