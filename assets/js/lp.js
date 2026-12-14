/**
 * 広告用ランディングページ（/lp/ の 2 枚）のスマホ固定バー。
 *
 * 最初の画面を過ぎたらバーを出し、相談のボタン（data-lp-cta）・最後の案内・
 * フッターが見えている間は隠す。外部への通信・保存・計測はしない。
 */
(function () {
  'use strict';

  var bar = document.getElementById('lp-sticky-cta');
  var firstView = document.getElementById('lp-fv');
  if (!bar || !firstView || typeof IntersectionObserver !== 'function') return;

  // バーを出してはいけない場所: ページ内の相談ボタンと共通フッター
  var blockers = Array.prototype.slice.call(document.querySelectorAll('[data-lp-cta]'));
  var footer = document.querySelector('footer.footer');
  if (footer) blockers.push(footer);

  // 最初の画面が見えているか（初期値は true）と、見えている相談ブロックの集合
  var firstViewVisible = true;
  var visibleBlockers = new Set();

  function update() {
    bar.classList.toggle('is-visible', !firstViewVisible && visibleBlockers.size === 0);
  }

  var firstViewObserver = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      firstViewVisible = entry.isIntersecting;
    });
    update();
  });
  firstViewObserver.observe(firstView);

  var blockerObserver = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (entry.isIntersecting) visibleBlockers.add(entry.target);
      else visibleBlockers.delete(entry.target);
    });
    update();
  });
  blockers.forEach(function (element) {
    blockerObserver.observe(element);
  });
})();
