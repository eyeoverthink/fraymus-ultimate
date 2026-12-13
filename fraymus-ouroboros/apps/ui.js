(() => {
  const DEMO = {
    title: "Solar greenhouse at sunrise",
    aspect: "9:16",
    narration: "Each morning starts with a little more light.",
    shots: [
      { prompt: "Wide reveal of a solar greenhouse at sunrise", duration: 3, move: "push", seed: 11, caption: "Wide reveal" },
      { prompt: "Pan over seedlings in warm morning light", duration: 3, move: "pan-right", seed: 22, caption: "Seedlings" },
      { prompt: "Close-up push on a sprout catching first light", duration: 3, move: "push", seed: 33, caption: "Macro" },
    ],
  };

  const state = {
    csrf: "",
    project: null,
    data: null,
    activeJob: null,
    approve: null,
    poll: null,
    boardDirty: false,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function api(path, opts = {}) {
    const headers = Object.assign({ Accept: "application/json" }, opts.headers || {});
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["X-CSRF"] = state.csrf;
    }
    const res = await fetch(path, { ...opts, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function boardFromForm() {
    const shots = [...document.querySelectorAll(".shot")].map((el) => ({
      prompt: el.querySelector(".prompt").value.trim(),
      duration: Number(el.querySelector(".duration").value),
      move: el.querySelector(".move").value,
      seed: Number(el.querySelector(".seed").value),
      caption: el.querySelector(".caption").value.trim(),
    })).filter((s) => s.prompt);
    return {
      title: $("board-title").value.trim() || DEMO.title,
      aspect: $("aspect").value,
      narration: $("narration").value.trim(),
      shots,
    };
  }

  function fillBoard(board) {
    $("board-title").value = board.title || "";
    $("aspect").value = board.aspect || "9:16";
    $("narration").value = board.narration || "";
    $("shots").innerHTML = "";
    (board.shots || []).forEach((shot, i) => addShot(shot, i));
    state.boardDirty = false;
  }

  function addShot(shot = {}, index) {
    const i = index ?? $("shots").children.length;
    const el = document.createElement("article");
    el.className = "shot";
    el.innerHTML = `
      <div class="idx">${i + 1}</div>
      <div class="fields">
        <input class="prompt" maxlength="600" placeholder="Shot prompt" value="${esc(shot.prompt || "")}"/>
        <div class="moves">
          <input class="duration" type="number" min="1" max="10" value="${esc(shot.duration || 3)}"/>
          <select class="move">
            ${["still", "push", "pull", "pan-left", "pan-right"].map((m) =>
              `<option value="${m}" ${m === (shot.move || "still") ? "selected" : ""}>${m}</option>`).join("")}
          </select>
          <input class="seed" type="number" min="0" value="${esc(shot.seed ?? (i + 1) * 11)}"/>
        </div>
        <input class="caption" maxlength="160" placeholder="Caption" value="${esc(shot.caption || "")}"/>
      </div>
      <button type="button" class="ghost remove">✕</button>`;
    el.querySelector(".remove").onclick = () => { el.remove(); renumber(); state.boardDirty = true; };
    el.querySelectorAll("input,select").forEach((n) => n.addEventListener("input", () => { state.boardDirty = true; }));
    $("shots").appendChild(el);
  }

  function renumber() {
    [...$("shots").children].forEach((el, i) => { el.querySelector(".idx").textContent = String(i + 1); });
  }

  function renderThread(jobs) {
    const root = $("thread");
    const keepScroll = root.scrollTop;
    root.innerHTML = "";
    (jobs || []).slice().reverse().forEach((job) => {
      const user = document.createElement("div");
      user.className = "msg user";
      user.innerHTML = `<strong>${esc(job.profile)}/${esc(job.mode)}</strong><div>${esc(job.text)}</div>`;
      root.appendChild(user);
      (job.steps || []).forEach((step) => {
        const node = document.createElement("div");
        node.className = "msg " + (step.status === "approval" ? "approval" : "agent");
        node.innerHTML = `<div><code>${esc(step.tool)}</code> · ${esc(step.status)}</div>
          <pre>${esc(JSON.stringify(step.args || {}, null, 2))}</pre>
          ${step.result ? `<pre>${esc(JSON.stringify(step.result, null, 2).slice(0, 4000))}</pre>` : ""}`;
        if (step.status === "approval") {
          const btn = document.createElement("button");
          btn.className = "primary";
          btn.textContent = "Review";
          btn.onclick = () => openApprove(job, step);
          node.appendChild(btn);
        }
        root.appendChild(node);
      });
      if (job.reply) {
        const reply = document.createElement("div");
        reply.className = "msg agent";
        reply.textContent = job.reply;
        root.appendChild(reply);
      }
    });
    root.scrollTop = keepScroll;
  }

  function openApprove(job, step) {
    state.approve = { job: job.id, step: step.id };
    $("approve-summary").textContent = `${step.tool} requires approval (${job.mode}).`;
    $("approve-args").textContent = JSON.stringify(step.args || {}, null, 2);
    $("approve").showModal();
  }

  function renderJobs(jobs) {
    $("tab-jobs").innerHTML = (jobs || []).map((j) => `
      <article class="job-card">
        <div class="status">${esc(j.status)}</div>
        <div>${esc(j.text).slice(0, 160)}</div>
        <div class="meta">${esc(j.profile)} · ${esc(j.mode)} · ${esc(j.model || "direct")}</div>
      </article>`).join("") || "<p class='meta'>No jobs yet.</p>";
  }

  function renderVersions(versions) {
    $("tab-versions").innerHTML = (versions || []).map((v) => `
      <article class="job-card">
        <div class="status">${esc(v.output?.video || "manifest")}</div>
        <pre>${esc(JSON.stringify({ title: v.board?.title, shots: v.board?.shots?.length, reused: v.output?.shots?.map((s) => s.reused) }, null, 2))}</pre>
        <button type="button" data-version="${esc(v.id)}" class="ghost load-version">Load board</button>
      </article>`).join("") || "<p class='meta'>No renders yet.</p>";
    $("tab-versions").querySelectorAll(".load-version").forEach((btn) => {
      btn.onclick = () => {
        const version = (state.data.versions || []).find((v) => v.id === btn.dataset.version);
        if (version?.board) fillBoard(version.board);
        if (version?.output?.video) showVideo(version.output.video);
      };
    });
  }

  function renderTools(tools) {
    $("tab-tools").innerHTML = Object.entries(tools || {}).map(([name, desc]) =>
      `<div class="chip" title="${esc(desc)}">${esc(name)}</div>`).join("") || "<p class='meta'>No tools.</p>";
  }

  function renderCode(jobs) {
    const landing = (jobs || []).find((j) => j.tool === "landing_page" && j.status === "done");
    const diff = landing?.steps?.slice(-1)[0]?.result?.diff || "";
    $("tab-code").innerHTML = diff ? `<pre>${esc(diff)}</pre>` : "<p class='meta'>No code task receipts yet.</p>";
  }

  function showVideo(name) {
    if (!state.project || !name) return;
    const video = $("preview");
    video.hidden = false;
    video.src = `/assets/${state.project}/${encodeURIComponent(name)}`;
  }

  function syncSelectors(data) {
    const project = $("project");
    const current = state.project || data.project?.id;
    project.innerHTML = (data.projects || []).map((p) =>
      `<option value="${esc(p.id)}" ${p.id === current ? "selected" : ""}>${esc(p.title)}</option>`).join("");
    state.project = project.value;
    $("budget").textContent = data.project
      ? `Budget ${data.project.spent}/${data.project.budget} local actions`
      : "";
    const model = $("model");
    const models = data.models?.length ? data.models : ["(no local model)"];
    const selected = data.model || models[0];
    model.innerHTML = models.map((m) => `<option value="${esc(m)}" ${m === selected ? "selected" : ""}>${esc(m)}</option>`).join("");
  }

  async function refresh() {
    const q = state.project ? `?project=${encodeURIComponent(state.project)}` : "";
    const data = await api(`/api/state${q}`);
    state.csrf = data.csrf;
    state.data = data;
    state.project = data.project?.id || state.project;
    syncSelectors(data);
    if (!state.boardDirty && !document.activeElement?.closest?.("#shots,.stage-controls")) {
      const board = data.versions?.[0]?.board || DEMO;
      if (!$("board-title").value) fillBoard(board);
    }
    renderThread(data.jobs);
    renderJobs(data.jobs);
    renderVersions(data.versions);
    renderTools(data.tools);
    renderCode(data.jobs);
    const factoryStep = (data.jobs || [])
      .flatMap((j) => (j.steps || []).map((s) => ({ ...s, job: j.id })))
      .reverse()
      .find((s) => ["list_components", "compose_components", "list_personas", "persona_export",
        "hermes_kit", "verbal_brief", "rsi_state", "rsi_evolve", "rsi_rollback"].includes(s.tool)
        && s.result);
    if (factoryStep?.result) {
      $("factory-out").textContent = JSON.stringify(factoryStep.result, null, 2).slice(0, 6000);
    }
    const active = (data.jobs || []).find((j) => ["queued", "running", "approval"].includes(j.status));
    state.activeJob = active?.id || null;
    if (active?.status === "approval") {
      const step = active.steps[active.steps.length - 1];
      if (!$("approve").open) openApprove(active, step);
    }
    const latest = data.versions?.[0]?.output;
    if (latest?.video && $("preview").paused) {
      const reused = (latest.shots || []).filter((s) => s.reused).length;
      $("reuse").textContent = `Last preview · ${latest.seconds}s · reused shots ${reused}/${(latest.shots || []).length}`;
      if (!$("preview").src.endsWith(latest.video)) showVideo(latest.video);
    }
  }

  async function submitJob(body) {
    if (body.mode === "full") {
      const ok = window.confirm("Full Access runs eligible tools in this project without per-step prompts. Stop cancels further dispatch. Continue?");
      if (!ok) return;
    }
    const model = $("model").value;
    const payload = {
      project: state.project,
      profile: $("profile").value,
      mode: $("mode").value,
      model: model.startsWith("(") ? "" : model,
      ...body,
    };
    const res = await api("/api/jobs", { method: "POST", body: payload });
    state.activeJob = res.id;
    await refresh();
  }

  $("add-shot").onclick = () => addShot();
  $("new-project").onclick = async () => {
    const title = window.prompt("Project title", "New production");
    if (!title) return;
    const res = await api("/api/projects", { method: "POST", body: { title } });
    state.project = res.id;
    fillBoard(DEMO);
    await refresh();
  };
  $("project").onchange = async () => {
    state.project = $("project").value;
    state.boardDirty = false;
    $("board-title").value = "";
    await refresh();
  };
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".tabpane").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab.dataset.tab}`));
    };
  });
  $("render").onclick = () => submitJob({ text: "Render storyboard preview", tool: "render_video", args: boardFromForm() });
  $("landing").onclick = () => {
    const board = boardFromForm();
    submitJob({
      text: "Build landing page",
      tool: "landing_page",
      profile: "claude",
      args: { task: "site", title: board.title, body: board.narration || board.shots.map((s) => s.prompt).join(" · ") },
    });
  };
  function factoryJob(text, tool, args = {}) {
    submitJob({ text, tool, profile: "claude", mode: $("mode").value, args })
      .then(() => refresh())
      .catch((err) => { $("factory-out").textContent = err.message; });
  }
  $("fx-components").onclick = () => factoryJob("List forge components", "list_components", { domain: "Visual & Media" });
  $("fx-personas").onclick = () => factoryJob("List personas", "list_personas", {});
  $("fx-hermes").onclick = () => factoryJob("Hermes kit overview", "hermes_kit", { section: "overview" });
  $("fx-rsi").onclick = () => factoryJob("RSI state", "rsi_state", {});
  $("fx-evolve").onclick = () => factoryJob("RSI evolve one cycle", "rsi_evolve", {});
  $("composer").onsubmit = (e) => {
    e.preventDefault();
    const text = $("prompt").value.trim();
    if (!text) return;
    $("prompt").value = "";
    submitJob({ text }).catch((err) => alert(err.message));
  };
  $("cancel").onclick = async () => {
    if (!state.activeJob) return;
    await api("/api/cancel", { method: "POST", body: { project: state.project, job: state.activeJob } });
    await refresh();
  };
  $("approve-form").onclose = async (ev) => {
    if (!state.approve) return;
    const approve = ev.target.returnValue === "allow";
    try {
      await api("/api/decision", {
        method: "POST",
        body: { project: state.project, job: state.approve.job, step: state.approve.step, approve },
      });
    } catch (err) {
      alert(err.message);
    }
    state.approve = null;
    await refresh();
  };

  fillBoard(DEMO);
  refresh().catch((err) => {
    $("thread").innerHTML = `<div class="msg approval">${esc(err.message)}</div>`;
  });
  state.poll = setInterval(() => {
    if (document.hidden) return;
    refresh().catch(() => {});
  }, 1500);
})();
