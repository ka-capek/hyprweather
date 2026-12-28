(function () {
  'use strict';

  var control = document.getElementById('audio-control');
  var toggle = document.getElementById('audio-toggle');
  var toggleIcon = document.getElementById('audio-toggle-icon');
  var popover = document.getElementById('audio-popover');
  var muteBtn = document.getElementById('audio-mute');
  var muteIcon = document.getElementById('audio-mute-icon');
  var slider = document.getElementById('audio-volume');
  var valueEl = document.getElementById('audio-volume-value');
  var statusEl = document.getElementById('audio-status');
  var wsInput = document.getElementById('audio-workspace-mute');
  var wsNote = document.getElementById('audio-workspace-note');
  var wsRow = wsInput ? wsInput.closest('.audio-switch-row') : null;

  if (!control || !toggle || !popover || !window.WeatherSound) return;

  var sound = window.WeatherSound;

  function iconHref(state) {
    if (state.muted || state.workspaceMuted || state.volume <= 0.001) return '#i-vol-mute';
    if (state.volume < 0.4) return '#i-vol-low';
    return '#i-vol-on';
  }

  function statusText(state) {
    if (!state.available) return 'Audio unavailable';
    if (state.muted) return 'Muted';
    if (state.workspaceMuted) return 'Paused';
    if (state.needsGesture) return 'Click anywhere to enable';
    if (state.activeLayers.length) return state.activeLayers.join(' · ');
    return 'Quiet';
  }

  function updateUI(state) {
    var pct = Math.round(state.volume * 100);
    var href = iconHref(state);

    if (toggleIcon) toggleIcon.setAttribute('href', href);
    if (muteIcon) muteIcon.setAttribute('href', state.muted || state.volume <= 0.001 ? '#i-vol-mute' : (state.volume < 0.4 ? '#i-vol-low' : '#i-vol-on'));

    toggle.classList.toggle('is-muted', state.muted || state.volume <= 0.001);
    toggle.classList.toggle('is-workspace-muted', state.workspaceMuted);

    if (muteBtn) {
      muteBtn.setAttribute('aria-pressed', String(state.muted));
      muteBtn.setAttribute('aria-label', state.muted ? 'Unmute sound' : 'Mute sound');
    }

    if (slider) {
      slider.value = String(pct);
      slider.style.setProperty('--fill', pct + '%');
    }
    if (valueEl) valueEl.textContent = pct + '%';
    if (statusEl) statusEl.textContent = statusText(state);

    if (wsInput) {
      var available = Boolean(state.workspace && state.workspace.available);
      wsInput.checked = Boolean(state.muteOnOtherWorkspaces);
      wsInput.disabled = !available;
      if (wsRow) wsRow.classList.toggle('is-unavailable', !available);
      if (wsNote) {
        if (!available) {
          wsNote.hidden = false;
          wsNote.textContent = 'Requires Hyprland';
        } else {
          wsNote.hidden = true;
          wsNote.textContent = '';
        }
      }
    }
  }

  function isOpen() {
    return !popover.hidden;
  }

  function setOpen(next) {
    popover.hidden = !next;
    toggle.setAttribute('aria-expanded', String(next));
  }

  function close() {
    if (!isOpen()) return;
    setOpen(false);
    toggle.focus();
  }

  window.AudioControl = { isOpen: isOpen, close: close };

  toggle.addEventListener('click', function (event) {
    event.stopPropagation();
    setOpen(!isOpen());
  });

  if (muteBtn) {
    muteBtn.addEventListener('click', function () {
      sound.toggleMute();
    });
  }

  if (slider) {
    slider.addEventListener('input', function () {
      var nextVolume = Number(slider.value) / 100;
      sound.setVolume(nextVolume);
    });
  }

  if (wsInput) {
    wsInput.addEventListener('change', function () {
      sound.setMuteOnOtherWorkspaces(wsInput.checked);
    });
  }

  document.addEventListener('click', function (event) {
    if (isOpen() && !control.contains(event.target)) {
      setOpen(false);
    }
  });

  window.addEventListener('keydown', function (event) {
    if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    if (document.querySelector('dialog[open]')) return;
    var key = (event.key || '').toLowerCase();
    if (key === 'escape' && isOpen()) {
      event.preventDefault();
      close();
      return;
    }
    if (key === 'm' && !event.shiftKey) {
      if (event.target && event.target.closest && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      sound.toggleMute();
    }
  });

  if (window.hyprland && typeof window.hyprland.getState === 'function') {
    try {
      sound.setWorkspaceState(window.hyprland.getState());
    } catch (err) {
      // Ignore bridge error and continue with default fail-open state.
    }
    if (typeof window.hyprland.onState === 'function') {
      window.hyprland.onState(function (state) {
        sound.setWorkspaceState(state);
      });
    }
  }

  sound.subscribe(updateUI);
}());
