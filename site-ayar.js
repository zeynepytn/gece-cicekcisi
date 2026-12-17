/* Panelden kaydedilen iletişim ayarlarını (WhatsApp, telefon, Instagram, duyuru) sayfaya uygular.
   Sunucu yoksa (dosya doğrudan açıldıysa) sayfa olduğu gibi kalır. */
(function () {
  fetch("/api/ayarlar")
    .then((y) => (y.ok ? y.json() : Promise.reject()))
    .then((a) => {
      const rakam = String(a.telefon || "").replace(/\D/g, "");
      if (rakam.length < 10) return;
      const ulus = rakam.startsWith("90") && rakam.length === 12 ? rakam : "90" + rakam.replace(/^0/, "");
      window.GC_WA = ulus;
      document.querySelectorAll('a[href^="https://wa.me/"]').forEach((el) => { el.href = el.href.replace(/wa\.me\/\d+/, "wa.me/" + ulus); });
      document.querySelectorAll('a[href^="tel:"]').forEach((el) => { el.href = "tel:+" + ulus; el.textContent = a.telefon; });
      if (a.instagram) document.querySelectorAll('a[href*="instagram.com/"]').forEach((el) => {
        el.href = "https://instagram.com/" + encodeURIComponent(a.instagram);
        el.textContent = "Instagram · @" + a.instagram;
      });
      const not = document.querySelector(".gece-alt .not");
      if (not) { not.textContent = a.duyuru || ""; not.hidden = !a.duyuru; }
      window.dispatchEvent(new Event("gc-ayar"));
    })
    .catch(() => {});
})();
