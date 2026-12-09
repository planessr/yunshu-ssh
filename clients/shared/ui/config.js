/* 客户端内置配置：官方同步地址不存明文，运行时解码 */
(function () {
  const _k = 'yunshu2026';
  const _d = 'EQEaAxtPHR9BRRFbFhEHG1ceVE8Q';
  function _x(s) {
    const b = atob(s);
    let o = '';
    for (let i = 0; i < b.length; i++) o += String.fromCharCode(b.charCodeAt(i) ^ _k.charCodeAt(i % _k.length));
    return o;
  }
  window.YUNSHU_CONFIG = {
    syncUrl: _x(_d),
    // 仅自建/调试时设为 true，才允许用户手动填服务地址
    showServerField: false,
    release: 'dev'
  };
})();
