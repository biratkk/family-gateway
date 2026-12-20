(function () {
  var storageKey = 'family-gateway-theme';
  var themeColors = { light: '#f0e9de', dark: '#03050d' };
  var preference = 'system';

  try {
    var stored = window.localStorage.getItem(storageKey);
    if (stored === 'light' || stored === 'dark' || stored === 'system') {
      preference = stored;
    }
  } catch (error) {
    preference = 'system';
  }

  var resolved = preference;
  if (preference === 'system') {
    resolved =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  var root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePreference = preference;
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;

  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', themeColors[resolved]);
  }
})();
