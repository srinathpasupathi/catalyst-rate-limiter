# Setup prompt

Open this folder in Claude Code, Codex or Cursor on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Help me limit requests in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Ask me whom I want to limit (API key, user or address), how many requests in which time, and what happens if some too many get through. Then tell me which fits: API Gateway throttling, exact or approximate. If API Gateway is enough, say so and stop here.
2. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
3. Run npm run setup and npm test. Stop if a test fails.
4. Show me my Catalyst projects and ask which one to use. Do not pick one yourself.
5. For exact, create the table RateSlots exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that slot_key is unique.
6. Ask me whether to add the limiter to a function I already have or to try the demo first.
   - My function: follow "Adding the limiter to another function" in AGENTS.md and show me the change before you save it.
   - Demo: run catalyst init for the project, keep the existing catalyst.json, and copy catalyst-config.example.json to catalyst-config.json in the same folder. Tell me to run npm run new-key twice myself and to put the hashes in. Do not ask me to paste a key into this chat, and do not commit this file.
7. Ask me whether requests should be refused or allowed when the store does not answer, and explain the difference.
8. Tell me what will be deployed and where, and ask me before you run catalyst deploy with --only for this one function.
9. Help me try it: send more requests than allowed, first one after the other and then at once with npm run burst. Show me which 429 come from the limiter and which from Catalyst.
10. For exact, set up a scheduled call of the cleanup with me.
```
