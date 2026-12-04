// Code shared by the host screen and the phone screen.
(function () {
  'use strict';
  const cfg = window.MAFIA_CONFIG || {};
  const BASE = String(cfg.server || '').replace(/\/+$/, '');

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const ROLES = {
    mafia: { name: 'Mafia', team: 'mafia', teamLabel: 'Mafia', power: 'Each night, wake with your team and choose someone to kill.', goal: 'You win when the Mafia equals or outnumbers everyone else.' },
    godfather: { name: 'Godfather', team: 'mafia', teamLabel: 'Mafia', power: 'You lead the Mafia. You wake with your team, your pick breaks ties, and the Detective sees you as innocent.', goal: 'You win when the Mafia equals or outnumbers everyone else.' },
    doctor: { name: 'Doctor', team: 'town', teamLabel: 'Town', power: 'Each night, choose one player to save. You can save yourself, but not the same player two nights in a row.', goal: 'You win when every member of the Mafia is out.' },
    detective: { name: 'Detective', team: 'town', teamLabel: 'Town', power: 'Each night, choose one player and learn whether they are Mafia.', goal: 'You win when every member of the Mafia is out.' },
    jester: { name: 'Jester', team: 'jester', teamLabel: 'On your own', power: 'You have no night power.', goal: 'Get the town to vote you out during the day, and you win alone.' },
    villager: { name: 'Villager', team: 'town', teamLabel: 'Town', power: 'You have no night power. Your vote is your weapon.', goal: 'You win when every member of the Mafia is out.' },
  };
  const teamOf = (role) => (ROLES[role] ? ROLES[role].team : null);
  function rolePhrase(role) {
    if (role === 'mafia') return 'Mafia';
    if (role === 'villager') return 'a Villager';
    return 'the ' + ROLES[role].name;
  }
  function wonGame(role, winner) {
    if (!winner || !role) return false;
    return winner === 'jester' ? role === 'jester' : teamOf(role) === winner;
  }

  // Seat colours: mid-tone hues that carry white initials on both the night
  // and the day palette. Assigned by seat, never by role.
  const AVATAR_COLORS = ['#c2453c', '#c9652a', '#a98314', '#5f9128', '#2b8f5d', '#1b8a85', '#2879b0', '#3b5fc4', '#6a4fc2', '#9044ad', '#b83c80', '#7a6b5a'];
  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/);
    const first = Array.from(parts[0] || '?')[0] || '?';
    const second = parts.length > 1 ? Array.from(parts[parts.length - 1])[0] || '' : '';
    return (first + second).toUpperCase();
  }
  function avatar(p, size, extra) {
    const color = AVATAR_COLORS[(Number(p.id) - 1 + AVATAR_COLORS.length * 10) % AVATAR_COLORS.length];
    return `<span class="av ${extra || ''}" style="--av:${size || 40}px;--c:${color}" aria-hidden="true">${esc(initials(p.name))}</span>`;
  }

  // Update a container in place: only nodes that changed are replaced, so
  // buttons survive live updates and taps are not lost. A node marked
  // data-keep="<key>" is left alone while its key stays the same.
  function sameAttrs(a, b) {
    if (a.attributes.length !== b.attributes.length) return false;
    for (const { name, value } of a.attributes) if (b.getAttribute(name) !== value) return false;
    return true;
  }
  function morph(cur, next) {
    const a = Array.from(cur.childNodes);
    const b = Array.from(next.childNodes);
    if (a.length !== b.length) { cur.replaceChildren(...b); return; }
    b.forEach((n, i) => {
      const o = a[i];
      if (o.isEqualNode(n)) return;
      const both = o.nodeType === 1 && n.nodeType === 1;
      if (both && o.hasAttribute('data-keep') && o.getAttribute('data-keep') === n.getAttribute('data-keep')) return;
      if (both && o.tagName === n.tagName && sameAttrs(o, n)) morph(o, n);
      else o.replaceWith(n);
    });
  }
  function patch(el, html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    morph(el, tpl.content);
  }

  async function post(path, body) {
    const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    data.status = r.status;
    return data;
  }

  // A server-sent event stream that reconnects on its own, including after the
  // phone wakes from sleep.
  function stream(pathFn, { onMessage, onState }) {
    let es = null;
    let downTimer = null;
    let stopped = false;
    function open() {
      if (stopped) return;
      if (es) es.close();
      es = new EventSource(BASE + pathFn());
      es.onopen = () => { clearTimeout(downTimer); onState && onState(true); };
      es.onerror = () => {
        clearTimeout(downTimer);
        downTimer = setTimeout(() => onState && onState(false), 2500);
        if (es.readyState === 2) setTimeout(open, 2000); // closed for good: try again
      };
      es.onmessage = (e) => onMessage(e.data);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && (!es || es.readyState === 2)) open();
    });
    open();
    return {
      reopen: open,
      stop() { stopped = true; if (es) es.close(); },
    };
  }

  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem(key);
        return v == null ? fallback : JSON.parse(v);
      } catch { return fallback; }
    },
    set(key, value) {
      try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); } catch {}
    },
  };

  // Haptics: the native apps get the Capacitor plugin; browsers fall back to vibrate.
  function buzz(pattern) {
    try {
      const H = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Haptics;
      if (H) { H.vibrate({ duration: 200 }); return; }
      if (navigator.vibrate) navigator.vibrate(pattern || [150, 90, 150]);
    } catch {}
  }

  // Night or day palette. Also tints the browser bar, and in the apps sets the
  // status bar text to light on the night sky and dark on the day sky.
  let currentSky = null;
  function setSky(name) {
    if (name === currentSky) return;
    currentSky = name;
    document.documentElement.dataset.sky = name;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = name === 'day' ? '#e8edf0' : '#0b1324';
    try {
      const bar = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.StatusBar;
      if (bar) bar.setStyle({ style: name === 'day' ? 'LIGHT' : 'DARK' }).catch(() => {});
    } catch {}
  }

  // The rules, shown from the host screen and from every phone. With game
  // settings, only the roles in this game are listed.
  function rulesHTML(settings) {
    const on = (k) => !settings || settings[k];
    const roles = ['mafia', on('godfather') && 'godfather', on('doctor') && 'doctor', on('detective') && 'detective', on('jester') && 'jester', 'villager'].filter(Boolean);
    return `
      <div class="rules">
        <section>
          <h3>The idea</h3>
          <p>A few players are secretly the Mafia. Everyone else is the town. The Mafia remove one person each night; the town talks it out each day and votes someone out. Nobody knows who is who, except the Mafia, who know each other.</p>
        </section>
        <section>
          <h3>A round</h3>
          <ol>
            <li><b>Night.</b> Everyone closes their eyes. The host calls each role in turn${on('doctor') || on('detective') ? ': the Mafia first, then the ' + [on('doctor') && 'Doctor', on('detective') && 'Detective'].filter(Boolean).join(', then the ') : ''}. When yours is called, open your eyes, make your pick on your phone, and close them again.</li>
            <li><b>Morning.</b> Everyone opens their eyes. The host reveals what happened in the night.</li>
            <li><b>Day.</b> Talk. Share what you noticed, accuse, defend, bluff. You can mark your own private hunches on your phone. When you are done talking, tap Ready to vote; once everyone still in is ready, the vote opens.</li>
            <li><b>Vote.</b> Vote on your phone for who should leave, or skip. ${on('trial') ? 'Most votes goes on trial.' : 'Most votes is out.'} A tie, or more skips than votes, means nobody leaves.</li>${on('trial') ? `
            <li><b>Trial.</b> The accused gets 30 seconds to make their case out loud. Then everyone else votes guilty or innocent on their phone. Guilty needs more votes than innocent, so a tie spares them. If they are found guilty, they get a moment for last words, then they are out.</li>` : ''}
          </ol>
        </section>
        <section>
          <h3>Roles in this game</h3>
          <dl>${roles.map((r) => `<dt>${ROLES[r].name}${ROLES[r].teamLabel !== ROLES[r].name ? ` <span>${ROLES[r].teamLabel}</span>` : ''}</dt><dd>${ROLES[r].power} ${ROLES[r].goal}</dd>`).join('')}</dl>
        </section>
        <section>
          <h3>Winning</h3>
          <p>The town wins when every member of the Mafia is out. The Mafia win when they equal or outnumber everyone else.${on('jester') ? ' The Jester wins alone by getting voted out.' : ''}</p>
        </section>
        <section>
          <h3>Fair play</h3>
          <ul>
            <li>Keep your eyes closed at night unless your role is called.</li>
            <li>Never show anyone your phone. Saying what your role is counts as part of the game; showing it does not.</li>
            <li>Once you are out, stay quiet until the game ends.</li>
          </ul>
        </section>
      </div>`;
  }

  const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);

  window.Mafia = { BASE, esc, ROLES, teamOf, rolePhrase, wonGame, avatar, initials, patch, post, stream, store, buzz, setSky, mmss, normCode, rulesHTML };
})();
