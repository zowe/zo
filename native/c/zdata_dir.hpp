/**
 * This program and the accompanying materials are made available under the terms of the
 * Eclipse Public License v2.0 which accompanies this distribution, and is available at
 * https://www.eclipse.org/legal/epl-v20.html
 *
 * SPDX-License-Identifier: EPL-2.0
 *
 * Copyright Contributors to the Zowe Project.
 *
 */

#ifndef ZDATA_DIR_HPP
#define ZDATA_DIR_HPP

#include "zlog_util.hpp"
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <limits.h>
#include <mutex>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

// Resolves the per-user base directory for zo state (logs and temporary files).
// Normally `<home>/.zowex`. When fallback is enabled (server mode) and the home
// directory is missing, unwritable, or untrusted, a private directory created by
// make_temp_dir under `$TMPDIR` (default `/tmp`) is used for the rest of the process.
namespace zdata_dir
{
// Same contract as POSIX mkdtemp, which the z/OS runtime does not provide: replaces the
// trailing "XXXXXX" in `tmpl` with random characters and creates that directory with mode
// 0700. Returns `tmpl`, or nullptr with errno set (EINVAL for a bad template, EEXIST if every
// attempt collided). mkdir creates atomically and never reuses an existing entry, including a
// symlink, so a planted or colliding name only causes another attempt.
inline char *make_temp_dir(char *tmpl)
{
  static constexpr char CHARS[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  constexpr unsigned NUM_CHARS = sizeof(CHARS) - 1;
  constexpr unsigned REJECT_FROM = 256 - 256 % NUM_CHARS; // Keeps the character choice unbiased
  constexpr size_t SUFFIX_LEN = 6;
  constexpr int MAX_ATTEMPTS = NUM_CHARS * NUM_CHARS * NUM_CHARS; // glibc's TMP_MAX

  const size_t len = std::strlen(tmpl);
  if (len < SUFFIX_LEN || std::strcmp(tmpl + len - SUFFIX_LEN, "XXXXXX") != 0)
  {
    errno = EINVAL;
    return nullptr;
  }
  char *suffix = tmpl + len - SUFFIX_LEN;
  const int fd = open("/dev/urandom", O_RDONLY);
  if (fd < 0)
  {
    return nullptr;
  }
  for (int attempt = 0; attempt < MAX_ATTEMPTS; ++attempt)
  {
    for (size_t i = 0; i < SUFFIX_LEN;)
    {
      unsigned char byte;
      const ssize_t n = read(fd, &byte, 1);
      if (n < 0 && errno == EINTR)
        continue;
      if (n != 1)
      {
        const int err = n < 0 ? errno : EIO;
        close(fd);
        errno = err;
        return nullptr;
      }
      if (byte < REJECT_FROM)
        suffix[i++] = CHARS[byte % NUM_CHARS];
    }
    if (mkdir(tmpl, 0700) == 0)
    {
      close(fd);
      return tmpl;
    }
    if (errno != EEXIST)
    {
      const int err = errno;
      close(fd);
      errno = err;
      return nullptr;
    }
  }
  close(fd);
  errno = EEXIST;
  return nullptr;
}

namespace detail
{
struct State
{
  std::mutex mutex;
  bool fallback_enabled = false;
  std::string fallback_path;
  std::string fallback_reason;
};

inline State &state()
{
  static State instance;
  return instance;
}

// Validates `resolved` from the root down so another account cannot replace a
// directory in the chain. Ancestors may be root-owned. With `shared_ok`, the
// final directory may also be root-owned, and group/world-writable directories
// are accepted only if the sticky bit prevents others from renaming our entries.
inline bool is_trusted_chain(char *resolved, bool shared_ok)
{
  for (char *end = resolved + 1;; ++end)
  {
    if (*end != '/' && *end != '\0')
      continue;
    const char separator = *end;
    *end = '\0';
    struct stat info{};
    const bool exists = lstat(resolved, &info) == 0 && S_ISDIR(info.st_mode);
    *end = separator;
    const bool owner_ok = info.st_uid == geteuid() || (info.st_uid == 0 && (separator != '\0' || shared_ok));
    const bool shared_write = (info.st_mode & (S_IWGRP | S_IWOTH)) != 0;
    if (!exists || !owner_ok || (shared_write && !(shared_ok && (info.st_mode & S_ISVTX))))
      return false;
    if (separator == '\0')
      return true;
  }
}

inline constexpr const char ADMIN_HINT[] = ". Contact your system administrator to set up a home directory that you own and can write to";

// Returns `<home>/.zowex`, or an empty string with `reason` set if unusable.
inline std::string try_home_base(std::string &reason)
{
  const std::string home = zlog_util::get_home_dir();
  char resolved[PATH_MAX];
  if (home.empty() || realpath(home.c_str(), resolved) == nullptr)
  {
    reason = std::string("Cannot resolve the home directory") + ADMIN_HINT;
    return std::string();
  }
  if (!is_trusted_chain(resolved, false))
  {
    reason = std::string("Home directory must be user-owned with trusted, non-group/world-writable parent directories") + ADMIN_HINT;
    return std::string();
  }
  const std::string base = zlog_util::strip_trailing_slashes(resolved) + "/.zowex";
  if (access(resolved, W_OK) != 0 && access(base.c_str(), F_OK) != 0)
  {
    reason = std::string("Home directory is not writable") + ADMIN_HINT;
    return std::string();
  }
  return base;
}

inline std::string create_fallback_base()
{
  const char *tmp_env = std::getenv("TMPDIR");
  const std::string tmp = tmp_env && *tmp_env ? tmp_env : "/tmp";
  char resolved[PATH_MAX];
  if (realpath(tmp.c_str(), resolved) == nullptr || !is_trusted_chain(resolved, true))
  {
    throw std::runtime_error("Temporary directory is missing or untrusted: " + tmp);
  }
  std::string path = zlog_util::strip_trailing_slashes(resolved) + "/zowex_" + std::to_string(geteuid()) + "_XXXXXX";
  if (make_temp_dir(path.data()) == nullptr)
  {
    throw std::runtime_error("Failed to create fallback directory in " + tmp + ", errno: " + std::to_string(errno));
  }
  return path;
}
} // namespace detail

// Creates `path` with mode 0700 if missing, then verifies it is a user-owned,
// non-symlink directory with mode 0700. Throws on failure.
inline void ensure_private_dir(const std::string &path)
{
  if (mkdir(path.c_str(), 0700) != 0 && errno != EEXIST)
  {
    throw std::runtime_error("Failed to create directory: " + path + ", errno: " + std::to_string(errno));
  }
  struct stat info{};
  if (lstat(path.c_str(), &info) != 0 || !S_ISDIR(info.st_mode) || info.st_uid != geteuid() ||
      (info.st_mode & 07777) != 0700)
  {
    throw std::runtime_error("Directory must be user-owned, non-symlink, and mode 0700: " + path);
  }
}

// Allows falling back to a temporary directory when the home directory is unusable.
inline void enable_fallback()
{
  detail::State &s = detail::state();
  const std::lock_guard<std::mutex> lock(s.mutex);
  s.fallback_enabled = true;
}

// Returns the private base directory, creating it if needed. Throws if it is unusable.
inline std::string resolve()
{
  detail::State &s = detail::state();
  const std::lock_guard<std::mutex> lock(s.mutex);
  if (!s.fallback_path.empty())
  {
    // Re-check: a /tmp cleaner may have removed it and another user recreated the name
    ensure_private_dir(s.fallback_path);
    return s.fallback_path;
  }

  std::string reason;
  const std::string base = detail::try_home_base(reason);
  if (!base.empty())
  {
    try
    {
      ensure_private_dir(base);
      return base;
    }
    catch (const std::exception &e)
    {
      if (!s.fallback_enabled)
        throw;
      reason = e.what();
    }
  }
  if (!s.fallback_enabled)
  {
    throw std::runtime_error(reason);
  }
  const std::string path = detail::create_fallback_base();
  ensure_private_dir(path);
  s.fallback_path = path;
  s.fallback_reason = reason;
  return s.fallback_path;
}

// Fallback directory in use, or empty if the home directory is in use.
inline std::string fallback_path()
{
  detail::State &s = detail::state();
  const std::lock_guard<std::mutex> lock(s.mutex);
  return s.fallback_path;
}

inline std::string fallback_reason()
{
  detail::State &s = detail::state();
  const std::lock_guard<std::mutex> lock(s.mutex);
  return s.fallback_reason;
}

// Resolves the directory zo should write log files to. Honors `ZO_LOGS_DIR`
// if set, otherwise uses `<base>/logs`. If the base directory is unusable,
// keeps the legacy `<home>/.zowex/logs` (or `./logs`) location so the logger
// reports the failure. Returns an absolute path, or empty if resolution fails.
inline std::string logs_dir()
{
  const char *override_dir = std::getenv("ZO_LOGS_DIR");
  if (override_dir && *override_dir)
  {
    return zlog_util::to_absolute_path(zlog_util::strip_trailing_slashes(std::string(override_dir)));
  }

  try
  {
    return resolve() + "/logs";
  }
  catch (const std::exception &)
  {
  }

  const std::string home = zlog_util::get_home_dir();
  if (!home.empty())
  {
    return zlog_util::to_absolute_path(zlog_util::strip_trailing_slashes(home) + "/.zowex/logs");
  }
  return zlog_util::to_absolute_path("logs");
}
} // namespace zdata_dir

#endif // ZDATA_DIR_HPP
