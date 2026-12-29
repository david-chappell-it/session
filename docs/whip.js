// The private notes and whip count inside an open bill. app.js loads this only
// for the account that has private notes; the server checks again on every call.

(function () {
  const STANCES = ["yes", "no", "maybe"];
  const WORD = { yes: "Yes", no: "No", maybe: "Maybe", "": "" };
  // Utah Const. art. VI, sec. 22: a bill passes with a majority of all members elected
  const NEEDED = { H: { half: 38, two: 50 }, S: { half: 15, two: 20 } };

  // 2027 House desks, traced from Elevate Utah's seating chart: district, x, y, tilt.
  // District 12 is the Speaker's chair.
  const DESKS = [
    [68,127,209,-42],[70,160,180,-37],[6,193,149,-33],[53,229,121,-28],[52,269,99,-24],
    [74,227,240,-30],[75,266,218,-26],[56,307,197,-22],[46,348,179,-17],[49,390,164,-13],[5,433,151,-10],
    [22,571,150,10],[33,614,164,14],[37,657,179,19],[31,699,196,24],[26,739,217,28],[39,779,240,32],
    [25,741,100,27],[20,781,124,32],[21,819,149,37],[23,855,177,41],[40,890,212,45],
    [63,156,289,-50],[71,129,325,-54],[7,103,360,-59],
    [19,265,333,-27],[47,304,311,-22],[45,346,292,-18],[1,390,276,-13],[55,433,263,-10],
    [2,570,265,10],[28,615,277,14],[10,658,294,19],[59,700,314,25],[30,741,335,30],
    [42,844,293,50],[32,877,328,52],[4,911,366,50],
    [72,193,388,-40],[57,163,418,-45],[50,134,451,-49],[11,106,486,-53],
    [61,306,424,-24],[66,347,405,-19],[51,390,387,-15],[54,436,373,-12],
    [69,570,376,13],[58,617,389,18],[38,659,411,25],[3,702,434,29],
    [24,826,399,42],[27,858,430,45],[41,889,464,48],[43,919,500,51],
    [65,229,474,-41],[73,196,508,-45],[15,163,543,-47],[18,134,579,-49],
    [13,343,503,-24],[14,386,488,-18],[67,430,474,-13],
    [60,571,485,13],[29,614,499,18],[64,657,515,22],
    [44,779,480,45],[8,812,514,46],[9,844,546,51],[35,869,582,56],
    [17,271,566,-46],[48,237,601,-45],[16,204,634,-45],
    [34,729,572,43],[62,766,605,44],[36,803,641,47],
    [12,507,660,0],
  ];

  const UNSENT = "bill-whip-unsent";
  const readUnsent = () => { try { return JSON.parse(localStorage.getItem(UNSENT)) || {}; } catch { return {}; } };
  const keepUnsent = (v) => { try { localStorage.setItem(UNSENT, JSON.stringify(v)); } catch { /* full or blocked */ } };

  const SVG = "http://www.w3.org/2000/svg";
  const draw = (tag, attrs, text) => {
    const n = document.createElementNS(SVG, tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
    if (text != null) n.textContent = text;
    return n;
  };

  const lastName = (p, all) => {
    const parts = p.name.replace(/ (Jr\.|Sr\.|III|II)$/, "").split(" ");
    const last = parts.pop();
    const twins = all.filter((o) => o.chamber === p.chamber && o.name.split(" ").pop() === last);
    return twins.length > 1 ? `${p.name[0]}. ${last}` : last;
  };

  window.BillWhip = async function (box, ctx) {
    const { api, make, bill, people, committees } = ctx;
    const title = make("h2", "bb-step", "Whip count");
    const state = make("p", "bb-hint");
    state.setAttribute("role", "status");
    box.replaceChildren(title, state);

    let saved;
    try {
      saved = await api(`/api/private?bill=${encodeURIComponent(bill.id)}&title=${encodeURIComponent(bill.title)}`);
    } catch (err) {
      state.textContent = err.message;
      if (err.status === 401) {
        const again = make("button", "bb-btn", "Sign in again");
        again.type = "button";
        again.addEventListener("click", ctx.signInAgain);
        box.append(again);
      }
      return;
    }

    const spots = new Map(saved.positions.map((p) => [p.seat, { stance: STANCES.includes(p.stance) ? p.stance : "", note: p.note }]));
    let note = saved.note;
    const spot = (seat) => spots.get(seat) || { stance: "", note: "" };

    /* saving: edits wait in this browser until the server has them */
    let timer, sending = false;
    const mine = () => Object.entries(readUnsent()).filter(([, j]) => j.body.bill === bill.id);
    async function send() {
      clearTimeout(timer);
      if (sending) return;
      sending = true;
      try {
        for (let jobs = mine(); jobs.length; jobs = mine()) {
          const [key, job] = jobs[0];
          state.textContent = "Saving";
          await api(job.path, { method: "POST", body: job.body });
          const all = readUnsent();
          if (all[key] && all[key].at === job.at) delete all[key];
          keepUnsent(all);
        }
        state.textContent = "Saved";
      } catch (err) {
        state.textContent = `Not saved yet: ${err.status ? err.message : "no connection"}`;
        if (err.status !== 401 && err.status !== 403) timer = setTimeout(send, 5000);
      } finally {
        sending = false;
      }
    }
    function queue(key, path, body, delay) {
      const all = readUnsent();
      all[`${bill.id}|${key}`] = { path, body: { bill: bill.id, title: bill.title, ...body }, at: Date.now() + Math.random() };
      keepUnsent(all);
      state.textContent = "Not saved yet";
      clearTimeout(timer);
      timer = setTimeout(send, delay);
    }
    for (const [, { body }] of mine()) {
      if ("text" in body) note = body.text;
      else spots.set(body.seat, { stance: body.stance, note: body.note });
    }

    function setSpot(seat, change, delay) {
      const next = { ...spot(seat), ...change };
      spots.set(seat, next);
      queue(seat, "/api/private/position", { seat, ...next }, delay);
    }

    const text = make("textarea");
    text.rows = 3;
    text.maxLength = 20000;
    text.value = note;
    text.placeholder = "Private notes";
    text.setAttribute("aria-label", "Private notes on this bill");
    text.addEventListener("input", () => { note = text.value; queue("note", "/api/private/note", { text: note }, 800); });

    let view = "floor";
    let chamber = /^S/.test(bill.id) || bill.chamber === "S" ? "S" : "H";
    let needs = "half";
    let committee = null;
    let picked = null; // the desk whose note is open

    const choose = (label, options, get, set) => {
      const g = make("div", "bb-choose");
      g.setAttribute("role", "group");
      g.setAttribute("aria-label", label);
      options.forEach(([value, word]) => {
        const b = make("button", null, word);
        b.type = "button";
        b.setAttribute("aria-pressed", String(get() === value));
        b.addEventListener("click", () => { set(value); render(); });
        g.append(b);
      });
      return g;
    };

    function tally(members, need) {
      const n = { yes: 0, no: 0, maybe: 0 };
      members.forEach((p) => { const s = spot(p.chamber + p.district).stance; if (s) n[s]++; });
      const p = make("p", "bb-whip-count");
      p.append(make("strong", null, n.yes >= need ? `${n.yes} yes, ${need} needed` : `${n.yes} yes, ${need - n.yes} short of ${need}`),
        make("span", "bb-hint", `${n.no} no, ${n.maybe} maybe, ${members.length - n.yes - n.no - n.maybe} blank`));
      return p;
    }

    function noteField(p) {
      const seat = p.chamber + p.district;
      const i = make("input");
      i.type = "text";
      i.maxLength = 500;
      i.value = spot(seat).note;
      i.placeholder = "What they said";
      i.setAttribute("aria-label", `Note on ${p.name}`);
      i.addEventListener("input", () => setSpot(seat, { note: i.value }, 800));
      return i;
    }

    function row(p) {
      const seat = p.chamber + p.district;
      const li = make("li");
      const who = make("p", null, p.name);
      who.append(make("span", "bb-hint", ` ${p.party} ${p.district}`));
      const picks = make("div", "bb-picks");
      STANCES.forEach((s) => {
        const b = make("button", null, WORD[s]);
        b.type = "button";
        b.dataset.v = s;
        b.setAttribute("aria-pressed", String(spot(seat).stance === s));
        b.addEventListener("click", () => { setSpot(seat, { stance: spot(seat).stance === s ? "" : s }, 0); render(); });
        picks.append(b);
      });
      li.append(who, picks, noteField(p));
      return li;
    }

    // one seat on either map: a desk on the floor, a circle in committee
    function seatNode(p, x, y, tilt, round, role) {
      const seat = p.chamber + p.district;
      const s = spot(seat).stance;
      const g = draw("g", { transform: `translate(${x} ${y}) rotate(${tilt})`, role: "button", tabindex: "0",
        class: `bb-desk is-${s || "blank"} is-party-${p.party}${picked === seat ? " is-picked" : ""}`,
        "aria-label": `${p.name}, district ${p.district}${role ? `, ${role}` : ""}: ${WORD[s] || "blank"}`, "data-seat": seat });
      const name = lastName(p, people);
      g.append(round ? draw("circle", { r: 24 }) : draw("rect", { x: -21, y: -17, width: 42, height: 34, rx: 3 }),
        draw("text", { y: s ? -2 : 3, ...(name.length > 8 && { textLength: round ? 42 : 39, lengthAdjust: "spacingAndGlyphs" }) }, name));
      if (s) g.append(draw("text", { y: 11 }, WORD[s]));
      // yes, no, maybe, blank, and round again
      const turn = () => {
        picked = seat;
        setSpot(seat, { stance: STANCES[s ? STANCES.indexOf(s) + 1 : 0] || "" }, 0);
        render();
      };
      g.addEventListener("click", turn);
      g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); turn(); } });
      return g;
    }

    function floorMap(members) {
      const scroll = make("div", "bb-floor");
      const svg = draw("svg", { viewBox: "70 70 880 640", role: "group", "aria-label": "House floor. Tap a desk to change it." });
      DESKS.forEach(([district, x, y, tilt]) => {
        const p = members.find((m) => m.district === district);
        if (p) svg.append(seatNode(p, x, y, tilt));
      });
      scroll.append(svg);
      return scroll;
    }

    // Chair at the bottom, everyone else in a half ring above, two deep for big committees.
    // This is a picture of the roster, not the room's real seating.
    function committeeMap(sat) {
      const svg = draw("svg", { viewBox: "0 0 360 210", class: "bb-ring", role: "group", "aria-label": "Committee. Tap a circle to change it." });
      const chair = sat.find((m) => m.role === "chair");
      const rest = sat.filter((m) => m !== chair);
      const inner = rest.length > 10 ? Math.max(rest.length - 10, Math.round(rest.length / 3)) : 0;
      const arc = (list, r) => list.forEach((m, i) => {
        const turn = Math.PI * (list.length > 1 ? i / (list.length - 1) : 0.5);
        svg.append(seatNode(m.p, Math.round(180 - r * Math.cos(turn)), Math.round(182 - r * Math.sin(turn)), 0, true, m.role));
      });
      arc(rest.slice(0, rest.length - inner), 154);
      arc(rest.slice(rest.length - inner), 96);
      if (chair) svg.append(seatNode(chair.p, 180, 182, 0, true, chair.role));
      return svg;
    }

    // who the last tap landed on, with room to write what they said
    function pickedNote(members, roles) {
      const p = members.find((m) => m.chamber + m.district === picked);
      if (!p) return [];
      const role = roles?.get(picked);
      return [make("p", "bb-sub", `${p.name}, District ${p.district}${role ? `, ${role}` : ""}: ${WORD[spot(picked).stance] || "blank"}`), noteField(p)];
    }

    const body = make("div");
    function render() {
      // redrawing must not lose the sideways scroll, or the keyboard's place
      const left = body.querySelector(".bb-floor")?.scrollLeft;
      const focused = document.activeElement && body.contains(document.activeElement) && document.activeElement.dataset.seat;
      const parts = [choose("Count", [["floor", "Floor"], ["committee", "Committee"]], () => view, (v) => { view = v; }),
        choose("Chamber", [["H", "House"], ["S", "Senate"]], () => chamber, (v) => { chamber = v; committee = null; picked = null; })];
      const members = people.filter((p) => p.chamber === chamber).sort((a, b) => a.district - b.district);

      if (view === "floor") {
        parts.push(choose("Votes needed", [["half", "Majority"], ["two", "Two-thirds"]], () => needs, (v) => { needs = v; }),
          tally(members, NEEDED[chamber][needs]));
        if (chamber === "H") {
          parts.push(floorMap(members), ...pickedNote(members));
        } else {
          const ul = make("ul", "bb-whip-list");
          members.forEach((p) => ul.append(row(p)));
          parts.push(ul);
        }
      } else {
        const list = committees.filter((c) => c.id.startsWith(chamber + "ST"));
        const likely = ctx.likely(chamber);
        const current = list.find((c) => c.id === committee) || list.find((c) => likely && c.id === likely.id) || list[0];
        if (current) {
          committee = current.id;
          const pick = make("select");
          pick.setAttribute("aria-label", "Committee");
          list.forEach((c) => pick.append(new Option(c.name.replace(/ Committee$/, "") + (likely && c.id === likely.id ? " (likely)" : ""), c.id, false, c.id === committee)));
          pick.addEventListener("change", () => { committee = pick.value; picked = null; render(); });
          const sat = current.members
            .map((m) => ({ p: people.find((x) => x.id === m.id && x.chamber === chamber), role: m.position === "member" ? "" : m.position }))
            .filter((m) => m.p);
          const names = sat.map((m) => m.p);
          const roles = new Map(sat.filter((m) => m.role).map((m) => [m.p.chamber + m.p.district, m.role]));
          parts.push(pick, tally(names, Math.floor(sat.length / 2) + 1), committeeMap(sat), ...pickedNote(names, roles));
        }
      }
      body.replaceChildren(...parts);
      const floor = body.querySelector(".bb-floor");
      if (floor) floor.scrollLeft = left == null ? (floor.scrollWidth - floor.clientWidth) / 2 : left;
      if (focused) body.querySelector(`[data-seat="${focused}"]`)?.focus({ preventScroll: true });
    }

    state.textContent = "";
    box.replaceChildren(title, text, state, body);
    render();
    if (mine().length) send();
  };
})();
