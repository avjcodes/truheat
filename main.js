// TruHeat landing page v2 ("Cold start"). Dependency-free. Motion is driven by elapsed time and scroll position, never tick counts.
// One idea carried down the page: cold, then heat. The hero relights, the phone number comes up to temperature,
// and the same heat front changes the photo in the services stage.
(function () {
  'use strict';
  var doc = document.documentElement;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var desktop = window.matchMedia('(min-width: 901px)');
  var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  var easeIO = function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  var smooth = function (t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

  var NOISE = [
    'float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}',
    'float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);',
    ' return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);}',
    'float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise(p);p=p*2.03+7.1;a*=.5;}return v;}'
  ].join('\n');
  var VERT = 'attribute vec2 p;varying vec2 vUv;void main(){vUv=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}';

  function makeGL(canvas, frag, names) {
    var gl = null;
    try { gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' }); } catch (e) {}
    if (!gl) return null;
    try {
      var prog = gl.createProgram();
      [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]].forEach(function (d) {
        var s = gl.createShader(d[0]); gl.shaderSource(s, d[1]); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(prog, s);
      });
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(prog, 'p');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      var U = {};
      names.forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
      return { gl: gl, U: U };
    } catch (e) { console.warn('shader', e); return null; }
  }
  function makeTexture(gl, img, unit) {
    var tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // Always upload through a 2D canvas of a known size. Handing the <img> straight to WebGL lets the browser pick
    // which decode to use (Safari can hand over a reduced one for large photos), and older phones cap texture size.
    var cap = window.innerWidth < 900 ? 2048 : 2560;
    var max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048, cap);
    var k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, c);
    return tex;
  }
  function sizeCanvas(gl, canvas, cap) {
    var dpr = Math.min(window.devicePixelRatio || 1, cap);
    var w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    return [w, h];
  }

  /* ---------- hero: cold start ---------- */
  var hero = document.getElementById('hero');
  var statusText = document.getElementById('statusText');
  var IGNITE_DELAY = 500, IGNITE_MS = 2600;
  var BURNER = [0.445, 0.56];                       // where the burner sits in the photo (0..1)
  var H = { start: 0, heat: 0, timer: 0, origin: BURNER.slice(), relight: null };

  function setLit(on) {
    doc.classList.toggle('lit', on);
    if (statusText) statusText.textContent = on ? 'Heat on' : 'No heat';
  }
  function ignite(origin, delay) {
    clearTimeout(H.timer);
    setLit(false);
    H.heat = 0;
    H.origin = origin || BURNER.slice();
    H.start = performance.now() + delay;
    if (H.relight) H.relight();
    // The words light when the heat is about halfway across. A timer, so it still happens if frames are throttled.
    H.timer = setTimeout(function () { setLit(true); }, delay + IGNITE_MS * 0.46);
  }

  var HERO_FRAG = [
    'precision highp float;',
    'uniform sampler2D uTex;uniform vec2 uRes,uImg,uFocus,uOrigin,uMouse;uniform float uTime,uHeat,uMouseAmp,uZoom;',
    'varying vec2 vUv;', NOISE,
    'void main(){',
    ' vec2 uv=vUv;float asp=uRes.x/uRes.y;float ia=uImg.x/uImg.y;',
    ' vec2 s=(asp>ia?vec2(1.,ia/asp):vec2(asp/ia,1.))/uZoom;',
    ' vec2 c=clamp(uFocus,s*.5,1.-s*.5);',
    ' vec2 o=(uOrigin-c)/s+.5;',
    ' vec2 q=uv*vec2(asp,1.);',
    ' float n=fbm(q*2.4+vec2(0.,-uTime*.05));',
    ' float dist=length((uv-o)*vec2(asp,1.))+(n-.5)*.3;',
    ' float maxR=length(vec2(max(o.x,1.-o.x)*asp,max(o.y,1.-o.y)))+.62;',
    ' float r=uHeat*maxR;',
    ' float m=smoothstep(r,r-.42,dist);',                              // a wide, soft warming front, not a ring of fire
    ' float live=step(.002,uHeat)*(1.-smoothstep(.94,1.,uHeat));',
    ' float band=m*(1.-m)*4.*live;',
    ' vec2 hz=vec2(fbm(q*8.+vec2(0.,-uTime*.6)),fbm(q*8.+vec2(5.2,-uTime*.5+1.7)))-.5;',
    ' float md=length((uv-uMouse)*vec2(asp,1.));',
    ' float mh=exp(-md*md/.022)*uMouseAmp;',
    ' float rise=m*smoothstep(.95,.15,uv.y)*.0014;',
    ' vec3 col=texture2D(uTex,c+(uv+hz*(band*.013+mh*.011+rise)-.5)*s).rgb;',
    ' float l=dot(col,vec3(.299,.587,.114));',
    ' vec3 cold=mix(vec3(l),vec3(l)*vec3(.46,.7,1.02),.92)*.58+vec3(0.,.012,.032);',
    ' vec3 warm=col*vec3(1.05,1.,.95);',
    ' vec3 outc=mix(cold,warm,clamp(m+mh*.85,0.,1.));',
    ' outc+=band*vec3(1.,.42,.1)*.17;',
    ' outc+=(hash(uv*uRes+fract(uTime)*91.7)-.5)*.03;',
    ' gl_FragColor=vec4(outc,1.);',
    '}'
  ].join('\n');

  function initHero() {
    var canvas = hero.querySelector('.hero__gl');
    var still = hero.querySelector('.hero__still');
    var G = makeGL(canvas, HERO_FRAG, ['uTex', 'uRes', 'uImg', 'uFocus', 'uOrigin', 'uMouse', 'uTime', 'uHeat', 'uMouseAmp', 'uZoom']);
    if (!G) return false;
    var gl = G.gl, U = G.U;
    var ready = false, visible = true, raf = 0, t0 = performance.now();
    var view = { zoom: 1, fx: 0.46, fy: 0.5, w: 1, h: 1 };
    var mouse = { x: 0.7, y: 0.5, tx: 0.7, ty: 0.5, amp: 0, tamp: 0 };

    function resize() {
      var wh = sizeCanvas(gl, canvas, 1.5);
      view.w = wh[0]; view.h = wh[1];
      var wide = view.w / view.h > 1.05;
      // Wide screens: frame the boiler right of the headline. Tall screens: centre it.
      view.zoom = wide ? 1.06 : 1.0; view.fx = wide ? 0.4 : 0.46; view.fy = wide ? 0.47 : 0.5;
      gl.uniform2f(U.uRes, view.w, view.h);
      gl.uniform1f(U.uZoom, view.zoom);
      gl.uniform2f(U.uFocus, view.fx, view.fy);
    }
    // Screen point (0..1) to a point in the photo, mirroring the cover-fit maths in the shader.
    function toImage(u, v) {
      var asp = view.w / view.h, ia = still.naturalWidth / still.naturalHeight;
      var sx = (asp > ia ? 1 : asp / ia) / view.zoom, sy = (asp > ia ? ia / asp : 1) / view.zoom;
      var cx = clamp(view.fx, sx / 2, 1 - sx / 2), cy = clamp(view.fy, sy / 2, 1 - sy / 2);
      return [cx + (u - 0.5) * sx, cy + (v - 0.5) * sy];
    }
    function frame(now) {
      if (H.start && now >= H.start) H.heat = easeIO(clamp((now - H.start) / IGNITE_MS, 0, 1));
      mouse.x += (mouse.tx - mouse.x) * 0.12; mouse.y += (mouse.ty - mouse.y) * 0.12;
      mouse.tamp *= 0.94; mouse.amp += (mouse.tamp - mouse.amp) * 0.1;
      gl.uniform1f(U.uTime, (now - t0) / 1000);
      gl.uniform1f(U.uHeat, H.heat);
      gl.uniform2f(U.uOrigin, H.origin[0], H.origin[1]);
      gl.uniform2f(U.uMouse, mouse.x, mouse.y);
      gl.uniform1f(U.uMouseAmp, mouse.amp);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (!canvas.classList.contains('on')) canvas.classList.add('on');
    }
    function loop() {
      cancelAnimationFrame(raf);
      (function tick(now) {
        if (!ready || !visible || document.hidden) return;
        frame(now || performance.now());
        raf = requestAnimationFrame(tick);
      })(performance.now());
    }
    H.relight = loop;
    function upload() {
      try { makeTexture(gl, still, 0); } catch (e) { hero.classList.add('nogl'); setLit(true); return; }
      gl.uniform1i(U.uTex, 0);
      gl.uniform2f(U.uImg, still.naturalWidth, still.naturalHeight);
      ready = true; resize(); ignite(null, IGNITE_DELAY); loop();
    }
    hero.addEventListener('pointermove', function (e) {
      var r = canvas.getBoundingClientRect();
      mouse.tx = (e.clientX - r.left) / r.width; mouse.ty = (e.clientY - r.top) / r.height;
      mouse.tamp = Math.min(1, mouse.tamp + 0.22);
    }, { passive: true });
    // Click or tap the photo: the heat comes back from that spot.
    hero.addEventListener('click', function (e) {
      if (!ready || e.target.closest('a, button')) return;
      var r = canvas.getBoundingClientRect();
      ignite(toImage((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height), 120);
    });
    window.addEventListener('resize', function () { if (ready) { resize(); frame(performance.now()); } });
    document.addEventListener('visibilitychange', loop);
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (en) { visible = en[0].isIntersecting; loop(); }).observe(hero);
    }
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); ready = false; canvas.classList.remove('on'); hero.classList.add('nogl'); setLit(true); });
    // Wait for the full decode, not just the download, before the photo goes to the GPU.
    var whenDecoded = function () { if (still.decode) still.decode().then(upload, upload); else upload(); };
    if (still.complete && still.naturalWidth) whenDecoded(); else still.addEventListener('load', whenDecoded);
    return true;
  }

  if (reduce || !initHero()) { hero.classList.add('nogl'); setLit(true); }
  var statusBtn = document.getElementById('status');
  if (statusBtn) statusBtn.addEventListener('click', function () { if (!hero.classList.contains('nogl')) ignite(null, 120); });

  /* ---------- the phone number: fits the width, fills with heat on scroll, copies on desktop ---------- */
  function fitAll() {
    document.querySelectorAll('[data-fit]').forEach(function (el) {
      var box = el.parentNode;
      box.style.fontSize = '';
      var cs = getComputedStyle(box);
      var avail = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), w = el.getBoundingClientRect().width;
      if (!avail || !w) return;
      box.style.fontSize = Math.floor(parseFloat(cs.fontSize) * (avail / w) * 0.995 * 100) / 100 + 'px';
    });
  }
  var go = function () { doc.classList.add('ready'); fitAll(); };
  if (document.fonts && document.fonts.ready) { document.fonts.ready.then(go); setTimeout(go, 1200); } else { go(); }

  var dialNum = document.getElementById('dialNum');
  var dialFill = dialNum && dialNum.querySelector('span');
  var dialNote = document.getElementById('dialNote');
  if (dialFill) dialFill.style.setProperty('--fill', reduce ? '1' : '0');
  if (dialNum && finePointer && navigator.clipboard) {
    dialNote.textContent = 'Click to copy the number.';
    dialNum.addEventListener('click', function (e) {
      e.preventDefault();
      navigator.clipboard.writeText('845-893-5512').then(function () {
        dialNote.textContent = 'Copied. We answer 24/7.';
      }, function () { window.location.href = dialNum.href; });
    });
  }
  document.querySelectorAll('.copy').forEach(function (b) {
    b.addEventListener('click', function () {
      var label = b.querySelector('i');
      var done = function () {
        b.classList.add('done'); label.textContent = 'Copied';
        setTimeout(function () { b.classList.remove('done'); label.textContent = 'Copy'; }, 1800);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(b.getAttribute('data-copy')).then(done, function () {});
    });
  });

  /* ---------- industries: split the sentence into words ---------- */
  var say = document.querySelector('[data-words]');
  var words = [];
  if (say) {
    var frag = document.createDocumentFragment();
    say.textContent.split(/(\s+)/).forEach(function (part) {
      if (!part) return;
      if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(' ')); return; }
      var s = document.createElement('span'); s.className = 'w'; s.textContent = part; frag.appendChild(s); words.push(s);
    });
    say.textContent = ''; say.appendChild(frag);
    if (reduce) words.forEach(function (w) { w.classList.add('on'); });
  }

  /* ---------- services: one pinned stage, the heat front changes the photo ---------- */
  var jobs = document.querySelector('.jobs');
  var items = jobs ? Array.prototype.slice.call(jobs.querySelectorAll('.jobs__item')) : [];
  var shots = jobs ? Array.prototype.slice.call(jobs.querySelectorAll('.jobs__stage img')) : [];
  var jobsNow = document.getElementById('jobsNow');
  var J = { pinned: false, active: 0, a: 0, b: 1, mix: 0, ready: false, visible: false, raf: 0, draw: null, loop: null };
  var STEPS = Math.max(1, items.length - 1);

  function setJob(i) {
    if (i === J.active) return;
    J.active = i;
    items.forEach(function (el, k) { el.classList.toggle('is-on', k === i); });
    shots.forEach(function (el, k) { el.classList.toggle('is-on', k === i); });
    if (jobsNow) jobsNow.textContent = String(i + 1);
  }
  function measureJobs() {
    if (!jobs) return;
    J.pinned = desktop.matches;
    jobs.style.height = J.pinned ? Math.round(window.innerHeight * (1 + STEPS * 0.62)) + 'px' : '';
    if (J.pinned) items.forEach(function (el, k) { el.classList.toggle('is-on', k === J.active); });
    else items.forEach(function (el) { el.classList.add('is-on'); });
  }
  items.forEach(function (el, i) {
    el.querySelector('button').addEventListener('click', function () {
      if (!J.pinned) return;
      var topY = jobs.getBoundingClientRect().top + window.pageYOffset;
      window.scrollTo(0, topY + (i / STEPS) * (jobs.offsetHeight - window.innerHeight) + 2);
    });
  });

  var JOBS_FRAG = [
    'precision highp float;',
    'uniform sampler2D uA,uB;uniform vec2 uRes,uImgA,uImgB;uniform float uT,uTime;',
    'varying vec2 vUv;', NOISE,
    'vec2 cover(vec2 uv,vec2 img){float asp=uRes.x/uRes.y,ia=img.x/img.y;vec2 s=asp>ia?vec2(1.,ia/asp):vec2(asp/ia,1.);return .5+(uv-.5)*s;}',
    'void main(){',
    ' vec2 uv=vUv;float asp=uRes.x/uRes.y;vec2 q=uv*vec2(asp,1.);',
    ' float n=fbm(q*2.4+vec2(0.,-uTime*.05));',
    ' float f=uT*1.8-.3;',                                             // heat rises: the front travels bottom to top
    ' float d=(1.-uv.y)+(n-.5)*.3;',
    ' float m=smoothstep(f,f-.3,d);',
    ' float band=m*(1.-m)*4.;',
    ' vec2 hz=(vec2(fbm(q*8.+vec2(0.,-uTime*.6)),fbm(q*8.+vec2(5.2,-uTime*.5+1.7)))-.5)*band*.02;',
    ' vec3 c=mix(texture2D(uA,cover(uv+hz,uImgA)).rgb,texture2D(uB,cover(uv+hz,uImgB)).rgb,m);',
    ' c+=band*vec3(1.,.42,.1)*.15;',
    ' gl_FragColor=vec4(c,1.);',
    '}'
  ].join('\n');

  function initJobsGL() {
    var canvas = jobs.querySelector('.jobs__gl');
    var G = makeGL(canvas, JOBS_FRAG, ['uA', 'uB', 'uRes', 'uImgA', 'uImgB', 'uT', 'uTime']);
    if (!G) return;
    var gl = G.gl, U = G.U, tex = [], t0 = performance.now(), pending = shots.length;
    gl.uniform1i(U.uA, 0); gl.uniform1i(U.uB, 1);
    function loop() {
      cancelAnimationFrame(J.raf);
      (function tick(now) {
        if (!J.ready || !J.visible || !J.pinned || document.hidden) return;
        J.draw(now || performance.now());
        J.raf = requestAnimationFrame(tick);
      })(performance.now());
    }
    function loaded(i) {
      try { tex[i] = makeTexture(gl, shots[i], 0); } catch (e) { return; }
      if (--pending === 0) { J.ready = true; loop(); }
    }
    J.draw = function (now) {
      var wh = sizeCanvas(gl, canvas, 1.5);
      var a = shots[J.a], b = shots[J.b];
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex[J.a]);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tex[J.b]);
      gl.uniform2f(U.uRes, wh[0], wh[1]);
      gl.uniform2f(U.uImgA, a.naturalWidth, a.naturalHeight);
      gl.uniform2f(U.uImgB, b.naturalWidth, b.naturalHeight);
      gl.uniform1f(U.uT, J.mix);
      gl.uniform1f(U.uTime, (now - t0) / 1000);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (!canvas.classList.contains('on')) canvas.classList.add('on');
    };
    J.loop = loop;
    shots.forEach(function (img, i) {
      var ready = function () { if (img.decode) img.decode().then(function () { loaded(i); }, function () { loaded(i); }); else loaded(i); };
      if (img.complete && img.naturalWidth) ready(); else img.addEventListener('load', ready);
    });
    canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); J.ready = false; canvas.classList.remove('on'); });
    document.addEventListener('visibilitychange', loop);
  }
  if (jobs) {
    measureJobs();
    if (!reduce && desktop.matches) initJobsGL();
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (en) { J.visible = en[0].isIntersecting; if (J.loop) J.loop(); }, { rootMargin: '200px 0px' }).observe(jobs);
    } else { J.visible = true; }
  }

  /* ---------- one scroll loop ---------- */
  var topBar = document.getElementById('top');
  var heroIn = hero.querySelector('.hero__in');
  var ticking = false;
  function onScroll() {
    ticking = false;
    var y = window.pageYOffset, vh = window.innerHeight;
    topBar.classList.toggle('solid', y > 24);
    if (!reduce && desktop.matches && y < vh * 1.2) heroIn.style.transform = 'translate3d(0,' + (-y * 0.1).toFixed(1) + 'px,0)';

    if (dialFill && !reduce) {
      var dr = dialNum.getBoundingClientRect();
      dialFill.style.setProperty('--fill', smooth((vh * 0.96 - dr.top) / (vh * 0.5 + dr.height * 0.4)).toFixed(3));
    }

    if (jobs && J.pinned) {
      var r = jobs.getBoundingClientRect();
      var p = clamp(-r.top / Math.max(1, r.height - vh), 0, 1);
      var local = p * STEPS, idx = Math.min(STEPS - 1, Math.floor(local)), frac = local - idx;
      J.a = idx; J.b = idx + 1;
      J.mix = p >= 1 ? 1 : reduce ? (frac > 0.5 ? 1 : 0) : smooth((frac - 0.28) / 0.5);
      setJob(J.mix > 0.5 ? J.b : J.a);
    }

    if (words.length && !reduce) {
      var sr = say.getBoundingClientRect();
      var sp = clamp((vh * 0.84 - sr.top) / (sr.height + vh * 0.28), 0, 1);
      var count = Math.round(sp * (words.length + 2));
      for (var i = 0; i < words.length; i++) words[i].classList.toggle('on', i < count);
    }
  }
  function requestScroll() { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }
  window.addEventListener('scroll', requestScroll, { passive: true });
  window.addEventListener('resize', function () { measureJobs(); fitAll(); requestScroll(); });
  window.addEventListener('load', function () { measureJobs(); fitAll(); onScroll(); });
  onScroll();

  /* ---------- reveal on scroll ---------- */
  var rv = [];
  [['.dial__top > *', 90], ['.creds > h2', 0], ['.creds__list > div', 60], ['.say__foot', 0], ['.founder__lead, .founder__story', 90],
    ['.work__head > *', 90], ['.reel figure', 70], ['.faq > h2', 0], ['.faq__grid > div', 60], ['.contact__copy > *', 70], ['.form', 0]].forEach(function (g) {
    var seen = new Map();
    document.querySelectorAll(g[0]).forEach(function (el) {
      var n = seen.get(el.parentNode) || 0; seen.set(el.parentNode, n + 1);
      el.setAttribute('data-rv', ''); el.style.setProperty('--d', Math.min(n, 6) * g[1] + 'ms'); rv.push(el);
    });
  });
  document.querySelectorAll('[data-rv], .founder__q').forEach(function (el) { if (rv.indexOf(el) < 0) rv.push(el); });
  if (reduce || !('IntersectionObserver' in window)) {
    rv.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (en) {
      en.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    rv.forEach(function (el) { io.observe(el); });
  }

  /* ---------- work reel: drag with momentum, plus a cursor badge ---------- */
  var reel = document.getElementById('reel');
  var dot = document.querySelector('.dragdot');
  if (reel) {
    var d = { down: false, x: 0, left: 0, v: 0, last: 0, t: 0, raf: 0 };
    var glide = function () {
      d.v *= 0.94;
      reel.scrollLeft -= d.v * 16;
      if (Math.abs(d.v) > 0.02) d.raf = requestAnimationFrame(glide);
    };
    reel.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse') return;
      d.down = true; d.x = e.clientX; d.left = reel.scrollLeft; d.v = 0; d.last = e.clientX; d.t = performance.now();
      cancelAnimationFrame(d.raf); reel.classList.add('dragging'); reel.setPointerCapture(e.pointerId);
    });
    reel.addEventListener('pointermove', function (e) {
      if (dot) dot.style.transform = 'translate3d(' + e.clientX + 'px,' + e.clientY + 'px,0) scale(' + (d.down ? 0.8 : 1) + ')';
      if (!d.down) return;
      reel.scrollLeft = d.left - (e.clientX - d.x);
      var now = performance.now(), dt = Math.max(1, now - d.t);
      d.v = (e.clientX - d.last) / dt; d.last = e.clientX; d.t = now;
    });
    var end = function () {
      if (!d.down) return;
      d.down = false; reel.classList.remove('dragging');
      if (!reduce) d.raf = requestAnimationFrame(glide);
    };
    reel.addEventListener('pointerup', end);
    reel.addEventListener('pointercancel', end);
    if (dot) {
      reel.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') dot.classList.add('on'); });
      reel.addEventListener('pointerleave', function () { dot.classList.remove('on'); });
    }
  }

  /* ---------- mobile call bar: hidden wherever a big call control is already on screen ---------- */
  var callbar = document.querySelector('.callbar');
  if (callbar && 'IntersectionObserver' in window) {
    var onScreen = new Set();
    var cb = new IntersectionObserver(function (en) {
      en.forEach(function (e) { if (e.isIntersecting) onScreen.add(e.target); else onScreen.delete(e.target); });
      callbar.classList.toggle('is-up', onScreen.size === 0);
    });
    ['.hero__cta', '#dialNum', '#contact'].forEach(function (s) { var el = document.querySelector(s); if (el) cb.observe(el); });
  } else if (callbar) { callbar.classList.add('is-up'); }

  /* ---------- contact form (mockup: nothing is sent) ---------- */
  var form = document.getElementById('req');
  if (form) {
    var note = document.getElementById('sosnote');
    form.addEventListener('change', function (e) { if (e.target.name === 'urgency') note.hidden = e.target.value !== 'now'; });
    form.addEventListener('submit', function (e) { e.preventDefault(); document.getElementById('done').hidden = false; });
  }
})();
