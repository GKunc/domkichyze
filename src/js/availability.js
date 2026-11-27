// Kalendarz dostępności: czyta data/availability.json (generuje go tools/sync-availability.mjs
// z kalendarzy iCal Booking.com). Ten sam kalendarz działa w dwóch miejscach:
//  - sekcja „Wolne terminy” (#availability): podgląd dwóch miesięcy z wyborem domku,
//  - formularz kontaktowy: zamiast pól daty pozwala wybrać tylko wolny termin (od–do).
// Bez JS, gdy dane się nie wczytają albo są starsze niż MAX_AGE_H godzin, formularz zostaje
// ze zwykłymi polami daty, a sekcja pokazuje odnośnik do formularza.
(() => {
  const section = document.getElementById('availability');
  const form = document.getElementById('lead-form');
  const checkin = document.getElementById('checkin');
  const checkout = document.getElementById('checkout');
  const src = section?.dataset.src || 'data/availability.json';
  if (!window.fetch || (!section && !(form && checkin && checkout))) return;

  const MONTHS = ['Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec', 'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'];
  const MONTHS_GEN = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia'];
  const DOW = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'So', 'Nd'];
  const MIN_NIGHTS = 2;
  const MAX_MONTHS = 12;
  const MAX_AGE_H = 24; // starsze dane = synchronizacja nie działa; lepiej nie pokazywać nieaktualnych terminów

  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => new Date(s + 'T12:00:00');
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const nightsBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
  const human = (s) => { const d = parse(s); return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}`; };
  const nightsWord = (n) => ([2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'noce' : 'nocy');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  const today = iso(new Date());
  let houses = [];

  const isBooked = (h, night) => houses[h].booked.some(([s, e]) => night >= s && night < e);
  // Pierwsza zajęta noc domku h od dnia `from` (to najpóźniejszy możliwy dzień wyjazdu).
  const firstBooked = (h, from) => houses[h].booked.map(([s, e]) => (e > from ? (s > from ? s : from) : null)).filter(Boolean).sort()[0] || '9999-12-31';

  /** Kalendarz z wyborem przyjazdu i wyjazdu, w którym da się zaznaczyć tylko wolny termin. */
  function createCalendar({ count, withFilter, action, onChange }) {
    let house = -1;          // -1 = dowolny domek
    let offset = 0;          // przesunięcie w miesiącach od bieżącego
    let start = null, end = null, note = '';

    const candidates = () => (house < 0 ? houses.map((_, i) => i) : [house]);
    const freeForStay = (a, b) => candidates().filter((h) => firstBooked(h, a) >= b);
    const latestEnd = (a) => candidates().map((h) => firstBooked(h, a)).sort().at(-1);

    const root = el('div', 'avail-cal');
    const filter = el('div', 'avail-filter');
    filter.setAttribute('role', 'group');
    filter.setAttribute('aria-label', 'Pokaż dostępność dla');
    const nav = el('div', 'avail-nav');
    // Ikony SVG zamiast znaków ‹ ›: znaki fontu nie są wyśrodkowane w pionie.
    const arrow = (d) => { const b = el('button', 'avail-arrow'); b.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`; return b; };
    const prev = arrow('M15 6l-6 6 6 6');
    const next = arrow('M9 6l6 6-6 6');
    prev.type = next.type = 'button';
    prev.setAttribute('aria-label', 'Poprzedni miesiąc');
    next.setAttribute('aria-label', 'Następny miesiąc');
    nav.append(prev, next);
    const months = el('div', 'avail-months');
    if (count > 1) months.classList.add('is-double');
    const legend = el('ul', 'avail-legend');
    [['is-free', 'wolne'], ['is-few', 'ostatni wolny domek'], ['is-full', 'zajęte']].forEach(([c, t]) => {
      if (c === 'is-few' && !withFilter) return;
      const li = el('li'); li.append(el('span', `avail-swatch ${c}`), document.createTextNode(t)); legend.append(li);
    });
    const summary = el('div', 'avail-summary');
    summary.setAttribute('role', 'status');
    summary.setAttribute('aria-live', 'polite');
    root.append(...(withFilter ? [filter] : []), nav, months, legend, summary);

    prev.addEventListener('click', () => { offset--; render(); });
    next.addEventListener('click', () => { offset++; render(); });

    function renderFilter() {
      filter.textContent = '';
      [{ name: 'Dowolny domek' }, ...houses].forEach((h, i) => {
        const b = el('button', 'avail-chip', h.name);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(house === i - 1));
        b.addEventListener('click', () => { house = i - 1; set(null, null); renderFilter(); });
        filter.append(b);
      });
    }

    function nightState(night) {
      if (night < today) return 'is-past';
      const free = candidates().filter((h) => !isBooked(h, night));
      if (!free.length) return 'is-full';
      return withFilter && house < 0 && free.length === 1 && houses.length > 1 ? 'is-few' : 'is-free';
    }

    // Czy dzień da się kliknąć: jako przyjazd (wolna noc) albo, po wybraniu przyjazdu, jako wyjazd.
    function selectable(date, state) {
      if (state === 'is-past') return false;
      if (start && !end && date > start) return date >= addDays(start, MIN_NIGHTS) && date <= latestEnd(start);
      return state !== 'is-full';
    }

    function month(y, m) {
      const box = el('div', 'avail-month');
      const title = el('h3', 'avail-title', `${MONTHS[m]} ${y}`);
      const grid = el('div', 'avail-grid');
      grid.setAttribute('role', 'group');
      grid.setAttribute('aria-label', `${MONTHS[m]} ${y}`);
      DOW.forEach((d) => { const h = el('span', 'avail-dow', d); h.setAttribute('aria-hidden', 'true'); grid.append(h); });
      for (let i = (new Date(y, m, 1).getDay() + 6) % 7; i > 0; i--) grid.append(el('span'));
      const days = new Date(y, m + 1, 0).getDate();
      for (let d = 1; d <= days; d++) {
        const date = `${y}-${pad(m + 1)}-${pad(d)}`;
        const state = nightState(date);
        const b = el('button', `avail-day ${state}`, String(d));
        b.type = 'button';
        b.dataset.date = date;
        const label = { 'is-past': 'miniony', 'is-full': 'zajęte', 'is-few': 'ostatni wolny domek', 'is-free': 'wolne' }[state];
        const ok = selectable(date, state);
        b.setAttribute('aria-label', `${human(date)}, ${label}${start && !end && ok && date > start ? ', możliwy wyjazd' : ''}`);
        if (!ok) b.disabled = true;
        if (start && date === start) { b.classList.add('is-start'); b.setAttribute('aria-pressed', 'true'); }
        if (end && date === end) { b.classList.add('is-end'); b.setAttribute('aria-pressed', 'true'); }
        if (start && end && date > start && date < end) b.classList.add('is-between');
        if (date === today) b.setAttribute('aria-current', 'date');
        b.addEventListener('click', () => pick(date));
        grid.append(b);
      }
      box.append(title, grid);
      return box;
    }

    function pick(date) {
      if (start && !end && date === start) set(null, null);
      else if (!start || end || date < start) set(date, null);
      else set(start, date);
      const btn = months.querySelector(`[data-date="${date}"]`);
      if (btn && !btn.disabled) btn.focus();
    }

    function renderSummary() {
      summary.textContent = '';
      const clear = el('button', 'avail-clear', 'Wyczyść');
      clear.type = 'button';
      clear.addEventListener('click', () => set(null, null));
      if (!start) { summary.append(el('p', null, note || 'Wybierz dzień przyjazdu.')); return; }
      if (!end) {
        summary.append(el('p', null, `Przyjazd ${human(start)}. Teraz wybierz dzień wyjazdu (min. ${MIN_NIGHTS} noce).`), clear);
        return;
      }
      const n = nightsBetween(start, end);
      const names = freeForStay(start, end).map((i) => houses[i].name).join(', ');
      summary.append(el('p', null, `${human(start)} – ${human(end)} (${n} ${nightsWord(n)}). Wolne: ${names}.`));
      const extra = action && action(api);
      if (extra) summary.append(extra);
      summary.append(clear);
    }

    function render() {
      const now = new Date();
      offset = Math.max(0, Math.min(offset, MAX_MONTHS - count));
      prev.disabled = offset === 0;
      next.disabled = offset >= MAX_MONTHS - count;
      months.textContent = '';
      for (let i = 0; i < count; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() + offset + i, 1);
        months.append(month(d.getFullYear(), d.getMonth()));
      }
      renderSummary();
    }

    /** Ustawia termin; zwraca false, gdy nie jest w całości wolny (wtedy nic nie zmienia). */
    function set(a, b, { quiet = false, show = false } = {}) {
      if (a && b && (nightsBetween(a, b) < MIN_NIGHTS || !freeForStay(a, b).length)) return false;
      start = a; end = b; note = '';
      if (show && a) { const d = parse(a), now = new Date(); offset = (d.getFullYear() - now.getFullYear()) * 12 + d.getMonth() - now.getMonth(); }
      render();
      if (!quiet && onChange) onChange(start, end);
      return true;
    }

    const api = {
      el: root,
      get start() { return start; },
      get end() { return end; },
      get house() { return house < 0 ? null : houses[house].name; },
      set,
      setNote(text) { note = text; renderSummary(); },
      focus() { (months.querySelector('.avail-day:not(:disabled)') || next).focus(); },
      init() { if (withFilter) renderFilter(); render(); },
    };
    return api;
  }

  // --- Formularz: tylko wolne terminy -------------------------------------------------
  function setupForm() {
    const row = checkin.closest('.field-row');
    if (!row) return null;
    const box = el('fieldset', 'field date-pick');
    const legend = el('legend', null, 'Termin pobytu ');
    const req = el('span', 'req', '*');
    req.setAttribute('aria-hidden', 'true');
    legend.append(req);
    const error = el('p', 'date-pick-error');
    error.id = 'date-pick-error';
    error.setAttribute('role', 'alert');

    const cal = createCalendar({
      count: 1,
      withFilter: false,
      onChange: (a, b) => {
        checkin.value = a && b ? a : '';
        checkout.value = a && b ? b : '';
        if (a && b) error.textContent = '';
      },
    });
    box.append(legend, el('p', 'date-pick-hint', 'Zaznaczyć można tylko wolne dni.'), cal.el, error);

    // Zwykłe pola daty zostają (bez JS to one działają), ale ukryte: wartości wpisuje kalendarz.
    checkin.type = checkout.type = 'hidden';
    checkin.required = checkout.required = false;
    row.hidden = true;
    row.after(box);
    cal.init();

    // Capture: zatrzymuje wysyłkę, zanim zrobi to skrypt wysyłający w tle (main.js).
    form.addEventListener('submit', (e) => {
      if (checkin.value && checkout.value) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      error.textContent = cal.start ? 'Wybierz jeszcze dzień wyjazdu.' : 'Wybierz wolny termin pobytu: dzień przyjazdu i wyjazdu.';
      box.scrollIntoView({ block: 'center' });
      cal.focus();
    }, true);
    return cal;
  }

  // --- Sekcja „Wolne terminy” ------------------------------------------------------------
  function setupSection(formCal, updatedText) {
    const cal = createCalendar({
      count: 2,
      withFilter: true,
      action: (c) => {
        const a = el('a', 'btn btn-sage btn-small', 'Zapytaj o ten termin');
        a.href = '#rezerwacja';
        a.addEventListener('click', () => {
          if (formCal) formCal.set(c.start, c.end, { show: true });
          const msg = document.getElementById('f-msg');
          if (msg && !msg.value && c.house) msg.value = `Interesuje mnie ${c.house}.`;
        });
        return a;
      },
    });
    section.textContent = '';
    section.append(cal.el, el('p', 'avail-updated', updatedText));
    cal.init();
  }

  if (section) section.setAttribute('aria-busy', 'true');
  fetch(src, { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((data) => {
      houses = data.houses || [];
      if (!houses.length) throw new Error('empty');
      if (!(Date.now() - new Date(data.updated) < MAX_AGE_H * 36e5)) throw new Error('stale');
      const formCal = form && checkin && checkout ? setupForm() : null;
      if (section) {
        const u = new Date(data.updated);
        setupSection(formCal, `Ostatnia aktualizacja: ${u.toLocaleString('pl-PL', { dateStyle: 'long', timeStyle: 'short' })}. Ostateczne potwierdzenie terminu otrzymasz od nas.`);
      }
    })
    .catch(() => {
      if (!section) return;
      section.textContent = '';
      const p = el('p', 'avail-fallback', 'Kalendarz wolnych terminów jest chwilowo niedostępny. ');
      const a = el('a', null, 'Zapytaj nas o termin');
      a.href = '#rezerwacja';
      p.append(a, document.createTextNode('.'));
      section.append(p);
    })
    .finally(() => section?.removeAttribute('aria-busy'));
})();
