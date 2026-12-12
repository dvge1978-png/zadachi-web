(function () {
  'use strict';

  var DAY = 24 * 60 * 60 * 1000;
  var KEEP = 30 * DAY;
  var MAX_ENTRIES = 150;
  var STORAGE_PREFIX = 'zadachi-notifications-v1:';
  var labels = {deadline: 'Срок задачи', reminder: 'Напоминание', return: 'Пора вернуться', waiting: 'Проверь, пришёл ли ответ', summary: 'Итоги дня'};
  var dateText = new Intl.DateTimeFormat('ru', {day: 'numeric', month: 'short'});
  var timeText = new Intl.DateTimeFormat('ru', {hour: '2-digit', minute: '2-digit'});
  var userId, options, host, bell, dialog, list, markAll, timer;
  var entries = [];

  function dayKey(date) {
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  }

  function localTime(day, value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)) return NaN;
    var date = new Date(day + 'T' + value.slice(0, 5) + ':00');
    return dayKey(date) === day ? date.getTime() : NaN;
  }

  function workTime(value) {
    if (typeof value === 'string') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return localTime(value, '00:00');
      return Date.parse(value);
    }
    return typeof value === 'number' ? value : NaN;
  }

  function eventTitle(entry, today, tasks) {
    if (entry.kind === 'deadline') {
      var task = tasks.get(entry.taskId);
      if (task && !task.done && task.due_date === entry.day) return entry.day < today ? 'Просрочено' : 'Сегодня срок';
    }
    return labels[entry.kind];
  }

  function collect(now, cfg) {
    var today = dayKey(new Date(now));
    var pending = (cfg.tasks || []).filter(function (task) { return !task.done; });
    var byId = new Map(pending.map(function (task) { return [String(task.id), task]; }));
    var found = new Map();

    function add(id, kind, at, body, taskId, day) {
      if (!Number.isFinite(at) || at > now || now - at >= KEEP || !body) return;
      found.set(id, {id: id, kind: kind, at: at, body: body, taskId: taskId, day: day});
    }

    pending.forEach(function (task) {
      var id = String(task.id);
      var day = task.due_date;
      var time = task.due_time && task.due_time.slice(0, 5);
      if (day && day <= today) {
        add('deadline:' + id + ':' + day + ':' + (time || ''), 'deadline', localTime(day, '00:00'), task.title, id, day);
      }
      if (!day || day === today) {
        (Array.isArray(task.remind_at) ? task.remind_at : []).forEach(function (reminder) {
          var at = localTime(today, reminder);
          add('reminder:' + id + ':' + at, 'reminder', at, task.title, id, today);
        });
      }
      if (day && time) {
        var dueAt = localTime(day, time);
        add('reminder:' + id + ':' + dueAt, 'reminder', dueAt, task.title, id, day);
      }
    });

    var work = typeof cfg.work === 'function' ? cfg.work() || [] : [];
    var returnCount = 0;
    var waitingCount = 0;
    work.forEach(function (notice) {
      if (notice.type !== 'return' && notice.type !== 'waiting') return;
      var id = String(notice.taskId);
      var task = byId.get(id);
      if (!task) return;
      var at = workTime(notice.at);
      if (!Number.isFinite(at) || at > now) return;
      if (notice.type === 'return') returnCount++;
      else waitingCount++;
      add('work:' + notice.type + ':' + id + ':' + (notice.id || at), notice.type, at, task.title, id, dayKey(new Date(at)));
    });

    var eveningAt = localTime(today, cfg.schedule && cfg.schedule.to || '21:00');
    if (eveningAt <= now) {
      var dueToday = pending.filter(function (task) { return task.due_date === today; }).length;
      var overdue = pending.filter(function (task) { return task.due_date && task.due_date < today; }).length;
      if (dueToday || overdue || returnCount || waitingCount) {
        var completed = (cfg.log || []).filter(function (row) { return dayKey(new Date(row.created_at)) === today; }).length;
        var parts = ['Сделано: ' + completed];
        if (dueToday) parts.push('На сегодня: ' + dueToday);
        if (overdue) parts.push('Просрочено: ' + overdue);
        if (returnCount) parts.push('Вернуться: ' + returnCount);
        if (waitingCount) parts.push('Проверить ответ: ' + waitingCount);
        add('summary:' + today, 'summary', eveningAt, parts.join(' · '), null, today);
      }
    }
    return Array.from(found.values());
  }

  function stored() {
    try {
      var previous = JSON.parse(localStorage.getItem(STORAGE_PREFIX + userId) || '[]');
      return Array.isArray(previous) ? previous : [];
    } catch (error) {
      return [];
    }
  }

  function save() {
    try { localStorage.setItem(STORAGE_PREFIX + userId, JSON.stringify(entries)); } catch (error) { /* Current tab keeps the list. */ }
  }

  function updateEntries(now) {
    var visibleIds = new Set((options.tasks || []).map(function (task) { return String(task.id); }));
    var unique = new Map();
    entries.concat(stored()).forEach(function (item) {
      if (!item || typeof item.id !== 'string' || typeof item.body !== 'string' || !Object.prototype.hasOwnProperty.call(labels, item.kind)) return;
      if (!Number.isFinite(item.at) || item.at > now || now - item.at >= KEEP || (item.taskId && !visibleIds.has(item.taskId))) return;
      var previous = unique.get(item.id);
      if (!previous || item.read) unique.set(item.id, item);
    });
    collect(now, options).forEach(function (item) {
      var previous = unique.get(item.id);
      item.read = !!(previous && previous.read);
      unique.set(item.id, item);
    });
    entries = Array.from(unique.values()).sort(function (a, b) { return b.at - a.at; }).slice(0, MAX_ENTRIES);
  }

  function el(tag, className, value) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  }

  function button(className, value) {
    var node = el('button', className, value);
    node.type = 'button';
    return node;
  }

  function updateBell() {
    var count = entries.filter(function (item) { return !item.read; }).length;
    var accessibleName = count ? 'Уведомления. Непрочитанных: ' + count : 'Уведомления';
    bell.setAttribute('aria-label', accessibleName);
    bell.setAttribute('aria-expanded', String(!!(dialog && dialog.open)));
    var badge = bell.querySelector('.zdn-badge');
    badge.hidden = !count;
    badge.textContent = count > 99 ? '99+' : String(count);
  }

  function drawList() {
    if (!dialog || !dialog.open) return;
    var activeId = list.contains(document.activeElement) && document.activeElement.dataset.notice;
    var scroll = list.scrollTop;
    var today = dayKey(new Date());
    var tasks = new Map((options.tasks || []).map(function (task) { return [String(task.id), task]; }));
    var fragment = document.createDocumentFragment();
    if (!entries.length) fragment.append(el('p', 'zdn-empty', 'Уведомлений пока нет.'));
    var focused;
    entries.forEach(function (item) {
      var row = button('zdn-item' + (item.read ? '' : ' zdn-unread'));
      row.dataset.notice = item.id;
      if (item.id === activeId) focused = row;
      var meta = el('span', 'zdn-meta');
      meta.append(el('strong', '', eventTitle(item, today, tasks)));
      var at = new Date(item.at);
      var stamp = item.kind === 'deadline'
        ? (dayKey(at) === today ? 'Сегодня' : dateText.format(at))
        : (dayKey(at) === today ? timeText.format(at) : dateText.format(at) + ', ' + timeText.format(at));
      meta.append(el('span', '', stamp));
      row.append(meta, el('span', 'zdn-body', item.body));
      fragment.append(row);
    });
    list.replaceChildren(fragment);
    list.scrollTop = scroll;
    if (focused) focused.focus({preventScroll: true});
    markAll.disabled = !entries.some(function (item) { return !item.read; });
  }

  function refresh(force) {
    if (!options || !host.isConnected || (document.hidden && force !== true)) return;
    var before = JSON.stringify(entries);
    updateEntries(Date.now());
    updateBell();
    var changed = before !== JSON.stringify(entries);
    if (changed) save();
    if (changed || force === true) drawList();
  }

  function markRead(id) {
    entries.forEach(function (item) {
      if (!id || item.id === id) item.read = true;
    });
    save();
    updateBell();
    drawList();
  }

  function dialogElement() {
    var element = el('dialog', 'zdn-drawer');
    element.id = 'zadachi-notification-drawer';
    element.setAttribute('aria-labelledby', 'zdn-title');
    var top = el('header', 'zdn-heading');
    var title = el('h2', '', 'Уведомления');
    title.id = 'zdn-title';
    var close = button('iconbtn', '×');
    close.setAttribute('aria-label', 'Закрыть уведомления');
    close.addEventListener('click', function () { element.close(); });
    top.append(title, close);

    var actions = el('div', 'zdn-actions');
    markAll = button('link', 'Отметить всё прочитанным');
    markAll.addEventListener('click', function () { markRead(); });
    var settings = button('link', 'Настройки уведомлений');
    settings.addEventListener('click', function () {
      element.close();
      if (options && options.openSettings) options.openSettings();
    });
    actions.append(markAll, settings);

    list = el('div', 'zdn-list');
    list.addEventListener('click', function (event) {
      var row = event.target.closest('[data-notice]');
      if (!row) return;
      var notice = entries.find(function (item) { return item.id === row.dataset.notice; });
      if (!notice) return;
      markRead(notice.id);
      if (notice.taskId && options.openTask) {
        element.close();
        options.openTask(notice.taskId);
      } else if (notice.kind === 'summary' && options.openSummary) {
        element.close();
        options.openSummary();
      }
    });

    element.append(top, actions, list);
    element.addEventListener('click', function (event) {
      if (event.target !== element) return;
      var rect = element.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) element.close();
    });
    element.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') event.stopPropagation();
    });
    element.addEventListener('close', function () {
      if (bell) updateBell();
    });
    document.body.append(element);
    return element;
  }

  function mount(target, config) {
    if (!target || !config || !config.userId) { unmount(); return; }
    if (userId !== config.userId) {
      unmount();
      userId = config.userId;
      entries = stored();
    }
    options = config;
    if (host !== target) {
      host = target;
      bell = button('iconbtn zdn-bell');
      if (config.icon) bell.innerHTML = config.icon('bell');
      else bell.textContent = '🔔';
      bell.setAttribute('aria-haspopup', 'dialog');
      bell.setAttribute('aria-controls', 'zadachi-notification-drawer');
      var badge = el('span', 'zdn-badge');
      badge.setAttribute('aria-hidden', 'true');
      bell.append(badge);
      bell.addEventListener('click', function () {
        refresh();
        if (!dialog) dialog = dialogElement();
        dialog.showModal();
        updateBell();
        drawList();
      });
      host.replaceChildren(bell);
    }
    refresh(true);
    if (!timer) timer = setInterval(refresh, 30000);
  }

  function unmount() {
    if (timer) clearInterval(timer);
    if (dialog) dialog.remove();
    if (host) host.replaceChildren();
    options = host = bell = dialog = list = markAll = userId = timer = null;
    entries = [];
  }

  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('storage', function (event) {
    if (userId && event.key === STORAGE_PREFIX + userId) refresh();
  });
  window.ZadachiNotifications = {mount: mount, unmount: unmount};
})();
