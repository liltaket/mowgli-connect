// Apply a saved theme before the first paint. Everything else lives in site.js.
(function () {
  try {
    var t = localStorage.getItem("mowgli-connect-theme");
    if (t === "dark" || t === "light") document.documentElement.setAttribute("data-theme", t);
  } catch (e) {}
})();
