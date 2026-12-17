import { Page, Locator } from '@playwright/test';
import { BasePage } from '../base.page';

export interface LoginVerificationEvidence {
  status: 'passed';
  assertion: string;
  expectedHeading: string;
  expectedUrlIncludes: string;
  observedHeading: string;
  finalUrl: string;
  pageTitle: string;
  screenshotBase64: string;
}

export class Project1LoginPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  // Strict Lazy Loading Locators via TypeScript Getters
  private get emailField(): Locator { return this.page.locator('#username'); }
  private get passwordField(): Locator { return this.page.locator('#password'); }
  private get submitButton(): Locator { return this.page.locator('#submit'); }
  
  get Message(): Locator { return this.page.locator('//h1'); }

  /**
   * Structured transactional workflow for user login verification.
   */
  async login(email: string, pass: string): Promise<void> {
    await this.typeIn(this.emailField, email);
    await this.typeIn(this.passwordField, pass);
    await this.clickOn(this.submitButton);
  }

  /**
   * Run the Project 1 student login flow and verify the success message appears.
   * @param url Project 1 login page URL.
   * @param email Student account email or username.
   * @param pass Student account password.
   * @param expectedHeading Heading text required by the testcase.
   */
  async loginAndVerify(
    url: string,
    email: string,
    pass: string,
    expectedHeading = 'Logged In Successfully',
    expectedUrlIncludes = '/logged-in-successfully/',
  ): Promise<LoginVerificationEvidence> {
    if (!expectedHeading.trim()) {
      throw new Error('Login verification requires a non-empty expected heading.');
    }
    if (!expectedUrlIncludes.trim()) {
      throw new Error('Login verification requires a non-empty expected URL fragment.');
    }

    await this.navigateTo(url);
    await this.login(email, pass);
    await this.Message.waitFor({ state: 'visible' });

    const observedHeading = (await this.Message.innerText()).trim();
    if (!observedHeading.toLocaleLowerCase().includes(expectedHeading.trim().toLocaleLowerCase())) {
      throw new Error(
        `Login verification failed: expected the heading to contain ` +
        `"${expectedHeading}", but observed "${observedHeading}".`,
      );
    }

    const finalUrl = this.page.url();
    if (!finalUrl.includes(expectedUrlIncludes.trim())) {
      throw new Error(
        `Login verification failed: expected the final URL to contain ` +
        `"${expectedUrlIncludes}", but observed "${finalUrl}".`,
      );
    }

    const screenshot = await this.page.screenshot({ fullPage: true, type: 'png' });
    return {
      status: 'passed',
      assertion:
        `heading contains "${expectedHeading.trim()}" and final URL contains ` +
        `"${expectedUrlIncludes.trim()}"`,
      expectedHeading: expectedHeading.trim(),
      expectedUrlIncludes: expectedUrlIncludes.trim(),
      observedHeading,
      finalUrl,
      pageTitle: await this.page.title(),
      screenshotBase64: screenshot.toString('base64'),
    };
  }
}