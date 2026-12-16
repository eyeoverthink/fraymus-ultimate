/* Local agent home: spaces, sessions, and a needs-you list.
   Original UI. The frame matches Orca's workspace shell (left column, rail,
   titlebar, page column, right sidebar). Spaces, sessions, and the agent
   home follow the shape of Kwant's product surface. Neither tree is copied. */
(function (root) {
  const SPACES = {
    studio: { label: "Studio", tab: null },
    code: { label: "Code", tab: "code" },
    factory: { label: "Factory", tab: "factory" },
  };

  function assignPlaces(places, projects, armed) {
    const next = Object.assign({}, places || {});
    (projects || []).forEach((project) => {
      if (project && project.id && !next[project.id]) next[project.id] = armed || "studio";
    });
    return next;
  }

  function sessionsIn(places, projects, space) {
    return (projects || []).filter((project) => (places[project.id] || "studio") === space);
  }

  function needsYou(jobs) {
    return (jobs || []).filter((job) => job && job.status === "approval").map((job) => {
      const step = (job.steps || [])[job.steps.length - 1] || {};
      return {
        id: job.id,
        profile: job.profile || "",
        mode: job.mode || "",
        text: job.text || "",
        tool: step.tool || "",
      };
    });
  }

  const api = { assignPlaces, sessionsIn, needsYou, SPACES };

  if (typeof document === "undefined") {
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    return;
  }

  const KEY = "fraymus-home-v1";
  const state = load();
  let saved = "";
  let armed = null;

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
      return {
        space: SPACES[raw.space] ? raw.space : "studio",
        view: raw.view === "home" ? "home" : "work",
        right: raw.right === true,
        places: raw.places && typeof raw.places === "object" ? raw.places : {},
      };
    } catch (err) {
      return { space: "studio", view: "work", right: false, places: {} };
    }
  }

  function persist() {
    const raw = JSON.stringify({
      space: state.space,
      view: state.view,
      right: state.right,
      places: state.places,
    });
    if (raw === saved) return;
    saved = raw;
    try { localStorage.setItem(KEY, raw); } catch (err) { /* private mode */ }
  }

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[ch]));
  }

  function $(id) { return document.getElementById(id); }

  function apply() {
    const home = $("agent-home");
    const workspace = $("workspace");
    const right = $("right-sidebar");
    if (home) home.hidden = state.view !== "home";
    if (workspace) workspace.hidden = state.view === "home";
    if (right) right.hidden = !state.right;
    const frame = $("app");
    if (frame) frame.dataset.view = state.view;
    const name = $("space-name");
    if (name) name.textContent = state.view === "home" ? "Home" : SPACES[state.space].label;
    document.querySelectorAll("[data-space]").forEach((btn) => {
      const on = btn.dataset.space === "home" ? state.view === "home" : state.view !== "home" && btn.dataset.space === state.space;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      btn.classList.toggle("active", on);
    });
    const toggle = $("toggle-right");
    if (toggle) toggle.setAttribute("aria-expanded", state.right ? "true" : "false");
  }

  function showWork() {
    state.view = "work";
    apply();
    persist();
  }

  function openSpace(space) {
    if (space === "home") {
      state.view = "home";
      apply();
      persist();
      return;
    }
    if (!SPACES[space]) return;
    state.space = space;
    state.view = "work";
    const tab = SPACES[space].tab;
    if (tab) document.querySelector(`.tab[data-tab="${tab}"]`)?.click();
    apply();
    persist();
    api.sync(api._projects || [], api._jobs || []);
  }

  function renderSessions(projects) {
    const list = $("session-list");
    if (!list) return;
    const active = $("project")?.value || "";
    const sessions = sessionsIn(state.places, projects, state.space);
    const key = `${state.space}|${active}|${state.places[active] || ""}|${sessions.map((p) => `${p.id}:${p.title}`).join(",")}`;
    if (list.dataset.key === key) return;
    list.dataset.key = key;
    list.replaceChildren();
    if (!sessions.length) {
      const empty = document.createElement("p");
      empty.className = "meta";
      empty.textContent = `No sessions in ${SPACES[state.space].label}.`;
      list.appendChild(empty);
    }
    sessions.forEach((project) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "session-row";
      btn.dataset.session = project.id;
      btn.setAttribute("aria-current", project.id === active ? "true" : "false");
      btn.textContent = project.title || "Untitled session";
      list.appendChild(btn);
    });
    const openPlace = state.places[active] || "studio";
    if (active && openPlace !== state.space && SPACES[openPlace]) {
      const note = document.createElement("p");
      note.className = "meta";
      note.textContent = `Open session is in ${SPACES[openPlace].label}.`;
      list.appendChild(note);
    }
  }

  function renderNeeds(jobs) {
    const needs = needsYou(jobs);
    const count = $("needs-count");
    if (count) count.textContent = needs.length ? String(needs.length) : "";
    const box = $("needs-you");
    if (box) {
      box.replaceChildren();
      if (!needs.length) {
        const empty = document.createElement("p");
        empty.className = "meta";
        empty.textContent = "Nothing is waiting. Approvals stay on this machine.";
        box.appendChild(empty);
      } else {
        needs.forEach((item) => {
          const card = document.createElement("article");
          card.className = "job-card";
          const title = document.createElement("div");
          title.className = "status";
          title.textContent = item.tool || "Approval";
          const body = document.createElement("div");
          body.textContent = item.text.slice(0, 160);
          const meta = document.createElement("p");
          meta.className = "meta";
          meta.textContent = [item.profile, item.mode].filter(Boolean).join(" · ");
          card.append(title, body, meta);
          box.appendChild(card);
        });
      }
    }
    const homeNeeds = $("home-needs");
    if (homeNeeds) {
      homeNeeds.textContent = needs.length
        ? `${needs.length} approval${needs.length === 1 ? "" : "s"} need you in this workspace.`
        : "No approval is waiting.";
    }
    const homeList = $("home-sessions");
    if (homeList && state.view === "home") {
      homeList.replaceChildren();
      sessionsIn(state.places, api._projects || [], state.space).forEach((project) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "session-row";
        btn.dataset.session = project.id;
        btn.textContent = project.title || "Untitled session";
        homeList.appendChild(btn);
      });
    }
  }

  api.arm = function arm() { armed = state.space; };
  api.showWork = showWork;
  api.sync = function sync(projects, jobs) {
    api._projects = projects || [];
    api._jobs = jobs || [];
    state.places = assignPlaces(state.places, api._projects, armed);
    armed = null;
    renderSessions(api._projects);
    renderNeeds(api._jobs);
    apply();
    persist();
  };

  function onSessionClick(event) {
    const btn = event.target.closest("[data-session]");
    if (!btn) return;
    const select = $("project");
    if (!select) return;
    select.value = btn.dataset.session;
    select.dispatchEvent(new Event("change"));
    showWork();
  }

  document.querySelectorAll("[data-space]").forEach((btn) => {
    btn.addEventListener("click", () => openSpace(btn.dataset.space));
  });
  $("toggle-right")?.addEventListener("click", () => {
    state.right = !state.right;
    apply();
    persist();
  });
  $("open-workspace")?.addEventListener("click", showWork);
  $("session-list")?.addEventListener("click", onSessionClick);
  $("home-sessions")?.addEventListener("click", onSessionClick);
  apply();
  root.FraymusHome = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
