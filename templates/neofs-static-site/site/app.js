// Copies the build id from <meta name="site-build"> into the footer, so a check can see the script ran.
document.getElementById("build").textContent =
  document.querySelector('meta[name="site-build"]').content;
document.documentElement.dataset.js = "ok";
