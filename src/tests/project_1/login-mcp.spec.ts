import { test, expect } from './project1.fixture';

test.describe('Project 1 - MCP-style Student Login Workflow', () => {
  test('Should navigate, login, and verify success in one page-object workflow', async ({
    project1App,
    envConfig,
  }) => {
    const evidence = await project1App.loginPage.loginAndVerify(
      envConfig.project1.url,
      envConfig.project1.user,
      envConfig.project1.pass,
    );

    expect(evidence.status).toBe('passed');
    expect(evidence.assertion).toContain('Logged In Successfully');
    expect(evidence.assertion).toContain('/logged-in-successfully/');
    expect(evidence.expectedHeading).toBe('Logged In Successfully');
    expect(evidence.expectedUrlIncludes).toBe('/logged-in-successfully/');
    expect(evidence.observedHeading).toMatch(/logged in successfully/i);
    expect(evidence.finalUrl).toContain('/logged-in-successfully/');
    expect(evidence.screenshotBase64).toMatch(/^iVBORw0KGgo/);
  });
});
