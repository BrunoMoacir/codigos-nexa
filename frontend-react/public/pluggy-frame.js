/*
 * Roda DENTRO do iframe do widget da Pluggy (o srcdoc montado por
 * htmlDoWidget, em src/api/conexoes.ts).
 *
 * Era um <script> inline com o connect token interpolado no código. Um
 * iframe srcdoc herda a Content-Security-Policy da página, e script inline
 * exigiria 'unsafe-inline' no app inteiro — o que desligaria a proteção da
 * CSP contra script injetado. Arquivo estático da própria origem passa por
 * `script-src 'self'`, e a configuração vem num atributo data-, que é dado e
 * não código.
 *
 * Só repassa o resultado ao app; quem registra a conexão é o app, com a
 * sessão atual. Nenhum token da HIVE passa por aqui.
 */
(function () {
  var host = document.getElementById('pluggy-container');
  var avisar = function (msg) {
    window.parent.postMessage(Object.assign({ origem: 'hive-pluggy' }, msg), '*');
  };
  var cfg = {};
  try {
    cfg = JSON.parse((host && host.getAttribute('data-cfg')) || '{}');
  } catch (e) {
    cfg = {};
  }
  if (!host || typeof PluggyConnect === 'undefined' || !cfg.connectToken) {
    avisar({ type: 'pluggy-error', message: 'Não foi possível carregar o widget da Pluggy.' });
    return;
  }
  var pluggy = new PluggyConnect(Object.assign({}, cfg, {
    container: host,
    onSuccess: function (itemData) {
      var item = (itemData && itemData.item) || {};
      avisar({ type: 'pluggy-success', itemId: item.id, connectorName: item.connector && item.connector.name });
    },
    onError: function (error) {
      avisar({ type: 'pluggy-error', code: error && (error.code || error.errorCode), message: error && (error.message || error.description) });
    },
    onClose: function () { avisar({ type: 'pluggy-close' }); },
  }));
  pluggy.init();
})();
