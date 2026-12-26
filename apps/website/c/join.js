// Reads the one-time code from the fragment only, checks its shape, and hands it to the app.
// Never sends, stores or logs it.
(function () {
  var pt = /^pt\b/i.test(navigator.language || '');
  if (pt) document.documentElement.lang = 'pt-BR';
  document.querySelectorAll('[data-en]').forEach(function (el) {
    el.textContent = el.getAttribute(pt ? 'data-pt' : 'data-en');
  });
  document.title = document.getElementById('title').textContent;
  var code = decodeURIComponent(location.hash.slice(1));
  var valid = /^[A-Za-z0-9_-]{32,128}$/.test(code);
  document.getElementById(valid ? 'ready' : 'broken').hidden = false;
  if (valid) document.getElementById('open').href = 'healthmd://clinic/join?code=' + code;
})();
