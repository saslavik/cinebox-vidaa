(function () {
  'use strict';

  var sample = document.getElementById('sample');
  var mint = document.getElementById('mint');
  var blue = document.getElementById('blue');
  var gold = document.getElementById('gold');
  var rose = document.getElementById('rose');
  var selected = mint;

  [mint, blue, gold, rose].forEach(function (button) {
    button.addEventListener('click', function () {
      selected.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      selected = button;
      sample.className = 'sample ' + button.id;
      sample.textContent = 'Цвет: ' + button.getAttribute('data-color');
    });
  });

  window.TvRemote.bind([[mint, blue], [gold, rose]], function (code, back) {
    if (!back) {
      return false;
    }
    if (window.location.search === '?preview=1') {
      window.location.replace('/installer/');
    } else {
      window.close();
      document.getElementById('demo-hint').textContent =
        'Если окно осталось открытым, нажмите Home на пульте.';
    }
    return true;
  });
}());
