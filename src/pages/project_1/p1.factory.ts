import { Page } from '@playwright/test';
import { Project1LoginPage } from './login.page';

export class Project1App {
  private readonly page: Page;
  private _loginPage?: Project1LoginPage;

  constructor(page: Page) {
    this.page = page;
  }

  /**
   * Lazy initialization of the Project 1 login page object.
   */
  get loginPage(): Project1LoginPage {
    if (!this._loginPage) {
      this._loginPage = new Project1LoginPage(this.page);
    }
    return this._loginPage;
  }
}