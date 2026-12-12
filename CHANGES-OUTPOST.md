# Changes from Project NOMAD

Fraymus Outpost is based on Project NOMAD `dev` at commit `11dc9dd` (v1.35.2, 2026-11-24). Every change is listed
here, and each changed place in the code carries a comment starting with `Outpost:`.

## 1. Models on a shared AI server cannot be deleted by accident
- **Why:** with a remote Ollama configured, NOMAD's model page deleted models from that server, which other apps may
  share (upstream issue #1699). The controller also answered "Model deleted" whether or not the delete worked.
- **Change:** with a remote server configured, deleting a model is refused unless the new setting
  `ai.allowRemoteModelDelete` is on (a switch in AI settings, shown only with a remote server). The delete route
  now returns what really happened, and the page shows the reason when a model is not deleted. The message names
  the remote server by host only: a URL can carry a token in its path.
- **Files:** `admin/app/services/ollama_service.ts`, `admin/app/controllers/ollama_controller.ts`,
  `admin/inertia/pages/settings/models.tsx`, `admin/types/kv_store.ts`, `admin/constants/kv_store.ts`,
  `admin/app/controllers/settings_controller.ts`.

## 2. Answers from the offline library, and no long wait on a slow knowledge base
- **Why:** with a large knowledge base on a small machine (measured: 18.3 M vectors, 99 GB, 30 GB RAM) every
  document search ran into the 60-second timeout, so every chat waited a minute and then answered without sources.
  The Kiwix library holds the same books with a full-text index that answers in well under a second.
- **Change:**
  - Chat stops waiting for document search after 8 s and skips it for 10 minutes after a timeout
    (`searchTimeoutMs`).
  - When document search finds nothing (empty, switched off, failed or too slow), the best page from the offline
    library is used as context and cited under Sources (`libraryFallback`, new setting `library.groundAnswers`, on by
    default, switch in AI settings). A page is used only when its title shares a subject word with the question.
  - The evaluation harness leaves both off, so retrieval scores stay comparable with upstream.
- **Files:** `admin/app/services/library_search_service.ts` (new), `admin/app/utils/library_text.ts` (new),
  `admin/app/services/rag_pipeline_service.ts`, `admin/app/controllers/ollama_controller.ts`, `admin/types/rag.ts`,
  `admin/types/kv_store.ts`, `admin/constants/kv_store.ts`, `admin/inertia/pages/settings/models.tsx`,
  `admin/app/controllers/settings_controller.ts`.
- **Tests:** `admin/tests/unit/library_text.spec.ts`, `admin/tests/unit/library_fallback.spec.ts`.
- **Found in the live test:** NOMAD's `getServiceURL()` returns the port the browser uses (8090), but from inside the
  Docker network the library listens on its own exposed port (8080). The library service reads that port from the
  service's container config in production (`OUTPOST_KIWIX_URL` overrides it).

## 3. Use the AI already on this machine, and keep the search model identical (upstream #1700)
- **Why:** NOMAD can point at another Ollama but never looks for one on the same machine, and when it switches it
  never checks that the new server has the same embedding model the knowledge base was built with. Missing, the
  search fails; a different build, it returns the wrong documents with no error anywhere.
- **Change:**
  - **Find AI already on this machine** (AI settings) probes `host.docker.internal:11434`. NOMAD's own AI container,
    when it is published on that port, is not offered as another server.
  - **Saving a remote server checks the search model it would use:**
    - **Same weights** (the sha256 on the model's FROM line): it is the same model.
    - **Weights file differs:** the check embeds a fixed sentence on both servers and compares the output, because
      Ollama rewrites the weights file when it rebuilds a model from uploaded blobs (seen live: an exact offline
      copy got a new hash and embedded with cosine 1.000000). The reference comes from NOMAD's own AI container
      and is remembered in `rag.embedderFingerprint` for when it is stopped.
    - **Missing:** switch, then offer **Copy the search model**. This uploads NOMAD's own copy (weights,
      parameters, licence) with `/api/blobs` and `/api/create`, with no internet needed.
    - **Different output:** refused until confirmed ("Switch anyway").
    - **Cannot compare:** allowed, with a warning.
  - Saving now shows the server's own reason when it fails. The API helper had turned every refusal into
    "An internal error occurred".
- **Files:** `admin/app/utils/host_ai.ts` (new), `admin/app/services/host_ai_service.ts` (new),
  `admin/app/controllers/ollama_controller.ts`, `admin/start/routes.ts`, `admin/inertia/lib/api.ts`,
  `admin/inertia/pages/settings/models.tsx`.
- **Tests:** `admin/tests/unit/host_ai.spec.ts`.

## 4. Courses: add a course's outline without its videos, download one lesson at a time
- **Why:** NOMAD installs the Education Platform (Kolibri) but cannot manage its courses. A whole course can be
  huge (Khan Academy English – US: 67.8 GB, 27,701 resources), and Kolibri hides every lesson whose files are not
  on the device. The course's outline — topics, titles, the teachers' descriptions — is a small database (about
  120 MB for that course).
- **Change:** a **Courses** page (Settings → Courses):
  - search Kolibri Studio's free catalogue (needs the internet), with each course's full size;
  - **Add outline only** runs `kolibri manage importchannel network <id>` inside Kolibri's container;
  - search every lesson on the machine, including those whose videos are not downloaded (Kolibri's
    `no_available_filtering`), ranked so the lesson naming the subject comes before the units around it;
  - open a lesson to read its description and its videos' descriptions;
  - **Download this lesson for learners** runs `kolibri manage importcontent network <channel> --node_ids <id>`.
  Commands are argument lists and ids are checked as 32 hex characters, so no input reaches a shell.
- **Files:** `admin/app/utils/courses.ts`, `admin/app/services/courses_service.ts`,
  `admin/app/controllers/courses_controller.ts` (new), `admin/inertia/pages/settings/courses.tsx` (new),
  `admin/start/routes.ts`, `admin/inertia/layouts/SettingsLayout.tsx`.
- **Tests:** `admin/tests/unit/courses.spec.ts`.

## 5. Content lists come from this repository (1.0.1)
- **Why:** the curated Wikipedia and library lists were read from Project NOMAD's repository, so a fix here never
  reached installs. Two download links in the list had died (Kiwix replaced the editions) and were failing the
  URL check.
- **Change:** the content lists and the bundled mini Wikipedia are read from this repository. The React docs and
  Hundred Rabbits entries now point at their 2026-11 editions. The offline map files still come from Project
  NOMAD's maps repository, which this project does not host.
- **Files:** `collections/kiwix-categories.json`, `admin/app/services/collection_manifest_service.ts`,
  `admin/app/services/zim_service.ts`, `admin/app/services/docker_service.ts`.

## 6. Place questions answered from the offline maps (1.1.0)
- **Why:** NOMAD stores offline maps, but the assistant cannot use them; "where is Bell Rock?" or "how far is it
  from Sedona?" was answered from the model's memory, if at all.
- **Change:**
  - Questions like "where is X [near Y]", "how far is X from Y", "distance between X and Y" and "what is around
    X" are recognised.
  - The place is looked up, in order: in the map's own names near Y (peaks, parks, neighbourhoods), among the
    towns on every installed map, then in the offline encyclopedia's coordinates.
  - The assistant is given the place's position, its distance and direction from Y, and named places within 5 km,
    as a cited source ("offline map (Protomaps © OpenStreetMap contributors)").
  - The maps are read from disk with a small PMTiles/MVT reader (no new dependency), only the tiles needed.
  - A new setting, `library.placeAnswers` (on by default), has a switch in AI settings.
- **Files:** `admin/app/utils/pmtiles.ts`, `admin/app/utils/places.ts`, `admin/app/services/place_lookup_service.ts`
  (new), `admin/app/services/library_search_service.ts` (coords), `admin/app/services/rag_pipeline_service.ts`,
  `admin/app/controllers/ollama_controller.ts`, `admin/app/controllers/settings_controller.ts`,
  `admin/inertia/pages/settings/models.tsx`, `admin/types/rag.ts`, `admin/types/kv_store.ts`,
  `admin/constants/kv_store.ts`.
- **Tests:** `admin/tests/unit/places.spec.ts`.

## 7. The knowledge base fits the machine's memory: compact storage and a memory check (1.2.0)
- **Why:** each stored chunk's vector is 768 full-precision numbers that Qdrant tries to hold in memory. On one
  install, 18.3 million chunks needed about 59 GB on a 30 GB machine. Every search re-read vectors from disk and
  hit Qdrant's 60-second limit, and every chat waited for it. Nothing warned before indexing; the existing
  guardrail only looked at disk space.
- **Change:**
  - New knowledge bases use **compact storage**: a one-byte (int8) copy of each number stays in memory for
    the search, and the full vectors stay on disk to re-score the best hits (2× oversampling). That is about a
    quarter of the memory, with near-identical results.
  - `GET /api/rag/storage` reports how many entries are stored, how much memory they need in each mode, and
    how much this machine can give the store (60 % of its memory, or of a container limit). `?addChunks=`
    answers the same question for a batch about to be indexed.
  - `POST /api/rag/storage {mode}` converts an existing knowledge base to compact storage or back. Qdrant
    rebuilds in the background, and nothing is deleted.
  - The indexing guardrail (curated tier changes) also checks memory. When a batch would not fit, it offers
    "Use compact storage and proceed".
  - AI settings show the knowledge base's storage under the Knowledge Base Retrieval switch, with the memory
    figures, the rebuild status and the switch.
  - The chat's 8-second limit on document search now starts after the embedding model is loaded. On an Ollama
    that keeps one model at a time, embedding the question first unloads the chat model, which took about 7 s
    live. That swap was being counted as a slow knowledge base, so every first search was skipped for 10 minutes.
- **Files:** `admin/app/utils/kb_memory.ts` (new), `admin/app/services/rag_service.ts`,
  `admin/app/services/rag_pipeline_service.ts`,
  `admin/app/controllers/rag_controller.ts`, `admin/app/validators/rag.ts`, `admin/start/routes.ts`,
  `admin/types/rag.ts`, `admin/inertia/lib/api.ts`, `admin/inertia/lib/kb_guardrail.ts`,
  `admin/inertia/components/KbGuardrailModal.tsx`, `admin/inertia/components/TierSelectionModal.tsx`,
  `admin/inertia/components/KbStorageCard.tsx` (new), `admin/inertia/pages/settings/models.tsx`.
- **Tests:** `admin/tests/unit/kb_memory.spec.ts`, `admin/tests/unit/library_fallback.spec.ts` (warm-up).

## 8. Grounded quotes: a source is shown as quoted only when the answer repeats it (1.2.0)
- **Why:** every passage the model was shown appeared under the answer as a "Source", whether or not the answer
  used it. In a live test the model answered a dosing question from memory, and the NHS page was still listed
  under it, which reads as the NHS saying so.
- **Change:**
  - After the answer is written, each source is checked against it. No model call is involved.
  - A source counts as quoted when the answer repeats a run of five or more of its words (three of them content
    words), or a specific number from it (a decimal, three or more digits, or a number with a unit such as km or
    mg) next to a shared word. Numbers the question already contained do not count.
  - A quoted source carries the page's sentence it matched, which the chat shows under it in quotation marks.
  - Sources the answer does not quote stay listed, marked "consulted; the answer does not quote it". Nothing is
    hidden.
  - Quoted sources are listed first. Old chats are unchanged: the new fields are optional.
- **Files:** `admin/app/utils/grounded_quotes.ts` (new), `admin/app/controllers/ollama_controller.ts`,
  `admin/types/chat.ts`, `admin/inertia/components/chat/ChatMessageBubble.tsx`.
- **Tests:** `admin/tests/unit/grounded_quotes.spec.ts` (built from the live answers of 2026-12-02).

## 9. Courses: download a whole topic, with its size shown first (1.3.0)
- **Why:** Courses could add a course's outline and download one lesson at a time. The full Khan Academy
  English–US channel is 67.8 GB, so people need to take a unit or a topic at once and know what it costs first.
- **Change:**
  - Opening a topic lists its subtopics, each with what it holds and its size ("11 videos, 4 exercises · 15.9 MB").
  - The download button names the size and the free space where Kolibri keeps content, read with `df` inside its
    container.
  - The size comes from Kolibri's `contentnode/?descendant_of=<topic>` listing: every file not yet on the device,
    each counted once, in about 0.1 s. On four Khan Academy topics it matched Kolibri's own import calculation
    (`get_import_export_data`) exactly, in files and bytes.
  - A download that would leave less than 2 GB free is refused, and anything over 1 GB asks first. A topic already
    on the machine says so instead of downloading again.
- **Files:** `admin/app/utils/courses.ts`, `admin/app/services/courses_service.ts`,
  `admin/inertia/pages/settings/courses.tsx`.
- **Tests:** `admin/tests/unit/courses.spec.ts`. It checks a real Kolibri listing
  (`admin/tests/fixtures/kolibri-ms-biology-descendants.json`) against Kolibri's own numbers.

## 10. Housekeeping (1.3.0)
- The too-large knowledge base warning gave the compact size twice when storage was already compact.
- NOMAD's chat controller tests had a fake Ollama service without `getModelInfo`, which the controller calls on
  every chat. With a database present, two of the three failing tests pass again.
- The seven Courses API routes had no OpenAPI entry, so NOMAD's "every /api route is documented" test failed.
  Each now has a summary under the `courses` tag, and they appear in the API Reference page.
- **Test results with a database** (MySQL 8.4 + Redis, migrations run, NOMAD's whole Japa unit suite): stock
  NOMAD 1.35.2 passes 78 of 84. This release's result is in the release notes. NOMAD's own CI only builds, so
  these tests are not run upstream.

## 11. Sharing the graphics card: wait for a GPU lock, leave other programs' models loaded (1.4.0)
- **Why:** NOMAD often runs next to other GPU work (an image or video studio, a render worker) on one card and
  one Ollama. Measured on such a machine: opening NOMAD's chat page unloaded another program's `qwen3:14b`,
  because the "one chat model at a time" sweep sends `keep_alive: 0` to every loaded model on the server. A chat
  started during a render also loaded a 9 GB model onto the card the render was using.
- **Waiting for the card:** `ai.gpuLockPath` names a lock file another program holds while it uses the card
  (the fraymus-video-studio format: created exclusively, process id on line 1, holder name on line 2, stale
  after 900 s). Chats wait for it before anything loads a model, up to `ai.gpuLockMaxWait` seconds (default
  120, at most 900). The chat window says "Waiting for the graphics card (in use by …)". Past the limit the chat
  ends with "The graphics card is busy …" and no model is loaded. Background indexing waits up to 900 s. NOMAD
  only reads the lock and never takes it, so its chats never hold up a render. Unset path: stock behaviour.
- **Shared servers:** with a remote Ollama, the chat page no longer unloads other loaded models unless
  `ai.unloadSharedModels` is on (a switch in AI settings, shown only with a remote server). A model NOMAD stops
  using still unloads after its own keep-alive.
- **Safety:** the lock path must be an absolute path to a `.lock` file, because its second line is shown in
  the chat; a path to a secrets file is refused.
- **Setup:** mount the folder that holds the lock into the admin container read only, for example
  `- /mnt/d/Models/fraymus:/gpu-lock:ro` under the admin service's `volumes`, then set the path in AI settings
  to `/gpu-lock/gpu.lock`.
- **Files:** `admin/app/services/gpu_lock.ts`, `admin/app/services/ollama_service.ts` (`awaitGpu`,
  `GpuBusyError`, sweep guard), `admin/app/controllers/ollama_controller.ts`, `admin/app/validators/settings.ts`,
  `admin/inertia/pages/settings/models.tsx`, `admin/inertia/components/chat/*`.
- **Tests:** `admin/tests/unit/gpu_lock.spec.ts` (lock meaning, stale locks, unreadable paths, waiting with a
  fake clock, the path rule). The chat controller test fakes gained `awaitGpu`.

## 12. No sources for poems and sums; one slow search no longer turns document search off (1.5.0)
- **Why:** measured with ten fixed questions on a running install (`qwen3:14b`, a large knowledge base, the
  offline library). "Write a short poem about my cat" was given Hemingway's *Cat in the Rain* by the library
  fallback, or two unquoted knowledge-base pages. "What is 17 times 23?" was given the *2022–23 Italian Women's
  Volleyball League*, because the number 23 counted as a subject word. The answers were right; the Sources
  under them were nonsense. Separately, right after the admin container restarted, the first document search
  ran past the 8 s limit once, and the slow-search rule (section 2) then switched document search off for 10
  minutes, so every chat in that window answered from the library alone.
- **Change:** `wantsLibraryLookup()` in `library_text.ts` recognises requests to make something (write or
  compose a poem, story, joke, song, haiku…) and plain calculations; such chats skip both document search and
  the library. Numbers of up to three digits are no longer subject words (four-digit years still are). The
  slow-search rule now backs off only after two late searches in a row; a search in time resets the count. A
  machine too small for its knowledge base is late every time and still backs off, one chat later.
- **Measured after:** poem 10.0 s → 2.1 s and sum 8.8 s → 0.9 s, both with no sources (no query rewrite, no
  vector search); the eight real questions keep their sources. After a restart: one late search, the log says
  the next chat tries again, and it does.
- **Files:** `admin/app/utils/library_text.ts`, `admin/app/services/library_search_service.ts`,
  `admin/app/services/rag_pipeline_service.ts`, `admin/app/controllers/ollama_controller.ts`.
- **Tests:** `admin/tests/unit/library_text.spec.ts` (make and calculate requests, numbers and years, questions
  that still look things up), `admin/tests/unit/library_fallback.spec.ts` (two late searches before backing off;
  late once then in time keeps searching).

## 13. Quotes start at the words the answer used (1.6.0)
- **Why:** measured with the same ten questions as section 12. The quote under a source was the whole "sentence"
  holding the words the answer repeated. On a Q&A page with no sentence breaks that "sentence" began with page
  furniture ("edited Mar 06 '18 at 05:40 Charlie Brumbaugh 69,741 …"). The `useEffect` answer repeated a phrase
  the React page uses about `useInsertionEffect`, and that line became the quote. A chunk cut mid-word gave
  quotes beginning "ly enough to stop …".
- **Change:** `quoteSpan()` starts the quote after the last sentence end or the last number before the matched
  words (at most 40 words back). `namesSomethingElse()` refuses a sentence whose first code-style name
  (camelCase, snake_case, `name()`) does not appear in the answer. A chunk that starts mid-word drops the broken
  word and starts with "…". Section 8's rule (a source is quoted only when the answer repeats it) is unchanged.
- **Files:** `admin/app/utils/grounded_quotes.ts`. **Tests:** `admin/tests/unit/grounded_quotes.spec.ts`.

## 14. Topographic layer: hillshade and contour lines (1.6.0)
- **Why:** "Add topographic map tiles for download" is the most-voted request on NOMAD's public roadmap (#47).
- **Change:** Maps settings → Topographic Layer lists each downloaded map region with its terrain's tile count,
  estimated size and detail, and downloads it: terrarium elevation tiles from the open Terrain Tiles set
  (Mapzen, AWS Open Data; no key, GET only), the deepest zoom up to 12 that keeps the region within 2,500 tiles,
  coarse zooms first, each file checked to be a PNG, one region at a time, Stop and Resume. Tiles are kept in
  `storage/maps/terrain/{z}/{x}/{y}.png` and served with the map files. The map style gets one `raster-dem`
  source and one `hillshade` layer per region, limited to the region's bounds and placed in that region's layer
  stack after land and water, before roads. Contour lines are traced in the browser from the same tiles by
  `maplibre-contour` (BSD-3-Clause) in a web worker, labelled in metres or feet by the map's unit switch. A Topo
  switch on the map turns both off and on.
- **Measured:** Arizona 1,874 tiles, 32.3 MB, 45 s; Great Britain 2,271 tiles, 34.3 MB, 52 s. Heights read
  from the served tiles: Humphreys Peak 3,843 m (reference 3,852 m), Bell Rock 1,453 m (1,499 m), Phantom
  Ranch 815 m (756 m); the last two are a narrow butte and a canyon floor at ~60 m a pixel.
- **Limits:** a region that crosses the 180° line (Alaska) is not offered; detail stops at zoom 12 (~38 m a
  pixel at the equator).
- **Credit:** the elevation data's attribution is added to the map whenever the layer is shown.
- **Files:** `admin/app/utils/terrain_tiles.ts`, `admin/app/services/terrain_service.ts`,
  `admin/app/services/map_service.ts`, `admin/app/controllers/maps_controller.ts`, `admin/start/routes.ts`,
  `admin/inertia/components/maps/topo_layers.ts`, `admin/inertia/components/maps/TopoToggle.tsx`,
  `admin/inertia/components/maps/MapComponent.tsx`, `admin/inertia/components/TopoTerrainCard.tsx`,
  `admin/inertia/pages/settings/maps.tsx`, `admin/inertia/lib/api.ts`, `admin/package.json`.
- **Tests:** `admin/tests/unit/terrain_tiles.spec.ts` (tile maths, zoom under a budget, PMTiles header bounds,
  terrarium decoding, the PNG check, where the hillshade goes in the style).

## 15. Agent tools, stage 1: web search and sandboxed Python in chat
- **Why:** the assistant only generated text, so it told people it had no real-time data and guessed at sums. The
  plan (Vaughn's NOMAD.md draft) is a tool-using assistant; this stage wires the first two tools and nothing else.
- **Change:**
  - **Tool loop** (`agent_loop.ts`): with a model whose `/api/show` lists the `tools` capability, on native Ollama,
    chat offers tools through Ollama's `tools` field and runs model → tool calls → results fed back → model again,
    at most 6 rounds with tools, then once more without tools so it always ends with an answer. Unknown tools,
    tools that throw and slow tools never crash the chat; results are cut to 4,000 characters. New setting
    `ai.agentTools` (unset = on) switches it off.
  - **`web_search(query)`** queries a self-hosted SearXNG (`fraymus_searxng`, JSON output, no host port, only the
    NOMAD Docker network reaches it) and returns the top 5 titles, URLs and snippets. With no internet SearXNG's
    engines all fail and the model is told "offline"; SearXNG down is "unavailable". Neither throws.
  - **`execute_python(code)`** runs each call in a fresh `python:3-slim` container: no network, read-only root,
    64 MB tmpfs `/work`, 256 MB memory, 1 CPU, 64 processes, all capabilities dropped, `no-new-privileges`, user
    `nobody`, killed after 20 s, always removed. There is no plain-subprocess fallback on purpose: the admin
    container holds the Docker socket, so unsandboxed Python there could take over the host.
  - **Prompt:** a system note adapted from the NOMAD.md draft ("act, don't apologize", "verify before reporting",
    "zero fluff") that lists only the two working tools, names the rest as not built yet, and forbids claiming a
    tool use with no tool result. The self-description stops saying "cannot browse the internet" when web search
    is on.
  - **UI:** each tool call and result appears as a line in the reasoning panel, never in the saved answer.
- **Measured (fraymus-home, 2026-12-08, qwen3:30b-a3b, thinking off):**
  - "What is today's top news headline?" → 1 `web_search` call ("top news headlines today 2026-12-08"), 5
    results, answer cited the result it used; 1 min 46 s end to end.
  - "What is the 50th Fibonacci number?" → 1 `execute_python` call, exit 0, stdout `12586269025`, answer
    12,586,269,025; 3 min 6 s, most of it the model writing ~2,800 tokens of reasoning before calling the tool.
  - Sandbox, real Docker: no network (urlopen fails), `/etc` read-only, `/work` writable, uid/gid 65534, an
    infinite loop killed at the timeout, 600 MB allocation killed (exit 137), no sandbox containers left behind.
  - Offline: a SearXNG on an internal Docker network with no internet gives `offline`; a missing SearXNG gives
    `unavailable`; neither breaks the chat.
- **Unit tests:** 756 run, 743 pass, 13 fail; the same 13 fail on the previous image (they need a booted app or a
  host path) and none of them is new.
- **Install:** `install/searxng/setup_searxng.sh` (writes settings.yml with a locally generated secret_key, never
  printed or committed), `compose.agent-tools.yml` (admin image + the SearXNG service).
- **Files:** `admin/app/utils/agent_tools/{agent_loop,web_search,python_sandbox,registry}.ts` (new),
  `admin/app/controllers/ollama_controller.ts`, `admin/app/services/ollama_service.ts`,
  `admin/app/utils/self_description.ts`, `admin/app/services/self_description_service.ts`,
  `admin/inertia/lib/api.ts`, `admin/types/kv_store.ts`, `admin/constants/kv_store.ts`.
- **Tests:** `admin/tests/unit/agent_loop.spec.ts`, `web_search_tool.spec.ts`, `python_sandbox.spec.ts`,
  `agent_prompt.spec.ts`, and a case in `self_description.spec.ts`.

## 16. Agent tools, stage 2: browse_url, query_knowledge_base, context budget, settings toggle

Builds on section 15. All four tools the prompt lists now work; nothing else is claimed.

- **browse_url(url)** — `install/browse/` is a small stdlib-HTTP Python service (`fraymus_browse`, image
  `fraymus-browse:stage2`, built locally from `python:3.12-slim`; trafilatura for extraction, readability +
  markdownify as fallback; no browser engine). It returns the page title, the final URL and clean Markdown (capped
  at 12,000 characters; 3 MB download cap; 15 s total deadline; at most 5 redirects).
  SSRF guard: http/https only, no user:pass in URLs; every address a host resolves to must be public (`is_global`,
  plus 0/8, 100.64/10, 169.254/16, 192.0.0/24, 198.18/15, NAT64, multicast and IPv4-mapped forms are refused); the
  connection goes to the checked address (no second DNS lookup to race), and every redirect is checked again.
  Docker service names resolve to private addresses and are therefore refused. When DNS or connect fails and two
  well-known hosts are unreachable too, it answers `offline`. URLs are not logged. Runs as nobody, read-only root,
  all capabilities dropped, no host port. Tests: `install/browse/tests/test_app.py` (stdlib unittest).
  Client: `app/utils/agent_tools/browse_url.ts` (`BROWSE_URL`, default `http://fraymus_browse:8080`).
- **query_knowledge_base(query)** — `app/utils/agent_tools/knowledge_base.ts` runs the knowledge-base hybrid search
  (only when `rag.enabled`) and the offline library page lookup (only when `library.groundAnswers`) in parallel, each
  with its own time limit, and returns up to 5 passages with their sources. Passages it returns are added to the
  answer's Sources list. With `ai.agentTools` on, nothing is retrieved up front any more (`skipRetrieval`, no library
  fallback) — the model calls the tool when it wants. With it off, the old automatic injection is unchanged. Place
  lookup still runs up front either way.
- **web_search** — 6 results, 500-character snippets, duplicate and non-web URLs dropped, an `engines` count for
  results several engines agree on, optional `category` (general/news/it/science) and `time_range`
  (day/week/month/year), and a note telling the model to open the best result with browse_url.
- **Context budget** — `app/utils/agent_tools/context_budget.ts`. Before every model call after the first, the whole
  conversation (system prompts and tool results included) is estimated against `num_ctx − response reserve`; the
  oldest tool results are replaced by a short stub first, then the newest is cut. The reasoning panel shows an ℹ️
  line when that happens. Later rounds get a generation cap from what is actually left in the window.
- **Prompt / self-description** list web_search, browse_url, query_knowledge_base and execute_python as working, and
  clicking/filling pages, images, speech, shell, MCP and hardware as not built yet.
- **Settings → Models**: "Let the assistant use tools" switch (`ai.agentTools`, default on).
- `compose.agent-tools.yml` gains the `browse` service and `BROWSE_URL`; the admin image tag is
  `fraymus-ultimate:agent-tools-stage2`.
- Note: `ollama_controller.ts` was run through the repo's Prettier config, so its diff includes some line re-wrapping.

### Stage 2 measured on fraymus-home (2026-12-08, qwen3:30b-a3b via the host's Ollama, think off)

- Images: `fraymus-browse:stage2` 225 MB; `fraymus-ultimate:agent-tools-stage2` 2.81 GB.
- Tests: browse service 15/15 (in the image); admin unit suite 773 tests, 760 pass, 13 fail — the same 13 that fail
  on the stage-1 base (11 files that need a booted app and database, 2 `evaluateBindMounts` path tests).
- Page reader, direct: news.ycombinator.com 1.5 s (title, final URL, 3,905 chars); example.com 0.2 s; a Wikipedia
  article 0.9 s (capped at 12,000 chars). Refused: `nomad_mysql`, `nomad_admin`, `fraymus_searxng`, 169.254.169.254,
  localhost, 127.0.0.1, [::1], 0.0.0.0, `file://`, user:pass URLs. No URLs in its log.
- Chat "search, then open HN and summarize the top story": web_search → browse_url → correct top story with points
  and comments, 119 s.
- Chat "look it up in the offline library": first run made two query_knowledge_base calls and was cut off at 425
  tokens (`done_reason=length`) — fixed by budgeting with the calibrated token ratio; rerun: one call, complete
  answer with the library page as its source, 83 s. The library lookup picked "Mount Everest in 2013" rather than the
  main article (existing library search behavior).
- Offline chat (SearXNG and the page reader moved onto an internal Docker network): browse_url → `offline`; the
  answer said the machine has no internet connection and invented nothing, 39 s.
- Limitation: NOMAD sizes qwen3:30b-a3b's window at 4,096 tokens on this machine (the KV-memory check finds no room
  next to the 17 GB weights on a 12 GB card). The system prompts take most of that, so tool results are trimmed
  often. A larger window needs a decision about GPU memory on a shared card and is not changed here.

## 17. Agent tools, stage 3: images, speech, vision, the shared GPU lock, 16K for qwen3:14b

**New tools** (offered only when their service is configured and answering; the prompt lists exactly the tools this
chat has and names the rest as not available):

- `generate_image(prompt, negative_prompt?, width?, height?)`: Stable Diffusion XL base 1.0 through this machine's
  ComfyUI HTTP API (`COMFY_URL`). NOMAD waits for ComfyUI's own queue to empty (else "GPU busy"), unloads its chat model
  from Ollama, queues an SDXL workflow that ends in `PreviewImage` (ComfyUI's temp folder, not its output folder), copies
  the PNG into NOMAD storage (`/app/storage/agent-media`, served at `/api/agent-media/<name>`) and asks ComfyUI to free
  VRAM afterwards. The image appears in the chat under the answer and is saved with it.
- `synthesize_audio(text)`: Kokoro (af_heart) with Piper as fallback, in the new `fraymus_voice` container. A player
  appears under the answer.
- `analyze_image(image, question?)`: lets a model without vision ask the vision model (`AGENT_VISION_MODEL`, default
  `qwen3-vl:8b`) about an attached image (`upload:1`, …) or a generated one. With a vision model selected, attached
  images go straight to it as Ollama's `images` array (as before).

**Chat page.** Every finished answer has a 🔊 Speak button; a "Speak replies" switch reads each new answer aloud. A
microphone button transcribes speech with faster-whisper small.en and puts the text in the prompt box (live recording
needs https or localhost; on a plain-http address it opens an audio file picker / recorder instead). Short notes under
the box say when the chosen model has a small window, cannot use tools (it then chats without the agent loop), or has
its images looked at by the vision model. Also fixed: `ChatInterface` called `addNotification` without defining it.

**Shared GPU lock.** NOMAD now takes `ai.gpuLockPath` (fraymus-video-studio's protocol: exclusive create, pid on line
1, holder on line 2, renewed every minute) for each chat turn on the shared card; tools in that turn run inside the
same hold. If the studio holds it NOMAD waits up to `ai.gpuLockMaxWait` and then answers "GPU busy". NOMAD never
removes another program's lock, not even a stale one, and only removes its own after checking line 2 is its token. If
the lock folder is not writable it runs unlocked and logs why. Not locked: chat titles and embeddings outside a turn.

**Context window.** `NOMAD_CONTEXT_OVERRIDES` (`model=tokens,…`) sets a measured window per model. On the RTX 5070
(12 GB, flash attention, q8_0 KV) qwen3:14b stays 100% on the GPU at 16384 tokens (about 10.4 GB used) and spills to
the CPU from 20480, so the overlay sets `qwen3:14b=16384`.

**"Continue" returned HTTP 422.** When an answer was cut off while thinking, its saved text was empty; the body parser
turns `""` into `null`, and the validator rejected the assistant turn ("content must be defined"). The validator now
accepts `null` content and treats it as `""` (`tests/unit/chat_validator_continue.spec.ts`).

**Containers** (compose.agent-tools.yml): `fraymus_voice` (built from `install/voice`, CPU only, model folders mounted
read-only, read-only root, no ports) and `fraymus_comfy_relay` (`install/comfy-relay`). WSL2 in NAT mode cannot reach
Windows loopback and the firewall blocks WSL → host, so the relay is a reverse tunnel: `windows_agent.py` runs on
Windows, dials out to `127.0.0.1:18188` (the relay's back port, published on WSL loopback only and forwarded to Windows
loopback by WSL), authenticates with a shared token, and pipes each request to ComfyUI on `127.0.0.1:8188`. The admin
reaches ComfyUI as `http://fraymus_comfy_relay:8188` on the Docker network. Nothing listens on the LAN.

## 18. Agent tools, stage 4: MCP client, sandboxed run_shell, hardware_bridge

**MCP client.** Servers are read from NOMAD's own file, `/app/storage/mcp/servers.json` (`MCP_CONFIG`; example in
`install/mcp/servers.example.json`), never from another program's MCP settings. Streamable HTTP only: a stdio server
would run inside the admin container, which holds the Docker socket, so stdio entries are refused with a reason. Each
server needs an `allow` list; only those tools are offered, named `mcp__<server>__<tool>`. Discovery is cached (60 s,
15 s after a failure). A server that is down is named in the prompt as not answering and offers no tools; a call that
fails returns "unavailable" and tells the model not to guess. `GET /api/agent/status` shows every server, why one is
unavailable, and a read-only Fraymus-Mender probe (`MENDER_URL`, `available:false` when unset or not running).

**run_shell** (off by default: Settings → Models → "Let the assistant run shell commands"). Each command runs in a
fresh container from `RUN_SHELL_IMAGE` (a local image, never pulled): no network, read-only root, `/work` scratch
tmpfs, 256 MB, 1 CPU, 64 processes, 32 MB file size, 30 s, all capabilities dropped, user nobody; output capped
(8 KB / 3 KB). Never in nomad_admin, never on the host. Every command is appended to
`storage/agent-shell/receipts.jsonl` with sha256 of command, stdout and stderr, chained by each receipt's own sha256;
`GET /api/agent/shell-receipts` verifies the chain.

**hardware_bridge** (`HARDWARE_BRIDGE=1`): `detect` does a real MQTT CONNECT/CONNACK against `MQTT_URL` and lists
`/dev/ttyUSB*`, `/dev/ttyACM*` (plus `SERIAL_DEVICES`); `mqtt_subscribe` listens up to 10 s; `mqtt_publish` only under
`MQTT_PUBLISH_PREFIXES` (default `nomad/`). Minimal MQTT 3.1.1 client, no new dependency. An optional Mosquitto
broker (`--profile hardware`, Docker network only, no published port) is in the overlay and is not started by default.

## 19. Duet (stage 5): a proactive thread, watchers, background jobs, approval gate

**Off by default** (`duet.enabled`). Page `/duet`; a "Duet" badge with the unread count shows on every page once it is
on (browser notifications when the browser allows them and a NOMAD tab is open). Everything runs on the local models;
web search is offered to Duet only when `duet.allowWeb` is on and the machine is online.

**Thread.** One ongoing conversation, separate from chats, kept in `/app/storage/duet/` (thread.jsonl, jobs.json,
approvals.json, state.json; atomic writes). NOMAD posts into it first: watcher alerts, job progress, approval cards.
Replies and voice (mic → Whisper, speak → Kokoro, from stage 3) on the page.

**Watchers** (`duet.watch.kb|ollama|containers|searxng|mcp|mqtt`, each off until turned on; `duet.intervalMin`,
default 5): knowledge-base upload folder (listed, never changed), Ollama models / reachability / a stale GPU lock,
`nomad_*`/`fraymus_*` container state and health, saved SearXNG queries (`duet.savedQueries`, online + allowWeb only),
MCP tools marked `"readOnly"` in servers.json, MQTT topics under `nomad/`. A watcher stores a snapshot; no change
means no model call and no post. A change goes to the local model (under the GPU lock) which answers
`{"notify":bool,"message":...}`; `duet.maxPostsPerHour` (default 6) and `duet.quietHours` ("22:00-07:00"; the change
is kept and reported after) apply. The first run is a silent baseline. "Check now" per watcher on the page.

**Background jobs.** Every thread message becomes a job run by the same agent loop as chat, one at a time; "run as a
background job" posts each tool step. The GPU lock is held only while a model call streams, never while waiting for an
approval. After each tool round the job's messages are checkpointed; after a restart running jobs continue from the
last checkpoint ("resuming from step N").

**Approval gate** (Duet only; normal chat is unchanged). High-stakes calls pause with an Approve / Deny card: run_shell,
hardware_bridge mqtt_publish, MCP tools not listed in `readOnly`, anything named delete/remove/write/send/post/upload
and unknown tools. Unanswered cards expire as denied (`duet.approvalTimeoutS`, default 600 s); cards open at a restart
expire. Deciding needs a per-card nonce that only the page receives (never in thread text or the model's context);
Duet has no tool that can reach the decide endpoint. Every decision (approved / denied / expired) is a sha256 receipt
in the run_shell chain (`/app/storage/agent-shell/receipts.jsonl`, `GET /api/agent/shell-receipts` verifies it).

**Phone notifications, opt-in.** `docker compose … --profile notify up -d ntfy` (binwiederhier/ntfy v2.38.4, loopback
port 18090 only, in-memory) and set `duet.ntfyTopic`. For a phone, publish it on your tailnet yourself
(`tailscale serve`); NOMAD does not.

API: `GET /api/duet/summary|messages|watchers`, `POST /api/duet/messages {text, task}`, `POST /api/duet/read`,
`POST /api/duet/approvals/:id {decision, nonce}`, `POST /api/duet/jobs/:id/cancel`, `POST /api/duet/watchers/run?name=`.

## 20. Fraymus Supply, the Fraymus Suite row, and the Fraymus Core branding pass

**fraymus-supply/** (new): Gitea, Code-Server, Uptime Kuma, FileBrowser and Excalidraw as one compose stack on its own
`fraymus-supply` bridge (ports 3000/2222, 8443, 3001, 8086, 8087). Secrets only from a gitignored mode-600 `.env`
(`CODE_SERVER_PASSWORD` is required; `prep.sh` generates one without printing it); `data/` and `workspace/` are
gitignored. Uptime Kuma's Docker socket is opt-in (`compose.docker-socket.yml`). `isolate.sh` adds a DOCKER-USER drop
from the fraymus_agent sandbox subnet to the fraymus-supply subnet (covers published ports too).

**Supply Depot / Command Center:** `constants/fraymus_suite.ts` registers the five tools (compose-managed, so not in
the services table, which would give the same containers two owners) plus FRAYMUS Mirror and Maestro. A "Fraymus
Supply" section in Supply Depot and a "Fraymus Suite" top row on the Command Center show them with live status from
`GET /api/fraymus-suite/status` (read-only container listing by name) and links built from the current hostname.

**Branding:** user-visible "NOMAD" referring to this system now reads "Fraymus Core"; the page title is Fraymus
Ultimate. Kept on purpose: Project NOMAD attribution (legal, support, footer, sidebar), `NOMAD.md` (a file on disk),
the NOMAD Score / community leaderboard (upstream's metric), and every internal identifier (container, database,
volume and env names such as `nomad_admin`, `NOMAD_STORAGE_PATH`). Theme tokens `--fraymus-*` (bg, surface,
surface-2, border, text, muted, accent, accent-strong, ok, warn) in `inertia/css/app.css` with light and dark values.

## 21. Phase 1 Core Agency Spine (fraymus-spine), MCP Server Bridge, Phase 2/3 templates

**fraymus-spine/** (new): LiteLLM Proxy (`fraymus-litellm`, :4000), PostgreSQL 16 + pgvector (`fraymus-pgvector`,
127.0.0.1:5433), Crawl4AI (`fraymus-crawl4ai`, 127.0.0.1:11235) and Browserless Chromium (`fraymus-browserless`, :3002)
on their own `fraymus-spine` bridge, all with healthchecks. `litellm_config.yaml`: `fraymus-local` (host Ollama via
`host.docker.internal`, `OLLAMA_API_BASE`) -> `fraymus-gemini` (only with `GEMINI_API_KEY`, rpm 10) -> `fraymus-offline`
(a real HTTP error, never a fake answer); global spend guard `LITELLM_MAX_BUDGET_USD` / 30d with spend logs in a
`litellm` database; `x-litellm-model-*` attribution headers. `init-pgvector.sql`: `vector` extension,
`provenance_ledger`, `ouroboros_runs`, `rag_chunks` (`vector(768)`, HNSW). `prep.sh` writes a mode-600 `.env` with
generated `LITELLM_MASTER_KEY`, `POSTGRES_PASSWORD`, `BROWSERLESS_TOKEN`, `CRAWL4AI_API_TOKEN` (never printed) and
finds the local Ollama port. `isolate.sh` drops fraymus_agent -> fraymus-spine in DOCKER-USER (fraymus-home runs it
from fraymus-agent-net.sh). No /etc/timezone mounts; `TZ`, `SPINE_HOST`, `SPINE_BIND`, `SPINE_PRIVATE_BIND` from `.env`.

**MCP Server Bridge:** `app/utils/fraymus_mirror/mcp_bridge.ts`, a dependency-free JSON-RPC 2.0 MCP server
(`initialize`, `ping`, `tools/list`, `tools/call`, batches) exposing the mirror's 17 skills in 12 namespaces as
`<namespace>__<name>` tools. Every call goes through the ToolDispatcher, so the signed PermissionGrant is enforced
(no grant / forged grant / missing scope = BLOCKED, receipted); the bridge never mints a grant. HTTP:
`POST /api/mirror/mcp` (grant in `params._meta["fraymus/grant"]` or the `x-fraymus-grant` header). stdio:
`tools/fraymus-mcp.mjs` (relay; grant from `FRAYMUS_MCP_GRANT_FILE`). `fraymus start` agent configs now include the
MCP connection snippet. Tests: `tests/unit/mcp_bridge.spec.ts`.

**Fraymus Suite:** `FRAYMUS_SPINE_APPS` + `containerHealth()` in `constants/fraymus_suite.ts`; `GET
/api/fraymus-suite/status` adds a `spine` section (state, Docker health, networks, healthy/total); Supply Depot shows a
"Fraymus Spine" section (status only, API services have no links). `fraymus-supply/docker-compose.yml` is now tracked
(the root .gitignore had hidden it).

**fraymus-media/** and **fraymus-train/** (templates, not started): ComfyUI (gpu profile), Speaches faster-whisper +
Kokoro (audio), Blender bpy + FFmpeg worker (worker); Unsloth CUDA (train) and opt-in cloudflared (tunnel).

## 22. Phase 2 (fraymus-media) and Phase 3 (fraymus-train) brought up live

**fraymus-media/**: ComfyUI (`yanwk/comfyui-boot:cu128-slim`, PyTorch 2.11 cu128, runs on RTX 50-series) on 127.0.0.1:8188
with a healthcheck; the duplicate `--listen` default was removed. Speaches (faster-whisper + Kokoro) on 127.0.0.1:8010: its
model cache is now owned by uid 1000 (`prep.sh`), and the healthcheck sends the API key (every route, `/health` included,
needs it). The Blender/FFmpeg worker is now built locally from `worker/Dockerfile` (Debian bookworm: Blender 3.4 + numpy for
the glTF exporter, FFmpeg 5.1) with `network_mode: none` and `/opt/fraymus/smoke_bpy.py` (exports .glb + .obj), instead of
the desktop/VNC linuxserver image. `isolate.sh` fences fraymus_agent off from fraymus-media.

**fraymus-train/**: Unsloth (`unsloth/unsloth:latest`, CUDA 12.8, torch 2.11 cu128) with Jupyter (127.0.0.1:8888) and
Unsloth Studio (127.0.0.1:8000), both passwords generated into the mode-600 `.env` (`UNSLOTH_STUDIO_PASSWORD` added so the
image does not print a generated one), HF/Triton cache persisted under `data/cache`, healthcheck on `/api/health`.
`CLOUDFLARE_TUNNEL_TOKEN` is optional now (it was required, which broke `--profile train`); cloudflared uses
`restart: on-failure:3`. `isolate.sh` fences fraymus_agent off from fraymus-train.

**Fraymus Suite:** `FRAYMUS_MEDIA_APPS` / `FRAYMUS_TRAIN_APPS`; `GET /api/fraymus-suite/status` adds `media` and `train`.

## 23. Hindsight agent memory (fraymus-memory) in fraymus-spine

`fraymus-memory` runs Hindsight v1.3.2 (Vectorize AI, MIT; official image `ghcr.io/vectorize-io/hindsight:1.3.2`, unmodified)
on the `fraymus-spine` network: storage in its own `hindsight` database / role / schema on `fraymus-pgvector`
(`init-hindsight.sh`, idempotent, never touches the `fraymus` database), LLM through LiteLLM (`fraymus-local`, max 1
concurrent call), local embeddings and reranker forced onto CPU, no bundled Ollama. Auth on: `ApiKeyTenantExtension` with
`HINDSIGHT_API_KEY`, `HINDSIGHT_API_MCP_AUTH_TOKEN` for `/mcp/<bank>/`, `HINDSIGHT_UI_ACCESS_KEY` for the UI; all four
Hindsight secrets (plus `HINDSIGHT_DB_PASSWORD`) are generated by `prep.sh` into the mode-600 `.env`. Loopback-only ports
8890 (API + MCP) and 8891 (UI), healthcheck on `/health`, in `isolate.sh`, and in the Fraymus Suite spine section.

## 24. Maestro suite awareness + Hindsight MCP (admin side)
- Workspace seed (`install/sandbox/workspace`, also copied to the live `/root/fraymus-workspace`): `AGENTS.md` now maps the whole
  platform (Mirror, Supply Depot, Core Spine, Creative Media, Training), the shared Hindsight memory and the deliberate
  `fraymus_agent` fences; 5 new skills: `fraymus-suite`, `hindsight-memory`, `creative-media`, `deep-research-crawl4ai`,
  `training-unsloth` (11 total; `skill.py check` OK).
- `fraymus-spine/wire-maestro-mcp.sh`: admin -> fraymus-memory bridge (nomad_admin joins fraymus-spine) and a `hindsight` entry
  in NOMAD's MCP config (Bearer token from .env, mode 600, never in the workspace or git). Allowlist: recall, reflect, retain,
  sync_retain and read-only lookups; destructive tools are not offered. `isolate.sh` keeps the bridge after redeploys.
- No MCP client change was needed (Streamable HTTP, SSE, session id and headers were already supported);
  `tests/unit/hindsight_mcp.spec.ts` pins it against a Hindsight-style server (Bearer, SSE, session, 401).
