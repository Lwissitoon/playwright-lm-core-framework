# Creating MCP Tools from Page Object Workflows

Use a public Page Object method for an action the model should be able to
perform as one meaningful tool call, such as logging in, searching for a
device, or completing a checkout. Keep browser interactions and executable
assertions in the Page Object; the MCP generator exposes supported methods as
tools.

## 1. Add or choose a Page Object

Page Objects are discovered under `src/pages/project_*/` in files ending with
`.page.ts`. The project is inferred from the folder name. Add locators as
private members and use the shared `BasePage` helpers where appropriate.

For example, a device search workflow could look like this:

```ts
import { Page, Locator } from '@playwright/test';
import { BasePage } from '../base.page';

export class Project1DevicesPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  private get searchField(): Locator {
    return this.page.getByRole('searchbox', { name: 'Search devices' });
  }

  private get firstResult(): Locator {
    return this.page.getByRole('link').first();
  }

  /**
   * Search for a device and open the first matching result.
   * @param deviceName Device name or search text.
   */
  async searchDevice(deviceName: string): Promise<void> {
    await this.typeIn(this.searchField, deviceName);
    await this.firstResult.waitFor({ state: 'visible' });
    await this.firstResult.click();
  }
}
```

Replace the example locators and actions with ones from your application. For
a checkout or other workflow, make the method perform the complete intended
sequence and assert important outcomes before it returns. A method that only
clicks one button is better suited to a low-level helper than a user-facing
workflow tool.

## 2. Describe the tool inputs

The generator reads the method's JSDoc summary as the tool description and
`@param` tags as parameter descriptions. Use supported primitive parameter
types: `string`, `number`, or `boolean`. Required TypeScript parameters become
required tool inputs; optional parameters and parameters with defaults are
optional.

Keep the method public so it can be discovered. Avoid adding secrets as
defaults or embedding credentials in descriptions. A tool call's arguments
are supplied by the MCP client; regular POM tools do not automatically read
`EnvConfig`.

## 3. Generate and use the tool

Run:

```powershell
npm run mcp:generate
```

This refreshes `src/mcp/generated-tools.ts` and type-checks the project. A
method named `searchDevice` in `src/pages/project_1/devices.page.ts` becomes a
tool similar to `project_1_devices_search_device`. The exact name is
deterministic in the generated registry, but an MCP host may add a server
prefix or apply its own display formatting. Use the exact name listed by the
connected MCP server.

Start or restart the MCP server after generation:

```powershell
npm run mcp
```

The project's VS Code configuration uses `scripts/run-mcp.cjs` to regenerate
and compile when starting the server. If it is already running, restart it to
load the latest generated registry.

## 4. Test the workflow

Add a focused Playwright test for the method. Check the real outcome (for
example, the opened device or successful checkout state), not just that the
method did not throw. Then run the focused test with the correct Playwright
project.

## Important distinction

A POM workflow method creates a directly callable action tool. A Markdown
testcase is a separate tool that binds a scenario to one POM method and can
provide scenario-specific defaults or `EnvConfig` mappings. See
[MCP Markdown Testcases](MCP-MARKDOWN-TESTCASES.md).
