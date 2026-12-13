"""Import just the reviewed Synapse source from the owner's Foundation release."""
import hashlib
import io
from pathlib import Path
import sys
import zipfile

ARCHIVE = "FRAYMUS-Software-Factory-Archive-2026-12-10.zip"
RELEASE = "fraymus-software-factory-archive/03-releases/FRAYMUS-FOUNDATION-008B.zip"
EXPECTED = "65d0162353be95dcdec8dec21fac3b5e52af46a1c0a6097c5607d048ececb56b"


def install(archive):
    with zipfile.ZipFile(archive) as outer:
        with zipfile.ZipFile(io.BytesIO(outer.read(RELEASE))) as inner:
            source = inner.read("FRAYMUS-LAUNCH/unified-synapse/synapse.py")
    if hashlib.sha256(source).hexdigest() != EXPECTED:
        raise ValueError("Foundation source differs from the reviewed version")
    target = Path(__file__).parent / "spine" / "synapse.py"
    target.parent.mkdir(exist_ok=True)
    if not target.exists():
        with target.open("xb") as dest:
            dest.write(source)
    if target.read_bytes() != source:
        raise ValueError("Preserving modified Synapse file; inspect before proceeding")
    print("Verified Foundation 008-B Synapse", EXPECTED)


if __name__ == "__main__":
    install(sys.argv[1] if len(sys.argv) > 1 else Path.home() / "Downloads" / ARCHIVE)
