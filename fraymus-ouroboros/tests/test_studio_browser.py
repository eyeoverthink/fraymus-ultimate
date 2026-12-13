"""Optional real browser acceptance test; no shared project or external model."""
import os
import subprocess
import threading

import pytest

from server import make_server
from spine import inference


@pytest.mark.skipif(not os.getenv("STUDIO_BROWSER"), reason="Set STUDIO_BROWSER to a Chromium executable")
def test_edit_approve_compare_and_deny(tmp_path, monkeypatch):
    playwright = pytest.importorskip("playwright.sync_api")
    monkeypatch.setattr(inference, "models", lambda: {"local": "fixture"})
    video = tmp_path / "input.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=2",
                    "-c:v", "libx264", str(video)], check=True)
    with make_server(tmp_path / "workspace", 0) as srv, playwright.sync_playwright() as pw:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.environ["STUDIO_BROWSER"], headless=True)
        try:
            page = browser.new_page()
            page.set_default_timeout(15000)
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.goto(f"http://{srv.host}/open?key={srv.launch}")
            page.click("[data-tab=tools]")
            page.select_option("#profile", "dot")
            page.click("[data-skill=cinema-director]")
            assert page.input_value("#prompt") == "@cinema-director "
            assert "render_video" in page.inner_text("#tab-tools")
            assert "write_file" not in page.inner_text("#tab-tools")
            page.locator(".remove").last.click()
            page.fill("#narration", "")
            page.select_option("#model", "local")
            page.locator(".duration").first.fill("1")
            page.locator(".duration").last.fill("1")
            with page.expect_file_chooser() as choice:
                page.locator(".upload").first.click()
            choice.value.set_files(video)
            page.locator(".trim").first.fill("0.5")
            page.click("#render")
            page.click("button[value=allow]")
            page.wait_for_selector("#preview:visible")
            playwright.expect(page.locator("#preview")).to_have_js_property("readyState", 4)
            assert "playable in" in page.inner_text("#reuse")
            assert page.input_value("#model") == "local"
            assert not page.is_visible("#stage-visual svg")
            assert page.locator(".trim").first.input_value() == "0.5"
            page.locator(".caption").last.fill("Replacement")
            page.once("dialog", lambda dialog: dialog.accept())
            page.locator(".retake").last.click()
            page.click("button[value=allow]")
            playwright.expect(page.locator("#reuse")).to_contain_text("reused 1/2", timeout=15000)
            page.click("[data-tab=versions]")
            page.locator(".compare").last.click()
            playwright.expect(page.locator("#comparison")).to_have_js_property("readyState", 4)
            assert page.is_visible("#preview") and page.is_visible("#comparison")
            page.click("#close-compare")
            page.click("#render")
            page.wait_for_selector("#approve[open]")
            page.keyboard.press("Escape")
            playwright.expect(page.locator("#notice")).to_contain_text("denied")
            state = srv.runtime.state(srv.owner)
            assert state["project"]["spent"] == 2
            newest, original = state["versions"]
            assert newest["parent"] == original["id"]
            assert newest["output"]["shots"][0]["sha256"] == original["output"]["shots"][0]["sha256"]
            page.select_option("#mode", "full")
            page.once("dialog", lambda dialog: dialog.dismiss())
            page.click("#render")
            assert len(srv.runtime.state(srv.owner)["jobs"]) == 3
            page.select_option("#profile", "claude")
            page.select_option("#mode", "supervised")
            page.once("dialog", lambda dialog: dialog.accept("landing"))
            page.click("#landing")
            page.click("button[value=allow]")
            page.click("[data-tab=code]")
            page.click("[data-tool=diff]")
            page.wait_for_selector("#tab-code details:nth-of-type(2)")
            page.locator("#tab-code summary").first.click()
            assert "diff --git" in page.inner_text("#tab-code")
            page.click("[data-tool=test]")
            page.click("button[value=allow]")
            page.wait_for_selector("#tab-code details:nth-of-type(3)")
            assert "test · done" in page.inner_text("#tab-code")
            assert not errors
        finally:
            browser.close()
            srv.shutdown()
            srv.runtime.pool.shutdown()
