"""Early native backend group handshake; no application/data imports here."""
import os


def join_update_group():
    value = os.environ.get('DBW_UPDATE_GROUP')
    if value is None:
        return
    try:
        group = int(value)
        if group <= 1 or os.getppid() != group:
            raise ValueError()
        os.setpgid(0, group)
        # If the host vanished during the join, exit before any data access.
        if os.getppid() != group:
            raise ValueError()
    except (ValueError, OSError):
        raise SystemExit('Update host is no longer running') from None
