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
    version: null,
    pendingCut: null,
    sequence: 0,
    requests: new Map(),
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

  const assetUrl = (name) => `/assets/${state.project}/${encodeURIComponent(name)}`;
  const report = (err) => { $("notice").textContent = err.message; };

  function assetOptions(select, selected, audio = false) {
    const assets = (state.data?.assets || []).filter((name) =>
      audio ? /\.wav$/i.test(name) : /\.(jpg|png|mp4)$/i.test(name));
    if (selected && !assets.includes(selected)) assets.push(selected);
    select.replaceChildren(new Option(audio ? "Narration / silence" : "Illustrated board", ""));
    for (const name of assets) {
      const label = name.length > 24 ? `${name.slice(0, 12)}…${name.slice(-4)}` : name;
      select.add(new Option(label, name));
    }
    select.value = selected || "";
  }

  function upload(select, audio = false) {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = audio ? ".wav" : ".png,.jpg,.jpeg,.mp4";
    const project = state.project;
    picker.onchange = async () => {
      const file = picker.files[0];
      if (!file) return;
      try {
        if (file.size > 64 * 1024 ** 2) throw new Error("Choose a file up to 64 MiB.");
        $("notice").textContent = `Importing ${file.name}…`;
        const res = await fetch(`/api/upload?project=${encodeURIComponent(project)}`, {
          method: "POST", headers: { "X-CSRF": state.csrf }, body: file,
        });
        const data = await res.json();
        if (project !== state.project || !select.isConnected) return;
        if (!res.ok) throw new Error(data.error);
        if (/\.wav$/i.test(data.name) !== audio) throw new Error("Wrong track type.");
        if (!state.data.assets.includes(data.name)) state.data.assets.push(data.name);
        assetOptions(select, data.name, audio);
        select.dispatchEvent(new Event("change", { bubbles: true }));
        $("notice").textContent = `Imported ${file.name}`;
      } catch (error) { report(error); }
    };
    picker.click();
  }

  function readShot(el) {
    const value = (name) => el.querySelector("." + name).value;
    const shot = { prompt: value("prompt").trim(), duration: Number(value("duration")),
      move: value("move"), seed: Number(value("seed")), caption: value("caption").trim() };
    if (value("asset")) shot.asset = value("asset");
    if (shot.asset?.endsWith(".mp4")) {
      shot.trim = Number(value("trim"));
      if (el.querySelector(".freeze").checked) shot.freeze = true;
    }
    if (value("start") || value("end")) shot.zoom = [Number(value("start") || 1), Number(value("end") || 1)];
    return shot;
  }

  function boardFromForm() {
    return {
      title: $("board-title").value.trim() || DEMO.title,
      aspect: $("aspect").value,
      narration: $("narration").value.trim(),
      audio: $("audio").value || undefined,
      parent: state.version?.id || null,
      shots: [...$("shots").children].map(readShot),
    };
  }

  function fillBoard(board, version = null) {
    state.version = version;
    state.reordered = false;
    $("board-title").value = board.title || "";
    $("aspect").value = board.aspect || "9:16";
    $("narration").value = board.narration || "";
    assetOptions($("audio"), board.audio, true);
    $("shots").innerHTML = "";
    (board.shots || []).forEach((shot, i) => addShot(shot, i));
    renumber();
    state.boardDirty = false;
    showVideo(version?.output);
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
          <label>Seconds<input class="duration" type="number" min="1" max="10" value="${esc(shot.duration || 3)}"/></label>
          <label>Motion<select class="move">
            ${["still", "push", "pull", "pan-left", "pan-right"].map((m) =>
              `<option value="${m}" ${m === (shot.move || "still") ? "selected" : ""}>${m}</option>`).join("")}
          </select></label>
          <label>Seed<input class="seed" type="number" min="0" max="2147483647" value="${esc(shot.seed ?? (i + 1) * 11)}"/></label>
          <label class="source">Source<select class="asset"></select></label>
          <label>In (s)<input class="trim" type="number" min="0" step="0.01" value="${esc(shot.trim ?? 0)}"/></label>
          <button class="upload">Import</button>
          <label>Start zoom<input class="start" type="number" min="1" max="3" step=".01" placeholder="Auto" value="${esc(shot.zoom?.[0])}"/></label>
          <label>End zoom<input class="end" type="number" min="1" max="3" step=".01" placeholder="Auto" value="${esc(shot.zoom?.[1])}"/></label>
        </div>
        <input class="caption" maxlength="160" placeholder="Caption" value="${esc(shot.caption || "")}"/>
        <label class="hold"><input class="freeze" type="checkbox" ${shot.freeze ? "checked" : ""}/>Hold frame at In point</label>
        <div class="actions">
          <button class="earlier">Move earlier</button>
          <button class="later">Move later</button>
          <button class="retake" title="Apply only this shot to the loaded version">Render only this edit</button>
        </div>
      </div>
      <button type="button" aria-label="Remove shot" class="ghost remove">✕</button>`;
    const asset = el.querySelector(".asset");
    const trim = el.querySelector(".trim");
    assetOptions(asset, shot.asset);
    function updateSource() {
      trim.disabled = !asset.value.endsWith(".mp4");
      el.querySelector(".hold").hidden = trim.disabled;
    }
    updateSource();
    asset.onchange = () => {
      updateSource();
      trim.value = 0;
      el.querySelector(".freeze").checked = false;
    };
    el.querySelector(".upload").onclick = () => upload(asset);
    el.querySelector(".remove").onclick = () => { el.remove(); changeOrder(); };
    el.querySelector(".earlier").onclick = () => { el.previousElementSibling?.before(el); changeOrder(); };
    el.querySelector(".later").onclick = () => { el.nextElementSibling?.after(el); changeOrder(); };
    el.querySelector(".duration").oninput = renumber;
    el.querySelector(".retake").onclick = () => {
      const original = state.version;
      if (!original || state.reordered) return;
      const board = structuredClone(original.board);
      board.parent = original.id;
      board.shots[i] = readShot(el);
      if (confirm(`Use only shot ${i + 1} from this draft? Other unsaved changes will be discarded when the cut loads.`))
        renderCut(board);
    };
    $("shots").appendChild(el);
  }

  function changeOrder() {
    state.boardDirty = state.reordered = true;
    renumber();
  }

  function renumber() {
    let total = 0;
    $("timeline").replaceChildren();
    [...$("shots").children].forEach((el, i) => {
      el.querySelector(".idx").textContent = String(i + 1);
      el.querySelector(".retake").hidden = !state.version || state.reordered;
      el.querySelector(".earlier").disabled = !i;
      el.querySelector(".later").disabled = !el.nextElementSibling;
      const duration = Number(el.querySelector(".duration").value);
      const start = total;
      total += duration;
      const btn = document.createElement("button");
      btn.style.flex = `${Math.max(1, duration)} 1 0`;
      const thumb = !state.reordered && state.version?.output?.shots?.[i]?.thumbnail;
      if (thumb) {
        const image = new Image();
        image.src = assetUrl(thumb);
        image.alt = "";
        btn.append(image);
      }
      btn.append(`${i + 1} · ${duration}s`);
      btn.onclick = () => {
        el.querySelector(".prompt").focus();
        if (!$("preview").hidden && start < $("preview").duration) $("preview").currentTime = start;
      };
      $("timeline").append(btn);
    });
    $("add-shot").disabled = $("shots").children.length >= 6;
    $("timing").textContent = `${total} / 30 s · 24 fps · Select a shot to seek`;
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
    state.approve = { project: state.project, job: job.id, step: step.id };
    $("approve").returnValue = "deny";
    $("approve-summary").textContent = `${step.tool} requires approval (${job.profile} · ${job.mode}).`;
    $("approve-args").textContent = JSON.stringify(step.args || {}, null, 2);
    $("approve").showModal();
  }

  function renderJobs(jobs) {
    const exports = jobs.flatMap(j => j.steps).filter(s => s.tool === "render_video");
    const completed = exports.filter(s => s.status === "done");
    const failed = exports.filter(s => s.status === "failed");
    const stats = exports.length ? `<p class="meta">Recent exports: ${completed.length} verified · ${failed.length} failed</p>` : "";
    $("tab-jobs").innerHTML = stats + (jobs || []).map((j) => `
      <article class="job-card">
        <div class="status">${esc(j.status)}</div>
        <div>${esc(j.text).slice(0, 160)}</div>
        <div class="meta">${esc(j.profile)} · ${esc(j.mode)} · ${esc(j.model || "direct")}</div>
      </article>`).join("") || "<p class='meta'>No jobs yet.</p>";
  }

  function renderVersions(versions) {
    $("tab-versions").innerHTML = (versions || []).map((v) => `
      <article class="job-card">
        <div class="status">${esc(v.board?.title)} · ${esc(v.id.slice(0, 8))}</div>
        <p class="meta">${esc(v.output?.seconds)}s · ${v.output?.shots?.filter(s => s.reused).length || 0} reused · ${esc(v.output?.renderMs ?? "—")} ms</p>
        <button type="button" data-version="${esc(v.id)}" class="ghost load-version">Load board</button>
        <button type="button" data-compare="${esc(v.id)}" class="ghost compare">Compare</button>
      </article>`).join("") || "<p class='meta'>No renders yet.</p>";
    $("tab-versions").querySelectorAll(".load-version").forEach((btn) => {
      btn.onclick = () => {
        const version = (state.data.versions || []).find((v) => v.id === btn.dataset.version);
        if (version?.board && (!state.boardDirty || confirm("Replace this draft with the saved version?")))
          fillBoard(version.board, version);
      };
    });
    $("tab-versions").querySelectorAll(".compare").forEach((btn) => {
      btn.onclick = () => {
        const other = versions.find(v => v.id === btn.dataset.compare);
        if (!other?.output?.video || $("preview").hidden) return;
        $("comparison").src = assetUrl(other.output.video);
        $("comparison").hidden = $("close-compare").hidden = false;
        $("stage-visual").scrollIntoView({ block: "center" });
      };
    });
  }

  async function renderTools() {
    const pane = $("tab-tools");
    const query = new URLSearchParams({ profile: $("profile").value, mode: $("mode").value }).toString();
    if (pane.dataset.query === query) return;
    pane.dataset.query = query;
    pane.textContent = "Loading eligible tools…";
    try {
      const { tools } = await api(`/api/duet/capabilities?${query}`);
      if (pane.dataset.query !== query) return;
      pane.innerHTML = `<p class="meta">Skills · add to prompt</p>
        ${state.data.skills.map(skill => `<button class="chip" data-skill="${esc(skill)}">@${esc(skill)}</button>`).join("")}
        <p class="meta">Eligible tools · ${esc($("profile").value)} / ${esc($("mode").value)}</p>
        ${Object.entries(tools).map(([name, desc]) =>
          `<div class="chip" title="${esc(desc)}">${esc(name)}</div>`).join("")}`;
      pane.querySelectorAll("[data-skill]").forEach(btn => {
        btn.onclick = () => {
          $("prompt").value = `@${btn.dataset.skill} ` + $("prompt").value.replace(/^@[\w-]+\s*/, "");
          $("prompt").focus();
        };
      });
    } catch (err) {
      if (pane.dataset.query !== query) return;
      pane.textContent = err.message;
      delete pane.dataset.query;
    }
  }
  $("profile").onchange = $("mode").onchange = renderTools;

  function renderCode(jobs) {
    const steps = jobs.flatMap(j => j.steps.slice().reverse()).filter(s =>
      ["landing_page", "diff", "test", "run_process", "edit_file", "write_file"].includes(s.tool) && s.result);
    const key = steps.map(s => s.id).join(",");
    if ($("tab-code").dataset.key === key) return;
    $("tab-code").dataset.key = key;
    const shown = new Set();
    $("tab-code").innerHTML = steps.map(s => {
      const {diff, ...receipt} = s.result;
      const task = s.args.task || "main";
      const actions = shown.has(task) ? "" : `<div class="actions">
        <button data-tool="diff" data-task="${esc(task)}">Review ${esc(task)} diff</button>
        <button data-tool="test" data-task="${esc(task)}">Run checks</button></div>`;
      shown.add(task);
      return `${actions}<details class="job-card"><summary>${esc(task)} · ${esc(s.tool)} · ${esc(s.status)}</summary>
        <pre>${esc(JSON.stringify(receipt, null, 2))}</pre>${diff ? `<pre>${esc(diff)}</pre>` : ""}</details>`;
    }).join("") || "<p class='meta'>No code task receipts yet.</p>";
    $("tab-code").querySelectorAll("[data-tool]").forEach(btn => {
      const { task, tool } = btn.dataset;
      btn.onclick = () => submitJob({ text: `${tool}: ${task}`, tool, args: { task } }).catch(report);
    });
  }

  function clearVideo(video) {
    video.pause();
    video.hidden = true;
    video.removeAttribute("src");
    video.load();
  }

  $("close-compare").onclick = () => {
    clearVideo($("comparison"));
    $("close-compare").hidden = true;
  };

  function showVideo(output) {
    const video = $("preview");
    video.onloadeddata = null;
    $("close-compare").click();
    document.querySelector("#stage-visual svg").toggleAttribute("hidden", !!output?.video);
    $("reuse").textContent = "";
    if (!output?.video) return clearVideo(video);
    video.hidden = false;
    const job = state.data.jobs.find(j => j.id === state.version.job);
    const step = job?.steps.find(s => s.id === state.version.step);
    if (state.pendingCut === state.version.job && step?.started) {
      video.onloadeddata = () => {
        const seconds = (Date.now() / 1000 - step.started).toFixed(1);
        $("reuse").textContent += ` · playable in ${seconds}s`;
      };
    }
    video.src = assetUrl(output.video);
    const reused = output.shots.filter(s => s.reused).length;
    $("reuse").textContent = `Cut ${state.version.id.slice(0, 8)} · ${output.seconds}s · reused ${reused}/${output.shots.length} shots`;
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
    const selected = model.value;
    const models = data.models || [];
    model.replaceChildren(new Option(models.length ? "Auto · local" : "Direct tools only", ""));
    models.forEach(m => model.add(new Option(m, m)));
    if (selected && !models.includes(selected)) model.add(new Option(`${selected} (offline)`, selected));
    model.value = selected;
  }

  async function refresh() {
    const sequence = ++state.sequence;
    const q = state.project ? `?project=${encodeURIComponent(state.project)}` : "";
    const data = await api(`/api/state${q}`);
    if (sequence !== state.sequence) return;
    const initial = data.project.id !== state.data?.project?.id;
    const changed = state.data?.versions?.[0]?.id !== data.versions?.[0]?.id;
    const newAssets = JSON.stringify(data.assets) !== JSON.stringify(state.data?.assets);
    state.csrf = data.csrf;
    state.data = data;
    state.project = data.project?.id || state.project;
    syncSelectors(data);
    const cut = data.versions.find(v => v.job === state.pendingCut);
    const job = data.jobs.find(j => j.id === state.pendingCut);
    if (initial || cut || (changed && !state.boardDirty && !state.pendingCut)) {
      const version = cut || data.versions[0] || null;
      fillBoard(version?.board || DEMO, version);
    } else if (newAssets) {
      assetOptions($("audio"), $("audio").value, true);
      document.querySelectorAll(".asset").forEach(el => assetOptions(el, el.value));
    }
    if (job) {
      $("notice").textContent = job.reply || `Render: ${job.status}`;
      if (!["queued", "running", "approval"].includes(job.status)) {
        state.pendingCut = null;
        lockCut(false);
      }
    }
    renderThread(data.jobs);
    renderJobs(data.jobs);
    renderVersions(data.versions);
    renderTools();
    renderCode(data.jobs);
    const factoryStep = (data.jobs || [])
      .flatMap((j) => j.steps.slice().reverse())
      .find((s) => ["list_components", "compose_components", "list_personas", "persona_export",
        "hermes_kit", "verbal_brief", "rsi_state", "rsi_evolve", "rsi_rollback"].includes(s.tool)
        && s.result);
    if (factoryStep?.result) {
      $("factory-out").textContent = JSON.stringify(factoryStep.result, null, 2).slice(0, 6000);
    } else if (initial) $("factory-out").textContent = "No factory receipts in this project.";
    if (window.FraymusHome) window.FraymusHome.sync(data.projects || [], data.jobs || []);
    const active = (data.jobs || []).find((j) => ["queued", "running", "approval"].includes(j.status));
    state.activeJob = active?.id || null;
    const pending = data.jobs.find(j => j.status === "approval");
    if (pending && !state.approve) openApprove(pending, pending.steps.at(-1));
  }

  async function submitJob(body) {
    if (!state.project || state.project !== state.data?.project.id) throw new Error("Wait for the project to load.");
    const payload = {
      project: state.project,
      profile: $("profile").value,
      mode: $("mode").value,
      model: body.tool ? "" : $("model").value,
      ...body,
    };
    const signature = JSON.stringify(payload);
    const request = state.requests.get(signature) || { key: crypto.randomUUID() };
    if (request.busy) return;
    if (payload.mode === "full" && !confirm(`Full Access: ${payload.profile} can run eligible local tools without another prompt. Continue?`)) return;
    state.requests.set(signature, request);
    request.busy = true;
    try {
      const res = await api("/api/jobs", { method: "POST", body: { ...payload, key: request.key } });
      state.requests.delete(signature);
      if (state.project !== payload.project) return;
      if (body.tool === "render_video") state.pendingCut = res.id;
      state.activeJob = res.id;
      await refresh();
      return res.id;
    } finally { request.busy = false; }
  }

  function lockCut(locked) {
    document.querySelector(".stage-controls").inert = locked;
    if (locked) $("notice").textContent = "Submitting render…";
    else if ($("notice").textContent === "Submitting render…") $("notice").textContent = "";
  }

  async function renderCut(board) {
    if (state.pendingCut) return;
    lockCut(true);
    try { await submitJob({ text: "Render storyboard preview", tool: "render_video", args: board }); }
    catch (err) { report(err); }
    finally { if (!state.pendingCut) lockCut(false); }
  }

  function switchProject(id) {
    state.project = id;
    state.pendingCut = state.activeJob = null;
    lockCut(false);
    $("notice").textContent = "";
    showVideo(null);
    return refresh();
  }

  document.querySelector(".stage-controls").addEventListener("input", () => { state.boardDirty = true; });
  document.querySelector(".stage-controls").addEventListener("change", () => { state.boardDirty = true; });
  $("upload-audio").onclick = () => upload($("audio"), true);
  $("add-shot").onclick = () => { addShot(); changeOrder(); $("shots").lastElementChild.querySelector(".prompt").focus(); };
  $("new-project").onclick = async () => {
    const title = window.prompt("Project title", "New production");
    if (!title) return;
    if (window.FraymusHome) window.FraymusHome.arm();
    const res = await api("/api/projects", { method: "POST", body: { title } });
    await switchProject(res.id);
    if (window.FraymusHome) window.FraymusHome.showWork();
  };
  $("project").onchange = () => switchProject($("project").value).catch(report);
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
      document.querySelectorAll(".tabpane").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab.dataset.tab}`));
    };
  });
  $("render").onclick = () => renderCut(boardFromForm());
  $("landing").onclick = () => {
    const board = boardFromForm();
    const task = window.prompt("Isolated checkout name (reuse it to update an existing task)", "site");
    if (!task) return;
    submitJob({
      text: "Build landing page",
      tool: "landing_page",
      args: { task, title: board.title, body: board.narration || board.shots.map((s) => s.prompt).join(" · ") },
    }).catch(report);
  };
  function factoryJob(text, tool, args = {}) {
    submitJob({ text, tool, args })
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
    submitJob({ text }).then(id => {
      if (id && $("prompt").value.trim() === text) $("prompt").value = "";
    }).catch((err) => alert(err.message));
  };
  $("cancel").onclick = async () => {
    if (!state.activeJob) return;
    await api("/api/cancel", { method: "POST", body: { project: state.project, job: state.activeJob } });
    await refresh();
  };
  $("approve").onclose = async (ev) => {
    if (!state.approve) return;
    const approve = ev.target.returnValue === "allow";
    try {
      await api("/api/decision", {
        method: "POST",
        body: { ...state.approve, approve },
      });
    } catch (err) {
      alert(err.message);
    }
    state.approve = null;
    await refresh();
  };

  refresh().catch((err) => {
    $("thread").innerHTML = `<div class="msg approval">${esc(err.message)}</div>`;
  });
  state.poll = setInterval(() => {
    if (document.hidden) return;
    refresh().catch(() => {});
  }, 1500);
})();
