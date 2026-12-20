// 点击工具栏图标：通知当前页面开关"逐条回复"面板
chrome.action.onClicked.addListener((tab) => {
  if (!tab || tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: 'dqr-toggle' }, () => {
    // 页面不是抖音聊天页、内容脚本没加载时会报错，这里读取后丢弃，避免控制台告警
    void chrome.runtime.lastError;
  });
});

// 内容脚本加载后，在页面主环境里装一个滚动守卫：
// 位置保持期间，页面自己对消息列表的任何滚动动作一律无效：
//   scrollIntoView / scrollTo / scroll / scrollBy、直接写 scrollTop / scrollLeft
// 开关由内容脚本通过 DOM 属性控制（内容脚本与页面脚本隔离，但 DOM 是共享的）：
//   <html data-dqr-pin="1">          位置保持开启
//   [data-dqr-pin-scroller]          被锁定的滚动容器
function installScrollGuard() {
  if (window.__dqrScrollGuard) return;
  window.__dqrScrollGuard = true;
  var held = function () {
    return document.documentElement.getAttribute('data-dqr-pin') === '1';
  };
  var inPinned = function (el) {
    return !!(el && el.closest && el.closest('[data-dqr-pin-scroller]'));
  };
  ['scrollIntoView', 'scrollTo', 'scroll', 'scrollBy'].forEach(function (name) {
    var orig = Element.prototype[name];
    if (typeof orig !== 'function') return;
    Element.prototype[name] = function () {
      if (held() && inPinned(this)) return;
      return orig.apply(this, arguments);
    };
  });
  // 页面最常见的写法是 el.scrollTop = el.scrollHeight（含平滑滚动），这里连 setter 一起拦
  // 注意：只影响页面主环境，内容脚本在隔离环境里照常能设 scrollTop 拉回位置
  try {
    var stDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    if (stDesc && stDesc.get && stDesc.set) {
      Object.defineProperty(Element.prototype, 'scrollTop', {
        configurable: true,
        enumerable: stDesc.enumerable,
        get: function () { return stDesc.get.call(this); },
        set: function (v) {
          if (held() && inPinned(this)) return;
          stDesc.set.call(this, v);
        },
      });
    }
  } catch (e) { /* 忽略 */ }
  // 页面级滚动（window.scrollTo 等），只有当页面本身是被锁容器时才拦
  var pagePinned = function () {
    var se = document.scrollingElement;
    return !!(se && se.hasAttribute && se.hasAttribute('data-dqr-pin-scroller'));
  };
  ['scrollTo', 'scrollBy', 'scroll'].forEach(function (name) {
    var orig = window[name];
    if (typeof orig !== 'function') return;
    try {
      window[name] = function () {
        if (held() && pagePinned()) return;
        return orig.apply(window, arguments);
      };
    } catch (e) { /* 忽略 */ }
  });
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.type !== 'dqr-init' || !sender.tab || sender.tab.id == null) return;
  chrome.scripting.executeScript({
    target: { tabId: sender.tab.id, frameIds: [sender.frameId] },
    world: 'MAIN',
    func: installScrollGuard,
  }).catch(() => {
    // 注入失败不影响功能，内容脚本自己每帧把滚动位置拉回去
  });
});
