// termos_privacidade.js — Listeners seguros sem handlers inline (CSP estrita)
document.addEventListener("DOMContentLoaded", () => {
  const btnPrint = document.getElementById("btn_print_termos");
  if (btnPrint) {
    btnPrint.addEventListener("click", () => window.print());
  }
});
