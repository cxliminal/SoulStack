"""Run without installation from a local checkout."""
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
    from reencoder.cli import main
    raise SystemExit(main())
