/* 原地引用回复 · 抖音私信 —— 内容脚本。界面样式在 content.css，由浏览器注入 */
(function () {
  'use strict';

  /* ---------------------------------------------------------------
   * 选择器：取自抖音网页版聊天页当前结构
   * 页面改版后如果整体失效，先看"诊断"里输出的类名再更新这里
   * ------------------------------------------------------------- */
  const SEL = {
    msgBox: '.messageMessageBoxcontentBox',        // 单条消息
    msgMine: 'messageMessageBoxisFromMe',          // 我发出的消息
    clickArea: '.MessageBoxContentactiveClickArea', // 右键菜单的触发区域
    menuItem: '.MessageOperatePopBodybuttonItem',   // 右键菜单项
    menuText: '.MessageOperatePopBodydesc',         // 右键菜单项文字
    editor: "[data-slate-editor='true']",           // 输入框
    sendBtn: '.e2e-send-msg-btn',                   // 发送按钮
    refInMsg: '.MessageBoxRefContainerrefTextContainer', // 消息里的引用块
    senderName: '.MessageBoxMessageTitleavatarName',
    chatTitle: '.RightPanelHeadertitle',
  };

  const CFG = {
    hoverQuote: true,        // 悬停消息时显示「引用」胶囊
    keepPosition: true,      // 引用/回复后把视口停在原地，不自动滚到底部
    bottomThreshold: 80,     // 距底部小于这个像素数就不需要保持位置
    holdAfterSendMs: 6000,   // 检测到新消息后继续锁定这么久
    holdMaxMs: 180000,       // 单次锁定最长时长
    reactionEnabled: true,   // 引用时顺便给被引用的消息点一个表情回应
    reactions: ['❤️', '😍', '🙏', '🌹'],   // 只从这几个积极的里面挑
    lastReaction: '',        // 上次用过的，下一次排除它，保证不连续重复
    storeKey: 'dqr-config-v1',
  };

  const state = {
    mounted: false,
    hoverBox: null,
    hoverTimer: 0,
    autoPinOff: false,
    emojiChoices: null,      // 面板里可选的表情清单（从页面获取后更新；默认 = 当前 CFG.reactions）
    diag: { tests: [] },
  };

  let hoverBtn = null;
  let jumpBtn = null;
  let launcher = null;
  let panel = null;

  /* ---------------- 基础工具 ---------------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const logs = [];
  function log(msg) {
    const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${msg}`;
    logs.push(line);
    if (logs.length > 80) logs.shift();
    console.log('[私信引用回复]', msg);
    const el = document.getElementById('dqr-status');
    if (el) el.textContent = msg;
  }

  function loadConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(CFG.storeKey) || '{}');
      if (typeof saved.hoverQuote === 'boolean') CFG.hoverQuote = saved.hoverQuote;
      if (typeof saved.keepPosition === 'boolean') CFG.keepPosition = saved.keepPosition;
      if (typeof saved.reactionEnabled === 'boolean') CFG.reactionEnabled = saved.reactionEnabled;
      if (typeof saved.lastReaction === 'string') CFG.lastReaction = saved.lastReaction;
      if (Array.isArray(saved.reactions)) {
        const picked = saved.reactions.filter((x) => typeof x === 'string' && clean(x)).slice(0, 12);
        if (picked.length) CFG.reactions = picked;
      }
    } catch (e) { /* 忽略 */ }
  }
  function saveConfig() {
    try {
      localStorage.setItem(CFG.storeKey, JSON.stringify({
        hoverQuote: CFG.hoverQuote,
        keepPosition: CFG.keepPosition,
        reactionEnabled: CFG.reactionEnabled,
        reactions: CFG.reactions,
        lastReaction: CFG.lastReaction,
      }));
    } catch (e) { /* 忽略 */ }
  }

  /* ---------------- 页面元素定位 ---------------- */
  const getBoxes = () => Array.from(document.querySelectorAll(SEL.msgBox));
  const isMine = (box) => box.classList.contains(SEL.msgMine);
  const ownBoxes = () => getBoxes().filter(isMine);

  function getBoxText(box) {
    const clone = box.cloneNode(true);
    clone.querySelectorAll(SEL.refInMsg).forEach((n) => n.remove());
    return clean(clone.innerText || clone.textContent);
  }
  function getRefText(box) {
    const ref = box.querySelector(SEL.refInMsg);
    if (!ref) return '';
    const text = clean(ref.innerText || ref.textContent);
    const i = text.indexOf('：');
    return i === -1 ? text : text.slice(i + 1).trim();
  }
  function getSender(box) {
    if (isMine(box)) return '我';
    const name = box.querySelector(SEL.senderName);
    return name ? clean(name.innerText) : '对方';
  }
  function getChatTitle() {
    const el = document.querySelector(SEL.chatTitle);
    return el ? clean(el.innerText) : '';
  }
  const findEditor = () => document.querySelector(SEL.editor);
  function findSendBtn() {
    const btn = document.querySelector(SEL.sendBtn);
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? btn : null;
  }
  function findScrollContainer() {
    const box = document.querySelector(SEL.msgBox);
    let el = box ? box.parentElement : null;
    while (el && el !== document.body) {
      const cs = getComputedStyle(el);
      if (/(auto|scroll|overlay)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 40) return el;
      el = el.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }
  function refPreviewSnapshot() {
    const nodes = Array.from(document.querySelectorAll('[class*="Ref"], [class*="ref"]'))
      .filter((n) => !n.closest(SEL.msgBox) && !/refresh/i.test(String(n.className)));
    const classes = Array.from(new Set(nodes.map((n) => String(n.className))));
    return { count: nodes.length, classes: classes.slice(0, 30) };
  }
  const listMenuTexts = () => Array.from(document.querySelectorAll(SEL.menuItem))
    .map((i) => clean((i.querySelector(SEL.menuText) || i).innerText));

  // 消息标识：优先用消息节点自身/父级的 id 属性，没有就退回内容签名（重渲染后靠它找回同一条消息）
  const KEY_ATTRS = ['data-message-id', 'data-msg-id', 'data-id', 'data-index', 'data-key', 'id'];
  function itemSig(box) {
    const imgs = box.querySelectorAll('img').length;
    const vids = box.querySelectorAll('video').length;
    return `${isMine(box) ? 'me' : 'other'}|${getBoxText(box).slice(0, 80)}|img${imgs}|vid${vids}`;
  }
  function boxKey(box) {
    for (let el = box, depth = 0; el && depth < 2; depth++, el = el.parentElement) {
      for (const a of KEY_ATTRS) {
        const v = el.getAttribute ? el.getAttribute(a) : null;
        if (v) return `${a}=${v}`;
      }
    }
    return `sig=${itemSig(box)}`;
  }

  /* ---------------- 引用：替你点官方的"回复" ---------------- */
  function openContextMenu(box) {
    const target = box.querySelector(SEL.clickArea) || box;
    const r = target.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 2,
      buttons: 2,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2,
    };
    target.dispatchEvent(new MouseEvent('mousedown', opts));
    target.dispatchEvent(new MouseEvent('contextmenu', opts));
    target.dispatchEvent(new MouseEvent('mouseup', opts));
  }
  function findMenuItem(name) {
    const items = document.querySelectorAll(SEL.menuItem);
    for (const item of items) {
      const desc = item.querySelector(SEL.menuText);
      if (desc && clean(desc.innerText) === name) {
        const r = item.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return item;
      }
    }
    return null;
  }
  async function waitForMenuItem(name, timeout) {
    const end = Date.now() + (timeout || 1200);
    while (Date.now() < end) {
      const item = findMenuItem(name);
      if (item) return item;
      await sleep(30);
    }
    return null;
  }
  function closeMenu() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 1, clientY: 1 }));
  }
  async function quoteMessage(box) {
    await openContextMenu(box);
    const item = await waitForMenuItem('回复');
    if (!item) {
      const texts = listMenuTexts();
      closeMenu();
      return { ok: false, reason: 'menu', menuTexts: texts };
    }
    item.click();
    await sleep(200);
    return { ok: true };
  }

  /* ---------------- 表情回应：引用时顺手给原消息点一个 ----------------
   * 抖音右键菜单第二排是表情回应（❤️ 😍 🤗 🙏 🌹 …），点一个就挂到消息上。
   * 我们的做法：引用触发之后，再右键一次这条消息，按选好的 emoji 点对应按钮。
   * 可选范围固定为 CFG.reactions（只用积极的），随机且不与上一次重复。 */
  const EMOJI_MARKS = /[\uFE0E\uFE0F\u200D]/g;
  const normEmoji = (s) => String(s || '').replace(EMOJI_MARKS, '').trim();
  function visibleRect(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? r : null;
  }
  function classOf(el) {
    if (!el) return '';
    if (typeof el.className === 'string') return el.className;
    // SVG 元素的 className 是 SVGAnimatedString
    return String((el.className && el.className.baseVal) || el.getAttribute('class') || '');
  }
  function pickReaction() {
    const last = normEmoji(CFG.lastReaction);
    const pool = CFG.reactions.filter((e) => normEmoji(e) !== last);
    const list = pool.length ? pool : CFG.reactions.slice();
    return list[Math.floor(Math.random() * list.length)];
  }
  // 菜单里文字 / alt / title / aria-label 是这个 emoji 的可点击元素；优先最小的那个
  // 有的实现会在 emoji 后面跟个短标签（如 "😍 喜欢"），所以也接受"以 emoji 开头且后缀很短"
  function findReactionButton(emoji) {
    const want = normEmoji(emoji);
    let best = null;
    let bestArea = Infinity;
    Array.from(document.querySelectorAll('div, span, button, img, li, a')).forEach((el) => {
      if (el.closest('#dqr-panel, #dqr-hover-btn, #dqr-launcher')) return;
      if (el.closest(SEL.msgBox)) return;            // 不要点到消息上已有的回应小标签
      const r = visibleRect(el);
      if (!r || r.width > 96 || r.height > 96) return;
      const cands = [el.innerText, el.textContent, el.getAttribute('alt'), el.getAttribute('title'), el.getAttribute('aria-label')];
      const hit = cands.some((s) => {
        if (!s) return false;
        const n = normEmoji(s).replace(/\s+/g, '');
        if (!n) return false;
        if (n === want) return true;
        return n.startsWith(want) && n.length - want.length <= 3;
      });
      if (!hit) return;
      const area = r.width * r.height;
      if (area < bestArea) { best = el; bestArea = area; }
    });
    return best;
  }
  // 兜底：表情是按图标渲染的（无文字/alt），按"弹层里一排只含图标的小方块"的位置顺序对应
  // 抖音菜单实测顺序：❤️ 😍 🤗 🙏 🌹 …。只在文案匹配完全失败时用。
  const REACTION_ORDER = ['❤️', '😍', '🤗', '🙏', '🌹'];
  // 菜单根：从菜单项往上找，取仍像弹层（宽 ≤380、高 ≤760）的最高祖先，这样和菜单同弹层的表情栏也能扫到
  function menuRoot() {
    const items = Array.from(document.querySelectorAll(SEL.menuItem))
      .filter((n) => n.getBoundingClientRect().width > 0);
    if (!items.length) return null;
    let el = items[0].parentElement;
    let best = el;
    for (let i = 0; i < 5 && el && el !== document.body; i++) {
      const r = el.getBoundingClientRect();
      if (r.width > 380 || r.height > 760) break;
      best = el;
      el = el.parentElement;
    }
    return best;
  }
  // 弹层里"一排只含图标的小方块"（表情回应栏常见渲染：无文字、无 alt 的图标按钮）
  function reactionRowCandidates() {
    const root = menuRoot();
    if (!root) return [];
    const groups = new Map();
    Array.from(root.querySelectorAll('div, span, button, li, img, svg')).forEach((el) => {
      if (el.closest('#dqr-panel, #dqr-hover-btn, #dqr-launcher')) return;
      const r = visibleRect(el);
      if (!r || r.width < 16 || r.width > 72 || r.height < 16 || r.height > 72) return;
      if (Math.abs(r.width - r.height) > 18) return;
      if (clean(el.innerText || el.textContent)) return;   // 只要纯图标（带"回复/删除"文字的操作按钮排除）
      const p = el.parentElement;
      if (!p) return;
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push({ el, r });
    });
    let best = [];
    for (const list of groups.values()) {
      if (list.length < 4 || list.length > 20) continue;
      const sorted = list.slice().sort((a, b) => a.r.left - b.r.left);
      const row = sorted.filter((x) => Math.abs(x.r.top - sorted[0].r.top) < 14);
      if (row.length >= 4 && row.length > best.length) best = row;
    }
    return best;
  }
  function findReactionByOrder(emoji) {
    const idx = REACTION_ORDER.findIndex((e) => normEmoji(e) === normEmoji(emoji));
    if (idx < 0) return null;
    const row = reactionRowCandidates();
    return row[idx] ? row[idx].el : null;
  }
  // 诊断：弹层里所有小图标块长什么样（失败时用来判断表情栏是否真的存在、怎么渲染）
  function rowProbe() {
    const root = menuRoot();
    if (!root) return [];
    const out = new Set();
    Array.from(root.querySelectorAll('div, span, button, li, img, svg')).forEach((el) => {
      const r = visibleRect(el);
      if (!r || r.width < 14 || r.height < 14 || r.width > 72 || r.height > 72) return;
      if (clean(el.innerText || el.textContent)) return;
      const tag = el.tagName.toLowerCase();
      const cls = classOf(el).slice(0, 60);
      const src = tag === 'img' ? String(el.getAttribute('src') || '').split('?')[0].slice(-40) : '';
      out.add(`${tag}.${cls} ${Math.round(r.width)}x${Math.round(r.height)}${src ? ' ' + src : ''}`);
    });
    return Array.from(out).slice(0, 30);
  }
  // 诊断用：画面里像表情回应按钮的小元素都收集一下（菜单打开时能看出页面实际用的是什么标签/emoji）
  function visibleEmojiCandidates() {
    const out = new Set();
    Array.from(document.querySelectorAll('div, span, button, img, li, a')).forEach((el) => {
      if (el.closest('#dqr-panel, #dqr-hover-btn, #dqr-launcher') || el.closest(SEL.msgBox)) return;
      const r = visibleRect(el);
      if (!r || r.width > 96 || r.height > 96) return;
      const t = clean(el.innerText || el.textContent || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('aria-label') || '');
      if (t && t.length <= 4 && /\p{Extended_Pictographic}/u.test(t)) out.add(t);
    });
    return Array.from(out).slice(0, 30);
  }
  // 读页面右键菜单里的表情回应栏：返回菜单实际提供的表情列表
  // 先按"文案 / alt / title / aria-label 能直接读到 emoji"收集；读不到（纯图标渲染）就按那一排图标的位置顺序映射到 REACTION_ORDER
  async function fetchEmojiMenu() {
    const boxes = getBoxes();
    const box = boxes.find((b) => b.isConnected && !isMine(b)) || boxes.find((b) => b.isConnected);
    if (!box) return { ok: false, reason: 'no-message', list: [] };
    closeMenu();
    await sleep(80);
    await openContextMenu(box);
    await sleep(260);
    const root = menuRoot();
    const list = [];
    const push = (e) => {
      const k = normEmoji(e);
      if (!k || list.some((x) => normEmoji(x) === k)) return;
      list.push(e);
    };
    if (root) {
      Array.from(root.querySelectorAll('div, span, button, img, li, a')).forEach((el) => {
        if (el.closest('#dqr-panel, #dqr-hover-btn, #dqr-launcher')) return;
        const r = visibleRect(el);
        if (!r || r.width < 14 || r.height < 14 || r.width > 72 || r.height > 72) return;
        const cands = [el.innerText, el.textContent, el.getAttribute('alt'), el.getAttribute('title'), el.getAttribute('aria-label')];
        for (const c of cands) {
          const t = clean(c || '');
          if (!t || t.length > 4) continue;
          if (/[\u4e00-\u9fa5a-zA-Z]/.test(t)) continue;   // 带中文/字母的是"回复/删除"这类操作项
          if (/\p{Extended_Pictographic}/u.test(t)) { push(t); break; }
        }
      });
    }
    let via = 'text';
    if (!list.length) {
      via = 'order';   // 纯图标渲染：按位置顺序映射
      reactionRowCandidates().forEach((x, i) => { if (REACTION_ORDER[i]) push(REACTION_ORDER[i]); });
    }
    closeMenu();
    return { ok: list.length > 0, reason: list.length ? '' : 'menu', list, via: list.length ? via : 'none' };
  }
  function clickElement(el) {
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    ['mousedown', 'mouseup', 'click'].forEach((type) => {
      try { el.dispatchEvent(new MouseEvent(type, opts)); } catch (e) { /* 忽略 */ }
    });
    try { el.click(); } catch (e) { /* 忽略 */ }
  }
  // 回应标签可能是文字（innerText 含 emoji），也可能是带 alt/title/aria-label 的图标。
  // 统计某个容器里这个 emoji 出现几次；和点击前比较，涨了就算挂上了（消息原文本身带 emoji 也没关系）
  function reactionHits(scope, emoji) {
    const want = normEmoji(emoji);
    if (!want || !scope) return 0;
    let n = 0;
    const text = normEmoji(scope.innerText || scope.textContent || '');
    n += text.split(want).length - 1;
    const attrs = scope.querySelectorAll('[alt], [title], [aria-label]');
    for (let i = 0; i < attrs.length; i++) {
      const v = attrs[i].getAttribute('alt') || attrs[i].getAttribute('title') || attrs[i].getAttribute('aria-label') || '';
      const nv = normEmoji(v).replace(/\s+/g, '');
      if (nv === want || (nv.startsWith(want) && nv.length - want.length <= 3)) n += 1;
    }
    return n;
  }
  // 这条消息附近的容器（往上最多 3 层，不跨到 body）
  function reactionScopeOf(box) {
    let scope = box;
    for (let i = 0; i < 3 && scope.parentElement && scope.parentElement !== document.body; i++) {
      scope = scope.parentElement;
    }
    return scope;
  }
  // 点击前的基线：消息附近 + 整页
  function reactionBaseline(box, emoji) {
    return { near: reactionHits(reactionScopeOf(box), emoji), page: reactionHits(document.body, emoji) };
  }
  function reactionGrown(box, emoji, base) {
    return reactionHits(reactionScopeOf(box), emoji) > base.near
      || reactionHits(document.body, emoji) > base.page;
  }
  // 加完表情回应/引用触发后，消息节点可能被重新渲染：按 key 找回当前还挂在页面上的同一条消息
  function liveBoxOf(box, key) {
    if (box && box.isConnected) return box;
    if (key) {
      const hit = getBoxes().find((b) => boxKey(b) === key);
      if (hit) return hit;
    }
    return null;
  }
  // 菜单弹层的 HTML，诊断用（看页面到底怎么渲染这排表情）
  function menuHtmlSnippet() {
    const root = menuRoot();
    return root ? root.outerHTML.slice(0, 4000) : '';
  }
  // 点完表情回应后立刻放行后续引用，不去阻塞等"确认"：
  // 确认结果在后台慢慢看（回应标签常常是图标/异步渲染，等它只会白等 1 秒多），只回填到诊断记录里
  function verifyReactionLater(box, key, emoji, before, rx) {
    const t0 = Date.now();
    const tick = () => {
      const cur = liveBoxOf(box, key) || box;
      if (cur && cur.isConnected && reactionGrown(cur, emoji, before)) {
        rx.verified = true;
        rx.after = reactionBaseline(cur, emoji);
        return;
      }
      if (Date.now() - t0 > 1600) {
        rx.verified = false;
        rx.after = cur && cur.isConnected ? reactionBaseline(cur, emoji) : null;
        return;
      }
      setTimeout(tick, 130);
    };
    setTimeout(tick, 130);
  }
  async function addReaction(box, key) {
    if (!CFG.reactionEnabled) return { ok: false, reason: 'off' };
    const live = liveBoxOf(box, key);
    if (!live) return { ok: false, reason: 'box' };
    box = live;
    const emoji = pickReaction();
    const before = reactionBaseline(box, emoji);
    closeMenu();                     // 万一还有别的菜单开着，先关掉
    await sleep(20);
    await openContextMenu(box);
    let btn = null;
    const end = Date.now() + 700;
    while (Date.now() < end) {
      btn = findReactionButton(emoji);
      if (btn) break;
      await sleep(30);
    }
    let row = [];
    if (!btn) {
      // 表情是图标（无文字 / 无 alt）渲染时，按弹层里那排小方块的位置顺序兜底
      row = reactionRowCandidates();
      const idx = REACTION_ORDER.findIndex((e) => normEmoji(e) === normEmoji(emoji));
      if (row[idx]) btn = row[idx].el;
    }
    if (!btn) {
      const texts = listMenuTexts();
      const emojis = visibleEmojiCandidates();
      const probe = rowProbe();
      const html = menuHtmlSnippet();
      const looksEmpty = !row.length && !emojis.length;
      closeMenu();
      return {
        ok: false,
        reason: looksEmpty ? 'no-reaction' : 'menu',
        emoji, menuTexts: texts, emojis, rowCount: row.length, probe, menuHtml: html,
      };
    }
    clickElement(btn);
    // 只要点过就记下这次用的 emoji：即使没确认到标签，也保证下一次不重复
    CFG.lastReaction = emoji;
    saveConfig();
    const rx = { ok: true, reason: '', emoji, before, verified: null, after: null };
    await sleep(90);                 // 给页面一点时间处理这次点击（此时不要挡着后续操作太久）
    const stillOpen = Array.from(document.querySelectorAll(SEL.menuItem))
      .some((n) => n.getBoundingClientRect().width > 0);
    if (stillOpen) closeMenu();      // 菜单还开着就收掉，后续引用要干净状态
    verifyReactionLater(box, key, emoji, before, rx);
    return rx;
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

  function scrollerCandidates() {
    const box = document.querySelector(SEL.msgBox);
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

  // 最可能需要拉回的滚动容器（范围最大的那个），"回到最新"按钮定位用
  function chatScroller() {
    const cands = scrollerCandidates();
    if (!cands.length) return null;
    return cands.reduce((a, b) => (b.range > a.range ? b : a)).el;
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
    PIN.anchor = box && box.isConnected ? box : document.querySelector(SEL.msgBox);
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
    const area = box.querySelector(SEL.clickArea);
    const r = area && area.getBoundingClientRect().width < row.width * 0.7 ? area.getBoundingClientRect() : row;
    const w = hoverBtn.offsetWidth || 64;
    const mine = isMine(box);
    let left = mine ? r.left - w - 6 : r.right + 6;
    if (left < 4) left = r.right - w - 6;
    if (left + w > window.innerWidth - 4) left = r.left + 6;
    const top = Math.max(4, r.top + (r.height - 28) / 2);
    hoverBtn.style.left = `${left}px`;
    hoverBtn.style.top = `${top}px`;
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
    const box = e.target.closest ? e.target.closest(SEL.msgBox) : null;
    if (box) {
      state.hoverBox = box;
      clearTimeout(state.hoverTimer);
      positionHoverButton(box);
      if (!PIN.active) {
        const sc = findScrollContainer();
        if (sc) sc.classList.add('dqr-no-smooth');
      }
    }
  }
  function onMouseOut(e) {
    if (!state.hoverBox) return;
    const to = e.relatedTarget;
    if (to && (to === hoverBtn || state.hoverBox.contains(to))) return;
    scheduleHideHover();
  }
  async function doQuote(box, opts) {
    const o = opts || {};
    const before = refPreviewSnapshot();
    pinStart(box);
    const key = boxKey(box);
    // 先点表情回应（此时还是普通消息的右键菜单），再触发引用：
    // 引用进入"回复中"状态后菜单内容可能变化、消息节点也可能重渲染，放在后面容易点不到
    let rx = null;
    if (o.reaction !== false) {
      rx = await addReaction(box, key);
    }
    const live = liveBoxOf(box, key) || box;
    const res = await quoteMessage(live);
    const after = refPreviewSnapshot();
    const record = {
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      ok: res.ok,
      menuTexts: res.menuTexts || listMenuTexts(),
      refBefore: before.count,
      refAfter: after.count,
      refClasses: after.classes,
      held: PIN.active,
      reaction: rx,
    };
    state.diag.tests.push(record);
    if (state.diag.tests.length > 10) state.diag.tests.shift();
    if (!res.ok) {
      log(`未找到"回复"菜单项，菜单内容：${record.menuTexts.join(' / ') || '空'}`);
      return res;
    }
    const editor = findEditor();
    if (editor) editor.focus();
    const base = after.count > before.count ? '已进入引用回复，可以直接输入' : '已点击"回复"，但没检测到引用预览，请看诊断';
    let extra = '';
    if (rx && rx.reason !== 'off') {
      if (rx.ok) extra = `，已给原消息点了 ${rx.emoji}`;
      else if (rx.reason === 'no-reaction') extra = '，这个右键菜单里没有表情回应（群聊或该类消息可能不支持）';
      else if (rx.reason === 'unverified') extra = `，已点 ${rx.emoji}（未确认到回应标签）`;
      else extra = `，表情回应没加上（${rx.reason}）`;
    }
    log(base + extra);
    return res;
  }

  /* ---------------- 界面（样式见 content.css） ---------------- */
  const ICON = {
    reply: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v5"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>',
  };
  function createHoverButton() {
    const btn = document.createElement('button');
    btn.id = 'dqr-hover-btn';
    btn.type = 'button';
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
    btn.innerHTML = ICON.down + '<span>回到最新</span>';
    btn.addEventListener('click', jumpToLatest);
    document.body.appendChild(btn);
    return btn;
  }

  // "回到最新"放在消息列表底部的正中间，而不是整个页面的右下角
  function positionJumpButton() {
    if (!jumpBtn) return;
    const sc = PIN.scrollers.length ? PIN.scrollers[0].el : chatScroller();
    if (!sc || sc === document.scrollingElement || sc === document.documentElement) return;
    const r = sc.getBoundingClientRect();
    jumpBtn.style.left = Math.round(r.left + r.width / 2) + 'px';
    jumpBtn.style.top = Math.round(r.bottom - 56) + 'px';
  }

  function togglePanel() {
    if (!panel) return;
    panel.classList.toggle('dqr-open');
  }

  function createLauncher() {
    const btn = document.createElement('button');
    btn.id = 'dqr-launcher';
    btn.type = 'button';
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
    el.innerHTML = `
      <div class="dqr-head">
        <div class="dqr-title"><span class="dqr-title-text">私信引用回复助手</span><span class="dqr-chip">抖音</span></div>
        <button type="button" id="dqr-close" class="dqr-icon-btn" title="关闭" aria-label="关闭">×</button>
      </div>
      <div class="dqr-sec">
        <div class="dqr-sec-title">功能开关</div>
        ${featHtml('dqr-sw-hover', '悬停显示「引用」按钮', '鼠标停在消息上时，右侧出现「引用」胶囊')}
        ${featHtml('dqr-sw-pin', '引用后停在原地', '发送后不自动滚到底部，可点「回到最新」返回')}
        ${featHtml('dqr-sw-reaction', '引用时自动加表情回应', '从下面勾选的表情里随机挑一个，不与上一次重复')}
        <div class="dqr-emoji">
          <div class="dqr-emoji-head">
            <span class="dqr-emoji-label">可选表情（点选 / 取消）</span>
            <button type="button" class="dqr-emoji-fetch" id="dqr-emoji-fetch">获取页面表情列表</button>
          </div>
          <div class="dqr-emoji-chips" id="dqr-emoji-chips"></div>
          <div class="dqr-emoji-hint" id="dqr-emoji-hint"></div>
        </div>
      </div>
      <div class="dqr-sec">
        <div class="dqr-sec-title">直达私信</div>
        <div class="dqr-links">${linksHtml()}</div>
      </div>
      <div class="dqr-foot">
        <div id="dqr-status">点消息旁的「引用」即可开始；上面的开关即时生效</div>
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
    bindSwitch('dqr-sw-reaction', 'reactionEnabled', '引用时自动加表情回应');

    // ---- 表情列表自定义（仅抖音）：从页面菜单获取列表，再勾选要用的 ----
    const chipsEl = $('dqr-emoji-chips');
    const hintEl = $('dqr-emoji-hint');
    const setHint = (t) => { if (hintEl) hintEl.textContent = t || ''; };
    const inPool = (e) => CFG.reactions.some((x) => normEmoji(x) === normEmoji(e));
    const renderEmojiChips = () => {
      if (!chipsEl) return;
      chipsEl.innerHTML = '';
      const choices = state.emojiChoices && state.emojiChoices.length ? state.emojiChoices : CFG.reactions;
      const all = choices.slice();
      CFG.reactions.forEach((e) => {
        if (!all.some((x) => normEmoji(x) === normEmoji(e))) all.push(e);
      });
      all.forEach((e) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'dqr-emoji-chip' + (inPool(e) ? ' on' : '');
        b.textContent = e;
        b.title = inPool(e) ? '已选，点击取消' : '点击加入';
        b.addEventListener('click', () => {
          setHint('');
          const k = normEmoji(e);
          if (inPool(e)) {
            if (CFG.reactions.length <= 1) { setHint('至少保留一个表情'); return; }
            CFG.reactions = CFG.reactions.filter((x) => normEmoji(x) !== k);
          } else {
            CFG.reactions = CFG.reactions.concat([e]);
          }
          saveConfig();
          renderEmojiChips();
          log(`表情回应可选：${CFG.reactions.join(' ')}`);
        });
        chipsEl.appendChild(b);
      });
    };
    renderEmojiChips();
    const fetchBtn = $('dqr-emoji-fetch');
    if (fetchBtn) {
      fetchBtn.addEventListener('click', async () => {
        setHint('正在读取页面右键菜单里的表情…');
        fetchBtn.disabled = true;
        const res = await fetchEmojiMenu();
        fetchBtn.disabled = false;
        if (res && res.ok) {
          state.emojiChoices = res.list.slice();
          renderEmojiChips();
          setHint(`已获取 ${res.list.length} 个表情（${res.via === 'order' ? '按页面图标顺序识别' : '从页面文案识别'}），点选要用的`);
        } else {
          setHint(res && res.reason === 'no-message'
            ? '当前页面没有消息，先打开一个会话再试'
            : '没在右键菜单里找到表情回应栏（群聊可能没有）');
        }
      });
    }
    return el;
  }

  /* ---------------- 诊断 ---------------- */
  async function testQuote() {
    const box = getBoxes().find((b) => !isMine(b)) || getBoxes()[0];
    if (!box) {
      log('当前页面没有消息，无法测试');
      return;
    }
    const before = refPreviewSnapshot();
    const res = await quoteMessage(box);
    const after = refPreviewSnapshot();
    state.diag.tests.push({
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      ok: res.ok,
      menuTexts: res.menuTexts || listMenuTexts(),
      refBefore: before.count,
      refAfter: after.count,
      refClasses: after.classes,
    });
    log(res.ok
      ? `测试：已点击"回复"，引用预览 ${before.count} → ${after.count}`
      : `测试：没有找到"回复"菜单项，菜单内容：${(res.menuTexts || []).join(' / ') || '空'}`);
  }
  function collectDiag() {
    const boxes = getBoxes();
    const sc = findScrollContainer();
    return {
      version: '0.9.2',
      url: location.href,
      chatTitle: getChatTitle(),
      counts: {
        messages: boxes.length,
        mine: boxes.filter(isMine).length,
        withQuote: boxes.filter((b) => b.querySelector(SEL.refInMsg)).length,
      },
      found: {
        editor: !!findEditor(),
        sendBtn: !!findSendBtn(),
        scrollContainer: sc ? String(sc.className || sc.tagName) : null,
      },
      scrollers: scrollerCandidates().map((c) => ({ cls: c.cls, overflowY: c.overflowY, range: Math.round(c.range), top: Math.round(c.top) })),
      pin: { active: PIN.active, log: PIN.log.slice(-40) },
      menuTexts: listMenuTexts(),
      refPreview: refPreviewSnapshot(),
      // 表情回应：开关、候选、上一次用的（用来确认不连续），以及当前画面里能点到的 emoji 候选
      reaction: {
        enabled: CFG.reactionEnabled,
        pool: CFG.reactions,
        last: CFG.lastReaction,
        visibleCandidates: visibleEmojiCandidates(),
      },
      tests: state.diag.tests,
      sampleMessageClasses: boxes.slice(0, 3).map((b) => String(b.className)),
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
      console.log('[原地引用] 诊断信息\n' + text);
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
    // 官方"回复"（右键菜单）同样锁定位置
    let ctxBox = null;
    let ctxAt = 0;
    let downBox = null;
    let downRef = 0;
    document.addEventListener('contextmenu', (e) => {
      const box = e.target.closest ? e.target.closest(SEL.msgBox) : null;
      if (box) { ctxBox = box; ctxAt = Date.now(); }
    }, true);
    document.addEventListener('pointerdown', (e) => {
      downBox = e.target.closest ? e.target.closest(SEL.msgBox) : null;
      downRef = refPreviewSnapshot().count;
    }, true);
    document.addEventListener('click', (e) => {
      if (!e.isTrusted) return;                 // 脚本自己点的"回复"已经单独锁过
      if (state.autoPinOff) return;
      const item = e.target.closest ? e.target.closest(SEL.menuItem) : null;
      const desc = item ? item.querySelector(SEL.menuText) : null;
      if (desc && clean(desc.innerText) === '回复' && ctxBox && ctxBox.isConnected && Date.now() - ctxAt < 5000) {
        if (pinStart(ctxBox)) log('检测到官方"回复"，已锁定位置');
        return;
      }
      // 其他入口（悬停操作条等）：点击后出现引用预览就锁定
      const box = downBox;
      const before = downRef;
      setTimeout(() => {
        if (state.autoPinOff || !box || !box.isConnected) return;
        if (refPreviewSnapshot().count > before) {
          if (pinStart(box)) log('已进入引用回复，已锁定位置');
        }
      }, 80);
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target && e.target.closest && e.target.closest(SEL.editor)) pinTouch(8000);
    }, true);
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'dqr-init' }, () => { void chrome.runtime.lastError; });
    }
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
      // 抖音站内跳转不触发页面重新加载，所以脚本注入所有抖音页面，
      // 等到出现聊天消息（或进入 /chat 页）才挂载界面
      const onChatPage = location.pathname.indexOf('/chat') === 0;
      if (document.querySelector(SEL.msgBox) || (onChatPage && document.querySelector(SEL.editor))) {
        clearInterval(timer);
        mount();
      }
    }, 1000);
  }
  boot();
})();
