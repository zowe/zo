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

#include "ztest.hpp"
#include "zutils.hpp"
#include "zo.server.test.hpp"
#include "zo.backup.test.hpp"

using namespace ztst;

static const std::string backup_test_dir = "/tmp/zowex_backup_" + get_random_string(10);

// Creates an archive that has only a manifest with the given operations
static std::string create_manifest_archive(const std::string &operations)
{
  const std::string dir = get_random_uss(backup_test_dir) + "_manifest";
  const std::string archive = dir + ".pax";
  std::string response;
  execute_command_with_output("mkdir " + dir + " && echo '{\"version\":\"1.0\",\"operations\":[" + operations + "]}' > " + dir + "/restorefile.json && cd " + dir + " && pax -w -f " + archive + " .", response);
  return archive;
}

void zo_backup_tests()
{
  ServerHandle server;
  describe("backup command tests", [&]() -> void
  {
    beforeAll([&]() -> void
    {
      std::string response;
      execute_command_with_output("mkdir -p " + backup_test_dir, response);
    });

    afterAll([&]() -> void
    {
      std::string response;
      execute_command_with_output("rm -rf " + backup_test_dir, response);
    });

    it("should display help", []() -> void
    {
      std::string response;
      int rc = execute_command_with_output(zo_command + " backup", response);
      ExpectWithContext(rc, response).ToBe(0);
      Expect(response).ToContain("create");
      Expect(response).ToContain("restore");
    });

    it("should reject a resource that does not exist", []() -> void
    {
      std::string response;
      int rc = execute_command_with_output(zo_command + " backup create /no/such/path --file " + backup_test_dir + "/none.pax", response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("is not a USS path or a data set that exists");
    });

    it("should reject a job card that is not a JOB statement", []() -> void
    {
      std::string response;
      int rc = execute_command_with_output(zo_command + " backup create " + backup_test_dir + " --file " + backup_test_dir + "/none.pax --job-card 'EXEC PGM=X'", response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("the job card must be a JOB statement");
    });

    it("should back up and restore a USS file and a directory", []() -> void
    {
      const std::string file = get_random_uss(backup_test_dir);
      const std::string dir = get_random_uss(backup_test_dir) + "_dir";
      const std::string archive = get_random_uss(backup_test_dir) + ".pax";
      std::string response;
      execute_command_with_output("echo 'file data' > " + file + " && mkdir " + dir + " && echo 'nested data' > " + dir + "/nested.txt", response);

      int rc = execute_command_with_output(zo_command + " backup create " + file + " " + dir + " --file " + archive, response);
      ExpectWithContext(rc, response).ToBe(0);
      Expect(response).ToContain("Backup of 2 resource(s) created");

      rc = execute_command_with_output(zo_command + " backup restore --file " + archive, response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("already exists");

      execute_command_with_output("rm -rf " + file + " " + dir, response);
      rc = execute_command_with_output(zo_command + " backup restore --file " + archive, response);
      ExpectWithContext(rc, response).ToBe(0);
      Expect(response).ToContain("Restore of 2 resource(s) completed");

      execute_command_with_output("cat " + file + " " + dir + "/nested.txt", response);
      Expect(response).ToContain("file data");
      Expect(response).ToContain("nested data");

      execute_command_with_output("echo 'changed' > " + file, response);
      rc = execute_command_with_output(zo_command + " backup restore --file " + archive + " --replace", response);
      ExpectWithContext(rc, response).ToBe(0);
      execute_command_with_output("cat " + file, response);
      Expect(response).ToContain("file data");
    });

    it("should restore a USS file and a directory to new names", []() -> void
    {
      const std::string file = get_random_uss(backup_test_dir);
      const std::string dir = get_random_uss(backup_test_dir) + "_dir";
      const std::string archive = get_random_uss(backup_test_dir) + ".pax";
      std::string response;
      execute_command_with_output("echo 'file data' > " + file + " && mkdir " + dir + " && echo 'nested data' > " + dir + "/nested.txt", response);

      int rc = execute_command_with_output(zo_command + " backup create " + file + " " + dir + "/nested.txt --file " + archive, response);
      ExpectWithContext(rc, response).ToBe(0);

      // The rename of the directory also applies to the file below it. The first rename that matches is used.
      const std::string renames = file + "=" + file + "_new " + dir + "/=" + dir + "_new/ " + dir + "/nested.txt=" + dir + "_unused";
      rc = execute_command_with_output(zo_command + " backup restore --file " + archive + " --rename " + renames, response);
      ExpectWithContext(rc, response).ToBe(0);
      Expect(response).ToContain("Restoring USS path " + file + " to " + file + "_new");
      Expect(response).ToContain("Restoring USS path " + dir + "/nested.txt to " + dir + "_new/nested.txt");
      Expect(response).ToContain("Restore of 2 resource(s) completed");

      execute_command_with_output("cat " + file + "_new " + dir + "_new/nested.txt", response);
      Expect(response).ToContain("file data");
      Expect(response).ToContain("nested data");
      rc = execute_command_with_output("ls " + dir + "_unused", response);
      Expect(rc).Not().ToBe(0);

      // The new names exist now
      rc = execute_command_with_output(zo_command + " backup restore --file " + archive + " --rename " + renames, response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain(file + "_new' already exists");
    });

    it("should reject a rename that is not valid", []() -> void
    {
      const std::string archive = create_manifest_archive("");
      const std::string command = zo_command + " backup restore --file " + archive + " --rename ";
      std::string response;

      int rc = execute_command_with_output(command + "A.B", response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("invalid rename 'A.B'; use the format OLD=NEW");

      rc = execute_command_with_output(command + "A.B=", response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("use the format OLD=NEW");

      rc = execute_command_with_output(command + "A.B=C..D", response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("must be valid data set names or data set filters");

      rc = execute_command_with_output(command + "/u/a=relative/path", response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("must be an absolute path");

      rc = execute_command_with_output(command + "/u/a=/", response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("the root directory is not a valid USS path for a rename");

      rc = execute_command_with_output(command + "a.b=c.d /u/a=/u/b", response);
      ExpectWithContext(rc, response).ToBe(0);
    });

    it("should reject a catalog name that is not valid", []() -> void
    {
      const std::string archive = create_manifest_archive("");
      std::string response;
      int rc = execute_command_with_output(zo_command + " backup restore --file " + archive + " --catalog 'UCAT.*'", response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("invalid catalog name 'UCAT.*'");

      rc = execute_command_with_output(zo_command + " backup restore --file " + archive + " --catalog ucat.test", response);
      ExpectWithContext(rc, response).ToBe(0);
    });

    it("should back up and restore a VSAM cluster", []() -> void
    {
      TestVsamGuard cluster("INDEXED");
      const std::string archive = get_random_uss(backup_test_dir) + ".pax";
      std::string response;

      int rc = execute_command_with_output(zo_command + " backup create '" + cluster.name() + "' --file " + archive, response);
      ExpectWithContext(rc, response).ToBe(0);

      rc = execute_command_with_output(zo_command + " backup restore --file " + archive, response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("Use the replace option");

      rc = execute_command_with_output(zo_command + " ds delete-vsam '" + cluster.name() + "'", response);
      ExpectWithContext(rc, response).ToBe(0);

      rc = execute_command_with_output(zo_command + " backup restore --file " + archive, response);
      ExpectWithContext(rc, response).ToBe(0);
      Expect(response).ToContain("Restore of 1 resource(s) completed");

      rc = execute_command_with_output(zo_command + " ds list '" + cluster.name() + "' --exact-match", response);
      ExpectWithContext(rc, response).ToBe(0);
      Expect(response).ToContain(cluster.name());

      // Restore the cluster to a new name. A rename that does not match has no effect.
      const std::string copy = get_random_ds(3);
      rc = execute_command_with_output(zo_command + " backup restore --file " + archive + " --rename NO.MATCH=NO.MATCH.NEW '" + cluster.name() + "=" + copy + "'", response);
      ExpectWithContext(rc, response).ToBe(0);
      rc = execute_command_with_output(zo_command + " ds list '" + copy + "' --exact-match", response);
      ExpectWithContext(rc, response).ToBe(0);
      Expect(response).ToContain(copy);
      execute_command_with_output(zo_command + " ds delete-vsam '" + copy + "'", response);

      // The work data sets of the two jobs must not remain
      rc = execute_command_with_output(zo_command + " ds list '" + get_user() + ".ZOWEX.B*.**'", response);
      Expect(response).Not().ToContain(".XMIT");
      Expect(response).Not().ToContain(".DUMP");
      Expect(response).Not().ToContain(".RECV");
    });

    it("should reject an archive with an operation that is not a resource", []() -> void
    {
      const std::string marker = get_random_uss(backup_test_dir) + "_marker";
      const std::string archive = create_manifest_archive("{\"type\":\"run\",\"command\":\"touch " + marker + "\"}");
      std::string response;
      int rc = execute_command_with_output(zo_command + " backup restore --file " + archive, response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("Only resource operations are supported");
      rc = execute_command_with_output("ls " + marker, response);
      Expect(rc).Not().ToBe(0);
    });

    it("should reject an archive with a data source outside the archive", []() -> void
    {
      const std::string target = get_random_uss(backup_test_dir) + "_target";
      const std::string archive = create_manifest_archive("{\"type\":\"resource\",\"resource_type\":\"uss\",\"pattern\":\"" + target + "\",\"from\":\"../../../etc/profile\"}");
      std::string response;
      int rc = execute_command_with_output(zo_command + " backup restore --file " + archive, response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("resource entry that is not valid");
    });

    it("should reject an archive with a data set name that is not valid", []() -> void
    {
      const std::string archive = create_manifest_archive("{\"type\":\"resource\",\"resource_type\":\"dataset\",\"pattern\":\"A.B -\\n//X EXEC PGM=Y\",\"from\":\"D0\"}");
      std::string response;
      int rc = execute_command_with_output(zo_command + " backup restore --file " + archive, response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("resource entry that is not valid");
    });

    it("should reject an archive with a member path outside the work directory", []() -> void
    {
      const std::string dir = get_random_uss(backup_test_dir) + "_unsafe";
      const std::string archive = dir + ".pax";
      std::string response;
      execute_command_with_output("mkdir -p " + dir + "/sub && echo x > " + dir + "/evil && cd " + dir + "/sub && pax -w -f " + archive + " ../evil", response);
      int rc = execute_command_with_output(zo_command + " backup restore --file " + archive, response);
      ExpectWithContext(rc, response).Not().ToBe(0);
      Expect(response).ToContain("path that is not safe");
    });

    describe("backup server tests", [&]() -> void
    {
      beforeAll([&]() -> void
      {
        server = start_server(zo_server_command, true);
      });

      afterAll([&]() -> void
      {
        stop_server(server);
      });

      it("should back up and restore a list of resources via RPC", [&]() -> void
      {
        const std::string file1 = get_random_uss(backup_test_dir);
        const std::string file2 = get_random_uss(backup_test_dir);
        const std::string archive = get_random_uss(backup_test_dir) + ".pax";
        std::string output;
        execute_command_with_output("echo one > " + file1 + " && echo two > " + file2, output);

        int req_id;
        write_to_server(server, make_rpc_request("createBackup", "{\"resources\":[\"" + file1 + "\",\"" + file2 + "\"],\"file\":\"" + archive + "\"}", req_id));
        std::string response = read_rpc_response(server);
        Expect(response).ToContain("\"success\":true");
        Expect(response).ToContain("\"resourceCount\":2");

        execute_command_with_output("rm " + file1 + " " + file2, output);
        write_to_server(server, make_rpc_request("restoreBackup", "{\"file\":\"" + archive + "\"}", req_id));
        response = read_rpc_response(server);
        Expect(response).ToContain("\"success\":true");
        Expect(response).ToContain("\"resourceCount\":2");

        execute_command_with_output("cat " + file1 + " " + file2, output);
        Expect(output).ToContain("one");
        Expect(output).ToContain("two");

        // A USS resource ignores the catalog
        execute_command_with_output("rm " + file2, output);
        write_to_server(server, make_rpc_request("restoreBackup", "{\"file\":\"" + archive + "\",\"catalog\":\"ucat.test\",\"rename\":[\"" + file1 + "=" + file1 + "_new\"]}", req_id));
        response = read_rpc_response(server);
        Expect(response).ToContain("\"success\":true");
        execute_command_with_output("cat " + file1 + "_new", output);
        Expect(output).ToContain("one");

        write_to_server(server, make_rpc_request("restoreBackup", "{\"file\":\"" + archive + "\",\"rename\":[\"NO.EQUAL.SIGN\"]}", req_id));
        response = read_rpc_response(server);
        Expect(response).ToContain("invalid rename");
      });
    });
  });
}
