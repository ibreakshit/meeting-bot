// Report the Windows reference machine's CPU count and memory to Chrome.
// Chrome reads both through libc (navigator.hardwareConcurrency, navigator.deviceMemory,
// the Device-Memory client hint and V8's heap limit), and a container sees the host's.
// Loaded with LD_PRELOAD for the Chrome process tree only. CHROME_CPU_COUNT and
// CHROME_MEMORY_BYTES set the values; unset variables change nothing.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <sched.h>
#include <stdlib.h>
#include <unistd.h>

static long env_long(const char *name) {
  const char *value = getenv(name);
  return value && *value ? atol(value) : 0;
}

long sysconf(int name) {
  static long (*real_sysconf)(int);
  if (!real_sysconf) real_sysconf = (long (*)(int))dlsym(RTLD_NEXT, "sysconf");
  long cpus = env_long("CHROME_CPU_COUNT");
  if (cpus > 0 && (name == _SC_NPROCESSORS_ONLN || name == _SC_NPROCESSORS_CONF)) return cpus;
  // V8 sizes its heap limit from the exact byte count, so take bytes, not megabytes.
  long memory_bytes = env_long("CHROME_MEMORY_BYTES");
  if (memory_bytes > 0 && name == _SC_PHYS_PAGES) return memory_bytes / real_sysconf(_SC_PAGESIZE);
  return real_sysconf(name);
}

int sched_getaffinity(pid_t pid, size_t size, cpu_set_t *mask) {
  static int (*real_getaffinity)(pid_t, size_t, cpu_set_t *);
  if (!real_getaffinity) real_getaffinity = (int (*)(pid_t, size_t, cpu_set_t *))dlsym(RTLD_NEXT, "sched_getaffinity");
  int result = real_getaffinity(pid, size, mask);
  long cpus = env_long("CHROME_CPU_COUNT");
  if (result != 0 || cpus <= 0) return result;
  // Keep the first CHROME_CPU_COUNT allowed CPUs so CPU_COUNT() agrees with sysconf().
  long kept = 0;
  for (size_t cpu = 0; cpu < size * 8; cpu++) {
    if (!CPU_ISSET_S(cpu, size, mask)) continue;
    if (kept < cpus) kept++;
    else CPU_CLR_S(cpu, size, mask);
  }
  return result;
}
