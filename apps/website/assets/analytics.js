(function () {
  var productionHosts = {
    'healthmd.app': true,
    'www.healthmd.app': true
  };

  if (!productionHosts[window.location.hostname]) {
    return;
  }

  // Shared first-party analytics (github.com/CodyBontecou/isolated-analytics), served by our own Worker at /_i/ on
  // this domain. It applies its own consent rules (opt-in prompt in the EEA, UK and Switzerland; Do Not Track and
  // Global Privacy Control turn it off), so it does not wait for the gate below. Its preferences prompt links to
  // this language's privacy policy.
  var policyLocales = { de: true, es: true, fr: true, it: true, ja: true, ko: true, nl: true, 'pt-br': true, 'zh-hans': true };
  var locale = (window.location.pathname || '/').split('/')[1];
  if (!document.querySelector('script[src="/_i/a.js"]')) {
    var shared = document.createElement('script');
    shared.defer = true;
    shared.src = '/_i/a.js';
    shared.setAttribute('data-privacy-url', (policyLocales[locale] ? '/' + locale : '') + '/privacy-policy.html#website-analytics');
    document.head.appendChild(shared);
  }

  if (window.navigator.globalPrivacyControl === true || window.navigator.doNotTrack === '1' || window.doNotTrack === '1') {
    return;
  }

  function loadCloudflareBeacon() {
    if (document.querySelector('script[src="https://static.cloudflareinsights.com/beacon.min.js"]')) {
      return;
    }

    var script = document.createElement('script');
    script.defer = true;
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    script.setAttribute('data-cf-beacon', '{"token":"090f363070334cddad5c5cc1509b8807"}');
    document.head.appendChild(script);
  }

  fetch('https://img-host.costream.workers.dev/analytics-gate', {
    cache: 'no-store',
    mode: 'cors',
    credentials: 'omit'
  })
    .then(function (response) {
      return response.ok ? response.json() : { track: false };
    })
    .then(function (gate) {
      if (gate && gate.track === true) {
        loadCloudflareBeacon();
        if (!document.querySelector('script[src="/assets/seo-funnel.js"]')) {
          var funnel = document.createElement('script');
          funnel.type = 'module';
          funnel.src = '/assets/seo-funnel.js';
          document.head.appendChild(funnel);
        }
      }
    })
    .catch(function () {
      // Fail closed so excluded IPs are not accidentally tracked.
    });
})();
