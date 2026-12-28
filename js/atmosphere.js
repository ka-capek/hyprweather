(function () {
  'use strict';
  var host = document.querySelector('.sky');
  if (!host || new URLSearchParams(location.search).has('mock')) return;
  var frame = document.createElement('iframe');
  frame.src = 'WeatherAnimationLab/dist/index.html?embedded=1';
  frame.title = 'Weather background';
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  var model = null, ready = false, previewing = false;
  var contacts = WeatherContacts.create(host.closest('.app'));
  function send(data) { frame.contentWindow.postMessage(data, location.origin); }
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
    if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
    if (event.data?.type === 'atmosphere-ready') {
      ready = true;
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
