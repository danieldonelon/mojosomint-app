/* 90-day protocol helpers. Wording lives in doctrine.js. */
(function () {
  "use strict";
  function dayBy(n) {
    var days = (window.MOJO && MOJO.days) || [];
    for (var i = 0; i < days.length; i++) if (days[i].day === n) return days[i];
    return null;
  }
  function ruleBy(n) {
    var rules = (window.MOJO && MOJO.rules) || [];
    for (var i = 0; i < rules.length; i++) if (rules[i].n === Number(n)) return rules[i];
    return null;
  }
  function index(start, date) {
    var a = start.split("-").map(Number);
    var b = date.split("-").map(Number);
    var da = Date.UTC(a[0], a[1] - 1, a[2]);
    var db = Date.UTC(b[0], b[1] - 1, b[2]);
    return Math.round((db - da) / 86400000) + 1;
  }
  function forDate(start, date) {
    var n = index(start || date, date);
    if (n < 1 || n > 90) return null;
    return dayBy(n);
  }
  function spec(day) {
    if (!day) return null;
    var t = (day.title + " " + day.line + " " + day.discipline).toLowerCase();
    var duration = 30;
    var windowName = "morning";
    if (/train|same clock|deload|session you wanted|long session/.test(t)) {
      duration = 45;
    } else if (/90-minute|focus|door closed|deep work|one tab|stolen|single-task|focus fortress/.test(t)) {
      duration = 90;
    } else if (/uncomfortable|hard thing|hard file|dread|avoiding|harder right|hard finish/.test(t)) {
      duration = 45;
    } else if (/1%|one percent|visibility|write it down|write yesterday/.test(t)) {
      duration = 15;
      windowName = "evening";
    } else if (/intention|plan the next|four hours|afternoon slump|intentional evening/.test(t)) {
      duration = 15;
      windowName = /evening|slump/.test(t) ? "evening" : "morning";
    } else if (/silence|broadcast|build|ship|draft|status/.test(t)) {
      duration = 60;
    } else if (/excuse|comfort|desire|reward/.test(t)) {
      duration = 15;
      windowName = /comfort|desire|reward/.test(t) ? "evening" : "morning";
    } else if (/finish|open loop|close the|cold finish/.test(t)) {
      duration = 30;
    }
    return {
      title: String(day.title || "").replace(/\.$/, ""),
      duration: duration,
      window: windowName,
      notes: day.discipline || "",
      codeRule: day.rule,
      day: day.day
    };
  }
  function findGap(segments, duration, from, to, notBefore) {
    var start = Math.max(from, notBefore || from);
    start = Math.ceil(start / 15) * 15;
    function free(s) {
      var e = s + duration;
      if (e > to) return false;
      for (var i = 0; i < segments.length; i++) {
        if (s < segments[i].end && e > segments[i].start) return false;
      }
      return true;
    }
    for (var t = start; t + duration <= to; t += 15) if (free(t)) return t;
    return null;
  }
  window.MMProtocol = {
    dayBy: dayBy,
    ruleBy: ruleBy,
    index: index,
    forDate: forDate,
    spec: spec,
    findGap: findGap
  };
})();
