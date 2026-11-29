import { selectDeductBanner } from '../lib/deduct-banner';
import { currentLocale, text } from '../lib/i18n';
import { previousCalendarDate } from '../lib/time';
import type { DeductionEvent, KidState, KidTask, RewardItem } from '../lib/types';
import { api, icon, showToast } from './api';

const POLL_MS = 4000;
const DISMISS_KEY = 'ks-deduct-dismissed';

export function bootKid(initial: KidState | null): void {
  const boot = document.getElementById('boot');
  const gate = document.getElementById('gate');
  const app = document.getElementById('app');
  const form = document.getElementById('code-form') as HTMLFormElement | null;
  if (!boot || !gate || !app || !form) return;

  let polling = false;
  let busy = false;
  let epoch = 0;
  let fingerprint = '';
  let latest: KidState | null = null;
  let shownBalance: number | null = null;
  let bannerId: string | null = null;

  const ui = () => text(currentLocale());
  const params = new URLSearchParams(location.search);
  const bind = params.get('bind');
  if (bind === 'invalid') showToast(ui().codeInvalid);
  else if (bind === 'nochild') showToast(ui().noChild);
  if (bind) {
    params.delete('bind');
    const next = params.toString();
    history.replaceState(null, '', next ? `${location.pathname}?${next}` : location.pathname);
  }

  const showGate = (note?: string) => {
    fingerprint = '';
    polling = false;
    boot.hidden = true;
    app.hidden = true;
    gate.hidden = false;
    if (note) {
      const noteEl = document.getElementById('gate-note');
      if (noteEl) noteEl.textContent = note;
    }
  };

  const showState = (state: KidState) => {
    const next = JSON.stringify(state);
    if (next === fingerprint && !app.hidden) return;
    fingerprint = next;
    render(state);
  };

  const render = (state: KidState) => {
    boot.hidden = true;
    gate.hidden = true;
    app.hidden = false;
    latest = state;
    paintBalance(state.balance);
    const childName = document.getElementById('child-name');
    if (childName) childName.textContent = state.childName;
    renderBanner(state);
    renderDeductions(state);
    renderTasks(state);
    renderRewards(state);
    polling = true;
  };

  const paintBalance = (balance: number) => {
    const node = document.getElementById('balance');
    if (!node) return;
    if (shownBalance !== null && shownBalance !== balance) {
      node.classList.remove('is-down', 'is-up');
      node.classList.add(balance < shownBalance ? 'is-down' : 'is-up');
      window.setTimeout(() => node.classList.remove('is-down', 'is-up'), 1200);
    }
    node.textContent = String(balance);
    shownBalance = balance;
  };

  const renderBanner = (state: KidState) => {
    const banner = document.getElementById('deduct-banner');
    const message = document.getElementById('deduct-banner-text');
    const mark = document.getElementById('deduct-banner-icon');
    const button = document.getElementById('deduct-dismiss');
    if (!banner || !message || !mark || !button) return;
    const event = selectDeductBanner(state.deductions ?? [], state.localDate, readDismissed());
    if (!event) {
      banner.hidden = true;
      banner.classList.remove('is-undo');
      bannerId = null;
      return;
    }
    banner.hidden = false;
    bannerId = event.id;
    const addedBack = event.kind === 'reversal';
    banner.classList.toggle('is-undo', addedBack);
    mark.textContent = addedBack ? 'add_circle' : 'info';
    message.textContent = addedBack
      ? ui().bannerUndo(event.cost, state.balance)
      : ui().bannerDeduct(event.name, event.cost, state.balance);
    button.textContent = ui().dismissBanner;
  };

  const renderDeductions = (state: KidState) => {
    const todaySection = document.getElementById('today-deduct-section');
    const todayList = document.getElementById('today-deduct-list');
    const earlierSection = document.getElementById('earlier-deduct-section');
    const earlierList = document.getElementById('earlier-deduct-list');
    if (!todaySection || !todayList || !earlierSection || !earlierList) return;
    const records = (state.deductions ?? []).filter((event) => event.kind === 'deduction');
    const today = records.filter((event) => event.localDate === state.localDate);
    const earlier = records.filter((event) => event.localDate !== state.localDate);
    todayList.replaceChildren();
    earlierList.replaceChildren();
    todaySection.hidden = today.length === 0;
    earlierSection.hidden = earlier.length === 0;
    for (const event of today) todayList.append(deductionCard(event, state.localDate));
    for (const event of earlier) earlierList.append(deductionCard(event, state.localDate));
  };

  const deductionCard = (event: DeductionEvent, today: string) => {
    const card = document.createElement('div');
    card.className = `item-card deduct-event${event.undone ? ' is-undone' : ''}`;
    const info = document.createElement('div');
    info.className = 'item-info';
    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = event.name;
    const points = document.createElement('span');
    points.className = 'item-points';
    const when = deductionWhen(event, today);
    points.textContent = event.undone ? `${ui().starsAddedBack} · ${when}` : `${ui().minusStars(event.cost)} · ${when}`;
    if (!event.undone) points.classList.add('is-deduct');
    info.append(name, points);
    if (event.note && !event.undone) {
      const note = document.createElement('span');
      note.className = 'event-note';
      note.textContent = ui().notePrefix(event.note);
      info.append(note);
    }
    card.append(info);
    return card;
  };

  const deductionWhen = (event: DeductionEvent, today: string) => {
    if (event.localDate === today) return event.time;
    if (event.localDate === previousCalendarDate(today)) return ui().yesterdayTime(event.time);
    return `${event.localDate} ${event.time}`;
  };

  const refresh = async () => {
    const ticket = epoch;
    const result = await api<KidState>('/api/kid/state');
    if (ticket !== epoch) return;
    if (result.status === 401) {
      showGate();
      return;
    }
    if (result.status !== 200) return;
    showState(result.data);
  };

  const renderTasks = (state: KidState) => {
    const grid = document.getElementById('task-grid');
    const burstGrid = document.getElementById('burst-grid');
    const burstSection = document.getElementById('burst-section');
    if (!grid || !burstGrid || !burstSection) return;
    const daily = state.tasks.filter((task) => task.kind !== 'starburst');
    const bursts = state.tasks.filter((task) => task.kind === 'starburst');
    grid.replaceChildren();
    burstGrid.replaceChildren();
    if (!daily.length) grid.append(empty(ui().noTasks));
    else for (const task of daily) grid.append(taskCard(task));
    burstSection.hidden = bursts.length === 0;
    for (const task of bursts) burstGrid.append(burstCard(task));
  };

  const taskCard = (task: KidTask) => {
    const count = task.count ?? 0;
    const limit = task.limit ?? 1;
    const full = task.done || count >= limit;
    const card = document.createElement('div');
    card.className = 'item-card task-daily';
    const info = document.createElement('div');
    info.className = 'item-info';
    const chip = document.createElement('span');
    chip.className = 'kind-chip daily';
    chip.textContent = ui().taskKindDaily;
    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = task.name;
    const points = document.createElement('span');
    points.className = 'item-points';
    const star = icon('star', true);
    star.style.fontSize = '14px';
    star.style.color = '#f59e0b';
    const fraction = document.createElement('span');
    fraction.className = 'count-fraction';
    fraction.textContent = ui().progress(count, limit);
    points.append(star, document.createTextNode(` ${ui().plusStars(task.points)} · `), fraction);
    const bar = document.createElement('div');
    bar.className = 'progress-bar-bg';
    const fill = document.createElement('div');
    fill.className = 'progress-bar-fill';
    fill.style.width = `${Math.max(0, Math.min(100, Math.round((count / Math.max(limit, 1)) * 100)))}%`;
    bar.append(fill);
    info.append(chip, name, points, bar);
    const button = document.createElement('button');
    button.type = 'button';
    if (full) {
      button.className = 'action-btn disabled';
      button.disabled = true;
      const mark = icon('check_circle');
      mark.style.fontSize = '16px';
      button.append(mark, document.createTextNode(` ${ui().done}`));
    } else {
      button.className = 'action-btn primary';
      button.textContent = ui().checkIn;
      button.addEventListener('click', () => void onCheckin(task.id));
    }
    card.append(info, button);
    return card;
  };

  const burstCard = (task: KidTask) => {
    const card = document.createElement('div');
    card.className = 'item-card task-burst';
    const info = document.createElement('div');
    info.className = 'item-info';
    const chip = document.createElement('span');
    chip.className = 'kind-chip burst';
    chip.textContent = ui().taskKindBurst;
    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = task.name;
    const points = document.createElement('span');
    points.className = 'item-points';
    const star = icon('star', true);
    star.style.fontSize = '14px';
    star.style.color = '#f59e0b';
    points.append(star, document.createTextNode(` ${ui().plusStars(task.points)} · ${ui().once}`));
    info.append(chip, name, points);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'action-btn disabled';
    button.disabled = true;
    button.textContent = ui().starburstWaiting;
    card.append(info, button);
    return card;
  };

  const renderRewards = (state: KidState) => {
    const grid = document.getElementById('reward-grid');
    if (!grid) return;
    grid.replaceChildren();
    if (!state.rewards.length) {
      grid.append(empty(ui().noRewards));
      return;
    }
    for (const reward of state.rewards) grid.append(rewardCard(reward, state));
  };

  const rewardCard = (reward: RewardItem, state: KidState) => {
    const unlocked = state.balance >= reward.cost;
    const need = reward.cost - state.balance;
    const pct = Math.max(0, Math.min(100, Math.round((state.balance / reward.cost) * 100)));
    const card = document.createElement('div');
    card.className = 'item-card';
    const info = document.createElement('div');
    info.className = 'item-info';
    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = reward.name;
    const points = document.createElement('span');
    points.className = 'item-points';
    points.textContent = ui().rewardNeed(reward.cost, need, unlocked);
    const bar = document.createElement('div');
    bar.className = 'progress-bar-bg';
    const fill = document.createElement('div');
    fill.className = 'progress-bar-fill';
    fill.style.width = unlocked ? '100%' : `${pct}%`;
    bar.append(fill);
    info.append(name, points, bar);
    const button = document.createElement('button');
    button.type = 'button';
    if (unlocked) {
      button.className = 'action-btn success';
      button.textContent = ui().redeem;
      button.addEventListener('click', () => void onRedeem(reward.id));
    } else {
      button.className = 'action-btn disabled';
      button.disabled = true;
      button.textContent = ui().locked;
    }
    card.append(info, button);
    return card;
  };

  const onCheckin = async (taskId: string) => {
    if (busy) return;
    busy = true;
    const result = await api<{ toast?: string; state?: KidState; message?: string }>('/api/kid/checkin', {
      method: 'POST',
      body: JSON.stringify({ taskId }),
    });
    busy = false;
    if (result.data.toast) showToast(result.data.toast);
    else if (result.data.message) showToast(result.data.message);
    if (result.data.state) showState(result.data.state);
  };

  const onRedeem = async (rewardId: string) => {
    if (busy) return;
    busy = true;
    const result = await api<{ toast?: string; state?: KidState; message?: string }>('/api/kid/redeem', {
      method: 'POST',
      body: JSON.stringify({ rewardId }),
    });
    busy = false;
    if (result.data.toast) showToast(result.data.toast);
    else if (result.data.message) showToast(result.data.message);
    if (result.data.state) showState(result.data.state);
  };

  document.getElementById('deduct-dismiss')?.addEventListener('click', () => {
    if (!bannerId) return;
    rememberDismissed(bannerId);
    bannerId = null;
    if (latest) render(latest);
  });

  document.getElementById('logout')?.addEventListener('click', async () => {
    epoch += 1;
    await api('/api/auth/logout', { method: 'POST', body: JSON.stringify({ role: 'child' }) });
    showToast(ui().loggedOut);
    showGate();
  });

  window.setInterval(() => {
    if (!polling || document.visibilityState === 'hidden' || busy) return;
    void refresh();
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (polling && document.visibilityState === 'visible') void refresh();
  });

  if (initial) showState(initial);
  void refresh();
}

function readDismissed(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

function rememberDismissed(id: string): void {
  const ids = readDismissed();
  ids.add(id);
  localStorage.setItem(DISMISS_KEY, JSON.stringify([...ids].slice(-200)));
}

function empty(text: string): HTMLDivElement {
  const node = document.createElement('div');
  node.className = 'empty-state';
  node.textContent = text;
  return node;
}
