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

#include "../parser.hpp"
#include "../extend/plugin.hpp"

namespace backup
{
using namespace plugin;
int handle_backup_create(InvocationContext &context);
int handle_backup_restore(InvocationContext &context);
void register_commands(parser::Command &root_command);
} // namespace backup
