#!/usr/bin/env python3

import asyncio
import os
import sys

from pathlib import Path

os.chdir(
    Path(__file__).resolve().parent
)

try:

    import main

    asyncio.run(main.main())

except KeyboardInterrupt:

    print("\\nStopped.")

except Exception as exc:

    print(
        f"Startup error: {exc}",
        file=sys.stderr
    )

    raise SystemExit(1)
