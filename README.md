========================================================================
# Playwright Multi-Project Test Automation Framework

A production-grade, enterprise-ready automation boilerplate engineered for multi-team scaling. This framework implements a strict **Page Object Model (POM)** with **Lazy Loading Locators**, **Hybrid Test Fixtures**, optional **Storage State Management (Session Isolation)**, and **Allure Reporting**.

------------------------------------------------------------------------
ARCHITECTURE DESIGN
------------------------------------------------------------------------
This repository is optimized for micro-frontend architectures or multi-
tenant workspaces where different teams work on independent sub-applications
simultaneously.

* Isolated Directories: Core application scopes are encapsulated into
  dedicated folders (src/pages/project_2, src/tests/project_2) to prevent
  repository merge conflicts between teams.
* Lazy Loading Locators: Element locators are evaluated on-demand using
  TypeScript "get" properties. They do not consume resources or hit the
  DOM until an explicit interaction is invoked.
* Hybrid Fixture Layering: Local team-specific fixture files extend from
  a centralized global fixture context. This allows team tests to 
  automatically inherit universal setups (envConfig, universal helpers)
  while keeping project dependencies decoupled.
* Selective Authentication: Execution tracks are separated between 
  authenticated and unauthenticated browser contexts, allowing clean user
  interaction validations (e.g., login error handling) to coexist beside
  session-bypass scripts.

------------------------------------------------------------------------
GENERATING THE AI CODE MAP
------------------------------------------------------------------------
The repository includes a compact, AST-generated source map for AI tools
and developers. It summarizes the TypeScript source tree, exported symbols,
imports, and Playwright test profiles without copying source contents or
local storage state.

Run `npm run codemap` to generate or refresh `CODEMAP.md` after changing
the source structure or exports.

------------------------------------------------------------------------
GENERATING AN MCP SERVER FROM PAGE OBJECTS
------------------------------------------------------------------------
The framework can generate MCP tools from exported Page Object classes in
`src/pages/project_*/**/*.page.ts`. It exposes public methods with supported
primitive arguments (`string`, `number`, and `boolean`) and read-text /
visibility tools for public getters typed as Playwright `Locator`.

* `npm run mcp:generate` refreshes `src/mcp/generated-tools.ts`.
* `npm run mcp` regenerates the tools, compiles the project, and starts the
  Playwright MCP server over standard input/output.

For a VS Code workspace MCP configuration, run the launcher directly so npm's
command banner cannot interfere with the stdio protocol:

```json
{
  "servers": {
    "playwright-pom": {
      "type": "stdio",
      "command": "node",
      "args": ["scripts/run-mcp.cjs"]
    }
  }
}
```

Each project gets its own headless browser context. Call its `<project>_navigate`
tool with the application URL before invoking page-object actions. Tool
arguments are supplied by the MCP client; the server does not read or expose
the framework's configured credentials. Install Chromium once with
`npx playwright install chromium` before starting the server.

The Project 1 student-login page-object action is also exposed as the
`project_1_login_login_and_verify` tool. It accepts `url`, `email`, and `pass`,
then navigates, submits the login form, and waits for the success message. This
lets the model run that complete workflow with one tool call. The original
step-by-step Playwright testcase remains in `login.spec.ts`; the combined
workflow is tested separately in `login-mcp.spec.ts` so their behavior can be
compared.

The generator also exposes each supported Playwright testcase file as a
test-runner tool, for example `project_1_run_playwright_spec_login_mcp`. This tool
executes the testcase file with its configured Playwright project and returns
the test output. Unlike the POM workflow tool, it runs the test suite in a
separate Playwright process rather than sharing the MCP browser session.

Natural-language MCP testcases can also be added as
`src/testcases/project_*/<name>.testcase.md`. Use the required front matter
fields `project`, `pageObject`, `class`, and `method` to bind the testcase to a
supported Page Object action. The Markdown title and description become the
MCP tool name and description; its arguments are derived from the action's
TypeScript signature and JSDoc. Use `defaults` to bind expected values from the
testcase itself to method parameters. Optionally add `config` and `configMap`
fields to resolve inputs from `EnvConfig` without exposing credential values
to the model. The Project 1 login testcase uses these so its expected heading
comes from the Markdown case and its URL and credentials come from
`EnvConfig.project1`; callers may supply optional overrides for the latter.
For example,
`successful-login.testcase.md` generates
`project_1_run_natural_testcase_successful_student_login`. This is the tool to
use for requests like "Run the successful student login testcase"; it is
distinct from tools that execute Playwright `.spec.ts` files.

On success, this testcase tool applies the heading and URL-fragment assertions
declared in the Markdown `defaults` field, then returns the expected and
observed values, page title, final URL, and a browser screenshot image as MCP
evidence. It reports failure instead of a success-shaped response when either
assertion fails. Restart the MCP server after rebuilding to load the updated
testcase assertions and evidence response.

For step-by-step instructions, see:

* [Creating MCP Tools from POM Workflows](docs/MCP-POM-WORKFLOWS.md)
* [Creating MCP Tools from Markdown Testcases](docs/MCP-MARKDOWN-TESTCASES.md)

------------------------------------------------------------------------
REPOSITORY STRUCTURE
------------------------------------------------------------------------
```text
playwright-lm-core-framework/
├── .allure/                        # Allure core configuration assets
├── src/
│   ├── config/
│   │   └── env.config.ts           # Dynamic environment controls & variables
│   ├── fixtures/
│   │   └── global.fixture.ts       # System core universal fixture layer
│   ├── helpers/
│   │   └── common.helpers.ts       # Globally shared utility classes
│   ├── pages/
│   │   ├── base.page.ts            # Encapsulated resilient browser controls
│   │   └── project_2/              # Team 2 Application Element repository
│   │       ├── login.page.ts
│   │       └── p2.factory.ts       # Lazy Page Object instantiation barrel
│   ├── storage/
│   │   └── .gitkeep                # Ignored tracking directory for auth cookies
│   └── tests/
│       └── project_2/              # Team 2 Testing Context
│           ├── data/
│           │   └── login.data.ts    # Split Data Matrix Providers
│           ├── anonymous/          # Tests running without session tokens (Clean Browser)
│           │   └── login-failures.spec.ts
│           ├── auth/               # Tests executing inside logged-in dashboard profiles
│           │   └── dashboard.spec.ts
│           ├── auth.setup.ts       # Unique setup worker mapping auth checkpoints
│           └── project2.fixture.ts  # Extended project-level fixture connector
├── .gitignore                      # Prevents local cache, states, and report tracking leaks
├── package.json                    # Project dependencies, scripts, and runtime engines
├── playwright.config.ts            # Central configuration containing segmented Project profiles
└── tsconfig.json                   # TypeScript project execution guidelines
```
------------------------------------------------------------------------
SETUP & INSTALLATION
------------------------------------------------------------------------
1. Prerequisites:
   Ensure you have Node.js LTS (v18+) installed on your system.

2. Configure Dependencies:
   Navigate to your framework root directory and install node modules
   alongside the platform-specific browser packages:

   Command A: npm install
   Command B: npx playwright install

------------------------------------------------------------------------
RUNNING AUTOMATED TESTS
------------------------------------------------------------------------
Because the architecture splits your workflows to enable Optional 
Authentication States, tests are executed against explicit targets in 
playwright.config.ts. Run these scripts from your terminal using "npm run":

* Run All Test Scenarios (Cross-Team):
  npm test

* Run All Profiles inside Project 2 (Anonymous + Authenticated via Regex):
  npm run test:project2

* Isolated Execution Flags (Direct CLI Core):
  - Run only anonymous/public tests:
    npx playwright test --project=project_2_anonymous

  - Run only secure dashboard tests (Triggers auth.setup.ts first):
    npx playwright test --project=project_2_auth

  - Run a single target file using interactive UI Mode:
    npx playwright test src/tests/project_2/anonymous/login-failures.spec.ts --ui

------------------------------------------------------------------------
GENERATING VISUAL REPORTING (ALLURE REPORT)
------------------------------------------------------------------------
The framework cleans out historic run logs, compiles your results to the
allure-results folder, and bundles them into an interactive HTML 
visualization matrix. Failed tests include screenshots, video, and Playwright
traces in their Allure results when those artifacts are available. Run
`npm run test:report` to execute tests and generate the report in one command.

1. Compile execution results:
   npm run report:generate

2. Open the local report dashboard server:
   npm run report:open

------------------------------------------------------------------------
CODE MAINTENANCE BLUEPRINT
------------------------------------------------------------------------
When adding a new sub-project (e.g., project_3), teams must replicate the
clean separation standard:
1. Create a src/pages/project_3/ folder for Page Objects and a Page Factory.
2. Extend globalTest inside a new src/tests/project_3/project3.fixture.ts file.
3. Register the match tracking regex profiles inside playwright.config.ts
   under the projects section.
