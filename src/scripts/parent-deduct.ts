import { currentLocale, text } from '../lib/i18n';
import { previousCalendarDate } from '../lib/time';
import type { DeductionEvent, DeductionItem, ParentState } from '../lib/types';
import { parseDeductionNote, parseName, parsePoints } from '../lib/validate';
import { showToast } from './api';

type Mutate = (path: string, method: string, body: unknown, done?: () => void) => Promise<void>;

type Sheet =
  | { mode: 'deduct'; item: DeductionItem }
  | { mode: 'onetime' }
  | { mode: 'undo'; event: DeductionEvent }
  | { mode: 'edit'; item: DeductionItem }
  | { mode: 'archive'; item: DeductionItem };

export function mountParentDeductions(mutate: Mutate): { render: (state: ParentState) => void } {
  const ui = () => text(currentLocale());
  let sheet: Sheet | null = null;
  let balance = 0;

  const backdrop = document.getElementById('deduct-sheet');
  const title = document.getElementById('deduct-sheet-title');
  const itemName = document.getElementById('deduct-sheet-item');
  const nameField = document.getElementById('deduct-name-field');
  const nameLabel = document.getElementById('deduct-name-label');
  const nameInput = document.getElementById('deduct-name-input') as HTMLInputElement | null;
  const costField = document.getElementById('deduct-cost-field');
  const costLabel = document.getElementById('deduct-cost-label');
  const costInput = document.getElementById('deduct-cost-input') as HTMLInputElement | null;
  const noteField = document.getElementById('deduct-note-field');
  const noteLabel = document.getElementById('deduct-note-label');
  const noteInput = document.getElementById('deduct-note-input') as HTMLInputElement | null;
  const saveRow = document.getElementById('deduct-save-row');
  const saveLabel = document.getElementById('deduct-save-label');
  const saveCheck = document.getElementById('deduct-save-catalog') as HTMLInputElement | null;
  const preview = document.getElementById('deduct-preview');
  const currentLabel = document.getElementById('deduct-current-label');
  const currentValue = document.getElementById('deduct-current-value');
  const nextLabel = document.getElementById('deduct-next-label');
  const nextValue = document.getElementById('deduct-next-value');
  const shortNote = document.getElementById('deduct-short-note');
  const zeroNote = document.getElementById('deduct-zero-note');
  const body = document.getElementById('deduct-body');
  const cancel = document.getElementById('deduct-cancel') as HTMLButtonElement | null;
  const confirm = document.getElementById('deduct-confirm') as HTMLButtonElement | null;

  const close = () => {
    sheet = null;
    backdrop?.classList.remove('is-open');
  };

  const refreshPreview = () => {
    if (!sheet || !costInput || !shortNote || !zeroNote || !confirm || !currentValue || !nextValue) return;
    if (sheet.mode !== 'deduct' && sheet.mode !== 'onetime') return;
    const copy = ui();
    const cost = parsePoints(costInput.value);
    const nameOk = sheet.mode === 'deduct' || Boolean(nameInput && parseName(nameInput.value));
    const zero = balance <= 0;
    const short = !zero && cost != null && cost > balance;
    const ok = nameOk && cost != null && !zero && cost <= balance;
    currentValue.textContent = copy.starCount(balance);
    nextValue.textContent = copy.starCount(ok && cost != null ? balance - cost : balance);
    shortNote.hidden = !short;
    if (short && cost != null) shortNote.textContent = copy.deductShort(cost, balance);
    zeroNote.hidden = !zero;
    zeroNote.textContent = copy.deductZero;
    confirm.disabled = !ok;
  };

  const open = (next: Sheet) => {
    if (!backdrop || !title || !itemName || !nameField || !nameLabel || !nameInput || !costField || !costLabel || !costInput) return;
    if (!noteField || !noteLabel || !noteInput || !saveRow || !saveLabel || !saveCheck || !preview || !body || !cancel || !confirm) return;
    if (!currentLabel || !nextLabel) return;
    sheet = next;
    const copy = ui();
    backdrop.classList.add('is-open');
    cancel.textContent = copy.cancel;
    itemName.hidden = true;
    nameField.hidden = true;
    costField.hidden = true;
    noteField.hidden = true;
    saveRow.hidden = true;
    preview.hidden = true;
    body.hidden = true;
    shortNote && (shortNote.hidden = true);
    zeroNote && (zeroNote.hidden = true);
    confirm.disabled = false;
    if (next.mode === 'deduct' || next.mode === 'onetime') {
      const oneTime = next.mode === 'onetime';
      title.textContent = oneTime ? copy.oneTimeDeduction : copy.confirmDeductTitle;
      if (oneTime) {
        nameField.hidden = false;
        nameLabel.textContent = copy.oneTimeNamePlaceholder;
        nameInput.placeholder = copy.oneTimeNamePlaceholder;
        nameInput.value = '';
      } else {
        itemName.hidden = false;
        itemName.textContent = next.item.name;
      }
      costField.hidden = false;
      costLabel.textContent = copy.starsToDeduct;
      costInput.value = oneTime ? '' : String(next.item.cost);
      noteField.hidden = false;
      noteLabel.textContent = copy.noteOptional;
      noteInput.placeholder = copy.notePlaceholder;
      noteInput.value = '';
      saveRow.hidden = !oneTime;
      saveLabel.textContent = copy.saveToCatalog;
      saveCheck.checked = false;
      preview.hidden = false;
      currentLabel.textContent = copy.currentBalance;
      nextLabel.textContent = copy.resultingBalance;
      confirm.className = 'action-btn danger';
      confirm.textContent = copy.confirmDeduct;
      refreshPreview();
      (oneTime ? nameInput : costInput).focus();
      return;
    }
    if (next.mode === 'edit') {
      title.textContent = copy.editDeductTitle;
      nameField.hidden = false;
      nameLabel.textContent = copy.itemNamePlaceholder;
      nameInput.value = next.item.name;
      costField.hidden = false;
      costLabel.textContent = copy.starsToDeduct;
      costInput.value = String(next.item.cost);
      confirm.className = 'action-btn primary';
      confirm.textContent = copy.save;
      nameInput.focus();
      return;
    }
    body.hidden = false;
    confirm.className = next.mode === 'archive' ? 'action-btn danger' : 'action-btn primary';
    if (next.mode === 'undo') {
      title.textContent = copy.undoTitle;
      body.textContent = copy.undoBody(next.event.cost);
      confirm.textContent = copy.confirmUndo;
    } else {
      title.textContent = copy.archiveTitle;
      body.textContent = copy.archiveBody;
      confirm.textContent = copy.confirmArchive;
    }
  };

  const submit = () => {
    if (!sheet || !nameInput || !costInput || !noteInput || !saveCheck) return;
    const copy = ui();
    if (sheet.mode === 'deduct' || sheet.mode === 'onetime') {
      const cost = parsePoints(costInput.value);
      const note = parseDeductionNote(noteInput.value);
      if (note === undefined) {
        showToast(copy.deductionNoteInvalid);
        return;
      }
      if (cost == null || balance <= 0 || cost > balance) return;
      if (sheet.mode === 'onetime') {
        const name = parseName(nameInput.value);
        if (!name) {
          showToast(copy.deductionItemInvalid);
          return;
        }
        void mutate('/api/parent/deductions', 'POST', { name, cost, note, saveToCatalog: saveCheck.checked }, close);
        return;
      }
      void mutate('/api/parent/deductions', 'POST', { itemId: sheet.item.id, cost, note }, close);
      return;
    }
    if (sheet.mode === 'edit') {
      const name = parseName(nameInput.value);
      const cost = parsePoints(costInput.value);
      if (!name || cost == null) {
        showToast(copy.deductionItemInvalid);
        return;
      }
      void mutate(`/api/parent/deduction-items/${sheet.item.id}`, 'PATCH', { name, cost }, close);
      return;
    }
    if (sheet.mode === 'undo') {
      void mutate(`/api/parent/deductions/${sheet.event.id}/undo`, 'POST', {}, close);
      return;
    }
    void mutate(`/api/parent/deduction-items/${sheet.item.id}`, 'DELETE', {}, close);
  };

  document.getElementById('add-deduct-item')?.addEventListener('click', () => {
    const name = parseName((document.getElementById('deduct-item-name') as HTMLInputElement | null)?.value);
    const cost = parsePoints((document.getElementById('deduct-item-cost') as HTMLInputElement | null)?.value);
    if (!name || cost == null) {
      showToast(ui().deductionItemInvalid);
      return;
    }
    void mutate('/api/parent/deduction-items', 'POST', { name, cost }, () => {
      const nameEl = document.getElementById('deduct-item-name') as HTMLInputElement | null;
      const costEl = document.getElementById('deduct-item-cost') as HTMLInputElement | null;
      if (nameEl) nameEl.value = '';
      if (costEl) costEl.value = '';
    });
  });
  document.getElementById('one-time-deduct')?.addEventListener('click', () => open({ mode: 'onetime' }));
  cancel?.addEventListener('click', close);
  confirm?.addEventListener('click', submit);
  costInput?.addEventListener('input', refreshPreview);
  nameInput?.addEventListener('input', refreshPreview);
  backdrop?.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sheet) close();
  });

  const renderCatalog = (items: DeductionItem[]) => {
    const list = document.getElementById('deduct-catalog');
    if (!list) return;
    list.replaceChildren();
    const copy = ui();
    if (!items.length) {
      list.append(empty(copy.catalogEmpty));
      return;
    }
    for (const item of items) list.append(catalogCard(item, copy, open));
  };

  const renderHistory = (events: DeductionEvent[], today: string) => {
    const list = document.getElementById('deduct-history');
    if (!list) return;
    list.replaceChildren();
    const copy = ui();
    if (!events.length) {
      list.append(empty(copy.historyEmpty));
      return;
    }
    for (const event of events) list.append(historyCard(event, today, copy, open));
  };

  return {
    render(state: ParentState) {
      balance = state.balance;
      renderCatalog(state.deductionItems ?? []);
      renderHistory(state.deductions ?? [], state.localDate);
      if (sheet?.mode === 'deduct' || sheet?.mode === 'onetime') refreshPreview();
    },
  };
}

function catalogCard(
  item: DeductionItem,
  copy: ReturnType<typeof text>,
  open: (sheet: Sheet) => void,
): HTMLDivElement {
  const card = document.createElement('div');
  card.className = 'item-card';
  const info = document.createElement('div');
  info.className = 'item-info';
  const name = document.createElement('span');
  name.className = 'item-name';
  name.textContent = item.name;
  const points = document.createElement('span');
  points.className = 'item-points is-deduct';
  points.textContent = copy.defaultMinus(item.cost);
  info.append(name, points);
  const actions = document.createElement('div');
  actions.className = 'catalog-actions';
  const deduct = document.createElement('button');
  deduct.type = 'button';
  deduct.className = 'action-btn danger';
  deduct.textContent = copy.deduct;
  deduct.addEventListener('click', () => open({ mode: 'deduct', item }));
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'action-btn small';
  edit.textContent = copy.edit;
  edit.addEventListener('click', () => open({ mode: 'edit', item }));
  const archive = document.createElement('button');
  archive.type = 'button';
  archive.className = 'action-btn small linkish';
  archive.textContent = copy.archive;
  archive.addEventListener('click', () => open({ mode: 'archive', item }));
  actions.append(deduct, edit, archive);
  card.append(info, actions);
  return card;
}

function historyCard(
  event: DeductionEvent,
  today: string,
  copy: ReturnType<typeof text>,
  open: (sheet: Sheet) => void,
): HTMLDivElement {
  const card = document.createElement('div');
  card.className = 'item-card';
  const info = document.createElement('div');
  info.className = 'item-info';
  const name = document.createElement('span');
  name.className = 'item-name';
  name.textContent = event.name;
  const points = document.createElement('span');
  points.className = 'item-points';
  const when = eventWhen(event, today, copy);
  if (event.kind === 'reversal') points.textContent = `${copy.plusBackLine(event.cost)} · ${when}`;
  else {
    points.classList.add('is-deduct');
    points.textContent = `${copy.minusStars(event.cost)} · ${when}`;
  }
  info.append(name, points);
  if (event.note && event.kind === 'deduction') {
    const note = document.createElement('span');
    note.className = 'event-note';
    note.textContent = copy.notePrefix(event.note);
    info.append(note);
  }
  const actions = document.createElement('div');
  actions.className = 'history-actions';
  const chip = document.createElement('span');
  chip.className = 'status-chip';
  if (event.kind === 'reversal') {
    chip.classList.add('reversal');
    chip.textContent = copy.statusReversal;
  } else if (event.undone) {
    chip.classList.add('undone');
    chip.textContent = copy.statusUndone;
  } else if (event.localDate === today) {
    chip.classList.add('applied');
    chip.textContent = copy.statusApplied;
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.className = 'action-btn small';
    undo.textContent = copy.undo;
    undo.addEventListener('click', () => open({ mode: 'undo', event }));
    actions.append(chip, undo);
    card.append(info, actions);
    return card;
  } else {
    chip.classList.add('locked');
    chip.textContent = copy.statusLocked;
  }
  actions.append(chip);
  card.append(info, actions);
  return card;
}

function eventWhen(event: DeductionEvent, today: string, copy: ReturnType<typeof text>): string {
  if (event.localDate === today) return event.time;
  if (event.localDate === previousCalendarDate(today)) return copy.yesterdayTime(event.time);
  return `${event.localDate} ${event.time}`;
}

function empty(message: string): HTMLDivElement {
  const node = document.createElement('div');
  node.className = 'empty-state';
  node.textContent = message;
  return node;
}
