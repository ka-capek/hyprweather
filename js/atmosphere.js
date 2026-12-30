(function () {
  'use strict';
  var host = document.querySelector('.sky');
  var query = new URLSearchParams(location.search);
  if (!host || query.has('mock')) return;
  var perf = query.has('perf');
  var frame = document.createElement('iframe');
  frame.src = 'WeatherAnimationLab/dist/index.html?embedded=1' + (perf ? '&perf' : '');
  frame.title = 'Weather background';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  var model = null, ready = false, previewing = false;
  var contacts = WeatherContacts.create(host.closest('.app'));
  // Only local files need a wildcard target. Electron registers app:// as a
  // standard scheme, so keep messages scoped to the app host there.
  var localFile = location.protocol === 'file:';
  var origin = location.protocol === 'app:' ? 'app://' + location.host : location.origin;
  function send(data) { frame.contentWindow?.postMessage(data, localFile ? '*' : origin); }

  var shellVisible = true, visible;
  function sendVisibility() {
    send({ type: 'hyprweather:visibility', visible: visible });
  }
  function syncVisibility() {
    var next = shellVisible && !document.hidden;
    if (visible === next) return;
    visible = next;
    contacts.setVisible(visible);
    sendVisibility();
  }
  document.addEventListener('visibilitychange', syncVisibility);
  window.appVisibility?.onChange(function (next) {
    shellVisible = next !== false;
    syncVisibility();
  });
  syncVisibility();
  frame.addEventListener('load', sendVisibility);

  if (perf) {
    window.hyprweatherPerf = function () {
      return { visible: visible, shellVisible: shellVisible, documentVisible: !document.hidden,
        contacts: contacts.diagnostics(), audio: window.WeatherSound?.getState() };
    };
  }
  window.Atmosphere = {
    diagnostics: function () { return contacts.diagnostics(); },
    isPreviewing: function () { return previewing; },
    returnToLive: function () {
      if (!ready || !previewing) return;
      previewing = false;
      send({ type: 'atmosphere-live' });
    },
    update: function (next) {
      if (next.meta.mock || !Number.isInteger(next.current.weatherCode)) return;
      model = next;
      if (ready) send({ type: 'weather-model', model: model });
    }
  };
  window.addEventListener('message', function (event) {
    if (event.source !== frame.contentWindow) return;
    if (localFile ? event.origin !== 'null' && event.origin !== 'file://' : event.origin !== origin) return;
    if (event.data?.type === 'atmosphere-ready') {
      ready = true;
      sendVisibility();
      if (model) send({ type: 'weather-model', model: model });
    } else if (event.data?.type === 'atmosphere-rendered') {
      frame.classList.add('ready');
      host.closest('.app').classList.add('has-atmosphere');
    } else if (event.data?.type === 'atmosphere-state' && ready) {
      var state = event.data.state || {};
      previewing = Boolean(state.preview);
      contacts.update(state);
      if (window.WeatherSound) window.WeatherSound.setWeather(state);
    } else if (event.data?.type === 'atmosphere-lightning' && ready) {
      if (window.WeatherSound) window.WeatherSound.triggerThunder(event.data);
    } else if (event.data?.type === 'atmosphere-error') {
      previewing = false;
      contacts.clear();
      if (window.WeatherSound) window.WeatherSound.setWeather({});
      ready = false;
      frame.classList.remove('ready');
      host.closest('.app').classList.remove('has-atmosphere');
    }
  });
  window.addEventListener('keydown', function (event) {
    if (!ready || !model || event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (document.querySelector('dialog[open]') || event.target.closest?.('input, textarea, select, [contenteditable="true"], [role="slider"]')) return;
    var step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step) {
      event.preventDefault();
      previewing = true;
      send({ type: 'atmosphere-step', step: step });
    } else if (event.key === 'Escape' && previewing) {
      event.preventDefault();
      previewing = false;
      send({ type: 'atmosphere-live' });
    } else if (event.key === 'l' || event.key === 'L') {
      send({ type: 'atmosphere-flash' });
    }
  });
  host.append(frame);
}());
