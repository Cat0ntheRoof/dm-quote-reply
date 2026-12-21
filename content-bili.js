/* 逐条引用回复 · 哔哩哔哩私信 —— 内容脚本
 * B 站私信没有原生引用回复，所以"引用"是把引用内容写进回复文本：
 *   「引用 对方：被引用的内容」
 *   你的回复
 * 界面样式在 content.css，与抖音版共用；这里是独立脚本，不改动抖音版逻辑 */
(function () {
  'use strict';

  /* 页面元素：来自开源项目的实证选择器，按顺序降级 */
  const P = {
    name: 'bili',
    msgSelectors: [
      '.message-list .msg-item',
      '.msg-item',
      '[class*="_Msg_"]',
      '[class*="MsgItem" i]',
      '[class*="MessageItem" i]',
      '[class*="msg-item" i]',
    ],
    content: ['.message-content', '[class*="content"]'],
    editor: ['#editor', '[contenteditable="true"]', '.content-input'],
    sendBtn: ['[class*="send-btn"]', '.message-reply-box__pub', 'button[class*="send" i]', '[aria-label*="发送"]'],
    chatTitle: ['.dialog .title span', '.message-header__title', '.message-header [class*="title"]'],
    maxLen: 500,           // B 站私信单条字数上限
  };
  const CFG = {
    hoverQuote: true,        // 悬停消息时显示「引用」胶囊
    keepPosition: true,      // 引用后把视口停在原地，不自动滚到底部
    storeKey: 'dqr-bili-config-v1',
    bottomThreshold: 80,     // 距底部小于这个像素数就不需要保持位置
    holdAfterSendMs: 6000,   // 检测到新消息后继续锁定这么久
    holdMaxMs: 180000,       // 单次锁定最长时长
  };
  const state = { mounted: false, hoverBox: null, hoverTimer: 0 };

  let hoverBtn = null;
  let launcher = null;
  let jumpBtn = null;
  let panel = null;

  const ICON = {
    reply: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v5"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>',
  };

  /* ---------------- 基础工具 ---------------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const logs = [];
  function log(msg) {
    const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${msg}`;
    logs.push(line);
    if (logs.length > 80) logs.shift();
    console.log('[逐条引用·B站]', msg);
    const el = document.getElementById('dqr-status');
    if (el) el.textContent = msg;
  }
  function loadConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(CFG.storeKey) || '{}');
      if (typeof saved.hoverQuote === 'boolean') CFG.hoverQuote = saved.hoverQuote;
      if (typeof saved.keepPosition === 'boolean') CFG.keepPosition = saved.keepPosition;
    } catch (e) { /* 忽略 */ }
  }
  function saveConfig() {
    try {
      localStorage.setItem(CFG.storeKey, JSON.stringify({
        hoverQuote: CFG.hoverQuote,
        keepPosition: CFG.keepPosition,
      }));
    } catch (e) { /* 忽略 */ }
  }

/* ---------------- 页面元素定位 ----------------
   * B 站消息页的类名可能带哈希后缀，也可能已经改版，所以不依赖单一类名：
   * 先按已知的几套类名找消息行，找不到就按结构找（带头像、含文字的重复行） */
  function q(list, root) {
    for (const sel of list) {
      const el = (root || document).querySelector(sel);
      if (el) return el;
    }
    return null;
  }
  function closestIn(el, list) {
    if (!el || !el.closest) return null;
    for (const sel of list) {
      const found = el.closest(sel);
      if (found) return found;
    }
    return null;
  }
  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function isRowLike(el) {
    if (!el || el.nodeType !== 1) return false;
    const imgs = el.querySelectorAll('img').length;
    const text = (el.innerText || '').trim();
    if (!(imgs >= 2 || (imgs >= 1 && text))) return false;
    const r = el.getBoundingClientRect();
    return r.height > 16 && r.height < 600;
  }
  function sortByDom(list) {
    return Array.from(new Set(list)).sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
  }
  // 消息列表：在输入框上方、与输入框横向重合、离输入框最近的可滚动元素
  function findListScroller(editor) {
    const er = editor ? editor.getBoundingClientRect() : null;
    const cands = Array.from(document.querySelectorAll('div, section, main, ul')).filter((el) => {
      const cs = getComputedStyle(el);
      return /(auto|scroll|overlay)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 40;
    });
    if (!cands.length) return null;
    if (!er) return cands[0];
    let best = null;
    let bestGap = Infinity;
    cands.forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.bottom > er.top + 24) return;
      const overlap = Math.min(r.right, er.right) - Math.max(r.left, er.left);
      if (overlap < er.width * 0.5) return;
      const gap = er.top - r.bottom;
      if (gap < bestGap) {
        bestGap = gap;
        best = el;
      }
    });
    return best;
  }
  function heuristicRows(scroller) {
    let container = scroller;
    for (let depth = 0; depth < 6; depth++) {
      const kids = Array.from(container.children);
      const rows = kids.filter(isRowLike);
      if (rows.length >= 2) return rows;
      const big = kids.filter((k) => k.getBoundingClientRect().height > scroller.clientHeight * 0.5);
      if (big.length === 1) {
        container = big[0];
        continue;
      }
      if (kids.length === 1) {
        container = kids[0];
        continue;
      }
      break;
    }
    return [];
  }

  let boxCache = { at: 0, list: [] };
  function getBoxes() {
    const now = Date.now();
    if (now - boxCache.at < 150) return boxCache.list;
    let els = [];
    P.msgSelectors.forEach((sel) => { els = els.concat(Array.from(document.querySelectorAll(sel))); });
    let rows = [];
    if (els.length) {
      const set = new Set(els);
      const outer = els.filter((el) => {
        for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
        return true;
      });
      rows = outer.filter(isRowLike);
    }
    if (!rows.length) {
      const sc = findListScroller(findEditor());
      rows = sc ? heuristicRows(sc) : [];
    }
    boxCache = { at: now, list: sortByDom(rows), via: rows.length ? (els.length ? 'class' : 'structure') : 'none' };
    return boxCache.list;
  }
  function boxOf(target) {
    if (!target || !target.closest) return null;
    return getBoxes().find((b) => b === target || b.contains(target)) || null;
  }

  // 方向判断：class 含 not-me 是对方，含 is-me 或 _MsgIsMe_ 是自己；都认不出时看头像在左还是在右
  function isMine(box) {
    let cls = String(box.className || '');
    const c = q(P.content, box);
    if (c) cls += ` ${String(c.className || '')}`;
    Array.from(box.querySelectorAll('*')).slice(0, 16).forEach((el) => { cls += ` ${String(el.className || '')}`; });
    if (/not-me/i.test(cls)) return false;
    if (/is-me|_MsgIsMe_/i.test(cls)) return true;
    const img = box.querySelector('img');
    if (!img) return false;
    const ir = img.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    return ir.left + ir.width / 2 > br.left + br.width / 2;
  }
  const ownBoxes = () => getBoxes().filter(isMine);
  function getBoxText(box) {
    return clean(box.innerText || box.textContent);
  }
  const TIME_RE = /^\s*(?:(?:\d{4}年)?\d{1,2}月\d{1,2}日\s*(?:\d{1,2}:\d{2})?\s*|(?:今天|昨天|前天)\s*\d{1,2}:\d{2}\s*|\d{1,2}:\d{2}\s*)/;
  const stripTime = (text) => clean(text.replace(TIME_RE, ''));
  const getSender = (box) => (isMine(box) ? '我' : '对方');
  function getChatTitle() {
    const el = q(P.chatTitle);
    return el ? clean(el.innerText) : '';
  }
  // 会话标识：优先用地址里的会话 id，其次用标题，用来判断是否切换了会话
  function getChatKey() {
    return `${location.hash}|${getChatTitle()}`;
  }
  function findEditor() {
    const byId = document.querySelector('#editor');
    if (byId) return byId;
    const list = Array.from(document.querySelectorAll('[contenteditable="true"], .content-input, textarea'));
    let best = null;
    let bestArea = 0;
    list.forEach((e) => {
      if (closestIn(e, P.msgSelectors)) return;      // 排除消息气泡里的可编辑元素
      const r = e.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = e;
      }
    });
    return best;
  }
  function findSendBtn() {
    for (const sel of P.sendBtn) {
      const btn = document.querySelector(sel);
      if (btn && isVisible(btn)) return btn;
    }
    // 兜底：文字正好是"发送"的可点击元素
    const cands = document.querySelectorAll('button, div[class*="btn"], span[class*="btn"]');
    for (const el of cands) {
      if (clean(el.textContent) === '发送' && isVisible(el)) return el;
    }
    return null;
  }
  function scrollerCandidates() {
    const box = getBoxes()[0];
    const out = [];
    let el = box ? box.parentElement : null;
    while (el && el !== document.documentElement) {
      const range = el.scrollHeight - el.clientHeight;
      if (range > 0 || el.scrollTop > 0) {
        out.push({ el, cls: String(el.className || el.tagName), overflowY: getComputedStyle(el).overflowY, range, top: el.scrollTop });
      }
      el = el.parentElement;
    }
    const page = document.scrollingElement;
    if (page && page.scrollHeight > page.clientHeight + 1) {
      out.push({ el: page, cls: 'page', overflowY: 'page', range: page.scrollHeight - page.clientHeight, top: page.scrollTop });
    }
    return out;
  }
  function chatScroller() {
    const cands = scrollerCandidates();
    if (!cands.length) return null;
    return cands.reduce((a, b) => (b.range > a.range ? b : a)).el;
  }

  /* ---------------- 引用与发送 ---------------- */
  function quoteLine(info) {
    const raw = info.text || '[非文本消息]';
    const cut = raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
    return `「引用 ${info.sender}：${cut}」`;
  }
  // 引用内容之后空一行，回复另起一段
  const quoteWithBreak = (info) => `${quoteLine(info)}\n\n`;
  function writeText(text) {
    const editor = findEditor();
    if (!editor) return false;
    editor.focus();
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const proto = editor.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(editor, text);
      else editor.value = text;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    // contenteditable：直接写 innerText 再派发 input 事件（剪贴板粘贴和 Enter 发送在 B 站都无效）
    editor.innerText = text;
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    return true;
  }
  function placeCaretEnd(editor) {
    try {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) { /* 忽略 */ }
  }
  function insertQuote(info) {
    const editor = findEditor();
    if (!editor) return { ok: false, reason: 'editor' };
    const cur = clean(editor.innerText || editor.textContent || editor.value || '');
    const text = cur ? `${cur}\n${quoteWithBreak(info)}` : quoteWithBreak(info);
    if (!writeText(text)) return { ok: false, reason: 'editor' };
    editor.focus();
    placeCaretEnd(editor);
    return { ok: true };
  }
/* ---------------- 原地：发送后不跳到底部 ----------------
   * 三层保护：
   *  1) 页面主环境里的滚动守卫（由 background.js 注入），拦截 scrollIntoView / scrollTo / scroll
   *  2) 每帧 + 每 50 毫秒，把所有滚动容器拉回记录的 scrollTop
   *  3) 锚点校正：内容整体位移时，按被引用消息的屏幕位置补偿
   * 只有用户自己滚动（滚轮、触摸、翻页键、拖滚动条）或点"回到最新"才放行
   * ------------------------------------------------------- */
  const PIN = {
    active: false,
    sticky: false,
    t0: 0,
    until: 0,
    ownCount: 0,
    scrollers: [],
    anchor: null,
    anchorTop: 0,
    inner: null,
    raf: 0,
    timer: 0,
    listeners: [],
    log: [],
  };
  const PIN_REASON = { user: '你主动滚动了', timeout: '超时', jump: '回到最新', restart: '重新锁定', collect: '加载更早的消息', batch: '批量发送' };

  function pinLog(ev, data) {
    PIN.log.push(Object.assign({ t: PIN.active ? Date.now() - PIN.t0 : 0, ev }, data || {}));
    if (PIN.log.length > 80) PIN.log.shift();
  }

  function innerStyleOf(anchor) {
    let el = anchor ? anchor.parentElement : null;
    while (el && el !== document.body) {
      if (el.style && (el.style.transform || el.style.top)) {
        return { el, transform: el.style.transform, top: el.style.top };
      }
      el = el.parentElement;
    }
    return null;
  }
  function restoreInner() {
    const r = PIN.inner;
    if (!r || !r.el.isConnected) return false;
    let changed = false;
    if (r.el.style.transform !== r.transform) { r.el.style.transform = r.transform; changed = true; }
    if (r.el.style.top !== r.top) { r.el.style.top = r.top; changed = true; }
    return changed;
  }
  function primaryScroller() {
    let best = null;
    PIN.scrollers.forEach((s) => {
      if (!s.el.isConnected) return;
      const range = s.el.scrollHeight - s.el.clientHeight;
      if (!best || range > best.range) best = { s, range };
    });
    return best ? best.s : null;
  }

  function pinTick() {
    if (!PIN.active) return;
    let jumped = false;
    PIN.scrollers.forEach((s) => {
      if (!s.el.isConnected) return;
      const cur = s.el.scrollTop;
      if (Math.abs(cur - s.top) > 0.5) {
        pinLog('jump', { cls: s.cls, from: Math.round(s.top), to: Math.round(cur) });
        s.el.scrollTop = s.top;
        jumped = true;
      }
    });
    if (!PIN.sticky && Date.now() > PIN.until) {
      pinStop('timeout');
      return;
    }
    const a = PIN.anchor;
    if (!a) return;
    if (!a.isConnected) {
      PIN.anchor = null;
      PIN.inner = null;
      pinLog('anchor-gone', {});
      return;
    }
    const d = a.getBoundingClientRect().top - PIN.anchorTop;
    if (Math.abs(d) <= 1) return;
    const p = primaryScroller();
    let fixed = false;
    if (p) {
      p.top += d;
      p.el.scrollTop = p.top;
      fixed = Math.abs(a.getBoundingClientRect().top - PIN.anchorTop) <= 1;
    }
    if (!fixed && !jumped) {
      pinLog('inner-restore', { delta: Math.round(d), changed: restoreInner() });
    } else {
      pinLog('anchor-shift', { delta: Math.round(d), fixed });
    }
    PIN.anchorTop = a.getBoundingClientRect().top;
  }

  function pinStart(box, opts) {
    const o = opts || {};
    if (!CFG.keepPosition) return false;
    pinStop('restart');
    const cands = scrollerCandidates();
    const away = cands.some((c) => c.range - c.top > CFG.bottomThreshold);
    if (!away) {
      log('当前已在底部，不需要保持位置');
      return false;
    }
    PIN.active = true;
    PIN.sticky = !!o.sticky;
    PIN.t0 = Date.now();
    PIN.until = PIN.t0 + (o.maxMs || CFG.holdMaxMs);
    PIN.ownCount = ownBoxes().length;
    PIN.scrollers = cands.map((c) => ({ el: c.el, cls: c.cls, top: c.top }));
    PIN.anchor = box && box.isConnected ? box : getBoxes()[0];
    PIN.anchorTop = PIN.anchor ? PIN.anchor.getBoundingClientRect().top : 0;
    PIN.inner = innerStyleOf(PIN.anchor);
    PIN.log = [];

    document.documentElement.setAttribute('data-dqr-pin', '1');
    PIN.scrollers.forEach((s) => {
      s.el.setAttribute('data-dqr-pin-scroller', '1');
      s.el.classList.add('dqr-no-smooth');
    });

    const inPinned = (t) => !!t && PIN.scrollers.some((s) => s.el === t || s.el.contains(t));
    const onPointer = (e) => { if (inPinned(e.target)) pinStop('user'); };
    const onKey = (e) => {
      if (['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].indexOf(e.key) === -1) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (inPinned(t)) pinStop('user');
    };
    const onMouse = (e) => {
      const s = PIN.scrollers.find((x) => x.el === e.target);
      if (s && (e.offsetX > s.el.clientWidth || e.offsetY > s.el.clientHeight)) pinStop('user');
    };
    const add = (type, fn, opts) => {
      document.addEventListener(type, fn, opts);
      PIN.listeners.push([type, fn, opts]);
    };
    add('wheel', onPointer, { passive: true, capture: true });
    add('touchmove', onPointer, { passive: true, capture: true });
    add('keydown', onKey, true);
    add('mousedown', onMouse, true);

    const loop = () => {
      pinTick();
      if (PIN.active) PIN.raf = requestAnimationFrame(loop);
    };
    PIN.raf = requestAnimationFrame(loop);
    PIN.timer = setInterval(pinTick, 50);
    if (jumpBtn) {
      jumpBtn.style.display = 'inline-flex';
      positionJumpButton();
    }
    pinLog('start', { scrollers: PIN.scrollers.map((s) => `${s.cls}@${Math.round(s.top)}`) });
    log(`已锁定位置（${PIN.scrollers.length} 个滚动容器）`);
    return true;
  }

  function pinStop(reason) {
    if (!PIN.active) return;
    PIN.active = false;
    cancelAnimationFrame(PIN.raf);
    clearInterval(PIN.timer);
    PIN.listeners.forEach((item) => document.removeEventListener(item[0], item[1], item[2]));
    PIN.listeners = [];
    PIN.scrollers.forEach((s) => { if (s.el.isConnected) s.el.removeAttribute('data-dqr-pin-scroller'); });
    document.documentElement.removeAttribute('data-dqr-pin');
    if (jumpBtn) jumpBtn.style.display = 'none';
    pinLog('stop', { reason, heldMs: Date.now() - PIN.t0 });
    if (reason !== 'restart') log(`位置保持已停止：${PIN_REASON[reason] || reason}`);
  }

  function pinTouch(ms) {
    if (PIN.active) PIN.until = Math.max(PIN.until, Date.now() + (ms || CFG.holdAfterSendMs));
  }

  function jumpToLatest() {
    const list = PIN.scrollers.slice();
    pinStop('jump');
    list.forEach((s) => { if (s.el.isConnected) s.el.scrollTop = s.el.scrollHeight; });
  }

  function onDomChange() {
    if (!PIN.active) return;
    const count = ownBoxes().length;
    if (count > PIN.ownCount) {
      PIN.ownCount = count;
      pinTouch();
    }
  }

  /* ---------------- 悬停"引用"按钮 ---------------- */
  function positionHoverButton(box) {
    const row = box.getBoundingClientRect();
    const c = q(P.content, box);
    const cr = c ? c.getBoundingClientRect() : null;
    const r = cr && cr.width < row.width * 0.7 ? cr : row;
    const w = hoverBtn.offsetWidth || 64;
    const mine = isMine(box);
    let left = mine ? r.left - w - 6 : r.right + 6;
    if (left < 4) left = r.right - w - 6;
    if (left + w > window.innerWidth - 4) left = r.left + 6;
    hoverBtn.style.left = `${left}px`;
    hoverBtn.style.top = `${Math.max(4, r.top + (r.height - 28) / 2)}px`;
    hoverBtn.style.display = 'inline-flex';
  }
  function scheduleHideHover() {
    clearTimeout(state.hoverTimer);
    state.hoverTimer = setTimeout(() => {
      if (hoverBtn && hoverBtn.matches(':hover')) return;
      hoverBtn.style.display = 'none';
      state.hoverBox = null;
    }, 220);
  }
  function onMouseOver(e) {
    if (!CFG.hoverQuote) return;
    const box = boxOf(e.target);
    if (!box) return;
    state.hoverBox = box;
    clearTimeout(state.hoverTimer);
    positionHoverButton(box);
  }
  function onMouseOut(e) {
    if (!state.hoverBox) return;
    const to = e.relatedTarget;
    if (to && (to === hoverBtn || state.hoverBox.contains(to))) return;
    scheduleHideHover();
  }
  function doQuote(box) {
    pinStart(box);
    const res = insertQuote({ sender: getSender(box), text: stripTime(getBoxText(box)) });
    log(res.ok ? '已把引用内容写进输入框，接着写回复即可' : '没有找到输入框');
    return res;
  }

  /* ---------------- 界面 ---------------- */
  function createHoverButton() {
    const btn = document.createElement('button');
    btn.id = 'dqr-hover-btn';
    btn.type = 'button';
    btn.className = 'dqr-bili';
    btn.innerHTML = ICON.reply + '<span>引用</span>';
    btn.addEventListener('mouseenter', () => clearTimeout(state.hoverTimer));
    btn.addEventListener('mouseleave', scheduleHideHover);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const box = state.hoverBox;
      if (box && document.contains(box)) doQuote(box);
    });
    document.body.appendChild(btn);
    return btn;
  }
  function createJumpButton() {
    const btn = document.createElement('button');
    btn.id = 'dqr-jump-btn';
    btn.type = 'button';
    btn.className = 'dqr-bili';
    btn.innerHTML = ICON.down + '<span>回到最新</span>';
    btn.addEventListener('click', jumpToLatest);
    document.body.appendChild(btn);
    return btn;
  }
  // "回到最新"放在消息列表底部的正中间
  function positionJumpButton() {
    if (!jumpBtn) return;
    const sc = PIN.scrollers.length ? PIN.scrollers[0].el : chatScroller();
    if (!sc || sc === document.scrollingElement || sc === document.documentElement) return;
    const r = sc.getBoundingClientRect();
    jumpBtn.style.left = Math.round(r.left + r.width / 2) + 'px';
    jumpBtn.style.top = Math.round(r.bottom - 56) + 'px';
  }

  function createLauncher() {
    const btn = document.createElement('button');
    btn.id = 'dqr-launcher';
    btn.type = 'button';
    btn.className = 'dqr-bili';
    btn.innerHTML = ICON.reply + '<span>助手</span>';
    btn.addEventListener('click', togglePanel);
    document.body.appendChild(btn);
    return btn;
  }
  const LINKS = [
    ['抖音私信', 'https://www.douyin.com/chat'],
    ['B站私信', 'https://message.bilibili.com/'],
    ['小红书私信', 'https://www.xiaohongshu.com/chat'],
  ];
  function linksHtml() {
    return LINKS.map((x) => `<a class="dqr-link" href="${x[1]}" target="_blank" rel="noopener noreferrer">${x[0]}<span aria-hidden="true">↗</span></a>`).join('');
  }
  // 一行功能：名称 + 说明 + 独立拨动开关
  function featHtml(id, name, desc) {
    return `<div class="dqr-feat">
        <div class="dqr-feat-text"><div class="dqr-feat-name">${name}</div><div class="dqr-feat-desc">${desc}</div></div>
        <label class="dqr-toggle" title="${name}"><input type="checkbox" id="${id}"><span class="dqr-toggle-track" aria-hidden="true"></span></label>
      </div>`;
  }
  function createPanel() {
    const el = document.createElement('div');
    el.id = 'dqr-panel';
    el.className = 'dqr-bili';
    el.innerHTML = `
      <div class="dqr-head">
        <div class="dqr-title"><span class="dqr-title-text">私信引用回复助手</span><span class="dqr-chip">B站</span></div>
        <button type="button" id="dqr-close" class="dqr-icon-btn" title="关闭" aria-label="关闭">×</button>
      </div>
      <div class="dqr-sec">
        <div class="dqr-sec-title">功能开关</div>
        ${featHtml('dqr-sw-hover', '悬停显示「引用」按钮', '鼠标停在消息上时，右侧出现「引用」胶囊')}
        ${featHtml('dqr-sw-pin', '引用后停在原地', '引用写入后视口不动，可点「回到最新」返回')}
      </div>
      <div class="dqr-sec">
        <div class="dqr-sec-title">直达私信</div>
        <div class="dqr-links">${linksHtml()}</div>
      </div>
      <div class="dqr-foot">
        <div id="dqr-status">B 站没有原生引用：点「引用」会把引用文本写进回复框</div>
        <div class="dqr-foot-btns">
          <button type="button" id="dqr-test" class="dqr-btn dqr-btn-text">测试引用</button>
          <button type="button" id="dqr-diag" class="dqr-btn dqr-btn-text">复制诊断</button>
        </div>
      </div>
    `;
    document.body.appendChild(el);

    const $ = (id) => el.querySelector(`#${id}`);
    $('dqr-close').addEventListener('click', () => el.classList.remove('dqr-open'));
    $('dqr-test').addEventListener('click', testQuote);
    $('dqr-diag').addEventListener('click', copyDiag);

    const bindSwitch = (id, key, label, onChange) => {
      const input = $(id);
      if (!input) return;
      input.checked = !!CFG[key];
      input.addEventListener('change', () => {
        CFG[key] = input.checked;
        saveConfig();
        if (onChange) onChange(input.checked);
        log(`${label}：${input.checked ? '开' : '关'}`);
      });
    };
    bindSwitch('dqr-sw-hover', 'hoverQuote', '悬停显示「引用」按钮', (on) => {
      if (!on && hoverBtn) {
        hoverBtn.style.display = 'none';
        state.hoverBox = null;
      }
    });
    bindSwitch('dqr-sw-pin', 'keepPosition', '引用后停在原地', (on) => {
      if (!on && PIN.active) pinStop('restart');
    });
    return el;
  }
  function togglePanel() {
    if (!panel) return;
    panel.classList.toggle('dqr-open');
  }

  /* ---------------- 诊断 ---------------- */
  function testQuote() {
    const box = getBoxes().find((b) => !isMine(b)) || getBoxes()[0];
    if (!box) {
      log('当前页面没有消息，无法测试');
      return;
    }
    const res = doQuote(box);
    log(res.ok ? '测试：引用内容已写入输入框（不会自动发送，可以删掉）' : '测试：没有找到输入框');
  }
  function collectDiag() {
    const boxes = getBoxes();
    const editor = findEditor();
    const btn = findSendBtn();
    return {
      version: '0.9.2',
      platform: 'bili',
      url: location.href,
      chatTitle: getChatTitle(),
      counts: { messages: boxes.length, mine: boxes.filter(isMine).length },
      found: {
        editor: editor ? { tag: editor.tagName, cls: String(editor.className), id: editor.id } : null,
        sendBtn: btn ? { tag: btn.tagName, cls: String(btn.className) } : null,
        scrollers: scrollerCandidates().map((c) => ({ cls: c.cls, overflowY: c.overflowY, range: Math.round(c.range), top: Math.round(c.top) })),
      },
      pin: { active: PIN.active, log: PIN.log.slice(-40) },
      sampleMessageClasses: boxes.slice(0, 3).map((b) => String(b.className)),
      // 选择器全部落空时，用它来定位页面实际用的类名（哈希后缀的类名也在这里）
      detect: { via: boxCache.via, scroller: (() => { const s = findListScroller(findEditor()); return s ? String(s.className || s.tagName) : null; })() },
      classHints: Array.from(new Set(
        Array.from(document.querySelectorAll('body *')).slice(0, 4000)
          .map((el) => String(el.className))
          .filter((c) => /msg|message|editor|send|chat|dialog|whisper/i.test(c)),
      )).slice(0, 40),
      sampleMessageHtml: boxes.length ? boxes[boxes.length - 1].outerHTML.slice(0, 1200) : '',
      logs: logs.slice(-20),
    };
  }
  async function copyDiag() {
    const text = JSON.stringify(collectDiag(), null, 2);
    try {
      await navigator.clipboard.writeText(text);
      log('诊断信息已复制到剪贴板');
    } catch (e) {
      console.log('[逐条引用·B站] 诊断信息\n' + text);
      log('复制失败，诊断信息已输出到控制台');
    }
  }

  /* ---------------- 启动 ---------------- */
  function mount() {
    if (state.mounted) return;
    state.mounted = true;
    hoverBtn = createHoverButton();
    jumpBtn = createJumpButton();
    launcher = createLauncher();
    panel = createPanel();
    window.addEventListener('resize', () => { if (PIN.active) positionJumpButton(); });
    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    new MutationObserver(onDomChange).observe(document.body, { childList: true, subtree: true });
    // 让后台在页面主环境里装上滚动守卫（位置保持期间拦截页面自己的滚动调用）
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'dqr-init' }, () => { void chrome.runtime.lastError; });
    }
    // 点工具栏图标开关面板
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg && msg.type === 'dqr-toggle') togglePanel();
      });
    }
    log('已加载：鼠标移到消息上会出现"引用"按钮');
  }
  function boot() {
    loadConfig();
    const timer = setInterval(() => {
      // B 站消息中心是单页应用，切换会话不会重新加载页面，所以轮询到出现聊天消息或输入框才挂载
      const onWhisper = /whisper/.test(location.hash) || /^\/message/.test(location.pathname);
      if (getBoxes().length || (onWhisper && findEditor())) {
        clearInterval(timer);
        mount();
      }
    }, 1000);
  }
  boot();
})();
