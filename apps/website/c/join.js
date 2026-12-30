// Reads the one-time code from the fragment only, checks its shape, and hands it to the app.
// Never sends, stores or logs it.
(function () {
  var pt = /^pt\b/i.test(navigator.language || '');
  if (pt) document.documentElement.lang = 'pt-BR';
  document.querySelectorAll('[data-en]').forEach(function (el) {
    el.textContent = el.getAttribute(pt ? 'data-pt' : 'data-en');
  });
  document.title = document.getElementById('title').textContent;
  var code = '';
  try { code = decodeURIComponent(location.hash.slice(1)); } catch (e) { code = ''; } // malformed %-escape
  var valid = /^[A-Za-z0-9_-]{32,128}$/.test(code);
  document.getElementById(valid ? 'ready' : 'broken').hidden = false;
  if (!valid) return;
  // This page only shows when the verified https link did not open the app (not installed, or the
  // link was opened inside a browser). Android: an intent pinned to the real package, so no other
  // app that claims the healthmd scheme receives the code; without the app, Chrome opens Google Play.
  // iPhone: a universal link to this same page would not leave the browser, so the custom scheme is
  // the only way in (its remaining risk is named in the daily-connection contract).
  var android = /Android/i.test(navigator.userAgent || '');
  document.getElementById('open').href = android
    ? 'intent://clinic/join?code=' + code + '#Intent;scheme=healthmd;package=com.healthmd.android;end'
    : 'healthmd://clinic/join?code=' + code;
})();
