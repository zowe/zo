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

#ifndef ZO_TEST_HPP
#define ZO_TEST_HPP
#include <string>

enum class SessionRedirect
{
  None,
  Stdin,
  Stdout
};

struct InteractiveResult
{
  int exit_code;
  std::string response;
};

InteractiveResult run_interactive_session(const std::string &program, const std::string &commands,
                                          SessionRedirect redirect = SessionRedirect::None);

void zo_tests();
#endif
