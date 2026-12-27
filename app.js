/* Мини-апп задач. Данные: Google Таблица через API Apps Script. Логика дат и разбора: core.js. */
(function () {
  'use strict';

  var API_URL = 'https://script.google.com/macros/s/AKfycbwbQlNgC1eOh2c5zH09brCKHO-ttNCUhXtAjwKav5PeqZYlVRv0splsT2kFkDr_uVC6/exec';
  var CACHE_KEY = 'tasks.cache.v2';
  var CLAUDE = 'Claude';
  var UI_KEY = 'tasks.ui.v1';
  var COLORS = ['#7FA7C9', '#A58FD0', '#4CB782', '#E8A33D', '#5FB3B3', '#C98BB9', '#F06A6E'];
  var DONE_KEY = 'tasks.done.v1';
  var DRAFT_KEY = 'tasks.logdraft.v1';
  var LOG_TYPES = ['Сделано', 'Ждем', 'План', 'Заметка'], LOG_OFF = 'Убрано';
  var WIP_LIMIT = 5;
  var TAB_TITLES = { today: 'Сегодня', plan: 'План', board: 'Доска', log: 'Итоги', claude: 'Claude' };
  var ST = { NEW: 'Новая', WORK: 'В работе', WAIT: 'Жду ответа', DONE: 'Готово', CANCEL: 'Отменена' };

  var tg = window.Telegram && window.Telegram.WebApp;
  var params = new URLSearchParams(location.search);
  var DEMO = params.get('demo') === '1' || window.__TASKS_DEMO === true;
  var initData = tg && tg.initData || '';
  var inTelegram = !!initData;

  var state = {
    meta: null, tasks: [], agent: null, log: null, logWeek: null, tab: 'today', plan: 'week', boardCol: 0, theme: 'dark', sel: 0, sphere: '', project: '', loaded: false, error: '',
    updatedAt: 0, collapsedNoDate: true, openReports: {}, drafts: {}, doneLocal: []
  };
  var $ = function (id) { return document.getElementById(id); };

  /* ---------- Telegram ---------- */
  function haptic(kind) {
    try {
      var h = tg && tg.HapticFeedback; if (!h || !inTelegram) return;
      if (kind === 'success' || kind === 'error' || kind === 'warning') h.notificationOccurred(kind);
      else if (kind === 'select') h.selectionChanged();
      else h.impactOccurred(kind || 'light');
    } catch (e) { }
  }
  function setupTelegram() {
    if (!tg) return;
    try {
      tg.ready(); tg.expand();
      if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
      applyTgColors();
      if (inTelegram) document.documentElement.classList.add('tg');
      var desk = /^(tdesktop|macos|weba|webk|web|unigram)$/.test(tg.platform || '');
      if (desk && tg.requestFullscreen && tg.isVersionAtLeast && tg.isVersionAtLeast('8.0')) {
        $('btnFull').hidden = false;
        tg.onEvent('fullscreenChanged', function () { $('btnFull').hidden = !!tg.isFullscreen; });
      }
    } catch (e) { }
  }

  function themeColors() { return state.theme === 'light' ? { bg: '#F0F5F7', bar: '#E6EEF2' } : { bg: '#101820', bar: '#0D141B' }; }
  function applyTgColors() {
    if (!tg) return;
    var c = themeColors();
    try { if (tg.setHeaderColor) tg.setHeaderColor(c.bg); if (tg.setBackgroundColor) tg.setBackgroundColor(c.bg); if (tg.setBottomBarColor) tg.setBottomBarColor(c.bar); } catch (e) { }
  }
  function applyTheme() {
    document.documentElement.classList.toggle('light', state.theme === 'light');
    document.documentElement.classList.toggle('dark', state.theme !== 'light');
    var meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = themeColors().bg;
    $('sideTheme').textContent = state.theme === 'light' ? 'Темная тема' : 'Светлая тема';
    applyTgColors();
  }
  function toggleTheme() { state.theme = state.theme === 'light' ? 'dark' : 'light'; applyTheme(); saveUi(); haptic('select'); }

  /* ---------- Кеш ---------- */
  function readJSON(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }
  function writeJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { } }
  function saveCache() { if (!DEMO && state.meta) writeJSON(CACHE_KEY, { meta: state.meta, tasks: state.tasks, agent: state.agent, log: state.log && state.log.filter(function (e) { return e.row; }), at: state.updatedAt }); }
  function saveUi() { writeJSON(UI_KEY, { tab: state.tab, plan: state.plan, boardCol: state.boardCol, theme: state.theme, sphere: state.sphere, project: state.project }); }
  /* Закрытые задачи для колонки "Готово" (API отдает только открытые, поэтому помним закрытые здесь 7 дней) */
  function loadDoneLocal() {
    var lim = ymdAdd(localToday(), -7);
    state.doneLocal = (DEMO ? [] : readJSON(DONE_KEY) || []).filter(function (t) { return t && t.closed && t.closed >= lim; });
  }
  function rememberDone(t) {
    if (!t || t.id < 0) return;
    var x = clone(t); x.status = ST.DONE; x.closed = x.closed || today();
    state.doneLocal = [x].concat(state.doneLocal.filter(function (d) { return d.id !== t.id; })).slice(0, 60);
    if (!DEMO) writeJSON(DONE_KEY, state.doneLocal);
  }
  function forgetDone(id) { state.doneLocal = state.doneLocal.filter(function (d) { return d.id !== id; }); if (!DEMO) writeJSON(DONE_KEY, state.doneLocal); }

  /* ---------- API ---------- */
  function api(method, p) {
    if (DEMO) return demoApi(method, p || {});
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 25000);
    return fetch(API_URL, {
      method: 'POST', body: JSON.stringify({ initData: initData, method: method, params: p || {} }),
      signal: ctrl ? ctrl.signal : undefined, redirect: 'follow'
    }).then(function (r) { return r.json(); }).then(function (j) {
      clearTimeout(timer);
      if (!j.ok) { var e = new Error(j.error || 'Ошибка'); e.code = j.code; throw e; }
      return j.data;
    }, function (err) {
      clearTimeout(timer);
      var e = new Error(err && err.name === 'AbortError' ? 'Сервер долго не отвечает' : 'Нет связи с сервером'); e.code = 0; throw e;
    });
  }

  /* ---------- Помощники ---------- */
  function today() { return state.meta && state.meta.todayLocal || localToday(); }
  function localToday() {
    var parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    return parts.slice(0, 10);
  }
  function sphereColor(s) {
    var i = state.meta ? state.meta.spheres.indexOf(s) : -1;
    return COLORS[(i < 0 ? 6 : i) % COLORS.length];
  }
  function projectsOf(s) { return state.meta ? state.meta.projects.filter(function (p) { return p.sphere === s; }).map(function (p) { return p.project; }) : []; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function findTask(id) { for (var i = 0; i < state.tasks.length; i++) if (state.tasks[i].id === id) return state.tasks[i]; return null; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function isOpen(t) { return t.status !== ST.DONE && t.status !== ST.CANCEL; }
  function isClaude(t) { return String(t.executor || '').toLowerCase() === 'claude'; }
  function replaceTask(t) {
    var i = state.tasks.findIndex(function (x) { return x.id === t.id; });
    if (!isOpen(t)) { if (i >= 0) state.tasks.splice(i, 1); return; }
    if (i >= 0) state.tasks[i] = t; else state.tasks.push(t);
  }
  function plural(n, a, b, c) { var m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c; }

  /* ---------- Отрисовка ---------- */
  function renderChips() {
    var spheres = state.meta ? state.meta.spheres : [];
    var html = '<button class="chip' + (!state.sphere ? ' active' : '') + '" data-sphere="">Все</button>';
    spheres.forEach(function (s) {
      html += '<button class="chip' + (state.sphere === s ? ' active' : '') + '" data-sphere="' + esc(s) + '" style="--c:' + sphereColor(s) + '"><span class="dot"></span>' + esc(s) + '</button>';
    });
    $('sphereChips').innerHTML = html;
    $('sphereChips').hidden = state.tab === 'log'; // итоги не делятся по сферам
    var mine = state.tasks.filter(function (t) { return isOpen(t) && !isClaude(t); });
    var cnt = function (s) { return mine.filter(function (t) { return !s || t.sphere === s; }).length; };
    $('sideSpheres').innerHTML = '<button class="nav-item' + (!state.sphere ? ' active' : '') + '" data-sphere=""><span class="lbl">Все сферы</span><span class="nav-n">' + (state.meta ? cnt('') : '') + '</span></button>' +
      spheres.map(function (s) {
        return '<button class="nav-item' + (state.sphere === s ? ' active' : '') + '" data-sphere="' + esc(s) + '" style="--c:' + sphereColor(s) + '"><span class="lbl"><span class="dot"></span>' + esc(s) + '</span><span class="nav-n">' + cnt(s) + '</span></button>';
      }).join('');
    var projects = state.sphere ? projectsOf(state.sphere) : [];
    var pc = $('projectChips');
    pc.hidden = !projects.length || state.tab === 'log';
    if (projects.length) {
      pc.innerHTML = '<button class="chip' + (!state.project ? ' active' : '') + '" data-project="">Все проекты</button>' +
        projects.map(function (p) { return '<button class="chip' + (state.project === p ? ' active' : '') + '" data-project="' + esc(p) + '">' + esc(p) + '</button>'; }).join('');
    }
  }

  var NOTE_ICO = '<svg class="note-ico" width="14" height="14" viewBox="0 0 24 24" aria-label="Есть заметка"><path d="M5 4h14v11l-5 5H5z M14 20v-5h5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
  var CHECK_ICO = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function cardHtml(t, mode) {
    var td = today(), pills = '';
    if (mode === 'overdue' && t.deadline) {
      var d = ymdDiff(t.deadline, td);
      pills += '<span class="pill red">просрочено ' + d + ' дн.</span>';
    } else if (mode === 'month' && t.deadline) {
      pills += '<span class="pill">' + esc(dayLabel(t.deadline, td)) + '</span>';
    }
    if (t.status === ST.WAIT) { var wd = t.waitSince ? ymdDiff(t.waitSince, td) : 0; pills += '<span class="pill wait">' + (wd > 0 ? 'жду ' + wd + ' дн.' : 'жду ответа') + '</span>'; }
    else if (t.status === ST.WORK) pills += '<span class="pill">в работе</span>';
    var label = t.sphere + (t.project ? ' / ' + t.project : '');
    var waitBtn = t.status === ST.WAIT ? '<button class="act" data-act="work">В работу</button>' : '<button class="act" data-act="wait">Жду ответа</button>';
    var pending = t.id < 0 ? ' pending' : '';
    var sel = state.sel === t.id ? ' sel' : '';
    return '<div class="card' + pending + sel + '" data-id="' + t.id + '">' +
      '<div class="card-bg"><span>Готово</span><span>Завтра</span></div>' +
      '<div class="card-inner">' +
        '<button class="check" data-act="done" aria-label="Готово">' + CHECK_ICO + '</button>' +
        '<div class="card-body">' +
          '<button class="card-open" data-act="open">' +
            '<div class="title">' + esc(t.title) + (t.note ? NOTE_ICO : '') + '</div>' +
            '<div class="meta"><span class="tag" style="--c:' + sphereColor(t.sphere) + '"><span class="dot"></span>' + esc(label) + '</span>' + pills + '</div>' +
          '</button>' +
          '<div class="card-actions">' +
            '<button class="act" data-act="tomorrow">Завтра</button>' +
            '<button class="act" data-act="week">+неделя</button>' + waitBtn +
          '</div>' +
        '</div>' +
      '</div></div>';
  }

  function section(title, tasks, mode, opts) {
    opts = opts || {};
    if (!tasks.length && !opts.showEmpty) return '';
    var head = '<div class="section-head' + (opts.red ? ' red' : '') + '"><span>' + esc(title) +
      (opts.range ? ' <span class="range">' + esc(opts.range) + '</span>' : '') + '</span><span class="n">' + tasks.length + '</span></div>';
    return '<div class="section">' + head + '<div class="list' + (opts.compact ? ' compact' : '') + '">' +
      tasks.map(function (t) { return cardHtml(t, mode); }).join('') + '</div></div>';
  }

  function skeleton() {
    var card = '<div class="sk-card"><div class="sk sk-dot"></div><div style="flex:1"><div class="sk sk-line" style="width:72%"></div><div class="sk sk-line" style="width:38%;height:10px"></div></div></div>';
    return '<div class="section"><div class="section-head"><span class="sk" style="width:90px;height:12px;display:block"></span></div><div class="list">' + card + card + card + '</div></div>' +
      '<div class="section"><div class="section-head"><span class="sk" style="width:70px;height:12px;display:block"></span></div><div class="list">' + card + card + '</div></div>';
  }

  var WD_FULL = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
  var MONTH_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  function renderHead() {
    var td = today(), p = td.split('-');
    $('headDate').textContent = WD_FULL[ymdWeekday(td)] + ', ' + (+p[2]) + ' ' + MONTH_GEN[+p[1] - 1] + (state.sphere && state.tab !== 'log' ? ' · ' + state.sphere : '');
    $('quickBar').hidden = state.tab === 'log';
    $('logTop').hidden = state.tab !== 'log' || !state.log;
    $('headTitle').textContent = TAB_TITLES[state.tab] || 'Задачи';
    $('content').classList.toggle('wide', state.tab === 'board');
  }

  function render() {
    if (state.tab === 'log' && !state.log && (state.loaded || state.error)) state.tab = 'today'; // итоги не пришли
    renderChips(); renderHead();
    var content = $('content');
    if (!state.meta) {
      content.innerHTML = state.error ? '<div class="empty"><b>Не удалось загрузить</b>' + esc(state.error) + '</div>' : skeleton();
      updateCounts(null);
      return;
    }
    var td = today();
    var filtered = filterTasks(state.tasks.filter(function (t) { return !isClaude(t); }), state.sphere, state.project);
    var v = buildViews(filtered, td, state.meta.spheres);
    var html = '';
    if (state.tab === 'log') {
      html = state.log ? renderLog() : skeleton();
    } else if (state.tab === 'claude') {
      html = renderClaude();
    } else if (state.tab === 'board') {
      html = renderBoard(filtered);
    } else if (state.tab === 'today') {
      html += section('Просрочено', v.today.overdue, 'overdue', { red: true });
      html += section('На сегодня', v.today.today, 'today');
      html += section('Жду ответа 3+ дней', v.today.waiting, 'wait');
      if (!v.today.overdue.length && !v.today.today.length && !v.today.waiting.length) {
        var next = v.week.days.filter(function (d) { return d.ymd > td; })[0];
        html = '<div class="empty"><b>На сегодня все</b>' + (next ? 'Ближайшее: ' + esc(next.label) + ', ' + next.tasks.length + ' ' + plural(next.tasks.length, 'задача', 'задачи', 'задач') : 'Ближайших задач нет') + '</div>';
      }
    } else {
      html += '<div class="plan-bar"><div class="seg2"><button class="seg-btn' + (state.plan === 'week' ? ' on' : '') + '" data-act="plan" data-v="week">Неделя · ' + v.counts.week + '</button>' +
        '<button class="seg-btn' + (state.plan === 'month' ? ' on' : '') + '" data-act="plan" data-v="month">Месяц · ' + v.counts.month + '</button></div></div>';
      if (state.plan === 'week') {
        v.week.days.forEach(function (d) { html += section(d.label, d.tasks, 'week'); });
        if (!v.week.days.length) html += '<div class="empty"><b>Неделя свободна</b>Задач на 7 дней нет</div>';
      } else {
        v.month.weeks.forEach(function (w) { html += section(w.label, w.tasks, 'month', { range: /неделя/.test(w.label) ? w.range : '' }); });
        if (!v.month.weeks.length) html += '<div class="empty"><b>Месяц свободен</b>Задач на 30 дней нет</div>';
      }
      if (v.month.noDate.length) {
        html += '<div class="section"><button class="section-head collapse-btn" data-act="toggleNoDate" aria-expanded="' + !state.collapsedNoDate + '"><span>Без срока<span class="chev">›</span></span><span class="n">' + v.month.noDate.length + '</span></button>' +
          (state.collapsedNoDate ? '' : '<div class="list">' + v.month.noDate.map(function (t) { return cardHtml(t, 'nodate'); }).join('') + '</div>') + '</div>';
      }
    }
    if (state.error) html = '<div class="banner">' + esc(state.error) + '</div>' + html;
    content.innerHTML = html;
    updateCounts(v.counts, filtered);
    if (state.tab === 'board') afterBoardRender();
    boardDragId = 0;
  }

  /* ---------- Доска ---------- */
  var boardDragId = 0;
  var BOARD = [ST.NEW, ST.WORK, ST.WAIT, ST.DONE];
  var BOARD_NAMES = {}; BOARD_NAMES[ST.NEW] = 'Новые'; BOARD_NAMES[ST.WORK] = 'В работе'; BOARD_NAMES[ST.WAIT] = 'Жду ответа'; BOARD_NAMES[ST.DONE] = 'Готово';
  function boardColumns(filtered) {
    var cols = {}; BOARD.forEach(function (s) { cols[s] = []; });
    filtered.forEach(function (t) { (cols[t.status] || cols[ST.NEW]).push(t); });
    var byDl = function (a, b) { return (a.deadline || '9999') < (b.deadline || '9999') ? -1 : (a.deadline || '9999') > (b.deadline || '9999') ? 1 : a.id - b.id; };
    [ST.NEW, ST.WORK].forEach(function (s) { cols[s].sort(byDl); });
    cols[ST.WAIT].sort(function (a, b) { return (a.waitSince || '9') < (b.waitSince || '9') ? -1 : 1; });
    var openIds = {}; state.tasks.forEach(function (t) { openIds[t.id] = 1; });
    cols[ST.DONE] = state.doneLocal.filter(function (t) { return !openIds[t.id] && !isClaude(t) && (!state.sphere || t.sphere === state.sphere) && (!state.project || t.project === state.project); })
      .sort(function (a, b) { return (b.closed || '').localeCompare(a.closed || '') || b.id - a.id; });
    return cols;
  }
  function kcardHtml(t) {
    var td = today(), pills = '';
    if (t.status === ST.DONE) pills = t.closed ? '<span>закрыто ' + esc(dayLabel(t.closed, td).split(',')[0].toLowerCase()) + '</span>' : '';
    else {
      if (t.deadline) pills += '<span class="pill' + (t.deadline < td ? ' red' : '') + '">' + esc(t.deadline < td ? 'просрочено ' + ymdDiff(t.deadline, td) + ' дн.' : dayLabel(t.deadline, td).split(',')[0].toLowerCase()) + '</span>';
      if (t.status === ST.WAIT) { var wd = t.waitSince ? ymdDiff(t.waitSince, td) : 0; pills += '<span class="pill wait">' + (wd > 0 ? 'жду ' + wd + ' дн.' : 'жду') + '</span>'; }
    }
    var label = t.sphere + (t.project ? ' / ' + t.project : '');
    return '<button class="kcard' + (state.sel === t.id ? ' sel' : '') + (t.id < 0 ? ' pending' : '') + '" data-id="' + t.id + '" draggable="' + (t.id > 0 && !isPhone()) + '">' +
      '<div class="title">' + esc(t.title) + (t.note ? NOTE_ICO : '') + '</div>' +
      '<div class="meta"><span class="tag" style="--c:' + sphereColor(t.sphere) + '"><span class="dot"></span>' + esc(label) + '</span>' + pills + '</div></button>';
  }
  function renderBoard(filtered) {
    var cols = boardColumns(filtered);
    var seg = '<div class="board-seg">' + BOARD.map(function (s, i) {
      return '<button class="chip' + (state.boardCol === i ? ' active' : '') + '" data-act="bcol" data-i="' + i + '">' + BOARD_NAMES[s] + ' <span class="n">' + cols[s].length + '</span></button>';
    }).join('') + '</div>';
    var html = seg + '<div class="board" id="board">' + BOARD.map(function (s, i) {
      var list = cols[s], over = s === ST.WORK && list.length > WIP_LIMIT;
      var n = s === ST.WORK ? list.length + ' / ' + WIP_LIMIT : s === ST.DONE ? 'за 7 дней · ' + list.length : String(list.length);
      var body = list.map(kcardHtml).join('');
      if (s === ST.DONE && !list.length) body = '<div class="col-hint">Перетащи сюда, чтобы закрыть</div>';
      var add = s === ST.DONE ? '' : '<button class="col-add" data-act="coladd" data-st="' + esc(s) + '">+ Задача</button>';
      return '<section class="col' + (over ? ' over' : '') + (s === ST.DONE ? ' done' : '') + '" data-st="' + esc(s) + '" data-i="' + i + '">' +
        '<div class="col-head"><b>' + BOARD_NAMES[s] + '</b><span class="n">' + n + '</span></div>' +
        '<div class="col-list">' + body + '</div>' + add + '</section>';
    }).join('') + '</div>' +
      '<div class="board-note">Листай колонки свайпом. Долгое нажатие на карточку: перенести в другую колонку.</div>';
    return html;
  }
  function afterBoardRender() {
    var b = $('board'); if (!b) return;
    if (isPhone()) { b.scrollLeft = state.boardCol * colStep(b); }
  }
  function colStep(b) { var c = b.querySelector('.col'); return c ? c.offsetWidth + 12 : b.clientWidth; }
  function isPhone() { return !window.matchMedia('(min-width: 900px)').matches; }
  function setStatus(id, status) {
    var t = findTask(id);
    if (!t) { // из колонки "Готово"
      var d = state.doneLocal.filter(function (x) { return x.id === id; })[0];
      if (!d || status === ST.DONE) return;
      actRestore(id, status, d); toast('#' + id + ': ' + BOARD_NAMES[status].toLowerCase()); return;
    }
    if (t.status === status || id < 0) return;
    if (status === ST.DONE) { actDone(id); return; }
    haptic('light');
    var td = today();
    optimistic(id, function (x) { x.status = status; if (status === ST.WAIT) x.waitSince = td; }, 'setStatus', { id: id, status: status }).catch(function () { });
    var wip = state.tasks.filter(function (x) { return x.status === ST.WORK && !isClaude(x); }).length;
    toast('#' + id + ': ' + BOARD_NAMES[status].toLowerCase() + (status === ST.WORK && wip > WIP_LIMIT ? '. В работе уже ' + wip + ', лимит ' + WIP_LIMIT : ''));
  }
  function setupBoard() {
    var content = $('content');
    content.addEventListener('dragstart', function (e) {
      var c = e.target.closest && e.target.closest('.kcard'); if (!c || +c.dataset.id < 0) return;
      boardDragId = +c.dataset.id; c.classList.add('dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(boardDragId)); } catch (er) { }
    });
    content.addEventListener('dragend', function () {
      boardDragId = 0; document.querySelectorAll('.kcard.dragging').forEach(function (x) { x.classList.remove('dragging'); });
      document.querySelectorAll('.col.drop').forEach(function (x) { x.classList.remove('drop'); });
    });
    content.addEventListener('dragover', function (e) {
      if (!boardDragId) return; var col = e.target.closest('.col'); if (!col) return;
      e.preventDefault();
      document.querySelectorAll('.col.drop').forEach(function (x) { if (x !== col) x.classList.remove('drop'); });
      col.classList.add('drop');
    });
    content.addEventListener('drop', function (e) {
      var col = e.target.closest('.col'); if (!col || !boardDragId) return;
      e.preventDefault(); var id = boardDragId; boardDragId = 0; col.classList.remove('drop');
      setStatus(id, col.dataset.st);
    });
    // Телефон: свайп колонок и долгое нажатие
    content.addEventListener('scroll', function (e) {
      if (e.target.id !== 'board' || !isPhone()) return;
      var b = e.target, i = Math.round(b.scrollLeft / colStep(b));
      if (i !== state.boardCol && i >= 0 && i < BOARD.length) {
        state.boardCol = i; saveUi();
        document.querySelectorAll('.board-seg .chip').forEach(function (c, k) { c.classList.toggle('active', k === i); });
      }
    }, true);
    var lpTimer = null, lpCard = null, sx = 0, sy = 0;
    content.addEventListener('touchstart', function (e) {
      var c = e.target.closest('.kcard'); if (!c || +c.dataset.id < 0) return;
      lpCard = c; sx = e.touches[0].clientX; sy = e.touches[0].clientY; c.classList.add('press');
      lpTimer = setTimeout(function () { lpTimer = null; c.classList.remove('press'); c.dataset.lp = '1'; haptic('medium'); openStatusSheet(+c.dataset.id); }, 480);
    }, { passive: true });
    var cancelLp = function () { if (lpTimer) clearTimeout(lpTimer); lpTimer = null; if (lpCard) lpCard.classList.remove('press'); lpCard = null; };
    content.addEventListener('touchmove', function (e) { if (lpCard && (Math.abs(e.touches[0].clientX - sx) > 8 || Math.abs(e.touches[0].clientY - sy) > 8)) cancelLp(); }, { passive: true });
    content.addEventListener('touchend', function (e) {
      if (lpCard && lpCard.dataset.lp) { e.preventDefault(); var c = lpCard; setTimeout(function () { delete c.dataset.lp; }, 400); }
      cancelLp();
    });
    content.addEventListener('touchcancel', cancelLp);
    content.addEventListener('contextmenu', function (e) { if (e.target.closest('.kcard') && isPhone()) e.preventDefault(); });
  }
  var stId = 0, stOpenedAt = 0;
  function openStatusSheet(id) {
    var t = findTask(id) || state.doneLocal.filter(function (x) { return x.id === id; })[0]; if (!t) return;
    stId = id;
    $('stHead').textContent = t.title.length > 60 ? t.title.slice(0, 58) + '…' : t.title;
    $('stList').innerHTML = BOARD.map(function (s) { return '<button class="st-opt' + (t.status === s ? ' on' : '') + '" data-st="' + esc(s) + '"><span>' + BOARD_NAMES[s] + '</span><span>' + (t.status === s ? 'сейчас' : '') + '</span></button>'; }).join('');
    $('stSheet').hidden = false; $('stBackdrop').hidden = false; stOpenedAt = Date.now();
  }
  function closeStatusSheet() { $('stSheet').hidden = true; $('stBackdrop').hidden = true; stId = 0; }

  /* ---------- Вкладка Claude ---------- */
  var ST_ORDER = {};
  ST_ORDER[ST.WORK] = 0; ST_ORDER[ST.WAIT] = 1; ST_ORDER[ST.NEW] = 2;
  function fmtStamp(s) { var m = String(s || '').match(/^(\d{2})\.(\d{2})\.\d{4}\s+(\d{1,2}:\d{2})/); return m ? m[1] + '.' + m[2] + ' в ' + m[3] : String(s || ''); }
  function sphereTag(sphere, extra) { return '<span class="tag" style="--c:' + sphereColor(sphere) + '"><span class="dot"></span>' + esc(sphere) + (extra ? ' ' + esc(extra) : '') + '</span>'; }
  function claudeTaskCard(t) {
    var td = today(), pills = '';
    if (t.status === ST.WORK) pills += '<span class="pill blue">в работе</span>';
    else if (t.status === ST.WAIT) pills += '<span class="pill wait">ждет тебя</span>';
    else if (t.status === ST.DONE) pills += '<span class="pill green">готово' + (t.closed ? ' ' + esc(dayLabel(t.closed, td).toLowerCase()) : '') + '</span>';
    else pills += '<span class="pill">в очереди</span>';
    if (t.deadline && t.status !== ST.DONE) pills += '<span class="pill' + (t.deadline < td ? ' red' : '') + '">' + esc(deadlineShort(t.deadline, td)) + '</span>';
    var result = t.result ? '<div class="result">' + esc(t.result) + '</div>' : '';
    return '<div class="card c-task" data-id="' + t.id + '"><div class="card-inner"><div class="card-body">' +
      '<button class="card-open" data-act="open"><div class="title">' + esc(t.title) + '</div>' +
      '<div class="meta">' + sphereTag(t.sphere, t.project ? '/ ' + t.project : '') + pills + '<span class="pill ghost">#' + t.id + '</span></div>' + result +
      '</button></div></div></div>';
  }
  function questionCard(q) {
    var opts = q.options && q.options.length ? '<div class="q-opts">' + q.options.map(function (o, i) {
      return '<button class="q-opt" data-act="qopt" data-row="' + q.row + '" data-i="' + i + '">' + esc(o) + '</button>'; }).join('') + '</div>' : '';
    return '<div class="q-card" data-row="' + q.row + '">' +
      '<div class="meta">' + sphereTag(q.sphere) + (q.taskId ? '<span class="pill ghost">#' + q.taskId + '</span>' : '') + (q.sentAt ? '<span class="q-time">' + esc(fmtStamp(q.sentAt)) + '</span>' : '') + '</div>' +
      '<div class="q-text">' + esc(q.text) + '</div>' + opts +
      '<div class="q-reply"><textarea class="input textarea q-input" rows="1" placeholder="Свой ответ" data-row="' + q.row + '">' + esc(state.drafts[q.row] || '') + '</textarea>' +
      '<button class="q-send" data-act="qsend" data-row="' + q.row + '" aria-label="Отправить"><svg width="20" height="20" viewBox="0 0 24 24"><path d="M4 12l16-8-6 16-2.5-6.5z" fill="currentColor"/></svg></button></div>' +
      '</div>';
  }
  function settingsCard(list, models) {
    if (!list.length) return '';
    return '<div class="section"><div class="section-head"><span>Автопилот</span></div><div class="list ap">' + list.map(function (st) {
      var seg = models.map(function (m) { return '<button class="seg-btn' + (st.model === m ? ' on' : '') + '" data-act="model" data-sphere="' + esc(st.sphere) + '" data-v="' + esc(m) + '">' + esc(m) + '</button>'; }).join('');
      return '<div class="ap-row' + (st.active ? '' : ' off') + '">' +
        '<div class="ap-main"><div class="ap-name">' + sphereTag(st.sphere) + '</div>' +
        '<div class="ap-sub">' + esc(st.schedule || '') + (st.lastRun ? ' · был ' + esc(fmtStamp(st.lastRun)) : ' · еще не запускался') + '</div>' +
        (st.lastResult ? '<div class="ap-last">' + esc(st.lastResult) + '</div>' : '') + '</div>' +
        '<div class="ap-ctl"><button class="switch' + (st.active ? ' on' : '') + '" data-act="active" data-sphere="' + esc(st.sphere) + '" role="switch" aria-checked="' + st.active + '" aria-label="Автопилот"><span></span></button>' +
        '<div class="seg2">' + seg + '</div></div></div>';
    }).join('') + '</div><div class="hint">Модель меняется со следующего запуска</div></div>';
  }
  function renderClaude() {
    var ag = state.agent;
    if (!ag) return '<div class="empty"><b>Автопилот еще не подключен</b>Данные появятся после первого запуска</div>';
    var sph = state.sphere, inSph = function (x) { return !sph || x.sphere === sph; };
    var html = '';
    var qs = (ag.questions || []).filter(inSph);
    if (qs.length) html += '<div class="section"><div class="section-head red"><span>Ждут твоего ответа</span><span class="n">' + qs.length + '</span></div>' + qs.map(questionCard).join('') + '</div>';
    var open = state.tasks.filter(function (t) { return isClaude(t) && isOpen(t) && inSph(t); })
      .sort(function (a, b) { return (ST_ORDER[a.status] || 0) - (ST_ORDER[b.status] || 0) || (a.deadline || '9') .localeCompare(b.deadline || '9') || a.id - b.id; });
    html += '<div class="section"><div class="section-head"><span>Задачи Claude</span><span class="n">' + open.length + '</span></div>' +
      (open.length ? '<div class="list">' + open.map(claudeTaskCard).join('') + '</div>' : '<div class="list"><div class="empty small">Очередь пуста. Поручи задачу кнопкой +</div></div>') + '</div>';
    var done = (ag.tasks || []).filter(function (t) { return t.status === ST.DONE && inSph(t); }).sort(function (a, b) { return (b.closed || '').localeCompare(a.closed || '') || b.id - a.id; });
    if (done.length) html += '<div class="section"><div class="section-head"><span>Сделано за 2 недели</span><span class="n">' + done.length + '</span></div><div class="list">' + done.map(claudeTaskCard).join('') + '</div></div>';
    var ans = (ag.answered || []).filter(inSph);
    if (ans.length) html += '<div class="section"><div class="section-head"><span>Твои ответы, Claude прочитает</span><span class="n">' + ans.length + '</span></div><div class="list">' +
      ans.map(function (a) { return '<div class="mini-row"><div class="mini-q">' + esc(a.text) + '</div><div class="mini-a">' + esc(a.answer) + '</div></div>'; }).join('') + '</div></div>';
    var reps = (ag.reports || []).filter(inSph);
    if (reps.length) html += '<div class="section"><div class="section-head"><span>Сводки запусков</span></div><div class="list">' + reps.map(function (r) {
      var on = !!state.openReports[r.row];
      return '<button class="report' + (on ? ' on' : '') + '" data-act="report" data-row="' + r.row + '"><div class="meta">' + sphereTag(r.sphere) + '<span class="q-time">' + esc(fmtStamp(r.sentAt || r.created)) + '</span></div><div class="report-text">' + esc(r.text) + '</div></button>';
    }).join('') + '</div></div>';
    html += settingsCard((ag.settings || []).filter(inSph), ag.models || []);
    html += '<div class="hint center">Поручить из чата: напиши боту «Claude: что сделать»</div>';
    return html;
  }

  function answerQuestion(row, text) {
    var ag = state.agent; if (!ag || !text) return;
    var q = ag.questions.filter(function (x) { return x.row === row; })[0]; if (!q) return;
    var snap = clone(ag);
    ag.questions = ag.questions.filter(function (x) { return x.row !== row; });
    var a = clone(q); a.answer = text; a.status = 'отвечено'; ag.answered = [a].concat(ag.answered || []);
    delete state.drafts[row];
    haptic('success'); render(); saveCache();
    toast('Ответ передан Claude');
    api('agentAnswer', { row: row, text: text }).catch(function (err) { state.agent = snap; state.drafts[row] = text; fail(err); });
  }
  function changeSettings(sphere, patch) {
    var ag = state.agent; if (!ag) return;
    var st = ag.settings.filter(function (x) { return x.sphere === sphere; })[0]; if (!st) return;
    var snap = clone(st);
    Object.keys(patch).forEach(function (k) { st[k] = patch[k]; });
    haptic('select'); render(); saveCache();
    api('agentSettings', Object.assign({ sphere: sphere }, patch)).then(function (res) { if (res && res.settings) ag.settings = res.settings; render(); saveCache(); })
      .catch(function (err) { Object.keys(snap).forEach(function (k) { st[k] = snap[k]; }); fail(err); });
  }
  function onClaudeClick(e) {
    var b = e.target.closest('[data-act]'); if (!b) return false;
    var act = b.dataset.act;
    if (act === 'qopt') { var q = state.agent.questions.filter(function (x) { return x.row === +b.dataset.row; })[0]; if (q) answerQuestion(q.row, q.options[+b.dataset.i]); return true; }
    if (act === 'qsend') { var row = +b.dataset.row, inp = document.querySelector('.q-input[data-row="' + row + '"]'); var txt = inp ? inp.value.trim() : ''; if (!txt) { haptic('error'); if (inp) inp.focus(); return true; } answerQuestion(row, txt); return true; }
    if (act === 'active') { var st = state.agent.settings.filter(function (x) { return x.sphere === b.dataset.sphere; })[0]; if (st) changeSettings(st.sphere, { active: !st.active }); return true; }
    if (act === 'model') { changeSettings(b.dataset.sphere, { model: b.dataset.v }); return true; }
    if (act === 'report') { var r = +b.dataset.row; state.openReports[r] = !state.openReports[r]; render(); return true; }
    if (act === 'open') {
      var card = b.closest('.card'); var id = card ? +card.dataset.id : 0;
      var t = findTask(id) || (state.agent.tasks || []).filter(function (x) { return x.id === id; })[0];
      if (t) openForm('edit', t); return true;
    }
    return false;
  }

  /* ---------- Вкладка Итоги: журнал недели ---------- */
  var logDraft = { text: '', type: LOG_TYPES[0], who: '', date: '' }; // date пустая = по выбранной неделе
  var logEdit = null; // открытая запись: {entry, type}
  var logTmp = 0;
  var LOG_PILL = { done: ' green', wait: ' wait', plan: '', note: ' ghost' };

  function logType(e) { return LOG_TYPES[['done', 'wait', 'plan', 'note'].indexOf(logKey(e))]; }
  function logWeeks() { return buildLogWeeks(state.log || [], today()); }
  function curWeekFrom() { return state.logWeek === null ? mondayOf(today()) : state.logWeek; }
  function currentLogWeek(weeks) {
    var from = curWeekFrom();
    return weeks.filter(function (w) { return w.from === from; })[0] || weeks.filter(function (w) { return w.from === mondayOf(today()); })[0];
  }
  function setLogWeek(from) { state.logWeek = from === mondayOf(today()) ? null : from; logDraft.date = ''; haptic('select'); render(); }
  function stepLogWeek(d) { // d = 1 вперед, -1 назад; список идет от новых к старым
    var weeks = logWeeks(), i = weeks.indexOf(currentLogWeek(weeks)), w = weeks[i - d];
    if (w) setLogWeek(w.from);
  }
  function saveLogDraft() { if (!DEMO) writeJSON(DRAFT_KEY, logDraft); }
  function renderLogForm() {
    $('logType').innerHTML = chipsHtml(LOG_TYPES, logDraft.type, 'v');
    $('logWho').hidden = logDraft.type !== 'Ждем';
    $('logDate').value = logDraft.date || logDefaultDate(curWeekFrom(), today());
  }
  function renderLogTop(weeks, cur) {
    var i = weeks.indexOf(cur), html = weeks.map(function (w) {
      return '<option value="' + w.from + '">' + esc(w.label === w.range || !w.range ? w.label : w.label + ' · ' + w.range) + (w.count ? ' (' + w.count + ')' : '') + '</option>';
    }).join('');
    var sel = $('logWeek');
    if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; } // открытый список зря не перерисовываем
    sel.value = cur.from;
    $('logPrev').disabled = i >= weeks.length - 1; $('logNext').disabled = i <= 0;
    $('logNow').hidden = cur.from === mondayOf(today());
    renderLogForm();
  }
  function logCard(e) {
    return '<button class="log-row' + (e.row ? '' : ' pending') + '" data-act="logopen" data-row="' + e.row + '"><div class="title">' + esc(e.what) + '</div>' +
      (e.details ? '<div class="log-det">' + esc(e.details) + '</div>' : '') +
      '<div class="meta"><span class="pill' + LOG_PILL[logKey(e)] + '">' + logType(e) + '</span>' + (e.who ? '<span>' + esc(e.who) + '</span>' : '') + (e.row ? '' : '<span>сохраняю</span>') + '</div></button>';
  }
  function renderLog() {
    var weeks = logWeeks(), cur = currentLogWeek(weeks);
    renderLogTop(weeks, cur);
    var copy = '<button class="log-copy" data-act="logcopy">Скопировать для встречи</button>';
    if (!cur.count && !cur.report) return '<div class="empty"><b>За эту неделю записей нет</b>Напиши первую в поле выше или надиктуй Claude</div>';
    var html = '<div class="log-bar"><span>' + cur.count + ' ' + plural(cur.count, 'запись', 'записи', 'записей') + '</span>' + copy + '</div>';
    if (cur.report) {
      html += '<div class="section"><div class="section-head"><span>К встрече</span></div><div class="list"><div class="log-report">' + esc(cur.report) + '</div>' +
        (cur.fresh ? '<div class="log-fresh">После сборки добавлено: ' + cur.fresh + '. В текст это не вошло, попроси Claude собрать заново</div>' : '') + '</div></div>';
    }
    return html + cur.days.map(function (d) {
      return '<div class="section"><div class="section-head"><span>' + esc(d.label) + '</span><span class="n">' + d.items.length + '</span></div>' +
        '<div class="list">' + d.items.map(logCard).join('') + '</div></div>';
    }).join('');
  }

  function addLog() {
    var t = logSplit($('logText').value);
    if (!t.what) { haptic('error'); $('logText').focus(); return; }
    var date = $('logDate').value || logDefaultDate(curWeekFrom(), today());
    var data = { date: date, type: logDraft.type, what: t.what, details: t.details, who: logDraft.type === 'Ждем' ? $('logWho').value.trim() : '' };
    var kept = clone(logDraft), tmp = Object.assign({ row: 0, tmp: ++logTmp }, data);
    state.log.push(tmp);
    var monday = mondayOf(date);
    state.logWeek = monday === mondayOf(today()) ? null : monday; // запись должна остаться на виду
    // черновик в памяти телефона держим, пока сервер не подтвердит запись
    logDraft = { text: '', type: LOG_TYPES[0], who: '', date: '' };
    $('logText').value = ''; $('logWho').value = ''; autosize($('logText'));
    haptic('success'); render();
    api('logAdd', data).then(function (res) {
      dropTmp(tmp.tmp);
      if (!state.log.some(function (e) { return e.row === res.entry.row; })) state.log.push(res.entry);
      saveLogDraft(); render(); saveCache();
    }).catch(function (err) {
      dropTmp(tmp.tmp);
      if (!$('logText').value.trim()) { // возвращаем текст в поле, чтобы не набирать заново
        logDraft = kept; $('logText').value = kept.text; $('logWho').value = kept.who; autosize($('logText')); saveLogDraft();
      }
      fail(err);
    });
  }
  function dropTmp(n) { state.log = (state.log || []).filter(function (e) { return e.tmp !== n; }); }

  function openLogEntry(e) {
    if (!e || !e.row) { toast('Запись еще сохраняется, секунду'); return; }
    logEdit = { entry: clone(e), type: logType(e) };
    $('leText').value = logJoin(e); $('leWho').value = e.who; $('leDate').value = e.date;
    $('leType').innerHTML = chipsHtml(LOG_TYPES, logEdit.type, 'v');
    $('leSheet').hidden = false; $('leBackdrop').hidden = false; autosize($('leText'));
    if (tg && tg.BackButton && inTelegram) tg.BackButton.show();
    haptic('light');
  }
  function closeLogEntry(force) {
    if (!logEdit) return;
    var e = logEdit.entry, dirty = $('leText').value.trim() !== logJoin(e) || $('leWho').value.trim() !== e.who || $('leDate').value !== e.date;
    if (!force && dirty) {
      var ask = 'Выйти без сохранения?';
      if (tg && tg.showConfirm && inTelegram) { tg.showConfirm(ask, function (ok) { if (ok) closeLogEntry(true); }); return; }
      if (!window.confirm(ask)) return;
    }
    logEdit = null; $('leSheet').hidden = true; $('leBackdrop').hidden = true;
    if (tg && tg.BackButton && inTelegram) tg.BackButton.hide();
  }
  /** Сразу показываем правку, при ошибке возвращаем как было */
  function updateLog(prev, next) {
    var put = function (e) { state.log = state.log.map(function (x) { return x.row === e.row ? e : x; }); };
    put(next); render();
    return api('logUpdate', Object.assign({ prev: prev }, next)).then(function (res) { put(res.entry); render(); saveCache(); return res.entry; })
      .catch(function (err) { fail(err, function () { put(prev); }); return refresh().then(function () { throw err; }); });
  }
  function saveLogEntry() {
    if (!logEdit) return;
    var t = logSplit($('leText').value), prev = logEdit.entry;
    if (!t.what) { haptic('error'); $('leText').focus(); return; }
    var next = { row: prev.row, date: $('leDate').value, type: logEdit.type, what: t.what, details: t.details, who: $('leWho').value.trim() };
    closeLogEntry(true);
    if (['date', 'type', 'what', 'details', 'who'].every(function (k) { return next[k] === prev[k]; })) return;
    haptic('success');
    updateLog(prev, next).catch(function () { // не сохранилось: открываем снова с набранным текстом
      var cur = state.log.filter(function (x) { return x.row === prev.row; })[0];
      if (!cur || logEdit || form || state.tab !== 'log') return;
      openLogEntry(cur); logEdit.type = next.type;
      $('leText').value = logJoin(next); $('leWho').value = next.who; $('leDate').value = next.date; autosize($('leText'));
      $('leType').innerHTML = chipsHtml(LOG_TYPES, next.type, 'v');
    });
  }
  function removeLogEntry() {
    if (!logEdit) return;
    var prev = logEdit.entry; closeLogEntry(true); haptic('warning');
    var saved = updateLog(prev, Object.assign({}, prev, logSplit(logJoin(prev)), { type: LOG_OFF }));
    saved.catch(function () { });
    toast('Запись убрана', { action: 'Вернуть', onAction: function () {
      saved.then(function (cur) { return updateLog(cur, Object.assign({}, cur, { type: logType(prev) })); }).catch(function () { });
    } });
  }
  function setupLog() {
    var d = DEMO ? null : readJSON(DRAFT_KEY);
    if (d && d.text) { logDraft = { text: String(d.text), type: LOG_TYPES.indexOf(d.type) >= 0 ? d.type : LOG_TYPES[0], who: String(d.who || ''), date: '' }; $('logText').value = logDraft.text; $('logWho').value = logDraft.who; }
    $('logPrev').addEventListener('click', function () { stepLogWeek(-1); });
    $('logNext').addEventListener('click', function () { stepLogWeek(1); });
    $('logNow').addEventListener('click', function () { setLogWeek(mondayOf(today())); });
    $('logWeek').addEventListener('change', function () { setLogWeek(this.value); });
    $('logText').addEventListener('input', function () { logDraft.text = this.value; autosize(this); saveLogDraft(); });
    $('logWho').addEventListener('input', function () { logDraft.who = this.value; saveLogDraft(); });
    $('logDate').addEventListener('change', function () { logDraft.date = this.value; });
    $('logAdd').addEventListener('click', addLog);
    $('logType').addEventListener('click', function (e) {
      var b = e.target.closest('[data-v]'); if (!b) return;
      logDraft.type = b.dataset.v; haptic('select'); renderLogForm(); saveLogDraft();
      if (logDraft.type === 'Ждем' && $('logText').value.trim()) $('logWho').focus();
    });
    var submit = function (fn) { return function (e) { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); fn(); } }; };
    $('logText').addEventListener('keydown', submit(addLog)); $('leText').addEventListener('keydown', submit(saveLogEntry));
    $('leText').addEventListener('input', function () { autosize(this); });
    $('leType').addEventListener('click', function (e) {
      var b = e.target.closest('[data-v]'); if (!b || !logEdit) return;
      logEdit.type = b.dataset.v; haptic('select'); $('leType').innerHTML = chipsHtml(LOG_TYPES, logEdit.type, 'v');
    });
    $('leSave').addEventListener('click', saveLogEntry);
    $('leRemove').addEventListener('click', removeLogEntry);
    $('leBackdrop').addEventListener('click', function () { closeLogEntry(false); });
  }
  function copyText(text) {
    var legacy = function () {
      var ta = document.createElement('textarea'); ta.value = text; ta.readOnly = true; ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
      var ok = false; try { ok = document.execCommand('copy'); } catch (e) { }
      ta.remove(); return ok ? Promise.resolve() : Promise.reject(new Error('copy'));
    };
    return navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text).catch(legacy) : legacy();
  }
  function onLogClick(e) {
    var b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'logopen') { var row = +b.dataset.row; openLogEntry(state.log.filter(function (x) { return row && x.row === row; })[0]); return; }
    if (b.dataset.act === 'logcopy') {
      copyText(logWeekText(currentLogWeek(logWeeks())))
        .then(function () { haptic('success'); toast('Скопировано, можно вставлять'); }, function () { haptic('error'); toast('Не удалось скопировать', { error: true }); });
    }
  }

  function updateCounts(c, filtered) {
    document.querySelectorAll('[data-tab="log"]').forEach(function (b) { b.hidden = !state.log; });
    $('cnt-today').textContent = c ? c.today || '' : '';
    $('cnt-today').classList.toggle('red', !!(c && c.overdue));
    $('cnt-plan').textContent = c ? c.month || '' : '';
    var nq = state.agent && state.agent.questions ? state.agent.questions.length : 0;
    $('cnt-claude').textContent = nq || '';
    $('cnt-claude').classList.toggle('badge', nq > 0);
    $('sn-today').textContent = c ? c.today || '' : ''; $('sn-today').classList.toggle('red', !!(c && c.overdue));
    $('sn-plan').textContent = c ? c.month || '' : '';
    $('sn-board').textContent = filtered ? filtered.length || '' : '';
    $('sn-claude').textContent = nq || ''; $('sn-claude').classList.toggle('red', nq > 0);
    document.querySelectorAll('.tab, .nav-item[data-tab]').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === state.tab); });
  }

  /* ---------- Уведомления ---------- */
  var toastTimer = null;
  function toast(text, opts) {
    opts = opts || {};
    var el = $('toast'), btn = $('toastBtn');
    $('toastText').textContent = text;
    el.classList.toggle('err', !!opts.error);
    btn.hidden = !opts.action;
    btn.textContent = opts.action || '';
    btn.onclick = opts.action ? function () { hideToast(); opts.onAction(); } : null;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, opts.ms || (opts.action ? 5000 : 3000));
  }
  function hideToast() { $('toast').hidden = true; }
  function fail(err, rollback) {
    if (rollback) rollback();
    render(); saveCache();
    haptic('error');
    if (err && err.code === 403) { toast(err.message || 'Нет доступа', { error: true, ms: 6000 }); return; }
    toast('Не сохранилось: ' + (err && err.message || 'ошибка'), { error: true, ms: 5000 });
  }

  /* ---------- Действия ---------- */
  function optimistic(id, change, method, p, after) {
    var t = findTask(id);
    if (!t) return api(method, p).then(function (res) { if (res && res.task) replaceTask(res.task); render(); saveCache(); if (after) after(res); return res; })
      .catch(function (err) { fail(err); throw err; });
    var before = clone(t);
    change(t); replaceTask(t); render(); saveCache();
    return api(method, p).then(function (res) {
      if (res && res.task) {
        var cur = findTask(id);
        if (cur || isOpen(res.task)) replaceTask(res.task);
      }
      render(); saveCache();
      if (after) after(res);
      return res;
    }).catch(function (err) {
      fail(err, function () { replaceTask(before); });
      throw err;
    });
  }

  function actDone(id, cardEl) {
    var t = findTask(id); if (!t || id < 0) return;
    var prevStatus = t.status;
    haptic('success');
    var go = function () {
      rememberDone(t);
      optimistic(id, function (x) { x.status = ST.DONE; }, 'setStatus', { id: id, status: ST.DONE }, function (res) {
        if (res.suggestAchievement) openAchievement(res.task, res.suggestAchievement);
      }).catch(function () { forgetDone(id); render(); });
      toast('Готово: ' + t.title, { action: 'Вернуть', onAction: function () { actRestore(id, prevStatus, t); } });
    };
    if (cardEl) { cardEl.classList.add('done-anim'); setTimeout(go, 260); } else go();
  }
  function actRestore(id, status, snapshot) {
    forgetDone(id);
    var t = clone(snapshot); t.status = status; replaceTask(t); render(); saveCache();
    haptic('light');
    api('setStatus', { id: id, status: status }).then(function (res) { replaceTask(res.task); render(); saveCache(); })
      .catch(function (err) { state.tasks = state.tasks.filter(function (x) { return x.id !== id; }); rememberDone(snapshot); fail(err); });
  }
  function actMove(id, to, date) {
    var t = findTask(id); if (!t || id < 0) return;
    var target = moveTarget(t, to, today(), date);
    if (!target) return;
    haptic('light');
    optimistic(id, function (x) { x.deadline = target; }, 'move', { id: id, to: to, date: date }).catch(function () { });
    toast('#' + id + ' ' + deadlineShort(target, today()).replace(/^до /, 'на '));
  }
  function actWait(id, on) {
    if (id < 0) return;
    haptic('light');
    var td = today();
    optimistic(id, function (x) { x.status = on ? ST.WAIT : ST.WORK; if (on) x.waitSince = td; },
      'setStatus', { id: id, status: on ? ST.WAIT : ST.WORK }).catch(function () { });
    toast(on ? '#' + id + ': жду ответа' : '#' + id + ': в работе');
  }

  /* ---------- Достижение ---------- */
  var achTaskId = null;
  function fillIpr(select, value) {
    var list = state.meta && state.meta.ipr || [];
    select.innerHTML = '<option value="">Не выбрано</option>' + list.map(function (x) {
      var num = String(x).split(' ')[0];
      return '<option value="' + esc(num) + '"' + (String(value) === num ? ' selected' : '') + '>' + esc(x) + '</option>';
    }).join('');
  }
  function openAchievement(task, sug) {
    achTaskId = task.id;
    $('achText').value = sug.wording || task.title;
    fillIpr($('achIpr'), sug.ipr || task.ipr || '');
    $('achSheet').hidden = false; $('achBackdrop').hidden = false;
    haptic('light');
  }
  function closeAchievement() { $('achSheet').hidden = true; $('achBackdrop').hidden = true; achTaskId = null; }
  function saveAchievement() {
    var id = achTaskId, wording = $('achText').value.trim(), ipr = $('achIpr').value;
    closeAchievement();
    haptic('success');
    toast('Записал в достижения');
    api('achievementAdd', { id: id, wording: wording, ipr: ipr }).catch(function (err) {
      haptic('error'); toast('Достижение не записалось: ' + err.message, { error: true, ms: 5000 });
    });
  }

  /* ---------- Редактирование и добавление ---------- */
  var form = null; // {mode, id, sphere, project, deadline, status, touched:{}}
  function chipsHtml(items, active, attr) {
    return items.map(function (it) {
      var val = typeof it === 'string' ? it : it.value, lab = typeof it === 'string' ? it : it.label;
      return '<button type="button" class="chip' + (val === active ? ' active' : '') + '" data-' + attr + '="' + esc(val) + '">' + esc(lab) + '</button>';
    }).join('');
  }
  function renderForm() {
    var td = today(), q = quickDates(td);
    $('fSphere').innerHTML = chipsHtml(state.meta.spheres, form.sphere, 'v');
    var projs = projectsOf(form.sphere);
    $('fProjectWrap').hidden = !projs.length;
    $('fProject').innerHTML = chipsHtml([{ value: '', label: 'Без проекта' }].concat(projs.map(function (p) { return { value: p, label: p }; })), form.project, 'v');
    var qd = [{ value: q.today, label: 'Сегодня' }, { value: q.tomorrow, label: 'Завтра' }, { value: q.friday, label: 'Пт ' + ymdDMs(q.friday) },
      { value: q.nextMonday, label: 'След. пн' }, { value: '', label: 'Без срока' }];
    var activeQd = qd.some(function (x) { return x.value === form.deadline; }) ? form.deadline : '__none';
    // одна дата может совпадать у "Завтра" и "След. пн": подсвечиваем первую
    var seen = false;
    $('fQuickDates').innerHTML = qd.map(function (x) {
      var on = !seen && x.value === activeQd; if (on) seen = true;
      return '<button type="button" class="chip' + (on ? ' active' : '') + '" data-v="' + esc(x.value) + '">' + esc(x.label) + '</button>';
    }).join('');
    $('fDeadline').value = form.deadline || '';
    $('fStatus').innerHTML = chipsHtml([ST.NEW, ST.WORK, ST.WAIT, ST.DONE], form.status, 'v');
    $('fExecutor').innerHTML = chipsHtml([{ value: '', label: 'Я' }, { value: CLAUDE, label: CLAUDE }], form.executor, 'v');
    $('fExecHint').hidden = form.executor !== CLAUDE;
    var res = form.mode === 'edit' && form.orig.result;
    $('fResultWrap').hidden = !res; $('fResult').textContent = res || '';
    var achSphere = state.meta.achievementSphere;
    $('fIprWrap').hidden = form.sphere !== achSphere;
    if (!$('fIpr').options.length || $('fIpr').dataset.v !== String(form.ipr)) { fillIpr($('fIpr'), form.ipr); $('fIpr').dataset.v = String(form.ipr); }
  }
  function ymdDMs(ymd) { var p = ymd.split('-'); return p[2] + '.' + p[1]; }

  function openForm(mode, task, opts) {
    if (!state.meta) return;
    opts = opts || {};
    var td = today();
    if (mode === 'edit') {
      form = { mode: mode, id: task.id, sphere: task.sphere, project: task.project, deadline: task.deadline, status: task.status, ipr: task.ipr || '', executor: isClaude(task) ? CLAUDE : '', touched: {}, orig: clone(task) };
      $('fTitle').value = task.title; $('fNote').value = task.note || '';
      $('editTitle').textContent = 'Задача'; $('editId').textContent = task.id > 0 ? '#' + task.id : '';
      $('fSave').textContent = 'Сохранить';
    } else {
      var sph = state.sphere || (state.meta.spheres.indexOf('Личное') >= 0 ? 'Личное' : state.meta.spheres[state.meta.spheres.length - 1]);
      form = { mode: mode, id: null, sphere: sph, project: state.project || '', deadline: state.tab === 'today' ? td : '', status: opts.status || ST.NEW, ipr: '', executor: state.tab === 'claude' ? CLAUDE : '', touched: {} };
      if (state.sphere) form.touched.sphere = true;
      if (state.project) form.touched.project = true;
      $('fQuick').value = ''; $('fTitle').value = ''; $('fNote').value = '';
      $('editTitle').textContent = form.status !== ST.NEW ? 'Новая: ' + BOARD_NAMES[form.status].toLowerCase() : 'Новая задача'; $('editId').textContent = '';
      $('fSave').textContent = 'Добавить';
    }
    $('quickWrap').hidden = mode !== 'add';
    $('fStatusWrap').hidden = mode === 'add';
    $('fCancelTask').hidden = mode === 'add';
    $('fIpr').dataset.v = '__';
    renderForm();
    $('editPage').hidden = false; $('editBackdrop').hidden = false;
    document.body.style.overflow = 'hidden';
    autosize($('fTitle')); autosize($('fNote'));
    if (tg && tg.BackButton && inTelegram) { tg.BackButton.show(); }
    if (mode === 'add') setTimeout(function () { $('fQuick').focus(); }, 60);
    if (mode === 'add' && opts.text) { $('fQuick').value = opts.text; onQuickInput(); }
  }
  function formDirty() {
    if (!form) return false;
    if (form.mode === 'add') return !!($('fQuick').value.trim() || $('fTitle').value.trim() || $('fNote').value.trim());
    var o = form.orig;
    return $('fTitle').value.trim() !== o.title || ($('fNote').value || '') !== (o.note || '') || form.sphere !== o.sphere ||
      form.project !== o.project || form.deadline !== o.deadline || form.status !== o.status || String(form.ipr) !== String(o.ipr || '') || form.executor !== (isClaude(o) ? CLAUDE : '');
  }
  function closeForm(force) {
    if (!form) return;
    if (!force && formDirty()) {
      var ask = 'Выйти без сохранения?';
      if (tg && tg.showConfirm && inTelegram) { tg.showConfirm(ask, function (ok) { if (ok) closeForm(true); }); return; }
      if (!window.confirm(ask)) return;
    }
    form = null;
    $('editPage').hidden = true; $('editBackdrop').hidden = true;
    document.body.style.overflow = '';
    if (tg && tg.BackButton && inTelegram) tg.BackButton.hide();
  }
  function autosize(el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight + 2, 240) + 'px'; }

  function onQuickInput() {
    var text = $('fQuick').value;
    var rules = state.meta.parseRules || [];
    var r = ruleParse(text, today(), rules);
    if (!form.touched.title) { $('fTitle').value = text.trim() ? r.title : ''; autosize($('fTitle')); }
    if (!form.touched.sphere && text.trim()) {
      var hasMatch = detectProject(text, rules).score > 0;
      if (hasMatch && state.meta.spheres.indexOf(r.sphere) >= 0) { form.sphere = r.sphere; if (!form.touched.project) form.project = r.project || ''; }
    } else if (!form.touched.project && form.sphere === r.sphere && r.project) form.project = r.project;
    if (!form.touched.deadline) {
      var dt = parseDateRu(text, today());
      if (dt) form.deadline = dt.ymd; else if (!text.trim()) form.deadline = state.tab === 'today' ? today() : '';
    }
    renderForm();
  }

  function saveForm() {
    if (!form) return;
    var title = $('fTitle').value.trim() || (form.mode === 'add' ? ruleParse($('fQuick').value, today(), state.meta.parseRules || []).title : '');
    if (!title) { haptic('error'); toast('Напиши название', { error: true }); $('fTitle').focus(); return; }
    var note = $('fNote').value;
    var f = form;
    var data = { status: f.mode === 'add' && f.status !== ST.NEW ? f.status : undefined, title: title, sphere: f.sphere, project: projectsOf(f.sphere).indexOf(f.project) >= 0 ? f.project : '', deadline: f.deadline || '', note: note, executor: f.executor || '' };
    if (f.sphere === state.meta.achievementSphere) data.ipr = String(f.ipr || ''); else data.ipr = f.mode === 'edit' ? (f.orig.ipr || '') : '';
    closeForm(true);
    if (f.mode === 'add') return createTask(data);
    delete data.status;
    var id = f.id, o = f.orig, p = { id: id };
    ['title', 'sphere', 'project', 'deadline', 'note', 'ipr', 'executor'].forEach(function (k) { if (String(data[k] || '') !== String(o[k] || '')) p[k] = data[k]; });
    if (f.status !== o.status) p.status = f.status;
    if (Object.keys(p).length === 1) return;
    haptic('light');
    var wasDone = f.status === ST.DONE && o.status !== ST.DONE;
    optimistic(id, function (x) {
      Object.keys(p).forEach(function (k) { if (k !== 'id') x[k] = p[k]; });
      if (p.status === ST.WAIT && o.status !== ST.WAIT) x.waitSince = today();
    }, 'update', p, function (res) {
      if (res.suggestAchievement) openAchievement(res.task, res.suggestAchievement);
    }).catch(function () { if (wasDone) { forgetDone(id); render(); } });
    if (wasDone) rememberDone(Object.assign(clone(o), data, { status: ST.DONE }));
    if (wasDone) toast('Готово: ' + data.title, { action: 'Вернуть', onAction: function () { actRestore(id, o.status, o); } });
    else toast('Сохранено');
  }

  var tempId = -1;
  function createTask(data) {
    if (!data.status) delete data.status;
    var tmp = Object.assign({ id: tempId--, created: today(), status: ST.NEW, waitSince: '', closed: '', achievement: '', source: 'Мини-апп' }, data);
    state.tasks.push(tmp); render();
    haptic('success');
    api('create', data).then(function (res) {
      state.tasks = state.tasks.filter(function (x) { return x.id !== tmp.id; });
      replaceTask(res.task); render(); saveCache();
      if (data.status === ST.WORK && res.task.status !== ST.WORK) optimistic(res.task.id, function (x) { x.status = ST.WORK; }, 'setStatus', { id: res.task.id, status: ST.WORK }).catch(function () { });
      toast((isClaude(res.task) ? 'Поручил Claude #' : 'Добавил #') + res.task.id + ', ' + res.task.sphere + (res.task.project ? ' / ' + res.task.project : '') + ', ' + deadlineShort(res.task.deadline, today()));
    }).catch(function (err) {
      state.tasks = state.tasks.filter(function (x) { return x.id !== tmp.id; });
      fail(err);
      openForm('add', null, { status: data.status }); $('fQuick').value = ''; $('fTitle').value = data.title; $('fNote').value = data.note || '';
      form.sphere = data.sphere; form.project = data.project; form.deadline = data.deadline; form.touched = { title: true, sphere: true, project: true, deadline: true };
      renderForm();
    });
  }

  function cancelTask() {
    if (!form || form.mode !== 'edit') return;
    var id = form.id, o = form.orig;
    var go = function () {
      closeForm(true);
      haptic('warning');
      optimistic(id, function (x) { x.status = ST.CANCEL; }, 'cancel', { id: id }).catch(function () { });
      toast('Задача отменена', { action: 'Вернуть', onAction: function () { actRestore(id, o.status, o); } });
    };
    var ask = 'Отменить задачу? Она останется в таблице со статусом "Отменена".';
    if (tg && tg.showConfirm && inTelegram) tg.showConfirm(ask, function (ok) { if (ok) go(); });
    else if (window.confirm(ask)) go();
  }

  /* ---------- Свайпы (телефон) ---------- */
  function setupSwipes() {
    var content = $('content'), sx = 0, sy = 0, card = null, inner = null, bg = null, dx = 0, mode = '';
    content.addEventListener('touchstart', function (e) {
      var c = e.target.closest('.card'); if (!c || +c.dataset.id < 0) return;
      if (!c.querySelector('.card-bg')) return;
      card = c; inner = c.querySelector('.card-inner'); bg = c.querySelector('.card-bg');
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; dx = 0; mode = '';
    }, { passive: true });
    content.addEventListener('touchmove', function (e) {
      if (!card) return;
      var x = e.touches[0].clientX - sx, y = e.touches[0].clientY - sy;
      if (!mode) { if (Math.abs(x) > 10 && Math.abs(x) > Math.abs(y) * 1.4) mode = 'h'; else if (Math.abs(y) > 10) { mode = 'v'; } }
      if (mode !== 'h') return;
      dx = x; card.classList.add('dragging');
      inner.style.transform = 'translateX(' + dx + 'px)';
      bg.className = 'card-bg ' + (dx > 0 ? 'right' : 'left');
    }, { passive: true });
    var end = function () {
      if (!card) return;
      var c = card, id = +c.dataset.id, d = dx;
      card.classList.remove('dragging');
      inner.style.transform = '';
      var b = bg; setTimeout(function () { b.className = 'card-bg'; }, 200);
      card = null;
      if (mode === 'h' && d > 90) actDone(id, c);
      else if (mode === 'h' && d < -90) actMove(id, 'tomorrow');
    };
    content.addEventListener('touchend', end); content.addEventListener('touchcancel', end);
  }

  /* ---------- Вкладки, быстрый ввод ---------- */
  function setTab(tab) {
    if (!TAB_TITLES[tab] || tab === 'log' && !state.log) return;
    state.tab = tab; state.sel = 0; haptic('select'); saveUi(); render(); window.scrollTo(0, 0);
  }
  function defaultSphere() { return state.meta.spheres.indexOf('Личное') >= 0 ? 'Личное' : state.meta.spheres[state.meta.spheres.length - 1]; }
  function quickCreate(text) {
    text = String(text || '').trim();
    if (!text || !state.meta) { haptic('error'); return; }
    var rules = state.meta.parseRules || [], td = today();
    var r = ruleParse(text, td, rules);
    var hasMatch = detectProject(text, rules).score > 0;
    var sphere = state.sphere || (hasMatch && state.meta.spheres.indexOf(r.sphere) >= 0 ? r.sphere : defaultSphere());
    var project = state.sphere ? (state.project || (r.sphere === state.sphere ? r.project || '' : '')) : (hasMatch ? r.project || '' : '');
    var dt = parseDateRu(text, td);
    var data = { title: r.title || text, sphere: sphere, project: projectsOf(sphere).indexOf(project) >= 0 ? project : '', deadline: dt ? dt.ymd : (state.tab === 'today' ? td : ''), note: '', executor: state.tab === 'claude' ? CLAUDE : '', ipr: '' };
    $('quickDesk').value = '';
    createTask(data);
  }

  /* ---------- Поиск и команды (⌘K) ---------- */
  var cmdk = { items: [], i: 0 };
  function openCmdk() {
    if (!state.meta) return;
    $('cmdk').hidden = false; $('cmdkBackdrop').hidden = false; $('cmdkInput').value = ''; cmdk.i = 0; renderCmdk();
    setTimeout(function () { $('cmdkInput').focus(); }, 30);
  }
  function closeCmdk() { $('cmdk').hidden = true; $('cmdkBackdrop').hidden = true; }
  function renderCmdk() {
    var q = normalize($('cmdkInput').value.trim()), items = [];
    var cmds = [
      { label: 'Новая задача', sub: 'N', run: function () { openForm('add'); } },
      { label: 'Открыть: Сегодня', run: function () { setTab('today'); } },
      { label: 'Открыть: План', run: function () { setTab('plan'); } },
      { label: 'Открыть: Доска', run: function () { setTab('board'); } }
    ].concat(state.log ? [{ label: 'Открыть: Итоги', run: function () { setTab('log'); } }] : []).concat([
      { label: 'Открыть: Claude', run: function () { setTab('claude'); } },
      { label: 'Сфера: все', run: function () { state.sphere = ''; state.project = ''; saveUi(); render(); } }
    ]).concat(state.meta.spheres.map(function (sp) { return { label: 'Сфера: ' + sp, run: function () { state.sphere = sp; state.project = ''; saveUi(); render(); } }; }))
      .concat([{ label: state.theme === 'light' ? 'Темная тема' : 'Светлая тема', run: toggleTheme }]);
    cmds.forEach(function (c) { if (!q || normalize(c.label).indexOf(q) >= 0) items.push({ kind: 'cmd', label: c.label, sub: c.sub || '', run: c.run }); });
    var tasks = state.tasks.filter(function (t) { return t.id > 0 && isOpen(t); });
    if (q) {
      var idq = q.replace(/^#/, '');
      tasks = tasks.filter(function (t) { return normalize(t.title + ' ' + (t.note || '') + ' ' + t.sphere + ' ' + (t.project || '')).indexOf(q) >= 0 || String(t.id) === idq; });
    } else tasks = [];
    tasks.slice(0, 30).forEach(function (t) {
      items.push({ kind: 'task', label: t.title, sub: '#' + t.id + ' · ' + t.sphere + (t.deadline ? ' · ' + deadlineShort(t.deadline, today()) : ''), run: function () { openForm('edit', t); } });
    });
    if (!q) items = items.slice(0, 7);
    cmdk.items = items; if (cmdk.i >= items.length) cmdk.i = 0;
    var html = '', lastKind = '';
    items.forEach(function (it, i) {
      if (it.kind !== lastKind) { html += '<div class="cmdk-h">' + (it.kind === 'cmd' ? 'Команды' : 'Задачи') + '</div>'; lastKind = it.kind; }
      html += '<button class="cmdk-item' + (i === cmdk.i ? ' on' : '') + '" data-i="' + i + '"><span class="ci-main">' + esc(it.label) + '</span><span class="ci-sub">' + esc(it.sub) + '</span></button>';
    });
    $('cmdkList').innerHTML = html || '<div class="cmdk-empty">Ничего не нашлось</div>';
  }
  function paintCmdk() {
    document.querySelectorAll('.cmdk-item').forEach(function (b) { b.classList.toggle('on', +b.dataset.i === cmdk.i); });
    var on = document.querySelector('.cmdk-item.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  }
  function runCmdk(i) { var it = cmdk.items[i]; if (!it) return; closeCmdk(); it.run(); }

  /* ---------- Клавиши (ноутбук) ---------- */
  function visibleIds() {
    return Array.prototype.map.call(document.querySelectorAll('#content .card[data-id], #content .kcard[data-id]'), function (el) { return +el.dataset.id; })
      .filter(function (id) { return id > 0 && !!findTask(id); });
  }
  function paintSel() {
    document.querySelectorAll('#content .sel').forEach(function (el) { el.classList.remove('sel'); });
    if (!state.sel) return;
    var el = document.querySelector('#content .card[data-id="' + state.sel + '"], #content .kcard[data-id="' + state.sel + '"]');
    if (el) { el.classList.add('sel'); el.scrollIntoView({ block: 'nearest' }); }
  }
  function onKey(e) {
    var k = e.key;
    if ((e.metaKey || e.ctrlKey) && (k === 'k' || k === 'K' || k === 'л' || k === 'Л')) { e.preventDefault(); if (form) return; if ($('cmdk').hidden) openCmdk(); else closeCmdk(); return; }
    if (k === 'Escape') {
      if (!$('cmdk').hidden) closeCmdk();
      else if (!$('stSheet').hidden) closeStatusSheet();
      else if (!$('achSheet').hidden) closeAchievement();
      else if (logEdit) closeLogEntry(false);
      else if (form) closeForm(false);
      else if (state.sel) { state.sel = 0; paintSel(); }
      return;
    }
    var tag = (e.target && e.target.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (form || logEdit || !$('cmdk').hidden || !$('achSheet').hidden || !$('stSheet').hidden || !state.meta) return;
    var code = e.code || '';
    if (e.repeat && /^(KeyD|KeyT|KeyW|Digit[1-4]|Enter)$/.test(code)) return;
    if (k === '/' || code === 'Slash') { e.preventDefault(); openCmdk(); return; }
    if (code === 'KeyN') { e.preventDefault(); if (isPhone()) openForm('add'); else $('quickDesk').focus(); return; }
    if (state.tab === 'claude' || state.tab === 'log') return;
    var ids = visibleIds(), pos = ids.indexOf(state.sel);
    if (code === 'KeyJ' || k === 'ArrowDown') { e.preventDefault(); if (ids.length) { state.sel = ids[Math.min(ids.length - 1, pos + 1)]; paintSel(); } return; }
    if (code === 'KeyK' || k === 'ArrowUp') { e.preventDefault(); if (ids.length) { state.sel = ids[pos <= 0 ? 0 : pos - 1]; paintSel(); } return; }
    var t = state.sel && findTask(state.sel); if (!t) return;
    var nextSel = function () { var i = ids.indexOf(t.id); state.sel = ids[i + 1] || ids[i - 1] || 0; };
    if (k === 'Enter') { if (e.target !== document.body && !$('content').contains(e.target)) return; e.preventDefault(); openForm('edit', t); }
    else if (code === 'KeyD') { nextSel(); actDone(t.id); }
    else if (code === 'KeyT') { if (state.tab === 'today') nextSel(); actMove(t.id, 'tomorrow'); }
    else if (code === 'KeyW') actWait(t.id, t.status !== ST.WAIT);
    else if (/^Digit[1-4]$/.test(code)) setStatus(t.id, BOARD[+code.slice(5) - 1]);
    setTimeout(paintSel, 0);
  }

  /* ---------- События ---------- */
  function setupEvents() {
    $('sphereChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-sphere]'); if (!b) return;
      state.sphere = b.dataset.sphere; state.project = ''; haptic('select'); saveUi(); render();
    });
    $('projectChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-project]'); if (!b) return;
      state.project = b.dataset.project; haptic('select'); saveUi(); render();
    });
    var onTab = function (e) {
      var b = e.target.closest('[data-tab]'); if (!b) return;
      setTab(b.dataset.tab);
    };
    $('tabs').addEventListener('click', onTab); $('sideNav').addEventListener('click', onTab);
    $('sideSpheres').addEventListener('click', function (e) {
      var b = e.target.closest('[data-sphere]'); if (!b) return;
      state.sphere = b.dataset.sphere; state.project = ''; saveUi(); render();
    });
    $('btnTheme').addEventListener('click', toggleTheme); $('sideTheme').addEventListener('click', toggleTheme);
    $('btnSearch').addEventListener('click', openCmdk);
    $('btnFull').addEventListener('click', function () { try { tg.requestFullscreen(); } catch (er) { } });
    $('quickOpen').addEventListener('click', function () { haptic('light'); openForm('add'); });
    $('quickDesk').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); quickCreate(this.value); }
      else if (e.key === 'Escape') { this.value = ''; this.blur(); }
    });
    $('editBackdrop').addEventListener('click', function () { closeForm(false); });
    $('stBackdrop').addEventListener('click', function () { if (Date.now() - stOpenedAt > 400) closeStatusSheet(); });
    $('stList').addEventListener('click', function (e) {
      var b = e.target.closest('[data-st]'); if (!b) return;
      var id = stId; closeStatusSheet(); setStatus(id, b.dataset.st);
    });
    $('cmdkBackdrop').addEventListener('click', closeCmdk);
    $('cmdkInput').addEventListener('input', function () { cmdk.i = 0; renderCmdk(); });
    $('cmdkInput').addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); var n = cmdk.items.length; if (n) { cmdk.i = (cmdk.i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; paintCmdk(); } }
      else if (e.key === 'Enter') { e.preventDefault(); runCmdk(cmdk.i); }
      else if (e.key === 'Escape') { e.preventDefault(); closeCmdk(); }
    });
    $('cmdkList').addEventListener('click', function (e) { var b = e.target.closest('[data-i]'); if (b) runCmdk(+b.dataset.i); });
    $('content').addEventListener('input', function (e) {
      if (e.target.classList.contains('q-input')) { state.drafts[+e.target.dataset.row] = e.target.value; autosize(e.target); }
    });
    $('content').addEventListener('click', function (e) {
      if (state.tab === 'claude') { onClaudeClick(e); return; }
      if (state.tab === 'log') { onLogClick(e); return; }
      var kc = e.target.closest('.kcard');
      if (kc) {
        if (kc.dataset.lp) { delete kc.dataset.lp; return; }
        var kid = +kc.dataset.id, kt = findTask(kid);
        if (kt && kid > 0) { state.sel = kid; openForm('edit', kt); }
        else if (!kt) { var dt = state.doneLocal.filter(function (x) { return x.id === kid; })[0]; if (dt) openStatusSheet(kid); }
        return;
      }
      var b = e.target.closest('[data-act]'); if (!b) return;
      var act = b.dataset.act;
      if (act === 'toggleNoDate') { state.collapsedNoDate = !state.collapsedNoDate; render(); return; }
      if (act === 'plan') { state.plan = b.dataset.v; haptic('select'); saveUi(); render(); return; }
      if (act === 'bcol') { state.boardCol = +b.dataset.i; haptic('select'); saveUi(); document.querySelectorAll('.board-seg .chip').forEach(function (c, k) { c.classList.toggle('active', k === state.boardCol); }); var bd = $('board'); if (bd) bd.scrollTo({ left: state.boardCol * colStep(bd), behavior: 'smooth' }); return; }
      if (act === 'coladd') { haptic('light'); openForm('add', null, { status: b.dataset.st }); return; }
      var card = b.closest('.card'); if (!card) return;
      var id = +card.dataset.id, t = findTask(id); if (!t) return;
      if (act === 'open') { if (id > 0) openForm('edit', t); return; }
      if (act === 'done') actDone(id, card);
      else if (act === 'tomorrow') actMove(id, 'tomorrow');
      else if (act === 'week') actMove(id, 'week');
      else if (act === 'wait') actWait(id, true);
      else if (act === 'work') actWait(id, false);
    });
    $('editClose').addEventListener('click', function () { closeForm(false); });
    $('fSave').addEventListener('click', saveForm);
    $('fCancelTask').addEventListener('click', cancelTask);
    $('fQuick').addEventListener('input', onQuickInput);
    $('fQuick').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); saveForm(); } });
    $('fTitle').addEventListener('input', function () { form.touched.title = true; autosize(this); });
    $('fNote').addEventListener('input', function () { autosize(this); });
    $('fSphere').addEventListener('click', function (e) {
      var b = e.target.closest('[data-v]'); if (!b) return;
      if (form.sphere !== b.dataset.v) form.project = '';
      form.sphere = b.dataset.v; form.touched.sphere = true; form.touched.project = true; haptic('select'); renderForm();
    });
    $('fProject').addEventListener('click', function (e) {
      var b = e.target.closest('[data-v]'); if (!b) return;
      form.project = b.dataset.v; form.touched.project = true; haptic('select'); renderForm();
    });
    $('fQuickDates').addEventListener('click', function (e) {
      var b = e.target.closest('[data-v]'); if (!b) return;
      form.deadline = b.dataset.v; form.touched.deadline = true; haptic('select'); renderForm();
    });
    $('fDeadline').addEventListener('change', function () { form.deadline = this.value || ''; form.touched.deadline = true; renderForm(); });
    $('fStatus').addEventListener('click', function (e) {
      var b = e.target.closest('[data-v]'); if (!b) return;
      form.status = b.dataset.v; haptic('select'); renderForm();
    });
    $('fExecutor').addEventListener('click', function (e) {
      var b = e.target.closest('[data-v]'); if (!b) return;
      form.executor = b.dataset.v; haptic('select'); renderForm();
    });
    $('fIpr').addEventListener('change', function () { form.ipr = this.value; this.dataset.v = this.value; });
    $('achYes').addEventListener('click', saveAchievement);
    $('achNo').addEventListener('click', function () { closeAchievement(); haptic('light'); });
    $('achBackdrop').addEventListener('click', closeAchievement);
    document.addEventListener('keydown', onKey);
    if (tg && tg.BackButton) tg.BackButton.onClick(function () { if (!$('achSheet').hidden) closeAchievement(); else if (logEdit) closeLogEntry(false); else closeForm(false); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden && state.loaded && Date.now() - state.updatedAt > 60000) refresh(); });
  }

  /* ---------- Загрузка ---------- */
  function applyBootstrap(data) {
    state.meta = data.meta; state.meta.todayLocal = data.meta.today;
    state.tasks = data.tasks; state.agent = data.agent || null; state.log = Array.isArray(data.log) ? data.log : null; state.updatedAt = Date.now(); state.error = ''; state.loaded = true;
    if (state.sphere && state.meta.spheres.indexOf(state.sphere) < 0) { state.sphere = ''; state.project = ''; }
  }
  var refreshing = false;
  function refresh() {
    if (refreshing) return Promise.resolve();
    refreshing = true;
    return api('bootstrap').then(function (data) {
      // не затираем задачи, которые еще сохраняются
      var temps = state.tasks.filter(function (t) { return t.id < 0; }), logTemps = (state.log || []).filter(function (e) { return !e.row; });
      applyBootstrap(data);
      state.tasks = state.tasks.concat(temps); if (state.log) state.log = state.log.concat(logTemps);
      saveCache(); render(); handleDeepLink(true);
    }).catch(function (err) {
      state.error = err.code === 403 ? (err.message || 'Нет доступа') : (state.meta ? 'Не обновилось: ' + err.message + '. Показаны сохраненные данные.' : err.message);
      render();
    }).then(function () { refreshing = false; });
  }
  var deepLinkDone = false;
  // fresh = данные уже с сервера. Из кеша открываем, только если задача там есть.
  function handleDeepLink(fresh) {
    if (deepLinkDone || !state.meta) return;
    var start = tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param || '';
    var taskId = +(params.get('task') || (start.match(/^task(\d+)$/) || [])[1] || 0);
    if (!taskId) { deepLinkDone = true; return; }
    var t = findTask(taskId);
    if (t) { deepLinkDone = true; if (!form) openForm('edit', t); }
    else if (fresh) { deepLinkDone = true; toast('Задача #' + taskId + ' уже закрыта или не найдена'); }
  }

  function start() {
    setupTelegram();
    var ui = readJSON(UI_KEY) || {};
    if (ui.theme === 'light') state.theme = 'light';
    if (ui.plan === 'month') state.plan = 'month';
    if (ui.boardCol >= 0 && ui.boardCol < 4) state.boardCol = ui.boardCol;
    if (ui.tab) state.tab = ui.tab;
    if (ui.sphere !== undefined) { state.sphere = ui.sphere || ''; state.project = ui.project || ''; }
    if (params.get('sphere')) { state.sphere = params.get('sphere'); state.project = params.get('project') || ''; }
    if (params.get('tab')) state.tab = params.get('tab');
    if (params.get('theme')) state.theme = params.get('theme') === 'light' ? 'light' : 'dark';
    if (state.tab === 'week' || state.tab === 'month') { state.plan = state.tab; state.tab = 'plan'; }
    if (!TAB_TITLES[state.tab]) state.tab = 'today';
    applyTheme(); loadDoneLocal();
    setupEvents(); setupSwipes(); setupBoard(); setupLog();
    if (!inTelegram && !DEMO) {
      state.error = 'Открой мини-апп из Telegram, через кнопку в боте.';
      render(); return;
    }
    var cache = DEMO ? null : readJSON(CACHE_KEY);
    if (cache && cache.meta) {
      state.meta = cache.meta; state.meta.todayLocal = localToday(); state.tasks = cache.tasks || []; state.agent = cache.agent || null; state.log = cache.log || null; state.updatedAt = cache.at || 0;
      render(); handleDeepLink();
    } else render();
    refresh();
  }

  /* ---------- Демо-режим (?demo=1): локальные данные для проверки интерфейса без Telegram ---------- */
  var demo = null;
  function demoApi(method, p) {
    var td = localToday();
    if (!demo) {
      var d = function (n) { return n === null ? '' : ymdAdd(td, n); };
      var mk = function (id, sphere, project, title, dl, extra) { return Object.assign({ id: id, created: d(-5), sphere: sphere, project: project, title: title, deadline: d(dl), status: 'Новая', waitSince: '', note: '', ipr: '', closed: '', achievement: '', source: '' }, extra || {}); };
      demo = {
        meta: { spheres: ['Работа', 'Проект Б', 'Студия', 'Личное'], projects: [{ sphere: 'Работа', project: 'Клиент А' }, { sphere: 'Работа', project: 'Клиент Б' }, { sphere: 'Работа', project: 'Внутреннее' }],
          parseRules: [{ sphere: 'Работа', project: 'Клиент А', aliases: ['ка', 'клиент а'] }, { sphere: 'Работа', project: 'Клиент Б', aliases: ['кб'] }, { sphere: 'Студия', project: '', aliases: ['студия'] }, { sphere: 'Личное', project: '', aliases: ['дом'] }],
          statuses: ['Новая', 'В работе', 'Жду ответа', 'Готово', 'Отменена'], ipr: ['1 Пункт один', '2 Пункт два', '3 Пункт три'], achievementSphere: 'Работа', today: td },
        tasks: [
          mk(11, 'Работа', 'Клиент А', 'Прислать сверку за октябрь', -3), mk(12, 'Личное', '', 'Оплатить интернет', -1),
          mk(13, 'Работа', 'Клиент Б', 'Подготовить презентацию по итогам квартала', 0, { note: 'Взять цифры из дашборда' }),
          mk(14, 'Студия', '', 'Найти зал на выходные', 0, { status: 'В работе' }), mk(15, 'Проект Б', '', 'Обновить подборку партнерских ссылок', 1),
          mk(16, 'Работа', 'Внутреннее', 'Запустить новый формат отчета для команды', 2), mk(17, 'Работа', 'Клиент А', 'Созвон по бюджету', 4),
          mk(18, 'Личное', '', 'Записаться к врачу', 9), mk(19, 'Работа', 'Клиент Б', 'Согласовать креативы', null, { status: 'Жду ответа', waitSince: d(-5) }),
          mk(20, 'Проект Б', '', 'Идеи для канала', null), mk(21, 'Работа', 'Клиент А', 'Закрытие месяца', 16),
          mk(22, 'Студия', '', 'Перенести таблицу управления в Google Таблицы', 1, { executor: 'Claude', status: 'В работе' }),
          mk(23, 'Проект Б', '', 'Пакет постов на следующую неделю', 2, { executor: 'Claude' }),
          mk(24, 'Студия', '', 'Документы для сайта: финальная версия', 6, { executor: 'Claude', status: 'Жду ответа' })
        ], next: 25
      };
      demo.agent = {
        questions: [
          { row: 5, sphere: 'Студия', type: 'вопрос', taskId: 24, text: 'Для оферты нужны ФИО и ИНН самозанятого. Вписать сейчас или оставить пустые поля?', options: ['Оставь пустые поля', 'Пришлю в ответе'], status: 'отправлено', sentAt: '03.12.2026 09:14' },
          { row: 6, sphere: 'Проект Б', type: 'вопрос', taskId: 23, text: 'Пакет на неделю готов: 21 пост, 3 оффера. Одобряешь к загрузке в очередь?', options: ['Одобряю', 'Сначала покажи файл'], status: 'отправлено', sentAt: '03.12.2026 09:41' }
        ],
        answered: [{ row: 3, sphere: 'Студия', text: 'Какой зал берем на январь?', answer: 'Первый, если цена до 1500', status: 'отвечено' }],
        reports: [{ row: 7, sphere: 'Студия', type: 'сводка', text: 'Сделал: расчет залов на январь (файл в папке Финансы).\nДальше: таблица управления в Google.\nЖдет тебя: 1 вопрос по оферте.', sentAt: '03.12.2026 09:20' }],
        tasks: [mk(30, 'Студия', '', 'Сравнить 3 зала по цене часа', -1, { executor: 'Claude', status: 'Готово', closed: d(-1), result: 'Таблица сравнения: дешевле всего второй зал, 1 200 в час при пакете 10 часов. Файл: Финансы/Залы.xlsx' })],
        settings: [{ sphere: 'Студия', active: true, model: 'Sonnet', schedule: 'каждый день 9:00 и 17:00', lastRun: '03.12.2026 09:20', lastResult: 'Сделал 1 задачу, 1 вопрос к тебе' }, { sphere: 'Проект Б', active: true, model: 'Opus', schedule: 'каждый день 9:30 и 17:30', lastRun: '', lastResult: '' }],
        models: ['Sonnet', 'Opus']
      };
      var lg = function (n, type, what, details, who) { return { date: d(n), type: type, what: what, details: details || '', who: who || '' }; };
      demo.log = [
        lg(-14, 'Сделано', 'Согласовал план публикаций на месяц'),
        lg(-7, 'Сделано', 'Собрал отчет по каналам за прошлый месяц', 'Рост 4% к октябрю, два канала просели из-за паузы в публикациях', 'Коллега А'),
        lg(-7, 'План', 'Проверить расхождения в статистике'),
        lg(0, 'Сделано', 'Проверил презентацию по итогам недели, нашел расхождения в цифрах и подсветил их', 'Слайд с ростом сравнивает 7 дней с 8, в пересчете на день роста нет', 'Коллега А'),
        lg(0, 'Сделано', 'Задал уточняющие вопросы по сервису статистики', '', 'Коллега Б (техподдержка)'),
        lg(0, 'Ждем', 'Обратная связь по тесту целевых действий', 'Пока не выходит на связь', 'Партнер'),
        lg(0, 'План', 'Запустить тест на двух каналах', 'Бюджет согласован'),
        lg(0, 'Заметка', 'На встрече обсудить доступы к статистике'),
        lg(-7, 'К встрече', 'Буллиты к встрече', '• Собрал отчет по каналам за прошлый месяц: рост 4% к октябрю\n• Нашел причину просадки двух каналов: пауза в публикациях\n\nПлан:\n• Проверить расхождения в статистике')
      ].map(function (e, i) { e.row = i + 2; return e; });
    }
    var find = function (id) { return demo.tasks.filter(function (t) { return t.id === id; })[0]; };
    var res;
    if (method === 'bootstrap') res = { meta: clone(demo.meta), tasks: clone(demo.tasks.filter(isOpen)), agent: clone(demo.agent), log: params.get('nolog') ? null : clone(demo.log) };
    else if (method === 'agentAnswer') { demo.agent.questions = demo.agent.questions.filter(function (q) { return q.row !== p.row; }); res = { ok: true }; }
    else if (method === 'agentSettings') { demo.agent.settings.forEach(function (st) { if (st.sphere === p.sphere) { if (p.model) st.model = p.model; if (p.active !== undefined) st.active = p.active; } }); res = { settings: clone(demo.agent.settings) }; }
    else if (method === 'logAdd' || method === 'logUpdate') {
      if (params.get('logfail')) return Promise.reject(Object.assign(new Error('Нет связи с сервером'), { code: 0 }));
      var le = { row: method === 'logAdd' ? demo.log.length + 2 : p.row, date: p.date, type: p.type, what: p.what, details: p.details, who: p.who };
      demo.log[le.row - 2] = le; res = { entry: clone(le) };
    }
    else if (method === 'create') { var t = Object.assign({ id: demo.next++, created: td, status: 'Новая', waitSince: '', closed: '', achievement: '', source: 'Мини-апп' }, p); demo.tasks.push(t); res = { task: clone(t) }; }
    else {
      var x = find(p.id); if (!x) return Promise.reject(Object.assign(new Error('Задача не найдена'), { code: 400 }));
      var before = x.status;
      if (method === 'setStatus' || (method === 'update' && p.status)) { x.status = p.status; if (p.status === 'Жду ответа' && before !== 'Жду ответа') x.waitSince = td; }
      if (method === 'update') Object.keys(p).forEach(function (k) { if (k !== 'id' && k !== 'status') x[k] = p[k]; });
      if (method === 'move') { x.deadline = moveTarget(x, p.to, td, p.date); if (!isOpen(x)) x.status = 'Новая'; }
      if (method === 'cancel') x.status = 'Отменена';
      if (method === 'achievementAdd') x.achievement = 'да';
      res = { task: clone(x) };
      if (x.status === 'Готово' && before !== 'Готово' && suggestAchievement(x, 'Работа')) res.suggestAchievement = { wording: x.title, ipr: '' };
    }
    return new Promise(function (ok) { setTimeout(function () { ok(res); }, 350); });
  }

  start();
})();
