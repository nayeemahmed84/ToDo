(function () {
  var html = document.documentElement;
  var theme = 'dark';
  try {
    var storedSettings = localStorage.getItem('todo-settings');
    if (storedSettings) {
      var settings = JSON.parse(storedSettings);
      if (
        settings.themeMode === 'dark' ||
        settings.themeMode === 'light' ||
        settings.themeMode === 'glass-light' ||
        settings.themeMode === 'glass-dark'
      ) {
        theme = settings.themeMode;
      } else if (settings.themeModeExplicit) {
        theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      } else {
        theme = 'dark';
      }
    } else {
      var storedDark = localStorage.getItem('todo-dark');
      theme = storedDark !== null ? (storedDark === '1' ? 'dark' : 'light') : 'dark';
    }
  } catch (e) {
    theme = 'dark';
  }
  html.setAttribute('data-theme', theme);
  var themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    var metaColors = {
      light: '#3D5FE8',
      dark: '#1b1b1b',
      'glass-light': '#ebf2fd',
      'glass-dark': '#080b14',
    };
    var isMobileDark = theme === 'dark' && window.matchMedia('(max-width: 767px)').matches;
    themeMeta.setAttribute('content', isMobileDark ? '#000000' : (metaColors[theme] || '#1b1b1b'));
  }
})();
