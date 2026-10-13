# Join the updater-owned process group before importing code that can open app data.
from dbworkbench.update_lifecycle import join_update_group
join_update_group()

from dbworkbench.desktop import main

if __name__ == '__main__':
    raise SystemExit(main())
