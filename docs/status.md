# Status

Written on 30 December 2026. The build plan has six phases. All tests below ran on one computer with invented data.

| Phase | Built | What is still missing |
| --- | --- | --- |
| 1. One survey from start to finish | Yes | Nothing known |
| 2. Public demo | Yes | A place to host it, and five people who have never seen it |
| 3. Connections | Yes, tested against stand-in servers | Tests with real test accounts for Salesforce, Slack, Amazon SES and a sign-on service |
| 4. Follow-through | Yes, tested against stand-in servers | A set of real comments labeled by people, and a Tremendous test account |
| 5. Enterprise readiness | In part | An installation in a real AWS account by someone else, an outside security test, a restore in AWS, and a first signed release. SAML sign-on and automatic staff accounts are not built |
| 6. First company | No | Everything above |

The tool is not ready for real customers until phase 5 is complete.

## What was tested

| Question | Test | Result |
| --- | --- | --- |
| Can a stop during a send make a second copy? | 60 invented customers go through a full campaign while the process is killed at six points of a send, three times each (`test/crash.test.ts`) | No message was sent twice. Each message with an unclear result was on the list |
| Do approvals, holds, limits, quotes, gifts, deletion and scores follow the rules? | `test/program.test.ts`, `test/survey.test.ts` | Pass |
| Does a mail scanner change anything? | A program opens every survey, opt-out and approval link in every email, with and without the page script (`test/http.test.ts`) | Nothing changed |
| Can a person reach data that is not theirs? | Requests without a sign-in, and requests from an account lead to other leads' data and to administrator pages | Refused. This test found that a lead could read the staff list. That is fixed |
| Can the demo send real email? | An email server is entered in the settings, and a week passes | The server got no connection |
| Does Salesforce data with faults cause harm? | Two accounts with one name, several contracts, missing dates, a record that disappears, an expired sign-in | Read correctly. Faults are on the list to fix |
| Does sign-on refuse bad attempts? | A stand-in sign-on service with a wrong state, an old nonce, an unconfirmed address and a stranger | Refused |
| Can people with disabilities use it? | axe checks for WCAG 2.2 A and AA on 25 staff pages at desktop and phone size, on the survey and on the opt-out page. One approval by keyboard only | Pass. A program finds only part of the problems, and nobody has tested with a screen reader |
| Does the demo start with one command? | The container setup started on this computer in 15 seconds after the build | Pass. It also builds and starts on a clean GitHub machine, where the browser tests pass |
| Does a backup restore? | `test/restore.test.ts` | All records came back, and messages that may have left are marked. It works with the version 16 and version 18 Postgres tools. The demo data restores in seconds. That says nothing about a large database |
| Is the AWS template valid? | `cfn-lint` for two regions | No findings. It was never installed |

## Choices made during the build

| Choice | Reason | To change it |
| --- | --- | --- |
| Leads can hold an unhappy customer but not decline one. A hold lasts at most 60 days and can happen twice | The plan recommends it. A decline would hide the customers who most need a survey | The limits are in each campaign. A decline reason needs a small code change |
| If a lead does not reply in 5 days, the decision goes to the delegate, then the manager, then the campaign owner | Silence should not approve or stop a survey | The number of days is in each campaign |
| No score shows for fewer than 10 replies | One reply moves a small group by many points | Settings. The lowest limit is 5 |
| Survey records stay for 24 months | It gives two yearly comparisons | Settings |
| A gift is the same for everyone who finishes | A gift that depends on the score would bias answers and can break rules on endorsements | Not planned |
| Decisions are made in the tool, and Slack only has a link | A Slack button would act without the full facts and would need Slack to call the tool | Would need new work |
| Sign-on uses OpenID Connect, not SAML | The plan allows either. OpenID Connect has less to set up and less to get wrong | Add SAML if the first company needs it |
| Claude reads comments with `claude-opus-5-6` | It is the current default Opus model | Connections page |
| All visitors to one demo share the same data | It keeps the demo the same as the product | Set `DEMO_RESET_HOURS` so the data resets |
| A campaign sends one survey. The demo has one campaign for leaders and one for users | The owner asked for it after the first demo. One survey makes the setup screen shorter | An account lead approves a customer one time in each campaign. The engine still accepts a campaign with two surveys |
| A draft campaign can have no survey | A person can make the campaign first and the survey later | A campaign cannot start until it has a survey |
| A campaign owner can move a planned message to a different time | The owner asked for it | A message that left cannot move |
| A person with the gift permission can mark a gift as delivered | A provider does not always report a delivery | It applies to a gift that the provider sent or refused |

## Known limits

- Screens and emails are in English only. The survey format can hold other languages, but the editor cannot enter them.
- The tool does not write opt-outs back to Salesforce.
- Salesforce dates must be in the start date field of the Contract object.
- Each staff account is added by hand.
- The tool was tested with 60 customers. Nobody has measured it with thousands.
