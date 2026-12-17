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
1. Open the Project 1 login URL from EnvConfig.
2. Submit the configured student username and password.
3. Wait for the post-login heading.

## Expected result
The page heading contains `expectedHeading` ("Logged In Successfully"), and
the final URL contains `expectedUrlIncludes` ("/logged-in-successfully/").

URL and credentials come from EnvConfig. The MCP caller may optionally
override those inputs. Do not store credentials in this testcase file.
