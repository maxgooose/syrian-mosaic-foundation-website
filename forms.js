/**
 * SMF forms: send in the background and land on our own thank-you page.
 *
 * Works on every <form> that posts to Formspree. How a send can go:
 *   accepted (2xx with a JSON answer)  -> our thank-you page, in the form's language
 *   no connection, or no answer in 20 s -> the form's own failure message appears and nothing
 *                                          typed is lost; if it fails a second time in a row the
 *                                          form is posted the old way
 *   any other answer from Formspree     -> the form is posted the old way, so the visitor sees
 *                                          Formspree's own page (its check or its error), exactly
 *                                          as before this script existed
 * If this script does not load, or the browser lacks fetch/FormData, nothing is intercepted and
 * the form posts the old way.
 *
 * Each form carries:
 *   <input type="text" name="_gotcha" ...>      hidden trap field for spam bots
 *   <p class="smf-form-error" hidden>...</p>    the failure message (translated by the i18n build)
 */
(function () {
  'use strict';
  if (!window.fetch || !window.FormData) return;

  var THANK_YOU = 'thank-you.html'; // relative: /thank-you.html at the root, /ar/thank-you.html in a locale
  var TIMEOUT_MS = 20000;
  var EMAIL = 'info@syrianmosaicfoundation.org';
  var WHATSAPP = '+963 993 858 064';

  function nativeSubmit(form) {
    // The prototype's method: a field named "submit" cannot shadow it, and it does not fire this script again.
    HTMLFormElement.prototype.submit.call(form);
  }

  // The failure message is one plain sentence so the i18n build can translate it. Turn its email
  // address and WhatsApp number into links the first time it is shown.
  function linkify(el) {
    if (el.getAttribute('data-linked')) return;
    el.setAttribute('data-linked', '1');
    var rest = el.textContent;
    var frag = document.createDocumentFragment();
    while (rest) {
      var iE = rest.indexOf(EMAIL), iW = rest.indexOf(WHATSAPP);
      var i = iE === -1 ? iW : (iW === -1 ? iE : Math.min(iE, iW));
      if (i === -1) break;
      var hit = i === iE ? EMAIL : WHATSAPP;
      frag.appendChild(document.createTextNode(rest.slice(0, i)));
      var a = document.createElement('a');
      a.textContent = hit;
      a.href = hit === EMAIL ? 'mailto:' + EMAIL : 'https://wa.me/' + WHATSAPP.replace(/\D/g, '');
      a.dir = 'ltr'; // keeps the address and the number left to right inside Arabic and Hebrew text
      a.style.color = 'inherit';
      a.style.textDecoration = 'underline';
      frag.appendChild(a);
      rest = rest.slice(i + hit.length);
    }
    frag.appendChild(document.createTextNode(rest));
    el.textContent = '';
    el.appendChild(frag);
  }

  function init() {
    var forms = document.querySelectorAll('form[action^="https://formspree.io/f/"]');
    for (var i = 0; i < forms.length; i++) wire(forms[i]);
  }

  function wire(form) {
    if (form.getAttribute('data-smf-wired')) return;
    form.setAttribute('data-smf-wired', '1');

    var action = form.getAttribute('action');
    var btn = form.querySelector('button[type="submit"], input[type="submit"]');
    var isInput = !!btn && btn.tagName === 'INPUT';
    var label = btn ? (isInput ? btn.value : btn.innerHTML) : null;
    // The booking form's button belongs to its multi-step script: never disable it, only mark it as sending.
    var managed = !!btn && btn.getAttribute('data-form') === 'submit-btn';
    var errorEl = form.querySelector('.smf-form-error');
    var busy = false;
    var failures = 0;
    var sawSubmit = false;

    function setLabel(text) {
      if (isInput) btn.value = text; else btn.innerHTML = text;
    }

    function restore() {
      busy = false;
      if (!btn) return;
      if (managed) { btn.style.opacity = ''; setLabel(label); return; }
      btn.disabled = false;
      if (btn.style.opacity === '0.7') btn.style.opacity = ''; // set by the page's own submit handler
      setLabel(label);
    }

    function showBusy() {
      if (!btn) return;
      if (managed) { btn.style.opacity = '0.6'; setLabel(label + '\u2026'); return; } // a second click is ignored while busy
      btn.disabled = true;
      // Pages without a translated "data-wait" label put an English word on the button: keep the
      // button's own (translated) label and add an ellipsis instead.
      if (!btn.getAttribute('data-wait')) setLabel(label + '\u2026');
    }

    function showError() {
      restore();
      if (!errorEl) return;
      linkify(errorEl);
      errorEl.hidden = false;
      errorEl.setAttribute('tabindex', '-1');
      try { errorEl.focus({ preventScroll: true }); } catch (e) {}
      if (errorEl.scrollIntoView) errorEl.scrollIntoView({ block: 'center' });
    }

    function fail() {
      failures++;
      // Twice in a row: stop trying in the background (something may be blocking it) and post the old way.
      if (failures >= 2) { nativeSubmit(form); return; }
      showError();
    }

    // Registered after the page's own submit handler, so a page that cancels the submit is respected.
    form.addEventListener('submit', function (e) {
      sawSubmit = true;
      if (e.defaultPrevented) return;
      e.preventDefault();
      if (busy) return;
      busy = true;
      if (errorEl) errorEl.hidden = true;

      var data;
      try { data = new FormData(form); } catch (err) { nativeSubmit(form); return; }
      showBusy();

      var settled = false;
      var timer = null;
      var ctrl = window.AbortController ? new AbortController() : null;
      function once(fn) {
        return function (arg) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn(arg);
        };
      }
      var onFail = once(fail);
      timer = setTimeout(function () {
        onFail();
        if (ctrl) { try { ctrl.abort(); } catch (e2) {} }
      }, TIMEOUT_MS);

      // redirect:'manual' so a redirect (for example to a check page) is never mistaken for "accepted".
      var opts = { method: 'POST', body: data, headers: { Accept: 'application/json' }, redirect: 'manual' };
      if (ctrl) opts.signal = ctrl.signal;

      fetch(action, opts).then(once(function (res) {
        var accepted = false;
        try {
          var type = (res.headers && res.headers.get('content-type')) || '';
          accepted = res.ok && /json/i.test(type);
        } catch (e3) {}
        // replace(): the Back button then skips the sent form, so it is not sent twice by mistake.
        if (accepted) window.location.replace(THANK_YOU);
        else nativeSubmit(form);
      }), onFail);
    });

    // The booking form's multi-step script cancels the click on Submit and never submits the form.
    // If a click on that button was cancelled and no submit followed, submit the form ourselves
    // (requestSubmit runs the browser's own validation first). That script keeps a global "fill"
    // flag, false while the visible step still fails its own checks: respect it when it exists.
    if (managed) {
      btn.addEventListener('click', function (e) {
        sawSubmit = false;
        setTimeout(function () {
          if (sawSubmit || !e.defaultPrevented) return;
          try { if (typeof fill !== 'undefined' && !fill) return; } catch (e4) {}
          if (form.requestSubmit) { form.requestSubmit(); return; }
          if (!form.checkValidity()) return;
          var ev = document.createEvent('Event');
          ev.initEvent('submit', true, true);
          if (form.dispatchEvent(ev)) nativeSubmit(form);
        }, 0);
      });
    }

    // Shown again (Back button, or a reload that restores a disabled button): make the form usable.
    window.addEventListener('pageshow', function (ev) {
      if (ev.persisted || !busy) restore();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
