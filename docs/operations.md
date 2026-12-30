# Operations

## Every day

The home page of the campaign owner lists messages with an unclear result, customers with faulty data, and gifts that wait for review. For an unclear message, look for the recipient in the provider's log, then choose **It was sent** or **Send it again**.

## Update

1. Read the release notes.
2. Check the signature of the new image, as in the installation guide.
3. Make a snapshot, and wait until it is available:

   ```sh
   aws rds create-db-snapshot --db-instance-identifier DATABASE-ID --db-snapshot-identifier before-VERSION
   aws rds wait db-snapshot-available --db-snapshot-identifier before-VERSION
   ```
4. Update the stack with the new `aws.yaml` and image address. A short container updates the database first, and then the tool starts. If the new version does not start, AWS returns to the old one.

A database update that already ran stays. Releases must only add to the database, so the old version still works with it.

## Backups

AWS makes a daily backup and keeps the change log between backups. The default is 14 days. Snapshots stay in the same account, so a person who can delete the account can delete them. Copy one to a second account if your rules ask for it.

Outside AWS, `scripts/backup.sh` writes one file, and `scripts/restore.sh` restores it into an empty database.

**The master key is not in the backup.** Keep it in a different place.

## Restore

A backup does not know what happened after it was made. If the tool started again at once, it could repeat emails that had already left. The restore therefore pauses every campaign and marks messages that were due as unclear.

In AWS (these steps have not been tried in a real account):

1. Update the stack with **RunServices** set to `no`. Check that no container runs.
2. To go back to a moment, first use *Restore to point in time* in RDS to make a temporary database, and make a snapshot of it.
3. Update the stack with **RestoreFromSnapshot** set to the snapshot name, and **RunServices** still `no`. AWS makes a new database. The old one has deletion protection, so it stays until you delete it.
4. Run the restore step once, with the time of the backup:

   ```sh
   aws ecs run-task --cluster CLUSTER --launch-type FARGATE --task-definition WORKER-TASK \
     --network-configuration 'awsvpcConfiguration={subnets=[SUBNETS],securityGroups=[APP-GROUP]}' \
     --overrides '{"containerOverrides":[{"name":"app","command":["node","src/server/after-restore.ts","2026-12-30T12:00:00Z"]}]}'
   ```

   The stack outputs hold these names. Check the log for the line that starts with *Paused*.
5. Update the stack with **RunServices** set to `yes`. Leave **RestoreFromSnapshot** as it is from now on. Clearing it would make AWS replace the database.
6. Recover what the backup does not have:
   - **Opt-outs.** Compare the opt-out list with the suppression list in Amazon SES and with the replies in the campaign mailbox. Add the missing addresses before you continue a campaign.
   - **Deleted people.** Repeat every deletion that was made after the backup.
   - **Sent messages.** Settle each unclear message. If an account was approved after the backup, its people may have a survey already, so look in the SES log before you approve it again.
   - **Gifts.** Compare the gift page with the order list in Tremendous.
7. Continue each campaign.

An automatic test runs the file backup and restore on the demo data. It checks the record counts, the paused campaign and the marked messages.

## Alarms

| Alarm | First step |
| --- | --- |
| No healthy web container | Read the log group. Look for a failed update |
| The worker is not running | No email goes out, and nothing is lost. Read the log group |
| Several errors | Search the log for `"level":"error"` |
| Little free storage | Raise the storage limit in the template |

The log holds route names, record numbers and error codes. It does not hold survey links or addresses. Access logs on the load balancer stay off because they would hold the links.

## When something goes wrong

1. **Stop email.** Pause every campaign. If you cannot sign in, set **RunServices** to `no`.
2. **Close access.** Turn off the affected person or connection. To end every session, empty the `session` table.
3. **Change the keys** that may be known to others. Do this at the outside service first, then on the Connections page.
4. **Keep the evidence.** Make a database snapshot and export the log group before you change more.
5. **Find what was touched.** The History page shows who did what and when. It does not record who only read a page.
6. **Tell people.** Your privacy and legal contacts decide who must be told and how fast.

A new master key makes every open survey link and every stored password useless. Enter the passwords again and start new campaigns.
