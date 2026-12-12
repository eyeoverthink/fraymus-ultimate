<div align="center">
<img src="admin/public/ultimate-mark.svg" width="180" alt="Fraymus Ultimate"/>

# Fraymus Ultimate
### An offline knowledge, education and AI server — based on Project NOMAD

</div>

---

Fraymus Ultimate is a modified version of **[Project NOMAD](https://github.com/Crosstalk-Solutions/project-nomad)**
by Crosstalk Solutions: a self-contained, offline-first server with Wikipedia and other libraries (Kiwix), maps,
courses (Kolibri), and a local AI assistant. Everything NOMAD does, it does; the differences are below. It is not
made, endorsed or supported by Crosstalk Solutions.

## What is different from Project NOMAD

| | Project NOMAD | Fraymus Ultimate |
|---|---|---|
| **Answers with sources when the knowledge base is empty, off or slow** | The assistant answers from memory | Looks the question up in your offline library and cites the page it used |
| **A knowledge base too large for the machine** | Every chat waits for document search (60 s on one install) | Gives up after 8 s and skips it for 10 minutes |
| **AI server shared with other apps** | Deleting a model in NOMAD deletes it from the shared server | Refused unless you switch on "Allow deleting models on the remote server" |
| **Using an AI already on the machine** | Not detected | "Find AI already on this machine" |
| **Switching AI servers** | Search model not checked; a different one returns wrong documents silently | Checked by what it outputs; missing → copied over offline; different → you confirm |
| **"Where is …" and "how far is … from …"** | Answered from the model's memory | Looked up in your offline maps and encyclopedia, with distance and direction, and cited |
| **Courses** | Install Kolibri; manage courses inside it | Add a course's outline without its videos (Khan Academy English: about 120 MB instead of 67.8 GB), search every lesson, download one lesson at a time |
| **When a setting fails to save** | "An internal error occurred" | The server's actual reason |

Every change is listed file by file in [CHANGES-OUTPOST.md](CHANGES-OUTPOST.md), and marked in the source.

For Duet profiles, per-job permissions, the 28 workspace skills, optional model gateway and local MP4
creation, see [Agent Studio: setup and competitive roadmap](AGENT-STUDIO.md).

## Install

> The install script and images below go live with the first Fraymus Ultimate release.

```bash
sudo apt-get update && sudo apt-get install -y curl && \
curl -fsSL https://raw.githubusercontent.com/eyeoverthink/fraymus-ultimate/refs/heads/main/install/install_nomad.sh -o install_nomad.sh && \
sudo bash install_nomad.sh
```

Then open `http://localhost:8080`. Requirements, hardware advice and general usage are the same as Project NOMAD's;
see [README-PROJECT-NOMAD.md](README-PROJECT-NOMAD.md).

### Switching an existing Project NOMAD install
Fraymus Ultimate keeps NOMAD's internal names (containers, settings, storage), so an existing install keeps all its
content. Point the `admin` service's image in `/opt/project-nomad/compose.yml` at
`ghcr.io/eyeoverthink/fraymus-ultimate:latest` and run `docker compose up -d admin`. To go back, point it at
`ghcr.io/crosstalk-solutions/project-nomad:latest` again.

## Credits and licence
- Project NOMAD — Copyright 2024–2026 Crosstalk Solutions, LLC — Apache License 2.0.
- Fraymus Ultimate changes — Copyright 2026 Vaughn Scott — Apache License 2.0.
- See [LICENSE](LICENSE) and [NOTICE](NOTICE). "Project NOMAD" and the Crosstalk Solutions names and marks belong to
  their owner.
- If Fraymus Ultimate is useful to you, consider supporting the original project too:
  [ko-fi.com/crosstalk](https://ko-fi.com/crosstalk).
