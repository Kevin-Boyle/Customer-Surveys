# Threat model

This document lists what can go wrong, what the tool does about it, and what remains. The code author wrote it. An outside security tester has not reviewed it.

## What needs protection

- Names, work addresses and job titles of customer contacts.
- Survey answers, which can be blunt about people and contracts.
- The reputation of the sending domain, and the trust of customers who get the emails.
- Passwords and keys for Salesforce, Slack, email, Claude and gift cards.
- Gift money.

## Who can touch the system

| Who | How they arrive |
| --- | --- |
| Staff | Company sign-on. Four roles: account lead, manager, campaign owner, administrator |
| Customer contacts | A private link in an email. They have no account |
| Anyone on the internet | The public address |
| Outside services | Amazon SES reports arrive as signed messages. All other connections start from the tool |
| Administrators of the cloud account | They can read everything. The tool cannot protect against them |

## Threats and controls

| Threat | Control | What remains |
| --- | --- | --- |
| A customer gets the same email twice | The database allows one row for each message to each person. The tool saves its claim before it calls the provider. If the result is not known, the message is listed and a person decides | A person can choose to send again and be wrong |
| Email goes out without approval | No send exists before a recorded approval. Silence never approves | A lead can approve without reading |
| Mail scanners open links | Opening a link changes nothing. Starting, answering, opting out and approving all need a button press. Approval also needs a sign-in | A scanner that presses buttons could start a survey or opt a person out |
| A stranger guesses a survey link | Links hold 256 bits made with a secret key. The database stores only a hash. Links expire. Requests are limited for each network address | None known |
| A survey email is forwarded | The first browser that starts owns the reply. A second browser needs a code sent to the original address. Before a survey starts, the page shows no name or address | If the forwarded copy starts first, a stranger can answer. A person can clear or delete the reply |
| A lead reads another lead's customers | Database row rules limit each query to the person's own customers, in addition to checks in the code | See the next row |
| A fault in a query lets an attacker run their own database commands | All values are passed as parameters. The login of the tool cannot read any table until it takes a role | An attacker who runs any command could take the widest role. The row rules protect against mistakes in queries. They do not stop this attack |
| Someone changes the history | The tool can only add lines. A trigger blocks changes and deletes | The owner of the database can remove the trigger |
| Another website uses a signed-in browser | Every change needs a header that other sites cannot set. The session cookie is not sent with requests that other sites start in the background | None known |
| Script in a customer's answer or name | React escapes all text. The page allows only its own scripts. Emails escape every value. Email previews run in a frame with scripts off | None known |
| A customer's comment gives orders to Claude | Claude gets one comment, has no tools and can only fill in a fixed form. The tool shows a quoted passage only if the customer wrote those exact words. Low scores raise an alert without Claude | A comment can cause a wrong label. People see the full comment next to the label |
| A spreadsheet file runs a formula | Exported cells that start with a formula sign get a quotation mark in front | None known |
| Stolen stored passwords | AES-256-GCM with a key from outside the database. The screens never show a stored value | Someone with both the database and the key can read them |
| Fake bounce reports | The tool checks the Amazon signature, the certificate address and the topic | None known |
| Fake sign-in | OpenID Connect with PKCE, state and nonce. The address must be on the staff list. An address that the service marks as not confirmed is refused | The tool trusts the identity provider. If a provider leaves out the confirmed mark, the tool accepts the address, so use only your own company's sign-on service |
| Setup code is stolen | It works only until company sign-on is active, and only for the first administrator's address | Turn on company sign-on on the first day |
| Gift fraud | One gift for each invitation, a yearly limit for each person, a campaign budget, and a review of suspicious replies. A retry uses the same order number | Leads choose who gets a survey, so a lead could add a friend. The report shows added people |
| Leads hide unhappy customers | A poor relationship can only be held, with a limit. The report shows holds, declines and removed people for each lead | A lead can pick a different reason |
| Demo is used to send spam | Demo mode has one mailer, which writes to the database | None known |
| A bad update or a bad package | Versions are locked. Releases are built by GitHub Actions, signed and listed with their parts | Someone who controls the repository controls the releases |
| A restored backup sends old email again | The restore step pauses every campaign and marks messages that were due as unclear | Approvals and opt-outs made after the backup are lost. The restore guide says how to recover them |

## Not covered

- Attacks on the identity provider, Salesforce, Slack, Amazon, Tremendous or Anthropic.
- A dishonest administrator.
- Large attacks that only aim to make the site unavailable. The AWS firewall limits single addresses only.
