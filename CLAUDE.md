# Notes for work on this code

- One TypeScript package. Node runs `.ts` files directly, so use only syntax that Node can strip (no enums, no parameter properties) and write `.ts` in imports.
- `src/server/engine` holds the rules. `src/server/http` holds the routes. `src/server/providers` talks to outside services. `src/web/staff` and `src/web/survey` are two separate pages. `src/shared` runs in both places.
- Every query runs through `asStaff`, `asSurvey` or `asSystem` in `db.ts`. Each one changes to a database role with its own row rules. Do not query the pool directly.
- Never edit a migration that was released. Add a new file. The tool refuses to start when an applied migration changed.
- A send is claimed and committed before the provider is called. Do not add a retry around a send. A result that is not known becomes `unknown`, and only a person can send it again.
- History details hold codes and record numbers only. A database rule refuses text with spaces or @.
- Opening a link must never change anything. Only a button press may.
- Do not write survey links or addresses to the log.
- Text on screen is plain language. Code comments use ASD-STE100 Simplified Technical English.
- Do not name a real employer or a real customer anywhere in this repository.
- Run `npm run typecheck` and `npm test` before a commit. Run `npm run e2e` after a change to a screen.
