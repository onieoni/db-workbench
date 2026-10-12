"""One process per personal state directory, shared by desktop and CLI launchers."""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import stat


@contextmanager
def instance_lock(root):
    directory = Path(root).expanduser()
    if directory.is_symlink():
        raise ValueError('State directory cannot be a symlink')
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(directory, 0o700)
    fd = os.open(directory / '.instance.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid():
            raise ValueError('Invalid state lock')
        os.fchmod(fd, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('already_running: 이 데이터 폴더를 사용하는 DB Workbench를 먼저 종료하세요.') from None
        yield directory
    finally:
        os.close(fd)  # Keep the inode in place: unlinking would allow two locks.
