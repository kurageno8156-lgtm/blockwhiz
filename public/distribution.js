// BlockWhiz 配布ページ: プラットフォーム自動判別 + お問い合わせ（FormSubmit）
// ユーザーレビューは GitHub Discussions に誘導する（distribution.html のリンクのみ。
// サイト側で投稿内容を収集・改変しない設計）。
(function () {
  'use strict';

  // ---- デバイス/OS判定 + 推奨ダウンロード表示 ----
  // UA・navigator.platform・User-Agent Client Hints (navigator.userAgentData) を
  // 組み合わせて判定する。指紋採取・外部サービス・位置情報は一切使用しない。
  (function initPlatformOptimizer() {
    var BASE = 'https://github.com/kurageno8156-lgtm/blockwhiz/releases/download/v1.8.0/';
    var V = '1.8.0';
    var LINKS = {
      winSetup: BASE + 'BlockWhiz-Setup-' + V + '-win-x64.exe',
      winPortable: BASE + 'BlockWhiz-' + V + '-win-x64-portable.exe',
      lx64: {
        appimage: BASE + 'BlockWhiz-' + V + '-linux-x64.AppImage',
        appimageSha: BASE + 'BlockWhiz-' + V + '-linux-x64.AppImage.sha256',
        deb: BASE + 'BlockWhiz-' + V + '-linux-x64.deb',
        debSha: BASE + 'BlockWhiz-' + V + '-linux-x64.deb.sha256',
        tar: BASE + 'BlockWhiz-' + V + '-linux-x64.tar.gz',
        tarSha: BASE + 'BlockWhiz-' + V + '-linux-x64.tar.gz.sha256'
      },
      larm64: {
        appimage: BASE + 'BlockWhiz-' + V + '-linux-arm64.AppImage',
        appimageSha: BASE + 'BlockWhiz-' + V + '-linux-arm64.AppImage.sha256',
        tar: BASE + 'BlockWhiz-' + V + '-linux-arm64.tar.gz',
        tarSha: BASE + 'BlockWhiz-' + V + '-linux-arm64.tar.gz.sha256'
      }
    };
    var OS_LABEL = { windows: 'Windows', linux: 'Linux', macos: 'macOS', android: 'Android', ios: 'iPhone / iPad' };
    var OS_ORDER = ['windows', 'linux', 'macos', 'android', 'ios'];

    function detectLinuxArch(ua, uaPlatform) {
      var s = ua + ' ' + uaPlatform;
      if (/aarch64|arm64|armv8|armv7/.test(s)) return 'arm64';
      if (/x86_64|amd64|\bx64\b|i[3-6]86/.test(s)) return 'x64';
      return null; // 判定不能 → 既定は x64、手動切替を案内
    }

    function detectEnv() {
      var nav = window.navigator || {};
      var ua = (nav.userAgent || '').toLowerCase();
      var uaPlatform = nav.platform ? String(nav.platform).toLowerCase() : '';
      var uad = nav.userAgentData || null;
      var uadPlatform = uad && uad.platform ? String(uad.platform).toLowerCase() : '';
      var touch = nav.maxTouchPoints || 0;

      // iPadOS 13+ は UA が Macintosh を名乗り MacIntel+タッチとして報告される
      var isIpadOS = /macintosh|mac os x/.test(ua) && uaPlatform === 'macintel' && touch > 1 && !/iphone|ipad|ipod/.test(ua);
      // Android の UA は "Linux" を含むため最初に判定
      if (/android/.test(ua) || uadPlatform === 'android') return { os: 'android', mobile: true };
      if (/iphone|ipad|ipod/.test(ua) || isIpadOS) return { os: 'ios', mobile: true };
      // Chrome OS は専用アセットがないため「不明」扱い（全一覧を表示）
      if (uadPlatform === 'chrome os' || /cros/.test(ua)) return { os: 'unknown', mobile: false };
      if (uadPlatform === 'windows' || /windows/.test(ua) || /\bwin(dows)?\b/.test(uaPlatform)) return { os: 'windows', mobile: false };
      if (uadPlatform === 'macos' || /mac os x|macintosh/.test(ua) || /\bmac/.test(uaPlatform)) return { os: 'macos', mobile: false };
      if (uadPlatform === 'linux' || /linux/.test(ua) || /linux/.test(uaPlatform)) {
        return { os: 'linux', arch: detectLinuxArch(ua, uaPlatform), mobile: false };
      }
      return { os: 'unknown', mobile: false };
    }

    var detected = detectEnv();
    var state = {
      os: OS_ORDER.indexOf(detected.os) >= 0 ? detected.os : null,
      arch: detected.arch === 'arm64' ? 'arm64' : 'x64',
      archUnknown: detected.os === 'linux' && !detected.arch,
      manual: false
    };

    var panel = document.getElementById('recommended-panel');
    var recOsName = document.getElementById('rec-os-name');
    var recNote = document.getElementById('rec-note');
    var recLinks = document.getElementById('rec-links');
    var osSwitcher = document.getElementById('os-switcher');
    var archSwitcher = document.getElementById('arch-switcher');
    var detectNote = document.getElementById('platform-detect-note');
    var cards = document.querySelectorAll('.platform-card');

    function el(tag, cls, text) {
      var n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    }

    function dlAnchor(href, title, sub) {
      var a = el('a', 'download-button');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.innerHTML = '<path d="M12 3v11m0 0 4-4m-4 4-4-4M5 16v3h14v-3"/>';
      var span = el('span');
      span.appendChild(el('strong', null, title));
      span.appendChild(el('small', null, sub));
      a.appendChild(svg); a.appendChild(span); a.appendChild(el('span', 'button-arrow', '↗'));
      return a;
    }

    function altLink(href, text) {
      var a = el('a', 'platform-alt-link', text);
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      return a;
    }

    function shaLinks(prefix, set) {
      var wrap = el('div', 'rec-alt');
      wrap.appendChild(el('span', null, 'SHA256: '));
      Object.keys(set).forEach(function (k) {
        wrap.appendChild(altLink(set[k].sha, set[k].label));
      });
      return wrap;
    }

    function renderLinks() {
      recLinks.textContent = '';
      var os = state.os;
      if (os === 'windows') {
        recLinks.appendChild(dlAnchor(LINKS.winSetup, 'Download for Windows (Setup)', 'BlockWhiz-Setup-' + V + '-win-x64.exe — x64・最新版'));
        var alt = el('div', 'rec-alt');
        alt.appendChild(altLink(LINKS.winPortable, '📦 ポータブル版（インストール不要）: BlockWhiz-' + V + '-win-x64-portable.exe'));
        recLinks.appendChild(alt);
        recNote.textContent = 'Windows 10 / 11（64bit）向けです。ARM64機は x64 エミュレーションで動作します。SmartScreen警告が出た場合はカード内の手順を参照してください。';
      } else if (os === 'linux') {
        var set = state.arch === 'arm64' ? LINKS.larm64 : LINKS.lx64;
        var label = state.arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
        recLinks.appendChild(dlAnchor(set.appimage, 'Download for Linux ' + state.arch, 'BlockWhiz-' + V + '-' + label + '.AppImage'));
        var alt2 = el('div', 'rec-alt');
        if (state.arch === 'x64') alt2.appendChild(altLink(set.deb, '.deb（apt/dpkg）'));
        alt2.appendChild(altLink(set.tar, 'ポータブル tar.gz（Node.js直起動）'));
        recLinks.appendChild(alt2);
        var shaSet = state.arch === 'arm64'
          ? { appimage: { sha: LINKS.larm64.appimageSha, label: 'AppImage' }, tar: { sha: LINKS.larm64.tarSha, label: 'tar.gz' } }
          : { appimage: { sha: LINKS.lx64.appimageSha, label: 'AppImage' }, deb: { sha: LINKS.lx64.debSha, label: 'deb' }, tar: { sha: LINKS.lx64.tarSha, label: 'tar.gz' } };
        recLinks.appendChild(shaLinks('', shaSet));
        recNote.textContent = (state.arch === 'arm64'
          ? 'ARM64（aarch64）向けです。deb パッケージは x64 のみ提供しています。'
          : 'x64（x86_64）向けです。') + ' Ubuntu 22.04+ / Debian 12+ / Fedora 40+ を想定。CPUアーキテクチャが違う場合は上の切替で変更できます。';
      } else if (os === 'macos') {
        var m = el('p', 'rec-note-inline', 'macOS 版は現在準備中です（署名・公証の手続き中）。公開までお待ちください。');
        recLinks.appendChild(m);
        var malt = el('div', 'rec-alt');
        malt.appendChild(el('span', null, 'それまでは PC 版をご利用いただけます: '));
        malt.appendChild(altLink(LINKS.winSetup, 'Windows 版'));
        malt.appendChild(altLink(LINKS.lx64.appimage, 'Linux x64 AppImage'));
        recLinks.appendChild(malt);
        recNote.textContent = 'macOS 版は近日公開予定です。';
      } else if (os === 'android' || os === 'ios') {
        var p = el('p', 'rec-note-inline', (OS_LABEL[os]) + ' 版は現在検討中です。BlockWhiz は PC 向けアプリのため、スマートフォンではダッシュボードの閲覧のみを想定しています。');
        recLinks.appendChild(p);
        recNote.textContent = 'PC 版（Windows / Linux）は上のOS切替または下のカードからダウンロードできます。';
      } else {
        // 不明な環境: 全OSのダウンロード一覧
        recLinks.appendChild(dlAnchor(LINKS.winSetup, 'Windows (x64) — Setup', 'BlockWhiz-Setup-' + V + '-win-x64.exe'));
        recLinks.appendChild(dlAnchor(LINKS.winPortable, 'Windows (x64) — Portable', 'BlockWhiz-' + V + '-win-x64-portable.exe'));
        recLinks.appendChild(dlAnchor(LINKS.lx64.appimage, 'Linux x64 — AppImage', 'BlockWhiz-' + V + '-linux-x64.AppImage'));
        recLinks.appendChild(dlAnchor(LINKS.lx64.deb, 'Linux x64 — deb', 'BlockWhiz-' + V + '-linux-x64.deb'));
        recLinks.appendChild(dlAnchor(LINKS.lx64.tar, 'Linux x64 — tar.gz', 'BlockWhiz-' + V + '-linux-x64.tar.gz'));
        recLinks.appendChild(dlAnchor(LINKS.larm64.appimage, 'Linux ARM64 — AppImage', 'BlockWhiz-' + V + '-linux-arm64.AppImage'));
        recLinks.appendChild(dlAnchor(LINKS.larm64.tar, 'Linux ARM64 — tar.gz', 'BlockWhiz-' + V + '-linux-arm64.tar.gz'));
        recNote.textContent = 'お使いのOSを自動判定できませんでした。上のOS切替で絞り込むか、全ダウンロード一覧からお選びください。';
      }
    }

    function renderSwitcher() {
      osSwitcher.textContent = '';
      OS_ORDER.forEach(function (os) {
        var b = el('button', null, OS_LABEL[os]);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(state.os === os));
        b.addEventListener('click', function () {
          state.os = os;
          state.manual = true;
          render();
        });
        osSwitcher.appendChild(b);
      });
    }

    function renderArchSwitcher() {
      archSwitcher.hidden = state.os !== 'linux';
      if (state.os !== 'linux') return;
      Array.prototype.forEach.call(archSwitcher.querySelectorAll('button'), function (b) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-arch') === state.arch));
      });
    }

    function highlightCards() {
      cards.forEach(function (card) {
        var os = card.getAttribute('data-os');
        var active = state.os && os === state.os;
        card.classList.toggle('recommended', !!active);
        var badge = card.querySelector('.badge');
        if (!badge) return;
        if (active && os === 'windows') badge.textContent = 'あなたのOS・利用可能';
        else if (active && os === 'linux') badge.textContent = 'あなたのOS・v' + V + ' 利用可能';
        else if (active) badge.textContent = 'あなたのOS（近日公開）';
      });
    }

    function render() {
      renderSwitcher();
      renderArchSwitcher();
      renderLinks();
      highlightCards();
      if (recOsName) {
        if (state.os) {
          recOsName.textContent = OS_LABEL[state.os] + (state.os === 'linux' ? '（' + state.arch.toUpperCase() + '）' : '') + (state.manual ? ' — 手動選択' : ' — 検出');
        } else {
          recOsName.textContent = '判定不能 — 全ダウンロード一覧を表示中';
        }
      }
      if (state.archUnknown && state.os === 'linux' && !state.manual) {
        recNote.textContent += ' CPUアーキテクチャは自動判定できませんでした。x64 / ARM64 を手動で選択してください。';
      }
      if (detectNote) {
        if (detected.os && OS_LABEL[detected.os]) {
          var extra = detected.os === 'linux' && detected.arch ? '（' + detected.arch.toUpperCase() + '）' : '';
          detectNote.textContent = 'あなたのOSは ' + OS_LABEL[detected.os] + extra + ' と判定されました。' +
            (state.manual ? '表示は手動選択に切り替わっています。' : '');
        } else {
          detectNote.textContent = 'あなたの環境を自動判別できませんでした。下の一覧からお使いのOSを選んでください。';
        }
      }
    }

    Array.prototype.forEach.call(archSwitcher.querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () {
        state.arch = b.getAttribute('data-arch') === 'arm64' ? 'arm64' : 'x64';
        render();
      });
    });

    if (panel) {
      panel.hidden = false;
      render();
    }
  })();

  // ---- お問い合わせフォーム（FormSubmit → kurageno8156@gmail.com 固定）----
  var FORMSUBMIT_ENDPOINT = 'https://formsubmit.co/ajax/kurageno8156@gmail.com';

  function postViaFormSubmit(fields) {
    return fetch(FORMSUBMIT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(Object.assign({ _subject: 'BlockWhiz', _template: 'table' }, fields))
    }).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || data.success !== 'true') {
          var msg = (data && data.message) || 'HTTP ' + res.status;
          if (/activation/i.test(msg)) {
            var err = new Error(msg);
            err.code = 'FORMSUBMIT_NEEDS_ACTIVATION';
            throw err;
          }
          throw new Error(msg);
        }
        return data;
      });
    });
  }

  function activationHint() {
    return 'フォーム送信には初回アクティベーションが必要です。kurageno8156@gmail.com に届いた「Activate Form」メールのリンクをクリックしてください。';
  }

  function showFormStatus(el, text, ok) {
    if (!el) return;
    el.textContent = text;
    el.style.color = ok ? '#4ade80' : '#f87171';
  }

  var contactForm = document.getElementById('contact-form');
  if (contactForm) {
    var contactStatus = document.getElementById('contact-status');
    contactForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = (document.getElementById('contact-name') || {}).value || '';
      var message = (document.getElementById('contact-message') || {}).value || '';
      if (!message.trim()) return;
      var submitBtn = contactForm.querySelector('.review-submit');
      if (submitBtn) submitBtn.disabled = true;
      showFormStatus(contactStatus, '送信中…', true);
      postViaFormSubmit({
        _subject: 'BlockWhiz お問い合わせ - ' + (name.trim() || '匿名'),
        name: name.trim() || '（未入力）',
        message: message.trim()
      }).then(function () {
        if (submitBtn) submitBtn.disabled = false;
        contactForm.reset();
        showFormStatus(contactStatus, '送信しました。ご連絡ありがとうございます！', true);
      }).catch(function (error) {
        if (submitBtn) submitBtn.disabled = false;
        showFormStatus(contactStatus, (error && error.code === 'FORMSUBMIT_NEEDS_ACTIVATION' ? activationHint() : '送信に失敗しました: ' + (error && error.message ? error.message : error)), false);
      });
    });
  }

  // ---- レビュー機能 ----
  // レビュー投稿・閲覧は GitHub Discussions 側で行う（distribution.html のリンク）。
  // サイト側では投稿フォーム・外部サービスを持たない。

  // ---- 最新バージョン表示（アプリ内蔵サーバー経由でのみ取得可能）----
  (function initVersionBadge() {
    var note = document.getElementById('latest-version-note');
    var el = document.getElementById('latest-version');
    if (!note || !el) return;
    fetch('api/version', { headers: { 'Accept': 'application/json' } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (data && data.version) {
          el.textContent = 'v' + data.version;
          note.hidden = false;
        }
      })
      .catch(function () { /* 静的ホスティングでは非表示のまま */ });
  })();

  // ---- 「BlockWhiz 検索結果」セクション ----
  // Google Custom Search（CSE）の cx が URL パラメータ ?cse_cx=... で指定された場合は
  // 公式の検索結果ウィジェットを埋め込む。未指定の場合は、主要な検索リンクと
  // 公式情報（GitHub / リリース / 配布ページ）をカード形式で表示する。
  (function initSearchResults() {
    var fallback = document.getElementById('search-results-fallback');
    var cseContainer = document.getElementById('cse-container');
    if (!fallback && !cseContainer) return;

    var params = new URLSearchParams(window.location.search);
    var cx = params.get('cse_cx') || window.CRAFTMATE_CSE_CX || '';

    if (cx && cseContainer) {
      cseContainer.hidden = false;
      var script = document.createElement('script');
      script.src = 'https://cse.google.com/cse.js?cx=' + encodeURIComponent(cx);
      script.onload = function () {
        if (window.google && window.google.search) {
          window.google.search.cse.element.render({
            div: 'cse-container',
            results: 'cse-container',
            tag: 'search-results-fallback'
          });
        }
      };
      document.head.appendChild(script);
      return;
    }

    var cards = [
      {
        title: 'BlockWhiz — GitHub リポジトリ',
        url: 'https://github.com/kurageno8156-lgtm/blockwhiz',
        desc: 'ソースコード・Issue・リリース情報。BlockWhiz の公式リポジトリです。'
      },
      {
        title: 'Releases — 最新版ダウンロード',
        url: 'https://github.com/kurageno8156-lgtm/blockwhiz/releases/latest',
        desc: 'Windows / Linux / macOS 向けの最新インストーラーとポータブル版。'
      },
      {
        title: '配布ページ（このページ）',
        url: 'distribution.html',
        desc: 'BlockWhiz の機能紹介・使い方・ユーザーレビュー。'
      }
    ];

    if (fallback) {
      cards.forEach(function (c) {
        var a = document.createElement('a');
        a.className = 'search-result-card';
        a.href = c.url;
        a.target = '_blank';
        a.rel = 'noopener';
        var t = document.createElement('div');
        t.className = 'search-result-title';
        t.textContent = c.title;
        var u = document.createElement('div');
        u.className = 'search-result-url';
        u.textContent = c.url;
        var d = document.createElement('div');
        d.className = 'search-result-desc';
        d.textContent = c.desc;
        a.appendChild(t); a.appendChild(u); a.appendChild(d);
        fallback.appendChild(a);
      });
      var note = document.createElement('p');
      note.className = 'search-results-note';
      note.textContent = '※ Google 検索結果の直接埋め込みには Custom Search API キーが必要です。上の検索リンクから各検索エンジンで「BlockWhiz」を検索できます。';
      fallback.appendChild(note);
    }

    var form = document.getElementById('craftmate-search');
    var input = document.getElementById('craftmate-search-input');
    if (form && input) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var q = (input.value || 'BlockWhiz').trim() || 'BlockWhiz';
        window.open('https://www.google.com/search?q=' + encodeURIComponent(q), '_blank', 'noopener');
      });
    }
  })();
})();
