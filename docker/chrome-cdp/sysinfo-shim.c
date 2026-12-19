// Report m5's CPU thread count to Chrome. Chrome reads it through libc
// (navigator.hardwareConcurrency in pages and workers), and a container can only be
// given fewer CPUs than its host has, not more. Loaded with LD_PRELOAD for the Chrome
// process tree only; CHROME_CPU_COUNT sets the count and an unset variable changes nothing.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <sched.h>
#include <stdlib.h>
#include <unistd.h>

static long cpu_count(void) {
  const char *value = getenv("CHROME_CPU_COUNT");
  return value && *value ? atol(value) : 0;
}

long sysconf(int name) {
  static long (*real_sysconf)(int);
  if (!real_sysconf) real_sysconf = (long (*)(int))dlsym(RTLD_NEXT, "sysconf");
  long cpus = cpu_count();
  if (cpus > 0 && (name == _SC_NPROCESSORS_ONLN || name == _SC_NPROCESSORS_CONF)) return cpus;
  return real_sysconf(name);
}

int sched_getaffinity(pid_t pid, size_t size, cpu_set_t *mask) {
  static int (*real_getaffinity)(pid_t, size_t, cpu_set_t *);
  if (!real_getaffinity) real_getaffinity = (int (*)(pid_t, size_t, cpu_set_t *))dlsym(RTLD_NEXT, "sched_getaffinity");
  int result = real_getaffinity(pid, size, mask);
  long cpus = cpu_count();
  if (result != 0 || cpus <= 0) return result;
  // Make CPU_COUNT() agree with sysconf(): keep the first CHROME_CPU_COUNT allowed CPUs,
  // or add the next CPU numbers when the host has fewer. Chrome only counts this mask.
  long kept = 0;
  for (size_t cpu = 0; cpu < size * 8; cpu++) {
    if (!CPU_ISSET_S(cpu, size, mask)) continue;
    if (kept < cpus) kept++;
    else CPU_CLR_S(cpu, size, mask);
  }
  for (size_t cpu = 0; kept < cpus && cpu < size * 8; cpu++) {
    if (CPU_ISSET_S(cpu, size, mask)) continue;
    CPU_SET_S(cpu, size, mask);
    kept++;
  }
  return result;
}
