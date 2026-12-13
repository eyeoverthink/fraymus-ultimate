import http.client
import json
import sys
import time

HOST, PORT = "127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 7819
KEY = sys.argv[2]


def req(method, path, body=None, headers=None):
    conn = http.client.HTTPConnection(HOST, PORT, timeout=30)
    raw = None if body is None else json.dumps(body).encode()
    hdrs = dict(headers or {})
    if raw is not None:
        hdrs["Content-Type"] = "application/json"
        hdrs["Content-Length"] = str(len(raw))
    conn.request(method, path, raw, hdrs)
    res = conn.getresponse()
    data = res.read()
    out = res.status, dict(res.getheaders()), data
    conn.close()
    return out


status, headers, _ = req("GET", f"/open?key={KEY}")
assert status == 303, status
cookie = headers["Set-Cookie"].split(";")[0]
status, _, data = req("GET", "/api/state", headers={"Cookie": cookie})
state = json.loads(data)
csrf, project = state["csrf"], state["project"]["id"]
print("project", project, "tools", len(state["tools"]))
board = {
    "title": "Solar greenhouse at sunrise",
    "aspect": "9:16",
    "narration": "Each morning starts with a little more light.",
    "shots": [
        {"prompt": "Wide reveal of a solar greenhouse at sunrise", "duration": 3, "move": "push", "seed": 11, "caption": "Wide"},
        {"prompt": "Pan over seedlings in warm morning light", "duration": 3, "move": "pan-right", "seed": 22, "caption": "Seedlings"},
        {"prompt": "Close-up push on a sprout catching first light", "duration": 3, "move": "push", "seed": 33, "caption": "Macro"},
    ],
}
status, _, data = req(
    "POST",
    "/api/jobs",
    {
        "project": project,
        "text": "render",
        "tool": "render_video",
        "profile": "dot",
        "mode": "full",
        "args": board,
    },
    {"Cookie": cookie, "X-CSRF": csrf},
)
assert status == 202, (status, data)
job_id = json.loads(data)["id"]
print("job", job_id)
for _ in range(120):
    status, _, data = req("GET", f"/api/state?project={project}", headers={"Cookie": cookie})
    job = next(j for j in json.loads(data)["jobs"] if j["id"] == job_id)
    print("status", job["status"])
    if job["status"] not in {"queued", "running", "approval"}:
        result = (job.get("steps") or [{}])[-1].get("result") or {}
        print(json.dumps({"status": job["status"], "reply": job.get("reply"), "video": result.get("video"), "sha256": result.get("sha256")}, indent=2))
        raise SystemExit(0 if job["status"] == "done" else 1)
    time.sleep(1)
raise SystemExit("timeout")
