(function () {
  function qs(selector, root) {
    return (root || document).querySelector(selector);
  }

  function qsa(selector, root) {
    return Array.from((root || document).querySelectorAll(selector));
  }

  function countCards(selector) {
    return qsa(selector).length;
  }

  function setText(selector, value) {
    const node = qs(selector);
    if (node) node.textContent = value;
  }

  function syncSummary() {
    /* 2026-11-15 老王：页头「平台 N」数量标签与编辑器顶部「当前：XX」chip 均已删除，
       chip 注入逻辑一并移除，这里只同步仍在使用的计数节点（setText 自带空值保护）。 */
    setText('#apiPlatformCount', String(countCards('#providerList .provider-card')));
    setText('#apiAgentCount', String(countCards('#agentList .provider-card') || 1));
  }

  function observeTargets() {
    const targets = [
      qs('#providerList'),
      qs('#agentList'),
    ].filter(Boolean);
    if (!targets.length) return;

    const observer = new MutationObserver(() => window.requestAnimationFrame(syncSummary));
    targets.forEach((target) => observer.observe(target, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    }));
  }

  function enhance() {
    document.body.classList.add('prism-api-page');
    syncSummary();
    observeTargets();
  }

  document.addEventListener('DOMContentLoaded', () => {
    enhance();
    window.setTimeout(syncSummary, 200);
    window.setTimeout(syncSummary, 900);
  }, { once: true });
})();
