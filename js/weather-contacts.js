(function (root) {
  'use strict';
  var CAPACITY = 64;
  function isActive(p) { return p.active; }
  function isFree(p) { return !p.active; }
  function ContactField(random) {
    this.random = random || Math.random;
    this.items = Array.from({ length: CAPACITY }, function () { return { active: false }; });
    this.width = 1; this.height = 1; this.surfaces = [];
    this.rain = 0; this.snow = 0; this.wind = 0; this.night = 0;
    this.credit = 0; this.tick = 0;
  }
  ContactField.prototype.setWeather = function (state) {
    var clamp = function (x) { return Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0; };
    this.rain = clamp(state.rain); this.snow = clamp(state.snow); this.night = clamp(state.night);
    this.wind = Number.isFinite(state.wind) ? Math.max(0, Math.min(80, state.wind)) : 0;
    // A dry scene must not keep dripping/frosting over its UI after scene tests.
    for (var p of this.items) {
      if ((p.snow ? this.snow : this.rain) <= .001) p.active = false;
    }
    if (!this.isWet()) this.credit = 0;
  };
  ContactField.prototype.isWet = function () { return this.rain > .001 || this.snow > .001; };
  ContactField.prototype.resize = function (width, height, surfaces) {
    this.width = width; this.height = height;
    this.surfaces = surfaces.filter(function (s) { return s.right - s.left > 35 && s.top > 45 && s.top < height - 10; });
    // Old particles must not hit invisible edges after a layout/city change.
    for (var p of this.items) p.active = false;
  };
  ContactField.prototype.add = function (values) {
    var p = this.items.find(isFree);
    if (!p) return null;
    p.active = true; p.age = 0; p.vx = 0; p.vy = 0; p.life = 1;
    p.rotation = this.random() * Math.PI; p.born = this.tick; p.fill = null;
    Object.assign(p, values);
    return p;
  };
  ContactField.prototype.spawn = function () {
    var r = this.random;
    var snow = r() * (this.rain + this.snow) < this.snow;
    if (r() < .48 || !this.surfaces.length) {
      var glass = 0;
      for (var item of this.items) {
        if (item.active && item.kind === 'glass' && ++glass >= 7) return;
      }
      this.add({ kind: 'glass', snow: snow, x: ( .06 + r() * .88) * this.width,
        y: (.08 + r() * .76) * this.height, radius: snow ? 2.5 + r() * 2 : 3 + r() * 3.5,
        vy: snow ? 1 + r() * 2 : 4 + r() * 10, life: snow ? 3 + r() * 2 : 5 + r() * 3 });
    } else {
      var edge = this.surfaces[Math.floor(r() * this.surfaces.length)];
      var fall = 40 + r() * 65, speed = snow ? 34 + r() * 16 : 250 + r() * 90;
      var vx = this.wind * (snow ? .4 : .8);
      var hitX = edge.left + 18 + r() * Math.max(0, edge.right - edge.left - 36);
      this.add({ kind: 'incoming', snow: snow, x: hitX - vx * fall / speed, y: edge.top - fall,
        radius: snow ? 2 + r() * 1.4 : 1, vx: vx, vy: speed, life: fall / speed + .3 });
    }
  };
  ContactField.prototype.impact = function (p, x, y) {
    p.active = false;
    for (var i = 0; i < (p.snow ? 4 : 5); i++) {
      var side = (i - (p.snow ? 1.5 : 2));
      this.add({ kind: 'spray', snow: p.snow, x: x, y: y - 1, radius: p.snow ? .8 + this.random() : .65 + this.random() * .5,
        vx: side * (p.snow ? 8 : 18), vy: -(p.snow ? 9 : 25) - this.random() * (p.snow ? 15 : 40), life: p.snow ? .8 : .48 });
    }
    if (p.snow) this.add({ kind: 'settled', snow: true, x: x, y: y - 1, radius: 2.5, life: 1.8 });
  };
  ContactField.prototype.update = function (dt) {
    dt = Math.min(.05, Math.max(0, dt));
    this.tick++;
    var rate = this.rain * 1.8 + this.snow * 1.05;
    this.credit += rate * dt;
    if (this.credit >= 1) { this.credit -= 1; this.spawn(); }
    // A generation marker keeps recycled splash slots out of this tick.
    for (var i = 0; i < this.items.length; i++) {
      var p = this.items[i];
      if (!p.active || p.born === this.tick) continue;
      p.age += dt;
      if (p.age >= p.life || p.y > this.height + 30) { p.active = false; continue; }
      var oldX = p.x, oldY = p.y;
      if (p.kind === 'glass') {
        if (p.age > 1.2) p.y += p.vy * dt * (p.snow ? .25 : 1);
      } else if (p.kind !== 'settled') {
        if (p.kind === 'spray') p.vy += (p.snow ? 35 : 250) * dt;
        p.x += p.vx * dt; p.y += p.vy * dt;
      }
      if (p.kind === 'incoming') {
        var hit = null, hitX = 0;
        for (var j = 0; j < this.surfaces.length; j++) {
          var edge = this.surfaces[j];
          if (oldY <= edge.top && p.y >= edge.top) {
            var x = oldX + (p.x - oldX) * (edge.top - oldY) / Math.max(.0001, p.y - oldY);
            if (x > edge.left + 12 && x < edge.right - 12 && (!hit || edge.top < hit.top)) { hit = edge; hitX = x; }
          }
        }
        if (hit) this.impact(p, hitX, hit.top);
      }
    }
    return this.isWet() || this.items.some(isActive);
  };

  function create(host) {
    var canvas = document.createElement('canvas');
    canvas.className = 'weather-contacts'; canvas.setAttribute('aria-hidden', 'true');
    canvas.hidden = true;
    host.append(canvas);
    var context = canvas.getContext('2d');
    if (!context) {
      canvas.remove();
      return { update: function () {}, clear: function () {}, setVisible: function () {},
        diagnostics: function () { return { active: 0, capacity: 0, surfaces: 0, running: false }; } };
    }
    var field = new ContactField(), frame = null, previous = null, visible = true, scale = 0;
    var surfaces = Array.from(host.querySelectorAll('.panel, #choose-city'), function (element) {
      return { element: element, left: 0, right: 0, top: 0 };
    });

    // Read geometry as a batch, only on layout events or restart. Scroll can
    // come from an unrelated dialog, so leave identical particle edges alone.
    function measure() {
      if (!visible || !field.isWet()) return;
      var box = host.getBoundingClientRect(), dpr = Math.min(root.devicePixelRatio || 1, 1.5);
      var changed = field.width !== box.width || field.height !== box.height || scale !== dpr;
      for (var edge of surfaces) {
        var r = edge.element.getBoundingClientRect();
        var left = r.left - box.left, right = r.right - box.left, top = r.top - box.top;
        if (edge.left !== left || edge.right !== right || edge.top !== top) changed = true;
        edge.left = left; edge.right = right; edge.top = top;
      }
      if (!changed) return;
      clearDrawn();
      scale = dpr;
      var width = Math.round(box.width * dpr), height = Math.round(box.height * dpr);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      field.resize(box.width, box.height, surfaces);
    }
    if (root.ResizeObserver) {
      var observer = new ResizeObserver(measure);
      observer.observe(host);
      surfaces.forEach(function (edge) { observer.observe(edge.element); });
    }
    root.addEventListener('resize', measure);
    root.addEventListener('scroll', measure, { capture: true, passive: true });
    function flake(radius, rotation) {
      context.rotate(rotation);
      context.beginPath();
      for (var i = 0; i < 6; i++) {
        var a = i * Math.PI / 3;
        context.moveTo(0, 0); context.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
      }
      context.lineWidth = .85; context.strokeStyle = 'rgba(225,238,250,.85)'; context.stroke();
    }
    function draw(p) {
      var fade = Math.min(1, p.age / .12) * Math.min(1, (p.life - p.age) / (p.kind === 'glass' ? 1 : .3));
      context.save(); context.translate(p.x, p.y); context.globalAlpha = fade * (1 - field.night * .22);
      if (p.snow) {
        if (p.kind === 'settled') { context.scale(1.7, .45); }
        flake(p.radius, p.rotation + (p.kind === 'incoming' ? p.age * .4 : 0));
      } else if (p.kind === 'glass') {
        var r = p.radius;
        context.scale(1, 1.22 + Math.min(.8, p.age * .08));
        if (!p.fill) {
          p.fill = context.createRadialGradient(-r*.25, -r*.35, 0, 0, 0, r);
          p.fill.addColorStop(0, 'rgba(215,235,255,.02)'); p.fill.addColorStop(.73, 'rgba(10,22,38,.03)'); p.fill.addColorStop(1, 'rgba(3,12,25,.36)');
        }
        context.beginPath(); context.arc(0, 0, r, 0, Math.PI*2); context.fillStyle = p.fill; context.fill();
        context.lineWidth = .7; context.strokeStyle = 'rgba(155,205,238,.35)'; context.stroke();
        context.beginPath(); context.arc(-r*.07, -r*.08, r*.72, Math.PI*1.1, Math.PI*1.65);
        context.lineWidth = .9; context.strokeStyle = 'rgba(233,245,255,.85)'; context.stroke();
        context.beginPath(); context.arc(r*.28, r*.48, r*.16, 0, Math.PI*2);
        context.fillStyle = 'rgba(205,235,255,.6)'; context.fill();
        if (p.age < .32) {
          context.beginPath(); context.ellipse(0, 0, r*(1+p.age*2), r*(.5+p.age), 0, 0, Math.PI*2);
          context.globalAlpha *= .22 * (1 - p.age / .32);
          context.strokeStyle = 'rgb(210,235,255)'; context.stroke();
        }
      } else {
        context.beginPath(); context.moveTo(0, 0);
        context.lineTo(-p.vx*.015, -Math.max(2,p.vy*.025));
        context.lineWidth = p.radius; context.lineCap = 'round'; context.strokeStyle = 'rgba(205,228,248,.78)'; context.stroke();
      }
      context.restore();
    }
    function clearDrawn() {
      // Only invalidate the small regions occupied by these sparse effects.
      for (var i = 0; i < field.items.length; i++) {
        var p = field.items[i];
        if (p.drawn) { context.clearRect(p.drawX-24,p.drawY-30,48,60); p.drawn=false; }
      }
    }
    function tick(now) {
      field.update(previous === null ? 0 : (now - previous) / 1000);
      previous = now;
      clearDrawn();
      for (var i = 0; i < field.items.length; i++) {
        var p = field.items[i];
        if (p.active) { draw(p); p.drawn=true; p.drawX=p.x; p.drawY=p.y; }
      }
      frame = requestAnimationFrame(tick);
    }
    function sync() {
      if (visible && field.isWet()) {
        if (frame !== null) return;
        measure();
        canvas.hidden = false;
        frame = requestAnimationFrame(tick);
      } else {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = previous = null;
        canvas.hidden = true;
        if (!field.isWet()) clearDrawn();
      }
    }
    return {
      update: function (state) { field.setWeather(state); sync(); },
      clear: function () { field.setWeather({}); sync(); },
      setVisible: function (next) { visible = next; sync(); },
      diagnostics: function () { return { active: field.items.filter(isActive).length, capacity: CAPACITY,
        surfaces: field.surfaces.length, rain: field.rain, snow: field.snow, running: frame !== null }; }
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { ContactField: ContactField };
  else root.WeatherContacts = { create: create };
}(typeof window === 'undefined' ? globalThis : window));
