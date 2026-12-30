// ============================================================================
// SplitSquad — Public Client Configuration & Zero-Flash Theme Boot
// ============================================================================
window.SPLITSQUAD_CONFIG = {
  googleClientId: '395642401252-cokqkl1qf459pjno9ffmcgfoccpkdi9u.apps.googleusercontent.com',
};

(function hydrateThemeEarly() {
  try {
    var pref = localStorage.getItem('ss_theme') || 'system';
    var prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = pref === 'dark' || (pref === 'system' && prefersDark) ? 'dark' : 'light';
    document.documentElement.dataset.theme = resolved;
  } catch (e) {
    // Fallback to light
  }
})();
