import { AllureReporter } from 'allure-playwright';
import type { TestCase, TestResult } from '@playwright/test/reporter';

export default class FrameworkAllureReporter extends AllureReporter {
  override onTestEnd(test: TestCase, result: TestResult) {
    const reportResult = result.status === 'timedOut'
      ? new Proxy(result, {
        get(target, property, receiver) {
          return property === 'status' ? 'failed' : Reflect.get(target, property, receiver);
        },
      })
      : result;

    return super.onTestEnd(test, reportResult);
  }
}
