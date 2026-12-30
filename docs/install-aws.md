# Install in AWS

> The template passed `cfn-lint`, a tool that checks AWS templates. Nobody has installed it in a real account yet. Use a test account first, and expect to correct something.

The result is one web address with HTTPS, two web containers and one worker in private networks, an encrypted Postgres database, stored secrets, a firewall rule set and alarms.

## Before you start

1. Choose an AWS account that holds nothing else, and one region.
2. Choose a web address, such as `surveys.example.com`. Request a certificate for it in AWS Certificate Manager in the same region, and wait until its status is Issued.
3. Choose a sending domain, such as `mail.example.com`. Add it in Amazon SES as a verified identity with DKIM, and ask AWS to take the account out of the SES sandbox. Add the SPF and DMARC records too.
4. Get the image address from the release file `image.txt`. Check the signature:

   ```sh
   cosign verify "$(cat image.txt)" \
     --certificate-oidc-issuer https://token.actions.githubusercontent.com \
     --certificate-identity-regexp '^https://github.com/OWNER/REPOSITORY/\.github/workflows/release\.yml@'
   ```

   Replace OWNER/REPOSITORY with the repository that gave you the release.
5. If the image is private, store a secret in AWS Secrets Manager with the keys `username` and `password` for the registry. If it uses its own encryption key, allow the template's start role to use that key.

## Create it

In CloudFormation, create a stack from `aws.yaml` and fill in the parameters. Leave **ConnectSesReports** at `no` and **RestoreFromSnapshot** empty. The database takes the longest to create.

When the stack is complete:

1. Point the web address at the output **BalancerAddress**.
2. Read the secret **MasterKeySecret** and keep a copy outside AWS. Without it, a backup cannot open stored passwords, and survey links stop working.
3. Confirm the alarm email from AWS.
4. Open the web address. Sign in with the code in **SetupCodeSecret**.

## Set it up

1. **Staff.** Add yourself and the other people.
2. **Connections.** Set up company sign-on first, and test it in a private browser window before you sign out. When it is active, the setup code stops working. Then set up email. [connections.md](connections.md) has the steps for each one.
3. Update the stack with **ConnectSesReports** set to `yes`. The tool confirms the link with Amazon. Check in Amazon SNS that the subscription is confirmed.
4. **Settings.** Set the company name, colors, time zone, postal address and privacy notice. Test mode is on. Add your own address to the approved list.
5. Run a small campaign to your own colleagues in test mode. Check that the emails arrive, that a bounce shows in the tool (send to `bounce@simulator.amazonses.com`), and that an opt-out works.
6. Turn test mode off when the campaign owner is ready.

## If something fails

- **Sign-on is wrong and nobody can sign in.** An AWS administrator can open the database and set `enabled` to false in the `oidc` row of the `setting` table. The setup code then works again.
- **A container does not start.** Read the log group in the output **LogGroup**. The `migrate` stream shows database faults.
- **The stack rolls back at the services.** The usual places to look are the image address and the registry secret.
