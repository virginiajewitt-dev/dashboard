/* ics.js — reads calendar (.ics) text and lists the events in a date window.
   Handles time zones, all-day events, repeating events, skipped dates and moved occurrences. */
(function (root) {
  const WIN_TZ = {
    'Central Standard Time': 'America/Chicago', 'Eastern Standard Time': 'America/New_York',
    'Pacific Standard Time': 'America/Los_Angeles', 'Mountain Standard Time': 'America/Denver',
    'US Mountain Standard Time': 'America/Phoenix', 'Alaskan Standard Time': 'America/Anchorage',
    'Hawaiian Standard Time': 'Pacific/Honolulu', 'UTC': 'UTC'
  };
  const DAY = 86400000;
  const DOW = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

  const fmtCache = {};
  function tzOffset(ms, tz) {
    let f = fmtCache[tz];
    if (!f) {
      f = fmtCache[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
    }
    const p = {};
    f.formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return asUtc - (ms - (((ms % 1000) + 1000) % 1000));
  }
  function zonedToUtc(y, mo, d, h, mi, s, tz) {
    const guess = Date.UTC(y, mo - 1, d, h, mi, s);
    const off1 = tzOffset(guess, tz);
    let res = guess - off1;
    const off2 = tzOffset(res, tz);
    if (off2 !== off1) res = guess - off2;
    return res;
  }
  function resolveTz(tz) {
    if (!tz) return null;
    tz = WIN_TZ[tz] || tz;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch (e) { return null; }
  }

  function unfold(text) { return text.replace(/\r?\n[ \t]/g, ''); }
  function unescapeText(s) {
    return String(s || '').replace(/\\[nN]/g, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
  }
  function splitLine(line) {
    let inQ = false, idx = -1;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') inQ = !inQ;
      else if (c === ':' && !inQ) { idx = i; break; }
    }
    if (idx < 0) return null;
    const left = line.slice(0, idx), value = line.slice(idx + 1);
    const bits = left.split(';');
    const name = bits.shift().toUpperCase();
    const params = {};
    bits.forEach(b => {
      const eq = b.indexOf('=');
      if (eq > 0) params[b.slice(0, eq).toUpperCase()] = b.slice(eq + 1).replace(/"/g, '');
    });
    return { name, params, value };
  }

  /* One date value -> { wall:{y,m,d,h,mi,s}, tz, allDay, ms } */
  function parseDate(value, params) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const allDay = (params.VALUE === 'DATE') || m[4] === undefined;
    if (allDay) return { wall: { y, m: mo, d, h: 0, mi: 0, s: 0 }, tz: null, allDay: true, ms: new Date(y, mo - 1, d).getTime() };
    const h = +m[4], mi = +m[5], s = +(m[6] || 0);
    let tz = null, ms;
    if (m[7]) { tz = 'UTC'; ms = Date.UTC(y, mo - 1, d, h, mi, s); }
    else {
      tz = resolveTz(params.TZID);
      ms = tz ? zonedToUtc(y, mo, d, h, mi, s, tz) : new Date(y, mo - 1, d, h, mi, s).getTime();
    }
    return { wall: { y, m: mo, d, h, mi, s }, tz, allDay: false, ms };
  }
  function wallToMs(wall, tz, allDay) {
    if (allDay) return new Date(wall.y, wall.m - 1, wall.d).getTime();
    if (tz === 'UTC') return Date.UTC(wall.y, wall.m - 1, wall.d, wall.h, wall.mi, wall.s);
    if (tz) return zonedToUtc(wall.y, wall.m, wall.d, wall.h, wall.mi, wall.s, tz);
    return new Date(wall.y, wall.m - 1, wall.d, wall.h, wall.mi, wall.s).getTime();
  }

  function parseRRule(v) {
    const r = {};
    v.split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) r[p.slice(0, i).toUpperCase()] = p.slice(i + 1); });
    const rule = {
      freq: r.FREQ, interval: Math.max(1, parseInt(r.INTERVAL || '1', 10)),
      count: r.COUNT ? parseInt(r.COUNT, 10) : null, until: null,
      wkst: DOW[r.WKST] !== undefined ? DOW[r.WKST] : 1,
      byday: r.BYDAY ? r.BYDAY.split(',').map(s => {
        const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(s.trim());
        return m ? { n: m[1] ? parseInt(m[1], 10) : 0, dow: DOW[m[2]] } : null;
      }).filter(Boolean) : null,
      bymonthday: r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : null,
      bymonth: r.BYMONTH ? r.BYMONTH.split(',').map(Number) : null
    };
    if (r.UNTIL) { const u = parseDate(r.UNTIL, {}); if (u) { rule.until = u.allDay ? u.ms + DAY - 1 : u.ms; } }
    return rule;
  }

  function parse(text) {
    const lines = unfold(String(text || '')).split(/\r?\n/);
    const events = [];
    let cur = null, alarmDepth = 0;
    for (const raw of lines) {
      if (!raw) continue;
      const up = raw.toUpperCase();
      if (up === 'BEGIN:VEVENT') { cur = { exdates: [], status: '', summary: '', location: '' }; continue; }
      if (up === 'END:VEVENT') {
        if (cur && cur.start) {
          if (!cur.end) cur.end = cur.start.allDay ? cur.start.ms + DAY : cur.start.ms;
          events.push(cur);
        }
        cur = null; alarmDepth = 0; continue;
      }
      if (!cur) continue;
      if (up === 'BEGIN:VALARM') { alarmDepth++; continue; }
      if (up === 'END:VALARM') { alarmDepth--; continue; }
      if (alarmDepth > 0) continue;
      const L = splitLine(raw); if (!L) continue;
      switch (L.name) {
        case 'UID': cur.uid = L.value; break;
        case 'SUMMARY': cur.summary = unescapeText(L.value); break;
        case 'LOCATION': cur.location = unescapeText(L.value); break;
        case 'STATUS': cur.status = L.value.toUpperCase(); break;
        case 'DTSTART': cur.start = parseDate(L.value, L.params); break;
        case 'DTEND': { const d = parseDate(L.value, L.params); if (d) cur.end = d.ms; break; }
        case 'DURATION': {
          const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(L.value);
          if (m && cur.start) cur.end = cur.start.ms + ((+m[1] || 0) * 7 + (+m[2] || 0)) * DAY + (+m[3] || 0) * 3600000 + (+m[4] || 0) * 60000 + (+m[5] || 0) * 1000;
          break;
        }
        case 'RRULE': cur.rrule = parseRRule(L.value); break;
        case 'EXDATE': L.value.split(',').forEach(v => { const d = parseDate(v, L.params); if (d) cur.exdates.push(d.ms); }); break;
        case 'RECURRENCE-ID': { const d = parseDate(L.value, L.params); if (d) cur.recurrenceId = d.ms; break; }
      }
    }
    return events;
  }

  const dayNum = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY);
  const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

  function matches(rule, n, s0) {
    const dt = new Date(n * DAY);
    const y = dt.getUTCFullYear(), m = dt.getUTCMonth() + 1, d = dt.getUTCDate(), dow = dt.getUTCDay();
    if (n < s0.n) return false;
    if (rule.bymonth && !rule.bymonth.includes(m)) return false;
    const wk = x => Math.floor((x + 4 - rule.wkst) / 7);
    const dayOk = () => !rule.byday || rule.byday.some(b => b.dow === dow);
    switch (rule.freq) {
      case 'DAILY': return (n - s0.n) % rule.interval === 0 && dayOk();
      case 'WEEKLY': {
        if ((wk(n) - wk(s0.n)) % rule.interval !== 0) return false;
        return rule.byday ? rule.byday.some(b => b.dow === dow) : dow === s0.dow;
      }
      case 'MONTHLY': {
        if (((y * 12 + m) - (s0.y * 12 + s0.m)) % rule.interval !== 0) return false;
        if (rule.bymonthday) {
          const last = daysIn(y, m);
          return rule.bymonthday.some(x => x === d || (x < 0 && last + x + 1 === d));
        }
        if (rule.byday) {
          const nth = Math.ceil(d / 7), fromEnd = -(Math.floor((daysIn(y, m) - d) / 7) + 1);
          return rule.byday.some(b => b.dow === dow && (b.n === 0 || b.n === nth || b.n === fromEnd));
        }
        return d === s0.d;
      }
      case 'YEARLY': {
        if ((y - s0.y) % rule.interval !== 0) return false;
        if (rule.bymonth && rule.bymonthday) return rule.bymonth.includes(m) && rule.bymonthday.includes(d);
        return m === s0.m && d === s0.d;
      }
    }
    return false;
  }

  /* Events (from parse) -> occurrences overlapping [winStart, winEnd) */
  function expand(events, winStart, winEnd, calName) {
    const out = [];
    const skip = new Set();
    events.forEach(e => { if (e.recurrenceId !== undefined && e.uid) skip.add(e.uid + '|' + e.recurrenceId); });
    const push = (e, s, en) => {
      if (!(s < winEnd && Math.max(en, s + 1) > winStart)) return;
      out.push({ summary: e.summary || '(no title)', location: e.location, start: s, end: en, allDay: e.start.allDay, cal: calName });
    };
    for (const e of events) {
      if (e.status === 'CANCELLED') continue;
      const dur = e.end - e.start.ms;
      if (!e.rrule) { push(e, e.start.ms, e.end); continue; }
      const rule = e.rrule, w = e.start.wall;
      const s0 = { n: dayNum(w.y, w.m, w.d), y: w.y, m: w.m, d: w.d };
      s0.dow = new Date(s0.n * DAY).getUTCDay();
      const lo = Math.floor(winStart / DAY) - 2 - Math.ceil(dur / DAY);
      const hi = Math.floor(winEnd / DAY) + 2;
      let from = rule.count ? s0.n : Math.max(s0.n, lo);
      let seen = 0;
      const exd = new Set(e.exdates);
      for (let n = from; n <= hi && n - from < 40000; n++) {
        if (!matches(rule, n, s0)) continue;
        const dt = new Date(n * DAY);
        const wall = { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), h: w.h, mi: w.mi, s: w.s };
        const ms = wallToMs(wall, e.start.tz, e.start.allDay);
        if (rule.until !== null && ms > rule.until) break;
        seen++;
        if (rule.count && seen > rule.count) break;
        if (exd.has(ms) || (e.uid && skip.has(e.uid + '|' + ms))) continue;
        push(e, ms, ms + dur);
      }
    }
    return out;
  }

  const api = { parse, expand, zonedToUtc };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ICS = api;
})(typeof window !== 'undefined' ? window : globalThis);
