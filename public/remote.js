(function () {
  'use strict';

  function bind(rows, handleKey) {
    var row = 0;
    var column = 0;

    rows.forEach(function (controls, rowIndex) {
      controls.forEach(function (control, columnIndex) {
        control.addEventListener('focus', function () {
          row = rowIndex;
          column = columnIndex;
        });
      });
    });

    document.addEventListener('keydown', function (event) {
      var code = event.keyCode || event.which;
      var back = code === 8 || code === 27 || code === 461 ||
        (code > 0 && (code === window.VK_BACK || code === window.VK_BACK_SPACE));
      var control = rows[row][column];
      if (handleKey && handleKey(code, back, control)) {
        event.preventDefault();
        return;
      }

      if (code === 13 && document.activeElement === control && control.tagName !== 'PRE') {
        event.preventDefault();
        if (!event.repeat && control.getAttribute('aria-disabled') !== 'true') {
          control.click();
        }
        return;
      }

      var nextRow = row;
      var nextColumn = column;
      switch (code) {
        case 37: nextColumn -= 1; break;
        case 38: nextRow -= 1; break;
        case 39: nextColumn += 1; break;
        case 40: nextRow += 1; break;
        default: return;
      }
      event.preventDefault();
      nextRow = Math.max(0, Math.min(nextRow, rows.length - 1));
      nextColumn = Math.max(0, Math.min(nextColumn, rows[nextRow].length - 1));
      rows[nextRow][nextColumn].focus();
    });

    rows[0][0].focus();
  }

  window.TvRemote = { bind: bind };
}());
