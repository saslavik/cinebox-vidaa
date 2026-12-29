(function () {
  'use strict';

  var origin = window.location.protocol + '//' + window.location.host;
  var app = {
    id: 'cinebox_vidaa_test_debug',
    name: 'Cinebox TV Test',
    url: origin + '/app/',
    icon: origin + '/app/icon.png'
  };
  var installApi = 'Hisense_installApp';
  var uninstallApi = 'Hisense_uninstallApp';
  var listApi = 'Hisense_getInstalledApps';
  var systemApis = ['Hisense_GetBrand', 'Hisense_GetModelName', 'Hisense_GetFirmWareVersion', 'Hisense_GetCountryCode'];
  var timeoutMs = 10000;
  var busy = false;

  var diagnoseButton = document.getElementById('diagnose');
  var checkButton = document.getElementById('check');
  var installButton = document.getElementById('install');
  var uninstallButton = document.getElementById('uninstall');
  var previewButton = document.getElementById('preview');
  var operation = document.getElementById('operation');
  var status = document.getElementById('status');
  var logPanel = document.getElementById('log');
  var lastAction = diagnoseButton;
  var entries = [];

  function describe(value) {
    if (typeof value === 'undefined' || value instanceof Error) {
      return String(value);
    }
    try {
      return JSON.stringify(value) || String(value);
    } catch (error) {
      return String(value);
    }
  }

  function log(message) {
    var reading = document.activeElement === logPanel;
    var scrollTop = logPanel.scrollTop;
    var atEnd = logPanel.scrollHeight - logPanel.clientHeight - scrollTop < 4;
    var line = '[' + new Date().toISOString().slice(11, 23) + ' UTC] ' + message;
    entries.push(line);
    if (entries.length > 120) {
      entries.shift();
    }
    logPanel.textContent = entries.join('\n');
    logPanel.scrollTop = !reading || atEnd ? logPanel.scrollHeight : scrollTop;
  }

  window.addEventListener('error', function (event) {
    log('Ошибка страницы: ' + (event.message || 'ошибка ресурса') +
      (event.filename ? ' (' + event.filename + ':' + event.lineno + ')' : ''));
  });

  function available(name) {
    return typeof window[name] === 'function';
  }

  function updateControls() {
    checkButton.setAttribute('aria-disabled', String(busy || !available(listApi)));
    installButton.setAttribute('aria-disabled', String(busy || !available(installApi)));
    uninstallButton.setAttribute('aria-disabled', String(busy || !available(uninstallApi)));
  }

  function showMissingList() {
    if (!available(installApi) && !available(uninstallApi)) {
      status.textContent = 'Браузер не предоставил API установки и удаления. Тест доступен по кнопке «Открыть тест».';
    } else {
      status.textContent = 'API списка приложений недоступен. Проверьте наличие плитки в разделе приложений VIDAA.';
    }
  }

  function diagnose() {
    var ua = navigator.userAgent;
    var chromium = /\b(?:Chrome|Chromium)\/([\d.]+)/i.exec(ua);
    var webkit = /\bAppleWebKit\/([\d.]+)/i.exec(ua);
    var features = ['JSON', 'XMLHttpRequest', 'localStorage', 'Promise', 'fetch'];
    log('Страница: ' + window.location.href);
    log('User-Agent: ' + ua);
    log('Маркеры UA: Chrome/Chromium ' + (chromium ? chromium[1] : '—') +
      ', AppleWebKit ' + (webkit ? webkit[1] : '—') + ', SRAF ' + /\bSRAF\b/i.test(ua));
    log('Размер окна: ' + window.innerWidth + ' × ' + window.innerHeight +
      '; экран: ' + screen.width + ' × ' + screen.height);
    log('Возможности: ' + features.map(function (name) {
      try {
        return name + '=' + typeof window[name];
      } catch (error) {
        return name + '=' + String(error);
      }
    }).join(', '));
    [installApi, uninstallApi, listApi].concat(systemApis).forEach(function (name) {
      log(name + ': ' + typeof window[name]);
      if (systemApis.indexOf(name) !== -1 && available(name)) {
        try {
          log(name + '() → ' + describe(window[name]()));
        } catch (error) {
          log(name + '(): исключение ' + describe(error));
        }
      }
    });
    log('App ID: ' + app.id + '; URL: ' + app.url + '; PNG: ' + app.icon);
    updateControls();
    if (!busy) {
      operation.textContent = 'API на этом адресе · установка: ' + (available(installApi) ? 'есть' : 'нет') +
        ' · удаление: ' + (available(uninstallApi) ? 'есть' : 'нет') +
        ' · список: ' + (available(listApi) ? 'есть' : 'нет');
    }
    if (!available(listApi)) {
      showMissingList();
    }
  }

  // A late callback is useful in the log, but must not change the result of a newer operation.
  function invoke(name, args, callback, parseReturn) {
    var finished = false;
    var timer = window.setTimeout(function () {
      log(name + ': callback не получен за ' + timeoutMs / 1000 + ' с.');
      finish('timeout', []);
    }, timeoutMs);

    function finish(kind, values) {
      if (finished) {
        return;
      }
      finished = true;
      window.clearTimeout(timer);
      window.setTimeout(function () { callback(kind, values); }, 0);
    }

    log(name + '(' + (args.length ? args.map(describe).join(', ') + ', ' : '') + 'callback)');
    try {
      var returned = window[name].apply(window, args.concat(function () {
        var values = Array.prototype.slice.call(arguments);
        log(name + ': ' + (finished ? 'поздний/повторный ' : '') + 'callback (' +
          (name === listApi && values.length ? 'аргументов: ' + values.length : values.map(describe).join(', ')) + ')');
        finish('callback', values);
      }));
      var parsed = parseReturn ? parseReturn(returned) : null;
      var returnedSummary = describe(returned);
      if (name === listApi && (parsed || (returned && typeof returned === 'object'))) {
        returnedSummary = '(объект/список)';
      }
      log(name + ': возврат ' + returnedSummary);
      if (parsed) {
        finish('return', [parsed]);
      }
    } catch (error) {
      log(name + ': исключение ' + describe(error));
      finish('exception', [error]);
    }
  }

  function unpackList(value) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch (error) {
        return null;
      }
    }
    if (value && Array.isArray(value.AppInfo)) {
      return value.AppInfo;
    }
    return Array.isArray(value) ? value : null;
  }

  function entryId(entry) {
    return entry && (entry.AppId || entry.AppID || entry.appId || entry.appid || entry.Id || entry.id);
  }

  function readStatus(done) {
    if (!available(listApi)) {
      log(listApi + ': функция недоступна на этом адресе.');
      showMissingList();
      done();
      return;
    }

    status.textContent = 'Чтение списка приложений…';
    invoke(listApi, [], function (kind, values) {
      var list = null;
      if (kind === 'return' || (kind === 'callback' && values.length === 1)) {
        list = unpackList(values[0]);
      } else if (kind === 'callback' && values.length > 1) {
        if (values[0] == null || values[0] === 0 || values[0] === false) {
          list = unpackList(values[1]);
        } else {
          log(listApi + ': ошибка в ответе ' + describe(values[0]));
        }
      }

      var summary = 'Статус неизвестен. Проверьте плитку в разделе приложений VIDAA.';
      if (list) {
        log(listApi + ': записей в списке ' + list.length + '.');
        if (list.some(function (entry) { return entryId(entry) === app.id; })) {
          summary = 'Установлено · найден ID ' + app.id;
        } else if (list.every(function (entry) {
          var id = entryId(entry);
          return (typeof id === 'string' && id.length > 0) || typeof id === 'number';
        })) {
          summary = 'Не установлено · ID отсутствует в списке';
        } else {
          log(listApi + ': в списке есть записи без распознаваемого ID.');
        }
      } else if (kind === 'callback') {
        log(listApi + ': формат списка не распознан.');
      }
      status.textContent = summary;
      log(summary);
      done();
    }, unpackList);
  }

  function setBusy(value) {
    busy = value;
    updateControls();
  }

  function finishRequest() {
    setBusy(false);
  }

  function changeApp(installing) {
    var name = installing ? installApi : uninstallApi;
    if (busy || !available(name)) {
      return;
    }
    var action = installing ? 'Установка' : 'Удаление';
    var args = installing ? [app.id, app.name, app.icon, app.icon, app.icon, app.url, 'store'] : [app.id];
    setBusy(true);
    operation.textContent = action + '…';
    status.textContent = 'Ожидание ответа VIDAA…';
    invoke(name, args, function (kind, values) {
      var result = values[0];
      var summary = 'результат не подтверждён';
      if (kind === 'callback' && values.length === 1) {
        if (result === 0 || result === false || result === 1 || result === true) {
          var success = installing ? result === 0 || result === false : result === 1 || result === true;
          summary = success ? 'callback сообщил об успехе' : 'callback сообщил об отказе';
        } else if (typeof result === 'number' && installing) {
          summary = 'callback вернул код ошибки ' + result;
        }
      } else if (kind === 'exception') {
        summary = 'API выбросил исключение';
      }
      operation.textContent = action + ' · ' + summary;
      log(operation.textContent);
      readStatus(finishRequest);
    });
  }

  var actions = [diagnoseButton, checkButton, installButton, uninstallButton, previewButton];
  actions.forEach(function (control) {
    control.addEventListener('focus', function () { lastAction = control; });
  });
  diagnoseButton.addEventListener('click', diagnose);
  checkButton.addEventListener('click', function () {
    if (!busy && available(listApi)) {
      setBusy(true);
      readStatus(finishRequest);
    }
  });
  installButton.addEventListener('click', function () { changeApp(true); });
  uninstallButton.addEventListener('click', function () { changeApp(false); });

  window.TvRemote.bind([actions, [logPanel]], function (code, back, control) {
    if (control !== logPanel || document.activeElement !== logPanel) {
      return false;
    }
    if (back) {
      lastAction.focus();
      return true;
    }
    if (code === 38 || code === 40) {
      logPanel.scrollTop += code === 38 ? -48 : 48;
      return true;
    }
    return false;
  });
  diagnose();
}());
