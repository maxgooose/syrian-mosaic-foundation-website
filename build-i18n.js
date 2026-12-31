#!/usr/bin/env node
/**
 * build-i18n.js — Static multilingual site generator for Syrian Mosaic Foundation
 *
 * Reads English HTML source pages, applies translations from JSON locale files,
 * rewrites internal links, adjusts asset paths, injects hreflang tags + language
 * selector, handles RTL for Arabic/Hebrew, and writes output to /ar/, /he/, /es/,
 * /it/, /nl/ directories. Also patches English root pages with hreflang + selector.
 *
 * Usage:  node build-i18n.js
 */

const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

// ── Configuration ──────────────────────────────────────────────────────────────
const ROOT = __dirname;
const LOCALES = ['ar', 'he', 'es', 'it', 'nl'];
const ALL_LANGS = ['en', ...LOCALES];
const RTL_LANGS = ['ar', 'he'];

const PAGES = [
  'index.html',
  'booking-form.html',
  'volunteer.html',
  'trip-registration.html',
  'tourist-registration.html',
  'delegation-registration.html',
  'team.html',
  'impact.html',
  'artifact-recovery.html',
  'news.html',
  'partner-with-us.html',
  'vendors.html',
  'partners-support.html',
  'recognition.html',
  'thank-you.html',
];

const SITE_URL = 'https://syrianmosaicfoundation.org';

// Facebook/OG locale codes per language
const OG_LOCALES = { en: 'en_US', ar: 'ar_AR', he: 'he_IL', es: 'es_ES', it: 'it_IT', nl: 'nl_NL' };

/** Canonical URL for a page+lang; index pages use the clean directory URL */
function pageUrl(lang, pageName) {
  const dir = lang === 'en' ? '' : `/${lang}`;
  if (pageName === 'index.html') return `${SITE_URL}${dir}/`;
  return `${SITE_URL}${dir}/${pageName}`;
}

// Internal pages whose href we rewrite in nav/footer links
const INTERNAL_PAGES = new Set(PAGES.map(p => p));

// Pages that exist in one locale outside this build (built by hand), e.g. the Arabic statement
const LOCALE_ONLY_PAGES = { ar: new Set(['statement.html']) };

// ── Load translations ──────────────────────────────────────────────────────────
const common = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', 'common.json'), 'utf8'));

const pageTranslations = {};
for (const page of PAGES) {
  const key = page.replace('.html', '');
  const filePath = path.join(ROOT, 'locales', 'pages', `${key}.json`);
  if (fs.existsSync(filePath)) {
    pageTranslations[key] = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
}

// ── Helpers ────────────────────────────────────────────────────────────────────

/**
 * The injectors below remove and re-add tags in <head> on every run, and each run used to
 * leave a blank line behind (about 13 per page per build). Collapse runs of blank lines in
 * <head> to one, outside <style> and <script> blocks, so repeated builds stop growing the files.
 */
function tidyHead(html) {
  const end = html.indexOf('</head>');
  if (end === -1) return html;
  const parts = html.slice(0, end).split(/(<(?:style|script)\b[\s\S]*?<\/(?:style|script)>)/i);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/(\r?\n)(?:[ \t]*\r?\n){2,}/g, '$1$1');
  }
  return parts.join('') + html.slice(end);
}

/** Build the language selector HTML snippet */
function buildLanguageSelector(currentLang, currentPage) {
  const t = common[currentLang] || common['en'];
  const selectorLabel = t.languageSelector.label;

  let options = '';
  for (const lang of ALL_LANGS) {
    const label = t.languageSelector[lang];
    const href = lang === 'en'
      ? `/${currentPage}`
      : `/${lang}/${currentPage}`;
    const selected = lang === currentLang ? ' class="lang-active"' : '';
    options += `<a href="${href}"${selected} data-lang="${lang}">${label}</a>`;
  }

  return `
<div class="lang-selector" aria-label="${selectorLabel}">
  <span class="lang-selector__label">${selectorLabel}:</span>
  <div class="lang-selector__options">${options}</div>
</div>`;
}

/** Language links only (for pages that carry their own selector markup) */
function buildLanguageOptions(currentLang, currentPage) {
  const t = common[currentLang] || common['en'];
  let options = '';
  for (const lang of ALL_LANGS) {
    const href = lang === 'en' ? `/${currentPage}` : `/${lang}/${currentPage}`;
    const selected = lang === currentLang ? ' class="lang-active"' : '';
    options += `<a href="${href}"${selected} data-lang="${lang}">${t.languageSelector[lang]}</a>`;
  }
  return { label: t.languageSelector.label, options };
}

/** Build hreflang link tags for a given page */
function buildHreflangTags(pageName) {
  let tags = '';
  for (const lang of ALL_LANGS) {
    tags += `  <link rel="alternate" hreflang="${lang}" href="${pageUrl(lang, pageName)}"/>\n`;
  }
  // x-default points to English
  tags += `  <link rel="alternate" hreflang="x-default" href="${pageUrl('en', pageName)}"/>\n`;
  return tags;
}

/** Rewrite internal links to include locale prefix */
function rewriteLinks($, locale) {
  // Rewrite href attributes on <a> tags
  $('a[href]').each(function () {
    const href = $(this).attr('href');
    if (!href) return;
    // Skip external links, anchors, mailto, tel, javascript
    if (href.startsWith('http') || href.startsWith('//') || href.startsWith('#') || href.startsWith('mailto:') ||
        href.startsWith('tel:') || href.startsWith('javascript:')) return;
    // Skip asset links (images, css, js)
    if (href.startsWith('assets/') || href.startsWith('styles.css') || href.endsWith('.js') ||
        href.endsWith('.css') || href.endsWith('.json')) return;
    if (locale === 'en') return; // English stays at root
    // Language-switch links name their own language and already point at the right page
    if ($(this).attr('data-lang')) return;
    // Split off any #fragment/?query so the page name matches cleanly
    const m = href.match(/^([^#?]+)([#?].*)?$/);
    const rawBase = m ? m[1] : href;
    const suffix = (m && m[2]) || '';
    if (!rawBase.endsWith('.html')) return;
    // "/volunteer.html" and "volunteer.html" are the same page. Without this a leading
    // slash came out as "//volunteer.html", which browsers read as another website.
    const base = rawBase.replace(/^\/+/, '');
    // Already points into a locale folder (e.g. /ar/news.html) — keep it as written
    if (LOCALES.includes(base.split('/')[0])) return;
    if (INTERNAL_PAGES.has(base)) {
      // Localized page — prepend locale
      $(this).attr('href', `/${locale}/${base}${suffix}`);
    } else if (LOCALE_ONLY_PAGES[locale] && LOCALE_ONLY_PAGES[locale].has(base)) {
      // Translated by hand for this locale only
      $(this).attr('href', `/${locale}/${base}${suffix}`);
    } else {
      // Page exists only at the root (e.g. media.html) — point at the root copy
      $(this).attr('href', `/${base}${suffix}`);
    }
  });
}

/** Fix asset paths for pages in subdirectories — prepend ../ */
function fixAssetPaths($, locale) {
  if (locale === 'en') return; // Root pages don't need path fixing

  // Fix src attributes
  $('[src]').each(function () {
    const src = $(this).attr('src');
    if (!src) return;
    // Only fix relative paths (not absolute/CDN)
    if (src.startsWith('http') || src.startsWith('//') || src.startsWith('/') || src.startsWith('data:')) return;
    $(this).attr('src', `../${src}`);
  });

  // Fix href attributes on link/stylesheet tags
  $('link[href]').each(function () {
    const href = $(this).attr('href');
    if (!href) return;
    if (href.startsWith('http') || href.startsWith('//') || href.startsWith('/') || href.startsWith('data:')) return;
    $(this).attr('href', `../${href}`);
  });

  // Rewrite url(...) refs in CSS text — skips absolute/CDN/data/#fragment refs
  const CSS_URL_RE = /url\((['"]?)(?!https?:\/\/|\/\/|\/|data:|#)([^'")]+)\1\)/g;
  const fixCssUrls = (css) => css.replace(CSS_URL_RE, 'url($1../$2$1)');

  // Fix background-image in inline styles
  $('[style]').each(function () {
    const style = $(this).attr('style');
    if (!style || !style.includes('url(')) return;
    $(this).attr('style', fixCssUrls(style));
  });

  // Fix background-image and other url(...) refs inside <style> blocks
  $('style').each(function () {
    for (const child of this.children || []) {
      if (child.type === 'text' && child.data && child.data.includes('url(')) {
        child.data = fixCssUrls(child.data);
      }
    }
  });

  // Fix source srcset attributes (e.g. <picture> responsive images)
  $('source[srcset]').each(function () {
    const srcset = $(this).attr('srcset');
    if (!srcset) return;
    if (srcset.startsWith('http') || srcset.startsWith('//') || srcset.startsWith('/') || srcset.startsWith('data:')) return;
    $(this).attr('srcset', `../${srcset}`);
  });

  // NOTE: <script src> and <source src> are already covered by the generic [src]
  // pass above — do not add dedicated passes for them (it double-prefixes ../).
}

/** Apply text translations to common elements (nav, footer, contact overlay) */
function translateCommon($, lang) {
  const t = common[lang];
  if (!t) return;

  // Nav link text
  const navTexts = {
    'Home': t.nav.home,
    'News': t.nav.news,
    'Media': t.nav.media,
    'Trips': t.nav.trips,
    'Volunteer': t.nav.volunteer,
    'Contact': t.nav.contact,
    'GET INVOLVED': t.nav.getInvolved,
  };

  $('.nav-link-text').each(function () {
    const text = $(this).text().trim();
    if (navTexts[text]) {
      $(this).text(navTexts[text]);
    }
  });

  // Contact overlay
  const overlay = $('#contact-overlay');
  if (overlay.length) {
    overlay.find('.text-block-15').text(t.contactOverlay.title);
    const containers = overlay.find('.contact-container');
    containers.each(function () {
      const details = $(this).find('.contact-details');
      const label = details.first().text().trim();
      if (label === 'Address') {
        details.first().text(t.contactOverlay.address);
        details.filter('.is-link').first().text(t.contactOverlay.addressValue);
      } else if (label === 'Phone number') {
        details.first().text(t.contactOverlay.phone);
      } else if (label === 'Socials') {
        details.first().text(t.contactOverlay.socials);
      } else if (label === 'Email') {
        details.first().text(t.contactOverlay.email);
      }
    });
  }

  // Footer
  const footer = $('footer.travels-footer');
  if (footer.length) {
    footer.find('.travels-footer__tagline').text(t.footer.tagline);
    footer.find('.travels-footer__nav-heading').each(function () {
      const text = $(this).text().trim();
      if (text === 'Explore') $(this).text(t.footer.explore);
      else if (text === 'Connect') $(this).text(t.footer.connect);
      else if (text === 'Follow') $(this).text(t.footer.follow);
    });
    footer.find('.travels-footer__link').each(function () {
      const text = $(this).text().trim();
      if (text === 'Home') $(this).text(t.nav.home);
      else if (text === 'Volunteer') $(this).text(t.nav.volunteer);
      else if (text === 'Book a Trip') $(this).text(t.footer.bookTrip);
      else if (text === 'Email Us') $(this).text(t.footer.emailUs);
      else if (text === 'Get Involved') $(this).text(t.footer.getInvolved);
    });
    footer.find('.travels-footer__copy').each(function () {
      const text = $(this).text().trim();
      if (text.includes('All rights reserved')) {
        $(this).html(t.footer.copyright);
      } else if (text.includes('Damascus')) {
        $(this).html(t.footer.location);
      }
    });
  }

  // The header brand name (a.logo-text on the volunteer, registration and partner pages) stays
  // "Syrian Mosaic Foundation" in English in every language until the owner decides otherwise.

  // The organisation's name where it stands on its own outside the header: the site-name tag,
  // logo alt text and the line above the Trips page heading. Translated only for a language that
  // has siteName in common.json; the others keep the English name.
  const enName = common.en.siteName;
  if (enName && t.siteName && t.siteName !== enName) {
    $('meta[property="og:site_name"]').each(function () {
      if (($(this).attr('content') || '').trim() === enName) $(this).attr('content', t.siteName);
    });
    $('img[alt]').each(function () {
      if (($(this).attr('alt') || '').trim() === enName) $(this).attr('alt', t.siteName);
    });
    $('.treg-hero__eyebrow').each(function () {
      if ($(this).text().trim() === enName) $(this).text(t.siteName);
    });
  }

  // Back link
  const backLink = $('a.back-link');
  if (backLink.length) {
    const backText = backLink.contents().filter(function() { return this.nodeType === 3; });
    // The back link text varies; we handle it in page-specific translations
  }
}

/**
 * HTML-level replacements for elements that contain inline markup (br, em, strong, span).
 * Maps CSS selector -> { en: 'english HTML', lang: 'translated HTML' }
 * This handles cases where text spans multiple DOM nodes and text-only replacement fails.
 */
const HTML_REPLACEMENTS = {
  'index.html': {
    '.smf-hero__title': {
      en: 'Preserving Syria\'s Heritage.<br>Building Its Future.',
      ar: 'الحفاظ على تراث سوريا.<br>بناء مستقبلها.',
      he: 'שימור המורשת של סוריה.<br>בניית עתידה.',
      es: 'Preservando el patrimonio de Siria.<br>Construyendo su futuro.',
      it: 'Preservare il patrimonio della Siria.<br>Costruire il suo futuro.',
      nl: 'Het erfgoed van Syrië bewaren.<br>De toekomst bouwen.',
    },
    '.smf-hero__subtitle': {
      en: 'On the ground in Syria\u2002·\u2002Cultural preservation\u2002·\u2002Community development',
      ar: 'على أرض الواقع في سوريا\u2002·\u2002الحفاظ على التراث الثقافي\u2002·\u2002التنمية المجتمعية',
      he: 'בשטח בסוריה\u2002·\u2002שימור תרבותי\u2002·\u2002פיתוח קהילתי',
      es: 'Sobre el terreno en Siria\u2002·\u2002Preservación cultural\u2002·\u2002Desarrollo comunitario',
      it: 'Sul campo in Siria\u2002·\u2002Conservazione culturale\u2002·\u2002Sviluppo comunitario',
      nl: 'Ter plaatse in Syrië\u2002·\u2002Cultureel behoud\u2002·\u2002Gemeenschapsontwikkeling',
    },
    '.about-editorial__headline': {
      en: 'On the Ground in <em>Syria</em>',
      ar: 'على أرض الواقع في <em>سوريا</em>',
      he: 'בשטח ב<em>סוריה</em>',
      es: 'Sobre el terreno en <em>Siria</em>',
      it: 'Sul campo in <em>Siria</em>',
      nl: 'Ter plaatse in <em>Syrië</em>',
    },
    // Section numbers with <br>
    '.slider-main_top-wrapper .sec-numb > div': {
      en: '01<br>OUR INITIATIVES',
      ar: '01<br>مبادراتنا',
      he: '01<br>היוזמות שלנו',
      es: '01<br>NUESTRAS INICIATIVAS',
      it: '01<br>LE NOSTRE INIZIATIVE',
      nl: '01<br>ONZE INITIATIEVEN',
    },
    // Our Partners description with spans + strong
    '.desti-cards-cnt .home-heading': {
      en: 'Our impact in <span class="green-highlight">Syria</span> is built on deep, trusted relationships\u2014with artisans, institutions, community leaders, and government officials who share our commitment to cultural renewal. At <strong>Syrian Mosaic Foundation</strong>, these partnerships are the foundation of every initiative we lead.',
      ar: 'تأثيرنا في <span class="green-highlight">سوريا</span> مبني على علاقات عميقة وموثوقة \u2014 مع الحرفيين والمؤسسات وقادة المجتمع والمسؤولين الحكوميين الذين يشاركوننا التزامنا بالتجديد الثقافي. في <strong>مؤسسة الموزاييك السورية</strong>، هذه الشراكات هي أساس كل مبادرة نقودها.',
      he: 'ההשפעה שלנו ב<span class="green-highlight">סוריה</span> בנויה על יחסים עמוקים ומהימנים\u2014עם אומנים, מוסדות, מנהיגים קהילתיים ופקידי ממשל החולקים את מחויבותנו לחידוש תרבותי. ב<strong>קרן המוזאיק הסורית</strong>, שותפויות אלה הן הבסיס לכל יוזמה שאנו מובילים.',
      es: 'Nuestro impacto en <span class="green-highlight">Siria</span> se basa en relaciones profundas y de confianza\u2014con artesanos, instituciones, líderes comunitarios y funcionarios gubernamentales que comparten nuestro compromiso con la renovación cultural. En la <strong>Fundación Mosaico Sirio</strong>, estas alianzas son la base de cada iniciativa que lideramos.',
      it: 'Il nostro impatto in <span class="green-highlight">Siria</span> è costruito su relazioni profonde e fidate\u2014con artigiani, istituzioni, leader comunitari e funzionari governativi che condividono il nostro impegno per il rinnovamento culturale. Alla <strong>Fondazione Mosaico Siriano</strong>, queste partnership sono il fondamento di ogni iniziativa che guidiamo.',
      nl: 'Onze impact in <span class="green-highlight">Syrië</span> is gebouwd op diepe, betrouwbare relaties\u2014met ambachtslieden, instellingen, gemeenschapsleiders en overheidsfunctionarissen die onze toewijding aan culturele vernieuwing delen. Bij de <strong>Syrian Mosaic Foundation</strong> vormen deze partnerschappen de basis van elk initiatief dat we leiden.',
    },
    // Section 03 OUR PARTNERS number
    '#partners .sec-numb > div': {
      en: '03<br>OUR PARTNERS',
      ar: '03<br>شركاؤنا',
      he: '03<br>השותפים שלנו',
      es: '03<br>NUESTROS SOCIOS',
      it: '03<br>I NOSTRI PARTNER',
      nl: '03<br>ONZE PARTNERS',
    },
    // Section 04 SYRIA BY NUMBERS number
    '#numbers .sec-numb > div': {
      en: '04<br>SYRIA<br>BY NUMBERS',
      ar: '04<br>سوريا<br>بالأرقام',
      he: '04<br>סוריה<br>במספרים',
      es: '04<br>SIRIA<br>EN CIFRAS',
      it: '04<br>SIRIA<br>IN CIFRE',
      nl: '04<br>SYRIË<br>IN CIJFERS',
    },
    // Section 05 NEWS
    '.section-title-and-text.is-04 .sec-numb > div': {
      en: '05<br>NEWS &amp;<br>UPDATES',
      ar: '05<br>الأخبار<br>والتحديثات',
      he: '05<br>חדשות<br>ועדכונים',
      es: '05<br>NOTICIAS Y<br>ACTUALIZACIONES',
      it: '05<br>NOTIZIE E<br>AGGIORNAMENTI',
      nl: '05<br>NIEUWS &amp;<br>UPDATES',
    },
  },
  'team.html': {
    '.team-hero__title': {
      en: 'The Faces Behind<br>the <em>Mission</em>',
      ar: 'الوجوه وراء<br><em>المهمة</em>',
      he: 'הפנים מאחורי<br><em>המשימה</em>',
      es: 'Los rostros detrás de<br>la <em>Misión</em>',
      it: 'I volti dietro<br>la <em>missione</em>',
      nl: 'De gezichten achter<br>de <em>Missie</em>',
    },
  },
  'trip-registration.html': {
    // One sentence around the discount code in <strong>
    '.treg-hotels__subdesc': {
      en: 'Use code <strong class="treg-hotels__code-inline">SMF10</strong> when booking directly with any partner hotel for an exclusive 10% discount.',
      ar: 'استخدم الرمز <strong class="treg-hotels__code-inline">SMF10</strong> عند الحجز مباشرةً مع أي فندق شريك للحصول على خصم حصري 10%.',
      it: 'Usa il codice <strong class="treg-hotels__code-inline">SMF10</strong> prenotando direttamente presso un hotel partner per uno sconto esclusivo del 10%.',
    },
  },
  'partners-support.html': {
    // The sentence ends in a link whose text is shared with the page menu (key s005). In Arabic the
    // name takes another case ending after "راجع صفحة", so the sentence is translated as a whole.
    '.notice-text:has(a[href="vendors.html"])': {
      en: 'This path is for collaboration and support requests, not paid vendor work. Offering services or materials? See <a href="vendors.html">Vendors &amp; Suppliers</a>.',
      ar: 'هذا المسار مخصص لطلبات التعاون والدعم، وليس لأعمال الموردين المدفوعة. هل تقدّم خدمات أو مواد؟ راجع صفحة <a href="vendors.html">الموردين والمقاولين</a>.',
    },
  },
  'impact.html': {
    '.hero-title': {
      en: 'Our Impact',
      ar: 'تأثيرنا',
      he: 'ההשפעה שלנו',
      es: 'Nuestro Impacto',
      it: 'Il nostro impatto',
      nl: 'Onze Impact',
    },
  },
  'artifact-recovery.html': {
    '.hero-title': {
      en: 'Recovering Stolen Artifacts in Damascus',
      ar: 'استعادة القطع الأثرية المسروقة في دمشق',
      he: 'שחזור ממצאים גנובים בדמשק',
      es: 'Recuperación de artefactos robados en Damasco',
      it: 'Recupero di manufatti rubati a Damasco',
      nl: 'Herstel van gestolen artefacten in Damascus',
    },
  },
  'news.html': {
    // The founder's statement keeps its English title in the other languages; the Arabic site
    // has its own Arabic statement page, so the Arabic news page shows that page's title.
    '#founder-statement h2': {
      en: '<bdi lang="en">My Story. My Work. My Commitment to Syria.</bdi>',
      ar: 'قصتي. عملي. التزامي تجاه سوريا.',
    },
    '.hero-title': {
      en: 'News &amp; Updates',
      ar: 'الأخبار والمستجدات',
      he: 'חדשות ועדכונים',
      es: 'Noticias y actualizaciones',
      it: 'Notizie e aggiornamenti',
      nl: 'Nieuws &amp; updates',
    },
  },
};

/**
 * Replace `en` with `to` in `text`, whole words only. A plain substring replace also rewrote
 * the inside of longer words: "Syria" inside "Syrian", "Back" inside "Background", and a
 * finished translation was translated again on the next pass ("Israele" -> "Israelee").
 * A match is skipped when a letter or digit touches it on a side where the English string
 * itself starts or ends with one, or when a possessive follows it ("Syria's").
 */
const wholeWordPatterns = new Map();
function wholeWordPattern(en) {
  let re = wholeWordPatterns.get(en);
  if (!re) {
    const escaped = en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const before = /^[\p{L}\p{N}]/u.test(en) ? '(?<![\\p{L}\\p{N}])' : '';
    const after = /[\p{L}\p{N}]$/u.test(en) ? '(?![\\p{L}\\p{N}]|[\'\u2019]\\p{L})' : '';
    re = new RegExp(before + escaped + after, 'gu');
    wholeWordPatterns.set(en, re);
  }
  return re;
}
function replaceWhole(text, en, to) {
  if (!en || !text.includes(en)) return text;
  return text.replace(wholeWordPattern(en), () => to);
}

/**
 * Exact-text replacements limited to the elements one selector matches. For strings too short or
 * too common to be page-wide keys in locales/pages/*.json: "Home", "Close" or "USA" there would
 * also rewrite every other place the word appears on the page.
 * page -> [{ selector, attr (optional), texts: { 'English text': { lang: 'translation' } } }]
 * Without `attr`, each text node directly inside a matched element is compared (trimmed) with the
 * English text and replaced; with `attr`, that attribute's value is. A language with no
 * translation keeps the English.
 */
// Footer words outside Arabic are ones the site already shows in that language: those of the standard
// footer (locales/common.json footer.* and nav.home) and, for "Contact", the heading of the contact panel
// (Hebrew, Spanish) or the footer heading "Contatti" (Italian). A language is left out where its word
// equals the English.
const SIMPLE_FOOTER_LINKS = {
  selector: '.simple-footer__link',
  texts: {
    'Home': { ar: 'الرئيسية', he: 'דף הבית', es: 'Inicio' },
    'Get Involved': { ar: 'شارك معنا', he: 'הצטרף אלינו', es: 'Participa', it: 'Partecipa', nl: 'Doe mee' },
    'Contact': { ar: 'تواصل', he: 'צור קשר', es: 'Contáctanos', it: 'Contatti' },
  },
};
const SCOPED_REPLACEMENTS = {
  'index.html': [
    { selector: '.nl-popup__close', attr: 'aria-label', texts: { 'Close': { ar: 'إغلاق', it: 'Chiudi' } } },
  ],
  'team.html': [
    { selector: '.member-modal__close', attr: 'aria-label', texts: { 'Close': { ar: 'إغلاق', it: 'Chiudi' } } },
    { selector: '.founder-card__name', texts: { 'Joe Jajati': { ar: 'جو جاجاتي' } } },
    {
      selector: '.team-member__location',
      texts: {
        'New York, USA': { ar: 'نيويورك، الولايات المتحدة' },
        'USA': { ar: 'الولايات المتحدة' },
        'Syria': { ar: 'سوريا', it: 'Siria' },
        'USA / Syria': { ar: 'الولايات المتحدة / سوريا', it: 'USA / Siria' },
        'South America': { ar: 'أمريكا الجنوبية', it: 'Sud America' },
      },
    },
  ],
  // The Trips page has its own footer, which translateCommon() does not handle
  'trip-registration.html': [
    {
      selector: '.treg-footer__nav-heading',
      texts: {
        'Explore': { ar: 'استكشف', he: 'גלה', es: 'Explorar', it: 'Esplora', nl: 'Ontdek' },
        'Connect': { ar: 'تواصل', he: 'התחבר', es: 'Conectar', it: 'Contatti', nl: 'Verbind' },
        'Follow': { ar: 'تابعنا', he: 'עקוב', es: 'Síguenos', it: 'Seguici', nl: 'Volg ons' },
      },
    },
    {
      selector: '.treg-footer__link',
      texts: {
        'Home': { ar: 'الرئيسية', he: 'דף הבית', es: 'Inicio' },
        'Get Involved': { ar: 'شارك معنا', he: 'הצטרף אלינו', es: 'Participa', it: 'Partecipa', nl: 'Doe mee' },
        'Email Us': { ar: 'راسلنا', he: 'שלח דוא"ל', es: 'Escríbenos', it: 'Scrivici', nl: 'E-mail ons' },
      },
    },
  ],
  'tourist-registration.html': [SIMPLE_FOOTER_LINKS],
  'delegation-registration.html': [SIMPLE_FOOTER_LINKS],
};

function applyScopedReplacements($, lang, pageName) {
  for (const rule of SCOPED_REPLACEMENTS[pageName] || []) {
    const translationOf = (text) => {
      const english = text.trim();
      return Object.prototype.hasOwnProperty.call(rule.texts, english) ? rule.texts[english][lang] : undefined;
    };
    $(rule.selector).each(function () {
      if (rule.attr) {
        const translated = translationOf($(this).attr(rule.attr) || '');
        if (translated) $(this).attr(rule.attr, translated);
        return;
      }
      for (const child of this.children || []) {
        if (child.type !== 'text' || !child.data) continue;
        const translated = translationOf(child.data);
        // keep the white space around the text as it was
        if (translated) child.data = child.data.replace(child.data.trim(), () => translated);
      }
    });
  }
}

/** Apply page-specific translations using a text replacement map */
function translatePage($, lang, pageName) {
  const pageKey = pageName.replace('.html', '');
  const translations = pageTranslations[pageKey];
  if (!translations || !translations[lang] || !translations['en']) return;

  const enStrings = translations['en'];
  const langStrings = translations[lang];

  // First, apply HTML-level replacements for elements with inline markup
  const htmlRepls = HTML_REPLACEMENTS[pageName];
  if (htmlRepls) {
    for (const selector of Object.keys(htmlRepls)) {
      const repl = htmlRepls[selector];
      if (!repl || !repl[lang]) continue;
      const el = $(selector);
      if (el.length) {
        el.html(repl[lang]);
      }
    }
  }

  // Then the short strings that are translated only inside one kind of element
  applyScopedReplacements($, lang, pageName);

  // Build replacement map: English text -> translated text
  const replacements = {};
  for (const key of Object.keys(enStrings)) {
    if (langStrings[key] && enStrings[key] !== langStrings[key]) {
      replacements[enStrings[key]] = langStrings[key];
    }
  }

  // Sort by length (longest first) to avoid partial replacements
  const sortedEnglish = Object.keys(replacements).sort((a, b) => b.length - a.length);

  // Normalize Unicode spaces (en-space, em-space, non-breaking space) to regular space for matching
  function normalizeSpaces(str) {
    return str.replace(/[\u2002\u2003\u00A0\u200B]/g, ' ');
  }

  // Build a normalized replacement map for matching
  const normalizedReplacements = {};
  for (const en of sortedEnglish) {
    normalizedReplacements[normalizeSpaces(en)] = replacements[en];
  }
  const sortedNormalized = Object.keys(normalizedReplacements).sort((a, b) => b.length - a.length);

  // Replace text in all text nodes
  function replaceTextNodes(node) {
    if (!node || !node.children) return;

    node.children.forEach((child) => {
      if (child.type === 'text' && child.data) {
        let text = child.data;
        // Try exact match first
        for (const en of sortedEnglish) {
          if (text.includes(en)) {
            text = replaceWhole(text, en, replacements[en]);
          }
        }
        // Try normalized match (handles Unicode spaces)
        let normalized = normalizeSpaces(text);
        for (const normEn of sortedNormalized) {
          if (normalized.includes(normEn)) {
            // Replace in the normalized text and apply back
            normalized = replaceWhole(normalized, normEn, normalizedReplacements[normEn]);
          }
        }
        child.data = normalized;
      } else if (child.type === 'tag') {
        replaceTextNodes(child);
      }
    });
  }

  // Apply to body (and head for title/meta)
  replaceTextNodes($.root()[0]);

  // Also replace in <title> tag
  const title = $('title');
  if (title.length) {
    let titleText = title.text();
    for (const en of sortedEnglish) {
      if (titleText.includes(en)) {
        titleText = replaceWhole(titleText, en, replacements[en]);
      }
    }
    title.text(titleText);
  }

  // Replace in meta description
  const metaDesc = $('meta[name="description"]');
  if (metaDesc.length) {
    let content = metaDesc.attr('content') || '';
    for (const en of sortedEnglish) {
      if (content.includes(en)) {
        content = replaceWhole(content, en, replacements[en]);
      }
    }
    metaDesc.attr('content', content);
  }

  // Replace in OG meta tags
  $('meta[property^="og:"]').each(function () {
    let content = $(this).attr('content') || '';
    for (const en of sortedEnglish) {
      if (content.includes(en)) {
        content = replaceWhole(content, en, replacements[en]);
      }
    }
    $(this).attr('content', content);
  });

  // Replace in Twitter meta tags
  $('meta[name^="twitter:"], meta[property^="twitter:"]').each(function () {
    let content = $(this).attr('content') || '';
    for (const en of sortedEnglish) {
      if (content.includes(en)) {
        content = replaceWhole(content, en, replacements[en]);
      }
    }
    $(this).attr('content', content);
  });

  // Replace in placeholder attributes
  $('[placeholder]').each(function () {
    let ph = $(this).attr('placeholder') || '';
    for (const en of sortedEnglish) {
      if (ph.includes(en)) { ph = replaceWhole(ph, en, replacements[en]); }
    }
    for (const normEn of sortedNormalized) {
      const normPh = normalizeSpaces(ph);
      if (normPh.includes(normEn)) { ph = replaceWhole(normalizeSpaces(ph), normEn, normalizedReplacements[normEn]); }
    }
    $(this).attr('placeholder', ph);
  });

  // Replace in value attributes for submit buttons and hidden inputs
  // (skip form-routing fields — their values must stay English for the inbox)
  $('input[type="submit"], input[type="hidden"]').each(function () {
    const name = $(this).attr('name') || '';
    if (name.startsWith('_') || name === 'formType' || name === 'registrationType') return;
    let val = $(this).attr('value') || '';
    for (const en of sortedEnglish) {
      if (val.includes(en)) { val = replaceWhole(val, en, replacements[en]); }
    }
    $(this).attr('value', val);
  });

  // Replace in data-wait attributes
  $('[data-wait]').each(function () {
    let val = $(this).attr('data-wait') || '';
    for (const en of sortedEnglish) {
      if (val.includes(en)) { val = replaceWhole(val, en, replacements[en]); }
    }
    $(this).attr('data-wait', val);
  });

  // Replace alt text on images
  $('[alt]').each(function () {
    let alt = $(this).attr('alt') || '';
    if (!alt || alt.length < 3) return;
    for (const en of sortedEnglish) {
      if (alt.includes(en)) { alt = replaceWhole(alt, en, replacements[en]); }
    }
    $(this).attr('alt', alt);
  });

  // Replace select option text
  $('select option').each(function () {
    let text = $(this).text();
    for (const en of sortedEnglish) {
      if (text.includes(en)) { text = replaceWhole(text, en, replacements[en]); }
    }
    $(this).text(text);
  });

  // Replace aria-label
  $('[aria-label]').each(function () {
    let val = $(this).attr('aria-label') || '';
    for (const en of sortedEnglish) {
      if (val.includes(en)) { val = replaceWhole(val, en, replacements[en]); }
    }
    $(this).attr('aria-label', val);
  });

  // Replace data-name attributes (form field names shown in some contexts)
  $('[data-name]').each(function () {
    let val = $(this).attr('data-name') || '';
    for (const en of sortedEnglish) {
      if (val.includes(en)) { val = replaceWhole(val, en, replacements[en]); }
    }
    $(this).attr('data-name', val);
  });

  // Replace data-success-text, data-duplicate-text, data-error-text (newsletter form)
  ['data-success-text', 'data-duplicate-text', 'data-error-text'].forEach(attr => {
    $(`[${attr}]`).each(function () {
      let val = $(this).attr(attr) || '';
      for (const en of sortedEnglish) {
        if (val.includes(en)) { val = replaceWhole(val, en, replacements[en]); }
      }
      $(this).attr(attr, val);
    });
  });
}

/** Inject language selector into footer (removes existing to prevent duplication) */
function injectLanguageSelector($, lang, pageName) {
  // Remove any existing language selector to prevent duplication
  $('.lang-selector').remove();

  // Pages with their own selector in the footer (trip-registration.html): refresh that one
  // (right links, right active language) and add no second selector above the footer.
  const own = $('.treg-lang');
  if (own.length) {
    const built = buildLanguageOptions(lang, pageName);
    own.attr('aria-label', built.label);
    own.find('.treg-lang__label').text(`${built.label}:`);
    own.find('.treg-lang__options').html(built.options);
    return;
  }

  // trim(): the snippet starts with a newline, which added one blank line to every page on every build
  const selectorHtml = buildLanguageSelector(lang, pageName).trim();

  // Try standard footer first
  const footer = $('footer.travels-footer');
  if (footer.length) {
    const bottom = footer.find('.travels-footer__bottom');
    if (bottom.length) {
      bottom.before(selectorHtml);
    } else {
      footer.find('.travels-footer__inner').append(selectorHtml);
    }
    return;
  }

  // Fallback: pages with simple <footer class="footer"> (e.g. volunteer.html)
  const simpleFooter = $('footer.footer');
  if (simpleFooter.length) {
    simpleFooter.before(selectorHtml);
    return;
  }

  // Last fallback: any <footer> tag
  const anyFooter = $('footer');
  if (anyFooter.length) {
    anyFooter.last().before(selectorHtml);
    return;
  }

  // Ultimate fallback: append to body
  $('body').append(selectorHtml);
}

/** Inject hreflang tags into <head> (removes existing ones first to prevent duplication) */
function injectHreflangTags($, pageName) {
  const head = $('head');
  if (!head.length) return;

  // Remove any existing hreflang tags to prevent duplication on re-runs
  head.find('link[rel="alternate"][hreflang]').remove();

  const tags = buildHreflangTags(pageName);
  const charset = head.find('meta[charset]');
  if (charset.length) {
    charset.after('\n' + tags);
  } else {
    head.prepend(tags);
  }
}

/** Inject canonical URL */
function injectCanonical($, lang, pageName) {
  const href = pageUrl(lang, pageName);
  const head = $('head');
  if (head.length) {
    // Remove existing canonical if any
    head.find('link[rel="canonical"]').remove();
    head.append(`  <link rel="canonical" href="${href}"/>\n`);
  }
}

/** Inject og:url + og:locale; point Arabic pages at the Arabic share card */
function injectOgMeta($, lang, pageName) {
  const head = $('head');
  if (!head.length) return;
  head.find('meta[property="og:url"], meta[property="og:locale"]').remove();
  head.append(`  <meta property="og:url" content="${pageUrl(lang, pageName)}"/>\n`);
  head.append(`  <meta property="og:locale" content="${OG_LOCALES[lang] || 'en_US'}"/>\n`);
  if (lang === 'ar') {
    head.find('meta[property="og:image"], meta[name="twitter:image"]').each(function () {
      const content = $(this).attr('content') || '';
      if (content.includes('/assets/images/og/smf-og-card.jpg')) {
        $(this).attr('content', content.replace('/og/smf-og-card.jpg', '/og/smf-og-card-ar.jpg'));
      }
    });
  }
}

/** Set HTML lang and dir attributes */
function setLangDir($, lang) {
  const t = common[lang] || common['en'];
  $('html').attr('lang', t.lang);
  if (RTL_LANGS.includes(lang)) {
    $('html').attr('dir', 'rtl');
  } else {
    $('html').removeAttr('dir');
  }
}

/** Inject the i18n client script reference (prevents duplication) */
function injectI18nScript($, locale) {
  // Remove any existing i18n script references
  $('script[src*="i18n.js"]').remove();

  const scriptPath = (locale === 'en' ? 'i18n.js' : '../i18n.js') + '?v=20261224b';
  $('head').append(`<script src="${scriptPath}"></script>\n`);
}

// ── Main Build ─────────────────────────────────────────────────────────────────

function build() {
  console.log('Building multilingual site...\n');

  // Create locale directories
  for (const locale of LOCALES) {
    const dir = path.join(ROOT, locale);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      console.log(`  Created directory: ${locale}/`);
    }
  }

  // Process each page
  for (const pageName of PAGES) {
    const sourcePath = path.join(ROOT, pageName);
    if (!fs.existsSync(sourcePath)) {
      console.log(`  SKIP ${pageName} (not found)`);
      continue;
    }

    const sourceHtml = fs.readFileSync(sourcePath, 'utf8');

    // ── Patch English page (add hreflang + selector + i18n script) ──
    {
      const $ = cheerio.load(sourceHtml, { decodeEntities: false });
      injectHreflangTags($, pageName);
      injectCanonical($, 'en', pageName);
      injectOgMeta($, 'en', pageName);
      injectLanguageSelector($, 'en', pageName);
      injectI18nScript($, 'en');
      const output = tidyHead($.html());
      fs.writeFileSync(sourcePath, output, 'utf8');
      console.log(`  ✓ Patched EN: ${pageName}`);
    }

    // ── Generate locale pages ──
    for (const locale of LOCALES) {
      const $ = cheerio.load(sourceHtml, { decodeEntities: false });

      // 1. Set lang + dir
      setLangDir($, locale);

      // 2. Translate common elements (nav, footer, contact)
      translateCommon($, locale);

      // 3. Translate page-specific content
      translatePage($, locale, pageName);

      // 4. Fix asset paths for subdirectory
      fixAssetPaths($, locale);

      // 5. Rewrite internal links
      rewriteLinks($, locale);

      // 6. Inject hreflang tags
      injectHreflangTags($, pageName);

      // 7. Inject canonical + og:url/og:locale
      injectCanonical($, locale, pageName);
      injectOgMeta($, locale, pageName);

      // 8. Inject language selector
      injectLanguageSelector($, locale, pageName);

      // 9. Inject i18n client script
      injectI18nScript($, locale);

      // Write output
      const outPath = path.join(ROOT, locale, pageName);
      fs.writeFileSync(outPath, tidyHead($.html()), 'utf8');
      console.log(`  ✓ Built ${locale}/${pageName}`);
    }
  }

  // ── Generate sitemap.xml ──
  generateSitemap();

  // ── Generate robots.txt ──
  generateRobotsTxt();

  console.log('\nBuild complete!');
  console.log(`  ${PAGES.length} pages × ${ALL_LANGS.length} languages = ${PAGES.length * ALL_LANGS.length} total files`);
}

/** Date a page last changed: today if it has uncommitted changes, else its last commit date */
function lastModified(file) {
  try {
    const { execSync } = require('child_process');
    const run = (cmd) => execSync(cmd, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (run(`git status --porcelain -- "${file}"`)) {
      const d = new Date(); // local date, not UTC
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    return run(`git log -1 --format=%cs -- "${file}"`) || null;
  } catch (e) {
    return null;
  }
}

// Leftover pages nothing links to: still built, kept out of the sitemap
const SITEMAP_SKIP = new Set(['booking-form.html', 'thank-you.html']);

function generateSitemap() {
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  xml += '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n';
  xml += '        xmlns:xhtml="http://www.w3.org/1999/xhtml">\n';

  for (const page of PAGES) {
    if (SITEMAP_SKIP.has(page)) continue;
    const mod = lastModified(page);
    for (const lang of ALL_LANGS) {
      xml += '  <url>\n';
      xml += `    <loc>${pageUrl(lang, page)}</loc>\n`;
      if (mod) xml += `    <lastmod>${mod}</lastmod>\n`;

      // Add xhtml:link alternates
      for (const altLang of ALL_LANGS) {
        xml += `    <xhtml:link rel="alternate" hreflang="${altLang}" href="${pageUrl(altLang, page)}"/>\n`;
      }
      xml += `    <xhtml:link rel="alternate" hreflang="x-default" href="${pageUrl('en', page)}"/>\n`;
      xml += '  </url>\n';
    }
  }

  // These pages sit outside the locale build: English only, or English plus hand-built locales
  for (const [page, extraLocales] of [['media.html', []], ['statement.html', ['ar']]]) {
    const urls = [['en', `${SITE_URL}/${page}`, page]]
      .concat(extraLocales.map(l => [l, `${SITE_URL}/${l}/${page}`, `${l}/${page}`]));
    for (const [, loc, file] of urls) {
      const mod = lastModified(file);
      xml += '  <url>\n';
      xml += `    <loc>${loc}</loc>\n`;
      if (mod) xml += `    <lastmod>${mod}</lastmod>\n`;
      for (const [altLang, altLoc] of urls) {
        xml += `    <xhtml:link rel="alternate" hreflang="${altLang}" href="${altLoc}"/>\n`;
      }
      xml += `    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE_URL}/${page}"/>\n`;
      xml += '  </url>\n';
    }
  }

  xml += '</urlset>\n';
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), xml, 'utf8');
  console.log('  ✓ Generated sitemap.xml');
}

function generateRobotsTxt() {
  const content = `User-agent: *
Allow: /

Sitemap: ${SITE_URL}/sitemap.xml
`;
  fs.writeFileSync(path.join(ROOT, 'robots.txt'), content, 'utf8');
  console.log('  ✓ Generated robots.txt');
}

// Run
build();
