(function () {
  'use strict';

  const c = window.__workCore;
  if (!c) return;

  const statusColumns = [
    ['todo', 'К выполнению'], ['active', 'В работе'], ['waiting', 'Жду ответа'], ['done', 'Готово'],
  ];
  const deadlineColumns = [
    ['overdue', 'Просрочено'], ['today', 'Сегодня'], ['tomorrow', 'Завтра'], ['later', 'Позже'], ['none', 'Без срока'],
  ];
  const emptyBoard = { active: null, interrupted: [], waiting: {}, mode: 'status' };
  const busyTasks = new Set();
  let datePicker = null;
  let draggedTask = null;
  let refreshTimer;

  function workSpace() {
    const spaces = c.spList();
    return spaces.find(space => space.id === c.SET.workSpaceId) ||
      spaces.find(space => space.name.trim().toLowerCase() === 'работа');
  }

  function isWorkSpace(id) {
    return c.spOn() && workSpace()?.id === id;
  }

  function enter() {
    const space = workSpace();
    if (!space || !c.spOn()) return;
    c.UI.space = space.id;
    try { localStorage.setItem(c.spKey(), space.id); } catch {}
  }

  function enableWork() {
    const spaces = c.spList().slice();
    if (!spaces.length) spaces.push({ id: c.uid(), name: 'Личное' });
    const space = workSpace() || { id: c.uid(), name: 'Работа' };
    if (!spaces.includes(space)) spaces.push(space);
    c.SET.spaces = { ...c.SET.spaces, on: true, list: spaces };
    c.SET.workSpaceId = space.id;
    c.saveSettings();
    enter();
    c.render();
  }

  function boardKey(spaceId) {
    return `zadachi-work-${c.ME}-${spaceId}`;
  }

  function readBoard(spaceId) {
    const saved = c.SET.workBoards?.[spaceId];
    let local;
    try { local = JSON.parse(localStorage.getItem(boardKey(spaceId))); } catch {}
    return { ...emptyBoard, ...((local?.updatedAt || 0) > (saved?.updatedAt || 0) ? local : saved) };
  }

  function saveBoard(update) {
    const space = workSpace();
    if (!space || !c.ME) return;
    const board = readBoard(space.id);
    const next = { ...board, ...update(board), updatedAt: Math.max(Date.now(), (board.updatedAt || 0) + 1) };
    c.SET.workBoards = { ...c.SET.workBoards, [space.id]: next };
    try { localStorage.setItem(boardKey(space.id), JSON.stringify(next)); } catch {}
    c.saveSettings();
    c.render();
  }

  function boardTasks(spaceId) {
    return c.D.tasks.filter(task => c.spOf('task', task) === spaceId && c.mineVisible(task) && !c.hiddenTask(task));
  }

  function completedSince(entry) {
    const task = c.findTask(entry.id);
    if (!task || task.done) return true;
    return c.D.log.some(log => log.task_id === entry.id && log.created_at &&
      Date.parse(log.created_at) > Date.parse(entry.since));
  }

  function stateFor(spaceId) {
    const board = readBoard(spaceId);
    const tasks = boardTasks(spaceId);
    const visible = new Set(tasks.map(task => task.id));
    const active = board.active && visible.has(board.active.id) && !completedSince(board.active) ? board.active : null;
    const interrupted = board.interrupted.filter(entry => visible.has(entry.id) && !completedSince(entry));
    return { ...board, active, interrupted, tasks };
  }

  function withoutStatus(board, id) {
    const waiting = { ...board.waiting };
    delete waiting[id];
    return {
      active: board.active?.id === id ? null : board.active,
      interrupted: board.interrupted.filter(entry => entry.id !== id),
      waiting,
    };
  }

  function startTask(id) {
    const board = stateFor(workSpace().id);
    if (board.active?.id === id) return;
    const since = new Date().toISOString();
    const status = withoutStatus(board, id);
    if (board.active) status.interrupted.push({ id: board.active.id, since, remindAt: null });
    saveBoard(() => ({ ...status, active: { id, since } }));
  }

  async function moveStatus(id, status) {
    const task = c.findTask(id);
    if (!task || busyTasks.has(id)) return;
    busyTasks.add(id);
    try {
      if (status === 'done') {
        if (!task.done && await c.completeTask(id) !== false) saveBoard(board => withoutStatus(board, id));
        return;
      }
      if (task.done) {
        await c.reopenTask(id);
        if (task.done) return;
      }
      if (status === 'active') startTask(id);
      else if (status === 'waiting') {
        saveBoard(board => {
          const next = withoutStatus(board, id);
          next.waiting[id] = Object.hasOwn(board.waiting, id) ? board.waiting[id] : null;
          return next;
        });
      } else if (status === 'todo') saveBoard(board => withoutStatus(board, id));
    } finally {
      busyTasks.delete(id);
    }
  }

  function statusOf(task, state) {
    if (task.done) return 'done';
    if (state.active?.id === task.id) return 'active';
    if (Object.hasOwn(state.waiting, task.id)) return 'waiting';
    return 'todo';
  }

  function deadlineOf(task) {
    const today = c.T();
    if (!task.due_date) return 'none';
    if (task.due_date < today) return 'overdue';
    if (task.due_date === today) return 'today';
    return task.due_date === c.addDays(today, 1) ? 'tomorrow' : 'later';
  }

  async function moveDate(id, date) {
    const task = c.findTask(id);
    if (!task || task.done || busyTasks.has(id) || task.due_date === date) return;
    const fields = { due_date: date };
    if (!date) Object.assign(fields, {
      due_time: null, recur: 'none', rule: {}, remind_at: [], remind_every: 0, remind_times: 0,
    });
    busyTasks.add(id);
    try { await c.patchTask(id, fields); } finally { busyTasks.delete(id); }
  }

  function pickDate(id, kind) {
    datePicker = { id, kind };
    c.render();
    document.getElementById('work-date')?.focus();
  }

  function moveDeadline(id, column) {
    const task = c.findTask(id);
    if (!task || task.done) return;
    if (column === 'later') pickDate(id, 'deadline');
    else if (column === 'today') void moveDate(id, c.T());
    else if (column === 'tomorrow') void moveDate(id, c.addDays(c.T(), 1));
    else if (column === 'none') void moveDate(id, null);
  }

  function esc(value) { return c.esc(value); }

  function workButton(action, text, id, type = 'btn2') {
    return `<button type="button" class="${type}" data-work-action="${action}"${id ? ` data-work-id="${esc(id)}"` : ''}>${text}</button>`;
  }

  function options(values, selected) {
    return values.map(([key, title]) => `<option value="${key}"${key === selected ? ' selected' : ''}>${title}</option>`).join('');
  }

  function taskName(task, css = '') {
    return `<button type="button" class="${css}" data-a="open" data-id="${esc(task.id)}">${esc(task.title)}</button>`;
  }

  function taskCard(task, state) {
    const id = esc(task.id);
    const status = statusOf(task, state);
    const deadline = deadlineOf(task);
    const due = task.due_date ? `${c.dayWord(task.due_date)}${task.due_time ? `, ${task.due_time.slice(0, 5)}` : ''}` : 'Без срока';
    const pending = state.interrupted.some(entry => entry.id === task.id);
    return `<article class="work-task" data-work-task="${id}" draggable="true">
      ${taskName(task, 'work-task-title')}
      <div class="work-meta"><span>${esc(due)}</span>${task.prio ? `<span>Приоритет ${esc(task.prio)}</span>` : ''}${pending ? '<span>Вернуться</span>' : ''}</div>
      <div class="work-task-controls">
        <label><span>Статус</span><select data-work-status="${id}" aria-label="Статус: ${esc(task.title)}">${options(statusColumns, status)}</select></label>
        ${task.done ? '' : `<label><span>Срок</span><select data-work-deadline="${id}" aria-label="Срок: ${esc(task.title)}">${options(deadlineColumns.filter(([key]) => key !== 'overdue' || deadline === 'overdue'), deadline)}<option value="custom">Выбрать дату</option></select></label>`}
        <button type="button" class="work-task-edit" data-a="edit" data-id="${id}">${c.I('edit')} Изменить</button>
      </div>
      ${status === 'waiting' ? `<div class="work-waiting">${workButton('waiting-date', state.waiting[task.id] ? `Напомнить ${esc(c.fmtDM(state.waiting[task.id]))}` : 'Когда напомнить', task.id, 'work-text-button')}</div>` : ''}
    </article>`;
  }

  function canResume(entry, now = Date.now()) {
    return !entry.remindAt || Date.parse(entry.remindAt) <= now;
  }

  function attentionCard(state) {
    const interrupted = state.interrupted.slice().reverse();
    const resume = interrupted.find(entry => canResume(entry));
    const active = state.active && c.findTask(state.active.id);
    const next = !active && resume && c.findTask(resume.id);
    const title = active || next;
    let actions = '';
    if (active) actions = workButton('complete', 'Выполнено', active.id, 'btn');
    if (next) actions = workButton('resume', 'Продолжить', next.id, 'btn') + workButton('snooze', 'Через час', next.id);
    const returnRows = interrupted.filter(entry => !next || entry.id !== next.id).map(entry => {
      const task = c.findTask(entry.id);
      const time = entry.remindAt && !canResume(entry) ? new Date(entry.remindAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '';
      return `<li>${taskName(task, 'work-return-title')}${time ? `<span>После ${esc(time)}</span>` : workButton('resume', 'Продолжить', task.id, 'work-text-button')}</li>`;
    }).join('');
    return `<section class="work-focus" aria-label="Текущая задача">
      <div class="work-focus-current"><div><div class="work-label">${next ? 'Продолжить' : 'Сейчас'}</div>
      ${title ? taskName(title, 'work-focus-title') : '<p>Выбери задачу и поставь статус «В работе».</p>'}</div>
      ${actions ? `<div class="work-focus-actions">${actions}</div>` : ''}</div>
      ${returnRows ? `<details><summary>Вернуться к ${interrupted.length - (next ? 1 : 0)}</summary><ul>${returnRows}</ul></details>` : ''}
    </section>`;
  }

  function dateForm() {
    if (!datePicker) return '';
    const task = c.findTask(datePicker.id);
    if (!task || task.done) return '';
    const waiting = datePicker.kind === 'waiting';
    const date = waiting ? readBoard(workSpace().id).waiting[task.id] : task.due_date;
    const min = datePicker.kind === 'later' ? c.addDays(c.T(), 2) : '';
    return `<form class="work-date-form" data-work-date-form>
      <label for="work-date"><strong>${waiting ? 'Напомнить проверить ответ' : 'Выбрать срок'}</strong><span>${esc(task.title)}</span></label>
      <input id="work-date" name="date" type="date" class="fld" value="${esc(min && (!date || date < min) ? min : date || c.T())}" ${min ? `min="${min}"` : ''} required>
      <button class="btn">Сохранить</button>${date && waiting ? workButton('clear-waiting-date', 'Убрать напоминание', task.id) : ''}
      ${workButton('cancel-date', 'Отмена')}
    </form>`;
  }

  function compareTasks(a, b) {
    const priority = task => task.prio || 4;
    return priority(a) - priority(b) || (a.due_date || '9999').localeCompare(b.due_date || '9999') ||
      (a.due_time || '99').localeCompare(b.due_time || '99') || a.title.localeCompare(b.title, 'ru');
  }

  function view() {
    const space = workSpace();
    if (!space || !c.spOn()) return `<div class="work-space"><h1 class="dh">Работа</h1><section class="work-focus">
      <p>Открой рабочее пространство, чтобы вести задачи на доске и записывать заметки дня.</p>${workButton('enable', 'Открыть «Работу»', null, 'btn')}</section></div>`;
    enter();
    const state = stateFor(space.id);
    const mode = state.mode === 'deadline' ? 'deadline' : 'status';
    const buckets = mode === 'deadline' ? deadlineColumns : statusColumns;
    const pending = state.tasks.filter(task => !task.done);
    const counts = {
      overdue: pending.filter(task => deadlineOf(task) === 'overdue').length,
      today: pending.filter(task => deadlineOf(task) === 'today').length,
      waiting: pending.filter(task => statusOf(task, state) === 'waiting').length,
      done: new Set(c.D.log.filter(log => log.day === c.T() && state.tasks.some(task => task.id === log.task_id)).map(log => log.task_id)).size,
    };
    const tasks = (mode === 'deadline' ? pending : state.tasks).sort(compareTasks);
    const boards = buckets.map(([key, name]) => {
      const column = tasks.filter(task => (mode === 'deadline' ? deadlineOf(task) : statusOf(task, state)) === key);
      return `<section class="work-column" data-work-column="${key}" aria-label="${name}">
        <h3>${name}<span>${column.length}</span></h3>
        ${column.length ? column.map(task => taskCard(task, state)).join('') : '<p class="work-column-empty">Пока пусто</p>'}</section>`;
    }).join('');
    const note = c.D.notes.find(item => item.daily === c.T() && item.owner === c.ME && c.spOf('note', item) === space.id);
    return `<div class="work-space">
      <div class="top"><div><div class="date">${esc(c.fmtLong(c.T()))}</div><h1 class="dh">${esc(space.name)}</h1></div><button type="button" class="btn" data-a="add">${c.I('plus')} Задача</button></div>
      ${attentionCard(state)}
      <div class="work-summary" aria-label="Свод по задачам">
        ${workButton('jump', `Просрочено ${counts.overdue}`, 'overdue')}${workButton('jump', `Сегодня ${counts.today}`, 'today')}
        ${workButton('jump', `Жду ответа ${counts.waiting}`, 'waiting')}${workButton('jump', `Готово сегодня ${counts.done}`, 'done')}
      </div>
      <div class="work-board-head"><h2>Доска задач</h2><div class="pills" aria-label="Расположение задач">
        <button type="button" data-work-action="mode" data-work-id="status" class="${mode === 'status' ? 'on' : ''}" aria-pressed="${mode === 'status'}">По статусам</button>
        <button type="button" data-work-action="mode" data-work-id="deadline" class="${mode === 'deadline' ? 'on' : ''}" aria-pressed="${mode === 'deadline'}">По срокам</button>
      </div></div>
      ${dateForm()}
      <div class="work-board" data-work-board="${mode}" style="--work-columns:${buckets.length}" tabindex="0" aria-label="Доска задач">${boards}</div>
      <section class="work-daily"><div><h2>Заметка дня</h2>${note?.body ? `<p>${esc(note.body.trim().slice(0, 240))}</p>` : ''}</div>
        <button type="button" class="btn2" data-a="daily">${c.I('note')}${note ? 'Открыть' : 'Создать'}</button></section>
    </div>`;
  }

  function jumpToColumn(column) {
    const mode = column === 'overdue' || column === 'today' ? 'deadline' : 'status';
    if (readBoard(workSpace().id).mode !== mode) saveBoard(() => ({ mode }));
    const target = document.querySelector(`[data-work-column="${column}"]`);
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (target) { target.tabIndex = -1; target.focus({ preventScroll: true }); }
  }

  function clearDropTargets() {
    document.querySelectorAll('.work-column.is-drag-over').forEach(column => column.classList.remove('is-drag-over'));
  }

  function bind() {
    const root = document.querySelector('.work-space');
    if (!root || root.dataset.workBound) return;
    root.dataset.workBound = '1';
    root.addEventListener('click', event => {
      const button = event.target.closest('[data-work-action]');
      if (!button) return;
      const id = button.dataset.workId;
      switch (button.dataset.workAction) {
        case 'enable': enableWork(); break;
        case 'mode': datePicker = null; saveBoard(() => ({ mode: id })); break;
        case 'jump': jumpToColumn(id); break;
        case 'resume': void moveStatus(id, 'active'); break;
        case 'complete': void moveStatus(id, 'done'); break;
        case 'snooze': {
          const remindAt = new Date(Date.now() + 3600000).toISOString();
          saveBoard(board => ({ interrupted: board.interrupted.map(entry => entry.id === id ? { ...entry, remindAt } : entry) }));
          c.toast('Напомнить через час');
          break;
        }
        case 'waiting-date': pickDate(id, 'waiting'); break;
        case 'clear-waiting-date': datePicker = null; saveBoard(board => ({ waiting: { ...board.waiting, [id]: null } })); break;
        case 'cancel-date': datePicker = null; c.render(); break;
      }
    });
    root.addEventListener('change', event => {
      const select = event.target;
      if (select.dataset.workStatus) void moveStatus(select.dataset.workStatus, select.value);
      if (select.dataset.workDeadline) {
        if (select.value === 'custom') pickDate(select.dataset.workDeadline, 'deadline');
        else if (select.value === 'later') pickDate(select.dataset.workDeadline, 'later');
        else moveDeadline(select.dataset.workDeadline, select.value);
      }
    });
    root.addEventListener('submit', event => {
      if (!event.target.matches('[data-work-date-form]') || !datePicker) return;
      event.preventDefault();
      const value = new FormData(event.target).get('date');
      if (!value) return;
      const { id, kind } = datePicker;
      datePicker = null;
      if (kind === 'waiting') saveBoard(board => ({ waiting: { ...board.waiting, [id]: value } }));
      else { c.render(); void moveDate(id, value); }
    });
    root.addEventListener('dragstart', event => {
      const card = event.target.closest('[data-work-task]');
      if (!card || !event.dataTransfer) return;
      draggedTask = card.dataset.workTask;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', draggedTask);
    });
    root.addEventListener('dragover', event => {
      const column = event.target.closest('[data-work-column]');
      if (!draggedTask || !column || column.dataset.workColumn === 'overdue') return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      clearDropTargets();
      column.classList.add('is-drag-over');
    });
    root.addEventListener('dragleave', event => {
      const column = event.target.closest('[data-work-column]');
      if (column && !column.contains(event.relatedTarget)) column.classList.remove('is-drag-over');
    });
    root.addEventListener('drop', event => {
      const column = event.target.closest('[data-work-column]');
      if (!draggedTask || !column) return;
      event.preventDefault();
      const id = draggedTask;
      draggedTask = null;
      clearDropTargets();
      const key = column.dataset.workColumn;
      if (column.closest('[data-work-board]').dataset.workBoard === 'status') void moveStatus(id, key);
      else if (key === 'later') pickDate(id, 'later');
      else moveDeadline(id, key);
    });
    root.addEventListener('dragend', () => { draggedTask = null; clearDropTargets(); });
    clearTimeout(refreshTimer);
    if (!workSpace()) return;
    const nextDay = new Date();
    nextDay.setHours(24, 0, 0, 0);
    const now = Date.now();
    const later = stateFor(workSpace().id).interrupted.map(entry => Date.parse(entry.remindAt)).filter(at => at > now);
    const delay = Math.min(nextDay.getTime(), ...later) - now + 50;
    refreshTimer = setTimeout(() => { if (c.UI.view === 'work') c.render(); }, delay);
  }

  function notices() {
    const space = workSpace();
    if (!space || !c.spOn()) return [];
    const state = stateFor(space.id);
    const returns = state.interrupted.filter(entry => entry.remindAt || !state.active).map(entry => ({
      id: `return-${entry.id}-${entry.remindAt || entry.since}`, taskId: entry.id,
      type: 'return', at: entry.remindAt || entry.since, title: c.findTask(entry.id).title,
    }));
    const waiting = state.tasks.filter(task => !task.done && state.waiting[task.id]).map(task => ({
      id: `waiting-${task.id}-${state.waiting[task.id]}`, taskId: task.id, type: 'waiting',
      at: new Date(`${state.waiting[task.id]}T09:00:00`).toISOString(), title: task.title,
    }));
    return [...returns, ...waiting];
  }

  function noteTools() {
    return '<div class="work-note-tools"><button type="button" class="btn2" data-note-work="task">Задача из выделения</button><button type="button" class="btn2" data-note-work="table">Таблица</button><button type="button" class="btn2" data-note-work="preview" aria-expanded="false">Просмотр и расчёты</button></div><div class="work-note-preview" hidden></div>';
  }

  function calculate(expression) {
    const compact = expression.replace(/\s/g, '').replace(/,/g, '.');
    if (!compact || compact.length > 100) return null;
    const tokens = compact.match(/\d+(?:\.\d+)?|[-+*/()]/g) || [];
    if (tokens.join('') !== compact) return null;
    let position = 0;
    function operand() {
      const token = tokens[position++];
      if (token === '-') return -operand();
      if (token === '+') return operand();
      if (token === '(') {
        const inner = expressionValue();
        return tokens[position++] === ')' ? inner : NaN;
      }
      return Number(token);
    }
    function product() {
      let value = operand();
      while (tokens[position] === '*' || tokens[position] === '/') {
        const op = tokens[position++];
        const right = operand();
        value = op === '*' ? value * right : value / right;
      }
      return value;
    }
    function expressionValue() {
      let value = product();
      while (tokens[position] === '+' || tokens[position] === '-') {
        const op = tokens[position++];
        const right = product();
        value = op === '+' ? value + right : value - right;
      }
      return value;
    }
    const value = expressionValue();
    return position === tokens.length && Number.isFinite(value) ? Number(value.toPrecision(12)).toLocaleString('ru-RU', {maximumFractionDigits: 12}) : null;
  }

  function previewNote(text) {
    const lines = text.split('\n');
    const row = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
    const isRow = line => typeof line === 'string' && line.trim().startsWith('|') && line.trim().endsWith('|');
    const cell = value => value.startsWith('=') ? esc(calculate(value.slice(1)) ?? value) : esc(value);
    const parts = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (isRow(line) && isRow(lines[i+1]) && row(lines[i+1]).every(value => /^:?-{3,}:?$/.test(value))) {
        const head = row(line);
        i += 2;
        const rows = [];
        while (isRow(lines[i])) rows.push(row(lines[i++]));
        i--;
        parts.push('<div class="work-table-scroll"><table><thead><tr>'+head.map(value => '<th>'+cell(value)+'</th>').join('')+'</tr></thead><tbody>'+
          rows.map(columns => '<tr>'+head.map((_, index) => '<td>'+cell(columns[index] || '')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>');
      } else if (line.trim()) {
        const value = line.trim();
        parts.push('<p>'+cell(value)+'</p>');
      }
    }
    return parts.join('') || '<p>Здесь появится текст заметки. Для расчёта напиши, например, = (12 + 8) * 2.</p>';
  }

  function bindNote(note, root) {
    const textarea = root.querySelector('#nb');
    const preview = root.querySelector('.work-note-preview');
    if (!textarea || !preview) return;
    function updatePreview() { if (!preview.hidden) preview.innerHTML = previewNote(textarea.value); }
    root.querySelector('.work-note-tools')?.addEventListener('click', async event => {
      const button = event.target.closest('[data-note-work]');
      if (!button) return;
      if (button.dataset.noteWork === 'preview') {
        preview.hidden = !preview.hidden;
        button.setAttribute('aria-expanded', String(!preview.hidden));
        updatePreview();
        return;
      }
      if (button.dataset.noteWork === 'table') {
        textarea.setRangeText('\n| Что | Значение |\n| --- | --- |\n| Пример | = 12 + 8 |\n', textarea.selectionStart, textarea.selectionEnd, 'end');
        textarea.dispatchEvent(new Event('input'));
        textarea.focus();
        return;
      }
      const selection = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd).trim();
      if (!selection) { c.toast('Выдели текст задачи в заметке'); textarea.focus(); return; }
      button.disabled = true;
      try {
        const task = await c.createTask({ title: selection.replace(/\s+/g,' ').slice(0,200), prio: 2, details: selection }, c.spOf('note', note));
        if (!task) return;
        c.SET.workSources = { ...c.SET.workSources, [task.id]: note.id };
        c.saveSettings();
        c.render();
        c.toast('Задача создана');
      } finally { button.disabled = false; }
    });
    textarea.addEventListener('input', updatePreview);
  }

  function sourceLink(task) {
    const note = c.findNote(c.SET.workSources?.[task.id]);
    return note ? '<button type="button" class="btn2" data-a="noteOpen" data-id="'+esc(note.id)+'">'+c.I('note')+'Заметка: '+esc(note.title||'Без названия')+'</button>' : '';
  }

  window.ZadachiWork = { view, bind, enter, isWorkSpace, notices, noteTools, bindNote, sourceLink };
})();
