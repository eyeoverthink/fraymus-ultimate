set -e
V=/work/.verify; D=/work/test-site
echo "[3.0] node $(node --version) npm $(npm --version) vercel $(vercel --version 2>/dev/null | tail -1)"
rm -rf $D && mkdir -p $D && cd $D
printf '{"name":"test-site","private":true,"type":"module","scripts":{"build":"vite build"}}\n' > package.json
printf '<!doctype html><html><head><meta charset="utf-8"><title>Maestro Stage 3</title></head><body><h1 id="h">Built by Maestro</h1><script type="module" src="/main.js"></script></body></html>\n' > index.html
printf 'document.getElementById("h").textContent += " with Vite";\nconsole.log("ok");\n' > main.js
npm install --no-audit --no-fund --silent --save-dev vite
npm run build --silent
ls -la dist
cd dist && (python3 -m http.server 4173 --bind 127.0.0.1 >/dev/null 2>&1 &) && sleep 1
python3 /work/tools/shot.py http://127.0.0.1:4173/ $V/stage3.png > $V/stage3.json; cat $V/stage3.json
python3 -c "import json;j=json.load(open('$V/stage3.json'));assert j['title']=='Maestro Stage 3' and not j['console_errors'] and not j['page_errors'] and j['png_valid'],j;print('[3.1] title ok, 0 console errors, png ok')"
pkill -f "http.server 4173" || true
python3 /work/tools/receipts.py log --action verify:stage3 --out $D/dist/index.html --out $V/stage3.png --note "vite build + playwright check"
cd / && rm -rf $D
python3 /work/tools/receipts.py verify
echo STAGE3 PASS
