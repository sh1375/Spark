"""Install an additional per-process filter, retaining Docker's existing profile."""

import ctypes as c
import errno
import os
import resource
import sys


def restrict():
    libc = c.CDLL(None, use_errno=True)
    if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
        raise RuntimeError("no_new_privs unavailable")
    lib = c.CDLL("libseccomp.so.2")
    lib.seccomp_init.restype = c.c_void_p
    ctx = c.c_void_p(lib.seccomp_init(0x7FFF0000))
    if not ctx:
        raise RuntimeError("seccomp initialization failed")
    try:
        # Socket creation, inherited socket operations, cross-process access and
        # alternative asynchronous syscall interfaces are unavailable to parsers.
        for name in """socket socketpair connect bind listen accept accept4 sendto
            sendmsg sendmmsg recvfrom recvmsg recvmmsg ptrace process_vm_readv
            process_vm_writev pidfd_getfd pidfd_send_signal kill tkill
            io_uring_setup io_uring_enter io_uring_register bpf mount umount2
            setns unshare open_by_handle_at keyctl add_key request_key""".split():
            nr = lib.seccomp_syscall_resolve_name(name.encode())
            if nr < 0 or lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, nr, 0) != 0:
                raise RuntimeError("mandatory sandbox rule unavailable")
        if lib.seccomp_load(ctx) != 0:
            raise RuntimeError("sandbox refused")
    finally:
        lib.seccomp_release(ctx)


# Only the fixed image binary gets the cold-start allowance.
def limits(executable):
    av = executable in ("/usr/bin/clamscan", "/usr/local/bin/clamscan")
    cpu, address_space = (30, 2048) if av else (10, 1536)  # seconds, MiB
    for kind, limit in [
        (resource.RLIMIT_AS, address_space * 1024**2),
        (resource.RLIMIT_CPU, cpu),
        (resource.RLIMIT_NOFILE, 128),
        (resource.RLIMIT_FSIZE, 100 * 1024**2),
        (resource.RLIMIT_CORE, 0),
    ]:
        resource.setrlimit(kind, (limit, limit))


if __name__ == "__main__":
    limits(sys.argv[1])
    restrict()
    os.execv(sys.argv[1], sys.argv[1:])
