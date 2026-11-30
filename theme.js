(function applySavedTheme() {
  const themes = ["green", "blue", "purple", "dark"];
  const savedTheme = localStorage.getItem("kamupay_theme");
  const theme = themes.includes(savedTheme) ? savedTheme : "green";
  document.body.dataset.theme = theme;
})();
