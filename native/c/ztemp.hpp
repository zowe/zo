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

#ifndef ZTEMP_HPP
#define ZTEMP_HPP

#include "zdata_dir.hpp"
#include "zlogger.hpp"
#include <cerrno>
#include <cstdlib>
#include <memory>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

namespace ztemp
{
// Creates or validates `<base>/temp` as a private, user-owned directory (see zdata_dir).
// Throws on unsafe paths or filesystem failures. Callers own their files' cleanup.
inline std::string prepare_dir()
{
  const std::string path = zdata_dir::resolve() + "/temp";
  zdata_dir::ensure_private_dir(path);
  return path;
}
namespace detail
{
inline void remove_owned_file(const std::string &path, bool fifo)
{
  const std::string kind = fifo ? "FIFO" : "temporary file";
  struct stat info{};
  if (lstat(path.c_str(), &info) != 0)
  {
    const int saved_errno = errno;
    if (saved_errno == ENOENT)
      return;
    throw std::runtime_error("Failed to inspect existing " + kind + ": " + path + ", errno: " + std::to_string(saved_errno));
  }
  if ((fifo ? !S_ISFIFO(info.st_mode) : !S_ISREG(info.st_mode)) || info.st_uid != geteuid())
  {
    throw std::runtime_error("Security error: existing " + kind + " path is not a user-owned " + kind + ": " + path);
  }
  if (unlink(path.c_str()) != 0 && errno != ENOENT)
  {
    const int saved_errno = errno;
    const std::string prefix = saved_errno == EPERM ? "Security error: permission denied deleting existing "
                                                    : "Failed to delete existing ";
    throw std::runtime_error(prefix + kind + ": " + path + ", errno: " + std::to_string(saved_errno));
  }
}
} // namespace detail

inline void remove_fifo(const std::string &path)
{
  detail::remove_owned_file(path, true);
}

// Owns a newly created file or FIFO. Destruction logs cleanup failures without throwing.
class FileGuard
{
public:
  FileGuard() : m_path(prepare_dir() + "/file.XXXXXX")
  {
    const int fd = mkstemp(m_path.data());
    if (fd < 0)
    {
      throw std::runtime_error("Failed to create temporary file, errno: " + std::to_string(errno));
    }
    if (close(fd) != 0)
    {
      const int saved_errno = errno;
      unlink(m_path.c_str());
      throw std::runtime_error("Failed to close temporary file, errno: " + std::to_string(saved_errno));
    }
  }

  static std::shared_ptr<FileGuard> create_fifo(const std::string &path)
  {
    return std::shared_ptr<FileGuard>(new FileGuard(path));
  }

  ~FileGuard() noexcept
  {
    const int saved_errno = errno;
    try
    {
      detail::remove_owned_file(m_path, m_fifo);
    }
    catch (const std::exception &e)
    {
      try
      {
        LOG_ERROR("Failed to clean up temporary file: %s", e.what());
      }
      catch (...)
      {
        // Cleanup must remain non-throwing even if logging fails during unwinding.
      }
    }
    errno = saved_errno;
  }

  FileGuard(const FileGuard &) = delete;
  FileGuard &operator=(const FileGuard &) = delete;

  const std::string &path() const
  {
    return m_path;
  }

private:
  explicit FileGuard(const std::string &path) : m_path(path), m_fifo(true)
  {
    if (mkfifo(m_path.c_str(), 0600) != 0)
    {
      throw std::runtime_error("Failed to create FIFO pipe: " + m_path + ", errno: " + std::to_string(errno));
    }
  }

  std::string m_path;
  bool m_fifo = false;
};
} // namespace ztemp

#endif // ZTEMP_HPP
