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

#include "backup.hpp"
#include "../parser.hpp"
#include "../zds.hpp"
#include "../zjb.hpp"
#include "../zjson.hpp"
#include "../ztemp.hpp"
#include "../zusf.hpp"
#include "../zut.hpp"
#include <algorithm>
#include <atomic>
#include <cerrno>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <limits.h>
#include <sstream>
#include <stdexcept>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

using namespace ast;
using namespace parser;

namespace backup
{
namespace
{
const char *const MANIFEST_NAME = "restorefile.json";
const char *const MANIFEST_VERSION = "1.0";
const char *const DSN_FILTER_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@#$.*%";
const long long DEFAULT_SPACE_CYL = 20;
// Usable bytes in one 3390 cylinder of RECFM=FB,LRECL=80,BLKSIZE=3120 (15 tracks * 16 blocks), rounded down
const long long XMIT_BYTES_PER_CYL = 700000;

struct JobOptions
{
  std::string job_card;
  std::string volume;
};

struct RenameRule
{
  bool is_dataset;
  std::string from;
  std::string to;
};

struct RestoreOptions
{
  bool replace;
  std::string catalog;
  std::vector<RenameRule> renames;
};

struct ResourceEntry
{
  bool is_dataset;
  std::string pattern;
  std::string from;
};

// Runs `script` with /bin/sh. The script reads its values from "$1".."$n", so no value needs shell quoting.
int run_script(const std::string &script, const std::vector<std::string> &values, std::string &output)
{
  std::vector<std::string> args = {"-c", script, "sh"};
  args.insert(args.end(), values.begin(), values.end());
  return zut_run_program("/bin/sh", args, output);
}

std::string to_upper(std::string value)
{
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c)
  { return std::toupper(c); });
  return value;
}

bool is_dsn_filter(const std::string &value)
{
  return !value.empty() && value.size() <= 44 && value[0] != '.' && value.back() != '.' &&
         value.find("..") == std::string::npos && value.find_first_not_of(DSN_FILTER_CHARS) == std::string::npos;
}

bool has_wildcard(const std::string &value)
{
  return value.find_first_of("*%") != std::string::npos;
}

// Looks in the catalog, because a VSAM cluster without records cannot be opened
bool is_cataloged(const std::string &dsn)
{
  ZDS zds{};
  std::vector<ZDSEntry> entries;
  zds_list_data_sets(&zds, dsn, entries);
  return std::any_of(entries.begin(), entries.end(), [&dsn](const ZDSEntry &entry)
  {
    // The catalog returns names with trailing blanks
    return entry.name.compare(0, entry.name.find(' '), dsn) == 0;
  });
}

bool is_volume(const std::string &value)
{
  return !value.empty() && value.size() <= 6 &&
         value.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789@#$") == std::string::npos;
}

// Accepts only plain names, because archive content selects files below the work directory.
bool is_plain_name(const std::string &value)
{
  return !value.empty() && value != "." && value != ".." && value.find('/') == std::string::npos;
}

bool path_exists(const std::string &path, struct stat *info = nullptr)
{
  struct stat local{};
  return stat(path.c_str(), info ? info : &local) == 0;
}

std::string absolute_path(const std::string &path)
{
  if (!path.empty() && path[0] == '/')
  {
    return path;
  }
  char cwd[PATH_MAX];
  if (getcwd(cwd, sizeof(cwd)) == nullptr)
  {
    throw std::runtime_error("could not get the current working directory");
  }
  return std::string(cwd) + "/" + path;
}

// A multi-value argument is a string vector. A single value can be a plain string.
std::vector<std::string> get_string_list(InvocationContext &context, const std::string &key)
{
  if (const auto *values = context.get_if<std::vector<std::string>>(key))
  {
    return *values;
  }
  const auto *text = context.get_if<std::string>(key);
  return text == nullptr || text->empty() ? std::vector<std::string>{} : std::vector<std::string>{*text};
}

// Owns a private work directory below ~/.zowex/temp.
class WorkDirectory
{
public:
  WorkDirectory()
  {
    // The parent directory is private, so a unique name is sufficient
    static std::atomic<unsigned int> sequence{0};
    m_path = ztemp::prepare_dir() + "/backup." + std::to_string(getpid()) + "." + std::to_string(time(nullptr)) + "." + std::to_string(++sequence);
    if (mkdir(m_path.c_str(), 0700) != 0)
    {
      throw std::runtime_error("could not create work directory '" + m_path + "', errno: " + std::to_string(errno));
    }
  }

  ~WorkDirectory()
  {
    ZUSF zusf{};
    zusf_delete_uss_item(&zusf, m_path, true);
  }

  WorkDirectory(const WorkDirectory &) = delete;
  WorkDirectory &operator=(const WorkDirectory &) = delete;

  const std::string &path() const
  {
    return m_path;
  }

private:
  std::string m_path;
};

// Names and deletes the work data sets of one operation.
class WorkDataSets
{
public:
  WorkDataSets()
  {
    std::string user;
    if (zut_get_current_user(user) != 0 || user.empty())
    {
      throw std::runtime_error("could not get the current user ID");
    }
    m_user = to_upper(user);
    char token[9];
    static std::atomic<unsigned int> sequence{0};
    const unsigned int seed = static_cast<unsigned int>(time(nullptr)) ^ (static_cast<unsigned int>(getpid()) << 12) ^ static_cast<unsigned int>(clock()) ^ (++sequence << 20);
    snprintf(token, sizeof(token), "B%07X", seed & 0x0fffffffu);
    m_prefix = m_user + ".ZOWEX." + token;
  }

  ~WorkDataSets()
  {
    for (const auto &dsn : m_names)
    {
      if (is_cataloged(dsn))
      {
        ZDS zds{};
        zds_delete_dsn(&zds, dsn);
      }
    }
  }

  WorkDataSets(const WorkDataSets &) = delete;
  WorkDataSets &operator=(const WorkDataSets &) = delete;

  // Returns a new data set name. The name must not be in use.
  std::string reserve(size_t index, const std::string &suffix)
  {
    const std::string dsn = m_prefix + ".R" + std::to_string(index) + "." + suffix;
    if (is_cataloged(dsn))
    {
      throw std::runtime_error("work data set '" + dsn + "' already exists; try again");
    }
    m_names.push_back(dsn);
    return dsn;
  }

  const std::string &user() const
  {
    return m_user;
  }

private:
  std::string m_user;
  std::string m_prefix;
  std::vector<std::string> m_names;
};

JobOptions get_job_options(InvocationContext &context, const WorkDataSets &work, char job_suffix)
{
  JobOptions options;
  options.volume = to_upper(context.get<std::string>("volume", ""));
  if (!options.volume.empty() && !is_volume(options.volume))
  {
    throw std::runtime_error("invalid volume serial '" + options.volume + "'");
  }

  options.job_card = context.get<std::string>("job-card", "");
  if (options.job_card.empty())
  {
    options.job_card = "//" + work.user().substr(0, 7) + job_suffix + " JOB ,'ZOWEX BACKUP',MSGLEVEL=(1,1)";
    return options;
  }

  // A client can send a multi-line JOB statement with literal "\n" separators.
  for (size_t pos = 0; (pos = options.job_card.find("\\n", pos)) != std::string::npos;)
  {
    options.job_card.replace(pos, 2, "\n");
  }
  while (!options.job_card.empty() && (options.job_card.back() == '\n' || options.job_card.back() == '\r'))
  {
    options.job_card.pop_back();
  }
  std::istringstream lines(options.job_card);
  std::string line;
  bool first = true;
  while (std::getline(lines, line))
  {
    if (line.size() > 71 || line.compare(0, 2, "//") != 0 || (first && line.find(" JOB") == std::string::npos))
    {
      throw std::runtime_error("the job card must be a JOB statement; each line must start with '//' and have 71 characters or fewer");
    }
    first = false;
  }
  return options;
}

std::string strip_trailing_slashes(std::string path)
{
  while (path.size() > 1 && path.back() == '/')
  {
    path.pop_back();
  }
  return path;
}

// Parses one "OLD=NEW" item. An old name that starts with '/' is a USS path. All other names are data set names.
RenameRule parse_rename(const std::string &item)
{
  const size_t pos = item.find('=');
  if (pos == std::string::npos || pos == 0 || pos + 1 == item.size())
  {
    throw std::runtime_error("invalid rename '" + item + "'; use the format OLD=NEW");
  }

  RenameRule rule;
  rule.from = item.substr(0, pos);
  rule.to = item.substr(pos + 1);
  rule.is_dataset = rule.from[0] != '/';
  if (rule.is_dataset)
  {
    rule.from = to_upper(rule.from);
    rule.to = to_upper(rule.to);
    if (!is_dsn_filter(rule.from) || !is_dsn_filter(rule.to))
    {
      throw std::runtime_error("invalid rename '" + item + "'; the two names must be valid data set names or data set filters");
    }
    return rule;
  }

  if (rule.to[0] != '/')
  {
    throw std::runtime_error("invalid rename '" + item + "'; the new name of a USS path must be an absolute path");
  }
  rule.from = strip_trailing_slashes(rule.from);
  rule.to = strip_trailing_slashes(rule.to);
  if (rule.from.size() < 2 || rule.to.size() < 2)
  {
    throw std::runtime_error("invalid rename '" + item + "'; the root directory is not a valid USS path for a rename");
  }
  return rule;
}

RestoreOptions get_restore_options(InvocationContext &context)
{
  RestoreOptions restore;
  restore.replace = context.get<bool>("replace", false);
  restore.catalog = to_upper(context.get<std::string>("catalog", ""));
  if (!restore.catalog.empty() && (!is_dsn_filter(restore.catalog) || has_wildcard(restore.catalog)))
  {
    throw std::runtime_error("invalid catalog name '" + restore.catalog + "'");
  }
  for (const auto &item : get_string_list(context, "rename"))
  {
    restore.renames.push_back(parse_rename(item));
  }
  return restore;
}

// Returns the path to which a USS resource is restored. The first rename that matches is used.
std::string get_uss_target(const std::string &path, const std::vector<RenameRule> &renames)
{
  for (const auto &rule : renames)
  {
    if (rule.is_dataset)
    {
      continue;
    }
    if (path == rule.from)
    {
      return rule.to;
    }
    if (path.compare(0, rule.from.size() + 1, rule.from + "/") == 0)
    {
      return rule.to + path.substr(rule.from.size());
    }
  }
  return path;
}

std::string volume_parameter(const JobOptions &options)
{
  return options.volume.empty() ? "" : "//             VOL=SER=" + options.volume + ",\n";
}

std::string build_backup_jcl(const JobOptions &options, const std::string &include, const std::string &dump_dsn, const std::string &xmit_dsn, const std::string &space)
{
  std::string jcl = options.job_card + "\n";
  jcl += "//DUMP     EXEC PGM=ADRDSSU,REGION=0M\n";
  jcl += "//SYSPRINT DD  SYSOUT=*\n";
  jcl += "//FILE     DD  DSN=" + dump_dsn + ",\n";
  jcl += "//             DISP=(NEW,CATLG,DELETE),UNIT=SYSALLDA,\n";
  jcl += volume_parameter(options);
  jcl += "//             SPACE=(CYL,(" + space + "),RLSE)\n";
  jcl += "//SYSIN    DD  *\n";
  jcl += "  DUMP OUTDDNAME(FILE) -\n";
  jcl += "    DATASET(INCLUDE( -\n";
  jcl += "      " + include + " -\n";
  jcl += "    ))\n";
  jcl += "/*\n";
  jcl += "//ALLOC    EXEC PGM=IEFBR14,COND=(0,LT)\n";
  jcl += "//XMIT     DD  DSN=" + xmit_dsn + ",\n";
  jcl += "//             DISP=(NEW,CATLG,DELETE),UNIT=SYSALLDA,\n";
  jcl += volume_parameter(options);
  jcl += "//             SPACE=(CYL,(" + space + "),RLSE),\n";
  jcl += "//             DCB=(DSORG=PS,RECFM=FB,LRECL=80,BLKSIZE=3120)\n";
  jcl += "//XMIT     EXEC PGM=IKJEFT01,COND=(0,LT)\n";
  jcl += "//SYSTSPRT DD  SYSOUT=*\n";
  jcl += "//SYSTSIN  DD  *\n";
  jcl += " XMIT ANYNODE.ANYUSER DS('" + dump_dsn + "') -\n";
  jcl += "    OUTDSN('" + xmit_dsn + "') SEQ\n";
  jcl += "/*\n";
  return jcl;
}

std::string build_restore_jcl(const JobOptions &options, const std::string &include, const std::string &xmit_dsn, const std::string &recv_dsn, const RestoreOptions &restore)
{
  std::string jcl = options.job_card + "\n";
  jcl += "//RECEIVE  EXEC PGM=IKJEFT01\n";
  jcl += "//SYSTSPRT DD  SYSOUT=*\n";
  jcl += "//SYSTSIN  DD  *\n";
  jcl += "RECEIVE INDATASET('" + xmit_dsn + "')\n";
  jcl += "DATASET('" + recv_dsn + "') RESTORE\n";
  jcl += "/*\n";
  jcl += "//RESTORE  EXEC PGM=ADRDSSU,REGION=0M,COND=(0,LT)\n";
  jcl += "//SYSPRINT DD  SYSOUT=*\n";
  jcl += "//INPUT    DD  DISP=SHR,DSN=" + recv_dsn + "\n";
  if (!options.volume.empty())
  {
    jcl += "//OUTVOL1  DD  UNIT=SYSALLDA,DISP=SHR,VOL=SER=" + options.volume + "\n";
  }
  jcl += "//SYSIN    DD  *\n";
  jcl += "  RESTORE INDDNAME(INPUT) -\n";
  jcl += "    DATASET(INCLUDE( -\n";
  jcl += "      " + include + " -\n";
  jcl += "    )) -\n";
  if (!options.volume.empty())
  {
    jcl += "    OUTDDNAME(OUTVOL1) -\n";
    jcl += "    NULLSTORCLAS -\n";
  }
  // Each name is on its own line, because two names of 44 characters do not fit in columns 1-71
  std::string pairs;
  for (const auto &rule : restore.renames)
  {
    if (rule.is_dataset)
    {
      pairs += pairs.empty() ? "" : ", -\n";
      pairs += "      (" + rule.from + ", -\n";
      pairs += "       " + rule.to + ")";
    }
  }
  if (!pairs.empty())
  {
    jcl += "    RENAMEUNCONDITIONAL( -\n";
    jcl += pairs + " -\n";
    jcl += "    ) -\n";
  }
  if (restore.replace)
  {
    jcl += "    REPLACEUNCONDITIONAL -\n";
  }
  jcl += restore.catalog.empty() ? "    CATALOG\n" : "    RECATALOG(" + restore.catalog + ")\n";
  jcl += "/*\n";
  return jcl;
}

// Returns the DFSMSdss and TSO messages of the job that report a warning or an error.
std::string get_job_messages(ZJB &zjb, const std::string &jobid)
{
  std::string messages;
  std::vector<ZJobDD> dds;
  if (zjb_list_dds(&zjb, jobid, dds) != 0)
  {
    return messages;
  }
  for (const auto &dd : dds)
  {
    std::string content;
    if ((dd.ddn != "SYSPRINT" && dd.ddn != "SYSTSPRT") || zjb_read_job_content_by_key(&zjb, jobid, dd.key, content) != 0)
    {
      continue;
    }
    std::istringstream lines(content);
    std::string line;
    while (std::getline(lines, line))
    {
      // Column 1 is the carriage control character. A DFSMSdss message ID is ADRnnnt, where t is the severity.
      const bool is_adr = line.compare(0, 4, " ADR") == 0 || line.compare(0, 4, "0ADR") == 0;
      const bool is_adr_problem = is_adr && line.size() > 7 && (line[7] == 'E' || line[7] == 'W');
      const size_t inmr = line.find("INMR");
      const bool is_tso_problem = dd.ddn == "SYSTSPRT" && (line.find("IKJ") != std::string::npos || (inmr != std::string::npos && line.size() > inmr + 7 && line[inmr + 7] == 'E'));
      if (is_adr_problem || is_tso_problem)
      {
        zut_rtrim(line);
        messages += "  " + line.substr(1) + "\n";
      }
    }
  }
  return messages;
}

// Submits the JCL and waits for the job to end. Returns false if the highest return code is more than max_rc.
bool run_job(InvocationContext &context, const std::string &jcl, int max_rc)
{
  ZJB zjb{};
  std::string jobid;
  if (zjb_submit(&zjb, jcl, jobid) != 0)
  {
    context.error_stream() << "Error: could not submit the job" << std::endl;
    context.error_stream() << "  Details: " << zjb.diag.e_msg << std::endl;
    return false;
  }
  context.output_stream() << "  Submitted job " << jobid << std::endl;

  ZJob job{};
  do
  {
    sleep(1);
    // The job can run longer than the request timeout of the server
    context.update_heartbeat();
    if (zjb_view(&zjb, jobid, job) != 0)
    {
      context.error_stream() << "Error: could not get the status of job " << jobid << std::endl;
      context.error_stream() << "  Details: " << zjb.diag.e_msg << std::endl;
      return false;
    }
  } while (job.status != "OUTPUT");

  int rc = -1;
  if (job.retcode.compare(0, 3, "CC ") == 0)
  {
    rc = atoi(job.retcode.c_str() + 3);
  }
  const std::string messages = rc == 0 ? "" : get_job_messages(zjb, jobid);
  // ADR415W: DFSMSdss did not process a data set. The return code is 4, but the operation did nothing.
  if (rc < 0 || rc > max_rc || messages.find("ADR415W") != std::string::npos)
  {
    context.error_stream() << "Error: job " << jobid << " ended with '" << job.retcode << "'" << std::endl;
    if (messages.empty())
    {
      context.error_stream() << "  See the job output for details. Use the job card and volume options if the job needs site-specific values." << std::endl;
    }
    else
    {
      context.error_stream() << messages;
    }
    if (messages.find("NOT PROCESSED, 18") != std::string::npos)
    {
      context.error_stream() << "  The data set already exists. Use the replace option to replace it." << std::endl;
    }
    return false;
  }
  context.output_stream() << "  Job " << jobid << " ended with '" << job.retcode << "'" << std::endl;
  if (!messages.empty())
  {
    context.output_stream() << messages;
  }
  return true;
}

std::string get_space(InvocationContext &context)
{
  const long long primary = context.get<long long>("primary-space", DEFAULT_SPACE_CYL);
  const long long secondary = context.get<long long>("secondary-space", DEFAULT_SPACE_CYL);
  if (primary < 1 || primary > 65535 || secondary < 0 || secondary > 65535)
  {
    throw std::runtime_error("the primary space must be 1-65535 cylinders and the secondary space must be 0-65535 cylinders");
  }
  return std::to_string(primary) + "," + std::to_string(secondary);
}

bool backup_dataset(InvocationContext &context, const JobOptions &options, WorkDataSets &work, size_t index, const ResourceEntry &entry, const std::string &target)
{
  const std::string dump_dsn = work.reserve(index, "DUMP");
  const std::string xmit_dsn = work.reserve(index, "XMIT");
  if (!run_job(context, build_backup_jcl(options, entry.pattern, dump_dsn, xmit_dsn, get_space(context)), 0))
  {
    return false;
  }
  context.update_heartbeat();
  std::string output;
  if (zut_run_program("cp", {"-B", "//'" + xmit_dsn + "'", target}, output) != 0)
  {
    context.error_stream() << "Error: could not copy data set '" << xmit_dsn << "' to the archive" << std::endl;
    context.error_stream() << "  Details: " << output << std::endl;
    return false;
  }
  return true;
}

bool backup_uss(InvocationContext &context, const ResourceEntry &entry, const std::string &target)
{
  std::string output;
  if (zut_run_program("cp", {"-pR", entry.pattern, target}, output) != 0)
  {
    context.error_stream() << "Error: could not copy '" << entry.pattern << "' to the archive" << std::endl;
    context.error_stream() << "  Details: " << output << std::endl;
    return false;
  }
  return true;
}

// Finds the type of each resource. A resource that exists as a USS path is a USS resource.
bool classify_resource(InvocationContext &context, const std::string &resource, size_t index, ResourceEntry &entry)
{
  char resolved[PATH_MAX];
  if (realpath(resource.c_str(), resolved) != nullptr && path_exists(resolved))
  {
    entry.is_dataset = false;
    // Keep the path as the user gave it, so that the archive does not depend on system-specific symbolic links
    entry.pattern = absolute_path(resource);
    while (entry.pattern.size() > 1 && entry.pattern.back() == '/')
    {
      entry.pattern.pop_back();
    }
    entry.from = "U" + std::to_string(index);
    return true;
  }

  const std::string dsn = to_upper(resource);
  if (is_dsn_filter(dsn) && (has_wildcard(dsn) || is_cataloged(dsn)))
  {
    entry.is_dataset = true;
    entry.pattern = dsn;
    entry.from = "D" + std::to_string(index);
    return true;
  }

  context.error_stream() << "Error: '" << resource << "' is not a USS path or a data set that exists, and is not a valid data set filter" << std::endl;
  return false;
}

bool write_manifest(InvocationContext &context, const std::string &path, const std::vector<ResourceEntry> &entries)
{
  zjson::Value operations = zjson::Value::create_array();
  for (const auto &entry : entries)
  {
    zjson::Value operation = zjson::Value::create_object();
    operation.add_to_object("type", zjson::Value("resource"));
    operation.add_to_object("resource_type", zjson::Value(entry.is_dataset ? "dataset" : "uss"));
    operation.add_to_object("pattern", zjson::Value(entry.pattern));
    operation.add_to_object("from", zjson::Value(entry.from));
    operations.add_to_array(operation);
  }
  zjson::Value root = zjson::Value::create_object();
  root.add_to_object("version", zjson::Value(MANIFEST_VERSION));
  root.add_to_object("operations", operations);

  const auto json = zjson::value_to_json_string(root);
  std::ofstream file(path.c_str());
  file << json;
  file.close();
  if (!file)
  {
    context.error_stream() << "Error: could not write the archive manifest" << std::endl;
    return false;
  }
  return true;
}

// Reads the manifest. Rejects all content that is not a plain resource operation, because the archive is not trusted.
bool read_manifest(InvocationContext &context, const std::string &path, std::vector<ResourceEntry> &entries)
{
  std::ifstream file(path.c_str());
  std::stringstream buffer;
  buffer << file.rdbuf();
  const auto parsed = zjson::from_str(buffer.str());
  if (!file.is_open() || !parsed.has_value() || !parsed.value().is_object() || !parsed.value()["operations"].is_array())
  {
    context.error_stream() << "Error: the archive does not contain a valid '" << MANIFEST_NAME << "'" << std::endl;
    return false;
  }

  for (const auto &operation : parsed.value()["operations"].as_array())
  {
    if (!operation.is_object() || !operation["type"].is_string() || operation["type"].as_string() != "resource" ||
        !operation["resource_type"].is_string() || !operation["pattern"].is_string() || !operation["from"].is_string())
    {
      context.error_stream() << "Error: the archive contains an operation that is not supported. Only resource operations are supported." << std::endl;
      return false;
    }
    ResourceEntry entry;
    const std::string type = operation["resource_type"].as_string();
    entry.is_dataset = type == "dataset";
    entry.pattern = operation["pattern"].as_string();
    entry.from = operation["from"].as_string();
    const bool valid_pattern = entry.is_dataset ? is_dsn_filter(entry.pattern) : (entry.pattern.size() > 1 && entry.pattern[0] == '/');
    if ((!entry.is_dataset && type != "uss") || !valid_pattern || !is_plain_name(entry.from))
    {
      context.error_stream() << "Error: the archive contains a resource entry that is not valid: '" << entry.pattern << "'" << std::endl;
      return false;
    }
    entries.push_back(entry);
  }
  return true;
}

// Rejects archive members that pax would write outside the work directory.
bool check_archive_members(InvocationContext &context, const std::string &archive)
{
  std::string output;
  if (zut_run_program("pax", {"-f", archive}, output) != 0)
  {
    context.error_stream() << "Error: could not read archive '" << archive << "'" << std::endl;
    context.error_stream() << "  Details: " << output << std::endl;
    return false;
  }
  std::istringstream lines(output);
  std::string name;
  while (std::getline(lines, name))
  {
    const std::string padded = "/" + name + "/";
    if (name.empty() || name[0] == '/' || padded.find("/../") != std::string::npos)
    {
      context.error_stream() << "Error: the archive contains a member with a path that is not safe: '" << name << "'" << std::endl;
      return false;
    }
  }
  return true;
}

bool restore_dataset(InvocationContext &context, const JobOptions &options, const RestoreOptions &restore, WorkDataSets &work, size_t index, const ResourceEntry &entry, const std::string &source)
{
  struct stat info{};
  if (!path_exists(source, &info) || !S_ISREG(info.st_mode))
  {
    context.error_stream() << "Error: the archive does not contain the data for '" << entry.pattern << "'" << std::endl;
    return false;
  }

  const std::string xmit_dsn = work.reserve(index, "XMIT");
  const std::string recv_dsn = work.reserve(index, "RECV");

  DS_ATTRIBUTES attributes{};
  attributes.dsorg = "PS";
  attributes.recfm = "FB";
  attributes.lrecl = 80;
  attributes.blksize = 3120;
  attributes.alcunit = "CYL";
  attributes.primary = static_cast<int>(info.st_size / XMIT_BYTES_PER_CYL) + 1;
  attributes.secondary = std::max(1, attributes.primary / 2);
  attributes.vol = options.volume;

  ZDS zds{};
  std::string output;
  if (zds_create_dsn(&zds, xmit_dsn, attributes, output) != 0)
  {
    context.error_stream() << "Error: could not create work data set '" << xmit_dsn << "'" << std::endl;
    context.error_stream() << "  Details: " << zds.diag.e_msg << '\n'
                           << output << std::endl;
    return false;
  }
  if (zut_run_program("cp", {"-B", source, "//'" + xmit_dsn + "'"}, output) != 0)
  {
    context.error_stream() << "Error: could not copy the archive data to data set '" << xmit_dsn << "'" << std::endl;
    context.error_stream() << "  Details: " << output << std::endl;
    return false;
  }
  context.update_heartbeat();

  // DFSMSdss ends with return code 4 for some successful restores, for example ADR730W for a VSAM cluster
  return run_job(context, build_restore_jcl(options, entry.pattern, xmit_dsn, recv_dsn, restore), 4);
}

bool restore_uss(InvocationContext &context, const ResourceEntry &entry, const std::string &source, const std::string &target, bool replace)
{
  struct stat source_info{};
  if (!path_exists(source, &source_info))
  {
    context.error_stream() << "Error: the archive does not contain the data for '" << entry.pattern << "'" << std::endl;
    return false;
  }
  if (path_exists(target) && !replace)
  {
    context.error_stream() << "Error: '" << target << "' already exists. Use the replace option to overwrite it." << std::endl;
    return false;
  }

  // "cp -R dir target" copies into an existing target, so copy the content of a directory instead
  const bool is_dir = S_ISDIR(source_info.st_mode);
  const std::string script = is_dir ? "mkdir -p \"$2\" && cp -pR \"$1\"/. \"$2\"" : "mkdir -p \"$(dirname \"$2\")\" && cp -p \"$1\" \"$2\"";
  std::string output;
  if (run_script(script, {source, target}, output) != 0)
  {
    context.error_stream() << "Error: could not restore '" << target << "'" << std::endl;
    context.error_stream() << "  Details: " << output << std::endl;
    return false;
  }
  return true;
}

int backup_create(InvocationContext &context)
{
  const std::vector<std::string> resources = get_string_list(context, "resources");
  const std::string file = context.get<std::string>("file", "");
  if (resources.empty() || file.empty())
  {
    context.error_stream() << "Error: specify one or more resources and an archive file" << std::endl;
    return RTNCD_FAILURE;
  }
  const std::string archive = absolute_path(file);

  std::vector<ResourceEntry> entries(resources.size());
  for (size_t i = 0; i < resources.size(); i++)
  {
    if (!classify_resource(context, resources[i], i, entries[i]))
    {
      return RTNCD_FAILURE;
    }
  }

  WorkDirectory work_dir;
  WorkDataSets work_dsns;
  const JobOptions options = get_job_options(context, work_dsns, 'B');

  for (size_t i = 0; i < entries.size(); i++)
  {
    const auto &entry = entries[i];
    context.output_stream() << "Backing up " << (entry.is_dataset ? "data set " : "USS path ") << entry.pattern << std::endl;
    const std::string target = work_dir.path() + "/" + entry.from;
    const bool ok = entry.is_dataset ? backup_dataset(context, options, work_dsns, i, entry, target) : backup_uss(context, entry, target);
    if (!ok)
    {
      return RTNCD_FAILURE;
    }
    context.update_heartbeat();
  }

  if (!write_manifest(context, work_dir.path() + "/" + MANIFEST_NAME, entries))
  {
    return RTNCD_FAILURE;
  }

  std::string output;
  if (run_script("umask 077 && cd \"$1\" && pax -w -o saveext -f \"$2\" .", {work_dir.path(), archive}, output) != 0)
  {
    context.error_stream() << "Error: could not create archive '" << archive << "'" << std::endl;
    context.error_stream() << "  Details: " << output << std::endl;
    return RTNCD_FAILURE;
  }
  context.output_stream() << "Backup of " << entries.size() << " resource(s) created in " << archive << std::endl;

  const auto result = obj();
  result->set("file", str(archive));
  result->set("resourceCount", i64(static_cast<long long>(entries.size())));
  context.set_object(result);
  return RTNCD_SUCCESS;
}

int backup_restore(InvocationContext &context)
{
  const std::string file = context.get<std::string>("file", "");
  if (file.empty())
  {
    context.error_stream() << "Error: specify an archive file" << std::endl;
    return RTNCD_FAILURE;
  }
  // Reject options that are not valid before the restore of the first resource
  const RestoreOptions restore = get_restore_options(context);
  const std::string archive = absolute_path(file);
  if (!check_archive_members(context, archive))
  {
    return RTNCD_FAILURE;
  }

  WorkDirectory work_dir;
  std::string output;
  if (run_script("cd \"$1\" && pax -r -f \"$2\"", {work_dir.path(), archive}, output) != 0)
  {
    context.error_stream() << "Error: could not extract archive '" << archive << "'" << std::endl;
    context.error_stream() << "  Details: " << output << std::endl;
    return RTNCD_FAILURE;
  }
  context.update_heartbeat();

  std::vector<ResourceEntry> entries;
  if (!read_manifest(context, work_dir.path() + "/" + MANIFEST_NAME, entries))
  {
    return RTNCD_FAILURE;
  }

  WorkDataSets work_dsns;
  const JobOptions options = get_job_options(context, work_dsns, 'R');

  for (size_t i = 0; i < entries.size(); i++)
  {
    const auto &entry = entries[i];
    const std::string target = entry.is_dataset ? entry.pattern : get_uss_target(entry.pattern, restore.renames);
    context.output_stream() << "Restoring " << (entry.is_dataset ? "data set " : "USS path ") << entry.pattern;
    if (target != entry.pattern)
    {
      context.output_stream() << " to " << target;
    }
    context.output_stream() << std::endl;
    // Archives from the sysprog plug-in keep data sets in "ds/" and USS resources in "uss/"
    const std::string subdir = entry.is_dataset ? "/ds/" : "/uss/";
    std::string source = work_dir.path() + "/" + entry.from;
    if (!path_exists(source) && path_exists(work_dir.path() + subdir + entry.from))
    {
      source = work_dir.path() + subdir + entry.from;
    }
    const bool ok = entry.is_dataset ? restore_dataset(context, options, restore, work_dsns, i, entry, source) : restore_uss(context, entry, source, target, restore.replace);
    if (!ok)
    {
      return RTNCD_FAILURE;
    }
    context.update_heartbeat();
  }
  context.output_stream() << "Restore of " << entries.size() << " resource(s) completed" << std::endl;

  const auto result = obj();
  result->set("resourceCount", i64(static_cast<long long>(entries.size())));
  context.set_object(result);
  return RTNCD_SUCCESS;
}

int run_handler(InvocationContext &context, int (*handler)(InvocationContext &))
{
  try
  {
    return handler(context);
  }
  catch (const std::exception &e)
  {
    context.error_stream() << "Error: " << e.what() << std::endl;
    return RTNCD_FAILURE;
  }
}
} // namespace

int handle_backup_create(InvocationContext &context)
{
  return run_handler(context, backup_create);
}

int handle_backup_restore(InvocationContext &context)
{
  return run_handler(context, backup_restore);
}

void register_commands(parser::Command &root_command)
{
  auto backup_group = command_ptr(new Command("backup", "backup and restore of data sets and USS resources"));

  const auto add_job_args = [](const command_ptr &cmd)
  {
    cmd->add_keyword_arg("volume", make_aliases("--volume", "--vol"), "volume serial for the work data sets and for restored data sets. Default: the system selects the volume", ArgType_Single, false, ArgValue(), true);
    cmd->add_keyword_arg("job-card", make_aliases("--job-card", "--jc"), "JOB statement for the DFSMSdss job. Separate lines with '\\n'. Default: a JOB statement without accounting information", ArgType_Single, false);
  };

  auto create_cmd = command_ptr(new Command("create", "back up data sets (VSAM included) and USS files or directories into a pax archive"));
  create_cmd->add_positional_arg("resources", "data set names, DFSMSdss data set filters, or USS paths", ArgType_Multiple, true, ArgValue(), true);
  create_cmd->add_keyword_arg("file", make_aliases("--file", "-f"), "USS path of the archive to create", ArgType_Single, true);
  add_job_args(create_cmd);
  create_cmd->add_keyword_arg("primary-space", make_aliases("--primary-space", "--ps"), "primary space, in cylinders, of the work data sets for each data set resource", ArgType_Single, false, ArgValue(DEFAULT_SPACE_CYL));
  create_cmd->add_keyword_arg("secondary-space", make_aliases("--secondary-space", "--ss"), "secondary space, in cylinders, of the work data sets for each data set resource", ArgType_Single, false, ArgValue(DEFAULT_SPACE_CYL));
  create_cmd->set_handler(handle_backup_create);
  create_cmd->add_example("Back up a VSAM cluster and a directory", "zo backup create MY.VSAM.CLUSTER /u/me/project --file /u/me/backup.pax");
  create_cmd->add_example("Back up all data sets that match a filter", "zo backup create \"MY.APP.**\" --file /u/me/app.pax --volume WRK001");
  backup_group->add_command(create_cmd);

  auto restore_cmd = command_ptr(new Command("restore", "restore the resources in an archive from 'backup create' to their original names or to new names"));
  restore_cmd->add_keyword_arg("file", make_aliases("--file", "-f"), "USS path of the archive", ArgType_Single, true);
  add_job_args(restore_cmd);
  restore_cmd->add_keyword_arg("replace", make_aliases("--replace", "-r"), "replace resources that exist", ArgType_Flag, false, ArgValue(false));
  restore_cmd->add_keyword_arg("catalog", make_aliases("--catalog", "--cat"), "catalog for the restored data sets. Default: the system uses the standard order of search", ArgType_Single, false, ArgValue(), true);
  restore_cmd->add_keyword_arg("rename", make_aliases("--rename", "--rn"), "new names for restored resources, in the format OLD=NEW. A data set name can be a DFSMSdss filter. A USS path also applies to the paths below it", ArgType_Multiple, false, ArgValue(), true);
  restore_cmd->set_handler(handle_backup_restore);
  restore_cmd->add_example("Restore an archive and replace the resources that exist", "zo backup restore --file /u/me/backup.pax --replace");
  restore_cmd->add_example("Restore a data set and a directory to new names", "zo backup restore --file /u/me/backup.pax --rename MY.VSAM.CLUSTER=MY.VSAM.COPY /u/me/project=/u/me/project.copy");
  backup_group->add_command(restore_cmd);

  root_command.add_command(backup_group);
}
} // namespace backup
