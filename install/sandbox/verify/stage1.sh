set -e
V=/work/.verify
echo "[1.1] sees: $(ls -d /work/skills /work/tools /workspace/skills | tr '\n' ' ')"; echo "      PATH=$PATH"
ls /work/skills
python3 /work/tools/skill.py check
python3 /work/tools/skill.py new hello-skill --description "Say hello to verify that new skills can be created and run." --script
printf '#!/usr/bin/env python3\nimport sys, platform\nprint("hello-skill OK on python", platform.python_version(), *sys.argv[1:])\n' > /work/skills/hello-skill/run.py
ln -sf /work/skills/hello-skill/run.py /work/tools/bin/hello-skill
python3 /work/tools/skill.py check hello-skill
echo "[1.2] $(hello-skill from-PATH)"; python3 /work/tools/skill.py run hello-skill via-skill.py
python3 /work/tools/skill.py load video-creation | tail -1
echo "[1.3] $(python3 /work/tools/receipts.py log --action verify:stage1:skill --out /work/skills/hello-skill/run.py)"
python3 /work/tools/receipts.py verify
python3 /work/tools/scheduler.py add verify-stage1 --every 86400 --cmd "hello-skill scheduled > /work/schedules/verify-stage1.out"
echo "[1.4] $(python3 /work/tools/scheduler.py tick)"; cat /work/schedules/verify-stage1.out
python3 /work/tools/scheduler.py remove verify-stage1
python3 /work/tools/receipts.py verify
echo "[1.5] playwright:"; python3 /work/tools/shot.py https://example.com $V/stage1.png
python3 -c "import sys;d=open('$V/stage1.png','rb').read();print('      PNG magic ok' if d[:8]==b'\x89PNG\r\n\x1a\n' else 'BAD', len(d), 'bytes')"
python3 /work/tools/receipts.py log --action verify:stage1:playwright --out $V/stage1.png
rm -rf /work/skills/hello-skill /work/tools/bin/hello-skill && sed -i "/hello-skill/d" /work/skills/README.md
echo "[1.6] isolation:"; python3 $V/isolation.py
python3 /work/tools/receipts.py verify
echo STAGE1 PASS
