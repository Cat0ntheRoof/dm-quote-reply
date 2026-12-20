/* 私信引用回复助手 · 小红书私信 —— 内容脚本
 * 小红书网页版私信有原生引用（在旧消息上选择"引用"），所以这里跟抖音一样：
 *   点「引用」= 替你触发官方引用，回复正文里只写你自己写的字，不塞任何引用文字。
 * 只有在找不到官方引用入口、且你勾选了"改用文本引用"时，才退回文本引用：
 *   「引用 对方昵称：被引用的内容」
 *
 *   你的回复
 * 界面样式在 content.css，与抖音版、B 站版共用；这里是独立脚本。
 *
 * 已知 DOM 线索（来自小红书私信通 / 专业号后台的实测结构）：
 *   消息行      .im-msg-item            列表是 .vue-recycle-scroller 虚拟滚动
 *   方向        行内 .right = 自己，.left = 对方
 *   文本        .text-message
 *   消息类型    [data-msg-type="IMAGE|CARD|FILE|..."]
 *   消息 id     id="id_好友ID.当前账号ID.消息哈希"
 *   输入框      #jarvis-reply-textarea / textarea.reply-textarea（Vue 受控）
 *   发送按钮    .send_btn / button.d-button
 *   会话列表    .sx-contact-item（要排除，不能当成消息）
 * 官方引用的入口（悬停操作条还是右键菜单）没有实测数据，所以两种都试，
 * 靠"输入区出现了引用预览"判断是否成功，失败时把候选文案写进诊断。
 * 主站消息中心的类名可能不同，所以同样保留"按结构找"的兜底。 */
(function () {
  'use strict';

  const P = {
    name: 'xhs',
    // 新版网页私信（www.xiaohongshu.com/chat）：消息行是带 data-message-id 的 .chat-item，
    // 列表容器 .xhs-im-msg-list；旧版/私信通仍保留 .im-msg-item 等候选做降级
    msgSelectors: [
      '.xhs-im-msg-list .chat-item',
      '.chat-item',
      '.xhs-im-bubble__large-expression',
      '.im-msg-item',
      '[class*="im-msg-item"]',
      '[class*="msg-item" i]',
      '[class*="message-item" i]',
    ],
    content: [
      '[class*="chat-item__content--"]',
      '.xhs-im-bubble',
      '.text-message', '[class*="text-message"]',
      '.msg-content', '[class*="msg-content"]',
    ],
    editor: [
      '#jarvis-reply-textarea',
      'textarea.reply-textarea',
      '.xhs-im-input textarea',
      '[class*="xhs-im-input"] textarea',
      '[class*="xhs-im-input"] [contenteditable="true"]',
      'textarea[placeholder*="发送信息"]',
      'textarea[placeholder*="回车键"]',
      'textarea[placeholder*="回复"]',
      '.im-editor textarea',
      '.chat-input textarea',
    ],
    sendBtn: [
      '.send_btn',
      '.xhs-im-input [class*="send"]',
      '[class*="xhs-im-input"] button',
      'button.d-button',
      'button.d-button-small',
      '.chat-send-btn',
      '.im-send-btn',
      '[class*="send"] button',
      'button[class*="send" i]',
    ],
    chatTitle: [
      '.xhs-im-chat-window__header-name',
      '.xhs-im-chat-window__header-avatar[alt]',
      '.im-header .nick-name',
      '.chat-header .nick-name',
      '[class*="chat-header"] [class*="nick"]',
      '[class*="im-header"] [class*="name"]',
      '.sx-contact-item.active .nick-name',
    ],
    // 排除左侧会话列表、时间分割线、加载提示等非消息节点
    notMessage: [
      '.sx-contact-item', '.chat-list-box', '[class*="contact-item"]', '[class*="session-item" i]',
      '.xhs-im-msg-list__time-divider', '.xhs-im-msg-list__bottom',
      '.xhs-im-msg-list__loading-top', '[class*="time-divider"]',
    ],
    // 新版列表的滚动容器（overflow-y:auto，页面自己关了 overflow-anchor 手动管锚点）
    listScroller: '.xhs-im-msg-list',
    // 官方引用入口的文案：悬停操作条或右键菜单里长这样的就是它
    quoteWords: ['引用', '回复'],
    maxLen: 1000,          // 小红书私信单条字数上限未确认，先按 1000 兜底
  };
  const CFG = {
    minGapMs: 2500,
    maxGapMs: 5000,
    autoLoad: true,
    textQuoteFallback: false,   // 找不到官方引用时是否退回"文本引用"（默认关）
    storeKey: 'dqr-xhs-config-v1',
    bottomThreshold: 80,     // 距底部小于这个像素数就不需要保持位置
    holdAfterSendMs: 6000,   // 检测到新消息后继续锁定这么久
    holdMaxMs: 180000,       // 单次锁定最长时长
  };
  const state = {
    mounted: false, hoverBox: null, hoverTimer: 0, rows: [], sending: false, stop: false,
    autoPinOff: false,       // 批量发送期间不响应"官方引用"的自动锁定，位置由批量流程统一管理
    diag: { tests: [] },     // 每次尝试触发官方引用的记录
  };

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
  const randInt = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const logs = [];
  function log(msg) {
    const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${msg}`;
    logs.push(line);
    if (logs.length > 80) logs.shift();
    console.log('[私信引用·小红书]', msg);
    const el = document.getElementById('dqr-status');
    if (el) el.textContent = msg;
  }
  function loadConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(CFG.storeKey) || '{}');
      if (Number.isFinite(saved.minGapMs)) CFG.minGapMs = saved.minGapMs;
      if (Number.isFinite(saved.maxGapMs)) CFG.maxGapMs = saved.maxGapMs;
      if (typeof saved.autoLoad === 'boolean') CFG.autoLoad = saved.autoLoad;
      if (typeof saved.textQuoteFallback === 'boolean') CFG.textQuoteFallback = saved.textQuoteFallback;
    } catch (e) { /* 忽略 */ }
  }
  function saveConfig() {
    try {
      localStorage.setItem(CFG.storeKey, JSON.stringify({
        minGapMs: CFG.minGapMs,
        maxGapMs: CFG.maxGapMs,
        autoLoad: CFG.autoLoad,
        textQuoteFallback: CFG.textQuoteFallback,
      }));
    } catch (e) { /* 忽略 */ }
  }

  /* ---------------- 页面元素定位 ----------------
   * 小红书有两套私信界面：专业号「私信通」（pro.xiaohongshu.com/im）和主站消息中心，
   * 类名不一定相同。所以先按已知的几套类名找消息行，找不到就按结构找。 */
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
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  // 聚焦输入框时不让浏览器顺手把滚动容器滚到输入框那里（小红书输入框在列表下方）
  function focusNoScroll(el) {
    if (!el) return;
    try { el.focus({ preventScroll: true }); } catch (e) {
      try { el.focus(); } catch (e2) { /* 忽略 */ }
    }
  }
  function classOf(el) {
    const c = el && el.className;
    return typeof c === 'string' ? c : '';
  }

  function isRowLike(el) {
    if (!el || el.nodeType !== 1) return false;
    if (closestIn(el, P.notMessage)) return false;                       // 左侧会话列表不是消息
    if (el.querySelector('textarea, [contenteditable="true"]')) return false;  // 消息行里不该有输入框
    const cls = `${classOf(el)} ${classOf(el.parentElement)}`;
    if (/system|notice|divider|separator|time-tip|tip-line/i.test(cls)) return false;  // 系统提示、时间分割线
    const r = el.getBoundingClientRect();
    if (!(r.width > 40 && r.height > 16 && r.height < 2000)) return false;
    const imgs = el.querySelectorAll('img').length;
    const text = (el.innerText || '').trim();
    // 小红书自己发的消息可能没有头像，所以不能要求一定有 img
    return imgs >= 1 || text.length > 0;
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

  let boxCache = { at: 0, list: [], via: 'none' };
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

  /* 方向判断：新版网页私信看 .chat-item__content--right / --left（.chat-item__bubble--me/other），
   * 旧版看 .right / .left；再认不出退到类名关键字，最后看头像在左还是在右 */
  function isMine(box) {
    if (!box) return false;
    if (box.querySelector('[class*="chat-item__content--right"], [class*="chat-item__bubble--me"]')) return true;
    if (box.querySelector('[class*="chat-item__content--left"], [class*="chat-item__bubble--other"]')) return false;
    if (box.querySelector('.right') || box.classList.contains('right')) return true;
    if (box.querySelector('.left') || box.classList.contains('left')) return false;
    let cls = classOf(box);
    const c = q(P.content, box);
    if (c) cls += ` ${classOf(c)}`;
    Array.from(box.querySelectorAll('*')).slice(0, 16).forEach((el) => { cls += ` ${classOf(el)}`; });
    if (/\b(not-me|left|is-left|from-other|other)\b/i.test(cls)) return false;
    if (/\b(is-me|right|is-right|from-me|self|mine)\b/i.test(cls)) return true;
    const img = box.querySelector('img');
    if (!img) return false;
    const ir = img.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    return ir.left + ir.width / 2 > br.left + br.width / 2;
  }
  const ownBoxes = () => getBoxes().filter(isMine);

  // 非文本消息给个可读标签，引用时不至于空着
  function msgTypeLabel(box) {
    const holder = box.hasAttribute && box.hasAttribute('data-msg-type')
      ? box
      : box.querySelector('[data-msg-type]');
    const t = String((holder && holder.getAttribute('data-msg-type')) || '').toUpperCase();
    if (!t) return '';
    if (/IMAGE|IMG|PICTURE/.test(t)) return '[图片]';
    if (/CARD|NOTE/.test(t)) return '[笔记卡片]';
    if (/FILE/.test(t)) return '[文件]';
    if (/VIDEO/.test(t)) return '[视频]';
    if (/VOICE|AUDIO/.test(t)) return '[语音]';
    return '';
  }
  function getBoxText(box) {
    const c = q(P.content, box);
    const fromContent = c ? clean(c.innerText || c.textContent) : '';
    if (fromContent) return fromContent;
    const all = clean(box.innerText || box.textContent);
    if (all) return all;
    return msgTypeLabel(box);
  }
  const TIME_RE = /^\s*(?:(?:\d{4}年)?\d{1,2}月\d{1,2}日\s*(?:\d{1,2}:\d{2})?\s*|(?:今天|昨天|前天)\s*\d{1,2}:\d{2}\s*|\d{1,2}:\d{2}\s*)/;
  const stripTime = (text) => clean(text.replace(TIME_RE, ''));
  function getChatTitle() {
    const el = q(P.chatTitle);
    return el ? clean(el.innerText) : '';
  }
  function getSender(box) {
    if (isMine(box)) return '我';
    return getChatTitle() || '对方';
  }
  // 会话标识：优先用当前激活会话的 data-key，其次用标题和地址，用来判断是否切换了会话
  function getChatKey() {
    const active = document.querySelector('.sx-contact-item.active, [class*="contact-item"].active');
    const key = active ? (active.getAttribute('data-key') || active.getAttribute('data-id') || '') : '';
    return `${key}|${location.pathname}${location.hash}|${getChatTitle()}`;
  }
  function findEditor() {
    const bySel = q(P.editor);
    if (bySel && isVisible(bySel)) return bySel;
    const list = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]'));
    let best = null;
    let bestArea = 0;
    list.forEach((e) => {
      if (closestIn(e, P.msgSelectors)) return;      // 排除消息气泡里的可编辑元素
      if (closestIn(e, ['#dqr-panel', '#dqr-hover-btn', '#dqr-launcher'])) return;  // 排除我们自己的输入框
      if (!isVisible(e)) return;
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
      if (btn && isVisible(btn) && !btn.disabled) return btn;
    }
    // 兜底：文字正好是"发送"的可点击元素
    const cands = document.querySelectorAll('button, div[class*="btn"], span[class*="btn"]');
    for (const el of cands) {
      if (clean(el.textContent) === '发送' && isVisible(el)) return el;
    }
    return null;
  }
  // 新版列表容器：.xhs-im-msg-list（overflow-y:auto，页面自己关了 overflow-anchor 手动管锚点）
  function xhsListEl() {
    const el = document.querySelector(P.listScroller);
    if (el && (el.scrollHeight > el.clientHeight + 1 || el.scrollTop > 0)) return el;
    return null;
  }
  function scrollerCandidates() {
    const out = [];
    const push = (el) => {
      if (!el || out.some((o) => o.el === el)) return;
      const range = el.scrollHeight - el.clientHeight;
      if (range <= 0 && el.scrollTop <= 0) return;
      out.push({ el, cls: classOf(el) || el.tagName, overflowY: getComputedStyle(el).overflowY, range, top: el.scrollTop });
    };
    // 1) 明确的列表容器排最前（即使行被中间层包着也一定在候选里）
    push(xhsListEl());
    // 2) 从第一条消息往上找所有可滚动祖先
    const box = getBoxes()[0];
    let el = box ? box.parentElement : null;
    while (el && el !== document.documentElement) {
      push(el);
      el = el.parentElement;
    }
    // 3) 页面本身
    const page = document.scrollingElement;
    if (page && page.scrollHeight > page.clientHeight + 1) push(page);
    return out;
  }
  function chatScroller() {
    const list = xhsListEl();
    const cands = scrollerCandidates();
    if (!cands.length) return list;
    if (list && cands.some((c) => c.el === list)) return list;
    return cands.reduce((a, b) => (b.range > a.range ? b : a)).el;
  }

  /* ---------------- 消息收集：懒加载的历史消息也要抓进来 ---------------- */
  const COLLECT = {
    title: '',
    items: [],          // 按时间从旧到新
    index: new Map(),   // key -> 在 items 里的位置
    keyBroken: false,
    loading: false,
    stop: false,
    atTop: false,
  };
  const KEY_ATTRS = ['data-message-id', 'data-msg-id', 'data-id', 'data-key', 'id'];

  function itemSig(box) {
    const imgs = box.querySelectorAll('img').length;
    const vids = box.querySelectorAll('video').length;
    return `${isMine(box) ? 'me' : 'other'}|${getBoxText(box).slice(0, 80)}|img${imgs}|vid${vids}`;
  }
  function boxKey(box) {
    if (!COLLECT.keyBroken) {
      for (let el = box, depth = 0; el && depth < 2; depth++, el = el.parentElement) {
        for (const a of KEY_ATTRS) {
          const v = el.getAttribute ? el.getAttribute(a) : null;
          if (v) return `${a}=${v}`;
        }
      }
    }
    return `sig=${itemSig(box)}`;
  }
  function resetCollect() {
    COLLECT.items = [];
    COLLECT.index.clear();
    COLLECT.atTop = false;
  }
  function reindex() {
    COLLECT.index.clear();
    COLLECT.items.forEach((it, i) => COLLECT.index.set(it.key, i));
  }
  function harvest() {
    const boxes = getBoxes();
    let added = 0;
    let nextKnown = COLLECT.items.length;
    for (let i = boxes.length - 1; i >= 0; i--) {
      const box = boxes[i];
      const key = boxKey(box);
      const sig = itemSig(box);
      const known = COLLECT.index.get(key);
      if (known !== undefined) {
        if (COLLECT.items[known].sig !== sig) {
          COLLECT.keyBroken = true;
          resetCollect();
          return harvest();
        }
        nextKnown = known;
        continue;
      }
      COLLECT.items.splice(nextKnown, 0, {
        key, sig, mine: isMine(box), sender: getSender(box), text: stripTime(getBoxText(box)), box,
      });
      reindex();
      nextKnown = COLLECT.index.get(key);
      added++;
    }
    return added;
  }
  function findBoxByKey(key) {
    return getBoxes().find((b) => boxKey(b) === key) || null;
  }
  function viewSnapshot() {
    const sc = chatScroller();
    const box = getBoxes()[0];
    if (!sc || !box) return null;
    return { key: boxKey(box), offset: box.getBoundingClientRect().top - sc.getBoundingClientRect().top };
  }
  async function locateItem(item) {
    if (item.box && item.box.isConnected) return true;
    const sc = chatScroller();
    if (!sc) return false;
    harvest();
    let dir = -1;
    for (let step = 0; step < 200; step++) {
      const target = COLLECT.index.get(item.key);
      if (target === undefined) return false;
      const idxs = getBoxes().map((b) => COLLECT.index.get(boxKey(b))).filter((v) => v !== undefined);
      const min = idxs.length ? Math.min.apply(null, idxs) : target;
      const max = idxs.length ? Math.max.apply(null, idxs) : target;
      if (idxs.length) dir = target < min ? -1 : target > max ? 1 : dir;
      const prev = sc.scrollTop;
      sc.scrollTop += dir * sc.clientHeight * 0.5;
      await sleep(200);
      const box = findBoxByKey(item.key);
      if (box) {
        item.box = box;
        return true;
      }
      if (sc.scrollTop === prev) {
        if (dir === -1 && target > max) dir = 1;
        else if (dir === 1 && target < min) dir = -1;
        else return false;
      }
    }
    return false;
  }
  async function restoreView(view) {
    if (!view) return;
    const sc = chatScroller();
    if (!sc) return;
    let box = findBoxByKey(view.key);
    if (!box) {
      const item = COLLECT.items.find((it) => it.key === view.key);
      if (!item || !(await locateItem(item))) return;
      box = item.box;
    }
    sc.scrollTop += box.getBoundingClientRect().top - sc.getBoundingClientRect().top - view.offset;
    await sleep(220);
  }
  async function collectOlder(maxAdd) {
    const sc = chatScroller();
    if (!sc) return 0;
    COLLECT.loading = true;
    COLLECT.stop = false;
    COLLECT.atTop = false;
    let added = 0;
    let idle = 0;
    const t0 = Date.now();
    while (!COLLECT.stop && added < maxAdd && idle < 3 && Date.now() - t0 < 45000) {
      sc.scrollTop = Math.max(0, sc.scrollTop - sc.clientHeight * 0.5);
      await sleep(sc.scrollTop <= 0 ? 900 : 260);      // 到顶后会请求更早的历史，留足时间
      const got = harvest();
      added += got;
      idle = got > 0 ? 0 : idle + 1;
      setCount(added);
      if (sc.scrollTop <= 0 && idle >= 2) {
        COLLECT.atTop = true;
        break;
      }
    }
    COLLECT.loading = false;
    return added;
  }

  /* ---------------- 官方引用：替你点页面自己的"引用" ----------------
   * 入口可能是悬停后出现的操作条，也可能是右键菜单，两种都试。
   * 判定成功的依据是"输入区出现了引用预览"，不是"点到了某个元素"，
   * 所以即使入口文案变了，只要预览出现就算成功；点不到时把候选文案留给诊断。 */
  const OUR_UI = '#dqr-panel, #dqr-hover-btn, #dqr-jump-btn, #dqr-launcher';
  function inOurUi(el) {
    return !!(el && el.closest && el.closest(OUR_UI));
  }
  function actionText(el) {
    const t = clean(el.innerText || el.textContent);
    if (t) return t;
    return clean(el.getAttribute('title') || el.getAttribute('aria-label') || '');
  }
  // 输入区的引用预览：类名带 quote / ref / reply 的元素（排除消息行和我们自己的界面）
  function quotePreviewSnapshot() {
    const hints = Array.from(document.querySelectorAll('[class*="quote" i], [class*="Quote"], [class*="ref" i], [class*="reply" i]'))
      .filter((n) => !inOurUi(n) && !boxOf(n));
    return {
      count: hints.length,
      classes: Array.from(new Set(hints.map(classOf))).slice(0, 30),
    };
  }
  function inputArea() {
    let el = findEditor();
    for (let i = 0; i < 5 && el && el.parentElement; i++) el = el.parentElement;
    return el;
  }
  function quoteEntered(before, box) {
    const after = quotePreviewSnapshot();
    if (after.count > before.count) return true;
    const probe = clean(getBoxText(box)).replace(/\s+/g, '').slice(0, 8);
    const area = inputArea();
    if (probe && area && (area.innerText || '').replace(/\s+/g, '').includes(probe)) return true;
    return false;
  }
  function hoverRow(box) {
    const target = q(P.content, box) || box;
    const r = target.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    ['mouseenter', 'mouseover', 'mousemove'].forEach((type) => {
      try { target.dispatchEvent(new MouseEvent(type, opts)); } catch (e) { /* 忽略 */ }
    });
  }
  function openContextMenu(box) {
    const target = q(P.content, box) || box;
    const r = target.getBoundingClientRect();
    const opts = {
      bubbles: true, cancelable: true, view: window,
      button: 2, buttons: 2,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
    };
    target.dispatchEvent(new MouseEvent('mousedown', opts));
    target.dispatchEvent(new MouseEvent('contextmenu', opts));
    target.dispatchEvent(new MouseEvent('mouseup', opts));
  }
  function closeMenu() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 1, clientY: 1 }));
  }
  function clickEl(el) {
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    ['mousedown', 'mouseup', 'click'].forEach((type) => {
      try { el.dispatchEvent(new MouseEvent(type, opts)); } catch (e) { /* 忽略 */ }
    });
    try { el.click(); } catch (e) { /* 忽略 */ }
  }
  // 触发前先记下页面上已有的同名按钮，之后只认新出现的，避免点到页面上常驻的"回复"按钮
  function snapshotActions() {
    return new Set(Array.from(document.querySelectorAll('div, span, li, button, a'))
      .filter((el) => !inOurUi(el) && isVisible(el) && P.quoteWords.indexOf(actionText(el)) !== -1));
  }
  function findQuoteAction(root, skip) {
    let best = null;
    let bestArea = Infinity;
    Array.from((root || document).querySelectorAll('div, span, li, button, a')).forEach((el) => {
      if (inOurUi(el)) return;
      if (skip && skip.has(el)) return;
      if (P.quoteWords.indexOf(actionText(el)) === -1) return;
      if (!isVisible(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width > 320 || r.height > 80) return;
      const area = r.width * r.height;
      if (area < bestArea) { best = el; bestArea = area; }
    });
    return best;
  }
  async function waitForQuoteAction(skip, timeout) {
    const end = Date.now() + (timeout || 1500);
    while (Date.now() < end) {
      const el = findQuoteAction(document, skip);
      if (el) return el;
      await sleep(60);
    }
    return null;
  }
  // 诊断用：页面上短文案的可见元素（菜单项一般都在里面）
  function listActionTexts() {
    const out = new Set();
    Array.from(document.querySelectorAll('div, span, li, button, a')).forEach((el) => {
      if (inOurUi(el)) return;
      if (closestIn(el, P.msgSelectors)) return;
      const t = clean(el.innerText || el.textContent);
      if (!t || t.length > 8) return;
      if (!isVisible(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width > 260 || r.height > 60) return;
      out.add(t);
    });
    return Array.from(out).slice(0, 40);
  }
  async function quoteNative(box) {
    const before = quotePreviewSnapshot();
    const skip = snapshotActions();
    // 1) 悬停后出现的操作条
    hoverRow(box);
    await sleep(200);
    let item = findQuoteAction(box, skip) || findQuoteAction(document, skip);
    if (item) {
      clickEl(item);
      await sleep(300);
      if (quoteEntered(before, box)) return { ok: true, how: 'hover' };
      skip.add(item);
    }
    // 2) 右键菜单
    openContextMenu(box);
    const menuItem = await waitForQuoteAction(skip, 1500);
    const texts = listActionTexts();
    if (!menuItem) {
      closeMenu();
      return { ok: false, reason: 'menu', texts };
    }
    clickEl(menuItem);
    await sleep(320);
    const ok = quoteEntered(before, box);
    if (!ok) closeMenu();
    return ok ? { ok: true, how: 'menu' } : { ok: false, reason: 'no-preview', texts };
  }

  /* ---------------- 引用与发送 ---------------- */
  function quoteLine(info) {
    const raw = info.text || '[非文本消息]';
    const cut = raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
    return `「引用 ${info.sender}：${cut}」`;
  }
  // 引用内容之后空一行，回复另起一段
  const quoteWithBreak = (info) => `${quoteLine(info)}\n\n`;
  function editorValue(editor) {
    if (!editor) return '';
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') return editor.value || '';
    return editor.innerText || editor.textContent || '';
  }
  function writeText(text) {
    const editor = findEditor();
    if (!editor) return false;
    focusNoScroll(editor);
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      // 小红书输入框是 Vue 受控组件：必须走原型 setter，再补一串事件让 Vue 感知变化
      const proto = editor.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(editor, text);
      else editor.value = text;
      editor.dispatchEvent(new Event('focus', { bubbles: true }));
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      editor.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
      return true;
    }
    // contenteditable：直接写 innerText 再派发 input 事件
    editor.innerText = text;
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    return true;
  }
  function placeCaretEnd(editor) {
    try {
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        const len = (editor.value || '').length;
        editor.setSelectionRange(len, len);
        return;
      }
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
    const cur = clean(editorValue(editor));
    const text = cur ? `${cur}\n${quoteWithBreak(info)}` : quoteWithBreak(info);
    if (!writeText(text)) return { ok: false, reason: 'editor' };
    focusNoScroll(editor);
    placeCaretEnd(editor);
    return { ok: true };
  }
  function pressEnter(editor) {
    const params = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, charCode: 0, bubbles: true, cancelable: true };
    ['keydown', 'keypress', 'keyup'].forEach((type) => {
      try { editor.dispatchEvent(new KeyboardEvent(type, params)); } catch (e) { /* 忽略 */ }
    });
  }
  async function sendMessage() {
    const editor = findEditor();
    const btn = findSendBtn();
    if (btn) {
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      return 'button';
    }
    if (editor) {
      // 没有可用按钮（或按钮还是禁用）时退回 Enter 发送
      pressEnter(editor);
      return 'enter';
    }
    return null;
  }
  // 发送确认：优先看自己发的消息有没有变多，其次看输入框有没有被清空
  async function waitForSend(before, timeout) {
    const end = Date.now() + (timeout || 4000);
    while (Date.now() < end) {
      if (ownBoxes().length > before) return 'sent';
      const editor = findEditor();
      if (editor && !clean(editorValue(editor))) return 'cleared';
      await sleep(150);
    }
    return 'none';
  }

  /* ---------------- 原地：发送后不跳到底部 ----------------
   * 三层保护：
   *  1) 页面主环境里的滚动守卫（由 background.js 注入），拦截 scrollIntoView / scrollTo / scroll
   *  2) 每帧 + 每 50 毫秒，把所有滚动容器拉回记录的 scrollTop
   *  3) 锚点校正：内容整体位移时，按被引用消息的屏幕位置补偿
   *     （小红书私信通用 vue-recycle-scroller，行是用 transform 定位的，restoreInner 负责把 transform 还原）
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
    anchorKey: '',        // 锚点消息的 key：虚拟列表重绘换掉节点时靠它找回同一条消息
    anchorTop: 0,
    inner: null,
    raf: 0,
    timer: 0,
    listeners: [],
    log: [],
    lastStart: null,      // 最近一次 pinStart 的判定依据（诊断用）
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
    // 有 .xhs-im-msg-list 就以它为准
    const list = PIN.scrollers.find((s) => s.el.isConnected && s.el.matches && s.el.matches(P.listScroller));
    if (list) return list;
    let best = null;
    PIN.scrollers.forEach((s) => {
      if (!s.el.isConnected) return;
      const range = s.el.scrollHeight - s.el.clientHeight;
      if (!best || range > best.range) best = { s, range };
    });
    return best ? best.s : null;
  }

  // 列表被页面重建（节点被替换）时，把锁定的容器重新挂到新节点上
  function pinRefreshScrollers() {
    let changed = false;
    scrollerCandidates().forEach((c) => {
      let s = PIN.scrollers.find((x) => x.el === c.el);
      if (!s) {
        s = PIN.scrollers.find((x) => !x.el.isConnected && x.cls === c.cls);
        if (s) { s.el = c.el; s.top = c.top; changed = true; }
        else { PIN.scrollers.push({ el: c.el, cls: c.cls, top: c.top }); changed = true; }
      }
      c.el.setAttribute('data-dqr-pin-scroller', '1');
      c.el.classList.add('dqr-no-smooth');
    });
    if (changed) pinLog('scroller-refresh', { scrollers: PIN.scrollers.map((x) => `${x.cls}@${Math.round(x.top)}`) });
    return changed;
  }

  function pinTick() {
    if (!PIN.active) return;
    let jumped = false;
    // 少见的：列表节点被整块替换，重新挂一下，别让锁定落空
    if (PIN.scrollers.some((s) => !s.el.isConnected)) pinRefreshScrollers();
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
    let a = PIN.anchor;
    if (!a || !a.isConnected) {
      // 虚拟列表重绘会换掉行节点：按消息 id 找回同一条消息继续当锚点
      a = PIN.anchorKey ? (getBoxes().find((b) => boxKey(b) === PIN.anchorKey) || null) : null;
      if (a) {
        PIN.anchor = a;
        PIN.anchorTop = a.getBoundingClientRect().top;
        PIN.inner = innerStyleOf(a);
        pinLog('anchor-relink', {});
      } else {
        if (PIN.anchor) pinLog('anchor-gone', {});
        PIN.anchor = null;
        PIN.inner = null;
        return;
      }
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
    pinStop('restart');
    const cands = scrollerCandidates();
    const away = cands.some((c) => c.range - c.top > CFG.bottomThreshold);
    PIN.lastStart = {
      at: Date.now(), away,
      cands: cands.map((c) => `${c.cls}@${Math.round(c.top)}/${Math.round(c.range)}`),
    };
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
    PIN.anchorKey = PIN.anchor ? boxKey(PIN.anchor) : '';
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
  // 点「引用」：先替你触发官方引用；只有勾了"改用文本引用"且官方入口没找到时才退回文本引用
  async function doQuote(box) {
    pinStart(box);
    const res = await quoteNative(box);
    state.diag.tests.push({
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      ok: res.ok,
      how: res.how || '',
      reason: res.reason || '',
      texts: res.texts || [],
      preview: quotePreviewSnapshot(),
      held: PIN.active,
    });
    if (state.diag.tests.length > 10) state.diag.tests.shift();
    if (res.ok) {
      const editor = findEditor();
      if (editor) {
        focusNoScroll(editor);
        placeCaretEnd(editor);
      }
      log('已进入官方引用回复，直接输入即可');
      return res;
    }
    if (!CFG.textQuoteFallback) {
      const hint = (res.texts || []).slice(0, 8).join(' / ') || '空';
      log(`没找到官方"引用"入口（页面上的候选文案：${hint}）。可点"复制诊断"发我，或在面板勾选"改用文本引用"`);
      return res;
    }
    const fb = insertQuote({ sender: getSender(box), text: stripTime(getBoxText(box)) });
    log(fb.ok ? '没找到官方引用，已改用文本引用（引用内容写进了正文）' : '没有找到输入框');
    return fb;
  }

  /* ---------------- 界面 ---------------- */
  function createHoverButton() {
    const btn = document.createElement('button');
    btn.id = 'dqr-hover-btn';
    btn.type = 'button';
    btn.className = 'dqr-xhs';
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
    btn.className = 'dqr-xhs';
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
    btn.className = 'dqr-xhs';
    btn.innerHTML = ICON.reply + '<span>逐条回复</span>';
    btn.addEventListener('click', togglePanel);
    document.body.appendChild(btn);
    return btn;
  }
  function createPanel() {
    const el = document.createElement('div');
    el.id = 'dqr-panel';
    el.className = 'dqr-xhs';
    el.innerHTML = `
      <div class="dqr-head">
        <div class="dqr-title"><span class="dqr-title-text">逐条引用回复</span><span id="dqr-count" class="dqr-chip"></span></div>
        <button type="button" id="dqr-close" class="dqr-icon-btn" title="关闭" aria-label="关闭">×</button>
      </div>
      <div class="dqr-tools">
        <label class="dqr-check"><input type="checkbox" id="dqr-only-other" checked><span>只列对方消息</span></label>
        <label class="dqr-check"><input type="checkbox" id="dqr-auto-load"><span>自动加载更早</span></label>
        <span class="dqr-gap">间隔 <input type="number" id="dqr-gap-min" min="1" step="1"> – <input type="number" id="dqr-gap-max" min="1" step="1"> 秒</span>
      </div>
      <div class="dqr-tools dqr-tools-second">
        <button type="button" id="dqr-refresh" class="dqr-btn dqr-btn-ghost">刷新</button>
        <button type="button" id="dqr-older" class="dqr-btn dqr-btn-ghost">加载更早</button>
        <button type="button" id="dqr-load-stop" class="dqr-btn dqr-btn-ghost" disabled>停止加载</button>
        <label class="dqr-check" title="官方引用入口找不到时，才把引用内容写进正文"><input type="checkbox" id="dqr-text-quote"><span>找不到官方引用时改用文本引用</span></label>
      </div>
      <div id="dqr-list"></div>
      <div class="dqr-foot">
        <div id="dqr-status">小红书有原生引用：点"引用"会替你触发官方引用，正文只写你自己写的字。</div>
        <div class="dqr-foot-btns">
          <button type="button" id="dqr-test" class="dqr-btn dqr-btn-text">测试引用</button>
          <button type="button" id="dqr-diag" class="dqr-btn dqr-btn-text">复制诊断</button>
          <span class="dqr-spacer"></span>
          <button type="button" id="dqr-stop" class="dqr-btn dqr-btn-danger" disabled>停止</button>
          <button type="button" id="dqr-send" class="dqr-btn dqr-btn-primary">按顺序发送</button>
        </div>
      </div>
    `;
    document.body.appendChild(el);

    const $ = (id) => el.querySelector(`#${id}`);
    $('dqr-close').addEventListener('click', () => el.classList.remove('dqr-open'));
    $('dqr-only-other').addEventListener('change', renderRows);
    $('dqr-refresh').addEventListener('click', () => { resetCollect(); refreshRows(); });
    $('dqr-send').addEventListener('click', runBatch);
    $('dqr-stop').addEventListener('click', () => { state.stop = true; });
    $('dqr-older').addEventListener('click', () => loadOlder(200));
    $('dqr-load-stop').addEventListener('click', () => { COLLECT.stop = true; });
    $('dqr-test').addEventListener('click', testQuote);
    $('dqr-diag').addEventListener('click', copyDiag);
    $('dqr-auto-load').checked = CFG.autoLoad;
    $('dqr-auto-load').addEventListener('change', () => {
      CFG.autoLoad = $('dqr-auto-load').checked;
      saveConfig();
    });
    $('dqr-text-quote').checked = CFG.textQuoteFallback;
    $('dqr-text-quote').addEventListener('change', () => {
      CFG.textQuoteFallback = $('dqr-text-quote').checked;
      saveConfig();
    });
    $('dqr-gap-min').value = Math.round(CFG.minGapMs / 1000);
    $('dqr-gap-max').value = Math.round(CFG.maxGapMs / 1000);
    const onGap = () => {
      const a = Math.max(1, Number($('dqr-gap-min').value) || 2);
      const b = Math.max(a, Number($('dqr-gap-max').value) || a);
      CFG.minGapMs = a * 1000;
      CFG.maxGapMs = b * 1000;
      $('dqr-gap-min').value = a;
      $('dqr-gap-max').value = b;
      saveConfig();
    };
    $('dqr-gap-min').addEventListener('change', onGap);
    $('dqr-gap-max').addEventListener('change', onGap);
    return el;
  }
  function togglePanel() {
    if (!panel) return;
    const open = panel.classList.toggle('dqr-open');
    if (!open) {
      COLLECT.stop = true;
      return;
    }
    refreshRows();
    const list = document.getElementById('dqr-list');
    if (list) list.scrollTop = list.scrollHeight;
    if (CFG.autoLoad && !COLLECT.atTop) loadOlder(200);
  }

  /* ---------------- 面板列表 ---------------- */
  const STATUS_TEXT = {
    '': '',
    sending: '发送中…',
    sent: '已发送',
    cleared: '已提交（输入框已清空，未确认到新消息）',
    unverified: '已点击发送，但没有确认到新消息',
    'fail:notfound': '这条消息没在页面上找到',
    'fail:quote': '没找到官方"引用"入口，这条没发',
    'fail:long': `回复超过 ${P.maxLen} 字`,
    'fail:editor': '没有找到输入框',
    'fail:send': '没有找到输入框或发送按钮',
  };
  function setRowStatus(row, status) {
    row.status = status;
    if (row.itemEl) row.itemEl.dataset.s = status;
    if (!row.statusEl) return;
    row.statusEl.textContent = STATUS_TEXT[status] || status;
    row.statusEl.dataset.s = status;
  }
  function setCount(extra) {
    const el = document.getElementById('dqr-count');
    if (!el) return;
    let text = `共 ${COLLECT.items.length} 条`;
    if (COLLECT.loading) text += ` · 加载中 +${extra || 0}`;
    else if (COLLECT.atTop) text += ' · 已到最早';
    el.textContent = text;
  }
  async function loadOlder(maxAdd) {
    if (COLLECT.loading || state.sending) return;
    const olderBtn = document.getElementById('dqr-older');
    const loadStop = document.getElementById('dqr-load-stop');
    const view = viewSnapshot();
    const wasPinned = PIN.active;
    const pinnedAnchor = PIN.anchor;
    if (wasPinned) pinStop('collect');
    if (olderBtn) olderBtn.disabled = true;
    if (loadStop) loadStop.disabled = false;
    const added = await collectOlder(maxAdd);
    if (olderBtn) olderBtn.disabled = false;
    if (loadStop) loadStop.disabled = true;
    await restoreView(view);
    if (wasPinned && pinnedAnchor && pinnedAnchor.isConnected) pinStart(pinnedAnchor);
    renderRows();
    log(added ? `新加载了 ${added} 条更早的消息` : (COLLECT.atTop ? '已经是最早的消息了' : '没有加载到更早的消息'));
  }
  function refreshRows() {
    const title = getChatKey();
    if (title !== COLLECT.title) {
      COLLECT.title = title;
      resetCollect();
    }
    harvest();
    renderRows();
  }
  function renderRows() {
    const onlyOther = document.getElementById('dqr-only-other').checked;
    const saved = new Map(state.rows.map((r) => [r.key, { reply: r.reply, status: r.status }]));
    const rows = [];
    COLLECT.items.forEach((it) => {
      if (onlyOther && it.mine) return;
      const prev = saved.get(it.key);
      rows.push({
        key: it.key,
        item: it,
        sender: it.sender,
        text: it.text,
        reply: prev ? prev.reply : '',
        status: prev ? prev.status : '',
        statusEl: null,
        itemEl: null,
      });
    });
    state.rows = rows;
    const list = document.getElementById('dqr-list');
    const keepTop = list.scrollTop;
    list.innerHTML = '';
    if (!rows.length) {
      list.innerHTML = '<div class="dqr-empty">当前会话还没有可引用的消息</div>';
      setCount();
      return;
    }
    rows.forEach((row, i) => {
      const item = document.createElement('div');
      item.className = 'dqr-row';
      row.itemEl = item;
      const head = document.createElement('div');
      head.className = 'dqr-row-head';
      const idx = document.createElement('span');
      idx.className = 'dqr-row-idx';
      idx.textContent = String(i + 1);
      const who = document.createElement('span');
      who.className = 'dqr-row-who';
      who.textContent = row.sender;
      const txt = document.createElement('span');
      txt.className = 'dqr-row-text';
      txt.textContent = row.text || '[非文本消息]';
      head.append(idx, who, txt);
      const ta = document.createElement('textarea');
      ta.className = 'dqr-ta';
      ta.rows = 1;
      ta.placeholder = '对这条消息的回复，留空则跳过';
      ta.value = row.reply;
      const grow = () => {
        ta.style.height = 'auto';
        ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
      };
      ta.addEventListener('input', () => {
        row.reply = ta.value;
        item.classList.toggle('dqr-has-reply', !!ta.value.trim());
        grow();
      });
      const st = document.createElement('div');
      st.className = 'dqr-row-status';
      row.statusEl = st;
      item.append(head, ta, st);
      list.appendChild(item);
      item.classList.toggle('dqr-has-reply', !!row.reply.trim());
      setRowStatus(row, row.status);
      if (row.reply) grow();
    });
    list.scrollTop = keepTop;
    setCount();
  }

  /* 批量逐条发送：与抖音版、B 站版同一套逻辑，同样存在已知 bug，谨慎使用 */
  async function runBatch() {
    if (state.sending || COLLECT.loading) return;
    const rows = state.rows.filter((r) => clean(r.reply));
    if (!rows.length) {
      log('还没有填写任何回复内容');
      return;
    }
    state.sending = true;
    state.stop = false;
    state.autoPinOff = true;      // 批量期间位置由这里统一管理，不响应"官方引用"的自动锁定
    const sendBtn = document.getElementById('dqr-send');
    const stopBtn = document.getElementById('dqr-stop');
    sendBtn.disabled = true;
    stopBtn.disabled = false;
    if (PIN.active) pinStop('batch');
    const view = viewSnapshot();
    const allHere = rows.every((r) => r.item.box && r.item.box.isConnected);
    // 目标都在页面上：全程停在原地；否则要滚动去找消息，结束后回到原位置并锁定
    if (allHere) pinStart(null, { maxMs: 10 * 60 * 1000, sticky: true });
    let sent = 0;

    for (let i = 0; i < rows.length; i++) {
      if (state.stop) break;
      const row = rows[i];
      setRowStatus(row, 'sending');
      const found = await locateItem(row.item);
      if (!found) {
        setRowStatus(row, 'fail:notfound');
        continue;
      }
      const reply = clean(row.reply);
      if (reply.length > P.maxLen) {
        setRowStatus(row, 'fail:long');
        continue;
      }
      // 先替你触发官方引用，正文里只写回复本身
      const quoted = await quoteNative(row.item.box);
      let body = reply;
      if (!quoted.ok) {
        if (!CFG.textQuoteFallback) {
          setRowStatus(row, 'fail:quote');
          log(`第 ${i + 1} 条没找到官方"引用"入口，已跳过（不发送）`);
          continue;
        }
        body = `${quoteWithBreak(row.item)}${reply}`;
      }
      if (!writeText(body)) {
        setRowStatus(row, 'fail:editor');
        continue;
      }
      await sleep(350);
      const before = ownBoxes().length;
      const how = await sendMessage();
      if (!how) {
        setRowStatus(row, 'fail:send');
        continue;
      }
      const result = await waitForSend(before, 4000);
      setRowStatus(row, result === 'sent' ? 'sent' : (result === 'cleared' ? 'cleared' : 'unverified'));
      if (result !== 'none') sent++;
      if (i < rows.length - 1 && !state.stop) await sleep(randInt(CFG.minGapMs, CFG.maxGapMs));
    }

    state.sending = false;
    state.autoPinOff = false;
    sendBtn.disabled = false;
    stopBtn.disabled = true;
    if (allHere) {
      PIN.sticky = false;
      pinTouch();
    } else {
      await restoreView(view);
      const anchor = view ? findBoxByKey(view.key) : null;
      if (anchor) pinStart(anchor);
    }
    log(state.stop ? `已停止，已发送 ${sent} 条` : `完成：确认发送 ${sent} / ${rows.length} 条`);
  }

  /* ---------------- 诊断 ---------------- */
  async function testQuote() {
    const box = getBoxes().find((b) => !isMine(b)) || getBoxes()[0];
    if (!box) {
      log('当前页面没有消息，无法测试');
      return;
    }
    await doQuote(box);
    log('测试：只触发引用，不会自动发送；引用预览可以直接删掉');
  }
  function collectDiag() {
    const boxes = getBoxes();
    const editor = findEditor();
    const btn = findSendBtn();
    return {
      version: '0.8.7',
      platform: 'xhs',
      url: location.href,
      chatTitle: getChatTitle(),
      counts: { messages: boxes.length, mine: boxes.filter(isMine).length },
      found: {
        editor: editor
          ? { tag: editor.tagName, cls: classOf(editor), id: editor.id, placeholder: editor.getAttribute('placeholder') }
          : null,
        sendBtn: btn ? { tag: btn.tagName, cls: classOf(btn), text: clean(btn.textContent).slice(0, 20) } : null,
        scrollers: scrollerCandidates().map((c) => ({ cls: c.cls, overflowY: c.overflowY, range: Math.round(c.range), top: Math.round(c.top) })),
      },
      pin: {
        active: PIN.active,
        log: PIN.log.slice(-40),
        lastStart: PIN.lastStart,
        locked: PIN.scrollers.map((s) => ({ cls: s.cls, top: Math.round(s.top), connected: s.el.isConnected })),
      },
      // 官方引用：每次尝试的记录（怎么触发的、有没有出现引用预览、页面上有哪些候选文案）
      quote: {
        words: P.quoteWords,
        fallbackText: CFG.textQuoteFallback,
        preview: quotePreviewSnapshot(),
        actionsNow: listActionTexts(),
        tests: state.diag.tests.slice(-10),
      },
      collect: { count: COLLECT.items.length, keyBroken: COLLECT.keyBroken, atTop: COLLECT.atTop, sampleKey: COLLECT.items.length ? COLLECT.items[COLLECT.items.length - 1].key : '' },
      sampleMessageClasses: boxes.slice(0, 3).map((b) => classOf(b)),
      sampleDirections: boxes.slice(0, 5).map((b) => (isMine(b) ? 'me' : 'other')),
      // 选择器全部落空时，用它来定位页面实际用的类名
      detect: {
        via: boxCache.via,
        scroller: (() => { const s = findListScroller(findEditor()); return s ? (classOf(s) || s.tagName) : null; })(),
        isImUrl: isImUrl(),
      },
      classHints: Array.from(new Set(
        Array.from(document.querySelectorAll('body *')).slice(0, 4000)
          .map((el) => classOf(el))
          .filter((c) => /msg|message|editor|send|chat|im-|contact|scroller/i.test(c)),
      )).slice(0, 50),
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
      console.log('[私信引用·小红书] 诊断信息\n' + text);
      log('复制失败，诊断信息已输出到控制台');
    }
  }

  /* ---------------- 启动 ---------------- */
  // 小红书主站是内容流页面，只有进入私信界面才挂载，避免在首页/笔记页乱插按钮
  function isImUrl() {
    return /im\.xiaohongshu\.com$/.test(location.host)
      || /^\/im(\/|$)/.test(location.pathname)
      || /^\/(notification|message|chat)(\/|$)/.test(location.pathname)
      || /#\/(im|message|chat)/.test(location.hash);
  }
  function looksLikeChat() {
    const editor = findEditor();
    if (!editor) return false;
    const boxes = getBoxes();
    if (!boxes.length) return false;
    // 类名命中时直接认定；只靠结构兜底时，必须处在私信相关地址，防止在笔记页误判
    return boxCache.via === 'class' || isImUrl();
  }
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

    // 你自己用官方"引用"（右键菜单或悬停操作条）时，同样锁定位置
    let ctxBox = null;
    let ctxAt = 0;
    let downBox = null;
    document.addEventListener('contextmenu', (e) => {
      const box = boxOf(e.target);
      if (box) { ctxBox = box; ctxAt = Date.now(); }
    }, true);
    document.addEventListener('pointerdown', (e) => {
      downBox = boxOf(e.target);
    }, true);
    document.addEventListener('click', (e) => {
      if (!e.isTrusted) return;                 // 脚本自己触发的引用已经单独锁过
      if (state.autoPinOff) return;             // 批量发送期间位置由批量流程统一管理
      const t = e.target;
      if (!t || !t.closest) return;
      const hit = t.closest('div, span, li, button, a');
      if (!hit || inOurUi(hit)) return;
      if (P.quoteWords.indexOf(actionText(hit)) === -1) return;
      const box = ctxBox && ctxBox.isConnected && Date.now() - ctxAt < 5000 ? ctxBox : downBox;
      if (box && box.isConnected) {
        pinStart(box);
        log('检测到官方"引用"，已锁定位置');
      }
    }, true);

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
      // 小红书是单页应用，进入私信界面不会重新加载页面，所以轮询到出现聊天消息和输入框才挂载
      if (looksLikeChat()) {
        clearInterval(timer);
        mount();
      }
    }, 1000);
  }
  boot();
})();
