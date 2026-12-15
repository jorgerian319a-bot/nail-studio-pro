/**
 * Nail Studio Pro — ícones de categoria e miniaturas (desenhados no Figma:
 * "Nail Studio Pro — Ícones e Miniaturas", fonte vetorial em design/icons.js).
 */
(function () {
  var BASE = 'assets/';
  var KEYS = ['alongamentos', 'blindagem', 'nailart', 'spa', 'manicure', 'geral'];
  var RULES = [
    ['alongamentos', /along|fibra|acril|molde|tips?\b|postic|manuten/],
    ['blindagem', /blind|gel|banho|fortalec|polygel/],
    ['nailart', /art|decor|desenh|encapsul|francesinha|pedraria|adesivo/],
    ['spa', /spa|hidrat|parafina|esfolia|massag|relax/],
    ['manicure', /manicure|pedicure|\bmaos?\b|\bpes?\b|esmalt|cuticul|unha/]
  ];
  // Fotos genéricas antigas (Unsplash) do catálogo inicial: trocadas pelas miniaturas novas
  var STOCK = /images\.unsplash\.com\/photo-(1604654894610|1519014816548|1632345031435|1522337360788)/;

  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  function categoryKey() {
    var text = norm(Array.prototype.join.call(arguments, ' '));
    for (var i = 0; i < RULES.length; i++) if (RULES[i][1].test(text)) return RULES[i][0];
    return 'geral';
  }

  function thumbFor(categoria, nome) { return BASE + 'thumbs/' + categoryKey(categoria, nome) + '.jpg'; }
  function iconFor(categoria) { return BASE + 'icons/cat-' + categoryKey(categoria) + '.svg'; }

  /** Foto do serviço: a enviada pela manicure ou a miniatura da categoria. */
  function servicePhoto(s) {
    var own = ownPhotos(s);
    return own.length ? own[0] : thumbFor(s && s.categoria, s && s.nome);
  }

  /** Fotos reais enviadas pela manicure (ignora as fotos genéricas antigas). */
  function ownPhotos(s) {
    if (!s) return [];
    var list = [];
    if (Array.isArray(s.fotos) && s.fotos.length) {
      list = s.fotos.slice();
    } else {
      if (s.fotoUrl) list.push(s.fotoUrl);
      if (Array.isArray(s.fotosExtras)) list = list.concat(s.fotosExtras);
      else if (typeof s.fotosExtras === 'string' && s.fotosExtras.trim()) list = list.concat(s.fotosExtras.trim().split(/[\s,|]+/));
    }
    var seen = {};
    return list.filter(function (u) {
      u = String(u || '').trim();
      if (!u || seen[u] || STOCK.test(u)) return false;
      seen[u] = true;
      return true;
    });
  }

  /** Atributo onerror seguro para <img>: cai na miniatura da categoria. */
  function fallbackAttr(categoria, nome) {
    return "this.onerror=null;this.src='" + thumbFor(categoria, nome) + "'";
  }

  /** Vincula fallback de erro sem atributo inline onerror (zero inline handlers). */
  function attachFallback(img, categoria, nome) {
    if (!img) return;
    var fb = thumbFor(categoria, nome);
    img.addEventListener('error', function onErr() {
      img.removeEventListener('error', onErr);
      img.src = fb;
    });
  }

  /** HTML do ícone de categoria (img com tamanho em px). */
  function iconHtml(categoria, size) {
    var px = size || 20;
    return '<img src="' + iconFor(categoria) + '" alt="" width="' + px + '" height="' + px +
      '" style="width:' + px + 'px;height:' + px + 'px;border-radius:' + Math.round(px * 0.29) + 'px;flex-shrink:0;vertical-align:middle;">';
  }

  window.NailBrand = { KEYS: KEYS, categoryKey: categoryKey, thumbFor: thumbFor, iconFor: iconFor, servicePhoto: servicePhoto, ownPhotos: ownPhotos, fallbackAttr: fallbackAttr, attachFallback: attachFallback, iconHtml: iconHtml };
})();
