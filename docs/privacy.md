# Privacy notes

These notes describe what the software does. They are not legal advice. Each company must check its own duties for business email, survey data, gifts and published quotes before the first real campaign.

## What is stored

| Data | Source | Kept until |
| --- | --- | --- |
| Customer accounts and contacts: name, work address, title, role | A file or Salesforce | A person deletes them |
| Survey answers, times, and written feedback that staff enter | The person, or staff | The retention time in Settings, 24 months at first |
| Quote permission, and where a quote was used | The person, or staff | Same as the reply |
| Gift choice and status | The person and Tremendous | Same as the reply |
| Opt-outs | The person, staff or a complaint | Never deleted. After a person is deleted, only a code made from the address stays |
| History | The tool | Never deleted. It holds record numbers and codes, not names or answers |

The survey page uses one cookie that connects the browser to its own reply. There is no tracking pixel in the emails. A survey page counts how often it was requested, and the report calls that number an estimate.

## Who gets data

| Service | What it gets |
| --- | --- |
| The cloud account of the company | Everything |
| The email provider | Name, address and the text of each email |
| Slack | The name of the account lead and the customer company. No answers |
| Anthropic, if Claude is connected | The question and the written answer. The tool does not add the name or company, but people can write names in their answers. Requests to the default model are kept for 30 days |
| Tremendous, if gifts are on | Name, address and amount of each person who accepts |

The maker of this software gets nothing.

## Requests from a person

On a customer's page, an administrator can export everything about one person as a file, or delete the person. Deletion removes the person, their answers, alerts, quotes and gift records. It cannot reach:

- database backups, until they expire
- copies at Slack, Tremendous, the email provider and Anthropic
- quotes that were already published. The tool lists where each was used
- Salesforce. The person returns with the next read unless you delete them there too. The tool then skips them, because the code of their address is still on the opt-out list

## Rules in the tool

- Every survey email has an opt-out link and the header for the opt-out button in mail programs. An opt-out covers every campaign.
- The gift offer does not depend on the score, and it does not ask for a good review.
- A quote can be used only when the person agreed and the contract status allows it. An exception needs a second person and an end date.
- The report shows no score for a group with fewer replies than the limit in Settings.
