(function () {
  "use strict";
  var KEY = "mm.pwa";
  var LEGACY = "mojosomint";
  var SCHEMA = 4;
  var D = window.MM_DATA;
  var MS = window.MMSchedule;
  var MP = window.MMProtocol;

  function iso(d) {
    d = d || new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function esc(t) {
    return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function hm(s) { return MS.hm(s); }
  function nowMin() { var n = new Date(); return n.getHours() * 60 + n.getMinutes(); }
  function reminders() {
    return { enabled: false, morning: "06:30", evening: "21:00", lastMorning: "", lastEvening: "" };
  }
  function blank() {
    return {
      schema: SCHEMA,
      setupDone: false,
      archetype: null,
      profile: { name: "", vocation: "", why: "" },
      protocolStart: iso(),
      days: {},
      goals: [],
      inbox: [],
      journal: [],
      journals: {},
      reminders: reminders(),
      metrics: { opens: 0, commitments: 0, completions: 0, storeClicks: 0 },
      created: iso(),
      schedule: MS.blank(iso())
    };
  }
  function migrate(s) {
    if (!s || typeof s !== "object") return blank();
    if (!s.schema || s.schema < 2) {
      var b = blank();
      b.archetype = s.archetype || null;
      b.days = s.days || {};
      b.goals = s.goals || [];
      b.journal = s.journal || [];
      s = b;
    }
    if (!s.schedule || !Array.isArray(s.schedule.events)) s.schedule = MS.blank(iso());
    if (!s.schedule.life) s.schedule.life = MS.defaultLife();
    s.schedule.selected = null;
    s.profile = Object.assign({ name: "", vocation: "", why: "" }, s.profile || {});
    s.inbox = Array.isArray(s.inbox) ? s.inbox : [];
    s.journals = s.journals && typeof s.journals === "object" ? s.journals : {};
    s.goals = (s.goals || []).map(function (g) {
      g.minutes = g.minutes || 30;
      g.freq = g.freq || "daily";
      return g;
    });
    s.reminders = Object.assign(reminders(), s.reminders || {});
    if (!s.protocolStart) s.protocolStart = iso();
    if (s.setupDone == null) s.setupDone = (s.schedule.events || []).length > 0;
    s.metrics = Object.assign(blank().metrics, s.metrics || {});
    s.schema = SCHEMA;
    return s;
  }
  function fromLegacy(raw) {
    var b = blank();
    b.setupDone = true;
    try {
      var o = JSON.parse(raw);
      (o.goals || []).forEach(function (g) {
        var t = g.title || g.name;
        if (t) b.goals.push({ id: uid(), text: String(t), kind: "goal", minutes: 30, freq: "daily" });
      });
      Object.keys(o.journals || {}).forEach(function (d) {
        var n = o.journals[d] && o.journals[d].note;
        if (n) b.journal.push({ id: uid(), date: d, text: String(n) });
      });
    } catch (e) {}
    return b;
  }
  function idbSet(json) {
    try {
      var req = indexedDB.open("mm", 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("kv"); };
      req.onsuccess = function () {
        var tx = req.result.transaction("kv", "readwrite");
        tx.objectStore("kv").put(json, "state");
      };
    } catch (e) {}
  }
  function idbGet() {
    return new Promise(function (resolve) {
      try {
        var req = indexedDB.open("mm", 1);
        req.onupgradeneeded = function () { req.result.createObjectStore("kv"); };
        req.onerror = function () { resolve(null); };
        req.onsuccess = function () {
          var tx = req.result.transaction("kv", "readonly");
          var g = tx.objectStore("kv").get("state");
          g.onsuccess = function () { resolve(g.result || null); };
          g.onerror = function () { resolve(null); };
        };
      } catch (e) { resolve(null); }
    });
  }

  var S = blank();
  function save() {
    var json = JSON.stringify(S);
    try { localStorage.setItem(KEY, json); } catch (e) {}
    idbSet(json);
  }
  function boot(state) {
    S = state;
    S.metrics.opens++;
    save();
    render();
    checkReminders();
  }
  function start() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) {}
    if (raw) {
      try { boot(migrate(JSON.parse(raw))); return; } catch (e) {}
    }
    idbGet().then(function (backup) {
      if (backup) {
        try { boot(migrate(JSON.parse(backup))); return; } catch (e) {}
      }
      var legacy = null;
      try { legacy = localStorage.getItem(LEGACY); } catch (e2) {}
      boot(legacy ? fromLegacy(legacy) : blank());
    });
  }

  var V = document.getElementById("view");
  var tab = "today";
  var showClose = false;
  var editCommit = false;
  var closeKept = "yes";
  var browseN = 1;
  var ED = null;
  var SH = null;
  var msgTimer = 0;

  function h(html) { V.innerHTML = html; }
  function journal(date) {
    return S.journals[date] || { marks: {}, note: "", onePercent: "", closed: false };
  }
  function ensureJournal(date) {
    if (!S.journals[date]) S.journals[date] = { marks: {}, note: "", onePercent: "", closed: false };
    if (!S.journals[date].marks) S.journals[date].marks = {};
    return S.journals[date];
  }
  function dayClosed(date) {
    var d = S.days[date];
    return !!(d && d.closed) || !!journal(date).closed;
  }
  function proto(date) { return MP.forDate(S.protocolStart, date); }
  function placed(dayN, date) {
    return (S.schedule.events || []).some(function (e) {
      if (e.protocolDay !== dayN) return false;
      if ((e.skippedDates || []).indexOf(date) >= 0) return false;
      if (!e.recur || e.recur === "none") return e.date === date;
      return true;
    });
  }
  function windowRange(name) {
    var w = (window.MOJO && MOJO.windows && MOJO.windows[name]) || [5, 23];
    return { from: w[0] * 60, to: w[1] * 60 };
  }
  function slot(date, duration, windowName) {
    var segs = MS.segments(S.schedule, date);
    var wr = windowRange(windowName || "any");
    var from = Math.max(wr.from, MS.START());
    var to = Math.min(wr.to, 23 * 60);
    var notBefore = date === iso() ? nowMin() : from;
    var hit = MP.findGap(segs, duration, from, to, notBefore);
    if (hit == null && windowName !== "any") hit = slot(date, duration, "any");
    if (hit == null) {
      var n = date === iso() ? nowMin() : from;
      hit = Math.max(MS.START(), Math.round(n / 15) * 15);
    }
    return hit;
  }
  function addBlock(partial) {
    var date = partial.date || iso();
    var duration = partial.duration || 30;
    var start = partial.start != null ? partial.start : slot(date, duration, partial.window || "any");
    S.schedule.events.push({
      id: MS.uid(),
      title: partial.title,
      notes: partial.notes || "",
      start: start,
      duration: duration,
      recur: "none",
      tone: partial.tone || "mint",
      date: date,
      completedDates: [],
      skippedDates: [],
      protocolDay: partial.protocolDay || null,
      codeRule: partial.codeRule || null
    });
    save();
  }
  function freqOk(freq, date) {
    var parts = date.split("-").map(Number);
    var day = new Date(parts[0], parts[1] - 1, parts[2]).getDay();
    if (freq === "weekdays") return day >= 1 && day <= 5;
    if (freq === "weekends") return day === 0 || day === 6;
    return true;
  }
  function isDone(ev, date) { return (ev.completedDates || []).indexOf(date) >= 0; }
  function agenda(date) {
    var mins = nowMin();
    var segs = MS.segments(S.schedule, date);
    var current = null;
    var next = null;
    if (date === iso()) {
      current = segs.filter(function (s) { return mins >= s.start && mins < s.end; })[0] || null;
      next = segs.filter(function (s) { return s.start > mins; })[0] || null;
    } else {
      next = segs[0] || null;
    }
    return { current: current, next: next, count: segs.length, done: segs.filter(function (s) { return isDone(s.ev, date); }).length };
  }
  function blockLine(seg, date) {
    if (!seg) return "";
    var done = isDone(seg.ev, date);
    var end = seg.spill ? (seg.ev.start + seg.ev.duration) % 1440 : seg.ev.start + seg.ev.duration;
    return '<div class="next"><div class="kicker">' + (done ? "Done" : "Now") + "</div><h2>" + esc(seg.ev.title) + "</h2><p class=\"muted\">" +
      esc(labRange(seg)) + "</p>" +
      (seg.spill ? "" : '<button type="button" data-chk="' + esc(seg.ev.id) + '">' + (done ? "Mark not done" : "Mark done") + "</button>") +
      "</div>";
  }
  function labRange(seg) {
    var e = seg.ev;
    var end = e.start + e.duration;
    function lab(m) {
      m = ((m % 1440) + 1440) % 1440;
      var h = Math.floor(m / 60);
      return ((h + 11) % 12 + 1) + ":" + String(m % 60).padStart(2, "0") + (h >= 12 ? " PM" : " AM");
    }
    return lab(seg.spill ? e.start : seg.start) + " – " + lab(seg.spill ? seg.end : end) + (end > 1440 ? " next day" : "");
  }
  function greet() {
    var hour = new Date().getHours();
    var name = (S.profile.name || "").trim();
    var line = hour < 12 ? "The first hours belong to you" : hour < 17 ? "Protect the block" : "Finish cleanly";
    return name ? line + ", " + name + "." : line + ".";
  }
  function yesterdayMissed() {
    var y = MS.add(iso(), -1);
    var d = S.days[y];
    return !!(d && d.text && !d.done && !dayClosed(y));
  }

  function setupView() {
    var life = S.schedule.life || MS.defaultLife();
    return '<p class="kicker">Ninety days</p><h1>Set the day you actually live.</h1>' +
      '<p class="muted">Sleep, training, and work stay fixed. The protocol and the one commitment sit in what remains. You can change the times later.</p>' +
      '<label for="su-name">Name <span class="muted">(private, optional)</span></label><input id="su-name" maxlength="40" value="' + esc(S.profile.name) + '" autocomplete="name">' +
      '<div class="sc-2"><div><label for="su-bed">Bed</label><input type="time" id="su-bed" value="' + esc(life.bed) + '"></div>' +
      '<div><label for="su-wake">Wake</label><input type="time" id="su-wake" value="' + esc(life.wake) + '"></div></div>' +
      '<label for="su-train">Train</label><input type="time" id="su-train" value="' + esc(life.train) + '">' +
      '<div class="sc-2"><div><label for="su-ws">Work starts</label><input type="time" id="su-ws" value="' + esc(life.workStart) + '"></div>' +
      '<div><label for="su-we">Work ends</label><input type="time" id="su-we" value="' + esc(life.workEnd) + '"></div></div>' +
      '<label for="su-c">Today I will…</label><input id="su-c" maxlength="140" placeholder="One meaningful commitment">' +
      '<div class="row"><button type="button" class="primary" id="su-go">Start the ninety</button></div><p id="su-msg" class="muted" role="status"></p>';
  }

  function todayView() {
    var date = iso();
    var t = S.days[date];
    var ag = agenda(date);
    var p = proto(date);
    var sp = MP.spec(p);
    var rule = p ? MP.ruleBy(p.rule) : null;
    var n = MP.index(S.protocolStart, date);
    var html = '<p class="kicker">' + esc(greet()) + "</p><h1>" + esc(new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })) + "</h1>";
    if (yesterdayMissed()) {
      html += '<div class="banner"><p>Yesterday was missed. Today counts the same. One commitment.</p></div>';
    }
    if (!dayClosed(date) && new Date().getHours() >= 20) {
      html += '<div class="banner"><p>Close the day. The standard, the 1%, and tomorrow’s first commitment.</p><button type="button" class="primary" id="close-day-banner">Close the day</button></div>';
    }
    html += '<div class="statrow"><div><b>' + (n >= 1 && n <= 90 ? n : "—") + '</b><span>of 90</span></div><div><b>' + ag.done + "/" + ag.count + '</b><span>blocks done</span></div></div>';
    html += '<div id="live-now">' + (ag.current ? blockLine(ag.current, date) : '<div class="next"><div class="kicker">Now</div><p class="muted">Nothing scheduled this minute.</p></div>') + "</div>";
    html += '<div id="live-next">' + (ag.next ? '<div class="next"><div class="kicker">Up next</div><h2>' + esc(ag.next.ev.title) + '</h2><p class="muted">' + esc(labRange(ag.next)) + "</p></div>" : "") + "</div>";

    html += '<h2>Commitment</h2>';
    if (!t || editCommit) {
      var seed = t ? t.text : "";
      html += '<label for="c">Today I will…</label><input id="c" maxlength="140" autocomplete="off" value="' + esc(seed) + '">' +
        '<div class="row"><button type="button" class="primary" id="set">' + (t ? "Save" : "Commit") + "</button>" +
        (t ? '<button type="button" id="cancel-edit">Cancel</button>' : "") + "</div>";
    } else {
      html += '<div class="card ' + (t.done ? "done" : "") + '"><div class="muted">Your commitment</div><h2>' +
        (t.done ? '<span class="check">✓</span> ' : "") + esc(t.text) + "</h2>" +
        (t.done ? '<p>Kept.</p><div class="row"><button type="button" id="chg">Change</button></div>' : '<div class="row"><button type="button" class="primary" id="done">Mark done</button><button type="button" id="chg">Change</button></div>') +
        (t.reflection ? '<p class="muted">' + esc(t.reflection) + "</p>" : "") + "</div>";
    }

    html += '<h2>Protocol</h2>';
    if (!p) {
      html += n > 90
        ? '<div class="card"><p>The ninety is complete. Finish cleanly, then begin again 1% better.</p><button type="button" id="restart">Begin again</button></div>'
        : '<div class="card"><p>The protocol starts ' + esc(S.protocolStart) + ".</p></div>";
    } else {
      var on = placed(p.day, date);
      html += '<div class="card"><div class="kicker">Day ' + p.day + " · Week " + p.week + "</div><h2>" + esc(p.title) + "</h2><p>" + esc(p.line) + "</p>" +
        (rule ? '<p class="kicker">' + esc(rule.roman) + ". " + esc(rule.title) + "</p>" : "") +
        "<p>" + esc(p.discipline) + "</p>" +
        '<div class="row">' + (on
          ? '<button type="button" id="see-plan">On today’s plan</button>'
          : '<button type="button" class="primary" id="place-proto">Put on today</button>') +
        "</div><details><summary>The page</summary><p>" + esc(p.why) + "</p><p class=\"muted\">" + esc(p.practical) + "</p></details></div>";
    }

    html += '<h2>Capture</h2><p class="muted">Untimed work. Give it a slot when you mean it.</p>' +
      '<label for="inbox" class="sr">Capture</label><input id="inbox" maxlength="140" placeholder="Hold this, then place it">' +
      '<div class="row"><button type="button" id="add-inbox">Add to inbox</button></div><ul class="list">';
    if (!S.inbox.length) html += '<li class="muted">Inbox is empty.</li>';
    S.inbox.forEach(function (item) {
      html += '<li><span>' + esc(item.text) + '</span><span class="row"><button type="button" data-place-in="' + esc(item.id) + '">Place</button><button type="button" data-delin="' + esc(item.id) + '">Remove</button></span></li>';
    });
    html += "</ul>";
    html += '<div class="row"><button type="button" class="primary" id="close-day">' + (dayClosed(date) ? "Day closed" : "Close the day") + "</button></div>";
    if (showClose) html += closeSheet(date);
    return html;
  }

  function closeSheet(date) {
    var t = S.days[date] || {};
    var j = journal(date);
    var tomorrow = S.days[MS.add(date, 1)];
    return '<div class="sc-back" data-close></div><div class="sc-sheet" role="dialog" aria-modal="true" aria-labelledby="cl-title">' +
      '<div class="sd-top"><h2 id="cl-title">Close the day</h2><button type="button" id="cl-x" data-close aria-label="Close">✕</button></div>' +
      "<p>Held, missed, and tomorrow’s first commitment. A missed day is just a day.</p>" +
      (t.text ? "<p><strong>" + esc(t.text) + "</strong></p>" : "<p class=\"muted\">No commitment was written.</p>") +
      '<div class="row"><button type="button" id="cl-yes" data-kept="yes" aria-pressed="' + (closeKept === "yes") + '">Kept</button>' +
      '<button type="button" id="cl-no" data-kept="no" aria-pressed="' + (closeKept === "no") + '">Not today</button></div>' +
      '<label for="cl-one">One 1% improvement</label><input id="cl-one" maxlength="180" value="' + esc(j.onePercent || "") + '" placeholder="One process, one sentence.">' +
      '<label for="cl-note">What held, what slipped</label><textarea id="cl-note" maxlength="2000">' + esc(j.note || t.reflection || "") + "</textarea>" +
      '<label for="cl-tom">Tomorrow I will…</label><input id="cl-tom" maxlength="140" value="' + esc(tomorrow && tomorrow.text || "") + '">' +
      '<div class="row"><button type="button" class="primary" id="cl-save">Close the day</button><button type="button" data-close>Cancel</button></div></div>';
  }

  function reviewView() {
    var cells = "";
    var kept = 0;
    var now = new Date();
    for (var i = 6; i >= 0; i--) {
      var d = new Date(now);
      d.setDate(now.getDate() - i);
      var k = iso(d);
      var x = S.days[k];
      var state = x && x.done ? "kept" : x && x.text ? "open" : "blank";
      if (state === "kept") kept++;
      var mark = state === "kept" ? "✓" : state === "open" ? "·" : "";
      cells += '<div class="day ' + state + '">' + d.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 2) + "<br>" + mark + "</div>";
    }
    var n = MP.index(S.protocolStart, iso());
    var chain = "";
    for (var c = 1; c <= 90; c++) {
      var dt = MS.add(S.protocolStart, c - 1);
      var on = (S.days[dt] && (S.days[dt].done || S.days[dt].closed)) || journal(dt).onePercent || Object.keys(journal(dt).marks || {}).length;
      chain += '<i class="' + (on ? "on" : "") + (c === n ? " now" : "") + '"></i>';
    }
    var list = Object.keys(S.days).sort().reverse().slice(0, 14).map(function (k) {
      var x = S.days[k];
      return "<li><span>" + esc(k) + " — " + esc(x.text || "Closed") + (x.reflection ? '<br><span class="muted">' + esc(x.reflection) + "</span>" : "") +
        "</span><span>" + (x.done ? "Kept" : x.closed ? "Closed" : "Open") + "</span></li>";
    }).join("");
    var goals = S.goals.map(function (g) {
      var can = freqOk(g.freq, iso());
      return "<li><span>" + esc(g.text) + '<br><span class="muted">' + g.minutes + " min · " + esc(g.freq) + "</span></span><span class=\"row\">" +
        (can ? '<button type="button" data-place-goal="' + esc(g.id) + '">Place today</button>' : "") +
        '<button type="button" data-delgoal="' + esc(g.id) + '">Remove</button></span></li>';
    }).join("");
    return '<h1>Review</h1><p id="sum"><strong>' + kept + " of the last 7 mornings</strong> kept. Day " +
      (n >= 1 && n <= 90 ? n : "—") + ' of 90.</p><div class="week" aria-hidden="true">' + cells + '</div>' +
      '<p class="muted">A missed day is just a day. The next one counts the same. Blank mornings stay in the seven.</p>' +
      '<div class="chain" aria-label="Ninety day chain">' + chain + "</div>" +
      "<h2>Goals</h2><p class=\"muted\">Anchors to place around sleep, work, and training.</p><ul class=\"list\">" +
      (goals || '<li class="muted">No goals yet.</li>') + "</ul>" +
      '<label for="g">Add a goal</label><input id="g" maxlength="100">' +
      '<div class="sc-2"><div><label for="gmin">Minutes</label><input id="gmin" type="number" min="15" max="240" step="15" value="30"></div>' +
      '<div><label for="gfreq">Repeat</label><select id="gfreq"><option value="daily">Every day</option><option value="weekdays">Weekdays</option><option value="weekends">Weekends</option></select></div></div>' +
      '<div class="row"><button type="button" id="addg">Add</button></div>' +
      "<h2>Recent</h2><ul class=\"list\">" + (list || '<li class="muted">Nothing yet.</li>') + "</ul>";
  }

  function youView() {
    var date = iso();
    var j = journal(date);
    var p = proto(date);
    var show = MP.dayBy(browseN) || p || MP.dayBy(1);
    var rule = show ? MP.ruleBy(show.rule) : null;
    var rules = ((window.MOJO && MOJO.rules) || []).map(function (r) {
      var m = (j.marks || {})[r.n] || "";
      return '<details class="card"><summary><strong>' + esc(r.roman) + ". " + esc(r.title) + "</strong></summary><p>" + esc(r.line) + "</p><p>" + esc(r.daily) + '</p><p class="muted">' + esc(r.practical) + "</p>" +
        '<div class="row seg"><button type="button" data-mark="' + r.n + '" data-v="held" aria-pressed="' + (m === "held") + '">Held</button>' +
        '<button type="button" data-mark="' + r.n + '" data-v="missed" aria-pressed="' + (m === "missed") + '">Missed</button></div></details>';
    }).join("");
    var arch = Object.keys(D.arch).map(function (k) {
      return '<button type="button" data-arch="' + k + '" aria-pressed="' + (S.archetype === k) + '">' + D.arch[k].name.replace("The ", "") + "</button>";
    }).join("");
    var exec = ((window.MOJO && MOJO.execution) || []).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("");
    var entries = S.journal.slice().reverse().map(function (e) {
      return "<li><span><strong>" + esc(e.date) + "</strong><br>" + esc(e.text) + '</span><button type="button" data-delj="' + esc(e.id) + '">Delete</button></li>';
    }).join("");
    var rem = S.reminders;
    return '<h1>You</h1>' +
      '<h2>Profile</h2><label for="pr-name">Name</label><input id="pr-name" maxlength="40" value="' + esc(S.profile.name) + '">' +
      '<label for="pr-voc">Vocation</label><input id="pr-voc" maxlength="80" value="' + esc(S.profile.vocation) + '">' +
      '<label for="pr-why">Why this ninety</label><textarea id="pr-why" maxlength="400">' + esc(S.profile.why) + "</textarea>" +
      '<div class="row"><button type="button" id="save-pr">Save profile</button></div>' +
      "<h2>Reminders</h2><p class=\"muted\">Two only: the commitment, and the close. They fire when this app is opened after the time, or while it is in the background. Use the test so you know this phone allowed them.</p>" +
      '<div class="sc-2"><div><label for="rem-m">Morning</label><input type="time" id="rem-m" value="' + esc(rem.morning) + '"></div>' +
      '<div><label for="rem-e">Evening</label><input type="time" id="rem-e" value="' + esc(rem.evening) + '"></div></div>' +
      '<div class="row"><button type="button" class="primary" id="rem-on">' + (rem.enabled ? "Reminders on" : "Turn on reminders") + '</button><button type="button" id="rem-test">Send a test</button></div><p id="rem-msg" class="muted" role="status"></p>' +
      "<h2>The Code</h2><p class=\"muted\">Ten standards. The archetype is a preference for how you work, not a diagnosis.</p><div class=\"chips\">" + arch + "</div>" + rules +
      "<h2>Today’s log</h2>" +
      '<label for="j-one">1%</label><input id="j-one" maxlength="180" value="' + esc(j.onePercent || "") + '">' +
      '<label for="j-note">Notes</label><textarea id="j-note" maxlength="4000">' + esc(j.note || "") + "</textarea>" +
      '<div class="row"><button type="button" id="save-j">Save log</button></div>' +
      "<h2>Protocol page</h2>" +
      (show ? '<div class="card"><div class="kicker">Day ' + show.day + " · Week " + show.week + (p && p.day === show.day ? " · today" : "") + "</div><h2>" + esc(show.title) + "</h2><p>" + esc(show.line) + "</p>" +
        (rule ? '<p class="kicker">' + esc(rule.roman) + ". " + esc(rule.title) + "</p>" : "") +
        "<p>" + esc(show.discipline) + "</p>" +
        '<div class="row"><button type="button" id="p-prev">Previous</button><button type="button" id="p-today">Today’s page</button><button type="button" id="p-next">Next</button></div>' +
        '<label for="p-n">Day number</label><input id="p-n" type="number" min="1" max="90" value="' + show.day + '">' +
        '<div class="row"><button type="button" class="primary" id="p-slot">Put this page on today</button></div></div>' : "") +
      "<h2>How to run it</h2><ol class=\"code\">" + exec + "</ol>" +
      '<label for="p-start">Protocol start</label><input type="date" id="p-start" value="' + esc(S.protocolStart) + '">' +
      "<h2>Journal</h2><label for=\"j\">Entry</label><textarea id=\"j\" maxlength=\"4000\"></textarea>" +
      '<div class="row"><button type="button" id="addj">Save entry</button></div><ul class="list">' + entries + "</ul>" +
      "<h2>Your data</h2><p class=\"muted\">Stored on this device, with a second copy in the browser database. It does not sync. Export if you change phones.</p>" +
      '<div class="row"><button type="button" id="exp">Export JSON</button><button type="button" class="danger" id="wipe">Delete all data</button></div><p id="msg" class="muted" role="status"></p>' +
      "<h2>About</h2><p><strong>Quiet strength. Visible discipline.</strong> One commitment, the day’s protocol, and an honest close.</p>" +
      '<div class="row"><a class="btn" id="store" href="https://mojosomint.com" target="_blank" rel="noopener">Visit mojosomint.com</a></div>' +
      '<p class="muted">Version 2.0 · daily operating app. Install to the home screen. Version 0.4 remains on the main branch.</p>';
  }

  function planView() {
    var date = S.schedule.selected || iso();
    var p = proto(date);
    var banner = "";
    if (p && date === iso() && !placed(p.day, date)) {
      banner = '<div class="banner"><p>Day ' + p.day + " is not on the timeline. " + esc(p.title) + '</p><button type="button" class="primary" id="place-proto">Put on today</button></div>';
    }
    return banner + MS.view(S.schedule, iso());
  }

  function render() {
    document.body.classList.toggle("setup", !S.setupDone);
    var html = !S.setupDone ? setupView() : (tab === "plan" ? planView() : tab === "review" ? reviewView() : tab === "you" ? youView() : todayView());
    h(html);
    document.querySelectorAll(".tabs button").forEach(function (b) {
      var on = S.setupDone && b.dataset.tab === tab;
      b.toggleAttribute("aria-current", on);
      if (on) b.setAttribute("aria-current", "page");
    });
    if (S.setupDone && tab === "plan" && !ED && !SH) scrollNow();
  }

  function captureLive() {
    var name = document.getElementById("pr-name");
    if (name) {
      S.profile.name = name.value.trim();
      var voc = document.getElementById("pr-voc");
      var why = document.getElementById("pr-why");
      if (voc) S.profile.vocation = voc.value.trim();
      if (why) S.profile.why = why.value.trim();
    }
    var note = document.getElementById("j-note");
    var one = document.getElementById("j-one");
    if (note || one) {
      var j = ensureJournal(iso());
      if (note) j.note = note.value.trim();
      if (one) j.onePercent = one.value.trim();
    }
    var rm = document.getElementById("rem-m");
    var re = document.getElementById("rem-e");
    if (rm && rm.value) S.reminders.morning = rm.value;
    if (re && re.value) S.reminders.evening = re.value;
  }

  function commit(text) {
    text = (text || "").trim();
    if (!text) return;
    var prev = S.days[iso()] || {};
    var changed = prev.text !== text;
    S.days[iso()] = {
      text: text,
      done: changed ? false : !!prev.done,
      doneAt: changed ? "" : prev.doneAt || "",
      reflection: prev.reflection || "",
      closed: !!prev.closed,
      closedAt: prev.closedAt || ""
    };
    if (!prev.text) S.metrics.commitments++;
    editCommit = false;
    save();
    render();
  }

  function finishSetup() {
    var bed = document.getElementById("su-bed").value || "22:30";
    var wake = document.getElementById("su-wake").value || "06:15";
    var train = document.getElementById("su-train").value || wake;
    var ws = document.getElementById("su-ws").value || "09:00";
    var we = document.getElementById("su-we").value || "17:00";
    var msg = document.getElementById("su-msg");
    if (hm(we) <= hm(ws)) { msg.textContent = "Work has to end after it starts."; return; }
    S.profile.name = document.getElementById("su-name").value.trim();
    S.schedule.life = { bed: bed, wake: wake, train: train, trainDur: 45, trainRecur: "weekdays", workStart: ws, workEnd: we };
    S.schedule.events = S.schedule.events.filter(function (e) { return !e.lifeKey; }).concat(MS.lifeEvents(S.schedule.life, iso()));
    S.protocolStart = iso();
    S.setupDone = true;
    var c = document.getElementById("su-c").value.trim();
    if (c) {
      S.days[iso()] = { text: c, done: false, reflection: "", closed: false };
      S.metrics.commitments++;
    }
    save();
    tab = "today";
    render();
  }

  function saveClose() {
    var date = iso();
    var t = S.days[date] || { text: "", done: false, reflection: "" };
    var wasDone = !!t.done;
    var kept = closeKept === "yes" && !!t.text;
    t.done = kept;
    if (kept) t.doneAt = t.doneAt || new Date().toISOString();
    t.closed = true;
    t.closedAt = new Date().toISOString();
    var noteEl = document.getElementById("cl-note");
    var oneEl = document.getElementById("cl-one");
    var tomEl = document.getElementById("cl-tom");
    t.reflection = noteEl ? noteEl.value.trim() : t.reflection || "";
    S.days[date] = t;
    var j = ensureJournal(date);
    j.note = t.reflection;
    j.onePercent = oneEl ? oneEl.value.trim() : j.onePercent;
    j.closed = true;
    var tom = tomEl ? tomEl.value.trim() : "";
    if (tom) {
      var next = MS.add(date, 1);
      var existing = S.days[next] || {};
      S.days[next] = { text: tom, done: false, reflection: existing.reflection || "", closed: false };
    }
    if (kept && !wasDone) S.metrics.completions++;
    showClose = false;
    save();
    render();
  }

  function notify(body) {
    try {
      if (window.Notification && Notification.permission === "granted") {
        new Notification("MojoSoMint", { body: body, icon: "icons/icon-192.png" });
      }
    } catch (e) {}
  }
  function checkReminders() {
    if (!S.reminders.enabled || !window.Notification || Notification.permission !== "granted") return;
    var key = iso();
    var mins = nowMin();
    var morning = hm(S.reminders.morning);
    var evening = hm(S.reminders.evening);
    if (document.hidden && mins >= morning && mins < evening && S.reminders.lastMorning !== key) {
      S.reminders.lastMorning = key;
      save();
      var t = S.days[key];
      notify(t && t.text ? t.text : "Choose one commitment.");
    }
    if (document.hidden && mins >= evening && S.reminders.lastEvening !== key && !dayClosed(key)) {
      S.reminders.lastEvening = key;
      save();
      notify("Close the day. Held, missed, tomorrow’s commitment.");
    }
  }

  function scrollNow() {
    var n = document.getElementById("sc-now") || document.querySelector(".sc-ev");
    if (n && n.scrollIntoView) n.scrollIntoView({ block: "center" });
  }
  function moveNow() {
    if (tab !== "plan" || ED || SH) return;
    var n = document.getElementById("sc-now");
    var mins = nowMin();
    if (!n) return;
    n.style.top = ((mins - MS.START()) / 60 * MS.HH) + "px";
  }
  function day() { return S.schedule.selected || iso(); }
  function openEd(e) {
    ED = JSON.parse(JSON.stringify(e));
    document.getElementById("sc-modal").innerHTML = MS.editor(S.schedule, ED, day());
    document.getElementById("se-t").focus();
  }
  function openSheet(e) {
    ED = null;
    SH = e.id;
    document.getElementById("sc-modal").innerHTML = MS.detail(S.schedule, e, day());
    document.getElementById("sd-close").focus();
    bindSwipe();
  }
  function closeEd() {
    var had = SH;
    ED = null;
    SH = null;
    var m = document.getElementById("sc-modal");
    if (m) m.innerHTML = "";
    if (had) {
      var t = document.querySelector('[data-ev="' + had + '"]');
      if (t) t.focus();
    }
  }
  function bindSwipe() {
    var sh = document.getElementById("sd");
    if (!sh) return;
    var y0 = null;
    var dy = 0;
    sh.addEventListener("touchstart", function (e) {
      if (sh.scrollTop > 0) return;
      y0 = e.touches[0].clientY;
      dy = 0;
      sh.style.transition = "none";
    }, { passive: true });
    sh.addEventListener("touchmove", function (e) {
      if (y0 == null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      sh.style.transform = "translateY(" + dy + "px)";
    }, { passive: true });
    sh.addEventListener("touchend", function () {
      if (y0 == null) return;
      y0 = null;
      sh.style.transition = "";
      if (dy > 90) closeEd();
      else sh.style.transform = "";
    });
  }
  function markDone(id, date) {
    var x = S.schedule.events.find(function (q) { return q.id === id; });
    if (!x) return;
    x.completedDates = x.completedDates || [];
    var i = x.completedDates.indexOf(date);
    if (i >= 0) x.completedDates.splice(i, 1);
    else x.completedDates.push(date);
    save();
  }
  function goPlan() {
    tab = "plan";
    S.schedule.selected = null;
    showClose = false;
    render();
  }
  function placeProto(dayN) {
    var dayObj = MP.dayBy(dayN) || proto(iso());
    var sp = MP.spec(dayObj);
    if (!sp) return;
    if (placed(sp.day, iso())) { goPlan(); return; }
    addBlock({
      title: sp.title,
      notes: sp.notes,
      duration: sp.duration,
      window: sp.window,
      protocolDay: sp.day,
      codeRule: sp.codeRule,
      tone: "mint"
    });
    goPlan();
  }

  function sched(b, d) {
    var sc = S.schedule;
    if (d.close !== undefined && tab === "plan") { closeEd(); return true; }
    if (SH && /^sd-/.test(b.id)) {
      var x0 = sc.events.find(function (q) { return q.id === SH; });
      if (!x0) { closeEd(); return true; }
      if (b.id === "sd-done") { markDone(x0.id, day()); render(); openSheet(x0); document.getElementById("sd-done").focus(); return true; }
      if (b.id === "sd-edit") { SH = null; openEd(x0); return true; }
      if (b.id === "sd-skip") { (x0.skippedDates = x0.skippedDates || []).push(day()); save(); SH = null; closeEd(); render(); return true; }
      if (b.id === "sd-del") {
        var rp = x0.recur && x0.recur !== "none";
        if (!confirm(rp ? "Delete this repeating block from every day?" : "Delete this block?")) return true;
        sc.events = sc.events.filter(function (q) { return q.id !== x0.id; });
        save(); SH = null; closeEd(); render(); return true;
      }
    }
    if (b.id === "sc-prev" || b.id === "sc-next") { sc.selected = MS.add(day(), b.id === "sc-prev" ? -1 : 1); render(); return true; }
    if (b.id === "sc-today") { sc.selected = null; render(); scrollNow(); return true; }
    if (d.sday) { sc.selected = d.sday === iso() ? null : d.sday; render(); return true; }
    if (b.id === "sc-add") {
      var n = new Date();
      var m = Math.max(MS.START(), Math.round((n.getHours() * 60 + n.getMinutes()) / 15) * 15);
      openEd({ start: m, duration: 30, recur: "none", tone: "graphite" });
      return true;
    }
    if (d.chk) { markDone(d.chk, tab === "plan" ? day() : iso()); render(); return true; }
    if (d.tone && ED) {
      ED.tone = d.tone;
      document.querySelectorAll("[data-tone]").forEach(function (t) { t.setAttribute("aria-pressed", t.dataset.tone === d.tone); });
      return true;
    }
    if (b.id === "se-save" && ED) {
      var title = document.getElementById("se-t").value.trim();
      if (!title) { document.getElementById("se-t").focus(); return true; }
      var st = MS.hm(document.getElementById("se-s").value);
      var en = MS.hm(document.getElementById("se-e").value);
      var du = en - st;
      if (du <= 0) du += 1440;
      du = Math.max(15, du);
      var r = document.getElementById("se-r").value;
      var nt = document.getElementById("se-n").value.trim();
      if (ED.id) {
        var o = sc.events.find(function (q) { return q.id === ED.id; });
        if (o) { o.title = title; o.start = st; o.duration = du; o.recur = r; o.notes = nt; o.tone = ED.tone; delete o.lifeKey; }
      } else {
        sc.events.push({ id: MS.uid(), title: title, start: st, duration: du, recur: r, notes: nt, tone: ED.tone || "graphite", date: day(), completedDates: [], skippedDates: [] });
      }
      save(); closeEd(); render(); return true;
    }
    if (b.id === "se-skip" && ED) {
      var o2 = sc.events.find(function (q) { return q.id === ED.id; });
      if (o2) { (o2.skippedDates = o2.skippedDates || []).push(day()); save(); }
      closeEd(); render(); return true;
    }
    if (b.id === "se-del" && ED) {
      var rep = ED.recur && ED.recur !== "none";
      if (!confirm(rep ? "Delete this repeating block from every day?" : "Delete this block?")) return true;
      sc.events = sc.events.filter(function (q) { return q.id !== ED.id; });
      save(); closeEd(); render(); return true;
    }
    if (b.id === "sc-life") {
      var L = {};
      ["bed", "wake", "train", "workStart", "workEnd"].forEach(function (k) { L[k] = document.getElementById("sl-" + k).value || sc.life[k]; });
      sc.life = Object.assign({}, sc.life, L);
      sc.events = sc.events.filter(function (q) { return !q.lifeKey; }).concat(MS.lifeEvents(sc.life, iso()));
      save(); render(); return true;
    }
    return false;
  }

  document.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest(".sc-back") && showClose) {
      showClose = false;
      render();
      return;
    }
    var b = e.target.closest("button,a");
    if (!b) return;
    captureLive();
    var d = b.dataset;
    if (!S.setupDone) {
      if (b.id === "su-go") finishSetup();
      return;
    }
    if (d.tab) {
      tab = d.tab;
      showClose = false;
      editCommit = false;
      if (tab === "plan") S.schedule.selected = null;
      if (tab === "you") {
        var cur = proto(iso());
        browseN = cur ? cur.day : 1;
      }
      render();
      V.focus();
      return;
    }
    if (d.kept) {
      closeKept = d.kept;
      document.querySelectorAll("[data-kept]").forEach(function (btn) {
        btn.setAttribute("aria-pressed", btn.dataset.kept === closeKept);
      });
      return;
    }
    if (b.id === "close-day" || b.id === "close-day-banner") {
      closeKept = S.days[iso()] && S.days[iso()].done ? "yes" : "no";
      showClose = true;
      render();
      var sheet = document.querySelector(".sc-sheet");
      if (sheet) sheet.scrollIntoView({ block: "nearest" });
      return;
    }
    if (showClose && d.close !== undefined) { showClose = false; render(); return; }
    if (b.id === "cl-save") { saveClose(); return; }
    if (b.id === "set") commit(document.getElementById("c").value);
    else if (b.id === "cancel-edit") { editCommit = false; render(); }
    else if (b.id === "done" && S.days[iso()]) { S.days[iso()].done = true; S.days[iso()].doneAt = new Date().toISOString(); S.metrics.completions++; save(); render(); }
    else if (b.id === "chg") { editCommit = true; render(); var c = document.getElementById("c"); if (c) c.focus(); }
    else if (b.id === "place-proto") placeProto((proto(iso()) || {}).day);
    else if (b.id === "see-plan") goPlan();
    else if (b.id === "restart") { S.protocolStart = iso(); save(); render(); }
    else if (b.id === "add-inbox") {
      var inbox = document.getElementById("inbox");
      var text = inbox ? inbox.value.trim() : "";
      if (text) { S.inbox.push({ id: uid(), text: text, minutes: 30 }); save(); render(); }
    } else if (d.delin) {
      S.inbox = S.inbox.filter(function (x) { return x.id !== d.delin; });
      save(); render();
    } else if (d.placeIn) {
      var item = S.inbox.filter(function (x) { return x.id === d.placeIn; })[0];
      if (item) {
        addBlock({ title: item.text, duration: item.minutes || 30, window: "any", tone: "mint" });
        S.inbox = S.inbox.filter(function (x) { return x.id !== item.id; });
        save();
        goPlan();
      }
    } else if (b.id === "addg") {
      var g = document.getElementById("g").value.trim();
      var mins = Math.max(15, Math.min(240, Number(document.getElementById("gmin").value) || 30));
      var freq = document.getElementById("gfreq").value;
      if (g) { S.goals.push({ id: uid(), text: g, kind: "goal", minutes: mins, freq: freq }); save(); render(); }
    } else if (d.delgoal) {
      S.goals = S.goals.filter(function (x) { return x.id !== d.delgoal; });
      save(); render();
    } else if (d.placeGoal) {
      var goal = S.goals.filter(function (x) { return x.id === d.placeGoal; })[0];
      if (goal && freqOk(goal.freq, iso())) {
        addBlock({ title: goal.text, duration: goal.minutes || 30, window: "evening", tone: "mint" });
        goPlan();
      }
    } else if (b.id === "save-pr") { save(); render(); }
    else if (b.id === "rem-on") {
      if (!window.Notification) { document.getElementById("rem-msg").textContent = "This browser has no notifications."; return; }
      Notification.requestPermission().then(function (p) {
        S.reminders.enabled = p === "granted";
        save();
        var el = document.getElementById("rem-msg");
        if (el) el.textContent = p === "granted" ? "Reminders are on." : "Notifications stay off until the browser allows them.";
        var btn = document.getElementById("rem-on");
        if (btn) btn.textContent = S.reminders.enabled ? "Reminders on" : "Turn on reminders";
      });
    } else if (b.id === "rem-test") {
      if (!window.Notification) return;
      Notification.requestPermission().then(function (p) {
        if (p === "granted") notify("Reminders can reach this phone.");
        else { var el = document.getElementById("rem-msg"); if (el) el.textContent = "Allow notifications to send a test."; }
      });
    } else if (d.arch) { S.archetype = d.arch; save(); render(); }
    else if (d.mark) {
      var j = ensureJournal(iso());
      if (j.marks[d.mark] === d.v) delete j.marks[d.mark];
      else j.marks[d.mark] = d.v;
      save(); render();
    } else if (b.id === "save-j") { save(); var el = document.getElementById("save-j"); if (el) el.textContent = "Saved"; }
    else if (b.id === "p-prev") { browseN = Math.max(1, browseN - 1); render(); }
    else if (b.id === "p-next") { browseN = Math.min(90, browseN + 1); render(); }
    else if (b.id === "p-today") { var cur = proto(iso()); browseN = cur ? cur.day : 1; render(); }
    else if (b.id === "p-slot") placeProto(browseN);
    else if (b.id === "addj") {
      var text = document.getElementById("j").value.trim();
      if (text) { S.journal.push({ id: uid(), date: iso(), text: text }); save(); render(); }
    } else if (d.delj) {
      if (confirm("Delete this entry?")) { S.journal = S.journal.filter(function (x) { return x.id !== d.delj; }); save(); render(); }
    } else if (b.id === "exp") {
      var blob = new Blob([JSON.stringify(S, null, 2)], { type: "application/json" });
      var u = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = u; a.download = "mojosomint-" + iso() + ".json";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 1000);
      var m = document.getElementById("msg"); if (m) m.textContent = "Exported.";
    } else if (b.id === "wipe") {
      if (confirm("Delete ALL MojoSoMint data on this device? This cannot be undone. Export first if you want a copy.")) {
        try { localStorage.removeItem(KEY); localStorage.removeItem(LEGACY); } catch (err) {}
        S = blank(); save(); tab = "today"; showClose = false; render();
      }
    } else if (b.id === "store") { S.metrics.storeClicks++; save(); }
    else if (sched(b, d)) return;
  });

  document.addEventListener("click", function (e) {
    if (tab !== "plan" || e.target.closest("button,a,.sc-sheet")) return;
    if (e.target.closest(".sc-back")) { closeEd(); return; }
    var ev = e.target.closest("[data-ev]");
    if (ev) {
      var x = S.schedule.events.find(function (q) { return q.id === ev.dataset.ev; });
      if (x) openSheet(x);
      return;
    }
    var tr = e.target.closest("#sc-track");
    if (tr) {
      var r = tr.getBoundingClientRect();
      var m = MS.START() + Math.floor((e.clientY - r.top) / MS.HH * 4) * 15;
      openEd({ start: m, duration: 30, recur: "none", tone: "graphite" });
    }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && showClose) { showClose = false; render(); return; }
    if (e.key === "Enter" && e.target.id === "c") { e.preventDefault(); commit(e.target.value); }
    if (e.key === "Enter" && e.target.id === "su-c") { e.preventDefault(); finishSetup(); }
    if (tab !== "plan") return;
    if (e.key === "Escape" && (ED || SH)) { e.preventDefault(); closeEd(); return; }
    var ev = e.target.closest && e.target.closest("[data-ev]");
    if (ev && (e.key === "Enter" || e.key === " ") && !e.target.closest("button")) {
      e.preventDefault();
      var x = S.schedule.events.find(function (q) { return q.id === ev.dataset.ev; });
      if (x) openSheet(x);
    }
  });
  document.addEventListener("change", function (e) {
    if (e.target.id === "sc-pick" && e.target.value) {
      S.schedule.selected = e.target.value === iso() ? null : e.target.value;
      render();
    }
    if (e.target.id === "p-n") {
      browseN = Math.max(1, Math.min(90, Number(e.target.value) || 1));
      render();
    }
    if (e.target.id === "p-start" && e.target.value) {
      S.protocolStart = e.target.value;
      save();
      var cur = proto(iso());
      browseN = cur ? cur.day : browseN;
      render();
    }
    if (e.target.id === "rem-m" || e.target.id === "rem-e") { captureLive(); save(); }
  });
  document.addEventListener("visibilitychange", checkReminders);
  setInterval(function () { checkReminders(); moveNow(); }, 60000);

  start();
  if ("serviceWorker" in navigator) {
    var refreshed = false;
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (refreshed) return;
      refreshed = true;
      location.reload();
    });
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }
})();
