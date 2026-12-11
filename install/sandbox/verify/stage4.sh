set -e
V=/work/.verify
echo "[4.0] $(git --version) | $(gh --version | head -1)"
echo "[4.1] env tokens: $(env | grep -cE '^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN)=' || true) | gh config dir: $(ls -A /work/.config/gh 2>/dev/null | wc -l) files | token file: $([ -f /work/.secrets/gh_token ] && echo present || echo absent)"
if gh auth status >/tmp/ghs 2>&1; then echo "gh auth status: LOGGED IN (unexpected without a token file)"; [ -f /work/.secrets/gh_token ] || exit 1; else echo "[4.2] gh auth status: $(head -2 /tmp/ghs | tr '\n' ' ')"; fi
rm -rf /tmp/gh-verify && git clone -q --depth 1 https://github.com/octocat/Hello-World /tmp/gh-verify
cd /tmp/gh-verify && git switch -q -c maestro/verify && echo "verified $(date -u +%FT%TZ)" > MAESTRO.txt && git add MAESTRO.txt
git -c user.name="Maestro (Fraymus)" -c user.email=maestro@fraymus.local commit -q -m "verify: local test commit"
echo "[4.3] $(git log --oneline -1) on $(git branch --show-current)"
echo "      credential helpers: $(git config --get-all credential.https://github.com.helper | tr '\n' ' ')"
if git push --dry-run origin HEAD >/tmp/gp 2>&1; then echo "push dry-run unexpectedly succeeded"; exit 1; else echo "[4.4] push without token refused: $(tail -1 /tmp/gp)"; fi
cd / && rm -rf /tmp/gh-verify
python3 /work/tools/receipts.py log --action verify:stage4 --note "$(git --version); $(gh --version | head -1); not logged in"
echo "[4.5] isolation:"; python3 $V/isolation.py
python3 /work/tools/receipts.py verify
echo STAGE4 PASS
