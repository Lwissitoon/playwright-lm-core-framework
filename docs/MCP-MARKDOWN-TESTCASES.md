# Creating MCP Tools from Markdown Testcases

Markdown testcase files let you describe a named scenario and bind it to a
Page Object workflow. They are discovered under
`src/testcases/project_*/<name>.testcase.md`. Each testcase must reference an
existing supported Page Object method; Markdown does not create browser
actions by itself.

## 1. Create a workflow method

First implement the complete action and any executable checks in a public
method in a `.page.ts` file. The testcase's `method` must match that method
name exactly. See [MCP POM Workflows](MCP-POM-WORKFLOWS.md).

## 2. Add the testcase file

Use this front matter shape:

```md
---
project: project_1
pageObject: login.page.ts
class: Project1LoginPage
method: loginAndVerify
config: project1
configMap: url=url,email=user,pass=pass
defaults: expectedHeading=Logged In Successfully,expectedUrlIncludes=/logged-in-successfully/
---
# Successful student login

## Steps
1. Open the configured login page.
2. Submit the student credentials.
3. Wait for the logged-in page.

## Expected result
The page heading contains `expectedHeading`, and the final URL contains
`expectedUrlIncludes`.
```

The example mirrors
[`successful-login.testcase.md`](../src/testcases/project_1/successful-login.testcase.md).

## 3. Set the metadata correctly

Required fields:

| Field | Meaning |
| --- | --- |
| `project` | Project folder, such as `project_1`; it must match the testcase folder. |
| `pageObject` | `.page.ts` filename from the matching `src/pages/<project>/` folder. |
| `class` | Exported Page Object class name in that file. |
| `method` | Public, supported method to invoke. |

Optional fields:

| Field | Meaning |
| --- | --- |
| `config` | `project1` or `project2` section of `EnvConfig`. |
| `configMap` | Maps method parameters to config keys, e.g. `url=url,email=user,pass=pass`. |
| `defaults` | Supplies string values for method parameters, e.g. `expectedHeading=Welcome`. |

When using `config`, map every method parameter not supplied by `defaults`.
Those inputs are optional to the MCP caller: the server uses the configured
value unless the caller provides an override. Do not put credentials in the
Markdown file. `defaults` values are strings and are separated by commas, so
avoid commas inside a value.

Parameters supplied by `defaults` are omitted from the generated tool's input
schema and injected when the testcase runs. Each default must name an existing
string parameter on the mapped method.

## 4. Make expected results executable

The Markdown title and body become the generated tool's name and description,
but the generator does **not** translate arbitrary prose into browser
assertions. Put executable checks in the mapped Page Object method and pass
expected values to it through `defaults`. A successful testcase tool response
should be returned only after those checks pass.

For example, `loginAndVerify` checks both the expected heading and final URL
before reporting success. The testcase's `defaults` values drive those checks,
and the MCP response includes expected and observed evidence plus a
screenshot.

## 5. Generate and run

Run the generator and type-check:

```powershell
npm run mcp:generate
```

Then start or restart the MCP server so it loads the generated registry:

```powershell
npm run mcp
```

The generated testcase tool has a name based on its project and Markdown
title. The MCP host may prepend a server name or format it differently; use
the exact registered tool name shown by the host. For the example above, the
generated registry name is
`project_1_run_natural_testcase_successful_student_login`.

For runtime proof, invoke that testcase tool and confirm its result includes
the expected and observed values. Do not confuse this workflow tool with the
separate tools that execute Playwright `.spec.ts` files.
