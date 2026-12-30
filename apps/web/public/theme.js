// Runs before the page is drawn, so the saved theme does not flash. A file, because the security policy blocks inline scripts.
try {
  var saved = JSON.parse(localStorage.getItem('orion-ui') || '{}').state;
  document.documentElement.classList.toggle('dark', !!saved && saved.theme === 'dark');
} catch (e) { /* storage is off: the light theme stays */ }
