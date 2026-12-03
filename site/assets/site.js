/* RightHTML landing page (style shared with RightMD). Optional: the page reads fine without it. */
(function () {
  'use strict';
  var doc = document;
  var root = doc.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var zh = (root.lang || '').indexOf('zh') === 0;

  /* ---- copy buttons ---- */
  function fallbackCopy(text) {
    var ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    doc.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
    doc.body.removeChild(ta);
    return ok ? Promise.resolve() : Promise.reject(new Error('copy failed'));
  }
  Array.prototype.forEach.call(doc.querySelectorAll('[data-copy]'), function (btn) {
    var label = btn.querySelector('.label');
    var idle = label ? label.textContent : '';
    var timer;
    btn.addEventListener('click', function () {
      var text = btn.getAttribute('data-copy');
      var p = navigator.clipboard && window.isSecureContext
        ? navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); })
        : fallbackCopy(text);
      p.then(function () {
        btn.setAttribute('data-state', 'done');
        if (label) label.textContent = zh ? '已复制' : 'Copied';
      }, function () {
        if (label) label.textContent = zh ? '请手动复制' : 'Select to copy';
      }).then(function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          btn.removeAttribute('data-state');
          if (label) label.textContent = idle;
        }, 1800);
      });
    });
  });

  /* ---- install tabs: prompt (default) or command; every group on the page switches together ---- */
  var tabGroups = doc.querySelectorAll('[data-tabs]');
  var selectTab = function (name) {
    Array.prototype.forEach.call(tabGroups, function (g) {
      var active = null;
      Array.prototype.forEach.call(g.querySelectorAll('[role="tab"]'), function (t) {
        var on = t.getAttribute('data-tab') === name;
        t.setAttribute('aria-selected', on ? 'true' : 'false');
        t.tabIndex = on ? 0 : -1;
      });
      Array.prototype.forEach.call(g.querySelectorAll('[data-panel]'), function (p) {
        var on = p.getAttribute('data-panel') === name;
        p.hidden = !on;
        if (on && p.hasAttribute('data-copy-text')) active = p;
      });
      var sync = g.querySelector('[data-copy-sync]');
      if (sync && active) sync.setAttribute('data-copy', active.getAttribute('data-copy-text'));
    });
  };
  Array.prototype.forEach.call(tabGroups, function (g) {
    var tabs = g.querySelectorAll('[role="tab"]');
    Array.prototype.forEach.call(tabs, function (t, i) {
      t.addEventListener('click', function () { selectTab(t.getAttribute('data-tab')); });
      t.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        var next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        selectTab(next.getAttribute('data-tab'));
        next.focus();
        e.preventDefault();
      });
    });
  });

  /* ---- phones: fold the terminal's global command and flags, and the open FAQ item (both stay open without JS) ---- */
  if (window.matchMedia && window.matchMedia('(max-width: 640px)').matches) {
    Array.prototype.forEach.call(doc.querySelectorAll('.term .more'), function (d) { d.open = false; });
    // and the FAQ starts closed: the questions read as a list
    Array.prototype.forEach.call(doc.querySelectorAll('.faq details[open]'), function (d) { d.open = false; });
  }

  /* ---- list stagger: reveal once when a group enters the viewport ---- */
  var groups = doc.querySelectorAll('[data-stagger]');
  Array.prototype.forEach.call(groups, function (g) {
    Array.prototype.forEach.call(g.children, function (c, i) { c.style.setProperty('--i', i); });
  });
  if (!reduce && 'IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { rootMargin: '0px 0px -4% 0px', threshold: 0.01 });
    Array.prototype.forEach.call(groups, function (g) { io.observe(g); });
  } else {
    Array.prototype.forEach.call(groups, function (g) { g.classList.add('in'); });
  }
  window.addEventListener('beforeprint', function () {
    Array.prototype.forEach.call(groups, function (g) { g.classList.add('in'); });
  });

  /* ---- demo: under reduced motion the video waits for the visitor (without JS it autoplays, muted) ---- */
  var video = doc.querySelector('.demo-media video');
  if (video && reduce) {
    video.removeAttribute('autoplay');
    video.autoplay = false;
    video.pause();
    video.controls = true;
  }

  /* ---- hero background: one static frame of Predictive Arc (MIT, Canvas 2D), terracotta ink ---- */
  var canvas = doc.querySelector('.hero-arc');
  if (canvas && canvas.getContext) {
    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
    var draw = function () {
      var w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      var ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      var ctx = canvas.getContext('2d');
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      var isDark = dark && dark.matches;
      var rgb = isDark ? [224, 130, 96] : [166, 67, 36];
      var spacing = 7, dot = 3.2, time = 1.7;
      var centerX = w * 0.62;
      var peakY = h * 0.2;
      var archW = w * 1.5;
      var archH = h * 0.75;
      for (var x = 0; x < w; x += spacing) {
        var nx = (x - centerX) / (archW / 2);
        var curveY = peakY + nx * nx * archH;
        for (var y = 0; y < h; y += spacing) {
          var dist = Math.abs(y - curveY);
          var thick = (110 + (1 - Math.abs(nx)) * 70);
          if (dist >= thick) continue;
          var k = 1 - dist / thick;
          k = k * 0.7 + Math.sin(x * 0.015 + time) * Math.cos(y * 0.02 + time) * 0.3 * k;
          k *= Math.max(0, 1 - Math.pow(Math.abs(nx), 2.5));
          if (k <= 0.04) continue;
          ctx.fillStyle = 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + (0.18 + 0.5 * k).toFixed(3) + ')';
          var s = dot * k;
          ctx.fillRect(x, y, s, s);
        }
      }
    };
    draw();
    var rt;
    window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(draw, 150); });
    if (dark && dark.addEventListener) dark.addEventListener('change', draw);
  }
})();
