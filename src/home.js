(() => {
  const root = document.documentElement;
  const byId = id => document.getElementById(id);
  const viewport = byId('spatialViewport');
  const cards = Array.from(document.querySelectorAll('.sector-plane'));
  const buttons = document.querySelectorAll('.nav-sector-btn');
  const view = byId('viewToggleBtn');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let flat = root.dataset.view === 'flat';
  let current = 0;

  function save(key, value) {
    try { localStorage.setItem(key, value); } catch {}
  }

  function toggle(id, key, apply) {
    const button = byId(id);
    let enabled = false;
    try { enabled = localStorage.getItem(key) === 'on'; } catch {}
    function render() {
      button.setAttribute('aria-pressed', enabled);
      apply(enabled);
    }
    button.onclick = () => {
      enabled = !enabled;
      save(key, enabled ? 'on' : 'off');
      render();
    };
    render();
  }

  let audio;
  let sound;
  function tone() {
    if (!sound || !window.AudioContext) return;
    audio ||= new AudioContext();
    if (audio.state === 'suspended') audio.resume();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 540 + current * 80;
    gain.gain.value = .03;
    gain.gain.exponentialRampToValueAtTime(.0001, audio.currentTime + .04);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + .04);
  }
  toggle('sfxToggleBtn', 'sfxAudio', on => { sound = on; });
  toggle('crtToggleBtn', 'crtFilter', on => document.body.classList.toggle('crt-enabled', on));

  const theme = byId('themeToggleBtn');
  theme.textContent = root.dataset.theme.toUpperCase();
  theme.onclick = () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    theme.textContent = root.dataset.theme.toUpperCase();
    save('theme', root.dataset.theme);
  };

  function tick() {
    byId('liveClock').textContent = new Date().toISOString().slice(11, 19) + ' UTC';
  }
  tick();
  setInterval(tick, 1000);

  // Fit summaries to the available space, including translated or enlarged text.
  function fit() {
    const levels = ['compact', 'small', 'minimal'];
    cards.forEach(card => card.classList.remove(...levels));
    if (flat) return;
    for (const level of levels) {
      const crowded = cards.filter(card => {
        const copy = card.querySelector('.copy');
        return copy.scrollHeight > copy.clientHeight;
      });
      if (!crowded.length) break;
      crowded.forEach(card => card.classList.add(level));
    }
  }

  function select(index) {
    current = index;
    cards.forEach((card, i) => {
      const offset = i - index;
      card.inert = !flat && offset !== 0;
      card.dataset.layer = flat ? 0 : offset < 0 ? 'past' : offset;
      if (offset === 0) buttons[i].setAttribute('aria-current', 'step');
      else buttons[i].removeAttribute('aria-current');
    });
    byId('prev').disabled = current === 0;
    byId('next').disabled = current === cards.length - 1;
  }

  function jumpTo(index) {
    if (!cards[index] || (index === current && !flat)) return;
    const focused = cards[current].contains(document.activeElement);
    select(index);
    if (flat) {
      cards[index].scrollIntoView({ behavior: reduced.matches ? 'instant' : 'smooth' });
    }
    if (focused) cards[index].focus({ preventScroll: true });
    tone();
  }
  window.spatialNav = { jumpTo };

  function renderMode() {
    root.dataset.view = flat ? 'flat' : '3d';
    const german = root.lang === 'de';
    view.textContent = flat ? (german ? '3D KARTEN' : '3D CARDS') : (german ? 'DOKUMENT' : 'FLAT DOC');
    select(current);
    fit();
    if (flat) cards[current].scrollIntoView();
    else viewport.scrollTop = 0;
  }

  view.onclick = () => {
    flat = !flat;
    renderMode();
    save('viewMode', root.dataset.view);
  };
  cards.forEach((card, i) => {
    buttons[i].onclick = () => jumpTo(i);
    card.querySelector('.advance').onclick = () => jumpTo((i + 1) % cards.length);
    card.querySelector('.read').onclick = () => {
      flat = true;
      renderMode();
      card.focus({ preventScroll: true });
    };
  });
  byId('prev').onclick = () => jumpTo(current - 1);
  byId('next').onclick = () => jumpTo(current + 1);

  function syncScroll() {
    if (!flat) return;
    const line = viewport.getBoundingClientRect().top + viewport.clientHeight * .3;
    const bottom = viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2;
    const index = bottom ? cards.length - 1 : cards.findLastIndex(card => card.getBoundingClientRect().top <= line);
    if (index !== current) select(Math.max(index, 0));
  }

  viewport.addEventListener('scroll', syncScroll);
  new ResizeObserver(() => {
    fit();
    syncScroll();
  }).observe(byId('cameraWorld'));

  // Accumulate fine trackpad deltas, then ignore inertia until the gesture ends.
  let distance = 0;
  let lastWheel = 0;
  let stepped = false;
  window.addEventListener('wheel', event => {
    if (flat || event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode ? 32 : 1);
    if (event.timeStamp - lastWheel > 150 || distance * delta < 0) {
      stepped = false;
      distance = 0;
    }
    lastWheel = event.timeStamp;
    distance += delta;
    if (!stepped && Math.abs(distance) >= 24) {
      stepped = true;
      jumpTo(current + Math.sign(delta));
    }
  }, { passive: false });

  let start;
  viewport.addEventListener('touchstart', event => {
    start = event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  viewport.addEventListener('touchend', event => {
    if (flat || !start || window.visualViewport?.scale > 1) return;
    const end = event.changedTouches[0];
    const dy = start.clientY - end.clientY;
    if (Math.abs(dy) > Math.max(40, Math.abs(start.clientX - end.clientX))) {
      jumpTo(current + Math.sign(dy));
    }
    start = null;
  });

  window.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key;
    if (key === ' ' && event.target.closest('button,a')) return;
    if (/^[0-4]$/.test(key)) return jumpTo(Number(key));
    const down = ['ArrowDown', 'PageDown', 's', ' '].includes(key);
    if (!down && !['ArrowUp', 'PageUp', 'w'].includes(key)) return;
    event.preventDefault();
    const direction = down && !(key === ' ' && event.shiftKey) ? 1 : -1;
    if (flat) {
      const page = key.startsWith('Page') || key === ' ';
      viewport.scrollBy(0, direction * (page ? viewport.clientHeight * .8 : 100));
    } else if (!event.repeat) {
      jumpTo(current + direction);
    }
  });

  renderMode();
})();
