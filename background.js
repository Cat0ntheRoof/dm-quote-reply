// 点击工具栏图标：通知当前页面开关"逐条回复"面板
chrome.action.onClicked.addListener((tab) => {
  if (!tab || tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: 'dqr-toggle' }, () => {
    // 页面不是抖音聊天页、内容脚本没加载时会报错，这里读取后丢弃，避免控制台告警
    void chrome.runtime.lastError;
  });
});

// 内容脚本加载后，在页面主环境里装一个滚动守卫：
// 位置保持期间，页面自己对消息列表调用 scrollIntoView / scrollTo / scroll 一律无效。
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
