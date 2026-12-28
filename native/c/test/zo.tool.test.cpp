#include "zo.tool.test.hpp"
#include "../zlog_util.hpp"
#include "test/ztest.hpp"
#include "test/zutils.hpp"
#include "ztest.hpp"
#include <dirent.h>
#include <fstream>
#include <sstream>

using namespace ztst;
namespace
{
void remove_dsect_fixture(const std::string &path)
{
  struct stat info{};
  if (lstat(path.c_str(), &info) != 0)
    return;
  if (!S_ISDIR(info.st_mode))
  {
    unlink(path.c_str());
    return;
  }
  DIR *dir = opendir(path.c_str());
  if (dir != nullptr)
  {
    while (const auto *entry = readdir(dir))
    {
      const std::string name = entry->d_name;
      if (name != "." && name != "..")
        remove_dsect_fixture(path + "/" + name);
    }
    closedir(dir);
  }
  rmdir(path.c_str());
}

class DsectOutputFixture
{
public:
  const std::string home = get_random_uss(zlog_util::get_home_dir());
  const std::string output_dir = home + "/.zowex/ccnedsct";

  DsectOutputFixture()
  {
    Expect(home.find('\'')).ToBe(std::string::npos);
    Expect(mkdir(home.c_str(), 0700)).ToBe(0);
    Expect(mkdir((home + "/.zowex").c_str(), 0700)).ToBe(0);
  }

  ~DsectOutputFixture()
  {
    remove_dsect_fixture(home);
  }

  int run(std::string &response, const std::string &options = "") const
  {
    // Use invalid data set names to skip conversion.
    return execute_command_with_output(
        "HOME='" + home + "' ZO_LOGS_DIR='" + home + "/logger' ZO_PLUGINS_DIR= " + zo_command +
            " tool ccnedsct --ad INVALID-DATASET --cd INVALID-DATASET " + options,
        response);
  }
};

void expect_private_dsect_path(const std::string &path, bool directory)
{
  struct stat info{};
  ExpectWithContext(lstat(path.c_str(), &info), path).ToBe(0);
  Expect(directory ? S_ISDIR(info.st_mode) : S_ISREG(info.st_mode)).ToBe(true);
  Expect(info.st_uid).ToBe(geteuid());
  Expect(info.st_mode & 07777).ToBe(0700);
}
} // namespace

void zo_tool_tests()
{
  describe("tool ccnedsct output security", []() -> void
  {
    it("keeps private, distinct output files across invocations", []() -> void
    {
      DsectOutputFixture fixture;
      std::string response;
      Expect(fixture.run(response)).Not().ToBe(0);
      std::string adata, chdr, sysprint, sysout;
      std::istringstream(response) >> adata >> chdr >> sysprint >> sysout;
      Expect(sysprint.find(fixture.output_dir + "/")).ToBe(size_t(0));
      Expect(sysout.find(fixture.output_dir + "/")).ToBe(size_t(0));
      expect_private_dsect_path(fixture.home + "/.zowex", true);
      expect_private_dsect_path(fixture.output_dir, true);
      expect_private_dsect_path(sysprint, false);
      expect_private_dsect_path(sysout, false);
      Expect(sysprint).Not().ToBe(sysout);
      std::ofstream(sysprint) << "keep previous listing";

      response.clear();
      Expect(fixture.run(response)).Not().ToBe(0);
      std::string next_sysprint, next_sysout;
      std::istringstream(response) >> adata >> chdr >> next_sysprint >> next_sysout;
      Expect(next_sysprint).Not().ToBe(sysprint);
      Expect(next_sysout).Not().ToBe(sysout);
      expect_private_dsect_path(next_sysprint, false);
      expect_private_dsect_path(next_sysout, false);
      std::string previous;
      std::ifstream previous_file(sysprint);
      std::getline(previous_file, previous);
      Expect(previous).ToBe("keep previous listing");
    });

    it("rejects symlinked private directories without writing through them", []() -> void
    {
      for (const char *suffix : {"/.zowex", "/.zowex/ccnedsct"})
      {
        DsectOutputFixture fixture;
        const std::string target = fixture.home + "/target";
        Expect(mkdir(target.c_str(), 0700)).ToBe(0);
        const std::string link = fixture.home + suffix;
        if (link == fixture.home + "/.zowex")
          Expect(rmdir(link.c_str())).ToBe(0);
        Expect(symlink(target.c_str(), link.c_str())).ToBe(0);
        std::string response;
        Expect(fixture.run(response)).Not().ToBe(0);
        // The target must remain empty.
        Expect(rmdir(target.c_str())).ToBe(0);
      }
    });

    it("rejects non-private directories without changing their permissions", []() -> void
    {
      DsectOutputFixture fixture;
      Expect(mkdir(fixture.output_dir.c_str(), 0700)).ToBe(0);
      Expect(chmod(fixture.output_dir.c_str(), 0770)).ToBe(0);
      std::string response;
      Expect(fixture.run(response)).Not().ToBe(0);
      struct stat info{};
      Expect(lstat(fixture.output_dir.c_str(), &info)).ToBe(0);
      Expect(info.st_mode & 07777).ToBe(0770);
      Expect(rmdir(fixture.output_dir.c_str())).ToBe(0);
    });

    it("secures omitted sysout when sysprint is explicitly overridden", []() -> void
    {
      DsectOutputFixture fixture;
      const std::string explicit_sysprint = fixture.home + "/listing.txt";
      std::string response;
      Expect(fixture.run(response, "--sysprint '" + explicit_sysprint + "'")).Not().ToBe(0);
      std::string adata, chdr, sysprint, sysout;
      std::istringstream(response) >> adata >> chdr >> sysprint >> sysout;
      Expect(sysprint).ToBe(explicit_sysprint);
      Expect(sysout.find(fixture.output_dir + "/")).ToBe(size_t(0));
      expect_private_dsect_path(sysout, false);
    });
  });

  describe("zo tool idcams", []() -> void
  {
    it("rejects control statement lines that are too long (space already prepended)", []() -> void
    {
      std::string response;
      std::string command = zo_command + " tool idcams --control-statements ' 0123456789012345678901234567890123456789012345678901234567890123456789012'";
      int rc = execute_command_with_output(command, response);
      ExpectWithContext(rc, response).ToBe(255);
      Expect(response).ToContain("contains greater than 72 characters");
    });

    it("rejects control statement lines that are too long (space not prepended)", []() -> void
    {
      std::string response;
      std::string command = zo_command + " tool idcams --control-statements '0123456789012345678901234567890123456789012345678901234567890123456789012'";
      int rc = execute_command_with_output(command, response);
      ExpectWithContext(rc, response).ToBe(255);
      Expect(response).ToContain("contains greater than 72 characters");
    });

    it("runs a listcat command successfully", []() -> void
    {
      std::string response;
      std::string command = zo_command + " tool idcams --control-statements 'LISTCAT ENTRIES(SYS1.PARMLIB)'";
      int rc = execute_command_with_output(command, response);
      ExpectWithContext(rc, response).ToBe(0);
      Expect(response).ToContain("IDCAMS PROCESSING COMPLETE");
    });

    it("fails with invalid commands", []() -> void
    {
      std::string response;
      std::string command = zo_command + " tool idcams --control-statements 'NOTREAL COMMAND'";
      int rc = execute_command_with_output(command, response);
      ExpectWithContext(rc, response).ToBe(255);
      Expect(response).ToContain("IDCAMS PROCESSING COMPLETE");
    });

    it("fails if empty control statements are provided", []() -> void
    {
      std::string response;
      std::string command = zo_command + " tool idcams --control-statements ''";
      int rc = execute_command_with_output(command, response);
      ExpectWithContext(rc, response).ToBe(255);
      Expect(response).ToContain("Error: No control statements provided.");
    });
  });
}